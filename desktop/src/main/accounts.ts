import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, net, session, type Session, type WebContents } from "electron";
import { CHROME_UA, MUSE } from "./adapter/muse/selectors";
import { classifyLoadError, MuseDriver } from "./adapter/muse/driver";
import { VibesDriver } from "./adapter/vibes/driver";
import { isLoginPopupAllowed, isVibesAgeBlock, VIBES } from "./adapter/vibes/protocol";
import type { MuseAdapter, ProxyTestResult, VibesAdapter } from "./adapter/types";
import type { AccountUi, LoginResult, ProxyCreds } from "./coordinator";
import { WebPage } from "./webpage";
import { shouldThrottlePage, shouldUnloadPage } from "./idlePages";
import type { SendTurn } from "../shared/execution";
import type { Proxy, Site } from "../shared/types";
import { classifyAuthMe } from "../shared/vibes";
import type { ChannelPage } from "./adapter/muse/httpChannel";
import { GW_PAGE_URL } from "./adapter/muse/httpProtocol";
import { UiWorkPool } from "./uiWorkPool";
import { ExtraPages } from "./extraPages";
import { isOpenableUrl, urlParts } from "../shared/extraPages";
import { redact } from "../shared/redact";
import { accountLoadErrorPage } from "./accountLoadError";
import { acceptLanguageFor, getLocale, onLocaleChange } from "../shared/i18n";
import { allowPermissionCheck, decidePermissionRequest, isTrustedMuseVoiceOrigin, webrtcPolicyForWindow } from "../shared/browserPermissions";
import { SessionMicGuard } from "./micPrompt";

// One persistent session partition per account, with that account's proxy and no DIRECT fallback (R1, R2).
// rev 6 (rules B32): the same partition holds two pages — Muse and Vibes — each in its own hidden window. Both use the
// one session (cookies, proxy, credentials); the app never reads or copies a cookie between them.

export interface AccountHost {
  proxyFor(accountId: string): Proxy | null;
  allowSystemNetwork?(accountId: string): boolean;
  creds(proxyId: string): ProxyCreds;
  getProxy(proxyId: string): Proxy | null;
  alias(accountId: string): string;
  onPreviewFrame(accountId: string, dataUrl: string): void;
  /** The account is working on a job (its page must stay loaded). */
  busy?(accountId: string): boolean;
  beforeSend?(accountId: string, signal: AbortSignal): Promise<SendTurn | void>;
  /** R39 — “Dùng Vibes cho tài khoản này”; while off nothing of this profile may reach Vibes. */
  vibesEnabled?(accountId: string): boolean;
  /** Which page of the account is in use right now (preview shows that one). */
  activeSite?(accountId: string): Site | null;
  /** Optional non-secret email hint for pre-filling the Muse login email field (never passwords). */
  loginEmailFor?(accountId: string): string | null;
  /** Copies the account's email hint to clipboard when opening login so pasting is 1 keystroke. */
  copyText?(text: string): void;
  onSessionReady?(accountId: string, ses: Session, win?: BrowserWindow | null): void;
  log?(level: "info" | "warn" | "error", msg: string, data: Record<string, unknown>): void;
  icon?: string;
}

/** A page that stops answering for this long is recycled (G5: dead worker detected and restarted within 10 s). */
const PAGE_HANG_MS = 8_000;
/** Requests to these hosts are refused for a profile whose Vibes switch is off (R39). */
const VIBES_BLOCK_URLS = ["*://vibes.ai/*", "*://*.vibes.ai/*"];

function proxyRules(p: Proxy): string {
  if (p.scheme === "socks5") return `socks5://${p.host}:${p.port}`;
  if (p.scheme === "https") return `https://${p.host}:${p.port}`;
  return `${p.host}:${p.port}`;
}

const slotKey = (accountId: string, site: Site) => (site === "muse" ? accountId : `${accountId}#vibes`);
const slotOf = (key: string): { accountId: string; site: Site } => (key.endsWith("#vibes") ? { accountId: key.slice(0, -6), site: "vibes" } : { accountId: key, site: "muse" });
const SITE_NAME: Record<Site, string> = { muse: "Muse", vibes: "Vibes" };

