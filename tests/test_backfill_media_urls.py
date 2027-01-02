"""The backfill copies media.url to media_urls under the account it belongs to."""

from __future__ import annotations

import base64
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
import test_mps_manifest as postgres_fixtures
from sqlalchemy import Engine, event, text
from sqlalchemy.exc import OperationalError

from scripts.maintenance import backfill_media_urls as backfill

postgres_engine = postgres_fixtures.postgres_engine

CREATOR, SHARED, STRANGER = 2, 3, 4
OURS, OTHER, FAN, NOT_SAVED = 30, 31, 90, 555
NOW = datetime.now(UTC).replace(microsecond=0)
OLD, OLDER, SOON = NOW - timedelta(days=200), NOW - timedelta(days=300), NOW + timedelta(days=2)
Rows = dict[tuple[int, int], tuple[str, datetime | None, datetime, datetime]]


def policy(expires: datetime) -> str:
    condition = {"DateLessThan": {"AWS:EpochTime": int(expires.timestamp())}}
    raw = json.dumps({"Statement": [{"Condition": condition}]}).encode()
    encoded = base64.b64encode(raw).decode()
    return encoded.replace("+", "-").replace("=", "_").replace("/", "~")


def signed(name: str, expires: datetime = OLD, u: int | None = None) -> str:
    account = "" if u is None else f"u={u}&"
    return f"https://cdn.example.test/{name}?{account}Policy={policy(expires)}&Signature=s"


@pytest.fixture(scope="module")
def tables(postgres_engine: Engine) -> Engine:
    from ultima_scraper_db_archive.databases.ultima_archive.schemas.templates import (
        postgres_site as models,
    )

    with postgres_engine.begin() as connection:
        connection.execute(text("SET LOCAL search_path = onlyfans, management, public"))
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public"))
        for model in (
            models.UserAuthModel, models.SubscriptionModel, models.MediaModel,
            models.MediaUrlModel, models.DRMManifestModel, models.StoryModel, models.PostModel,
            models.MassMessageModel, models.MessageModel, models.ContentMediaAssoModel,
            models.BoughtContentModel,
        ):
            cast(Any, model.__table__).create(connection)
    return postgres_engine


@pytest.fixture
def archive(tables: Engine) -> Engine:
    with tables.begin() as connection:
        connection.execute(text("SET LOCAL search_path = onlyfans"))
        connection.execute(text("TRUNCATE users CASCADE"))
        for user in (CREATOR, SHARED, STRANGER, OURS, OTHER, FAN):
            connection.execute(text("INSERT INTO users(id) VALUES (:id)"), {"id": user})
        for index, user in enumerate((OURS, OTHER)):
            connection.execute(
                text(
                    "INSERT INTO user_auths(id, site, user_id, user_agent) "
                    "VALUES (:id, 'onlyfans', :user, '')"
                ),
                {"id": index + 1, "user": user},
            )
        # One account of ours and a fan follow the creator; both of ours follow SHARED.
        for index, (creator, subscriber) in enumerate(
            ((CREATOR, OURS), (CREATOR, FAN), (SHARED, OURS), (SHARED, OTHER))
        ):
            connection.execute(
                text("INSERT INTO subscriptions(id, user_id, subscriber_id) VALUES (:id, :c, :s)"),
                {"id": index + 1, "c": creator, "s": subscriber},
            )
    return tables


def add_media(engine: Engine, media_id: int, creator: int, url: str | None, drm: bool = False):
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO onlyfans.media(id, user_id, url, drm, created_at) "
                "VALUES (:id, :creator, :url, :drm, now())"
            ),
            {"id": media_id, "creator": creator, "url": url, "drm": drm},
        )


def add_message(engine: Engine, message_id: int, creator: int, receiver: int | None, media: int):
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO onlyfans.x_messages(id, user_id, receiver_id, created_at) "
                "VALUES (:id, :creator, :receiver, now())"
            ),
            {"id": message_id, "creator": creator, "receiver": receiver},
        )
        connection.execute(
            text("INSERT INTO onlyfans.content_media_asso(message_id, media_id) VALUES (:id, :m)"),
            {"id": message_id, "m": media},
        )


