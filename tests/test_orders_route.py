from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, call

import pytest

from ultima_scraper_backend.api.routes import orders as orders_module

_settle_stale_running_orders = orders_module._settle_stale_running_orders


@pytest.fixture(autouse=True)
def _no_stale_running_orders(monkeypatch: pytest.MonkeyPatch) -> None:
    # The fake sessions serve one result per query; most tests don't plan one
    # for the stale-order check.
    monkeypatch.setattr(
        orders_module, "_settle_stale_running_orders", lambda session: []
    )


class _FakeOrdersRouteResult:
    def __init__(
        self,
        *,
        scalar_one_or_none_value: Any = None,
        scalars_all_value: list[Any] | None = None,
    ) -> None:
        self._scalar_one_or_none_value = scalar_one_or_none_value
        self._scalars_all_value = (
            scalars_all_value if scalars_all_value is not None else []
        )

    def scalar_one_or_none(self) -> Any:
        return self._scalar_one_or_none_value

    def first(self) -> Any:
        return self._scalar_one_or_none_value

    def scalars(self) -> _FakeOrdersRouteResult:
        return self

    def all(self) -> list[Any]:
        return list(self._scalars_all_value)


class _FakeOrdersRouteSession:
    def __init__(self, results: list[_FakeOrdersRouteResult]) -> None:
        self._results = results
        self.deleted: list[Any] = []
        # Whether a transaction is open, as PgBouncer sees it.
        self.in_transaction = False
        self.expire_on_commit = True
        self.commits = 0
        self.statements: list[Any] = []

    def __enter__(self) -> _FakeOrdersRouteSession:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None

    def execute(self, statement: Any) -> _FakeOrdersRouteResult:
        self.statements.append(statement)
        self.in_transaction = True
        if not self._results:
            raise AssertionError("Unexpected execute call")
        return self._results.pop(0)

    def delete(self, value: Any) -> None:
        self.deleted.append(value)

    def flush(self) -> None:
        self.in_transaction = True

    def commit(self) -> None:
        self.in_transaction = False
        self.commits += 1


@pytest.mark.asyncio
async def test_build_live_spender_list_skips_auths_without_sessions() -> None:
    live_auth = SimpleNamespace(id=9001)
    backend_manager = SimpleNamespace(
        get_authed_session=AsyncMock(side_effect=[None, live_auth])
    )
    auth_cache: dict[int, object | None] = {}

    live_spenders = await orders_module._build_live_spender_list(
        site="onlyfans",
        candidates=[(9002, "all"), (9001, "all")],
        stored_balances={9002: 50.0, 9001: 25.0},
        backend_manager=backend_manager,
        auth_cache=auth_cache,
        require_positive_balance=True,
    )

    assert live_spenders == [(9001, 25.0)]
    assert auth_cache[9002] is None
    assert auth_cache[9001] is live_auth
    backend_manager.get_authed_session.assert_has_awaits(
        [call("onlyfans", 9002), call("onlyfans", 9001)]
    )


@pytest.mark.asyncio
async def test_get_cached_authed_session_caches_failed_lookup() -> None:
    backend_manager = SimpleNamespace(get_authed_session=AsyncMock(return_value=None))
    auth_cache: dict[int, object | None] = {}

    first = await orders_module._get_cached_authed_session(
        site="onlyfans",
        auth_id=900000013,
        backend_manager=backend_manager,
        auth_cache=auth_cache,
    )
    second = await orders_module._get_cached_authed_session(
        site="onlyfans",
        auth_id=900000013,
        backend_manager=backend_manager,
        auth_cache=auth_cache,
    )

    assert first is None
    assert second is None
    backend_manager.get_authed_session.assert_awaited_once_with("onlyfans", 900000013)


