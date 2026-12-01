"""Owned SQL/Redis checks for bounded headers across competing job lifecycles.

Only sampled windows are executed by the fixture helper. SQL and Redis are real
for the native parameter; worker routing and writer transport use the existing
window fixture, so these checks are separate from creation-to-history timings.
"""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import legacy_redis_runtime as legacy
import pytest
import test_mps_manifest as fixtures
from sqlalchemy import text
from test_job_header_admission import assert_budget
from test_normal_durable_inputs import task
from test_normal_task_windows import admit
from ultima_scraper_backend.job_system import (
    Job,
    JobManager,
    JobSchedule,
    JobState,
    JobStorage,
    durable,
    materializer,
    mps_state,
    runtime_admission,
)
from ultima_scraper_backend.job_system.storage import TaskPayloadBudgetExceeded

postgres_engine = fixtures.postgres_engine
store = fixtures.store
redis_manager = fixtures.redis_manager
window_runtime = fixtures.window_runtime


def generated(store, *, job_id="z-waiting", total=1_000_000):
    # Writer receipts outlive each fixture's plan rows. Distinct definitions
    # must also use distinct command identities across native/fake parameters.
    job_id = f"{job_id}-{uuid4().hex}"
    job = Job(name="Generated fixture", created_by="tests", job_id=job_id, tasks=[])
    return store.create(
        job_id=job_id, site="onlyfans", job_config=job.to_dict(),
        selection={"start_id": 1, "end_id": total}, proxy_pool=[],
        site_session_factory=store.session_factory,
    )


async def finish_window(storage, job_id):
    tasks = await fixtures.complete_window(storage, job_id)
    for item in tasks:
        await storage.release_dedup(item)
    return tasks


@pytest.mark.parametrize("retirement", ["delete", "yield"])
async def test_header_retirement_reclaims_only_its_event_stream(
    store, window_runtime, monkeypatch, retirement,
):
    from ultima_scraper_backend.api.routes import jobs
    from ultima_scraper_backend.job_system.event_log import (
        EventLog,
        EventType,
        JobEvent,
    )

    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_MAX_HEADERS", "1")
    plan = generated(store)
    job_id = plan["job_id"]
    storage = JobStorage(window_runtime.redis)
    client = storage.redis_client()
    await durable.advance(window_runtime, job_id)
    completed = await finish_window(storage, job_id)
    await durable.advance(window_runtime, job_id)
    plan = store.get(job_id)
    assert plan["cursor"] == 3
    log = EventLog(window_runtime.redis)
    await legacy.append_event(log, JobEvent(EventType.JOB_STARTED, job_id=job_id))
    await legacy.append_event(log, JobEvent(EventType.JOB_STARTED, job_id="unrelated-job"))
    own_stream = log._stream_key(job_id)
    assert await client.xlen(own_stream) == 1
    if retirement == "delete":
        await storage.delete_job(job_id)
    else:
        await client.set(runtime_admission.PRESSURE_KEY, "1")
        key = materializer.mps_materialization_lock_key(job_id)
        await client.set(key, "test-owner")
        assert await durable._yield_archived_header(storage, plan, lock_key=key, lock_owner="test-owner")
    assert not await client.exists(own_stream)
    assert await client.xlen(log._stream_key("unrelated-job")) == 1
    assert await client.xlen(log.GLOBAL_STREAM) == 2
    await assert_budget(client, storage, 0)
    page = await jobs.get_job_tasks(job_id, offset=0, limit=3, backend=window_runtime)
    assert {item.task_id for item in page.tasks} == {item.task_id for item in completed}
    assert all(item.status == "completed" for item in page.tasks)


