"""Per-job media records for a hosted front end, attribution and the byte budget.

The SQL tests opt in with USR_TEST_WITH_POSTGRES=1: they migrate a fresh
database in the fixture's own throwaway cluster to head (e4a7c2f9b315 adds the
``management.job_media_*`` tables and ``management.job_download_budgets``).
"""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from itertools import count
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from sqlmodel import Session as SQLModelSession

import test_fresh_install_migrations as migrations
from ultima_scraper_backend.database import download_budget
from ultima_scraper_backend.database import job_media_access as records
from ultima_scraper_backend.database.base_manager import BaseDatabaseManager
from ultima_scraper_backend.database.media_selection import MediaSelectionStore
from ultima_scraper_backend.database.write_queue import DatabaseWriteOperation
from ultima_scraper_backend.job_system.handlers.download import streaming
from ultima_scraper_backend.job_system.job_builder import build_task
from ultima_scraper_backend.job_system.models import ContentType, TaskType

postgres_engine = migrations.postgres_engine
_ids = count(1_000)


def _id() -> int:
    return next(_ids)


# --------------------------------------------------------------- pure units


def _item(content_id, user_id, *media, created_at="2026-11-01T00:00:00+00:00"):
    return {"id": content_id, "user_id": user_id, "created_at": created_at, "media": list(media)}


def test_access_rows_keep_only_media_the_account_can_fetch():
    items = [
        _item(
            10,
            7,
            {"id": 1, "url": "https://cdn/1.jpg"},
            {"id": 2, "url": None, "drm_payload": {"dash_manifest": "m"}},
            {"id": 3, "url": None},  # locked: no URL, no manifest
        )
    ]
    rows = records.access_rows(items, "archived_posts")
    assert rows == [
        {"media_id": 1, "content_type": "archived_posts", "content_id": 10, "performer_id": 7},
        {"media_id": 2, "content_type": "archived_posts", "content_id": 10, "performer_id": 7},
    ]
    assert records.access_rows(items, "unknown") == []


def test_download_task_carries_the_job_byte_budget():
    task = build_task(
        TaskType.DOWNLOAD,
        site_name="OnlyFans",
        user_id=5,
        user_username="creator",
        content_type=ContentType.POSTS,
        auth_id=9,
        download_byte_budget=1234,
    )
    assert task.payload.download_byte_budget == 1234
    unlimited = build_task(
        TaskType.DOWNLOAD,
        site_name="OnlyFans",
        user_id=5,
        user_username="creator",
        content_type=ContentType.POSTS,
    )
    assert unlimited.payload.download_byte_budget is None
    with pytest.raises(ValueError):
        build_task(
            TaskType.DOWNLOAD,
            site_name="OnlyFans",
            user_id=5,
            user_username="creator",
            content_type=ContentType.POSTS,
            download_byte_budget=-1,
        )


def test_job_params_budget_fails_closed():
    from ultima_scraper_backend.api.routes.jobs import _download_byte_budget

    assert _download_byte_budget({}) is None
    assert _download_byte_budget({"download_byte_budget": None}) is None
    assert _download_byte_budget({"download_byte_budget": 5}) == 5
    assert _download_byte_budget({"download_byte_budget": "7"}) == 7
    assert _download_byte_budget({"download_byte_budget": -3}) == 0
    assert _download_byte_budget({"download_byte_budget": "lots"}) == 0
    assert _download_byte_budget({"download_byte_budget": True}) == 0


def _expand(monkeypatch, **extra):
    from ultima_scraper_backend.api.routes import jobs

    async def no_default_auth(**_kwargs):
        return None

    monkeypatch.setattr(jobs, "_resolve_default_scrape_auth_id", no_default_auth)
    payload = SimpleNamespace(
        task_type="scrape_and_download",
        params={"site": "OnlyFans", "user_id": 5, "username": "creator",
                "content_types": ["Posts", "Messages"], **extra},
    )
    return asyncio.run(jobs._build_task_from_payload(payload, SimpleNamespace()))


