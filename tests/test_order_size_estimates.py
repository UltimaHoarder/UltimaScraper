from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest

from ultima_scraper_backend.api.routes import orders as orders_module
from ultima_scraper_backend.services import order_size_estimates as estimates
from ultima_scraper_backend.services.order_size_estimates import (
    EstimateTarget,
    SizeEstimate,
    _CategoryCounts,
    _content_estimate,
    _performer_estimate,
    combine,
)

AVERAGES = {"image": 100, "video": 1_000, "audio": 50, "other": 10}


def _media(known: dict[str, int], total: dict[str, int] | None = None, size: int = 0) -> _CategoryCounts:
    """known: media downloaded already or with a size; size: bytes still to download."""
    media = _CategoryCounts.empty()
    for category, count in (total or known).items():
        media.counts[category] = count
    for category, count in known.items():
        media.known[category] = count
    media.bytes = size
    return media


def _info(**counts: int) -> Any:
    values = {"media_count": 0, "image_count": 0, "video_count": 0, "audio_count": 0, "stream_count": 0}
    values.update(counts)
    return SimpleNamespace(**values)


def test_performer_with_every_media_sized_is_known() -> None:
    result = _performer_estimate(
        _info(media_count=3, image_count=2, video_count=1),
        _media({"image": 2, "video": 1}, size=5_000),
        AVERAGES,
    )
    assert result == SizeEstimate(5_000, "known")


def test_performer_already_downloaded_needs_nothing() -> None:
    # Every media item is downloaded: known, and nothing left to fetch.
    result = _performer_estimate(
        _info(media_count=3, image_count=2, video_count=1),
        _media({"image": 2, "video": 1}, size=0),
        AVERAGES,
    )
    assert result == SizeEstimate(0, "known")


def test_performer_partly_downloaded_counts_only_the_rest() -> None:
    # 2 of 4 videos downloaded, 1 not downloaded with a size, 1 unseen.
    result = _performer_estimate(
        _info(media_count=4, video_count=4),
        _media({"video": 3}, size=500),
        AVERAGES,
    )
    assert result == SizeEstimate(500 + 1_000, "partial")


def test_performer_extrapolates_unsized_media_from_site_averages() -> None:
    # 1 of 2 images and 0 of 2 videos have sizes.
    result = _performer_estimate(
        _info(media_count=4, image_count=2, video_count=2),
        _media({"image": 1}, size=300),
        AVERAGES,
    )
    assert result == SizeEstimate(300 + 100 + 2 * 1_000, "partial")


def test_performer_without_sizes_or_statistics_is_unknown() -> None:
    result = _performer_estimate(_info(media_count=5, image_count=5), _CategoryCounts.empty(), {})
    assert result == estimates.UNKNOWN


def test_performer_without_sizes_uses_averages_alone() -> None:
    result = _performer_estimate(_info(media_count=2, video_count=2), _CategoryCounts.empty(), AVERAGES)
    assert result == SizeEstimate(2_000, "partial")


def test_performer_without_archived_counts_is_a_lower_bound() -> None:
    assert _performer_estimate(None, _media({"image": 1}, size=80), AVERAGES) == SizeEstimate(80, "partial")
    assert _performer_estimate(None, _CategoryCounts.empty(), AVERAGES) == estimates.UNKNOWN
    # Everything the archive holds is downloaded: nothing known left, maybe more.
    assert _performer_estimate(None, _media({"image": 4}), AVERAGES) == SizeEstimate(0, "partial")


def test_ppv_media_estimates() -> None:
    assert _content_estimate(None, AVERAGES) == estimates.UNKNOWN
    assert _content_estimate(_media({"video": 2}, size=9_000), AVERAGES) == SizeEstimate(9_000, "known")
    # One sized video, one locked video without a size.
    assert _content_estimate(
        _media({"video": 1}, total={"video": 2}, size=700), AVERAGES
    ) == SizeEstimate(1_700, "partial")
    assert _content_estimate(_media({}, total={"video": 1}), {}) == estimates.UNKNOWN
    # A PPV post bought and downloaded before.
    assert _content_estimate(_media({"image": 3}, size=0), AVERAGES) == SizeEstimate(0, "known")


def test_combine() -> None:
    known = SizeEstimate(10, "known")
    partial = SizeEstimate(5, "partial")
    assert combine([]) == SizeEstimate(0, "known")
    assert combine([known, known]) == SizeEstimate(20, "known")
    assert combine([known, partial]) == SizeEstimate(15, "partial")
    assert combine([known, estimates.UNKNOWN]) == SizeEstimate(10, "partial")
    assert combine([estimates.UNKNOWN, estimates.UNKNOWN]) == estimates.UNKNOWN


