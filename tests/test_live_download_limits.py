from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from ultima_scraper_backend.config import (
    DownloadSettings,
    Proxy,
    UltimaScraperCollectionConfig,
)
from ultima_scraper_backend.job_system.download_manager import (
    DownloadItem,
    DownloadManager,
    ResizableSemaphore,
)
from ultima_scraper_backend.job_system.handlers.download.utils import (
    bind_live_download_config,
)
from ultima_scraper_backend.workers.worker_pool import Worker


def _config_with_limits(
    *,
    max_concurrency: int = 8,
    per_domain_concurrency: int = 4,
    head_concurrency: int = 16,
    max_file_concurrency: int | None = None,
    proxies: list[Proxy] | None = None,
) -> UltimaScraperCollectionConfig:
    cfg = UltimaScraperCollectionConfig()
    cfg.settings.network.downloads = DownloadSettings(
        max_concurrency=max_concurrency,
        per_domain_concurrency=per_domain_concurrency,
        head_concurrency=head_concurrency,
        max_file_concurrency=max_file_concurrency,
    )
    if proxies is not None:
        cfg.settings.network.proxies = proxies
    return cfg


async def test_resizable_semaphore_raise_wakes_waiters_immediately() -> None:
    sem = ResizableSemaphore(1)
    entered: list[int] = []
    release_all = asyncio.Event()

    async def worker(idx: int) -> None:
        async with sem:
            entered.append(idx)
            await release_all.wait()

    tasks = [asyncio.create_task(worker(i)) for i in range(4)]
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert entered == [0]
    assert sem.in_use == 1

    # Raise limit from 1 -> 3: two queued waiters must wake immediately.
    sem.set_limit(3)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert entered == [0, 1, 2]
    assert sem.in_use == 3

    release_all.set()
    await asyncio.gather(*tasks)
    assert entered == [0, 1, 2, 3]
    assert sem.in_use == 0


async def test_resizable_semaphore_lower_drains_gracefully() -> None:
    sem = ResizableSemaphore(3)
    gates = [asyncio.Event() for _ in range(4)]
    entered: list[int] = []

    async def worker(idx: int) -> None:
        async with sem:
            entered.append(idx)
            await gates[idx].wait()

    tasks = [asyncio.create_task(worker(i)) for i in range(4)]
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert entered == [0, 1, 2]
    assert sem.in_use == 3

    # Lower limit from 3 -> 1 while 3 are in flight.
    sem.set_limit(1)
    gates[0].set()
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    # 2 still in flight >= 1, so worker 3 must stay blocked.
    assert sem.in_use == 2
    assert entered == [0, 1, 2]

    gates[1].set()
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    # 1 still in flight == 1, so worker 3 must still stay blocked.
    assert sem.in_use == 1
    assert entered == [0, 1, 2]

    gates[2].set()
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    # Now in_use dropped to 0 < 1, so worker 3 enters.
    assert sem.in_use == 1
    assert entered == [0, 1, 2, 3]

    gates[3].set()
    await asyncio.gather(*tasks)
    assert sem.in_use == 0


async def test_resizable_semaphore_cancellation_does_not_leak_permits() -> None:
    sem = ResizableSemaphore(1)
    await sem.acquire()

    waiter_task = asyncio.create_task(sem.acquire())
    await asyncio.sleep(0)
    assert sem.in_use == 1

    # Release and cancel on the same tick (permit handoff race).
    sem.release()
    waiter_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter_task

    assert sem.in_use == 0
    assert not sem.locked()
    await sem.acquire()
    assert sem.in_use == 1
    sem.release()
    assert sem.in_use == 0