def test_a_budgeted_scrape_and_download_records_its_media(monkeypatch):
    tasks = _expand(monkeypatch, download_byte_budget=99)
    scrapes = [task for task in tasks if task.task_type == TaskType.SCRAPE]
    downloads = [task for task in tasks if task.task_type == TaskType.DOWNLOAD]
    assert len(scrapes) == len(downloads) == 2
    assert {task.payload.download_byte_budget for task in downloads} == {99}
    assert all(task.payload.record_media_access for task in scrapes)

    plain = _expand(monkeypatch)
    assert not any(
        getattr(task.payload, "record_media_access", False) for task in plain
    )
    assert {getattr(task.payload, "download_byte_budget", None) for task in plain} == {None}


class _Writer:
    def __init__(self, admitted=None):
        self.admitted = admitted
        self.calls = []

    async def submit(self, operation, payload, *, site, command_id):
        self.calls.append((operation, payload, site, command_id))
        if payload["action"] == "claim":
            allowed = self.admitted
            return {
                "admitted": [m for m, _ in payload["media"] if allowed is None or m in allowed]
            }
        return {"used_bytes": 0}


def _media(media_id, *, downloaded, size=0):
    return SimpleNamespace(
        media_id=media_id, size=size, drm_media=None, __raw__={"downloaded": downloaded}
    )


def _context(writer):
    return SimpleNamespace(database_writes=writer, job=SimpleNamespace(job_id="job-1"))


def test_budget_places_archived_media_and_admits_new_media_it_is_given():
    writer = _Writer(admitted={2})
    page = [
        SimpleNamespace(medias=[_media(1, downloaded=True, size=50)]),
        SimpleNamespace(medias=[_media(2, downloaded=False, size=10)]),
        SimpleNamespace(medias=[_media(3, downloaded=False, size=20)]),
    ]
    task = SimpleNamespace(task_id="task-1")
    kept, admitted, refused = asyncio.run(
        streaming._admit_within_budget(_context(writer), task, {"site": "onlyfans"}, page, 15)
    )
    assert [content.medias[0].media_id for content in kept] == [1, 2]
    assert admitted == {2: 10}
    assert refused == 1
    (operation, payload, site, _), = writer.calls
    assert operation == DatabaseWriteOperation.DOWNLOAD_BYTE_BUDGET
    # Only new media are claimed; the job id keys the shared total.
    assert payload == {"action": "claim", "job_id": "job-1", "budget_bytes": 15, "media": [[2, 10], [3, 20]]}
    assert site == "onlyfans"


def test_budget_skips_the_claim_when_everything_is_archived():
    writer = _Writer()
    page = [SimpleNamespace(medias=[_media(1, downloaded=True)])]
    kept, admitted, refused = asyncio.run(
        streaming._admit_within_budget(
            _context(writer), SimpleNamespace(task_id="t"), {"site": "onlyfans"}, page, 0
        )
    )
    assert kept == page and admitted == {} and refused == 0
    assert writer.calls == []


def test_budget_charge_corrects_estimates_to_bytes_written():
    writer = _Writer()
    results = [
        {"media_id": 2, "status": "downloaded", "bytes_written": 300},
        {"media_id": 3, "status": "failed", "bytes_written": 0},
        {"media_id": 9, "status": "downloaded", "bytes_written": 999},  # not admitted here
    ]
    asyncio.run(
        streaming._charge_budget(
            _context(writer), SimpleNamespace(task_id="t"), {"site": "onlyfans"}, {2: 0, 3: 40}, results
        )
    )
    (_, payload, _, _), = writer.calls
    assert payload["action"] == "charge" and payload["delta"] == 300 - 40


# ------------------------------------------------------------ PostgreSQL


@pytest.fixture(scope="module")
def archive_url(postgres_engine):
    host = postgres_engine.url.query["host"]
    with postgres_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(text('DROP DATABASE IF EXISTS "usr_job_media"'))
        connection.execute(text('CREATE DATABASE "usr_job_media"'))
    url = f"postgresql+psycopg://usr_test@/usr_job_media?host={host}"
    engine = create_engine(url, isolation_level="AUTOCOMMIT")
    with engine.connect() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        for schema in (*migrations.SITES, "management"):
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine.dispose()
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("USR_SECRET_KEY", "job-media-fixture-key")
        migrations._upgrade(url)
    with create_engine(url).begin() as connection:
        connection.execute(
            text("INSERT INTO management.execution_definitions (definition_id, revision, config_json) VALUES ('d', 1, '{}')")
        )
    yield url
    with postgres_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(text('DROP DATABASE IF EXISTS "usr_job_media" WITH (FORCE)'))


