"""
Build 4.0 P11 — "Nhân viên Muse" end to end through the agent API (Linux build machine): the real Electron app
(`NEW_MUSE_TEST=1`, built by `npm run build`) with the fake Muse gateway and its fake file system — no network to Meta.
Everything is done the way an agent does it: REST over the app's own HTTP server, MCP through the official SDK
(e2e/staff_mcp_e2e.mjs), the `new-muse` command line run by the app's own program, and the consent page in a real
Chromium. The test switch is used only to stand in for Muse (answers, home files, a write Muse refuses) and to read
what ended up in an account's home folder.

  AC-API-08  the A–Z chain over REST, then again over MCP: create from an account → back up → read IDENTITY.md →
             give a task → wait → result → follow up → ZIP → move to a loose account (merge) → new task → history →
             delete; every step 2xx and read back
  AC-API-01  every row of the operations table answers over REST and MCP; OpenAPI and tools/list name them all
  AC-API-02  a lower permission gets 403 insufficient_scope on every operation above it; tools/list by permission
  AC-API-03  files, ZIP and account names only for “Manage employees”
  AC-API-04  the consent page in a real Chromium: the staff permission is its own, unticked box
  AC-API-06  the `new-muse` command line against the real app, exit codes included
  AC-TSK-03/04/07/11/12, AC-SWP-11  what a task and a change of account say over the API
  AC-TSK-03/04 (phase `accounts`)   a task whose account is paused, changed or removed from the app: it waits, says so
             in its log, never runs on another account, and goes on once the employee has an account again
  AC-DOC-02  the agent skill's examples (MCP and REST) and the guide's REST examples, sent as written
  AC-CLN-10  (Build 4.1, phase `cleanup`) an agent moves one of its own outputs to the trash over REST and MCP: who may,
             who may not, the OS refusing, the repeat, what the job and the download say afterwards, the request log

Run from desktop/ after `npm run build`:  python3 e2e/staff_api_e2e.py
Needs xvfb-run, Python Playwright (with its Chromium) and Node.js. Work files go to $WORK (default
/tmp/e2e-staff-api/run). PHASES picks what runs (default docs-mcp,docs-rest,docs-guide,main,accounts,cleanup). Exit code 1 when a
check fails. API keys of the throw-away app are never printed.
"""
import asyncio
import base64
import hashlib
import http.server
import io
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent
WORK = Path(os.environ.get("WORK", "/tmp/e2e-staff-api/run"))
PORT = int(os.environ.get("PORT", "9347"))
ELECTRON = ROOT / "node_modules/electron/dist/electron"
SKILL = REPO / "agent-kit/new-muse/references/employees.md"
results = []
SECRETS = []

IDENTITY = "---\nname: Biên kịch\n---\n# Biên kịch\n\nTôi viết **kịch bản ngắn** cho _video_ 30 giây.\n"
FILES = [
    {"path": "IDENTITY.md", "text": IDENTITY},
    {"path": "SOUL.md", "text": "# Soul\n\nThẳng thắn, ấm áp, **không** dài dòng.\n"},
    {"path": "MEMORY.md", "text": "# Memory\n\n- Khách thích mở đầu bằng câu hỏi.\n"},
    {"path": "workspace/custom-skills/viet-kich-ban/SKILL.md", "text": "---\nname: viet-kich-ban\ndescription: Viết kịch bản 30 giây\n---\n# Viết kịch bản\n"},
    {"path": "memory/2026-12-01.md", "text": "Ghi chú ngày 1/12: khách duyệt bản 2.\n"},
]
IDENTITY2 = "# Thiết kế\n\nTôi dựng bố cục và chọn màu cho ảnh bìa.\n"
FILES2 = [dict(f, text=IDENTITY2) if f["path"] == "IDENTITY.md" else f for f in FILES]
PATHS = sorted(f["path"] for f in FILES)


def scrub(s):
    s = str(s)
    for k in SECRETS:
        s = s.replace(k, "msk_…")
    return s


def check(name, ok, note=""):
    results.append({"check": name, "ok": bool(ok), "note": scrub(note)[:700]})
    print(("PASS " if ok else "FAIL ") + name + (f" — {scrub(note)[:700]}" if note and not ok else ""), flush=True)


# ------------------------------------------------------------------------------------------------ the app
async def invoke(page, cmd, data=None):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data or {}])
    if isinstance(r, dict) and "ok" in r:
        if not r["ok"]:
            raise RuntimeError(f"{cmd}: {r.get('error')}")
        return r.get("data")
    return r


async def wait_until(fn, timeout=30, every=0.25):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = fn()
        if asyncio.iscoroutine(last):
            last = await last
        if last:
            return last
        await asyncio.sleep(every)
    return last


def port_open():
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version", timeout=1)
        return True
    except Exception:
        return False


def group_alive(pgid):
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except Exception:
        return True


def launch(env, log):
    app = subprocess.Popen(
        ["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", str(ELECTRON), "--no-sandbox", f"--remote-debugging-port={PORT}", "."],
        cwd=str(ROOT), env=env, stdout=open(log, "a"), stderr=subprocess.STDOUT, start_new_session=True,
    )
    for _ in range(120):
        if port_open():
            break
        if app.poll() is not None:
            raise AssertionError(f"the app ended while starting (exit {app.returncode}); see {log}")
        time.sleep(0.5)
    return app


async def connect(p):
    browser = await p.chromium.connect_over_cdp(f"http://127.0.0.1:{PORT}")
    for _ in range(60):
        for ctx in browser.contexts:
            for pg in ctx.pages:
                try:
                    if await pg.evaluate("() => !!window.muse"):
                        return browser, pg
                except Exception:
                    pass
        await asyncio.sleep(0.5)
    raise AssertionError("app window not found")


def stop(app):
    """Ends the app first and its screen after it, and returns only when both are gone (the next launch reuses the port)."""
    pgid = app.pid
    try:
        mains = subprocess.run(["pgrep", "-g", str(pgid), "-f", f"remote-debugging-port={PORT}"], capture_output=True, text=True).stdout.split()
    except Exception:
        mains = []
    for pid in mains:
        try:
            os.kill(int(pid), 15)
        except Exception:
            pass
    end = time.time() + 30
    while time.time() < end and (app.poll() is None or port_open()):
        time.sleep(0.25)
    for sig in (15, 9):
        if not group_alive(pgid):
            break
        try:
            os.killpg(pgid, sig)
        except Exception:
            pass
        end = time.time() + 10
        while time.time() < end and group_alive(pgid):
            time.sleep(0.25)
    try:
        app.wait(timeout=5)
    except Exception:
        pass
    end = time.time() + 10
    while time.time() < end and port_open():
        time.sleep(0.25)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ------------------------------------------------------------------------------------------------ HTTP
class R:
    def __init__(self, status, headers, body):
        self.status, self.headers, self.body = status, {k.lower(): v for k, v in headers.items()}, body
        try:
            self.json = json.loads(body) if body else None
        except Exception:
            self.json = None

    def get(self, *path, default=None):
        v = self.json
        for k in path:
            if isinstance(v, dict) and k in v:
                v = v[k]
            elif isinstance(v, list) and isinstance(k, int) and -len(v) <= k < len(v):
                v = v[k]
            else:
                return default
        return v

    def __str__(self):
        return f"HTTP {self.status} {self.body[:400].decode('utf-8', 'replace')}"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


OPENER = urllib.request.build_opener(NoRedirect)
OPS = []  # (method, compiled path, "METHOD /template") of the operations table, filled once the facts are read
ANSWERED = set()
RATE_WAITS = []


def note_answer(method, url, status):
    if not 200 <= status < 300:
        return
    path = urllib.parse.urlsplit(url).path
    for m, rx, rest in OPS:
        if m == method and rx.match(path):
            ANSWERED.add(rest)


def call(method, url, key=None, body=None, headers=None, data=None, timeout=150):
    """One request as a client sends it. `body` is sent as JSON, `data` as the bytes given."""
    payload = data if data is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url, method=method, data=payload)
    if key:
        req.add_header("Authorization", f"Bearer {key}")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    for attempt in range(4):
        try:
            with OPENER.open(req, timeout=timeout) as r:
                note_answer(method, url, r.status)
                return R(r.status, dict(r.headers), r.read())
        except urllib.error.HTTPError as e:
            out = R(e.code, dict(e.headers), e.read())
            # “Too many requests”: wait as the answer says and ask again, the way the skill tells an agent to.
            wait = out.headers.get("retry-after", "")
            if e.code == 429 and wait.isdigit() and int(wait) <= 15 and attempt < 3:
                RATE_WAITS.append(f"{method} {urllib.parse.urlsplit(url).path}")
                time.sleep(int(wait))
                continue
            return out
        except Exception as e:  # noqa: BLE001
            return R(0, {}, repr(e).encode())


def acall(*a, **k):
    return asyncio.to_thread(call, *a, **k)


def problem(r, status, code):
    return r.status == status and r.get("code") == code and "application/problem+json" in r.headers.get("content-type", "")


# ------------------------------------------------------------------------------------------------ setup
def base_env():
    env = dict(os.environ)
    if env.get("NIX_LD_LIBRARY_PATH"):  # nix build machines keep Chromium's shared libraries here
        env["LD_LIBRARY_PATH"] = env["NIX_LD_LIBRARY_PATH"] + ":" + env.get("LD_LIBRARY_PATH", "")
    return env


def app_env(data, trash):
    # NEW_MUSE_TEST_TRASH_DIR: the build machine has no desktop trash; this folder stands in for it (absent = the OS refuses).
    return dict(base_env(), NEW_MUSE_TEST="1", NEW_MUSE_DATA=str(data), NEW_MUSE_TEST_SAVE_DIR=str(WORK / "save"), NEW_MUSE_TEST_TRASH_DIR=str(trash), ELECTRON_DISABLE_SECURITY_WARNINGS="1")


