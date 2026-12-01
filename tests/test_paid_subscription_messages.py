"""Scrape Paid Subscription Messages: one subscriptions scrape per account that
queues a messages scrape (and download) for every paid subscription, active
or expired."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from ultima_scraper_api import ContentType
from ultima_scraper_api.apis.onlyfans.classes.subscription_model import (
    SubscriptionModel as OnlyFansSubscription,
)

from ultima_scraper_backend.api.routes import jobs as jobs_module
from ultima_scraper_backend.job_system.auth_expansion import (
    should_create_download_task,
)
from ultima_scraper_backend.job_system.handlers.scrape import subscriptions as handler
from ultima_scraper_backend.job_system.models import TaskType
from ultima_scraper_backend.job_system.paid_subscription_messages import (
    PaidSubscriptionCollector,
    build_paid_subscription_messages_task,
    subscription_price,
    supports_paid_subscription_messages,
)
from ultima_scraper_backend.job_system.payloads import DownloadTaskPayload

ACTIVE = "2099-01-01T00:00:00+00:00"
EXPIRED = "2020-01-01T00:00:00+00:00"
AUTH_ID = 99


def onlyfans_subscription(
    user_id: int,
    *,
    expires: str = ACTIVE,
    by_data: dict | None = None,
    subscribe_price: float = 0,
) -> OnlyFansSubscription:
    data = {
        "id": user_id,
        "username": f"performer_{user_id}",
        "subscribedBy": expires == ACTIVE,
        "subscribedByData": by_data if by_data is not None else {},
        "subscribedByExpire": expires != ACTIVE,
        "subscribedByExpireDate": expires,
        "subscribedByAutoprolong": False,
        "subscribedIsExpiredNow": expires != ACTIVE,
        "currentSubscribePrice": subscribe_price,
        "subscribedOn": False,
        "subscribedOnData": {},
        "subscribedOnExpiredNow": False,
        "subscribedOnDuration": "0",
        "subscribePrice": subscribe_price,
    }
    user = SimpleNamespace(id=user_id, username=f"performer_{user_id}", name="n")
    return OnlyFansSubscription(data, user, SimpleNamespace(id=AUTH_ID))


def mixed_subscriptions() -> list[OnlyFansSubscription]:
    return [
        # Active, paid.
        onlyfans_subscription(1, by_data={"price": 9.99, "regularPrice": 9.99}),
        # Expired, paid; the page has since gone free.
        onlyfans_subscription(
            2,
            expires=EXPIRED,
            by_data={
                "price": 0,
                "regularPrice": 0,
                "subscribes": [{"price": 4.99, "regularPrice": 4.99}],
            },
        ),
        # Free follow, active and expired.
        onlyfans_subscription(3, by_data={"price": 0, "regularPrice": 0}),
        onlyfans_subscription(4, expires=EXPIRED, by_data={"price": 0}),
        # Expired free trial of a paid page.
        onlyfans_subscription(
            5, expires=EXPIRED, by_data={"price": 0, "regularPrice": 12}
        ),
        # No subscribedByData: the page's price decides.
        onlyfans_subscription(6, expires=EXPIRED, subscribe_price=3),
    ]


def test_supported_sites_can_list_expired_subscriptions() -> None:
    assert supports_paid_subscription_messages("OnlyFans")
    assert supports_paid_subscription_messages("fansly")
    assert supports_paid_subscription_messages("DarkFans")
    # Privacy lists only /subscriptions/active.
    assert not supports_paid_subscription_messages("Privacy")
    assert not supports_paid_subscription_messages("loyalfans")
    assert not supports_paid_subscription_messages(None)


def test_subscription_price_reads_what_was_paid() -> None:
    prices = {sub.id: subscription_price(sub) for sub in mixed_subscriptions()}
    assert prices == {1: 9.99, 2: 4.99, 3: 0, 4: 0, 5: 12, 6: 3}
    # Other sites: the model's own price (Fansly thousandths, DarkFans follow 0).
    assert subscription_price(SimpleNamespace(get_price=lambda: 5000)) == 5000
    assert subscription_price(SimpleNamespace(get_price=lambda: 0.0)) == 0
    assert subscription_price(SimpleNamespace(get_price=lambda: None)) == 0
    assert subscription_price(SimpleNamespace()) == 0


def test_planner_task_carries_flag_without_its_own_download() -> None:
    task = build_paid_subscription_messages_task(
        site_name="OnlyFans", auth_id=AUTH_ID, ignore_space_requirements=True
    )
    assert task.task_type == TaskType.SCRAPE
    assert task.content_type == ContentType.SUBSCRIPTIONS
    assert task.user_id == task.auth_id == AUTH_ID
    assert task.payload.paid_subscription_messages is True
    assert task.payload.download_media is True
    assert task.payload.ignore_space_requirements is True
    # download_media is for the message scrapes it queues, not for itself.
    assert should_create_download_task(task) is False


def test_collector_queues_messages_and_downloads_per_paid_performer() -> None:
    collector = PaidSubscriptionCollector()
    items = collector.watch(mixed_subscriptions() + [onlyfans_subscription(1)])
    assert [sub.id for sub in items] == [1, 2, 3, 4, 5, 6, 1]
    assert collector.free == 3  # 3, 4 and the repeat of 1 without a price
    planner = build_paid_subscription_messages_task(
        site_name="OnlyFans", auth_id=AUTH_ID, ignore_space_requirements=True
    )
    tasks = collector.message_tasks(planner)

    scrapes = [task for task in tasks if task.task_type == TaskType.SCRAPE]
    downloads = [task for task in tasks if task.task_type == TaskType.DOWNLOAD]
    assert [task.user_id for task in scrapes] == [1, 2, 5, 6]
    assert len(downloads) == len(scrapes)
    for scrape, download in zip(scrapes, downloads, strict=True):
        assert scrape.content_type == ContentType.MESSAGES
        assert scrape.auth_id == download.auth_id == AUTH_ID
        assert scrape.user_username == f"performer_{scrape.user_id}"
        # Every message, not only paid (PPV) ones.
        assert scrape.payload.content_value == "All"
        assert scrape.payload.paid_content_feed is False
        assert scrape.payload.paid_subscription_messages is False
        assert scrape.payload.max_items is None
        assert download.depends_on == [scrape.task_id]
        assert download.user_id == scrape.user_id
        assert download.content_type == ContentType.MESSAGES
        assert isinstance(download.payload, DownloadTaskPayload)
        assert download.payload.ignore_space_requirements is True


def test_collector_without_download_media_queues_scrapes_only() -> None:
    collector = PaidSubscriptionCollector()
    collector.watch(mixed_subscriptions())
    planner = build_paid_subscription_messages_task(
        site_name="Fansly", auth_id=AUTH_ID, download_media=False
    )
    tasks = collector.message_tasks(planner)
    assert [task.task_type for task in tasks] == [TaskType.SCRAPE] * 4
    assert all(task.payload.download_media is False for task in tasks)


def handler_context(authed, *, database_writes=None):
    return SimpleNamespace(
        worker_id="test",
        site="onlyfans",
        site_api=SimpleNamespace(auths=[authed]),
        job=SimpleNamespace(job_id="job"),
        storage=None,
        database_writes=database_writes,
    )


@pytest.fixture
def quiet_progress(monkeypatch):
    monkeypatch.setattr(handler, "_persist_subscription_task_progress", AsyncMock())
    monkeypatch.setattr(handler, "publish_subscription_progress", AsyncMock())


@pytest.mark.asyncio
async def test_handler_streams_all_subscriptions_and_spawns_paid_message_tasks(
    quiet_progress,
) -> None:
    calls = []
    closed = []

    async def iter_subscriptions(**kwargs):
        calls.append(kwargs)
        try:
            for subscription in mixed_subscriptions():
                yield subscription
        finally:
            closed.append(True)

    authed = SimpleNamespace(id=AUTH_ID, iter_subscriptions=iter_subscriptions)
    task = build_paid_subscription_messages_task(site_name="OnlyFans", auth_id=AUTH_ID)
    task.payload.save_to_db = False

    result = await handler.handle_get_subscriptions(task, handler_context(authed))

    assert result.success, result.message
    # No sub_type: the site's default, every subscription including expired.
    assert calls == [{"job_id": "job", "cache": False}]
    assert closed == [True]
    assert result.output["subscriptions_count"] == 6
    assert result.output["paid_subscriptions_count"] == 4
    assert result.output["free_subscriptions_count"] == 2
    scrapes = [t for t in result.new_tasks if t.task_type == TaskType.SCRAPE]
    assert sorted(t.user_id for t in scrapes) == [1, 2, 5, 6]
    assert len(result.new_tasks) == 8
    assert "queued messages for 4 paid subscriptions" in result.message


@pytest.mark.asyncio
async def test_handler_saves_subscriptions_while_collecting(quiet_progress) -> None:
    saved_ids = []

    async def submit(operation, payload, **kwargs):
        saved_ids.extend(row["user_id"] for row in payload["subscriptions"])
        rows = len(payload["subscriptions"])
        return {"processed": rows, "saved": rows, "updated": 0}

    async def get_subscriptions():
        return [
            SimpleNamespace(id=10, username="paid", get_price=lambda: 7.5,
                            profile_refreshed=True),
            SimpleNamespace(id=11, username="free", get_price=lambda: 0,
                            profile_refreshed=True),
        ]

    authed = SimpleNamespace(id=AUTH_ID, get_subscriptions=get_subscriptions)
    task = build_paid_subscription_messages_task(site_name="DarkFans", auth_id=AUTH_ID)

    result = await handler.handle_get_subscriptions(
        task, handler_context(authed, database_writes=SimpleNamespace(submit=submit))
    )

    assert result.success, result.message
    assert saved_ids == [10, 11]
    assert [(t.task_type, t.user_id) for t in result.new_tasks] == [
        (TaskType.SCRAPE, 10),
        (TaskType.DOWNLOAD, 10),
    ]


@pytest.mark.asyncio
async def test_plain_subscription_refresh_spawns_nothing(quiet_progress) -> None:
    async def get_subscriptions():
        return [SimpleNamespace(id=10, username="paid", get_price=lambda: 7.5)]

    authed = SimpleNamespace(id=AUTH_ID, get_subscriptions=get_subscriptions)
    task = build_paid_subscription_messages_task(site_name="Fansly", auth_id=AUTH_ID)
    task.payload.paid_subscription_messages = False
    task.payload.save_to_db = False

    result = await handler.handle_get_subscriptions(task, handler_context(authed))

    assert result.success
    assert result.new_tasks == []
    assert "paid_subscriptions_count" not in result.output


@pytest.mark.asyncio
async def test_job_payload_builds_one_planner_task(monkeypatch) -> None:
    monkeypatch.setattr(
        jobs_module, "_normalize_auth_id_for_site", AsyncMock(return_value=AUTH_ID)
    )
    result = await jobs_module._build_task_from_payload(
        jobs_module.TaskPayload(
            task_type="scrape_paid_subscription_messages",
            params={"site": "OnlyFans", "auth_id": 4242, "download_media": True},
        ),
        SimpleNamespace(),
    )
    assert isinstance(result, jobs_module.Task)
    assert result.auth_id == result.user_id == AUTH_ID
    assert result.content_type == ContentType.SUBSCRIPTIONS
    assert result.payload.paid_subscription_messages is True
    assert result.payload.download_media is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params",
    [
        {"site": "Privacy", "auth_id": 4242},  # cannot list expired subscriptions
        {"site": "OnlyFans"},  # no account
    ],
)
async def test_job_payload_rejects_unsupported_site_or_missing_auth(
    monkeypatch, params
) -> None:
    resolve = AsyncMock(return_value=AUTH_ID)
    monkeypatch.setattr(jobs_module, "_normalize_auth_id_for_site", resolve)
    result = await jobs_module._build_task_from_payload(
        jobs_module.TaskPayload(
            task_type="scrape_paid_subscription_messages", params=params
        ),
        SimpleNamespace(),
    )
    assert result is None
    resolve.assert_not_awaited()
