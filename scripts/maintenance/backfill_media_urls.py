"""Copy the links in ``media.url`` to ``media_urls`` under the account they belong to.

A dry run by default: it only reads and counts. ``--apply`` writes, one commit per
batch. It only touches ``media_urls`` and never changes ``media.url``. Expired links
are copied too. Links are never printed or written to a file.

The account of a link is, in this order:

1. ``u``: the number after ``u=`` in the link, when it is a known user. A link whose
   number is unknown stays where it is; the other rules would name a wrong account.
2. ``receiver``: every message that holds the media went to one account of ours. Only
   with ``--receiver-rule``: about 6% name the wrong account, as another one may have
   fetched the link last. Without it these links are skipped, and rule 3 doesn't get
   them: it could only name the same receiver.
3. ``only_account``: one account of ours, and no other, subscribed to the creator,
   bought from them or exchanged messages with them.

Rules 2 and 3 are guesses, so their new rows are listed in
``<state-dir>/<site>-receiver.csv`` and ``<site>-only-account.csv``.

Links without an account are counted and stay in ``media.url`` only.

New rows get ``BACKFILLED_AT`` as both dates. Readers take the last saved link first,
so a scraped link always comes before a backfilled one, and a row that still has that
``updated_at`` hasn't been scraped since. To undo the guesses, delete the rows of a
CSV file (media_id, auth_id) whose ``updated_at`` is still that date.

When the account already has a row, the link that expires later wins; a link that
still works, or whose expiry is unknown, is never replaced. ``<site>-replaced.csv``
lists media_id, auth_id and the expiry of the link that was there.

Usage:
    .venv/bin/python -m scripts.maintenance.backfill_media_urls
    .venv/bin/python -m scripts.maintenance.backfill_media_urls --apply

Stop it at any time; ``--apply`` continues after the last committed batch.
"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import Connection, Engine, create_engine, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.pool import NullPool
from ultima_scraper_backend.content_persistence import policy_expiry
from ultima_scraper_backend.database.media_links import link_expiry
from ultima_scraper_core.environment import archive_database_url

SITES = ("onlyfans", "fansly", "loyalfans", "privacy", "darkfans")
BACKFILLED_AT = datetime(2000, 1, 1, tzinfo=UTC)
STATE_DIR = Path(".planning/media-url-backfill/state")
# Lock timeout, deadlock, serialization failure and a deleted media item: another
# writer was first.
RETRYABLE = {"55P03", "40P01", "40001", "23503"}
MAX_ATTEMPTS = 8

# The accounts of ours that dealt with each creator, where there is only one.
_ONLY_ACCOUNTS = """
WITH ours AS (SELECT DISTINCT user_id AS id FROM {site}.user_auths),
dealt AS (
    SELECT user_id AS creator, subscriber_id AS account FROM {site}.subscriptions
    UNION ALL SELECT supplier_id, buyer_id FROM {site}.bought_content
    UNION ALL SELECT DISTINCT user_id, receiver_id FROM {site}.x_messages
    UNION ALL SELECT DISTINCT receiver_id, user_id FROM {site}.x_messages
    UNION ALL SELECT id, id FROM ours
)
SELECT creator, min(account) FROM dealt JOIN ours ON ours.id = dealt.account
WHERE creator IS NOT NULL
GROUP BY creator HAVING min(account) = max(account)
"""

_PAGE = r"""
WITH page AS MATERIALIZED (
    SELECT id, user_id, url, drm,
           substring(url FROM '[?&]u=([0-9]{{1,18}})(?:&|$)')::bigint AS u
    FROM {site}.media
    WHERE url <> '' AND (CAST(:after AS bigint) IS NULL OR id > :after)
      AND (CAST(:until AS bigint) IS NULL OR id <= :until)
    ORDER BY id LIMIT :size
)
SELECT page.id, page.user_id, page.drm, page.u, octet_length(page.url) AS bytes,
       EXISTS (SELECT 1 FROM {site}.media_urls saved
               WHERE saved.media_id = page.id AND saved.url = page.url) AS saved,
       sent.receiver
