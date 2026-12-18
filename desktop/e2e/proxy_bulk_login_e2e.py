"""Build 5.1 AC-HP-01/02/04/05 — real Electron, scratch data, dead local proxy; no traffic to Muse.

Run from desktop/ after `npm run build`:
  OUT=docs/build-5.1/evidence/linux python3 e2e/proxy_bulk_login_e2e.py
"""
import asyncio
import json
import os
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
WORK = Path(os.environ.get("WORK", "/tmp/e2e-proxy-bulk-login"))
OUT = Path(os.environ.get("OUT", str(WORK / "img")))
CDP = 9344
DISPLAY = os.environ.get("E2E_DISPLAY", ":98")
results = []


def check(name, ok, note=""):
    results.append({"check": name, "ok": bool(ok), "note": note})
    print(("PASS " if ok else "FAIL ") + name + (f" — {note}" if note else ""), flush=True)


async def invoke(page, cmd, data=None):
    r = await page.evaluate("([c, d]) => window.muse.invoke(c, d)", [cmd, data or {}])
    if isinstance(r, dict) and "ok" in r:
        if not r["ok"]:
            raise RuntimeError(f"{cmd}: {r.get('error')}")
        return r.get("data")
    return r


async def snap(page):
    return await invoke(page, "app.snapshot")


async def go(page, route):
    await invoke(page, "__test.navigate", {"route": route})
    await asyncio.sleep(0.5)


