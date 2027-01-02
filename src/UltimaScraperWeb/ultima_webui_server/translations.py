"""A local mirror of Firefox's offline translation engine and language models.

The WebUI translates scraped text (bios, captions, chat messages) in the
reader's browser. Chrome has a built-in translator; other browsers run
Bergamot, the engine Firefox uses, in a web worker. This module fetches that
engine and its models from Mozilla's Remote Settings once, checks their
hashes, decompresses them and keeps them under the data directory, so readers'
browsers only ever talk to this server.

Nothing translated is stored here: only Mozilla's published files.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from collections import defaultdict
from collections.abc import Callable, Iterable
from compression import zstd
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

logger = logging.getLogger("ultima_webui_server.translations")

RECORDS_BASE = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections"
ATTACHMENTS_BASE = "https://firefox-settings-attachments.cdn.mozilla.net"
ENGINE_COLLECTION = "translations-wasm-v2"
MODELS_COLLECTION = "translations-models-v2"

# The vendored engine glue (webui/public/translations/bergamot-translator.js)
# is Bergamot 4.x, which reads models of major version 3.
ENGINE_MAJOR_VERSION = 4
MODEL_MAJOR_VERSION = 3

RECORDS_MAX_AGE_SECONDS = 24 * 60 * 60
ALIGNMENTS = {"model": 256, "lex": 64, "vocab": 64, "srcvocab": 64, "trgvocab": 64}

_VERSION = re.compile(r"^(\d+)\.(\d+)(?:a(\d+))?$")
_RECORD_ID = re.compile(r"^[0-9a-f-]{36}$")


def version_key(version: str) -> tuple[int, int, int, int] | None:
    """`3.1` sorts above `3.1a2`, which sorts above `3.0`."""
    match = _VERSION.match(version)
    if not match:
        return None
    major, minor, alpha = match.groups()
    return (int(major), int(minor), 0 if alpha else 1, int(alpha or 0))


def for_desktop(record: dict[str, Any]) -> bool:
    """Firefox gates some records on its platform or release channel. A browser
    reading the WebUI is treated as desktop Firefox on the release channel."""
    expression = (record.get("filter_expression") or "").strip()
    return expression in ("", "env.appinfo.OS != 'Android'")


def _major(record: dict[str, Any]) -> int | None:
    key = version_key(str(record.get("version", "")))
    return key[0] if key else None


def select_engine(records: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    usable = [
        r
        for r in records
        if r.get("name") == "bergamot-translator"
        and for_desktop(r)
        and _major(r) == ENGINE_MAJOR_VERSION
        and r.get("attachment")
    ]
    return max(usable, key=lambda r: version_key(r["version"]), default=None)


def select_models(records: Iterable[dict[str, Any]]) -> dict[tuple[str, str], dict[str, dict[str, Any]]]:
    """For each language pair, the files of its newest complete model.

    Files are taken together from one version: mixing a 3.1 model with a 3.0
    vocabulary would not load.
    """
    sets: dict[tuple[str, str, str], dict[str, dict[str, Any]]] = defaultdict(dict)
    for record in records:
        if not (for_desktop(record) and _major(record) == MODEL_MAJOR_VERSION and record.get("attachment")):
            continue
        file_type = record.get("fileType")
        if file_type not in ALIGNMENTS:
            continue
        key = (record["sourceLanguage"], record["targetLanguage"], record["version"])
        sets[key][file_type] = record

    chosen: dict[tuple[str, str], tuple[tuple, dict[str, dict[str, Any]]]] = {}
    for (source, target, version), files in sets.items():
        has_vocab = "vocab" in files or ("srcvocab" in files and "trgvocab" in files)
        if "model" not in files or not has_vocab:
            continue
        rank = version_key(version)
        current = chosen.get((source, target))
        if current is None or rank > current[0]:
            chosen[(source, target)] = (rank, files)
    return {pair: files for pair, (_rank, files) in chosen.items()}


class FileOut(BaseModel):
    id: str
    name: str
    size: int
    alignment: int


class ModelOut(BaseModel):
    source: str
    target: str
    version: str
    files: dict[str, FileOut]


class EngineOut(BaseModel):
    id: str
    version: str
    release: str | None = None
    size: int


class RegistryOut(BaseModel):
    engine: EngineOut | None
    models: list[ModelOut]


class Unavailable(Exception):
    """Mozilla could not be reached and nothing is cached yet."""


class TranslationsMirror:
    def __init__(
        self,
        directory: Path,
        client: Callable[[], httpx.AsyncClient] | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.directory = directory
        self.files_dir = directory / "files"
        self._client = client or (lambda: httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=120.0)))
        self._clock = clock
        self._records_lock = asyncio.Lock()
        self._file_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._registry: tuple[float, dict[str, dict[str, Any]], RegistryOut] | None = None

    # ---- records --------------------------------------------------------

    def _records_path(self, collection: str) -> Path:
        return self.directory / f"{collection}.json"

    async def _fetch_records(self, client: httpx.AsyncClient, collection: str) -> list[dict[str, Any]]:
        response = await client.get(f"{RECORDS_BASE}/{collection}/records")
        response.raise_for_status()
        records = response.json()["data"]
        if not isinstance(records, list):
            raise ValueError(f"{collection}: unexpected records payload")
        return records

    def _cached_records(self, collection: str) -> tuple[float, list[dict[str, Any]]] | None:
        path = self._records_path(collection)
        try:
            return path.stat().st_mtime, json.loads(path.read_text())
        except (OSError, ValueError):
            return None

    async def _records(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Fresh record lists when Mozilla answers, the last saved ones otherwise."""
        now = self._clock()
        cached = {c: self._cached_records(c) for c in (ENGINE_COLLECTION, MODELS_COLLECTION)}
        if all(entry and now - entry[0] < RECORDS_MAX_AGE_SECONDS for entry in cached.values()):
            return cached[ENGINE_COLLECTION][1], cached[MODELS_COLLECTION][1]  # type: ignore[index]
        try:
            async with self._client() as client:
                engine = await self._fetch_records(client, ENGINE_COLLECTION)
                models = await self._fetch_records(client, MODELS_COLLECTION)
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            if all(cached.values()):
                logger.warning("Translation records refresh failed, keeping saved ones: %s", exc)
                return cached[ENGINE_COLLECTION][1], cached[MODELS_COLLECTION][1]  # type: ignore[index]
            raise Unavailable(str(exc)) from exc
        self.directory.mkdir(parents=True, exist_ok=True)
        for collection, records in ((ENGINE_COLLECTION, engine), (MODELS_COLLECTION, models)):
            _write_atomic(self._records_path(collection), json.dumps(records).encode())
        return engine, models

    async def registry(self) -> tuple[RegistryOut, dict[str, dict[str, Any]]]:
        async with self._records_lock:
            if self._registry and self._clock() - self._registry[0] < RECORDS_MAX_AGE_SECONDS:
                return self._registry[2], self._registry[1]
            engine_records, model_records = await self._records()
            by_id: dict[str, dict[str, Any]] = {}
            engine = select_engine(engine_records)
            engine_out = None
            if engine:
                by_id[engine["id"]] = engine
                engine_out = EngineOut(
                    id=engine["id"],
                    version=engine["version"],
                    release=engine.get("release"),
                    size=int(engine.get("decompressedSize") or engine["attachment"]["size"]),
                )
            models_out = []
            for (source, target), files in sorted(select_models(model_records).items()):
                out_files = {}
                for file_type, record in files.items():
                    by_id[record["id"]] = record
                    out_files[file_type] = FileOut(
                        id=record["id"],
                        name=record["name"],
                        size=int(record.get("decompressedSize") or record["attachment"]["size"]),
                        alignment=ALIGNMENTS[file_type],
                    )
                version = next(iter(files.values()))["version"]
                models_out.append(ModelOut(source=source, target=target, version=version, files=out_files))
            registry = RegistryOut(engine=engine_out, models=models_out)
            self._registry = (self._clock(), by_id, registry)
            return registry, by_id

    # ---- files ----------------------------------------------------------

    async def file(self, record_id: str) -> Path:
        """The decompressed file of a record the registry lists, fetched on first use."""
        if not _RECORD_ID.match(record_id):
            raise KeyError(record_id)
        _registry, by_id = await self.registry()
        record = by_id.get(record_id)
        if record is None:
            raise KeyError(record_id)
        expected = record.get("decompressedHash")
        path = self.files_dir / f"{record_id}.bin"
        async with self._file_locks[record_id]:
            if path.exists():
                return path
            attachment = record["attachment"]
            try:
                async with self._client() as client:
                    response = await client.get(f"{ATTACHMENTS_BASE}/{attachment['location']}")
                    response.raise_for_status()
                    compressed = response.content
            except httpx.HTTPError as exc:
                raise Unavailable(str(exc)) from exc
            data = await asyncio.to_thread(_verify_and_decompress, record, compressed)
            self.files_dir.mkdir(parents=True, exist_ok=True)
            await asyncio.to_thread(_write_atomic, path, data)
            logger.info("Mirrored translation file %s (%s, %d bytes, sha256 %s)", record_id, record.get("name"), len(data), expected)
            return path


