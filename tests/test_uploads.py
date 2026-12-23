"""Uploads to Mega/Gofile: planning, layout, hosts, temp mail, encoders, runner."""

from __future__ import annotations

import asyncio
import json
import os
import stat
import time
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from ultima_scraper_backend.uploads import encoding, estimate, layout, media_caps, planner, runner, tempmail
from ultima_scraper_backend.uploads.estimate import MediaRow, UploadFilters
from ultima_scraper_backend.uploads.planner import PlanFile, Space, pack
from ultima_scraper_backend.uploads.providers import AccountCredentials, PartSession, Quota
from ultima_scraper_backend.uploads.providers import mega as mega_module
from ultima_scraper_backend.uploads.providers.gofile import GofileProvider

GB = 1024**3
RESERVE = planner.account_store.RESERVE_BYTES


def file(media_id: int, size: int, **kw: Any) -> PlanFile:
    return PlanFile(
        media_id=media_id,
        content_type=kw.get("content_type", "Posts"),
        content_value=kw.get("content_value", "Free"),
        media_type=kw.get("media_type", "images"),
        local_path=f"/data/{media_id}.jpg",
        source_bytes=size,
        upload_bytes=size,
        encode=False,
    )


# ------------------------------------------------------------------ packing


def test_pack_fills_accounts_in_order_and_spans_parts() -> None:
    files = [file(i, 4 * GB) for i in range(5)]
    result = pack(files, [Space(1, 10 * GB), Space(2, 10 * GB)], auto_quota=None, allow_auto=False)
    assert [len(p.files) for p in result.parts] == [2, 2]
    assert [p.account_id for p in result.parts] == [1, 2]
    assert [f.media_id for f in result.unplaceable] == [4]
    assert result.shortfall_bytes == 4 * GB


def test_pack_exact_fit_and_first_fit_gap_filling() -> None:
    files = [file(1, 6 * GB), file(2, 6 * GB), file(3, 4 * GB), file(4, 4 * GB)]
    result = pack(files, [Space(1, 10 * GB), Space(2, 10 * GB)], auto_quota=None, allow_auto=False)
    # Part 1 takes 6+4, part 2 takes 6+4: later small files fill earlier gaps.
    assert [[f.media_id for f in p.files] for p in result.parts] == [[1, 3], [2, 4]]
    assert all(p.planned_bytes == 10 * GB for p in result.parts)
    assert result.unplaceable == []


def test_pack_marks_files_larger_than_any_account() -> None:
    result = pack([file(1, 30 * GB), file(2, GB)], [Space(1, 20 * GB)], auto_quota=20 * GB, allow_auto=True)
    assert [f.media_id for f in result.unplaceable] == [1]
    assert [f.media_id for p in result.parts for f in p.files] == [2]
    assert result.auto_accounts == 0


def test_pack_plans_auto_accounts_with_reserve() -> None:
    files = [file(i, 5 * GB) for i in range(7)]
    result = pack(files, [Space(1, 10 * GB)], auto_quota=20 * GB, allow_auto=True)
    # Account 1 holds two; each new 20 GB account (minus reserve) holds three.
    assert [len(p.files) for p in result.parts] == [2, 3, 2]
    assert [p.account_id for p in result.parts] == [1, None, None]
    assert result.auto_accounts == 2
    assert result.parts[1].capacity == 20 * GB - RESERVE


def test_pack_unlimited_account_takes_everything() -> None:
    result = pack([file(i, 50 * GB) for i in range(3)], [Space(9, None)], auto_quota=None, allow_auto=False)
    assert len(result.parts) == 1 and len(result.parts[0].files) == 3


def test_pack_skips_accounts_too_small_and_renumbers() -> None:
    result = pack([file(1, 5 * GB)], [Space(1, GB), Space(2, 10 * GB)], auto_quota=None, allow_auto=False)
    assert [(p.number, p.account_id) for p in result.parts] == [(1, 2)]


# ----------------------------------------------------------------- estimate


def test_classification_prefers_paid_then_content_priority() -> None:
    free_post = estimate._classify(None, 1, 0.0, False, None, None, None, None)
    paid_message = estimate._classify(None, None, None, None, 2, 9.99, None, None)
    archived = estimate._classify(None, 3, 0, True, None, None, None, None)
    story = estimate._classify(4, None, None, None, None, None, None, None)
    other = estimate._classify(None, None, None, None, None, None, None, None)
    assert free_post == ("Posts", "Free", 1)
    assert paid_message == ("Messages", "Paid", 2)
    assert archived[0] == "ArchivedPosts" and story == ("Stories", "Free", 4) and other[0] == "Other"
    assert estimate._better(paid_message, free_post)
    assert estimate._better(free_post, story)
    assert not estimate._better(story, free_post)


class FakeSession:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self.rows = rows

    def execute(self, _query: Any) -> Any:
        return SimpleNamespace(all=lambda: self.rows)


def test_load_media_counts_each_media_once() -> None:
    when = datetime(2024, 1, 1, tzinfo=UTC)
    rows = [
        # media 10 is in a free post and a paid message: paid message wins.
        (10, "video", 100, when, None, 1, 0.0, False, None, None, None, None),
        (10, "video", 100, when, None, None, None, None, 7, 5.0, None, None),
        (11, "image", 0, when, 3, None, None, None, None, None, None, None),
        (12, "audio", 50, when, None, None, None, None, None, None, 4, 0.0),
    ]
    media = estimate.load_media(FakeSession(rows), user_id=1)
    by_id = {m.media_id: m for m in media}
    assert len(media) == 3
    assert (by_id[10].content_type, by_id[10].content_value, by_id[10].media_type) == ("Messages", "Paid", "videos")
    assert by_id[11].content_type == "Stories" and by_id[11].size == 0
    assert by_id[12].content_type == "MassMessages"
    summary = estimate.summarize(media, UploadFilters(content_values=["Free"]))
    assert summary["total"] == {"count": 3, "bytes": 150, "unknown_count": 1}
    assert summary["selected"] == {"count": 2, "bytes": 50, "unknown_count": 1}
    assert {g["content_type"] for g in summary["breakdown"]} == {"Messages", "Stories", "MassMessages"}


def test_filters_select_by_type_value_and_media() -> None:
    row = MediaRow(1, "Messages", "Paid", "videos", 10, None)
    assert UploadFilters().selects(row)
    assert UploadFilters(content_types=["Messages"], content_values=["Paid"], media_types=["videos"]).selects(row)
    assert not UploadFilters(content_types=["Posts", "Stories"]).selects(row)
    assert not UploadFilters(content_values=["Free"]).selects(row)


# ------------------------------------------------------------------- layout


def test_directory_format_renders_like_downloads() -> None:
    kw = dict(site="onlyfans", user_id=5, username="jane", content_type="ArchivedPosts", content_value="Paid", media_type="videos", part=3)
    assert layout.render_directory(layout.DEFAULT_DIRECTORY_FORMAT, **kw) == "OnlyFans/J/jane/Archived/Posts/Paid/Videos"
    assert layout.render_directory("{user_username} - Part {part}/{content_type}", **kw) == "jane - Part 3/Archived/Posts"
    assert layout.share_root(layout.DEFAULT_DIRECTORY_FORMAT, **kw) == "OnlyFans/J/jane"
    # Content types keep their casing, as download folders do.
    mass = {**kw, "content_type": "MassMessages", "content_value": "Free", "media_type": "audios"}
    assert layout.render_directory(layout.DEFAULT_DIRECTORY_FORMAT, **mass) == "OnlyFans/J/jane/MassMessages/Free/Audios"
    assert layout.render_directory("{site_name}/{model_username}/{api_type}/{value}", **mass) == "OnlyFans/jane/MassMessages/Free"
    assert layout.validate_format("{site_name}/{model_username}/{api_type}/{value}") == []


def test_directory_format_validation() -> None:
    assert layout.validate_format(layout.DEFAULT_DIRECTORY_FORMAT + "/{part}") == []
    assert "Unknown tokens" in layout.validate_format("{site_name}/{nope}")[0]
    assert "differ per file" in layout.validate_format("{site_name}/{media_filename}")[0]
    assert layout.validate_format("../{site_name}")


# ---------------------------------------------------------------- fake HTTP


class FakeResponse:
    def __init__(self, status: int, payload: Any) -> None:
        self.status = status
        self.payload = payload
        self.url = SimpleNamespace(host="fake.test")

    async def json(self, content_type: Any = None) -> Any:
        return self.payload

    async def text(self) -> str:
        return json.dumps(self.payload)

    async def __aenter__(self) -> FakeResponse:
        return self

    async def __aexit__(self, *exc: Any) -> None:
        return None


class FakeHttp:
    def __init__(self, routes: dict[tuple[str, str], Any]) -> None:
        self.routes = routes
        self.calls: list[tuple[str, str, Any]] = []

    def request(self, method: str, url: str, **kw: Any) -> FakeResponse:
        self.calls.append((method, url, kw.get("json") if kw.get("json") is not None else kw.get("data")))
        handler = self.routes[(method, url.split("?")[0])]
        result = handler(kw) if callable(handler) else handler
        status, payload = result if isinstance(result, tuple) else (200, result)
        return FakeResponse(status, payload)

    def get(self, url: str, **kw: Any) -> FakeResponse:
        return self.request("GET", url, **kw)

    def post(self, url: str, **kw: Any) -> FakeResponse:
        return self.request("POST", url, **kw)


# ---------------------------------------------------------------- temp mail


async def test_mailtm_creates_inbox_and_reads_messages() -> None:
    base = tempmail.MailTm.base
    http = FakeHttp(
        {
            ("GET", f"{base}/domains"): {"hydra:member": [{"domain": "mail.test", "isActive": True}]},
            ("POST", f"{base}/accounts"): {"id": "acc"},
            ("POST", f"{base}/token"): {"token": "tok"},
            ("GET", f"{base}/messages"): {"hydra:member": [{"id": "m1"}]},
            ("GET", f"{base}/messages/m1"): {
                "from": {"address": "welcome@mega.nz"},
                "subject": "Confirm",
                "text": "Click https://mega.nz/#confirmABC-123 now",
                "html": ["<a href='https://mega.nz/#confirmABC-123'>x</a>"],
            },
        }
    )
    provider = tempmail.MailTm()
    box = await provider.create(http)  # type: ignore[arg-type]
    assert box.address.endswith("@mail.test") and box.credentials["token"] == "tok"
    message = await tempmail.wait_for_message(provider, http, box, lambda m: "Confirm" in m.subject, timeout=1)  # type: ignore[arg-type]
    assert tempmail.find_link(message, mega_module.VERIFY_LINK) == "https://mega.nz/#confirmABC-123"


async def test_catchmail_reads_nested_body() -> None:
    provider = tempmail.Catchmail()
    http = FakeHttp(
        {
            ("GET", provider.list_url): {"messages": [{"id": "x1", "subject": "Hi"}]},
            ("GET", provider.message_url.format(id="x1")): {"from": "a@b", "subject": "Hi", "body": {"text": "plain", "html": "<p>h</p>"}},
        }
    )
    box = await provider.create(http)  # type: ignore[arg-type]
    assert box.address.endswith("@catchmail.io") and not provider.private
    [message] = await provider.messages(http, box)  # type: ignore[arg-type]
    assert (message.text, message.html) == ("plain", "<p>h</p>")


async def test_dropmail_needs_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("USR_DROPMAIL_TOKEN", raising=False)
    with pytest.raises(tempmail.TempMailError, match="af_ token"):
        await tempmail.DropMail().create(FakeHttp({}))  # type: ignore[arg-type]
    assert next(p for p in tempmail.describe_providers() if p["name"] == "dropmail")["available"] is False


async def test_wait_for_message_times_out() -> None:
    provider = tempmail.Catchmail()
    http = FakeHttp({("GET", provider.list_url): {"messages": []}})
    with pytest.raises(tempmail.TempMailError, match="No verification mail"):
        await tempmail.wait_for_message(provider, http, tempmail.Mailbox("catchmail", "a@catchmail.io"), lambda m: True, timeout=0, interval=0)  # type: ignore[arg-type]


# -------------------------------------------------------------------- Gofile


