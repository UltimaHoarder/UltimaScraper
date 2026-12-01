"""Download connections through a proxy tunnel are a total across tasks and
workers, shared fairly between the tasks using it."""

import asyncio

import fakeredis.aioredis
import pytest
from ultima_scraper_backend.job_system import tunnel_permits
from ultima_scraper_backend.job_system.download_manager import DownloadManager, ResourceManager
from ultima_scraper_backend.job_system.tunnel_permits import TunnelPermits, tunnel_key, tunnel_permit
from ultima_scraper_backend.config import DownloadSettings, Proxy, UltimaScraperCollectionConfig

TUNNEL = "http://user:secret@192.168.1.216:8022"


@pytest.fixture
def client():
    return fakeredis.aioredis.FakeRedis()


@pytest.mark.asyncio
async def test_a_tunnels_connections_are_a_total_across_workers(client):
    workers = [TunnelPermits(client) for _ in range(3)]
    in_flight, peak, done = 0, 0, 0

    async def part(n):
        nonlocal in_flight, peak, done
        async with workers[n % 3].permit(TUNNEL, 4, f"task-{n % 5}"):
            in_flight += 1
            peak = max(peak, in_flight)
            await asyncio.sleep(0.01)
            in_flight -= 1
            done += 1

    await asyncio.gather(*(part(n) for n in range(30)))
    assert done == 30 and peak == 4


@pytest.mark.asyncio
async def test_one_task_may_use_the_whole_tunnel_while_nobody_else_wants_it(client):
    permits = TunnelPermits(client)
    held = [await permits.acquire(tunnel_key(TUNNEL), 4, "task-a") for _ in range(4)]

    assert all(held)


@pytest.mark.asyncio
async def test_a_waiting_task_takes_over_connections_from_one_over_its_share(client):
    permits = TunnelPermits(client)
    key = tunnel_key(TUNNEL)
    hog = [await permits.acquire(key, 4, "task-a") for _ in range(4)]

    newcomer = asyncio.create_task(permits.acquire(key, 4, "task-b"))
    await asyncio.sleep(0.05)
    assert not newcomer.done()  # the tunnel is full

    # task-a finishes a part and asks again: task-b is waiting and task-a is
    # over its half, so the free connection goes to task-b.
    await permits.release(key, hog.pop())
    retry = asyncio.create_task(permits.acquire(key, 4, "task-a"))
    assert await asyncio.wait_for(newcomer, 2)
    await asyncio.sleep(0.05)
    assert not retry.done()

    # Back at its share (2 of 4), task-a gets the next one.
    await permits.release(key, hog.pop())
    assert await asyncio.wait_for(retry, 2)
    members = [m.decode() for m in await client.zrange(key, 0, -1)]
    assert sorted(m.split("|")[0] for m in members) == ["task-a", "task-a", "task-a", "task-b"]


@pytest.mark.asyncio
async def test_a_crashed_holders_connection_comes_back(client):
    permits = TunnelPermits(client, lease_seconds=0.05)
    key = tunnel_key(TUNNEL)
    assert await permits.acquire(key, 1, "task-crashed")

    assert await asyncio.wait_for(permits.acquire(key, 1, "task-b"), 2)


@pytest.mark.asyncio
async def test_a_streaming_part_keeps_its_connection_past_the_lease(client, monkeypatch):
    monkeypatch.setattr(tunnel_permits, "RENEW_SECONDS", 0.0)
    permits = TunnelPermits(client, lease_seconds=0.2)
    async with permits.permit(TUNNEL, 1, "task-a") as permit:
        for _ in range(6):
            await asyncio.sleep(0.05)
            await permit.renew()
        waiting = asyncio.create_task(permits.acquire(tunnel_key(TUNNEL), 1, "task-b"))
        await asyncio.sleep(0.05)
        assert not waiting.done()
    assert await asyncio.wait_for(waiting, 2)


@pytest.mark.asyncio
async def test_without_redis_downloads_go_ahead_unbounded(monkeypatch):
    class Broken:
        def register_script(self, script):
            async def run(**kwargs):
                raise ConnectionError("redis down")
            return run

    permits = TunnelPermits(Broken())
    async with permits.permit(TUNNEL, 1, "task-a"):
        async with permits.permit(TUNNEL, 1, "task-b"):
            pass


@pytest.mark.asyncio
async def test_direct_downloads_and_unconfigured_processes_need_no_permit(client):
    tunnel_permits.configure(None)
    async with tunnel_permit(TUNNEL, 1, "a"), tunnel_permit(TUNNEL, 1, "b"):
        pass
    tunnel_permits.configure(client)
    try:
        async with tunnel_permit(None, 1, "a"), tunnel_permit(None, 1, "b"):
            pass
    finally:
        tunnel_permits.configure(None)


def test_a_proxys_download_settings_set_its_tunnels_connections():
    config = UltimaScraperCollectionConfig()
    config.settings.network.proxies = [
        Proxy(url=TUNNEL, downloads=DownloadSettings(tunnel_connections=24)),
    ]

    assert ResourceManager.from_config(config, TUNNEL).tunnel_connections == 24
    assert ResourceManager.from_config(config, "http://10.0.0.9:1").tunnel_connections == (
        tunnel_permits.DEFAULT_TUNNEL_CONNECTIONS
    )


@pytest.mark.asyncio
async def test_a_tasks_part_requests_share_its_tunnel(client):
    tunnel_permits.configure(client)
    try:
        manager = DownloadManager(
            config=UltimaScraperCollectionConfig(),
            proxy_url=TUNNEL,
            database_write_scope="task-9",
            resource_manager=ResourceManager(tunnel_connections=2),
        )
        async with manager._tunnel_permit():
            members = [m.decode() for m in await client.zrange(tunnel_key(TUNNEL), 0, -1)]
        assert [m.split("|")[0] for m in members] == ["task-9"]
        assert await client.zcard(tunnel_key(TUNNEL)) == 0
    finally:
        tunnel_permits.configure(None)