@pytest.fixture(scope="module")
def site_engine(archive_url):
    """Sessions like a site manager's: the site schema first on the path."""
    engine = create_engine(archive_url, connect_args={"options": "-c search_path=onlyfans,public"})
    yield engine
    engine.dispose()


def _run(engine, job_id, state="running"):
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO management.execution_runs (run_id, definition_id, revision, state, config_json)"
                " VALUES (:job, 'd', 1, :state, '{}')"
            ),
            {"job": job_id, "state": state},
        )


def _seed(engine, *, users, media, posts=()):
    with engine.begin() as connection:
        for user_id in users:
            connection.execute(
                text("INSERT INTO users (id, username) VALUES (:id, :name) ON CONFLICT DO NOTHING"),
                {"id": user_id, "name": f"user{user_id}"},
            )
        for post_id, user_id, archived in posts:
            connection.execute(
                text("INSERT INTO x_posts (id, user_id, archived, created_at) VALUES (:id, :user, :archived, now())"),
                {"id": post_id, "user": user_id, "archived": archived},
            )
        for media_id, user_id, size, downloaded in media:
            connection.execute(
                text(
                    "INSERT INTO media (id, user_id, size, downloaded, category, created_at)"
                    " VALUES (:id, :user, :size, :downloaded, 'Videos', now())"
                ),
                {"id": media_id, "user": user_id, "size": size, "downloaded": downloaded},
            )


def _scrape(engine, *, job_id, auth, items, content_type="posts", record=True):
    """What the writer does for a content batch: the selection, then the flush."""
    spec = {
        "selection_id": f"sel-{_id()}",
        "job_id": job_id,
        "task_id": f"task-{_id()}",
        "site": "onlyfans",
        "auth_id": auth,
    }
    if record:
        spec["record_access"] = True
    with Session(engine) as session:
        MediaSelectionStore.add_content(session, spec, items, content_type)
        records.flush(session)
        session.commit()


def _rows(engine, job_id):
    with engine.connect() as connection:
        return [
            dict(row)
            for row in connection.execute(
                text(
                    "SELECT media_id, content_type, content_id, performer_id, auth_user_id, seq"
                    " FROM management.job_media_access WHERE job_id = :job"
                    " ORDER BY media_id, content_type, content_id"
                ),
                {"job": job_id},
            ).mappings()
        ]


def test_scrape_records_rows_once_per_job_and_only_when_asked(site_engine):
    job, plain_job = f"job-{_id()}", f"job-{_id()}"
    auth, performer, post, m1, m2 = (_id() for _ in range(5))
    _seed(site_engine, users=[auth, performer], media=[(m1, performer, 10, False), (m2, performer, 0, False)],
          posts=[(post, performer, False)])
    items = [_item(post, performer, {"id": m1, "url": "u"}, {"id": m2, "url": None})]  # m2 locked
    _scrape(site_engine, job_id=job, auth=auth, items=items)
    first = _rows(site_engine, job)
    assert first == [{"media_id": m1, "content_type": "posts", "content_id": post,
                      "performer_id": performer, "auth_user_id": auth, "seq": first[0]["seq"]}]
    # Seeing it again in the same job changes nothing, seq included.
    _scrape(site_engine, job_id=job, auth=auth, items=items)
    assert _rows(site_engine, job) == first
    with site_engine.connect() as connection:
        assert connection.execute(
            text("SELECT acked_at FROM management.job_media_records WHERE job_id = :job"), {"job": job}
        ).one() == (None,)
    # A job without a budget keeps nothing.
    _scrape(site_engine, job_id=plain_job, auth=auth, items=items, record=False)
    assert _rows(site_engine, plain_job) == []


def _manager():
    """Just what BaseDatabaseManager.mark_media_downloaded needs of its manager."""
    return SimpleNamespace(
        ensure_connected=lambda: None,
        _commit_or_flush=lambda session, close: session.flush(),
        _rollback_if_owned=lambda session, close: None,
        site="onlyfans",
    )