async def test_gofile_quota_folders_and_share_link() -> None:
    api = "https://api.gofile.io"
    created: list[str] = []

    def create_folder(kw: dict[str, Any]) -> dict[str, Any]:
        body = kw["json"]
        created.append(body["folderName"])
        return {"status": "ok", "data": {"id": f"id-{body['folderName']}", "code": f"c{body['folderName']}"}}

    http = FakeHttp(
        {
            ("GET", f"{api}/accounts/getid"): {"status": "ok", "data": {"id": "acct"}},
            ("GET", f"{api}/accounts/acct"): {
                "status": "ok",
                "data": {"rootFolder": "root", "statsCurrent": {"storage": 123}, "subscriptionLimitStorage": 0},
            },
            ("POST", f"{api}/contents/createFolder"): create_folder,
            ("PUT", f"{api}/contents/id-jane/update"): {"status": "ok", "data": {}},
        }
    )
    provider = GofileProvider()
    creds = AccountCredentials(token="t")
    assert await provider.quota(http, creds) == Quota(None, 123)  # type: ignore[arg-type]
    assert creds.remote_account_id == "acct"
    session = PartSession(credentials=creds)
    await provider.ensure_folder(http, session, "OnlyFans/J/jane")  # type: ignore[arg-type]
    await provider.ensure_folder(http, session, "OnlyFans/J/jane/Posts")  # type: ignore[arg-type]
    assert created == ["OnlyFans", "J", "jane", "Posts"]  # Known folders are not made twice.
    link = await provider.share_link(http, session, "OnlyFans/J/jane")  # type: ignore[arg-type]
    assert link == "https://gofile.io/d/cjane"
    # A resumed part reuses the persisted ids.
    again = PartSession(credentials=creds, state=json.loads(json.dumps(session.state)))
    await provider.ensure_folder(http, again, "OnlyFans/J/jane/Posts")  # type: ignore[arg-type]
    assert created == ["OnlyFans", "J", "jane", "Posts"]


async def test_gofile_full_account_is_reported() -> None:
    http = FakeHttp({("GET", "https://api.gofile.io/accounts/a"): {"status": "error-storageLimit"}})
    with pytest.raises(Exception, match="storageLimit") as caught:
        await GofileProvider().quota(http, AccountCredentials(token="t", remote_account_id="a"))  # type: ignore[arg-type]
    assert type(caught.value).__name__ == "AccountFull"


# ---------------------------------------------------------------------- Mega


def test_megatools_output_parsing() -> None:
    assert mega_module.parse_size("21474836480\n") == 20 * GB
    assert mega_module.parse_size("Total: 20.0 GiB") == 20 * GB
    assert mega_module.parse_verify_state("megatools reg --verify ZXhhbXBsZQ== @LINK@\n") == "ZXhhbXBsZQ=="
    with pytest.raises(mega_module.ProviderError):
        mega_module.parse_verify_state("error")
    assert mega_module._ini_value("a\\b") == "a\\\\b"
    with pytest.raises(mega_module.ProviderError):
        mega_module._ini_value("two\nlines")


@pytest.fixture
def fake_megatools(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A megatools stand-in that logs its argv and the config it was given."""
    log = tmp_path / "calls.jsonl"
    script = tmp_path / "megatools"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys, pathlib\n"
        "args = sys.argv[1:]\n"
        "config = ''\n"
        "if '--config' in args:\n"
        "    config = pathlib.Path(args[args.index('--config') + 1]).read_text()\n"
        f"open({str(log)!r}, 'a').write(json.dumps({{'args': args, 'config': config}}) + '\\n')\n"
        "if args[0] == 'df':\n"
        "    print(21474836480 if '--total' in args else 1073741824)\n"
        "elif args[0] == 'mkdir' and args[-1] == '/Root/exists':\n"
        "    print('ERROR: Folder already exists', file=sys.stderr); sys.exit(1)\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("USR_MEGATOOLS_BIN", str(script))
    return log


async def test_mega_runs_megatools_with_private_config(fake_megatools: Path, tmp_path: Path) -> None:
    provider = mega_module.MegaProvider()
    creds = AccountCredentials(email="me@mail.test", password="p@ss\\word")
    assert provider.available()
    assert await provider.quota(None, creds) == Quota(20 * GB, GB)  # type: ignore[arg-type]
    session = PartSession(credentials=creds)
    await provider.ensure_folder(None, session, "exists")  # type: ignore[arg-type]
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"x" * 10)
    seen: list[int] = []
    await provider.upload_file(None, session, media, "OnlyFans/J/jane", "clip.mp4", seen.append)  # type: ignore[arg-type]
    calls = [json.loads(line) for line in fake_megatools.read_text().splitlines()]
    put = calls[-1]
    assert put["args"][0] == "put" and put["args"][-3:] == ["--path", "/Root/OnlyFans/J/jane/clip.mp4", str(media)]
    assert "Password = p@ss\\\\word" in put["config"]
    assert all("p@ss" not in " ".join(c["args"]) for c in calls)  # Never on the command line.
    assert [c["args"][-1] for c in calls if c["args"][0] == "mkdir"] == [
        "/Root/exists", "/Root/OnlyFans", "/Root/OnlyFans/J", "/Root/OnlyFans/J/jane",
    ]
    assert seen == [10]
    assert not list(Path(os.environ.get("TMPDIR", "/tmp")).glob("usr-mega-*.ini"))


@pytest.fixture
def fake_megacmd(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A mega-exec stand-in that logs argv and its isolated HOME/socket env."""
    log = tmp_path / "megacmd.jsonl"
    script = tmp_path / "mega-exec"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, sys\n"
        "args = sys.argv[1:]\n"
        "entry = {\n"
        "    'args': args,\n"
        "    'home': os.environ.get('HOME'),\n"
        "    'xdg': os.environ.get('XDG_RUNTIME_DIR'),\n"
        "    'sock': os.environ.get('MEGACMD_SOCKET_NAME'),\n"
        "}\n"
        f"open({str(log)!r}, 'a').write(json.dumps(entry) + '\\n')\n"
        "sub = args[0] if args else ''\n"
        "if sub == 'df':\n"
        "    print('USED STORAGE:         1073741824  5.00% of 21474836480')\n"
        "elif sub == 'ls':\n"
        "    sys.exit(0 if args[-1].endswith('already.jpg') else 1)\n"
        "elif sub == 'mkdir' and args[-1] == '/exists':\n"
        "    print('Folder already exists', file=sys.stderr); sys.exit(54)\n"
        "elif sub == 'export' and '-a' in args and args[-1].endswith('old'):\n"
        "    print('Already exported', file=sys.stderr); sys.exit(1)\n"
        "elif sub == 'export' and args[-1].endswith('old'):\n"
        "    print(args[-1] + ' (folder, shared as exported permanent folder link: https://mega.nz/folder/OLD123#oldKey_-1)')\n"
        "elif sub == 'export':\n"
        "    print('Exported ' + args[-1] + ': https://mega.nz/folder/AbC123#k3y_-X')\n"
        "elif sub == 'put':\n"
        "    print('TRANSFERRING ||clip||(5/10 MB: 50.00 %)\\r', end='', flush=True)\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.delenv("USR_MEGATOOLS_BIN", raising=False)
    monkeypatch.setenv("USR_MEGACMD_BIN", str(script))
    return log


async def test_mega_runs_megacmd_with_isolated_sessions_and_cleanup(
    fake_megacmd: Path, tmp_path: Path
) -> None:
    provider = mega_module.MegaProvider()
    assert provider.available()
    assert mega_module.parse_put_progress("TRANSFERRING ||clip||(5/10 MB: 50.00 %)", 1000) == 500
    creds1 = AccountCredentials(email="one@mail.test", password="pw1")
    creds2 = AccountCredentials(email="two@mail.test", password="pw2")

    assert await provider.quota(None, creds1) == Quota(20 * GB, GB)  # type: ignore[arg-type]

    s1 = PartSession(credentials=creds1)
    s2 = PartSession(credentials=creds2)
    await provider.ensure_folder(None, s1, "exists")  # type: ignore[arg-type]
    media = tmp_path / "encoded.mp4"
    media.write_bytes(b"x" * 10)
    already = tmp_path / "already.jpg"
    already.write_bytes(b"y" * 5)
    seen: list[int] = []
    await provider.upload_file(None, s1, media, "OnlyFans/J/jane", "clip.mp4", seen.append)  # type: ignore[arg-type]
    await provider.upload_file(None, s1, already, "OnlyFans/J/jane", "already.jpg", seen.append)  # type: ignore[arg-type]
    await provider.ensure_folder(None, s2, "Part2")  # type: ignore[arg-type]

    s1_home = s1.local["megacmd"].home
    s2_home = s2.local["megacmd"].home
    assert s1_home != s2_home and s1.local["megacmd"].socket_name != s2.local["megacmd"].socket_name
    await provider.close_session(s1)
    await provider.close_session(s2)
    assert not s1_home.exists() and not s2_home.exists()

    calls = [json.loads(line) for line in fake_megacmd.read_text().splitlines()]
    subs = [c["args"][0] for c in calls]
    assert subs.count("login") == 3  # quota + s1 + s2 (reused across s1 uploads)
    assert subs.count("quit") == 3
    put_call = next(c for c in calls if c["args"][0] == "put")
    assert put_call["args"][1] == "-c"
    assert Path(put_call["args"][2]).name == "clip.mp4"
    assert put_call["args"][3] == "/OnlyFans/J/jane"
    assert seen == [5, 10, 5]


async def test_megacmd_create_account_uses_signup_and_confirm(
    fake_megacmd: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mailbox = tempmail.Mailbox(provider="mailtm", address="new@mail.test", credentials={"token": "tok"})
    monkeypatch.setattr(tempmail, "get_provider", lambda name: object())

    async def fake_wait(provider: Any, http: Any, box: Any, pred: Any) -> tempmail.MailMessage:
        return tempmail.MailMessage(
            id="1",
            sender="mega@mega.nz",
            subject="Confirm",
            text="Confirm: https://mega.nz/#confirmABC123",
            html="",
        )

    monkeypatch.setattr(tempmail, "wait_for_message", fake_wait)
    created = await mega_module.MegaProvider().create_account(None, mailbox)  # type: ignore[arg-type]
    assert created.credentials.email == "new@mail.test" and created.credentials.password
    calls = [json.loads(line) for line in fake_megacmd.read_text().splitlines()]
    assert [c["args"][0] for c in calls] == ["signup", "confirm", "quit"]
    assert calls[0]["args"][1:3] == ["new@mail.test", created.credentials.password]
    assert calls[1]["args"] == ["confirm", "https://mega.nz/#confirmABC123", "new@mail.test", created.credentials.password]


# ------------------------------------------------------------- media caps


ENCODERS = """\
 V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)
 V....D av1_nvenc            NVIDIA NVENC av1 encoder (codec av1)
 V..... hevc_qsv             HEVC (Intel Quick Sync Video acceleration) (codec hevc)
 V..... hevc_v4l2m2m         V4L2 mem2mem HEVC encoder wrapper (codec hevc)
 V....D libx264rgb           libx264 H.264 RGB (codec h264)
 V....D h264_vulkan          H.264/AVC (Vulkan) (codec h264)
 V....D mjpeg                MJPEG (Motion JPEG) (codec mjpeg)
 A....D aac                  AAC (Advanced Audio Coding) (codec aac)
"""


def test_encoder_list_parsing() -> None:
    parsed = media_caps.parse_encoder_list(ENCODERS)
    assert [(e.name, e.codec, e.family) for e in parsed] == [
        ("libsvtav1", "av1", "software"),
        ("av1_nvenc", "av1", "nvenc"),
        ("hevc_qsv", "hevc", "qsv"),
    ]


def test_nvidia_smi_parsing() -> None:
    [gpu] = media_caps.parse_nvidia_smi("0, NVIDIA GeForce RTX 3080, 22, 7, 3323, 10240, 50.66, 2\n")
    assert (gpu.name, gpu.utilization_percent, gpu.encoder_percent, gpu.encode_sessions) == ("NVIDIA GeForce RTX 3080", 22.0, 7.0, 2)
    assert gpu.memory_total_bytes == 10240 * 1024**2
    [na] = media_caps.parse_nvidia_smi("1, Tesla, [N/A], [N/A], 1, 2, 30, [N/A]")
    assert na.utilization_percent is None and na.encode_sessions is None


def test_drm_sysfs_collection(tmp_path: Path) -> None:
    amd = tmp_path / "card0" / "device"
    amd.mkdir(parents=True)
    (amd / "vendor").write_text("0x1002\n")
    (amd / "gpu_busy_percent").write_text("40\n")
    (amd / "mem_info_vram_used").write_text("1024\n")
    (amd / "mem_info_vram_total").write_text("8192\n")
    intel = tmp_path / "card1" / "device"
    intel.mkdir(parents=True)
    (intel / "vendor").write_text("0x8086\n")
    (tmp_path / "card1-DP-1").mkdir()
    nvidia = tmp_path / "card2" / "device"
    nvidia.mkdir(parents=True)
    (nvidia / "vendor").write_text("0x10de\n")
    gpus = media_caps.collect_drm(tmp_path, offset=1)
    assert [(g.index, g.vendor, g.utilization_percent, g.memory_total_bytes) for g in gpus] == [
        (1, "amd", 40.0, 8192),
        (2, "intel", None, None),
    ]
    assert media_caps.collect_drm(tmp_path / "missing") == []


def test_gpu_encoders_offered_only_with_room(monkeypatch: pytest.MonkeyPatch) -> None:
    encoders = [
        media_caps.EncoderInfo("libx265", "hevc", False, "software"),
        media_caps.EncoderInfo("hevc_nvenc", "hevc", True, "nvenc"),
        media_caps.EncoderInfo("hevc_qsv", "hevc", True, "qsv"),
    ]
    idle = media_caps.GpuStats(0, "nvidia", "A", encoder_percent=5, encode_sessions=0)
    busy = media_caps.GpuStats(1, "nvidia", "B", encoder_percent=99, encode_sessions=1)
    crowded = media_caps.GpuStats(2, "nvidia", "C", encoder_percent=10, encode_sessions=media_caps.MAX_ENCODE_SESSIONS)
    assert media_caps.encode_capabilities(encoders, [busy, crowded]) == ["encoder:libx265", "encoder:hevc_qsv"]
    assert "encoder:hevc_nvenc" in media_caps.encode_capabilities(encoders, [busy, idle])
    assert media_caps.pick_gpu("nvenc", [busy, idle, crowded]) is idle


async def test_worker_capabilities_publish_and_pin(monkeypatch: pytest.MonkeyPatch) -> None:
    snapshot = media_caps.MediaCapabilities(
        backend_id="b1",
        encoders=[media_caps.EncoderInfo("libsvtav1", "av1", False, "software")],
        megatools=False,
        ffmpeg=True,
    )
    monkeypatch.setattr(media_caps, "capabilities_snapshot", lambda backend_id: snapshot)
    monkeypatch.setattr(media_caps, "_last_publish", {})
    stored: dict[str, str] = {}

    class Redis:
        async def set(self, key: str, value: str, ex: int | None = None) -> None:
            stored[key] = value

        async def keys(self, pattern: str) -> list[str]:
            return list(stored)

        async def get(self, key: str) -> str | None:
            return stored.get(key)

    caps = await media_caps.worker_capabilities("b1", Redis())
    assert caps == ["upload:gofile", "backend:b1", "encoder:libsvtav1"]
    [published] = await media_caps.read_cluster(Redis())
    assert published["backend_id"] == "b1" and published["encoders"][0]["name"] == "libsvtav1"


# ------------------------------------------------------------------ encoding


def test_encoder_commands_per_family() -> None:
    src, out = Path("/in.mp4"), Path("/out.mp4")
    nvenc = encoding.build_command(encoding.EncodeOptions(enabled=True, encoder="hevc_nvenc", quality=28), src, out, gpu_index=1)
    assert ["-cq", "28"] == nvenc[nvenc.index("-cq") : nvenc.index("-cq") + 2] and "-gpu" in nvenc
    svt = encoding.build_command(encoding.EncodeOptions(enabled=True, encoder="libsvtav1", preset="6"), src, out)
    assert svt[svt.index("-preset") + 1] == "6" and "yuv420p10le" in svt
    vaapi = encoding.build_command(encoding.EncodeOptions(enabled=True, encoder="hevc_vaapi"), src, out, render_node="/dev/dri/renderD129")
    assert vaapi[:6] == ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-vaapi_device", "/dev/dri/renderD129"]
    aac = encoding.build_command(encoding.EncodeOptions(enabled=True, encoder="libx265", audio="aac"), src, out)
    assert "-b:a" in aac and aac[-1] == "/out.mp4"
    assert encoding.progress_seconds("out_time=00:01:02.500000") == 62.5
    assert encoding.progress_seconds("out_time_us=1500000") == 1.5
    assert encoding.progress_seconds("frame=10") is None


# -------------------------------------------------------------------- runner


class MemoryStore:
    """The store and account functions the runner calls, in memory."""

    def __init__(self, files: list[dict[str, Any]], *, account_id: int | None = 1) -> None:
        self.part = {"id": 1, "part_number": 1, "account_id": account_id, "backend_id": None, "status": "pending", "remote_state": {}, "uploaded_bytes": 0}
        self.upload = {"id": 7, "job_id": "j", "provider": "fake", "site": "onlyfans", "user_id": 5, "username": "jane", "directory_format": layout.DEFAULT_DIRECTORY_FORMAT, "encode": None, "options": {}}
        self.files = {f["id"]: f for f in files}
        self.spills: list[list[int]] = []
        self.used = 0

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        s = runner.store
        monkeypatch.setattr(s, "load_part", lambda part_id: {"part": dict(self.part), "upload": dict(self.upload)})
        monkeypatch.setattr(s, "pending_files", lambda part_id: [dict(f) for f in self.files.values() if f["status"] in {"pending", "running", "failed"}])
        monkeypatch.setattr(s, "update_part", lambda part_id, **v: self.part.update(v))

        def update_if_current(part_id: int, token: str, **values: Any) -> bool:
            if (self.part.get("remote_state") or {}).get(s.RUNNER_KEY) != token:
                return False
            self.part.update(values)
            return True

        monkeypatch.setattr(s, "update_part_if_current", update_if_current)
        monkeypatch.setattr(s, "add_part_bytes", lambda part_id, d: self.part.update(uploaded_bytes=self.part["uploaded_bytes"] + d))
        monkeypatch.setattr(s, "update_file", lambda file_id, **v: self.files[file_id].update(v))
        monkeypatch.setattr(s, "finish_upload_if_done", lambda upload_id: None)

        def spill(part_id: int, ids: list[int], *, account_id: int | None) -> dict[str, Any]:
            self.spills.append(ids)
            for i in ids:
                self.files[i]["status"] = "spilled"
            return {"part_id": 2, "part_number": 2, "task": SimpleNamespace(job_id=None)}

        monkeypatch.setattr(s, "spill", spill)
        a = runner.accounts
        monkeypatch.setattr(a, "credentials", lambda account_id: ("fake", AccountCredentials(token="t")))
        monkeypatch.setattr(a, "record_quota", lambda *args, **kw: None)
        monkeypatch.setattr(a, "get_public", lambda account_id: {"cap_bytes": None})
        monkeypatch.setattr(a, "add_used", lambda account_id, d: setattr(self, "used", self.used + d))
        monkeypatch.setattr(a, "claim_unassigned", lambda provider, exclude, need: 2)


class FakeProvider:
    name = "fake"
    supports_folder_links = True

    def __init__(self, quota: Quota, fail: set[str] | None = None) -> None:
        self._quota = quota
        self.fail = fail or set()
        self.uploaded: list[str] = []

    async def quota(self, http: Any, creds: Any) -> Quota:
        return self._quota

    async def ensure_folder(self, http: Any, session: PartSession, path: str) -> None:
        session.state.setdefault("folders", []).append(path)

    async def upload_file(self, http: Any, session: Any, local: Path, remote_dir: str, name: str, on_progress: Any = None) -> None:
        if name in self.fail:
            raise runner.ProviderError("host refused")
        if on_progress:
            on_progress(local.stat().st_size)
        self.uploaded.append(f"{remote_dir}/{name}")

    async def share_link(self, http: Any, session: Any, path: str) -> str:
        return f"https://host.test/{path}"


def make_files(tmp_path: Path, sizes: list[int], done: set[int] = frozenset()) -> list[dict[str, Any]]:  # type: ignore[assignment]
    rows = []
    for index, size in enumerate(sizes, start=1):
        path = tmp_path / f"m{index}.jpg"
        path.write_bytes(b"x" * size)
        rows.append({
            "id": index, "media_id": 100 + index, "local_path": str(path),
            "remote_path": f"OnlyFans/J/jane/Posts/Free/Images/m{index}.jpg",
            "source_bytes": size, "upload_bytes": size, "encoded": False,
            "content_type": "Posts", "content_value": "Free", "media_type": "images",
            "status": "done" if index in done else "pending",
        })
    return rows


async def test_runner_resumes_skipping_done_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10, 20, 30], done={1}))
    memory.install(monkeypatch)
    host = FakeProvider(Quota(None, 0), fail={"m3.jpg"})
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    outcome = await runner.run_part(1, backend_id="b1")
    assert host.uploaded == ["OnlyFans/J/jane/Posts/Free/Images/m2.jpg"]
    assert [memory.files[i]["status"] for i in (1, 2, 3)] == ["done", "done", "failed"]
    assert outcome["status"] == "completed_with_errors" and outcome["failures"] == 1
    assert memory.part["status"] == "completed_with_errors"
    assert memory.part["uploaded_bytes"] == 20 and memory.used == 20
    assert memory.part["share_link"] == "https://host.test/OnlyFans/J/jane"
    assert memory.part["remote_root"] == "OnlyFans/J/jane" and memory.part["backend_id"] == "b1"