def test_target_ignores_content_type_without_a_post() -> None:
    item = SimpleNamespace(user_id=7, post_id=None, content_type="message")
    assert estimates.target_for(item) == EstimateTarget(7)
    ppv = SimpleNamespace(user_id=7, post_id=9, content_type="mass_message")
    assert estimates.target_for(ppv).is_message


class _SitesSession:
    def __init__(self, rows: list[tuple[int, str]]) -> None:
        self.rows = rows

    def __enter__(self) -> _SitesSession:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None

    def execute(self, _statement: Any) -> Any:
        return SimpleNamespace(all=lambda: list(self.rows))


@pytest.mark.asyncio
async def test_estimate_order_sizes_groups_items_by_order(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, list[EstimateTarget]]] = []

    def fake_estimate(site: str, targets: list[EstimateTarget], snapshot: Any) -> dict[EstimateTarget, SizeEstimate]:
        calls.append((site, list(targets)))
        return {
            EstimateTarget(1): SizeEstimate(100, "known"),
            EstimateTarget(2): estimates.UNKNOWN,
            EstimateTarget(3, 55, "post"): SizeEstimate(40, "partial"),
        }

    async def no_snapshot(_site: str) -> None:
        return None

    monkeypatch.setattr(orders_module, "create_orders_session", lambda: _SitesSession([(3, "OnlyFans")]))
    monkeypatch.setattr(estimates, "load_snapshot", no_snapshot)
    monkeypatch.setattr(estimates, "estimate_targets", fake_estimate)
    items = [
        SimpleNamespace(id=11, order_id=1, user_id=1, post_id=None, content_type=None),
        SimpleNamespace(id=12, order_id=1, user_id=2, post_id=None, content_type=None),
        SimpleNamespace(id=13, order_id=2, user_id=3, post_id=55, content_type="post"),
    ]

    by_order, by_item = await orders_module._estimate_order_sizes({1: 3, 2: 3, 4: 3, 5: None}, items)

    assert [site for site, _ in calls] == ["onlyfans"]
    assert by_item[11] == SizeEstimate(100, "known")
    assert by_order[1] == SizeEstimate(100, "partial")
    assert by_order[2] == SizeEstimate(40, "partial")
    # An empty order downloads nothing; an order without a site isn't estimated.
    assert by_order[4] == SizeEstimate(0, "known")
    assert 5 not in by_order


@pytest.mark.asyncio
async def test_estimate_order_sizes_never_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken() -> Any:
        raise RuntimeError("orders db down")

    monkeypatch.setattr(orders_module, "create_orders_session", broken)
    item = SimpleNamespace(id=1, order_id=1, user_id=1, post_id=None, content_type=None)
    assert await orders_module._estimate_order_sizes({1: 3}, [item]) == ({}, {})


@pytest.mark.asyncio
async def test_get_order_details_reports_sizes(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    order = orders_module.OrderModel(id=92, site_id=3, status="pending", created_at=now)
    item = orders_module.OrderedPerformerModel(
        id=11, order_id=92, site_id=3, user_id=4001, price=5.0, status="pending", created_at=now
    )
    results = [
        SimpleNamespace(scalar_one_or_none=lambda: order),
        SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [item])),
    ]

    class Session:
        def __enter__(self) -> Session:
            return self

        def __exit__(self, *_args: Any) -> None:
            return None

        def flush(self) -> None:
            return None

        def execute(self, _statement: Any) -> Any:
            return results.pop(0)

    async def fake_sizes(order_sites: dict[int, int | None], items: list[Any]) -> Any:
        assert order_sites == {92: 3}
        # Plain values read in the session: its ORM rows expire when it commits.
        assert items == [orders_module._OrderItemRef(11, 92, 4001, None, None)]
        return {92: SizeEstimate(2_048, "partial")}, {11: SizeEstimate(2_048, "partial")}

    monkeypatch.setattr(orders_module, "_settle_stale_running_orders", lambda session: [])
    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", Session)
    monkeypatch.setattr(orders_module, "_estimate_order_sizes", fake_sizes)

    details = await orders_module.get_order_details(order_id=92)

    assert details.success is True
    assert details.order is not None
    assert (details.order.estimated_size, details.order.size_status) == (2_048, "partial")
    assert (details.items[0].estimated_size, details.items[0].size_status) == (2_048, "partial")
