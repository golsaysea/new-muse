import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clampCdpPort,
  DEFAULT_CDP_PORTS,
  DEFAULT_TOOL_WEB_URL,
  safeExternalHttpUrl,
  type BrowserEnvironmentInfo,
  type DetectedBrowser,
  type DetectedBrowserProfile,
  type OpenToolBrowserResult,
  type RunningCdpBrowser,
  type RunningCdpTab,
  type WorkflowNode,
} from "../../shared/workflow";
import { CommandError } from "../commandError";

// Local Chromium browser discovery, localhost-only CDP detection/tab-routing, and persistent Electron session host.
// Security invariants:
// - Never reads or decrypts another browser's Cookies or Login Data files (reads only profile display names from Local State).
// - CDP calls are strictly restricted to 127.0.0.1 (never remote hosts).
// - Browser launches use spawn(..., { shell: false }) with validated https:// URLs and an isolated persistent user-data-dir.
// - Never accepts or types user passwords; users sign in once directly inside the persistent window or their own browser.

export interface BrowserBridgeHost {
  /** Base folder for isolated persistent profiles when launching local Chrome/Edge with CDP. */
  profileRoot: () => string;
  /** Opens or focuses a sandboxed persistent Electron BrowserWindow (`persist:tool-<slot>`) for one-time manual login. */
  openBuiltinSession?: (slotId: string, url: string, title: string) => Promise<void>;
  /** Optional copy to clipboard when routing a workflow prompt into a browser session. */
  copyText?: (text: string) => void;
  /** Injectable fs/process/fetch for unit tests. */
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  readFile?: (p: string) => string | null;
  fetchImpl?: typeof fetch;
  spawnBrowser?: (exePath: string, args: string[]) => void;
  log?: (level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>) => void;
}

interface BrowserCandidate {
  id: string;
  name: string;
  exePaths: string[];
  userDataDir: string | null;
}

function joinFor(platform: NodeJS.Platform, ...parts: string[]): string {
  return platform === "win32" ? path.win32.join(...parts) : path.posix.join(...parts);
}

function browserCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): BrowserCandidate[] {
  if (platform === "win32") {
    const pf = env.PROGRAMFILES || "C:\\Program Files";
    const pf86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const local = env.LOCALAPPDATA || joinFor("win32", os.homedir(), "AppData", "Local");
    const roaming = env.APPDATA || joinFor("win32", os.homedir(), "AppData", "Roaming");
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        exePaths: [
          joinFor("win32", pf, "Google", "Chrome", "Application", "chrome.exe"),
          joinFor("win32", pf86, "Google", "Chrome", "Application", "chrome.exe"),
          joinFor("win32", local, "Google", "Chrome", "Application", "chrome.exe"),
        ],
        userDataDir: joinFor("win32", local, "Google", "Chrome", "User Data"),
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        exePaths: [
          joinFor("win32", pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
          joinFor("win32", pf, "Microsoft", "Edge", "Application", "msedge.exe"),
          joinFor("win32", local, "Microsoft", "Edge", "Application", "msedge.exe"),
        ],
        userDataDir: joinFor("win32", local, "Microsoft", "Edge", "User Data"),
      },
      {
        id: "brave",
        name: "Brave Browser",
        exePaths: [
          joinFor("win32", pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          joinFor("win32", pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          joinFor("win32", local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        ],
        userDataDir: joinFor("win32", local, "BraveSoftware", "Brave-Browser", "User Data"),
      },
      {
        id: "vivaldi",
        name: "Vivaldi",
        exePaths: [
          joinFor("win32", local, "Vivaldi", "Application", "vivaldi.exe"),
          joinFor("win32", pf, "Vivaldi", "Application", "vivaldi.exe"),
        ],
        userDataDir: joinFor("win32", local, "Vivaldi", "User Data"),
      },
      {
        id: "opera",
        name: "Opera",
        exePaths: [
          joinFor("win32", local, "Programs", "Opera", "opera.exe"),
          joinFor("win32", pf, "Opera", "opera.exe"),
        ],
        userDataDir: joinFor("win32", roaming, "Opera Software", "Opera Stable"),
      },
      {
        id: "chromium",
        name: "Chromium",
        exePaths: [
          joinFor("win32", local, "Chromium", "Application", "chrome.exe"),
          joinFor("win32", pf, "Chromium", "Application", "chrome.exe"),
        ],
        userDataDir: joinFor("win32", local, "Chromium", "User Data"),
      },
    ];
  }
  if (platform === "darwin") {
    const home = env.HOME || os.homedir();
    const appSup = joinFor("darwin", home, "Library", "Application Support");
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        exePaths: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
        userDataDir: joinFor("darwin", appSup, "Google", "Chrome"),
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        exePaths: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
        userDataDir: joinFor("darwin", appSup, "Microsoft Edge"),
      },
      {
        id: "brave",
        name: "Brave Browser",
        exePaths: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
        userDataDir: joinFor("darwin", appSup, "BraveSoftware", "Brave-Browser"),
      },
      {
        id: "chromium",
        name: "Chromium",
        exePaths: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
        userDataDir: joinFor("darwin", appSup, "Chromium"),
      },
    ];
  }
  const home = env.HOME || os.homedir();
  const cfg = joinFor(platform, home, ".config");
  return [
    {
      id: "chrome",
      name: "Google Chrome",
      exePaths: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
      userDataDir: joinFor(platform, cfg, "google-chrome"),
    },
    {
      id: "edge",
      name: "Microsoft Edge",
      exePaths: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable"],
      userDataDir: joinFor(platform, cfg, "microsoft-edge"),
    },
    {
      id: "brave",
      name: "Brave Browser",
      exePaths: ["/usr/bin/brave-browser"],
      userDataDir: joinFor(platform, cfg, "BraveSoftware", "Brave-Browser"),
    },
    {
      id: "chromium",
      name: "Chromium",
      exePaths: ["/usr/bin/chromium", "/usr/bin/chromium-browser"],
      userDataDir: joinFor(platform, cfg, "chromium"),
    },
  ];
}

/** Reads only profile display names from Chromium's `Local State` JSON (never reads cookies or passwords). */
export function readChromiumProfiles(
  userDataDir: string | null,
  readFile: (p: string) => string | null,
  platform: NodeJS.Platform = process.platform,
): DetectedBrowserProfile[] {
  if (!userDataDir) return [];
  const raw = readFile(joinFor(platform, userDataDir, "Local State"));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { profile?: { info_cache?: Record<string, { name?: string; gaia_name?: string }> } };
    const cache = parsed?.profile?.info_cache;
    if (!cache || typeof cache !== "object") return [];
    const out: DetectedBrowserProfile[] = [];
    for (const [dirName, info] of Object.entries(cache)) {
      const displayName = String(info?.name || info?.gaia_name || dirName).trim().slice(0, 80);
      if (displayName) out.push({ dirName, displayName });
    }
    return out.slice(0, 20);
  } catch {
    return [];
  }
}

