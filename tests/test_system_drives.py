"""Drive listing must not wait on slow network mounts or wake automounts."""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import NamedTuple

import pytest
from ultima_scraper_backend.api.routes import system as system_routes


class Usage(NamedTuple):
    total: int
    used: int
    free: int
    percent: float


class Partition(NamedTuple):
    device: str
    mountpoint: str
    fstype: str
    opts: str

GIB = 1024**3


def _clear_probe_state() -> None:
    # A probe released at teardown can still be writing its reading; clearing
    # before it finishes lets that reading leak into the next test.
    for probe in list(system_routes._disk_usage_probes.values()):
        probe.done.wait(2)
    system_routes._disk_usage_probes.clear()
    system_routes._disk_usage_cache.clear()


@pytest.fixture(autouse=True)
def fresh_probe_state() -> Iterator[None]:
    _clear_probe_state()
    yield
    _clear_probe_state()


@pytest.fixture
def slow_mount(monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    """/slow blocks until released, /gone errors, anything else answers at once."""
    state = SimpleNamespace(release=threading.Event(), calls=[])

    def disk_usage(mountpoint: str) -> Usage:
        state.calls.append(mountpoint)
        if mountpoint == "/slow":
            state.release.wait(10)
        if mountpoint == "/gone":
            raise OSError("Transport endpoint is not connected")
        return Usage(100 * GIB, 40 * GIB, 60 * GIB, 40.0)

    monkeypatch.setattr(system_routes.psutil, "disk_usage", disk_usage)
    yield state
    state.release.set()


def test_mount_point_comes_from_the_mount_table_without_touching_remote_mounts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mounts = [("/", "ext4"), ("/mnt/xdrive", "autofs"), ("/mnt/xdrive", "fuse.sshfs"), ("/mnt/nas", "nfs4")]
    monkeypatch.setattr(system_routes, "_mount_table", lambda: mounts)

    def no_stat(path: str) -> str:
        raise AssertionError(f"stat'ed {path}")

    monkeypatch.setattr(system_routes.os.path, "realpath", no_stat)
    monkeypatch.setattr(system_routes.os.path, "ismount", no_stat)

    assert system_routes._get_mount_point("/mnt/xdrive/DHS") == "/mnt/xdrive"
    assert system_routes._get_mount_point("/mnt/nas/media/../DHS") == "/mnt/nas"
    assert system_routes._get_mount_point("/mnt/xdrive") == "/mnt/xdrive"


def test_mount_point_follows_symlinks_on_local_disks(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    data_disk = tmp_path / "disk"
    (data_disk / "downloads").mkdir(parents=True)
    link = tmp_path / "shortcut"
    link.symlink_to(data_disk / "downloads")
    mounts = [("/", "ext4"), (str(data_disk), "ext4")]
    monkeypatch.setattr(system_routes, "_mount_table", lambda: mounts)

    assert system_routes._get_mount_point(str(link)) == str(data_disk)


def test_mount_point_falls_back_to_stat_walk_without_a_mount_table(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    no_mounts: list[tuple[str, str]] = []
    monkeypatch.setattr(system_routes, "_mount_table", lambda: no_mounts)

    assert os.path.ismount(system_routes._get_mount_point(str(tmp_path)))


def test_disk_usage_does_not_wait_for_a_slow_mount(slow_mount: SimpleNamespace) -> None:
    started = time.monotonic()
    usages = system_routes._disk_usages(["/fast", "/slow", "/gone"], timeout=0.1)

    assert time.monotonic() - started < 1
    assert set(usages) == {"/fast"}


def test_a_slow_mount_gets_one_probe_at_a_time(slow_mount: SimpleNamespace) -> None:
    system_routes._disk_usages(["/slow"], timeout=0.05)
    system_routes._disk_usages(["/slow"], timeout=0.05)

    assert slow_mount.calls.count("/slow") == 1

    slow_mount.release.set()
    system_routes._disk_usage_probes["/slow"].done.wait(2)
    assert "/slow" in system_routes._disk_usages(["/slow"], timeout=1)


def test_a_slow_mount_reports_its_last_reading(slow_mount: SimpleNamespace) -> None:
    slow_mount.release.set()
    assert "/slow" in system_routes._disk_usages(["/slow"], timeout=1)

    slow_mount.release.clear()
    usages = system_routes._disk_usages(["/slow"], timeout=0.05)

    assert usages["/slow"].total == 100 * GIB


def test_a_stale_reading_is_not_reported(slow_mount: SimpleNamespace) -> None:
    system_routes._disk_usage_cache["/slow"] = (
        time.monotonic() - system_routes._DISK_USAGE_CACHE_TTL_S - 1,
        Usage(1, 1, 0, 100.0),
    )

    assert system_routes._disk_usages(["/slow"], timeout=0.05) == {}


def test_system_drives_leave_out_a_mount_that_does_not_answer(
    slow_mount: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        system_routes.psutil,
        "disk_partitions",
        lambda all=False: [
            Partition("/dev/sda1", "/fast", "ext4", "rw"),
            Partition("systemd-1", "/slow", "autofs", "rw"),
            Partition("host:/x", "/slow", "fuse.sshfs", "rw"),
            Partition("nas:/gone", "/gone", "nfs4", "rw"),
        ],
    )
    monkeypatch.setattr(system_routes, "_DISK_USAGE_TIMEOUT_S", 0.1)

    started = time.monotonic()
    drives = system_routes._get_system_drives()

    assert time.monotonic() - started < 1
    assert [drive["path"] for drive in drives] == ["/fast"]
