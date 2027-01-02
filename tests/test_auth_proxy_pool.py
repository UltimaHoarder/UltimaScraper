"""A signed-in account with several proxies runs each task through one of them."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import fakeredis.aioredis
import pytest
from ultima_scraper_backend import auth_proxy_pools
from ultima_scraper_backend.config import AuthProxyPool, Network, Proxy
from ultima_scraper_backend.job_system import guest_sessions
from ultima_scraper_backend.job_system.handlers.download import handler as download_handler

A, B, C, D = (f"socks5://proxy-{name}.local:1080" for name in "abcd")


@pytest.fixture(autouse=True)
def no_bench_listener() -> Iterator[None]:
    """task_proxy installs a process-wide listener in the API library."""
    from ultima_scraper_api.managers import session_manager

    yield
    session_manager.configure_route_benched_listener(None)


def _network(**pools: AuthProxyPool) -> Network:
    return Network(
        proxies=[
            Proxy(url=A),
            Proxy(url=B, group="fast"),
            Proxy(url=C, group="fast"),
            Proxy(url=D, enabled=False, group="fast"),
        ],
        auth_proxy_pools={key.replace("_", ":"): pool for key, pool in pools.items()},
    )


def test_an_account_without_a_list_uses_its_own_proxy() -> None:
    network = _network()

    assert auth_proxy_pools.auth_proxy_ids(network, "OnlyFans", 7, A) == [A]
    assert auth_proxy_pools.pool_fields(network, "OnlyFans", 7, A) == {"proxy_ids": [A], "proxy_groups": []}


def test_the_list_comes_first_then_groups_without_disabled_or_repeated_proxies() -> None:
    network = _network(onlyfans_7=AuthProxyPool(proxy_ids=[C, A], proxy_groups=["fast"]))

    assert auth_proxy_pools.auth_proxy_ids(network, "OnlyFans", 7, None) == [C, A, B]
    assert auth_proxy_pools.uses_proxy(network, "onlyfans", 7, None, B)
    assert auth_proxy_pools.uses_proxy(network, "onlyfans", 7, None, D)
    assert not auth_proxy_pools.uses_proxy(network, "fansly", 7, None, B)


def test_saving_a_list_returns_its_primary_and_one_proxy_needs_no_entry() -> None:
    network = _network()

    assert auth_proxy_pools.set_pool(network, "OnlyFans", 7, [B, A, B], []) == B
    assert network.auth_proxy_pools["onlyfans:7"].proxy_ids == [B, A]

    assert auth_proxy_pools.set_pool(network, "OnlyFans", 7, [A], []) == A
    assert "onlyfans:7" not in network.auth_proxy_pools


def test_a_group_alone_makes_its_first_enabled_member_primary() -> None:
    network = _network()

    assert auth_proxy_pools.set_pool(network, "OnlyFans", 7, [], ["fast"]) == B
    assert auth_proxy_pools.primary_proxy_id(network, [], ["missing"]) is None


def test_accounts_found_by_proxy_include_those_using_its_group() -> None:
    network = _network(
        onlyfans_7=AuthProxyPool(proxy_ids=[A, B]),
        fansly_9=AuthProxyPool(proxy_groups=["fast"]),
    )

    assert auth_proxy_pools.pooled_auths(network, A) == [("onlyfans", 7)]
    assert sorted(auth_proxy_pools.pooled_auths(network, C)) == [("fansly", 9)]
    assert sorted(auth_proxy_pools.pooled_auths(network, B)) == [("fansly", 9), ("onlyfans", 7)]


def test_renaming_a_proxy_renames_it_in_every_list() -> None:
    network = _network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B]))

    assert auth_proxy_pools.replace_proxy(network, A, D) == 1
    assert network.auth_proxy_pools["onlyfans:7"].proxy_ids == [D, B]
    assert auth_proxy_pools.replace_proxy(network, B, None) == 1
    assert network.auth_proxy_pools["onlyfans:7"].proxy_ids == [D]


def test_removing_one_proxy_keeps_the_rest() -> None:
    network = _network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B, C]))

    assert auth_proxy_pools.remove_from_pool(network, "OnlyFans", 7, A, A) == B
    assert network.auth_proxy_pools["onlyfans:7"].proxy_ids == [B, C]


def test_the_least_busy_proxy_is_picked_and_ties_go_to_the_earlier_one() -> None:
    assert auth_proxy_pools.least_busy([A, B, C], {A: 2, B: 1, C: 1}) == B
    assert auth_proxy_pools.least_busy([A, B], {}) == A


async def test_running_tasks_are_counted_across_workers() -> None:
    leases = auth_proxy_pools.TaskProxyLeases(fakeredis.aioredis.FakeRedis())

    async with auth_proxy_pools.holding(leases, A, "task-1"):
        assert await leases.running([A, B]) == {A: 1, B: 0}
        assert await auth_proxy_pools.pick(leases, [A, B]) == B
    assert await leases.running([A]) == {A: 0}


async def test_an_expired_lease_stops_counting() -> None:
    leases = auth_proxy_pools.TaskProxyLeases(fakeredis.aioredis.FakeRedis(), lease_seconds=-1)

    await leases.take(A, "dead-worker")

    assert await leases.running([A]) == {A: 0}


async def test_without_redis_the_primary_is_used() -> None:
    class Broken:
        async def zremrangebyscore(self, *args: Any) -> None:
            raise ConnectionError("redis is down")

    assert await auth_proxy_pools.pick(auth_proxy_pools.TaskProxyLeases(Broken()), [A, B]) == A
    assert await auth_proxy_pools.pick(None, [A, B]) == A


def test_a_download_keeps_its_scrapes_proxy_while_the_account_may_use_it() -> None:
    scrape = {"user_id": 1, auth_proxy_pools.OUTPUT_KEY: B}

    assert auth_proxy_pools.inherited_proxy_id(scrape) == B
    assert auth_proxy_pools.inherited_proxy_id({"scrape-1": scrape, "other": {}}) == B
    assert auth_proxy_pools.inherited_proxy_id([scrape]) is None
    assert auth_proxy_pools.choose_for_task([A, B], B) == B
    assert auth_proxy_pools.choose_for_task([A, C], B) is None


def test_a_task_notes_its_proxy_for_the_tasks_after_it() -> None:
    result = SimpleNamespace(output={"user_id": 1})

    auth_proxy_pools.record_proxy(result, B)
    auth_proxy_pools.record_proxy(SimpleNamespace(output=None), B)

    assert result.output[auth_proxy_pools.OUTPUT_KEY] == B


def test_the_account_a_task_runs_as_comes_from_the_task_or_its_payload() -> None:
    assert auth_proxy_pools.task_auth_id(SimpleNamespace(auth_id="5", payload=None)) == 5
    assert auth_proxy_pools.task_auth_id(SimpleNamespace(auth_id=None, payload=SimpleNamespace(auth_id=None, account_id=6))) == 6
    assert auth_proxy_pools.task_auth_id(SimpleNamespace(auth_id="x", payload=None)) is None


@pytest.fixture
def api_routes(monkeypatch: pytest.MonkeyPatch) -> list[str | None]:
    """Stands in for the API library's ``use_proxy``; records what it was given."""
    seen: list[str | None] = []

    @contextlib.contextmanager
    def use_proxy(proxy_url: str | None) -> Iterator[None]:
        seen.append(proxy_url)
        yield

    monkeypatch.setattr(auth_proxy_pools, "_api_use_proxy", lambda: use_proxy)
    monkeypatch.setattr(
        "ultima_scraper_backend.usapi_initializer.resolve_proxy_url",
        lambda proxy_id, config=None: proxy_id.replace("://", "://user:secret@"),
    )
    return seen


