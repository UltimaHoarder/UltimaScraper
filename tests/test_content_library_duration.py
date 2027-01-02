from __future__ import annotations

from typing import Any

import pytest


def _browse(monkeypatch: pytest.MonkeyPatch, **filters: Any) -> list[str]:
    """Browse one site and return the SQL that ran."""
    from ultima_scraper_backend.api.routes import database_browser

    captured_sql: list[str] = []

    class FakeResult:
        def one(self) -> int:
            return 1

        def all(self) -> list[object]:
            return []

    class FakeSession:
        def exec(self, statement: Any) -> FakeResult:
            captured_sql.append(
                str(statement.compile(compile_kwargs={"literal_binds": True}))
            )
            return FakeResult()

        def close(self) -> None:
            return None

    class FakeSiteDB:
        def get_session(self) -> FakeSession:
            return FakeSession()

    class FakeMultiDB:
        def get_or_create_manager(self, site: str) -> FakeSiteDB:
            return FakeSiteDB()

    monkeypatch.setattr(database_browser, "MultiSiteDatabaseManager", FakeMultiDB)
    response = database_browser.browse_all_content(
        site="onlyfans",
        content_type=None,
        user_id=None,
        exclude_user_ids=None,
        search=None,
        sort_by="created_at",
        order="desc",
        include_flags=None,
        exclude_flags=None,
        page=1,
        page_size=30,
        **filters,
    )
    assert response.success is True
    return captured_sql


def test_duration_range_filters_the_page_and_the_total(monkeypatch) -> None:
    captured_sql = _browse(monkeypatch, min_duration=60, max_duration=600)

    count_sql = [sql for sql in captured_sql if "count(" in sql.lower()]
    assert len(count_sql) == 4
    page_sql = next(sql for sql in captured_sql if "UNION ALL" in sql)
    assert page_sql.count("media.duration >= 60") == 4
    assert page_sql.count("media.duration <= 600") == 4
    for sql in count_sql:
        assert "media.duration >= 60" in sql
        assert "media.duration <= 600" in sql
        # The same media item has to be a video: photos and audio don't count.
        assert "LIKE '%video%'" in sql
        assert sql.count("EXISTS") == 1


def test_a_maximum_alone_leaves_out_videos_of_unknown_length(monkeypatch) -> None:
    page_sql = next(
        sql for sql in _browse(monkeypatch, max_duration=60) if "UNION ALL" in sql
    )
    assert page_sql.count("media.duration > 0") == 4
    assert page_sql.count("media.duration <= 60") == 4
    assert "media.duration >=" not in page_sql


def test_no_limits_leave_duration_out_of_the_query(monkeypatch) -> None:
    assert not any("media.duration" in sql for sql in _browse(monkeypatch))
