"""Protected videos: connections that are reused, and where a thumbnail comes from."""

from __future__ import annotations

import asyncio
import base64
import os
import shutil
import socket
import subprocess
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock

import aiohttp
import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from ultima_scraper_backend.api.routes import media as media_module
from ultima_scraper_backend.database.write_executor import (
    _QueuedMedia,
    serialize_content_write_item,
)
from ultima_scraper_backend.helpers import thumbnails
from ultima_scraper_backend.job_system.handlers import protected_frame as frame_module

MEDIA = 7
needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs FFmpeg")


# --- connections ---------------------------------------------------------------------


@pytest.fixture
async def cdn(monkeypatch):
    """A server that counts connections, sets a cookie and can drop a request."""
    seen = SimpleNamespace(connections=set(), cookies=[], drop=0, body=bytes(range(256)) * 40)

    async def serve(request: web.Request) -> web.StreamResponse:
        assert request.transport is not None
        seen.connections.add(request.transport.get_extra_info("peername"))
        seen.cookies.append(request.headers.get("Cookie"))
        if seen.drop:
            seen.drop -= 1
            request.transport.close()
            return web.Response()
        part = seen.body[request.http_range]
        return web.Response(
            status=206 if "Range" in request.headers else 200,
            body=part,
            headers={"Set-Cookie": "tracking=1"},
        )

    app = web.Application()
    app.router.add_get("/clip.mp4", serve)
    monkeypatch.setattr(media_module, "validate_outbound_url", lambda *_a, **_k: None)
    async with TestServer(app) as server:
        seen.url = str(server.make_url("/clip.mp4"))
        yield seen
    await media_module.close_playback_sessions()


async def _play(url: str, *, cookies: str = "signed=1", part: str | None = None, account=None) -> bytes:
    manager = SimpleNamespace(get_account_request_context=lambda *_: account)
    response = await media_module.proxy_stream_url(
        url, "onlyfans", manager, custom_cookies=cookies, playback=True, range_header=part
    )
    return b"".join([bytes(chunk) async for chunk in response.body_iterator])


async def test_parts_of_a_video_share_a_connection_but_no_cookies(cdn):
    for start in (0, 1000, 5000):
        part = await _play(cdn.url, cookies=f"account={start}", part=f"bytes={start}-{start + 99}")
        assert part == cdn.body[start : start + 100]
    assert len(cdn.connections) == 1
    # Only what each request brought, never what the server set.
    assert cdn.cookies == ["account=0", "account=1000", "account=5000"]


async def test_a_dropped_connection_is_tried_once_more(cdn):
    cdn.drop = 1
    assert await _play(cdn.url) == cdn.body
    # A server that keeps hanging up is not asked forever.
    cdn.drop, before = 50, len(cdn.cookies)
    with pytest.raises(aiohttp.ClientConnectionError):
        await _play(cdn.url)
    assert len(cdn.cookies) - before <= 4


async def test_a_player_that_leaves_does_not_break_the_next_request(cdn):
    manager = SimpleNamespace(get_account_request_context=lambda *_: None)
    response = await media_module.proxy_stream_url(
        cdn.url, "onlyfans", manager, custom_cookies="signed=1", playback=True
    )
    stream: Any = response.body_iterator
    await anext(stream)
    await stream.aclose()
    assert await _play(cdn.url) == cdn.body


async def test_each_proxy_has_its_own_connections():
    direct = media_module._playback_session(None)
    socks = media_module._playback_session("socks5://127.0.0.1:1080")
    other = media_module._playback_session("socks5://127.0.0.1:1081")
    assert len({id(direct), id(socks), id(other)}) == 3
    assert media_module._playback_session("socks5://127.0.0.1:1080") is socks
    assert type(socks.connector).__name__ == "ProxyConnector"
    await media_module.close_playback_sessions()
    assert direct.closed and socks.closed and other.closed
    assert media_module._playback_session(None) is not direct
    await media_module.close_playback_sessions()


