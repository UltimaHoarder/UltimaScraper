"""Media links are kept per account in media_urls, and media.url is the fallback."""

from __future__ import annotations

import base64
import json
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from urllib.parse import urlparse

import pytest
import test_mps_manifest as postgres_fixtures
from fastapi import HTTPException
from sqlalchemy import text
from sqlmodel import Session
from ultima_scraper_backend.api.routes import chats as chats_module
from ultima_scraper_backend.api.routes import files as files_module
from ultima_scraper_backend.api.routes import media as media_module
from ultima_scraper_backend.database.media_links import (
    is_link_expired,
    link_expiry,
    link_with_file_name,
)
from ultima_scraper_backend.job_system.handlers import media_repair
from ultima_scraper_backend.job_system.metadata_models import ContentMetadata
from ultima_scraper_backend.manager import BackendManager

postgres_engine = postgres_fixtures.postgres_engine

MEDIA = 7
NOW = datetime.now(UTC)
OLD, SOON = NOW - timedelta(days=200), NOW + timedelta(days=2)


def signed(name: str, expires: datetime) -> str:
    """A link in the form OnlyFans signs it."""
    policy = {
        "Statement": [
            {"Condition": {"DateLessThan": {"AWS:EpochTime": int(expires.timestamp())}}}
        ]
    }
    encoded = base64.b64encode(json.dumps(policy).encode()).decode()
    encoded = encoded.replace("+", "-").replace("=", "_").replace("/", "~")
    return f"https://cdn.example.test/{name}?Policy={encoded}&Signature=s"


def row(auth_id: int, url: str, updated_at: datetime = NOW, expires_at: datetime | None = None):
    return SimpleNamespace(
        id=auth_id, auth_id=auth_id, url=url, thumbnail_url=None,
        updated_at=updated_at, expires_at=expires_at,
    )


def media_with(url: str | None, *rows: Any, **values: Any) -> Any:
    fields = {"category": "video", "drm": False, "drm_manifest": None, "created_at": NOW}
    return SimpleNamespace(id=MEDIA, user_id=2, url=url, media_urls=list(rows), **fields | values)


# --- expiry --------------------------------------------------------------------------


def test_the_expiry_is_read_from_the_link():
    assert link_expiry(signed("a.mp4", SOON)) == SOON.replace(microsecond=0)
    assert link_expiry("https://cdn.example.test/a.mp4?Expires=1798012800") == datetime.fromtimestamp(
        1798012800, tz=UTC
    )
    for unknown in (
        None, "", "https://cdn.example.test/a.mp4", "https://cdn.example.test/a.mp4?Expires=soon",
        "https://cdn.example.test/a.mp4?Policy=broken", "https://[broken/a.mp4",
    ):
        assert link_expiry(unknown) is None


def test_a_row_without_a_date_expires_with_its_link():
    assert is_link_expired(signed("a.mp4", OLD), None)
    assert is_link_expired("https://cdn.example.test/a.mp4", OLD)
    assert not is_link_expired(signed("a.mp4", SOON), None)
    assert not is_link_expired("https://cdn.example.test/a.mp4", None)


# --- saving --------------------------------------------------------------------------


@pytest.fixture(scope="module")
def media_engine(postgres_engine):
    from ultima_scraper_db_archive.databases.ultima_archive.schemas.templates import (
        postgres_site as models,
    )

    with postgres_engine.begin() as connection:
        connection.execute(text("SET LOCAL search_path = onlyfans, management, public"))
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public"))
        for model in (
            models.MediaModel, models.MediaUrlModel, models.DRMManifestModel, models.StoryModel,
            models.PostModel, models.MassMessageModel, models.MessageModel,
            models.ContentMediaAssoModel,
        ):
            cast(Any, model.__table__).create(connection)
        connection.execute(text("INSERT INTO onlyfans.users(id) VALUES (2), (30), (31)"))
        connection.execute(
            text("INSERT INTO x_posts(id, user_id, created_at) VALUES (1, 2, now())")
        )
    return postgres_engine