def _verify_and_decompress(record: dict[str, Any], compressed: bytes) -> bytes:
    attachment = record["attachment"]
    if hashlib.sha256(compressed).hexdigest() != attachment["hash"]:
        raise ValueError(f"{record['id']}: download does not match its published hash")
    data = zstd.decompress(compressed) if attachment.get("mimetype") == "application/zstd" else compressed
    expected = record.get("decompressedHash")
    if expected and hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"{record['id']}: decompressed file does not match its published hash")
    return data


def _write_atomic(path: Path, data: bytes) -> None:
    temporary = path.with_suffix(path.suffix + ".part")
    temporary.write_bytes(data)
    temporary.replace(path)


def translations_router(mirror: TranslationsMirror, require: Callable[..., None]) -> APIRouter:
    router = APIRouter(prefix="/webui/api/v1/translations", dependencies=[Depends(require)])

    @router.get("/registry", response_model=RegistryOut)
    async def registry() -> RegistryOut:
        try:
            out, _by_id = await mirror.registry()
        except Unavailable as exc:
            raise HTTPException(503, "The translation models could not be fetched from Mozilla.") from exc
        return out

    @router.get("/files/{record_id}")
    async def file(record_id: str) -> FileResponse:
        try:
            path = await mirror.file(record_id)
        except KeyError as exc:
            raise HTTPException(404, "No such translation file.") from exc
        except Unavailable as exc:
            raise HTTPException(503, "The translation file could not be fetched from Mozilla.") from exc
        except ValueError as exc:
            logger.error("Rejected translation file: %s", exc)
            raise HTTPException(502, "The translation file failed its integrity check.") from exc
        # A record id names one published file; a new version gets a new id.
        return FileResponse(
            path,
            media_type="application/octet-stream",
            headers={"Cache-Control": "private, max-age=31536000, immutable"},
        )

    return router