async def test_a_lost_dns_reply_does_not_hold_up_playback(cdn, monkeypatch):
    """Every first lookup hangs, as with a DNS server that lost the reply."""
    lookups = 0

    async def resolve(_self, host, port=0, family=socket.AF_INET):
        nonlocal lookups
        lookups += 1
        assert family == socket.AF_INET, "asking for IPv6 too is what loses replies"
        if lookups < 3:
            await asyncio.sleep(5)
        return [{
            "hostname": host, "host": "127.0.0.1", "port": port,
            "family": socket.AF_INET, "proto": 0, "flags": 0,
        }]

    monkeypatch.setattr(aiohttp.ThreadedResolver, "resolve", resolve)
    url = cdn.url.replace("127.0.0.1", "cdn.example.test")
    async with asyncio.timeout(2):
        assert await _play(url) == cdn.body
    assert lookups == 3
    # The answer is kept, even when the connection isn't.
    cdn.drop = 1
    assert await _play(url) == cdn.body
    assert lookups == 3


async def test_a_host_with_only_ipv6_is_found(monkeypatch):
    async def resolve(_self, host, port=0, family=socket.AF_INET):
        if family == socket.AF_INET:
            raise OSError("no address for this family")
        return [{"hostname": host, "host": "::1", "port": port,
                 "family": socket.AF_INET6, "proto": 0, "flags": 0}]

    monkeypatch.setattr(aiohttp.ThreadedResolver, "resolve", resolve)
    found = await media_module._PlaybackResolver().resolve("six.example.test", 443, socket.AF_UNSPEC)
    assert found[0]["host"] == "::1"


async def test_a_name_that_does_not_exist_fails(monkeypatch):
    async def resolve(*_args, **_kwargs):
        raise OSError("unknown host")

    monkeypatch.setattr(aiohttp.ThreadedResolver, "resolve", resolve)
    with pytest.raises(OSError, match="unknown host"):
        await media_module._PlaybackResolver().resolve("nowhere.example.test")


@pytest.mark.parametrize(
    ("drm", "previews", "saved"), [(True, [], False), (True, [True], False), (False, [False], True)]
)
async def test_the_player_is_told_what_is_on_record(monkeypatch, drm, previews, saved):
    media = SimpleNamespace(drm=drm, filepaths=[SimpleNamespace(preview=p) for p in previews])
    monkeypatch.setattr(
        media_module, "_get_site_media_resolution_context",
        lambda *_: SimpleNamespace(media=media),
    )
    source = await media_module.get_media_source("OnlyFans", MEDIA)
    assert (source.drm, source.saved) == (drm, saved)


# --- the site's own thumbnail --------------------------------------------------------


def _content(drm: bool, files: dict[str, Any]) -> Any:
    item = {"id": MEDIA, "type": "video", "drm": drm, "files": files,
            "drm_payload": {"dash_manifest": "https://cdn/a.mpd"} if drm else {}}
    media = SimpleNamespace(**item)
    return SimpleNamespace(id=1, media=[media], author=SimpleNamespace(id=2), url_picker=lambda _m: None)


@pytest.mark.parametrize(
    ("drm", "files", "link"),
    [
        (True, {"thumb": {"url": "https://cdn/t.jpg"}, "preview": {"url": "https://cdn/p.jpg"}}, "https://cdn/t.jpg"),
        (True, {"thumb": None, "preview": {"url": "https://cdn/p.jpg"}}, "https://cdn/p.jpg"),
        (True, {}, None),
        (False, {"thumb": {"url": "https://cdn/t.jpg"}}, None),
    ],
)
def test_only_a_protected_videos_thumbnail_link_is_queued(drm, files, link):
    item = serialize_content_write_item(
        _content(drm, files), content_type="post", user_id=2, auth_user_id=3,
        record_bought_content=False,
    )
    assert item["media"][0]["thumbnail_url"] == link
    assert _QueuedMedia(item["media"][0]).thumbnail_url == link


@pytest.fixture
def picture(tmp_path) -> bytes:
    path = tmp_path / "source.jpg"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=640x360", "-frames:v", "1", str(path)],
        check=True,
    )
    return path.read_bytes()


@needs_ffmpeg
async def test_the_sites_thumbnail_is_saved_through_its_account(cdn, picture, tmp_path):
    cdn.body = picture
    asked = []

    def account(_site, auth_id):
        asked.append(auth_id)
        return SimpleNamespace(cookie="", authorization="", user_agent="", proxy_url=None)

    rows = [
        SimpleNamespace(auth_id=1, thumbnail_url=None),
        SimpleNamespace(auth_id=2, thumbnail_url=cdn.url),
    ]
    path = await media_module._save_site_thumbnail(
        SimpleNamespace(media_urls=rows), site="onlyfans", media_id=MEDIA,
        thumbnails_dir=tmp_path, backend_manager=SimpleNamespace(get_account_request_context=account),
    )
    assert path == thumbnails.get_remote_thumbnail_path(f"onlyfans:{MEDIA}", tmp_path)
    assert path.read_bytes().startswith(b"\x89PNG")
    assert asked == [2]