@pytest.mark.asyncio
async def test_calculate_order_skips_completed_items_in_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=77,
        site_id=3,
        status="incomplete",
        total_price=25.0,
        created_at=now,
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    completed_item = orders_module.OrderedPerformerModel(
        id=1,
        order_id=order.id,
        site_id=site.id,
        user_id=1001,
        username="done",
        price=10.0,
        status="completed",
        created_at=now,
    )
    pending_item = orders_module.OrderedPerformerModel(
        id=2,
        order_id=order.id,
        site_id=site.id,
        user_id=1002,
        username="todo",
        price=15.0,
        status="pending",
        created_at=now,
    )

    results = [
        _FakeOrdersRouteResult(scalar_one_or_none_value=order),
        _FakeOrdersRouteResult(scalar_one_or_none_value=site),
        _FakeOrdersRouteResult(scalars_all_value=[completed_item, pending_item]),
    ]

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: _FakeOrdersRouteSession(list(results)),
    )
    monkeypatch.setattr(
        orders_module,
        "_get_candidate_auth_ids",
        lambda site_name, price: [(999, "paid")] if price > 0 else [],
    )
    monkeypatch.setattr(
        orders_module,
        "_get_stored_user_balances",
        lambda site_name, auth_ids: {999: 100.0},
    )
    monkeypatch.setattr(
        orders_module,
        "_knapsack_optimize",
        lambda paid_items, spender_balances: {999: list(paid_items)},
    )
    monkeypatch.setattr(
        orders_module,
        "_resolve_spender_usernames",
        lambda site_name, auth_ids: {999: "spender"},
    )

    response = await orders_module.calculate_order(
        order_id=order.id,
        backend_manager=SimpleNamespace(),
    )

    assert response.success is True
    assert response.total_cost == pytest.approx(15.0)
    assert response.unassigned_count == 0
    assert len(response.spenders) == 1
    assert response.spenders[0].auth_id == 999
    assert response.spenders[0].assigned_count == 1
    assert response.spenders[0].assigned_cost == pytest.approx(15.0)

    response_items = {item.id: item for item in response.items}
    assert response_items[completed_item.id].spender_user_id is None
    assert response_items[pending_item.id].spender_user_id == 999
    assert response.order is not None
    assert response.order.remaining_price == pytest.approx(15.0)
    assert response.order.spent_price == pytest.approx(10.0)


@pytest.mark.asyncio
async def test_calculate_order_includes_failed_items_in_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=78,
        site_id=3,
        status="incomplete",
        total_price=28.0,
        created_at=now,
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    failed_item = orders_module.OrderedPerformerModel(
        id=1,
        order_id=order.id,
        site_id=site.id,
        user_id=1001,
        username="failed",
        price=23.0,
        status="failed",
        created_at=now,
    )
    pending_item = orders_module.OrderedPerformerModel(
        id=2,
        order_id=order.id,
        site_id=site.id,
        user_id=1002,
        username="todo",
        price=5.0,
        status="pending",
        created_at=now,
    )

    results = [
        _FakeOrdersRouteResult(scalar_one_or_none_value=order),
        _FakeOrdersRouteResult(scalar_one_or_none_value=site),
        _FakeOrdersRouteResult(scalars_all_value=[failed_item, pending_item]),
    ]

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: _FakeOrdersRouteSession(list(results)),
    )
    monkeypatch.setattr(
        orders_module,
        "_get_candidate_auth_ids",
        lambda site_name, price: [(999, "paid")] if price > 0 else [],
    )
    monkeypatch.setattr(
        orders_module,
        "_get_stored_user_balances",
        lambda site_name, auth_ids: {999: 100.0},
    )
    monkeypatch.setattr(
        orders_module,
        "_knapsack_optimize",
        lambda paid_items, spender_balances: {999: list(paid_items)},
    )
    monkeypatch.setattr(
        orders_module,
        "_resolve_spender_usernames",
        lambda site_name, auth_ids: {999: "spender"},
    )

    response = await orders_module.calculate_order(
        order_id=order.id,
        backend_manager=SimpleNamespace(),
    )

    assert response.success is True
    assert response.total_cost == pytest.approx(28.0)
    assert response.unassigned_count == 0

    assert len(response.spenders) == 1
    assert response.spenders[0].assigned_count == 2
    assert response.spenders[0].assigned_cost == pytest.approx(28.0)

    response_items = {item.id: item for item in response.items}
    assert response_items[failed_item.id].spender_user_id == 999
    assert response_items[pending_item.id].spender_user_id == 999