FROM page LEFT JOIN LATERAL (
    SELECT min(message.receiver_id) AS receiver
    FROM {site}.content_media_asso link
    JOIN {site}.x_messages message ON message.id = link.message_id
    WHERE link.media_id = page.id AND COALESCE(page.u, 0) = 0
    HAVING min(message.receiver_id) = max(message.receiver_id)
       AND count(*) = count(message.receiver_id)
) sent ON true
ORDER BY page.id
"""

_LINKS = """
SELECT media.id, media.url, manifest.dash_policy
FROM {site}.media LEFT JOIN LATERAL (
    SELECT dash_policy FROM {site}.drm_manifest
    WHERE media_id = media.id AND dash_manifest = media.url ORDER BY id DESC LIMIT 1
) manifest ON true
WHERE media.id = ANY(:ids)
"""

_EXISTING = """
SELECT row.media_id, row.url, row.expires_at
FROM unnest(CAST(:media AS bigint[]), CAST(:auths AS bigint[])) AS wanted(media_id, auth_id)
JOIN {site}.media_urls row USING (media_id, auth_id)
"""

_INSERT = """
INSERT INTO {site}.media_urls (media_id, auth_id, url, expires_at, created_at, updated_at)
VALUES (:media_id, :auth_id, :url, :expires_at, :saved_at, :saved_at)
ON CONFLICT (media_id, auth_id) DO NOTHING
"""

_REPLACE = """
UPDATE {site}.media_urls SET url = :url, expires_at = :expires_at
WHERE media_id = :media_id AND auth_id = :auth_id
"""


@dataclass(frozen=True)
class Options:
    apply: bool = False
    batch_size: int = 2000
    pause: float = 0.2
    lock_timeout_ms: int = 2000
    receiver_rule: bool = False
    max_batches: int | None = None
    state_dir: Path = STATE_DIR
    after: int | None = None
    until: int | None = None


@dataclass
class Accounts:
    """The accounts that rules 2 and 3 choose from."""

    ours: set[int]
    only: dict[int, int]
    known_users: dict[int, bool] = field(default_factory=dict[int, bool])

    @classmethod
    def load(cls, connection: Connection, site: str) -> Accounts:
        ours = connection.execute(text(f"SELECT DISTINCT user_id FROM {site}.user_auths"))
        only = connection.execute(text(_ONLY_ACCOUNTS.format(site=site)))
        return cls({row[0] for row in ours}, {row[0]: row[1] for row in only})

    def learn_users(self, connection: Connection, site: str, ids: set[int]) -> None:
        unseen = ids - self.known_users.keys()
        if unseen:
            found = connection.execute(
                text(f"SELECT id FROM {site}.users WHERE id = ANY(:ids)"), {"ids": list(unseen)}
            )
            known = {row[0] for row in found}
            self.known_users.update((user, user in known) for user in unseen)

    def resolve(self, row: Any, receiver_rule: bool) -> tuple[str, int | None]:
        """The rule that names the link's account, or why none does."""
        if row.u:
            return ("u", row.u) if self.known_users[row.u] else ("skipped_unknown_u", None)
        if row.receiver in self.ours:
            return ("receiver", row.receiver) if receiver_rule else ("skipped_receiver", None)
        only = self.only.get(row.user_id)
        return ("only_account", only) if only is not None else ("skipped_no_account", None)


@dataclass
class Batch:
    last_id: int | None = None
    counts: Counter[str] = field(default_factory=Counter[str])
    guesses: dict[str, list[tuple[int, int]]] = field(
        default_factory=dict[str, list[tuple[int, int]]]
    )
    replaced: list[tuple[int, int, str]] = field(default_factory=list[tuple[int, int, str]])


