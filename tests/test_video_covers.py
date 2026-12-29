"""Covers saved next to a performer's videos while a scrape runs."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from test_streaming_scrape import _post, onlyfans_user
from ultima_scraper_api import ContentType
from ultima_scraper_backend.config import (
    DownloadPathSetup,
    Drive,
    UltimaScraperCollectionConfig,
)
from ultima_scraper_backend.job_system.drive_selection import UserDirectorySelection
from ultima_scraper_backend.job_system.handlers.scrape import content, covers
from ultima_scraper_backend.job_system.handlers.scrape import handler as scrape_handler
from ultima_scraper_backend.job_system.models import Job, Task, TaskRunContext, TaskType
from ultima_scraper_backend.job_system.payloads import ScrapeTaskPayload
from ultima_scraper_backend.offload.client import OffloadError
from ultima_scraper_backend.offload.remote import RemoteStore

__all__ = ["onlyfans_user"]

SIGNED = "Policy=abc&Signature=very-secret"
FOLDERS = "{site_name}/{first_letter}/{user_username}/{content_type}/{content_value}/{media_type}"


@pytest.fixture
async def site():
    """A CDN that serves covers and refuses ``/refused``."""
    state = SimpleNamespace(gets=[])

    async def serve(request):
        if request.path.startswith("/refused"):
            return web.Response(status=404)
        if request.method == "GET":
            state.gets.append(request.path)
        return web.Response(body=f"cover {request.path}".encode(), content_type="image/jpeg")

    app = web.Application()
    app.router.add_get("/{name:.*}", serve)
    async with TestServer(app) as server:
        state.url = lambda name: f"{server.make_url(name)}?{SIGNED}"
        yield state


def _video(media_id, site, *, cover="cover", **extra):
    return {
        "id": media_id,
        "type": "video",
        "canView": True,
        "createdAt": "2026-09-05T00:00:00+00:00",
        "files": {
            "full": {"url": site.url(f"/{media_id}.mp4")},
            "preview": {"url": site.url(f"/{cover}-{media_id}.jpg")},
        },
        **extra,
    }


@pytest.fixture
def scrape(onlyfans_user, site, tmp_path, monkeypatch):
    """Runs a posts scrape of the given posts, as the scrape task does."""
    config = UltimaScraperCollectionConfig()
    config.settings.download_setup = DownloadPathSetup(
        directory_format=Path(FOLDERS),
        filename_format=Path("{media_filename}.{media_ext}"),
        drives=[Drive(directories=[tmp_path / "library"], minimum_space=0)],
        save_video_covers=True,
    )
    (tmp_path / "library").mkdir()
    authed = onlyfans_user.get_authed()
    authed.username, authed.drm = "buyer", None
    authed.auth_details = SimpleNamespace(proxy_url=None)
    authed.api.config, authed.api.site_name = config, "OnlyFans"
    authed.api.get_site_settings = lambda: config.site_apis.onlyfans
    monkeypatch.setattr(
        "ultima_scraper_backend.job_system.handlers.download.handler.resolve_proxy_url", lambda *_: None
    )
    db_user = SimpleNamespace(username="seven", aliases=[])
    task = Task(
        site_name="OnlyFans",
        user_id=7,
        auth_id=99,
        content_type=ContentType.POSTS,
        task_type=TaskType.SCRAPE,
        payload=ScrapeTaskPayload(download_media=False),
    )
    context = TaskRunContext(
        job=Job(name="scrape", created_by="pytest", tasks=[task]),
        storage=SimpleNamespace(persist_task=AsyncMock()),
        previous_output=None,
        context={"config": config, "db_managers": {"onlyfans": SimpleNamespace(get_user=lambda _id: db_user)}},
    )

    async def submit(operation, payload, **_kwargs):
        return {"items_saved": len(payload.get("items", ())), "errors": []}

    async def run(posts, *, content_type=ContentType.POSTS):
        async def scraped(_url):
            return posts

        monkeypatch.setattr(onlyfans_user.scrape_manager, "scrape", scraped)
        async with covers.open_video_covers(context, task, authed, route_url=None) as saver:
            return await content.scrape_content_type(
                onlyfans_user,
                content_type,
                len(posts),
                auth_user_id=99,
                database_writes=SimpleNamespace(submit=submit),
                site="onlyfans",
                media_selection={"selection_id": "s", "job_id": "j", "task_id": "t", "site": "onlyfans", "auth_id": 99},
                covers=saver,
            )

    run.setup = config.settings.download_setup
    run.library = tmp_path / "library"
    run.db_user, run.task, run.context, run.authed = db_user, task, context, authed
    return run


def _files(folder: Path) -> list[str]:
    return sorted(path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file())


async def test_covers_land_beside_the_videos_named_by_media_id(scrape, site):
    paid = _post(2, price=9.99, isOpened=True, canViewMedia=True, media=[_video(22, site)])
    preview = _post(3, price=9.99, isOpened=False, canViewMedia=False, preview=[33], media=[_video(33, site)])
    photo = {**_video(12, site), "type": "photo"}
    locked = _video(13, site, canView=False)
    bare = _video(14, site)
    del bare["files"]["preview"]

    result = await scrape([_post(1, media=[_video(11, site), photo, locked, bare]), paid, preview])

    assert result[:2] == (3, 3)
    assert _files(scrape.library) == [
        "OnlyFans/S/seven/Posts/Free/Covers/11.jpg",
        "OnlyFans/S/seven/Posts/Paid/Covers/22.jpg",
        "OnlyFans/S/seven/Posts/Previews/Covers/33.jpg",
    ]
    saved = scrape.library / "OnlyFans/S/seven/Posts/Free/Covers/11.jpg"
    assert saved.read_bytes() == b"cover /cover-11.jpg"


async def test_nothing_is_fetched_while_the_setting_is_off(scrape, site):
    assert DownloadPathSetup().save_video_covers is False
    scrape.setup.save_video_covers = False
    assert (await scrape([_post(1, media=[_video(11, site)])]))[:2] == (1, 1)
    assert site.gets == [] and _files(scrape.library) == []


async def test_a_second_scrape_fetches_only_the_missing_covers(scrape, site):
    await scrape([_post(1, media=[_video(11, site)])])
    await scrape([_post(1, media=[_video(11, site)]), _post(2, media=[_video(22, site), _video(22, site)])])
    assert site.gets == ["/cover-11.jpg", "/cover-22.jpg"]


async def test_a_renamed_performer_keeps_their_folder(scrape, site):
    kept = scrape.library / "OnlyFans/O/oldname/Posts/Free/Videos/video.mp4"
    kept.parent.mkdir(parents=True)
    kept.write_bytes(b"video")
    scrape.db_user.aliases = [SimpleNamespace(username="oldname")]
    await scrape([_post(1, media=[_video(11, site)])])
    assert "OnlyFans/O/oldname/Posts/Free/Covers/11.jpg" in _files(scrape.library)


async def test_covers_sit_with_the_videos_when_folders_ignore_the_media_type(scrape, site):
    scrape.setup.directory_format = Path("{site_name}/{user_username}")
    await scrape([_post(1, media=[_video(11, site)])])
    assert _files(scrape.library) == ["OnlyFans/seven/11.jpg"]


async def test_a_refused_cover_fails_neither_the_scrape_nor_the_others(scrape, site, caplog):
    caplog.set_level(logging.DEBUG)
    result = await scrape([_post(1, media=[_video(11, site, cover="refused/x"), _video(12, site)])])
    assert result == (1, 1, [], [])
    assert _files(scrape.library) == ["OnlyFans/S/seven/Posts/Free/Covers/12.jpg"]
    assert "1 of 2 new video covers for user 7 were not saved" in caplog.text
    ours = [record.getMessage() for record in caplog.records if record.name.startswith("ultima")]
    assert ours and not [line for line in ours if "very-secret" in line]


async def test_no_drive_or_a_crash_does_not_fail_the_scrape(scrape, site, monkeypatch, caplog):
    monkeypatch.setattr(covers, "_cover_items", lambda *_: 1 / 0)
    assert await scrape([_post(1, media=[_video(11, site)])]) == (1, 1, [], [])
    assert "Could not save video covers for user 7: ZeroDivisionError" in caplog.text
    scrape.setup.drives = []
    assert await scrape([_post(1, media=[_video(11, site)])]) == (1, 1, [], [])


@pytest.mark.parametrize("site_name", ["loyalfans", "darkfans", "privacy", "fansly"])
def test_the_other_sites_give_their_covers(site_name):
    import importlib

    api = importlib.import_module(f"ultima_scraper_api.apis.{site_name}")
    owner = next(cls for cls in vars(api).values() if isinstance(cls, type) and "preview_url_picker" in vars(cls))
    item = owner.__new__(owner)
    link = "https://cdn.example/cover.webp?sig=1"
    media = {
        "id": 5, "type": "video", "canView": True, "createdAt": "2026-09-05T00:00:00+00:00",
        "preview_url": link, "thumbUrl": link,
    }
    vars(item).update(id=1, media=[media], price=0, text="", created_at="2026-09-05T00:00:00+00:00")
    found = covers._cover_metadata(item, ContentType.HIGHLIGHTS, 7, bought=False)
    if site_name == "fansly":  # gives no cover links yet
        assert found == []
        return
    assert [(cover.media_id, cover.urls) for cover in found] == [(5, [link])]
    assert found[0].content_metadata.api_type == "stories"
    assert covers.cover_filename(5, link) == "5.webp"


@pytest.mark.parametrize(
    ("url", "name"),
    [
        ("https://cdn/a.JPEG?x=.png", "5.jpeg"),
        ("https://cdn/thumb", "5.jpg"),
        ("https://cdn/video.mp4", "5.jpg"),
    ],
)
def test_cover_names(url, name):
    assert covers.cover_filename(5, url) == name


class _Owner:
    """The backend that keeps files, in memory."""

    def __init__(self):
        self.files, self.fail = {}, False

    async def file_state(self, *, root, path):
        body = self.files.get(f"{root}/{path}")
        return {"exists": body is not None, "size": None if body is None else len(body)}

    async def store(self, local, *, root, path):
        if self.fail:
            raise OffloadError("the owner is unreachable")
        self.files[f"{root}/{path}"] = local.read_bytes()
        return {"path": f"{root}/{path}"}


async def test_a_backend_without_drives_hands_covers_over(scrape, site, tmp_path, monkeypatch, caplog):
    owner = _Owner()
    mirror = tmp_path / "mirror"
    mirror.mkdir()
    remote = RemoteStore(
        client=owner,
        owner_root="/mnt/media",
        local_root=mirror,
        selection=UserDirectorySelection(
            root=mirror,
            performer_relative_path=Path("OnlyFans/S/seven"),
            directory_format=Path(FOLDERS),
            performer_username="seven",
            site_name="OnlyFans",
        ),
        kept_folders=[("/mnt/old", "OnlyFans/S/seven")],
    )

    @asynccontextmanager
    async def offload(*_):
        yield SimpleNamespace(destination=AsyncMock(return_value=remote))

    monkeypatch.setattr("ultima_scraper_backend.offload.remote.open_offload", offload)
    owner.files["/mnt/old/OnlyFans/S/seven/Posts/Free/Covers/10.jpg"] = b"kept elsewhere"
    posts = [_post(1, media=[_video(10, site), _video(11, site)])]

    owner.fail = True
    await scrape(posts)
    assert _files(mirror) == ["OnlyFans/S/seven/Posts/Free/Covers/11.jpg"]
    assert "hand-over to the storing backend failed" in caplog.text

    owner.fail = False
    await scrape(posts)  # sends the one left here, without fetching it again
    await scrape(posts)
    assert owner.files["/mnt/media/OnlyFans/S/seven/Posts/Free/Covers/11.jpg"] == b"cover /cover-11.jpg"
    assert _files(mirror) == [] and _files(scrape.library) == []
    assert site.gets == ["/cover-11.jpg"]


@pytest.mark.parametrize("enabled", [True, False])
async def test_both_kinds_of_scrape_get_the_cover_saver(scrape, onlyfans_user, monkeypatch, enabled):
    scrape.setup.save_video_covers = enabled
    scrape.authed.paid_content = []
    scrape.authed.cache = SimpleNamespace(paid_content=SimpleNamespace(deactivate=lambda: None))
    given = []

    async def far_enough(*_args, **kwargs):
        given.append(kwargs["covers"])
        raise RuntimeError("far enough")

    monkeypatch.setattr(scrape_handler, "scrape_paid_content_feed", far_enough)
    monkeypatch.setattr(scrape_handler, "scrape_content_type", far_enough)
    run = SimpleNamespace(
        task=scrape.task, context=scrape.context, worker_id="w", payload=scrape.task.payload, authed=scrape.authed,
        auth_id=99, max_items=None, site_key="onlyfans", user_id=7, content_type=ContentType.POSTS,
        resolved_route_url=None, database_writes=SimpleNamespace(submit=AsyncMock()), uses_guest_auth=False,
        task_proxy_routes=list, route_fields=lambda _routes: {}, publish_progress=AsyncMock(), persist_result=AsyncMock(),
    )
    with pytest.raises(RuntimeError, match="far enough"):
        await scrape_handler._run_paid_content_feed(run)
    with pytest.raises(RuntimeError, match="far enough"):
        await scrape_handler._scrape_listing_content(
            run, onlyfans_user, SimpleNamespace(scraped=None, saved=None),
            content_type_str="Posts", profile_posts_total_hint=None,
        )
    assert [isinstance(saver, covers.VideoCovers) for saver in given] == [enabled, enabled]


def test_a_settings_update_without_the_switch_leaves_it_alone():
    """Older pages save the download settings without knowing the switch."""
    from ultima_scraper_backend.api.routes import settings as settings_routes

    config = UltimaScraperCollectionConfig()
    for update, expected in (({"save_video_covers": True}, True), ({"text_length": 100}, True), ({"save_video_covers": False}, False)):
        request = settings_routes.SettingsUpdateRequest.model_validate({"download_setup": update})
        assert settings_routes._apply_settings_update_to_config(config, request) == ["download_setup"]
        assert config.settings.download_setup.save_video_covers is expected