@pytest.mark.asyncio
async def test_execute_order_retries_existing_failed_items(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=79,
        site_id=3,
        status="incomplete",
        total_price=23.0,
        created_at=now,
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    failed_item = orders_module.OrderedPerformerModel(
        id=1,
        order_id=order.id,
        site_id=site.id,
        user_id=1001,
        username="failed",
        price=23.0,
        status="failed",
        error_message="Insufficient Credit Balance",
        created_at=now,
    )

    results = [
        _FakeOrdersRouteResult(scalar_one_or_none_value=order),
        _FakeOrdersRouteResult(scalar_one_or_none_value=site),
        _FakeOrdersRouteResult(scalars_all_value=[failed_item]),
    ]

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: _FakeOrdersRouteSession(list(results)),
    )
    monkeypatch.setattr(
        orders_module,
        "_get_candidate_auth_ids",
        lambda site_name, price: [(999, "paid")] if price > 0 else [],
    )
    monkeypatch.setattr(
        orders_module,
        "_get_stored_user_balances",
        lambda site_name, auth_ids: {999: 100.0},
    )
    monkeypatch.setattr(
        orders_module,
        "_get_cached_authed_session",
        AsyncMock(return_value=SimpleNamespace(id=999)),
    )
    monkeypatch.setattr(
        orders_module,
        "_knapsack_optimize",
        lambda paid_items, spender_balances: {999: list(paid_items)},
    )
    monkeypatch.setattr(
        orders_module,
        "execute_subscription",
        AsyncMock(return_value=(True, None, 23.0)),
    )
    monkeypatch.setattr(
        orders_module,
        "refresh_spender_balance_after_purchase",
        AsyncMock(),
    )
    monkeypatch.setattr(
        orders_module,
        "_upsert_subscription_after_purchase",
        AsyncMock(),
    )
    monkeypatch.setattr(
        orders_module, "_add_to_watch_list", lambda site_name, user_id: None
    )
    monkeypatch.setattr(
        orders_module,
        "_create_scrape_download_job",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        orders_module,
        "spawn_background_task",
        lambda coro: coro.close(),
    )

    response = await orders_module.execute_order(
        order_id=order.id,
        backend_manager=SimpleNamespace(),
    )

    assert response.success is True
    assert response.order is not None
    assert response.order.status == "completed"
    assert response.order.total_price == pytest.approx(23.0)
    assert response.items[0].status == "completed"
    assert response.items[0].error_message is None
    assert response.items[0].spender_user_id == 999


@pytest.mark.asyncio
async def test_execute_order_refreshes_spender_balance_after_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=80,
        site_id=3,
        status="pending",
        total_price=None,
        created_at=now,
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    pending_item = orders_module.OrderedPerformerModel(
        id=1,
        order_id=order.id,
        site_id=site.id,
        user_id=1002,
        username="todo",
        price=15.0,
        status="pending",
        created_at=now,
    )

    results = [
        _FakeOrdersRouteResult(scalar_one_or_none_value=order),
        _FakeOrdersRouteResult(scalar_one_or_none_value=site),
        _FakeOrdersRouteResult(scalars_all_value=[pending_item]),
    ]

    authed = SimpleNamespace(id=999)
    refresh_balance = AsyncMock()

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: _FakeOrdersRouteSession(list(results)),
    )
    monkeypatch.setattr(
        orders_module,
        "_get_candidate_auth_ids",
        lambda site_name, price: [(999, "paid")] if price > 0 else [],
    )
    monkeypatch.setattr(
        orders_module,
        "_get_stored_user_balances",
        lambda site_name, auth_ids: {999: 100.0},
    )
    monkeypatch.setattr(
        orders_module,
        "_get_cached_authed_session",
        AsyncMock(return_value=authed),
    )
    monkeypatch.setattr(
        orders_module,
        "_knapsack_optimize",
        lambda paid_items, spender_balances: {999: list(paid_items)},
    )
    monkeypatch.setattr(
        orders_module,
        "execute_subscription",
        AsyncMock(return_value=(True, None, 15.0)),
    )
    monkeypatch.setattr(
        orders_module,
        "refresh_spender_balance_after_purchase",
        refresh_balance,
    )
    monkeypatch.setattr(
        orders_module,
        "_upsert_subscription_after_purchase",
        AsyncMock(),
    )
    monkeypatch.setattr(
        orders_module, "_add_to_watch_list", lambda site_name, user_id: None
    )
    monkeypatch.setattr(
        orders_module,
        "_create_scrape_download_job",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        orders_module,
        "spawn_background_task",
        lambda coro: coro.close(),
    )

    response = await orders_module.execute_order(
        order_id=order.id,
        backend_manager=SimpleNamespace(),
    )

    assert response.success is True
    assert response.order is not None
    assert response.order.status == "completed"
    refresh_balance.assert_awaited_once_with(
        site="onlyfans",
        authed=authed,
        auth_id=999,
    )


