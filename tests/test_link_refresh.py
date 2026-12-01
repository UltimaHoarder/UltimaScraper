"""Files whose signed link expired, or that the CDN refused, get a fresh link
from the account instead of being skipped or failed."""

import base64
import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from aiohttp import web
from ultima_scraper_backend.config import UltimaScraperCollectionConfig
from ultima_scraper_backend.job_system.download_manager import DownloadItem, DownloadManager
from ultima_scraper_backend.job_system.handlers.download import link_refresh


def _signed(expires_at: float) -> str:
    policy = {"Statement": [{"Resource": "https://cdn2.onlyfans.com/files/a.jpg",
                             "Condition": {"DateLessThan": {"AWS:EpochTime": int(expires_at)}}}]}
    encoded = base64.b64encode(json.dumps(policy).encode()).decode().replace("+", "-").replace("=", "_").replace("/", "~")
    return f"https://cdn2.onlyfans.com/files/a.jpg?Policy={encoded}&Signature=x&Key-Pair-Id=k"


def _item(media_id: int, content_id: int, url: str = "https://cdn/old.jpg", *, drm: bool = False) -> DownloadItem:
    return DownloadItem(
        url=url,
        media_id=media_id,
        content_id=content_id,
        media_metadata=SimpleNamespace(drm=drm) if drm else None,  # type: ignore[arg-type]
    )


def _content(*media):
    return SimpleNamespace(media=[
        SimpleNamespace(id=media_id, canView=can_view, files=SimpleNamespace(full=SimpleNamespace(url=url), drm=None))
        for media_id, url, can_view in media
    ])


class _Account:
    def __init__(self, contents):
        self.contents = contents
        self.asked = []

    async def get_post(self, content_id):
        self.asked.append(("post", content_id))
        return self.contents[content_id]

    async def get_message_by_id(self, user_id, message_id):
        self.asked.append(("message", user_id, message_id))
        return self.contents[message_id]


def test_an_expired_link_is_recognised():
    assert link_refresh.link_expired(_item(1, 1, _signed(time.time() - 60)))
    assert not link_refresh.link_expired(_item(1, 1, _signed(time.time() + 3600)))


@pytest.mark.asyncio
async def test_a_posts_files_take_fresh_links_from_the_account():
    account = _Account({10: _content((1, "https://cdn/new-1.jpg", True), (2, "https://cdn/new-2.jpg", False))})
    items = [_item(1, 10), _item(2, 10), _item(3, 10, drm=True)]
    items[0].http_status = 403

    refreshed = await link_refresh.refresh_links(
        SimpleNamespace(user=account), performer_id=7, content_type="Posts", items=items
    )

    assert refreshed == 1
    assert items[0].url == "https://cdn/new-1.jpg" and items[0].http_status is None
    assert items[1].url == "https://cdn/old.jpg"  # locked: no link to take
    assert items[2].url == "https://cdn/old.jpg"  # DRM: signed through its manifest
    assert account.asked == [("post", 10)]  # once per content, not per file


@pytest.mark.asyncio
async def test_a_messages_files_are_fetched_from_the_performers_chat():
    account = _Account({55: _content((5, "https://cdn/new-5.jpg", True))})
    item = _item(5, 55)

    await link_refresh.refresh_links(SimpleNamespace(user=account), performer_id=7, content_type="Messages", items=[item])

    assert account.asked == [("message", 7, 55)] and item.url == "https://cdn/new-5.jpg"


@pytest.mark.asyncio
async def test_a_failed_refetch_or_another_content_type_changes_nothing():
    class Failing(_Account):
        async def get_post(self, content_id):
            raise RuntimeError("rate limited")

    item = _item(1, 10)
    assert await link_refresh.refresh_links(SimpleNamespace(user=Failing({})), performer_id=7, content_type="Posts", items=[item]) == 0
    assert await link_refresh.refresh_links(SimpleNamespace(user=_Account({})), performer_id=7, content_type="Stories", items=[item]) == 0
    assert item.url == "https://cdn/old.jpg"


@pytest.mark.asyncio
async def test_a_refused_part_stops_at_once_and_records_why(tmp_path: Path):
    requests = 0

    async def refuse(request):
        nonlocal requests
        requests += 1
        return web.Response(status=403)

    application = web.Application()
    application.router.add_get("/a.jpg", refuse)
    runner = web.AppRunner(application)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    try:
        manager = DownloadManager(config=UltimaScraperCollectionConfig())
        item = DownloadItem(
            url=f"http://127.0.0.1:{runner.addresses[0][1]}/a.jpg",
            filename="a.jpg",
            directory=tmp_path,
            media_id=1,
            size=100,
        )
        async with manager.session_scope():
            assert await manager.download_part(item, 0, 99, 0) == 2
    finally:
        await runner.cleanup()

    assert item.http_status == 403
    assert requests == 1  # not ten attempts a second apart
