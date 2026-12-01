from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import text
from test_execution_ledger import ledger, ledger_engine, postgres_engine, submit, task
from ultima_scraper_backend.database.outbox_retention import (
    purge_outbox,
    run_outbox_retention_cycle,
)

__all__ = ["ledger", "ledger_engine", "postgres_engine"]


def test_purge_old_delivered_events_while_execution_is_active_and_skip_locks(ledger):
    old = datetime.now(UTC) - timedelta(days=8)
    submit(ledger, [task()], identity="job-old")
    submit(ledger, [task()], identity="job-active")
    with ledger.session_factory() as session:
        session.execute(
            text(
                "UPDATE management.execution_runs SET state='completed',completed_at=:old WHERE run_id='job-old'"
            ),
            {"old": old},
        )
        for event_id, run, delivered, age in [
            (100, "job-old", True, old),
            (101, "job-old", False, old),
            (102, "job-old", True, datetime.now(UTC)),
            (103, "job-active", True, old),
        ]:
            session.execute(
                text(
                    "INSERT INTO management.execution_outbox(event_id,run_id,payload_json,sequence,delivered,created_at) VALUES (:id,:run,'{}',:id,:delivered,:age)"
                ),
                {"id": event_id, "run": run, "delivered": delivered, "age": age},
            )
        session.commit()
    # A running job no longer pauses cleanup: old delivered events of any run
    # (including the active one) are purged; a locked row is skipped.
    with ledger.session_factory() as owner:
        owner.execute(
            text(
                "SELECT event_id FROM management.execution_outbox WHERE event_id=100 FOR UPDATE"
            )
        )
        result = purge_outbox(mode="idle", session_factory=ledger.session_factory)
        assert result.paused_reason is None and result.deleted == 1
    result = purge_outbox(mode="always", session_factory=ledger.session_factory)
    assert result.deleted == 1
    with ledger.session_factory() as session:
        # Undelivered (101) and recent (102) events stay.
        assert list(
            session.scalars(
                text(
                    "SELECT event_id FROM management.execution_outbox ORDER BY event_id"
                )
            )
        ) == [1, 2, 101, 102]


@pytest.mark.asyncio
async def test_pause_keeps_cursor_and_reports_status(monkeypatch):
    from ultima_scraper_backend.database import outbox_retention, threads

    monkeypatch.setattr(outbox_retention, "retention_mode", lambda: "paused")
    monkeypatch.setattr(
        outbox_retention, "pending_command_ids", AsyncMock(return_value=set())
    )
    client = SimpleNamespace(
        get=AsyncMock(return_value=b"(99,0)"),
        set=AsyncMock(),
        hset=AsyncMock(),
        expire=AsyncMock(),
    )
    runner = AsyncMock(side_effect=lambda fn, **kw: fn(**kw))
    monkeypatch.setattr(threads, "run_database_call", runner)
    assert await run_outbox_retention_cycle(SimpleNamespace(client=client)) == 0
    client.set.assert_not_awaited()
    assert (
        client.hset.await_args.kwargs["mapping"]["paused_reason"] == "operator_paused"
    )


@pytest.mark.parametrize("sqlstate", ["55P03", "57014"])
def test_partitioned_purge_yields_on_lock_or_statement_timeout(monkeypatch, sqlstate):
    # History retirement's DROP of a leaf holds ACCESS EXCLUSIVE on the parent;
    # the scan's lock timeout must keep the cursor, not escape as an error.
    from sqlalchemy.exc import OperationalError
    from ultima_scraper_backend.database import outbox_retention

    class FakeSession:
        rolled_back = False

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def scalar(self, *_args, **_kwargs):
            return True

        def execute(self, *_args, **_kwargs):
            return None

        def connection(self):
            return self

        def rollback(self):
            self.rolled_back = True

    session = FakeSession()

    def blocked(*_args, **_kwargs):
        raise OperationalError("SELECT", {}, SimpleNamespace(sqlstate=sqlstate))

    monkeypatch.setattr(outbox_retention, "_retention_hours", lambda _s: 168)
    monkeypatch.setattr(outbox_retention, "plugin_event_floor", lambda _s: None)
    monkeypatch.setattr(outbox_retention, "_purge_partitioned_outbox", blocked)
    result = purge_outbox(cursor="event:42", mode="always", session_factory=lambda: session)
    assert result.busy and result.deleted == 0 and session.rolled_back


def test_partitioned_purge_raises_other_operational_errors(monkeypatch):
    from sqlalchemy.exc import OperationalError
    from ultima_scraper_backend.database import outbox_retention

    session = SimpleNamespace(
        scalar=lambda *_a, **_k: True,
        execute=lambda *_a, **_k: None,
    )
    session.connection = lambda: session

    class Ctx:
        def __enter__(self):
            return session

        def __exit__(self, *exc):
            return False

    def broken(*_args, **_kwargs):
        raise OperationalError("SELECT", {}, SimpleNamespace(sqlstate="08006"))

    monkeypatch.setattr(outbox_retention, "_retention_hours", lambda _s: 168)
    monkeypatch.setattr(outbox_retention, "plugin_event_floor", lambda _s: None)
    monkeypatch.setattr(outbox_retention, "_purge_partitioned_outbox", broken)
    with pytest.raises(OperationalError):
        purge_outbox(cursor="event:42", mode="always", session_factory=Ctx)
