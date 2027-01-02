"""A player that stops reading doesn't hold the site's connection open."""

from __future__ import annotations

import asyncio
import contextlib
import random
from types import SimpleNamespace
from typing import Any

import pytest
import uvicorn
from aiohttp import web
from aiohttp.test_utils import TestServer
from fastapi import FastAPI, Header
from ultima_scraper_backend.api.routes import media as media_module

# More than the sockets between the site and the player can hold.
BODY = random.Random(7).randbytes(32 * 1024 * 1024)


@pytest.fixture
async def cdn(monkeypatch):
    """A site that counts the videos it is sending and records the parts asked for."""
    seen = SimpleNamespace(sending=0, parts=[], status=206, etag='"one"', ranges=True)

    async def serve(request: web.Request) -> web.StreamResponse:
        part = request.headers.get("Range")
        seen.parts.append(part)
        start = request.http_range.start or 0
        stop = request.http_range.stop or len(BODY)
        headers = {"Content-Length": str(stop - start), "ETag": seen.etag}
        status = 200
        if part and seen.ranges:
            status = seen.status
            headers["Content-Range"] = f"bytes {start}-{stop - 1}/{len(BODY)}"
        response = web.StreamResponse(status=status, headers=headers)
        seen.sending += 1
        try:
            await response.prepare(request)
            for at in range(start, stop, 65536):
                await response.write(BODY[at : min(at + 65536, stop)])
        finally:
            seen.sending -= 1
        return response

    app = web.Application()
    app.router.add_get("/clip.mp4", serve)
    monkeypatch.setattr(media_module, "_playback_sessions", {})
    monkeypatch.setattr(media_module, "_PLAYER_IDLE_SECONDS", 0.3, raising=False)
    monkeypatch.setattr(media_module, "validate_outbound_url", lambda *_a, **_k: None)
    server = TestServer(app)
    # A video still being sent must fail its test, not hold up the run.
    await server.start_server(shutdown_timeout=0.1)
    seen.url = str(server.make_url("/clip.mp4"))
    yield seen
    await media_module.close_playback_sessions()
    await server.close()


async def _open(cdn, part: str | None = None, **kwargs: Any) -> Any:
    manager = SimpleNamespace(get_account_request_context=lambda *_: None)
    return await media_module.proxy_stream_url(
        cdn.url, "onlyfans", manager, custom_cookies="signed=1", range_header=part,
        **{"playback": True, **kwargs},
    )


async def _until(condition, seconds: float = 5.0) -> bool:
    with contextlib.suppress(TimeoutError):
        async with asyncio.timeout(seconds):
            while not condition():
                await asyncio.sleep(0.02)
    return condition()


@pytest.fixture
async def backend(cdn):
    """The relay behind a real server, with a middleware as the backend has."""
    app = FastAPI()

    @app.middleware("http")
    async def passes_through(request, call_next):
        return await call_next(request)

    async def clip(range_header: str | None = Header(default=None, alias="Range")):
        return await _open(cdn, range_header)

    app.add_api_route("/clip", clip, response_model=None)
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="warning", lifespan="off"))
    running = asyncio.create_task(server.serve())
    assert await _until(lambda: server.started)
    yield server.servers[0].sockets[0].getsockname()[1]
    server.should_exit = server.force_exit = True
    # A response that never ends must fail its test, not hang the run.
    _done, left = await asyncio.wait({running}, timeout=5)
    for task in left:
        task.cancel()


async def _request(port: int, part: str = "") -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    wanted = f"Range: {part}\r\n" if part else ""
    writer.write(f"GET /clip HTTP/1.1\r\nHost: x\r\n{wanted}Connection: close\r\n\r\n".encode())
    await reader.readuntil(b"\r\n\r\n")
    return reader, writer


async def test_a_paused_player_frees_the_site_and_resumes_where_it_stopped(cdn, backend):
    reader, writer = await _request(backend)
    data = await reader.readexactly(1000)
    assert cdn.sending == 1
    # Nobody reads now: the site's connection goes, the player's stays.
    assert await _until(lambda: cdn.sending == 0)
    await asyncio.sleep(0.5)
    assert cdn.parts == [None]

    data += await reader.read(-1)
    assert data == BODY
    assert len(cdn.parts) == 2
    assert cdn.parts[1].endswith(f"-{len(BODY) - 1}")
    writer.close()


async def test_a_paused_player_that_leaves_asks_the_site_for_nothing_more(cdn, backend):
    _reader, writer = await _request(backend, "bytes=1000-")
    assert await _until(lambda: cdn.sending == 0)
    writer.transport.abort()
    await asyncio.sleep(0.5)
    assert (cdn.parts, cdn.sending) == (["bytes=1000-"], 0)


@pytest.mark.parametrize("playback", [True, False])
async def test_a_part_resumes_inside_that_part(cdn, playback):
    first, last = 1000, 20_000_000
    response = await _open(cdn, f"bytes={first}-{last}", playback=playback)
    stream = response.body_iterator
    data = bytes(await anext(stream))
    resumed = f"bytes={first + len(data)}-{last}"
    assert await _until(lambda: cdn.sending == 0)
    data += b"".join([bytes(chunk) async for chunk in stream])
    assert data == BODY[first : last + 1]
    assert cdn.parts == [f"bytes={first}-{last}", resumed]


async def test_a_player_that_keeps_reading_is_never_cut_off(cdn):
    response = await _open(cdn, "bytes=0-1999999")
    data = b""
    async for chunk in response.body_iterator:
        data += bytes(chunk)
        await asyncio.sleep(0.02)
    assert data == BODY[:2_000_000]
    assert cdn.parts == ["bytes=0-1999999"]


@pytest.mark.parametrize("change", [{"status": 403}, {"etag": '"two"'}, {"ranges": False}])
async def test_a_video_the_site_no_longer_serves_the_same_ends_with_an_error(cdn, change):
    response = await _open(cdn)
    stream = response.body_iterator
    await anext(stream)
    assert await _until(lambda: cdn.sending == 0)
    vars(cdn).update(change)
    with pytest.raises(media_module.StreamInterruptedError) as raised:
        await anext(stream)
    assert cdn.url not in str(raised.value)
    assert raised.value.__suppress_context__ or raised.value.__context__ is None
    assert await _until(lambda: cdn.sending == 0)