async def test_runner_spills_when_account_runs_out(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [40, 40, 40]))
    memory.install(monkeypatch)
    # 100 bytes free beyond the reserve: two files fit, the third spills.
    host = FakeProvider(Quota(RESERVE + 100, 0))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    outcome = await runner.run_part(1)
    assert len(host.uploaded) == 2
    assert memory.spills == [[3]]
    assert outcome["spilled"]["part_number"] == 2 and outcome["status"] == "completed"


async def test_runner_failure_leaves_part_retryable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]))
    memory.install(monkeypatch)

    class Down(FakeProvider):
        async def quota(self, http: Any, creds: Any) -> Quota:
            raise runner.ProviderError("login failed")

    monkeypatch.setattr(runner, "get_provider", lambda name: Down(Quota(None, 0)))
    with pytest.raises(runner.ProviderError):
        await runner.run_part(1)
    assert memory.part["status"] == "pending" and "login failed" in memory.part["error"]


# ------------------------------------------------------- Mega folder links


from ultima_scraper_backend.uploads.providers import mega_api  # noqa: E402


def _mpi(value: int) -> bytes:
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    return value.bit_length().to_bytes(2, "big") + raw


class FakeMega:
    """Mega's side of login, listing, sharing and linking, with real crypto."""

    def __init__(self, *, version: int = 2) -> None:
        from cryptography.hazmat.primitives.asymmetric import rsa

        self.email, self.password = "me@mail.test", "hunter2!"
        self.master = os.urandom(16)
        self.version = version
        self.salt = os.urandom(32)
        if version == 2:
            self.password_key, self.user_hash = mega_api.derive_v2(self.password, self.salt)
        else:
            self.password_key = mega_api.prepare_key_v1(self.password)
            self.user_hash = mega_api.user_hash_v1(self.email, self.password_key)
        rsa_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        numbers = rsa_key.private_numbers()
        privk = _mpi(numbers.p) + _mpi(numbers.q) + _mpi(numbers.d) + _mpi(numbers.iqmp)
        privk += b"\0" * (-len(privk) % 16)
        self.sid_raw = b"\x01" + os.urandom(42)
        session_int = int.from_bytes(self.sid_raw + os.urandom(200), "big")
        self.csid = mega_api.b64encode(_mpi(pow(session_int, numbers.public_numbers.e, numbers.public_numbers.n)))
        self.privk = mega_api.b64encode(mega_api.encrypt_key(privk, self.master))
        self.keys = {h: os.urandom(16) for h in ("ONLYFANS", "LETTERJ", "JANEFOLD", "OTHERFLD")}
        self.keys.update({h: os.urandom(32) for h in ("FILE0001", "FILE0002")})
        tree = [
            ("ROOTNODE", "", 2, None),
            ("ONLYFANS", "ROOTNODE", 1, "OnlyFans"),
            ("LETTERJ", "ONLYFANS", 1, "J"),
            ("JANEFOLD", "LETTERJ", 1, "jane"),
            ("FILE0001", "JANEFOLD", 0, "clip.mp4"),
            ("OTHERFLD", "ROOTNODE", 1, "Other"),
            ("FILE0002", "OTHERFLD", 0, "elsewhere.jpg"),
        ]
        self.nodes = [
            {"h": h, "p": p, "t": t}
            | ({} if name is None else {
                "k": f"USERHNDL:{mega_api.b64encode(mega_api.encrypt_key(self.keys[h], self.master))}",
                "a": mega_api.encrypt_attributes({"n": name}, self.keys[h]),
            })
            for h, p, t, name in tree
        ]
        self.ok: list[dict[str, str]] = []
        self.calls: list[tuple[dict[str, Any], dict[str, Any]]] = []

    def handle(self, kw: dict[str, Any]) -> Any:
        return [result for command in kw["json"] for result in self.one(command, kw)]

    def one(self, command: dict[str, Any], kw: dict[str, Any]) -> Any:
        self.calls.append((command, kw["params"]))
        action = command["a"]
        if action == "us0":
            return [{"v": self.version, "s": mega_api.b64encode(self.salt)}]
        if action == "us":
            if command["uh"] != self.user_hash:
                return [-9]
            return [{"k": mega_api.b64encode(mega_api.encrypt_key(self.master, self.password_key)), "privk": self.privk, "csid": self.csid, "u": "USERHNDL"}]
        assert kw["params"].get("sid") == mega_api.b64encode(self.sid_raw)
        if action == "f":
            return [{"f": self.nodes, "ok": self.ok}]
        if action == "s2":
            return [0]
        if action == "l":
            return ["PUBHANDL"]
        if action == "d":
            before = len(self.nodes)
            self.nodes = [n for n in self.nodes if n["h"] != command["n"]]
            return [0 if len(self.nodes) < before else -9]
        return [-2]

    def add_file(self, handle: str, parent: str, name: str) -> None:
        self.keys[handle] = os.urandom(32)
        self.nodes.append({
            "h": handle, "p": parent, "t": 0,
            "k": f"USERHNDL:{mega_api.b64encode(mega_api.encrypt_key(self.keys[handle], self.master))}",
            "a": mega_api.encrypt_attributes({"n": name}, self.keys[handle]),
        })


