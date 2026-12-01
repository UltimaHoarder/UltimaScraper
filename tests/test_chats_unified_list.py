from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import Column, MetaData, Table, create_engine
from sqlalchemy.pool import StaticPool
from ultima_scraper_backend.api.routes import chats as chats_module
from ultima_scraper_db_archive import (
    ContentMediaAssoModel,
    MediaModel,
    MessageModel,
    SubscriptionModel,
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
    for model in (
        UserModel,
        MessageModel,
        UserInfoModel,
        UserProfileMediaModel,
        SubscriptionModel,
        MediaModel,
        ContentMediaAssoModel,
    ):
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
    chats = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans").chats

    assert [(chat.auth_user_id, chat.id) for chat in chats] == [
        (AUTH_A, SHARED),
        (AUTH_B, ONLY_B),
        (AUTH_A, ONLY_A),
        (AUTH_B, SHARED),
    ]
    assert chats[0].last_message_text == "m5"
    assert chats[3].last_message_text == "m2"


def test_one_auth_lists_only_its_own_rows(engine) -> None:
    chats = chats_module._get_chats_from_db(engine, [AUTH_B], site="onlyfans").chats

    assert [(chat.auth_user_id, chat.id) for chat in chats] == [(AUTH_B, ONLY_B), (AUTH_B, SHARED)]


def test_unread_counts_come_from_the_last_sync_per_auth(engine) -> None:
    def chat(user_id: int, unread: int) -> SimpleNamespace:
        return SimpleNamespace(user=SimpleNamespace(id=user_id), __raw__={"unreadMessagesCount": unread})

    chats_module._remember_unread_counts("OnlyFans", AUTH_A, [chat(SHARED, 3), chat(ONLY_A, 0)])
    chats_module._remember_unread_counts("onlyfans", AUTH_B, [chat(SHARED, 2)])
    # A later sync replaces that auth's counts instead of adding to them.
    chats_module._remember_unread_counts("onlyfans", AUTH_B, [chat(ONLY_B, 1)])

    chats = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans").chats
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


def _insert(engine, table: str, rows: list[dict]) -> None:
    with engine.begin() as connection:
        connection.execute(Table(table, MetaData(), autoload_with=connection).insert(), rows)


def _pairs(page) -> list[tuple[int | None, int]]:
    return [(chat.auth_user_id, chat.id) for chat in page.chats]


ALL_PAIRS = [(AUTH_A, SHARED), (AUTH_B, ONLY_B), (AUTH_A, ONLY_A), (AUTH_B, SHARED)]


def test_pages_follow_on_from_the_offset_and_count_every_chat(engine) -> None:
    pages = [
        chats_module._get_chats_from_db(
            engine, [AUTH_A, AUTH_B], site="onlyfans", limit=3, offset=offset
        )
        for offset in (0, 3, 6)
    ]

    assert [_pairs(page) for page in pages] == [ALL_PAIRS[:3], ALL_PAIRS[3:], []]
    assert [page.total for page in pages] == [4, 4, 4]


def test_search_matches_the_partner_username_on_the_server(engine) -> None:
    page = chats_module._get_chats_from_db(
        engine,
        [AUTH_A, AUTH_B],
        site="onlyfans",
        filters=chats_module.ChatListFilters(search="USER3"),
    )

    assert _pairs(page) == [(AUTH_B, ONLY_B)]
    assert page.total == 1


def test_unread_only_keeps_the_chats_the_last_sync_counted(engine) -> None:
    chats_module._unread_counts[("onlyfans", AUTH_B, SHARED)] = 2
    unread = chats_module.ChatListFilters(unread_only=True)

    page = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans", filters=unread)
    assert _pairs(page) == [(AUTH_B, SHARED)]

    chats_module._unread_counts.clear()
    page = chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans", filters=unread)
    assert page.chats == [] and page.total == 0


def test_subscribed_means_that_auth_has_an_active_subscription(engine) -> None:
    _insert(
        engine,
        "subscriptions",
        [
            # AUTH_A is subscribed to SHARED, AUTH_B's subscription to it ran out.
            {"id": 1, "user_id": SHARED, "subscriber_id": AUTH_A, "active": True},
            {"id": 2, "user_id": SHARED, "subscriber_id": AUTH_B, "active": False},
            {"id": 3, "user_id": ONLY_B, "subscriber_id": AUTH_B, "active": True},
        ],
    )

    def listed(state: str) -> list[tuple[int | None, int]]:
        filters = chats_module.ChatListFilters(subscribed=state)
        return _pairs(
            chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans", filters=filters)
        )

    assert listed("include") == [(AUTH_A, SHARED), (AUTH_B, ONLY_B)]
    assert listed("exclude") == [(AUTH_A, ONLY_A), (AUTH_B, SHARED)]


def test_downloaded_means_all_of_the_chats_message_media_is_downloaded(engine) -> None:
    _insert(
        engine,
        "media",
        [
            {"id": 10, "user_id": SHARED, "downloaded": True},
            {"id": 11, "user_id": SHARED, "downloaded": False},
            {"id": 12, "user_id": ONLY_A, "downloaded": True},
            {"id": 13, "user_id": ONLY_B, "downloaded": True},
        ],
    )
    _insert(
        engine,
        "content_media_asso",
        [
            # (AUTH_A, SHARED): one of two downloaded. (AUTH_A, ONLY_A): all.
            # (AUTH_B, ONLY_B): all. (AUTH_B, SHARED): no media at all.
            {"id": 1, "message_id": 1, "media_id": 10},
            {"id": 2, "message_id": 5, "media_id": 11},
            {"id": 3, "message_id": 3, "media_id": 12},
            {"id": 4, "message_id": 4, "media_id": 13},
        ],
    )

    def listed(state: str) -> list[tuple[int | None, int]]:
        filters = chats_module.ChatListFilters(downloaded=state)
        return _pairs(
            chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans", filters=filters)
        )

    assert listed("include") == [(AUTH_B, ONLY_B), (AUTH_A, ONLY_A)]
    assert listed("exclude") == [(AUTH_A, SHARED), (AUTH_B, SHARED)]


def test_price_range_uses_the_partner_price_with_no_price_as_free(engine) -> None:
    _insert(
        engine,
        "user_infos",
        [
            {"id": 1, "user_id": SHARED, "price": 9.99},
            {"id": 2, "user_id": ONLY_A, "price": 0.0},
            # ONLY_B has no user info row and counts as free.
        ],
    )

    def listed(**prices: float) -> list[tuple[int | None, int]]:
        filters = chats_module.ChatListFilters(**prices)
        return _pairs(
            chats_module._get_chats_from_db(engine, [AUTH_A, AUTH_B], site="onlyfans", filters=filters)
        )

    assert listed(min_price=5) == [(AUTH_A, SHARED), (AUTH_B, SHARED)]
    assert listed(max_price=5) == [(AUTH_B, ONLY_B), (AUTH_A, ONLY_A)]
    assert listed(min_price=1, max_price=5) == []


@pytest.mark.asyncio
async def test_the_route_pages_with_has_more_and_next_offset(
    engine, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(chats_module, "_get_db_engine", lambda *_args: engine)
    monkeypatch.setattr(chats_module, "_get_auth_ids_for_site", lambda *_args: [AUTH_A, AUTH_B])
    monkeypatch.setattr(chats_module, "_sync_on_cooldown", lambda *_args: True)

    first = await chats_module.list_chats(
        site="onlyfans", auth_id=None, limit=3, offset=0, backend_manager=SimpleNamespace(),
    )
    last = await chats_module.list_chats(
        site="onlyfans", auth_id=None, limit=3, offset=3, backend_manager=SimpleNamespace(),
    )

    assert (len(first.chats), first.total, first.has_more, first.next_offset) == (3, 4, True, 3)
    assert (len(last.chats), last.total, last.has_more, last.next_offset) == (1, 4, False, None)


@pytest.mark.asyncio
async def test_later_pages_do_not_start_a_site_sync(
    engine, monkeypatch: pytest.MonkeyPatch,
) -> None:
    spawned: list[object] = []
    monkeypatch.setattr(chats_module, "_get_db_engine", lambda *_args: engine)
    monkeypatch.setattr(chats_module, "_get_auth_ids_for_site", lambda *_args: [AUTH_A])
    monkeypatch.setattr(chats_module, "_sync_on_cooldown", lambda *_args: False)
    monkeypatch.setattr(chats_module, "_active_chat_syncs", set())

    def fake_spawn(coro, **_kwargs):
        coro.close()
        spawned.append(coro)

    monkeypatch.setattr(chats_module, "spawn_background_task", fake_spawn)

    await chats_module.list_chats(
        site="onlyfans", auth_id=None, limit=1, offset=1, backend_manager=SimpleNamespace(),
    )
    assert spawned == []
    await chats_module.list_chats(
        site="onlyfans", auth_id=None, limit=1, offset=0, backend_manager=SimpleNamespace(),
    )
    assert len(spawned) == 1
