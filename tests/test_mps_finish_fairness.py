"""Archive chunks must give already waiting worker finishers their next turn."""

import asyncio

import pytest
import test_mps_throughput_regressions as fixtures
from ultima_scraper_backend.job_system import (
    mps_attempt,
)

redis_manager = fixtures.redis_manager
postgres_engine = fixtures.postgres_engine
store = fixtures.store
window_runtime = fixtures.window_runtime


@pytest.mark.parametrize("blocked", [False, True])
async def test_finish_acquisition_checks_definition_in_one_redis_round_trip(
    redis_manager, monkeypatch, blocked,
):
    storage, job, task = await fixtures._finish_context(redis_manager)
    redis = redis_manager.client
    key = mps_attempt.lock_key(job.job_id)
    if blocked:
        await redis.set(key, "materializer:existing", ex=90)
    attempts = []
    observed = asyncio.Event()
    original_eval = redis.eval

    async def observe(script, *args):
        result = await original_eval(script, *args)
        attempts.append(script)
        if script.endswith(mps_attempt._ACQUIRE_SHARED_FINISH):
            observed.set()
        return result

    async def finish():
        async with mps_attempt.finish_lock(storage, job, task):
            assert len(attempts) == 1, "Definition guards added separate Redis round trips"

    monkeypatch.setattr(redis, "eval", observe)
    worker = asyncio.create_task(finish())
    try:
        if blocked:
            await asyncio.wait_for(observed.wait(), 1)
            assert len(attempts) == 1, "Each blocked retry repeats a separate definition guard"
            worker.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker
        else:
            await asyncio.wait_for(worker, 1)
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)


async def test_cancelling_a_blocked_finisher_removes_only_its_request(redis_manager, monkeypatch):
    storage, job, task = await fixtures._finish_context(redis_manager)
    redis = redis_manager.client
    key = mps_attempt.lock_key(job.job_id)
    waiters = f"{key}:finish_waiters"
    await redis.set(key, "materializer:existing", ex=90)
    blocked = asyncio.Event()
    original_eval = redis.eval

    async def observe_acquisition(script, *args):
        result = await original_eval(script, *args)
        if script.endswith(mps_attempt._ACQUIRE_SHARED_FINISH) and result == 0:
            blocked.set()
        return result

    async def finish():
        async with mps_attempt.finish_lock(storage, job, task):
            pytest.fail("The worker entered an exclusive archive lease")

    monkeypatch.setattr(redis, "eval", observe_acquisition)
    worker = asyncio.create_task(finish())
    try:
        await asyncio.wait_for(blocked.wait(), 1)
        assert await redis.zcard(waiters) == 1
        assert 0 < await redis.ttl(waiters) <= 3
        now = int((await redis.time())[0])
        await redis.zadd(waiters, {"another-worker": now + 3})
        worker.cancel()
        with pytest.raises(asyncio.CancelledError):
            await worker
        assert await redis.zrange(waiters, 0, -1) == [b"another-worker"]
        assert await redis.get(key) == b"materializer:existing"
        assert not await redis.exists(f"{key}:waiting", f"{key}:finishers")
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)