@pytest.fixture
def megatools_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """The raw-API link path, taken when MEGAcmd is not the CLI."""
    monkeypatch.delenv("USR_MEGACMD_BIN", raising=False)
    monkeypatch.setenv("USR_MEGATOOLS_BIN", "megatools")


@pytest.mark.usefixtures("megatools_only")
@pytest.mark.parametrize("version", [2, 1])
async def test_mega_folder_link_shares_every_key_under_the_folder(version: int) -> None:
    mega = FakeMega(version=version)
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    session = PartSession(credentials=AccountCredentials(email=mega.email, password=mega.password))
    link = await mega_module.MegaProvider().share_link(http, session, "OnlyFans/J/jane")  # type: ignore[arg-type]

    [share] = [command for command, _ in mega.calls if command["a"] == "s2"]
    share_key = mega_api.decrypt_key(mega_api.b64decode(share["ok"]), mega.master)
    assert link == f"https://mega.nz/folder/PUBHANDL#{mega_api.b64encode(share_key)}"
    assert share["n"] == "JANEFOLD" and share["s"] == [{"u": "EXP", "r": 0}]
    assert share["ha"] == mega_api.b64encode(mega_api.aes_ecb_encrypt(mega.master, b"JANEFOLDJANEFOLD"))
    shares, handles, triplets = share["cr"]
    assert shares == ["JANEFOLD"] and handles == ["JANEFOLD", "FILE0001"]  # Not the other folder.
    for share_index, node_index, encrypted in zip(triplets[::3], triplets[1::3], triplets[2::3], strict=True):
        assert share_index == 0
        assert mega_api.decrypt_key(mega_api.b64decode(encrypted), share_key) == mega.keys[handles[node_index]]


@pytest.mark.usefixtures("megatools_only")
async def test_mega_folder_link_reuses_an_existing_share_key() -> None:
    mega = FakeMega()
    existing = os.urandom(16)
    mega.ok = [{"h": "JANEFOLD", "k": mega_api.b64encode(mega_api.encrypt_key(existing, mega.master))}]
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    session = PartSession(credentials=AccountCredentials(email=mega.email, password=mega.password))
    link = await mega_module.MegaProvider().share_link(http, session, "OnlyFans/J/jane")  # type: ignore[arg-type]
    assert link.endswith("#" + mega_api.b64encode(existing))


@pytest.mark.usefixtures("megatools_only")
async def test_mega_folder_link_for_a_missing_folder_fails_clearly() -> None:
    mega = FakeMega()
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    session = PartSession(credentials=AccountCredentials(email=mega.email, password=mega.password))
    with pytest.raises(mega_api.MegaApiError, match="not found"):
        await mega_module.MegaProvider().share_link(http, session, "OnlyFans/J/nobody")  # type: ignore[arg-type]


async def test_runner_records_a_failed_share_link(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]))
    memory.install(monkeypatch)
    monkeypatch.setattr(runner, "LINK_RETRY_SECONDS", 0)

    class NoLink(FakeProvider):
        async def share_link(self, http: Any, session: Any, path: str) -> str:
            raise runner.ProviderError("Mega sharing: rate limited (-4)")

    monkeypatch.setattr(runner, "get_provider", lambda name: NoLink(Quota(None, 0)))
    outcome = await runner.run_part(1)
    assert outcome["status"] == "completed_with_errors"
    assert memory.part["share_link"] is None
    assert memory.part["error"] == "No share link: Mega sharing: rate limited (-4)"


async def test_megacmd_folder_link_comes_from_export(fake_megacmd: Path) -> None:
    provider = mega_module.MegaProvider()
    session = PartSession(credentials=AccountCredentials(email="one@mail.test", password="pw1"))
    try:
        link = await provider.share_link(None, session, "OnlyFans/J/jane")  # type: ignore[arg-type]
        again = await provider.share_link(None, session, "OnlyFans/J/old")  # type: ignore[arg-type]
    finally:
        await provider.close_session(session)
    assert link == "https://mega.nz/folder/AbC123#k3y_-X"
    assert again == "https://mega.nz/folder/OLD123#oldKey_-1"  # Exported before: printed again.
    exports = [c["args"] for c in map(json.loads, fake_megacmd.read_text().splitlines()) if c["args"][0] == "export"]
    assert exports[0] == ["export", "-a", "-f", "/OnlyFans/J/jane"]
    assert exports[-1] == ["export", "/OnlyFans/J/old"]


def test_export_link_parsing() -> None:
    assert mega_module.parse_export_link("Exported /a: https://mega.nz/folder/x-Y_1#Ab-_9\n") == "https://mega.nz/folder/x-Y_1#Ab-_9"
    assert mega_module.parse_export_link("[API:err: export failed]") is None


async def test_missing_links_are_created_for_finished_parts(monkeypatch: pytest.MonkeyPatch) -> None:
    def part(number: int, status: str, link: str | None = None, failed: int = 0) -> dict[str, Any]:
        return {
            "id": number, "part_number": number, "account_id": 100 + number, "status": status,
            "share_link": link, "remote_root": "OnlyFans/J/jane", "files": {"failed": failed} if failed else {},
        }

    parts = [
        part(1, "completed_with_errors"),  # Only its link was missing.
        part(2, "completed_with_errors", failed=1),  # A file failed too: stays with errors.
        part(3, "completed", link="https://mega.nz/folder/had#it"),
        part(4, "running"),
        part(5, "completed_with_errors"),  # Its host still refuses.
    ]
    updates: dict[int, dict[str, Any]] = {}
    monkeypatch.setattr(runner.store, "get_upload", lambda upload_id: {"provider": "mega", "parts": parts})
    monkeypatch.setattr(runner.store, "update_part", lambda part_id, **values: updates.setdefault(part_id, {}).update(values))
    monkeypatch.setattr(runner.store, "finish_upload_if_done", lambda upload_id: None)
    monkeypatch.setattr(
        runner.accounts, "credentials",
        lambda account_id: ("mega", AccountCredentials(email=f"{account_id}@mail.test", password="pw")),
    )
    monkeypatch.setattr(runner, "LINK_RETRY_SECONDS", 0)
    closed: list[str] = []

    class Linker(FakeProvider):
        async def share_link(self, http: Any, session: Any, path: str) -> str:
            if session.credentials.email.startswith("105"):
                raise runner.ProviderError("Mega sharing: busy, try again (-3)")
            return f"https://mega.nz/folder/{session.credentials.email[:3]}#k"

        async def close_session(self, session: Any) -> None:
            closed.append(session.credentials.email)

    monkeypatch.setattr(runner, "get_provider", lambda name: Linker(Quota(None, 0)))
    result = await runner.link_missing(7)
    assert result == {
        "linked": [1, 2], "failed": [{"part": 5, "error": "Mega sharing: busy, try again (-3)"}], "metadata": None,
    }
    assert updates[1] == {"share_link": "https://mega.nz/folder/101#k", "status": "completed", "error": None}
    assert updates[2]["status"] == "completed_with_errors" and updates[2]["error"] is None
    assert updates[5] == {"error": "No share link: Mega sharing: busy, try again (-3)"}
    assert set(updates) == {1, 2, 5} and len(closed) == 3


# ------------------------------------------- CRF search, verify, progress


import shutil  # noqa: E402

from ultima_scraper_backend.uploads import progress as progress_module  # noqa: E402

needs_ffmpeg = pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="needs ffmpeg")

SEARCH_BAR = "⠒ 00:00:08 crf 37.5 2/2 ########------------------------- (vmaf 38 fps, eta 30s)"
ENCODE_BAR = "⠉ 00:00:05 ########------------------------------------------- (75 fps, eta 1m 5s)"


def test_progress_bars_from_ab_av1() -> None:
    search = encoding.parse_bar(SEARCH_BAR)
    assert search is not None
    assert (search.crf, search.sample, search.stage, search.fps, search.eta) == ("37.5", "2/2", "vmaf", 38.0, 30.0)
    assert search.fraction == pytest.approx(8 / 33)
    encode_bar = encoding.parse_bar(ENCODE_BAR)
    assert encode_bar is not None and encode_bar.crf is None and encode_bar.eta == 65.0 and encode_bar.fps == 75.0
    assert encoding.parse_bar("Encoded 4.52 MiB (75%)") is None
    assert encoding.parse_eta("2h 3m") == 7380.0


def test_crf_search_results() -> None:
    done = "\n".join([
        '{"crf":37.5,"predicted_encode_percent":65.8,"type":"sample-encode-done","vmaf":87.1}',
        '{"crf":36.0,"predicted_encode_percent":71.8,"predicted_encode_seconds":11.0,"predicted_encode_size":4265668,"type":"crf-search-done","vmaf":88.13}',
    ])
    result = encoding.parse_search_output(done, "vmaf")
    assert (result.crf, round(result.score, 2), result.predicted_size, len(result.attempts)) == (36.0, 88.13, 4265668, 1)
    with pytest.raises(encoding.CrfSearchFailed, match="Failed to find"):
        encoding.parse_search_output('{"message":"Failed to find a suitable crf","type":"crf-search-error"}', "vmaf")
    with pytest.raises(encoding.CrfSearchFailed):
        encoding.parse_search_output("", "vmaf")


def test_encode_options_plan_and_route() -> None:
    search = encoding.EncodeOptions(enabled=True, mode="crf_search", max_encoded_percent=60, metric="xpsnr")
    assert search.planning_ratio() == 0.6
    assert search.capabilities() == ["crf-search:xpsnr", "encoder:libsvtav1"]
    fixed = encoding.EncodeOptions(enabled=True, encoder="hevc_nvenc", predicted_ratio=0.5)
    assert fixed.planning_ratio() == 0.5 and fixed.capabilities() == ["encoder:hevc_nvenc"]
    assert encoding.EncodeOptions().capabilities() == []


def test_megatools_put_progress_lines() -> None:
    line = "clip.mp4: 45.00% - 12.3 MiB of 27.2 MiB (1.2 MiB/s)"
    assert mega_module.parse_put_progress(line, 1000) == 450
    assert mega_module.parse_put_progress("Uploaded clip.mp4", 1000) is None


class FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}
        self.writes = 0

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.writes += 1
        self.store[key] = value

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def delete(self, key: str) -> None:
        self.store.pop(key, None)


async def test_part_progress_speed_eta_and_throttle() -> None:
    now = [0.0]
    redis = FakeRedis()
    live = progress_module.PartProgress(redis, 7, clock=lambda: now[0])
    live.start_file(1, 101, "clip.mp4", index=1, count=3, size=1000)
    live.phase(progress_module.UPLOADING, total=1000)
    live.update(bytes_done=0)
    now[0] = 2.0
    live.update(bytes_done=400)
    current = live.current
    assert current is not None
    assert (current.percent, current.speed_bps, current.eta_seconds) == (40.0, 200.0, 3.0)
    await live.publish()
    await live.publish()  # Within a second: skipped.
    assert redis.writes == 1
    [snapshot] = (await progress_module.read_live(redis, [7, 8])).values()
    assert snapshot["current"]["name"] == "clip.mp4" and snapshot["current"]["phase"] == "uploading"
    live.finish_file(1000)
    assert live.bytes_done == 1000 and live.current is None
    await live.clear()
    assert await progress_module.read_live(redis, [7]) == {}
    await progress_module.PartProgress(None, 1).publish(force=True)  # No Redis: no-op.


def _clip(path: Path, seconds: float = 2.0, *, audio: bool = True) -> Path:
    import subprocess

    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s=160x90:r=10:d={seconds}"]
    if audio:
        command += ["-f", "lavfi", "-i", f"sine=d={seconds}", "-c:a", "aac"]
    command += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", str(path)]
    subprocess.run(command, check=True)
    return path


@needs_ffmpeg
async def test_verify_rejects_a_short_or_silent_encode(tmp_path: Path) -> None:
    source = _clip(tmp_path / "src.mp4", 4)
    assert await encoding.verify_encode(source, _clip(tmp_path / "same.mp4", 4), "libx264") is None
    short = await encoding.verify_encode(source, _clip(tmp_path / "short.mp4", 1.5), "libx264")
    assert short is not None and "duration" in short
    silent = await encoding.verify_encode(source, _clip(tmp_path / "silent.mp4", 4, audio=False), "libx264")
    assert silent is not None and "audio" in silent
    wrong = await encoding.verify_encode(source, _clip(tmp_path / "x.mp4", 4), "libsvtav1")
    assert wrong is not None and "not av1" in wrong