export class AccountManager implements AccountUi {
  private windows = new Map<string, BrowserWindow>();
  private allowedErrorUrls = new WeakMap<WebContents, string>();
  private pages = new Map<string, WebPage>();
  private adapters = new Map<string, MuseAdapter>();
  private vibesAdapters = new Map<string, VibesAdapter>();
  private sessionOwner = new Map<Session, { kind: "account" | "test"; id: string }>();
  private previews = new Map<string, NodeJS.Timeout>();
  private loginWaiters = new Map<string, (ok: LoginResult) => void>();
  /** “Đã xong, kiểm tra phiên”: run the login check of a waiting window right now. */
  private loginPokes = new Map<string, () => void>();
  private proxyReady = new Map<string, Promise<void>>();
  private lastUse = new Map<string, number>();
  /** Pages currently throttled because they are hidden and quiet (idlePages.shouldThrottlePage). */
  private throttled = new Set<string>();
  private idleTimer: NodeJS.Timeout;
  /** Build 2.0 R94 — one hidden light page per account for the direct channel (no Muse UI, same session/proxy). */
  private channelWindows = new Map<string, BrowserWindow>();
  private workWindows = new Map<string, { accountId: string; win: BrowserWindow }>();
  private workPool = new UiWorkPool<MuseAdapter>(
    (id, key, primary) => {
      if (primary) return this.adapter(id);
      let win: BrowserWindow | undefined;
      const page = () => {
        if (!win || win.isDestroyed()) {
          win = new BrowserWindow({
            show: false, width: 1280, height: 860, title: `New-muse — ${this.host.alias(id)} · việc`,
            autoHideMenuBar: true, icon: this.host.icon,
            webPreferences: { session: this.sessionFor(id), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
          });
          win.setMenu(null);
          win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
          win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
          this.attachNavGuard(id, win.webContents);
          win.webContents.setAudioMuted(true);
          this.workWindows.set(key, { accountId: id, win });
          const wc = win.webContents;
          let hang: NodeJS.Timeout | undefined;
          wc.on("unresponsive", () => {
            if (hang) return;
            hang = setTimeout(() => { if (!wc.isDestroyed()) wc.forcefullyCrashRenderer(); }, PAGE_HANG_MS);
          });
          wc.on("responsive", () => { if (hang) clearTimeout(hang); hang = undefined; });
          wc.on("render-process-gone", () => {
            if (hang) clearTimeout(hang);
            const dead = win;
            if (dead && !dead.isDestroyed()) dead.destroy();
            this.workWindows.delete(key);
          });
        }
        return new WebPage(win.webContents, () => this.proxyInForce(id));
      };
      const adapter = new MuseDriver({ page, exitIp: () => this.exitIp(id), beforeSend: signal => this.host.beforeSend?.(id, signal) ?? Promise.resolve(), log: (msg, data) => this.host.log?.("info", msg, { id, ...data }) });
      // The pool's destroy callback locates this page without passing any account token.
      this.workKeys.set(adapter, key);
      return adapter;
    },
    (adapter, primary) => {
      if (primary) return;
      const key = this.workKeys.get(adapter);
      if (!key) return;
      const slot = this.workWindows.get(key);
      this.workWindows.delete(key);
      if (slot && !slot.win.isDestroyed()) slot.win.destroy();
      this.workKeys.delete(adapter);
    },
  );
  private workKeys = new Map<MuseAdapter, string>();
  /** Build 6.10 — per-session opt-in microphone confirmation & immediate revoke on hide/close. */
  private micGuard = new SessionMicGuard();
  quitting = false;

  /** Build 3.2 — popups and tabs the account's Muse window opens while the user works in it (R148–R154). */
  readonly extra: ExtraPages;

  constructor(private host: AccountHost) {
    this.extra = new ExtraPages({
      session: (id) => this.sessionFor(id),
      alias: (id) => this.host.alias(id),
      anchor: (id) => {
        const w = this.windows.get(slotKey(id, "muse"));
        return w && !w.isDestroyed() ? w : null;
      },
      icon: this.host.icon,
      log: (level, msg, data) => this.host.log?.(level, msg, data),
    });
    // Built-in browser pages follow the UI language: update every live account session on a switch
    // (already-loaded pages pick it up on their next navigation/reload).
    onLocaleChange((l) => {
      for (const s of this.sessionOwner.keys()) s.setUserAgent(CHROME_UA(process.versions.chrome), acceptLanguageFor(l));
    });
    this.idleTimer = setInterval(() => this.unloadIdlePages(), 30_000);
    this.idleTimer.unref?.();
    app.on("login", (event, wc, _details, authInfo, callback) => {
      if (!authInfo.isProxy) return;
      const owner = wc ? this.sessionOwner.get(wc.session) : undefined;
      if (!owner) return;
      const proxy = owner.kind === "account" ? this.host.proxyFor(owner.id) : this.host.getProxy(owner.id);
      if (!proxy) return;
      let c: ProxyCreds;
      try {
        c = this.host.creds(proxy.id);
      } catch {
        // The saved password does not open in this session (main/vault.ts): no credentials, so the proxy refuses
        // and the account stops on its proxy — it never goes out directly.
        return;
      }
      if (c.username && c.password) {
        event.preventDefault();
        callback(c.username, c.password);
      }
    });
  }

  /** Returns the account's main Muse window ONLY while visibly open for interactive takeover (never hidden or login). */
  private visibleVoiceWindow(accountId: string, wc: WebContents | null): BrowserWindow | null {
    if (!wc || wc.isDestroyed()) return null;
    const key = slotKey(accountId, "muse");
    if (this.loginWaiters.has(key)) return null;
    const w = this.windows.get(key);
    if (!w || w.isDestroyed() || !w.isVisible() || w.webContents !== wc) return null;
    return w;
  }

  sessionFor(accountId: string): Session {
    const s = session.fromPartition(`persist:acc-${accountId}`);
    if (!this.sessionOwner.has(s)) {
      this.sessionOwner.set(s, { kind: "account", id: accountId });
      s.setUserAgent(CHROME_UA(process.versions.chrome), acceptLanguageFor(getLocale()));
      s.setPermissionRequestHandler((wc, perm, cb, details) => {
        const win = this.visibleVoiceWindow(accountId, wc);
        const mediaDetails = details as { requestingUrl?: string; securityOrigin?: string; mediaTypes?: string[] };
        const origin = mediaDetails.requestingUrl || mediaDetails.securityOrigin || wc.getURL();
        const decision = decidePermissionRequest({
          scope: "muse_account",
          permission: perm,
          requestingOrigin: origin,
          windowVisible: !!win,
          mediaTypes: mediaDetails.mediaTypes,
          sessionMicGranted: this.micGuard.isGranted(wc),
        });
        if (decision === "allow") return cb(true);
        if (decision === "deny" || !win) return cb(false);
        void this.micGuard.confirm(win, this.host.alias(accountId), origin).then(
          (ok) => cb(ok),
          () => cb(false),
        );
      });
      s.setPermissionCheckHandler((wc, perm, requestingOrigin, details) => {
        const win = this.visibleVoiceWindow(accountId, wc);
        const origin = requestingOrigin || details.securityOrigin || details.requestingUrl || wc?.getURL() || "";
        return allowPermissionCheck({
          scope: "muse_account",
          permission: perm,
          requestingOrigin: origin,
          windowVisible: !!win,
          mediaType: details.mediaType,
        });
      });
      s.setDevicePermissionHandler?.(() => false);
      s.setSpellCheckerEnabled?.(false);
      s.on("will-download", (e) => e.preventDefault());
      // R39: the switch is read live, so turning Vibes off stops even a request already queued by a page.
      s.webRequest.onBeforeRequest({ urls: VIBES_BLOCK_URLS }, (_d, cb) => cb({ cancel: !(this.host.vibesEnabled?.(accountId) ?? false) }));
      this.host.onSessionReady?.(accountId, s, null);
      this.trackProxy(accountId, s);
    }
    return s;
  }

  /** Every page load and network check of an account waits for its proxy to be in force (no window where traffic leaves directly). */
  private trackProxy(accountId: string, s: Session): Promise<void> {
    const p = this.applyProxyToSession(accountId, s).catch((e) => {
      this.host.log?.("error", "proxy apply failed", { error: String(e) });
      throw e;
    });
    this.proxyReady.set(accountId, p);
    return p;
  }

  private proxyInForce(accountId: string): Promise<void> {
    this.sessionFor(accountId);
    return this.proxyReady.get(accountId) ?? Promise.resolve();
  }

  private async applyProxyToSession(accountId: string, s: Session): Promise<void> {
    const p = this.host.proxyFor(accountId);
    if (p) {
      await s.setProxy({ mode: "fixed_servers", proxyRules: proxyRules(p), proxyBypassRules: "<-loopback>" });
    } else if (this.host.allowSystemNetwork?.(accountId)) {
      await s.setProxy({ mode: "system" });
    } else {
      // No proxy and system network disabled → route everything to an unroutable proxy so nothing ever leaves directly (R1).
      await s.setProxy({ mode: "fixed_servers", proxyRules: "127.0.0.1:9", proxyBypassRules: "<-loopback>" });
    }
    await s.closeAllConnections().catch(() => undefined);
  }

  applyProxy(accountId: string): void {
    void this.trackProxy(accountId, this.sessionFor(accountId)).catch(() => undefined);
  }

  private window(accountId: string, site: Site = "muse"): BrowserWindow {
    const key = slotKey(accountId, site);
    let w = this.windows.get(key);
    if (w && !w.isDestroyed()) return w;
    if (site === "vibes" && !(this.host.vibesEnabled?.(accountId) ?? false)) throw new Error("Vibes đang tắt cho tài khoản này");
    w = new BrowserWindow({
      show: false,
      width: 1280,
      height: 860,
      minWidth: 900,
      minHeight: 640,
      title: `New-muse — ${this.host.alias(accountId)}${site === "vibes" ? " · Vibes" : ""}`,
      autoHideMenuBar: true,
      icon: this.host.icon,
      backgroundColor: "#F3F7F4",
      webPreferences: {
        session: this.sessionFor(accountId),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    w.setMenu(null);
    w.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    w.webContents.setAudioMuted(true);
    this.attachNavGuard(accountId, w.webContents);
    if (site === "vibes") {
      // A Meta login popup (same session, same proxy) is allowed only on Meta's own login origins (rules B32).
      const parent = w;
      w.webContents.setWindowOpenHandler(({ url }) =>
        isLoginPopupAllowed(url)
          ? { action: "allow", overrideBrowserWindowOptions: { parent, autoHideMenuBar: true, backgroundColor: "#F7F4EE", width: 520, height: 720, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } } }
          : { action: "deny" },
      );
      w.webContents.on("did-create-window", (child) => {
        child.setMenu(null);
        child.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
        child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        this.attachNavGuard(accountId, child.webContents);
      });
    } else {
      // R148: the Muse window may open popups and tabs only while it is on screen (sign-in or takeover); hidden, it is
      // an automation page and every window.open is refused.
      const win = w;
      this.extra.attach(accountId, win.webContents, () => !win.isDestroyed() && win.isVisible(), () => win);
      this.host.onSessionReady?.(accountId, this.sessionFor(accountId), win);
    }
    // Supervision: a crashed page is dropped at once and rebuilt on next use (the session keeps the login);
    // a page hung longer than PAGE_HANG_MS is crashed on purpose so the next step starts clean.
    const wc = w.webContents;
    let hang: NodeJS.Timeout | undefined;
    wc.on("render-process-gone", (_e, d) => {
      if (hang) clearTimeout(hang);
      this.host.log?.("warn", "account page gone", { site, reason: d.reason, exitCode: d.exitCode });
      this.dropWindow(key, w!);
    });
    wc.on("unresponsive", () => {
      if (hang) return;
      hang = setTimeout(() => {
        hang = undefined;
        if (!wc.isDestroyed()) {
          this.host.log?.("warn", "account page unresponsive, recycling", { site });
          wc.forcefullyCrashRenderer();
        }
      }, PAGE_HANG_MS);
    });
    wc.on("responsive", () => {
      if (hang) clearTimeout(hang);
      hang = undefined;
    });
    const wcId = wc.id;
    wc.on("did-navigate", (_e, url) => {
      if (this.micGuard.isGranted(wc) && !isTrustedMuseVoiceOrigin(url)) {
        this.micGuard.revoke(w!, { mute: false, lockWebrtc: false, reloadIfActive: false });
      }
    });
    w.on("hide", () => {
      this.micGuard.revoke(w!, { mute: true, lockWebrtc: true, reloadIfActive: true });
    });
    w.on("closed", () => {
      this.micGuard.forget(wcId);
    });
    w.on("close", (e) => {
      if (this.quitting) return;
      e.preventDefault();
      if (site === "muse") this.extra.closeAll(accountId);
      this.micGuard.revoke(w!, { mute: true, lockWebrtc: true, reloadIfActive: true });
      w!.hide();
      this.resolveWaiter(key, false);
    });
    this.windows.set(key, w);
    this.pages.set(key, new WebPage(w.webContents, () => this.proxyInForce(accountId)));
    return w;
  }

  private resolveWaiter(key: string, ok: boolean): void {
    const waiter = this.loginWaiters.get(key);
    if (waiter) {
      this.loginWaiters.delete(key);
      waiter(ok);
    }
  }

  /** Forget a dead window so page()/webContents() build a fresh one; in-flight steps fail with "page closed". */
  private dropWindow(key: string, w: BrowserWindow): void {
    if (this.windows.get(key) === w) {
      this.windows.delete(key);
      this.pages.delete(key);
      this.throttled.delete(key);
    }
    const { accountId, site } = slotOf(key);
    if ((this.host.activeSite?.(accountId) ?? "muse") === site) this.stopPreview(accountId);
    if (site === "muse") this.extra.closeAll(accountId);
    this.resolveWaiter(key, false);
    setImmediate(() => {
      if (!w.isDestroyed()) {
        w.removeAllListeners("close");
        w.destroy();
      }
    });
  }

  page(accountId: string, site: Site = "muse"): WebPage {
    const key = slotKey(accountId, site);
    this.lastUse.set(key, Date.now());
    this.wake(key, this.window(accountId, site));
    return this.pages.get(key)!;
  }

  webContents(accountId: string, site: Site = "muse"): WebContents {
    const key = slotKey(accountId, site);
    this.lastUse.set(key, Date.now());
    const w = this.window(accountId, site);
    this.wake(key, w);
    return w.webContents;
  }

  /** Any use of a page lifts the quiet-page throttle before the step runs. */
  private wake(key: string, w: BrowserWindow): void {
    if (!this.throttled.delete(key) || w.isDestroyed()) return;
    w.webContents.setBackgroundThrottling(false);
  }

  /** Throttles, then unloads, hidden account pages that have had nothing to do (idlePages.ts); the login is kept. */
  private unloadIdlePages(): void {
    if (this.quitting) return;
    const now = Date.now();
    for (const [key, w] of [...this.windows]) {
      if (w.isDestroyed()) continue;
      const { accountId, site } = slotOf(key);
      const inUse = (this.host.activeSite?.(accountId) ?? "muse") === site;
      const activity = {
        visible: w.isVisible() || w.getChildWindows().some((c) => !c.isDestroyed() && c.isVisible()) || (site === "muse" && this.extra.hasOpen(accountId)),
        previewing: this.previews.has(accountId) && inUse,
        loggingIn: this.loginWaiters.has(key),
        busy: (this.host.busy?.(accountId) ?? false) && inUse,
        lastUse: this.lastUse.get(key) ?? 0,
      };
      if (shouldUnloadPage(activity, now)) {
        this.host.log?.("info", "account page unloaded (idle)", { id: accountId, site });
        this.throttled.delete(key);
        this.dropWindow(key, w);
        continue;
      }
      const quiet = shouldThrottlePage(activity, now);
      if (quiet && !this.throttled.has(key)) {
        this.throttled.add(key);
        w.webContents.setBackgroundThrottling(true);
      } else if (!quiet && this.throttled.has(key)) {
        // Shown, previewed, logging in or working again without a page() call (e.g. takeover): full speed.
        this.throttled.delete(key);
        w.webContents.setBackgroundThrottling(false);
      }
    }
  }

  /** Number of live Muse/Vibes BrowserWindows currently allocated in RAM. */
  openWindowCount(): number {
    let n = 0;
    for (const w of this.windows.values()) {
      if (!w.isDestroyed()) n++;
    }
    return n;
  }

  /** Returns the account's live Muse WebContents when visible (for manual KeePass click-to-fill). */
  visibleWebContents(accountId: string): WebContents | null {
    const w = this.windows.get(slotKey(accountId, "muse"));
    if (!w || w.isDestroyed() || !w.isVisible()) return null;
    return w.webContents;
  }

  /** Manually hibernates all non-visible, non-busy Muse/Vibes pages immediately to free RAM (sessions stay intact). */
  hibernateIdleNow(): number {
    let closed = 0;
    for (const [key, w] of [...this.windows]) {
      if (w.isDestroyed()) continue;
      const { accountId, site } = slotOf(key);
      const inUse = (this.host.activeSite?.(accountId) ?? "muse") === site;
      const visible =
        w.isVisible() ||
        w.getChildWindows().some((c) => !c.isDestroyed() && c.isVisible()) ||
        (site === "muse" && this.extra.hasOpen(accountId));
      const busy = (this.host.busy?.(accountId) ?? false) && inUse;
      const loggingIn = this.loginWaiters.has(key);
      const previewing = this.previews.has(accountId) && inUse;
      if (visible || busy || loggingIn || previewing) continue;
      this.throttled.delete(key);
      this.dropWindow(key, w);
      closed++;
    }
    return closed;
  }

  adapter(accountId: string): MuseAdapter {
    let a = this.adapters.get(accountId);
    if (!a) {
      a = new MuseDriver({ page: () => this.page(accountId), exitIp: () => this.exitIp(accountId), beforeSend: signal => this.host.beforeSend?.(accountId, signal) ?? Promise.resolve(), log: (msg, data) => this.host.log?.("info", msg, { id: accountId, ...data }) });
      this.adapters.set(accountId, a);
    }
    return a;
  }

  workAdapter(accountId: string, jobId: string): MuseAdapter {
    return this.workPool.acquire(accountId, jobId);
  }

  releaseWork(accountId: string, jobId: string): void {
    this.workPool.release(accountId, jobId);
  }

  /** rev 6 — the account's Vibes page in the same profile (built on first use, never while Vibes is off). */
  vibesAdapter(accountId: string): VibesAdapter {
    let a = this.vibesAdapters.get(accountId);
    if (!a) {
      a = new VibesDriver({ page: () => this.page(accountId, "vibes"), log: (msg, data) => this.host.log?.("info", msg, data ?? {}) });
      this.vibesAdapters.set(accountId, a);
    }
    return a;
  }

  /** R39 — switching Vibes off closes the account's Vibes page; the network block in sessionFor() does the rest. */
  setVibesEnabled(accountId: string, on: boolean): void {
    if (on) return;
    const key = slotKey(accountId, "vibes");
    const w = this.windows.get(key);
    if (w && !w.isDestroyed()) this.dropWindow(key, w);
    this.vibesAdapters.delete(accountId);
  }

  /**
   * F2/F14 — shows one site's login page; resolves true once that site reports a logged-in session (R41), "restricted"
   * when Vibes shows its under-18 block (AC-VIB-15), false when closed or cancelled.
   */
  async openLogin(accountId: string, site: Site = "muse"): Promise<LoginResult> {
    const key = slotKey(accountId, site);
    this.resolveWaiter(key, false);
    const w = this.window(accountId, site);
    w.setTitle(`Đăng nhập ${SITE_NAME[site]} — ${this.host.alias(accountId)}`);
    // AC-HP-01: show the real window before a potentially 45-second navigation; a bad proxy must not look like no click happened.
    w.show();
    w.focus();
    const page = this.page(accountId, site);
    try {
      await page.load(site === "vibes" ? VIBES.home : MUSE.home, 45_000);
    } catch (e) {
      if (!/ERR_ABORTED/.test(String(e))) {
        const failure = classifyLoadError(e);
        this.host.log?.("warn", "account login page failed", { site, error: redact(failure.message) });
        await this.showLoadErrorPage(w, site, failure.message);
        return failure.cls === "PROXY_FAILED" ? "proxy_failed" : "load_failed";
      }
    }
    // Non-intrusive email prefill helper (never touches passwords or CAPTCHAs; user still verifies & submits).
    if (site === "muse") {
      const emailHint = this.host.loginEmailFor?.(accountId)?.trim() ?? "";
      if (emailHint) {
        try {
          this.host.copyText?.(emailHint);
        } catch {
          /* clipboard best-effort */
        }
        const prefillScript = `(() => {
          const email = ${JSON.stringify(emailHint)};
          const tryFill = () => {
            const el = document.querySelector('input[aria-label="Mobile number or email"], input[type="email"], input[name="email"]');
            if (!(el instanceof HTMLInputElement)) return false;
            if (el.value && el.value.trim()) return true;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(el, email); else el.value = email;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.focus();
            return true;
          };
          if (tryFill()) return true;
          let tries = 0;
          const iv = setInterval(() => { tries++; if (tryFill() || tries >= 12) clearInterval(iv); }, 400);
          return false;
        })()`;
        void page.eval(prefillScript, 4_000).catch(() => undefined);
      }
    }
    return new Promise<LoginResult>((resolve) => {
      let done = false;
      let busy = false;
      const finish = (ok: LoginResult) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (this.loginWaiters.get(key) === finish) this.loginWaiters.delete(key);
        if (this.loginPokes.get(key) === poke) this.loginPokes.delete(key);
        if (ok !== false && !w.isDestroyed()) {
          // R154: sign-in done — its popups close, tabs the user opened stay (they may still be managing something).
          if (site === "muse") this.extra.closeAll(accountId, true);
          for (const c of w.getChildWindows()) if (!c.isDestroyed()) c.close();
          w.hide();
        }
        resolve(ok);
      };
      this.loginWaiters.set(key, finish);
      const poke = () => void check();
      this.loginPokes.set(key, poke);
      const timer = setInterval(() => void check(), 2500);
      const check = async () => {
        if (done) return;
        if (w.isDestroyed()) return finish(false);
        if (busy) return;
        busy = true;
        try {
          if (site === "vibes") {
            // Read from the session (any page of the login may be on a Meta origin): same partition, proxy and cookies.
            const r = await this.sessionGet(accountId, `${VIBES.origin}${VIBES.authMe}`);
            if (classifyAuthMe(r, false).kind === "ready") finish(true);
            else if (await this.vibesAgeBlocked(accountId)) finish("restricted");
          } else {
            const st = await page.eval<number>(`fetch(${JSON.stringify(MUSE.sessionApi)}, { credentials: "include", redirect: "manual" }).then(async (r) => { if (r.status !== 200) return r.status; const j = await r.json().catch(() => ({})); return j.status === "assigned" ? 200 : 401; }).catch(() => 0)`);
            if (st === 200) finish(true);
          }
        } catch {
          /* page navigating / network */
        } finally {
          busy = false;
        }
      };
    });
  }

  /** AC-VIB-15 — the account's Vibes page shows Vibes' under-18 block (only read while it is on vibes.ai). */
  private async vibesAgeBlocked(accountId: string): Promise<boolean> {
    const w = this.windows.get(slotKey(accountId, "vibes"));
    if (!w || w.isDestroyed()) return false;
    try {
      if (new URL(w.webContents.getURL()).origin !== VIBES.origin) return false;
    } catch {
      return false;
    }
    const text = await this.page(accountId, "vibes")
      .eval<string>(`document.body ? document.body.innerText.slice(0, 4000) : ""`, 5000)
      .catch(() => "");
    return isVibesAgeBlock(typeof text === "string" ? text : "");
  }

  pokeLogin(accountId: string, site: Site): void {
    this.loginPokes.get(slotKey(accountId, site))?.();
  }

  /** Ends a waiting login window of one site (or both): its openLogin resolves false. */
  cancelLogin(accountId: string, site?: Site): void {
    for (const s of site ? [site] : (["muse", "vibes"] as Site[])) {
      const key = slotKey(accountId, s);
      this.resolveWaiter(key, false);
      if (s === "muse") this.extra.closeAll(accountId);
      const w = this.windows.get(key);
      if (w && !w.isDestroyed()) {
        for (const c of w.getChildWindows()) if (!c.isDestroyed()) c.close();
        w.hide();
      }
    }
  }

  showTakeover(accountId: string, site: Site = "muse"): void {
    const w = this.window(accountId, site);
    // Always start each takeover session with microphone OFF so user confirms explicitly every time.
    this.micGuard.revoke(w, { mute: false, lockWebrtc: false, reloadIfActive: false });
    w.webContents.setAudioMuted(false);
    w.webContents.setWebRTCIPHandlingPolicy(
      webrtcPolicyForWindow({
        hasDedicatedProxy: !!this.host.proxyFor(accountId),
        windowVisible: true,
      }),
    );
    w.setTitle(`Anh đang điều khiển ${SITE_NAME[site]} — ${this.host.alias(accountId)}`);
    w.show();
    w.focus();
    if (!w.webContents.getURL()) void this.page(accountId, site).load(site === "vibes" ? VIBES.home : MUSE.home, 45_000).catch(async (e) => {
      if (/ERR_ABORTED/.test(String(e))) return;
      const failure = classifyLoadError(e);
      this.host.log?.("warn", "account takeover page failed", { site, error: redact(failure.message) });
      await this.showLoadErrorPage(w, site, failure.message);
    });
  }

  private attachNavGuard(accountId: string, wc: WebContents): void {
    const check = (e: { preventDefault(): void }, url: string) => {
      if (isOpenableUrl(url)) return;
      if (this.allowedErrorUrls.get(wc) === url) {
        this.allowedErrorUrls.delete(wc);
        return;
      }
      e.preventDefault();
      const where = urlParts(url);
      this.host.log?.("warn", "account navigation refused", { id: accountId, scheme: where.scheme, host: where.host });
    };
    wc.on("will-navigate", check);
    wc.on("will-redirect", check);
  }

  private async showLoadErrorPage(w: BrowserWindow, site: Site, message: string): Promise<void> {
    if (w.isDestroyed()) return;
    const errUrl = accountLoadErrorPage(site, message);
    this.allowedErrorUrls.set(w.webContents, errUrl);
    await w.webContents.loadURL(errUrl).catch(() => undefined);
  }

  hideTakeover(accountId: string): void {
    this.extra.closeAll(accountId);
    for (const s of ["muse", "vibes"] as Site[]) {
      const w = this.windows.get(slotKey(accountId, s));
      if (w && !w.isDestroyed()) {
        this.micGuard.revoke(w, { mute: true, lockWebrtc: true, reloadIfActive: true });
        w.hide();
      }
    }
  }

  startPreview(accountId: string): void {
    this.stopPreview(accountId);
    const tick = async () => {
      const site = this.host.activeSite?.(accountId) ?? "muse";
      const w = this.windows.get(slotKey(accountId, site));
      if (!w || w.isDestroyed() || !w.webContents.getURL()) return this.host.onPreviewFrame(accountId, "");
      try {
        const img = await w.webContents.capturePage();
        const resized = img.getSize().width > 960 ? img.resize({ width: 960 }) : img;
        this.host.onPreviewFrame(accountId, "data:image/jpeg;base64," + resized.toJPEG(70).toString("base64"));
      } catch {
        /* ignore */
      }
    };
    void tick();
    this.previews.set(accountId, setInterval(() => void tick(), 1000)); // ≤ 2 frames/s
  }

  stopPreview(accountId: string): void {
    const t = this.previews.get(accountId);
    if (t) clearInterval(t);
    this.previews.delete(accountId);
  }

  /**
   * Build 2.0 R94/R96 — the account's hidden light page for the direct channel: same persistent partition (cookies,
   * proxy, proxy login), loaded only after the proxy is in force, on a same-origin static URL so no Muse page script
   * runs. It never shows, opens no popups and is rebuilt on next use after a crash.
   */
  async channelPage(accountId: string): Promise<ChannelPage> {
    let w = this.channelWindows.get(accountId);
    if (!w || w.isDestroyed()) {
      await this.proxyInForce(accountId);
      const win = new BrowserWindow({
        show: false,
        width: 480,
        height: 320,
        title: `New-muse — ${this.host.alias(accountId)} · kênh trực tiếp`,
        backgroundColor: "#F3F7F4",
        webPreferences: { session: this.sessionFor(accountId), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, images: false },
      });
      win.setMenu(null);
      win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.webContents.on("will-redirect", (e) => e.preventDefault());
      win.webContents.on("render-process-gone", (_e, d) => {
        this.host.log?.("warn", "channel page gone", { reason: d.reason, exitCode: d.exitCode });
        if (this.channelWindows.get(accountId) === win) this.channelWindows.delete(accountId);
        setImmediate(() => !win.isDestroyed() && win.destroy());
      });
      win.on("close", (e) => {
        if (this.quitting) return;
        e.preventDefault();
      });
      this.channelWindows.set(accountId, win);
      try {
        await win.webContents.loadURL(GW_PAGE_URL);
      } catch (e) {
        // A non-2xx static page still gives the origin; only a navigation that never committed is fatal here. A load
        // that failed on the network also "commits" (Chromium's error page under this address): the channel checks
        // the page's real origin before every connect and throws such a page away (ElectronHttpChannel.ensurePage).
        if (!win.webContents.getURL().startsWith("https://")) {
          this.channelWindows.delete(accountId);
          if (!win.isDestroyed()) win.destroy();
          throw new Error(`Không mở được trang kênh trực tiếp: ${String((e as Error).message ?? e).slice(0, 120)}`);
        }
      }
      w = win;
    }
    const win = w;
    const wc = win.webContents;
    const s = this.sessionFor(accountId);
    return {
      eval: <T,>(code: string, timeoutMs = 20_000): Promise<T> => {
        if (wc.isDestroyed()) return Promise.reject(new Error("page closed"));
        let t: NodeJS.Timeout | undefined;
        return Promise.race([
          wc.executeJavaScript(code, true) as Promise<T>,
          new Promise<T>((_, rej) => {
            t = setTimeout(() => rej(new Error("ERR_TIMED_OUT: channel script timeout")), timeoutMs);
          }),
        ]).finally(() => t && clearTimeout(t));
      },
      resolveProxy: (url: string) => s.resolveProxy(url),
      memoryBytes: () => {
        if (wc.isDestroyed()) return null;
        const pid = wc.getOSProcessId();
        const m = app.getAppMetrics().find((x) => x.pid === pid);
        return m ? m.memory.workingSetSize * 1024 : null;
      },
      destroy: () => {
        if (this.channelWindows.get(accountId) === win) this.channelWindows.delete(accountId);
        if (!win.isDestroyed()) {
          win.removeAllListeners("close");
          win.destroy();
        }
      },
    };
  }

  private destroyChannel(accountId: string): void {
    const w = this.channelWindows.get(accountId);
    this.channelWindows.delete(accountId);
    if (w && !w.isDestroyed()) {
      w.removeAllListeners("close");
      w.destroy();
    }
  }

  async destroy(accountId: string): Promise<void> {
    this.stopPreview(accountId);
    this.extra.forget(accountId);
    this.workPool.remove(accountId);
    this.destroyChannel(accountId);
    for (const s of ["muse", "vibes"] as Site[]) {
      const key = slotKey(accountId, s);
      this.resolveWaiter(key, false);
      const w = this.windows.get(key);
      if (w && !w.isDestroyed()) {
        w.removeAllListeners("close");
        w.destroy();
      }
      this.windows.delete(key);
      this.pages.delete(key);
      this.lastUse.delete(key);
    }
    this.adapters.delete(accountId);
    this.vibesAdapters.delete(accountId);
    this.proxyReady.delete(accountId);
    const s = session.fromPartition(`persist:acc-${accountId}`);
    await s.clearStorageData().catch(() => undefined);
    await s.clearCache().catch(() => undefined);
    this.sessionOwner.delete(s);
    // The session is logged out now. The folder goes here where the OS allows it; on Windows Chromium keeps it open
    // until exit, and the start-up sweep (profiles.ts) deletes it on the next launch.
    const dir = path.join(app.getPath("sessionData"), "Partitions", `acc-${accountId}`);
    setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => undefined), 1500);
  }