def _finalize(engine, *, media_ids, job_id=None, auth=None, media_bytes=None):
    """What the writer does for FINALIZE_DOWNLOAD."""
    newly: list[int] = []
    # The writer hands over a SQLModel session, whose .exec the manager uses.
    with SQLModelSession(engine) as session:
        BaseDatabaseManager.mark_media_downloaded(
            _manager(), media_ids, session=session, newly_downloaded=newly
        )
        records.stage_downloads(
            session, site="OnlyFans", newly_downloaded=newly, job_id=job_id,
            auth_user_id=auth, media_bytes=media_bytes,
        )
        records.flush(session)
        session.commit()
    return newly


def test_downloads_are_attributed_to_the_job_and_resequence_every_job_that_saw_them(site_engine):
    job, other_job, auth, other, performer, post, message, media, old = (
        f"job-{_id()}", f"job-{_id()}", _id(), _id(), _id(), _id(), _id(), _id(), _id()
    )
    _seed(site_engine, users=[auth, other, performer],
          media=[(media, performer, 0, False), (old, performer, 5, True)], posts=[(post, performer, False)])
    _scrape(site_engine, job_id=job, auth=auth,
            items=[_item(post, performer, {"id": media, "url": "u"}, {"id": old, "url": "u"})])
    _scrape(site_engine, job_id=job, auth=auth, content_type="messages",
            items=[_item(message, performer, {"id": media, "url": "u"})])
    _scrape(site_engine, job_id=other_job, auth=other, items=[_item(post, performer, {"id": media, "url": "u"})])
    before = {(r["media_id"], r["content_type"]): r["seq"] for r in _rows(site_engine, job)}
    before_other = _rows(site_engine, other_job)[0]["seq"]

    newly = _finalize(site_engine, media_ids=[media, old], job_id=job, auth=auth,
                      media_bytes={str(media): 4096, str(old): 7})
    assert newly == [media]  # old was already downloaded

    after = {(r["media_id"], r["content_type"]): r["seq"] for r in _rows(site_engine, job)}
    assert after[(media, "posts")] > before[(media, "posts")]
    assert after[(media, "messages")] > before[(media, "messages")]
    assert after[(old, "posts")] == before[(old, "posts")]
    assert _rows(site_engine, other_job)[0]["seq"] > before_other  # it hears too
    with site_engine.connect() as connection:
        attributed = connection.execute(
            text("SELECT job_id, media_id, auth_user_id, bytes_on_disk FROM management.job_media_attribution"
                 " WHERE job_id IN (:a, :b)"), {"a": job, "b": other_job}
        ).all()
    assert attributed == [(job, media, auth, 4096)]


@contextmanager
def _session_factory(engine):
    with Session(engine) as session:
        yield session


def _client(site_engine, monkeypatch):
    from ultima_scraper_backend.api.routes import tenancy

    monkeypatch.setattr(tenancy, "_session", lambda: _session_factory(site_engine))
    app = FastAPI()
    app.include_router(tenancy.router, prefix="/api/v1")
    return TestClient(app)