async def test_download_manager_apply_config_resizes_all_semaphores_and_keeps_proxy_override() -> None:
    global_cfg = _config_with_limits(
        max_concurrency=4,
        per_domain_concurrency=2,
        head_concurrency=6,
    )
    manager = DownloadManager(config=global_cfg)
    domain_sem = manager.get_domain_semaphore("https://cdn.example.com/a.mp4")
    assert manager.semaphore.limit == 4
    assert manager.file_semaphore.limit == 4
    assert manager.head_semaphore.limit == 6
    assert domain_sem.limit == 2

    updated_cfg = _config_with_limits(
        max_concurrency=20,
        per_domain_concurrency=7,
        head_concurrency=30,
    )
    manager.apply_config(updated_cfg)
    assert manager.semaphore.limit == 20
    assert manager.file_semaphore.limit == 20
    assert manager.head_semaphore.limit == 30
    assert domain_sem.limit == 7
    assert manager.get_domain_semaphore("https://other.example.com/b.mp4").limit == 7

    # Per-proxy override takes precedence over global limits.
    proxy_url = "http://proxy.internal:8080"
    proxy_override = DownloadSettings(
        max_concurrency=5,
        per_domain_concurrency=3,
        head_concurrency=9,
    )
    proxy_cfg = _config_with_limits(
        max_concurrency=40,
        per_domain_concurrency=12,
        head_concurrency=50,
        proxies=[Proxy(url=proxy_url, downloads=proxy_override)],
    )
    proxied_manager = DownloadManager(config=global_cfg, proxy_url=proxy_url)
    try:
        proxied_manager.apply_config(proxy_cfg)
        assert proxied_manager.semaphore.limit == 5
        assert proxied_manager.head_semaphore.limit == 9
        assert (
            proxied_manager.get_domain_semaphore("https://cdn.example.com/a.mp4").limit
            == 3
        )
    finally:
        if proxied_manager._session_connector is not None:
            await proxied_manager._session_connector.close()


async def test_bulk_download_picks_up_raised_concurrency_mid_batch(tmp_path: Path) -> None:
    cfg = _config_with_limits(
        max_concurrency=1,
        per_domain_concurrency=4,
        head_concurrency=4,
    )
    manager = DownloadManager(config=cfg, session=object())  # type: ignore[arg-type]

    started: list[int] = []
    release = asyncio.Event()

    async def fake_download(item: DownloadItem) -> bool:
        started.append(item.media_id or 0)
        await release.wait()
        manager.completed += 1
        return True

    manager.download = fake_download  # type: ignore[method-assign]

    items = [
        DownloadItem(
            url=f"https://cdn.example.com/{i}.jpg",
            filename=f"{i}.jpg",
            directory=tmp_path,
            media_id=i,
        )
        for i in range(4)
    ]

    bulk_task = asyncio.create_task(manager.bulk_download(items, create_session=False))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert started == [0]

    # Raise max_concurrency from 1 -> 3 while bulk_download is running.
    manager.apply_config(
        _config_with_limits(
            max_concurrency=3,
            per_domain_concurrency=4,
            head_concurrency=4,
        )
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert started == [0, 1, 2]

    release.set()
    stats = await bulk_task
    assert started == [0, 1, 2, 3]
    assert stats["completed"] == 4


async def test_worker_config_reload_updates_bound_download_manager_and_unsubscribes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = Worker.__new__(Worker)
    worker.worker_id = "worker-test"
    worker.worker_count = 1
    worker.config = _config_with_limits(
        max_concurrency=4,
        per_domain_concurrency=2,
        head_concurrency=8,
    )
    worker._config_update_listeners = set()

    async def fake_populate(*args: Any, **kwargs: Any) -> bool:
        return True

    monkeypatch.setattr(worker, "_populate_user_manager", fake_populate)

    manager = DownloadManager(config=worker.config)
    domain_sem = manager.get_domain_semaphore("https://cdn.example.com/a.mp4")
    fake_context = SimpleNamespace(
        context={"subscribe_config_updates": worker.subscribe_config_updates}
    )

    async with bind_live_download_config(fake_context, manager):  # type: ignore[arg-type]
        fresh = _config_with_limits(
            max_concurrency=24,
            per_domain_concurrency=6,
            head_concurrency=32,
        )
        await worker._install_runtime_storage_config(fresh)
        assert manager.semaphore.limit == 24
        assert manager.file_semaphore.limit == 24
        assert manager.head_semaphore.limit == 32
        assert domain_sem.limit == 6

    # After exiting the task scope, subsequent reloads must not touch the finished manager.
    later = _config_with_limits(
        max_concurrency=2,
        per_domain_concurrency=1,
        head_concurrency=2,
    )
    await worker._install_runtime_storage_config(later)
    assert manager.semaphore.limit == 24
    assert len(worker._config_update_listeners) == 0
