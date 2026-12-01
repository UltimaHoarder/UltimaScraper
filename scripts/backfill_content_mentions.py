#!/usr/bin/env python3
"""Backfill archive content_mentions; see ultima_scraper_backend.database.content_mentions_backfill.

Usage:
    PYTHONPATH=. uv run python scripts/backfill_content_mentions.py --sites onlyfans
    PYTHONPATH=. uv run python scripts/backfill_content_mentions.py --sites onlyfans --apply
"""

from ultima_scraper_backend.database.content_mentions_backfill import main

if __name__ == "__main__":
    raise SystemExit(main())