@pytest.mark.asyncio
async def test_delete_ordered_performer_recomputes_parent_order_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=74,
        site_id=3,
        status="incomplete",
        total_price=15.0,
        created_at=now,
    )
    deleted_item = orders_module.OrderedPerformerModel(
        id=9,
        order_id=order.id,
        site_id=3,
        user_id=1009,
        username="failed",
        price=5.0,
        status="failed",
        created_at=now,
    )
    remaining_item = orders_module.OrderedPerformerModel(
        id=10,
        order_id=order.id,
        site_id=3,
        user_id=1010,
        username="done",
        price=10.0,
        status="completed",
        created_at=now,
    )

    fake_session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=deleted_item),
            _FakeOrdersRouteResult(scalar_one_or_none_value=order),
            _FakeOrdersRouteResult(scalars_all_value=[remaining_item]),
        ]
    )

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: fake_session,
    )

    response = await orders_module.delete_ordered_performer(deleted_item.id)

    assert response.success is True
    assert response.order is not None
    assert response.order.status == "completed"
    assert response.order.total_price == pytest.approx(10.0)
    assert [item.id for item in response.items] == [remaining_item.id]
    assert fake_session.deleted == [deleted_item]


@pytest.mark.asyncio
async def test_execute_order_keeps_no_transaction_open_while_it_buys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(id=80, site_id=3, status="pending", total_price=0.0, created_at=now)
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    items = [
        orders_module.OrderedPerformerModel(
            id=index, order_id=order.id, site_id=site.id, user_id=2000 + index,
            username=f"p{index}", price=5.0, status="pending", created_at=now,
        )
        for index in (1, 2)
    ]
    session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=order),
            _FakeOrdersRouteResult(scalar_one_or_none_value=site),
            _FakeOrdersRouteResult(scalars_all_value=items),
        ]
    )
    open_during_purchase: list[bool] = []

    async def buy(*_args: Any) -> tuple[bool, None, float]:
        open_during_purchase.append(session.in_transaction)
        return True, None, 5.0

    spawned: list[Any] = []
    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", lambda: session)
    monkeypatch.setattr(orders_module, "_get_candidate_auth_ids", lambda site_name, price: [(999, "paid")])
    monkeypatch.setattr(orders_module, "_get_stored_user_balances", lambda site_name, auth_ids: {999: 100.0})
    monkeypatch.setattr(orders_module, "_get_cached_authed_session", AsyncMock(return_value=SimpleNamespace(id=999)))
    monkeypatch.setattr(orders_module, "_knapsack_optimize", lambda paid_items, spender_balances: {999: list(paid_items)})
    monkeypatch.setattr(orders_module, "execute_subscription", buy)
    monkeypatch.setattr(orders_module, "refresh_spender_balance_after_purchase", AsyncMock())
    monkeypatch.setattr(orders_module, "_upsert_subscription_after_purchase", AsyncMock())
    monkeypatch.setattr(orders_module, "_add_to_watch_list", lambda site_name, user_id: None)
    monkeypatch.setattr(orders_module, "spawn_background_task", spawned.append)
    created: list[int] = []
    running = 0

    async def create_job(site_name: str, auth_id: int, user_id: int, username: Any, manager: Any) -> None:
        nonlocal running
        running += 1
        assert running == 1, "jobs are created one at a time"
        created.append(user_id)
        await asyncio.sleep(0)
        running -= 1

    monkeypatch.setattr(orders_module, "_create_scrape_download_job", create_job)

    response = await orders_module.execute_order(order_id=order.id, backend_manager=SimpleNamespace())

    assert response.success is True and response.order.status == "completed"
    assert open_during_purchase == [False, False]
    # One background task creates every performer's job, in turn.
    [jobs] = spawned
    await jobs
    assert created == [2001, 2002]


@pytest.mark.asyncio
async def test_execute_ordered_performer_keeps_no_transaction_open_while_it_buys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(id=81, site_id=3, status="pending", total_price=0.0, created_at=now)
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    item = orders_module.OrderedPerformerModel(
        id=5, order_id=order.id, site_id=site.id, user_id=3005, username="p5",
        price=5.0, status="pending", created_at=now,
    )
    session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=(item, order, site)),
            _FakeOrdersRouteResult(scalars_all_value=[item]),
        ]
    )
    open_during_calls: list[bool] = []

    async def buy(*_args: Any) -> tuple[bool, None, float]:
        open_during_calls.append(session.in_transaction)
        return True, None, 5.0

    async def after_purchase(**_kwargs: Any) -> None:
        open_during_calls.append(session.in_transaction)

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", lambda: session)
    monkeypatch.setattr(
        orders_module, "_select_spender", AsyncMock(return_value=(SimpleNamespace(id=999), 999, 100.0))
    )
    monkeypatch.setattr(orders_module, "execute_subscription", buy)
    monkeypatch.setattr(orders_module, "refresh_spender_balance_after_purchase", after_purchase)
    monkeypatch.setattr(orders_module, "_upsert_subscription_after_purchase", after_purchase)
    monkeypatch.setattr(orders_module, "_add_to_watch_list", lambda site_name, user_id: None)
    monkeypatch.setattr(orders_module, "_create_scrape_download_job", AsyncMock())

    response = await orders_module.execute_ordered_performer(performer_id=item.id, backend_manager=SimpleNamespace())

    assert response.success is True and response.item.status == "completed"
    assert open_during_calls == [False, False, False]