def add_row(engine: Engine, media: int, auth_id: int, url: str, expires_at: datetime | None):
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO onlyfans.media_urls(media_id, auth_id, url, expires_at, "
                "created_at, updated_at) VALUES (:m, :a, :url, :e, :old, :old)"
            ),
            {"m": media, "a": auth_id, "url": url, "e": expires_at, "old": OLDER},
        )


def saved(engine: Engine) -> Rows:
    with engine.connect() as connection:
        return {
            (row.media_id, row.auth_id): (row.url, row.expires_at, row.created_at, row.updated_at)
            for row in connection.execute(text("SELECT * FROM onlyfans.media_urls"))
        }


def media_urls_column(engine: Engine) -> list[Any]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, url FROM onlyfans.media ORDER BY id"))
        return [tuple(row) for row in rows]


def options(state: Path, apply: bool = True, **values: Any) -> backfill.Options:
    return backfill.Options(apply=apply, pause=0, state_dir=state, **values)


def run(engine: Engine, state: Path, apply: bool = True, **values: Any) -> dict[str, int]:
    values = {"receiver_rule": True} | values
    return dict(backfill.backfill_site(engine, "onlyfans", options(state, apply, **values)))


def add_one_of_each(engine: Engine) -> None:
    add_media(engine, 1, SHARED, signed("1", u=OTHER))
    add_media(engine, 2, SHARED, signed("2", u=NOT_SAVED))
    add_media(engine, 3, SHARED, signed("3"))
    add_message(engine, 1, SHARED, OTHER, media=3)
    add_media(engine, 4, CREATOR, signed("4"))
    add_media(engine, 5, SHARED, signed("5"))
    add_media(engine, 6, CREATOR, None)


# --- the rules -----------------------------------------------------------------------


def test_each_rule_names_the_account(archive: Engine, tmp_path: Path):
    add_one_of_each(archive)
    before = media_urls_column(archive)
    counts = run(archive, tmp_path)
    assert {key: row[0] for key, row in saved(archive).items()} == {
        (1, OTHER): signed("1", u=OTHER), (3, OTHER): signed("3"), (4, OURS): signed("4"),
    }
    assert {(row[1], row[2], row[3]) for row in saved(archive).values()} == {
        (OLD, backfill.BACKFILLED_AT, backfill.BACKFILLED_AT)
    }
    assert media_urls_column(archive) == before
    expected = {
        "links": 5, "u": 1, "receiver": 1, "only_account": 1, "inserted": 3,
        "skipped_unknown_u": 1, "skipped_no_account": 1,
    }
    assert counts | expected == counts
    assert (tmp_path / "onlyfans-only-account.csv").read_text() == f"4,{OURS}\n"
    assert (tmp_path / "onlyfans-receiver.csv").read_text() == f"3,{OTHER}\n"


def test_the_number_in_the_link_comes_first(archive: Engine, tmp_path: Path):
    add_media(archive, 1, CREATOR, signed("1", u=OTHER))
    add_message(archive, 1, CREATOR, OURS, media=1)
    # The link names an account we don't know, so nobody else gets it.
    add_media(archive, 2, CREATOR, signed("2", u=NOT_SAVED))
    add_message(archive, 2, CREATOR, OURS, media=2)
    # u=0 names no account; the other rules decide.
    add_media(archive, 3, CREATOR, signed("3", u=0))
    run(archive, tmp_path)
    assert saved(archive).keys() == {(1, OTHER), (3, OURS)}


@pytest.mark.parametrize(
    ("receivers", "account"),
    [((OTHER,), OTHER), ((OTHER, OTHER), OTHER), ((OURS, OTHER), None), ((OTHER, FAN), None),
     ((OTHER, None), None), ((FAN,), None), ((None,), None)],
)
def test_a_message_names_the_account_only_with_one_receiver(
    archive: Engine, tmp_path: Path, receivers: tuple[int | None, ...], account: int | None
):
    add_media(archive, 1, SHARED, signed("1"))
    for index, receiver in enumerate(receivers):
        add_message(archive, index + 1, SHARED, receiver, media=1)
    run(archive, tmp_path)
    assert saved(archive).keys() == ({(1, account)} if account else set())