async def test_an_expired_thumbnail_link_is_not_requested(monkeypatch, tmp_path):
    monkeypatch.setattr(media_module, "_is_url_usable", lambda _url: False)
    fetch = AsyncMock()
    monkeypatch.setattr(media_module, "proxy_stream_url", fetch)
    rows = [SimpleNamespace(auth_id=2, thumbnail_url="https://cdn/t.jpg")]
    assert await media_module._save_site_thumbnail(
        SimpleNamespace(media_urls=rows), site="onlyfans", media_id=MEDIA,
        thumbnails_dir=tmp_path, backend_manager=SimpleNamespace(),
    ) is None
    fetch.assert_not_awaited()


# --- a frame of the video, on first play ---------------------------------------------


@pytest.fixture
def first_play(monkeypatch, tmp_path):
    media = SimpleNamespace(media_urls=[], filepaths=[])
    monkeypatch.setattr(
        media_module, "_get_site_media_resolution_context",
        lambda *_: SimpleNamespace(media=media),
    )
    submit = AsyncMock(
        return_value=SimpleNamespace(
            success=True, message="", payload={"png_base64": base64.b64encode(b"png").decode()}
        )
    )

    async def play():
        await media_module._make_protected_thumbnail(
            media_module._DRMAccess(3, "post", 11), site="onlyfans", media_id=MEDIA,
            thumbnails_dir=tmp_path,
            backend_manager=SimpleNamespace(submit_worker_api_command=submit),
        )

    path = thumbnails.get_remote_thumbnail_path(f"onlyfans:{MEDIA}", tmp_path)
    return SimpleNamespace(play=play, submit=submit, media=media, path=path)


async def test_the_first_play_makes_the_thumbnail_once(first_play):
    await first_play.play()
    await first_play.play()
    assert first_play.path.read_bytes() == b"png"
    first_play.submit.assert_awaited_once()
    # Neither the key nor a link is part of the stored task.
    assert first_play.submit.await_args.args == (
        "onlyfans", "protected_frame",
        {"media_id": MEDIA, "content_type": "post", "content_id": 11}, 3,
    )
    assert not first_play.path.with_suffix(".tried").exists()


async def test_a_failed_thumbnail_waits_a_day(first_play):
    first_play.submit.return_value = SimpleNamespace(success=False, message="refused", payload=None)
    await asyncio.gather(*(first_play.play() for _ in range(5)))
    first_play.submit.assert_awaited_once()

    claim = first_play.path.with_suffix(".tried")
    yesterday = claim.stat().st_mtime - 25 * 60 * 60
    os.utime(claim, (yesterday, yesterday))
    await first_play.play()
    assert first_play.submit.await_count == 2


async def test_a_video_on_disk_needs_no_licence(first_play, tmp_path):
    file = tmp_path / "saved.mp4"
    file.write_bytes(b"video")
    first_play.media.filepaths = [SimpleNamespace(filepath=str(file))]
    await first_play.play()
    first_play.submit.assert_not_awaited()


KEY_ID, KEY = "11" * 16, "22" * 16


def _manifest(*heights: int, key_id: str = KEY_ID) -> dict[str, Any]:
    protection = {"@cenc:default_KID": f"{key_id[:8]}-{key_id[8:]}"}
    return {"MPD": {"Period": {"AdaptationSet": [
        {"@mimeType": "audio/mp4", "Representation": {"BaseURL": "audio.mp4"}},
        {"@mimeType": "video/mp4", "ContentProtection": protection, "Representation": [
            {"@height": str(height), "BaseURL": f"{height}.mp4"} for height in heights
        ]},
    ]}}}


def test_the_smallest_quality_the_key_opens_is_used():
    assert frame_module.smallest_video(_manifest(1846, 240, 720), KEY_ID) == "240.mp4"
    assert frame_module.smallest_video(_manifest(240, key_id="33" * 16), KEY_ID) is None