@pytest.mark.asyncio
async def test_get_order_details_returns_remaining_and_spent_price(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(id=92, site_id=3, status="incomplete", total_price=30.0, created_at=now)
    completed_item = orders_module.OrderedPerformerModel(
        id=11, order_id=order.id, site_id=3, user_id=4001, username="c1",
        price=10.0, status="completed", created_at=now,
    )
    failed_item = orders_module.OrderedPerformerModel(
        id=12, order_id=order.id, site_id=3, user_id=4002, username="f1",
        price=20.0, status="failed", created_at=now,
    )
    session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=order),
            _FakeOrdersRouteResult(scalars_all_value=[completed_item, failed_item]),
        ]
    )

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", lambda: session)

    details = await orders_module.get_order_details(order_id=order.id)

    assert details.order.status == "incomplete"
    assert details.order.total_price == pytest.approx(30.0)
    assert details.order.spent_price == pytest.approx(10.0)
    assert details.order.remaining_price == pytest.approx(20.0)



def _order_item(
    item_id: int,
    price: float,
    *,
    status: str = "pending",
    spender: int | None = None,
    post_id: int | None = None,
) -> Any:
    return orders_module.OrderedPerformerModel(
        id=item_id,
        order_id=93,
        site_id=3,
        user_id=5000 + item_id,
        username=f"user{item_id}",
        price=price,
        status=status,
        spender_user_id=spender,
        post_id=post_id,
        created_at=datetime.now(timezone.utc),
    )


def _patch_order_run(
    monkeypatch: pytest.MonkeyPatch,
    items: list[Any],
    balances: dict[int, float],
) -> Any:
    """Serve one order and let every balance spender be chosen for paid items."""
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=93, site_id=3, status="pending", total_price=0.0, created_at=now
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    results = [
        _FakeOrdersRouteResult(scalar_one_or_none_value=order),
        _FakeOrdersRouteResult(scalar_one_or_none_value=site),
        _FakeOrdersRouteResult(scalars_all_value=items),
    ]
    buy = AsyncMock(
        side_effect=lambda authed, user_id, username, site_name: (True, None, None)
    )

    async def authed_session(*, auth_id: int, **_: Any) -> Any:
        return SimpleNamespace(id=auth_id)

    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(
        orders_module,
        "create_orders_session",
        lambda: _FakeOrdersRouteSession(list(results)),
    )
    monkeypatch.setattr(
        orders_module,
        "_get_candidate_auth_ids",
        lambda site_name, price: [(auth_id, "all") for auth_id in balances],
    )
    monkeypatch.setattr(
        orders_module,
        "_get_stored_user_balances",
        lambda site_name, auth_ids: dict(balances),
    )
    monkeypatch.setattr(
        orders_module, "_get_cached_authed_session", authed_session
    )
    monkeypatch.setattr(
        orders_module,
        "_resolve_spender_usernames",
        lambda site_name, auth_ids: {},
    )
    monkeypatch.setattr(orders_module, "execute_subscription", buy)
    for name in (
        "refresh_spender_balance_after_purchase",
        "_upsert_subscription_after_purchase",
    ):
        monkeypatch.setattr(orders_module, name, AsyncMock())
    monkeypatch.setattr(
        orders_module, "_create_scrape_download_job", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        orders_module, "_add_to_watch_list", lambda site_name, user_id: None
    )
    monkeypatch.setattr(
        orders_module, "spawn_background_task", lambda coro: coro.close()
    )
    return buy