def test_job_media_pages_by_seq_while_the_job_runs(site_engine, monkeypatch):
    job, auth, performer, post, archived_post = f"job-{_id()}", _id(), _id(), _id(), _id()
    media = [_id() for _ in range(3)]
    _run(site_engine, job)
    client = _client(site_engine, monkeypatch)

    # Before the scrape has written anything the job is known and empty.
    assert client.get(f"/api/v1/tenancy/jobs/{job}/media").json() == {
        "items": [], "next_after_seq": 0, "has_more": False, "job_status": "running"}

    _seed(site_engine, users=[auth, performer],
          media=[(media[0], performer, 11, True), (media[1], performer, 22, False), (media[2], performer, 33, False)],
          posts=[(post, performer, False), (archived_post, performer, True)])
    with site_engine.begin() as connection:
        connection.execute(
            text("INSERT INTO filepaths (media_id, filepath, downloaded) VALUES (:m, :p, true)"),
            {"m": media[0], "p": "/mnt/a/creator/Posts/Videos/one.mp4"},
        )
    _scrape(site_engine, job_id=job, auth=auth,
            items=[_item(post, performer, {"id": media[0], "url": "u"}, {"id": media[1], "url": "u"})])
    _scrape(site_engine, job_id=job, auth=auth, content_type="archived_posts",
            items=[_item(archived_post, performer, {"id": media[2], "url": "u"})])

    first = client.get(f"/api/v1/tenancy/jobs/{job}/media", params={"limit": 2}).json()
    assert first["has_more"] is True and first["job_status"] == "running"
    item = first["items"][0]
    assert set(item) == {
        "seq", "media_id", "performer_id", "performer_username", "content_type", "content_id",
        "media_type", "filename", "filepath", "size", "downloaded", "caused_download",
        "bytes_on_disk", "downloaded_at",
    }
    assert item["media_id"] == media[0] and item["filename"] == "one.mp4"
    assert item["filepath"] == "/mnt/a/creator/Posts/Videos/one.mp4"
    assert item["performer_username"] == f"user{performer}" and item["performer_id"] == performer
    assert item["content_type"] == "posts" and item["content_id"] == post
    assert item["media_type"] == "Videos" and item["size"] == 11 and item["downloaded"] is True
    assert item["caused_download"] is False and item["bytes_on_disk"] is None
    cursor = first["next_after_seq"]
    assert cursor == first["items"][-1]["seq"]

    second = client.get(f"/api/v1/tenancy/jobs/{job}/media", params={"after_seq": cursor}).json()
    assert [i["media_id"] for i in second["items"]] == [media[2]]
    assert second["items"][0]["content_type"] == "archived_posts" and second["has_more"] is False
    cursor = second["next_after_seq"]

    # The job downloads media[1]: it comes back after the cursor, attributed.
    _finalize(site_engine, media_ids=[media[1]], job_id=job, auth=auth, media_bytes={media[1]: 2048})
    third = client.get(f"/api/v1/tenancy/jobs/{job}/media", params={"after_seq": cursor}).json()
    (changed,) = third["items"]
    assert changed["media_id"] == media[1] and changed["downloaded"] is True
    assert changed["caused_download"] is True and changed["bytes_on_disk"] == 2048
    assert changed["downloaded_at"] is not None
    assert client.get(
        f"/api/v1/tenancy/jobs/{job}/media", params={"after_seq": third["next_after_seq"]}
    ).json()["items"] == []

    assert client.get("/api/v1/tenancy/jobs/no-such-job/media").status_code == 404
    assert client.get(f"/api/v1/tenancy/jobs/{job}/media", params={"limit": 0}).status_code == 422


def _count(engine, table, job_id):
    with engine.connect() as connection:
        return connection.execute(
            text(f"SELECT count(*) FROM management.{table} WHERE job_id = :job"), {"job": job_id}
        ).scalar()


def test_rows_survive_job_deletion_until_acked(site_engine, monkeypatch):
    client = _client(site_engine, monkeypatch)
    auth, performer, post, media = _id(), _id(), _id(), _id()
    _seed(site_engine, users=[auth, performer], media=[(media, performer, 1, False)], posts=[(post, performer, False)])
    items = [_item(post, performer, {"id": media, "url": "u"})]
    acked, unacked, running, stale = (f"job-{_id()}" for _ in range(4))
    for job in (acked, unacked, running, stale):
        _run(site_engine, job, state="completed")
        _scrape(site_engine, job_id=job, auth=auth, items=items)
        with Session(site_engine) as session:
            download_budget.claim(session, job_id=job, budget_bytes=10, media=[[media, 1]])
            session.commit()
    _finalize(site_engine, media_ids=[media], job_id=acked, auth=auth, media_bytes={media: 5})

    assert client.post(f"/api/v1/tenancy/jobs/{acked}/ack").json() == {"acked": True}
    assert client.post(f"/api/v1/tenancy/jobs/{running}/ack").json() == {"acked": True}
    assert client.post("/api/v1/tenancy/jobs/no-such-job/ack").status_code == 404
    with site_engine.begin() as connection:
        # Normal job deletion removes the run, not these rows.
        connection.execute(text("DELETE FROM management.execution_runs WHERE run_id IN (:a, :b)"),
                           {"a": acked, "b": unacked})
        connection.execute(text("UPDATE management.job_media_records SET created_at = now() - interval '31 days'"
                                " WHERE job_id = :job"), {"job": stale})

    with Session(site_engine) as session:
        assert records.prune(session, batch_size=1) > 0
    # Acked and gone: pruned, budget too.
    for table in ("job_media_records", "job_media_access", "job_media_attribution", "job_download_budgets"):
        assert _count(site_engine, table, acked) == 0
    # Gone but not acked: kept and still readable, apart from the budget.
    assert _count(site_engine, "job_media_access", unacked) == 1
    assert _count(site_engine, "job_download_budgets", unacked) == 0
    page = client.get(f"/api/v1/tenancy/jobs/{unacked}/media").json()
    assert page["job_status"] == "deleted" and len(page["items"]) == 1
    # Acked but the job still exists: kept until normal deletion takes the job.
    assert _count(site_engine, "job_media_access", running) == 1
    assert _count(site_engine, "job_download_budgets", running) == 1
    # Unacked past 30 days: pruned anyway, even though the job still exists.
    assert _count(site_engine, "job_media_records", stale) == 0
    assert _count(site_engine, "job_media_access", stale) == 0
    stale_page = client.get(f"/api/v1/tenancy/jobs/{stale}/media").json()
    assert stale_page["items"] == [] and stale_page["job_status"] == "completed"
    with site_engine.begin() as connection:
        connection.execute(text("DELETE FROM management.execution_runs WHERE run_id = :job"), {"job": stale})
    assert client.get(f"/api/v1/tenancy/jobs/{stale}/media").status_code == 404