def _config(network: Network) -> SimpleNamespace:
    return SimpleNamespace(settings=SimpleNamespace(network=network))


async def test_tasks_of_one_account_spread_across_its_proxies(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    redis = fakeredis.aioredis.FakeRedis()

    async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=7, task_id="t1") as first:
        assert auth_proxy_pools.current_task_proxy_url() == "socks5://user:secret@proxy-a.local:1080"
        async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=7, task_id="t2") as second:
            assert auth_proxy_pools.current_task_proxy_url() == "socks5://user:secret@proxy-b.local:1080"
    assert (first, second) == (A, B)
    assert auth_proxy_pools.current_task_proxy_url() is None
    assert api_routes == ["socks5://user:secret@proxy-a.local:1080", "socks5://user:secret@proxy-b.local:1080"]


async def test_a_download_runs_through_its_scrapes_proxy(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    scrape = {auth_proxy_pools.OUTPUT_KEY: B}

    async with auth_proxy_pools.task_proxy(
        config, None, site="OnlyFans", auth_id=7, task_id="dl", previous_output=scrape
    ) as chosen:
        assert chosen == B


async def test_an_account_with_one_proxy_runs_as_before(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_8=AuthProxyPool(proxy_ids=[A, D])))

    for auth_id in (7, 8, None):
        async with auth_proxy_pools.task_proxy(config, None, site="OnlyFans", auth_id=auth_id, task_id="t") as chosen:
            assert chosen is None
    assert api_routes == []


