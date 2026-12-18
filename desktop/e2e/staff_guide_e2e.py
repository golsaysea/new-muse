"""
Build 4.0 P11 — the guide about Muse employees, seen where people read it (AC-DOC-01 "E", and the guide part of
AC-LNX-03): the real Electron app (`NEW_MUSE_TEST=1`, built by `npm run build`) and the website, in English and in
Vietnamese. What the articles say is checked against the app's source by test/staff-docs.test.ts; this run checks
that a reader can reach them and that they show.

  app   the Guide lists “Muse employees” as its own chapter between Accounts and Connect AI agents, with the four
        articles; “Employees and tasks: REST and MCP reference” sits in the agents chapter and “Run New-muse on Linux
        (experimental)” in the first one; each article opens with its title, its chapter, every picture loaded, its
        table complete, and without one request to the network; search finds them without accents; “?” on the
        Employees screen and on one employee's page opens the first one, “?” on All tasks opens the one about tasks;
        “Open this screen” goes back; “View on the web” names the web address
  web   the same six articles at /docs/<slug> and /vi/docs/<slug>: title, language, pictures, table; the Markdown
        copy each offers; llms.txt and the sitemap name them

Run from desktop/ after `npm run build`, with the website's dev server up:  python3 e2e/staff_guide_e2e.py
Needs xvfb-run, Python Playwright (with its Chromium) and Node.js. Work files go to $WORK (default
/tmp/e2e-staff-guide/run), screenshots to $OUT. WEB is the website (default http://localhost:8080); PARTS picks what
runs (default app,web). Exit code 1 when a check fails.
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
WORK = Path(os.environ.get("WORK", "/tmp/e2e-staff-guide/run"))
OUT = Path(os.environ.get("OUT", str(WORK / "img")))
WEB = os.environ.get("WEB", "http://localhost:8080").rstrip("/")
PARTS = [x.strip() for x in os.environ.get("PARTS", "app,web").split(",") if x.strip()]
PORT = int(os.environ.get("PORT", "9349"))
LOCALES = ("en", "vi")
# The words of the app's own buttons, as the catalogue translates them.
UI = {
    "en": {"help": "Guide for this screen", "open": "Open this screen", "web": "View on the web", "cancel": "Cancel", "guide": "Guide"},
    "vi": {"help": "Hướng dẫn cho màn này", "open": "Mở màn này", "web": "Xem trên web", "cancel": "Huỷ", "guide": "Hướng dẫn"},
}
SEARCHES = {
    "en": [("task code", "tasks-and-codes"), ("switch account", "switch-account"), ("command line", "cli"), ("linux", "install-linux")],
    "vi": [("nhan vien", "employees"), ("doi tai khoan", "switch-account"), ("dong lenh", "cli"), ("ma viec", "tasks-and-codes")],
}
results = []


def check(name, ok, note=""):
    results.append({"check": name, "ok": bool(ok), "note": str(note)[:600]})
    print(("PASS " if ok else "FAIL ") + name + ("" if ok or not note else f" — {str(note)[:600]}"), flush=True)


def facts():
    r = subprocess.run(["node", str(ROOT / "e2e/staff_facts.mjs")], cwd=str(ROOT), capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise AssertionError(f"staff_facts.mjs failed: {r.stderr[-400:]}")
    return json.loads(r.stdout)


async def invoke(page, cmd, data=None):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data or {}])
    if isinstance(r, dict) and "ok" in r:
        if not r["ok"]:
            raise RuntimeError(f"{cmd}: {r.get('error')}")
        return r.get("data")
    return r


async def route(page):
    return (await invoke(page, "app.snapshot"))["settings"]["lastRoute"]


async def wait_until(fn, timeout=10, every=0.2):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = await fn()
        if last:
            return last
        await asyncio.sleep(every)
    return last


async def go(page, r):
    await invoke(page, "__test.navigate", {"route": r})
    await wait_until(lambda: _same(route(page), r), 5)


async def _same(coro, want):
    return (await coro) == want


async def sample_employee(page):
    """One fake account with one employee on it, made the way the app makes them (the fake Muse gateway of test mode)."""
    await invoke(page, "proxy.import", {"text": "198.51.100.61:8080:u1:p1"})
    await invoke(page, "proxy.testAll")

    async def proxy():
        return ((await invoke(page, "app.snapshot"))["proxies"] or [None])[0]
    px = await wait_until(proxy, 10)
    acc = await invoke(page, "account.add", {"alias": "Guide-An", "avatar": 1, "proxyId": px["id"]})
    await invoke(page, "account.checkSession", {"id": acc["id"]})

    async def ready():
        return next((a for a in (await invoke(page, "app.snapshot"))["accounts"] if a["id"] == acc["id"] and a["state"] == "ready"), None)
    if not await wait_until(ready, 40):
        raise AssertionError("the fake account did not become ready")
    await invoke(page, "__test.museFs", {"accountId": acc["id"], "files": [{"path": "IDENTITY.md", "text": "# Biên kịch\n\nViết kịch bản ngắn.\n"}]})
    await invoke(page, "employee.create", {"name": "Biên kịch", "description": "Viết kịch bản video ngắn", "avatar": 2, "accountId": acc["id"]})

    async def synced():
        return next((e for e in (await invoke(page, "app.snapshot")).get("employees", []) if e["name"] == "Biên kịch" and e.get("syncedAt") and e["status"] == "idle"), None)
    e = await wait_until(synced, 40)
    if not e:
        raise AssertionError("the sample employee was not created and backed up")
    return e


# Every picture of the article, brought into view one by one (they load lazily), with what the browser decoded.
# The picture is looked up again on every poll: when the website's page takes over the server's markup, React may
# swap the <img> for a new one, and a reference to the old node would wait forever on a picture nobody shows.
PICTURES = """async (sel) => {
  const at = (i) => document.querySelectorAll(sel + " figure img")[i];
  const out = [];
  for (let i = 0; at(i); i++) {
    let img = at(i), swapped = 0;
    for (let k = 0; k < 160; k++) {
      const now = at(i);
      if (!now) break;
      if (now !== img) { img = now; swapped++; }
      if (k % 20 === 0) img.scrollIntoView({ block: "center" });
      // Loaded is not yet seen: the website keeps a picture transparent until its page has started, then fades it in.
      if (img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity === "1") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    out.push({ w: img.naturalWidth, h: img.naturalHeight, shown: getComputedStyle(img).opacity === "1", alt: (img.getAttribute("alt") || "").trim(), remote: /^https?:/.test(img.getAttribute("src") || ""), swapped });
  }
  window.scrollTo(0, 0);
  const box = document.querySelector(sel);
  if (box) box.scrollTop = 0;
  return out;
}"""
TABLES = """(sel) => [...document.querySelectorAll(sel + " table")].map((t) => ({
  caption: (t.querySelector("caption")?.textContent || "").trim(),
  columns: t.querySelectorAll("thead th").length,
  rows: t.querySelectorAll("tbody tr").length,
  empty: [...t.querySelectorAll("tbody td")].filter((c) => !c.textContent.trim()).length,
}))"""


def launch(env):
    app = subprocess.Popen(
        ["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", str(ROOT / "node_modules/electron/dist/electron"), "--no-sandbox", f"--remote-debugging-port={PORT}", "."],
        cwd=str(ROOT), env=env, stdout=open(WORK / "app.log", "w"), stderr=subprocess.STDOUT, start_new_session=True,
    )
    for _ in range(120):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version", timeout=1)
            return app
        except Exception:
            if app.poll() is not None:
                raise AssertionError(f"the app ended while starting (exit {app.returncode}); see {WORK / 'app.log'}")
            time.sleep(0.5)
    raise AssertionError("the app did not open its debugging port")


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
    try:
        os.killpg(app.pid, 15)
    except Exception:
        pass
    try:
        app.wait(timeout=20)
    except Exception:
        pass


# ------------------------------------------------------------------------------------------------ the app
async def app_part(page, F):
    arts = F["articles"]
    chapters = F["chapters"]
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    net = []
    page.on("request", lambda r: net.append(r.url) if r.url.startswith(("http://", "https://")) else None)
    await page.set_viewport_size({"width": 1440, "height": 900})
    for k, v in (("riskAccepted", True), ("onboardingStep", 4)):
        await invoke(page, "settings.set", {"key": k, "value": v})
    emp = await sample_employee(page)

    for loc in LOCALES:
        tag = f"DOC-01 app [{loc}]"
        await invoke(page, "settings.set", {"key": "language", "value": loc})
        await go(page, "/guide")
        await asyncio.sleep(0.5)
        toc = await page.evaluate("""() => [...document.querySelectorAll("#root nav ol > li")].filter((li) => li.querySelector(":scope > ul")).map((li) => ({
          title: (li.querySelector(":scope > div")?.lastChild?.textContent || "").trim(),
          docs: [...li.querySelectorAll(":scope > ul > li > button")].map((b) => b.textContent.trim()),
        }))""")
        names = [c["title"] for c in toc]
        want = [c["title"][loc] for c in chapters]
        idx = {c["id"]: i for i, c in enumerate(chapters)}
        check(f"{tag}: the Guide lists the twelve chapters in order, “{chapters[idx['employees']]['title'][loc]}” between “{chapters[idx['accounts']]['title'][loc]}” and “{chapters[idx['agents']]['title'][loc]}”", names == want and idx["employees"] == idx["accounts"] + 1 == idx["agents"] - 1, names)
        by = {c["title"]: c["docs"] for c in toc}
        staff = [a["title"][loc] for a in arts if a["chapter"] == "employees"]
        check(f"{tag}: that chapter holds the four articles, in reading order", by.get(chapters[idx["employees"]]["title"][loc]) == staff, by.get(chapters[idx["employees"]]["title"][loc]))
        for a in arts:
            if a["chapter"] != "employees":
                check(f"{tag}: “{a['title'][loc]}” is listed under “{a['chapterTitle'][loc]}”", a["title"][loc] in (by.get(a["chapterTitle"][loc]) or []), by.get(a["chapterTitle"][loc]))

        net.clear()
        for a in arts:
            await go(page, f"/guide/{a['slug']}")
            h2 = (await page.locator("#guide-article h2").first.inner_text()).strip()
            crumb = (await page.locator("#guide-article article nav").first.inner_text()).replace("\n", " ").strip()
            lang = await page.locator("#guide-article article").first.get_attribute("lang")
            current = (await page.locator('#root nav ol [aria-current="page"]').first.inner_text()).strip() if await page.locator('#root nav ol [aria-current="page"]').count() else ""
            pics = await page.evaluate(PICTURES, "#guide-article")
            tables = await page.evaluate(TABLES, "#guide-article")
            ok_pics = len(pics) == a["shots"] and all(p["w"] >= 1440 and p["h"] > 0 and p["shown"] and p["alt"] and not p["remote"] for p in pics)
            ok_tables = [(t["caption"], t["columns"], t["rows"], t["empty"]) for t in tables] == [(t["caption"][loc], t["columns"], t["rows"], 0) for t in a["tables"]]
            check(f"{tag}: “{a['title'][loc]}” opens with its title, under “{a['chapterTitle'][loc]}”, marked in the list, written in “{loc}”, with its {a['shots']} picture(s) loaded from the app itself and showing" + (f" and its table of {a['tables'][0]['rows']} rows complete" if a["tables"] else ""),
                  h2 == a["title"][loc] and a["chapterTitle"][loc] in crumb and lang == loc and current == a["title"][loc] and ok_pics and ok_tables, f"h2={h2!r} crumb={crumb!r} lang={lang} current={current!r} pics={pics} tables={tables}")
            await page.screenshot(path=str(OUT / f"app_{a['slug']}_{loc}.png"))
        check(f"{tag}: the six articles open without one request to the network — the guide is inside the app", not net, net[:3])

        # “?” on each Employees screen, and the way back.
        title = {a["slug"]: a["title"][loc] for a in arts}
        for where, start, slug in (("the Employees screen", "/employees", "employees"), ("All tasks", "/employees/tasks", "tasks-and-codes"), ("one employee's page", f"/employees/{emp['id']}", "employees")):
            await go(page, start)
            help_button = page.locator("#root main").get_by_role("button", name=UI[loc]["help"], exact=True)
            n = await help_button.count()
            if n == 1:
                await help_button.click()
            opened = n == 1 and await wait_until(lambda: _same(route(page), f"/guide/{slug}"), 5)
            check(f"{tag}: “?” on {where} opens “{title[slug]}”", opened, f"buttons={n} route={await route(page)}")
        await page.screenshot(path=str(OUT / f"app_help_from_employee_{loc}.png"))
        await page.get_by_role("button", name=UI[loc]["open"], exact=True).click()
        back = await wait_until(lambda: _same(route(page), "/employees"), 5)
        check(f"{tag}: “{UI[loc]['open']}” in that article goes to the Employees screen", back, await route(page))

        # “View on the web” asks first and names this article's web address in this language.
        await go(page, "/guide/switch-account")
        await page.get_by_role("button", name=UI[loc]["web"], exact=True).click()
        dlg = page.get_by_role("dialog")
        await dlg.wait_for(timeout=4000)
        body = await dlg.inner_text()
        await dlg.get_by_role("button", name=UI[loc]["cancel"], exact=True).click()
        await dlg.wait_for(state="hidden", timeout=4000)
        want_url = ("/vi" if loc == "vi" else "") + "/docs/switch-account"
        check(f"{tag}: “{UI[loc]['web']}” asks first and names {want_url}; Cancel stays in the app", want_url in body and (loc == "vi" or "/vi/docs/" not in body) and page.url.startswith(("app://", "file://")), body[:200])

        # Search, typed without accents.
        await go(page, "/guide")
        box = page.locator('input[aria-controls="guide-results"]')
        found = []
        for q, slug in SEARCHES[loc]:
            await box.fill(q)
            await asyncio.sleep(0.4)
            hits = [h.strip().split("\n")[0] for h in await page.locator("#guide-results button").all_inner_texts()]
            title = next(a["title"][loc] for a in arts if a["slug"] == slug)
            found.append((q, title, title in hits[:5], hits[:3]))
        await box.fill("")
        check(f"{tag}: search finds them among the first five results — " + ", ".join(f"“{q}” → “{t}”" for q, t, _, _ in found), all(ok for _, _, ok, _ in found), [(q, h) for q, _, ok, h in found if not ok])

    check("DOC-01 app: no error was thrown in the window during the run", not errors, errors[:3])
    await invoke(page, "settings.set", {"key": "language", "value": "en"})


# ------------------------------------------------------------------------------------------------ the website
def fetch(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"accept": "*/*"}), timeout=30) as r:
            return r.status, r.headers.get("content-type", ""), r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("content-type", ""), ""
    except Exception as e:  # noqa: BLE001
        return 0, "", repr(e)


async def web_part(p, F):
    arts = F["articles"]
    browser = await p.chromium.launch()
    try:
        for loc in LOCALES:
            tag = f"DOC-01 web [{loc}]"
            prefix = "/vi" if loc == "vi" else ""
            ctx = await browser.new_context(viewport={"width": 1280, "height": 1800}, locale="vi-VN" if loc == "vi" else "en-US")
            page = await ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            for a in arts:
                url = f"{WEB}{prefix}/docs/{a['slug']}"
                resp = await page.goto(url, wait_until="domcontentloaded")
                h1 = (await page.locator("article h1").first.inner_text()).strip() if await page.locator("article h1").count() else ""
                lang = await page.locator("html").get_attribute("lang")
                title = await page.title()
                pics = await page.evaluate(PICTURES, "article")
                tables = await page.evaluate(TABLES, "article")
                # The article column is 720 px wide (ShotFigure: sizes="(min-width: 1100px) 720px, 100vw"), so at 1x the
                # browser takes the 720 px file of the pair; the 1440 px one is for 2x screens and the lightbox.
                ok_pics = len(pics) == a["shots"] and all(p["w"] >= 720 and p["h"] > 0 and p["shown"] and p["alt"] for p in pics)
                ok_tables = [(t["caption"], t["columns"], t["rows"], t["empty"]) for t in tables] == [(t["caption"][loc], t["columns"], t["rows"], 0) for t in a["tables"]]
                check(f"{tag}: {prefix}/docs/{a['slug']} answers 200 with “{a['title'][loc]}” as its heading and in its tab title, in “{loc}”, its {a['shots']} picture(s) loaded and showing" + (f" and its table of {a['tables'][0]['rows']} rows complete" if a["tables"] else ""),
                      resp is not None and resp.status == 200 and h1 == a["title"][loc] and a["title"][loc] in title and (lang or "").startswith(loc) and ok_pics and ok_tables, f"{resp.status if resp else None} h1={h1!r} title={title!r} lang={lang} pics={pics} tables={tables}")
                st, ct, md = await asyncio.to_thread(fetch, f"{url}.md")
                check(f"{tag}: {prefix}/docs/{a['slug']}.md is the same article as Markdown" + (", table included" if a["tables"] else ""), st == 200 and "text/markdown" in ct and md.lstrip().startswith("# " + a["title"][loc]) and (not a["tables"] or md.count("\n| ") >= a["tables"][0]["rows"] + 1), f"{st} {ct} {md[:80]!r}")
                if a["slug"] in ("employees", "employee-api"):
                    await page.screenshot(path=str(OUT / f"web_{a['slug']}_{loc}.png"))
            check(f"{tag}: no error was thrown on those pages", not errors, errors[:3])
            await ctx.close()

        st, _, llms = await asyncio.to_thread(fetch, f"{WEB}/llms.txt")
        miss = [a["slug"] for a in arts if not re.search(rf"/docs/{re.escape(a['slug'])}\.md\)", llms)]
        check("DOC-01 web: llms.txt, the index agents read, names the Markdown copy of each of the six articles", st == 200 and not miss, miss or st)
        st, _, site = await asyncio.to_thread(fetch, f"{WEB}/sitemap.xml")
        miss = [f"{pre}/docs/{a['slug']}" for a in arts for pre in ("", "/vi") if not re.search(rf"{re.escape(pre)}/docs/{re.escape(a['slug'])}</loc>", site)]
        check("DOC-01 web: the sitemap lists each of them in both languages", st == 200 and not miss, miss or st)
        st, _, _ = await asyncio.to_thread(fetch, f"{WEB}/docs/khong-co-bai-nay")
        check("DOC-01 web: an article that does not exist is a 404, not an empty page", st == 404, st)
    finally:
        await browser.close()


# ------------------------------------------------------------------------------------------------ the run
async def main():
    if WORK.exists():
        shutil.rmtree(WORK)
    WORK.mkdir(parents=True, exist_ok=True)  # OUT may live elsewhere, and the app's log is opened in WORK
    OUT.mkdir(parents=True, exist_ok=True)
    F = facts()
    async with async_playwright() as p:
        if "app" in PARTS:
            env = dict(os.environ)
            if env.get("NIX_LD_LIBRARY_PATH"):
                env["LD_LIBRARY_PATH"] = env["NIX_LD_LIBRARY_PATH"] + ":" + env.get("LD_LIBRARY_PATH", "")
            env = dict(env, NEW_MUSE_TEST="1", NEW_MUSE_DATA=str(WORK / "data"), ELECTRON_DISABLE_SECURITY_WARNINGS="1")
            app = launch(env)
            try:
                browser, page = await connect(p)
                try:
                    await app_part(page, F)
                except Exception as e:  # noqa: BLE001
                    check("app: finished without an exception", False, repr(e)[:400])
                    try:
                        await page.screenshot(path=str(OUT / "zz_app_fail.png"))
                    except Exception:
                        pass
                finally:
                    await browser.close()
            finally:
                stop(app)
        if "web" in PARTS:
            try:
                await web_part(p, F)
            except Exception as e:  # noqa: BLE001
                check("web: finished without an exception", False, repr(e)[:400])
    failed = [r for r in results if not r["ok"]]
    (WORK / "results.json").write_text(json.dumps({"parts": PARTS, "web": WEB, "passed": len(results) - len(failed), "failed": len(failed), "checks": results}, ensure_ascii=False, indent=1))
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed", flush=True)
    return 1 if failed or not results else 0


sys.exit(asyncio.run(main()))
