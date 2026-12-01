"""An accepted ordinary job survives concurrent background publication."""


import httpx
import pytest
import test_normal_create_inputs as creation
import test_normal_task_windows as windows
from ultima_scraper_backend.api.routes import jobs
from ultima_scraper_backend.job_system import JobManager, JobStorage, mps_state
from ultima_scraper_backend.job_system import durable as mps_durable

postgres_engine = windows.postgres_engine
store = windows.store
redis_manager = windows.redis_manager
window_runtime = windows.window_runtime


async def test_unrelated_publication_failure_is_not_acknowledged(
    store, window_runtime, monkeypatch
):
    app = creation.app_for(monkeypatch, window_runtime)

    async def failed(*args, **kwargs):
        raise RuntimeError("Fixture publication failure")

    monkeypatch.setattr(mps_durable, "ensure_plan", failed)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://fixture",
        headers={"Content-Type": "application/json"},
    ) as connection:
        response = await connection.post("/jobs", content=creation.body_rows(1))
    assert response.status_code == 500
    assert "Fixture publication failure" in response.json()["detail"]
    jobs.publish_ws_event.assert_not_awaited()
    assert not await window_runtime.redis.client.exists(mps_state.QUEUE_KEY)


async def test_nonordinary_activation_keeps_its_publication_conflict(
    store, window_runtime
):
    from ultima_scraper_backend.job_system import Job

    plan = windows.fixtures.prepare_runtime_plan(store, 1)
    storage = JobStorage(window_runtime.redis)
    async with mps_durable.schedule_edit_lock(storage, plan["job_id"]):
        with pytest.raises(RuntimeError, match="is materializing"):
            await JobManager(window_runtime.redis).activate_job(
                Job.from_dict(plan["job_config"]), distributed_mode=True
            )
    assert not await storage.redis_client().exists(mps_state.QUEUE_KEY)
