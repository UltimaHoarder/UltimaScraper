"""A creator's preferred account, and the fixed order jobs pick accounts in."""

from __future__ import annotations

import importlib.util
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
import ultima_scraper_db_archive
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from sqlalchemy import Column, MetaData, Table, create_engine, text
from sqlalchemy.pool import StaticPool
from sqlmodel import Session
from ultima_scraper_backend.api.routes import jobs as jobs_module
from ultima_scraper_backend.api.routes import users as users_module
from ultima_scraper_backend.job_system.subscription_validation import (
    get_subscribed_auths,
)
from ultima_scraper_db_archive import SubscriptionModel, UserAuthModel, UserModel

CREATOR = 1
# Account site user ids. LATE runs longest, SOON next, OPEN has no end date.
LATE, SOON, OPEN, SAME, OFF = 500, 400, 300, 200, 600
EXPIRES = {
    LATE: datetime(2027, 6, 1, tzinfo=UTC),
    SOON: datetime(2027, 1, 1, tzinfo=UTC),
    OPEN: None,
    SAME: datetime(2027, 1, 1, tzinfo=UTC),
    OFF: datetime(2028, 1, 1, tzinfo=UTC),
}


@pytest.fixture
def engine():
    """Users, accounts and subscriptions without the Postgres-only indexes."""
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )
    metadata = MetaData()
    tables = {}
    for model in (UserModel, UserAuthModel, SubscriptionModel):
        source = model.__table__
        tables[source.name] = Table(
            source.name,
            metadata,
            *[Column(c.name, c.type, primary_key=c.primary_key) for c in source.columns],
        )
    metadata.create_all(engine)
    accounts = (LATE, SOON, OPEN, SAME, OFF)
    with engine.begin() as connection:
        connection.execute(
            tables["users"].insert(),
            [{"id": uid, "username": f"user{uid}"} for uid in (CREATOR, *accounts)],
        )
        connection.execute(
            tables["user_auths"].insert(),
            [
                {"id": index, "site": "onlyfans", "user_id": uid, "username": f"auth{uid}",
                 "user_agent": "ua", "active": uid != OFF}
                for index, uid in enumerate(accounts, start=1)
            ],
        )
        connection.execute(
            tables["subscriptions"].insert(),
            [
                {"id": index, "user_id": CREATOR, "subscriber_id": uid, "active": True,
                 "expires_at": EXPIRES[uid]}
                for index, uid in enumerate(accounts, start=1)
            ],
        )
    return engine


def _prefer(engine, auth_id: int | None) -> None:
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE users SET preferred_auth_id = :auth WHERE id = :id"),
            {"auth": auth_id, "id": CREATOR},
        )


def _order(engine) -> list[int]:
    with Session(engine) as session:
        return [s.auth_id for s in get_subscribed_auths(session, CREATOR)]


def _site_dbs(engine):
    site_db = SimpleNamespace(get_session=lambda: Session(engine))

    class _Manager:
        def get_or_create_manager(self, site_name: str):
            return site_db if site_name == "onlyfans" else None

    return _Manager()