@pytest.fixture
def archive(media_engine):
    with Session(media_engine) as session:
        session.execute(text("SET LOCAL search_path = onlyfans, management, public"))
        yield session
        session.rollback()


def _save(session: Session, url: str | None, auth_id: int | None) -> None:
    item = SimpleNamespace(
        id=MEDIA, type="video", url=url, size=1, duration=8, created_at=NOW, drm=False
    )
    content: Any = SimpleNamespace(
        media=[item], previews=[], created_at=NOW,
        url_picker=lambda media: urlparse(media.url) if media.url else None,
    )
    manager = BackendManager.__new__(BackendManager)
    assert manager._save_media_for_content(session, content, 2, 1, "post", auth_user_id=auth_id) == 1


def _saved(session: Session) -> dict[int, tuple[str, datetime | None]]:
    rows = session.execute(text("SELECT auth_id, url, expires_at FROM media_urls"))
    return {auth_id: (url, expires_at) for auth_id, url, expires_at in rows}


def test_each_account_keeps_its_own_link(archive):
    first, second, again = (signed(name, SOON) for name in ("a.mp4", "b.mp4", "c.mp4"))
    expiry = SOON.replace(microsecond=0)
    _save(archive, first, 30)
    _save(archive, second, 31)
    assert _saved(archive) == {30: (first, expiry), 31: (second, expiry)}
    _save(archive, again, 30)
    assert _saved(archive) == {30: (again, expiry), 31: (second, expiry)}


def test_locked_media_and_unknown_accounts_leave_the_links_alone(archive):
    link = signed("a.mp4", SOON)
    _save(archive, link, 30)
    before = _saved(archive)
    _save(archive, None, 30)
    _save(archive, None, 31)
    _save(archive, signed("b.mp4", SOON), None)
    _save(archive, signed("b.mp4", SOON), 999)
    assert _saved(archive) == before


def _media_url(session: Session) -> str | None:
    return session.execute(text("SELECT url FROM media WHERE id = :id"), {"id": MEDIA}).scalar_one()


def test_a_scrape_without_a_link_keeps_the_media_url(archive):
    # Media the first account can't view is still stored, without a link.
    _save(archive, None, 30)
    assert _media_url(archive) is None
    first, second = signed("a.mp4", SOON), signed("b.mp4", SOON)
    _save(archive, first, 30)
    assert _media_url(archive) == first
    _save(archive, None, 31)
    assert _media_url(archive) == first
    _save(archive, second, 31)
    assert _media_url(archive) == second


def test_updating_media_without_a_link_keeps_the_media_url(archive):
    from ultima_scraper_backend.database.base_manager import BaseDatabaseManager

    abstract = {name: lambda *_: None for name in BaseDatabaseManager.__abstractmethods__}
    manager = type("Manager", (BaseDatabaseManager,), abstract)("onlyfans")
    manager.ensure_connected = lambda: None
    link, values = signed("a.mp4", SOON), {"id": MEDIA, "user_id": 2, "created_at": NOW}
    for url, size, saved in ((None, 1, None), (link, 2, link), (None, 3, link)):
        media = manager.create_or_update_media(values | {"url": url, "size": size}, archive)
        assert (media.url, media.size) == (saved, size)


def test_media_is_found_by_any_accounts_link(archive, monkeypatch):
    _save(archive, signed("first.mp4", SOON), 30)
    _save(archive, signed("second.mp4", SOON), 31)
    archive.flush()
    site_db = SimpleNamespace(get_session=lambda: nullcontext(archive))
    monkeypatch.setattr(
        media_module, "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(get_or_create_manager=lambda _site: site_db),
    )
    # media.url holds the second link by now.
    for name in ("first.mp4", "second.mp4"):
        assert media_module.get_media_by_url("onlyfans", name).id == MEDIA
    with pytest.raises(HTTPException):
        media_module.get_media_by_url("onlyfans", "third.mp4")


