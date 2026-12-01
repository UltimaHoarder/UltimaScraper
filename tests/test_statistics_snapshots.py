"""Charts read a saved snapshot by default; Live recalculates and replaces it."""

import asyncio
from dataclasses import asdict, replace
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace

import pytest
from ultima_scraper_backend.services import statistics_snapshots as module
from ultima_scraper_backend.services.statistics_activity_service import (
    ActivityPoint,
    ActivitySiteSeries,
    ActivityStatistics,
)
from ultima_scraper_backend.services.statistics_snapshots import (
    StatisticsSnapshots as Snapshots,
)
from ultima_scraper_backend.services.statistics_snapshots import (
    activity_from_dict,
    activity_params,
)

PARAMS = activity_params(
    ["onlyfans"], "accounts", "month", "all", "join_date", None, None, None, None
)


def result(count: int, *, available: bool = True) -> ActivityStatistics:
    now = datetime.now(UTC).isoformat()
    return ActivityStatistics(
        "accounts",
        "month",
        "all",
        "join_date",
        now,
        now,
        now,
        [
            ActivitySiteSeries(
                "onlyfans",
                available,
                None,
                0,
                [ActivityPoint("2026-01-01T00:00:00+00:00", count)],
            )
        ],
    )


@pytest.fixture
def store(monkeypatch):
    """Snapshots kept in a dict instead of the archive."""
    rows: dict[str, SimpleNamespace] = {}

    def save(site, kind, key, params, chart):
        rows[key] = SimpleNamespace(
            bucket_date=datetime.fromisoformat(chart.calculated_at).date(),
            payload={"params": params, "result": asdict(chart)},
            user_id=params.get("user_id"),
            kind=kind,
        )

    monkeypatch.setattr(
        Snapshots, "_load_sync", staticmethod(lambda site, key: rows.get(key))
    )
    monkeypatch.setattr(Snapshots, "_save_sync", staticmethod(save))
    monkeypatch.setattr(
        Snapshots,
        "_stale_shared_sync",
        staticmethod(
            lambda site, before: [
                (row.kind, row.payload["params"])
                for row in rows.values()
                if row.user_id is None and row.bucket_date < before
            ]
        ),
    )
    return rows


def counter(*values):
    calls = []

    async def compute():
        calls.append(1)
        return result(values[min(len(calls), len(values)) - 1])

    return compute, calls


def first_count(chart: ActivityStatistics) -> int:
    return chart.sites[0].points[0].count


def test_first_view_calculates_once_then_reads_the_snapshot(store):
    compute, calls = counter(5, 9)

    first = asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", compute))
    again = asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", compute))

    assert len(calls) == 1
    assert first.source == again.source == "snapshot"
    assert first_count(again) == 5
    assert again.snapshot_date == datetime.now(UTC).date().isoformat()


def test_live_recalculates_and_replaces_the_snapshot(store):
    compute, calls = counter(5, 9)
    asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", compute))

    live = asyncio.run(Snapshots.serve("activity", PARAMS, "live", compute))
    after = asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", compute))

    assert live.source == "live" and live.snapshot_date is None
    assert first_count(live) == 9
    assert first_count(after) == 9
    assert len(calls) == 2


def test_an_earlier_days_snapshot_is_shown_while_it_rebuilds(store, monkeypatch):
    compute, _ = counter(5)
    asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", compute))
    key = Snapshots.series_key("activity", PARAMS)
    yesterday = datetime.now(UTC).date() - timedelta(days=1)
    store[key].bucket_date = yesterday

    async def fresh(kind, params):
        return result(7)

    monkeypatch.setattr(Snapshots, "compute", staticmethod(fresh))

    async def view_then_settle():
        shown = await Snapshots.serve("activity", PARAMS, "snapshot", compute)
        await asyncio.gather(*list(Snapshots._tasks))
        return shown

    shown = asyncio.run(view_then_settle())

    assert first_count(shown) == 5
    assert shown.snapshot_date == yesterday.isoformat()
    assert first_count(activity_from_dict(store[key].payload["result"])) == 7


def test_a_partial_result_is_not_saved(store):
    async def broken():
        return result(1, available=False)

    asyncio.run(Snapshots.serve("activity", PARAMS, "snapshot", broken))

    assert store == {}


def test_daily_rebuild_refreshes_shared_charts_but_not_profile_charts(
    store, monkeypatch
):
    profile = {**PARAMS, "metric": "posts", "user_id": 42}
    for params in (PARAMS, profile):
        compute, _ = counter(1)
        asyncio.run(Snapshots.serve("activity", params, "snapshot", compute))
    for row in store.values():
        row.bucket_date = date(2020, 1, 1)
    seen = []

    async def fresh(kind, params):
        seen.append(params)
        return result(3)

    monkeypatch.setattr(Snapshots, "compute", staticmethod(fresh))

    assert asyncio.run(Snapshots.rebuild_stale("onlyfans")) == 1
    assert seen == [PARAMS]


def test_saved_results_round_trip_through_json():
    chart = replace(result(4), source="snapshot", snapshot_date="2026-11-29")
    assert activity_from_dict(asdict(chart)) == chart


def test_multi_site_charts_live_in_the_first_site_by_name():
    assert Snapshots.home_site({"sites": ["onlyfans", "fansly"]}) == "fansly"
    assert module.StatisticsSnapshots.series_key("activity", PARAMS).startswith(
        "activity:"
    )


postgres_fixtures = pytest.importorskip("test_mps_manifest")
postgres_engine = postgres_fixtures.postgres_engine


@pytest.fixture
def archive(postgres_engine, monkeypatch):
    """A real ``statistics_series`` table in the onlyfans schema."""
    from sqlalchemy import event, text
    from sqlmodel import Session
    from ultima_scraper_db_archive import StatisticsSeriesModel

    with postgres_engine.begin() as connection:
        connection.execute(text("SET LOCAL search_path = onlyfans, public"))
        StatisticsSeriesModel.__table__.drop(connection, checkfirst=True)
        StatisticsSeriesModel.__table__.create(connection)

    class ArchiveSession(Session):
        pass

    @event.listens_for(ArchiveSession, "after_begin")
    def configure(session, transaction, connection):
        connection.execute(text("SET LOCAL search_path = onlyfans, public"))

    manager = SimpleNamespace(get_session=lambda: ArchiveSession(postgres_engine))
    monkeypatch.setattr(
        module,
        "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(get_or_create_manager=lambda site: manager),
    )
    return manager


def test_saving_twice_keeps_one_row_with_the_latest_chart(archive):
    key = Snapshots.series_key("activity", PARAMS)
    Snapshots._save_sync("onlyfans", "activity", key, PARAMS, result(1))
    Snapshots._save_sync("onlyfans", "activity", key, PARAMS, result(2))

    row = Snapshots._load_sync("onlyfans", key)

    assert row is not None
    assert first_count(activity_from_dict(row.payload["result"])) == 2
    assert row.payload["params"] == PARAMS
    assert row.bucket_date == datetime.now(UTC).date()
    assert Snapshots._stale_shared_sync(
        "onlyfans", row.bucket_date + timedelta(days=1)
    ) == [("activity", PARAMS)]
    assert Snapshots._stale_shared_sync("onlyfans", row.bucket_date) == []