def launch(env):
    xvfb = subprocess.Popen(["Xvfb", DISPLAY, "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    env = dict(env, DISPLAY=DISPLAY)
    app = subprocess.Popen(
        [str(ROOT / "node_modules/electron/dist/electron"), "--no-sandbox", "--disable-gpu", f"--remote-debugging-port={CDP}", "."],
        cwd=str(ROOT), env=env, stdout=open(WORK / "app.log", "w"), stderr=subprocess.STDOUT, start_new_session=True,
    )
    for _ in range(120):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{CDP}/json/version", timeout=1)
            break
        except Exception:
            time.sleep(0.5)
    return xvfb, app


async def connect(p):
    browser = await p.chromium.connect_over_cdp(f"http://127.0.0.1:{CDP}")
    for _ in range(60):
        for ctx in browser.contexts:
            for page in ctx.pages:
                try:
                    if await page.evaluate("() => !!window.muse"):
                        return browser, page
                except Exception:
                    pass
        await asyncio.sleep(0.5)
    raise AssertionError("app window not found")


async def scenario(browser, page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await invoke(page, "settings.set", {"key": "riskAccepted", "value": True})
    await invoke(page, "settings.set", {"key": "onboardingStep", "value": 4})
    await invoke(page, "settings.set", {"key": "language", "value": "vi"})
    await invoke(page, "proxy.import", {"text": "127.0.0.1:1\n192.0.2.1:8080\n192.0.2.2:8080\n10.0.0.4:8080"})
    await invoke(page, "proxy.testAll")
    before = await snap(page)
    dead = before["proxies"][0]

    # The actual Add account dialog, not a direct database fixture.
    await go(page, "/accounts")
    await page.get_by_role("button", name="Thêm tài khoản").first.click()
    dialog = page.get_by_role("dialog")
    await dialog.wait_for(timeout=5000)
    await dialog.get_by_role("radiogroup", name="Chọn proxy").get_by_role("radio").filter(has_text="P01").click()
    await dialog.get_by_role("button", name="Tiếp tục đăng nhập").click()
    await asyncio.sleep(1.5)
    made = await snap(page)
    check("AC-HP-E01 Add account dialog creates the account", len(made["accounts"]) == 1, json.dumps(made["accounts"], ensure_ascii=False))
    account = made["accounts"][0]

    # The button above ran the exact production AccountManager.openLogin; 127.0.0.1:1 refuses immediately.
    error_page = None
    for ctx in browser.contexts:
        for candidate in ctx.pages:
            if candidate.url.startswith("data:text/html"):
                error_page = candidate
                break
    body = await error_page.locator("body").inner_text() if error_page else ""
    failed = await snap(page)
    check("AC-HP-E02 production login flow marks the account and proxy as failed", failed["accounts"][0]["state"] == "proxy_error" and failed["proxies"][0]["health"] == "failed", json.dumps({"account": failed["accounts"][0]["state"], "proxy": failed["proxies"][0]["health"]}))
    check("AC-HP-E03 a visible explanatory page replaces the white window", error_page is not None and "Không mở được Muse" in body and "Thử mở lại Muse" in body, body[:300])
    if error_page:
        await error_page.screenshot(path=str(OUT / "01-login-proxy-error.png"))

    await go(page, "/settings/proxy")
    await page.get_by_role("checkbox", name="Chọn proxy P02").check()
    await page.get_by_role("checkbox", name="Chọn proxy P03").check()
    check("AC-HP-E04 selection count and bulk actions are visible", await page.get_by_text("Đã chọn 2", exact=True).count() == 1)
    await page.get_by_role("button", name="Kiểm đã chọn").click()
    await asyncio.sleep(1.5)
    tested = await snap(page)
    check("AC-HP-E05 only selected proxies were rechecked", tested["proxies"][1]["health"] == "failed" and tested["proxies"][2]["health"] == "failed" and tested["proxies"][3]["lastTestedAt"] == before["proxies"][3]["lastTestedAt"])
    await page.screenshot(path=str(OUT / "02-proxy-selected.png"))

    await page.get_by_role("button", name="Xoá đã chọn").click()
    await page.get_by_role("button", name="Xoá 2 proxy", exact=True).click()
    await asyncio.sleep(0.8)
    deleted = await snap(page)
    check("AC-HP-E06 two selected failed proxies are deleted together", [p["label"] for p in deleted["proxies"]] == ["P01", "P04"])

    await page.get_by_role("checkbox", name="Chọn tất cả proxy").check()
    await page.get_by_role("button", name="Xoá đã chọn").click()
    confirm = page.get_by_role("dialog")
    confirm_text = await confirm.inner_text()
    check("AC-HP-E07 bulk confirmation explains account unassignment", "1 tài khoản" in confirm_text and "gỡ proxy" in confirm_text, confirm_text[:300])
    await confirm.get_by_role("button", name="Xoá 2 proxy", exact=True).click()
    await asyncio.sleep(0.8)
    final = await snap(page)
    check("AC-HP-E08 select all deletes every remaining proxy and safely unassigns the idle account", final["proxies"] == [] and final["accounts"][0]["proxyId"] is None)
    check("renderer had no page errors", not errors, "; ".join(errors[:3]))


def stop(xvfb, app):
    try:
        os.killpg(app.pid, 15)
    except Exception:
        pass
    try:
        app.wait(timeout=20)
    except Exception:
        pass
    xvfb.terminate()


async def main():
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    if env.get("NIX_LD_LIBRARY_PATH"):
        env["LD_LIBRARY_PATH"] = env["NIX_LD_LIBRARY_PATH"] + ":" + env.get("LD_LIBRARY_PATH", "")
    env = dict(env, NEW_MUSE_TEST="1", NEW_MUSE_TEST_REAL_LOGIN="1", NEW_MUSE_DATA=str(WORK / "data"), NEW_MUSE_TEST_HOME=str(WORK / "home"), ELECTRON_DISABLE_SECURITY_WARNINGS="1")
    xvfb, app = launch(env)
    try:
        async with async_playwright() as p:
            browser, page = await connect(p)
            try:
                await scenario(browser, page)
            except Exception:
                await page.screenshot(path=str(OUT / "zz-fail.png"))
                raise
            finally:
                await browser.close()
    finally:
        stop(xvfb, app)
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
        passed = sum(1 for r in results if r["ok"])
        print(f"\n{passed}/{len(results)} PASS", flush=True)
        if passed != len(results):
            raise SystemExit(1)


if __name__ == "__main__":
    asyncio.run(main())
