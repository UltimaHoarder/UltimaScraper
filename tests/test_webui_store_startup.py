"""A new WebUI starts while the previous one is still stopping."""

from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path

from ultima_webui_server.__main__ import server_options
from ultima_webui_server.config import Settings
from ultima_webui_server.store import Store


def test_store_waits_for_a_stopping_webui_to_release_the_database(tmp_path: Path) -> None:
    path = tmp_path / "webui.db"
    Store(path).close()
    # The previous WebUI holds the write lock for longer than SQLite's default 5 seconds.
    holder = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
    holder.execute("BEGIN IMMEDIATE")
    release = threading.Timer(6.0, holder.execute, args=("COMMIT",))
    release.start()
    started = time.monotonic()
    try:
        store = Store(path)
    finally:
        release.join()
        holder.close()
    assert time.monotonic() - started >= 5.5
    store.set_setting("k", "v")
    assert store.get_setting("k") == "v"
    store.close()


def test_a_stopped_webui_does_not_wait_on_open_streams(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("USR_WEBUI_DATA_DIR", str(tmp_path))
    options = server_options(Settings.from_env())
    assert options["timeout_graceful_shutdown"] == 5