@pytest.mark.parametrize("known", [False, True])
def test_a_message_loaded_in_chats_keeps_an_ordinary_link(known):
    link = signed("a.jpg", SOON)
    saved: list[Any] = []
    existing = SimpleNamespace(url="https://cdn.example.test/old.jpg", duration=1, size=1, drm=False)
    session: Any = SimpleNamespace(
        exec=lambda _s: SimpleNamespace(first=lambda: existing if known else None),
        add=lambda _row: None, flush=lambda: None,
        execute=lambda _s, rows: saved.extend(rows) or SimpleNamespace(close=lambda: None),
    )
    item = SimpleNamespace(
        id=MEDIA, type="photo", duration=0, created_at=NOW,
        files=SimpleNamespace(full=SimpleNamespace(url=link, size=1), drm=None),
    )

    def save() -> None:
        chats_module._save_media_to_db(
            session, item, 5, 2, site="onlyfans", authoritative_created_at=None, auth_id=30
        )

    save()
    assert saved == [{
        "media_id": MEDIA, "auth_id": 30, "url": link, "thumbnail_url": None,
        "expires_at": SOON.replace(microsecond=0),
    }]
    item.files.full.url = None
    save()
    assert len(saved) == 1


# --- playing -------------------------------------------------------------------------


def _candidates(media: Any) -> list[tuple[str, int | None]]:
    return [(item.url, item.auth_id) for item in media_module.iter_remote_stream_candidates(media)]


def test_the_player_tries_each_accounts_link_through_that_account():
    older, newer, last = (signed(name, SOON) for name in ("a.mp4", "b.mp4", "c.mp4"))
    rows = [row(30, older, NOW - timedelta(hours=2), SOON), row(31, newer, NOW, SOON)]
    assert _candidates(media_with(last, *rows)) == [(newer, 31), (older, 30), (last, 31)]
    # media.url is usually the newest account's link: it isn't tried twice.
    assert _candidates(media_with(newer, *rows)) == [(newer, 31), (older, 30)]


def test_an_old_row_without_a_date_loses_to_media_url():
    link = signed("new.mp4", SOON)
    assert _candidates(media_with(link, row(30, signed("old.mp4", OLD), OLD))) == [(link, 30)]


async def test_only_a_link_of_unknown_origin_goes_through_other_accounts(monkeypatch):
    sources = [SimpleNamespace(auth_id=40), SimpleNamespace(auth_id=41)]
    monkeypatch.setattr(media_module, "_content_sources", lambda *_a: sources)
    link = signed("a.mp4", SOON)

    async def accounts(media: Any) -> list[int | None]:
        found = await media_module._playable_remote_candidates("onlyfans", media)
        return [item.auth_id for item in found]

    assert await accounts(media_with(link, row(30, link))) == [30]
    assert await accounts(media_with(link)) == [40, 41, None]


async def test_a_missing_file_is_streamed_with_the_accounts_own_link(monkeypatch):
    asked: list[tuple[str, int | None]] = []

    async def stream(url, _site, _manager, auth_id=None):
        asked.append((url, auth_id))
        if auth_id == 31:
            raise HTTPException(status_code=403, detail="refused")
        return "stream"

    monkeypatch.setattr(media_module, "proxy_stream_url", stream)
    mine, other = signed("a.mp4", SOON), signed("b.mp4", SOON)
    media = media_with(None, row(30, mine, OLD), row(31, other))
    manager: Any = None
    assert await files_module._proxy_fallback(media, "OnlyFans", manager) == "stream"
    assert asked == [(other, 31), (mine, 30)]
    with pytest.raises(HTTPException) as refused:
        await files_module._proxy_fallback(media_with(None, row(31, other)), "OnlyFans", manager)
    assert refused.value.status_code == 403


def test_the_file_name_can_come_from_an_expired_link():
    old, link = signed("old.mp4", OLD), signed("new.mp4", SOON)
    assert link_with_file_name(media_with(None, row(30, old))) == old
    assert link_with_file_name(media_with(link, row(30, old))) == link
    assert link_with_file_name(media_with("https://cdn.example.test/x.mp4", row(30, link))) == link
    assert link_with_file_name(media_with(None)) is None