@pytest.fixture
def routes(engine, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(users_module, "MultiSiteDatabaseManager", lambda: _site_dbs(engine))
    return engine


def test_without_a_preference_the_longest_subscription_comes_first(engine) -> None:
    # The inactive account is never offered; equal end dates go to the lowest id.
    assert _order(engine) == [LATE, SAME, SOON, OPEN]


def test_the_preferred_account_comes_first(engine) -> None:
    _prefer(engine, OPEN)

    assert _order(engine) == [OPEN, LATE, SAME, SOON]


def test_an_inactive_preferred_account_is_ignored(engine) -> None:
    _prefer(engine, OFF)

    assert _order(engine) == [LATE, SAME, SOON, OPEN]


@pytest.mark.asyncio
async def test_the_api_sets_and_clears_the_preference(routes) -> None:
    response = await users_module.set_preferred_auth(
        CREATOR, users_module.PreferredAuthRequest(auth_id=SOON), site="onlyfans",
    )
    assert response.auth_id == SOON

    eligible = await users_module.get_eligible_auths(CREATOR, site="onlyfans")
    assert [(a.auth_id, a.preferred) for a in eligible.auths] == [
        (SOON, True), (LATE, False), (SAME, False), (OPEN, False),
    ]

    response = await users_module.set_preferred_auth(
        CREATOR, users_module.PreferredAuthRequest(auth_id=None), site="onlyfans",
    )
    assert response.auth_id is None
    eligible = await users_module.get_eligible_auths(CREATOR, site="onlyfans")
    assert [(a.auth_id, a.preferred) for a in eligible.auths] == [
        (LATE, False), (SAME, False), (SOON, False), (OPEN, False),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("auth_id", [OFF, 999], ids=["inactive", "not-on-this-site"])
async def test_the_api_refuses_an_account_jobs_cannot_use(routes, auth_id: int) -> None:
    _prefer(routes, LATE)

    with pytest.raises(HTTPException) as refused:
        await users_module.set_preferred_auth(
            CREATOR, users_module.PreferredAuthRequest(auth_id=auth_id), site="onlyfans",
        )

    assert refused.value.status_code == 400
    assert _order(routes)[0] == LATE


@pytest.mark.asyncio
async def test_the_api_refuses_an_unknown_creator_or_site(routes) -> None:
    for user_id, site in ((12345, "onlyfans"), (CREATOR, "nosuchsite")):
        with pytest.raises(HTTPException) as refused:
            await users_module.set_preferred_auth(
                user_id, users_module.PreferredAuthRequest(auth_id=LATE), site=site,
            )
        assert refused.value.status_code == 404


@pytest.mark.asyncio
async def test_a_job_naming_no_account_uses_the_preferred_one(engine) -> None:
    _prefer(engine, OPEN)

    result = await jobs_module._build_task_from_payload(
        jobs_module.TaskPayload(
            task_type="scrape_user",
            params={"site": "OnlyFans", "user_id": CREATOR, "username": "user1",
                    "content_types": ["Posts"], "download_media": False},
        ),
        SimpleNamespace(multi_site_db_manager=_site_dbs(engine)),
    )

    assert isinstance(result, jobs_module.Task)
    assert result.auth_id == OPEN


# ── Migration ──────────────────────────────────────────────

postgres_fixtures = pytest.importorskip("test_mps_manifest")
postgres_engine = postgres_fixtures.postgres_engine

MIGRATION = (
    Path(ultima_scraper_db_archive.__file__).parent
    / "migrations/alembic/versions/e2b7d4a9c1f3_add_user_preferred_auth.py"
)
SITES = ("onlyfans", "fansly", "loyalfans", "privacy", "darkfans")


def _run_migration(connection, step: str) -> None:
    spec = importlib.util.spec_from_file_location("preferred_auth_" + MIGRATION.stem, MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with Operations.context(MigrationContext.configure(connection)):
        getattr(module, step)()


def _has_column(connection, schema: str) -> bool:
    return bool(
        connection.execute(
            text(
                "SELECT 1 FROM information_schema.columns WHERE table_schema = :schema"
                " AND table_name = 'users' AND column_name = 'preferred_auth_id'"
            ),
            {"schema": schema},
        ).scalar()
    )


def test_migration_adds_and_drops_the_column_on_every_site(postgres_engine) -> None:
    with postgres_engine.begin() as connection:
        for schema in SITES:
            connection.execute(text(f"CREATE SCHEMA IF NOT EXISTS {schema}"))
            connection.execute(text(f"DROP TABLE IF EXISTS {schema}.users"))
            connection.execute(text(f"CREATE TABLE {schema}.users (id bigint PRIMARY KEY)"))
            connection.execute(text(f"INSERT INTO {schema}.users VALUES (1)"))
    try:
        with postgres_engine.begin() as connection:
            _run_migration(connection, "upgrade")
        with postgres_engine.begin() as connection:
            assert all(_has_column(connection, schema) for schema in SITES)
            for schema in SITES:
                assert connection.execute(
                    text(f"SELECT preferred_auth_id FROM {schema}.users WHERE id = 1")
                ).scalar() is None

        with postgres_engine.begin() as connection:
            _run_migration(connection, "downgrade")
        with postgres_engine.begin() as connection:
            assert not any(_has_column(connection, schema) for schema in SITES)
    finally:
        with postgres_engine.begin() as connection:
            for schema in SITES:
                connection.execute(text(f"DROP TABLE IF EXISTS {schema}.users"))
