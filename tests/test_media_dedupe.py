"""Hardlinking media saved under more than one path (job_system/media_dedupe.py)."""

from __future__ import annotations

import os
import time
from dataclasses import replace
from pathlib import Path

import pytest

from ultima_scraper_backend.job_system import media_dedupe
from ultima_scraper_backend.job_system.media_dedupe import (
    HashCache,
    ScanCancelled,
    iter_duplicate_groups,
    link_into_place,
    list_mounts,
    mount_of,
    normalise_ignored,
    observe,
    plan_group,
    process_groups,
)

OLD = time.time() - 3600


def _write(path: Path, data: bytes, *, age: float = OLD) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    os.utime(path, (age, age))
    return str(path)


def test_same_filesystem_copies_are_linked_and_space_is_counted(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/Free/Videos/a.mp4", b"x" * 4096)
    story = _write(tmp_path / "Stories/Free/Videos/a.mp4", b"x" * 4096)

    report = process_groups([(1, [post, story])], apply=True, hashes=HashCache())

    assert report.linked == 1
    assert report.freed_bytes == 4096
    assert os.stat(post).st_ino == os.stat(story).st_ino
    assert Path(story).read_bytes() == b"x" * 4096
    assert not list(tmp_path.rglob("*" + media_dedupe.TEMP_SUFFIX))


def test_a_scan_changes_nothing(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    story = _write(tmp_path / "Stories/a.jpg", b"same")

    report = process_groups([(1, [post, story])], apply=False, hashes=HashCache())

    assert report.files == {"keep": 1, "linkable": 1}
    assert report.bytes["linkable"] == 4
    assert os.stat(post).st_ino != os.stat(story).st_ino
    assert report.as_dict()["top_groups"][0]["media_id"] == 1


def test_already_linked_copies_are_left(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    story = str(tmp_path / "Stories/a.jpg")
    Path(story).parent.mkdir(parents=True)
    os.link(post, story)

    result, pairs = plan_group(1, [post, story], hashes=HashCache())

    assert pairs == []
    assert sorted(item.state for item in result.files) == ["already_linked", "keep"]


def test_same_size_but_different_content_is_never_linked(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"aaaa")
    story = _write(tmp_path / "Stories/a.jpg", b"bbbb")

    report = process_groups([(1, [post, story])], apply=True, hashes=HashCache())

    assert report.linked == 0
    assert report.files.get("differs") == 1
    assert Path(story).read_bytes() == b"bbbb"
    assert os.stat(post).st_ino != os.stat(story).st_ino


def test_different_sizes_differ_without_reading(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"aaaa")
    story = _write(tmp_path / "Stories/a.jpg", b"aaaaaa")
    hashes = HashCache()

    result, pairs = plan_group(1, [post, story], hashes=hashes)

    assert pairs == []
    assert [item.reason for item in result.files if item.state == "differs"] == ["different size"]
    assert hashes.bytes_read == 0


def test_copies_on_another_filesystem_are_only_reported(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    local = _write(tmp_path / "local/Posts/a.jpg", b"same")
    remote = _write(tmp_path / "nas/Stories/a.jpg", b"same")

    def fake_observe(path: str):
        item = observe(path)
        return replace(item, dev=item.dev + 1) if item and "/nas/" in path else item

    result, pairs = plan_group(1, [local, remote], hashes=HashCache(), stat=fake_observe)

    assert pairs == []
    assert sorted(item.state for item in result.files) == ["keep", "other_filesystem"]


def test_missing_and_recent_files_are_skipped(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    fresh = _write(tmp_path / "Stories/a.jpg", b"same", age=time.time())
    gone = str(tmp_path / "Messages/a.jpg")

    result, pairs = plan_group(1, [post, fresh, gone], hashes=HashCache())

    assert pairs == []
    states = {item.path: item.state for item in result.files}
    assert states == {post: "keep", fresh: "recent", gone: "missing"}


def test_the_most_linked_copy_is_kept(tmp_path: Path) -> None:
    lone = _write(tmp_path / "Posts/a.jpg", b"same", age=OLD - 100)
    shared = _write(tmp_path / "Stories/a.jpg", b"same")
    os.link(shared, tmp_path / "Stories/b.jpg")

    result, pairs = plan_group(1, [lone, shared], hashes=HashCache())

    assert [(keeper.path, duplicate.path) for keeper, duplicate in pairs] == [(shared, lone)]


def test_a_file_changed_after_checking_is_not_linked(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    story = _write(tmp_path / "Stories/a.jpg", b"same")
    _, [(keeper, duplicate)] = plan_group(1, [post, story], hashes=HashCache())
    Path(story).write_bytes(b"new!")

    ok, reason, freed = link_into_place(keeper, duplicate)

    assert (ok, reason, freed) == (False, "changed since it was checked", 0)
    assert Path(story).read_bytes() == b"new!"


def test_a_failed_link_leaves_the_copy_in_place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    story = _write(tmp_path / "Stories/a.jpg", b"same")
    _, [(keeper, duplicate)] = plan_group(1, [post, story], hashes=HashCache())

    def refuse(source, dest):
        raise OSError(18, "Invalid cross-device link")

    monkeypatch.setattr(media_dedupe.os, "link", refuse)
    ok, reason, _ = link_into_place(keeper, duplicate)

    assert not ok and "can't link here" in reason
    assert Path(story).read_bytes() == b"same"
    assert os.stat(post).st_ino != os.stat(story).st_ino


def test_a_failed_rename_removes_the_temporary_link(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"same")
    story = _write(tmp_path / "Stories/a.jpg", b"same")
    _, [(keeper, duplicate)] = plan_group(1, [post, story], hashes=HashCache())

    def refuse(source, dest):
        raise OSError(13, "Permission denied")

    monkeypatch.setattr(media_dedupe.os, "replace", refuse)
    ok, _, _ = link_into_place(keeper, duplicate)

    assert not ok
    assert not Path(story + media_dedupe.TEMP_SUFFIX).exists()
    assert Path(story).read_bytes() == b"same"


def test_a_kept_copy_shared_by_groups_is_read_once(tmp_path: Path) -> None:
    keeper = _write(tmp_path / "Posts/a.jpg", b"x" * 1000)
    one = _write(tmp_path / "Stories/a.jpg", b"x" * 1000)
    two = _write(tmp_path / "Messages/a.jpg", b"x" * 1000)
    hashes = HashCache()

    plan_group(1, [keeper, one, two], hashes=hashes)

    assert hashes.bytes_read == 3000


def test_cancelling_stops_between_groups(tmp_path: Path) -> None:
    groups = [(i, [_write(tmp_path / f"{i}/a", b"s"), _write(tmp_path / f"{i}/b", b"s")]) for i in range(5)]
    calls = []

    def checkpoint() -> None:
        calls.append(1)
        if len(calls) > 2:
            raise ScanCancelled

    with pytest.raises(ScanCancelled):
        process_groups(groups, apply=True, checkpoint=checkpoint, hashes=HashCache(), workers=1)
    linked = sum(os.stat(paths[0]).st_ino == os.stat(paths[1]).st_ino for _, paths in groups)
    assert linked == 2


def test_groups_are_read_a_batch_at_a_time_in_id_order() -> None:
    rows = [(media_id, [f"/a/{media_id}", f"/b/{media_id}"]) for media_id in (3, 5, 8, 13, 21)]
    seen: list[tuple[int, int]] = []

    def fetch(after: int, limit: int):
        seen.append((after, limit))
        return [row for row in rows if row[0] > after][:limit]

    groups = list(iter_duplicate_groups(fetch, batch_size=2))

    assert [media_id for media_id, _ in groups] == [3, 5, 8, 13, 21]
    assert seen == [(0, 2), (5, 2), (13, 2)]


def test_copies_under_an_ignored_mount_are_never_read_or_linked(tmp_path: Path) -> None:
    post = _write(tmp_path / "keep/Posts/a.jpg", b"same")
    story = _write(tmp_path / "skip/Stories/a.jpg", b"same")
    hashes = HashCache()
    looked_at: list[str] = []

    def stat(path: str):
        looked_at.append(path)
        return observe(path)

    result, pairs = plan_group(1, [post, story], hashes=hashes, stat=stat, ignored=(str(tmp_path / "skip"),))
    report = process_groups([(1, [post, story])], apply=True, hashes=hashes, ignored=(str(tmp_path / "skip"),))

    assert {item.path: item.state for item in result.files} == {post: "keep", story: "ignored"}
    assert pairs == [] and looked_at == [post] and hashes.bytes_read == 0
    assert report.linked == 0 and report.files["ignored"] == 1
    assert os.stat(post).st_ino != os.stat(story).st_ino


def test_an_ignored_mount_does_not_ignore_a_sibling_with_the_same_prefix(tmp_path: Path) -> None:
    post = _write(tmp_path / "media/a.jpg", b"same")
    story = _write(tmp_path / "media2/a.jpg", b"same")

    result, pairs = plan_group(1, [post, story], hashes=HashCache(), ignored=(str(tmp_path / "media"),))

    assert {item.path: item.state for item in result.files} == {post: "ignored", story: "keep"}
    assert pairs == []


def test_ignored_paths_are_tidied_and_never_everything() -> None:
    assert normalise_ignored(["/mnt/media/", " /mnt/media", "/", "relative/dir", "", "/mnt/a/../b"]) == (
        "/mnt/b",
        "/mnt/media",
    )


def test_mounts_are_read_from_mountinfo_without_system_filesystems(tmp_path: Path) -> None:
    info = tmp_path / "mountinfo"
    info.write_text(
        "24 29 0:23 / /proc rw - proc proc rw\n"
        "29 1 259:2 / / rw - ext4 /dev/nvme0n1p2 rw\n"
        "40 29 0:50 / /mnt/media rw - nfs4 nas:/mnt/pool/media rw\n"
        "41 29 0:51 / /mnt/My\\040Drive rw - ext4 /dev/sdb1 rw\n"
        "42 29 0:52 / /tmp rw - tmpfs tmpfs rw\n"
        "43 29 7:1 / /var/lib/snapd/snap/core/1 ro - squashfs /dev/loop1 ro\n"
    )

    mounts = list_mounts(str(info))

    assert [(m.path, m.fstype) for m in mounts] == [("/", "ext4"), ("/mnt/My Drive", "ext4"), ("/mnt/media", "nfs4")]
    assert mounts[2].source == "nas:/mnt/pool/media"
    points = [m.path for m in mounts]
    assert mount_of("/mnt/media/x/a.jpg", points) == "/mnt/media"
    assert mount_of("/mnt/media2/a.jpg", points) == "/"


def test_a_scan_reports_space_per_mount(tmp_path: Path) -> None:
    post = _write(tmp_path / "Posts/a.jpg", b"x" * 10)
    story = _write(tmp_path / "Stories/a.jpg", b"x" * 10)

    report = process_groups(
        [(1, [post, story, "/elsewhere/a.jpg"])], apply=False, hashes=HashCache(), mount_points=("/", str(tmp_path))
    ).as_dict()

    assert report["mounts"] == {str(tmp_path): {"files": 2, "reclaimable_bytes": 10}}


async def test_the_routes_scan_then_link_the_chosen_media(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import asyncio
    from types import SimpleNamespace

    import httpx
    from fastapi import FastAPI
    from ultima_scraper_backend.api import dependencies
    from ultima_scraper_backend.api.routes import media_dedupe as routes

    one = [_write(tmp_path / "Posts/1.jpg", b"one"), _write(tmp_path / "Stories/1.jpg", b"one")]
    two = [_write(tmp_path / "Posts/2.jpg", b"twotwo"), _write(tmp_path / "Stories/2.jpg", b"twotwo")]
    groups = {1: one, 2: two}
    monkeypatch.setattr(
        routes.media_dedupe,
        "site_batch_fetcher",
        lambda site: lambda after, limit: [(m, p) for m, p in sorted(groups.items()) if m > after][:limit],
    )
    monkeypatch.setattr(
        routes.media_dedupe, "site_chosen_groups", lambda site, ids: [(m, groups[m]) for m in ids if m in groups]
    )
    monkeypatch.setattr(routes, "_local", {})

    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[dependencies.get_backend_instance] = lambda: SimpleNamespace(
        redis=None, instance_id="test"
    )

    async def settle() -> None:
        while routes._tasks:
            await asyncio.gather(*routes._tasks)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
        assert (await client.post("/dedupe/scan")).json() == {"started": True}
        await settle()
        scan = (await client.get("/dedupe/scan")).json()
        assert (await client.post("/dedupe/apply", json={"media_ids": []})).status_code == 400
        assert (await client.post("/dedupe/apply", json={"media_ids": [2]})).status_code == 202
        await settle()
        status = (await client.get("/dedupe/status")).json()
        ignore = await client.put("/dedupe/ignored-mounts", json={"paths": [str(tmp_path / "Stories") + "/", "x"]})
        mounts = (await client.get("/dedupe/mounts")).json()
        assert (await client.post("/dedupe/scan")).json() == {"started": True}
        await settle()
        ignored_scan = (await client.get("/dedupe/scan")).json()

    assert scan["running"] is False
    assert scan["result"]["bytes"]["linkable"] == 3 + 6
    assert [group["media_id"] for group in scan["result"]["top_groups"]] == [2, 1]
    assert status["result"]["linked"] == 1
    assert status["result"]["freed_bytes"] == 6
    assert os.stat(two[0]).st_ino == os.stat(two[1]).st_ino
    assert os.stat(one[0]).st_ino != os.stat(one[1]).st_ino
    assert ignore.json() == {"ignored": [str(tmp_path / "Stories")]}
    assert mounts["ignored"] == [str(tmp_path / "Stories")]
    assert ignored_scan["ignored_mounts"] == [str(tmp_path / "Stories")]
    assert ignored_scan["result"]["files"]["ignored"] == 2
    assert "linkable" not in ignored_scan["result"]["files"]
