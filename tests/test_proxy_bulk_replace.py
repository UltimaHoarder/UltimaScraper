"""POST /proxies/bulk-replace: find/replace on proxy hosts with a dry-run preview."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from ultima_scraper_backend.api.routes import proxies as proxies_module
from ultima_scraper_backend.config import Network, PluginProxyOwner, Proxy

BulkReplace = proxies_module.BulkProxyReplaceRequest


def _config(*urls: str, **proxy_fields) -> SimpleNamespace:
    proxies = [Proxy(url=url, **proxy_fields) for url in urls]
    return SimpleNamespace(settings=SimpleNamespace(network=Network(proxies=proxies)))


def _urls(config) -> list[str]:
    return [proxy.url for proxy in config.settings.network.proxies]


@pytest.fixture
def storage(monkeypatch):
    """Stub the settings write and the account move; record what they receive."""
    persist = Mock()
    moves: list[dict[str, str]] = []

    def move(renames):
        moves.append(dict(renames))
        return [{"user_id": 7, "username": "alice", "site": "onlyfans"}], []

    monkeypatch.setattr(proxies_module, "persist_proxy_config", persist)
    monkeypatch.setattr(proxies_module, "_move_proxy_assignments", move)
    monkeypatch.setattr("ultima_scraper_core.archive_database_url", lambda *a, **k: None)
    publish = AsyncMock()
    monkeypatch.setattr(proxies_module, "publish_auth_updated", publish)
    return SimpleNamespace(persist=persist, moves=moves, publish=publish)


async def _run(config, **request):
    return await proxies_module.bulk_replace_proxies(
        BulkReplace(**request), backend_manager=SimpleNamespace(), config=config
    )


@pytest.mark.asyncio
async def test_dry_run_previews_without_saving(storage) -> None:
    config = _config("http://192.0.2.1:8080", "socks5://192.0.2.2:1080", "http://203.0.113.9:80")

    response = await _run(config, find="192.0.2.", replace="198.51.100.")

    assert response.dry_run is True
    assert response.scanned_count == 3
    assert response.matched_count == 2
    assert response.changed_count == 2
    assert [(item.before, item.after, item.status) for item in response.items] == [
        ("http://192.0.2.1:8080", "http://198.51.100.1:8080", "changed"),
        ("socks5://192.0.2.2:1080", "socks5://198.51.100.2:1080", "changed"),
    ]
    assert _urls(config) == ["http://192.0.2.1:8080", "socks5://192.0.2.2:1080", "http://203.0.113.9:80"]
    storage.persist.assert_not_called()
    assert storage.moves == []


@pytest.mark.asyncio
async def test_apply_saves_renames_and_moves_assigned_accounts(storage) -> None:
    config = _config("http://192.0.2.1:8080", "http://192.0.2.2:8080")

    response = await _run(
        config, proxy_urls=["http://192.0.2.1:8080"], find="192.0.2.1", replace="198.51.100.7", dry_run=False
    )

    assert response.changed_count == 1
    assert response.moved_auth_count == 1
    assert _urls(config) == ["http://198.51.100.7:8080", "http://192.0.2.2:8080"]
    storage.persist.assert_called_once_with(config)
    assert storage.moves == [{"http://192.0.2.1:8080": "http://198.51.100.7:8080"}]
    storage.publish.assert_awaited_once()
    assert storage.publish.await_args.args[1] == 7
    assert storage.publish.await_args.kwargs == {"username": "alice", "site": "onlyfans"}


@pytest.mark.asyncio
async def test_credentials_are_kept_but_never_searched_or_returned(storage) -> None:
    config = _config("http://user:192.0.2.1@192.0.2.1:8080")

    response = await _run(config, find="192.0.2.1", replace="198.51.100.1", target="url", dry_run=False)

    assert _urls(config) == ["http://user:192.0.2.1@198.51.100.1:8080"]
    (item,) = response.items
    assert (item.before, item.after) == ("http://192.0.2.1:8080", "http://198.51.100.1:8080")
    assert "user" not in response.model_dump_json()


@pytest.mark.asyncio
async def test_url_target_can_change_port_and_host_target_cannot(storage) -> None:
    config = _config("http://192.0.2.1:8080")

    host_only = await _run(config, find="8080", replace="9090")
    assert host_only.matched_count == 0 and host_only.items == []

    whole_url = await _run(config, find=":8080", replace=":9090", target="url")
    assert [item.after for item in whole_url.items] == ["http://192.0.2.1:9090"]


@pytest.mark.asyncio
async def test_regex_anchors_to_one_host(storage) -> None:
    config = _config("http://192.0.2.1:8080", "http://192.0.2.10:8080")

    plain = await _run(config, find="192.0.2.1", replace="192.0.2.5")
    assert plain.changed_count == 2

    anchored = await _run(config, find=r"^192\.0\.2\.1$", replace="192.0.2.5", regex=True)
    assert [item.before for item in anchored.items] == ["http://192.0.2.1:8080"]

    groups = await _run(config, find=r"^192\.0\.2\.(\d+)$", replace=r"198.51.100.\1", regex=True)
    assert [item.after for item in groups.items] == ["http://198.51.100.1:8080", "http://198.51.100.10:8080"]


@pytest.mark.asyncio
async def test_bad_regex_is_a_400(storage) -> None:
    config = _config("http://192.0.2.1:8080")

    with pytest.raises(HTTPException) as exc_info:
        await _run(config, find="(", regex=True)
    assert exc_info.value.status_code == 400

    with pytest.raises(HTTPException) as exc_info:
        await _run(config, find="192", replace=r"\9", regex=True)
    assert exc_info.value.status_code == 400


@pytest.mark.asyncio
async def test_invalid_hosts_and_ports_are_skipped(storage) -> None:
    config = _config("http://192.0.2.1:8080", "http://192.0.2.2:8080")

    response = await _run(config, find="192.0.2.1", replace="bad host", dry_run=False)
    (item,) = response.items
    assert item.status == "invalid"
    assert response.changed_count == 0
    storage.persist.assert_not_called()

    port = await _run(config, find=":8080", replace=":99999", target="url")
    assert {item.status for item in port.items} == {"invalid"}

    credentials = await _run(config, find="http://", replace="http://x:y@", target="url")
    assert {item.message for item in credentials.items} == {"Replacement can't add credentials"}


@pytest.mark.asyncio
async def test_collisions_are_conflicts_and_swaps_are_allowed(storage) -> None:
    config = _config("http://192.0.2.1:8080", "http://192.0.2.2:8080", "http://192.0.2.3:8080")

    # Two proxies onto one address, and one onto a proxy that stays put.
    response = await _run(config, find=r"^192\.0\.2\.[12]$", replace="192.0.2.3", regex=True)
    assert {item.status for item in response.items} == {"conflict"}
    assert response.changed_count == 0

    # .1 -> .2 is fine only because .2 moves away at the same time.
    swap = await _run(
        config,
        proxy_urls=["http://192.0.2.1:8080", "http://192.0.2.2:8080"],
        find=r"^192\.0\.2\.([12])$",
        replace=r"swap-\1",
        regex=True,
    )
    assert swap.changed_count == 2


@pytest.mark.asyncio
async def test_conflict_cascades_to_renames_that_depended_on_it(storage) -> None:
    # abc -> bca collides with bca, which is out of scope and stays, so abc stays
    # too. cab -> abc looked free while abc was moving away; now it collides.
    config = _config("http://abc.test:1", "http://cab.test:1", "http://bca.test:1")

    response = await _run(
        config,
        proxy_urls=["http://abc.test:1", "http://cab.test:1"],
        find=r"^(\w)(\w)(\w)\.test$",
        replace=r"\2\3\1.test",
        regex=True,
    )

    assert [(item.before, item.status) for item in response.items] == [
        ("http://abc.test:1", "conflict"),
        ("http://cab.test:1", "conflict"),
    ]
    assert response.changed_count == 0


@pytest.mark.asyncio
async def test_plugin_managed_proxies_are_skipped(storage) -> None:
    config = _config(
        "http://192.0.2.1:8080",
        managed_by=PluginProxyOwner(plugin_id="webshare", source="api", provider_id="p1"),
    )

    response = await _run(config, find="192.0.2.1", replace="198.51.100.1", dry_run=False)

    assert [item.status for item in response.items] == ["managed"]
    assert _urls(config) == ["http://192.0.2.1:8080"]
    storage.persist.assert_not_called()


@pytest.mark.asyncio
async def test_unknown_selected_proxies_are_reported(storage) -> None:
    config = _config("http://192.0.2.1:8080")

    response = await _run(config, proxy_urls=["http://user:pw@192.0.2.99:1"], find="192")

    assert response.scanned_count == 0
    assert response.errors == ["http://192.0.2.99:1 is no longer configured"]


@pytest.mark.asyncio
async def test_version_conflict_on_save_is_a_409_before_accounts_move(monkeypatch) -> None:
    def stale(config):
        raise HTTPException(status_code=409, detail="Proxy configuration changed")

    moves = Mock()
    monkeypatch.setattr(proxies_module, "persist_proxy_config", stale)
    monkeypatch.setattr(proxies_module, "_move_proxy_assignments", moves)
    monkeypatch.setattr("ultima_scraper_core.archive_database_url", lambda *a, **k: None)
    config = _config("http://192.0.2.1:8080")

    with pytest.raises(HTTPException) as exc_info:
        await _run(config, find="192.0.2.1", replace="198.51.100.1", dry_run=False)

    assert exc_info.value.status_code == 409
    moves.assert_not_called()


def test_route_is_registered_before_the_catch_all_proxy_routes() -> None:
    paths = [route.path for route in proxies_module.router.routes if "POST" in getattr(route, "methods", ())]
    assert "/proxies/bulk-replace" in paths
