import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shrinkImage } from "./imageFit";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, safeStorage, screen, session, type Session, shell, systemPreferences, Tray, type WebContents } from "electron";
import { registerAllLocales } from "@content/locales/all";
import { BRAND } from "../shared/brand";
import { EVENT_BATCH_MS, HEARTBEAT_MS } from "../shared/constants";
import { UI_MAX_RANGE } from "../shared/execution";
import type { EventBatchItem } from "../shared/ipc";
import { formatDateTime, formatNumber } from "../shared/format";
import { acceptLanguageFor, getLocale, isLocale, isUiLocale, normalizeUiLocale, resolveStartLocale, setLocale, t } from "../shared/i18n";
import { CHROME_UA } from "./adapter/muse/selectors";
import { registerSecret } from "../shared/redact";
import type { CapabilityKey, JobKind } from "../shared/types";
import type { AuthMeResponse } from "../shared/vibes";
import { AccountManager } from "./accounts";
import { ApiController } from "./api/controller";
import { sweepOrphanProfiles } from "./profiles";
import { FakeAdapter, type FakeConfig, type FakeStep } from "./adapter/fake";
import { defaultFakeReply, FakeHttpChannel, type FakeGwConfig, type FakeGwStep, type FakeReply } from "./adapter/fakeGateway";
import type { FakeFsFault } from "./adapter/fakeMuseFs";
import { ElectronHttpChannel, type HttpChannel } from "./adapter/muse/httpChannel";
import type { MuseAdapter, VibesAdapter } from "./adapter/types";
import { FakeVibesAdapter, type FakeVibesConfig, type FakeVibesStep } from "./adapter/vibes/fake";
import { Coordinator, type Notice } from "./coordinator";
import { CorruptStoreError, dailyBackup, latestGoodBackup, MigrationError, openDatabase, readSchemaVersion, restoreFromBackup, SCHEMA_VERSION, type SqliteModule } from "./db";
import { BlobStore } from "./employee/blobs";
import { MuseFiles } from "./employee/museFiles";
import { EmployeeService } from "./employee/service";
import { EmployeeStore } from "./employee/store";
import { GroupService } from "./employee/groups";
import { TaskService } from "./employee/tasks";
import { staffHooks, taskHost, type Staff } from "./employee/wire";
import { PortalService } from "./portal/service";
import { PortalStore } from "./portal/store";
import { BrowserBridge } from "./workflow/browserBridge";
import { WorkflowEngine } from "./workflow/engine";
import { WorkflowService } from "./workflow/service";
import { WorkflowStore } from "./workflow/store";
import { ExternalAccountService } from "./externalAccounts";
import { isOpenableUrl } from "../shared/extraPages";
import { allowPermissionCheck, decidePermissionRequest, isAudioOnlyMicPermission, webrtcPolicyForWindow } from "../shared/browserPermissions";
import { SessionMicGuard } from "./micPrompt";
import { VoiceService } from "./voiceService";
import { FirefoxBridgeService } from "./firefoxBridge";
import { AutoApproverService } from "./autoApprover";
import { KeePassService } from "./keepassService";
import { CookieSyncService, makeClipboardOverwriteNoise } from "./cookieSyncService";
import { BrowserExtensionService } from "./browserExtensionService";
import { WellnessService } from "./wellnessService";
import { WELLNESS_OVERLAY_ALLOWED_COMMANDS } from "../shared/wellness";
import { clampIdleHibernateMinutes, DEFAULT_TOOL_IDLE_MINUTES, shouldHibernateToolWindow } from "../shared/idleHibernation";
import { IpcDispatcher, type ShellOps } from "./ipcHandlers";
import { Logger } from "./logger";
import { MediaStore } from "./media";
import { isInside, makePaths, type AppPaths } from "./paths";
import { ProbeWindow } from "./probe";
import { prewarmFiles } from "./prewarm";
import { handleProtocols, localMediaUrl, registerSchemes } from "./protocols";
import { defaultSettings, Repo } from "./repo";
import { Services } from "./services";
import { Vault } from "./vault";
import { autostartEntry, LINUX_DESKTOP_FILE, linuxLaunchTarget, secretBackend, secretsEncrypted } from "../shared/platform";
import { toastId } from "./toastId";
import { buildToastXml, launchArgument, resolveNoticeRoute, routeFromActivation, routeFromArgv, runFromActivation, TOAST_ACTIVATOR_CLSID } from "./toast";
import { parseReducedMotion, parseTransparency } from "./winDisplay";
import { loadFixtures } from "./fixtures";
import { detectInstall, Updater } from "./updater";
import { GITHUB_RELEASES_API } from "../shared/updates";

registerAllLocales();

// Electron main process: the single writer of local data (AGENTS.md). Wires store, coordinator, Muse sessions and the UI.

const AUMID = "io.github.new-muse.app";
const TEST = process.env.NEW_MUSE_TEST === "1";
/** AC-HP E2E: keep every other fake, but run the exact production AccountManager login window. */
const TEST_REAL_LOGIN = TEST && process.env.NEW_MUSE_TEST_REAL_LOGIN === "1";
// Isolated Windows lab only: a debugging port carried by the environment, so a copy the installer reopens after an
// in-app update (no command-line flags) can still be inspected. Loopback only; ignored outside test mode.
const TEST_CDP = TEST ? /^\d{4,5}$/.exec(process.env.NEW_MUSE_TEST_CDP ?? "")?.[0] : undefined;
if (TEST_CDP) {
  app.commandLine.appendSwitch("remote-debugging-port", TEST_CDP);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
/** Id of this run of the app, carried by its toasts (a toast from an older run never opens a login window). */
const RUN_ID = randomUUID().replace(/-/g, "").slice(0, 12);
/** How often the employee service looks for a backup that is due or an account that needs replacing. */
const EMPLOYEE_TICK_MS = 5000;
/** Upper bound before the post-first-frame work runs anyway (a window started hidden never draws a frame). */
const AFTER_FIRST_FRAME_MS = 5000;
const DEV_URL = !app.isPackaged && process.env.NEW_MUSE_DEV_URL ? process.env.NEW_MUSE_DEV_URL : "";
const RENDERER_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : "app://bundle";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sqlite: SqliteModule = require("node:sqlite");

// ------------------------------------------------------------------ CLI helpers used by the installer
// "create" writes or overwrites ("replace" fails when the link is missing, e.g. a fresh install).
// The icon is embedded in New-muse.exe by the packager, so the exe itself is the icon source.
// The toast activator CLSID on the Start Menu link lets Windows route Action Center clicks back to the app.
// Target, working directory, AUMID and CLSID match what Electron's own toast setup expects, so it keeps this link
// instead of rewriting it at the first notification.
function writeShortcut(p: string): boolean {
  return shell.writeShortcutLink(p, "create", { target: process.execPath, cwd: path.dirname(process.execPath), appUserModelId: AUMID, toastActivatorClsid: TOAST_ACTIVATOR_CLSID, icon: process.execPath, iconIndex: 0, description: "New-muse — tạo ảnh và video qua Muse" });
}
function shortcutPaths(): string[] {
  return [path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "New-muse.lnk"), path.join(app.getPath("desktop"), "New-muse.lnk")];
}
if (process.argv.includes("--register-shortcuts") || process.argv.includes("--unregister-shortcuts")) {
  app.setPath("userData", path.join(app.getPath("appData"), BRAND.dataDir));
  app.whenReady().then(() => {
    const register = process.argv.includes("--register-shortcuts");
    const results: { path: string; ok: boolean; error?: string }[] = [];
    for (const p of shortcutPaths()) {
      try {
        if (register) {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          results.push({ path: p, ok: writeShortcut(p) });
        } else {
          fs.rmSync(p, { force: true });
          results.push({ path: p, ok: true });
        }
      } catch (e) {
        results.push({ path: p, ok: false, error: String(e) });
      }
    }
    // The installer reads this to report and to fall back to its own shortcut writer.
    try {
      fs.writeFileSync(path.join(os.tmpdir(), "new-muse-shortcuts.json"), JSON.stringify({ register, results }));
    } catch {
      /* best effort */
    }
    app.exit(results.every((r) => r.ok) ? 0 : 3);
  });
} else {
  main();
}

function main(): void {
  registerSchemes();
  if (TEST && process.env.NEW_MUSE_DATA) {
    const root = process.env.NEW_MUSE_DATA;
    app.setPath("appData", path.join(root, "appdata"));
    app.setPath("userData", path.join(root, "roaming"));
    app.setPath("sessionData", path.join(root, "local", "profiles"));
  } else {
    app.setPath("userData", path.join(app.getPath("appData"), BRAND.dataDir));
    const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, BRAND.dataDir) : path.join(app.getPath("userData"), "local");
    app.setPath("sessionData", path.join(local, "profiles"));
  }
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  // `New-muse.exe --quit` asks a running copy to quit (handled in second-instance); with none running, do nothing.
  if (process.argv.includes("--quit")) {
    app.exit(0);
    return;
  }
  if (process.platform === "win32") app.setAppUserModelId(AUMID);
  if (process.platform === "win32") app.setToastActivatorCLSID(TOAST_ACTIVATOR_CLSID);
  // Linux: the window belongs to the app-menu entry the install script writes (its icon in the dock, one group).
  if (process.platform === "linux") app.setDesktopName(LINUX_DESKTOP_FILE);
  // Keep macOS standard app/edit/window menus so Cmd+C/V/Q/W work normally inside inputs and dialogs.
  Menu.setApplicationMenu(
    process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null,
  );
  app.on("window-all-closed", () => {
    /* keep running in tray; quit is explicit */
  });
  app.whenReady().then(boot).catch((e) => {
    startupErrorBox(t("New-muse không khởi động được"), t(String(e?.message ?? e)));
    app.exit(1);
  });
}

/** Start-up failure dialog wholly in the UI language (R120): `dialog.showErrorBox` carries a fixed English “Error” caption on Windows. */
function startupErrorBox(title: string, body: string): void {
  dialog.showMessageBoxSync({ type: "error", title: BRAND.name, message: title, detail: body, buttons: [t("Đóng")], defaultId: 0, noLink: true });
}

