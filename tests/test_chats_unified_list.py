from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import Column, MetaData, Table, create_engine
from sqlalchemy.pool import StaticPool
from ultima_scraper_backend.api.routes import chats as chats_module
from ultima_scraper_db_archive import (
    MessageModel,
    UserInfoModel,
    UserModel,
    UserProfileMediaModel,
)

AUTH_A = 100
AUTH_B = 200
SHARED = 1
ONLY_A = 2
ONLY_B = 3
START = datetime(2026, 11, 1, tzinfo=UTC)


@pytest.fixture
def engine():
    """The chat tables without the Postgres-only indexes and foreign keys."""
    # One shared connection, so the list read on a worker thread sees the rows.
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )
    metadata = MetaData()
    tables = {}
    for model in (UserModel, MessageModel, UserInfoModel, UserProfileMediaModel):
        source = model.__table__
        tables[source.name] = Table(
            source.name,
            metadata,
            *[Column(c.name, c.type, primary_key=c.primary_key) for c in source.columns],
        )
    metadata.create_all(engine)
    messages = [
        # (id, sender, receiver, minutes after START)
        (1, AUTH_A, SHARED, 1),
        (2, SHARED, AUTH_B, 2),
        (3, ONLY_A, AUTH_A, 3),
        (4, AUTH_B, ONLY_B, 4),
        (5, SHARED, AUTH_A, 5),
    ]
    with engine.begin() as connection:
        connection.execute(
            tables["users"].insert(),
            [{"id": uid, "username": f"user{uid}"} for uid in (AUTH_A, AUTH_B, SHARED, ONLY_A, ONLY_B)],
        )
        connection.execute(
            tables["x_messages"].insert(),
            [
                {"id": mid, "user_id": sender, "receiver_id": receiver, "text": f"m{mid}",
                 "created_at": START + timedelta(minutes=minutes)}
                for mid, sender, receiver, minutes in messages
            ],
        )
    return engine


@pytest.fixture(autouse=True)
def no_cached_unread(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(chats_module, "_unread_counts", {})


def test_each_auth_gets_its_own_row_for_a_shared_user(engine) -> None:
    chats = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans")

    assert [(chat.auth_user_id, chat.id) for chat in chats] == [
        (AUTH_A, SHARED),
        (AUTH_B, ONLY_B),
        (AUTH_A, ONLY_A),
        (AUTH_B, SHARED),
    ]
    assert chats[0].last_message_text == "m5"
    assert chats[3].last_message_text == "m2"


def test_one_auth_lists_only_its_own_rows(engine) -> None:
    chats = chats_module._get_chats_from_db(engine, [AUTH_B], site="onlyfans")

    assert [(chat.auth_user_id, chat.id) for chat in chats] == [(AUTH_B, ONLY_B), (AUTH_B, SHARED)]


def test_unread_counts_come_from_the_last_sync_per_auth(engine) -> None:
    def chat(user_id: int, unread: int) -> SimpleNamespace:
        return SimpleNamespace(user=SimpleNamespace(id=user_id), __raw__={"unreadMessagesCount": unread})

    chats_module._remember_unread_counts("OnlyFans", AUTH_A, [chat(SHARED, 3), chat(ONLY_A, 0)])
    chats_module._remember_unread_counts("onlyfans", AUTH_B, [chat(SHARED, 2)])
    # A later sync replaces that auth's counts instead of adding to them.
    chats_module._remember_unread_counts("onlyfans", AUTH_B, [chat(ONLY_B, 1)])

    chats = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans")
    unread = {(chat.auth_user_id, chat.id): chat.unread_count for chat in chats}
    assert unread == {(AUTH_A, SHARED): 3, (AUTH_B, ONLY_B): 1, (AUTH_A, ONLY_A): 0, (AUTH_B, SHARED): 0}
    assert chats_module._unread_totals("onlyfans", [AUTH_A, AUTH_B]) == {AUTH_A: 3, AUTH_B: 1}


@pytest.mark.asyncio
async def test_the_list_reports_unread_totals_for_every_listed_auth(
    engine, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(chats_module, "_get_db_engine", lambda *_args: engine)
    monkeypatch.setattr(chats_module, "_get_auth_ids_for_site", lambda *_args: [AUTH_A, AUTH_B])
    monkeypatch.setattr(chats_module, "_sync_on_cooldown", lambda *_args: True)
    chats_module._unread_counts[("onlyfans", AUTH_B, SHARED)] = 4

    response = await chats_module.list_chats(
        site="onlyfans", auth_id=None, limit=100, offset=0, backend_manager=SimpleNamespace(),
    )

    assert response.success is True
    assert len(response.chats) == 4
    assert response.unread_by_auth == {AUTH_A: 0, AUTH_B: 4}
