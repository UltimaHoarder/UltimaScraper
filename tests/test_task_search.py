"""Free-text search on a job's task pages (the job details task filter)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy.dialects import postgresql
from sqlmodel import select

from ultima_scraper_backend.api.routes import job_views
from ultima_scraper_backend.api.routes import jobs as jobs_module
from ultima_scraper_backend.api.routes.job_schemas import TaskDetail, TaskPageResponse
from ultima_scraper_backend.job_system.models import Task, TaskResult, TaskState, TaskType
from ultima_scraper_backend.job_system.storage import JobStorage
from ultima_scraper_backend.job_system.task_search import (
    TASK_SEARCH_MAX_LENGTH,
    normalize_task_search,
    task_matches_search,
)


def _task(**overrides: Any) -> Task:
    values: dict[str, Any] = {
        "task_id": "task-abc123",
        "job_id": "job-42",
        "user_id": 98765,
        "user_username": "SomePerformer",
        "task_type": TaskType.DOWNLOAD,
        "site_name": "onlyfans",
        "content_type": "Posts",
    }
    values.update(overrides)
    return Task(**values)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("@", None),
        ("  @SomePerformer ", "someperformer"),
        ("Rate   limited\tagain", "rate limited again"),
    ],
)
def test_normalize_task_search(raw: str | None, expected: str | None) -> None:
    assert normalize_task_search(raw) == expected


def test_normalize_task_search_caps_length() -> None:
    assert len(normalize_task_search("x" * 500) or "") == TASK_SEARCH_MAX_LENGTH


@pytest.mark.parametrize(
    "search",
    ["abc123", "JOB-42", "98765", "someperf", "@SomePerformer", "download", "onlyfans", "posts"],
)
def test_stored_task_matches_identity_fields(search: str) -> None:
    assert task_matches_search(_task(), normalize_task_search(search))


def test_stored_task_matches_message_and_errors() -> None:
    task = _task(result=TaskResult(success=False, message="Paywall skipped", errors=["HTTP 429 rate limited"]))
    assert task_matches_search(task, "paywall")
    assert task_matches_search(task, "429 rate")
    assert not task_matches_search(task, "timeout")


def test_stored_task_matches_payload_performer() -> None:
    task = _task(user_username=None, payload={"username": "PayloadName", "user_id": 555})
    assert task_matches_search(task, "payloadname")
    assert task_matches_search(task, "555")


def test_no_needle_matches_everything() -> None:
    assert task_matches_search(_task(), None)


def test_task_detail_search_covers_display_alias_and_result() -> None:
    detail = TaskDetail(
        task_id="task-1",
        task_type="download_media",
        status="failed",
        username="alice",
        payload={"user_id": 1234},
        error="Connection reset",
        result={"message": "Retry budget exhausted"},
    )
    for search in ("download", "download_media", "alice", "1234", "reset", "budget", "task-1"):
        assert job_views.task_detail_matches_search(detail, search), search
    assert not job_views.task_detail_matches_search(detail, "bob")
    assert job_views.task_detail_matches_filters(
        detail, state="failed", task_type="download", error_only=True, search="alice"
    )
    assert not job_views.task_detail_matches_filters(
        detail, state="failed", task_type="download", error_only=True, search="bob"
    )


def test_task_detail_says_which_tasks_it_waits_for() -> None:
    # The job page names the scrape a download is waiting for.
    detail = jobs_module.task_to_detail(_task(depends_on=["task-scrape-posts"]))

    assert detail.depends_on == ["task-scrape-posts"]
    assert jobs_module.task_to_detail(_task()).depends_on == []


def test_redis_task_filter_applies_search() -> None:
    storage = JobStorage.__new__(JobStorage)
    task = _task(state=TaskState.FAILED)
    assert storage._task_matches_filters(task, state="failed", search="someperformer")
    assert not storage._task_matches_filters(task, state="failed", search="nobody")


def test_central_search_clause_escapes_wildcards() -> None:
    from ultima_scraper_db_archive.global_db import CentralTaskModel

    query = select(CentralTaskModel).where(
        jobs_module._central_task_search_clause(CentralTaskModel, "50%_off")
    )
    compiled = query.compile(dialect=postgresql.dialect())
    sql = str(compiled).lower()
    for column in ("task_id", "username", "error", "message", "user_id"):
        assert f"job_tasks.{column} as text" in sql, column
    assert "like" in sql
    assert "50/%/_off" in compiled.params.values() or any(
        "50/%/_off" in str(value) for value in compiled.params.values()
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("no_ledger_runs")
async def test_get_job_tasks_searches_event_log_tasks(monkeypatch: pytest.MonkeyPatch) -> None:
    empty_page = TaskPageResponse(
        tasks=[], next_cursor=None, has_more=False, scanned_count=0, offset=0, limit=100
    )
    seen: dict[str, Any] = {}

    class _FakeJobStorage:
        def __init__(self, _redis: object) -> None:
            return None

        async def fetch_task_page(self, *args: Any, **kwargs: Any) -> TaskPageResponse:
            seen["redis"] = kwargs.get("search")
            return empty_page

    def _central(job_id: str, **kwargs: Any) -> TaskPageResponse:
        seen["central"] = kwargs.get("search")
        return empty_page

    def _event(task_id: str, event_type: Any, data: dict[str, Any]) -> SimpleNamespace:
        return SimpleNamespace(
            event_type=event_type, task_id=task_id, worker_id="worker-1",
            timestamp="2026-04-19T00:00:00+00:00", data=data,
        )

    class _FakeEventLog:
        def __init__(self, _redis: object) -> None:
            return None

        async def read_events(self, job_id: str) -> list[SimpleNamespace]:
            return [
                _event("task-a", jobs_module.EventType.TASK_STARTED,
                       {"task_type": "download", "username": "alice"}),
                _event("task-b", jobs_module.EventType.TASK_FAILED,
                       {"task_type": "scrape", "username": "bob", "error": "Paywall blocked"}),
            ]

    async def _no_plan(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(jobs_module, "JobStorage", _FakeJobStorage)
    monkeypatch.setattr(jobs_module, "EventLog", _FakeEventLog)
    monkeypatch.setattr(jobs_module, "_fetch_central_task_page_sync", _central)
    monkeypatch.setattr(jobs_module, "_read_task_plan_sync", lambda _job_id: None)
    backend = SimpleNamespace(redis=SimpleNamespace(name="redis"))

    by_error = await jobs_module.get_job_tasks("job-x", backend=backend, search="  PAYWALL ")
    assert [task.task_id for task in by_error.tasks] == ["task-b"]
    assert seen == {"redis": "paywall", "central": "paywall"}

    by_user = await jobs_module.get_job_tasks("job-x", backend=backend, search="@alice")
    assert [task.task_id for task in by_user.tasks] == ["task-a"]

    unfiltered = await jobs_module.get_job_tasks("job-x", backend=backend, search="   ")
    assert {task.task_id for task in unfiltered.tasks} == {"task-a", "task-b"}


def test_paid_content_scrapes_match_the_scrape_type_filter() -> None:
    assert job_views.normalize_task_type_filter("scrape_paid_content") == "scrape"
    detail = TaskDetail(task_id="task-p", task_type="scrape_paid_content", status="completed")
    assert job_views.task_detail_matches_filters(
        detail, state=None, task_type="scrape", error_only=False
    )