export function detectInstalledBrowsers(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = (p) => fs.existsSync(p),
  readFile: (p: string) => string | null = (p) => {
    try {
      return fs.readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
): DetectedBrowser[] {
  const found: DetectedBrowser[] = [];
  for (const c of browserCandidates(platform, env)) {
    const exePath = c.exePaths.find((p) => exists(p));
    if (!exePath) continue;
    const ud = c.userDataDir && exists(c.userDataDir) ? c.userDataDir : null;
    found.push({
      id: c.id,
      name: c.name,
      exePath,
      userDataDir: ud,
      profiles: readChromiumProfiles(ud, readFile, platform),
    });
  }
  return found;
}

async function fetchLoopbackJson<T>(url: string, fetchImpl: typeof fetch, method: "GET" | "PUT" = "GET"): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 900);
  try {
    const res = await fetchImpl(url, { method, signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function probeCdpPort(port: number, fetchImpl: typeof fetch): Promise<RunningCdpBrowser | null> {
  const p = clampCdpPort(port);
  const ver = await fetchLoopbackJson<{ Browser?: string; webSocketDebuggerUrl?: string }>(
    `http://127.0.0.1:${p}/json/version`,
    fetchImpl,
  );
  if (!ver || typeof ver.Browser !== "string") return null;
  const rawTabs =
    (await fetchLoopbackJson<Array<{ id?: string; type?: string; title?: string; url?: string }>>(
      `http://127.0.0.1:${p}/json/list`,
      fetchImpl,
    )) ?? [];
  const tabs: RunningCdpTab[] = rawTabs
    .filter((t) => t.type === "page" && typeof t.url === "string" && !t.url.startsWith("devtools://") && !t.url.startsWith("chrome-extension://"))
    .slice(0, 30)
    .map((t) => ({
      id: String(t.id ?? ""),
      title: String(t.title ?? "").slice(0, 140),
      url: String(t.url ?? "").slice(0, 500),
    }));
  return {
    port: p,
    browser: ver.Browser,
    webSocketDebuggerUrl: typeof ver.webSocketDebuggerUrl === "string" ? ver.webSocketDebuggerUrl : null,
    tabs,
  };
}

export class BrowserBridge {
  constructor(private readonly host: BrowserBridgeHost) {}

  private fetchFn(): typeof fetch {
    return this.host.fetchImpl ?? globalThis.fetch;
  }

  private existsFn(): (p: string) => boolean {
    return this.host.exists ?? ((p) => fs.existsSync(p));
  }

  private readFileFn(): (p: string) => string | null {
    return (
      this.host.readFile ??
      ((p) => {
        try {
          return fs.readFileSync(p, "utf8");
        } catch {
          return null;
        }
      })
    );
  }

  /** Discovers locally installed Chromium browsers AND probes localhost CDP ports for already-running debuggable browsers. */
  async detectEnvironment(extraPorts: readonly number[] = []): Promise<BrowserEnvironmentInfo> {
    const installed = detectInstalledBrowsers(
      this.host.platform ?? process.platform,
      this.host.env ?? process.env,
      this.existsFn(),
      this.readFileFn(),
    );
    const portSet = new Set<number>(DEFAULT_CDP_PORTS);
    for (const p of extraPorts) {
      if (typeof p === "number" && Number.isFinite(p)) portSet.add(clampCdpPort(p));
    }
    const scannedPorts = [...portSet].sort((a, b) => a - b);
    const probed = await Promise.all(scannedPorts.map((p) => probeCdpPort(p, this.fetchFn())));
    const runningCdp = probed.filter((x): x is RunningCdpBrowser => x !== null);
    return { installed, runningCdp, scannedPorts };
  }

  /** Resolves the web workspace URL for a Tool node (falling back to provider default). */
  resolveToolWebUrl(node: Pick<WorkflowNode, "config">, overrideUrl?: string): string {
    const raw = (overrideUrl || node.config.toolWebUrl || DEFAULT_TOOL_WEB_URL[node.config.provider ?? "arena_ai"] || "").trim();
    const safe = safeExternalHttpUrl(raw);
    if (!safe) {
      throw new CommandError("Liên kết trang web công cụ không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }
    return safe;
  }

  /**
   * Opens a Tool workspace either in:
   * - `builtin_session`: New-muse's own sandboxed persistent Electron window (`persist:tool-<slot>`), OR
   * - `local_browser_cdp`: user's own Chrome/Edge/Brave/custom browser (reusing a running CDP port if open, or launching with an isolated persistent profile + `--remote-debugging-port`).
   */
  async openToolBrowser(opts: {
    slotId: string;
    title: string;
    url: string;
    mode: "builtin_session" | "local_browser_cdp";
    browserId?: string;
    browserExePath?: string;
    cdpPort?: number;
    promptToCopy?: string;
  }): Promise<OpenToolBrowserResult> {
    const safeUrl = safeExternalHttpUrl(opts.url);
    if (!safeUrl) {
      throw new CommandError("Liên kết trang web công cụ không hợp lệ (chỉ chấp nhận https:// hoặc localhost)", "validation");
    }
    if (opts.promptToCopy?.trim()) {
      this.host.copyText?.(opts.promptToCopy.trim());
    }

    if (opts.mode === "builtin_session") {
      if (!this.host.openBuiltinSession) {
        throw new CommandError("Cửa sổ phiên đăng nhập tích hợp chưa sẵn sàng", "unavailable");
      }
      await this.host.openBuiltinSession(opts.slotId, safeUrl, opts.title);
      return { mode: "builtin_session", url: safeUrl };
    }

    // Local browser via localhost CDP
    const port = clampCdpPort(opts.cdpPort ?? 9222);
    const running = await probeCdpPort(port, this.fetchFn());
    if (running) {
      const targetOrigin = new URL(safeUrl).origin;
      const existing = running.tabs.find((t) => {
        try {
          return new URL(t.url).origin === targetOrigin;
        } catch {
          return false;
        }
      });
      if (existing && existing.id) {
        await fetchLoopbackJson(`http://127.0.0.1:${port}/json/activate/${encodeURIComponent(existing.id)}`, this.fetchFn());
        return { mode: "local_browser_cdp", url: safeUrl, cdpPort: port, browserName: running.browser, reusedTab: true, launched: false };
      }
      // Open a new tab on the existing CDP browser (Chrome 115+ accepts PUT /json/new?url, older accepts GET)
      const encoded = encodeURIComponent(safeUrl);
      const putRes = await fetchLoopbackJson(`http://127.0.0.1:${port}/json/new?${encoded}`, this.fetchFn(), "PUT");
      if (!putRes) {
        await fetchLoopbackJson(`http://127.0.0.1:${port}/json/new?${encoded}`, this.fetchFn(), "GET");
      }
      return { mode: "local_browser_cdp", url: safeUrl, cdpPort: port, browserName: running.browser, reusedTab: false, launched: false };
    }

    // Not running on `port` yet -> resolve user's local browser executable and launch with an isolated persistent profile
    const exists = this.existsFn();
    let exePath = (opts.browserExePath || "").trim();
    let browserName = "Custom Browser";
    if (exePath) {
      if (!exists(exePath)) {
        throw new CommandError("Không tìm thấy tệp thực thi trình duyệt đã chọn", "not_found");
      }
      browserName = path.basename(exePath);
    } else {
      const installed = detectInstalledBrowsers(
        this.host.platform ?? process.platform,
        this.host.env ?? process.env,
        exists,
        this.readFileFn(),
      );
      const picked = (opts.browserId ? installed.find((b) => b.id === opts.browserId) : null) ?? installed[0];
      if (!picked) {
        throw new CommandError(
          "Không tìm thấy trình duyệt Chrome / Edge / Brave trên máy — hãy chọn tệp trình duyệt thủ công hoặc dùng Cửa sổ tích hợp",
          "not_found",
        );
      }
      exePath = picked.exePath;
      browserName = picked.name;
    }

    const safeSlot = opts.slotId.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48) || "default";
    const profileDir = path.join(this.host.profileRoot(), `cdp-${port}-${safeSlot}`);
    fs.mkdirSync(profileDir, { recursive: true });
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      safeUrl,
    ];
    if (this.host.spawnBrowser) {
      this.host.spawnBrowser(exePath, args);
    } else {
      const child = spawn(exePath, args, { detached: true, stdio: "ignore", shell: false });
      child.on("error", (err) => this.host.log?.("warn", "browser", "local browser launch failed", { error: String(err) }));
      child.unref();
    }
    return { mode: "local_browser_cdp", url: safeUrl, cdpPort: port, browserName, reusedTab: false, launched: true };
  }
}