def _later(new: datetime | None, old: datetime) -> bool:
    """Whether a link that expires at ``new`` replaces one that expires at ``old``."""
    return new is not None and old < datetime.now(UTC) and new > old


def run_batch(
    connection: Connection, site: str, accounts: Accounts, after: int | None, options: Options
) -> Batch:
    """Read one page of media and, with ``apply``, write its links."""
    batch = Batch()
    page = connection.execute(
        text(_PAGE.format(site=site)),
        {"after": after, "until": options.until, "size": options.batch_size},
    ).fetchall()
    if not page:
        return batch
    batch.last_id = page[-1].id
    batch.counts["links"] = len(page)
    accounts.learn_users(connection, site, {row.u for row in page if row.u})

    chosen: dict[int, tuple[str, int]] = {}
    for row in page:
        if row.saved:
            batch.counts["skipped_already_saved"] += 1
            continue
        rule, auth_id = accounts.resolve(row, options.receiver_rule)
        batch.counts[rule] += 1
        if auth_id is None:
            continue
        chosen[row.id] = rule, auth_id
        batch.counts["link_bytes"] += row.bytes
        if row.u == 0:
            batch.counts[f"u0_{rule}"] += 1
    if not chosen:
        return batch

    existing = {
        row.media_id: row
        for row in connection.execute(
            text(_EXISTING.format(site=site)),
            {"media": list(chosen), "auths": [auth_id for _, auth_id in chosen.values()]},
        )
    }
    # A dry run needs the links only where there is one to compare with.
    wanted = list(chosen) if options.apply else list(existing)
    batch.counts["inserted"] = len(chosen) - len(existing)
    inserts: list[dict[str, Any]] = []
    updates: list[dict[str, Any]] = []
    links = connection.execute(text(_LINKS.format(site=site)), {"ids": wanted}) if wanted else ()
    for media_id, url, dash_policy in links:
        rule, auth_id = chosen[media_id]
        # A manifest's own link isn't signed: its expiry is in the saved policy.
        expires_at = link_expiry(url) or policy_expiry(dash_policy)
        values = {
            "media_id": media_id, "auth_id": auth_id, "url": url,
            "expires_at": expires_at, "saved_at": BACKFILLED_AT,
        }
        old = existing.get(media_id)
        if old is None:
            inserts.append(values)
            if rule != "u":
                batch.guesses.setdefault(rule, []).append((media_id, auth_id))
            continue
        old_expiry = old.expires_at or link_expiry(old.url)
        if old_expiry is not None and _later(expires_at, old_expiry):
            updates.append(values)
            batch.replaced.append((media_id, auth_id, old_expiry.astimezone(UTC).isoformat()))
        else:
            batch.counts["kept_existing"] += 1
    batch.counts["replaced_expired"] = len(updates)
    if options.apply:
        if inserts:
            connection.execute(text(_INSERT.format(site=site)), inserts)
        if updates:
            connection.execute(text(_REPLACE.format(site=site)), updates)
    return batch


def _begin(connection: Connection, options: Options) -> None:
    mode = "READ WRITE" if options.apply else "READ ONLY"
    # One snapshot per batch: a link can't change between choosing its account and
    # copying it. A concurrent writer's row makes the batch fail and run again.
    connection.execute(text(f"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, {mode}"))
    connection.execute(text(f"SET LOCAL lock_timeout = {options.lock_timeout_ms}"))
    connection.execute(text("SET LOCAL statement_timeout = '120s'"))


def _append(path: Path, rows: Sequence[tuple[object, ...]]) -> None:
    if rows:
        with path.open("a") as file:
            file.writelines(",".join(map(str, row)) + "\n" for row in rows)