@pytest.mark.asyncio
async def test_partial_buy_keeps_the_order_total_at_every_item(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [
        _order_item(1, 10.0, status="completed"),
        _order_item(2, 5.0),
        _order_item(3, 50.0),
    ]
    _patch_order_run(monkeypatch, items, {111: 20.0})

    response = await orders_module.execute_order(
        order_id=93, backend_manager=SimpleNamespace()
    )

    assert response.order is not None
    assert response.order.status == "incomplete"
    assert response.order.total_price == pytest.approx(65.0)
    assert response.order.spent_price == pytest.approx(15.0)
    assert response.order.remaining_price == pytest.approx(50.0)


@pytest.mark.asyncio
async def test_buy_uses_the_saved_spender_over_the_richest_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [_order_item(1, 5.0, spender=111)]
    buy = _patch_order_run(monkeypatch, items, {111: 5.0, 222: 500.0})

    await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    assert [c.args[0].id for c in buy.await_args_list] == [111]
    assert items[0].status == "completed"
    assert items[0].spender_user_id == 111


@pytest.mark.asyncio
async def test_buy_never_moves_an_item_to_another_spender(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [_order_item(1, 25.0, spender=111), _order_item(2, 10.0)]
    buy = _patch_order_run(monkeypatch, items, {111: 0.25, 222: 500.0})

    await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    # Only the item without a saved spender was bought, by the other account.
    assert [(c.args[0].id, c.args[1]) for c in buy.await_args_list] == [(222, 5002)]
    assert items[0].status == "pending"
    assert items[0].spender_user_id == 111
    assert items[0].error_message == orders_module.ASSIGNED_SPENDER_REFUSED


@pytest.mark.asyncio
async def test_buy_refuses_a_free_item_whose_spender_is_not_available(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [_order_item(1, 0.0, spender=333)]
    buy = _patch_order_run(monkeypatch, items, {222: 5.0})

    await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    buy.assert_not_awaited()
    assert items[0].error_message == orders_module.ASSIGNED_SPENDER_REFUSED


@pytest.mark.asyncio
async def test_preview_matches_buy_for_saved_spenders(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [
        _order_item(1, 5.0, spender=111),
        _order_item(2, 25.0, spender=111),
        _order_item(3, 10.0),
    ]
    _patch_order_run(monkeypatch, items, {111: 5.0, 222: 10.0})

    response = await orders_module.calculate_order(
        order_id=93, backend_manager=SimpleNamespace()
    )

    by_id = {item.id: item for item in response.items}
    assert by_id[1].spender_user_id == 111
    assert by_id[3].spender_user_id == 222
    # Refused, but still showing the pick so it can be changed.
    assert by_id[2].spender_user_id == 111
    assert by_id[2].error_message == orders_module.ASSIGNED_SPENDER_REFUSED
    assert response.total_cost == pytest.approx(15.0)
    assert response.unassigned_count == 1
    assert response.shortfall == pytest.approx(25.0)


@pytest.mark.asyncio
async def test_preview_keeps_the_refused_spender_selectable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [_order_item(1, 25.0, spender=111)]
    _patch_order_run(monkeypatch, items, {111: 0.0, 222: 1.0})

    response = await orders_module.calculate_order(
        order_id=93, backend_manager=SimpleNamespace()
    )

    assert 111 in {spender.auth_id for spender in response.spenders}


@pytest.mark.asyncio
async def test_preview_counts_ppv_with_a_prior_spender_like_buy_does(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [_order_item(1, 14.0, status="failed", spender=111, post_id=77)]
    _patch_order_run(monkeypatch, items, {111: 0.25})

    response = await orders_module.calculate_order(
        order_id=93, backend_manager=SimpleNamespace()
    )

    assert response.items[0].spender_user_id == 111
    assert response.total_cost == pytest.approx(14.0)
    assert response.unassigned_count == 0
    assert response.shortfall == 0.0


def test_shortfall_is_what_the_balances_cannot_reach() -> None:
    assert orders_module._balance_shortfall(
        [_order_item(1, 15.75), _order_item(2, 25.0, spender=111)], {111: 0.25}
    ) == pytest.approx(40.5)
    # Split balances can't be pooled to pay for one item.
    assert orders_module._balance_shortfall(
        [_order_item(1, 10.0)], {111: 6.0, 222: 6.0}
    ) == pytest.approx(4.0)
    assert orders_module._balance_shortfall([_order_item(1, 10.0)], {}) == 10.0
    assert orders_module._balance_shortfall([], {111: 6.0}) == 0.0


def _move_orders(
    now: datetime,
    *,
    target_status: str = "pending",
    target_site_id: int = 3,
    target_type: str = "subscription",
) -> tuple[Any, Any]:
    source = orders_module.OrderModel(
        id=50,
        site_id=3,
        order_type="subscription",
        status="incomplete",
        total_price=30.0,
        created_at=now,
    )
    target = orders_module.OrderModel(
        id=60,
        site_id=target_site_id,
        order_type=target_type,
        status=target_status,
        total_price=7.0,
        created_at=now,
    )
    return source, target


def _move_session(
    monkeypatch: pytest.MonkeyPatch, results: list[_FakeOrdersRouteResult]
) -> _FakeOrdersRouteSession:
    fake_session = _FakeOrdersRouteSession(results)
    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", lambda: fake_session)
    return fake_session


@pytest.mark.asyncio
async def test_move_item_recalculates_both_orders(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    source, target = _move_orders(now)
    moved = _order_item(1, 20.0, status="failed", spender=111)
    moved.order_id = source.id
    bought = _order_item(2, 10.0, status="completed", spender=111)
    already_there = _order_item(3, 7.0)
    _move_session(
        monkeypatch,
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=moved),
            _FakeOrdersRouteResult(scalar_one_or_none_value=source),
            _FakeOrdersRouteResult(scalar_one_or_none_value=target),
            _FakeOrdersRouteResult(scalars_all_value=[bought]),
            _FakeOrdersRouteResult(scalars_all_value=[already_there, moved]),
        ],
    )

    response = await orders_module.move_ordered_performer(
        moved.id, orders_module.MoveOrderItemRequest(order_id=target.id)
    )

    assert response.success is True
    assert moved.order_id == target.id
    # The spender picked for the item goes with it.
    assert moved.spender_user_id == 111
    assert source.status == "completed"
    assert source.total_price == pytest.approx(10.0)
    assert target.status == "incomplete"
    assert target.total_price == pytest.approx(27.0)
    assert response.order is not None
    assert response.order.id == source.id
    assert [item.id for item in response.items] == [bought.id]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["completed", "processing"])
async def test_move_item_refuses_bought_or_buying_items(
    monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    item = _order_item(1, 20.0, status=status)
    item.order_id = 50
    _move_session(
        monkeypatch, [_FakeOrdersRouteResult(scalar_one_or_none_value=item)]
    )

    response = await orders_module.move_ordered_performer(
        item.id, orders_module.MoveOrderItemRequest(order_id=60)
    )

    assert response.success is False
    assert item.order_id == 50


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("target_kwargs", "error"),
    [
        ({"target_status": "completed"}, "pending or incomplete"),
        ({"target_status": "failed"}, "pending or incomplete"),
        ({"target_site_id": 4}, "different site or order type"),
        ({"target_type": "ppv"}, "different site or order type"),
    ],
)
async def test_move_item_refuses_unsuitable_orders(
    monkeypatch: pytest.MonkeyPatch, target_kwargs: dict[str, Any], error: str
) -> None:
    now = datetime.now(timezone.utc)
    source, target = _move_orders(now, **target_kwargs)
    item = _order_item(1, 20.0)
    item.order_id = source.id
    _move_session(
        monkeypatch,
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=item),
            _FakeOrdersRouteResult(scalar_one_or_none_value=source),
            _FakeOrdersRouteResult(scalar_one_or_none_value=target),
        ],
    )

    response = await orders_module.move_ordered_performer(
        item.id, orders_module.MoveOrderItemRequest(order_id=target.id)
    )

    assert response.success is False
    assert error in (response.error or "")
    assert item.order_id == source.id


@pytest.mark.asyncio
async def test_move_item_refuses_its_own_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _order_item(1, 20.0)
    item.order_id = 50
    _move_session(
        monkeypatch, [_FakeOrdersRouteResult(scalar_one_or_none_value=item)]
    )

    response = await orders_module.move_ordered_performer(
        item.id, orders_module.MoveOrderItemRequest(order_id=50)
    )

    assert response.success is False
    assert response.error == "The item is already in that order"


@pytest.mark.asyncio
async def test_move_item_into_a_new_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(timezone.utc)
    source, _target = _move_orders(now)
    moved = _order_item(1, 20.0, spender=111)
    moved.order_id = source.id
    staying = _order_item(2, 10.0)
    fake_session = _move_session(
        monkeypatch,
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=moved),
            _FakeOrdersRouteResult(scalar_one_or_none_value=source),
            _FakeOrdersRouteResult(scalars_all_value=[staying]),
            _FakeOrdersRouteResult(scalars_all_value=[moved]),
        ],
    )
    added: list[Any] = []

    def add(value: Any) -> None:
        value.id = 77
        added.append(value)

    fake_session.add = add  # type: ignore[attr-defined]

    response = await orders_module.move_ordered_performer(
        moved.id, orders_module.MoveOrderItemRequest(order_id=None)
    )

    assert response.success is True
    assert response.target_order_id == 77
    [new_order] = added
    assert new_order.site_id == source.site_id
    assert new_order.order_type == source.order_type
    assert new_order.status == "pending"
    assert new_order.total_price == pytest.approx(20.0)
    assert moved.order_id == 77
    assert moved.spender_user_id == 111
    assert source.status == "pending"
    assert source.total_price == pytest.approx(10.0)
    assert [item.id for item in response.items] == [staying.id]