async function boot(): Promise<void> {
  const roaming = app.getPath("userData");
  const local = TEST && process.env.NEW_MUSE_DATA ? path.join(process.env.NEW_MUSE_DATA, "local") : path.dirname(app.getPath("sessionData"));
  const pictures = TEST && process.env.NEW_MUSE_DATA ? path.join(process.env.NEW_MUSE_DATA, "pictures") : app.getPath("pictures");
  const paths: AppPaths = makePaths(roaming, local, pictures);
  // Linux and macOS: the data folder is for this user alone (a new folder would otherwise be readable by every
  // account of the machine: the store, logs, and the vault where no key store encrypts it). Windows profile folders
  // are private already.
  if (process.platform !== "win32") {
    for (const d of [paths.roaming, paths.local]) {
      try {
        fs.mkdirSync(d, { recursive: true, mode: 0o700 });
        fs.chmodSync(d, 0o700);
      } catch {
        /* reported when the store cannot be opened */
      }
    }
  }
  // R120: the UI language is a setting in the store, mirrored in a tiny file so dialogs shown before the store opens
  // (corrupt store, failed migration) already use it.
  const localeFile = path.join(roaming, "ui-locale");
  let bootFileLocale: string | null = null;
  try {
    const saved = fs.readFileSync(localeFile, "utf8").trim();
    if (isUiLocale(saved)) {
      bootFileLocale = saved;
      setLocale(saved);
    } else if (saved) {
      setLocale("zh");
    }
  } catch {
    /* first run: default Simplified Chinese in desktop UI */
    setLocale("zh");
  }
  const logger = new Logger(paths.logs);
  const launchRoute = routeFromArgv(process.argv);
  const comLaunch = process.argv.includes("-Embedding");
  // Electron registers the toast COM activator only when its notification presenter is first created, which
  // normally waits for the first notification. Create it now so a click that cold-started the app (Windows
  // passes -Embedding) is delivered and replayed to handleActivation below (AC-APP-06).
  const activator = process.platform === "win32" ? typeof Notification.handleActivation === "function" && Notification.isSupported() : undefined;
  logger.log("info", "app", "start", { version: app.getVersion(), electron: process.versions.electron, os: process.getSystemVersion(), test: TEST, activator, ...(comLaunch ? { comLaunch } : {}), ...(launchRoute ? { launchRoute } : {}) });
  // Start-up phases (ms since process start), logged with the first frame so a slow start shows where time went.
  const marks: Record<string, number> = {};
  const mark = (k: string) => void (marks[k] = Math.round(process.uptime() * 1000));
  mark("start");
  // Keep installed shortcuts pointing at this version with our AppUserModelID (toasts need the Start Menu one).
  // Rewrite only a stale link: Electron adds its toast activator to the Start Menu link at the first
  // notification, and rewriting on every start would drop it. The installer writes them too, so this is a
  // repair that runs after the first frame.
  const refreshShortcuts = () => {
    if (!app.isPackaged || process.platform !== "win32" || TEST) return;
    const [startMenu, desktop] = shortcutPaths();
    const stale = (p: string) => {
      try {
        const l = shell.readShortcutLink(p);
        return path.resolve(l.target).toLowerCase() !== path.resolve(process.execPath).toLowerCase() || l.appUserModelId !== AUMID;
      } catch {
        return true;
      }
    };
    try {
      fs.mkdirSync(path.dirname(startMenu), { recursive: true });
      if (stale(startMenu)) writeShortcut(startMenu);
      if (fs.existsSync(desktop) && stale(desktop)) writeShortcut(desktop);
    } catch (e) {
      logger.log("warn", "app", "shortcut refresh failed", { error: String(e) });
    }
  };

  // ---------- window first: its renderer loads in parallel with the store/vault/core set-up below.
  // Commands wait for `core` (dispatcher ready once the queue is restored and the API started); the window is shown
  // only then, so nothing is visible or clickable before the data is.
  let resolveCore!: (d: IpcDispatcher) => void;
  const core = new Promise<IpcDispatcher>((r) => (resolveCore = r));
  let coreReady = false;
  let mainWindow: BrowserWindow | null = null;
  const mainMicGuard = new SessionMicGuard();
  // Lock down defaultSession used by the main desktop UI: only clipboard-write/speaker-selection and
  // explicitly-confirmed audio-only microphone recording from our own RENDERER_ORIGIN are permitted.
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const isMain = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && wc === mainWindow.webContents;
    const mediaDetails = details as { requestingUrl?: string; securityOrigin?: string; mediaTypes?: string[] };
    const reqUrl = mediaDetails.requestingUrl || mediaDetails.securityOrigin || wc.getURL();
    if (!isMain || !reqUrl.startsWith(RENDERER_ORIGIN)) return cb(false);
    if (perm === "clipboard-sanitized-write" || perm === "speaker-selection") return cb(true);
    if (isAudioOnlyMicPermission({ permission: perm, mediaTypes: mediaDetails.mediaTypes })) {
      if (mainMicGuard.isGranted(wc)) return cb(true);
      void mainMicGuard.confirm(mainWindow!, BRAND.name, RENDERER_ORIGIN).then(
        (ok) => cb(ok),
        () => cb(false),
      );
      return;
    }
    cb(false);
  });
  session.defaultSession.setPermissionCheckHandler((wc, perm, requestingOrigin, details) => {
    const isMain = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && wc === mainWindow.webContents;
    const reqUrl = requestingOrigin || details.securityOrigin || details.requestingUrl || wc?.getURL() || "";
    if (!isMain || !reqUrl.startsWith(RENDERER_ORIGIN)) return false;
    if (perm === "clipboard-sanitized-write" || perm === "speaker-selection") return true;
    return isAudioOnlyMicPermission({ permission: perm, mediaType: details.mediaType });
  });
  session.defaultSession.setDevicePermissionHandler?.(() => false);
  const icon = process.platform === "win32" ? resourcePath("icon.ico") : resourcePath("icon.png");
  const iconPng = resourcePath("icon.png");
  const applyWindowIcon = (win: BrowserWindow | null | undefined) => {
    if (!win || win.isDestroyed() || process.platform !== "win32") return;
    try {
      const img = nativeImage.createFromPath(icon);
      if (!img.isEmpty()) win.setIcon(img);
    } catch {
      /* keep constructor icon */
    }
  };
  let activeThemeMode: "system" | "light" | "dark" = "system";
  const isEffectiveDark = (mode: "system" | "light" | "dark" = activeThemeMode) =>
    mode === "dark" || (mode === "system" && nativeTheme.shouldUseDarkColors);
  const applyMainThemeChrome = (mode?: unknown) => {
    if (mode === "light" || mode === "dark" || mode === "system") {
      activeThemeMode = mode;
      try {
        nativeTheme.themeSource = mode;
      } catch {
        /* ignore */
      }
    }
    const dark = isEffectiveDark();
    const bg = dark ? "#101518" : "#F3F7F4";
    const sym = dark ? "#EFECE6" : "#1C1A17";
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setBackgroundColor(bg);
        if (process.platform !== "darwin") {
          mainWindow.setTitleBarOverlay({ color: bg, symbolColor: sym, height: 44 });
        }
      } catch {
        /* ignore */
      }
    }
  };
  nativeTheme.on("updated", () => {
    if (activeThemeMode === "system") applyMainThemeChrome("system");
  });
  handleProtocols(path.join(__dirname, "..", "renderer"), {
    asset: async (id) => (await core, services.assetFile(id)),
    thumb: async (id) => (await core, services.thumbFor(id)),
    ref: (id) => (coreReady ? (repo.getRef(id)?.path ?? null) : null),
    allowLocal: (file) => {
      if (!coreReady) return false;
      const roots = [coord.settings().libraryDir, paths.refs, paths.thumbs, media.stagingRoot()];
      if (isInside(file, roots)) return true;
      return !!repo.db.prepare("SELECT 1 FROM assets WHERE path=?").get(file);
    },
  });
  let wellnessService: WellnessService | null = null;
  ipcMain.handle("muse:cmd", async (event, command: unknown, input: unknown) => {
    // Only our own window (or strictly limited wellness overlay actions) and origin may call (AC-SEC-02).
    const frameUrl = event.senderFrame?.url ?? "";
    if (!frameUrl.startsWith(RENDERER_ORIGIN)) return { ok: false, error: "Không được phép", code: "forbidden" };
    if (typeof command !== "string") return { ok: false, error: "Lệnh không hợp lệ", code: "unknown_command" };
    const isMainSender = !!mainWindow && event.sender === mainWindow.webContents;
    const isOverlaySender = !isMainSender && !!wellnessService?.isOverlayWebContents(event.sender);
    if (!isMainSender && !(isOverlaySender && WELLNESS_OVERLAY_ALLOWED_COMMANDS.has(command))) {
      return { ok: false, error: "Không được phép", code: "forbidden" };
    }
    return (await core).dispatch(command, input);
  });
  mainWindow = createWindow();
  mark("window");

  // ---------- local store
  let repo: Repo;
  const openStore = () => {
    try {
      return openDatabase(sqlite, paths.db, paths.backups);
    } catch (e) {
      if (!(e instanceof CorruptStoreError)) throw e;
      // Screens S00 error state: corrupt store → offer the newest good automatic backup; library files are untouched.
      logger.log("error", "db", "store corrupt", { error: e.message });
      const b = latestGoodBackup(sqlite, paths.backups);
      if (!b) throw new MigrationError(`${t(e.message)}\n\n${t("Không tìm thấy bản sao lưu nào dùng được.")}`, null);
      const when = formatDateTime(b.mtimeMs);
      const pick = dialog.showMessageBoxSync({
        type: "warning",
        title: t("New-muse — khôi phục dữ liệu"),
        message: t("Dữ liệu cục bộ bị hỏng nên app chưa mở được."),
        detail: t("Em có thể khôi phục từ bản sao lưu tự động lúc {when}. Hàng chờ, tài khoản và cài đặt thay đổi sau thời điểm đó sẽ không còn; ảnh/video trong thư viện không bị ảnh hưởng. Tệp hỏng được giữ lại bên cạnh để chẩn đoán.", { when }),
        buttons: [t("Khôi phục bản sao lưu"), t("Thoát")],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (pick !== 0) throw new MigrationError(`${t(e.message)}\n\n${t("Anh đã chọn chưa khôi phục.")}`, null);
      const kept = restoreFromBackup(paths.db, b.path);
      logger.log("warn", "db", "restored from backup", { backup: path.basename(b.path), kept: path.basename(kept) });
      return openDatabase(sqlite, paths.db, paths.backups);
    }
  };
  // Cold start: pull the store into the OS cache asynchronously first, so this thread keeps answering the renderer's
  // bundle requests while the disk works; the synchronous open below then reads from cache (capped in size and time).
  const warmed = await prewarmFiles([paths.db, `${paths.db}-wal`], { maxBytes: 64 * 1024 * 1024, maxMs: 1500 });
  mark("prewarm");
  if (warmed.timedOut) logger.log("info", "db", "prewarm stopped at time cap", { bytes: warmed.bytes });
  try {
    const opened = openStore();
    repo = new Repo(opened.db);
    if (opened.migratedFrom !== null) logger.log("info", "db", "migrated", { from: opened.migratedFrom, backup: opened.backupPath });
  } catch (e) {
    const msg = e instanceof MigrationError ? `${t(e.message)}${e.restoredFrom ? `\n\n${t("Dữ liệu cũ đã được khôi phục nguyên vẹn.")}` : ""}` : t(String((e as Error).message ?? e));
    logger.log("error", "db", "open failed", { error: msg });
    startupErrorBox(t("Không mở được dữ liệu New-muse"), `${msg}\n\n${t("Thư mục dữ liệu: {dir}", { dir: paths.roaming })}`);
    app.exit(1);
    return;
  }
  mark("store");
  // Linux: which key store Chromium picked for this session (GNOME Keyring, KWallet) — or "basic_text" when there is
  // none, which encrypts nothing worth the name (shared/platform.ts), so the vault then says "not encrypted".
  const linuxBackend = process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : null;
  const vault = new Vault(
    paths.vault,
    {
      available: () => secretsEncrypted(process.platform, safeStorage.isEncryptionAvailable(), linuxBackend),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
    secretBackend(process.platform, linuxBackend),
  );
  let reprotected = 0;
  try {
    reprotected = vault.protectPlain();
  } catch (e) {
    logger.log("warn", "vault", "saved secrets not encrypted", { error: String((e as Error).message ?? e) });
  }
  for (const v of vault.values()) {
    try {
      const j = JSON.parse(v) as { u?: string; p?: string };
      registerSecret(j.u);
      registerSecret(j.p);
    } catch {
      registerSecret(v);
    }
  }
  mark("vault");
  {
    const st = vault.status();
    if (st.level === "plain" || st.unreadable) logger.log("warn", "vault", "secret store", { ...st });
    if (reprotected) logger.log("info", "vault", "saved secrets encrypted", { count: reprotected, backend: st.backend });
  }

  // ---------- event stream to the renderer (coalesced, ≤ 1 batch / 100 ms)
  const pending = new Map<string, { type: string; payload: unknown }>();
  let flushTimer: NodeJS.Timeout | null = null;
  let noticeSeq = 0;
  const flush = () => {
    flushTimer = null;
    if (!mainWindow || mainWindow.isDestroyed() || !pending.size) return;
    const rev = repo.currentRev();
    const batch: EventBatchItem[] = [...pending.values()].map((e) => ({ ...e, rev }));
    pending.clear();
    mainWindow.webContents.send("muse:events", batch);
  };
  // Job changes also feed the agent API's long-poll waits (same events the UI gets).
  const jobBus = new EventEmitter();
  jobBus.setMaxListeners(0);
  const emit = (type: string, payload: unknown) => {
    if (type === "job" && payload) jobBus.emit("job", payload);
    if (type === "settings" && payload) {
      applyLocale((payload as { language?: unknown }).language);
      applyMainThemeChrome((payload as { themeMode?: unknown }).themeMode);
    }
    const p = payload as { id?: string; accountId?: string } | null;
    const key = type === "notice" ? `notice:${++noticeSeq}` : `${type}:${p?.id ?? p?.accountId ?? ""}`;
    pending.delete(key);
    pending.set(key, { type, payload });
    if (type === "counts") updateTray();
    if (!flushTimer) flushTimer = setTimeout(flush, EVENT_BATCH_MS);
  };

  // ---------- media
  const probe = new ProbeWindow("app://bundle/probe.html");
  let coordRef: Coordinator | null = null;
  /** Build 4.0 — the employee and task services, made after the coordinator that asks about them. */
  let staff: Staff | null = null;
  const media = new MediaStore({ libraryDir: () => coordRef?.settings().libraryDir ?? paths.defaultLibrary, thumbsDir: paths.thumbs, refsDir: paths.refs, probe: probe.probe });

  // ---------- accounts / adapters
  const browserExtensions = new BrowserExtensionService(paths.roaming, {
    icon,
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const accounts = new AccountManager({
    proxyFor: (id) => {
      const a = repo.getAccount(id);
      return a?.proxyId ? repo.getProxy(a.proxyId) : null;
    },
    allowSystemNetwork: (id) => coordRef?.usesSystemNetwork(id) ?? false,
    creds: (pid) => coordRef!.proxyCreds(pid),
    getProxy: (pid) => repo.getProxy(pid),
    alias: (id) => repo.getAccount(id)?.alias ?? "",
    onPreviewFrame: (accountId, dataUrl) => emit("preview", { accountId, dataUrl }),
    busy: (id) => repo.getAccount(id)?.state === "busy",
    beforeSend: (id, signal) => coordRef?.exec.paced(id, signal) ?? Promise.resolve(),
    vibesEnabled: () => false,
    activeSite: (id) => coordRef?.activeSite(id) ?? null,
    loginEmailFor: (id) => repo.getLoginEmailHint(id),
    copyText: (text) => clipboard.writeText(text),
    onSessionReady: (id, ses, win) => {
      void browserExtensions.syncSession(ses, { kind: "muse", slotId: id }, win ?? null);
    },
    log: (level, msg, data) => logger.log(level, "account", msg, data),
    icon,
  });
  const fakeCfgs = new Map<string, FakeConfig>();
  const fakeAdapters = new Map<string, FakeAdapter>();
  const fixtures = TEST ? loadFixtures(process.env.NEW_MUSE_FIXTURES) : null;
  const adapterFor = (id: string): MuseAdapter => {
    if (!TEST) return accounts.adapter(id);
    if (!fakeAdapters.has(id)) {
      const cfg: FakeConfig = {
        submitDelayMs: 900,
        generateDelayMs: Number(process.env.NEW_MUSE_FAKE_GEN_MS ?? 3000),
        script: [],
        history: new Map(),
        media: fixtures?.pick,
        mediaForPrompt: (prompt, kind) => {
          const hit = fixtures?.forPrompt(prompt);
          return hit && hit.kind === kind ? hit.bytes : null;
        },
        // Docs lab only (NEW_MUSE_FAKE_EXTEND=1): the fake behaves like real Muse — every video carries a
        // conversation source, so the Kéo dài screens can be photographed without touching a live account.
        museExtend: process.env.NEW_MUSE_FAKE_EXTEND ? { baseMs: 10_000, growMs: 10_000 } : undefined,
      };
      fakeCfgs.set(id, cfg);
      fakeAdapters.set(id, new FakeAdapter(id, cfg));
    }
    return fakeAdapters.get(id)!;
  };
  // rev 6 — Vibes page of the account; test mode uses the scripted fake (rules B38). The fake's "server side"
  // (batches it accepted) is kept in a file so a crash-and-restart E2E can reconcile like the real Vibes would.
  class FileBackedMap<V> extends Map<string, V> {
    constructor(private readonly file: string) {
      super();
      try {
        for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, V>)) super.set(k, v);
      } catch {
        /* first start */
      }
    }
    override set(k: string, v: V): this {
      super.set(k, v);
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this)));
      return this;
    }
  }
  const fakeVibesCfgs = new Map<string, FakeVibesConfig>();
  const fakeVibes = new Map<string, FakeVibesAdapter>();
  const vibesFor = (id: string): VibesAdapter => {
    if (!TEST) return accounts.vibesAdapter(id);
    if (!fakeVibes.has(id)) {
      // The signed-in Vibes user survives restarts like a real profile does (last steady answer set by `__test.vibes`).
      let savedMe: AuthMeResponse | null = null;
      try {
        savedMe = JSON.parse(fs.readFileSync(path.join(paths.roaming, `test-vibes-${id}.me.json`), "utf8")) as AuthMeResponse;
      } catch {
        /* default user */
      }
      const cfg: FakeVibesConfig = {
        me: [savedMe ?? { status: 200, body: { user: { id: `test-${id.slice(0, 6)}`, username: "vibes.thu" } } }],
        submitDelayMs: 600,
        generateDelayMs: Number(process.env.NEW_MUSE_FAKE_GEN_MS ?? 3000),
        script: [],
        media: fixtures?.byDuration,
        batches: new FileBackedMap(path.join(paths.roaming, `test-vibes-${id}.json`)),
      };
      fakeVibesCfgs.set(id, cfg);
      fakeVibes.set(id, new FakeVibesAdapter(id, cfg));
    }
    return fakeVibes.get(id)!;
  };

  // Build 2.0 R94 — one direct channel per account. Real: the client runs in the account's hidden light page (proxy,
  // cookies and tokens stay in Chromium). Test mode: the in-memory fake Muse gateway (scripted by `__test.gw`).
  const channels = new Map<string, HttpChannel>();
  const fakeGwCfgs = new Map<string, FakeGwConfig>();
  // Test mode: the fake gateway returns the same decodable fixture media as the fake UI adapter (the probe decodes it).
  const fixtureReply = (prompt: string, _items: unknown, turn: number): FakeReply => {
    const r = defaultFakeReply(prompt, _items, turn);
    const f = r.files?.[0];
    if (!fixtures || !f) return r;
    // An extend step gets a real fixture MP4 of the cumulative length (lab/E2E: the library shows real durations).
    if (prompt.startsWith("Extend the exact video")) return { ...r, files: [{ name: f.name, mime: "video/mp4", bytes: fixtures.byDuration((turn + 1) * 10_000, turn) }] };
    const kind = f.mime.startsWith("video/") ? "video" : "image";
    // A documentation lab pins each real Muse output to its own prompt (fixtures prompts.json).
    const exact = fixtures.forPrompt(prompt);
    const bytes = exact && exact.kind === kind ? exact.bytes : fixtures.pick(kind, prompt.length * 31 + turn);
    if (!bytes.length) return r;
    const mime = kind === "video" ? "video/mp4" : bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xff ? "image/jpeg" : "image/webp";
    return { ...r, files: [{ name: kind === "video" ? "video.mp4" : mime === "image/png" ? "image.png" : mime === "image/jpeg" ? "image.jpg" : "image.webp", mime, bytes }] };
  };
  const newFakeGwCfg = (): FakeGwConfig => ({ completeMs: Number(process.env.NEW_MUSE_FAKE_GEN_MS ?? 3000), ackDelayMs: 300, reply: fixtureReply });
  let gwScript: string | null = null;
  const channelFor = (id: string): HttpChannel => {
    let ch = channels.get(id);
    if (ch) return ch;
    if (TEST) {
      const cfg: FakeGwConfig = fakeGwCfgs.get(id) ?? newFakeGwCfg();
      fakeGwCfgs.set(id, cfg);
      ch = new FakeHttpChannel(id, cfg);
    } else {
      ch = new ElectronHttpChannel({
        openPage: () => accounts.channelPage(id),
        script: () => (gwScript ??= fs.readFileSync(path.join(__dirname, "gateway-page.js"), "utf8")),
        allowDirect: () => coordRef?.usesSystemNetwork(id) ?? false,
      });
    }
    channels.set(id, ch);
    return ch;
  };

  const settingsDefaults = defaultSettings(paths.defaultLibrary);
  const coord = new Coordinator({
    repo,
    secretStore: () => vault.status(),
    media,
    adapterFor,
    shrinkImage,
    workAdapterFor: (id, jobId) => TEST ? adapterFor(id) : accounts.workAdapter(id, jobId),
    releaseUiWork: (id, jobId) => { if (!TEST) accounts.releaseWork(id, jobId); },
    // Vibes provider removed; legacy persisted records remain readable.
    ui: TEST && !TEST_REAL_LOGIN
      ? {
          // Test mode: the “user” finishes each login step after a fixed time (E2E slows it down to see the stepper).
          openLogin: () => new Promise((r) => setTimeout(() => r(true), Number(process.env.NEW_MUSE_FAKE_LOGIN_MS ?? 800))),
          cancelLogin: () => undefined,
          setVibesEnabled: () => undefined,
          showTakeover: () => undefined,
          hideTakeover: () => undefined,
          applyProxy: () => undefined,
          destroy: async () => undefined,
        }
      : accounts,
    vault,
    testProxy: async (pid) => {
      if (TEST) {
        // Deterministic fake: each proxy answers after its own delay; documentation range 192.0.2.x always fails.
        const fp = repo.getProxy(pid);
        const last = Number(fp?.host.split(".").pop() ?? 0) || 0;
        await new Promise((r) => setTimeout(r, 120 + ((last * 97) % 600)));
        if (fp?.host.startsWith("192.0.2.")) return { ok: false, error: "Không kết nối được tới proxy" };
        return { ok: true, ip: "203.0.113.24", country: "US", latencyMs: 180 + Math.round(Math.random() * 90) };
      }
      const p = repo.getProxy(pid);
      if (!p) return { ok: false, error: "Không còn proxy này" };
      return accounts.testProxy(p);
    },
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
    diskFree,
    defaults: settingsDefaults,
    version: app.getVersion(),
    channelFor,
    dropChannel: (id) => {
      channels.get(id)?.close({ unloadPage: true });
      channels.delete(id);
    },
    // R98/R99 — distinct per-job pages; configured account/app caps and physical RAM gate still apply.
    uiPagesPerAccount: UI_MAX_RANGE.max,
    freeMemBytes: () => os.freemem(),
    // Build 4.0 — employees and their tasks: which accounts they keep out of automatic work, and what they are told.
    ...staffHooks(() => staff),
  });
  coordRef = coord;

  // ---------- Build 4.0 — employees: a profile kept on this machine, backed up from and loaded onto a Muse account.
  // File calls go over the account's direct channel, opened the way a job opens it (reconnect ladder included).
  const employeeStore = new EmployeeStore(repo);
  const employees = new EmployeeService(employeeStore, new BlobStore(paths.employees), {
    now: () => Date.now(),
    accounts: () => coord.accounts(),
    account: (id) => coord.account(id),
    files: (id, o) => new MuseFiles(channelFor(id), { connect: async (signal) => void (await coord.exec.ensureConnected(id, signal)), wake: o?.wake }),
    channelOpen: (id) => channels.get(id)?.isOpen() ?? false,
    useChannel: (id) => coord.exec.hold(id),
    hold: (id) => coord.holdForEmployee(id),
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const autoApprover = new AutoApproverService(repo, {
    now: () => Date.now(),
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const firefoxBridge = new FirefoxBridgeService(repo, vault, {
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const burnClipboard = () => {
    try {
      clipboard.writeText(makeClipboardOverwriteNoise());
      clipboard.clear();
    } catch {
      /* clipboard may be unavailable in headless mode */
    }
  };
  const keepassService = new KeePassService({
    now: () => Date.now(),
    copyText: (text) => clipboard.writeText(text),
    burnClipboard,
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const cookieSyncService = new CookieSyncService({
    burnClipboard,
    readClipboard: () => clipboard.readText(),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  // The work given to employees: each turn is a “Hỏi đáp” job that only the employee's own account may run.
  const tasks = new TaskService(
    employeeStore,
    employees,
    taskHost(coord, repo, {
      now: () => Date.now(),
      emit,
      notify: (n) => notify(n),
      log: (l, s, m, d) => logger.log(l, s, m, d),
      evaluateAutoApprove: (ctx) => autoApprover.evaluateEmployeeTurn(ctx),
    }),
  );
  const groups = new GroupService(employeeStore, employees, tasks, { now: () => Date.now(), emit, notify: (n) => notify(n), log: (l, s, m, d) => logger.log(l, s, m, d) });
  staff = { employees, tasks, groups };
  const portal = new PortalService(new PortalStore(repo), employeeStore, groups, vault, {
    now: () => Date.now(),
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
  });
  const workflowStore = new WorkflowStore(repo);
  const workflow = new WorkflowService(
    workflowStore,
    employeeStore,
    employees,
    groups,
    {
      now: () => Date.now(),
      emit,
      log: (l, s, m, d) => logger.log(l, s, m, d),
    },
    vault,
  );
  const toolWindows = new Map<string, BrowserWindow>();
  const toolWindowLabels = new Map<string, string>();
  const toolWindowLastUse = new Map<string, number>();
  let toolIdleMinutes = clampIdleHibernateMinutes(repo.getMeta("idle_hibernate_minutes") ?? DEFAULT_TOOL_IDLE_MINUTES);
  let totalHibernatedCount = 0;
  const hibernateToolWindows = (forceManual = false): number => {
    const now = Date.now();
    let closed = 0;
    for (const [slot, tw] of [...toolWindows.entries()]) {
      if (tw.isDestroyed()) {
        toolWindows.delete(slot);
        toolWindowLastUse.delete(slot);
        continue;
      }
      const act = {
        visible: tw.isVisible(),
        focused: tw.isFocused(),
        lastUse: toolWindowLastUse.get(slot) ?? 0,
      };
      if (shouldHibernateToolWindow(act, now, toolIdleMinutes, forceManual)) {
        toolMicGuard.revoke(tw, { mute: true, lockWebrtc: true, reloadIfActive: false });
        tw.destroy();
        toolWindows.delete(slot);
        toolWindowLastUse.delete(slot);
        closed++;
        totalHibernatedCount++;
      }
    }
    if (closed > 0) logger.log("info", "browser", "hibernated idle tool windows", { closed, forceManual });
    return closed;
  };
  const toolIdleTimer = setInterval(() => {
    if (!quitting) hibernateToolWindows(false);
  }, 60_000);
  toolIdleTimer.unref?.();
  const toolSessionProxies = new Map<Session, string>();
  const toolPermissionWired = new WeakSet<Session>();
  const toolMicGuard = new SessionMicGuard();
  const toolProxyRules = (p: { scheme: string; host: string; port: number }): string =>
    p.scheme === "socks5" ? `socks5://${p.host}:${p.port}` : p.scheme === "https" ? `https://${p.host}:${p.port}` : `${p.host}:${p.port}`;
  app.on("login", (event, wc, _details, authInfo, callback) => {
    if (!authInfo.isProxy || !wc) return;
    const pid = toolSessionProxies.get(wc.session);
    if (!pid) return;
    try {
      const creds = coord.proxyCreds(pid);
      if (creds.username && creds.password) {
        event.preventDefault();
        callback(creds.username, creds.password);
      }
    } catch {
      /* vault locked or missing creds */
    }
  });
  const safeToolSlot = (slotId: string) => slotId.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48) || "default";
  const openPersistentToolWindow = async (
    slotId: string,
    url: string,
    title: string,
    opts?: { forceNavigate?: boolean; proxyId?: string | null },
  ): Promise<void> => {
    const safeSlot = safeToolSlot(slotId);
    const part = session.fromPartition(`persist:tool-${safeSlot}`);
    part.setUserAgent(CHROME_UA(process.versions.chrome), acceptLanguageFor(getLocale()));
    toolWindowLabels.set(safeSlot, title);
    if (!toolPermissionWired.has(part)) {
      toolPermissionWired.add(part);
      const visibleToolWin = (wc: WebContents | null): BrowserWindow | null => {
        if (!wc || wc.isDestroyed()) return null;
        const curWin = toolWindows.get(safeSlot);
        if (!curWin || curWin.isDestroyed() || !curWin.isVisible() || curWin.webContents !== wc) return null;
        return curWin;
      };
      part.setPermissionRequestHandler((wc, perm, cb, details) => {
        const curWin = visibleToolWin(wc);
        const mediaDetails = details as { requestingUrl?: string; securityOrigin?: string; mediaTypes?: string[] };
        const origin = mediaDetails.requestingUrl || mediaDetails.securityOrigin || wc.getURL();
        const decision = decidePermissionRequest({
          scope: "tool_browser",
          permission: perm,
          requestingOrigin: origin,
          windowVisible: !!curWin,
          mediaTypes: mediaDetails.mediaTypes,
          sessionMicGranted: toolMicGuard.isGranted(wc),
        });
        if (decision === "allow") return cb(true);
        if (decision === "deny" || !curWin) return cb(false);
        void toolMicGuard.confirm(curWin, toolWindowLabels.get(safeSlot) ?? safeSlot, origin).then(
          (ok) => cb(ok),
          () => cb(false),
        );
      });
      part.setPermissionCheckHandler((wc, perm, requestingOrigin, details) => {
        const curWin = visibleToolWin(wc);
        const origin = requestingOrigin || details.securityOrigin || details.requestingUrl || wc?.getURL() || "";
        return allowPermissionCheck({
          scope: "tool_browser",
          permission: perm,
          requestingOrigin: origin,
          windowVisible: !!curWin,
          mediaType: details.mediaType,
        });
      });
      part.setDevicePermissionHandler?.(() => false);
    }
    const boundProxy = opts?.proxyId ? repo.getProxy(opts.proxyId) : null;
    if (boundProxy) {
      toolSessionProxies.set(part, boundProxy.id);
      await part.setProxy({ mode: "fixed_servers", proxyRules: toolProxyRules(boundProxy), proxyBypassRules: "<-loopback>" }).catch(() => undefined);
    } else {
      toolSessionProxies.delete(part);
      await part.setProxy({ mode: "system" }).catch(() => undefined);
    }
    let win = toolWindows.get(safeSlot);
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        width: 1220,
        height: 820,
        minWidth: 840,
        minHeight: 560,
        title: `${BRAND.name} — ${title}`,
        icon,
        autoHideMenuBar: true,
        backgroundColor: isEffectiveDark() ? "#101518" : "#F6F3EC",
        webPreferences: {
          session: part,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          spellcheck: false,
        },
      });
      applyWindowIcon(win);
      win.setMenu(null);
      win.webContents.setWebRTCIPHandlingPolicy(
        webrtcPolicyForWindow({ hasDedicatedProxy: !!boundProxy, windowVisible: true }),
      );
      const guardNav = (e: { preventDefault(): void }, nextUrl: string) => {
        if (!isOpenableUrl(nextUrl)) e.preventDefault();
      };
      win.webContents.on("will-navigate", guardNav);
      win.webContents.on("will-redirect", guardNav);
      const createdWin = win;
      const wcId = createdWin.webContents.id;
      let lastToolOrigin = "";
      createdWin.webContents.on("did-navigate", (_e, nextUrl) => {
        let nextOrigin = "";
        try {
          nextOrigin = new URL(nextUrl).origin;
        } catch {
          nextOrigin = "";
        }
        if (lastToolOrigin && nextOrigin !== lastToolOrigin && toolMicGuard.isGranted(createdWin.webContents)) {
          toolMicGuard.revoke(createdWin, { mute: false, lockWebrtc: false, reloadIfActive: false });
        }
        lastToolOrigin = nextOrigin;
      });
      createdWin.on("hide", () => {
        toolMicGuard.revoke(createdWin, { mute: true, lockWebrtc: true, reloadIfActive: true });
        toolWindowLastUse.set(safeSlot, Date.now());
      });
      createdWin.on("focus", () => {
        toolWindowLastUse.set(safeSlot, Date.now());
      });
      createdWin.on("blur", () => {
        toolWindowLastUse.set(safeSlot, Date.now());
      });
      win.webContents.setWindowOpenHandler(({ url: popupUrl }) =>
        isOpenableUrl(popupUrl)
          ? {
              action: "allow",
              overrideBrowserWindowOptions: {
                parent: win,
                autoHideMenuBar: true,
                width: 540,
                height: 740,
                webPreferences: { session: part, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
              },
            }
          : { action: "deny" },
      );
      win.on("closed", () => {
        toolMicGuard.forget(wcId);
        if (toolWindows.get(safeSlot) === win) toolWindows.delete(safeSlot);
        toolWindowLastUse.delete(safeSlot);
      });
      toolWindows.set(safeSlot, win);
      toolWindowLastUse.set(safeSlot, Date.now());
    }
    toolWindowLastUse.set(safeSlot, Date.now());
    await browserExtensions.syncSession(
      part,
      {
        kind: "external",
        slotId: safeSlot,
        url,
        platform: /(?:^|\/\/|\.)canva\.(?:com|cn)/i.test(url) || /canva/i.test(title) ? "canva" : undefined,
      },
      win,
    );
    win.webContents.setAudioMuted(false);
    win.webContents.setWebRTCIPHandlingPolicy(
      webrtcPolicyForWindow({ hasDedicatedProxy: !!boundProxy, windowVisible: true }),
    );
    if (!toolMicGuard.isGranted(win.webContents)) {
      win.setTitle(`${BRAND.name} — ${title}`);
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const cur = win.webContents.getURL();
    let sameOrigin = false;
    let sameHref = false;
    try {
      const cu = new URL(cur);
      const tu = new URL(url);
      sameOrigin = Boolean(cur) && cu.origin === tu.origin;
      sameHref = sameOrigin && cu.pathname === tu.pathname && cu.search === tu.search;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin || (opts?.forceNavigate && !sameHref)) {
      await win.loadURL(url).catch((e) => {
        if (!/ERR_ABORTED/.test(String(e))) logger.log("warn", "browser", "tool window load failed", { error: String(e) });
      });
    }
  };
  /** Read-only safe snapshot of an open component browser window (never reads cookies, storage, or input values). */
  const inspectPersistentToolWindow = async (
    slotId: string,
  ): Promise<{ isOpen: boolean; url: string; pageTitle: string; textExcerpt: string } | null> => {
    const win = toolWindows.get(safeToolSlot(slotId));
    if (!win || win.isDestroyed()) return null;
    const url = win.webContents.getURL() || "";
    const pageTitle = win.webContents.getTitle() || "";
    let textExcerpt = "";
    try {
      const res = await win.webContents.executeJavaScript(
        `(() => {
          try {
            const raw = (document.body && typeof document.body.innerText === "string") ? document.body.innerText : "";
            return raw.replace(/\\s+/g, " ").trim().slice(0, 1800);
          } catch { return ""; }
        })()`,
        true,
      );
      if (typeof res === "string") textExcerpt = res;
    } catch {
      /* page may still be loading */
    }
    return { isOpen: true, url, pageTitle, textExcerpt };
  };
  /**
   * Safely fills a prompt/caption into the main visible non-password text field of an open component browser window.
   * Never touches password/OTP/card inputs, never reads cookies, and never clicks submit/publish/pay buttons.
   */
  const fillPersistentToolWindow = async (
    slotId: string,
    text: string,
  ): Promise<{ filled: boolean; url: string; pageTitle: string; textExcerpt: string }> => {
    const win = toolWindows.get(safeToolSlot(slotId));
    if (!win || win.isDestroyed()) return { filled: false, url: "", pageTitle: "", textExcerpt: "" };
    if (win.webContents.isLoading()) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 2500);
        win.webContents.once("did-finish-load", done);
      });
    }
    const payload = JSON.stringify(text);
    const script = `((val) => {
      try {
        const BLOCKED_META = /(password|passwd|passcode|otp|one-time|verification|2fa|cvv|card.?num|secret|api.?key|token)/i;
        const isSafeEditable = (el) => {
          if (!el || !(el instanceof HTMLElement)) return false;
          if (el.hasAttribute("disabled") || el.hasAttribute("readonly")) return false;
          const style = window.getComputedStyle(el);
          if (!style || style.display === "none" || style.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          if (r.width < 40 || r.height < 18) return false;
          const tag = el.tagName.toLowerCase();
          if (tag === "input") {
            const tp = (el.getAttribute("type") || "text").toLowerCase();
            if (tp !== "text" && tp !== "search" && tp !== "url") return false;
          } else if (tag !== "textarea" && !el.isContentEditable && el.getAttribute("role") !== "textbox") {
            return false;
          }
          const meta = [
            el.getAttribute("autocomplete") || "",
            el.getAttribute("name") || "",
            el.getAttribute("id") || "",
            el.getAttribute("placeholder") || "",
            el.getAttribute("aria-label") || "",
          ].join(" ");
          if (BLOCKED_META.test(meta)) return false;
          return true;
        };
        const active = document.activeElement;
        let target = isSafeEditable(active) ? active : null;
        if (!target) {
          const all = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"], input[type="text"], input:not([type])'))
            .filter(isSafeEditable)
            .map((el) => {
              const r = el.getBoundingClientRect();
              const tag = el.tagName.toLowerCase();
              const weight = (tag === "textarea" || el.isContentEditable || el.getAttribute("role") === "textbox") ? 2 : 1;
              return { el, score: r.width * r.height * weight };
            })
            .sort((a, b) => b.score - a.score);
          target = all[0]?.el || null;
        }
        let filled = false;
        if (target) {
          target.focus();
          const tag = target.tagName.toLowerCase();
          if (tag === "textarea" || tag === "input") {
            const proto = tag === "textarea" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(target, val);
            else target.value = val;
            target.dispatchEvent(new Event("input", { bubbles: true }));
            target.dispatchEvent(new Event("change", { bubbles: true }));
            filled = true;
          } else {
            try {
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(target);
              sel?.removeAllRanges();
              sel?.addRange(range);
              const ok = document.execCommand("insertText", false, val);
              if (!ok) {
                target.textContent = val;
                target.dispatchEvent(new Event("input", { bubbles: true }));
              }
              filled = true;
            } catch {
              target.textContent = val;
              target.dispatchEvent(new Event("input", { bubbles: true }));
              filled = true;
            }
          }
        }
        const excerpt = (document.body && typeof document.body.innerText === "string")
          ? document.body.innerText.replace(/\\s+/g, " ").trim().slice(0, 1200)
          : "";
        return { filled, url: String(location.href || ""), pageTitle: String(document.title || ""), textExcerpt: excerpt };
      } catch {
        return { filled: false, url: String(location.href || ""), pageTitle: String(document.title || ""), textExcerpt: "" };
      }
    })(${payload})`;
    try {
      const res = (await win.webContents.executeJavaScript(script, true)) as
        | { filled?: boolean; url?: string; pageTitle?: string; textExcerpt?: string }
        | null;
      return {
        filled: Boolean(res?.filled),
        url: String(res?.url || win.webContents.getURL() || ""),
        pageTitle: String(res?.pageTitle || win.webContents.getTitle() || ""),
        textExcerpt: String(res?.textExcerpt || ""),
      };
    } catch {
      return { filled: false, url: win.webContents.getURL() || "", pageTitle: win.webContents.getTitle() || "", textExcerpt: "" };
    }
  };
  const browserBridge = new BrowserBridge({
    profileRoot: () => path.join(paths.local, "tool-browsers"),
    openBuiltinSession: openPersistentToolWindow,
    inspectBuiltinSession: inspectPersistentToolWindow,
    fillBuiltinSession: fillPersistentToolWindow,
    defaultWatchDir: () => app.getPath("downloads"),
    copyText: (text) => clipboard.writeText(text),
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const workflowEngine = new WorkflowEngine(workflowStore, workflow, employeeStore, tasks, groups, vault, {
    now: () => Date.now(),
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
    outputRoot: () => coord.settings().libraryDir,
    makePreviewUrl: (filePath) => localMediaUrl(filePath),
    openBrowser: (opts) => browserBridge.openToolBrowser(opts),
    inspectToolSession: (node) => browserBridge.inspectToolSession(node),
    executeToolBridge: (node, opts) => browserBridge.executeToolBridgeAction(node, opts),
  });
  const externalAccounts = new ExternalAccountService(repo, vault, {
    now: () => Date.now(),
    emit,
    outputRoot: () => coord.settings().libraryDir,
    makePreviewUrl: (filePath) => localMediaUrl(filePath),
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
    browsers: browserBridge,
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  // Test mode only: capabilities "verified" from the first tick, so a restart E2E does not race `__test.setVerified` (B37).
  if (TEST && process.env.NEW_MUSE_TEST_VERIFIED) {
    coord.testSetVerified(Object.fromEntries(process.env.NEW_MUSE_TEST_VERIFIED.split(",").map((k) => [k.trim(), true])) as Partial<Record<CapabilityKey, boolean>>);
  }
  media.cleanupOrphans(new Set(repo.jobsInStates(["downloading", "download_retry"]).map((j) => j.id)));

  // Test mode: a build machine has no desktop trash, so E2E names a folder that stands in for it. The file is moved
  // there (it can be taken back, like from the real trash); a folder that does not exist is the OS refusing the move.
  const trashItem = async (p: string): Promise<void> => {
    const dir = TEST ? process.env.NEW_MUSE_TEST_TRASH_DIR : undefined;
    if (!dir) return shell.trashItem(p);
    await fs.promises.rename(p, path.join(dir, `${Date.now()}-${path.basename(p)}`));
  };
  const services = new Services({
    repo,
    coord,
    media,
    os: { trashItem, showItemInFolder: (p) => shell.showItemInFolder(p), openPath: (p) => shell.openPath(p), copyFileToClipboard: copyFile },
    emit,
    logFiles: () => logger.files(),
    appInfo: () => ({ version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, os: `${process.platform} ${process.getSystemVersion()}`, arch: process.arch, secureVault: vault.secure, secretStore: vault.status() }),
    apiInfo: () => api.diagnostics(),
  });

  // ---------- agent API (spec §4.8): off by default, same coordinator/services as the UI
  const api = new ApiController({
    repo,
    coord,
    services,
    staff,
    workflow: { workflow, engine: workflowEngine, groups, browsers: browserBridge },
    vault,
    emit,
    notify: (n) => notify(n),
    log: (l, s, m, d) => logger.log(l, s, m, d),
    subscribeJobs: (fn) => {
      jobBus.on("job", fn);
      return () => jobBus.off("job", fn);
    },
    version: app.getVersion(),
    binDir: path.join(paths.local, "bin"),
    tunnel: { fetch: (input, init) => net.fetch(input as string, init as RequestInit) },
  });

  // ---------- Build 3.3 updates + rollback (AC-UPD, AC-RBK). Test mode may point at a lab release on 127.0.0.1.
  const testUpdateUrl = TEST ? process.env.NEW_MUSE_UPDATE_URL : undefined;
  const updater = new Updater({
    version: app.getVersion(),
    schema: SCHEMA_VERSION,
    manifestUrl: testUpdateUrl || GITHUB_RELEASES_API,
    loopbackHttp: !!testUpdateUrl,
    fetch: (url, init) => net.fetch(url, init),
    updatesDir: path.join(paths.local, "updates"),
    roamingDir: paths.roaming,
    layout: detectInstall(process.execPath, app.getVersion()),
    autoCheck: () => coord.settings().updateCheck,
    locale: () => getLocale(),
    diskFree,
    inFlight: () => coord.inFlightCount(),
    spawnDetached: (file, args, opts) => {
      const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: !!opts?.verbatim });
      child.on("error", (e) => logger.log("error", "update", "could not start", { file: path.basename(file), error: String(e) }));
      child.unref();
    },
    quit: () => doQuit(),
    emit: (s) => emit("update", s),
    // AC-UPD-04: once per version, in the app and (when the window is not in front) as a Windows notification.
    announce: (version) => notify({ kind: "info", title: `Có bản mới: ${version}`, body: "Mở Cài đặt › Giới thiệu để tải và cài — dữ liệu được giữ nguyên.", route: "/settings/about" }),
    log: (l, m, d) => logger.log(l, "update", m, d),
  });
  try {
    updater.init(readSchemaVersion(repo.db));
  } catch (e) {
    logger.log("warn", "update", "init failed", { error: String(e) });
  }

  // ---------- window, tray, notifications
  let quitting = false;
  let tray: Tray | null = null;
  /** R120: switch the UI language everywhere main shows text (tray, later notices/dialogs) and remember it for the next start. */
  function applyLocale(l: unknown): void {
    if (!isLocale(l)) return;
    const changed = l !== getLocale();
    setLocale(l);
    try {
      if (changed || !fs.existsSync(localeFile)) fs.writeFileSync(localeFile, l);
    } catch (e) {
      logger.log("warn", "app", "locale file not written", { error: String(e) });
    }
    if (changed && tray) {
      tray.setContextMenu(trayMenu());
      updateTray();
    }
  }
  // Linux: the autostart entry names this copy's folder, so it follows the app when an update is extracted elsewhere.
  if (process.platform === "linux" && coord.settings().launchAtLogin) setLinuxAutostart(true, logger);
  const startHidden = process.argv.includes("--hidden");
  // Show without taking focus (e.g. on a shared machine where other tools are working).
  const startInactive = process.argv.includes("--show-inactive");

  function createWindow(): BrowserWindow {
    const state = readWindowState(paths.roaming);
    const wa = screen.getPrimaryDisplay().workAreaSize;
    const width = Math.min(state?.width ?? 1280, wa.width);
    const height = Math.min(state?.height ?? 820, wa.height);
    const dark = isEffectiveDark();
    const bg = dark ? "#101518" : "#F3F7F4";
    const sym = dark ? "#EFECE6" : "#1C1A17";
    const w = new BrowserWindow({
      width: Math.max(1000, width),
      height: Math.max(680, height),
      minWidth: 1000,
      minHeight: 680,
      show: false,
      title: BRAND.name,
      icon,
      backgroundColor: bg,
      ...(process.platform === "darwin"
        ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 16 } }
        : { titleBarStyle: "hidden" as const, titleBarOverlay: { color: bg, symbolColor: sym, height: 44 } }),
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        webSecurity: true,
      },
    });
    applyWindowIcon(w);
    // maximize() also shows a hidden window, so apply it only when the window is shown.
    let pendingMax = !!state?.maximized || wa.width < 1100 || wa.height < 720;
    w.on("show", () => {
      if (pendingMax) {
        pendingMax = false;
        w.maximize();
      }
    });
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const guardMainNav = (e: { preventDefault(): void }, url: string) => {
      if (!url.startsWith(RENDERER_ORIGIN)) e.preventDefault();
    };
    w.webContents.on("will-navigate", guardMainNav);
    w.webContents.on("will-redirect", guardMainNav);
    w.webContents.on("render-process-gone", (_e, d) => logger.log("error", "renderer", "gone", { reason: d.reason }));
    // Shown once it has painted *and* the data is ready (the window is created before the store is open).
    w.once("ready-to-show", () => {
      void core.then(() => {
        if (w.isDestroyed()) return;
        if (startInactive) w.showInactive();
        else if (!startHidden) w.show();
        void updateDisplay();
      });
    });
    const mainWcId = w.webContents.id;
    w.on("hide", () => {
      mainMicGuard.revoke(w, { mute: false, lockWebrtc: true, reloadIfActive: false });
    });
    w.on("closed", () => {
      mainMicGuard.forget(mainWcId);
    });
    w.on("close", (e) => {
      mainMicGuard.revoke(w, { mute: false, lockWebrtc: true, reloadIfActive: false });
      if (!coreReady) return void e.preventDefault(); // still starting: nothing to close yet
      writeWindowState(paths.roaming, w);
      if (quitting) return;
      e.preventDefault();
      if (coord.inFlightCount() > 0 || repo.countUnfinished() > 0) {
        w.hide();
        if (!coord.settings().closeToTrayExplained) {
          showOsNotification(t("New-muse vẫn đang chạy"), t("Các lượt tạo tiếp tục dưới khay hệ thống. Nhấn biểu tượng ở khay để mở lại."), "/queue");
          coord.setSetting("closeToTrayExplained", true);
        }
      } else doQuit();
    });
    // The saved language rides in the hash so the loading screen is already in it, before the first snapshot (R120).
    void w.loadURL(`${DEV_URL || "app://bundle/index.html"}#lang=${getLocale()}`);
    return w;
  }

  /** Windows toast click (banner or Action Center, also after a restart): the route rides in the launch argument. */
  function onToastActivation(args: unknown, via: string): void {
    const route = routeFromActivation(args);
    logger.log("info", "notice", "clicked", { route: route ?? "(none)", via });
    if (route) openNoticeRoute(route, runFromActivation(args) === RUN_ID);
    else showWindow();
  }

  /** A clicked notification: a login link of this run starts that site's login flow first (AC-VIB-10). */
  function openNoticeRoute(route: string, sameRun: boolean): void {
    const r = resolveNoticeRoute(route, sameRun);
    if (r.login) {
      try {
        coord.openLogin(r.login.accountId, r.login.site);
      } catch (e) {
        logger.log("warn", "notice", "login from notice refused", { error: String((e as Error)?.message ?? e) });
        showWindow(`/accounts?focus=${r.login.accountId}`);
        return;
      }
    }
    showWindow(r.route);
  }

  function showWindow(route?: string): void {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (route) {
      // A renderer that is still loading opens lastRoute from its first snapshot; a loaded one follows the event.
      if (mainWindow.webContents.isLoading()) coord.setSetting("lastRoute", route);
      emit("navigate", { route });
    }
  }

  // AC-APP-06: clicking a notification opens the exact screen. On Windows every click — banner or Action Center,
  // even after a restart — arrives through Notification.handleActivation with the route in the toast's launch
  // argument; instance click events only fire while the banner is up, so they are used on other platforms only.
  const WIN_ACTIVATION = process.platform === "win32" && typeof Notification.handleActivation === "function";
  const liveNotices = new Set<Notification>();
  let toastSeq = 0;
  function showOsNotification(title: string, body: string, route: string): void {
    if (!Notification.isSupported()) return;
    const id = toastId(++toastSeq);
    const n = WIN_ACTIVATION
      ? new Notification({ id, title, body, toastXml: buildToastXml({ title, body, route, iconUrl: pathToFileURL(icon).href, run: RUN_ID }) })
      : new Notification({ id, title, body, icon: iconPng, silent: false });
    liveNotices.add(n);
    const release = () => liveNotices.delete(n);
    n.on("click", () => {
      release();
      if (WIN_ACTIVATION) return; // handled once by handleActivation
      logger.log("info", "notice", "clicked", { route });
      openNoticeRoute(route, true);
    });
    n.on("close", release);
    n.on("failed", (_e, error) => {
      release();
      logger.log("warn", "notice", "os notification failed", { error });
    });
    n.show();
    // Bound the set even if Windows never reports close (toasts expire into the Action Center).
    if (liveNotices.size > 50) liveNotices.delete(liveNotices.values().next().value!);
  }

  function notify(raw: Notice): void {
    // Notices are written in Vietnamese by the coordinator and shown in the UI language (R120).
    const n: Notice = { ...raw, title: t(raw.title), body: t(raw.body) };
    // The window also gets the wording as written: a notice still on screen follows a change of language.
    emit("notice", { ...n, vi: { title: raw.title, body: raw.body } });
    logger.log("info", "notice", n.kind, { title: n.title });
    if (!coord.settings().notifications) return;
    const focused = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused();
    if (!focused || n.kind === "batch_done") showOsNotification(n.title, n.body, n.route);
  }

  function updateTray(): void {
    if (!tray) return;
    const c = repo.countUnfinished();
    tray.setToolTip(c ? t("New-muse — {n} lượt đang chờ/chạy", { n: formatNumber(c) }) : BRAND.name);
  }

  function trayMenu(): Menu {
    return Menu.buildFromTemplate([
      { label: t("Mở New-muse"), click: () => showWindow() },
      { label: t("Tạm dừng mọi lô"), click: () => coord.pauseAll() },
      { type: "separator" },
      { label: t("Thoát"), click: () => requestQuit() },
    ]);
  }

  function createTray(): void {
    const img = nativeImage.createFromPath(resourcePath("tray.png"));
    const base = img.isEmpty() ? nativeImage.createFromPath(icon) : img;
    const trayImg = process.platform === "darwin" ? base.resize({ width: 18, height: 18 }) : base;
    tray = new Tray(trayImg);
    tray.setContextMenu(trayMenu());
    tray.on("click", () => showWindow());
    updateTray();
  }

  function requestQuit(): void {
    const running = coord.inFlightCount();
    if (running > 0) {
      showWindow();
      emit("confirmQuit", { running });
    } else doQuit();
  }

  function doQuit(): void {
    if (quitting) return;
    quitting = true;
    logger.log("info", "app", "quit", { inFlight: coord.inFlightCount() });
    updater.stop();
    workflowEngine.stop();
    portal.stop();
    tasks.stop();
    employees.stop();
    api.killNow();
    void api.shutdown();
    void coord.stop();
    accounts.closeAll();
    clearInterval(toolIdleTimer);
    wellnessService?.dispose();
    keepassService.lock();
    for (const tw of toolWindows.values()) {
      if (!tw.isDestroyed()) tw.destroy();
    }
    toolWindows.clear();
    probe.destroy();
    tray?.destroy();
    flush();
    try {
      repo.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
      repo.db.close();
    } catch {
      /* already closed */
    }
    app.exit(0);
  }

  async function updateDisplay(): Promise<void> {
    const gpu = app.getGPUFeatureStatus() as unknown as Record<string, string>;
    const gpuCompositing = String(gpu.gpu_compositing ?? "").startsWith("enabled");
    const [osTransparency, osReducedMotion] = await Promise.all([readTransparency(), readReducedMotion()]);
    const cur = coord.engineExtra;
    if (cur.gpuCompositing !== gpuCompositing || cur.osTransparency !== osTransparency || cur.osReducedMotion !== osReducedMotion) {
      coord.engineExtra = { gpuCompositing, osTransparency, osReducedMotion };
      coord.emitEngine();
      logger.log("info", "display", "capabilities", { gpuCompositing, osTransparency, osReducedMotion, gpu: gpu.gpu_compositing });
    }
  }

  const shellOps: ShellOps = {
    minimize: () => mainWindow?.minimize(),
    toggleMaximize: () => (mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow?.maximize()),
    closeWindow: () => mainWindow?.close(),
    quit: (force) => {
      const running = coord.inFlightCount();
      if (running > 0 && !force) return { needsConfirm: true, running };
      setTimeout(doQuit, 50);
      return { needsConfirm: false, running };
    },
    quitInfo: () => ({ running: coord.inFlightCount() }),
    openFileDialog: async (kind) => {
      const filters =
        kind === "batch"
          ? [{ name: "Danh sách prompt", extensions: ["txt", "csv"] }]
          : kind === "image"
            ? [{ name: "Ảnh", extensions: ["png", "jpg", "jpeg", "webp"] }]
            : kind === "chat"
              ? [{ name: "Tệp đính kèm", extensions: ["csv", "txt", "md", "json", "pdf", "png", "jpg", "jpeg", "webp", "mp4"] }]
              : kind === "employee"
                ? [{ name: "Gói nhân viên", extensions: ["zip"] }]
                : kind === "kdbx"
                  ? [{ name: "KeePass Database", extensions: ["kdbx", "xml"] }]
                  : kind === "keyfile"
                    ? [{ name: "KeePass Key File", extensions: ["key", "keyx", "xml", "*"] }]
                    : kind === "backup"
                      ? [{ name: "Encrypted Account Backup", extensions: ["json"] }]
                      : [{ name: "Danh sách proxy", extensions: ["txt", "csv"] }];
      // Test mode: E2E scripts cannot drive the native dialog, so they name the employee package up front.
      if (TEST && kind === "employee" && process.env.NEW_MUSE_TEST_OPEN_FILE) return process.env.NEW_MUSE_TEST_OPEN_FILE;
      const r = await dialog.showOpenDialog(mainWindow!, { properties: ["openFile"], filters });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    pickFilesDialog: async (kind) => {
      const filters =
        kind === "mindmap"
          ? [{ name: "Mind Map (XMind / FreeMind / OPML / Markdown / JSON)", extensions: ["xmind", "mm", "opml", "md", "markdown", "txt", "json"] }]
          : kind === "pack"
            ? [{ name: "New-muse Inspiration Pack (.nmpack.zip / .zip)", extensions: ["zip", "nmpack"] }]
            : [{ name: "Images (PNG / JPG / WebP)", extensions: ["png", "jpg", "jpeg", "webp"] }];
      const props: ("openFile" | "multiSelections")[] = kind === "images" ? ["openFile", "multiSelections"] : ["openFile"];
      const r = await dialog.showOpenDialog(mainWindow!, { properties: props, filters });
      return r.canceled ? [] : r.filePaths;
    },
    saveFileDialog: async (defaultName, ext) => {
      const safe = defaultName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").trim() || `muse.${ext}`;
      // Test mode: E2E scripts cannot drive the native dialog, so they name the folder up front.
      if (TEST && process.env.NEW_MUSE_TEST_SAVE_DIR) return path.join(process.env.NEW_MUSE_TEST_SAVE_DIR, safe);
      const r = await dialog.showSaveDialog(mainWindow!, { defaultPath: path.join(app.getPath("documents"), safe), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
      return r.canceled ? null : r.filePath ?? null;
    },
    copyText: (text) => clipboard.writeText(text),
    accountPartition: (targetKind, accountId) => {
      if (targetKind === "muse") return `persist:acc-${accountId}`;
      const ext = externalAccounts.getAccount(accountId);
      if (!ext) return null;
      return `persist:tool-${safeToolSlot(ext.sessionSlot)}`;
    },
    accountWebContents: (targetKind, accountId) => {
      if (targetKind === "muse") return accounts.visibleWebContents(accountId);
      const ext = externalAccounts.getAccount(accountId);
      if (!ext) return null;
      const tw = toolWindows.get(safeToolSlot(ext.sessionSlot));
      return tw && !tw.isDestroyed() ? tw.webContents : null;
    },
    windowStats: () => {
      const museOpen = accounts.openWindowCount();
      let toolOpen = 0;
      for (const tw of toolWindows.values()) {
        if (!tw.isDestroyed()) toolOpen++;
      }
      return {
        museOpen,
        toolOpen,
        totalOpen: museOpen + toolOpen,
        idleMinutes: toolIdleMinutes,
        hibernatedCount: totalHibernatedCount,
      };
    },
    hibernateIdle: (includeToolWindows = true) => {
      const mClosed = accounts.hibernateIdleNow();
      totalHibernatedCount += mClosed;
      const tClosed = includeToolWindows ? hibernateToolWindows(true) : 0;
      const museOpen = accounts.openWindowCount();
      let toolOpen = 0;
      for (const tw of toolWindows.values()) {
        if (!tw.isDestroyed()) toolOpen++;
      }
      return {
        hibernated: mClosed + tClosed,
        stats: {
          museOpen,
          toolOpen,
          totalOpen: museOpen + toolOpen,
          idleMinutes: toolIdleMinutes,
          hibernatedCount: totalHibernatedCount,
        },
      };
    },
    setIdleMinutes: (minutes) => {
      toolIdleMinutes = clampIdleHibernateMinutes(minutes);
      repo.setMeta("idle_hibernate_minutes", String(toolIdleMinutes));
      const museOpen = accounts.openWindowCount();
      let toolOpen = 0;
      for (const tw of toolWindows.values()) {
        if (!tw.isDestroyed()) toolOpen++;
      }
      return {
        museOpen,
        toolOpen,
        totalOpen: museOpen + toolOpen,
        idleMinutes: toolIdleMinutes,
        hibernatedCount: totalHibernatedCount,
      };
    },
    // Build 3.0 "Install for Claude Code": test mode may name a scratch home so E2E never touches the real profile.
    homeDir: () => (TEST && process.env.NEW_MUSE_TEST_HOME ? process.env.NEW_MUSE_TEST_HOME : app.getPath("home")),
    pickDirectory: async () => {
      // Test mode: E2E scripts cannot drive the native dialog, so they name the folder up front.
      if (TEST && process.env.NEW_MUSE_TEST_PICK_DIR) return process.env.NEW_MUSE_TEST_PICK_DIR;
      const r = await dialog.showOpenDialog(mainWindow!, { properties: ["openDirectory", "createDirectory"], defaultPath: coord.settings().libraryDir });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    pickExecutable: async () => {
      const filters = process.platform === "win32" ? [{ name: "Trình duyệt (.exe)", extensions: ["exe"] }] : undefined;
      const r = await dialog.showOpenDialog(mainWindow!, { properties: ["openFile"], filters });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    openPath: (p) => shell.openPath(p),
    showItemInFolder: (p) => shell.showItemInFolder(p),
    copyFile,
    setLoginItem: (on) => {
      if (process.platform === "linux") setLinuxAutostart(on, logger);
      else if (!TEST && app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"], name: "New-muse" });
    },
    dataDir: () => paths.roaming,
    previewStart: (id) => (TEST ? emit("preview", { accountId: id, dataUrl: "" }) : accounts.startPreview(id)),
    previewStop: (id) => (TEST ? undefined : accounts.stopPreview(id)),
    showAccountWindow: (id, site) => (TEST ? undefined : accounts.showTakeover(id, site ?? "muse")),
    flushEvents: () => {
      if (flushTimer) clearTimeout(flushTimer);
      flush();
    },
    metrics: () => app.getAppMetrics().map((m) => ({ type: m.type, name: m.name ?? null, serviceName: m.serviceName ?? null, pid: m.pid, workingSetKb: m.memory.workingSetSize, privateKb: m.memory.privateBytes ?? null, cpu: m.cpu.percentCPUUsage })),
    trayQuit: () => requestQuit(),
    // Test mode never leaves the machine: the link is only logged (E2E reads it back).
    openUrl: (url) => (!/^https?:\/\//.test(url) ? Promise.resolve() : TEST ? (logger.log("info", "app", "openUrl.test", { host: new URL(url).host }), Promise.resolve()) : shell.openExternal(url)),
    showRoute: (route) => showWindow(route),
    activateToast: (route, fromThisRun) => onToastActivation(launchArgument(route, fromThisRun ? RUN_ID : "olderrun0"), "test"),
    testExtra: async (accountId, op, arg) => {
      if (op === "open") {
        accounts.showTakeover(accountId, "muse");
        await accounts
          .page(accountId)
          .load(String(arg.url ?? "about:blank"), 20_000)
          .catch(() => undefined);
      } else if (op === "hide") accounts.hideTakeover(accountId);
      else if (op === "close") accounts.extra.closeAll(accountId, !!arg.keepTabs);
      return accounts.extra.snapshot(accountId);
    },
    testScript: (accountId, steps) => {
      adapterFor(accountId);
      fakeCfgs.get(accountId)?.script?.push(...(steps as unknown as FakeStep[]));
    },
    testGw: (accountId, steps, opts) => {
      const cfg = fakeGwCfgs.get(accountId) ?? newFakeGwCfg();
      fakeGwCfgs.set(accountId, cfg);
      if (steps) cfg.script = [...(cfg.script ?? []), ...(steps as unknown as FakeGwStep[])];
      if (typeof opts?.completeMs === "number") cfg.completeMs = opts.completeMs;
      if (typeof opts?.replyText === "string" || opts?.replyFiles || opts?.replyChoices) {
        const text = opts.replyText;
        const files = opts.replyFiles?.map((f) => ({ name: f.name, mime: f.mime, bytes: new TextEncoder().encode(f.text) }));
        cfg.reply = (prompt, items, turn) => {
          const base = fixtureReply(prompt, items, turn);
          return { text: text ?? base.text, files: files ?? base.files, choices: opts?.replyChoices ?? [] };
        };
      }
    },
    testMuseFs: (accountId, files, drop, read, faults) => {
      const home = FakeHttpChannel.fsOf(accountId);
      for (const f of files ?? []) home.seed(f.path, f.text);
      for (const p of drop ?? []) home.drop(p);
      if (faults) home.faults.push(...(faults as unknown as FakeFsFault[]));
      const texts: Record<string, string | null> = {};
      for (const p of read ?? []) texts[p] = home.text(p) ?? null;
      return { paths: home.paths(), texts };
    },
    testQuota: (accountId, text, delayMs) => {
      adapterFor(accountId);
      const cfg = fakeCfgs.get(accountId);
      if (!cfg) return;
      cfg.quota =
        text === "fail"
          ? () => {
              throw new Error("test: Usage panel did not open");
            }
          : text ?? undefined;
      cfg.quotaDelayMs = delayMs ?? 0;
    },
    testVibes: (accountId, steps, me) => {
      vibesFor(accountId);
      const cfg = fakeVibesCfgs.get(accountId);
      if (!cfg) return;
      if (steps) cfg.script = [...(cfg.script ?? []), ...(steps as unknown as FakeVibesStep[])];
      if (me) {
        cfg.me = me as FakeVibesConfig["me"];
        const steady = cfg.me?.[cfg.me.length - 1];
        if (steady && steady !== "network") fs.writeFileSync(path.join(paths.roaming, `test-vibes-${accountId}.me.json`), JSON.stringify(steady));
      }
    },
  };
  // Work that is not needed for the first frame runs right after it (or after AFTER_FIRST_FRAME_MS when the window
  // starts hidden and never draws): daily backup, profile sweep, shortcut repair, and the account session re-checks,
  // whose hidden Chromium pages would otherwise compete with the first paint.
  let afterFrameDone = false;
  const afterFirstFrame = (via: string) => {
    if (afterFrameDone) return;
    afterFrameDone = true;
    const t0 = Date.now();
    try {
      dailyBackup(repo.db, paths.backups);
    } catch (e) {
      logger.log("warn", "db", "daily backup failed", { error: String(e) });
    }
    // AC-ACC-08: profile folders of removed accounts, which Windows kept locked until the previous exit.
    try {
      const swept = sweepOrphanProfiles(app.getPath("sessionData"), repo.listAccounts().map((a) => a.id));
      if (swept.removed || swept.failed) logger.log("info", "accounts", "removed leftover profiles", { ...swept });
    } catch (e) {
      logger.log("warn", "accounts", "profile sweep failed", { error: String(e) });
    }
    refreshShortcuts();
    coord.revalidateSessions();
    updater.schedule();
    logger.log("info", "app", "after first frame", { via, ms: Date.now() - t0 });
  };
  const voiceService = new VoiceService({
    mainWindow: () => mainWindow,
    externalAccounts,
    micGuard: mainMicGuard,
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
    testMode: TEST,
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  wellnessService = new WellnessService({
    roamingDir: paths.roaming,
    preloadPath: path.join(__dirname, "preload.cjs"),
    baseUrl: DEV_URL || "app://bundle/index.html",
    iconPath: icon,
    testMode: TEST,
    inFlightJobs: () => {
      const extActive = externalAccounts
        .listJobs(200)
        .filter((j) => j.state === "queued" || j.state === "running" || j.state === "waiting_browser").length;
      return coord.inFlightCount() + extActive;
    },
    emit,
    notify: (title, body, route) => showOsNotification(title, body, route ?? "/tools"),
    log: (l, s, m, d) => logger.log(l, s, m, d),
  });
  const dispatcher = new IpcDispatcher(coord, services, shellOps, {
    testMode: TEST,
    log: (l, s, m, d) => logger.log(l, s, m, d),
    api,
    startupPhases: () => marks,
    onFirstFrame: () => setImmediate(() => afterFirstFrame("first frame")),
    updater,
    staff,
    portal,
    workflow,
    workflowEngine,
    browsers: browserBridge,
    externalAccounts,
    voice: voiceService,
    firefoxBridge,
    autoApprover,
    keepass: keepassService,
    cookieSync: cookieSyncService,
    browserExtensions,
    wellness: wellnessService,
    fetchImpl: (input, init) => net.fetch(input as string, init as RequestInit),
  });

  // Windows without a working COM activator relaunches the exe with the toast's launch argument; the
  // single-instance lock hands that argv to this process (AC-APP-06).
  app.on("second-instance", (_e, argv) => {
    if (argv.includes("--quit")) {
      // Same path as tray → Quit: asks first when jobs are still running, never drops them silently.
      logger.log("info", "app", "quit requested", { via: "--quit" });
      requestQuit();
      return;
    }
    const route = routeFromArgv(argv);
    if (route) logger.log("info", "notice", "clicked", { route, via: "relaunch" });
    showWindow(route ?? undefined);
  });
  app.on("activate", () => {
    if (coreReady) showWindow();
  });
  app.on("before-quit", (e) => {
    if (!quitting) {
      e.preventDefault();
      requestQuit();
    }
  });
  app.on("quit", (_e, exitCode) => logger.log("info", "app", "exit", { exitCode, viaQuit: quitting }));
  app.on("gpu-info-update", () => void updateDisplay());

  mark("core");
  createTray();
  // R124: a language picked in the EXE installer (written to ui-locale) is the first choice when none is saved yet.
  // Desktop UI only exposes Simplified Chinese ("zh") and English ("en"); coerce any legacy vi/ja preference to "zh".
  const storedLang = coord.hasStoredSetting("language") ? coord.settings().language : null;
  const rawStart = resolveStartLocale(storedLang && isUiLocale(storedLang) ? storedLang : null, bootFileLocale);
  const startUiLocale = !storedLang && !bootFileLocale ? "zh" : normalizeUiLocale(rawStart.locale);
  if (rawStart.persist || (storedLang && !isUiLocale(storedLang))) {
    coord.setSetting("language", startUiLocale);
  }
  applyLocale(startUiLocale);
  applyMainThemeChrome(coord.settings().themeMode);
  await coord.init({ deferSessionChecks: true });
  employees.recover();
  tasks.recover();
  groups.recover();
  portal.start();
  mark("queue");
  setTimeout(() => afterFirstFrame("timer"), AFTER_FIRST_FRAME_MS);
  try {
    await api.init();
  } catch (e) {
    logger.log("error", "api", "init failed", { error: String(e) });
  }
  mark("api");
  // Data and API are ready: answer the renderer's waiting commands and let the window show.
  coreReady = true;
  resolveCore(dispatcher);
  // Cold start from a notification click: the route came in on the command line (always a toast of an older run).
  if (launchRoute) {
    logger.log("info", "notice", "clicked", { route: launchRoute, via: "launch" });
    openNoticeRoute(launchRoute, false);
  }
  // Registered after the window exists: a cold start through the COM activator replays its activation here.
  if (WIN_ACTIVATION) {
    Notification.handleActivation((details) => onToastActivation(details.arguments, `activator:${details.type}`));
  }
  setInterval(() => emit("heartbeat", { t: Date.now() }), HEARTBEAT_MS);
  setInterval(() => void updateDisplay(), 15_000);
  setInterval(() => logger.prune(), 6 * 3600_000);
  // Build 4.0 — due backups (after a turn, every 10 minutes on an open channel) and automatic changes of account.
  // The task queues are looked at on every change; this pass only catches what no change reported.
  setInterval(() => {
    employees.tick();
    tasks.tick();
  }, EMPLOYEE_TICK_MS);
}

// ------------------------------------------------------------------ helpers
/**
 * Linux has no login-item API: the desktop starts what `~/.config/autostart/*.desktop` names (XDG autostart). The
 * entry points at the `new-muse` launcher of this copy; test mode writes under its scratch folder (appData is moved).
 */
function setLinuxAutostart(on: boolean, logger: Logger): void {
  const file = path.join(app.getPath("appData"), "autostart", LINUX_DESKTOP_FILE);
  try {
    if (!on) {
      fs.rmSync(file, { force: true });
      return;
    }
    const text = autostartEntry({
      name: BRAND.name,
      comment: BRAND.tagline,
      exec: [linuxLaunchTarget(process.execPath, fs.existsSync), "--hidden"],
      icon: resourcePath("icon.png"),
    });
    if (text === null) throw new Error("the program path cannot be written in a desktop entry");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o644 });
  } catch (e) {
    logger.log("warn", "app", "autostart entry", { on, error: String((e as Error).message ?? e) });
  }
}

function resourcePath(name: string): string {
  const candidates = [path.join(process.resourcesPath ?? "", name), path.join(__dirname, "..", "..", "resources", name), path.join(__dirname, "..", "resources", name)];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[1];
}

async function diskFree(dir: string): Promise<number | null> {
  let d = dir;
  for (let i = 0; i < 6 && !fs.existsSync(d); i++) d = path.dirname(d);
  try {
    const s = await fs.promises.statfs(d);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

function regQuery(key: string, value: string): Promise<string | null> {
  if (process.platform !== "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("reg", ["query", key, "/v", value], { windowsHide: true }, (err, out) => resolve(err ? null : out));
  });
}

async function readTransparency(): Promise<boolean> {
  const out = await regQuery("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "EnableTransparency");
  return out == null ? true : parseTransparency(out);
}

async function readReducedMotion(): Promise<boolean> {
  let electronSays = false;
  try {
    electronSays = systemPreferences.getAnimationSettings().prefersReducedMotion;
  } catch {
    /* not available on this platform */
  }
  const out = await regQuery("HKCU\\Control Panel\\Desktop", "UserPreferencesMask");
  return electronSays || (out != null && parseReducedMotion(out));
}

function copyFile(p: string, mime: string): void {
  // Electron 45 async clipboard: raw FileNameW lets Explorer paste the file; PNG/JPEG also go as an image.
  const items: Record<string, Blob> = {};
  if (process.platform === "win32") items['electron application/osclipboard;format="FileNameW"'] = new Blob([Buffer.from(p + "\0", "ucs2")]);
  if (mime === "image/png" || mime === "image/jpeg") {
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) items["image/png"] = new Blob([new Uint8Array(img.toPNG())], { type: "image/png" });
  }
  const done = Object.keys(items).length ? clipboard.write([new ClipboardItem(items)]) : clipboard.writeText(p);
  done.catch(() => clipboard.writeText(p).catch(() => undefined));
}

interface WindowState {
  width: number;
  height: number;
  maximized: boolean;
}
function readWindowState(dir: string): WindowState | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "window-state.json"), "utf8"));
  } catch {
    return null;
  }
}
function writeWindowState(dir: string, w: BrowserWindow): void {
  try {
    const b = w.getNormalBounds();
    fs.writeFileSync(path.join(dir, "window-state.json"), JSON.stringify({ width: b.width, height: b.height, maximized: w.isMaximized() }));
  } catch {
    /* ignore */
  }
}