  /** GET through the account's own session (its proxy and cookies) — used only to notice a finished login. */
  private async sessionGet(accountId: string, url: string, timeoutMs = 15_000): Promise<{ status: number; body: unknown }> {
    const s = this.sessionFor(accountId);
    await this.proxyInForce(accountId);
    const proxy = this.host.proxyFor(accountId);
    const sysNet = !proxy && !!this.host.allowSystemNetwork?.(accountId);
    if (!proxy && !sysNet) return { status: 0, body: null };
    let creds: ProxyCreds = { username: null, password: null };
    if (proxy) {
      try {
        creds = this.host.creds(proxy.id);
      } catch {
        return { status: 0, body: null };
      }
    }
    return new Promise((resolve) => {
      const req = net.request({ url, session: s, useSessionCookies: true, redirect: "manual" });
      const t = setTimeout(() => {
        req.abort();
        resolve({ status: 0, body: null });
      }, timeoutMs);
      req.on("login", (authInfo, cb) => {
        if (authInfo.isProxy && creds.username && creds.password) cb(creds.username, creds.password);
        else cb();
      });
      req.on("redirect", () => {
        clearTimeout(t);
        req.abort();
        resolve({ status: 401, body: null });
      });
      req.on("response", (res) => {
        let body = "";
        res.on("data", (c) => (body += c.toString()));
        res.on("end", () => {
          clearTimeout(t);
          let parsed: unknown = null;
          try {
            parsed = body ? JSON.parse(body) : null;
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.on("error", () => {
        clearTimeout(t);
        resolve({ status: 0, body: null });
      });
      req.end();
    });
  }

  /** The exit IP as Muse sees it: same session, same proxy, same credentials as the account's own pages. */
  private async exitIp(accountId: string): Promise<{ ip: string; country: string | null }> {
    const s = this.sessionFor(accountId);
    await this.proxyInForce(accountId);
    const proxy = this.host.proxyFor(accountId);
    const sysNet = !proxy && !!this.host.allowSystemNetwork?.(accountId);
    if (!proxy && !sysNet) throw new Error("Tài khoản chưa có proxy");
    const creds: ProxyCreds = proxy ? this.host.creds(proxy.id) : { username: null, password: null };
    return new Promise((resolve, reject) => {
      const req = net.request({ url: MUSE.ipCheck, session: s, useSessionCookies: false });
      const t = setTimeout(() => {
        req.abort();
        reject(new Error("timeout"));
      }, 15_000);
      req.on("login", (authInfo, cb) => {
        if (authInfo.isProxy && creds.username && creds.password) cb(creds.username, creds.password);
        else cb();
      });
      req.on("response", (res) => {
        if (res.statusCode !== 200) {
          clearTimeout(t);
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let body = "";
        res.on("data", (c) => (body += c.toString()));
        res.on("end", () => {
          clearTimeout(t);
          try {
            const j = JSON.parse(body);
            resolve({ ip: j.ip, country: j.country ?? null });
          } catch (e) {
            reject(e);
          }
        });
      });
      req.on("error", (e) => {
        clearTimeout(t);
        reject(e);
      });
      req.end();
    });
  }

  /** Proxy health: exit IP, country, latency through an ephemeral session bound to that proxy only. */
  async testProxy(p: Proxy): Promise<ProxyTestResult> {
    const s = session.fromPartition(`proxytest-${p.id}-${Date.now()}`);
    this.sessionOwner.set(s, { kind: "test", id: p.id });
    await s.setProxy({ mode: "fixed_servers", proxyRules: proxyRules(p), proxyBypassRules: "<-loopback>" });
    const creds = this.host.creds(p.id);
    const t0 = Date.now();
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = net.request({ url: MUSE.ipCheck, session: s, useSessionCookies: false });
        const timer = setTimeout(() => {
          req.abort();
          reject(new Error("Quá 15 giây không phản hồi"));
        }, 15_000);
        req.on("login", (authInfo, cb) => {
          if (authInfo.isProxy && creds.username && creds.password) cb(creds.username, creds.password);
          else cb();
        });
        req.on("response", (res) => {
          if (res.statusCode === 407) {
            clearTimeout(timer);
            reject(new Error("Proxy từ chối tên/mật khẩu"));
            return;
          }
          let b = "";
          res.on("data", (c) => (b += c.toString()));
          res.on("end", () => {
            clearTimeout(timer);
            resolve(b);
          });
        });
        req.on("error", (e) => {
          clearTimeout(timer);
          reject(new Error(/PROXY|TUNNEL/.test(e.message) ? "Không kết nối được proxy" : e.message));
        });
        req.end();
      });
      const j = JSON.parse(body) as { ip?: string; country?: string };
      if (!j.ip) return { ok: false, error: "Không đọc được IP ra" };
      return { ok: true, ip: j.ip, country: j.country ?? null, latencyMs: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    } finally {
      this.sessionOwner.delete(s);
      void s.clearStorageData().catch(() => undefined);
    }
  }

  closeAll(): void {
    this.quitting = true;
    this.workPool.remove();
    clearInterval(this.idleTimer);
    for (const id of this.previews.keys()) this.stopPreview(id);
    for (const w of this.windows.values()) if (!w.isDestroyed()) w.destroy();
    for (const w of this.channelWindows.values()) if (!w.isDestroyed()) w.destroy();
  }
}