@pytest.fixture
def fake_ab_av1(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An ab-av1 stand-in: crf-search prints a bar and JSON, encode copies the input."""
    log = tmp_path / "ab-av1.jsonl"
    script = tmp_path / "ab-av1"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import json, shutil, sys\n"
        "args = sys.argv[1:]\n"
        f"open({str(log)!r}, 'a').write(json.dumps(args) + '\\n')\n"
        "if args[0] == 'crf-search':\n"
        f"    sys.stderr.write({SEARCH_BAR!r} + '\\r'); sys.stderr.flush()\n"
        "    sys.stderr.write('- crf 36 VMAF 95.40 (31%)\\n'); sys.stderr.flush()\n"
        "    print(json.dumps({'type': 'crf-search-done', 'crf': 36.0, 'vmaf': 95.4, 'predicted_encode_percent': 31.0}))\n"
        "elif args[0] == 'encode':\n"
        f"    sys.stderr.write({ENCODE_BAR!r} + '\\r'); sys.stderr.flush()\n"
        "    out = args[args.index('-o') + 1]\n"
        "    src = args[args.index('-i') + 1]\n"
        "    data = open(src, 'rb').read()\n"
        "    open(out, 'wb').write(data[: len(data) // 2])\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("USR_AB_AV1_BIN", str(script))
    monkeypatch.setenv("USR_UPLOAD_WORK_DIR", str(tmp_path / "work"))
    return log


@needs_ffmpeg
async def test_crf_search_mode_encodes_at_the_found_crf(tmp_path: Path, fake_ab_av1: Path) -> None:
    source = _clip(tmp_path / "src.mp4", 2)
    searched: list[tuple[float | None, str | None]] = []
    encoded: list[tuple[float | None, str | None]] = []
    options = encoding.EncodeOptions(enabled=True, mode="crf_search", preset="10", min_vmaf=95, max_encoded_percent=70)
    outcome = await encoding.prepare_upload(
        options, source, on_search=lambda f, d: searched.append((f, d)), on_encode=lambda f, d: encoded.append((f, d))
    )
    assert outcome.path is not None and outcome.path.stat().st_size < source.stat().st_size
    assert outcome.info["crf"] == 36.0 and outcome.info["score"] == 95.4 and outcome.info["metric"] == "vmaf"
    assert outcome.info["source_codec"] == "h264"
    assert any(d and "Trying CRF 37.5, sample 2/2 (scoring)" in d for _, d in searched)
    assert any(f is not None and abs(f - 8 / 51) < 0.05 for f, _ in encoded)
    calls = [json.loads(line) for line in fake_ab_av1.read_text().splitlines()]
    search_args, encode_args = calls
    assert search_args[:3] == ["crf-search", "-i", str(source)]
    assert search_args[search_args.index("--min-vmaf") + 1] == "95.0"
    assert search_args[search_args.index("--max-encoded-percent") + 1] == "70.0"
    assert encode_args[encode_args.index("--crf") + 1] == "36" and "--verify" in encode_args
    assert source.exists()  # The original is only read.
    outcome.path.unlink()


@needs_ffmpeg
async def test_crf_search_skips_av1_and_keeps_originals_it_cannot_improve(tmp_path: Path, fake_ab_av1: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source = _clip(tmp_path / "src.mp4", 2)

    async def av1(path: Path) -> str:
        return "av1"

    monkeypatch.setattr(encoding, "video_codec", av1)
    skipped = await encoding.prepare_upload(encoding.EncodeOptions(enabled=True, mode="crf_search"), source)
    assert skipped.path is None and skipped.info["kept_original"] == "already AV1"
    monkeypatch.undo()
    monkeypatch.setenv("USR_AB_AV1_BIN", str(tmp_path / "ab-av1"))
    monkeypatch.setenv("USR_UPLOAD_WORK_DIR", str(tmp_path / "work"))

    async def no_crf(*args: Any, **kwargs: Any) -> Any:
        raise encoding.CrfSearchFailed("Failed to find a suitable crf")

    monkeypatch.setattr(encoding, "crf_search", no_crf)
    kept = await encoding.prepare_upload(encoding.EncodeOptions(enabled=True, mode="crf_search", min_vmaf=97), source)
    assert kept.path is None and "no CRF reaches VMAF 97 within 80%" in kept.info["kept_original"]


async def test_runner_publishes_each_phase(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    files = make_files(tmp_path, [100])
    files[0]["encoded"] = True
    memory = MemoryStore(files)
    memory.upload["encode"] = {"enabled": True, "mode": "crf_search"}
    memory.install(monkeypatch)
    redis = FakeRedis()
    seen: list[dict[str, Any]] = []
    original_publish = progress_module.PartProgress.publish

    async def recording_publish(self: Any, *, force: bool = False) -> None:
        if self.current is not None:
            seen.append({"phase": self.current.phase, "detail": self.current.detail, "percent": self.current.percent})
        await original_publish(self, force=True)

    monkeypatch.setattr(progress_module.PartProgress, "publish", recording_publish)
    encoded_file = tmp_path / "enc.mp4"
    encoded_file.write_bytes(b"e" * 40)

    async def fake_prepare(options: Any, source: Path, *, gpu_index: Any, on_search: Any, on_encode: Any) -> Any:
        on_search(0.5, "Trying CRF 30, sample 1/2")
        await asyncio.sleep(1.1)
        on_encode(0.25, "CRF 32 · 90 fps")
        await asyncio.sleep(1.1)
        return encoding.EncodeOutcome(encoded_file, {"mode": "crf_search", "crf": 32.0, "score": 95.2})

    monkeypatch.setattr(runner, "prepare_upload", fake_prepare)
    host = FakeProvider(Quota(None, 0))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    await runner.run_part(1, redis=redis)
    phases = [entry["phase"] for entry in seen]
    assert "searching" in phases and "encoding" in phases and "uploading" in phases
    assert {"phase": "searching", "detail": "Trying CRF 30, sample 1/2", "percent": 50.0} in seen
    assert memory.files[1]["encode_info"] == {"mode": "crf_search", "crf": 32.0, "score": 95.2}
    assert memory.files[1]["upload_bytes"] == 40 and memory.files[1]["encoded"] is True
    assert host.uploaded == ["OnlyFans/J/jane/Posts/Free/Images/m1.mp4"]
    assert redis.store == {}  # Cleared once the part ends.


def _sqlite_upload_store(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Wire ``uploads.store`` to an in-memory SQLite database for testing."""
    from contextlib import contextmanager

    from sqlalchemy import JSON, Boolean, Column, DateTime, ForeignKey, Integer, String, Text, create_engine
    from sqlalchemy.orm import DeclarativeBase, Session
    from ultima_scraper_backend.uploads import store as store_module

    class Base(DeclarativeBase):
        pass

    class JobRow(Base):
        __tablename__ = "upload_jobs"
        id = Column(Integer, primary_key=True, autoincrement=True)
        job_id = Column(String(64), nullable=True)
        provider = Column(String(32))
        site = Column(String(64))
        user_id = Column(Integer)
        username = Column(String(255))
        filters = Column(JSON, default=dict)
        directory_format = Column(Text)
        encode = Column(JSON, nullable=True)
        options = Column(JSON, default=dict)
        status = Column(String(32), default="pending")
        planned_bytes = Column(Integer, default=0)
        uploaded_bytes = Column(Integer, default=0)
        error = Column(Text, nullable=True)
        created_at = Column(DateTime, nullable=True)
        updated_at = Column(DateTime, nullable=True)
        finished_at = Column(DateTime, nullable=True)

    class PartRow(Base):
        __tablename__ = "upload_parts"
        id = Column(Integer, primary_key=True, autoincrement=True)
        upload_job_id = Column(Integer, ForeignKey("upload_jobs.id"))
        part_number = Column(Integer)
        account_id = Column(Integer, nullable=True)
        task_id = Column(String(64), nullable=True)
        backend_id = Column(String(128), nullable=True)
        planned_bytes = Column(Integer, default=0)
        uploaded_bytes = Column(Integer, default=0)
        file_count = Column(Integer, default=0)
        remote_root = Column(Text, nullable=True)
        share_link = Column(Text, nullable=True)
        remote_state = Column(JSON, nullable=True)
        status = Column(String(32), default="pending")
        error = Column(Text, nullable=True)
        updated_at = Column(DateTime, nullable=True)

    class FileRow(Base):
        __tablename__ = "upload_files"
        id = Column(Integer, primary_key=True, autoincrement=True)
        upload_job_id = Column(Integer, ForeignKey("upload_jobs.id"))
        part_id = Column(Integer, ForeignKey("upload_parts.id"))
        site = Column(String(64))
        media_id = Column(Integer)
        content_type = Column(String(32))
        content_value = Column(String(16))
        media_type = Column(String(32))
        local_path = Column(Text)
        remote_path = Column(Text)
        source_bytes = Column(Integer)
        upload_bytes = Column(Integer, nullable=True)
        encoded = Column(Boolean, default=False)
        encode_info = Column(JSON, nullable=True)
        status = Column(String(32), default="pending")
        error = Column(Text, nullable=True)

    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)

    @contextmanager
    def scope() -> Any:
        with Session(engine) as session:
            try:
                yield session
                session.commit()
            except Exception:
                session.rollback()
                raise

    monkeypatch.setattr(store_module, "_models", lambda: (JobRow, PartRow, FileRow))
    monkeypatch.setattr(store_module, "session_scope", scope)
    return store_module, JobRow, PartRow, FileRow


def _spill_fixture(store_module: Any, JobRow: Any, PartRow: Any, FileRow: Any) -> tuple[int, int, list[int]]:
    """Part 1 finished on account 4; part 2 on account 15 has two files left."""
    with store_module.session_scope() as session:
        job = JobRow(provider="mega", site="onlyfans", user_id=5, username="sunny", directory_format="x", job_id="job-1")
        session.add(job)
        session.flush()
        one = PartRow(
            upload_job_id=job.id, part_number=1, account_id=4, planned_bytes=900, uploaded_bytes=700, file_count=3,
            status="completed", share_link="https://mega.nz/folder/a#1", remote_state={"runner": "x", "job": "job-1"},
        )
        two = PartRow(upload_job_id=job.id, part_number=2, account_id=15, planned_bytes=500, file_count=3, status="running",
                      remote_state={"job": "job-2"})
        session.add_all([one, two])
        session.flush()
        rest = [
            FileRow(upload_job_id=job.id, part_id=two.id, site="onlyfans", media_id=m, content_type="Posts",
                    content_value="Free", media_type="videos", local_path=f"/{m}.mp4", remote_path=f"{m}.mp4",
                    source_bytes=100, status="failed", error="full")
            for m in (8, 9)
        ]
        session.add_all(rest)
        session.flush()
        return one.id, two.id, [f.id for f in rest]


def test_overflow_joins_the_finished_part_on_its_account(monkeypatch: pytest.MonkeyPatch) -> None:
    store_module, JobRow, PartRow, FileRow = _sqlite_upload_store(monkeypatch)
    one_id, two_id, rest = _spill_fixture(store_module, JobRow, PartRow, FileRow)
    moved = store_module.spill(two_id, rest, account_id=4)
    assert (moved["part_id"], moved["part_number"]) == (one_id, 1)
    assert moved["task"].payload["part_id"] == one_id
    with store_module.session_scope() as session:
        parts = session.query(PartRow).order_by(PartRow.part_number).all()
        assert [p.part_number for p in parts] == [1, 2]  # No part 3.
        one = parts[0]
        assert (one.status, one.file_count, one.planned_bytes) == ("pending", 5, 700 + 200)
        assert one.share_link == "https://mega.nz/folder/a#1" and one.task_id == moved["task"].task_id
        assert one.remote_state["job"] == "job-2"  # The job of the part the files came from.
        assert {f.part_id for f in session.query(FileRow).all()} == {one_id}
        assert all(f.status == "pending" for f in session.query(FileRow).all())


def test_overflow_to_a_new_account_starts_a_new_part(monkeypatch: pytest.MonkeyPatch) -> None:
    store_module, JobRow, PartRow, FileRow = _sqlite_upload_store(monkeypatch)
    _, two_id, rest = _spill_fixture(store_module, JobRow, PartRow, FileRow)
    moved = store_module.spill(two_id, rest, account_id=30)
    assert moved["part_number"] == 3
    with store_module.session_scope() as session:
        assert session.query(PartRow).filter_by(part_number=1).one().status == "completed"


