# AC-REL-03: the published site carries the new guide articles in both languages (rendered page, Markdown mirror,
# guide index, sitemap, llms.txt).   BASE=https://muse4ai.andrewbabo.com python3 live_guides_check.py
import asyncio, os
from pathlib import Path
from playwright.async_api import async_playwright, expect

SHOTS = Path(__file__).parent / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)
expect.set_options(timeout=20_000)
BASE = os.environ.get("BASE", "http://localhost:8080")
ARTICLES = {
    "employees": ("Muse employees", "Nhân viên Muse"),
    "tasks-and-codes": ("Assign tasks and task codes", "Giao việc và mã việc"),
    "switch-account": ("Switch an employee’s account", "Đổi tài khoản cho nhân viên"),
    "cli": (None, None),
    "install-linux": ("Run Muse4AI on Linux (experimental)", "Chạy Muse4AI trên Linux (thử nghiệm)"),
    "employee-api": ("Employees and tasks: REST and MCP reference", "Nhân viên và việc: tra cứu REST và MCP"),
}

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        context = await browser.new_context(viewport={"width": 1280, "height": 1800})
        page = await context.new_page()
        page.on("pageerror", lambda e: print("PAGEERROR:", e))
        page.on("console", lambda m: m.type == "error" and print("CONSOLE ERROR:", m.text))
        ok = 0
        try:
            for slug, (en, vi) in ARTICLES.items():
                for prefix, title, lang in (("", en, "en"), ("/vi", vi, "vi")):
                    r = await page.goto(f"{BASE}{prefix}/docs/{slug}", wait_until="domcontentloaded")
                    assert r.status == 200, f"{prefix}/docs/{slug} -> {r.status}"
                    h1 = page.get_by_role("heading", level=1)
                    await expect(h1).to_be_visible()
                    text = (await h1.inner_text()).strip()
                    if title:
                        await expect(h1).to_have_text(title)
                    await expect(page.locator("html")).to_have_attribute("lang", lang)
                    md = await context.request.get(f"{BASE}{prefix}/docs/{slug}.md")
                    body = await md.text()
                    assert md.status == 200 and "markdown" in md.headers.get("content-type", ""), f"md {slug} {md.status} {md.headers.get('content-type')}"
                    assert text in body, f"markdown of {prefix}/docs/{slug} lacks its title"
                    ok += 1
                    print(f"ok {prefix}/docs/{slug}: “{text}” · markdown {len(body)} chars")
                    if slug in ("employees", "install-linux"):
                        await page.screenshot(path=str(SHOTS / f"live-{lang}-{slug}.png"))
            for prefix in ("", "/vi"):
                await page.goto(f"{BASE}{prefix}/docs", wait_until="domcontentloaded")
                for slug in ARTICLES:
                    await expect(page.locator(f'a[href="{prefix}/docs/{slug}"]').first).to_be_attached()
                print(f"ok guide index {prefix or '/'}docs links all {len(ARTICLES)} new articles")
            sm = await (await context.request.get(BASE + "/sitemap.xml")).text()
            missing = [f"{p}/docs/{s}" for s in ARTICLES for p in ("", "/vi") if f"{p}/docs/{s}<" not in sm and f"{p}/docs/{s}\"" not in sm]
            print("sitemap: missing", missing)
            assert not missing
            ll = await (await context.request.get(BASE + "/llms.txt")).text()
            missing = [s for s in ARTICLES if f"/docs/{s}" not in ll]
            print("llms.txt: missing", missing)
            assert not missing
            print(f"ALL OK: {ok} article pages (6 articles × 2 languages) on {BASE}")
        except Exception:
            print("URL:", page.url)
            print((await page.locator("body").aria_snapshot())[:5000])
            await page.screenshot(path=str(SHOTS / "live-guides-failure.png"))
            raise
        finally:
            await browser.close()

asyncio.run(main())
