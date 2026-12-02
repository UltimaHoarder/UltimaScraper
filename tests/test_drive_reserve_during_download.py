"""A download moves to another drive once its drive reaches the reserve.

The drive is picked when a task starts, for the bytes it knows of. Sites often
give no media sizes, so a task can start with nothing to hold back and then
fill the drive past its "Min Free Reserve" (job-2454fbacba77 ran /mnt/DHS out
of space this way). Each page is checked again before it downloads.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from ultima_scraper_backend.config import (
    DownloadPathSetup,
    Drive,
    UltimaScraperCollectionConfig,
)
from ultima_scraper_backend.job_system import drive_reservations
from ultima_scraper_backend.job_system.drive_selection import (
    DriveSelectionError,
    drive_keeps_reserve,
    select_user_destination,
)
from ultima_scraper_backend.job_system.handlers.download.streaming import (
    _SpaceReservation,
    drive_for_next_page,
)

RESERVE = 20 * 1024**3


@pytest.fixture(autouse=True)
def reservations_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    path = tmp_path / "reservations.json"
    monkeypatch.setenv("ULTIMA_DRIVE_RESERVATIONS_FILE", str(path))
    return path


def _config(*roots: Path) -> UltimaScraperCollectionConfig:
    config = UltimaScraperCollectionConfig()
    config.settings.download_setup = DownloadPathSetup(
        drives=[Drive(directories=[root], minimum_space=RESERVE, overflow=True) for root in roots]
    )
    return config


def _free_space(monkeypatch: pytest.MonkeyPatch, free: dict[Path, int]) -> None:
    def disk_usage(path: str | Path) -> SimpleNamespace:
        path = Path(path)
        root = next(root for root in free if path == root or root in path.parents)
        return SimpleNamespace(free=free[root])

    monkeypatch.setattr(
        "ultima_scraper_backend.job_system.drive_selection.shutil.disk_usage",
        disk_usage,
    )


def _page(*sizes: int) -> list[SimpleNamespace]:
    return [SimpleNamespace(medias=[SimpleNamespace(size=size) for size in sizes])]


async def _next(
    selection,
    page: list[SimpleNamespace],
    config: UltimaScraperCollectionConfig,
    *,
    ignore_space_requirements: bool = False,
    offload: object | None = None,
):
    return await drive_for_next_page(
        selection,
        None,
        page,
        offload=offload,
        reservation=_SpaceReservation("task-a"),
        config=config,
        ignore_space_requirements=ignore_space_requirements,
        user_id=7,
        usernames=["tester"],
        site_name="OnlyFans",
        user_manager=None,
    )


def _start(config: UltimaScraperCollectionConfig):
    # As in job-2454fbacba77: the site gave no sizes, so the task asks for 0 bytes.
    return select_user_destination(
        user_id=7,
        usernames=["tester"],
        site_name="OnlyFans",
        user_manager=None,
        config=config,
        required_space=0,
        reservation_key="task-a",
    )


@pytest.fixture
def drives(tmp_path: Path) -> tuple[Path, Path]:
    home, spare = tmp_path / "DHS", tmp_path / "DHS4"
    (home / "OnlyFans" / "T" / "tester").mkdir(parents=True)
    spare.mkdir()
    return home, spare


async def test_a_task_moves_to_another_drive_once_its_drive_reaches_the_reserve(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, spare = drives
    config = _config(home, spare)
    free = {home: RESERVE + 5 * 1024**3, spare: 100 * 1024**3}
    _free_space(monkeypatch, free)
    selection = _start(config)
    assert selection.root == home

    # Pages of unknown size keep going while the drive is above its reserve.
    selection, _ = await _next(selection, _page(0, 0), config)
    assert selection.root == home

    # The downloads so far took the drive under its reserve.
    free[home] = RESERVE - 1
    selection, remote = await _next(selection, _page(0, 0), config)

    assert remote is None
    assert selection.root == spare
    assert selection.performer_relative_path == Path("OnlyFans/T/tester")
    # Files already on the full drive are still found there.
    assert selection.kept_root == home
    assert selection.kept_relative_path == Path("OnlyFans/T/tester")


async def test_a_page_whose_known_size_does_not_fit_above_the_reserve_moves(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, spare = drives
    config = _config(home, spare)
    _free_space(monkeypatch, {home: RESERVE + 1_000, spare: 100 * 1024**3})
    selection = _start(config)

    assert (await _next(selection, _page(400, 500), config))[0].root == home
    assert (await _next(selection, _page(600, 500), config))[0].root == spare


async def test_the_task_refuses_rather_than_filling_the_last_drives_reserve(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, spare = drives
    config = _config(home, spare)
    free = {home: RESERVE + 1, spare: RESERVE + 1}
    _free_space(monkeypatch, free)
    selection = _start(config)
    free[home] = free[spare] = RESERVE - 1

    with pytest.raises(DriveSelectionError, match="keeping its reserve"):
        await _next(selection, _page(0), config)


async def test_the_moved_task_holds_its_reservation_on_the_new_drive(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, spare = drives
    config = _config(home, spare)
    free = {home: RESERVE + 10_000, spare: 100 * 1024**3}
    _free_space(monkeypatch, free)
    selection = _start(config)
    free[home] = RESERVE

    selection, _ = await _next(selection, _page(3_000), config)

    assert selection.root == spare
    assert drive_reservations.reserved_on(spare) == 3_000
    assert drive_reservations.reserved_on(home) == 0


async def test_ignoring_space_requirements_or_an_offload_owner_keeps_the_drive(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, spare = drives
    config = _config(home, spare)
    free = {home: RESERVE + 1, spare: 100 * 1024**3}
    _free_space(monkeypatch, free)
    selection = _start(config)
    free[home] = 0

    assert (await _next(selection, _page(0), config, ignore_space_requirements=True))[0].root == home
    # The owning backend checks its own drives; this host can't see their space.
    assert (await _next(selection, _page(0), config, offload=object()))[0].root == home


def test_drive_keeps_reserve_counts_other_tasks_reservations(
    monkeypatch: pytest.MonkeyPatch, drives: tuple[Path, Path]
) -> None:
    home, _ = drives
    setup = _config(home).settings.download_setup
    _free_space(monkeypatch, {home: RESERVE + 1_000})

    assert drive_keeps_reserve(setup, home, 1_000)
    drive_reservations.reserve("task-b", home, 500)
    assert not drive_keeps_reserve(setup, home, 1_000)
    assert drive_keeps_reserve(setup, home, 1_000, exclude_reservation="task-b")
    # A root that is not a configured drive is not held back.
    assert drive_keeps_reserve(setup, home.parent / "elsewhere", 10**18)