def test_store_reconciles_planned_bytes_after_encoding(monkeypatch: pytest.MonkeyPatch) -> None:
    store_module, JobRow, PartRow, FileRow = _sqlite_upload_store(monkeypatch)
    with store_module.session_scope() as session:
        job = JobRow(provider="gofile", site="onlyfans", user_id=5, username="robin", directory_format="x", planned_bytes=2100)
        session.add(job)
        session.flush()
        part = PartRow(upload_job_id=job.id, part_number=1, planned_bytes=2100, file_count=2, status="running")
        session.add(part)
        session.flush()
        f1 = FileRow(
            upload_job_id=job.id, part_id=part.id, site="onlyfans", media_id=1,
            content_type="Posts", content_value="Free", media_type="videos",
            local_path="/a.mp4", remote_path="a.mp4", source_bytes=2000, upload_bytes=1600, encoded=True,
        )
        f2 = FileRow(
            upload_job_id=job.id, part_id=part.id, site="onlyfans", media_id=2,
            content_type="Posts", content_value="Free", media_type="images",
            local_path="/b.jpg", remote_path="b.jpg", source_bytes=500, upload_bytes=500, encoded=False,
        )
        session.add_all([f1, f2])
        session.flush()
        job_id, part_id, f1_id, f2_id = job.id, part.id, f1.id, f2.id

    # Video compressed to 920 bytes instead of the 1600-byte planning guess.
    store_module.add_part_bytes(part_id, 920)
    store_module.update_file(f1_id, status="done", upload_bytes=920)
    mid = store_module.get_upload(job_id)
    assert mid is not None
    assert mid["planned_bytes"] == 920 + 500
    assert mid["uploaded_bytes"] == 920

    store_module.add_part_bytes(part_id, 500)
    store_module.update_file(f2_id, status="done", upload_bytes=500)
    store_module.update_part(part_id, status="completed")
    store_module.finish_upload_if_done(job_id)
    done = store_module.get_upload(job_id)
    assert done is not None
    assert done["status"] == "completed"
    assert done["uploaded_bytes"] == 1420
    assert done["planned_bytes"] == 1420
    assert done["parts"][0]["planned_bytes"] == 1420


def test_store_view_reconciles_legacy_completed_part_but_keeps_error_shortfall(monkeypatch: pytest.MonkeyPatch) -> None:
    store_module, JobRow, PartRow, _ = _sqlite_upload_store(monkeypatch)
    with store_module.session_scope() as session:
        j1 = JobRow(provider="gofile", site="onlyfans", user_id=5, username="legacy", directory_format="x", status="completed", planned_bytes=2100, uploaded_bytes=1420)
        j2 = JobRow(provider="gofile", site="onlyfans", user_id=6, username="partial", directory_format="x", status="completed_with_errors", planned_bytes=2100, uploaded_bytes=1420)
        session.add_all([j1, j2])
        session.flush()
        session.add_all([
            PartRow(upload_job_id=j1.id, part_number=1, planned_bytes=2100, uploaded_bytes=1420, file_count=232, status="completed"),
            PartRow(upload_job_id=j2.id, part_number=1, planned_bytes=2100, uploaded_bytes=1420, file_count=232, status="completed_with_errors"),
        ])
        j1_id, j2_id = j1.id, j2.id

    completed = store_module.get_upload(j1_id)
    partial = store_module.get_upload(j2_id)
    assert completed is not None and completed["planned_bytes"] == 1420 and completed["parts"][0]["planned_bytes"] == 1420
    assert partial is not None and partial["planned_bytes"] == 2100 and partial["parts"][0]["planned_bytes"] == 2100


# ------------------------------------------------------------- deleting


from ultima_scraper_backend.uploads import deletion  # noqa: E402


def _mega_session(mega: FakeMega) -> PartSession:
    return PartSession(credentials=AccountCredentials(email=mega.email, password=mega.password))


async def test_mega_delete_removes_our_files_and_folders_left_empty() -> None:
    mega = FakeMega()
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    files, folders = await mega_module.MegaProvider().delete_part(
        http, _mega_session(mega), ["OnlyFans/J/jane/clip.mp4", "OnlyFans/J/jane/gone.mp4"], "OnlyFans/J/jane"  # type: ignore[arg-type]
    )
    assert (files, folders) == (1, 3)
    left = {node["h"] for node in mega.nodes}
    assert left == {"ROOTNODE", "OTHERFLD", "FILE0002"}  # Someone else's folder stays.


async def test_mega_delete_keeps_folders_that_hold_other_files() -> None:
    mega = FakeMega()
    mega.add_file("FILE0003", "LETTERJ", "not-ours.jpg")
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    files, folders = await mega_module.MegaProvider().delete_part(
        http, _mega_session(mega), ["OnlyFans/J/jane/clip.mp4"], "OnlyFans/J/jane"  # type: ignore[arg-type]
    )
    assert (files, folders) == (1, 1)  # Only the emptied jane folder.
    assert {node["h"] for node in mega.nodes} >= {"ONLYFANS", "LETTERJ", "FILE0003"}
    # Deleting again finds nothing and fails nothing.
    assert await mega_module.MegaProvider().delete_part(http, _mega_session(mega), ["OnlyFans/J/jane/clip.mp4"], "") == (0, 0)  # type: ignore[arg-type]


async def test_gofile_delete_removes_the_top_folders_the_part_made() -> None:
    http = FakeHttp({("DELETE", "https://api.gofile.io/contents/"): {"status": "ok", "data": {}}})
    state = {"root_folder": "root", "folders": {
        "/OnlyFans": {"id": "f1", "code": "a"}, "/OnlyFans/J": {"id": "f2", "code": "b"}, "/Extra": {"id": "f9", "code": "z"},
    }}
    session = PartSession(credentials=AccountCredentials(token="t"), state=state)
    assert await GofileProvider().delete_part(http, session, ["OnlyFans/J/x.jpg"], "OnlyFans/J") == (1, 3)  # type: ignore[arg-type]
    [(_, _, body)] = http.calls
    assert sorted(body["contentsId"].split(",")) == ["f1", "f9"]


class DeleteStore:
    """The store/account calls deletion makes, in memory."""

    def __init__(self, parts: list[dict[str, Any]]) -> None:
        self.parts = parts
        self.status: list[tuple[str, str | None]] = []
        self.rows_deleted = False

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        s = deletion.store
        monkeypatch.setattr(s, "load_for_delete", lambda upload_id: None if self.rows_deleted else {
            "id": upload_id, "job_id": "job-1", "provider": "fake", "status": "deleting",
            "parts": [dict(p) for p in self.parts if p["status"] != "deleted"],
        })
        monkeypatch.setattr(s, "set_upload_status", lambda upload_id, status, *, error: self.status.append((status, error)))
        monkeypatch.setattr(s, "mark_part_deleted", lambda part_id: next(p for p in self.parts if p["id"] == part_id).update(status="deleted"))
        monkeypatch.setattr(s, "delete_upload_rows", lambda upload_id: setattr(self, "rows_deleted", True))
        monkeypatch.setattr(deletion.accounts, "credentials", lambda account_id: ("fake", AccountCredentials(token=f"t{account_id}")))
        monkeypatch.setattr(deletion.accounts, "record_quota", lambda *a, **k: None)


def _delete_part(part_id: int, status: str, *, account: int | None = 1, files: list[str] | None = None) -> dict[str, Any]:
    return {"id": part_id, "part_number": part_id, "account_id": account, "status": status, "remote_root": "OnlyFans/J/jane",
            "remote_state": {}, "files": files if files is not None else [f"OnlyFans/J/jane/{part_id}.jpg"]}


class DeletingHost(FakeProvider):
    def __init__(self, fail: set[str] | None = None) -> None:
        super().__init__(Quota(None, 0))
        self.deleted: list[list[str]] = []
        self.fail_tokens = fail or set()

    async def delete_part(self, http: Any, session: PartSession, files: list[str], root: str) -> tuple[int, int]:
        if session.credentials.token in self.fail_tokens:
            raise runner.ProviderError("Mega deleting: access denied (-11)")
        self.deleted.append(files)
        return len(files), 1


async def test_deleting_cancels_waits_then_removes_files_and_records(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = DeleteStore([_delete_part(1, "running"), _delete_part(2, "pending", account=None, files=[]), _delete_part(3, "completed", account=2)])
    memory.install(monkeypatch)
    host = DeletingHost()
    monkeypatch.setattr(deletion, "get_provider", lambda name: host)
    monkeypatch.setattr(deletion, "POLL_SECONDS", 0.01)
    cancelled: list[str] = []

    async def cancel(job_id: str) -> None:
        cancelled.append(job_id)
        await asyncio.sleep(0.03)
        memory.parts[0]["status"] = "cancelled"  # The worker stops the part.

    assert await deletion.delete_upload(5, cancel_job=cancel) is True
    assert cancelled == ["job-1"]
    assert host.deleted == [["OnlyFans/J/jane/1.jpg"], ["OnlyFans/J/jane/3.jpg"]]  # Part 2 never reached a host.
    assert memory.rows_deleted and memory.status == [("deleting", None)]


async def test_deleting_keeps_the_upload_when_a_part_cannot_be_deleted(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = DeleteStore([_delete_part(1, "completed", account=1), _delete_part(2, "completed", account=2)])
    memory.install(monkeypatch)
    host = DeletingHost(fail={"t2"})
    monkeypatch.setattr(deletion, "get_provider", lambda name: host)
    assert await deletion.delete_upload(5) is False
    assert not memory.rows_deleted
    assert memory.status[-1] == ("delete_failed", "Part 2: Mega deleting: access denied (-11)")
    # Retrying only touches the part still there.
    host.fail_tokens.clear()
    assert await deletion.delete_upload(5) is True
    assert host.deleted == [["OnlyFans/J/jane/1.jpg"], ["OnlyFans/J/jane/2.jpg"]]


async def test_deleting_gives_up_on_a_part_that_will_not_stop(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = DeleteStore([_delete_part(1, "running")])
    memory.install(monkeypatch)
    monkeypatch.setattr(deletion, "get_provider", lambda name: DeletingHost())
    monkeypatch.setattr(deletion, "POLL_SECONDS", 0.01)
    assert await deletion.delete_upload(5, stop_wait=0.05) is False
    assert memory.status[-1][0] == "delete_failed" and "still uploading" in (memory.status[-1][1] or "")
    assert not memory.rows_deleted


async def test_a_part_of_an_upload_being_deleted_uploads_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]))
    memory.upload["status"] = "deleting"
    memory.install(monkeypatch)
    host = FakeProvider(Quota(None, 0))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    outcome = await runner.run_part(1)
    assert outcome == {"status": "cancelled", "skipped": True} and host.uploaded == []


def test_megacmd_signup_names_have_a_surname() -> None:
    for _ in range(20):
        first, _, last = mega_module.signup_name().partition(" ")
        assert first and last and " " not in last


async def test_commands_return_when_a_background_child_holds_their_pipes() -> None:
    # MEGAcmd's server inherits mega-exec's pipes; reading must not wait for it.
    started = time.monotonic()
    code, out, err = await mega_module.MegaProvider()._exec(["sh", "-c", "sleep 3 & echo hi; echo oops >&2"], timeout=20)
    assert (code, out.strip(), err.strip()) == (0, "hi", "oops")
    assert time.monotonic() - started < mega_module.DRAIN_SECONDS + 3


async def test_a_command_that_runs_too_long_names_itself() -> None:
    with pytest.raises(mega_module.ProviderError, match="sleep 5 did not finish within 0s|did not finish within"):
        await mega_module.MegaProvider()._exec(["sleep", "5"], timeout=0.3)


@pytest.mark.skipif(shutil.which("mega-exec") is None or shutil.which("mega-cmd-server") is None, reason="needs MEGAcmd")
async def test_megacmd_runs_on_a_server_we_start_and_stop() -> None:
    provider = mega_module.MegaProvider()
    ctx = mega_module._new_megacmd_env()
    code, out, err = await provider._run_megacmd(ctx, "whoami", [], timeout=30, check=False)
    assert ctx.server is not None and "Initiating MEGAcmd server" not in err  # Ours, not mega-exec's.
    assert "Not logged in" in out + err
    server = ctx.server
    await provider._close_megacmd(ctx)
    assert server.returncode is not None and not ctx.home.exists()


# ------------------------------------- rate limits, stale runs, work folder


class SequenceHttp:
    """Answers each call to a URL with the next (status, payload, headers)."""

    def __init__(self, routes: dict[tuple[str, str], list[tuple[int, Any, dict[str, str]]]]) -> None:
        self.routes = routes
        self.times: list[float] = []

    def request(self, method: str, url: str, **kw: Any) -> FakeResponse:
        self.times.append(time.monotonic())
        status, payload, headers = self.routes[(method, url)].pop(0)
        response = FakeResponse(status, payload)
        response.headers = headers  # type: ignore[attr-defined]
        return response


