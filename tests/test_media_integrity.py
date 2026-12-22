"""Damaged videos: finding them, and replacing them only with something better."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import shutil
import subprocess
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import ultima_scraper_db_archive
from aiohttp import web
from aiohttp.test_utils import TestServer
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text
from sqlmodel import Session

# Fixtures pytest resolves by name from this module.
from test_mps_manifest import postgres_engine
from ultima_scraper_backend.api.routes import media as media_module
from ultima_scraper_backend.config import UltimaScraperCollectionConfig
from ultima_scraper_backend.database import factory, file_checks
from ultima_scraper_backend.helpers import media_integrity
from ultima_scraper_backend.helpers.media_integrity import FileCheck, check_video
from ultima_scraper_backend.job_system import download_manager as download_module
from ultima_scraper_backend.job_system.download_manager import (
    DownloadItem,
    DownloadManager,
)
from ultima_scraper_backend.job_system.handlers import media_repair
from ultima_scraper_backend.job_system.handlers.download import (
    handler as download_handler,
)

__all__ = ["postgres_engine"]

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="needs ffmpeg"
)
MEDIA, ACCOUNT = 7, 20


def _encode(path: Path, *options: str) -> Path:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
         "testsrc2=duration=4:size=320x240:rate=25", *options, str(path)],
        check=True,
    )
    return path


def _packets(path: Path) -> list[dict[str, str]]:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "packet=pts_time,pos,size", "-of", "json", str(path)],
        check=True, capture_output=True, text=True,
    )
    return json.loads(result.stdout)["packets"]


def _damage(path: Path, packet: int = 50, junk: bytes = b"\xff") -> float:
    """Overwrite the start of one frame, as a bad drive would; the size stays."""
    frame = _packets(path)[packet]
    with path.open("r+b") as file:
        file.seek(int(frame["pos"]))
        file.write(junk * 16)
    return float(frame["pts_time"])


@pytest.fixture(scope="module")
def sound(tmp_path_factory) -> Path:
    if not shutil.which("ffmpeg"):
        pytest.skip("needs ffmpeg")
    return _encode(tmp_path_factory.mktemp("video") / "sound.mp4", "-c:v", "libx264", "-movflags", "+faststart")


@pytest.fixture
def video(sound, tmp_path) -> Path:
    return Path(shutil.copy(sound, tmp_path / "clip.mp4"))


# --- the checker -------------------------------------------------------------------


@needs_ffmpeg
def test_a_sound_video_is_ok_until_it_changes(video):
    check = check_video(video)
    assert check == FileCheck("ok", video.stat().st_size, video.stat().st_mtime_ns)
    assert check.holds_for(video)
    os.utime(video, ns=(0, 1))
    assert not check.holds_for(video)


@needs_ffmpeg
def test_damage_of_the_same_size_is_found_where_it_starts(video):
    size = video.stat().st_size
    at = _damage(video)
    check = check_video(video)
    assert (check.status, check.size, check.damaged_at_seconds) == ("damaged", size, at)


@needs_ffmpeg
@pytest.mark.parametrize("keep", [0.6, 0.0005])
def test_a_cut_off_video_is_damaged(video, keep):
    os.truncate(video, int(video.stat().st_size * keep))
    assert check_video(video).status == "damaged"


@needs_ffmpeg
@pytest.mark.parametrize("options", [("-c:v", "libx265", "-tag:v", "hvc1"), ("-c:v", "libx264", "-bf", "0")])
def test_other_sound_encodings_are_ok(tmp_path, options):
    assert check_video(_encode(tmp_path / "clip.mp4", *options)).status == "ok"


@needs_ffmpeg
def test_what_it_cannot_judge_is_unknown(video, tmp_path, monkeypatch):
    assert check_video(_encode(tmp_path / "old.mp4", "-c:v", "mpeg4")).status == "unknown"
    picture = tmp_path / "picture.jpg"
    picture.write_bytes(b"\xff\xd8")
    assert check_video(picture).status == "unknown"
    assert check_video(tmp_path / "gone.mp4") is None

    _damage(video)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert check_video(video).status == "unknown"


# --- downloads ---------------------------------------------------------------------


@pytest.fixture
def config():
    return UltimaScraperCollectionConfig()


async def test_a_video_that_arrives_damaged_is_downloaded_once_more(config, tmp_path, monkeypatch):
    manager = DownloadManager(config=config)
    target = tmp_path / "clip.mp4"
    item = DownloadItem(url="https://cdn.example.test/clip.mp4", filename="clip.mp4", directory=tmp_path)

    async def run(*checks: tuple[str, float | None]):
        left = list(checks)
        fetch = AsyncMock(side_effect=lambda *_: target.write_bytes(b"x") and target)
        monkeypatch.setattr(manager, "_download_to_workspace", fetch)
        monkeypatch.setattr(
            download_module, "check_video",
            lambda _path: FileCheck(left[0][0], 1, 1, left.pop(0)[1]),
        )
        return await manager._download_checked(item, 1, 1, target), fetch.await_count

    assert await run(("ok", None)) == (target, 1)
    assert await run(("unknown", None)) == (target, 1)
    assert await run(("damaged", 3.0), ("ok", None)) == (target, 2)
    # Broken in the same place twice is how the site has it: never thrown away.
    assert await run(("damaged", 3.0), ("damaged", 3.0)) == (target, 2)
    assert target.exists()
    assert await run(("damaged", 3.0), ("damaged", 9.0)) == (False, 2)
    assert not target.exists()


# --- repair, through the real downloader and an HTTP server ------------------------


@pytest.fixture
async def repair(video, config, tmp_path, monkeypatch):
    """A damaged file with a hard link, and a site serving ``served``."""
    served = Path(shutil.copy(video, tmp_path / "served.mp4"))
    _damage(video)
    os.utime(video, ns=(10**18, 10**18))
    linked = tmp_path / "Stories" / "clip.mp4"
    linked.parent.mkdir()
    os.link(video, linked)
    state = SimpleNamespace(status=200)

    async def serve(_request: web.Request) -> web.StreamResponse:
        if state.status != 200:
            return web.Response(status=state.status)
        return web.FileResponse(served)

    app = web.Application()
    app.router.add_get("/clip.mp4", serve)
    save = AsyncMock()
    monkeypatch.setattr(file_checks, "save_file_check", save)
    monkeypatch.setattr(download_handler, "resolve_proxy_url", lambda *_: None)
    monkeypatch.setattr(
        factory, "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(get_or_create_manager=lambda _site: None),
    )
    async with TestServer(app) as server:
        links = [str(server.make_url("/clip.mp4"))]
        monkeypatch.setattr(
            media_repair, "_load",
            lambda *_: media_repair._DamagedMedia(links, {1: video, 2: linked}),
        )

        async def run():
            before = video.read_bytes()
            result = await media_repair.repair_media(
                SimpleNamespace(user=SimpleNamespace(id=ACCOUNT)),
                SimpleNamespace(site="onlyfans", config=config, database_writes=object()),
                {"media_id": MEDIA, "filepath_id": 1},
            )
            if not result["repaired"]:
                assert video.read_bytes() == before
                assert video.samefile(linked)
            assert not list(tmp_path.rglob(".repair-*"))
            return result["reason"]

        yield SimpleNamespace(run=run, video=video, linked=linked, served=served, state=state, save=save, links=links)


@needs_ffmpeg
async def test_a_sound_copy_replaces_the_file_and_its_links(repair):
    assert await repair.run() is None
    assert repair.video.read_bytes() == repair.served.read_bytes()
    assert repair.video.samefile(repair.linked)
    assert repair.video.stat().st_mtime_ns == 10**18
    _writes, site, _media, ids, check = repair.save.await_args.args
    assert (site, sorted(ids), check.status) == ("onlyfans", [1, 2], "ok")
    assert check.holds_for(repair.video)


@needs_ffmpeg
async def test_anything_but_a_better_copy_leaves_the_file_alone(repair):
    good = repair.served.read_bytes()

    _damage(repair.served, packet=20)
    assert await repair.run() == "damaged_copy"

    repair.served.write_bytes(good)
    _encode(repair.served, "-c:v", "libx264", "-crf", "45")
    assert await repair.run() == "smaller_copy"

    repair.state.status = 403
    assert await repair.run() == "refused"
    repair.state.status = 404
    assert await repair.run() == "download_failed"
    repair.links.clear()
    assert await repair.run() == "no_link"
    repair.save.assert_not_awaited()


@needs_ffmpeg
async def test_a_file_the_site_has_broken_too_is_no_longer_called_damaged(repair):
    shutil.copyfile(repair.video, repair.served)
    assert await repair.run() == "same_on_site"
    assert repair.save.await_args.args[4].status == "unknown"


@needs_ffmpeg
async def test_a_file_that_is_fine_again_is_not_downloaded(repair):
    shutil.copyfile(repair.served, repair.video)
    repair.state.status = 500
    assert await repair.run() == "not_damaged"
    assert repair.save.await_args.args[4].status == "ok"


# --- the check endpoint ------------------------------------------------------------


@pytest.fixture
def endpoint(tmp_path, monkeypatch):
    file = tmp_path / "clip.mp4"
    file.write_bytes(b"x")
    stat = file.stat()
    checks = {"found": FileCheck("damaged", stat.st_size, stat.st_mtime_ns, 257.0), "runs": 0, "saved": None}

    def check(_path):
        checks["runs"] += 1
        return checks["found"]

    async def save(_writes, _site, _media, _ids, result):
        checks["saved"] = result

    media = SimpleNamespace(
        id=MEDIA, user_id=1, url="https://cdn.example.test/clip.mp4", media_urls=[], drm=False,
        filepaths=[SimpleNamespace(id=3, filepath=str(file), preview=False)],
    )
    session = contextmanager(lambda: (yield None))
    monkeypatch.setattr(media_module, "check_video", check)
    monkeypatch.setattr(media_module, "save_file_check", save)
    monkeypatch.setattr(media_module, "load_file_check", lambda _s, _id: checks["saved"])
    monkeypatch.setattr(media_module, "DatabaseWriteClient", lambda _redis: None)
    monkeypatch.setattr(
        media_module, "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(get_or_create_manager=lambda _s: SimpleNamespace(get_session=session)),
    )
    monkeypatch.setattr(
        media_module, "_get_site_media_resolution_context", lambda *_: SimpleNamespace(media=media)
    )
    monkeypatch.setattr(media_module, "_resolve_configured_media_file", AsyncMock(return_value=None))
    source = media_module._ContentSource
    monkeypatch.setattr(
        media_module, "_content_sources",
        lambda *_: [source("message", 1, 1, 20), source("post", 2, 1, 20), source("post", 2, 1, 30)],
    )
    submit = AsyncMock(return_value=SimpleNamespace(success=True, payload={"repaired": True, "reason": None}))
    media_module._media_repairs.clear()

    async def call():
        response = await media_module.check_media_file(
            "OnlyFans", MEDIA, config=None, backend=SimpleNamespace(redis=object()),
            backend_manager=SimpleNamespace(submit_worker_api_command=submit),
        )
        await asyncio.gather(*(task for _at, task in media_module._media_repairs.values()))
        return response

    yield SimpleNamespace(call=call, submit=submit, checks=checks, media=media, file=file)
    media_module._media_repairs.clear()


async def test_a_damaged_file_is_repaired_once_while_the_site_has_a_link(endpoint):
    response = await endpoint.call()
    assert (response.status, response.damaged_at_seconds, response.repairing) == ("damaged", 257.0, True)
    await endpoint.call()
    assert endpoint.checks["runs"] == 1
    endpoint.submit.assert_awaited_once()
    assert endpoint.submit.await_args.args == (
        "onlyfans", "repair_media", {"media_id": MEDIA, "filepath_id": 3}, 20,
    )


async def test_a_refused_link_is_tried_through_each_account_once(endpoint):
    endpoint.submit.return_value.payload = {"repaired": False, "reason": "refused"}
    await endpoint.call()
    assert [call.args[3] for call in endpoint.submit.await_args_list] == [20, 30]


async def test_nothing_is_repaired_without_a_link_or_damage(endpoint):
    endpoint.media.url = None
    response = await endpoint.call()
    assert (response.status, response.repairing) == ("damaged", False)

    endpoint.media.url = "https://cdn.example.test/clip.mp4"
    os.utime(endpoint.file, ns=(1, 1))
    endpoint.checks["found"] = FileCheck("ok", 1, 1)
    assert (await endpoint.call()).status == "ok"
    assert endpoint.checks["runs"] == 2

    endpoint.media.filepaths.clear()
    assert (await endpoint.call()).status == "missing"
    endpoint.submit.assert_not_awaited()


async def test_a_refresh_that_brings_a_link_starts_the_repair(endpoint):
    media_module._media_refreshes.clear()
    endpoint.submit.side_effect = [
        SimpleNamespace(success=True, message="", payload={"saved": True, "has_link": True}),
        SimpleNamespace(success=True, message="", payload={"repaired": True, "reason": None}),
    ]
    response = await media_module.refresh_media(
        "onlyfans", MEDIA, config=None, backend=SimpleNamespace(redis=object()),
        backend_manager=SimpleNamespace(submit_worker_api_command=endpoint.submit),
    )
    assert response.playable
    await asyncio.gather(*media_module._background_checks)
    await asyncio.gather(*(task for _at, task in media_module._media_repairs.values()))
    assert [call.args[1] for call in endpoint.submit.await_args_list] == ["refresh_content", "repair_media"]
    media_module._media_refreshes.clear()


# --- the table, in a temporary PostgreSQL ------------------------------------------


def test_checks_are_saved_replaced_and_deleted_with_their_path(postgres_engine):
    path = Path(ultima_scraper_db_archive.__file__).parent / (
        "migrations/alembic/versions/b7d3f0a6c2e8_add_file_checks.py"
    )
    spec = importlib.util.spec_from_file_location("add_file_checks", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    def run(step: str) -> None:
        with postgres_engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
            getattr(migration, step)()

    with postgres_engine.begin() as connection:
        for schema in migration.SCHEMAS:
            connection.execute(text(f"CREATE SCHEMA IF NOT EXISTS {schema}"))
            connection.execute(text(
                f"CREATE TABLE IF NOT EXISTS {schema}.filepaths (id serial PRIMARY KEY, media_id bigint, "
                "filepath varchar(255), preview bool DEFAULT false, downloaded bool DEFAULT false, "
                "created_at timestamptz DEFAULT now())"
            ))
        connection.execute(text("INSERT INTO onlyfans.filepaths (id, media_id, filepath) VALUES (901, 7, 'a'), (902, 7, 'b')"))
    run("upgrade")
    try:
        with Session(postgres_engine) as session:
            session.execute(text("SET search_path = onlyfans, public"))
            payload = {"filepath_ids": [901, 902, 999], "status": "damaged", "size": 5 * 10**9,
                       "mtime_ns": 1766361600123456789, "damaged_at_seconds": 257.13}
            assert file_checks.upsert_file_check(session, payload) == 2
            assert file_checks.load_file_check(session, 901) == FileCheck("damaged", 5 * 10**9, 1766361600123456789, 257.13)

            fixed = {**payload, "filepath_ids": [901], "status": "ok", "damaged_at_seconds": None}
            assert file_checks.upsert_file_check(session, fixed) == 1
            session.expire_all()
            assert file_checks.load_file_check(session, 901).status == "ok"
            session.execute(text("DELETE FROM filepaths WHERE id = 902"))
            session.expire_all()
            assert file_checks.load_file_check(session, 902) is None
            session.rollback()
    finally:
        run("downgrade")
    with postgres_engine.connect() as connection:
        assert connection.scalar(text("SELECT to_regclass('onlyfans.file_checks')")) is None


def test_the_check_is_the_module_downloads_use():
    assert download_module.check_video is media_integrity.check_video
