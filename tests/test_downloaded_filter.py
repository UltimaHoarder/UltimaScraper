from contextlib import nullcontext
from datetime import datetime, timezone
from types import SimpleNamespace

from fastapi import BackgroundTasks
import pytest
from sqlalchemy import create_engine, literal, text
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import CreateTable
from sqlmodel import Session
from ultima_scraper_db_archive import (
    SubscriptionModel,
    UserAuthModel,
    UserInfoModel,
    UserModel,
    UserProfileMediaModel,
)

from ultima_scraper_backend.api.routes.favourite_filters import favourite_filters
from ultima_scraper_backend.api.routes.subscriptions import list_subscriptions
from ultima_scraper_backend.api.routes.users import list_users
from ultima_scraper_backend.services import favourites_service


def test_favourite_filters_and_sql_for_downloaded():
    assert favourite_filters(downloaded="none") == {}
    assert favourite_filters(downloaded="include") == {"downloaded": "include"}
    assert favourite_filters(downloaded="exclude") == {"downloaded": "exclude"}

    include_where, _ = favourites_service.filters(
        "onlyfans", "user", "", {"downloaded": "include"}
    )
    assert "(c.downloaded_at IS NOT NULL OR i.downloaded_at IS NOT NULL)" in include_where

    exclude_where, _ = favourites_service.filters(
        "onlyfans", "user", "", {"downloaded": "exclude"}
    )
    assert "(c.downloaded_at IS NULL AND i.downloaded_at IS NULL)" in exclude_where

    post_where, _ = favourites_service.filters(
        "onlyfans", "post", "", {"downloaded": "include"}
    )
    assert "(u.downloaded_at IS NOT NULL OR i.downloaded_at IS NOT NULL)" in post_where


@pytest.fixture
def sqlite_users_and_subs_db(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with engine.begin() as conn:
        for model in (
            UserModel,
            UserInfoModel,
            UserAuthModel,
            SubscriptionModel,
            UserProfileMediaModel,
        ):
            conn.execute(CreateTable(model.__table__))
        now = datetime(2026, 1, 1, tzinfo=timezone.utc).replace(tzinfo=None)
    with Session(engine) as session:
        session.add_all(
            [
                UserModel(
                    id=1,
                    username="dl_user_col",
                    active=True,
                    performer=True,
                    ignored=False,
                    downloaded_at=now,
                    created_at=now,
                ),
                UserModel(
                    id=2,
                    username="dl_info_col",
                    active=True,
                    performer=True,
                    ignored=False,
                    downloaded_at=None,
                    created_at=now,
                ),
                UserModel(
                    id=3,
                    username="not_dl",
                    active=True,
                    performer=True,
                    ignored=False,
                    downloaded_at=None,
                    created_at=now,
                ),
                UserInfoModel(id=1, user_id=1, name="DL User", price=0.0, downloaded_at=None),
                UserInfoModel(id=2, user_id=2, name="DL Info", price=0.0, downloaded_at=now),
                UserInfoModel(id=3, user_id=3, name="Not DL", price=0.0, downloaded_at=None),
                UserAuthModel(
                    id=10, user_id=999, site="onlyfans", user_agent="test-agent", active=True
                ),
                SubscriptionModel(id=101, user_id=1, subscriber_id=999, active=True, created_at=now),
                SubscriptionModel(id=102, user_id=2, subscriber_id=999, active=True, created_at=now),
                SubscriptionModel(id=103, user_id=3, subscriber_id=999, active=True, created_at=now),
            ]
        )
        session.commit()

    class _FakeSiteDB:
        def get_session(self):
            return Session(engine)

    class _FakeManager:
        def get_or_create_manager(self, site_name: str):
            return _FakeSiteDB() if site_name == "onlyfans" else None

    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.subscriptions.MultiSiteDatabaseManager",
        _FakeManager,
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.subscriptions.favourites_service.user_expression",
        lambda _site: literal(False),
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.subscriptions.queue_cached_profile_refresh",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.users.MultiSiteDatabaseManager",
        _FakeManager,
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.users.favourites_service.user_states",
        lambda *_args, **_kwargs: set(),
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.users.queue_cached_profile_refresh",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(
        "ultima_scraper_backend.api.routes.orders.create_orders_session",
        lambda: nullcontext(
            SimpleNamespace(
                exec=lambda *_a, **_kw: SimpleNamespace(all=lambda: []),
                query=lambda *_a, **_kw: SimpleNamespace(
                    filter=lambda *_f, **_fk: SimpleNamespace(all=lambda: [])
                ),
            )
        ),
    )
    yield engine
    engine.dispose()


def test_list_subscriptions_downloaded_filter(sqlite_users_and_subs_db):
    base_kwargs = dict(
        site="onlyfans",
        search=None,
        search_description=None,
        active_only=False,
        active="none",
        auth_id=None,
        sex=None,
        order_by="id",
        order_dir="desc",
        limit=100,
        offset=0,
    )
    included = list_subscriptions(BackgroundTasks(), **base_kwargs, downloaded="include")
    assert included.success
    assert sorted(s.user_id for s in included.subscriptions) == [1, 2]
    assert included.total == 2

    excluded = list_subscriptions(BackgroundTasks(), **base_kwargs, downloaded="exclude")
    assert excluded.success
    assert [s.user_id for s in excluded.subscriptions] == [3]
    assert excluded.total == 1

    all_rows = list_subscriptions(BackgroundTasks(), **base_kwargs, downloaded="none")
    assert all_rows.success
    assert sorted(s.user_id for s in all_rows.subscriptions) == [1, 2, 3]
    assert all_rows.total == 3


@pytest.mark.asyncio
async def test_list_users_downloaded_filter(sqlite_users_and_subs_db):
    included = await list_users(BackgroundTasks(), site="onlyfans", downloaded_only=True, include_stats=True)
    assert included.success
    assert sorted(u.user_id for u in included.users) == [1, 2]
    assert included.total == 2

    excluded = await list_users(BackgroundTasks(), site="onlyfans", exclude_downloaded=True, include_stats=True)
    assert excluded.success
    assert [u.user_id for u in excluded.users] == [3]
    assert excluded.total == 1

    all_rows = await list_users(BackgroundTasks(), site="onlyfans", include_stats=True)
    assert all_rows.success
    assert sorted(u.user_id for u in all_rows.users) == [1, 2, 3]
    assert all_rows.total == 3