@pytest.mark.parametrize("guard", ["unarchived", "lost-owner", "replacement", "owner-changes-during-scan", "archived"])
async def test_header_yield_fences_queue_cleanup_before_any_removal(
    store, window_runtime, monkeypatch, guard
):
    from ultima_scraper_backend.job_system.event_log import EventLog
    plan = generated(store, total=6)
    job_id = plan["job_id"]
    storage = JobStorage(window_runtime.redis)
    client = storage.redis_client()
    await durable.advance(window_runtime, job_id)
    if guard not in {"unarchived", "replacement"}:
        await finish_window(storage, job_id)
        assert await durable.advance(window_runtime, job_id) is True
        plan = store.get(job_id)
    await client.set(runtime_admission.PRESSURE_KEY, "1")
    key = materializer.mps_materialization_lock_key(job_id)
    event_key = EventLog.STREAM_KEY_FORMAT.format(job_id=job_id)
    await client.xadd(event_key, {"event": "retained until safe retirement"})
    await client.set(key, "other-owner" if guard == "lost-owner" else "test-owner")
    monkeypatch.setattr(JobManager, "resolve_backend_assignment", AsyncMock(return_value="fixture"))
    queue = JobManager(window_runtime.redis).router.queue_key("fixture")
    member = f"{job_id}:old-reference"
    await client.zadd(queue, {member: 1, "another-job:ready": 2})
    if guard == "replacement":
        await client.hset(mps_state.PLAN_KEY.format(job_id=job_id), "task_manifest_id", "new-definition")
    if guard == "owner-changes-during-scan":
        original_scan = client.zscan

        async def interrupted(*args, **kwargs):
            result = await original_scan(*args, **kwargs)
            await client.set(key, "new-owner")
            await client.zadd(queue, {f"{job_id}:new-reference": 3})
            return result

        monkeypatch.setattr(client, "zscan", interrupted)
    if guard in {"lost-owner", "owner-changes-during-scan"}:
        with pytest.raises(materializer.MPSMaterializationLockLost):
            await durable._yield_archived_header(storage, plan, lock_key=key, lock_owner="test-owner")
    else:
        assert await durable._yield_archived_header(storage, plan, lock_key=key, lock_owner="test-owner") is (guard == "archived")
    assert await client.zscore(queue, "another-job:ready") == 2
    if guard == "archived":
        assert await client.zscore(queue, member) is None
        assert not await client.exists(event_key)
        await assert_budget(client, storage, 0)
    else:
        assert await client.zscore(queue, member) == 1
        assert await client.xlen(event_key) == 1
        await assert_budget(client, storage, 1)
    if guard == "owner-changes-during-scan":
        assert await client.zscore(queue, f"{job_id}:new-reference") == 3


async def test_oversized_edit_is_rejected_before_durable_commit(
    store, window_runtime, monkeypatch
):
    plan = generated(store)
    storage = JobStorage(window_runtime.redis)
    await durable.publish(storage, plan)
    manager = JobManager(window_runtime.redis)
    manager.database_writes = window_runtime.writes
    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_HEADER_MAX_BYTES", "6000")
    with pytest.raises(TaskPayloadBudgetExceeded):
        await manager.update_job_by_id(plan["job_id"], name="é" * 4000)
    assert store.get(plan["job_id"])["job_config"]["name"] == "Generated fixture"
    assert (await storage.fetch_job(plan["job_id"], include_tasks=False)).name == "Generated fixture"


@pytest.mark.parametrize("shape", ["ordinary", "generated"])
async def test_impossible_new_header_leaves_no_committed_preparation(
    store, window_runtime, monkeypatch, shape
):
    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_HEADER_MAX_BYTES", "4096")
    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_METADATA_MAX_BYTES", "4096")
    with pytest.raises(TaskPayloadBudgetExceeded):
        if shape == "ordinary":
            await admit(window_runtime, count=2)
        else:
            generated(store)
    with store.session_factory() as session:
        for table in ("jobs", "mps_plans", "mps_task_definitions", "mps_candidate_ranges"):
            assert session.scalar(text(f"SELECT count(*) FROM management.{table}")) == 0
    storage = JobStorage(window_runtime.redis)
    await assert_budget(storage.redis_client(), storage, 0)


async def test_waiting_job_can_be_cancelled_without_admitting_its_header(
    store, window_runtime, monkeypatch
):
    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_MAX_HEADERS", "1")
    first, second = generated(store, job_id="a-running"), generated(store)
    storage = JobStorage(window_runtime.redis)
    await durable.publish(storage, first)
    await durable.publish(storage, second)
    manager = JobManager(window_runtime.redis)
    manager.database_writes = window_runtime.writes
    cancelled = await manager.cancel_job_by_id(second["job_id"], reason="fixture cancellation")
    assert cancelled.state == JobState.CANCELLED and cancelled.total_tasks == 1_000_000
    assert store.get(second["job_id"])["status"] == "cancelled"
    with store.session_factory() as session:
        assert session.scalar(text("SELECT status FROM management.jobs WHERE job_id=:job"), {"job": second["job_id"]}) == "cancelled"
    await durable.recover(window_runtime)
    assert await storage.fetch_job(second["job_id"], include_tasks=False) is None
    await assert_budget(storage.redis_client(), storage, 1)


async def test_future_replacement_releases_the_slot_with_its_old_header(
    store, window_runtime, monkeypatch
):
    monkeypatch.setenv("ULTIMA_JOB_RUNTIME_MAX_HEADERS", "1")
    first = generated(store)
    storage = JobStorage(window_runtime.redis)
    await durable.publish(storage, first)
    manager = JobManager(window_runtime.redis)
    manager.database_writes = window_runtime.writes
    schedule = JobSchedule(scheduled_for=(datetime.now(UTC) + timedelta(days=1)).isoformat())
    replaced = await manager.update_job_by_id(first["job_id"], tasks=[task(99, width=10)], schedule=schedule)
    assert replaced.schedule == schedule
    await assert_budget(storage.redis_client(), storage, 0)
    waiting = generated(store)
    await durable.publish(storage, waiting)
    assert await storage.fetch_job(waiting["job_id"], include_tasks=False) is not None
    await assert_budget(storage.redis_client(), storage, 1)