async def test_an_older_api_library_runs_tasks_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_proxy_pools, "_api_use_proxy", lambda: None)
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))

    async with auth_proxy_pools.task_proxy(config, None, site="OnlyFans", auth_id=7, task_id="t") as chosen:
        assert chosen is None


async def test_downloads_and_scrape_routes_follow_the_tasks_proxy(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[B, A])))
    own = "socks5://user:secret@proxy-a.local:1080"
    authed = SimpleNamespace(
        id=1, guest=False, auth_details=SimpleNamespace(proxy_url=own),
        get_auth_details=lambda: SimpleNamespace(proxy_url=own),
    )
    guest = SimpleNamespace(guest=True, get_auth_details=lambda: SimpleNamespace(proxy_url=C))

    assert download_handler.resolve_proxy_url(authed, None) == own
    async with auth_proxy_pools.task_proxy(config, None, site="OnlyFans", auth_id=7, task_id="t"):
        task_proxy = "socks5://user:secret@proxy-b.local:1080"
        assert download_handler.resolve_proxy_url(authed, None) == task_proxy
        assert guest_sessions.get_auth_proxy_url(authed) == task_proxy
        assert guest_sessions.get_auth_proxy_url(guest) == C


async def test_tasks_starting_together_spread_across_the_proxies(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    redis = fakeredis.aioredis.FakeRedis()
    entered = asyncio.Event()
    chosen: list[str | None] = []

    async def run(task_id: str) -> None:
        async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=7, task_id=task_id) as proxy_id:
            chosen.append(proxy_id)
            if len(chosen) == 4:
                entered.set()
            await entered.wait()

    await asyncio.gather(*(run(f"t{index}") for index in range(4)))

    assert sorted(chosen) == sorted([A, A, B, B])
    assert await auth_proxy_pools.TaskProxyLeases(redis).running([A, B]) == {A: 0, B: 0}


async def test_a_429_moves_the_task_and_its_lease_to_another_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    given: dict[str, Any] = {}

    @contextlib.contextmanager
    def use_proxy(proxy_url: str | None, *, fallbacks: Any = (), on_switch: Any = None) -> Iterator[None]:
        given.update(proxy_url=proxy_url, fallbacks=list(fallbacks), on_switch=on_switch)
        yield

    monkeypatch.setattr(auth_proxy_pools, "_api_use_proxy", lambda: use_proxy)
    monkeypatch.setattr(
        "ultima_scraper_backend.usapi_initializer.resolve_proxy_url",
        lambda proxy_id, config=None: proxy_id.replace("://", "://user:secret@"),
    )
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B, C])))
    redis = fakeredis.aioredis.FakeRedis()
    leases = auth_proxy_pools.TaskProxyLeases(redis)
    secret = lambda url: url.replace("://", "://user:secret@")  # noqa: E731

    async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=7, task_id="t") as chosen:
        assert chosen == A
        # The others, from the one after the chosen proxy.
        assert given["fallbacks"] == [secret(B), secret(C)]
        assert await leases.running([A, B, C]) == {A: 1, B: 0, C: 0}
        given["on_switch"](secret(A), secret(C))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert await leases.running([A, B, C]) == {A: 0, B: 0, C: 1}
        # Files still come through the proxy the task started on.
        assert auth_proxy_pools.current_task_proxy_url() == secret(A)
    assert await leases.running([A, B, C]) == {A: 0, B: 0, C: 0}