def test_the_receiver_rule_is_off_unless_asked_for(archive: Engine, tmp_path: Path):
    assert not backfill.Options().receiver_rule
    # CREATOR's only account is the receiver too; that doesn't make it certain.
    for media_id, creator in ((1, SHARED), (2, CREATOR)):
        add_media(archive, media_id, creator, signed(str(media_id)))
        add_message(archive, media_id, creator, OURS, media=media_id)
    add_media(archive, 3, CREATOR, signed("3"))
    counts = run(archive, tmp_path, receiver_rule=False)
    assert saved(archive).keys() == {(3, OURS)}
    assert (counts["skipped_receiver"], counts["only_account"]) == (2, 1)
    assert not (tmp_path / "onlyfans-receiver.csv").exists()


@pytest.mark.parametrize("source", ["message", "purchase"])
def test_messages_and_purchases_count_for_the_only_account(
    archive: Engine, tmp_path: Path, source: str
):
    add_media(archive, 1, STRANGER, signed("1"))
    add_media(archive, 2, CREATOR, signed("2"))
    if source == "message":
        add_media(archive, 8, STRANGER, None)
        add_message(archive, 1, STRANGER, OTHER, media=8)
        add_media(archive, 9, CREATOR, None)
        add_message(archive, 2, CREATOR, OTHER, media=9)
    else:
        with archive.begin() as connection:
            for supplier in (STRANGER, CREATOR):
                connection.execute(
                    text("INSERT INTO onlyfans.bought_content(supplier_id, buyer_id) VALUES (:s, :b)"),
                    {"s": supplier, "b": OTHER},
                )
    run(archive, tmp_path)
    # STRANGER now has one account; CREATOR has two, so its link stays.
    assert saved(archive).keys() == {(1, OTHER)}


# --- rows that exist -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("incoming", "existing", "dated", "wins"),
    [(SOON, OLD, True, True), (OLD, OLDER, True, True), (OLD, OLDER, False, True),
     (OLDER, OLD, True, False), (SOON + timedelta(days=5), SOON, True, False),
     (None, OLD, True, False), (SOON, None, False, False)],
)
def test_the_accounts_row_keeps_the_later_link(
    archive: Engine, tmp_path: Path, incoming: datetime | None, existing: datetime | None,
    dated: bool, wins: bool,
):
    new = signed("new", incoming) if incoming else "https://cdn.example.test/new"
    old = signed("old", existing) if existing else "https://cdn.example.test/old"
    add_media(archive, 1, CREATOR, new)
    add_row(archive, 1, OURS, old, existing if dated else None)
    counts = run(archive, tmp_path)
    url, expires_at, created_at, updated_at = saved(archive)[1, OURS]
    assert url == (new if wins else old)
    assert expires_at == (incoming if wins else existing if dated else None)
    # A replaced link isn't a fresh one: its row keeps its dates.
    assert (created_at, updated_at) == (OLDER, OLDER)
    assert (counts["replaced_expired"], counts.get("kept_existing", 0)) == (wins, not wins)
    record = tmp_path / "onlyfans-replaced.csv"
    if wins:
        assert existing is not None
        assert record.read_text() == f"1,{OURS},{existing.isoformat()}\n"
    else:
        assert not record.exists()


def test_a_link_that_is_saved_already_is_not_saved_for_another_account(
    archive: Engine, tmp_path: Path
):
    add_media(archive, 1, CREATOR, signed("1"))
    add_row(archive, 1, OTHER, signed("1"), OLD)
    assert run(archive, tmp_path)["skipped_already_saved"] == 1
    assert saved(archive).keys() == {(1, OTHER)}


def test_another_accounts_row_stays_and_comes_first(archive: Engine, tmp_path: Path):
    add_media(archive, 1, CREATOR, signed("1"))
    add_row(archive, 1, OTHER, signed("other", OLDER), OLDER)
    run(archive, tmp_path)
    rows = saved(archive)
    assert rows.keys() == {(1, OURS), (1, OTHER)}
    assert rows[1, OURS][3] < rows[1, OTHER][3]


def test_a_manifest_expires_with_its_saved_policy(archive: Engine, tmp_path: Path):
    manifest = "https://cdn.example.test/a.mpd"
    add_media(archive, 1, CREATOR, manifest, drm=True)
    add_media(archive, 2, CREATOR, manifest)
    with archive.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO onlyfans.drm_manifest(media_id, dash_manifest, dash_policy) "
                "VALUES (1, :manifest, :policy)"
            ),
            {"manifest": manifest, "policy": policy(OLD)},
        )
    run(archive, tmp_path)
    assert {key: row[1] for key, row in saved(archive).items()} == {(1, OURS): OLD, (2, OURS): None}


