"""
Build 4.0 "Nhân viên Muse" UI E2E (Linux build machine): the real Electron app (`NEW_MUSE_TEST=1`) with the fake Muse
gateway and its fake file system (`__test.gw`, `__test.museFs` — no network to Meta). Covers the "E" part of spec:

  AC-UI-01  sidebar item, empty state, the card of an employee
  AC-UI-02  every part of an employee's page (header + actions, three cards, skills, recent tasks, history, files, backups)
  AC-UI-03  a task: code, request, log, answer as safe Markdown, files, Nhắn tiếp / Huỷ / Chạy lại by state
  AC-UI-04  Vietnamese → English: states, log lines and reasons follow; no Vietnamese left on the staff screens
  AC-UI-05  keyboard: named controls, dialogs keep focus, Esc closes; 900 px wide does not break
  AC-UI-06  an account's card names its employee and carries the “Vẫn dùng để tạo ảnh/video” switch
  AC-UI-07  200 employees / 2 000 tasks: virtualised lists, only running rows tick, scroll frames (lab numbers)
  AC-SWP-08 the “Làm sạch rồi nạp” confirmation: target, number of files, and the sentence about old conversations
  AC-SWP-11 the change of account in the employee's history
  AC-ROT-03 the checkbox of the add-account dialog (unticked) and the switch of the card
  AC-EMP-06 removing an account that has an employee asks plainly; the employee keeps its files and needs an account
  AC-TSK-03/04/06 what a task shows (account, log) and that the queue never re-sends a turn of a task (screens S10)
  AC-TSK-01 the task dialog takes text only (screens S3)

Run from desktop/ after `npm run build`:  python3 e2e/employees_ui_e2e.py
Needs xvfb-run and Python Playwright. Work files go to $WORK (default /tmp/e2e-employees/run), screenshots to $OUT.
DEBUG=1 prints an ARIA snapshot at each stop. Exit code 1 when a check fails.
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
WORK = Path(os.environ.get("WORK", "/tmp/e2e-employees/run"))
OUT = Path(os.environ.get("OUT", str(WORK / "img")))
PORT = int(os.environ.get("PORT", "9343"))
DEBUG = os.environ.get("DEBUG") == "1"
BIG_EMPLOYEES = int(os.environ.get("BIG_EMPLOYEES", "200"))
BIG_TASKS = int(os.environ.get("BIG_TASKS", "2000"))
results = []
measures = {}

ALIASES = ["An", "Bình", "Chi", "Dũng"]
NAME = "Biên kịch"
DESC = "Viết kịch bản video ngắn 30 giây"
IDENTITY = "---\nname: Biên kịch\n---\n# Biên kịch\n\nTôi viết **kịch bản ngắn** cho _video_ 30 giây.\n\n- Giọng: `gần gũi`\n"
SOUL = "# Soul\n\nThẳng thắn, ấm áp, **không** dài dòng.\n"
MEMORY = "# Memory\n\n- Khách thích mở đầu bằng câu hỏi.\n"
SKILL = "---\nname: viet-kich-ban\ndescription: Viết kịch bản 30 giây theo khung móc – thân – kêu gọi\n---\n# Viết kịch bản\n\nBước 1: tìm câu móc.\n"
FILES = [
    {"path": "IDENTITY.md", "text": IDENTITY},
    {"path": "SOUL.md", "text": SOUL},
    {"path": "MEMORY.md", "text": MEMORY},
    {"path": "workspace/custom-skills/viet-kich-ban/SKILL.md", "text": SKILL},
    {"path": "memory/2026-12-01.md", "text": "Ghi chú ngày 1/12: khách duyệt bản 2.\n"},
]
REPLY = "## Ba mở đầu\n\n1. **Bạn có biết** vì sao…\n2. _Thử tưởng tượng_…\n3. `Dừng lại 3 giây`\n\n<script>window.__pwned = 1</script><img src=x onerror=\"window.__pwned = 2\">\n\n[xem mẫu](https://example.com/mau)\n"
# Words of the data above, removed before looking for Vietnamese left in the English interface.
DATA_WORDS = [NAME, DESC, "Bình", "Dũng", "Biên tập", "Khách hàng", "Tiếng Việt"]  # “Tiếng Việt” is the language's own name on the switch
VI_CHARS = re.compile(r"[ăâđêôơưĂÂĐÊÔƠƯáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]")


def check(name, ok, note=""):
    results.append({"check": name, "ok": bool(ok), "note": str(note)[:600]})
    print(("PASS " if ok else "FAIL ") + name + (f" — {str(note)[:600]}" if note and (not ok or DEBUG) else ""), flush=True)


async def shot(page, name):
    await asyncio.sleep(0.35)
    await page.screenshot(path=str(OUT / f"{name}.png"))


async def dump(page, label):
    if DEBUG:
        print(f"\n===== {label} =====\n" + await page.locator("body").aria_snapshot() + "\n", flush=True)


async def invoke(page, cmd, data=None):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data or {}])
    if isinstance(r, dict) and "ok" in r:
        if not r["ok"]:
            raise RuntimeError(f"{cmd}: {r.get('error')}")
        return r.get("data")
    return r


async def refused(page, cmd, data):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data])
    return None if (isinstance(r, dict) and r.get("ok")) else json.dumps(r.get("error") if isinstance(r, dict) else r, ensure_ascii=False)


async def snap(page):
    return await invoke(page, "app.snapshot")


async def route(page):
    return (await snap(page))["settings"]["lastRoute"]


async def go(page, r):
    await invoke(page, "__test.navigate", {"route": r})
    await asyncio.sleep(0.5)


async def wait_until(fn, timeout=30, every=0.25):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = await fn()
        if last:
            return last
        await asyncio.sleep(every)
    return last


async def seen(loc, timeout=8):
    async def f():
        return await loc.count() > 0 and await loc.first.is_visible()
    return bool(await wait_until(f, timeout))


async def gone(loc, timeout=8):
    async def f():
        return await loc.count() == 0 or not await loc.first.is_visible()
    return bool(await wait_until(f, timeout))


async def text_of(loc):
    return (await loc.inner_text()).replace("\n", " | ") if await loc.count() else ""


async def employee(page, name):
    return next((e for e in (await snap(page)).get("employees", []) if e["name"] == name), None)


async def account(page, alias):
    return next((a for a in (await snap(page))["accounts"] if a["alias"] == alias), None)


async def task(page, code):
    return (await invoke(page, "task.detail", {"code": code}))


async def task_state(page, code, states):
    async def f():
        d = await task(page, code)
        return d if d["task"]["state"] in states else None
    return await wait_until(f, 40)


async def jobs(page, **f):
    return (await invoke(page, "job.query", {"order": "asc", "limit": 200, **f}))["items"]


def launch(env):
    app = subprocess.Popen(
        ["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", str(ROOT / "node_modules/electron/dist/electron"), "--no-sandbox", f"--remote-debugging-port={PORT}", "."],
        cwd=str(ROOT), env=env, stdout=open(WORK / "app.log", "a"), stderr=subprocess.STDOUT, start_new_session=True,
    )
    for _ in range(120):
        if port_open():
            break
        if app.poll() is not None:
            raise AssertionError(f"the app ended while starting (exit {app.returncode}); see {WORK / 'app.log'}")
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


def stop(app):
    """Ends the app first and its screen after it, and returns only when both are gone — the next launch reuses the
    data folder, the single-instance lock and the debugging port."""
    pgid = app.pid  # start_new_session: xvfb-run leads the group, Xvfb and Electron are in it
    try:
        mains = subprocess.run(["pgrep", "-g", str(pgid), "-f", f"remote-debugging-port={PORT}"], capture_output=True, text=True).stdout.split()
    except Exception:
        mains = []
    for pid in mains:  # the app alone: it closes its store while its screen is still there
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


UNNAMED_JS = r"""
() => {
  const bad = [];
  for (const el of document.querySelectorAll('button, [role=radio], [role=switch], [role=tab], input, select, textarea, [role=progressbar]')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const name = (el.getAttribute('aria-label') || el.getAttribute('title') || (el.tagName === 'BUTTON' || el.getAttribute('role') ? el.textContent : '') || '').trim()
      || (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent.trim()) || (el.closest('label')?.textContent.trim()) || (el.getAttribute('aria-labelledby') ? 'x' : '');
    if (!name) bad.push(el.outerHTML.slice(0, 100));
  }
  return bad;
}
"""

# Wider than the window, or a control pushed out of it: what "breaks" means at 900 px.
OVERFLOW_JS = r"""
() => {
  const w = document.documentElement.clientWidth;
  const out = { width: w, scroll: document.documentElement.scrollWidth, off: [] };
  for (const el of document.querySelectorAll('button, a, input, select, textarea, [role=switch], h1, h2')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (el.closest('.sr-only')) continue;
    let clipped = false;
    for (let n = el.parentElement; n; n = n.parentElement) { const s = getComputedStyle(n); if (/(auto|scroll)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) { clipped = true; break; } }
    if (r.right > w + 1 || r.left < -1 || clipped) out.off.push((el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40) + ` [${Math.round(r.left)}…${Math.round(r.right)}]`);
  }
  return out;
}
"""

# Text a person can read in the app's own chrome (not what the user typed: `data-selectable`), with accessible names.
TEXT_JS = r"""
() => {
  const out = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest('[data-selectable], script, style')) continue;
    const s = n.textContent.trim();
    if (s) out.push(s);
  }
  for (const el of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
    if (el.closest('[data-selectable]')) continue;
    for (const a of ['aria-label', 'title', 'placeholder']) { const v = el.getAttribute(a); if (v) out.push(v); }
  }
  return out;
}
"""

# Scrolls the list at a steady speed (px/s) to its end — the end moves as the next pages arrive — and times every frame.
FRAMES_JS = r"""
async ([label, speed, limitMs]) => {
  const list = document.querySelector(`[role=list][aria-label="${label}"]`);
  if (!list) return null;
  let box = list.parentElement;
  while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (!box) return null;
  box.scrollTop = 0;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const frames = [];
  let rowsMax = 0;
  let endSince = 0;
  const t0 = performance.now();
  let last = t0;
  await new Promise((done) => {
    const step = (now) => {
      const dt = now - last;
      frames.push(dt);
      last = now;
      const max = box.scrollHeight - box.clientHeight;
      box.scrollTop = Math.min(max, box.scrollTop + (speed * dt) / 1000);
      rowsMax = Math.max(rowsMax, list.querySelectorAll('[role=listitem]').length);
      const atEnd = box.scrollTop >= max - 1;
      endSince = atEnd ? endSince || now : 0;
      if ((atEnd && now - endSince > 800 && box.getAttribute('aria-busy') !== 'true') || now - t0 > limitMs) done();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  frames.shift();
  const sorted = [...frames].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const rows = [...list.querySelectorAll('[role=listitem]')];
  const lowest = rows.sort((x, y) => y.getBoundingClientRect().top - x.getBoundingClientRect().top)[0];
  return {
    frames: frames.length, seconds: +((last - t0) / 1000).toFixed(1), median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: +sorted[sorted.length - 1].toFixed(1),
    over34: frames.filter((f) => f > 34).length, over50: frames.filter((f) => f > 50).length, over100: frames.filter((f) => f > 100).length,
    rowsMax, scrolledPx: Math.round(box.scrollTop), totalPx: Math.round(list.getBoundingClientRect().height), lastRow: (lowest?.textContent || '').slice(0, 80),
  };
}
"""

# Which rows changed their text within `ms`, by the row's accessible name. `ticking` are the rows that changed in two
# or more different seconds — a clock. A row whose “… phút trước” turns over changes once a minute: that is `changed`,
# not `ticking` (AC-UI-07 is about the clock: only a task that runs has one).
TICKS_JS = r"""
async ([label, ms]) => {
  const list = document.querySelector(`[role=list][aria-label="${label}"]`);
  if (!list) return null;
  const seen = new Map();
  const t0 = performance.now();
  const mo = new MutationObserver((ms) => {
    const second = Math.floor((performance.now() - t0) / 1000);
    for (const m of ms) {
      const row = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('[role=listitem]');
      if (!row) continue;
      const key = (row.querySelector('[aria-label]')?.getAttribute('aria-label') || row.textContent).slice(0, 60);
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(second);
    }
  });
  mo.observe(list, { subtree: true, childList: true, characterData: true });
  await new Promise((r) => setTimeout(r, ms));
  mo.disconnect();
  return { rows: list.querySelectorAll('[role=listitem]').length, changed: [...seen.keys()], ticking: [...seen].filter(([, at]) => at.size >= 2).map(([key]) => key) };
}
"""


# ------------------------------------------------------------------------------------------------ helpers on screens

def dialog(page, name=None):
    return page.get_by_role("dialog", name=name) if name else page.get_by_role("dialog")


async def toast(page, text, timeout=10):
    return await seen(page.get_by_text(text, exact=False), timeout)


async def focus_stays_in(page, box, presses=14):
    """Tab (and Shift+Tab) never leaves the dialog."""
    inside = "() => !!document.activeElement && !!document.activeElement.closest('[role=dialog]')"
    ok = await page.evaluate(inside)
    for i in range(presses):
        await page.keyboard.press("Shift+Tab" if i % 5 == 4 else "Tab")
        ok = ok and await page.evaluate(inside)
    return ok


async def vietnamese_left(page, extra=()):
    words = sorted(set(DATA_WORDS) | set(extra), key=len, reverse=True)
    left = []
    for s in await page.evaluate(TEXT_JS):
        t = s
        for w in words:
            t = t.replace(w, " ")
        if VI_CHARS.search(t):
            left.append(s[:80])
    return sorted(set(left))


async def no_overflow(page, where):
    o = await page.evaluate(OVERFLOW_JS)
    check(f"UI-05 900 px: {where} fits (no sideways scroll, nothing pushed out)", o["scroll"] <= o["width"] + 1 and not o["off"], json.dumps(o, ensure_ascii=False))


async def all_named(page, where):
    bad = await page.evaluate(UNNAMED_JS)
    check(f"UI-05 every control has a name — {where}", not bad, bad[:4])


# ------------------------------------------------------------------------------------------------ the main run

async def scenario(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.set_viewport_size({"width": 1440, "height": 900})
    for k, v in (("riskAccepted", True), ("onboardingStep", 4), ("language", "vi")):
        await invoke(page, "settings.set", {"key": k, "value": v})
    await invoke(page, "proxy.import", {"text": "\n".join(f"198.51.100.{40 + i}:8080:u{i}:p{i}" for i in range(len(ALIASES)))})
    await invoke(page, "proxy.testAll")
    await asyncio.sleep(1.5)
    proxies = [x["id"] for x in (await snap(page))["proxies"]]
    ids = {}
    for i, alias in enumerate(ALIASES):
        a = await invoke(page, "account.add", {"alias": alias, "avatar": i, "proxyId": proxies[i]})
        ids[alias] = a["id"]
        await invoke(page, "account.checkSession", {"id": a["id"]})

    async def all_ready():
        s = await snap(page)
        return len(s["accounts"]) == len(ALIASES) and all(a["state"] == "ready" for a in s["accounts"])
    check("setup: four fake accounts ready", bool(await wait_until(all_ready, 40)))
    check("ROT-03: an account is added with “Vẫn dùng để tạo ảnh/video” off", all(a["mediaWhenStaffed"] is False for a in (await snap(page))["accounts"]))
    await invoke(page, "__test.museFs", {"accountId": ids["An"], "files": FILES})

    # The first start is on the welcome steps: leave them the way a person does.
    enter = page.get_by_role("button", name="Vào Studio")
    if await seen(enter, 3):
        await enter.click()

    # ---------------------------------------------------------------- AC-UI-01 — sidebar, empty state
    await page.get_by_role("navigation", name="Điều hướng chính").get_by_role("button", name="Nhân viên", exact=True).click()
    check("UI-01 sidebar item “Nhân viên” opens /employees", bool(await wait_until(lambda: _is(route(page), "/employees"), 5)), await route(page))
    main = page.get_by_role("main")
    check("UI-01 empty state: “Chưa có nhân viên”", await seen(main.get_by_role("heading", name="Chưa có nhân viên")))
    first = main.get_by_role("button", name="Tạo nhân viên đầu tiên")
    check("UI-01 empty state: “Tạo nhân viên đầu tiên” button", await seen(first))
    await dump(page, "employees empty")
    await shot(page, "e01_empty")

    # ---------------------------------------------------------------- S1a — create, keyboard (AC-UI-05)
    await first.click()
    dlg = dialog(page, "Tạo nhân viên")
    check("S1a dialog opens", await seen(dlg))
    check("UI-05 dialog takes the focus and keeps it (Tab / Shift+Tab)", await focus_stays_in(page, dlg))
    await all_named(page, "create dialog")
    await page.keyboard.press("Escape")
    check("UI-05 Esc closes the dialog", await gone(dlg))
    check("UI-05 Esc created nothing", not (await snap(page)).get("employees"))
    await main.get_by_role("button", name="Tạo nhân viên", exact=True).click()
    await dlg.get_by_role("radio", name="Tài khoản rời").click()
    await dlg.get_by_role("combobox", name="Tài khoản rời").select_option(label="An")
    await dlg.get_by_label("Tên nhân viên").fill(NAME)
    await dlg.get_by_label("Mô tả").fill(DESC)
    await shot(page, "e02_create")
    await dlg.get_by_role("button", name="Tạo nhân viên").click()
    check("S1a toast “Đã tạo nhân viên Biên kịch”", await toast(page, f"Đã tạo nhân viên {NAME}"))

    async def synced():
        e = await employee(page, NAME)
        return e if e and e.get("syncedAt") and e["status"] == "idle" else None
    emp = await wait_until(synced, 40)
    check("S1a employee created from account An and backed up", bool(emp) and emp["accountId"] == ids["An"] and emp["fileCount"] == len(FILES), json.dumps(emp, ensure_ascii=False)[:300])
    eid = emp["id"]

    # ---------------------------------------------------------------- AC-UI-01 — the card
    await go(page, "/employees")
    card = main.get_by_role("list", name="Danh sách nhân viên").get_by_role("button", name=f"{NAME} — Rảnh")
    check("UI-01 card: name + status", await seen(card))
    ct = await text_of(card)
    check("UI-01 card: account", "Tài khoản" in ct and "An" in ct, ct)
    check("UI-01 card: work in hand", "Không có việc đang mở" in ct, ct)
    check("UI-01 card: latest backup", "Sao lưu" in ct and ("vừa xong" in ct or "trước" in ct), ct)
    await shot(page, "e03_list")
    await card.focus()
    await page.keyboard.press("Enter")
    check("UI-05 Enter on the card opens the employee", bool(await wait_until(lambda: _is(route(page), f"/employees/{eid}"), 5)), await route(page))

    # ---------------------------------------------------------------- AC-UI-02 — the detail page
    head = main.get_by_role("region", name=NAME, exact=True)
    check("UI-02 header: name, handle, status", await seen(head.get_by_role("heading", name=NAME)) and "@bien-kich" in await text_of(head) and "Rảnh" in await text_of(head), await text_of(head))
    ht = await text_of(head)
    check("UI-02 header: account + latest backup", "An" in ht and f"{len(FILES)} tệp" in ht, ht)
    for b in ("Giao việc", "Sao lưu ngay", "Xuất ZIP"):
        check(f"UI-02 header button “{b}”", await main.get_by_role("button", name=b, exact=True).first.is_visible())
    check("UI-02 header button “Đổi tài khoản”", await head.get_by_role("button", name="Đổi tài khoản").is_visible())
    for title, want in (("Identity", "Tôi viết kịch bản ngắn cho video 30 giây."), ("Soul", "Thẳng thắn, ấm áp, không dài dòng."), ("Memory", "Khách thích mở đầu bằng câu hỏi.")):
        t = await text_of(main.get_by_role("region", name=title, exact=True))
        check(f"UI-02 card {title}: plain lines, no Markdown marks", want in t and "**" not in t and "# " not in t and "`" not in t, t)
    check("UI-02 skills listed", await seen(main.get_by_role("list", name="Skill").get_by_role("button", name="Mở skill viet-kich-ban")))
    check("UI-02 headings read as words (count apart from the title)", await seen(main.get_by_role("heading", name="Skill 1", exact=True)), await main.get_by_role("heading").all_inner_texts())
    check("UI-02 recent tasks section", await seen(main.get_by_role("heading", name="Việc gần đây")))
    check("UI-02 account history section", await seen(main.get_by_role("heading", name="Lịch sử đổi tài khoản")))
    files = main.get_by_role("button", name="Tất cả tệp")
    await files.click()
    check("UI-02 “Tất cả tệp” lists the profile's files", await seen(main.get_by_text("memory/2026-12-01.md").first) or await seen(main.get_by_text("2026-12-01.md").first))
    backups = main.get_by_role("button", name="Bản sao lưu")
    await backups.click()
    bl = main.get_by_role("list", name="Bản sao lưu")
    check("UI-02 “Bản sao lưu”: a snapshot with Tải ZIP + Khôi phục", await seen(bl.get_by_role("button", name="Tải ZIP", exact=False).first) and await seen(bl.get_by_role("button", name="Khôi phục", exact=False).first))
    await dump(page, "detail")
    await all_named(page, "employee page")
    await page.screenshot(path=str(OUT / "e04_detail.png"), full_page=True)
    await files.click()
    await backups.click()

    # Xuất ZIP writes a package (the save dialog is named up front in test mode).
    await main.get_by_role("button", name="Xuất ZIP", exact=True).click()
    save = WORK / "save"

    async def zipped():
        return [p.name for p in save.glob("*.zip")]
    zips = await wait_until(zipped, 15)
    check("UI-02 “Xuất ZIP” saves a package", bool(zips) and (save / zips[0]).read_bytes()[:2] == b"PK", zips)

    # S2c — read, edit, save one file; the app writes it to Muse and reads it back.
    await main.get_by_role("button", name="Sửa Soul").click()
    await dump(page, "file editor")
    ed = page.get_by_role("dialog").filter(has_text="SOUL.md")
    box = ed.get_by_role("textbox").first
    check("S2c editor opens with the file's text", await seen(box) and "Thẳng thắn" in await box.input_value())
    await box.fill(SOUL + "\nLuôn hỏi lại khi đề bài mơ hồ.\n")
    await ed.get_by_role("button", name="Lưu", exact=True).click()
    check("S2c toast “Đã lưu SOUL.md”", await toast(page, "Đã lưu SOUL.md"))
    check("S2c after the save the panel shows the saved text", bool(await wait_until(lambda: _has(ed, "Luôn hỏi lại khi đề bài mơ hồ."), 5)) and await ed.get_by_role("button", name="Sửa", exact=True).count() == 1)
    await page.keyboard.press("Escape")
    check("UI-05 Esc right after “Đã lưu” closes the file panel", await gone(ed, 4))
    soul = main.get_by_role("region", name="Soul", exact=True)
    check("S2c the card shows the new text", bool(await wait_until(lambda: _has(soul, "Luôn hỏi lại khi đề bài mơ hồ."), 6)), await text_of(soul))

    # Sao lưu ngay: nothing changed after our own write; one file changed after Muse changed it.
    await main.get_by_role("button", name="Sao lưu ngay", exact=True).click()
    check("PRF “Sao lưu ngay”: no change (the edit above is already on Muse)", await toast(page, "Đã sao lưu · không có gì thay đổi"))
    await invoke(page, "__test.museFs", {"accountId": ids["An"], "files": [{"path": "MEMORY.md", "text": MEMORY + "- Khách tên Khách hàng A thích bản 2.\n"}]})
    await main.get_by_role("button", name="Sao lưu ngay", exact=True).click()
    check("PRF “Sao lưu ngay”: 1 file changed on Muse", await toast(page, "Đã sao lưu · 1 tệp đổi"))

    # ---------------------------------------------------------------- S3 — give a task (AC-TSK-01: text only)
    await invoke(page, "__test.gw", {"accountId": ids["An"], "completeMs": 900, "replyText": REPLY, "replyFiles": [{"name": "ba-mo-dau.md", "mime": "text/markdown", "text": "# Ba mở đầu\n1. …\n"}]})
    await page.locator("body").click(position={"x": 700, "y": 8})
    await page.keyboard.press("n")
    give = dialog(page, f"Giao việc cho {NAME}")
    check("S3 key N opens “Giao việc cho Biên kịch”", await seen(give))
    check("S3 the task dialog takes text only (no attachment control)", await give.locator("input[type=file]").count() == 0 and await give.get_by_role("button", name=re.compile("đính kèm|tệp", re.I)).count() == 0)
    await all_named(page, "task dialog")
    prompt1 = "Viết 3 mở đầu cho video giới thiệu quán cà phê sách"
    await give.get_by_label("Nội dung việc").fill(prompt1)
    await shot(page, "e05_assign")
    await page.keyboard.press("Control+Enter")
    check("S3 toast “Đã giao việc V-0001 cho Biên kịch”", await toast(page, f"Đã giao việc V-0001 cho {NAME}"))
    check("S3 the new task opens", bool(await wait_until(lambda: _is(route(page), f"/employees/{eid}/tasks/V-0001"), 5)), await route(page))

    # ---------------------------------------------------------------- AC-UI-03 — a task
    d1 = await task_state(page, "V-0001", ("done", "failed"))
    check("TSK-03 the turn ran on the employee's account", bool(d1) and d1["task"]["state"] == "done" and d1["task"].get("accountId", ids["An"]) == ids["An"], json.dumps(d1["task"] if d1 else None, ensure_ascii=False)[:300])
    drawer = dialog(page, "Việc V-0001")
    check("UI-03 task panel shows the code + state", await seen(drawer) and "V-0001" in await text_of(drawer) and bool(await wait_until(lambda: _has(drawer, "Xong"), 10)))
    await dump(page, "task done")
    dt = await text_of(drawer)
    check("UI-03 the request as given", prompt1 in dt)
    log = drawer.get_by_role("list", name="Dòng việc")
    lt = await text_of(log)
    check("TSK-04 log: given “Trong app”, started on An, sent, answered — in that order", all(w in lt for w in ("Trong app", "An")) and await log.get_by_role("listitem").count() >= 4, lt)
    res = drawer.get_by_role("heading", name="Ba mở đầu")
    check("UI-03 answer rendered as Markdown (heading, bold)", await seen(res) and await drawer.locator("strong", has_text="Bạn có biết").count() == 1)
    check("UI-03 answer rendered as Markdown (_italic_, no marker left)", await drawer.locator("em", has_text="Thử tưởng tượng").count() == 1 and "_Thử" not in dt and "](" not in dt, dt[-500:])
    link = drawer.get_by_role("button", name="xem mẫu", exact=True)
    check("UI-03 a link of the answer is a button, never an address the app follows by itself", await link.count() == 1 and await drawer.locator("a[href]").count() == 0)
    await link.click()
    ask = dialog(page, "Mở liên kết ngoài app?")
    check("UI-03 the link asks first and shows the whole address", await seen(ask) and "https://example.com/mau" in await text_of(ask))
    await ask.get_by_role("button", name="Không", exact=True).click()
    check("UI-03 saying no to the link closes the question and opens nothing", await gone(ask))
    unsafe = await page.evaluate("() => ({ pwned: window.__pwned ?? null, scripts: document.querySelectorAll('[role=dialog] script, [role=dialog] img[onerror], [role=dialog] [onclick]').length, js: Array.from(document.querySelectorAll('[role=dialog] a')).filter((a) => /^javascript:/i.test(a.getAttribute('href') || '')).length })")
    check("UI-03 Markdown is safe: script and handler of the answer never ran", unsafe == {"pwned": None, "scripts": 0, "js": 0}, unsafe)
    check("UI-03 file Muse returned is listed", "ba-mo-dau.md" in dt, dt[-400:])
    check("UI-03 done: Nhắn tiếp + Chép mã + Xoá việc; no Huỷ, no Chạy lại", await drawer.get_by_label("Nội dung nhắn tiếp").is_visible() and await drawer.get_by_role("button", name="Chép mã").is_visible() and await drawer.get_by_role("button", name="Xoá việc").is_visible() and await drawer.get_by_role("button", name="Huỷ việc").count() == 0 and await drawer.get_by_role("button", name="Chạy lại").count() == 0)
    await all_named(page, "task panel")
    await shot(page, "e06_task_done")

    # Nhắn tiếp → turn 2 in the same task.
    await invoke(page, "__test.gw", {"accountId": ids["An"], "replyText": "Bản chỉnh: mở đầu số 2 ngắn hơn."})
    follow = "Rút gọn mở đầu số 2 còn một câu"
    await drawer.get_by_label("Nội dung nhắn tiếp").fill(follow)
    await page.keyboard.press("Control+Enter")
    check("UI-03 toast “Đã nhắn tiếp cho V-0001”", await toast(page, "Đã nhắn tiếp cho V-0001"))

    async def two_turns():
        d = await task(page, "V-0001")
        return d if d["task"]["state"] == "done" and len(d["turns"]) == 2 and d["turns"][1].get("answer") else None
    d1 = await wait_until(two_turns, 40)
    check("UI-03 follow-up answered as turn 2", bool(d1), json.dumps((await task(page, "V-0001"))["turns"], ensure_ascii=False)[:300])
    check("UI-03 the panel shows turn 2 and its answer", bool(await wait_until(lambda: _has(drawer, "Bản chỉnh: mở đầu số 2 ngắn hơn."), 10)) and follow in await text_of(drawer))

    # A running task: clock, Huỷ; a cancelled task: Chạy lại.
    await page.keyboard.press("Escape")
    check("UI-05 Esc closes the task panel", await gone(drawer) and bool(await wait_until(lambda: _is(route(page), f"/employees/{eid}"), 5)), await route(page))
    await invoke(page, "__test.gw", {"accountId": ids["An"], "completeMs": 600000, "replyText": "Xong việc dài."})
    await main.get_by_role("button", name="Giao việc", exact=True).first.click()
    prompt2 = "Tóm tắt báo cáo quý 3 thành 5 gạch đầu dòng"
    await give.get_by_label("Tiêu đề (tuỳ chọn)").fill("Tóm tắt báo cáo quý 3")
    await give.get_by_label("Nội dung việc").fill(prompt2)
    await give.get_by_role("button", name="Giao việc").click()
    check("S3 second task V-0002", await toast(page, f"Đã giao việc V-0002 cho {NAME}"))
    await task_state(page, "V-0002", ("running",))
    drawer2 = dialog(page, "Việc V-0002")
    check("UI-03 running: “Đang chờ Muse trả lời” + a clock", bool(await wait_until(lambda: _has(drawer2, "Đang chờ Muse trả lời"), 10)))
    a = await text_of(drawer2.get_by_role("status").filter(has_text="Đang chờ Muse trả lời"))
    await asyncio.sleep(2.2)
    b = await text_of(drawer2.get_by_role("status").filter(has_text="Đang chờ Muse trả lời"))
    check("UI-03 running: the clock moves", a != b, f"{a} → {b}")
    check("UI-03 running: Huỷ việc, no Chạy lại, no reply box", await drawer2.get_by_role("button", name="Huỷ việc").is_visible() and await drawer2.get_by_role("button", name="Chạy lại").count() == 0 and await drawer2.get_by_label("Nội dung nhắn tiếp").count() == 0)
    await shot(page, "e07_task_running")
    await go(page, "/employees")
    ct = await text_of(main.get_by_role("list", name="Danh sách nhân viên").get_by_role("button", name=NAME, exact=False).first)
    check("UI-01 card shows the work in hand while a task runs", "Đang làm việc" in ct and "V-0002" in ct or "Tóm tắt báo cáo quý 3" in ct, ct)
    await go(page, f"/employees/{eid}/tasks/V-0002")
    await drawer2.get_by_role("button", name="Huỷ việc").click()
    ask = dialog(page, "Huỷ việc V-0002?")
    check("UI-03 Huỷ asks first", await seen(ask))
    await dump(page, "cancel confirm")
    await ask.get_by_role("button", name="Huỷ việc").click()
    check("UI-03 toast “Đã huỷ V-0002”", await toast(page, "Đã huỷ V-0002"))
    d2 = await task_state(page, "V-0002", ("cancelled",))
    check("UI-03 cancelled: Chạy lại offered", bool(d2) and bool(await wait_until(lambda: _has(drawer2, "Đã huỷ"), 8)) and await drawer2.get_by_role("button", name="Chạy lại").is_visible())
    lt = await text_of(drawer2.get_by_role("list", name="Dòng việc"))
    check("TSK-04 log has the cancellation", "huỷ" in lt.lower(), lt)

    # ---------------------------------------------------------------- AC-TSK-06 / screens S10 — the queue never re-sends a turn
    cancelled_job = d2["task"]["jobId"] if d2 else None
    done_job = d1["task"]["jobId"] if d1 else None
    for what, jid in (("a cancelled turn", cancelled_job), ("an answered turn", done_job)):
        r = [await refused(page, "job.retry", {"jobId": jid}), await refused(page, "job.changeAccount", {"jobId": jid, "accountPref": "auto"}), await refused(page, "job.resolveReview", {"jobId": jid, "resolution": "resend"})]
        check(f"TSK-06 queue commands on {what} are refused (retry, change account, resend)", all(r), r)
    sent_before = len([j for j in await jobs(page, kind="chat")])
    await go(page, f"/queue/{cancelled_job}")
    jd = page.get_by_role("dialog").filter(has_text=prompt2)
    await dump(page, "queue drawer of a task turn")
    check("S10 queue panel of a task's turn offers “Mở việc V-0002”", await seen(jd.get_by_role("button", name="Mở việc V-0002")))
    hidden = [n for n in ("Gửi lại", "Thử lại", "Đổi tài khoản", "Tạo lại", "Sửa và gửi lại", "Hỏi tiếp") if await jd.get_by_role("button", name=n, exact=True).count()]
    check("S10 … and none of the re-send actions", not hidden, hidden)
    await shot(page, "e08_queue_turn")
    await jd.get_by_role("button", name="Mở việc V-0002").click()
    check("S10 “Mở việc” leads to the task", bool(await wait_until(lambda: _is(route(page), "/employees/tasks/V-0002", f"/employees/{eid}/tasks/V-0002"), 5)), await route(page))
    await go(page, "/")
    await page.get_by_role("radio", name="Hỏi đáp", exact=True).click()
    art = page.get_by_role("article").filter(has_text=prompt1).first
    if await seen(art, 5):
        check("S10 Studio card of a task's turn: “Mở việc V-0001”, no “Hỏi tiếp”", await art.get_by_role("button", name="Mở việc V-0001").count() == 1 and await art.get_by_role("button", name="Hỏi tiếp").count() == 0, await text_of(art))
    else:
        check("S10 Studio does not list a task's turn as a chat of its own", True)
    check("TSK-06 nothing was sent behind the task's back", len(await jobs(page, kind="chat")) == sent_before)

    # Chạy lại, asked for at the task: one more turn, answered.
    await invoke(page, "__test.gw", {"accountId": ids["An"], "completeMs": 900, "replyText": "5 gạch đầu dòng của quý 3."})
    await go(page, f"/employees/{eid}/tasks/V-0002")
    await drawer2.get_by_role("button", name="Chạy lại").click()
    check("UI-03 toast “Đã xếp V-0002 chạy lại”", await toast(page, "Đã xếp V-0002 chạy lại"))
    d2 = await task_state(page, "V-0002", ("done", "failed"))
    check("UI-03 “Chạy lại” at the task sends once more and gets the answer", bool(d2) and d2["task"]["state"] == "done", json.dumps(d2["task"] if d2 else None, ensure_ascii=False)[:300])
    check("UI-03 the turn of a re-run is named “Chạy lại · lượt 2”, not a follow-up", bool(await wait_until(lambda: _has(drawer2, "Chạy lại · lượt 2"), 8)) and "Nhắn tiếp · lượt 2" not in await text_of(drawer2), (await text_of(drawer2))[:400])
    await page.keyboard.press("Escape")
    await go(page, f"/employees/{eid}/tasks/V-0001")
    first = dialog(page, "Việc V-0001")
    check("UI-03 a follow-up keeps its own name (V-0001: “Nhắn tiếp · lượt 2”)", bool(await wait_until(lambda: _has(first, "Nhắn tiếp · lượt 2"), 8)) and "Chạy lại · lượt" not in await text_of(first), (await text_of(first))[:400])
    await page.keyboard.press("Escape")
    await gone(first)

    # ---------------------------------------------------------------- S5 — every task
    await go(page, "/employees/tasks")
    rows = main.get_by_role("list", name="Danh sách việc").get_by_role("listitem")
    check("S5 “Tất cả việc” lists both tasks", bool(await wait_until(lambda: _count(rows, 2), 8)), await rows.all_inner_texts())
    await main.get_by_label("Tìm theo mã việc").fill("V-0001")
    check("S5 search by code", bool(await wait_until(lambda: _count(rows, 1), 8)) and "V-0001" in await text_of(rows.first))
    await main.get_by_label("Tìm theo mã việc").fill("V-9999")
    check("S5 empty by filter", await seen(main.get_by_text("Không có việc nào khớp bộ lọc")))
    await main.get_by_label("Tìm theo mã việc").fill("")
    await all_named(page, "all tasks")
    await shot(page, "e09_all_tasks")

    # ---------------------------------------------------------------- S6 / S6a — change of account (AC-SWP-08, AC-SWP-11)
    await invoke(page, "__test.museFs", {"accountId": ids["Bình"], "files": [{"path": "IDENTITY.md", "text": "# Cũ\n"}, {"path": "memory/cu.md", "text": "ghi chú cũ\n"}, {"path": "workspace/custom-skills/cu/SKILL.md", "text": "---\nname: cu\ndescription: skill cũ\n---\n"}]})
    await go(page, f"/employees/{eid}")
    await head.get_by_role("button", name="Đổi tài khoản").click()
    sw = dialog(page, f"Đổi tài khoản cho {NAME}")
    check("S6 dialog opens", await seen(sw))
    await sw.get_by_role("combobox", name="Tài khoản đích").select_option(label="Bình")
    check("S6 “Nạp thêm” by default: a preview, no clean-up warning", bool(await wait_until(lambda: _has(sw, "Xem trước:"), 15)) and "Làm sạch tài khoản" not in await text_of(sw), await text_of(sw))
    start = sw.get_by_role("button", name="Bắt đầu đổi")
    check("S6 “Nạp thêm” needs no typed confirmation", await start.is_enabled())
    await sw.get_by_role("radio", name="Làm sạch rồi nạp").click()
    check("SWP-08 names the target and the number of files to delete", bool(await wait_until(lambda: _has(sw, "Làm sạch tài khoản Bình: 2 tệp trên tài khoản này sẽ bị xoá."), 15)), await text_of(sw))
    st = await text_of(sw)
    check("SWP-08 says old conversations cannot be deleted from the app", "Hội thoại cũ của tài khoản này không xoá được từ app; muốn xoá hết, dùng nút Reset trong Settings › Data controls của Muse." in st, st)
    check("SWP-08 preview counts", "Xoá 2" in st and "Ghi" in st, st)
    check("S6a start is locked until the account's name is typed", not await start.is_enabled())
    await sw.get_by_label("Gõ “Bình” để xác nhận").fill("Binh")
    check("S6a a wrong name keeps it locked", "Tên chưa khớp" in await text_of(sw) and not await start.is_enabled())
    await sw.get_by_role("button", name=re.compile("Xem 2 tệp sẽ xoá")).click()
    check("S6a lists the files that will be deleted", "memory/cu.md" in await text_of(sw) and "workspace/custom-skills/cu/SKILL.md" in await text_of(sw))
    await all_named(page, "change of account dialog")
    await dump(page, "swap confirm")
    await shot(page, "e10_swap_clean")
    await sw.get_by_label("Gõ “Bình” để xác nhận").fill("Bình")
    await start.click()
    check("S6 finishes: “Biên kịch đã chuyển sang Bình”", bool(await wait_until(lambda: _has(sw, f"{NAME} đã chuyển sang Bình"), 60)), await text_of(sw))
    st = await text_of(sw)
    check("SWP-08 nowhere claims conversations were deleted", not re.search(r"đã xoá (hết )?(các )?hội thoại|hội thoại (cũ )?đã (được )?xoá", st, re.I), st)
    await shot(page, "e11_swap_done")
    await sw.get_by_role("button", name="Đóng").last.click()
    e = await employee(page, NAME)
    left = (await invoke(page, "__test.museFs", {"accountId": ids["Bình"]}))["paths"]
    check("S6 the employee now works on Bình; the old files of Bình are gone, the profile is there", e["accountId"] == ids["Bình"] and "memory/cu.md" not in left and "workspace/custom-skills/cu/SKILL.md" not in left and "SOUL.md" in left and "memory/2026-12-01.md" in left, left)
    hist = main.get_by_role("list", name="Lịch sử đổi tài khoản")
    hx = await text_of(hist)
    check("SWP-11 history on the page: from → to, mode, reason, counts, result", bool(await wait_until(lambda: _count(hist.get_by_role("listitem"), 1), 8)) and all(w in hx for w in ("An", "Bình", "Làm sạch rồi nạp", "Xoá 2")), hx)
    check("SWP-11 history says who asked (by hand)", "tự tay" in hx.lower() or "Tự tay" in hx, hx)
    await page.screenshot(path=str(OUT / "e12_detail_after_swap.png"), full_page=True)
    d1 = await task(page, "V-0001")
    check("TSK-08 tasks stay with the employee after the change", d1["task"]["employeeId"] == eid and d1["task"]["state"] == "done")

    # ---------------------------------------------------------------- AC-UI-06 / AC-ROT-03 — the account page
    await go(page, "/accounts")
    acc = main.get_by_role("article", name="Bình", exact=False)
    check("UI-06 the card of Bình names its employee", await seen(acc.get_by_role("button", name=f"Mở trang nhân viên {NAME}")))
    swi = acc.get_by_role("switch", name="Vẫn dùng Bình để tạo ảnh/video")
    check("UI-06 switch “Vẫn dùng để tạo ảnh/video” on the card, off by default", await seen(swi) and await swi.get_attribute("aria-checked") == "false" and "Vẫn dùng để tạo ảnh/video" in await text_of(acc), await text_of(acc))
    await swi.click()
    check("ROT-03 the switch is stored on the account", bool(await wait_until(lambda: _media(page, "Bình", True), 8)) and await swi.get_attribute("aria-checked") == "true")
    check("ROT-03 a free account says it always takes image/video work", "Chưa gắn — tài khoản rời" in await text_of(main.get_by_role("article", name="An", exact=False)), await text_of(main.get_by_role("article", name="An", exact=False)))
    await all_named(page, "accounts")
    await shot(page, "e13_accounts")
    await main.get_by_role("button", name=re.compile("Thêm tài khoản")).first.click()
    add = dialog(page, "Thêm tài khoản Muse")
    box = add.get_by_role("checkbox", name="Vẫn dùng để tạo ảnh/video khi đã gắn nhân viên")  # a part of the name is enough
    check("ROT-03 add-account dialog has the checkbox, unticked", await seen(box) and not await box.is_checked(), await text_of(add))
    await shot(page, "e14_add_account")
    await page.keyboard.press("Escape")
    await gone(add, 4)
    await acc.get_by_role("button", name=f"Mở trang nhân viên {NAME}").click()
    check("UI-06 the label leads to the employee", bool(await wait_until(lambda: _is(route(page), f"/employees/{eid}"), 5)), await route(page))

    # ---------------------------------------------------------------- AC-UI-04 — English
    await go(page, f"/employees/{eid}/tasks/V-0002")
    vi_log = await text_of(dialog(page, "Việc V-0002").get_by_role("list", name="Dòng việc"))
    await invoke(page, "settings.set", {"key": "language", "value": "en"})
    await asyncio.sleep(0.8)
    data = [prompt1, prompt2, follow, "Tóm tắt báo cáo quý 3", "5 gạch đầu dòng của quý 3.", "Xong việc dài.", "Bản chỉnh: mở đầu số 2 ngắn hơn.", "Ba mở đầu", "Bạn có biết", "Thử tưởng tượng", "Dừng lại 3 giây", "xem mẫu", "ba-mo-dau.md", "Luôn hỏi lại khi đề bài mơ hồ.", "Thẳng thắn, ấm áp, không dài dòng.", "Tôi viết kịch bản ngắn cho video 30 giây.", "Giọng: gần gũi", "Khách thích mở đầu bằng câu hỏi.", "Khách tên Khách hàng A thích bản 2.", "Viết kịch bản 30 giây theo khung móc – thân – kêu gọi", "vì sao…"]
    await dump(page, "task EN")
    en_drawer = page.get_by_role("dialog").filter(has_text="V-0002")
    en_log = await text_of(en_drawer.get_by_role("list").filter(has_text="An").first) if await en_drawer.count() else ""
    check("UI-04 the task's log follows the language", bool(en_log) and en_log != vi_log and not VI_CHARS.search(en_log.replace("Bình", "")), en_log)
    left = await vietnamese_left(page, data)
    check("UI-04 task panel in English: no Vietnamese left", not left, left[:8])
    await shot(page, "e15_task_en")
    await page.keyboard.press("Escape")
    await asyncio.sleep(0.4)
    left = await vietnamese_left(page, data)
    check("UI-04 employee page in English: no Vietnamese left", not left, left[:8])
    for name in ("Settings",):
        b = main.get_by_role("button", name=name, exact=True)
        if await b.count():
            await b.click()
    left = await vietnamese_left(page, data)
    check("UI-04 employee page with its settings open: no Vietnamese left", not left, left[:8])
    await page.screenshot(path=str(OUT / "e16_detail_en.png"), full_page=True)
    await go(page, "/employees")
    left = await vietnamese_left(page, data)
    check("UI-04 employee list in English: no Vietnamese left", not left, left[:8])
    await go(page, "/employees/tasks")
    await asyncio.sleep(0.5)
    left = await vietnamese_left(page, data)
    check("UI-04 all tasks in English: no Vietnamese left", not left, left[:8])
    await go(page, "/accounts")
    left = await vietnamese_left(page, data)
    check("UI-04 accounts in English: no Vietnamese left", not left, left[:8])
    await invoke(page, "settings.set", {"key": "language", "value": "vi"})
    await asyncio.sleep(0.6)

    # ---------------------------------------------------------------- AC-UI-05 — 900 px wide
    await page.set_viewport_size({"width": 900, "height": 700})
    await asyncio.sleep(0.5)
    for where, r in (("employee list", "/employees"), ("all tasks", "/employees/tasks"), ("employee page", f"/employees/{eid}"), ("task panel", f"/employees/{eid}/tasks/V-0001"), ("accounts", "/accounts")):
        await go(page, r)
        await asyncio.sleep(0.4)
        await no_overflow(page, where)
        await page.screenshot(path=str(OUT / f"e17_900_{where.replace(' ', '_')}.png"))
    await go(page, f"/employees/{eid}")
    await head.get_by_role("button", name="Đổi tài khoản").click()
    await asyncio.sleep(0.5)
    await no_overflow(page, "change of account dialog")
    await page.keyboard.press("Escape")
    await page.set_viewport_size({"width": 1440, "height": 900})
    await asyncio.sleep(0.4)

    # ---------------------------------------------------------------- AC-EMP-06 / screens S7a — remove an account with an employee
    await invoke(page, "__test.museFs", {"accountId": ids["Chi"], "files": [{"path": "IDENTITY.md", "text": "# Biên tập\n\nSoát lỗi chính tả.\n"}]})
    e2 = await invoke(page, "employee.create", {"name": "Biên tập", "description": "Soát lỗi và biên tập bài viết", "avatar": 4, "accountId": ids["Chi"]})

    async def synced2():
        x = await employee(page, "Biên tập")
        return x if x and x.get("syncedAt") and x["status"] == "idle" else None
    e2 = await wait_until(synced2, 40)
    await go(page, "/accounts")
    for alias, owned in (("Dũng", False), ("Chi", True)):
        await main.get_by_role("button", name=f"Thao tác cho {alias}").click()
        await page.get_by_role("menuitem", name="Xoá tài khoản").click()
        rm = dialog(page, f"Xoá tài khoản {alias}?")
        await seen(rm)
        rt = await text_of(rm)
        if not owned:
            check("S7a a free account: no employee warning", "Biên tập" not in rt and "Cần tài khoản" not in rt, rt)
            await page.keyboard.press("Escape")
            await gone(rm, 4)
            continue
        check("EMP-06 removing Chi says plainly what happens to “Biên tập”", all(w in rt for w in ("Biên tập", "Cần tài khoản", "Sao lưu ngay")), rt)
        await dump(page, "remove account")
        await shot(page, "e18_remove_account")
        await rm.get_by_label("Gõ “Chi” để xác nhận").fill("Chi")
        await rm.get_by_role("button", name="Xoá tài khoản").click()
    check("EMP-06 the account is gone", bool(await wait_until(lambda: _no_account(page, "Chi"), 20)))
    x = await employee(page, "Biên tập")
    check("EMP-06 the employee keeps its files and needs an account", x["accountId"] is None and x["status"] == "needs_account" and x["fileCount"] == e2["fileCount"] >= 1, json.dumps(x, ensure_ascii=False)[:300])
    await go(page, "/employees")
    ct = await text_of(main.get_by_role("list", name="Danh sách nhân viên").get_by_role("button", name="Biên tập", exact=False).first)
    check("EMP-06 the card says “Cần tài khoản” / “Chưa gắn”", "Cần tài khoản" in ct and "Chưa gắn" in ct, ct)
    await go(page, f"/employees/{x['id']}")
    check("S2 “Cần tài khoản”: a band with “Gắn tài khoản”", await seen(main.get_by_role("button", name="Gắn tài khoản").first) and "chưa có tài khoản" in await text_of(main))
    await shot(page, "e19_needs_account")

    check("no renderer error in the whole run", not errors, errors[:3])
    return {"eid": eid, "ids": ids}


async def _is(coro, *want):
    return (await coro) in want


async def _has(loc, text):
    return await loc.count() > 0 and text in (await loc.first.inner_text())


async def _count(loc, n):
    return await loc.count() == n


async def _media(page, alias, on):
    a = await account(page, alias)
    return a is not None and a["mediaWhenStaffed"] is on


async def _no_account(page, alias):
    return await account(page, alias) is None


# ------------------------------------------------------------------------------------------------ after a restart: what
# was done is still there; then 200 employees and 2 000 tasks (AC-UI-07, plan gate G1)

SEED_EMPLOYEES_JS = r"""
async ([from, to]) => {
  const t0 = performance.now();
  const bad = [];
  for (let i = from; i < to; i++) {
    const r = await window.muse.invoke('employee.create', { name: `Nhân viên thử ${String(i).padStart(3, '0')}`, description: `Hồ sơ thử số ${i} cho danh sách dài`, avatar: i % 8 });
    if (!r || r.ok === false) bad.push(JSON.stringify(r?.error ?? r).slice(0, 120));
  }
  return { ms: Math.round(performance.now() - t0), bad };
}
"""

SEED_TASKS_JS = r"""
async ([from, to, ids, stamp]) => {
  const t0 = performance.now();
  const bad = [];
  const codes = [];
  for (let i = from; i < to; i++) {
    const r = await window.muse.invoke('task.assign', { employee: ids[i % ids.length], prompt: `Việc thử số ${i}: soạn ghi chú ngắn cho buổi họp tuần`, title: `Việc thử số ${i}`, clientRequestId: `${stamp}-${i}` });
    if (!r || r.ok === false) bad.push(JSON.stringify(r?.error ?? r).slice(0, 120));
    else codes.push(r.data.code);
  }
  return { ms: Math.round(performance.now() - t0), bad, codes };
}
"""

CANCEL_JS = r"""
async (codes) => {
  const bad = [];
  for (const code of codes) {
    const r = await window.muse.invoke('task.cancel', { code });
    if (!r || r.ok === false) bad.push(code);
  }
  return bad;
}
"""

# From the click on a card to the employee's page with its files read (two frames later, so it is on screen).
OPEN_JS = r"""
async ([label, mark]) => {
  const btn = [...document.querySelectorAll('[role=list] [role=listitem] button')].find((b) => (b.getAttribute('aria-label') || '').startsWith(label));
  if (!btn) return null;
  const t0 = performance.now();
  btn.click();
  return await new Promise((res) => {
    const end = setTimeout(() => { mo.disconnect(); res(-1); }, 8000);
    const look = () => {
      if (!document.body.innerText.includes(mark)) return;
      mo.disconnect();
      clearTimeout(end);
      requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t0))));
    };
    const mo = new MutationObserver(look);
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    look();
  });
}
"""


async def all_tasks(page):
    out, before = [], None
    while True:
        r = await invoke(page, "task.list", {"limit": 200, **({"before": before} if before else {})})
        items = r["items"] if isinstance(r, dict) else r
        out += items
        if len(items) < 200:
            return out
        before = items[-1]["code"]


async def big(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.set_viewport_size({"width": 1440, "height": 900})
    main = page.get_by_role("main")

    # ---- what the first run did is still there after the app was closed and opened again
    e = await employee(page, NAME)
    b = await account(page, "Bình")
    check("restart: the employee is still on Bình, idle, with its files", bool(e) and bool(b) and e["accountId"] == b["id"] and e["status"] == "idle" and e["fileCount"] >= len(FILES), json.dumps(e, ensure_ascii=False)[:300])
    check("restart: ROT-03 the switch of Bình is still on", bool(b) and b["mediaWhenStaffed"] is True)
    d = await task(page, "V-0001")
    check("restart: V-0001 keeps both turns and its answer", d["task"]["state"] == "done" and len(d["turns"]) == 2 and "Ba mở đầu" in ((d["turns"][0].get("answer") or {}).get("text") or ""), json.dumps(d["task"], ensure_ascii=False)[:200])
    x = await employee(page, "Biên tập")
    check("restart: EMP-06 “Biên tập” still needs an account and keeps its files", bool(x) and x["accountId"] is None and x["status"] == "needs_account" and x["fileCount"] >= 1)
    eid = e["id"]
    await go(page, f"/employees/{eid}")
    hx = await text_of(main.get_by_role("list", name="Lịch sử đổi tài khoản"))
    check("restart: SWP-11 the change An → Bình is still in the history", all(w in hx for w in ("An", "Bình", "Làm sạch rồi nạp")), hx)
    await go(page, "/")

    # ---- the data set, made with the app's own commands (no rows written behind its back)
    have = len((await snap(page)).get("employees", []))
    t0 = time.time()
    r = await page.evaluate(SEED_EMPLOYEES_JS, [have + 1, BIG_EMPLOYEES + 1])
    measures["seed_employees"] = {"count": BIG_EMPLOYEES - have, "ms": r["ms"]}
    emps = (await snap(page)).get("employees", [])
    check(f"UI-07 data: {BIG_EMPLOYEES} employees", len(emps) == BIG_EMPLOYEES and not r["bad"], f"{len(emps)} {r['bad'][:2]}")
    free = [x["id"] for x in emps if x["accountId"] is None]
    existing = len(await all_tasks(page))
    want = BIG_TASKS - existing - 1  # the last one is a task that runs
    codes, bad, ms = [], [], 0
    for a in range(0, want, 250):
        r = await page.evaluate(SEED_TASKS_JS, [a, min(want, a + 250), free, f"e2e-big-{int(t0)}"])
        codes += r["codes"]
        bad += r["bad"]
        ms += r["ms"]
        print(f"  … {len(codes)}/{want} tasks ({r['ms']} ms for this part)", flush=True)
    measures["seed_tasks"] = {"count": len(codes), "ms": ms, "per_task_ms": round(ms / max(1, len(codes)), 2)}
    cancelled = codes[::7]
    for a in range(0, len(cancelled), 100):
        bad += await page.evaluate(CANCEL_JS, cancelled[a:a + 100])
    bid = b["id"]
    await invoke(page, "__test.gw", {"accountId": bid, "completeMs": 600000, "replyText": "Xong."})
    run = await invoke(page, "task.assign", {"employee": eid, "prompt": "Viết lời dẫn 60 giây cho bản tin sáng", "title": "Lời dẫn bản tin sáng", "clientRequestId": f"e2e-big-run-{int(t0)}"})
    await task_state(page, run["code"], ("running",))
    tasks = await all_tasks(page)
    by = {}
    for t in tasks:
        by[t["state"]] = by.get(t["state"], 0) + 1
    measures["dataset"] = {"employees": len(emps), "tasks": len(tasks), "states": by}
    check(f"UI-07 data: {BIG_TASKS} tasks in several states, one running", len(tasks) == BIG_TASKS and not bad and by.get("running") == 1 and by.get("waiting_account", 0) > 1000 and by.get("cancelled", 0) > 200, f"{by} {bad[:2]}")

    # ---- the team: 200 cards
    await go(page, "/employees")
    await asyncio.sleep(1.0)
    team = main.get_by_role("list", name="Danh sách nhân viên")
    shown = await team.get_by_role("listitem").count()
    check("UI-07 the team list is virtual (a screenful of cards, not 200)", 0 < shown <= 45, shown)
    check("UI-07 the title counts everyone", f"{BIG_EMPLOYEES} nhân viên · 1 đang làm việc" in await text_of(main), (await text_of(main))[:200])
    await shot(page, "f01_team_200")
    tk = await page.evaluate(TICKS_JS, ["Danh sách nhân viên", 3200])
    check("UI-07 no card of the team ticks (cards carry no clock)", tk is not None and tk["ticking"] == [], tk)
    f = await page.evaluate(FRAMES_JS, ["Danh sách nhân viên", 3000, 30000])
    measures["scroll_team"] = f
    print("  team scroll:", json.dumps(f, ensure_ascii=False), flush=True)
    check("UI-07 team: scrolled to the last card with a screenful in the page", bool(f) and f["rowsMax"] <= 45 and f["scrolledPx"] > 10000, f)
    check("UI-07 team: frames — median ≤ 20 ms, p95 ≤ 34 ms, none over 100 ms", bool(f) and f["median"] <= 20 and f["p95"] <= 34 and f["over100"] == 0, f)
    await main.get_by_label("Tìm nhân viên").fill("bien kich")
    check("UI-07 search without accents finds one of 200", bool(await wait_until(lambda: _count(team.get_by_role("listitem"), 1), 5)) and NAME in await text_of(team), await text_of(team))
    await main.get_by_label("Tìm nhân viên").fill("")

    # ---- plan gate G1: an employee's page opens in ≤ 300 ms on the test machine (5 opens)
    opens = []
    for i in range(5):
        await go(page, "/employees")
        await main.get_by_label("Tìm nhân viên").fill(NAME)
        await wait_until(lambda: _count(team.get_by_role("listitem"), 1), 5)
        await asyncio.sleep(0.4)
        opens.append(await page.evaluate(OPEN_JS, [NAME, "Thẳng thắn, ấm áp"]))
    await go(page, "/employees")
    await main.get_by_label("Tìm nhân viên").fill("")
    measures["open_employee_ms"] = opens
    ok = [o for o in opens if isinstance(o, int) and o >= 0]
    check("G1 an employee's page opens with its files in ≤ 300 ms (5 of 5)", len(ok) == 5 and max(ok) <= 300, opens)

    # ---- AC-UI-02: “Việc gần đây” is the ten newest tasks of an employee, however many it has; “Xem tất cả” shows them all
    counts = {}
    for t in tasks:
        counts[t["employeeId"]] = counts.get(t["employeeId"], 0) + 1
    busy = max(free, key=lambda i: counts.get(i, 0))
    mine = [t["code"] for t in tasks if t["employeeId"] == busy]  # newest first, as the app lists them
    await go(page, f"/employees/{busy}")
    recent = main.get_by_role("list", name="Việc gần đây").get_by_role("listitem")
    await wait_until(lambda: _count(recent, 10), 8)
    await asyncio.sleep(0.5)  # a list that was going to grow past ten has had the time to
    shown_codes = [(re.search(r"V-\d{4,}", await text_of(recent.nth(i))) or [""])[0] for i in range(await recent.count())]
    check("UI-02 “Việc gần đây” shows the 10 newest of an employee with more than 10 tasks", len(mine) > 10 and shown_codes == mine[:10], f"{len(mine)} tasks; shown {shown_codes}; newest {mine[:11]}")
    await main.get_by_role("button", name="Xem tất cả").click()
    every = main.get_by_role("list", name="Danh sách việc").get_by_role("listitem")
    who = main.get_by_label("Lọc theo nhân viên")
    check("UI-02 “Xem tất cả” opens the task list narrowed to that employee, with every task of it", bool(await wait_until(lambda: _count(every, len(mine)), 8)) and await who.input_value() == busy, f"{await every.count()} of {len(mine)}; filter {await who.input_value()}")
    await who.select_option("")

    # ---- every task: 2 000 rows
    await go(page, "/employees/tasks")
    await asyncio.sleep(1.0)
    rows = main.get_by_role("list", name="Danh sách việc").get_by_role("listitem")
    shown = await rows.count()
    check("UI-07 the task list is virtual (a screenful of rows, not 2 000)", 0 < shown <= 45, shown)
    first = await text_of(rows.first)
    check("UI-07 the newest task is first and it is the running one", run["code"] in first and "Đang làm" in first, first)
    await shot(page, "f02_tasks_2000")
    tk = await page.evaluate(TICKS_JS, ["Danh sách việc", 3200])
    check("UI-07 only the running row ticks", tk is not None and len(tk["ticking"]) == 1 and run["code"] in tk["ticking"][0], tk)
    f = await page.evaluate(FRAMES_JS, ["Danh sách việc", 6000, 90000])
    measures["scroll_tasks"] = f
    print("  task scroll:", json.dumps(f, ensure_ascii=False), flush=True)
    check("UI-07 tasks: scrolled through all 2 000 to V-0001 with a screenful in the page", bool(f) and f["rowsMax"] <= 45 and "V-0001" in f["lastRow"] and f["totalPx"] >= BIG_TASKS * 60 - 1, f)
    check("UI-07 tasks: frames — median ≤ 20 ms, p95 ≤ 34 ms, none over 100 ms", bool(f) and f["median"] <= 20 and f["p95"] <= 34 and f["over100"] == 0, f)
    await shot(page, "f03_tasks_end")
    tk = await page.evaluate(TICKS_JS, ["Danh sách việc", 3200])
    check("UI-07 at the end of the list (no running row in view) nothing ticks", tk is not None and tk["ticking"] == [], tk)
    # filters still answer at this size
    await main.get_by_role("radio", name="Đã huỷ", exact=True).click()
    check("UI-07 filter “Đã huỷ” at 2 000 tasks", bool(await wait_until(lambda: _has(rows, "Đã huỷ"), 8)) and "Đang làm" not in await text_of(main.get_by_role("list", name="Danh sách việc")))
    await main.get_by_role("radio", name="Tất cả", exact=True).click()
    await main.get_by_label("Tìm theo mã việc").fill(codes[1234 % len(codes)])
    check("UI-07 search by code at 2 000 tasks", bool(await wait_until(lambda: _count(rows, 1), 8)) and codes[1234 % len(codes)] in await text_of(rows.first))
    await main.get_by_label("Tìm theo mã việc").fill("")

    # 900 px wide with the long lists
    await page.set_viewport_size({"width": 900, "height": 700})
    await asyncio.sleep(0.6)
    await no_overflow(page, "all tasks (2 000)")
    await shot(page, "f04_tasks_900")
    await go(page, "/employees")
    await no_overflow(page, "team (200)")
    await shot(page, "f05_team_900")
    await page.set_viewport_size({"width": 1440, "height": 900})

    await invoke(page, "task.cancel", {"code": run["code"]})
    await task_state(page, run["code"], ("cancelled",))
    check("no renderer error with the long lists", not errors, errors[:3])


# ------------------------------------------------------------------------------------------------ the final review
# (AUD-B4-20261206, TECH-C-01…04): what the screens do when a read fails or an action is slow. `__test.ipc` makes the
# next calls of one command fail or answer late; the data is what the two phases before left (200 employees, 2 000 tasks).

LIST_END_JS = r"""
([label]) => {
  const list = document.querySelector(`[role=list][aria-label="${label}"]`);
  if (!list) return null;
  let box = list.parentElement;
  while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (!box) return null;
  box.scrollTop = box.scrollHeight;
  return Math.round(list.getBoundingClientRect().height);
}
"""
LIST_HEIGHT_JS = r"""([label]) => Math.round(document.querySelector(`[role=list][aria-label="${label}"]`)?.getBoundingClientRect().height ?? 0)"""


async def ipc_hits(page, cmd):
    return (await invoke(page, "__test.ipc", {"cmd": cmd}))["hits"]


async def audit(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.set_viewport_size({"width": 1440, "height": 900})
    main = page.get_by_role("main")
    e = await employee(page, NAME)
    b = await account(page, "Bình")
    eid, bid = e["id"], b["id"]
    BROKEN = "Ổ đĩa bận (thử)"

    # ---- TECH-C-01: a page of the task list that fails is asked for once, then waits for “Thử lại”
    await go(page, "/employees/tasks")
    rows = main.get_by_role("list", name="Danh sách việc").get_by_role("listitem")
    await seen(rows.first)
    await asyncio.sleep(0.8)
    h0 = await page.evaluate(LIST_HEIGHT_JS, ["Danh sách việc"])
    await invoke(page, "__test.ipc", {"cmd": "task.list", "times": 50, "fail": BROKEN})
    await page.evaluate(LIST_END_JS, ["Danh sách việc"])
    band = main.get_by_role("alert").filter(has_text="Không đọc được danh sách việc")
    check("C-01 a page that fails is said, with “Thử lại”", await seen(band) and await band.get_by_role("button", name="Thử lại").is_visible())
    await asyncio.sleep(2.5)
    await page.evaluate(LIST_END_JS, ["Danh sách việc"])  # the end stays in view; scrolling there again asks for nothing
    await asyncio.sleep(1.0)
    hits = await ipc_hits(page, "task.list")
    check("C-01 the failed page was asked for once, not again and again", hits == 1, hits)
    check("C-01 the rows loaded before stay on screen under the message", await rows.count() > 0 and await band.is_visible() and await page.evaluate(LIST_HEIGHT_JS, ["Danh sách việc"]) == h0)
    await shot(page, "g01_tasks_page_failed")
    await invoke(page, "__test.ipc", {"cmd": "task.list", "times": 0})
    await band.get_by_role("button", name="Thử lại").click()
    check("C-01 “Thử lại” fetches the page that was missing: the message goes and the list grows", await gone(band) and bool(await wait_until(lambda: _taller(page, "Danh sách việc", h0), 8)) and await ipc_hits(page, "task.list") == 1, f"{h0} → {await page.evaluate(LIST_HEIGHT_JS, ['Danh sách việc'])}")

    # ---- TECH-C-02: a refresh that fails is said next to what was loaded before (employee page, task panel)
    await go(page, f"/employees/{eid}")
    files = main.get_by_role("button", name="Tất cả tệp")
    await seen(files)
    await invoke(page, "__test.ipc", {"cmd": "employee.detail", "times": 50, "fail": BROKEN})
    await invoke(page, "employee.update", {"id": eid, "description": DESC + " — rà soát"})
    stale = main.get_by_role("status").filter(has_text="Không tải lại được hồ sơ")
    check("C-02 employee page: a refresh that failed is said, the profile loaded before stays", await seen(stale) and BROKEN in await text_of(stale) and "dữ liệu đã tải lần trước" in await text_of(stale) and await files.is_visible(), await text_of(stale))
    await shot(page, "g02_employee_stale")
    await invoke(page, "__test.ipc", {"cmd": "employee.detail", "times": 0})
    await stale.get_by_role("button", name="Thử lại").click()
    check("C-02 employee page: “Thử lại” reads again and the message goes", await gone(stale) and await files.is_visible())
    await invoke(page, "employee.update", {"id": eid, "description": DESC})

    waiting = next(t for t in await all_tasks(page) if t["state"] == "waiting_account")
    code = waiting["code"]
    await go(page, f"/employees/tasks/{code}")
    drawer = dialog(page, f"Việc {code}")
    await seen(drawer)
    await wait_until(lambda: _has(drawer, waiting["title"]), 8)
    await invoke(page, "__test.ipc", {"cmd": "task.detail", "times": 50, "fail": BROKEN})
    await page.evaluate("([c]) => window.muse.invoke('task.cancel', { code: c })", [code])
    stale = drawer.get_by_role("status").filter(has_text="Không tải lại được việc này")
    check("C-02 task panel: a refresh that failed is said, the task loaded before stays", await seen(stale) and BROKEN in await text_of(stale) and waiting["title"] in await text_of(drawer), await text_of(stale))
    await shot(page, "g03_task_stale")
    await invoke(page, "__test.ipc", {"cmd": "task.detail", "times": 0})
    await stale.get_by_role("button", name="Thử lại").click()
    check("C-02 task panel: “Thử lại” reads again — the message goes and the new state shows", await gone(stale) and bool(await wait_until(lambda: _has(drawer, "Đã huỷ"), 8)))
    await page.keyboard.press("Escape")
    await gone(drawer)

    # ---- TECH-C-03: the task form stays while its request is on the way — one task, not two
    await invoke(page, "__test.gw", {"accountId": bid, "completeMs": 600000, "replyText": "Xong."})
    await go(page, f"/employees/{eid}")
    await seen(files)
    title = f"Rà soát giao một lần {int(time.time())}"
    await invoke(page, "__test.ipc", {"cmd": "task.assign", "times": 1, "delayMs": 3500})
    await main.get_by_role("button", name="Giao việc", exact=True).first.click()
    give = dialog(page, f"Giao việc cho {NAME}")
    await seen(give)
    await give.get_by_label("Tiêu đề (tuỳ chọn)").fill(title)
    await give.get_by_label("Nội dung việc").fill("Viết một câu chào khán giả")
    await give.get_by_role("button", name="Giao việc").click()
    await asyncio.sleep(0.4)
    await page.keyboard.press("Escape")
    await page.mouse.click(6, 300)  # the backdrop
    await asyncio.sleep(0.4)
    cancel = give.get_by_role("button", name="Huỷ", exact=True)
    check("C-03 while the task is on its way the form cannot be closed: Esc, the backdrop, no “Đóng”, “Huỷ” off", await give.is_visible() and await cancel.is_disabled() and await give.get_by_role("button", name="Đóng", exact=True).count() == 0)
    await shot(page, "g04_assign_pending")
    await page.keyboard.press("Control+Enter")  # a second “send” while the first is out
    check("C-03 the task is given and the form closes by itself", await toast(page, "Đã giao việc") and await gone(give))
    mine = [t for t in await all_tasks(page) if t["title"] == title]
    check("C-03 one task was given, with one request", len(mine) == 1 and await ipc_hits(page, "task.assign") == 1, f"{len(mine)} task(s), {await ipc_hits(page, 'task.assign')} request(s)")
    for t in mine:
        await invoke(page, "task.cancel", {"code": t["code"]})
        await task_state(page, t["code"], ("cancelled",))
    await go(page, f"/employees/{eid}")
    await wait_until(lambda: _idle(page, NAME), 20)

    # ---- TECH-C-04: a confirmation stays until what it started has ended, and starts it once
    await seen(files)
    bl = main.get_by_role("list", name="Bản sao lưu")
    if not await bl.count() or not await bl.first.is_visible():
        await main.get_by_role("button", name="Bản sao lưu").click()
    restore = bl.get_by_role("button", name="Khôi phục", exact=False).first
    await seen(restore)
    await invoke(page, "__test.ipc", {"cmd": "employee.restore", "times": 1, "delayMs": 3500})
    await restore.click()
    ask = page.get_by_role("dialog").filter(has_text="Khôi phục bản sao lưu")
    await seen(ask)
    ok = ask.get_by_role("button", name="Khôi phục", exact=True)
    await ok.click()
    await asyncio.sleep(0.4)
    await page.keyboard.press("Escape")
    await page.mouse.click(6, 300)
    await asyncio.sleep(0.4)
    no = ask.get_by_role("button", name="Không", exact=True)
    check("C-04 while the restore runs its question cannot be closed: Esc, the backdrop, no “Đóng”, “Không” off", await ask.is_visible() and await no.is_disabled() and await ask.get_by_role("button", name="Đóng", exact=True).count() == 0)
    check("C-04 the confirm button cannot be pressed a second time meanwhile", await ok.is_disabled())
    await shot(page, "g05_restore_pending")
    check("C-04 the restore ends, says so, and its question closes by itself", await toast(page, "Đã khôi phục bản sao lưu", 30) and await gone(ask))
    check("C-04 one restore was asked for", await ipc_hits(page, "employee.restore") == 1, await ipc_hits(page, "employee.restore"))
    await wait_until(lambda: _idle(page, NAME), 30)
    e2 = await employee(page, NAME)
    check("C-04 afterwards the employee is idle on its account with its files", bool(e2) and e2["accountId"] == bid and e2["status"] == "idle" and e2["fileCount"] >= len(FILES), json.dumps(e2, ensure_ascii=False)[:300])
    check("no renderer error in the review scenarios", not errors, errors[:3])


async def _taller(page, label, than):
    return await page.evaluate(LIST_HEIGHT_JS, [label]) > than


async def _idle(page, name):
    e = await employee(page, name)
    return bool(e) and e["status"] == "idle"


async def main():
    shutil.rmtree(WORK, ignore_errors=True)
    OUT.mkdir(parents=True, exist_ok=True)
    (WORK / "save").mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    if env.get("NIX_LD_LIBRARY_PATH"):  # nix build machines keep Chromium's shared libraries here
        env["LD_LIBRARY_PATH"] = env["NIX_LD_LIBRARY_PATH"] + ":" + env.get("LD_LIBRARY_PATH", "")
    env = dict(env, NEW_MUSE_TEST="1", NEW_MUSE_DATA=str(WORK / "data"), NEW_MUSE_TEST_SAVE_DIR=str(WORK / "save"), ELECTRON_DISABLE_SECURITY_WARNINGS="1")
    phases = [p for p in os.environ.get("PHASES", "main,big,audit").split(",") if p]
    try:
        for phase in phases:
            app = launch(env)
            try:
                async with async_playwright() as p:
                    browser, page = await connect(p)
                    try:
                        await {"main": scenario, "big": big, "audit": audit}[phase](page)
                    except Exception as e:  # noqa: BLE001
                        check(f"{phase}: finished without an exception", False, repr(e)[:500])
                        try:
                            print(await page.locator("body").aria_snapshot(), flush=True)
                            await page.screenshot(path=str(OUT / f"zz_fail_{phase}.png"))
                        except Exception:  # noqa: BLE001
                            pass
                    finally:
                        await browser.close()
            finally:
                stop(app)
    finally:
        (WORK / "results.json").write_text(json.dumps({"results": results, "measures": measures}, ensure_ascii=False, indent=1))
        passed = sum(1 for r in results if r["ok"])
        print(f"\n{passed}/{len(results)} PASS", flush=True)
        print("measures: " + json.dumps(measures, ensure_ascii=False), flush=True)
    sys.exit(0 if all(r["ok"] for r in results) else 1)


asyncio.run(main())
