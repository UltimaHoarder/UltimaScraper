"""A profile refreshed through a worker keeps the model's identity, not the raw JSON's."""

from types import SimpleNamespace

import pytest

from ultima_scraper_backend.api.routes import users as users_routes
from ultima_scraper_backend.database.helpers import user_sync
from ultima_scraper_backend.job_system.handlers import api_command

SITE_UUID = "5e7cc513-0000-0000-0099-56f84e67daf1"
ARCHIVE_ID = 4_242_424_242


class DarkFansLikeUser:
    """Raw JSON keeps the site's UUID as "id"; the model's ``id`` is the int key."""

    def __init__(self) -> None:
        self.__raw__ = {"id": SITE_UUID, "username": "someone", "displayName": "Some One"}
        self.uid = SITE_UUID
        self.id = ARCHIVE_ID
        self.username = "someone"
        self.name = "Some One"
        self.is_active = True


@pytest.mark.asyncio
async def test_refresh_profile_sends_the_archive_id_and_the_site_id(monkeypatch) -> None:
    async def lookup(site: str, identifier, *, use_worker_pool: bool):
        return users_routes.SiteUserLookupResult(
            user=DarkFansLikeUser(), conclusive_missing=False, attempted_routes=1, completed_routes=1
        )

    async def no_socials(user):
        return []

    monkeypatch.setattr(users_routes, "_lookup_site_user", lookup)
    monkeypatch.setattr(user_sync, "_fetch_socials", no_socials)

    payload = await api_command._refresh_profile(
        None, SimpleNamespace(site="darkfans"), {"user_id": ARCHIVE_ID}
    )

    user = payload["lookups"][str(ARCHIVE_ID)]["user"]
    assert user["id"] == ARCHIVE_ID
    assert user["uid"] == SITE_UUID
    assert user["username"] == "someone"
    assert user["name"] == "Some One"
    assert user["is_active"] is True