class App:
    """One run of the app on a fresh data folder: accounts of the fake Muse, the agent API and three keys."""

    def __init__(self, name, aliases):
        self.name, self.aliases = name, aliases
        self.ids, self.url, self.keys = {}, None, {}
        self.keyfile = WORK / f"keys-{name}.json"

    async def start(self, page):
        self.page = page
        for k, v in (("riskAccepted", True), ("onboardingStep", 4), ("language", "vi")):
            await invoke(page, "settings.set", {"key": k, "value": v})
        await invoke(page, "proxy.import", {"text": "\n".join(f"198.51.100.{70 + i}:8080:u{i}:p{i}" for i in range(len(self.aliases)))})
        await invoke(page, "proxy.testAll")
        await asyncio.sleep(1.5)
        proxies = [x["id"] for x in (await invoke(page, "app.snapshot"))["proxies"]]
        for i, alias in enumerate(self.aliases):
            a = await invoke(page, "account.add", {"alias": alias, "avatar": i % 8, "proxyId": proxies[i]})
            self.ids[alias] = a["id"]
            await invoke(page, "account.checkSession", {"id": a["id"]})

        async def ready():
            s = await invoke(page, "app.snapshot")
            return len(s["accounts"]) == len(self.aliases) and all(a["state"] == "ready" for a in s["accounts"])
        ok = bool(await wait_until(ready, 90))
        port = free_port()
        await invoke(page, "api.setPort", {"port": port})
        await invoke(page, "api.setEnabled", {"enabled": True})
        self.url = f"http://127.0.0.1:{port}"
        up = bool(await wait_until(lambda: call("GET", self.url + "/v1/health", timeout=3).status == 200, 20))
        for scope, label in (("staff", "E2E manager"), ("generate", "E2E agent"), ("read", "E2E viewer")):
            self.keys[scope] = (await invoke(page, "api.createKey", {"name": label, "scope": scope}))["token"]
        SECRETS.extend(self.keys.values())
        self.keyfile.write_text(json.dumps(self.keys))
        self.keyfile.chmod(0o600)
        check(f"setup [{self.name}]: {len(self.aliases)} accounts of the fake Muse are ready, the agent API answers, three keys exist", ok and up, f"accounts={ok} api={up}")

    async def seed(self, alias, files=None, drop=None, read=None, faults=None):
        data = {"accountId": self.ids[alias]}
        for k, v in (("files", files), ("drop", drop), ("read", read), ("faults", faults)):
            if v is not None:
                data[k] = v
        return await invoke(self.page, "__test.museFs", data)

    async def gw(self, alias, **opts):
        await invoke(self.page, "__test.gw", {"accountId": self.ids[alias], **opts})

    def node(self, mode, params, timeout=400, keyfile=None):
        """Runs the MCP half (official SDK) and folds its PASS/FAIL lines into this run's results."""
        pfile = WORK / f"params-{self.name}-{mode}.json"
        pfile.write_text(json.dumps(params, ensure_ascii=False))
        r = subprocess.run(["node", "e2e/staff_mcp_e2e.mjs", mode, self.url, str(keyfile or self.keyfile), str(pfile)], cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
        seen = 0
        for line in r.stdout.splitlines():
            m = re.match(r"^(PASS|FAIL) (.*?)(?: — (.*))?$", line)
            if m:
                seen += 1
                check(m.group(2), m.group(1) == "PASS", m.group(3) or "")
        check(f"{mode} over MCP: the SDK run reported its checks and ended cleanly", seen > 0 and r.returncode in (0, 1) and not r.stderr.strip(), f"exit {r.returncode}, {seen} checks, stderr: {r.stderr[-400:]}")


async def with_app(name, aliases, body):
    """Starts the app on its own data folder, runs `body(app)`, and always ends the app again."""
    data, trash = WORK / f"data-{name}", WORK / f"trash-{name}"
    shutil.rmtree(data, ignore_errors=True)
    shutil.rmtree(trash, ignore_errors=True)
    proc = launch(app_env(data, trash), WORK / f"app-{name}.log")
    try:
        async with async_playwright() as p:
            browser, page = await connect(p)
            app = App(name, aliases)
            app.pw = p
            app.trash = trash
            try:
                await app.start(page)
                await body(app)
            except Exception as e:  # noqa: BLE001
                check(f"{name}: finished without an exception", False, repr(e))
            finally:
                app.keyfile.unlink(missing_ok=True)
                await browser.close()
    finally:
        stop(proc)


def facts():
    r = subprocess.run(["node", "e2e/staff_facts.mjs"], cwd=str(ROOT), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise AssertionError(f"staff_facts.mjs failed: {r.stderr[-600:]}")
    return json.loads(r.stdout)


# ------------------------------------------------------------------------------------------------ the documents' examples
def parse_http(text):
    cut = text.find("\n\n")
    head = (text if cut < 0 else text[:cut]).split("\n")
    m = re.match(r"^(GET|POST|PUT|PATCH|DELETE) (/\S*) HTTP/1\.1$", head[0])
    if not m:
        raise AssertionError(f"not a request line: {head[0]}")
    headers = {}
    for h in head[1:]:
        hm = re.match(r"^([A-Za-z-]+): (.+)$", h)
        if not hm:
            raise AssertionError(f"not a header: {h}")
        headers[hm.group(1).lower()] = hm.group(2)
    return {"method": m.group(1), "path": m.group(2), "headers": headers, "body": None if cut < 0 else text[cut + 2:]}


def send_example(app, ex, key, F):
    """Sends a documented request as written: only the placeholder key and the port of this run are put in."""
    h = dict(ex["headers"])
    as_written = h.pop("host", None) == f"127.0.0.1:{F['facts']['apiDefaultPort']}" and h.pop("authorization", None) == f"Bearer {F['facts']['placeholderKey']}"
    r = call(ex["method"], app.url + ex["path"], key, headers=h, data=None if ex["body"] is None else ex["body"].encode())
    r.as_written = as_written
    return r


PROMPT = "Write three opening lines for the launch video."
FOLLOW_UP = "Make the second line shorter."


async def scriptwriter(app):
    """The employee the examples talk about, made the way a manager's key makes it."""
    await app.seed(app.aliases[0], files=[{"path": "IDENTITY.md", "text": "I am the scriptwriter.\n"}, {"path": "SOUL.md", "text": "Short, warm lines.\n"}])
    r = await acall("POST", app.url + "/v1/employees", app.keys["staff"], {"name": "Scriptwriter", "description": "Writes scripts for short videos", "account": app.aliases[0]})
    return r


async def docs_mcp(app, F):
    S = F["facts"]["staff"]
    made = await scriptwriter(app)
    check("DOC-02 MCP: the example employee “Scriptwriter” exists with the handle the examples use", made.status == 201 and made.get("employee", "handle") == S["sampleHandle"], made)
    await asyncio.to_thread(app.node, "docs", {"skillPath": str(SKILL), "handle": S["sampleHandle"], "task": S["sampleTask"], "prompt": PROMPT, "followUp": FOLLOW_UP, "aliases": app.aliases})
    t = await acall("GET", f"{app.url}/v1/tasks/{S['sampleTask']}", app.keys["staff"])
    sent = [x.get("message") for x in t.get("task", "turns", default=[])]
    check("DOC-02 MCP: given twice with one request id and followed up once, Muse got each message exactly once", sent == [PROMPT, FOLLOW_UP] and (await acall("GET", app.url + "/v1/tasks", app.keys["staff"])).get("tasks", default=None) is not None and len((await acall("GET", app.url + "/v1/tasks", app.keys["staff"])).get("tasks")) == 1, sent)


async def docs_rest(app, F):
    S = F["facts"]["staff"]
    tag = "DOC-02 REST"
    made = await scriptwriter(app)
    check(f"{tag}: the example employee “Scriptwriter” exists with the handle the examples use", made.status == 201 and made.get("employee", "handle") == S["sampleHandle"], made)
    md = SKILL.read_text().replace("\r\n", "\n")
    ex = [parse_http(m) for m in re.findall(r"```http\n([\s\S]*?)\n```", md)]
    want = ["GET /v1/employees", "POST /v1/tasks", f"GET /v1/tasks/{S['sampleTask']}/wait?timeout={S['waitDefaultSeconds']}", f"POST /v1/tasks/{S['sampleTask']}/messages", f"GET /v1/tasks/{S['sampleTask']}"]
    check(f"{tag}: the skill's REST examples are list, give, wait, continue, read", [f"{e['method']} {e['path']}" for e in ex] == want, [f"{e['method']} {e['path']}" for e in ex])
    if len(ex) != 5:
        return
    gen = app.keys["generate"]
    lst = await asyncio.to_thread(send_example, app, ex[0], gen, F)
    check(f"{tag}: every example carries the documented address and the placeholder key, nothing else to change", lst.as_written)
    check(f"{tag}: “List the employees” answers 200 with the employee by handle and no account name", lst.status == 200 and [e.get("handle") for e in lst.get("employees", default=[])] == [S["sampleHandle"]] and not any(a.encode() in lst.body for a in app.aliases), lst)
    given = await asyncio.to_thread(send_example, app, ex[1], gen, F)
    check(f"{tag}: “Give a task” answers 201 and {S['sampleTask']}", given.status == 201 and given.get("task", "id") == S["sampleTask"], given)
    again = await asyncio.to_thread(send_example, app, ex[1], gen, F)
    check(f"{tag}: the same request again answers 200, Idempotent-Replayed: true and the same task", again.status == 200 and again.headers.get("idempotent-replayed") == "true" and again.get("task", "id") == S["sampleTask"], again)
    waited = await asyncio.to_thread(send_example, app, ex[2], gen, F)
    check(f"{tag}: “Wait for the answer” answers 200 with the finished task and Muse's answer", waited.status == 200 and waited.get("timed_out") is False and waited.get("task", "status") == "done" and waited.get("task", "result", "text") == f"Trả lời: {PROMPT}", waited)
    reply = await asyncio.to_thread(send_example, app, ex[3], gen, F)
    after = await asyncio.to_thread(send_example, app, ex[2], gen, F)
    check(f"{tag}: “Continue the same task” answers 200 and the follow-up is answered as turn 2", reply.status == 200 and after.get("task", "status") == "done" and after.get("task", "turn_count") == 2 and after.get("task", "result", "text") == f"Trả lời: {FOLLOW_UP}", f"{reply} / {after}")
    whole = await asyncio.to_thread(send_example, app, ex[4], gen, F)
    check(f"{tag}: “Read the whole task” answers 200 with both turns", whole.status == 200 and [x.get("message") for x in whole.get("task", "turns", default=[])] == [PROMPT, FOLLOW_UP], whole)
    refused = await asyncio.to_thread(send_example, app, ex[1], app.keys["read"], F)
    check(f"{tag}: a “View status” key is told which permission the call needs (403 insufficient_scope) — the skill's error table", problem(refused, 403, "insufficient_scope"), refused)
    other = (await invoke(app.page, "api.createKey", {"name": "Other agent", "scope": "generate"}))["token"]
    SECRETS.append(other)
    hidden = await asyncio.to_thread(send_example, app, ex[4], other, F)
    check(f"{tag}: another key reading this task gets 404, as for a code that does not exist", problem(hidden, 404, "not_found"), hidden)


async def docs_guide(app, F):
    S = F["facts"]["staff"]
    tag = "DOC-02 guide"
    made = await scriptwriter(app)
    ex = [parse_http(t) for t in F["guideHttp"]]
    check(f"{tag}: the guide's article “employee-api” has the two REST examples (give, wait)", made.status == 201 and [f"{e['method']} {e['path']}" for e in ex] == ["POST /v1/tasks", f"GET /v1/tasks/{S['sampleTask']}/wait?timeout={S['waitDefaultSeconds']}"], [f"{e['method']} {e['path']}" for e in ex])
    if len(ex) != 2:
        return
    gen = app.keys["generate"]
    given = await asyncio.to_thread(send_example, app, ex[0], gen, F)
    check(f"{tag}: “give a task”, sent as written, answers 201, {S['sampleTask']} and the employee's handle", given.as_written and given.status == 201 and given.get("task", "id") == S["sampleTask"] and given.get("task", "employee", "handle") == S["sampleHandle"], given)
    again = await asyncio.to_thread(send_example, app, ex[0], gen, F)
    check(f"{tag}: sent again it answers the same task with Idempotent-Replayed: true", again.status == 200 and again.headers.get("idempotent-replayed") == "true" and again.get("task", "id") == S["sampleTask"], again)
    waited = await asyncio.to_thread(send_example, app, ex[1], gen, F)
    check(f"{tag}: “wait”, sent as written, answers the finished task with Muse's answer", waited.status == 200 and waited.get("timed_out") is False and waited.get("task", "result", "text") == f"Trả lời: {PROMPT}", waited)


# ------------------------------------------------------------------------------------------------ the main run
# Who is used for what: 0→1 the REST chain · 2→3 the MCP chain · 4 “Trợ lý” (stays) · 5, 6 REST retry and undo ·
# 7, 11 the command line · 8→9, 10 MCP retry and undo.
ALIASES = ["An Nhiên", "Bình Minh", "Chi Lan", "Dung Hạnh", "Hoa Mai", "Khoa Nam", "Lan Anh", "Minh Châu", "Nam Phong", "Oanh Vũ", "Phúc An", "Quỳnh Như"]
# What a destination account already holds: a voice of its own, an old note, and a file that is no part of a profile.
DEST_OWN = [
    {"path": "SOUL.md", "text": "Giọng riêng của tài khoản đích.\n"},
    {"path": "memory/cu.md", "text": "Ghi nhớ cũ của tài khoản đích.\n"},
    {"path": "ghi-chu/ngoai-ho-so.txt", "text": "Tệp này không thuộc hồ sơ nhân viên.\n"},
]
NEW_NOTE = {"path": "memory/2026-12-02.md", "text": "Ghi chú ngày 2/12: khách chốt bản 3.\n"}
RANK = {"read": 0, "generate": 1, "staff": 2}
P1, T1, F1 = "Viết ba câu mở đầu cho video ra mắt.", "Câu mở đầu video ra mắt", "Rút gọn câu thứ hai."
P2, F2 = "Đặt ba tiêu đề cho video.", "Thêm một câu kết."
# AC-TSK-08 — how the app opens the summary it sends when a task goes on in a new conversation (shared/employee/tasks.ts).
CARRY_HEAD = "[New-muse: this task continues in a new conversation because the employee now works on another Muse account."


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def acc_of(r, alias):
    return next((a for a in (r.get("accounts", default=[]) or []) if a.get("alias") == alias), {})


def kinds_of(task):
    return [x.get("kind") for x in (task or {}).get("events", [])]


def wait_task(app, key, code, timeout=60):
    return acall("GET", f"{app.url}/v1/tasks/{code}/wait?timeout={timeout}", key)


async def home(app, alias, paths):
    return (await app.seed(alias, read=list(paths)))["texts"]


async def rest_chain(app, F):
    tag = "API-08 REST"
    U, K = app.url, app.keys["staff"]
    frm, to = app.aliases[0], app.aliases[1]
    name, handle = "Biên kịch", "bien-kich"
    await app.seed(frm, files=FILES)
    await app.seed(to, files=DEST_OWN)
    out = {"zip": None}

    r = await acall("GET", U + "/v1/accounts", K)
    check(f"{tag} 0: GET /v1/accounts lists the {len(app.aliases)} accounts; {frm} and {to} are loose and ready to take an employee", r.status == 200 and len(r.get("accounts", default=[])) == len(app.aliases) and acc_of(r, frm).get("available") is True and acc_of(r, to).get("available") is True, r)

    r = await acall("POST", U + "/v1/employees", K, {"name": name, "description": "Viết kịch bản video ngắn", "account": frm})
    emp_id = r.get("employee", "id")
    check(f"{tag} 1: POST /v1/employees makes “{name}” from account {frm} — 201, Location, handle {handle}", r.status == 201 and r.get("employee", "handle") == handle and r.get("employee", "account") == frm and r.headers.get("location") == f"/v1/employees/{emp_id}", r)
    r = await acall("GET", f"{U}/v1/employees/{handle}", K)
    e = r.get("employee", default={}) or {}
    by_id = await acall("GET", f"{U}/v1/employees/{emp_id}", K)
    check(f"{tag} 1: read back — GET by handle and by id give the same employee: on {frm}, idle, with the account's {len(FILES)} profile files", r.status == 200 and e.get("name") == name and e.get("account") == frm and e.get("has_account") is True and e.get("status") == "idle" and e.get("files") == len(FILES) and by_id.get("employee", "id") == emp_id == e.get("id"), r)

    r = await acall("POST", f"{U}/v1/employees/{handle}/sync", K)
    check(f"{tag} 2: POST …/sync backs the profile up — {len(FILES)} files, nothing changed since it was created", r.status == 200 and r.get("files") == len(FILES) and r.get("changed") is False, r)
    await app.seed(frm, files=[NEW_NOTE])  # Muse writes a new memory note on the account
    r = await acall("POST", f"{U}/v1/employees/{handle}/sync", K)
    snap = r.get("snapshot_id")
    check(f"{tag} 2: a note Muse wrote meanwhile is picked up by the next backup — changed, 1 file, {len(FILES) + 1} in all", r.status == 200 and r.get("changed") is True and r.get("changed_files") == 1 and r.get("files") == len(FILES) + 1 and bool(snap), r)
    ALL = FILES + [NEW_NOTE]
    r = await acall("GET", f"{U}/v1/employees/{handle}/files", K)
    listed = {f.get("path"): f for f in r.get("files", default=[])}
    check(f"{tag} 2: read back — GET …/files lists exactly the {len(ALL)} files with their sizes and hashes", r.status == 200 and sorted(listed) == sorted(f["path"] for f in ALL) and all(listed[f["path"]].get("sha256") == sha(f["text"]) and listed[f["path"]].get("bytes") == len(f["text"].encode()) for f in ALL if f["path"] in listed), r)
    r = await acall("GET", f"{U}/v1/employees/{handle}/snapshots", K)
    snaps = r.get("snapshots", default=[])
    check(f"{tag} 2: read back — GET …/snapshots has the new backup first, taken from {frm}, with {len(ALL)} files", r.status == 200 and len(snaps) >= 2 and snaps[0].get("id") == snap and snaps[0].get("files") == len(ALL) and snaps[0].get("account") == frm, r)

    r = await acall("GET", f"{U}/v1/employees/{handle}/files/IDENTITY.md", K)
    check(f"{tag} 3: GET …/files/IDENTITY.md returns the file's exact bytes, its hash as ETag, as Markdown", r.status == 200 and r.body == IDENTITY.encode() and r.headers.get("etag") == f'"{sha(IDENTITY)}"' and "markdown" in r.headers.get("content-type", ""), f"{r.status} {r.headers.get('content-type')} {r.headers.get('etag')}")
    deep = FILES[3]
    r = await acall("GET", f"{U}/v1/employees/{handle}/files/{deep['path']}", K)
    gone = await acall("GET", f"{U}/v1/employees/{handle}/files/khong-co.md", K)
    check(f"{tag} 3: a file in a skill's folder reads the same way; a path the profile does not hold is 404", r.status == 200 and r.body == deep["text"].encode() and problem(gone, 404, "not_found"), f"{r.status} / {gone}")

    task_body = {"employee": handle, "prompt": P1, "title": T1}
    r = await acall("POST", U + "/v1/tasks", K, task_body, {"Idempotency-Key": "e2e-rest-001"})
    code = r.get("task", "id") or ""
    check(f"{tag} 4: POST /v1/tasks gives the task — 201, Location and its code", r.status == 201 and re.fullmatch(r"V-\d{4,}", code) is not None and r.headers.get("location") == f"/v1/tasks/{code}" and r.get("task", "employee", "handle") == handle and r.get("task", "title") == T1, r)
    again = await acall("POST", U + "/v1/tasks", K, task_body, {"Idempotency-Key": "e2e-rest-001"})
    other = await acall("POST", U + "/v1/tasks", K, dict(task_body, prompt="Một việc khác hẳn."), {"Idempotency-Key": "e2e-rest-001"})
    check(f"TSK-07 REST: the same Idempotency-Key again answers the same task (200, Idempotent-Replayed); with other content it is 409 idempotency_conflict", again.status == 200 and again.headers.get("idempotent-replayed") == "true" and again.get("task", "id") == code and problem(other, 409, "idempotency_conflict"), f"{again} / {other}")

    w = await wait_task(app, K, code)
    check(f"{tag} 5: GET …/wait returns when the task is done (200, timed_out false)", w.status == 200 and w.get("timed_out") is False and w.get("task", "status") == "done", w)
    check(f"{tag} 6: the result is Muse's answer to exactly this prompt", w.get("task", "result", "text") == f"Trả lời: {P1}" and w.get("task", "result", "truncated") is False, w.get("task", "result"))
    r = await acall("GET", f"{U}/v1/tasks/{code}", K)
    t = r.get("task", default={}) or {}
    main_kinds = [k for k in kinds_of(t) if k in ("assigned", "started", "sent", "answered")]
    started = next((x.get("text", "") for x in t.get("events", []) if x.get("kind") == "started"), "")
    assigned = next((x.get("text", "") for x in t.get("events", []) if x.get("kind") == "assigned"), "")
    check(f"TSK-03 REST: the task ran on the employee's own account — the task and its turn name {frm}", t.get("account") == frm and len(t.get("turns", [])) == 1 and t["turns"][0].get("account") == frm and t["turns"][0].get("answer", {}).get("text") == f"Trả lời: {P1}", t.get("turns"))
    check(f"TSK-04 REST: the task's log reads assigned (by “E2E manager”) → started (on {frm}) → sent → answered, in that order, given once", r.status == 200 and main_kinds == ["assigned", "started", "sent", "answered"] and t.get("given_by") == "E2E manager" and "E2E manager" in assigned and frm in started, [f"{x.get('kind')}: {x.get('text')}" for x in t.get("events", [])])
    all_tasks = await acall("GET", U + "/v1/tasks", K)
    check(f"{tag} 6: read back — GET /v1/tasks holds this one task (the repeated request made no second)", all_tasks.status == 200 and [x.get("id") for x in all_tasks.get("tasks", default=[])] == [code], all_tasks)

    r = await acall("POST", f"{U}/v1/tasks/{code}/messages", K, {"message": F1})
    w = await wait_task(app, K, code)
    check(f"{tag} 7: POST …/messages continues the same task; the wait returns the new answer as turn 2", r.status == 200 and r.get("task", "id") == code and w.get("task", "status") == "done" and w.get("task", "turn_count") == 2 and w.get("task", "result", "text") == f"Trả lời: {F1}", f"{r} / {w}")
    r = await acall("GET", f"{U}/v1/tasks/{code}", K)
    turns = r.get("task", "turns", default=[])
    check(f"{tag} 7: read back — two turns, the second in the same conversation, the first answer still there", len(turns) == 2 and turns[1].get("new_conversation") is False and turns[1].get("message") == F1 and turns[0].get("answer", {}).get("text") == f"Trả lời: {P1}", turns)

    r = await acall("POST", f"{U}/v1/employees/{handle}/export-link", K)
    link = r.get("download_url") or ""
    left = 0
    try:
        left = (time.mktime(time.strptime((r.get("download_expires_at") or "")[:19], "%Y-%m-%dT%H:%M:%S")) - time.mktime(time.gmtime())) / 60
    except Exception:  # noqa: BLE001
        pass
    z = await acall("GET", link) if link.startswith(U) else R(0, {}, b"")
    minutes = F["facts"]["staff"]["exportLinkMinutes"]
    check(f"{tag} 8: POST …/export-link gives a signed link good for {minutes} minutes; the ZIP downloads without the key", r.status == 200 and r.get("files") == len(ALL) and minutes - 1 <= left <= minutes + 0.2 and z.status == 200 and z.body[:2] == b"PK" and "application/zip" in z.headers.get("content-type", ""), f"{r} / {z.status} / {left:.1f} min")
    names, manifest, same, note = [], {}, False, ""
    try:
        zf = zipfile.ZipFile(io.BytesIO(z.body))
        names = sorted(zf.namelist())
        raw = zf.read("employee.json")
        manifest = json.loads(raw)
        same = all(zf.read("files/" + f["path"]) == f["text"].encode() for f in ALL)
        note = "names an account" if any(a.encode() in raw for a in app.aliases) else ""
    except Exception as ex:  # noqa: BLE001
        note = repr(ex)
    want_manifest = sorted(({"path": f["path"], "sha256": sha(f["text"]), "size": len(f["text"].encode())} for f in ALL), key=lambda f: f["path"])
    check(f"{tag} 8: the ZIP is employee.json plus files/<path> — every file byte for byte, hashes listed, and no account name in it", names == sorted(["employee.json"] + ["files/" + f["path"] for f in ALL]) and same and not note and manifest.get("name") == name and manifest.get("handle") == handle and manifest.get("app") == "new-muse" and manifest.get("format") == 1 and sorted(manifest.get("files", []), key=lambda f: f["path"]) == want_manifest, f"{names} {note} {manifest}")
    keyed = await acall("GET", f"{U}/v1/employees/{handle}/export", K)
    bare = await acall("GET", f"{U}/v1/employees/{handle}/export")
    forged = await acall("GET", re.sub(r"sig=[^&]+", "sig=" + "0" * 64, link)) if link else R(0, {}, b"")
    check(f"{tag} 8: the same ZIP comes with the key; without key or signature it is 401, with a forged signature it is refused", keyed.status == 200 and keyed.body[:2] == b"PK" and bare.status == 401 and forged.status in (401, 403), f"{keyed.status} / {bare.status} / {forged.status}")
    out["zip"] = z.body if z.status == 200 else None

    r = await acall("POST", f"{U}/v1/employees/{handle}/account", K, {"account": to, "mode": "merge"})
    sw = r.get("swap", default={}) or {}
    check(f"{tag} 9: POST …/account moves the employee to loose account {to} (merge) — done", r.status == 200 and sw.get("status") == "done" and sw.get("mode") == "merge" and sw.get("from_account") == frm and sw.get("to_account") == to and r.get("employee", "account") == to, r)
    check(f"{tag} 9: {len(ALL)} files written and read back on {to} (none was there already), none of the account's own files deleted, its old note kept", sw.get("files_written") == len(ALL) and sw.get("files_deleted") == 0 and sw.get("files_matched") == 0 and sw.get("files_kept") == 1 and sw.get("error") is None, sw)
    got = await home(app, to, [f["path"] for f in ALL] + ["memory/cu.md", "ghi-chu/ngoai-ho-so.txt"])
    check(f"{tag} 9: read back from {to}'s home folder — every profile file is there as written; the old note and the file outside the profile are untouched", all(got.get(f["path"]) == f["text"] for f in ALL) and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"], {k: (v or "")[:40] for k, v in got.items()})
    r = await acall("GET", U + "/v1/accounts", K)
    check(f"{tag} 9: read back — {to} now works for the employee; {frm} is loose again", acc_of(r, to).get("employee", {}).get("handle") == handle and acc_of(r, to).get("available") is False and acc_of(r, frm).get("employee") is None and acc_of(r, frm).get("available") is True, r)

    r = await acall("POST", U + "/v1/tasks", K, {"employee": handle, "prompt": P2})
    code2 = r.get("task", "id") or ""
    w = await wait_task(app, K, code2)
    check(f"{tag} 10: a new task after the change is done on {to}", r.status == 201 and code2 != code and int(code2[2:] or 0) == int(code[2:] or 0) + 1 and w.get("task", "status") == "done" and w.get("task", "result", "text") == f"Trả lời: {P2}" and w.get("task", "account") == to, f"{r} / {w}")
    r = await acall("POST", f"{U}/v1/tasks/{code}/messages", K, {"message": F2})
    w = await wait_task(app, K, code)
    g = await acall("GET", f"{U}/v1/tasks/{code}", K)
    turns = g.get("task", "turns", default=[])
    carried = w.get("task", "result", "text") or ""
    check(f"TSK-08 REST: following up the first task after the change opens a new conversation on {to}, sends the app's summary of the earlier request with the new message, and says so in its log", r.status == 200 and w.get("task", "status") == "done" and len(turns) == 3 and turns[2].get("new_conversation") is True and turns[2].get("account") == to and turns[0].get("account") == frm and "new_conversation" in kinds_of(g.get("task")) and turns[2].get("message") == F2 and carried.startswith("Trả lời: " + CARRY_HEAD) and "Original request:" in carried and P1[:24] in carried, f"{[(x.get('account'), x.get('new_conversation')) for x in turns]} {kinds_of(g.get('task'))} / {carried!r}")

    r = await acall("GET", f"{U}/v1/employees/{handle}/swaps", K)
    last = (r.get("swaps", default=[]) or [{}])[0]
    check(f"SWP-11 REST: GET …/swaps tells the change — when, {frm} → {to}, merge, by hand, {len(ALL)} written / 0 deleted / 0 already there, done", r.status == 200 and last.get("id") == sw.get("id") and last.get("from_account") == frm and last.get("to_account") == to and last.get("mode") == "merge" and last.get("reason") == "manual" and last.get("reason_label") == "Tự tay" and last.get("status") == "done" and last.get("files_written") == len(ALL) and last.get("files_deleted") == 0 and last.get("files_matched") == 0 and bool(last.get("started_at")) and bool(last.get("ended_at")), r)
    r = await acall("GET", f"{U}/v1/tasks?employee={handle}", K)
    check(f"{tag} 11: GET /v1/tasks?employee= holds both tasks of the employee", r.status == 200 and sorted(x.get("id") for x in r.get("tasks", default=[])) == sorted([code, code2]), r)

    wrong = await acall("DELETE", f"{U}/v1/employees/{handle}?confirm_name=" + urllib.parse.quote("Không phải tên"), K)
    still = await acall("GET", f"{U}/v1/employees/{handle}", K)
    check(f"{tag} 12: DELETE with the wrong name is refused (400 confirmation_required) and deletes nothing", problem(wrong, 400, "confirmation_required") and still.status == 200, f"{wrong} / {still.status}")
    r = await acall("DELETE", f"{U}/v1/employees/{handle}", K, {"confirm_name": name})
    gone = await acall("GET", f"{U}/v1/employees/{handle}", K)
    kept = await acall("GET", f"{U}/v1/tasks/{code}", K)
    check(f"{tag} 12: DELETE with the exact name deletes the employee — then it is 404, while its finished task stays readable in the history under the name it was done with", r.status == 200 and r.get("deleted") is True and r.get("id") == emp_id and problem(gone, 404, "not_found") and kept.status == 200 and kept.get("task", "status") == "done" and kept.get("task", "employee", "name") == name and len(kept.get("task", "turns", default=[])) == 3, f"{r} / {gone} / {kept.status} {kept.get('task', 'status')} {kept.get('task', 'employee')}")
    r = await acall("GET", U + "/v1/accounts", K)
    got = await home(app, to, [f["path"] for f in ALL])
    check(f"{tag} 12: read back — {to} is loose again, and the files the employee wrote there stay (deleting an employee wipes no account)", acc_of(r, to).get("employee") is None and acc_of(r, to).get("available") is True and all(got.get(f["path"]) == f["text"] for f in ALL), r)
    return out


def fill(rest, handle, code):
    """A row of the operations table as a request on this run's employee and task."""
    method, path = rest.split(" ", 1)
    path = path.replace("{ref}", handle).replace("{code}", code).replace("{path}", "IDENTITY.md")
    return method, path.replace("/snapshots/{id}", "/snapshots/khong-co").replace("/swaps/{id}", "/swaps/khong-co")


async def rest_scopes(app, F):
    """AC-API-02/03 and AC-TSK-11 over REST, on an employee that stays for the rest of the run."""
    U, K, G, V = app.url, app.keys["staff"], app.keys["generate"], app.keys["read"]
    own = app.aliases[4]
    name, handle = "Trợ lý", "tro-ly"
    await app.seed(own, files=FILES2)
    made = await acall("POST", U + "/v1/employees", K, {"name": name, "description": "Trả lời khách và ghi chú", "account": own})
    g1 = await acall("POST", U + "/v1/tasks", G, {"employee": handle, "prompt": "Việc của agent."})
    s1 = await acall("POST", U + "/v1/tasks", K, {"employee": handle, "prompt": "Việc của người quản lý."})
    gcode, scode = g1.get("task", "id") or "", s1.get("task", "id") or ""
    gw_, sw_ = await wait_task(app, G, gcode), await wait_task(app, K, scode)
    check(f"setup: “{name}” works on {own}; one task given by the agent's key, one by the manager's, both done", made.status == 201 and made.get("employee", "handle") == handle and gw_.get("task", "status") == "done" and sw_.get("task", "status") == "done" and gw_.get("task", "given_by") == "E2E agent", f"{made.status} {g1} {s1}")
    before = await acall("GET", f"{U}/v1/employees/{handle}", K)

    ops = F["facts"]["staff"]["operations"]
    bad, asked = [], 0
    for op in ops:
        method, path = fill(op["rest"], handle, gcode)
        for scope, key in (("read", V), ("generate", G)):
            if RANK[scope] >= RANK[op["scope"]]:
                continue
            asked += 1
            r = await acall(method, U + path, key)
            if not problem(r, 403, "insufficient_scope"):
                bad.append(f"{scope} {op['rest']} → {r}")
    want = sum(1 for op in ops for s in ("read", "generate") if RANK[s] < RANK[op["scope"]])
    check(f"API-02 REST: every operation above a key's permission is refused with 403 insufficient_scope ({asked} calls: “View status” on the task and manager operations, “Create and cancel” on the manager operations)", asked == want and asked >= 30 and not bad, bad[:6])
    after = await acall("GET", f"{U}/v1/employees/{handle}", K)
    tasks = await acall("GET", U + "/v1/tasks?employee=" + handle, K)
    check("API-02 REST: none of the refused calls did anything — the employee, its account and its tasks are as before", after.get("employee", "version") == before.get("employee", "version") and after.get("employee", "account") == own and sorted(x.get("id") for x in tasks.get("tasks", default=[])) == sorted([gcode, scode]), f"{after.get('employee', 'version')} / {tasks}")
    nokey = await acall("GET", U + "/v1/employees")
    check("API-02 REST: without a key it is 401 invalid_api_key", problem(nokey, 401, "invalid_api_key"), nokey)

    seen = []
    for who, key in (("read", V), ("generate", G)):
        calls = [("GET", "/v1/employees"), ("GET", f"/v1/employees/{handle}"), ("GET", "/v1/tasks")]
        if who == "generate":
            calls += [("GET", f"/v1/tasks/{gcode}"), ("GET", f"/v1/tasks/{gcode}/wait?timeout=1")]
        for method, path in calls:
            r = await acall(method, U + path, key)
            if r.status != 200:
                seen.append(f"{who} {path} → {r.status}")
            if any(a.encode() in r.body for a in app.aliases):
                seen.append(f"{who} {path} names an account")
            for obj in [r.get("employee"), r.get("task")] + (r.get("employees", default=[]) or []) + (r.get("tasks", default=[]) or []):
                if isinstance(obj, dict) and "account" in obj:
                    seen.append(f"{who} {path} carries an account field")
    e_low = await acall("GET", f"{U}/v1/employees/{handle}", V)
    check("API-03 REST: employees and tasks answer a key without “Manage employees”, and nothing in those answers names an account — only “has an account”", not seen and e_low.get("employee", "has_account") is True, seen[:6])
    e_hi = await acall("GET", f"{U}/v1/employees/{handle}", K)
    t_hi = await acall("GET", f"{U}/v1/tasks/{gcode}", K)
    check(f"API-03 REST: the same calls with “Manage employees” do name the account ({own})", e_hi.get("employee", "account") == own and t_hi.get("task", "account") == own, f"{e_hi.get('employee', 'account')} / {t_hi.get('task', 'account')}")

    mine = await acall("GET", U + "/v1/tasks", G)
    hidden = await acall("GET", f"{U}/v1/tasks/{scode}", G)
    never = await acall("GET", f"{U}/v1/tasks/V-9999", G)
    poke = [await acall("POST", f"{U}/v1/tasks/{scode}/messages", G, {"message": "Chen vào."}), await acall("POST", f"{U}/v1/tasks/{scode}/cancel", G), await acall("GET", f"{U}/v1/tasks/{scode}/wait?timeout=1", G)]
    check("TSK-11 REST: a key sees only the tasks it gave; another key's task is 404, worded exactly like a code that does not exist — to read, to follow up, to cancel and to wait", [x.get("id") for x in mine.get("tasks", default=[])] == [gcode] and problem(hidden, 404, "not_found") and problem(never, 404, "not_found") and hidden.get("detail") == never.get("detail") and all(problem(p, 404, "not_found") for p in poke), f"{mine} / {hidden} / {never} / {[p.status for p in poke]}")
    viewer = await acall("GET", U + "/v1/tasks", V)
    everyone = await acall("GET", U + "/v1/tasks", K)
    check("TSK-11 REST: a “View status” key, which gives no tasks, sees none; “Manage employees” sees all", viewer.status == 200 and viewer.get("tasks") == [] and {gcode, scode} <= {x.get("id") for x in everyone.get("tasks", default=[])}, f"{viewer} / {everyone.status}")
    untouched = await acall("GET", f"{U}/v1/tasks/{scode}", K)
    check("TSK-11 REST: the manager's task is untouched by those attempts — still one turn, done", untouched.get("task", "turn_count") == 1 and untouched.get("task", "status") == "done", untouched)
    return {"handle": handle, "name": name, "own": own, "gcode": gcode, "scode": scode}


async def rest_extras(app, F, ctx, zip_bytes):
    """The rows of the operations table the chain does not reach, the waits, and a change of account that fails."""
    U, K, G = app.url, app.keys["staff"], app.keys["generate"]
    handle, own = ctx["handle"], ctx["own"]
    S = F["facts"]["staff"]

    r = await acall("PATCH", f"{U}/v1/employees/{handle}", K, {"description": "Trả lời khách, ghi chú và nhắc việc"})
    back = await acall("GET", f"{U}/v1/employees/{handle}", K)
    check("API-01 REST: PATCH /v1/employees/{ref} changes the description; read back", r.status == 200 and back.get("employee", "description") == "Trả lời khách, ghi chú và nhắc việc" and back.get("employee", "handle") == handle, r)

    snaps = (await acall("GET", f"{U}/v1/employees/{handle}/snapshots", K)).get("snapshots", default=[])
    new_memory = "# Memory\n\n- Khách muốn nhận báo giá trước 9 giờ.\n"
    r = await acall("PUT", f"{U}/v1/employees/{handle}/files/MEMORY.md", K, data=new_memory.encode(), headers={"Content-Type": "text/markdown"})
    back = await acall("GET", f"{U}/v1/employees/{handle}/files/MEMORY.md", K)
    on_muse = await home(app, own, ["MEMORY.md"])
    check(f"API-01 REST: PUT …/files/MEMORY.md stores the new text — read back from the app and from {own}'s home folder", r.status == 200 and r.get("file", "sha256") == sha(new_memory) and back.body == new_memory.encode() and on_muse.get("MEMORY.md") == new_memory, f"{r} / {on_muse}")
    first = snaps[-1].get("id") if snaps else "khong-co"
    r = await acall("POST", f"{U}/v1/employees/{handle}/snapshots/{first}/restore", K)
    back = await acall("GET", f"{U}/v1/employees/{handle}/files/MEMORY.md", K)
    on_muse = await home(app, own, ["MEMORY.md"])
    check("API-01 REST: POST …/snapshots/{id}/restore puts the first backup back — MEMORY.md is the old text again, in the app and on the account", r.status == 200 and back.body == FILES2[2]["text"].encode() and on_muse.get("MEMORY.md") == FILES2[2]["text"], f"{r} / {on_muse}")

    # AC-TSK-12 — the wait, on a Muse that takes six seconds to answer.
    await app.gw(own, completeMs=6000)
    slow = await acall("POST", U + "/v1/tasks", G, {"employee": handle, "prompt": "Một việc mất vài giây."})
    code = slow.get("task", "id") or ""
    t0 = time.time()
    w1 = await wait_task(app, G, code, 1)
    took1 = time.time() - t0
    w2 = await wait_task(app, G, code, 60)
    took2 = time.time() - t0
    t1 = time.time()
    w3 = await wait_task(app, G, code, 60)
    took3 = time.time() - t1
    too_long = await acall("GET", f"{U}/v1/tasks/{code}/wait?timeout={S['waitMaxSeconds'] + 1}", G)
    check(f"TSK-12 REST: …/wait?timeout=1 on a running task answers after about a second — 200, timed_out true, the task as it is now", w1.status == 200 and w1.get("timed_out") is True and w1.get("task", "status") in ("queued", "running") and 0.8 <= took1 <= 3.5, f"{w1} in {took1:.1f}s")
    check(f"TSK-12 REST: …/wait?timeout=60 returns as soon as the task ends (not after 60 s); on a finished task at once; timeout above {S['waitMaxSeconds']} is 400", w2.get("timed_out") is False and w2.get("task", "status") == "done" and 3 <= took2 <= 20 and w3.get("task", "status") == "done" and took3 < 2 and problem(too_long, 400, "invalid_request"), f"{took2:.1f}s / {took3:.1f}s / {too_long}")

    victim = await acall("POST", U + "/v1/tasks", G, {"employee": handle, "prompt": "Việc sẽ bị huỷ."})
    vcode = victim.get("task", "id") or ""
    running = await wait_until(lambda: call("GET", f"{U}/v1/tasks/{vcode}", G).get("task", "status") == "running", 10)
    r = await acall("POST", f"{U}/v1/tasks/{vcode}/cancel", G)
    twice = await acall("POST", f"{U}/v1/tasks/{vcode}/cancel", G)
    check("API-01 REST: POST …/cancel stops a running task (cancelled); cancelling it again is 409", bool(running) and r.status == 200 and r.get("task", "status") == "cancelled" and twice.status == 409, f"{r} / {twice}")
    await app.gw(own, completeMs=20)
    r = await acall("POST", f"{U}/v1/tasks/{vcode}/rerun", G)
    w = await wait_task(app, G, vcode)
    check("API-01 REST: POST …/rerun sends the cancelled task's message again; it ends done with Muse's answer", r.status == 200 and w.get("task", "status") == "done" and w.get("task", "result", "text") == "Trả lời: Việc sẽ bị huỷ." and "rerun" in kinds_of((await acall("GET", f"{U}/v1/tasks/{vcode}", G)).get("task")), f"{r} / {w}")

    en = await acall("GET", f"{U}/v1/employees/khong-co", K, headers={"Accept-Language": "en"})
    vi = await acall("GET", f"{U}/v1/employees/khong-co", K, headers={"Accept-Language": "vi"})
    check("API-05 REST: a refusal is application/problem+json, worded in the caller's language (Accept-Language en / vi)", problem(en, 404, "not_found") and problem(vi, 404, "not_found") and vi.get("detail") == "Không còn nhân viên này" and en.get("detail") not in (None, "", vi.get("detail")) and re.search(r"[A-Za-z]", en.get("detail") or "") and not re.search(r"[ôơưăâêđ]", en.get("detail") or ""), f"{en} / {vi}")

    # Import, first account, a write Muse refuses → “Thử lại”, taking the account away.
    spare = app.aliases[5]
    await app.seed(spare, files=DEST_OWN)
    r = await acall("POST", U + "/v1/employees/import?name=" + urllib.parse.quote("Bản sao"), K, data=zip_bytes or b"", headers={"Content-Type": "application/zip"})
    copy = r.get("employee", "handle") or "ban-sao"
    check("API-01 REST: POST /v1/employees/import makes “Bản sao” from the exported ZIP — 201, six files, no account yet", r.status == 201 and r.get("employee", "name") == "Bản sao" and r.get("employee", "files") == len(FILES) + 1 and r.get("employee", "account") is None and r.get("employee", "has_account") is False and r.get("employee", "status") == "needs_account", r)
    await app.seed(spare, faults=[{"route": "write", "path": "IDENTITY.md", "status": 403, "times": 1}])
    r = await acall("POST", f"{U}/v1/employees/{copy}/account", K, {"account": spare})
    sw = r.get("swap", default={}) or {}
    check(f"API-01 REST: a first account whose write Muse refuses — POST …/account answers the change as failed at “Ghi tệp”, with the file; the employee still has no account", r.status == 200 and sw.get("status") == "failed" and sw.get("reason") == "attach" and sw.get("step") == 4 and sw.get("step_label") == "Ghi tệp" and (sw.get("error") or {}).get("path") == "IDENTITY.md" and r.get("employee", "account") is None, r)
    r = await acall("POST", f"{U}/v1/employees/{copy}/swaps/{sw.get('id')}/retry", K)
    sw2 = r.get("swap", default={}) or {}
    got = await home(app, spare, ["IDENTITY.md", "memory/cu.md", "ghi-chu/ngoai-ho-so.txt"])
    check(f"API-01 REST: POST …/swaps/{{id}}/retry finishes it — done, the employee is on {spare}, IDENTITY.md is there, the account's own note and outside file are untouched", r.status == 200 and sw2.get("id") == sw.get("id") and sw2.get("status") == "done" and sw2.get("error") is None and r.get("employee", "account") == spare and got.get("IDENTITY.md") == IDENTITY and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"], f"{r} / {got}")
    wrong = await acall("POST", f"{U}/v1/employees/{handle}/swaps/{sw.get('id')}/retry", K)
    check("API-01 REST: another employee's change of account is 404 under this employee — an id never reaches someone else's record", problem(wrong, 404, "not_found"), wrong)
    r = await acall("DELETE", f"{U}/v1/employees/{copy}/account", K)
    accs = await acall("GET", U + "/v1/accounts", K)
    check(f"API-01 REST: DELETE …/account takes the account away — the employee needs an account, {spare} is loose again", r.status == 200 and r.get("employee", "account") is None and r.get("employee", "status") == "needs_account" and acc_of(accs, spare).get("employee") is None and acc_of(accs, spare).get("available") is True, r)

    # A change that fails after the files were written (the read-back is refused) → “Hoàn tác”.
    # The first read of the note is the check right after its own write (let through); the next three are the
    # read-back of step ⑤ and the app's two further tries, so the refusal outlasts them.
    dest = app.aliases[6]
    await app.seed(dest, files=DEST_OWN)
    await app.seed(dest, faults=[{"route": "raw", "path": "memory/2026-12-01.md", "status": 403, "skip": 1, "times": 3}])
    r = await acall("POST", f"{U}/v1/employees/{handle}/account", K, {"account": dest, "mode": "merge"})
    sw = r.get("swap", default={}) or {}
    mid = await home(app, dest, ["SOUL.md", "memory/2026-12-01.md"])
    check(f"API-01 REST: a change to {dest} whose read-back Muse refuses is answered as failed at “Đọc lại”, after the files were written", r.status == 200 and sw.get("status") == "failed" and sw.get("step") == 5 and (sw.get("error") or {}).get("path") == "memory/2026-12-01.md" and mid.get("SOUL.md") == FILES2[1]["text"] and mid.get("memory/2026-12-01.md") == FILES2[4]["text"], f"{r} / {mid}")
    r = await acall("POST", f"{U}/v1/employees/{handle}/swaps/{sw.get('id')}/undo", K)
    un = r.get("swap", default={}) or {}
    got = await home(app, dest, ["SOUL.md", "memory/cu.md", "memory/2026-12-01.md", "ghi-chu/ngoai-ho-so.txt", "IDENTITY.md"])
    accs = await acall("GET", U + "/v1/accounts", K)
    check(f"API-01 REST: POST …/swaps/{{id}}/undo puts {dest} back as it was — its own voice and note restored, what the change added to memory gone, the outside file untouched; the employee is back on {own}, idle", r.status == 200 and un.get("status") == "undone" and bool(un.get("undone_at")) and r.get("employee", "account") == own and r.get("employee", "status") == "idle" and got.get("SOUL.md") == DEST_OWN[0]["text"] and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("memory/2026-12-01.md") is None and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"] and acc_of(accs, dest).get("employee") is None, f"{r} / {got}")
    hist = (await acall("GET", f"{U}/v1/employees/{handle}/swaps", K)).get("swaps", default=[])
    check("SWP-11 REST: the history keeps the change that was undone — to whom, merge, by hand, failed at which file, undone when", bool(hist) and hist[0].get("id") == sw.get("id") and hist[0].get("status") == "undone" and hist[0].get("to_account") == dest and hist[0].get("from_account") == own and hist[0].get("reason") == "manual" and bool(hist[0].get("undone_at")), hist[:1])
    w = await acall("POST", U + "/v1/tasks", K, {"employee": handle, "prompt": "Sau khi hoàn tác."})
    w = await wait_task(app, K, w.get("task", "id") or "")
    check(f"SWP-11 REST: after the undo the employee works again, on {own}", w.get("task", "status") == "done" and w.get("task", "account") == own, w)

    spec = await acall("GET", U + "/v1/openapi.json")
    paths = spec.get("paths", default={}) or {}
    missing = [op["rest"] for op in S["operations"] if op["rest"].split(" ", 1)[0].lower() not in (paths.get(op["rest"].split(" ", 1)[1]) or {})]
    check(f"API-01 REST: /v1/openapi.json describes every one of the {len(S['operations'])} employee and task operations", spec.status == 200 and not missing, missing)
    silent = sorted(op["rest"] for op in S["operations"] if op["rest"] not in ANSWERED)
    check(f"API-01 REST: every one of the {len(S['operations'])} operations answered 2xx at least once in this run", not silent, silent)
    return {"copy": copy}


# ------------------------------------------------------------------------------------------------ the MCP halves
IDENTITY3 = "# Dựng phim\n\nTôi cắt ghép cảnh và chọn nhạc nền.\n"
FILES3 = [dict(f, text=IDENTITY3) if f["path"] == "IDENTITY.md" else f for f in FILES]
MCP_TOOLS = set()


def take_tools(path):
    """The tools one SDK run got an answer from (it writes their names when it ends)."""
    try:
        MCP_TOOLS.update(json.loads(Path(path).read_text()))
    except Exception:  # noqa: BLE001
        pass


async def mcp_chain(app, F):
    tag = "API-08 MCP"
    U, K = app.url, app.keys["staff"]
    frm, to = app.aliases[2], app.aliases[3]
    name, handle = "Thiết kế", "thiet-ke"
    await app.seed(frm, files=FILES2)
    await app.seed(to, files=DEST_OWN)
    zip_out, state_out, tools_out = WORK / "mcp-chain.zip", WORK / "mcp-chain.json", WORK / "tools-chain.json"
    for f in (zip_out, state_out, tools_out):
        f.unlink(missing_ok=True)
    await asyncio.to_thread(app.node, "chain", {
        "employee": {"name": name, "handle": handle, "description": "Dựng bố cục và chọn màu", "from": frm, "to": to, "identity": IDENTITY2},
        "files": FILES2, "prompt1": P1, "title1": T1, "requestId": "e2e-mcp-001", "followUp": F1, "prompt2": P2,
        "zipOut": str(zip_out), "stateOut": str(state_out), "toolsOut": str(tools_out),
    })
    take_tools(tools_out)
    names, same, manifest = [], False, {}
    try:
        zf = zipfile.ZipFile(zip_out)
        names = sorted(zf.namelist())
        raw = zf.read("employee.json")
        manifest = json.loads(raw)
        same = all(zf.read("files/" + f["path"]) == f["text"].encode() for f in FILES2) and not any(a.encode() in raw for a in app.aliases)
    except Exception as ex:  # noqa: BLE001
        names = [repr(ex)]
    check(f"{tag} 8: read back — the ZIP the link gave is employee.json plus every profile file byte for byte, with no account name in it", names == sorted(["employee.json"] + ["files/" + f["path"] for f in FILES2]) and same and manifest.get("handle") == handle and manifest.get("name") == name, f"{names} {manifest}")
    got = await home(app, to, PATHS + ["memory/cu.md", "ghi-chu/ngoai-ho-so.txt"])
    check(f"{tag} 9: read back from {to}'s home folder — the profile is there as written; the account's old note and the file outside the profile are untouched", all(got.get(f["path"]) == f["text"] for f in FILES2) and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"], {k: (v or "")[:40] for k, v in got.items()})
    state = {}
    try:
        state = json.loads(state_out.read_text())
    except Exception:  # noqa: BLE001
        pass
    e = await acall("GET", f"{U}/v1/employees/{handle}", K)
    t1 = await acall("GET", f"{U}/v1/tasks/{state.get('code', 'V-0')}", K)
    t2 = await acall("GET", f"{U}/v1/tasks/{state.get('code2', 'V-0')}", K)
    accs = await acall("GET", U + "/v1/accounts", K)
    check(f"{tag} 12: read back over REST — the employee is gone, both its finished tasks stay in the history under its name; {frm} and {to} are loose", bool(state.get("code")) and bool(state.get("code2")) and problem(e, 404, "not_found") and all(t.status == 200 and t.get("task", "status") == "done" and t.get("task", "employee", "name") == name for t in (t1, t2)) and acc_of(accs, frm).get("available") is True and acc_of(accs, to).get("available") is True, f"{state} / {e.status} {t1.status} {t2.status}")


async def mcp_scopes(app, F, ctx):
    U, K = app.url, app.keys["staff"]
    tools_out = WORK / "tools-scopes.json"
    tools_out.unlink(missing_ok=True)
    before = await acall("GET", f"{U}/v1/employees/{ctx['handle']}", K)
    await asyncio.to_thread(app.node, "scopes", {
        "tools": F["tools"], "handle": ctx["handle"], "name": ctx["name"], "account": ctx["own"], "aliases": app.aliases,
        "task": ctx["gcode"], "otherTask": ctx["scode"], "ownTasks": [ctx["gcode"]], "toolsOut": str(tools_out),
    })
    take_tools(tools_out)
    after = await acall("GET", f"{U}/v1/employees/{ctx['handle']}", K)
    check("API-02 MCP: none of the refused calls did anything — the employee is still there, unchanged, on its account", after.status == 200 and after.get("employee", "version") == before.get("employee", "version") and after.get("employee", "account") == ctx["own"], after)


async def mcp_extras(app, F, ctx):
    U, K = app.url, app.keys["staff"]
    frm, retry_to, undo_to = app.aliases[8], app.aliases[9], app.aliases[10]
    name, handle = "Dựng phim", "dung-phim"
    note = {"path": "memory/mcp.md", "text": "Ghi chú thêm qua MCP.\n"}
    await app.seed(frm, files=FILES3)
    await app.seed(retry_to, files=DEST_OWN)
    await app.seed(retry_to, faults=[{"route": "write", "path": "IDENTITY.md", "status": 403, "times": 1}])
    await app.seed(undo_to, files=DEST_OWN)
    await app.seed(undo_to, faults=[{"route": "raw", "path": "memory/2026-12-01.md", "status": 403, "skip": 1, "times": 3}])
    await app.gw(frm, completeMs=5000)
    tools_out = WORK / "tools-extras.json"
    tools_out.unlink(missing_ok=True)
    await asyncio.to_thread(app.node, "extras", {
        "employee": {"name": name, "handle": handle, "description": "Cắt ghép video", "description2": "Cắt ghép video và chọn nhạc", "from": frm, "retryTo": retry_to, "undoTo": undo_to, "memory": FILES3[2]["text"], "newMemory": "# Memory\n\n- Khách thích nhạc nền nhẹ.\n", "note": note},
        "known": {"handle": ctx["handle"], "account": ctx["own"]},
        "slowPrompt": "Chọn nhạc cho cảnh mở đầu.", "afterPrompt": "Xuất bản nháp đầu tiên.", "toolsOut": str(tools_out),
    })
    take_tools(tools_out)
    await app.gw(frm, completeMs=20)
    got = await home(app, retry_to, ["IDENTITY.md", "MEMORY.md", note["path"], "memory/cu.md", "ghi-chu/ngoai-ho-so.txt"])
    check(f"API-01 MCP: read back from {retry_to}'s home folder — after the retry the profile is there (the restored memory, the new note); the account's old note and outside file are untouched", got.get("IDENTITY.md") == IDENTITY3 and got.get("MEMORY.md") == FILES3[2]["text"] and got.get(note["path"]) == note["text"] and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"], {k: (v or "")[:40] for k, v in got.items()})
    got = await home(app, undo_to, ["IDENTITY.md", "SOUL.md", "memory/cu.md", "memory/2026-12-01.md", note["path"], "ghi-chu/ngoai-ho-so.txt"])
    check(f"API-01 MCP: read back from {undo_to}'s home folder — the undo gave it back its own voice and note and took away what the change had added to memory; the identity file it did not have before stays (the app never deletes a home file), the outside file untouched", got.get("SOUL.md") == DEST_OWN[0]["text"] and got.get("memory/cu.md") == DEST_OWN[1]["text"] and got.get("IDENTITY.md") == IDENTITY3 and got.get("memory/2026-12-01.md") is None and got.get(note["path"]) is None and got.get("ghi-chu/ngoai-ho-so.txt") == DEST_OWN[2]["text"], {k: (v or "")[:40] for k, v in got.items()})
    accs = await acall("GET", U + "/v1/accounts", K)
    gone = await acall("GET", f"{U}/v1/employees/{handle}", K)
    check(f"API-01 MCP: read back over REST — “{name}” is gone and {frm}, {retry_to}, {undo_to} are loose", problem(gone, 404, "not_found") and all(acc_of(accs, a).get("employee") is None and acc_of(accs, a).get("available") is True for a in (frm, retry_to, undo_to)), f"{gone.status} / {accs}")
    want = sorted(t["name"] for t in F["tools"])
    check(f"API-01 MCP: every one of the {len(want)} employee and task tools answered at least once in this run", set(want) <= MCP_TOOLS, sorted(set(want) - MCP_TOOLS))


# ------------------------------------------------------------------------------------------------ the command line
CLI_SEEN = []  # everything the command line wrote, to look for a key in afterwards
CLI_OK = set()  # commands that ended with exit code 0 at least once


class Ran:
    def __init__(self, rc, out, err):
        self.rc, self.out, self.err = rc, out, err

    def json(self):
        try:
            return json.loads(self.out)
        except Exception:  # noqa: BLE001
            return {}

    def __str__(self):
        out = self.out if isinstance(self.out, str) else f"<{len(self.out)} bytes>"
        return f"exit {self.rc} | {out[:300]} | {self.err[:300]}"


def cli(app, *args, key=None, stdin=None, url=None, env=None, binary=False, timeout=180):
    """Runs `new-muse` the way the installed app does: new-muse.mjs on the app's own runtime, in a home folder of its own."""
    home_dir = WORK / "cli-home"
    e = {k: v for k, v in base_env().items() if not k.startswith(("NEW_MUSE_", "LC_")) and k != "LANGUAGE"}
    e.update({"ELECTRON_RUN_AS_NODE": "1", "HOME": str(home_dir), "XDG_CONFIG_HOME": str(home_dir / ".config"), "LANG": "en_US.UTF-8", "NO_COLOR": "1"})
    if url is not False:
        e["NEW_MUSE_URL"] = url or app.url
    if key:
        e["NEW_MUSE_KEY"] = key
    e.update(env or {})
    try:
        r = subprocess.run([str(ELECTRON), str(ROOT / "cli/new-muse.mjs"), *args], cwd=str(WORK / "cli"), env=e, input=None if stdin is None else stdin.encode(), capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return Ran(-1, b"" if binary else "", "timed out")
    err = r.stderr.decode("utf-8", "replace")
    CLI_SEEN.append(r.stdout.decode("utf-8", "replace") + "\n" + err)
    if r.returncode == 0 and args and not args[0].startswith("-"):
        CLI_OK.add(args[0])
    return Ran(r.returncode, r.stdout if binary else r.stdout.decode("utf-8", "replace"), err)


async def cli_phase(app, F, ctx):
    tag = "API-06 CLI"
    U, K, G, V = app.url, app.keys["staff"], app.keys["generate"], app.keys["read"]
    handle, name, own = ctx["handle"], ctx["name"], ctx["own"]
    S = F["facts"]["staff"]
    shutil.rmtree(WORK / "cli-home", ignore_errors=True)
    shutil.rmtree(WORK / "cli", ignore_errors=True)
    (WORK / "cli-home").mkdir(parents=True)
    (WORK / "cli").mkdir(parents=True)

    def run(*a, **k):
        return asyncio.to_thread(cli, app, *a, **k)

    pkg = json.loads((ROOT / "package.json").read_text())["version"]
    v, h = await run("--version"), await run("help")
    missing = [c for c in S["cliCommands"] if not re.search(rf"^\s+{c}\b", h.out, re.M)]
    check(f"{tag}: run by the app's own program, `new-muse --version` names this build ({pkg}) and `help` lists all {len(S['cliCommands'])} commands and the five exit codes", v.rc == 0 and pkg in v.out and h.rc == 0 and not missing and all(f"{n} " in h.out for n in "01234") and "Exit codes" in h.out, f"{v} / missing {missing}")

    st, stj = await run("status", key=K), await run("status", "--json", key=K)
    j = stj.json()
    check(f"{tag}: `status` shows the app's address, the key's name and permission, accounts and employees; `--json` gives the same as data", st.rc == 0 and U in st.out and "E2E manager" in st.out and stj.rc == 0 and (j.get("status", {}).get("key") or {}).get("scope") == "staff" and any(x.get("handle") == handle for x in j.get("employees") or []), f"{st}")

    el, elg, elj = await run("employees", key=K), await run("employees", key=G), await run("employees", "--json", key=G)
    mine = next((x for x in elj.json().get("employees", []) if x.get("handle") == handle), {})
    check(f"{tag}: `employees` lists “{name}” with its account for a manager's key; for an agent's key no account is named anywhere, only that it has one", el.rc == 0 and handle in el.out and name in el.out and own in el.out and elg.rc == 0 and handle in elg.out and not any(a in elg.out + elg.err + elj.out for a in app.aliases) and mine.get("has_account") is True and "account" not in mine, f"{el} / {elg}")
    e1, e2 = await run("employee", handle, "--json", key=K), await run("employee", name, key=K)
    check(f"{tag}: `employee` finds it by handle and by its exact name", e1.rc == 0 and e1.json().get("employee", {}).get("account") == own and e2.rc == 0 and f"{name} ({handle})" in e2.out and own in e2.out, f"{e1} / {e2}")

    cp, ctitle = "Viết lời chào cho bản tin sáng.", "Việc từ dòng lệnh"
    a1 = await run("assign", handle, cp, "--title", ctitle, "--request-id", "cli-e2e-1", key=G)
    code = a1.out.strip()
    a2 = await run("assign", handle, cp, "--title", ctitle, "--request-id", "cli-e2e-1", "--json", key=G)
    check(f"{tag}: `assign` prints only the task's code; the same --request-id again gives the same task, not a second one", a1.rc == 0 and re.fullmatch(r"V-\d{4,}", code) is not None and a2.rc == 0 and a2.json().get("task", {}).get("id") == code, f"{a1} / {a2}")
    w, wj, t = await run("wait", code, key=G), await run("wait", code, "--json", key=G), await run("task", code, key=G)
    check(f"{tag}: `wait` prints Muse's answer and ends 0; `task` shows the message, the answer and the history", w.rc == 0 and w.out.strip() == f"Trả lời: {cp}" and wj.json().get("timed_out") is False and wj.json().get("task", {}).get("status") == "done" and t.rc == 0 and f"[1] ▸ {cp}" in t.out and f"[1] ◂ Trả lời: {cp}" in t.out and ctitle in t.out, f"{w} / {t}")
    text = 'Dòng một "trong ngoặc" & $HOME\nDòng hai — có dấu gạch.'
    s1 = await run("assign", handle, "-", "--wait", key=G, stdin=text + "\n")
    s2 = await run("assign", handle, "--wait", "--", "-5 độ là lạnh.", key=G)
    s3 = await run("assign", handle, "-5 độ là lạnh.", key=G)
    check(f"{tag}: `-` reads the task from standard input (quotes, an ampersand, two lines arrive unchanged) and --wait prints the answer; text that starts with a dash goes after `--`, and without it is a usage error (1)", s1.rc == 0 and s1.out.strip() == f"Trả lời: {text}" and s2.rc == 0 and s2.out.strip() == "Trả lời: -5 độ là lạnh." and s3.rc == 1, f"{s1} / {s2} / {s3}")
    rp = await run("reply", code, "Thêm một câu chúc.", "--wait", "--json", key=G)
    check(f"{tag}: `reply --wait` continues the same task and returns the new answer as turn 2", rp.rc == 0 and rp.json().get("task", {}).get("id") == code and rp.json().get("task", {}).get("turn_count") == 2 and (rp.json().get("task", {}).get("result") or {}).get("text") == "Trả lời: Thêm một câu chúc.", rp)

    await app.gw(own, completeMs=6000)
    t0 = time.time()
    sl = await run("assign", handle, "Việc chậm từ dòng lệnh.", "--wait", "--timeout", "1", "--json", key=G)
    took = time.time() - t0
    slow = sl.json().get("task", {}).get("id") or "V-0"
    sl2 = await run("wait", slow, "--timeout", "1", key=G)
    check(f"{tag}: on a Muse that takes six seconds, `assign --wait --timeout 1` and `wait --timeout 1` end with exit code 4 after about a second — the task is still going and is named", sl.rc == 4 and sl.json().get("timed_out") is True and sl.json().get("task", {}).get("status") in ("queued", "running") and took < 5.5 and sl2.rc == 4 and slow in sl2.err, f"{sl} in {took:.1f}s / {sl2}")
    cn, w3, cn2 = await run("cancel", slow, key=G), await run("wait", slow, key=G), await run("cancel", slow, key=G)
    check(f"{tag}: `cancel` stops it (0); `wait` on the cancelled task ends 3; cancelling again is refused (1)", cn.rc == 0 and slow in cn.out and w3.rc == 3 and cn2.rc == 1, f"{cn} / {w3} / {cn2}")
    await app.gw(own, completeMs=20)
    rr = await run("rerun", slow, "--wait", key=G)
    check(f"{tag}: `rerun --wait` sends the cancelled task's message again and prints the answer (0)", rr.rc == 0 and rr.out.strip() == "Trả lời: Việc chậm từ dòng lệnh.", rr)

    tl_, tj, tb = await run("tasks", "--employee", handle, "--limit", "2", key=G), await run("tasks", "--status", "done", "--json", key=G), await run("tasks", "--limit", "0", key=G)
    done = tj.json().get("tasks", [])
    check(f"{tag}: `tasks --employee --limit 2` shows two tasks and says there are more; `--status done --json` holds only finished ones; `--limit 0` is a usage error (1)", tl_.rc == 0 and len(set(re.findall(r"\bV-\d{4,}\b", tl_.out))) == 2 and re.search(r"V-\d{4,}", tl_.err) is not None and tj.rc == 0 and len(done) >= 3 and all(x.get("status") == "done" for x in done) and tb.rc == 1, f"{tl_} / {tb}")

    sy, fl = await run("sync", handle, key=K), await run("files", handle, key=K)
    ct, cj, cg = await run("cat", handle, "IDENTITY.md", key=K, binary=True), await run("cat", handle, "IDENTITY.md", "--json", key=K), await run("cat", handle, "IDENTITY.md", key=G)
    check(f"{tag}: `sync` backs up, `files` lists the profile, `cat` prints IDENTITY.md byte for byte (and as data with its hash); an agent's key is refused (1)", sy.rc == 0 and fl.rc == 0 and all(x in fl.out for x in PATHS) and ct.rc == 0 and ct.out == IDENTITY2.encode() and cj.json().get("file", {}).get("sha256") == sha(IDENTITY2) and cj.json().get("file", {}).get("text") == IDENTITY2 and cg.rc == 1, f"{sy} / {fl} / {cg}")

    zp = WORK / "cli" / "tro-ly.zip"
    ex, ex2, ex3 = await run("export", handle, "-o", str(zp), key=K), await run("export", handle, "-o", str(zp), key=K), await run("export", handle, "-o", str(zp), "--force", key=K)
    ex4 = await run("export", handle, "-o", "-", key=K, binary=True)
    piped = []
    try:
        piped = sorted(zipfile.ZipFile(io.BytesIO(ex4.out)).namelist())
    except Exception as x:  # noqa: BLE001
        piped = [repr(x)]
    check(f"{tag}: `export -o file` writes the ZIP and prints its path; it does not overwrite without --force (1); `-o -` puts the ZIP and nothing else on standard output", ex.rc == 0 and ex.out.strip() == str(zp) and zp.exists() and zp.read_bytes()[:2] == b"PK" and ex2.rc == 1 and ex3.rc == 0 and ex4.rc == 0 and "employee.json" in piped and "files/IDENTITY.md" in piped, f"{ex} / {ex2} / {piped[:3]}")
    im, nf = await run("import", str(zp), "--name", "Bản sao CLI", "--json", key=K), await run("import", str(WORK / "cli" / "khong-co.zip"), key=K)
    copy = im.json().get("employee", {}).get("handle") or "ban-sao-cli"
    check(f"{tag}: `import file --name` makes a new employee from the ZIP, without an account; a file that is not there is a usage error (1)", im.rc == 0 and im.json().get("employee", {}).get("name") == "Bản sao CLI" and im.json().get("employee", {}).get("account") is None and nf.rc == 1, f"{im} / {nf}")

    spare, refusing = app.aliases[7], app.aliases[11]
    await app.seed(spare, files=DEST_OWN)
    await app.seed(refusing, files=DEST_OWN)
    await app.seed(refusing, faults=[{"route": "write", "path": "IDENTITY.md", "status": 403, "times": 1}])
    ac, acg = await run("accounts", key=K), await run("accounts", key=G)
    check(f"{tag}: `accounts` shows who each account works for; an agent's key is refused (1)", ac.rc == 0 and own in ac.out and f"{name} ({handle})" in ac.out and spare in ac.out and acg.rc == 1, f"{ac} / {acg}")
    sw = await run("swap", copy, "--to", spare, key=K)
    on = await acall("GET", f"{U}/v1/employees/{copy}", K)
    check(f"{tag}: `swap --to` gives “Bản sao CLI” its account (0); read back over REST it is on {spare}", sw.rc == 0 and spare in sw.out and on.get("employee", "account") == spare, f"{sw} / {on}")
    sf = await run("swap", copy, "--to", refusing, "--merge", "--json", key=K)
    fs = sf.json().get("swap") or {}
    still = await acall("GET", f"{U}/v1/employees/{copy}", K)
    check(f"{tag}: a `swap` to an account whose write Muse refuses ends with exit code 3 and says where it stopped (step 4, the file); the employee stays on {spare}", sf.rc == 3 and fs.get("status") == "failed" and fs.get("step") == 4 and (fs.get("error") or {}).get("path") == "IDENTITY.md" and still.get("employee", "account") == spare, f"{sf}")
    un = await acall("POST", f"{U}/v1/employees/{copy}/swaps/{fs.get('id', 'khong-co')}/undo", K)
    left = await home(app, refusing, ["SOUL.md", "IDENTITY.md", "memory/cu.md"])
    check(f"{tag}: (clean-up over REST) that failed change is undone — {refusing} is as it was and loose, the employee still on {spare}", un.status == 200 and un.get("swap", "status") == "undone" and un.get("employee", "account") == spare and left.get("SOUL.md") == DEST_OWN[0]["text"] and left.get("IDENTITY.md") is None and left.get("memory/cu.md") == DEST_OWN[1]["text"], f"{un} / {left}")
    u1, u2 = await run("swap", copy, key=K), await run("swap", copy, "--to", spare, "--clean", "--merge", key=K)
    check(f"{tag}: `swap` without --to, or with both --clean and --merge, is a usage error (1) and asks the app nothing", u1.rc == 1 and u2.rc == 1 and "--to" in u1.err, f"{u1} / {u2}")

    x1, x2, x3, x3j = await run("nonsense", key=G), await run("employee", key=G), await run("employee", "khong-co", key=G), await run("employee", "khong-co", "--json", key=G)
    x4, x5 = await run("assign", handle, "Không được phép.", "--json", key=V), await run("employees")
    check(f"{tag}: exit code 1 for an unknown command, a missing argument, an employee that does not exist (the app's own words on stderr, the problem as data with --json), a key without the permission, and no key at all", x1.rc == 1 and x2.rc == 1 and x3.rc == 1 and x3.out == "" and len(x3.err.strip()) > 0 and x3j.rc == 1 and (x3j.json().get("error") or {}).get("code") == "not_found" and x4.rc == 1 and (x4.json().get("error") or {}).get("code") == "insufficient_scope" and x5.rc == 1 and S["cliEnvKey"] in x5.err, f"{x1} / {x2} / {x3} / {x3j} / {x4} / {x5}")
    y1, y2 = await run("employees", key=G, url=f"http://127.0.0.1:{free_port()}"), await run("employees", "--url", f"http://127.0.0.1:{PORT}", key=G)
    check(f"{tag}: exit code 2 when nothing listens at the address, and when what answers there is not New-muse", y1.rc == 2 and y2.rc == 2 and y1.out == "" and y2.out == "", f"{y1} / {y2}")

    hv, hv2, nv = await run("help", "--lang", "vi"), await run("help", env={"LANG": "vi_VN.UTF-8"}), await run("employee", "khong-co", "--lang", "vi", key=G)
    check(f"{tag}: the words follow --lang or the terminal's language — Vietnamese help, and the app's refusal in Vietnamese too", "danh sách nhân viên" in hv.out and "danh sách nhân viên" in hv2.out and "list employees" in h.out and "danh sách nhân viên" not in h.out and "Không còn nhân viên này" in nv.err and "Không còn nhân viên này" not in x3.err, f"{nv} / {x3}")

    cfg = WORK / "cli-home" / ".config" / "new-muse" / "config.json"
    l0 = await run("employees", url=False)
    lb = await run("login", "--url", U, url=False, stdin="khong-phai-khoa\n")
    lw = await run("login", "--url", U, url=False, stdin="msk_" + "A" * 8 + "_" + "B" * 43 + "\n")
    check(f"{tag}: without a key `employees` says how to get one (1); `login` refuses text that is no key and a key the app does not know, and saves nothing", l0.rc == 1 and lb.rc == 1 and lw.rc == 1 and not cfg.exists(), f"{l0} / {lb} / {lw}")
    lg = await run("login", "--url", U, url=False, stdin=G + "\n")
    saved = {}
    try:
        saved = json.loads(cfg.read_text())
    except Exception:  # noqa: BLE001
        pass
    le = await run("employees", url=False)
    check(f"{tag}: `login` takes the key from standard input, checks it with the app, names it (“E2E agent”) and saves address and key for this user only (0600); after that the commands need no environment", lg.rc == 0 and "E2E agent" in lg.out and cfg.exists() and (cfg.stat().st_mode & 0o777) == 0o600 and saved.get("url") == U and saved.get("key") == G and le.rc == 0 and handle in le.out, f"{lg} / {le} / mode {oct(cfg.stat().st_mode & 0o777) if cfg.exists() else None}")
    lo, le2 = await run("logout", url=False), await run("employees", url=False)
    check(f"{tag}: `logout` forgets them — the file is gone and the next command has no key again (1)", lo.rc == 0 and not cfg.exists() and le2.rc == 1, f"{lo} / {le2}")

    silent = [c for c in S["cliCommands"] if c not in CLI_OK]
    check(f"{tag}: every one of the {len(S['cliCommands'])} commands ended with exit code 0 at least once against the real app", not silent, silent)
    leaked = [i for i, seen in enumerate(CLI_SEEN) if any(k in seen for k in SECRETS)]
    check(f"API-07 CLI: in all {len(CLI_SEEN)} runs no key was ever written to the terminal — not by login, not in an error, not with --json", len(CLI_SEEN) > 60 and not leaked, f"{len(CLI_SEEN)} runs, leaked in {leaked[:5]}")
    return {"copy": copy, "spare": spare}


# ------------------------------------------------------------------------------------------------ the consent page
def catcher():
    """The connecting app's own address: a small server that notes what the browser arrives with."""
    hits = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path.startswith("/cb"):
                hits.append(self.path)
            body = b"<!doctype html><meta charset=utf-8><title>cb</title><p>callback reached</p>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/cb", hits


async def pending_of(app, client):
    st = await invoke(app.page, "api.status")
    return next((x for x in reversed(st["oauth"]["pending"]) if x["clientName"] == client), None)


async def clients_of(app):
    return {c["name"]: c for c in (await invoke(app.page, "api.status"))["oauth"]["clients"]}


async def begin(app, browser, cb, client, scope, locale):
    """An agent app registers itself, asks for `scope`, and the user's browser opens the consent page."""
    reg = await acall("POST", app.url + "/oauth/register", None, {"client_name": client, "redirect_uris": [cb], "scope": scope})
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(8)
    q = urllib.parse.urlencode({"response_type": "code", "client_id": reg.get("client_id") or "", "redirect_uri": cb, "scope": scope, "state": state, "code_challenge": challenge, "code_challenge_method": "S256"})
    page = await (await browser.new_context(locale=locale)).new_page()
    await page.goto(f"{app.url}/oauth/authorize?{q}")
    return {"reg": reg, "client_id": reg.get("client_id") or "", "verifier": verifier, "state": state, "page": page, "client": client}


async def finish(app, flow, cb):
    """After “Allow”: the browser lands on the app's own address with a code, which the app swaps for tokens."""
    page = flow["page"]
    await expect(page.get_by_text("callback reached")).to_be_visible()
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(page.url).query)
    form = {"grant_type": "authorization_code", "code": (q.get("code") or [""])[0], "redirect_uri": cb, "client_id": flow["client_id"], "code_verifier": flow["verifier"]}
    tok = await acall("POST", app.url + "/oauth/token", None, data=urllib.parse.urlencode(form).encode(), headers={"Content-Type": "application/x-www-form-urlencoded"})
    token = tok.get("access_token") or ""
    if token:
        SECRETS.append(token)
    if tok.get("refresh_token"):
        SECRETS.append(tok.get("refresh_token"))
    return {"token": token, "scope": set((tok.get("scope") or "").split()), "state_ok": (q.get("state") or [""])[0] == flow["state"], "landed": page.url.startswith(cb + "?"), "status": tok.status}


async def consent_view(page, words):
    """What the page shows: its heading, the permissions in the plain list, and the staff box (None when there is none)."""
    box = page.get_by_role("checkbox", name=words["scope"]["staff"])
    has = await box.count() == 1
    return {
        "items": await page.get_by_role("listitem").all_inner_texts(),
        "box": (await box.is_checked()) if has else None,
        "boxes": await page.get_by_role("checkbox").count(),
        "trust": await page.get_by_text(words["trust"]).count() == 1,
        "body": await page.locator("body").inner_text(),
    }


async def oauth_phase(app, F, ctx):
    tag = "API-04 consent"
    U = app.url
    W, E = F["consent"]["vi"], F["consent"]["en"]
    handle, own = ctx["handle"], ctx["own"]
    server, cb, hits = catcher()
    browser = await app.pw.chromium.launch()
    try:
        # A — asks for everything, the user leaves the box alone (Vietnamese browser).
        a_name = "Trợ lý ngoài"
        f = await begin(app, browser, cb, a_name, "read generate staff", "vi-VN")
        page = f["page"]
        await expect(page.get_by_role("heading", name=W["title"].replace("{client}", a_name))).to_be_visible()
        view = await consent_view(page, W)
        pend = await pending_of(app, a_name) or {}
        check(f"{tag}: in a real Chromium the page lists “{W['scope']['read']}” and “{W['scope']['generate']}”; “{W['scope']['staff']}” is not in that list but a box of its own with its warning, not ticked", f["reg"].status == 201 and view["items"] == [W["scope"]["read"], W["scope"]["generate"]] and view["box"] is False and view["boxes"] == 1 and view["trust"] and pend.get("scopes") == ["read", "generate", "staff"], f"{f['reg'].status} {view['items']} box={view['box']} {pend.get('scopes')}")
        await page.get_by_label(W["code"]).fill(pend.get("pairing", ""))
        await page.get_by_role("button", name=W["approve"], exact=True).click()
        a = await finish(app, f, cb)
        emp, accs = await acall("GET", f"{U}/v1/employees/{handle}", a["token"]), await acall("GET", U + "/v1/accounts", a["token"])
        made = await acall("POST", U + "/v1/tasks", a["token"], {"employee": handle, "prompt": "Việc từ ứng dụng đã kết nối."})
        seen = await acall("GET", f"{U}/v1/tasks/{made.get('task', 'id')}", app.keys["staff"])
        check(f"{tag}: allowed with the box left alone, the app is connected with “read generate” only — it gives a task under its own name and reads the employee, but no account name, and the manager's calls are 403", a["landed"] and a["state_ok"] and a["status"] == 200 and a["scope"] == {"read", "generate"} and emp.status == 200 and emp.get("employee", "has_account") is True and "account" not in (emp.get("employee") or {}) and not any(x.encode() in emp.body for x in app.aliases) and problem(accs, 403, "insufficient_scope") and made.status == 201 and seen.get("task", "given_by") == a_name, f"{a['status']} {sorted(a['scope'])} / {emp.status} {accs.status} {made.status} given_by={seen.get('task', 'given_by')}")

        # B — an English browser; the user ticks the box, mistypes the code once, then allows.
        b_name = "Outside helper"
        f = await begin(app, browser, cb, b_name, "read generate staff", "en-US")
        page = f["page"]
        await expect(page.get_by_role("heading", name=E["title"].replace("{client}", b_name))).to_be_visible()
        view = await consent_view(page, E)
        check(f"{tag}: an English browser gets the same page in English — “{E['scope']['staff']}” as its own unticked box", E["scope"]["staff"] != W["scope"]["staff"] and E["title"] != W["title"] and view["items"] == [E["scope"]["read"], E["scope"]["generate"]] and view["box"] is False and view["trust"] and W["scope"]["staff"] not in view["body"], f"{view['items']} box={view['box']}")
        await page.get_by_role("checkbox", name=E["scope"]["staff"]).check()
        pend = await pending_of(app, b_name) or {}
        await page.get_by_label(E["code"]).fill("000000" if pend.get("pairing") != "000000" else "111111")
        await page.get_by_role("button", name=E["approve"], exact=True).click()
        await expect(page.get_by_text(E["wrong"])).to_be_visible()
        kept = await page.get_by_role("checkbox", name=E["scope"]["staff"]).is_checked()
        again = await pending_of(app, b_name) or {}
        check(f"{tag}: a wrong code is told on the same page, costs one try, connects nothing — and the box the user ticked stays ticked", kept is True and again.get("id") == pend.get("id") and again.get("triesLeft") == pend.get("triesLeft", 0) - 1 and b_name not in await clients_of(app) and not [x for x in hits if f["state"] in x], f"kept={kept} tries {pend.get('triesLeft')}→{again.get('triesLeft')}")
        await page.get_by_label(E["code"]).fill(again.get("pairing", ""))
        await page.get_by_role("button", name=E["approve"], exact=True).click()
        b = await finish(app, f, cb)
        emp, accs = await acall("GET", f"{U}/v1/employees/{handle}", b["token"]), await acall("GET", U + "/v1/accounts", b["token"])
        check(f"{tag}: with the box ticked the app is connected with “read generate staff” — it reads the account names and the accounts", b["landed"] and b["state_ok"] and b["scope"] == {"read", "generate", "staff"} and emp.get("employee", "account") == own and accs.status == 200 and len(accs.get("accounts", default=[])) == len(app.aliases), f"{sorted(b['scope'])} / {emp.status} {accs.status}")

        # C — the app does not ask for it: no box; a forged field in the form grants nothing.
        c_name = "Trợ lý thường"
        f = await begin(app, browser, cb, c_name, "read generate", "vi-VN")
        page = f["page"]
        await expect(page.get_by_role("heading", name=W["title"].replace("{client}", c_name))).to_be_visible()
        view = await consent_view(page, W)
        await page.evaluate("() => { const i = document.createElement('input'); i.type = 'hidden'; i.name = 'grant_staff'; i.value = '1'; document.querySelector('form').appendChild(i); }")
        pend = await pending_of(app, c_name) or {}
        await page.get_by_label(W["code"]).fill(pend.get("pairing", ""))
        await page.get_by_role("button", name=W["approve"], exact=True).click()
        c = await finish(app, f, cb)
        accs = await acall("GET", U + "/v1/accounts", c["token"])
        check(f"{tag}: an app that does not ask for it gets no box and no word of it; a “grant_staff” field forged into the form grants nothing (still “read generate”, 403 on the accounts)", view["boxes"] == 0 and W["scope"]["staff"] not in view["body"] and not view["trust"] and c["scope"] == {"read", "generate"} and problem(accs, 403, "insufficient_scope"), f"boxes={view['boxes']} {sorted(c['scope'])} {accs.status}")

        # D — “Hủy kết nối” with the code box left empty.
        d_name = "Trợ lý bị từ chối"
        f = await begin(app, browser, cb, d_name, "read generate staff", "vi-VN")
        page = f["page"]
        await expect(page.get_by_role("heading", name=W["title"].replace("{client}", d_name))).to_be_visible()
        await page.get_by_role("button", name=W["deny"], exact=True).click()
        await expect(page.get_by_role("heading", name=W["denied"])).to_be_visible()
        check(f"{tag}: “{W['deny']}” works without typing the code — the page says “{W['denied']}”, nothing is connected, the request is gone from the app and the connecting app is sent nothing", d_name not in await clients_of(app) and await pending_of(app, d_name) is None and not [x for x in hits if f["state"] in x], hits[-1:] )

        clients = await clients_of(app)
        check(f"{tag}: Settings › API & agent lists the three connected apps with what each was given — only “{b_name}” has the staff permission", sorted(clients.get(a_name, {}).get("scope", [])) == ["generate", "read"] and sorted(clients.get(b_name, {}).get("scope", [])) == ["generate", "read", "staff"] and sorted(clients.get(c_name, {}).get("scope", [])) == ["generate", "read"] and d_name not in clients, {k: v.get("scope") for k, v in clients.items()})

        tokens = WORK / "tokens-main.json"
        tokens.write_text(json.dumps({"plain": a["token"], "staff": b["token"]}))
        tokens.chmod(0o600)
        try:
            await asyncio.to_thread(app.node, "tokens", {"tools": F["tools"], "handle": handle, "account": own, "aliases": app.aliases}, 200, tokens)
        finally:
            tokens.unlink(missing_ok=True)

        await invoke(app.page, "api.revokeClient", {"id": clients.get(b_name, {}).get("id", f["client_id"])})
        dead, live = await acall("GET", U + "/v1/accounts", b["token"]), await acall("GET", U + "/v1/employees", a["token"])
        check(f"{tag}: “Ngắt kết nối” on “{b_name}” ends its access at once (401); the other app goes on working", dead.status == 401 and live.status == 200 and b_name not in await clients_of(app), f"{dead.status} / {live.status}")
    finally:
        await browser.close()
        server.shutdown()


# ------------------------------------------------------------------------------------------------ a task and its account
PW1, PW2 = "Việc giao lúc tài khoản tạm dừng.", "Việc chờ rồi theo nhân viên sang tài khoản khác."
PA, PB = "Việc đang ở Muse khi tài khoản bị xoá.", "Việc chưa tới lượt khi tài khoản bị xoá."
SENT_NO_RESULT = "Đã gửi nhưng chưa lấy được kết quả"  # shared/employee/tasks.ts


def lines_of(task):
    return [f"{x.get('kind')}|{x.get('text')}" for x in (task or {}).get("events", [])]


async def chat_jobs(app):
    """Every “Hỏi đáp” turn the app's queue holds: what was handed to Muse (or would be), and on which account."""
    items = (await invoke(app.page, "job.query", {"order": "asc", "limit": 200}))["items"]
    return [j for j in items if j.get("kind") == "chat"]


async def accounts_phase(app, F):
    """What a task tells over the API when its employee's account stops, changes or is removed from the app."""
    U, K, G = app.url, app.keys["staff"], app.keys["generate"]
    a, b, c = app.aliases[:3]
    ida, idb, idc = app.ids[a], app.ids[b], app.ids[c]
    name, handle = "Biên kịch", "bien-kich"
    await app.seed(a, files=FILES)
    await app.seed(b, files=DEST_OWN)
    await app.seed(c, files=DEST_OWN)
    r = await acall("POST", U + "/v1/employees", K, {"name": name, "description": "Viết kịch bản video ngắn", "account": a})
    check(f"setup [accounts]: “{name}” works on {a}; {b} and {c} are loose", r.status == 201 and r.get("employee", "account") == a, r)

    def status_of(code, key=G):
        return call("GET", f"{U}/v1/tasks/{code}", key).get("task", "status")

    async def give(prompt):
        return (await acall("POST", U + "/v1/tasks", G, {"employee": handle, "prompt": prompt})).get("task", "id") or ""

    # 1 — the account is paused in the app: the task waits (nothing failed, nothing sent), then goes on by itself.
    await invoke(app.page, "account.pause", {"id": ida})
    t1 = await give(PW1)
    waiting = await wait_until(lambda: status_of(t1) == "waiting_account", 15)
    w = await wait_task(app, G, t1, 1)
    jobs = await chat_jobs(app)
    check("TSK-04 REST: given while the employee's account is paused, the task waits for an account — waiting_account with the reason, no error; the wait answers 200 with the task as it is; nothing was handed to Muse",
          bool(waiting) and w.status == 200 and w.get("timed_out") is True and w.get("task", "status") == "waiting_account" and w.get("task", "note") == "Tài khoản đang tạm dừng" and w.get("task", "error") is None
          and kinds_of(w.get("task")) == ["assigned", "waiting_account"] and not jobs, f"{w} / jobs {[(j.get('prompt'), j.get('state')) for j in jobs]}")
    await app.seed(a, files=[NEW_NOTE])  # what Muse writes into the employee's memory while it works
    await invoke(app.page, "account.resume", {"id": ida})
    d1 = await wait_task(app, G, t1)
    t0 = time.time()
    synced = await wait_until(lambda: "synced" in kinds_of(call("GET", f"{U}/v1/tasks/{t1}", K).get("task")), 60)
    took = time.time() - t0
    full, plain = await acall("GET", f"{U}/v1/tasks/{t1}", K), await acall("GET", f"{U}/v1/tasks/{t1}", G)
    en = await acall("GET", f"{U}/v1/tasks/{t1}", K, headers={"Accept-Language": "en"})
    kinds1 = ["assigned", "waiting_account", "resumed", "started", "sent", "answered", "synced"]
    texts1 = ["Giao việc · E2E agent", "Chờ tài khoản: Tài khoản đang tạm dừng", "Chạy tiếp", f"Đã bắt đầu trên tài khoản {a}", "Đã gửi cho Muse", "Muse đã trả lời", "Đã sao lưu (1 tệp đổi)"]
    got = full.get("task", default={}) or {}
    ats = [x.get("at") for x in got.get("events", [])]
    check(f"TSK-04 REST: once the account works again the task goes on by itself, on {a}, and its log reads in order: {' → '.join(kinds1)}",
          d1.get("task", "status") == "done" and got.get("account") == a and got.get("turn_count") == 1 and kinds_of(got) == kinds1 and all(ats) and ats == sorted(ats), f"{kinds_of(got)} / {ats}")
    check("TSK-04 REST: each line says what happened in words — who gave it, why it waited, on which account it started, and that the backup after the turn took 1 changed file",
          [x.get("text") for x in got.get("events", [])] == texts1, [x.get("text") for x in got.get("events", [])])
    check(f"TSK-04 REST: the backup after the turn is in the log within a minute ({took:.0f} s) and the note Muse wrote is in the employee's profile", bool(synced) and took <= 60
          and (await acall("GET", f"{U}/v1/employees/{handle}/files/{NEW_NOTE['path']}", K)).body == NEW_NOTE["text"].encode(), f"{took:.1f}s")
    ptexts = [x.get("text") for x in plain.get("task", "events", default=[])]
    check("TSK-04 REST: a key without “Manage employees” reads the same lines, with “Đã bắt đầu” in place of the account's name — no account is named anywhere in its answer",
          ptexts == texts1[:3] + ["Đã bắt đầu"] + texts1[4:] and "account" not in (plain.get("task", default={}) or {}) and not any(x.encode() in plain.body for x in app.aliases), ptexts)
    etexts = [x.get("text") or "" for x in en.get("task", "events", default=[])]
    check("TSK-04 REST: with Accept-Language: en the same seven lines come in English",
          len(etexts) == 7 and all(etexts) and all(e != v for e, v in zip(etexts, texts1) if "·" not in v or True) and not any(re.search(r"[ôơưăâêđáàảãạếềểễệ]", e.replace(a, "")) for e in etexts), etexts)

    # 2 — the employee moves to another account while a task waits: the log says from where to where, the task runs there.
    await invoke(app.page, "account.pause", {"id": ida})
    t2 = await give(PW2)
    waiting = await wait_until(lambda: status_of(t2) == "waiting_account", 15)
    r = await acall("POST", f"{U}/v1/employees/{handle}/account", K, {"account": b, "mode": "merge"})
    d2 = await wait_task(app, G, t2)
    await invoke(app.page, "account.resume", {"id": ida})
    full2, plain2 = await acall("GET", f"{U}/v1/tasks/{t2}", K), await acall("GET", f"{U}/v1/tasks/{t2}", G)
    got2 = full2.get("task", default={}) or {}
    kinds2 = ["assigned", "waiting_account", "account_changed", "resumed", "started", "sent", "answered"]
    texts2 = ["Giao việc · E2E agent", "Chờ tài khoản: Tài khoản đang tạm dừng", f"Đổi tài khoản: {a} → {b}", "Chạy tiếp", f"Đã bắt đầu trên tài khoản {b}", "Đã gửi cho Muse", "Muse đã trả lời"]
    jobs = [j for j in await chat_jobs(app) if j.get("prompt") == PW2]
    check(f"TSK-04 REST: a task that waits while the employee is moved from {a} to {b} says so in its log and runs on {b}: {' → '.join(kinds2)}",
          bool(waiting) and r.status == 200 and r.get("swap", "status") == "done" and d2.get("task", "status") == "done" and got2.get("account") == b and (got2.get("turns") or [{}])[0].get("account") == b
          and kinds_of(got2)[:7] == kinds2 and [x.get("text") for x in got2.get("events", [])][:7] == texts2, f"{r} / {lines_of(got2)}")
    p2 = [x.get("text") for x in plain2.get("task", "events", default=[])][:7]
    check("TSK-04 REST: a key without “Manage employees” reads “Đã đổi tài khoản” and “Đã bắt đầu” — it learns that the account changed, not which accounts",
          p2 == texts2[:2] + ["Đã đổi tài khoản", "Chạy tiếp", "Đã bắt đầu"] + texts2[5:] and not any(x.encode() in plain2.body for x in app.aliases), p2)
    check(f"TSK-03 REST: that task was handed to Muse once, on {b} — never on {a}, which was paused, nor on {c}, which was free", len(jobs) == 1 and jobs[0].get("accountId") == idb and jobs[0].get("state") == "completed", [(j.get("accountId"), j.get("state")) for j in jobs])

    # 3 — the employee's account is removed from the app while one task is with Muse and the next one waits its turn.
    acc_b = next(x for x in (await invoke(app.page, "app.snapshot"))["accounts"] if x["id"] == idb)
    await invoke(app.page, "account.setExecution", {"id": idb, "mode": acc_b["execMode"], "maxConcurrent": 1, "uiMaxConcurrent": acc_b["uiMaxConcurrent"]})
    await app.gw(b, completeMs=30000)
    ta = await give(PA)
    sent = await wait_until(lambda: "sent" in kinds_of(call("GET", f"{U}/v1/tasks/{ta}", G).get("task")), 20)
    tb = await give(PB)
    await asyncio.sleep(1.5)
    in_line = status_of(tb)
    removed = await invoke(app.page, "account.remove", {"id": idb, "force": True})
    settled = await wait_until(lambda: status_of(ta) == "failed" and status_of(tb) == "waiting_account", 30)
    await asyncio.sleep(7)  # longer than the app's own five-second pass: whatever it would do by itself, it has done by now
    fa, fb = await acall("GET", f"{U}/v1/tasks/{ta}", K), await acall("GET", f"{U}/v1/tasks/{tb}", K)
    emp, accs = await acall("GET", f"{U}/v1/employees/{handle}", K), await acall("GET", U + "/v1/accounts", K)
    jobs = await chat_jobs(app)
    ja, jb = [j for j in jobs if j.get("prompt") == PA], [j for j in jobs if j.get("prompt") == PB]
    check(f"setup [accounts]: with {b} set to one turn at a time and a slow Muse, the first task is with Muse and the second waits its turn (queued) when {b} is removed from the app",
          bool(sent) and in_line == "queued" and (removed or {}).get("removed") is True, f"sent={bool(sent)} second={in_line} removed={removed}")
    check(f"TSK-03 REST: after {b} is removed the employee has no account (needs_account) and {a} and {c} are still loose — nobody was put in its place",
          emp.get("employee", "account") is None and emp.get("employee", "has_account") is False and emp.get("employee", "status") == "needs_account"
          and sorted(x.get("alias") for x in accs.get("accounts", default=[])) == sorted([a, c]) and all(acc_of(accs, x).get("employee") is None and acc_of(accs, x).get("available") is True for x in (a, c)), f"{emp} / {accs}")
    check("TSK-03 REST: the task that was with Muse ends failed — “Đã gửi nhưng chưa lấy được kết quả” — after its one turn; it was handed to Muse once and is not sent to any other account",
          bool(settled) and fa.get("task", "status") == "failed" and fa.get("task", "error", "message") == SENT_NO_RESULT and fa.get("task", "turn_count") == 1 and kinds_of(fa.get("task"))[-1] == "failed"
          and len(ja) == 1 and ja[0].get("accountId") not in (ida, idc), f"{fa} / {[(j.get('accountId'), j.get('state')) for j in ja]}")
    check("TSK-03 REST: the task that had not been sent waits — waiting_account “Nhân viên chưa có tài khoản”, no error — and no turn of it exists on any account, though two accounts are free",
          fb.get("task", "status") == "waiting_account" and fb.get("task", "note") == "Nhân viên chưa có tài khoản" and fb.get("task", "error") is None and fb.get("task", "account") is None
          and kinds_of(fb.get("task")) == ["assigned", "waiting_account", "account_changed"] and not jb, f"{fb} / {[(j.get('accountId'), j.get('state')) for j in jb]}")
    lost_staff = [x.get("text") for x in fb.get("task", "events", default=[])]
    plain_b = await acall("GET", f"{U}/v1/tasks/{tb}", G)
    lost_plain = [x.get("text") for x in plain_b.get("task", "events", default=[])]
    check(f"TSK-04 REST: its log says which account the employee lost — “Đổi tài khoản: {b} → —” after the wait that began while {b} was being removed; a key without “Manage employees” reads “Nhân viên không còn tài khoản”, with no account's name",
          lost_staff == ["Giao việc · E2E agent", "Chờ tài khoản: Tài khoản đang tạm dừng", f"Đổi tài khoản: {b} → —"]
          and lost_plain == lost_staff[:2] + ["Nhân viên không còn tài khoản"] and not any(x.encode() in plain_b.body for x in app.aliases + [b]), f"{lost_staff} / {lost_plain}")
    r = await acall("POST", f"{U}/v1/employees/{handle}/account", K, {"account": c})
    db = await wait_task(app, G, tb)
    fb = await acall("GET", f"{U}/v1/tasks/{tb}", K)
    gotb = fb.get("task", default={}) or {}
    kindsb = ["assigned", "waiting_account", "account_changed", "account_changed", "resumed", "started", "sent", "answered"]
    textsb = ["Giao việc · E2E agent", "Chờ tài khoản: Tài khoản đang tạm dừng", f"Đổi tài khoản: {b} → —", f"Đổi tài khoản: — → {c}", "Chạy tiếp", f"Đã bắt đầu trên tài khoản {c}", "Đã gửi cho Muse", "Muse đã trả lời"]
    jb = [j for j in await chat_jobs(app) if j.get("prompt") == PB]
    check(f"TSK-03 REST: once the employee is given {c}, the waiting task runs there — done, with Muse's answer, one turn on {c}; its log: {' → '.join(kindsb)}",
          r.status == 200 and r.get("swap", "status") == "done" and db.get("task", "status") == "done" and db.get("task", "result", "text") == "Trả lời: " + PB and gotb.get("account") == c
          and kinds_of(gotb)[:8] == kindsb and [x.get("text") for x in gotb.get("events", [])][:8] == textsb and len(jb) == 1 and jb[0].get("accountId") == idc, f"{r} / {lines_of(gotb)}")
    await asyncio.sleep(7)
    fa = await acall("GET", f"{U}/v1/tasks/{ta}", K)
    ja = [j for j in await chat_jobs(app) if j.get("prompt") == PA]
    check("TSK-03 REST: the failed task stays failed after the employee has an account again — the app does not send it a second time by itself",
          fa.get("task", "status") == "failed" and fa.get("task", "turn_count") == 1 and len(ja) == 1, f"{fa.get('task', 'status')} / {len(ja)} turn(s)")
    r = await acall("POST", f"{U}/v1/tasks/{ta}/rerun", G)
    da = await wait_task(app, G, ta)
    fa = await acall("GET", f"{U}/v1/tasks/{ta}", K)
    ja = [j for j in await chat_jobs(app) if j.get("prompt") == PA]
    check(f"TSK-03 REST: only when its giver asks — POST …/rerun — is it sent again, as a second turn, on the employee's account of now ({c})",
          r.status == 200 and da.get("task", "status") == "done" and fa.get("task", "turn_count") == 2 and fa.get("task", "account") == c and "rerun" in kinds_of(fa.get("task")) and len(ja) == 2 and ja[-1].get("accountId") == idc,
          f"{r} / {fa.get('task', 'status')} / {[(j.get('accountId'), j.get('state')) for j in ja]}")

    # The same logs through MCP (official SDK), for a manager's key and for an agent's key.
    tasks = []
    for code, what in ((t1, "the task that waited for a paused account"), (t2, "the task that moved with its employee"), (tb, "the task that waited for an account after one was removed"), (ta, "the task that was with Muse when its account was removed")):
        st, pl = await acall("GET", f"{U}/v1/tasks/{code}", K), await acall("GET", f"{U}/v1/tasks/{code}", G)
        tasks.append({"code": code, "what": what, "status": st.get("task", "status"), "account": st.get("task", "account"), "staff": lines_of(st.get("task")), "plain": lines_of(pl.get("task"))})
    app.node("log", {"tasks": tasks, "aliases": app.aliases})

    OPEN = ("queued", "running", "waiting_account")
    left = [(x.get("id"), x.get("status")) for x in (await acall("GET", U + "/v1/tasks?limit=100", K)).get("tasks", default=[]) or [] if x.get("status") in OPEN]
    snap = await invoke(app.page, "app.snapshot")
    log = (WORK / f"app-{app.name}.log").read_text(errors="replace")
    bad = [line[:200] for line in log.splitlines() if re.search(r"Uncaught|UnhandledPromiseRejection|TypeError|ReferenceError|FATAL", line)]
    check("end [accounts]: no task is left hanging, the app is still up with its two remaining accounts, and its own log holds no crash or unhandled error", not left and len(snap.get("accounts", [])) == 2 and not bad, f"{left} / {bad[:5]}")


# ------------------------------------------------------------------------------------------------ an agent discards its own output
# Build 4.1 AC-CLN-10 (and, on the way, 01–08 as the real app answers them): DELETE /v1/assets/{id} and muse_delete_output.
MCP_HEADERS = {"accept": "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18"}


def mcp(app, key, method, params=None):
    """One JSON-RPC call to the app's MCP endpoint, as a plain HTTP client sends it → the `result` (or {"error": …})."""
    body = {"jsonrpc": "2.0", "id": secrets.randbelow(10**6) + 1, "method": method}
    if params is not None:
        body["params"] = params
    r = call("POST", app.url + "/mcp", key, body, headers=MCP_HEADERS)
    msg = r.json
    if msg is None:  # an event stream: the answer is the last `data:` line
        lines = [x[5:].strip() for x in r.body.decode("utf-8", "replace").splitlines() if x.startswith("data:")]
        msg = json.loads(lines[-1]) if lines else {}
    return msg.get("result") if "result" in msg else {"error": msg.get("error"), "http": r.status}


async def image_job(app, key, prompt):
    """One image job the way an agent makes it → (the 202 answer, the job id, the job once it has ended)."""
    made = await acall("POST", app.url + "/v1/jobs", key, {"kind": "image", "prompt": prompt})
    job = made.get("jobs", 0, "id")

    async def ended():
        r = await acall("GET", f"{app.url}/v1/jobs/{job}", key)
        return r if r.get("status") in ("succeeded", "failed", "cancelled") else None
    return made, job, (await wait_until(ended, 120, 0.5) if job else None)


def same_problem(a, b):
    """Two refusals that tell the caller the same thing (only the request id may differ)."""
    strip = lambda r: {k: v for k, v in (r.json or {}).items() if k != "request_id"}  # noqa: E731
    return a.status == b.status and strip(a) == strip(b) and bool(strip(a))


async def cleanup_phase(app, F):
    tag = "CLN-10"
    U, gen, view, boss = app.url, app.keys["generate"], app.keys["read"], app.keys["staff"]
    other = (await invoke(app.page, "api.createKey", {"name": "E2E other agent", "scope": "generate"}))["token"]
    SECRETS.append(other)
    nobody = "00000000-0000-4000-8000-000000000000"

    made, job, done = await image_job(app, gen, "Một tách cà phê trên bàn gỗ, ánh sáng buổi sáng")
    out = (done.get("outputs", default=[]) if done else []) or []
    asset = out[0].get("asset_id") if out else None
    check(f"{tag}: an agent's image job is accepted (202) and ends succeeded with one output it can download", made.status == 202 and bool(done) and done.get("status") == "succeeded" and len(out) == 1 and out[0].get("available") is True and bool(out[0].get("download_url")), f"{made} → {done}")
    if not asset:
        return
    content = await acall("GET", f"{U}/v1/assets/{asset}/content", gen)
    digest = hashlib.sha256(content.body).hexdigest()
    row = await invoke(app.page, "library.get", {"assetId": asset})
    file = Path(row["path"]) if row else None
    check(f"{tag}: the file downloads (200) and the Library holds it on disk, not discarded", content.status == 200 and len(content.body) > 50 and bool(row) and row.get("trashedAt") is None and file.is_file(), f"{content.status}, {len(content.body)} bytes, row={bool(row)}")

    # Who may not: a view-only key, another agent, and nobody for an id that does not exist.
    refused = await acall("DELETE", f"{U}/v1/assets/{asset}", view)
    check(f"{tag}: a “View status” key is refused — 403 insufficient_scope", problem(refused, 403, "insufficient_scope"), refused)
    theirs = await acall("DELETE", f"{U}/v1/assets/{asset}", other)
    none = await acall("DELETE", f"{U}/v1/assets/{nobody}", other)
    check(f"{tag}: another agent's key gets 404 not_found, word for word what an id that does not exist gets", problem(theirs, 404, "not_found") and same_problem(theirs, none), f"{theirs} / {none}")
    anon = await acall("DELETE", f"{U}/v1/assets/{asset}")
    check(f"{tag}: without a key the call is refused (401)", anon.status == 401, anon)
    row = await invoke(app.page, "library.get", {"assetId": asset})
    check(f"{tag}: after the three refusals nothing changed — the file is where it was and still downloads", row.get("trashedAt") is None and file.is_file() and not app.trash.exists() and (await acall("HEAD", f"{U}/v1/assets/{asset}/content", gen)).status == 200)

    # The operating system refuses (here: the stand-in trash folder is absent) → 409, nothing marked, try again later.
    busy = await acall("DELETE", f"{U}/v1/assets/{asset}", gen)
    row = await invoke(app.page, "library.get", {"assetId": asset})
    check(f"{tag}: when the machine cannot move the file to its trash the agent is told 409 asset_in_use and nothing is marked", problem(busy, 409, "asset_in_use") and row.get("trashedAt") is None and file.is_file() and (await acall("HEAD", f"{U}/v1/assets/{asset}/content", gen)).status == 200, busy)

    app.trash.mkdir(parents=True)
    gone = await acall("DELETE", f"{U}/v1/assets/{asset}", gen)
    check(f"{tag}: DELETE /v1/assets/{{id}} by the key that made it answers 200 — trashed, not already", gone.status == 200 and gone.json == {"asset_id": asset, "job_id": job, "trashed": True, "already_trashed": False}, gone)
    binned = sorted(app.trash.iterdir())
    row = await invoke(app.page, "library.get", {"assetId": asset})
    check(f"{tag}: the file left the Library folder and lies in the trash, byte for byte the one that was downloaded — it can be taken back", not file.exists() and len(binned) == 1 and hashlib.sha256(binned[0].read_bytes()).hexdigest() == digest and bool(row.get("trashedAt")), f"in trash: {[b.name for b in binned]}, trashedAt={row.get('trashedAt')}")
    listed = (await invoke(app.page, "library.query", {})) or {}
    shown = [a.get("id") for a in (listed.get("items") or listed.get("rows") or [])]
    check(f"{tag}: the app's Library no longer lists it", asset not in shown, shown)

    after = await acall("GET", f"{U}/v1/assets/{asset}/content", gen)
    again_job = await acall("GET", f"{U}/v1/jobs/{job}", gen)
    o = again_job.get("outputs", 0, default={}) or {}
    jobs = [j.get("id") for j in (await acall("GET", U + "/v1/jobs", gen)).get("jobs", default=[]) or []]
    check(f"{tag}: downloading it now answers 410 asset_gone; the job is still there, succeeded, its output marked unavailable with no link", problem(after, 410, "asset_gone") and again_job.get("status") == "succeeded" and o.get("asset_id") == asset and o.get("available") is False and o.get("download_url") is None and job in jobs, f"{after} / {again_job}")

    twice = await acall("DELETE", f"{U}/v1/assets/{asset}", gen)
    check(f"{tag}: the same call again answers 200 already_trashed: true and nothing more goes to the trash", twice.status == 200 and twice.json == {"asset_id": asset, "job_id": job, "trashed": True, "already_trashed": True} and len(list(app.trash.iterdir())) == 1, twice)
    still = await acall("DELETE", f"{U}/v1/assets/{asset}", other)
    check(f"{tag}: the other agent still gets 404 — it never learns the file existed or was discarded", problem(still, 404, "not_found") and same_problem(still, none), still)

    # The same over MCP (AC-CLN-08), with a second output.
    tools = {s: {t.get("name"): t for t in ((await asyncio.to_thread(mcp, app, k, "tools/list")) or {}).get("tools", [])} for s, k in (("generate", gen), ("read", view), ("staff", boss))}
    hints = (tools["generate"].get("muse_delete_output") or {}).get("annotations") or {}
    check(f"{tag} MCP: muse_delete_output is listed for “Create and cancel” and “Manage employees”, not for “View status”, and says it is destructive and safe to repeat", "muse_delete_output" in tools["generate"] and "muse_delete_output" in tools["staff"] and "muse_delete_output" not in tools["read"] and len(tools["read"]) > 0 and hints.get("destructiveHint") is True and hints.get("idempotentHint") is True and hints.get("readOnlyHint") is False, f"{ {s: len(t) for s, t in tools.items()} } {hints}")
    made2, job2, done2 = await image_job(app, gen, "Một chiếc lá vàng trên mặt hồ")
    asset2 = done2.get("outputs", 0, "asset_id") if done2 else None
    check(f"{tag} MCP: a second image job ends succeeded with one output", made2.status == 202 and bool(asset2) and asset2 != asset, f"{made2} → {done2}")
    if asset2:
        no = await asyncio.to_thread(mcp, app, view, "tools/call", {"name": "muse_delete_output", "arguments": {"asset_id": asset2}})
        hidden = await asyncio.to_thread(mcp, app, other, "tools/call", {"name": "muse_delete_output", "arguments": {"asset_id": asset2}})
        code = lambda r: ((r or {}).get("structuredContent") or {}).get("error", {}).get("code")  # noqa: E731
        check(f"{tag} MCP: a “View status” app is told insufficient_scope and another agent not_found; the file stays", (no or {}).get("isError") is True and code(no) == "insufficient_scope" and (hidden or {}).get("isError") is True and code(hidden) == "not_found" and (await acall("HEAD", f"{U}/v1/assets/{asset2}/content", gen)).status == 200 and len(list(app.trash.iterdir())) == 1, f"{no} / {hidden}")
        first = await asyncio.to_thread(mcp, app, gen, "tools/call", {"name": "muse_delete_output", "arguments": {"asset_id": asset2}})
        repeat = await asyncio.to_thread(mcp, app, gen, "tools/call", {"name": "muse_delete_output", "arguments": {"asset_id": asset2}})
        want = {"asset_id": asset2, "job_id": job2, "trashed": True}
        check(f"{tag} MCP: the agent that made it discards it — structured result trashed, then already_trashed; exactly one more file in the trash; the download answers 410", (first or {}).get("isError") is False and first.get("structuredContent") == dict(want, already_trashed=False) and (repeat or {}).get("isError") is False and repeat.get("structuredContent") == dict(want, already_trashed=True) and len(list(app.trash.iterdir())) == 2 and problem(await acall("GET", f"{U}/v1/assets/{asset2}/content", gen), 410, "asset_gone"), f"{first} / {repeat}")

    # The trace the user can read (rule 7): who discarded what kind of thing, never the file's id.
    log = [x for x in (await invoke(app.page, "api.requestLog", {"limit": 200})) or [] if x.get("method") == "DELETE"]
    seen = sorted({(x.get("keyName"), x.get("status")) for x in log if x.get("route") == "/v1/assets/{id}"}, key=str)
    check(f"{tag}: the app's request log shows each DELETE with the key's name and the answer, by route — no file id in it", ("E2E agent", 200) in seen and ("E2E agent", 409) in seen and ("E2E viewer", 403) in seen and ("E2E other agent", 404) in seen and all(x.get("route") == "/v1/assets/{id}" for x in log), seen)

    snap = await invoke(app.page, "app.snapshot")
    text = (WORK / f"app-{app.name}.log").read_text(errors="replace")
    bad = [line[:200] for line in text.splitlines() if re.search(r"Uncaught|UnhandledPromiseRejection|TypeError|ReferenceError|FATAL", line)]
    check(f"{tag}: the app is still up and its own log holds no crash or unhandled error", len(snap.get("accounts", [])) == len(app.aliases) and not bad, bad[:5])


# ------------------------------------------------------------------------------------------------ the run
async def main_phase(app, F):
    for op in F["facts"]["staff"]["operations"]:
        method, path = op["rest"].split(" ", 1)
        rx = re.escape(path).replace(re.escape("{path}"), ".+")
        rx = re.sub(r"\\\{[a-z]+\\\}", "[^/]+", rx)
        OPS.append((method, re.compile(f"^{rx}$"), op["rest"]))
    U, K = app.url, app.keys["staff"]
    chain = await rest_chain(app, F)
    await mcp_chain(app, F)
    ctx = await rest_scopes(app, F)
    await mcp_scopes(app, F, ctx)
    await rest_extras(app, F, ctx, chain["zip"])
    await mcp_extras(app, F, ctx)
    await cli_phase(app, F, ctx)
    await oauth_phase(app, F, ctx)

    # What must hold at the end, whatever happened on the way.
    emps = (await acall("GET", U + "/v1/employees", K)).get("employees", default=[]) or []
    accs = (await acall("GET", U + "/v1/accounts", K)).get("accounts", default=[]) or []
    by_acc = {a.get("alias"): (a.get("employee") or {}).get("handle") for a in accs}
    held = [e.get("account") for e in emps if e.get("account")]
    wrong = [e.get("handle") for e in emps if e.get("account") and by_acc.get(e.get("account")) != e.get("handle")]
    stray = [a for a, h in by_acc.items() if h and h not in {e.get("handle") for e in emps}]
    check(f"end: the app's books agree — {len(emps)} employees, each account works for at most one of them and says so, and no account points at an employee that is gone", len(emps) >= 3 and len(held) == len(set(held)) and not wrong and not stray and all((a.get("available") is True) == (by_acc.get(a.get("alias")) is None) for a in accs if a.get("group") == "ready"), f"{[(e.get('handle'), e.get('account')) for e in emps]} / wrong {wrong} stray {stray}")
    OPEN = ("queued", "running", "waiting_account")
    in_flight = [x.get("id") for x in (await acall("GET", U + "/v1/tasks?limit=100", K)).get("tasks", default=[]) or [] if x.get("status") in OPEN]
    for code in in_flight:  # a task given a moment ago may still be with Muse: give it the time an answer takes, no more
        await acall("GET", f"{U}/v1/tasks/{code}/wait?timeout=30", K)
    open_tasks = [(x.get("id"), x.get("status"), x.get("note")) for x in (await acall("GET", U + "/v1/tasks?limit=100", K)).get("tasks", default=[]) or [] if x.get("status") in OPEN]
    check("end: no task is left hanging — every task the run gave has ended (those still with Muse at the end finish within the time of one answer) or was deleted with its employee", not open_tasks, f"{open_tasks} (in flight at the end: {in_flight})")
    snap = await invoke(app.page, "app.snapshot")
    log = (WORK / f"app-{app.name}.log").read_text(errors="replace")
    bad = [line[:200] for line in log.splitlines() if re.search(r"Uncaught|UnhandledPromiseRejection|TypeError|ReferenceError|FATAL", line)]
    check("end: the app is still up and its own log holds no crash or unhandled error", len(snap.get("accounts", [])) == len(app.aliases) and not bad, bad[:5])
    if RATE_WAITS:
        print(f"note: the app answered “too many requests” {len(RATE_WAITS)} time(s); the run waited as told and asked again", flush=True)


async def run():
    WORK.mkdir(parents=True, exist_ok=True)
    F = facts()
    phases = [x.strip() for x in os.environ.get("PHASES", "docs-mcp,docs-rest,docs-guide,main,accounts,cleanup").split(",") if x.strip()]
    if "docs-mcp" in phases:
        await with_app("docs-mcp", ALIASES[:2], lambda app: docs_mcp(app, F))
    if "docs-rest" in phases:
        await with_app("docs-rest", ALIASES[:2], lambda app: docs_rest(app, F))
    if "docs-guide" in phases:
        await with_app("docs-guide", ALIASES[:2], lambda app: docs_guide(app, F))
    if "main" in phases:
        await with_app("main", ALIASES, lambda app: main_phase(app, F))
    if "accounts" in phases:
        await with_app("accounts", ALIASES[:3], lambda app: accounts_phase(app, F))
    if "cleanup" in phases:
        await with_app("cleanup", ALIASES[:2], lambda app: cleanup_phase(app, F))
    failed = [r for r in results if not r["ok"]]
    (WORK / "results.json").write_text(json.dumps({"phases": phases, "passed": len(results) - len(failed), "failed": len(failed), "rate_waits": len(RATE_WAITS), "checks": results}, ensure_ascii=False, indent=1))
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed" + (f" — {len(failed)} FAILED" if failed else ""), flush=True)
    for r in failed:
        print("  FAIL " + r["check"], flush=True)
    return 1 if failed or not results else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(run()))