def _buy_session(
    monkeypatch: pytest.MonkeyPatch,
    order_status: str,
    items: list[Any],
    buy: Any,
    extra_results: list[_FakeOrdersRouteResult] | None = None,
) -> tuple[_FakeOrdersRouteSession, Any]:
    now = datetime.now(timezone.utc)
    order = orders_module.OrderModel(
        id=93, site_id=3, status=order_status, total_price=0.0, created_at=now
    )
    site = orders_module.SiteModel(id=3, name="onlyfans", created_at=now)
    session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=order),
            _FakeOrdersRouteResult(scalar_one_or_none_value=site),
            _FakeOrdersRouteResult(scalars_all_value=items),
            *(extra_results or []),
        ]
    )
    monkeypatch.setattr(orders_module, "ensure_orders_schema", lambda: None)
    monkeypatch.setattr(orders_module, "create_orders_session", lambda: session)
    monkeypatch.setattr(
        orders_module, "_get_candidate_auth_ids", lambda site_name, price: [(111, "all")]
    )
    monkeypatch.setattr(
        orders_module, "_get_stored_user_balances", lambda site_name, auth_ids: {111: 100.0}
    )
    monkeypatch.setattr(
        orders_module,
        "_get_cached_authed_session",
        AsyncMock(return_value=SimpleNamespace(id=111)),
    )
    monkeypatch.setattr(orders_module, "execute_subscription", buy)
    for name in (
        "refresh_spender_balance_after_purchase",
        "_upsert_subscription_after_purchase",
    ):
        monkeypatch.setattr(orders_module, name, AsyncMock())
    monkeypatch.setattr(orders_module, "_add_to_watch_list", lambda site_name, user_id: None)
    monkeypatch.setattr(orders_module, "spawn_background_task", lambda coro: coro.close())
    return session, order


