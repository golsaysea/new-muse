# Download page check for 2.1.0-beta.1 (Windows installer + experimental Linux archive), EN/VI, desktop + phone.
#   BASE=http://localhost:8080 python3 dl_linux_check.py      (BASE=https://muse4ai.andrewbabo.com after publishing)
import asyncio, os
from pathlib import Path
from playwright.async_api import async_playwright, expect

SHOTS = Path(__file__).parent / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)
expect.set_options(timeout=20_000)
BASE = os.environ.get("BASE", "http://localhost:8080")
EXE = "/__l5e/assets-v1/731a4e8a-ed35-4cc1-9e5c-aeb355f5bb49/muse4ai-setup-win-x64.exe"
TGZ = "/__l5e/assets-v1/43f1cfb1-9991-4bba-bba4-94b4152422f6/muse4ai-linux-x64.tar.gz"
SHA = "c17e7a694efb2299443391b2f1b706979075985fc1efc907e8d4ab569641f863"
WSHA = "939939A16E0E8AD03322727FF572160E31C17C6A0B6AF6B8B7A05BE22080C109"

async def one(browser, path, vp, tag, n):
    context = await browser.new_context(viewport=vp)
    page = await context.new_page()
    page.on("pageerror", lambda e: print("PAGEERROR:", e))
    page.on("console", lambda m: m.type == "error" and print("CONSOLE ERROR:", m.text))
    try:
        await page.goto(BASE + path, wait_until="domcontentloaded")
        sec = page.get_by_role("region", name="Linux (x64)")
        await expect(sec).to_be_visible()
        await expect(sec.get_by_text(n["badge"], exact=True)).to_be_visible()
        link = sec.get_by_role("link", name=n["button"], exact=True)
        await expect(link).to_have_attribute("href", TGZ)
        await expect(link).to_have_attribute("download", "Muse4AI-2.1.0-beta.1-linux-x64.tar.gz")
        await expect(sec.get_by_text(n["size"], exact=True)).to_be_visible()
        await sec.get_by_text(n["verify"], exact=True).click()
        await expect(sec.get_by_text(SHA, exact=True)).to_be_visible()
        await expect(sec.get_by_text("sha256sum Muse4AI-2.1.0-beta.1-linux-x64.tar.gz")).to_be_visible()
        await expect(sec.get_by_role("link", name=n["guide"], exact=True)).to_have_attribute("href", n["guide_href"])
        main = page.get_by_role("main")
        await expect(main.get_by_role("link", name=n["win"], exact=True)).to_have_attribute("href", EXE)
        await expect(main.get_by_text("2.1.0-beta.1", exact=True).first).to_be_visible()
        await expect(main.get_by_text(WSHA, exact=True)).to_be_attached()
        overflow = await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        print(f"{tag}: linux block ok, windows link ok, horizontal overflow {overflow}px")
        assert overflow <= 0, "page scrolls sideways"
        await page.screenshot(path=str(SHOTS / f"{tag}-top.png"))
        await sec.screenshot(path=str(SHOTS / f"{tag}-linux.png"))
    except Exception:
        print("URL:", page.url)
        print((await page.locator("body").aria_snapshot())[:7000])
        await page.screenshot(path=str(SHOTS / f"{tag}-failure.png"))
        raise
    finally:
        await context.close()

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        en = dict(badge="Experimental", button="Download for Linux (.tar.gz)", verify="Verify the archive", guide="How to run it on Linux", guide_href="/docs/install-linux", win="Download Muse4AI for Windows", size="131.6 MB")
        vi = dict(badge="Thử nghiệm", button="Tải cho Linux (.tar.gz)", verify="Kiểm tra gói tải về", guide="Cách chạy trên Linux", guide_href="/vi/docs/install-linux", win="Tải Muse4AI cho Windows", size="131,6 MB")
        await one(browser, "/download", {"width": 1280, "height": 1800}, "en-desktop", en)
        await one(browser, "/vi/download", {"width": 1280, "height": 1800}, "vi-desktop", vi)
        await one(browser, "/download", {"width": 390, "height": 844}, "en-phone", en)
        await one(browser, "/vi/download", {"width": 390, "height": 844}, "vi-phone", vi)
        ctx = await browser.new_context(viewport={"width": 1280, "height": 1800})
        page = await ctx.new_page()
        await page.goto(BASE + "/vi/changelog", wait_until="domcontentloaded")
        await expect(page.get_by_role("heading", name="2.1.0-beta.1", exact=True)).to_be_visible()
        await expect(page.get_by_text("Mới: Nhân viên Muse.", exact=False)).to_be_visible()
        r = await ctx.request.get(BASE + "/releases/latest.json")
        j = await r.json()
        print("latest.json:", r.status, j["version"], j["bytes"], j["sha256"][:12], j["url"].split("/")[-1], "| linux key:", "linux" in j)
        assert j["version"] == "2.1.0-beta.1" and j["bytes"] == 174920148 and j["sha256"] == WSHA and j["url"].endswith(EXE)
        t = await (await ctx.request.get(BASE + "/llms.txt")).text()
        print("llms.txt lists linux:", TGZ in t, "| lists exe:", EXE in t)
        assert TGZ in t and EXE in t
        await ctx.close()
        await browser.close()

asyncio.run(main())