@needs_ffmpeg
async def test_a_worker_decrypts_one_frame(cdn, monkeypatch, tmp_path):
    source = tmp_path / "encrypted.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=140x240:d=30:r=25",
         "-c:v", "libx264", "-b:v", "2M", "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
         "-encryption_scheme", "cenc-aes-ctr", "-encryption_key", KEY,
         "-encryption_kid", KEY_ID, str(source)],
        check=True,
    )
    cdn.body = source.read_bytes()
    assert len(cdn.body) > frame_module._START_BYTES, "only the start may be downloaded"
    database = SimpleNamespace(disconnect=Mock())
    create_database = Mock(return_value=database)
    monkeypatch.setattr(frame_module, "create_usr_database_manager", create_database)

    def load(_site, _media_id, site_db):
        assert site_db is database, "the API's shared connections don't open in a worker"
        return SimpleNamespace(
            drm_media=SimpleNamespace(content_type=None, content_id=None), cookies="signed=1",
            manifest_directory=cdn.url.removesuffix("clip.mp4"),
        )

    monkeypatch.setattr(media_module, "load_drm_playback_context", load)
    manifest = _manifest(240)
    manifest["MPD"]["Period"]["AdaptationSet"][1]["Representation"][0]["BaseURL"] = "clip.mp4"
    drm = SimpleNamespace(
        get_manifest=AsyncMock(return_value=manifest),
        resolve_drm=AsyncMock(return_value=("video", "audio", f"{KEY_ID}:{KEY}")),
    )
    async with aiohttp.ClientSession() as session:
        async def request(url, *, premade_settings, custom_cookies, range_header):
            assert premade_settings == ""
            return await session.get(url, headers={"Cookie": custom_cookies, **range_header})

        authed: Any = SimpleNamespace(
            drm=drm, get_requester=lambda: SimpleNamespace(request=request)
        )
        result = await frame_module.protected_frame(
            authed, SimpleNamespace(site="OnlyFans"),
            {"media_id": MEDIA, "content_type": "post", "content_id": 11},
        )
    create_database.assert_called_once_with(site="onlyfans", read_only=True)
    database.disconnect.assert_called_once()
    drm.resolve_drm.assert_awaited_once()
    assert list(result) == ["png_base64"]
    png = tmp_path / "frame.png"
    png.write_bytes(base64.b64decode(result["png_base64"]))
    # The same picture as in the original, not decrypted noise.
    clear = tmp_path / "clear.png"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=140x240:d=2:r=25",
         "-ss", "1", "-frames:v", "1", str(clear)], check=True,
    )
    compared = subprocess.run(
        ["ffmpeg", "-i", str(png), "-i", str(clear), "-lavfi",
         "[0]scale=140:240[a];[a][1]ssim", "-f", "null", "-"],
        check=True, capture_output=True, text=True,
    ).stderr
    assert float(compared.rsplit("All:", 1)[1].split()[0]) > 0.6


# --- saving links per account --------------------------------------------------------


def _save(media: list[Any], auth_user_id: int | None) -> list[tuple[str, Any]]:
    from ultima_scraper_backend.manager import BackendManager

    executed: list[tuple[str, Any]] = []

    class Rows(list):
        def close(self) -> None: ...

    session = SimpleNamespace(
        begin_nested=nullcontext, exec=lambda _s: Rows(), add=lambda _v: None,
        flush=lambda: None,
        execute=lambda statement, params=None: executed.append((str(statement), params)) or Rows(),
    )
    from urllib.parse import urlparse

    content: Any = SimpleNamespace(
        media=media, previews=[], created_at=None,
        url_picker=lambda m: urlparse(m.resolved_url) if m.resolved_url else None,
    )
    manager = BackendManager.__new__(BackendManager)
    assert manager._save_media_for_content(
        session, content, 2, 1, "post", auth_user_id=auth_user_id
    ) == len(media)
    return [entry for entry in executed if "media_urls" in entry[0]]


def test_a_protected_videos_links_are_saved_for_the_account():
    protected = _QueuedMedia({
        "id": 1, "url": "https://cdn/a.mpd", "type": "video", "drm": True,
        "drm_payload": {"dash_manifest": "https://cdn/a.mpd"}, "thumbnail_url": "https://cdn/t.jpg",
    })
    plain = _QueuedMedia({"id": 2, "url": "https://cdn/b.mp4", "type": "video"})
    locked = _QueuedMedia({"id": 3, "url": None, "type": "video", "drm": True})
    ((_statement, rows),) = _save([protected, plain, locked], 30)
    assert rows == [{
        "media_id": 1, "auth_id": 30, "url": "https://cdn/a.mpd",
        "thumbnail_url": "https://cdn/t.jpg", "expires_at": None,
    }]
    assert _save([protected], None) == []
