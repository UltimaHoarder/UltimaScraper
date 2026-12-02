"""Buying a PPV message from Chats queues the download of what it unlocked."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from ultima_scraper_backend.api.routes import chats
from ultima_scraper_backend.manager import _WorkerPoolAPIObject


def _worker_user(user_id: int, snapshot: dict[str, Any] | None = None) -> _WorkerPoolAPIObject:
    """The user the backend gets for a chat partner: an id, maybe a snapshot."""
    return _WorkerPoolAPIObject(
        SimpleNamespace(), "onlyfans", 7, "user", identifier=user_id, snapshot=snapshot
    )


class _Rows:
    def __init__(self, value: object) -> None:
        self.value = value

    def first(self) -> object:
        return self.value


class _Session:
    """Stands in for the archive session; answers the username lookup."""

    stored: dict[int, str] = {}

    def __init__(self, engine: object) -> None:
        self.engine = engine

    def __enter__(self) -> _Session:
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def exec(self, statement: Any) -> _Rows:
        user_id = statement.whereclause.right.value
        return _Rows(self.stored.get(user_id))

    def commit(self) -> None:
        return None


def test_a_worker_user_has_no_username_of_its_own() -> None:
    # Why the download was never queued: the username isn't a string here.
    assert not isinstance(getattr(_worker_user(42), "username", None), str)
    assert chats._resolve_ppv_username(_worker_user(42), 42, None, None) is None


def test_the_username_comes_from_the_archive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chats, "Session", _Session)
    monkeypatch.setattr(_Session, "stored", {42: "performer"})

    assert chats._resolve_ppv_username(_worker_user(42), 42, None, object()) == "performer"


def test_the_username_falls_back_to_the_message_sender() -> None:
    message = SimpleNamespace(fromUser={"id": 42, "username": "sender"})
    other_sender = SimpleNamespace(fromUser={"id": 7, "username": "me"})

    assert chats._resolve_ppv_username(_worker_user(42), 42, message, None) == "sender"
    assert chats._resolve_ppv_username(_worker_user(42), 42, other_sender, None) is None
    assert chats._resolve_ppv_username(_worker_user(42, {"username": "snap"}), 42, None, None) == "snap"


async def test_no_username_raises_instead_of_silently_skipping() -> None:
    with pytest.raises(chats.PPVDownloadNotQueued, match="username of user 42"):
        await chats._create_ppv_scrape_job("onlyfans", 7, 42, None, SimpleNamespace())


class _Message:
    id = 900
    price = 5
    canPurchase = True

    def __init__(self) -> None:
        self.bought = False

    async def buy_message(self) -> dict[str, Any]:
        self.bought = True
        return {}


def _backend(message: _Message) -> SimpleNamespace:
    user = SimpleNamespace(get_messages=_messages(message))
    auth = SimpleNamespace(id=7, find_user=lambda user_id: user)

    async def get_authed_session(site: str, auth_id: int) -> SimpleNamespace:
        return auth

    return SimpleNamespace(get_authed_session=get_authed_session, db_managers={})


def _messages(message: _Message):
    async def get_messages(**kwargs: Any) -> list[_Message]:
        return [message]

    return get_messages


async def test_buying_queues_the_download_under_the_archived_username(monkeypatch: pytest.MonkeyPatch) -> None:
    message = _Message()
    queued: list[dict[str, Any]] = []

    async def create_job(**kwargs: Any) -> str:
        queued.append(kwargs)
        return "job-1"

    monkeypatch.setattr(chats, "_create_ppv_scrape_job", create_job)
    monkeypatch.setattr(chats, "_get_db_engine", lambda manager, site: object())
    monkeypatch.setattr(chats, "Session", _Session)
    monkeypatch.setattr(_Session, "stored", {42: "performer"})

    response = await chats.buy_message("onlyfans", 42, 900, _backend(message), auth_id=7)

    assert message.bought
    assert response.success and response.download_job_id == "job-1" and response.download_error is None
    assert queued == [
        {"site": "onlyfans", "auth_id": 7, "user_id": 42, "username": "performer", "backend_manager": queued[0]["backend_manager"]}
    ]


async def test_a_purchase_says_when_its_download_was_not_queued(monkeypatch: pytest.MonkeyPatch) -> None:
    message = _Message()
    monkeypatch.setattr(chats, "_get_db_engine", lambda manager, site: None)

    response = await chats.buy_message("onlyfans", 42, 900, _backend(message), auth_id=7)

    assert message.bought and response.success
    assert response.download_job_id is None
    assert response.download_error == "Bought, but the download was not queued: the username of user 42 is unknown"
