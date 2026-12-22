"""Test Auth asks OnlyFans whether the stored sign-in still works."""

from types import SimpleNamespace
from typing import Any

import pytest
from ultima_scraper_backend.api.routes import auths as auths_route


class _Row(SimpleNamespace):
    def touch(self) -> None:
        pass


async def _run(monkeypatch: pytest.MonkeyPatch, answer: Any) -> tuple[Any, _Row, list[str]]:
    row = _Row(
        id=9, user_id=42, site="onlyfans", username="me", proxy_id=None, status="valid",
        cookie="", x_bc="", user_agent="", authorization="", last_tested_at=None,
        is_age_verified=None, age_verification_required=None,
    )

    class Session:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def exec(self, _statement):
            return SimpleNamespace(first=lambda: row)

        def add(self, _row):
            pass

        def commit(self):
            pass

    requested: list[str] = []

    async def json_request(url: str) -> Any:
        requested.append(url)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def placeholder_user() -> Any:
        # What a worker returns for a sign-in that failed.
        return SimpleNamespace(id=42, username="me")

    async def needs_age_verification() -> bool:
        return False

    authed = SimpleNamespace(
        auth_session=SimpleNamespace(json_request=json_request),
        get_authed_user=placeholder_user,
        needs_age_verification=needs_age_verification,
    )

    async def get_authed_session(_site: str, _auth_id: int) -> Any:
        return authed

    monkeypatch.setattr(
        auths_route, "MultiSiteDatabaseManager",
        lambda: SimpleNamespace(
            get_or_create_manager=lambda _site: SimpleNamespace(get_session=Session)
        ),
    )
    manager: Any = SimpleNamespace(get_authed_session=get_authed_session)
    result = await auths_route.test_auth(9, site="onlyfans", backend_manager=manager, refresh=False)
    return result, row, requested


@pytest.mark.asyncio
async def test_a_signed_in_account_is_valid(monkeypatch: pytest.MonkeyPatch) -> None:
    result, row, requested = await _run(
        monkeypatch, {"id": 42, "isAuth": True, "isAgeVerified": True}
    )
    assert (result.success, result.status, row.status) == (True, "valid", "valid")
    assert (row.is_age_verified, row.age_verification_required) == (True, False)
    assert requested == ["https://onlyfans.com/api2/v2/users/me"]


@pytest.mark.asyncio
async def test_the_fresh_profile_decides_age_verification(monkeypatch: pytest.MonkeyPatch) -> None:
    _, row, _ = await _run(
        monkeypatch,
        {"id": 42, "isAuth": True, "isAgeVerified": False, "ageVerificationRequired": True},
    )
    assert (row.is_age_verified, row.age_verification_required) == (False, True)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [{"error": {"code": 401, "message": "Unauthorized"}}, {"isAuth": False}],
)
async def test_a_signed_out_account_is_invalid(
    monkeypatch: pytest.MonkeyPatch, answer: dict[str, Any]
) -> None:
    result, row, _ = await _run(monkeypatch, answer)
    assert (result.success, result.status, row.status) == (False, "invalid", "invalid")
    assert "sign in again" in result.message


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [
        {"error": {"code": 429, "message": "Too Many Requests"}},
        {"error": {"code": 0, "message": "Cannot connect"}},
        {},
        RuntimeError("no worker"),
    ],
)
async def test_no_answer_does_not_call_the_sign_in_invalid(
    monkeypatch: pytest.MonkeyPatch, answer: Any
) -> None:
    result, row, _ = await _run(monkeypatch, answer)
    assert (result.success, result.status, row.status) == (False, "error", "error")
    assert "Could not check the sign-in" in result.message
