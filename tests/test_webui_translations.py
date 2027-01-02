from __future__ import annotations

import hashlib
import json
from compression import zstd
from pathlib import Path

import httpx
import pytest

from ultima_webui_server import translations as tr


def _record(rid: str, file_type: str, version: str, source="ja", target="en", filter_expression="", payload=b"x"):
    compressed = zstd.compress(payload)
    return {
        "id": rid,
        "name": f"{file_type}.{source}{target}.bin",
        "fileType": file_type,
        "version": version,
        "sourceLanguage": source,
        "targetLanguage": target,
        "filter_expression": filter_expression,
        "decompressedHash": hashlib.sha256(payload).hexdigest(),
        "decompressedSize": len(payload),
        "attachment": {
            "hash": hashlib.sha256(compressed).hexdigest(),
            "size": len(compressed),
            "location": f"main/{rid}.zst",
            "mimetype": "application/zstd",
        },
        "_compressed": compressed,
    }


def _rid(n: int) -> str:
    return f"00000000-0000-0000-0000-{n:012d}"


def test_versions_rank_releases_above_their_alphas() -> None:
    assert tr.version_key("3.1") > tr.version_key("3.1a2") > tr.version_key("3.0")
    assert tr.version_key("v3") is None


def test_models_take_the_newest_complete_desktop_set_of_one_version() -> None:
    android = "env.appinfo.OS == 'Android'"
    desktop = "env.appinfo.OS != 'Android'"
    nightly = "env.channel == 'default' || env.channel == 'nightly'"
    records = [
        # ja→en: desktop gets 3.0 base; 3.1 is Android only; 3.0a1 is nightly only.
        _record(_rid(1), "model", "3.0", filter_expression=desktop),
        _record(_rid(2), "vocab", "3.0", filter_expression=desktop),
        _record(_rid(3), "model", "3.1", filter_expression=android),
        _record(_rid(4), "vocab", "3.1", filter_expression=android),
        _record(_rid(5), "model", "3.2a1", filter_expression=nightly),
        _record(_rid(6), "vocab", "3.2a1", filter_expression=nightly),
        # en→ja: 3.1 lacks a vocabulary, so 3.0 with split vocabularies wins.
        _record(_rid(7), "model", "3.1", "en", "ja"),
        _record(_rid(8), "model", "3.0", "en", "ja"),
        _record(_rid(9), "srcvocab", "3.0", "en", "ja"),
        _record(_rid(10), "trgvocab", "3.0", "en", "ja"),
        _record(_rid(11), "lex", "3.0", "en", "ja"),
        # Models for another engine generation are ignored.
        _record(_rid(12), "model", "2.0", "fr", "en"),
        _record(_rid(13), "vocab", "2.0", "fr", "en"),
    ]
    chosen = tr.select_models(records)

    assert set(chosen) == {("ja", "en"), ("en", "ja")}
    assert {t: r["id"] for t, r in chosen[("ja", "en")].items()} == {"model": _rid(1), "vocab": _rid(2)}
    assert sorted(chosen[("en", "ja")]) == ["lex", "model", "srcvocab", "trgvocab"]


def _mirror(tmp_path: Path, engine: list[dict], models: list[dict], calls: list[str]) -> tr.TranslationsMirror:
    by_location = {r["attachment"]["location"]: r["_compressed"] for r in engine + models}

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        calls.append(url)
        if url.endswith(f"{tr.ENGINE_COLLECTION}/records"):
            return httpx.Response(200, json={"data": [{k: v for k, v in r.items() if k != "_compressed"} for r in engine]})
        if url.endswith(f"{tr.MODELS_COLLECTION}/records"):
            return httpx.Response(200, json={"data": [{k: v for k, v in r.items() if k != "_compressed"} for r in models]})
        location = url.removeprefix(tr.ATTACHMENTS_BASE + "/")
        return httpx.Response(200, content=by_location[location])

    return tr.TranslationsMirror(tmp_path, client=lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))


async def test_files_are_verified_decompressed_and_fetched_once(tmp_path: Path) -> None:
    engine = [_record(_rid(20), "model", "4.0", payload=b"wasm") | {"name": "bergamot-translator", "release": "v0.6.0"}]
    models = [_record(_rid(1), "model", "3.0", payload=b"weights"), _record(_rid(2), "vocab", "3.0", payload=b"spm")]
    calls: list[str] = []
    mirror = _mirror(tmp_path, engine, models, calls)

    registry, _ = await mirror.registry()
    assert registry.engine and registry.engine.id == _rid(20)
    assert registry.models[0].files["model"].alignment == 256

    assert (await mirror.file(_rid(1))).read_bytes() == b"weights"
    assert (await mirror.file(_rid(1))).read_bytes() == b"weights"
    assert sum(c.startswith(tr.ATTACHMENTS_BASE) for c in calls) == 1

    with pytest.raises(KeyError):
        await mirror.file(_rid(99))
    with pytest.raises(KeyError):
        await mirror.file("../../etc/passwd")


async def test_a_tampered_download_is_rejected(tmp_path: Path) -> None:
    models = [_record(_rid(1), "model", "3.0"), _record(_rid(2), "vocab", "3.0")]
    models[0]["_compressed"] = zstd.compress(b"something else")
    mirror = _mirror(tmp_path, [], models, [])

    with pytest.raises(ValueError):
        await mirror.file(_rid(1))
    assert not (tmp_path / "files" / f"{_rid(1)}.bin").exists()


async def test_saved_records_are_used_when_mozilla_is_unreachable(tmp_path: Path) -> None:
    models = [_record(_rid(1), "model", "3.0"), _record(_rid(2), "vocab", "3.0")]
    for collection, records in ((tr.ENGINE_COLLECTION, []), (tr.MODELS_COLLECTION, models)):
        (tmp_path / f"{collection}.json").write_text(json.dumps([{k: v for k, v in r.items() if k != "_compressed"} for r in records]))

    def offline(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline")

    mirror = tr.TranslationsMirror(
        tmp_path,
        client=lambda: httpx.AsyncClient(transport=httpx.MockTransport(offline)),
        clock=lambda: 10**12,  # far past the saved lists' age limit
    )
    registry, _ = await mirror.registry()
    assert [(m.source, m.target) for m in registry.models] == [("ja", "en")]

    empty = tr.TranslationsMirror(tmp_path / "empty", client=mirror._client)
    with pytest.raises(tr.Unavailable):
        await empty.registry()