async def test_mailtm_waits_out_rate_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tempmail, "_MIN_INTERVAL", {})
    monkeypatch.setattr(tempmail, "DEFAULT_INTERVAL", 0)
    slept: list[float] = []
    real_sleep = asyncio.sleep

    async def fake_sleep(delay: float) -> None:
        slept.append(delay)
        await real_sleep(0)

    monkeypatch.setattr(tempmail.asyncio, "sleep", fake_sleep)
    base = tempmail.MailTm.base
    http = SequenceHttp({
        ("GET", f"{base}/domains"): [(429, {}, {"Retry-After": "3"}), (200, {"hydra:member": [{"domain": "mail.test"}]}, {})],
        ("POST", f"{base}/accounts"): [(429, {}, {}), (429, {}, {}), (201, {"id": "a"}, {})],
        ("POST", f"{base}/token"): [(200, {"token": "tok"}, {})],
    })
    box = await tempmail.MailTm().create(http)  # type: ignore[arg-type]
    assert box.credentials["token"] == "tok"
    assert [d for d in slept if d > 0] == [3.0, 2.0, 4.0]  # Retry-After, then backoff.


async def test_mailtm_gives_up_after_repeated_rate_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tempmail, "_MIN_INTERVAL", {})
    monkeypatch.setattr(tempmail, "DEFAULT_INTERVAL", 0)
    monkeypatch.setattr(tempmail, "MAX_BACKOFF", 0)
    base = tempmail.MailTm.base
    http = SequenceHttp({("GET", f"{base}/domains"): [(429, {}, {})] * tempmail.RATE_RETRIES})
    with pytest.raises(tempmail.TempMailError, match="rate limited"):
        await tempmail.MailTm().create(http)  # type: ignore[arg-type]


async def test_requests_to_one_service_are_spaced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tempmail, "_MIN_INTERVAL", {"api.mail.tm": 0.05})
    monkeypatch.setattr(tempmail, "_pacing", {})
    base = tempmail.MailTm.base
    http = SequenceHttp({("GET", f"{base}/domains"): [(200, {"hydra:member": []}, {})] * 4})
    await asyncio.gather(*(tempmail._request(http, "GET", f"{base}/domains") for _ in range(4)))  # type: ignore[arg-type]
    gaps = [b - a for a, b in zip(http.times, http.times[1:])]
    assert len(gaps) == 3 and min(gaps) >= 0.045


async def test_a_superseded_run_cannot_overwrite_the_live_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10, 10]))
    memory.install(monkeypatch)

    class Superseded(FakeProvider):
        async def upload_file(self, http: Any, session: Any, local: Path, remote_dir: str, name: str, on_progress: Any = None) -> None:
            # Meanwhile the job handed the part to another worker.
            memory.part["remote_state"] = {runner.store.RUNNER_KEY: "newer-run"}
            memory.part["status"] = "running"
            await super().upload_file(http, session, local, remote_dir, name, on_progress)

    monkeypatch.setattr(runner, "get_provider", lambda name: Superseded(Quota(None, 0)))
    await runner.run_part(1)
    assert memory.part["status"] == "running"  # The live run's status, not ours.
    assert memory.part["remote_state"][runner.store.RUNNER_KEY] == "newer-run"


async def test_a_cancelled_part_runs_again_when_handed_out(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]))
    memory.part["status"] = "cancelled"
    memory.install(monkeypatch)
    host = FakeProvider(Quota(None, 0))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    outcome = await runner.run_part(1)
    assert outcome["status"] == "completed" and len(host.uploaded) == 1


def test_encodes_go_to_ram_when_it_has_room(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ram, disk = tmp_path / "ram", tmp_path / "disk"
    monkeypatch.setenv("USR_UPLOAD_RAM_DIR", str(ram))
    monkeypatch.setenv("USR_UPLOAD_WORK_DIR", str(disk))
    monkeypatch.setattr(encoding, "_reserved", {})
    monkeypatch.setattr(encoding, "RAM_HEADROOM", 100)
    free = {str(ram): 1000}
    monkeypatch.setattr(encoding, "_free_bytes", lambda path: free.get(str(path), 10**12))
    first = encoding.reserve_work_dir(500)
    assert first.in_ram and first.directory == ram
    second = encoding.reserve_work_dir(500)  # 1000 free, 500 already promised: no room.
    assert not second.in_ram and second.directory == disk and disk.is_dir()
    first.release()
    third = encoding.reserve_work_dir(800)
    assert third.in_ram  # Room again once the first is released.
    monkeypatch.setenv("USR_UPLOAD_RAM_DIR", "")
    assert not encoding.reserve_work_dir(1).in_ram  # RAM turned off.


def test_discard_deletes_the_encode_and_frees_its_room(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("USR_UPLOAD_RAM_DIR", str(tmp_path / "ram"))
    monkeypatch.setattr(encoding, "_reserved", {})
    monkeypatch.setattr(encoding, "_held", {})
    monkeypatch.setattr(encoding, "RAM_HEADROOM", 0)
    monkeypatch.setattr(encoding, "_free_bytes", lambda path: 10**9)
    reservation = encoding.reserve_work_dir(700)
    output = reservation.directory / "clip.mp4"
    output.write_bytes(b"x")
    encoding._held[str(output)] = reservation
    assert encoding._reserved[str(reservation.directory)] == 700
    encoding.discard(output)
    assert not output.exists() and encoding._reserved[str(reservation.directory)] == 0
    encoding.discard(None)  # Nothing to do.


# ------------------------------------------------------------ GPU decoding


def test_nvenc_decodes_on_the_same_gpu() -> None:
    nvenc = encoding.EncodeOptions(enabled=True, encoder="hevc_nvenc")
    args = encoding._common_args(nvenc, 1)
    assert args[args.index("--enc") + 1] == "gpu=1"
    assert [args[i + 1] for i, a in enumerate(args) if a == "--enc-input"] == [
        "hwaccel=cuda", "hwaccel_output_format=cuda", "hwaccel_device=1",
    ]
    assert "--enc-input" not in encoding._common_args(nvenc, 1, gpu_decode=False)
    assert "--enc-input" not in encoding._common_args(encoding.EncodeOptions(enabled=True, encoder="libsvtav1"), None)
    command = encoding.build_command(nvenc, Path("/in.mp4"), Path("/out.mp4"), gpu_index=0)
    assert command[command.index("-hwaccel") : command.index("-i")] == [
        "-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-hwaccel_device", "0",
    ]
    assert "-hwaccel" not in encoding.build_command(nvenc, Path("/in.mp4"), Path("/out.mp4"), gpu_decode=False)
    assert "-hwaccel" not in encoding.build_command(encoding.EncodeOptions(enabled=True, encoder="libx265"), Path("/in.mp4"), Path("/out.mp4"))


async def test_gpu_decoding_falls_back_to_the_cpu() -> None:
    calls: list[bool] = []

    async def step(gpu_decode: bool) -> str:
        calls.append(gpu_decode)
        if gpu_decode:
            raise RuntimeError("Impossible to convert between the formats")
        return "encoded"

    info: dict[str, Any] = {}
    nvenc = encoding.EncodeOptions(enabled=True, encoder="h264_nvenc")
    assert await encoding._gpu_then_cpu(nvenc, info, step) == "encoded"
    assert calls == [True, False] and info["decode"] == "cpu"

    calls.clear()
    info = {}
    assert await encoding._gpu_then_cpu(encoding.EncodeOptions(enabled=True, encoder="libsvtav1"), info, step) == "encoded"
    assert calls == [False] and "decode" not in info  # CPU encoders never try.


async def test_a_crashed_search_is_retried_not_kept_as_the_original(monkeypatch: pytest.MonkeyPatch) -> None:
    async def crashed(argv: Any, on_line: Any, **kw: Any) -> tuple[int, str]:
        return 101, ""

    monkeypatch.setattr(encoding, "run_on_pty", crashed)
    monkeypatch.setattr(encoding, "ab_av1_binary", lambda: "ab-av1")
    with pytest.raises(RuntimeError, match="without a result"):
        await encoding.crf_search(encoding.EncodeOptions(enabled=True, mode="crf_search"), Path("/in.mp4"), temp_dir=Path("/tmp"))


async def test_a_part_retries_creating_its_account(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]), account_id=None)
    memory.upload["options"] = {"allow_auto_accounts": True, "temp_mail": "mailtm"}
    memory.install(monkeypatch)
    monkeypatch.setattr(runner, "ACCOUNT_RETRY_WAITS", (0, 0))
    tries: list[int] = []

    async def create(provider: str, temp_mail: Any) -> int:
        tries.append(1)
        if len(tries) < 3:
            raise tempmail.TempMailError("No verification mail reached x@mail.test within 300s")
        return 9

    monkeypatch.setattr(runner.autocreate, "create_account", create)
    host = FakeProvider(Quota(None, 0))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    outcome = await runner.run_part(1)
    assert len(tries) == 3 and memory.part["account_id"] == 9 and outcome["status"] == "completed"


async def test_a_part_gives_up_on_its_account_after_three_tries(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]), account_id=None)
    memory.upload["options"] = {"allow_auto_accounts": True}
    memory.install(monkeypatch)
    monkeypatch.setattr(runner, "ACCOUNT_RETRY_WAITS", (0, 0))
    tries: list[int] = []

    async def create(provider: str, temp_mail: Any) -> int:
        tries.append(1)
        raise tempmail.TempMailError("mail.tm is down")

    monkeypatch.setattr(runner.autocreate, "create_account", create)
    monkeypatch.setattr(runner, "get_provider", lambda name: FakeProvider(Quota(None, 0)))
    with pytest.raises(tempmail.TempMailError):
        await runner.run_part(1)
    assert len(tries) == 3 and memory.part["status"] == "pending"


# ------------------------------------------------------------------ metadata

from ultima_scraper_backend.uploads import metadata as metadata_module  # noqa: E402
from ultima_scraper_backend.uploads.providers import RemoteFile  # noqa: E402


def _metadata_source(options: dict[str, Any] | None = None) -> dict[str, Any]:
    def file(media_id: int, part: int, path: str, status: str = "done") -> dict[str, Any]:
        return {
            "media_id": media_id, "part": part, "remote_root": "OnlyFans/J/jane", "remote_path": f"OnlyFans/J/jane/{path}",
            "content_type": "Posts", "content_value": "Paid", "media_type": "videos", "size": 1000 + media_id,
            "local_path": f"/mnt/drive/OnlyFans/J/jane/{media_id}_source.mov", "source_bytes": 5000 + media_id,
            "uploaded": status == "done", "encoded": media_id == 101,
        }

    return {
        "id": 7, "site": "onlyfans", "user_id": 5, "username": "jane", "provider": "mega",
        "created_at": "2026-12-01T00:00:00+00:00",
        "options": options if options is not None else {"metadata": {"enabled": True, "sqlite": True}},
        "parts": [
            {"part": 1, "id": 11, "account_id": 4, "remote_root": "OnlyFans/J/jane", "share_link": "https://mega.nz/folder/a#1",
             "status": "completed", "remote_state": {}},
            {"part": 2, "id": 12, "account_id": 9, "remote_root": "OnlyFans/J/jane", "share_link": "https://mega.nz/folder/b#2",
             "status": "completed", "remote_state": {}},
        ],
        "files": [
            file(101, 1, "Posts/Paid/Videos/a.mp4"),
            file(102, 2, "Messages/Paid/Videos/b.mp4"),
            file(104, 2, "Stories/Free/Images/d.jpg", status="failed"),
        ],
    }


@pytest.fixture
def site_archive(monkeypatch: pytest.MonkeyPatch) -> Any:
    """The archive's content tables in SQLite, behind ``metadata.site_session``."""
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from ultima_scraper_db_archive import (
        ContentMediaAssoModel, MassMessageModel, MediaModel, MessageModel, PostModel, StoryModel,
    )

    engine = create_engine("sqlite://")
    for model in (MediaModel, PostModel, MessageModel, MassMessageModel, StoryModel, ContentMediaAssoModel):
        model.__table__.create(engine)
    at = datetime(2024, 1, 2, 3, 4, 5)
    with Session(engine) as session:
        session.execute(MediaModel.__table__.insert(), [
            {"id": m, "user_id": 5, "category": cat, "duration": dur, "created_at": at, "downloaded": True, "preview": False, "drm": False}
            for m, cat, dur in ((101, "video", 12.5), (102, "video", 3.0), (103, "image", None), (104, "image", None))
        ])
        session.execute(PostModel.__table__.insert(), [
            {"id": 1, "user_id": 5, "text": "hello", "price": 5, "paid": True, "archived": False, "deleted": False, "created_at": at},
            {"id": 9, "user_id": 5, "text": "not uploaded", "price": 0, "paid": False, "archived": False, "deleted": False, "created_at": at},
        ])
        session.execute(MessageModel.__table__.insert(), [
            {"id": 2, "user_id": 5, "receiver_id": 777, "text": "for you", "price": 10, "paid": True, "deleted": False, "created_at": at},
            {"id": 3, "user_id": 777, "receiver_id": 5, "text": "hi", "price": 0, "paid": False, "deleted": False, "created_at": at},
        ])
        session.execute(StoryModel.__table__.insert(), [{"id": 4, "user_id": 5, "created_at": at}])
        blank = {"post_id": None, "message_id": None, "mass_message_id": None, "story_id": None}
        session.execute(ContentMediaAssoModel.__table__.insert(), [
            {**blank, **link, "id": index} for index, link in enumerate((
                {"post_id": 1, "media_id": 101}, {"post_id": 1, "media_id": 103}, {"post_id": 9, "media_id": 103},
                {"message_id": 2, "media_id": 101}, {"message_id": 3, "media_id": 102}, {"story_id": 4, "media_id": 104},
            ), start=1)
        ])
        session.commit()
    monkeypatch.setattr(metadata_module, "site_session", lambda site: Session(engine))
    monkeypatch.setattr(metadata_module.store, "export_source", lambda upload_id: _metadata_source())
    return engine