# --- running it ----------------------------------------------------------------------


def test_a_dry_run_writes_nothing_and_counts_the_same(
    archive: Engine, tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    add_one_of_each(archive)
    add_media(archive, 7, CREATOR, signed("new", SOON))
    add_row(archive, 7, OURS, signed("old"), OLD)
    before = saved(archive)
    state = tmp_path / "state"
    dry = run(archive, state, apply=False, batch_size=2)
    assert saved(archive) == before
    assert not state.exists()
    assert dry == run(archive, state, batch_size=2)
    assert "cdn.example.test" not in capsys.readouterr().out


def test_a_rerun_changes_nothing(archive: Engine, tmp_path: Path):
    add_one_of_each(archive)
    run(archive, tmp_path / "first", batch_size=2)
    before = saved(archive)
    # The same position file, then a run from the start.
    run(archive, tmp_path / "first", batch_size=2)
    counts = run(archive, tmp_path / "second", batch_size=2)
    assert saved(archive) == before
    assert counts["skipped_already_saved"] == 3
    assert "inserted" not in counts


def test_it_continues_after_the_last_committed_batch(
    archive: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    for media_id in range(1, 7):
        add_media(archive, media_id, CREATOR, signed(str(media_id)))
    original, seen = backfill.run_batch, list[int | None]()

    def stop_in_the_third(connection: Any, site: str, accounts: Any, after: Any, opts: Any):
        batch = original(connection, site, accounts, after, opts)
        seen.append(after)
        if len(seen) == 3:
            raise KeyboardInterrupt
        return batch

    monkeypatch.setattr(backfill, "run_batch", stop_in_the_third)
    with pytest.raises(KeyboardInterrupt):
        run(archive, tmp_path, batch_size=2)
    assert {media for media, _ in saved(archive)} == {1, 2, 3, 4}
    counts = run(archive, tmp_path, batch_size=2)
    assert seen == [None, 2, 4, 4, 6]
    assert {media for media, _ in saved(archive)} == {1, 2, 3, 4, 5, 6}
    assert (counts["links"], counts["inserted"]) == (6, 6)


def test_a_limited_run_continues_later(archive: Engine, tmp_path: Path):
    for media_id in range(1, 5):
        add_media(archive, media_id, CREATOR, signed(str(media_id)))
    run(archive, tmp_path, batch_size=1, max_batches=2)
    assert {media for media, _ in saved(archive)} == {1, 2}
    run(archive, tmp_path, batch_size=1)
    assert {media for media, _ in saved(archive)} == {1, 2, 3, 4}


def test_a_scrape_during_the_batch_wins(
    archive: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    add_media(archive, 1, CREATOR, signed("1"))
    fresh = signed("fresh", SOON)
    raced = list[bool]()

    def scrape_first(_c: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        if statement.lstrip().startswith("INSERT INTO onlyfans.media_urls") and not raced:
            raced.append(True)
            add_row(archive, 1, OURS, fresh, SOON)

    waits = list[float]()
    monkeypatch.setattr(backfill.time, "sleep", waits.append)
    event.listen(archive, "before_cursor_execute", scrape_first)
    try:
        counts = run(archive, tmp_path)
    finally:
        event.remove(archive, "before_cursor_execute", scrape_first)
    assert raced
    assert saved(archive)[1, OURS][0] == fresh
    assert counts["kept_existing"] == 1


def test_it_waits_for_a_lock_only_briefly(
    archive: Engine, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    add_media(archive, 1, CREATOR, signed("1"))
    waits = list[float]()
    monkeypatch.setattr(backfill.time, "sleep", waits.append)
    with archive.begin() as blocker:
        blocker.execute(text("LOCK TABLE onlyfans.media_urls IN SHARE MODE"))
        with pytest.raises(OperationalError):
            run(archive, tmp_path, lock_timeout_ms=20)
    assert len(waits) == backfill.MAX_ATTEMPTS - 1
    assert run(archive, tmp_path)["inserted"] == 1
