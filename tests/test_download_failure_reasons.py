"""A failed download says why, without leaking the signed link."""

from __future__ import annotations

import asyncio
import re

import pytest
from test_download_pipeline import _build_config, _RangeSession

from ultima_scraper_backend.job_system import download_manager as download_manager_module
from ultima_scraper_backend.job_system.download_manager import (
    DownloadItem,
    DownloadManager,
    ResourceManager,
)
from ultima_scraper_backend.job_system.handlers.download.handler import (
    _process_download_result,
)


class _StatusSession(_RangeSession):
    """Answers HEAD and GET with fixed statuses."""

    def __init__(self, body: bytes, *, head: int = 200, get: int = 206) -> None:
        super().__init__(body)
        self.head_status, self.get_status = head, get

    def head(self, *args, **kwargs):
        return self._response(self.head_status, self.body)

    def get(self, url, *, headers, **kwargs):
        if self.get_status == 206:
            return super().get(url, headers=headers, **kwargs)
        return self._response(self.get_status, b"")


class _RaisingSession(_RangeSession):
    def get(self, url, *, headers, **kwargs):
        raise RuntimeError(f"proxy said no to {url}?Signature=secret")


def _manager(session) -> DownloadManager:
    return DownloadManager(
        config=_build_config(),
        resource_manager=ResourceManager(
            max_concurrency=8, buffer_size=10, per_domain_concurrency=8, head_concurrency=1
        ),
        session=session,
    )


def _item(tmp_path) -> DownloadItem:
    return DownloadItem(
        url="https://cdn.example/file.mp4?Signature=secret",
        filename="file.mp4",
        directory=tmp_path,
        media_id=5,
    )


@pytest.fixture
def no_waits(monkeypatch):
    real_sleep = asyncio.sleep

    async def sleep(delay, *args, **kwargs):
        await real_sleep(0)

    monkeypatch.setattr(download_manager_module.asyncio, "sleep", sleep)


async def _fail(session, tmp_path) -> DownloadItem:
    item = _item(tmp_path)
    result = await _manager(session).bulk_download([item], create_session=False)
    assert result["failed"] == 1
    return item


async def test_a_head_the_server_refuses_names_its_status(tmp_path) -> None:
    item = await _fail(_StatusSession(b"x" * 64, head=404), tmp_path)
    assert item.failure_message == "HEAD returned HTTP 404"
    assert item.http_status == 404


async def test_a_part_that_never_succeeds_names_the_last_status(tmp_path, no_waits) -> None:
    item = await _fail(_StatusSession(b"x" * 64, get=500), tmp_path)
    assert item.failure_message is not None
    assert re.fullmatch(r"Part \d+ failed after 10 attempts; last: HTTP 500", item.failure_message)


async def test_a_refused_link_names_its_status(tmp_path) -> None:
    item = await _fail(_StatusSession(b"x" * 64, get=403), tmp_path)
    assert item.failure_message == "HTTP 403: the CDN refused the link"
    assert item.http_status == 403


async def test_a_server_that_ignores_ranges_is_named(tmp_path) -> None:
    body = bytes(range(256)) * 3
    item = await _fail(_RangeSession(body, honour_ranges=False), tmp_path)
    assert item.failure_message is not None
    assert "ignored the byte range" in item.failure_message


async def test_an_unexpected_error_is_reported_without_the_link(tmp_path) -> None:
    item = await _fail(_RaisingSession(b"x" * 64), tmp_path)
    # Parts download concurrently, so any of them may be the first to fail.
    assert item.failure_message is not None
    assert re.fullmatch(
        r"Part \d+ failed: RuntimeError: proxy said no to <redacted URL>", item.failure_message
    )
    assert "secret" not in item.failure_message


async def test_a_failed_merge_is_named(tmp_path) -> None:
    item = _item(tmp_path)
    manager = _manager(_RangeSession(b""))
    assert await manager.merge_parts(tmp_path / "out.mp4", [tmp_path / "missing.part"], item) is False
    assert item.failure_message is not None
    assert item.failure_message.startswith("Merging the parts failed: ")


async def test_the_failed_row_keeps_the_status_reason_and_diagnosis(tmp_path) -> None:
    item = _item(tmp_path)
    item.http_status = 500
    item.failure_message = "Part 0 failed after 10 attempts; last: HTTP 500"
    written: list[dict] = []

    result = await _process_download_result(item, written)

    assert result.status == "failed"
    assert result.http_status == 500
    assert result.url == item.url
    [error] = [e for e in result.errors if e.reason.value == "download_error"]
    assert error.message == "Part 0 failed after 10 attempts; last: HTTP 500"
    assert error.details is not None
    assert error.details["url_host"] == "cdn.example"
    assert error.details["http_status"] == 500
    assert error.details["diagnosis"]
    assert written == [{"path": str(item.get_filepath()), "bytes": 0, "skipped": False, "failed": True}]