# -- Saving and guarding an account's proxies ---------------------------------


@pytest.fixture
def stored_config(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    from ultima_scraper_backend.api.routes import auths
    from ultima_scraper_backend.config import UltimaScraperCollectionConfig

    config = SimpleNamespace(settings=SimpleNamespace(network=_network()), settings_version=3, saved=[])
    monkeypatch.setattr(UltimaScraperCollectionConfig, "load_or_create_default_config", lambda: config)

    def persist(saved: Any, *, expected_version: int | None) -> None:
        config.saved.append((saved.settings.network.model_copy(deep=True), expected_version))

    monkeypatch.setattr(auths, "persist_config_snapshot", persist)
    return config


def test_editing_an_account_saves_its_proxies_under_the_settings_version(
    stored_config: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ultima_scraper_backend.api.routes import auths

    announced: list[tuple[Any, list[str]]] = []

    async def announce(config: Any, changed: list[str]) -> bool:
        announced.append((config, changed))
        return True

    monkeypatch.setattr(auths, "announce_config_saved", announce)
    assert asyncio.run(auths.save_auth_proxy_pool("OnlyFans", 7, [C, A], ["fast"])) == C
    (network, version), = stored_config.saved
    assert version == 3
    assert network.auth_proxy_pools["onlyfans:7"] == AuthProxyPool(proxy_ids=[C, A], proxy_groups=["fast"])
    # Running workers reload the network settings, or they never see the list.
    assert [changed for _config, changed in announced] == [["network"]]


def test_saved_settings_are_announced_to_every_worker_on_the_scope() -> None:
    import json

    from ultima_scraper_backend.config_events import announce_config_saved
    from ultima_scraper_backend.redis_channels import CONFIG_EVENTS_CHANNEL

    published: list[tuple[str, dict[str, Any]]] = []

    class Redis:
        is_connected = True

        async def publish(self, channel: str, message: str) -> bool:
            published.append((channel, json.loads(message)))
            return True

    saved = SimpleNamespace(
        settings_id=4, settings_version=9, settings_updated_at="t", config_write_backend=lambda: "scope-a"
    )
    unsaved = SimpleNamespace(settings_id=None, settings_version=None, config_write_backend=lambda: "scope-a")

    assert asyncio.run(announce_config_saved(saved, ["network"], redis=Redis()))
    assert not asyncio.run(announce_config_saved(unsaved, ["network"], redis=Redis()))
    (channel, event), = published
    assert channel == CONFIG_EVENTS_CHANNEL
    assert event["type"] == "settings_updated"
    assert (event["settings_scope"], event["version"], event["changed_fields"]) == ("scope-a", 9, ["network"])
    # No target backend: every backend and worker sharing the scope reloads.
    assert "target_backend_id" not in event


def test_an_unknown_group_or_one_with_no_enabled_proxy_is_refused(stored_config: SimpleNamespace) -> None:
    from fastapi import HTTPException
    from ultima_scraper_backend.api.routes.auths import save_auth_proxy_pool

    with pytest.raises(HTTPException) as unknown:
        asyncio.run(save_auth_proxy_pool("OnlyFans", 7, [], ["slow"]))
    assert unknown.value.status_code == 409
    stored_config.settings.network.proxies = [Proxy(url=D, enabled=False, group="off")]
    with pytest.raises(HTTPException):
        asyncio.run(save_auth_proxy_pool("OnlyFans", 7, [], ["off"]))
    assert stored_config.saved == []


def test_a_settings_change_meanwhile_is_reported_as_a_conflict(
    stored_config: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi import HTTPException
    from ultima_scraper_backend.api.routes import auths
    from ultima_scraper_backend.config_settings_sync import ConfigVersionConflict

    def conflict(*args: Any, **kwargs: Any) -> None:
        raise ConfigVersionConflict(4)

    monkeypatch.setattr(auths, "persist_config_snapshot", conflict)
    with pytest.raises(HTTPException) as refused:
        asyncio.run(auths.save_auth_proxy_pool("OnlyFans", 7, [A, B], []))
    assert refused.value.status_code == 409


async def _guard(body: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    import ultima_scraper_core
    from ultima_scraper_backend.config import UltimaScraperCollectionConfig
    from ultima_scraper_backend.services import plugin_proxies

    monkeypatch.setattr(ultima_scraper_core, "archive_database_url", lambda: "postgresql://archive")
    monkeypatch.setattr(plugin_proxies, "proxy_assignment_lock", contextlib.nullcontext)
    config = SimpleNamespace(settings=SimpleNamespace(network=_network()))
    monkeypatch.setattr(UltimaScraperCollectionConfig, "load_or_create_default_config", lambda: config)

    class Request:
        async def json(self) -> dict[str, Any]:
            return body

    guard = plugin_proxies.guard_proxy_assignment(Request())  # type: ignore[arg-type]
    await guard.__anext__()
    await guard.aclose()


async def test_every_listed_proxy_must_be_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi import HTTPException

    await _guard({"proxy_ids": [A, B]}, monkeypatch)
    with pytest.raises(HTTPException) as refused:
        await _guard({"proxy_ids": [A, "socks5://gone.local:1080"]}, monkeypatch)
    assert refused.value.status_code == 409



# -- Proxies benched after HTTP 429 -------------------------------------------


async def test_a_benched_proxy_is_skipped_until_its_bench_ends() -> None:
    leases = auth_proxy_pools.TaskProxyLeases(fakeredis.aioredis.FakeRedis())

    await leases.bench(A, 30)

    assert await leases.benched([A, B]) == {A}
    assert await auth_proxy_pools.pick(leases, [A, B]) == B


async def test_when_every_proxy_is_benched_the_least_busy_is_used() -> None:
    leases = auth_proxy_pools.TaskProxyLeases(fakeredis.aioredis.FakeRedis())
    await leases.bench(A, 30)
    await leases.bench(B, 30)

    async with auth_proxy_pools.holding(leases, A, "busy"):
        assert await auth_proxy_pools.pick(leases, [A, B]) == B


async def test_a_shorter_bench_does_not_cut_a_longer_one() -> None:
    redis = fakeredis.aioredis.FakeRedis()
    leases = auth_proxy_pools.TaskProxyLeases(redis)

    await leases.bench(A, 120)
    await leases.bench(A, 5)

    assert await redis.ttl(auth_proxy_pools._bench_key(A)) > 100


def test_a_route_key_names_its_configured_proxy() -> None:
    network = _network()

    assert auth_proxy_pools.proxy_id_for_route(network, "socks5://user:pass@proxy-b.local:1080") == B
    assert auth_proxy_pools.proxy_id_for_route(network, "http://elsewhere.local:1080") is None
    assert auth_proxy_pools.proxy_id_for_route(network, "__direct__") is None


async def test_the_api_librarys_bench_reaches_every_worker(api_routes: list[str | None]) -> None:
    from ultima_scraper_api.managers import session_manager

    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    redis = fakeredis.aioredis.FakeRedis()
    async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=8, task_id="any"):
        pass

    session_manager._notify_route_benched("socks5://user:secret@proxy-a.local:1080", 60.0)
    await asyncio.gather(*auth_proxy_pools._bench_writes)

    async with auth_proxy_pools.task_proxy(config, redis, site="OnlyFans", auth_id=7, task_id="t") as chosen:
        assert chosen == B


async def test_a_download_keeps_its_scrapes_proxy_even_while_benched(api_routes: list[str | None]) -> None:
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    redis = fakeredis.aioredis.FakeRedis()
    await auth_proxy_pools.TaskProxyLeases(redis).bench(B, 60)

    async with auth_proxy_pools.task_proxy(
        config, redis, site="OnlyFans", auth_id=7, task_id="dl", previous_output={auth_proxy_pools.OUTPUT_KEY: B}
    ) as chosen:
        assert chosen == B


# -- The setup wizard ----------------------------------------------------------


async def test_the_setup_wizard_stores_each_accounts_proxies(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> None:
    from unittest.mock import MagicMock

    from ultima_scraper_backend import config_settings_sync
    from ultima_scraper_backend.api import dependencies
    from ultima_scraper_backend.api.routes import curl_parser, setup
    from ultima_scraper_backend.config_settings_sync import PersistedConfigSnapshot
    from ultima_scraper_db_archive import global_db

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setattr(global_db, "get_postgres_engine", lambda: None)
    monkeypatch.setattr(global_db, "set_postgres_url", MagicMock())
    monkeypatch.setattr(
        setup, "SettingsService", lambda: SimpleNamespace(invalidate=lambda: None, get_model=lambda *args: None)
    )
    persist = MagicMock(return_value=PersistedConfigSnapshot(1, "setup-fixture", 1, None))
    monkeypatch.setattr(config_settings_sync, "persist_config_snapshot", persist)
    monkeypatch.setattr(dependencies, "get_backend_manager", lambda: None)
    added: list[Any] = []

    async def add_auth_from_curl(request: Any, backend_manager: Any) -> Any:
        added.append(request)
        return curl_parser.AddAuthFromCurlResponse(success=True, auth_id=40 + len(added))

    monkeypatch.setattr(curl_parser, "add_auth_from_curl", add_auth_from_curl)
    request = setup.InitialSetupRequest.model_validate(
        {
            "database": {"name": "fixture", "host": "db.invalid", "username": "fixture", "password": "x"},
            "network": {
                "max_connections": -1,
                "proxies": [{"url": A}, {"url": B, "group": "fast"}, {"url": C, "group": "fast"}],
            },
            "auths": [
                {"site": "onlyfans", "curl_command": "curl one", "proxy_ids": [C, A]},
                {"site": "onlyfans", "curl_command": "curl two", "proxy_ids": [], "proxy_groups": ["fast"]},
                {"site": "onlyfans", "curl_command": "curl three", "proxy_id": A},
            ],
            "hostname": "setup-fixture",
        }
    )

    assert (await setup.complete_setup(request)).success

    assert [item.proxy_id for item in added] == [C, B, A]
    pools = persist.call_args.args[0].settings.network.auth_proxy_pools
    assert pools == {
        "onlyfans:41": AuthProxyPool(proxy_ids=[C, A]),
        "onlyfans:42": AuthProxyPool(proxy_groups=["fast"]),
    }


async def test_task_proxy_maps_site_user_id_to_auth_row_id(
    api_routes: list[str | None], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Tasks carry UserAuthModel.user_id while auth_proxy_pools is keyed by UserAuthModel.id."""
    auth_proxy_pools._USER_TO_AUTH_ROW_ID.clear()
    lookups: list[tuple[str, int]] = []

    def fake_lookup(db_manager: Any, site: str, user_id: int) -> int | None:
        lookups.append((site, user_id))
        return 4321 if (site.lower(), user_id) == ("onlyfans", 900000001) else None

    monkeypatch.setattr(auth_proxy_pools, "_lookup_auth_row_id", fake_lookup)
    config = _config(_network(onlyfans_4321=AuthProxyPool(proxy_ids=[A, B])))
    redis = fakeredis.aioredis.FakeRedis()
    fake_db = object()

    async with auth_proxy_pools.task_proxy(
        config, redis, site="OnlyFans", auth_id=900000001, task_id="t1", db_manager=fake_db
    ) as first:
        async with auth_proxy_pools.task_proxy(
            config, redis, site="OnlyFans", auth_id=900000001, task_id="t2", db_manager=fake_db
        ) as second:
            assert (first, second) == (A, B)

    # Second task hit the in-memory cache rather than re-querying the DB.
    assert lookups == [("OnlyFans", 900000001)]


async def test_download_with_profile_and_content_dependencies_inherits_content_scrapes_proxy(
    api_routes: list[str | None],
) -> None:
    """A download depending on both Profile and Stories scrapes must inherit Stories' proxy."""
    config = _config(_network(onlyfans_7=AuthProxyPool(proxy_ids=[A, B])))
    previous = {
        "task-profile": {"content_type": "Profile", auth_proxy_pools.OUTPUT_KEY: A},
        "task-stories": {"content_type": "Stories", auth_proxy_pools.OUTPUT_KEY: B},
    }

    assert auth_proxy_pools.inherited_proxy_id(previous, content_type="Stories") == B
    assert auth_proxy_pools.inherited_proxy_id(previous, content_type="Profile") == A

    async with auth_proxy_pools.task_proxy(
        config, None, site="OnlyFans", auth_id=7, task_id="dl-stories", previous_output=previous, content_type="Stories"
    ) as chosen:
        assert chosen == B