def _attempt(
    engine: Engine, site: str, accounts: Accounts, after: int | None, options: Options
) -> Batch:
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with engine.begin() as connection:
                _begin(connection, options)
                batch = run_batch(connection, site, accounts, after, options)
                if options.apply:
                    # Before the commit, so that no committed guess is missing. After a
                    # crash the file may list rows twice or ones that weren't saved.
                    for rule, rows in batch.guesses.items():
                        name = f"{site}-{rule.replace('_', '-')}.csv"
                        _append(options.state_dir / name, rows)
                    _append(options.state_dir / f"{site}-replaced.csv", batch.replaced)
            return batch
        except DBAPIError as error:
            if getattr(error.orig, "sqlstate", None) not in RETRYABLE or attempt == MAX_ATTEMPTS:
                raise
            time.sleep(min(30.0, 0.5 * 2**attempt))
    raise AssertionError("unreachable")


def _report(site: str, last_id: int | None, counts: Counter[str], **extra: Any) -> None:
    print(json.dumps({"site": site, "last_id": last_id, **extra, **counts}), flush=True)


def backfill_site(engine: Engine, site: str, options: Options) -> Counter[str]:
    if site not in SITES:
        raise ValueError(f"Unknown site: {site}")
    state_path = options.state_dir / f"{site}.json"
    after = options.after
    counts = Counter[str]()
    if options.apply:
        options.state_dir.mkdir(parents=True, exist_ok=True)
        if state_path.exists():
            state = json.loads(state_path.read_text())
            after, counts = state["last_id"], Counter[str](state["counts"])
    with engine.begin() as connection:
        _begin(connection, options)
        accounts = Accounts.load(connection, site)
    started = reported = time.monotonic()
    batches, finished = 0, False
    while options.max_batches is None or batches < options.max_batches:
        batches += 1
        batch = _attempt(engine, site, accounts, after, options)
        if batch.last_id is None:
            finished = True
            break
        after = batch.last_id
        counts.update(batch.counts)
        if options.apply:
            temporary = state_path.with_suffix(".tmp")
            temporary.write_text(json.dumps({"last_id": after, "counts": counts}))
            temporary.replace(state_path)
        if time.monotonic() - reported >= 10:
            reported = time.monotonic()
            _report(site, after, counts, seconds=round(reported - started))
        time.sleep(options.pause)
    seconds = round(time.monotonic() - started)
    _report(site, after, counts, finished=finished, applied=options.apply, seconds=seconds)
    return counts


def main(arguments: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--apply", action="store_true", help="Write; without it nothing changes")
    parser.add_argument("--sites", nargs="+", choices=SITES, default=SITES)
    parser.add_argument(
        "--receiver-rule", action="store_true",
        help="Also copy links whose account is only known from the message's receiver",
    )
    parser.add_argument("--batch-size", type=int, default=Options.batch_size)
    parser.add_argument("--pause", type=float, default=Options.pause, help="Seconds between batches")
    parser.add_argument("--max-batches", type=int, help="Stop each site after this many batches")
    parser.add_argument("--state-dir", type=Path, default=STATE_DIR)
    parser.add_argument("--after", type=int, help="Dry run only: start after this media id")
    parser.add_argument("--until", type=int, help="Dry run only: stop at this media id")
    args = parser.parse_args(arguments)
    if args.batch_size < 1 or args.pause < 0:
        parser.error("--batch-size must be positive and --pause can't be negative")
    if args.apply and (args.after is not None or args.until is not None):
        parser.error("--after and --until are for dry runs; --apply keeps its own position")
    url = archive_database_url()
    if not url:
        parser.error("ULTIMA_ARCHIVE_DATABASE_URL is not configured")
    url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    # Without parameters in errors: they hold links.
    engine = create_engine(url, poolclass=NullPool, hide_parameters=True)
    options = Options(
        apply=args.apply, batch_size=args.batch_size, pause=args.pause,
        state_dir=args.state_dir, after=args.after, until=args.until,
        receiver_rule=args.receiver_rule, max_batches=args.max_batches,
    )
    try:
        for site in args.sites:
            backfill_site(engine, site, options)
    except KeyboardInterrupt:
        print(json.dumps({"stopped": True}), flush=True)
        return 130
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