def test_metadata_covers_only_this_uploads_media(site_archive: Any, tmp_path: Path) -> None:
    export = metadata_module.build_export(7)
    assert export["performer"] == {"site": "onlyfans", "id": 5, "username": "jane"}
    assert export["upload"]["parts"] == [
        {"part": 1, "share_link": "https://mega.nz/folder/a#1"}, {"part": 2, "share_link": "https://mega.nz/folder/b#2"},
    ]
    [post] = export["posts"]  # Post 9 has only media that was not uploaded.
    assert (post["id"], post["text"], post["price"], post["paid"], post["media"]) == (1, "hello", 5.0, True, [101])
    messages = {m["id"]: m for m in export["messages"]}
    assert messages[2]["media"] == [101] and messages[2]["from_performer"] is True
    assert messages[3]["from_performer"] is False and "receiver_id" not in messages[3]
    assert "text" not in messages[2] and "text" not in messages[3]  # Private correspondence stays out.
    assert [s["id"] for s in export["stories"]] == [4]
    media = {m["id"]: m for m in export["media"]}
    assert set(media) == {101, 102, 104}
    assert media[101] == {
        "id": 101, "type": "videos", "created_at": "2024-01-02T03:04:05+00:00", "duration": 12.5, "size": 1101,
        "content_type": "Posts", "content_value": "Paid", "part": 1, "path": "Posts/Paid/Videos/a.mp4",
        "uploaded": True, "encoded": True, "original_name": "101_source.mov", "original_size": 5101,
    }
    assert media[104]["uploaded"] is False and media[102]["part"] == 2

    import sqlite3

    written = metadata_module.write_files(export, tmp_path / "out", sqlite=True)
    assert [p.name for p in written] == ["metadata.json", "metadata.db"]
    assert json.loads(written[0].read_text())["media"] == export["media"]
    with sqlite3.connect(written[1]) as db:
        assert db.execute("SELECT count(*) FROM media").fetchone() == (3,)
        assert db.execute("SELECT kind, id FROM content ORDER BY kind, id").fetchall() == [
            ("messages", 2), ("messages", 3), ("posts", 1), ("stories", 4),
        ]
        assert db.execute(
            "SELECT c.text FROM content c JOIN content_media cm ON cm.kind = c.kind AND cm.content_id = c.id "
            "WHERE cm.media_id = 101 ORDER BY c.kind"
        ).fetchall() == [(None,), ("hello",)]  # The message keeps no text.
        assert db.execute("SELECT original_name, original_size FROM media WHERE id = 101").fetchone() == ("101_source.mov", 5101)
    assert metadata_module.write_files(export, tmp_path / "json", sqlite=False)[-1].name == "metadata.json"


def test_metadata_option_defaults_off_for_older_uploads() -> None:
    assert metadata_module.options({}) == {"enabled": False, "sqlite": False}
    assert metadata_module.options({"metadata": {"enabled": False, "sqlite": True}}) == {"enabled": False, "sqlite": False}


class MetadataHost(FakeProvider):
    def __init__(self, fail: set[str] | None = None) -> None:
        super().__init__(Quota(None, 0), fail=fail)
        self.deleted: list[list[str]] = []
        self.accounts: list[str | None] = []

    async def upload_file(self, http: Any, session: Any, local: Path, remote_dir: str, name: str, on_progress: Any = None) -> str:
        await super().upload_file(http, session, local, remote_dir, name, on_progress)
        self.accounts.append(session.credentials.token)
        return f"id-{name}"

    async def delete_files(self, http: Any, session: Any, files: list[RemoteFile]) -> int:
        self.deleted.append([f.path for f in files])
        return len(files)


def _metadata_run(monkeypatch: pytest.MonkeyPatch, host: Any, *, claim: bool = True, state: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    source = _metadata_source()
    source["parts"][0]["remote_state"] = state or {}
    finished: list[dict[str, Any]] = []
    s = runner.store
    monkeypatch.setattr(s, "claim_metadata", lambda upload_id, token: claim)
    monkeypatch.setattr(s, "export_source", lambda upload_id: source)
    monkeypatch.setattr(s, "finish_metadata", lambda upload_id, token, *, files, error: finished.append({"files": files, "error": error}))
    monkeypatch.setattr(s, "finish_upload_if_done", lambda upload_id: "completed")
    monkeypatch.setattr(runner.metadata, "build_export", lambda upload_id: {"media": [1, 2], "performer": {}})
    monkeypatch.setattr(runner.metadata, "write_json", lambda export, path: (path.write_text("{}"), path)[1])
    monkeypatch.setattr(runner.metadata, "write_sqlite", lambda export, path: (path.write_bytes(b"db"), path)[1])
    monkeypatch.setattr(runner.accounts, "credentials", lambda account_id: ("mega", AccountCredentials(token=f"acct{account_id}")))
    monkeypatch.setattr(runner, "get_provider", lambda name: host)
    return finished


async def test_metadata_goes_into_part_ones_folder_replacing_the_old(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("USR_UPLOAD_WORK_DIR", str(tmp_path / "work"))
    host = MetadataHost()
    old = {"metadata": {"files": [{"path": "OnlyFans/J/jane/metadata.json", "id": None}]}}
    finished = _metadata_run(monkeypatch, host, state=old)
    assert await runner.export_metadata(7) is None
    assert host.deleted == [["OnlyFans/J/jane/metadata.json"]]  # The old copy goes first.
    assert host.uploaded == ["OnlyFans/J/jane/metadata.json", "OnlyFans/J/jane/metadata.db"]
    assert host.accounts == ["acct4", "acct4"]  # Part 1's account.
    assert finished == [{"files": [
        {"path": "OnlyFans/J/jane/metadata.json", "id": "id-metadata.json"},
        {"path": "OnlyFans/J/jane/metadata.db", "id": "id-metadata.db"},
    ], "error": None}]
    assert not list((tmp_path / "work").glob("metadata-*"))  # Local copies cleaned up.


async def test_metadata_failure_is_recorded(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("USR_UPLOAD_WORK_DIR", str(tmp_path / "work"))
    host = MetadataHost(fail={"metadata.db"})
    finished = _metadata_run(monkeypatch, host)
    assert await runner.export_metadata(7) == "host refused"
    # The JSON that did go up is still recorded, so a retry replaces it.
    assert finished == [{"files": [{"path": "OnlyFans/J/jane/metadata.json", "id": "id-metadata.json"}], "error": "host refused"}]


async def test_metadata_waits_for_a_run_already_writing_it(monkeypatch: pytest.MonkeyPatch) -> None:
    host = MetadataHost()
    finished = _metadata_run(monkeypatch, host, claim=False)
    assert await runner.export_metadata(7) is None
    assert host.uploaded == [] and finished == []


@pytest.mark.parametrize(("overall", "enabled", "exports"), [("completed", True, 1), ("running", True, 0), ("completed", False, 0)])
async def test_the_last_finishing_part_writes_the_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, overall: str, enabled: bool, exports: int
) -> None:
    memory = MemoryStore(make_files(tmp_path, [10]))
    memory.upload["options"] = {"metadata": {"enabled": enabled, "sqlite": False}}
    memory.install(monkeypatch)
    monkeypatch.setattr(runner.store, "finish_upload_if_done", lambda upload_id: overall)
    monkeypatch.setattr(runner, "get_provider", lambda name: FakeProvider(Quota(None, 0)))
    calls: list[int] = []

    async def export(upload_id: int) -> None:
        calls.append(upload_id)

    monkeypatch.setattr(runner, "export_metadata", export)
    await runner.run_part(1)
    assert calls == [7] * exports


async def test_finishing_links_also_uploads_missing_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    view = {
        "id": 7, "provider": "fake", "status": "completed", "options": {"metadata": {"enabled": True}},
        "parts": [{"id": 1, "part_number": 1, "account_id": 4, "status": "completed", "share_link": "https://x/a",
                   "remote_root": "OnlyFans/J/jane", "files": {}, "metadata_files": []}],
    }
    monkeypatch.setattr(runner.store, "get_upload", lambda upload_id: view)
    monkeypatch.setattr(runner.store, "finish_upload_if_done", lambda upload_id: "completed")
    monkeypatch.setattr(runner, "get_provider", lambda name: FakeProvider(Quota(None, 0)))
    results = iter([None, "host refused"])

    async def export(upload_id: int) -> str | None:
        return next(results)

    monkeypatch.setattr(runner, "export_metadata", export)
    assert (await runner.link_missing(7))["metadata"] == "uploaded"
    assert (await runner.link_missing(7))["metadata"] == "failed: host refused"
    view["parts"][0]["metadata_files"] = ["metadata.json"]
    assert (await runner.link_missing(7))["metadata"] is None


def test_metadata_claim_and_record_on_part_one(monkeypatch: pytest.MonkeyPatch) -> None:
    store_module, JobRow, PartRow, FileRow = _sqlite_upload_store(monkeypatch)
    with store_module.session_scope() as session:
        job = JobRow(provider="mega", site="onlyfans", user_id=5, username="jane", directory_format="x")
        session.add(job)
        session.flush()
        session.add_all([
            PartRow(upload_job_id=job.id, part_number=2, status="completed", remote_state={}),
            PartRow(upload_job_id=job.id, part_number=1, status="completed", remote_state={"runner": "r"}),
        ])
        session.flush()
        upload_id = job.id

    assert store_module.claim_metadata(upload_id, "a") is True
    assert store_module.claim_metadata(upload_id, "b") is False  # One writer at a time.
    store_module.finish_metadata(upload_id, "a", files=None, error="host refused")
    view = store_module.get_upload(upload_id)
    one = next(p for p in view["parts"] if p["part_number"] == 1)
    assert (one["status"], one["error"]) == ("completed_with_errors", "No metadata: host refused")

    assert store_module.claim_metadata(upload_id, "c") is True  # The failed run let go.
    store_module.finish_metadata(upload_id, "c", files=[{"path": "OnlyFans/J/jane/metadata.json", "id": None}], error=None)
    one = next(p for p in store_module.get_upload(upload_id)["parts"] if p["part_number"] == 1)
    assert (one["status"], one["error"], one["metadata_files"]) == ("completed", None, ["metadata.json"])


async def test_deleting_part_one_removes_its_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    part = _delete_part(1, "completed")
    part["remote_state"] = {"metadata": {"files": [{"path": "OnlyFans/J/jane/metadata.json", "id": None}]}}
    memory = DeleteStore([part])
    memory.install(monkeypatch)
    host = DeletingHost()
    monkeypatch.setattr(deletion, "get_provider", lambda name: host)
    assert await deletion.delete_upload(5) is True
    assert host.deleted == [["OnlyFans/J/jane/1.jpg", "OnlyFans/J/jane/metadata.json"]]


async def test_mega_deletes_single_files_by_path() -> None:
    mega = FakeMega()
    http = FakeHttp({("POST", mega_api.API_URL): mega.handle})
    removed = await mega_module.MegaProvider().delete_files(
        http, _mega_session(mega), [RemoteFile("OnlyFans/J/jane/clip.mp4"), RemoteFile("OnlyFans/J/jane/gone.json")]  # type: ignore[arg-type]
    )
    assert removed == 1
    assert "JANEFOLD" in {node["h"] for node in mega.nodes}  # Folders stay.


async def test_gofile_deletes_single_files_by_id() -> None:
    http = FakeHttp({("DELETE", "https://api.gofile.io/contents/"): {"status": "ok", "data": {}}})
    session = PartSession(credentials=AccountCredentials(token="t"))
    assert await GofileProvider().delete_files(http, session, [RemoteFile("a/metadata.json", "f7"), RemoteFile("a/x", None)]) == 1  # type: ignore[arg-type]
    [(_, _, body)] = http.calls
    assert body == {"contentsId": "f7"}
