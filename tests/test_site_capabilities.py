"""What each site supports, as the WebUI reads it from /system/bootstrap."""

from __future__ import annotations

from ultima_scraper_backend.sites import SUPPORTED_SITE_KEYS, site_capabilities

# The scraper's capabilities (site_contract) every site has.
CORE = {"chats", "me", "messages", "post_by_id", "posts", "subscriptions", "user_lookup"}
EXPECTED = {
    "onlyfans": CORE | {
        "buy_ppv", "buy_subscription", "highlights", "lists", "mass_message_stats",
        "message_by_id", "paid_content", "search_chats", "socials", "stories",
        "subscription_count", "transactions",
    },
    "fansly": CORE | {
        "lists", "message_by_id", "paid_content", "socials", "stories", "transactions",
    },
    "loyalfans": CORE | {"highlights", "lists", "socials", "stories"},
    "privacy": CORE,
    "darkfans": CORE | {"highlights", "lists", "stories"},
}


def test_every_supported_site_reports_its_capabilities():
    capabilities = site_capabilities()
    assert set(capabilities) == set(SUPPORTED_SITE_KEYS)
    assert {site: set(names) for site, names in capabilities.items()} == EXPECTED


def test_actions_only_onlyfans_has():
    capabilities = site_capabilities()
    for action in ("search_chats", "buy_ppv", "buy_subscription", "mass_message_stats"):
        assert [site for site, names in capabilities.items() if action in names] == ["onlyfans"]


def test_privacy_has_no_lists_stories_or_highlights():
    assert not {"lists", "stories", "highlights"} & set(site_capabilities()["privacy"])
