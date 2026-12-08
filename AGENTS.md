# Notes for coding agents

UltimaScraper is built from several repositories. This one holds the app that
runs everything (`main.py`), the WebUI server (`src/UltimaScraperWeb/ultima_webui_server`),
the WebUI (`src/UltimaScraperWeb/webui`, React and TypeScript), the docs site
(`docs/`) and the release tooling. Setup, the check commands and pull request
rules are in [CONTRIBUTING.md](CONTRIBUTING.md); this file adds what an agent
needs on top of it.

## Architecture rules

- Python 3.14 with `uv`. FastAPI is the control plane, PostgreSQL the runtime
  database, Redis owns queues and live events. SQLite is only a read-only
  legacy source to migrate from.
- `RUN_MODE=api` stays API-only and `RUN_MODE=worker` worker-only; only the
  source `webui` mode starts the WebUI and a local worker pool.
- The backend knows nothing of the WebUI: it never installs, imports or
  configures it. The WebUI talks to the backend's generic APIs.
- Reusable runtime code goes in packaged modules, not repository-root scripts.
- Extend the existing implementation; don't add aliases, fallbacks, parallel
  schemas or compatibility shims next to it.
- Never log or show credentials, admin tokens or signed media URLs. Failure
  messages redact URLs because signed links carry credentials.

## The sibling repositories

They are cloned next to this one, in the layout `scripts/release/components.py`
expects:

```
../UltimaScraperCore  ../UltimaScraperAPI  ../UltimaBackends/UltimaScraperBackend
../UltimaDatabases/UltimaScraperDB  ../UltimaDatabases/UltimaScraperDBArchive
```

- **The backend's tests live here**, in `tests/`, not in the backend repository.
- **`uv sync` replaces editable sibling checkouts** with the PyPI versions in
  `uv.lock`. In a venv that has them installed editable, run tests with
  `uv run --no-sync pytest` or `.venv/bin/python -m pytest`. Afterwards,
  check `python -c "import ultima_scraper_backend; print(ultima_scraper_backend.__file__)"`.
- To test sibling changes that aren't installed, put their checkouts first on
  `PYTHONPATH`. `tests/test_worker_memory_imports.py` and
  `tests/test_worker_framework_import.py` start isolated (`-I`) subprocesses
  that see only this repository's `.venv`, so they fail when run from a git
  worktree. Those failures are expected there.
- The full suite runs serially; `pytest-xdist` isn't installed.

## Several agents in one checkout

More than one agent may edit this checkout at the same time.

- Commit only your own files: `git commit -- <paths>`. Never commit, stash,
  revert or check out changes you didn't make.
- For a release or anything that must not pick up others' edits, work in a
  detached worktree from `origin/main`.
- Stop processes by PID. `pkill -f <pattern>` can match your own shell.

## Running the app

- `main.py` starts the runtime. The WebUI is on port 21120 and the backend
  control plane on 21121.
- Don't start, stop or restart someone's running runtime without asking. The
  backend applies pending database migrations when it starts.
- Requests to real sites with real accounts need the owner's OK first: sites
  suspend accounts that look automated. Tests never reach live services
  unless they are marked as external acceptance tests.

## Docs

- User docs are the site built from `docs/` (`zensical.toml`), published to
  GitHub Pages from `main`. Update the page that covers a change. Don't add
  standalone Markdown guides elsewhere.
- `npm run screenshots` (in the WebUI) recaptures the docs and README images
  from demo data. Screenshots never show real accounts, performers or tokens.

## Releases

Tags, releases and PyPI uploads need the maintainer's approval.

- A tag `vX.Y.Z` that matches `pyproject.toml` runs `release.yml`, which
  pushes the images to ghcr.io, and `webui-package.yml`, which publishes
  `ultima-scraper-webui-server` to PyPI. A release version is never
  overwritten, so wait until the same commit's `edge` image build on `main`
  passes before tagging.
- The images build the siblings from the commits pinned in
  `release/components.lock.json`, but take third-party packages from
  `docker/requirements.lock`, which is exported from `uv.lock` with the
  command in its header. So a sibling that gains a dependency fails the
  image's `pip check` until it is released to PyPI and this repository is
  relocked and re-exported.
- Release order: DB archive and API, then the backend (raising its minimums),
  then this repository (raising its backend minimum, `uv lock`, re-export,
  and pin the release commits). The siblings take each other from git in
  `[tool.uv.sources]`, and plain `uv lock` keeps the old commits: use
  `uv lock -P <package>`.
- Keep `CHANGELOG.md` current. Version numbers 8.x and 9.x are skipped on
  purpose: 10.0.0 was the first release of this platform.
