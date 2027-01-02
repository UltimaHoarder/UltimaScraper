import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from aiohttp import ClientConnectionError, ClientPayloadError
from ultima_scraper_api.apis.onlyfans.classes import only_drm


def response(body=b"manifest", error=None):
    return SimpleNamespace(
        read=AsyncMock(return_value=body, side_effect=error),
        raise_for_status=Mock(),
        release=Mock(),
    )


def resolver(responses, attempts=3):
    requester = SimpleNamespace(
        request=AsyncMock(side_effect=responses),
        get_session_manager=lambda: SimpleNamespace(max_attempts=attempts),
    )
    drm = object.__new__(only_drm.OnlyDRM)
    drm.authed = SimpleNamespace(get_requester=lambda: requester)
    return drm, requester


@pytest.mark.parametrize("error", [ClientConnectionError("Connection closed"), ClientPayloadError("Incomplete body")])
def test_interrupted_body_reissues_request_and_releases_responses(monkeypatch, error):
    first, second = response(error=error), response()
    drm, requester = resolver([first, second])
    sleep = AsyncMock()
    monkeypatch.setattr(only_drm.asyncio, "sleep", sleep)
    assert asyncio.run(drm._read_drm_response("https://example.test", custom_cookies="cookie")) == b"manifest"
    assert requester.request.await_count == 2
    first.release.assert_called_once()
    second.release.assert_called_once()
    sleep.assert_awaited_once_with(1)


def test_exhausted_reads_keep_original_exception(monkeypatch):
    error = ClientConnectionError("Connection closed")
    responses = [response(error=error) for _ in range(3)]
    drm, requester = resolver(responses)
    monkeypatch.setattr(only_drm.asyncio, "sleep", AsyncMock())
    with pytest.raises(ClientConnectionError, match="Connection closed"):
        asyncio.run(drm._read_drm_response("https://example.test"))
    assert requester.request.await_count == 3
    for item in responses:
        item.release.assert_called_once()


def test_http_rejection_is_not_retried():
    item = response()
    item.raise_for_status.side_effect = ValueError("HTTP rejected")
    drm, requester = resolver([item])
    with pytest.raises(ValueError, match="HTTP rejected"):
        asyncio.run(drm._read_drm_response("https://example.test"))
    assert requester.request.await_count == 1
    item.read.assert_not_awaited()
    item.release.assert_called_once()


def test_cancellation_releases_response_without_retry():
    item = response(error=asyncio.CancelledError())
    drm, requester = resolver([item])
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(drm._read_drm_response("https://example.test"))
    assert requester.request.await_count == 1
    item.release.assert_called_once()


def test_download_exception_reaches_evidence_without_signed_url(tmp_path):
    from ultima_scraper_backend.job_system.download_manager import (
        DownloadItem,
        DownloadManager,
    )
    from ultima_scraper_backend.job_system.handlers.download.handler import (
        _process_download_result,
    )

    item = DownloadItem(
        url="https://example.test/video.mpd?Signature=secret",
        filename="video.mp4", directory=tmp_path, media_id=1, content_id=2,
        media_metadata=SimpleNamespace(drm=True),
    )
    manager = object.__new__(DownloadManager)
    manager.session = object()
    manager._download_drm = AsyncMock(side_effect=ClientConnectionError(
        "Connection closed https://example.test/video.mpd?Signature=secret"
    ))
    manager._fail_download = AsyncMock(return_value=False)

    async def run():
        assert await manager.download(item) is False
        return await _process_download_result(item, [])

    result = asyncio.run(run())
    assert result.status == "failed"
    assert len(result.errors) == 1
    assert "ClientConnectionError: Connection closed" in result.errors[0].message
    assert "secret" not in result.errors[0].message
    assert "<redacted URL>" in result.errors[0].message


@pytest.mark.asyncio
async def test_drm_download_skips_when_existing_file_already_on_disk_without_size(tmp_path):
    from ultima_scraper_backend.job_system.download_manager import (
        DownloadItem,
        DownloadManager,
    )

    existing = tmp_path / "0demo0source0video000_source.mp4"
    existing.write_bytes(b"already-decrypted-video")

    item = DownloadItem(
        url="https://example.test/0demo0source0video000.mpd",
        filename=existing.name,
        directory=tmp_path,
        media_id=9000000008,
        size=None,
        media_metadata=SimpleNamespace(drm=True, drm_key=None),
    )
    manager = object.__new__(DownloadManager)
    manager.session = object()
    manager._download_drm = AsyncMock(side_effect=AssertionError("should not redownload DRM"))
    manager._complete_download = AsyncMock(return_value=True)

    assert await manager.download(item) is True
    manager._download_drm.assert_not_awaited()
    manager._complete_download.assert_awaited_once_with(item, len(b"already-decrypted-video"))
    assert item.size == len(b"already-decrypted-video")