def test_job_budget_is_shared_and_corrected_to_actual_bytes(archive_url):
    engine = create_engine(archive_url)
    job = f"job-{_id()}"
    try:
        with Session(engine) as session:
            # First task: media admitted while used < budget; the last may overshoot.
            first = download_budget.apply(
                session, {"action": "claim", "job_id": job, "budget_bytes": 100, "media": [[1, 60], [2, 60], [3, 10]]}
            )
            session.commit()
        assert first == {"admitted": [1, 2], "used_bytes": 120, "budget_bytes": 100}
        with Session(engine) as session:
            # Another task of the job sees the same total and is refused.
            assert download_budget.apply(
                session, {"action": "claim", "job_id": job, "budget_bytes": 100, "media": [[4, 1]]}
            )["admitted"] == []
            # Media 2 failed and media 1 was smaller on disk: give the bytes back.
            assert download_budget.apply(session, {"action": "charge", "job_id": job, "delta": -60 - 20}) == {"used_bytes": 40}
            session.commit()
        with Session(engine) as session:
            again = download_budget.apply(
                session, {"action": "claim", "job_id": job, "budget_bytes": 500, "media": [[4, 0], [5, 0]]}
            )
            session.commit()
        # A larger budget on a later task does not raise the job's; unknown sizes are admitted.
        assert again == {"admitted": [4, 5], "used_bytes": 40, "budget_bytes": 100}
        with Session(engine) as session:
            nothing = download_budget.apply(
                session, {"action": "claim", "job_id": f"job-{_id()}", "budget_bytes": 0, "media": [[6, 0]]}
            )
        assert nothing["admitted"] == []
    finally:
        engine.dispose()


def test_migration_touches_only_management_and_downgrades(archive_url, monkeypatch):
    from alembic import command
    from ultima_scraper_db_archive.migration_cli import MIGRATION_BUNDLE

    monkeypatch.setenv("USR_SECRET_KEY", "job-media-fixture-key")
    engine = create_engine(archive_url)
    names = ("job_media_records", "job_media_access", "job_media_access_seq",
             "job_media_attribution", "job_download_budgets")
    query = text(
        "SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
        " WHERE c.relname = ANY(:names) OR c.relname LIKE 'auth_media_access%' ORDER BY 1, 2"
    )
    try:
        with engine.connect() as connection:
            assert connection.execute(query, {"names": list(names)}).all() == sorted(
                ("management", name) for name in names
            )
            config = MIGRATION_BUNDLE.create_config(archive_url)
            config.attributes["connection"] = connection
            command.downgrade(config, "c7d2e4f6a8b1")
            connection.commit()
            assert connection.execute(query, {"names": list(names)}).all() == []
            command.upgrade(config, "heads")
            connection.commit()
            assert len(connection.execute(query, {"names": list(names)}).all()) == len(names)
    finally:
        engine.dispose()