@pytest.mark.asyncio
async def test_buy_saves_each_item_as_soon_as_it_is_bought(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = _order_item(1, 20.0), _order_item(2, 10.0)
    seen: list[tuple[int, str]] = []
    session: _FakeOrdersRouteSession

    async def buy(_authed: Any, user_id: int, *_args: Any) -> tuple[bool, None, None]:
        seen.append((session.commits, first.status))
        return True, None, None

    session, order = _buy_session(monkeypatch, "pending", [first, second], buy)

    response = await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    assert response.success is True
    # The first purchase was committed before the second one started.
    (commits_before_first, _), (commits_before_second, status_then) = seen
    assert commits_before_second > commits_before_first
    assert status_then == "completed"
    assert order.status == "completed"


@pytest.mark.asyncio
async def test_buy_refuses_an_order_that_is_already_being_bought(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    buy = AsyncMock()
    _session, order = _buy_session(monkeypatch, "running", [_order_item(1, 20.0)], buy)

    response = await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    assert response.success is False
    assert response.error == "This order is already being bought"
    assert order.status == "running"
    buy.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_failed_buy_keeps_its_purchases_and_leaves_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = _order_item(1, 20.0), _order_item(2, 10.0)

    async def buy(_authed: Any, user_id: int, *_args: Any) -> tuple[bool, None, None]:
        if user_id == second.user_id:
            raise RuntimeError("connection reset")
        return True, None, None

    _session, order = _buy_session(monkeypatch, "pending", [first, second], buy)
    # The settling session reads the order and its items again.
    _session._results.extend(
        [
            _FakeOrdersRouteResult(scalar_one_or_none_value=order),
            _FakeOrdersRouteResult(scalars_all_value=[first, second]),
        ]
    )

    response = await orders_module.execute_order(order_id=93, backend_manager=SimpleNamespace())

    assert response.success is False
    assert first.status == "completed"
    assert order.status == "incomplete"


def test_stale_running_orders_get_their_items_status() -> None:
    now = datetime.now(timezone.utc)
    stale = orders_module.OrderModel(
        id=224, site_id=3, status="running", total_price=0.0, created_at=now
    )
    items = [
        _order_item(1, 5.0, status="completed"),
        _order_item(2, 30.0),
        _order_item(3, 15.0, status="failed"),
    ]
    session = _FakeOrdersRouteSession(
        [
            _FakeOrdersRouteResult(scalars_all_value=[stale]),
            _FakeOrdersRouteResult(scalars_all_value=items),
        ]
    )

    settled = _settle_stale_running_orders(session)

    assert settled == [224]
    assert stale.status == "incomplete"
    # Only orders quiet for the whole stale window are picked.
    where = str(session.statements[0])
    assert "orders.status =" in where and "orders.updated_at <" in where