@pytest.mark.asyncio
async def test_drm_download_skips_after_resolving_source_filename(tmp_path):
    from ultima_scraper_backend.job_system.download_manager import (
        DownloadItem,
        DownloadManager,
    )

    existing = tmp_path / "0demo0source0video000_source.mp4"
    existing.write_bytes(b"already-decrypted-video")

    drm_media = SimpleNamespace(
        get_cookies=lambda: "CloudFront-Policy=p",
        resolve_filename=lambda: "0demo0source0video000_source.mp4",
    )
    only_drm = SimpleNamespace(
        resolve_drm=AsyncMock(
            return_value=("https://cdn.example.test/v.mp4", "https://cdn.example.test/a.mp4", "kid:key")
        )
    )
    user = SimpleNamespace(get_authed=lambda: SimpleNamespace(drm=only_drm))
    media_metadata = SimpleNamespace(
        drm=True,
        drm_media=drm_media,
        drm_key=None,
        filename="0demo0source0video000.mp4",
        render_target_filename=lambda name, **_kwargs: name,
    )
    item = DownloadItem(
        user=user,
        url="https://example.test/0demo0source0video000.mpd",
        filename="0demo0source0video000.mp4",
        directory=tmp_path,
        media_id=9000000008,
        media_metadata=media_metadata,
    )
    manager = object.__new__(DownloadManager)
    manager.session = object()
    manager.head_request = AsyncMock(side_effect=AssertionError("should not HEAD streams"))
    manager._complete_download = AsyncMock(return_value=True)

    assert await manager.download(item) is True
    only_drm.resolve_drm.assert_awaited_once_with(drm_media)
    manager.head_request.assert_not_awaited()
    manager._complete_download.assert_awaited_once_with(item, len(b"already-decrypted-video"))
    assert item.filename == "0demo0source0video000_source.mp4"
    assert media_metadata.drm_key is None


@pytest.mark.asyncio
async def test_already_exists_files_get_mtime_and_database_finalization(tmp_path):
    from datetime import UTC, datetime

    from ultima_scraper_backend.job_system.download_manager import DownloadItem
    from ultima_scraper_backend.job_system.handlers.download.handler import (
        DownloadFailureReason,
        DownloadResultItem,
        _apply_existing_file_timestamps,
        _finalize_download_database,
    )

    existing = tmp_path / "5debff1f207c2e9167472.mp4"
    existing.write_bytes(b"existing-video-bytes")
    target_dt = datetime(2019, 12, 7, 19, 45, 38, tzinfo=UTC)

    item = DownloadItem(
        url="https://example.test/5debff1f207c2e9167472.mp4",
        filename=existing.name,
        directory=tmp_path,
        media_id=900000003,
        size=len(b"existing-video-bytes"),
        media_metadata=SimpleNamespace(created_at=target_dt, preview=True),
    )
    skipped = DownloadResultItem(
        media_id=900000003,
        content_id=1,
        status="skipped",
        path=str(existing),
        bytes_written=len(b"existing-video-bytes"),
    )
    skipped.add_error(DownloadFailureReason.ALREADY_EXISTS, "File already exists on disk")

    await _apply_existing_file_timestamps([skipped], [item])
    assert abs(existing.stat().st_mtime - target_dt.timestamp()) <= 1.0

    submitted = []

    async def fake_submit(operation, payload, **kwargs):
        submitted.append((operation, payload, kwargs))
        return {"marked_downloaded": 1, "filepaths": 1}

    context = SimpleNamespace(
        job=SimpleNamespace(job_id="job-test"),
        database_writes=SimpleNamespace(submit=AsyncMock(side_effect=fake_submit)),
    )
    task = SimpleNamespace(task_id="task-test", payload=None)

    await _finalize_download_database(
        context=context,
        task=task,
        site_name="onlyfans",
        user_id=900000002,
        download_results=[skipped],
        download_items=[item],
        valid_items=[],
        evidence_spec=None,
    )

    assert len(submitted) == 1
    _, payload, _ = submitted[0]
    assert payload["media_ids"] == [900000003]
    assert payload["filepaths"] == [(900000003, str(existing), True, True)]
    assert payload["media_sizes"] == {900000003: len(b"existing-video-bytes")}
    assert payload["downloaded_at"] is None
