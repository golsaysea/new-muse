import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserBridge, detectInstalledBrowsers } from "../src/main/workflow/browserBridge";

describe("Local Browser Detection, CDP Bridge & Persistent Tool Sessions", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("detects installed Windows browsers and reads profile names from Local State without touching cookies", () => {
    const chromeExe = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const chromeData = "C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data";
    const edgeExe = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const localState = path.win32.join(chromeData, "Local State");

    const found = detectInstalledBrowsers(
      "win32",
      {
        PROGRAMFILES: "C:\\Program Files",
        "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
        APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
      },
      (p) => p === chromeExe || p === chromeData || p === edgeExe,
      (p) =>
        p === localState
          ? JSON.stringify({
              profile: {
                info_cache: {
                  Default: { name: "Work Profile" },
                  "Profile 1": { gaia_name: "Studio Account" },
                },
              },
            })
          : null,
    );

    expect(found.map((b) => b.id)).toEqual(["chrome", "edge"]);
    expect(found[0]!.profiles).toEqual([
      { dirName: "Default", displayName: "Work Profile" },
      { dirName: "Profile 1", displayName: "Studio Account" },
    ]);

    // Also verifies macOS & Linux POSIX path joining works identically regardless of host OS
    const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const macData = "/Users/alice/Library/Application Support/Google/Chrome";
    const macFound = detectInstalledBrowsers(
      "darwin",
      { HOME: "/Users/alice" },
      (p) => p === macChrome || p === macData,
      (p) =>
        p === "/Users/alice/Library/Application Support/Google/Chrome/Local State"
          ? JSON.stringify({ profile: { info_cache: { Default: { name: "Mac Studio" } } } })
          : null,
    );
    expect(macFound.map((b) => b.id)).toEqual(["chrome"]);
    expect(macFound[0]!.profiles).toEqual([{ dirName: "Default", displayName: "Mac Studio" }]);
  });

  it("probes running localhost CDP ports, reuses matching tabs, launches isolated profiles, and opens builtin sessions safely", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nm-browser-"));
    temps.push(tmp);
    const activated: string[] = [];
    const openedNew: string[] = [];
    const spawned: { exe: string; args: string[] }[] = [];
    const builtinCalls: { slotId: string; url: string; title: string }[] = [];
    const copied: string[] = [];

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "http://127.0.0.1:9222/json/version") {
        return new Response(JSON.stringify({ Browser: "Chrome/134.0", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/abc" }), {
          status: 200,
        });
      }
      if (url === "http://127.0.0.1:9222/json/list") {
        return new Response(
          JSON.stringify([
            { id: "tab1", type: "page", title: "ChatGPT", url: "https://chatgpt.com/c/123" },
            { id: "dev1", type: "page", title: "DevTools", url: "devtools://devtools/bundled/inspector.html" },
          ]),
          { status: 200 },
        );
      }
      if (url.startsWith("http://127.0.0.1:9222/json/activate/")) {
        activated.push(url);
        return new Response("Target activated", { status: 200 });
      }
      if (url.startsWith("http://127.0.0.1:9222/json/new?")) {
        openedNew.push(url);
        return new Response(JSON.stringify({ id: "tab2" }), { status: 200 });
      }
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;

    const fakeChrome = path.join(tmp, "chrome.exe");
    fs.writeFileSync(fakeChrome, "stub");

    const bridge = new BrowserBridge({
      profileRoot: () => path.join(tmp, "profiles"),
      openBuiltinSession: async (slotId, url, title) => {
        builtinCalls.push({ slotId, url, title });
      },
      copyText: (t) => copied.push(t),
      platform: "win32",
      env: { PROGRAMFILES: tmp, "PROGRAMFILES(X86)": tmp, LOCALAPPDATA: tmp, APPDATA: tmp },
      exists: (p) => fs.existsSync(p),
      fetchImpl: fakeFetch,
      spawnBrowser: (exe, args) => spawned.push({ exe, args }),
    });

    const env = await bridge.detectEnvironment([9222]);
    expect(env.runningCdp).toHaveLength(1);
    expect(env.runningCdp[0]!.tabs).toHaveLength(1); // devtools tab filtered out

    // 1. Built-in persistent Electron session + clipboard prompt copy
    const bi = await bridge.openToolBrowser({
      slotId: "wn_flow",
      title: "Google Flow",
      url: "https://labs.google/fx/tools/flow",
      mode: "builtin_session",
      promptToCopy: "Animate snowy village",
    });
    expect(bi.mode).toBe("builtin_session");
    expect(builtinCalls).toHaveLength(1);
    expect(copied).toEqual(["Animate snowy village"]);

    // 2. Local CDP browser with matching ChatGPT tab -> activates existing tab
    const reused = await bridge.openToolBrowser({
      slotId: "wn_gpt",
      title: "ChatGPT",
      url: "https://chatgpt.com",
      mode: "local_browser_cdp",
      cdpPort: 9222,
    });
    expect(reused.reusedTab).toBe(true);
    expect(activated).toHaveLength(1);

    // 3. Local CDP browser without matching Flow tab -> opens new tab on port 9222
    const newTab = await bridge.openToolBrowser({
      slotId: "wn_flow2",
      title: "Flow",
      url: "https://labs.google/fx/tools/flow",
      mode: "local_browser_cdp",
      cdpPort: 9222,
    });
    expect(newTab.reusedTab).toBe(false);
    expect(newTab.launched).toBe(false);
    expect(openedNew).toHaveLength(1);

    // 4. Local CDP port not running -> spawns chosen browser with isolated persistent user-data-dir
    const launched = await bridge.openToolBrowser({
      slotId: "wn_arena",
      title: "Arena AI",
      url: "https://arena.ai",
      mode: "local_browser_cdp",
      browserExePath: fakeChrome,
      cdpPort: 9228,
    });
    expect(launched.launched).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.exe).toBe(fakeChrome);
    expect(spawned[0]!.args).toContain("--remote-debugging-port=9228");
    expect(spawned[0]!.args.some((a) => a.startsWith("--user-data-dir="))).toBe(true);

    // 5. Rejects unsafe SSRF/file URLs
    await expect(
      bridge.openToolBrowser({
        slotId: "bad",
        title: "Bad",
        url: "http://169.254.169.254/latest/meta-data",
        mode: "builtin_session",
      }),
    ).rejects.toThrow();
  });
});
