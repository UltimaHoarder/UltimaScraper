"""Watched-performer lookups from WebSocket events run inside worker processes.

Workers run with the ``worker_reader`` database role, where the shared
``MultiSiteDatabaseManager`` refuses to build its writable managers
("worker_reader database managers must be read-only"). Every watched lookup
failed that way, so no watch download was ever queued. The lookup must read
through the worker's own read-only manager.
"""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from ultima_scraper_backend import websocket_actions
from ultima_scraper_backend.database import factory, task_admission
from ultima_scraper_backend.job_system.handlers.scrape import content as scrape_content

AUTH_ID = 900000001
PERFORMER_ID = 900000102


class _FakeSession:
    def __init__(self, users: dict[int, Any]) -> None:
        self.users = users

    def get(self, model: Any, key: int) -> Any:
        # The legacy ``ultima_scraper_db_archive.site.UserModel`` maps the same
        # table without a ``watched`` column; a lookup through it can never work.
        assert "watched" in model.__table__.columns, f"{model} has no watched column"
        return self.users.get(key)


class _FakeSiteManager:
    def __init__(self, users: dict[int, Any]) -> None:
        self.users = users
        self.sessions = 0

    @contextmanager
    def get_session(self):
        self.sessions += 1
        yield _FakeSession(self.users)


def _refuse_writable_manager(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Make the shared manager behave as it does under the worker_reader role."""
    attempts: list[str] = []

    def refuse(self: Any, site: str, *args: Any, **kwargs: Any) -> Any:
        attempts.append(site)
        raise ValueError("worker_reader database managers must be read-only")

    monkeypatch.setattr(factory.MultiSiteDatabaseManager, "get_or_create_manager", refuse)
    return attempts


def _watched_user() -> SimpleNamespace:
    return SimpleNamespace(id=PERFORMER_ID, username="watched_example", watched=True)


async def test_worker_lookup_reads_through_its_own_read_only_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts = _refuse_writable_manager(monkeypatch)
    site_db = _FakeSiteManager({PERFORMER_ID: _watched_user()})
    worker = SimpleNamespace(db_managers={"onlyfans": site_db}, database_writes=object())
    handler = websocket_actions.WebSocketActionHandler(worker)

    assert await handler._lookup_watched_user(PERFORMER_ID, "OnlyFans") == (
        True,
        "watched_example",
    )
    assert site_db.sessions == 1
    assert attempts == []


async def test_lookup_without_worker_managers_uses_the_shared_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    site_db = _FakeSiteManager({PERFORMER_ID: _watched_user()})
    requested: list[str] = []

    def shared(self: Any, site: str, *args: Any, **kwargs: Any) -> Any:
        requested.append(site)
        return site_db

    monkeypatch.setattr(factory.MultiSiteDatabaseManager, "get_or_create_manager", shared)
    handler = websocket_actions.WebSocketActionHandler(SimpleNamespace(database_writes=object()))

    assert await handler._lookup_watched_user(PERFORMER_ID, "onlyfans") == (
        True,
        "watched_example",
    )
    assert requested == ["onlyfans"]


async def test_worker_without_that_site_falls_back_to_the_shared_manager(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts = _refuse_writable_manager(monkeypatch)
    worker = SimpleNamespace(db_managers={"fansly": _FakeSiteManager({})}, database_writes=object())
    handler = websocket_actions.WebSocketActionHandler(worker)

    # The refusal is logged and treated as "not watched", never raised.
    assert await handler._lookup_watched_user(PERFORMER_ID, "onlyfans") == (False, None)
    assert attempts == ["onlyfans"]


async def test_worker_published_post_from_watched_performer_queues_download(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The whole WebSocket path in a worker, with only the real lookup left in."""
    from ultima_scraper_api import ContentType
    from ultima_scraper_backend.job_system.models import TaskType

    _refuse_writable_manager(monkeypatch)
    site_db = _FakeSiteManager({PERFORMER_ID: _watched_user()})
    worker = SimpleNamespace(db_managers={"onlyfans": site_db}, database_writes=object())
    handler = websocket_actions.WebSocketActionHandler(worker)

    author = SimpleNamespace(id=PERFORMER_ID, username="watched_example")

    async def get_post(post_id: int) -> SimpleNamespace:
        return SimpleNamespace(id=post_id, author=author, media=[SimpleNamespace(id=1)])

    author.get_post = get_post

    class _Authed:
        id = AUTH_ID

        def find_user(self, identifier: int) -> Any:
            return author if identifier == PERFORMER_ID else None

        async def get_user(self, identifier: int) -> Any:
            return self.find_user(identifier)

    async def fake_get_authed(source_id: Any, site_name: str) -> _Authed:
        return _Authed()

    async def not_paused() -> bool:
        return False

    async def fake_save(items: Any, user_id: int, content_type: str, **kwargs: Any) -> Any:
        return len(items), []

    submitted: list[dict[str, Any]] = []

    def fake_prepare_task_plan(**kwargs: Any) -> dict[str, Any]:
        submitted.append(kwargs)
        return kwargs["job_config"]

    monkeypatch.setattr(handler, "_get_authed_for_account", fake_get_authed)
    monkeypatch.setattr(handler, "_are_watches_paused", not_paused)
    monkeypatch.setattr(websocket_actions, "OnlyFansAuthModel", _Authed)
    monkeypatch.setattr(scrape_content, "save_content_to_db", fake_save)
    monkeypatch.setattr(task_admission, "prepare_task_plan", fake_prepare_task_plan)

    await handler._handle_post_published(
        {"id": "9000000013", "user_id": str(PERFORMER_ID)}, AUTH_ID, "user", "onlyfans"
    )

    assert len(submitted) == 1
    task = submitted[0]["tasks"][0]
    assert task.task_type == TaskType.DOWNLOAD
    assert task.content_type == ContentType.POSTS
    assert task.user_id == PERFORMER_ID
    assert task.user_username == "watched_example"
    assert task.auth_id == AUTH_ID
    assert task.payload.media_ids == [9000000013]
