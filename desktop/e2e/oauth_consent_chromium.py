"""
Build 4.0 AC-OAU-01 (E): a real Chromium opens the consent page this app serves, types the six-digit code and presses
"Cho phép kết nối". Driven by test/oauth-chromium-real.test.ts, which runs the API server and owns the pairing code.

argv: <authorize url> <mode>   mode = "fixed" (headers as served) | "legacy" (re-serve the page with the old
`Referrer-Policy: no-referrer`, to reproduce the 403 `origin_forbidden` from the owner's screenshot).
Protocol on stdio: prints "READY" once the form is visible, reads the pairing code from stdin, then prints one JSON
line: {"origin": <Origin header the browser sent with the form>, "final": <URL the tab ended on>, "console": [...]}. What the server
answered is read from the app's own request log by the test, not from the browser.
"""
import asyncio
import json
import sys

from playwright.async_api import async_playwright, expect


async def main():
    url, mode = sys.argv[1], sys.argv[2]
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        # The page follows Accept-Language; Vietnamese is the source language of its labels.
        page = await (await browser.new_context(locale="vi-VN")).new_page()
        seen = {}

        if mode == "legacy":
            async def old_headers(route):
                resp = await route.fetch()
                headers = {**resp.headers, "referrer-policy": "no-referrer"}
                await route.fulfill(response=resp, headers=headers)
            await page.route("**/oauth/authorize?*", old_headers)

        is_post = lambda req: req.method == "POST" and req.url.endswith("/oauth/authorize")
        done = asyncio.get_running_loop().create_future()

        def on_request(req):
            if is_post(req):
                seen["origin"] = req.headers.get("origin")
        page.on("request", on_request)
        notes = []
        page.on("console", lambda m: notes.append(m.text[:300]))

        # A refusal arrives as application/problem+json, which headless Chromium hands to its download path (the
        # navigation is then "aborted"), so the end of the POST is taken from the request itself, not from a page load.
        def on_end(req):
            if is_post(req) and not done.done():
                done.set_result(True)
        page.on("requestfinished", on_end)
        page.on("requestfailed", on_end)

        await page.goto(url)
        code_box = page.get_by_label("Mã xác nhận")
        await expect(code_box).to_be_visible()
        print("READY", flush=True)
        pairing = sys.stdin.readline().strip()
        await code_box.fill(pairing)
        await page.get_by_role("button", name="Cho phép kết nối", exact=True).click()
        await asyncio.wait_for(done, 15)
        if mode == "fixed":
            # the page an approval ends on sends the browser to the connecting app's own address
            await page.wait_for_url("**/cb?*")
        print(json.dumps({"origin": seen.get("origin"), "final": page.url, "console": notes}), flush=True)
        await browser.close()


asyncio.run(main())
