"""Playback order: the site, then the file on disk, then a refresh through the API."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from fastapi import HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import Column, MetaData, Table, create_engine, text
from sqlalchemy.pool import StaticPool
from sqlmodel import Session
from ultima_scraper_api.apis.onlyfans.classes.extras import ErrorDetails
from ultima_scraper_backend.api.routes import media as media_module
from ultima_scraper_backend.job_system.handlers import api_command
from ultima_scraper_backend.job_system.handlers.scrape import content as content_module
from ultima_scraper_db_archive import (
    ContentMediaAssoModel,
    MessageModel,
    PostModel,
    SubscriptionModel,
    UserAuthModel,
    UserModel,
)

CREATOR, BUYER, SUBSCRIBER, INACTIVE = 1, 20, 30, 40
MEDIA = 7
SOURCE = media_module._ContentSource


@pytest.fixture
def site_db(monkeypatch):
    """One media item in three messages and a post, without Postgres-only indexes."""
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    metadata, tables = MetaData(), {}
    for model in (
        UserModel, UserAuthModel, SubscriptionModel, MessageModel, PostModel,
        ContentMediaAssoModel,
    ):
        source = model.__table__
        tables[model] = Table(
            source.name,
            metadata,
            *[Column(c.name, c.type, primary_key=c.primary_key) for c in source.columns],
        )
    metadata.create_all(engine)
    accounts = (BUYER, SUBSCRIBER, INACTIVE)
    messages = {101: (SUBSCRIBER, False), 102: (BUYER, True), 103: (INACTIVE, True)}
    rows = {
        UserModel: [{"id": uid, "username": f"u{uid}"} for uid in (CREATOR, *accounts)],
        UserAuthModel: [
            {"id": uid, "user_id": uid, "site": "onlyfans", "active": uid != INACTIVE}
            for uid in accounts
        ],
        SubscriptionModel: [
            {"id": uid, "user_id": CREATOR, "subscriber_id": uid, "active": True}
            for uid in (SUBSCRIBER, INACTIVE)
        ],
        MessageModel: [
            {"id": mid, "user_id": CREATOR, "receiver_id": receiver, "paid": paid}
            for mid, (receiver, paid) in messages.items()
        ],
        PostModel: [{"id": 55, "user_id": CREATOR}],
        ContentMediaAssoModel: [
            *({"id": mid, "media_id": MEDIA, "message_id": mid, "post_id": None} for mid in messages),
            {"id": 9, "media_id": MEDIA, "message_id": None, "post_id": 55},
        ],
    }
    with engine.begin() as connection:
        for model, values in rows.items():
            connection.execute(tables[model].insert(), values)
    manager = SimpleNamespace(get_session=lambda: Session(engine))
    monkeypatch.setattr(
        media_module,
        "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(get_or_create_manager=lambda _site: manager),
    )
    return engine


def test_sources_are_active_accounts_that_bought_it_first(site_db):
    assert media_module._content_sources("onlyfans", MEDIA, CREATOR) == [
        SOURCE("message", 102, CREATOR, BUYER),
        SOURCE("message", 101, CREATOR, SUBSCRIBER),
        SOURCE("post", 55, CREATOR, SUBSCRIBER),
    ]
    assert media_module._content_sources("onlyfans", 999, CREATOR + 1) == []


def test_a_free_repost_comes_before_locked_content(site_db):
    with site_db.begin() as connection:
        connection.execute(text("UPDATE x_messages SET price = 45, paid = false"))
        connection.execute(text("UPDATE x_posts SET price = 45 WHERE id = 55"))
        connection.execute(text("INSERT INTO x_posts (id, user_id, price, paid, deleted) VALUES (54, :c, 0, false, false)"), {"c": CREATOR})
        connection.execute(text("INSERT INTO content_media_asso (id, media_id, post_id) VALUES (10, :m, 54)"), {"m": MEDIA})
    sources = media_module._content_sources("onlyfans", MEDIA, CREATOR)
    # The newest post is locked; the older one is free.
    assert sources[0] == SOURCE("post", 54, CREATOR, SUBSCRIBER)
    assert [source.kind for source in sources] == ["post", "message", "message"]

    # A repost the creator took down is no better than locked content.
    with site_db.begin() as connection:
        connection.execute(text("UPDATE x_posts SET deleted = true WHERE id = 54"))
    assert media_module._content_sources("onlyfans", MEDIA, CREATOR)[0].kind == "message"


# --- the stream route --------------------------------------------------------------


@pytest.fixture
def stream(monkeypatch, tmp_path):
    """Call the stream route for a media item with a link and a file."""
    file = tmp_path / "clip.mp4"
    file.write_bytes(b"local")
    media = SimpleNamespace(
        id=MEDIA, user_id=CREATOR, url="https://cdn.example.test/clip.mp4",
        media_urls=[], filepaths=[SimpleNamespace(filepath=str(file), preview=False)],
        drm_manifest=None, category="video", created_at=None,
    )
    context = SimpleNamespace(media=media, primary_content=("posts", 55))
    monkeypatch.setattr(
        media_module, "_get_site_media_resolution_context", lambda *_: context
    )
    monkeypatch.setattr(
        media_module,
        "_content_sources",
        lambda *_: [SOURCE("message", 102, CREATOR, BUYER), SOURCE("post", 55, CREATOR, SUBSCRIBER)],
    )
    proxy = AsyncMock(return_value=StreamingResponse(iter([b"remote"])))
    monkeypatch.setattr(media_module, "proxy_stream_url", proxy)

    async def call(**kwargs):
        return await media_module.stream_local_media(
            "OnlyFans", MEDIA, config=SimpleNamespace(), backend_manager=SimpleNamespace(), **kwargs
        )

    return SimpleNamespace(call=call, proxy=proxy, file=file, media=media)


async def test_the_site_comes_before_the_file(stream):
    response = await stream.call(range_header="bytes=5-")
    assert isinstance(response, StreamingResponse)
    assert stream.proxy.await_args.args[3] == BUYER
    assert stream.proxy.await_args.kwargs["range_header"] == "bytes=5-"


async def test_a_refused_link_is_tried_through_the_next_account_then_the_file(stream):
    stream.proxy.side_effect = HTTPException(status_code=403)
    response = await stream.call()
    assert isinstance(response, FileResponse)
    assert Path(response.path) == stream.file
    assert [call.args[3] for call in stream.proxy.await_args_list] == [BUYER, SUBSCRIBER, None]


async def test_remote_only_never_serves_the_file(stream):
    stream.proxy.side_effect = TimeoutError
    with pytest.raises(HTTPException) as raised:
        await stream.call(remote_only=True)
    assert raised.value.status_code == 404


async def test_the_sources_exclude_each_other(stream):
    with pytest.raises(HTTPException) as raised:
        await stream.call(remote_only=True, local_only=True)
    assert raised.value.status_code == 400


async def test_encrypted_drm_video_is_only_relayed_without_a_file(stream, monkeypatch):
    stream.media.url = None
    drm = AsyncMock(return_value=media_module._RemoteStreamCandidate(
        url="https://cdn.example.test/drm.mp4", auth_id=None, custom_cookies="policy"
    ))
    monkeypatch.setattr(media_module, "_resolve_drm_stream_candidate", drm)
    assert isinstance(await stream.call(), FileResponse)
    stream.proxy.assert_not_awaited()

    stream.file.unlink()
    monkeypatch.setattr(media_module, "_resolve_stored_media_file", AsyncMock(return_value=None))
    monkeypatch.setattr(media_module, "_resolve_configured_media_file", AsyncMock(return_value=None))
    assert isinstance(await stream.call(), StreamingResponse)


async def test_failures_never_log_the_signed_link(stream, caplog):
    stream.media.url = "https://cdn.example.test/clip.mp4?Signature=secret"
    stream.proxy.side_effect = RuntimeError("GET https://cdn.example.test/clip.mp4?Signature=secret")
    await stream.call()
    assert "failed" in caplog.text
    assert "secret" not in caplog.text


# --- the relay, against a real HTTP server -----------------------------------------


@pytest.fixture
async def cdn(monkeypatch):
    body = bytes(range(256)) * 40

    async def serve(request: web.Request) -> web.Response:
        assert request.headers["Accept-Encoding"] == "identity"
        requested = request.http_range
        if requested.start is None:
            return web.Response(body=body, headers={"Accept-Ranges": "bytes"})
        part = body[requested]
        return web.Response(
            status=206, body=part,
            headers={"Content-Range": f"bytes {requested.start}-{requested.start + len(part) - 1}/{len(body)}"},
        )

    app = web.Application()
    app.router.add_get("/clip.mp4", serve)
    monkeypatch.setattr(media_module, "validate_outbound_url", lambda *_a, **_k: None)
    monkeypatch.setenv("USR_MEDIA_PROXY_MAX_BYTES", "100")
    media_module._proxy_cache.clear()
    async with TestServer(app) as server:
        yield SimpleNamespace(url=str(server.make_url("/clip.mp4")), body=body)
    media_module._proxy_cache.clear()


async def _relay(url: str, **kwargs) -> tuple[StreamingResponse, bytes]:
    manager = SimpleNamespace(get_account_request_context=lambda *_: None)
    response = await media_module.proxy_stream_url(url, "onlyfans", manager, **kwargs)
    return response, b"".join([chunk async for chunk in response.body_iterator])


async def test_playback_seeks_and_has_no_size_limit(cdn):
    response, data = await _relay(cdn.url, playback=True)
    assert (response.status_code, data) == (200, cdn.body)

    # The whole file is cached now; a range must still answer with its part.
    response, data = await _relay(cdn.url, playback=True, range_header="bytes=1000-1999")
    assert (response.status_code, data) == (206, cdn.body[1000:2000])
    assert response.headers["content-range"] == f"bytes 1000-1999/{len(cdn.body)}"

    # And the part must not be cached as the whole.
    _response, data = await _relay(cdn.url, playback=True)
    assert data == cdn.body


# --- the refresh endpoint ----------------------------------------------------------


def _result(success=True, **payload):
    return SimpleNamespace(success=success, message="", payload=payload)


@pytest.fixture
def refresh(monkeypatch):
    media_module._media_refreshes.clear()
    submit = AsyncMock()
    sources = [SOURCE("message", 102, CREATOR, BUYER), SOURCE("post", 55, CREATOR, SUBSCRIBER)]
    monkeypatch.setattr(media_module, "_content_sources", lambda *_: sources)
    monkeypatch.setattr(
        media_module,
        "_get_site_media_resolution_context",
        lambda *_: SimpleNamespace(media=SimpleNamespace(user_id=CREATOR)),
    )
    # What a working link starts next is covered in test_media_integrity.
    monkeypatch.setattr(media_module, "_check_media_file", AsyncMock())
    monkeypatch.setattr(media_module, "_has_other_content", lambda *_: False)
    manager = SimpleNamespace(submit_worker_api_command=submit)

    async def call(site="OnlyFans"):
        response = await media_module.refresh_media(
            site, MEDIA, config=None, backend=None, backend_manager=manager
        )
        return response.status, response.playable

    yield SimpleNamespace(call=call, submit=submit, sources=sources)
    media_module._media_refreshes.clear()


async def test_a_refresh_stops_at_the_first_account_that_can_open_it(refresh):
    refresh.submit.side_effect = [
        _result(saved=False, has_link=False),
        _result(saved=True, has_link=True),
    ]
    assert await refresh.call() == ("refreshed", True)
    first, second = refresh.submit.await_args_list
    assert first.args == (
        "onlyfans", "refresh_content",
        {"kind": "message", "content_id": 102, "performer_id": CREATOR, "media_id": MEDIA},
        BUYER,
    )
    assert second.args[3] == SUBSCRIBER


async def test_repeated_refreshes_ask_the_site_once(refresh, monkeypatch):
    refresh.submit.return_value = _result(saved=True, has_link=True)
    answers = await asyncio.gather(*(refresh.call() for _ in range(5)))
    assert answers == [("refreshed", True)] * 5
    refresh.submit.assert_awaited_once()

    # Another API process asks on its own, but joins the same job.
    keys = []
    for now in (1000.0, 1100.0, 1300.0):
        monkeypatch.setattr(media_module.time, "time", lambda now=now: now)
        media_module._media_refreshes.clear()
        await refresh.call()
        keys.append(refresh.submit.await_args.kwargs["idempotency_key"])
    assert keys[0] == keys[1] != keys[2]


def _refused(reason):
    return _result(saved=False, has_link=False, reason=reason, code=None)


@pytest.mark.parametrize(
    ("answers", "status"),
    [
        (("deleted", "deleted"), "deleted"),
        (("deleted", "locked"), "locked"),
        (("locked", "deleted"), "locked"),
        (("deleted", "unclear"), "unclear"),
        (("signed_out", "deleted"), "signed_out"),
        (("locked", "signed_out"), "signed_out"),
        (("failed", "signed_out"), "failed"),
        (("something new", "deleted"), "unclear"),
    ],
)
async def test_the_reason_covers_every_source(refresh, answers, status):
    refresh.submit.side_effect = [_refused(reason) for reason in answers]
    assert await refresh.call() == (status, False)


async def test_a_failed_job_is_not_taken_for_a_deleted_post(refresh):
    refresh.submit.side_effect = [_refused("deleted"), _result(success=False)]
    assert await refresh.call() == ("failed", False)


async def test_deleted_needs_every_place_the_media_is_in(refresh, monkeypatch):
    asked = []
    monkeypatch.setattr(
        media_module, "_has_other_content", lambda *args: asked.append(args) or True
    )
    refresh.submit.return_value = _refused("deleted")
    assert await refresh.call() == ("locked", False)
    assert asked == [("onlyfans", MEDIA, {("message", 102), ("post", 55)})]


def test_other_content_is_any_post_or_message_not_tried(site_db):
    places = {("message", 101), ("message", 102), ("message", 103), ("post", 55)}
    assert not media_module._has_other_content("onlyfans", MEDIA, places)
    for place in places:
        assert media_module._has_other_content("onlyfans", MEDIA, places - {place})


async def test_locked_content_and_busy_workers_and_no_account(refresh):
    refresh.submit.return_value = _refused("locked")
    assert await refresh.call() == ("locked", False)

    # A job from before reasons were recorded.
    media_module._media_refreshes.clear()
    refresh.submit.return_value = _result(saved=False, has_link=False)
    assert await refresh.call() == ("unclear", False)

    media_module._media_refreshes.clear()
    refresh.submit.reset_mock()
    refresh.submit.return_value = _result(success=False, pending=True)
    assert await refresh.call() == ("failed", False)
    refresh.submit.assert_awaited_once()

    media_module._media_refreshes.clear()
    refresh.submit.reset_mock()
    refresh.sources.clear()
    assert await refresh.call() == ("no_account", False)
    assert await refresh.call("loyalfans") == ("unsupported", False)
    refresh.submit.assert_not_awaited()


# --- the worker command ------------------------------------------------------------


def _command(monkeypatch, *, link: str | None, item_id: int = MEDIA):
    content = SimpleNamespace(id=102, media=[SimpleNamespace(id=item_id)])
    monkeypatch.setattr(
        "ultima_scraper_backend.database.write_executor.serialize_content_write_item",
        lambda *_a, **_k: {"media": [{"id": item_id, "url": link, "drm": False}]},
    )
    save = AsyncMock(return_value=(1, []))
    monkeypatch.setattr(content_module, "save_content_to_db", save)
    account = SimpleNamespace(
        id=BUYER,
        get_post=AsyncMock(return_value=content),
        lookup_post=AsyncMock(return_value=content),
        lookup_message=AsyncMock(return_value=content),
    )

    async def run(kind="message", site="onlyfans", **authed):
        return await api_command._refresh_content(
            SimpleNamespace(user=account, **authed),
            SimpleNamespace(site=site, worker_id="w", database_writes=object()),
            {"kind": kind, "content_id": 102, "performer_id": CREATOR, "media_id": MEDIA},
        )

    return SimpleNamespace(run=run, save=save, account=account, content=content)


async def test_the_worker_fetches_once_and_saves(monkeypatch):
    command = _command(monkeypatch, link="https://cdn.example.test/new.mp4")
    assert await command.run() == {"saved": True, "has_link": True}
    command.account.lookup_message.assert_awaited_once_with(CREATOR, 102)
    assert command.save.await_args.args[:3] == ([command.content], CREATOR, "message")
    assert command.save.await_args.kwargs["auth_user_id"] == BUYER

    assert await command.run("post") == {"saved": True, "has_link": True}
    command.account.lookup_post.assert_awaited_once_with(102)

    assert await command.run("post", site="fansly") == {"saved": True, "has_link": True}
    command.account.get_post.assert_awaited_once_with(102)


async def test_fansly_messages_come_from_the_creators_chat(monkeypatch):
    command = _command(monkeypatch, link="https://cdn.example.test/new.mp4")
    creator = SimpleNamespace(get_message_by_id=AsyncMock(return_value=command.content))
    get_user = AsyncMock(return_value=creator)
    assert (await command.run(site="fansly", get_user=get_user))["saved"]
    creator.get_message_by_id.assert_awaited_once_with(102)


@pytest.mark.parametrize(
    ("link", "item_id", "reason"),
    [(None, MEDIA, "locked"), ("https://cdn.example.test/x", 8, "unclear")],
)
async def test_the_worker_keeps_what_is_stored_when_the_media_is_locked(
    monkeypatch, link, item_id, reason
):
    command = _command(monkeypatch, link=link, item_id=item_id)
    assert await command.run() == {
        "saved": False, "has_link": False, "reason": reason, "code": None
    }
    command.save.assert_not_awaited()


@pytest.mark.parametrize(
    ("code", "reason"),
    [
        (404, "deleted"), (403, "locked"), (401, "signed_out"), (400, "unclear"),
        (0, "failed"), (429, "failed"), (503, "failed"),
    ],
)
@pytest.mark.parametrize("kind", ["post", "message"])
async def test_the_worker_says_what_the_site_answered(monkeypatch, kind, code, reason):
    command = _command(monkeypatch, link="https://cdn.example.test/new.mp4")
    error = ErrorDetails({"code": code, "message": "no"})
    command.account.lookup_post.return_value = error
    command.account.lookup_message.return_value = error
    assert await command.run(kind) == {
        "saved": False, "has_link": False, "reason": reason, "code": code
    }
    command.save.assert_not_awaited()


async def test_the_worker_when_content_is_missing_or_empty(monkeypatch):
    command = _command(monkeypatch, link="https://cdn.example.test/new.mp4")
    command.account.lookup_message.return_value = None
    assert (await command.run("message"))["reason"] == "deleted"
    command.account.get_post.return_value = None
    assert (await command.run("post", site="fansly"))["reason"] == "unclear"
    command.account.lookup_post.return_value = SimpleNamespace(id=102, media=[])
    assert (await command.run("post"))["reason"] == "unclear"