def test_a_repair_tries_the_accounts_own_link_first():
    mine, other = signed("a.mp4", SOON), signed("b.mp4", SOON)
    media = media_with(other, row(30, mine, OLD), row(31, other))
    session = SimpleNamespace(
        get=lambda _model, _id: media, exec=lambda _s: SimpleNamespace(all=list)
    )
    site_db = SimpleNamespace(get_session=lambda: nullcontext(session))
    assert media_repair._load(site_db, MEDIA, 30).links == [mine, other]
    assert media_repair._load(site_db, MEDIA, 31).links == [other]


async def test_a_repair_asks_an_account_with_a_link_first(monkeypatch):
    sources = [SimpleNamespace(auth_id=20), SimpleNamespace(auth_id=30)]
    monkeypatch.setattr(media_module, "_content_sources", lambda *_a: sources)
    monkeypatch.setattr(media_module, "_media_repairs", type(media_module._media_repairs)())
    run = AsyncMock()
    monkeypatch.setattr(media_module, "_run_repair", run)
    media = media_with(None, row(30, signed("a.mp4", SOON)))
    await media_module._start_repair("onlyfans", media, 3, cast(Any, None))
    assert run.call_args.args[4] == [30, 20]


# --- chats ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "rows", "shown_url", "streams"),
    [
        ("global", [(30, "mine"), (31, "other")], "mine", False),
        ("global", [(31, "other")], "global", False),
        ("global", [], "global", False),
        # Only another account has a link, so the stream uses that account.
        (None, [(31, "other")], None, True),
        (None, [], None, False),
    ],
)
def test_chats_show_the_chats_own_link(monkeypatch, url, rows, shown_url, streams):
    links = {name: signed(f"{name}.jpg", SOON) for name in ("mine", "other", "global")}
    media = media_with(
        url and links[url], *(row(auth_id, links[name]) for auth_id, name in rows),
        category="photo", duration=None, filepaths=[],
    )
    message = SimpleNamespace(
        id=5, user_id=2, receiver_id=30, text="", price=0, paid=None, liked=False,
        created_at=None, media=[media], media_count=1,
    )
    answers = iter([[message]])
    session = SimpleNamespace(exec=lambda _s: SimpleNamespace(all=lambda: next(answers, [])))
    monkeypatch.setattr(chats_module, "Session", lambda _engine: nullcontext(session))
    ((shown,), _more, _next) = chats_module._get_messages_from_db(object(), [30], 2, "onlyfans")
    (item,) = shown.media
    assert item.url == (shown_url and links[shown_url])
    assert item.local_url == (f"/api/v1/media/stream/onlyfans/{MEDIA}" if streams else None)


# --- downloading ---------------------------------------------------------------------


def _download_links(media: Any, auth_id: int | None) -> list[str]:
    content = SimpleNamespace(
        id=1, user_id=2, created_at=NOW, text="", price=0, paid=None, media=[media]
    )
    return ContentMetadata.from_db_record(
        content, content_type="posts", auth_id=auth_id
    ).medias[0].urls


def test_a_download_uses_its_accounts_link_then_media_url():
    mine, other, last = (signed(name, SOON) for name in ("a.mp4", "b.mp4", "c.mp4"))
    rows = [row(30, mine, NOW - timedelta(hours=2)), row(31, other)]
    assert _download_links(media_with(last, *rows), 30) == [mine, last]
    # Another account's link never comes before media.url.
    assert _download_links(media_with(last, *rows), 99) == [last, other, mine]
    assert _download_links(media_with(last, *rows), None) == [last, other, mine]
    assert _download_links(media_with(last), 30) == [last]


def test_a_download_skips_an_old_row_without_a_date():
    old, link = signed("old.mp4", OLD), signed("new.mp4", SOON)
    assert _download_links(media_with(link, row(30, old, OLD)), 30) == [link, old]
    # With nothing else, the download asks the site for a new link.
    assert _download_links(media_with(None, row(30, old, OLD)), 30) == [old]
