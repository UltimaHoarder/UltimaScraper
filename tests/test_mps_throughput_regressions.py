"""Delivery and refill regressions exposed by the completed MPS benchmark."""

import asyncio
from types import SimpleNamespace

import pytest
import test_database_write_queue as fixtures
import test_job_window_refill as window_fixtures
from ultima_scraper_backend.database import write_queue
from ultima_scraper_backend.database.write_queue import (
    WRITE_TIMING_KEY,
    DatabaseWriteClient,
    DatabaseWriteOperation,
    DatabaseWriteResult,
)
from ultima_scraper_backend.job_system import (
    JobStorage,
    mps_attempt,
    mps_state,
)

redis_manager = fixtures.redis_manager
postgres_engine = window_fixtures.postgres_engine
store = window_fixtures.store
window_runtime = window_fixtures.window_runtime


async def test_publication_between_result_poll_and_marker_check_uses_cache(
    redis_manager, monkeypatch,
):
    client = DatabaseWriteClient(redis_manager)
    command_id = await client.enqueue(
        DatabaseWriteOperation.SYNC_JOB_STATUS, {"job_id": "delivery-race"},
    )
    redis = redis_manager.client
    original_pipeline = redis.pipeline
    reads = []
    cached = DatabaseWriteResult(
        command_id=command_id, success=True, payload={"committed": True},
        error=None, completed_at=write_queue._utc_now(),
    )

    def pipeline(*args, transaction=True, **kwargs):
        pipe = original_pipeline(*args, transaction=transaction, **kwargs)
        if transaction:
            return pipe
        # The result waiter reads result, availability and submitted state in
        # one non-transactional MGET snapshot.
        original_execute = pipe.execute

        async def publish_after_first_read(*execute_args, **execute_kwargs):
            result = await original_execute(*execute_args, **execute_kwargs)
            reads.append(result)
            if len(reads) == 1:
                # The writer publishes and acknowledges immediately after the
                # producer's first Redis read. Its next read must use the cache.
                async with original_pipeline(transaction=True) as publish:
                    publish.set(client.result_key(command_id), cached.to_json())
                    publish.set(client.result_available_key(command_id), 1)
                    publish.delete(client.submitted_key(command_id))
                    await publish.execute()
            return result

        pipe.execute = publish_after_first_read
        return pipe

    def unexpected_receipt_lookup(command_id):
        pytest.fail("A concurrent cache publication caused a SQL receipt fallback")

    monkeypatch.setattr(redis, "pipeline", pipeline)
    monkeypatch.setattr(write_queue, "_lookup_write_receipt", unexpected_receipt_lookup)
    result = await client.wait_for_result(command_id, timeout_seconds=1, include_timing=True)
    assert result["committed"] is True
    assert result[WRITE_TIMING_KEY]["writer_result_source"] == "cache"
    assert len(reads) == 2


async def _finish_context(redis_manager):
    storage = JobStorage(redis_manager)
    job = SimpleNamespace(job_id="refill-handoff", metadata={"mps_manifest": True})
    task = SimpleNamespace(mps_task_manifest="definition-one")
    await redis_manager.client.hset(
        storage.JOB_STATE_KEY.format(job_id=job.job_id),
        mapping={"mps_manifest": 1, "mps_task_manifest": task.mps_task_manifest,
                 "status": "running"},
    )
    return storage, job, task


async def _wait_for_waiter(redis, key, execution):
    async with asyncio.timeout(1):
        while not await redis.exists(key):
            if execution.done():
                execution.result()
                pytest.fail("Materializer returned before registering its handoff")
            await asyncio.sleep(0.001)


@pytest.mark.parametrize("capacity", [1, 3])
async def test_completion_queues_refill_during_shared_finish_without_duplicates(
    redis_manager, monkeypatch, capacity,
):
    monkeypatch.setenv("ULTIMA_JOB_NOTIFICATION_MAX_COUNT", str(capacity))
    storage, job, task = await _finish_context(redis_manager)
    redis = redis_manager.client
    plan = mps_state.PLAN_KEY.format(job_id=job.job_id)
    await redis.hset(plan, "version", mps_state.PLAN_VERSION)
    await redis.hset(storage.JOB_STATE_KEY.format(job_id=job.job_id), mapping={
        "rolling_window": 1, "mps_window_end": 10, "completed_tasks": 1,
    })
    await redis.sadd(storage.TASKS_COMPLETED_KEY.format(job_id=job.job_id), "finished")
    await redis.sadd(storage.TASKS_READY_KEY.format(job_id=job.job_id), "ready-1", "ready-2")
    await redis.sadd(storage.TASKS_INFLIGHT_KEY.format(job_id=job.job_id), *(
        f"active-{index}" for index in range(7)
    ))

    async with mps_attempt.finish_lock(storage, job, task):
        async with mps_attempt.finish_lock(storage, job, task):
            await asyncio.gather(*(mps_state.notify_complete(storage, job.job_id) for _ in range(100)))
            assert await redis.lrange(mps_state.QUEUE_KEY, 0, -1) == [job.job_id.encode()]
            assert await redis.hget(plan, "refill_cycle") == b"1"
            assert await redis.hget(plan, "notification_pending") is None
            assert await redis.get(mps_attempt.lock_key(job.job_id)) == b"mps-finish:active"

            # Once a consumer has dequeued it, arrivals coalesce even before
            # the shared-to-exclusive handoff has acquired the archive lease.
            assert await redis.rpoplpush(mps_state.QUEUE_KEY, mps_state.PROCESSING_KEY) == job.job_id.encode()
            await redis.srem(mps_state.SCHEDULED_KEY, job.job_id)
            await asyncio.gather(*(mps_state.notify_complete(storage, job.job_id) for _ in range(100)))
            assert await redis.llen(mps_state.QUEUE_KEY) == 0
            assert await redis.llen(mps_state.PROCESSING_KEY) == 1
            assert await redis.hget(plan, "refill_cycle") == b"1"
            assert await redis.hget(plan, "notification_pending") == b"1"
            if capacity == 1:
                assert not await mps_state.schedule(redis, "other-job")
            await mps_state.acknowledge(redis, job.job_id)
            assert await redis.lrange(mps_state.QUEUE_KEY, 0, -1) == [job.job_id.encode()]
            assert await redis.llen(mps_state.PROCESSING_KEY) == 0
            assert await redis.hget(plan, "notification_pending") is None

    assert await redis.llen(mps_state.QUEUE_KEY) == 1

