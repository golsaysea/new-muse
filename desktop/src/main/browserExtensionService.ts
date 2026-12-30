import fs from "node:fs";
import path from "node:path";
import { BrowserWindow, Menu, type MenuItemConstructorOptions, type Session } from "electron";
import {
  extensionAppliesToTarget,
  validateExtensionManifest,
  VALID_EXTENSION_SCOPES,
  type BrowserExtensionRecord,
  type BrowserExtensionView,
  type ExtensionScope,
  type ExtensionSessionTarget,
} from "../shared/browserExtensions";
import { getLocale } from "../shared/i18n";
import { CommandError } from "./commandError";

interface TrackedSession {
  session: Session;
  target: ExtensionSessionTarget;
  /** Map of our local record `id` -> Electron runtime extension id returned by `ses.extensions.loadExtension`. */
  loaded: Map<string, string>;
  windows: Set<BrowserWindow>;
}

/**
 * Manages user-approved local unpacked Chrome extensions across isolated Electron sessions
 * (Muse accounts, Canva, ChatGPT, Flow, etc.), and attaches a native "Extensions" menu bar
 * to open each extension's MV3/MV2 Popup or Options window directly inside that exact session!
 */
export class BrowserExtensionService {
  private readonly filePath: string;
  private records: BrowserExtensionRecord[] = [];
  private readonly sessions = new Map<Session, TrackedSession>();
  private readonly lastErrors = new Map<string, string>();
  private readonly popupWindows = new Map<string, BrowserWindow>();

  constructor(
    roamingDir: string,
    private readonly opts: {
      icon?: string;
      log?: (level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>) => void;
    } = {},
  ) {
    this.filePath = path.join(roamingDir, "browser-extensions.json");
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.records = [];
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(raw)) {
        this.records = [];
        return;
      }
      const out: BrowserExtensionRecord[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const id = String(r.id ?? "").trim();
        const dirPath = String(r.dirPath ?? "").trim();
        if (!id || !dirPath) continue;
        const scope: ExtensionScope = VALID_EXTENSION_SCOPES.has(r.scope as ExtensionScope)
          ? (r.scope as ExtensionScope)
          : "all";
        out.push({
          id,
          name: String(r.name ?? path.basename(dirPath)).slice(0, 120),
          version: String(r.version ?? "1.0.0").slice(0, 40),
          description: String(r.description ?? "").slice(0, 300),
          manifestVersion: Number(r.manifestVersion) === 2 ? 2 : 3,
          dirPath,
          enabled: r.enabled !== false,
          scope,
          popupPath: typeof r.popupPath === "string" && r.popupPath ? r.popupPath : null,
          optionsPath: typeof r.optionsPath === "string" && r.optionsPath ? r.optionsPath : null,
          hostPermissions: Array.isArray(r.hostPermissions)
            ? r.hostPermissions.filter((x): x is string => typeof x === "string").slice(0, 40)
            : [],
          addedAt: Number(r.addedAt) || Date.now(),
        });
      }
      this.records = out;
    } catch {
      this.records = [];
    }
  }

  private saveToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.records, null, 2), "utf8");
    } catch (e) {
      this.opts.log?.("warn", "extensions", "failed to save registry", { error: String(e) });
    }
  }

  list(): BrowserExtensionView[] {
    return this.records.map((rec) => {
      let loadedSessions = 0;
      for (const ts of this.sessions.values()) {
        if (ts.loaded.has(rec.id)) loadedSessions++;
      }
      return {
        ...rec,
        existsOnDisk: fs.existsSync(path.join(rec.dirPath, "manifest.json")),
        loadedSessions,
        lastError: this.lastErrors.get(rec.id) ?? null,
      };
    });
  }

  async addDir(dirPath: string, scopeOverride?: ExtensionScope): Promise<BrowserExtensionView> {
    const resolved = path.resolve(String(dirPath || "").trim());
    const manifestPath = path.join(resolved, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new CommandError("所选文件夹内未找到 manifest.json（请选择 Chrome 解压版插件根目录）", "validation");
    }
    let parsed;
    try {
      parsed = validateExtensionManifest(fs.readFileSync(manifestPath, "utf8"));
    } catch (e) {
      throw new CommandError((e as Error).message, "validation");
    }

    const existing = this.records.find((r) => path.resolve(r.dirPath).toLowerCase() === resolved.toLowerCase());
    if (existing) {
      existing.name = parsed.name;
      existing.version = parsed.version;
      existing.description = parsed.description;
      existing.manifestVersion = parsed.manifestVersion;
      existing.popupPath = parsed.popupPath;
      existing.optionsPath = parsed.optionsPath;
      existing.hostPermissions = parsed.hostPermissions;
      if (scopeOverride && VALID_EXTENSION_SCOPES.has(scopeOverride)) existing.scope = scopeOverride;
      existing.enabled = true;
      this.saveToDisk();
      await this.syncAllSessions();
      return this.list().find((x) => x.id === existing.id)!;
    }

    const rec: BrowserExtensionRecord = {
      id: `ext_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: parsed.name,
      version: parsed.version,
      description: parsed.description,
      manifestVersion: parsed.manifestVersion,
      dirPath: resolved,
      enabled: true,
      scope: scopeOverride && VALID_EXTENSION_SCOPES.has(scopeOverride) ? scopeOverride : parsed.suggestedScope,
      popupPath: parsed.popupPath,
      optionsPath: parsed.optionsPath,
      hostPermissions: parsed.hostPermissions,
      addedAt: Date.now(),
    };
    this.records.push(rec);
    this.saveToDisk();
    await this.syncAllSessions();
    return this.list().find((x) => x.id === rec.id)!;
  }

  async update(id: string, patch: { enabled?: boolean; scope?: ExtensionScope }): Promise<BrowserExtensionView> {
    const rec = this.records.find((r) => r.id === id);
    if (!rec) throw new CommandError("找不到该浏览器插件记录", "not_found");
    if (typeof patch.enabled === "boolean") rec.enabled = patch.enabled;
    if (patch.scope && VALID_EXTENSION_SCOPES.has(patch.scope)) rec.scope = patch.scope;
    this.saveToDisk();
    await this.syncAllSessions();
    return this.list().find((x) => x.id === rec.id)!;
  }

  async remove(id: string): Promise<void> {
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx < 0) return;
    this.records.splice(idx, 1);
    this.lastErrors.delete(id);
    this.saveToDisk();
    await this.syncAllSessions();
  }

  /**
   * Registers an Electron `Session` (and optionally a `BrowserWindow`) and synchronizes every matching extension onto it.
   * Safe to call repeatedly when a window navigates or re-opens.
   */
  async syncSession(ses: Session, target: ExtensionSessionTarget, win?: BrowserWindow | null): Promise<void> {
    let entry = this.sessions.get(ses);
    if (!entry) {
      entry = { session: ses, target, loaded: new Map(), windows: new Set() };
      this.sessions.set(ses, entry);
    } else {
      entry.target = { ...entry.target, ...target };
    }
    if (win && !win.isDestroyed()) {
      entry.windows.add(win);
      win.once("closed", () => {
        entry?.windows.delete(win);
      });
    }
    await this.reconcileSession(entry);
  }

  private async syncAllSessions(): Promise<void> {
    for (const entry of this.sessions.values()) {
      await this.reconcileSession(entry);
    }
  }

  private async reconcileSession(entry: TrackedSession): Promise<void> {
    const ses = entry.session;
    const extApi = ses.extensions;
    if (!extApi || typeof extApi.loadExtension !== "function") return;

    const wantedIds = new Set<string>();
    for (const rec of this.records) {
      if (!extensionAppliesToTarget(rec, entry.target)) continue;
      if (!fs.existsSync(path.join(rec.dirPath, "manifest.json"))) {
        this.lastErrors.set(rec.id, "manifest.json missing on disk");
        continue;
      }
      wantedIds.add(rec.id);
      if (!entry.loaded.has(rec.id)) {
        try {
          const loaded = await extApi.loadExtension(rec.dirPath, { allowFileAccess: false });
          entry.loaded.set(rec.id, loaded.id);
          this.lastErrors.delete(rec.id);
          this.opts.log?.("info", "extensions", "loaded unpacked extension", {
            name: rec.name,
            scope: rec.scope,
            target: entry.target.kind,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.lastErrors.set(rec.id, msg);
          this.opts.log?.("warn", "extensions", "loadExtension failed", { name: rec.name, error: msg });
        }
      }
    }

    // Unload any extension removed or disabled for this session
    for (const [recId, runtimeId] of [...entry.loaded.entries()]) {
      if (wantedIds.has(recId)) continue;
      try {
        extApi.removeExtension(runtimeId);
      } catch {
        /* ignore */
      }
      entry.loaded.delete(recId);
    }

    // Refresh native Extensions menu on all visible tracked windows of this session
    for (const w of [...entry.windows]) {
      if (w.isDestroyed()) {
        entry.windows.delete(w);
        continue;
      }
      this.applyWindowMenu(w, entry);
    }
  }

  /** Attaches a clean native "Extensions" top menu bar to interactive browser windows whenever extensions are loaded. */
  private applyWindowMenu(win: BrowserWindow, entry: TrackedSession): void {
    if (entry.loaded.size === 0) {
      win.setMenu(null);
      return;
    }
    const isZh = getLocale() === "zh";
    const extItems: MenuItemConstructorOptions[] = [];
    for (const [recId, runtimeId] of entry.loaded.entries()) {
      const rec = this.records.find((r) => r.id === recId);
      if (!rec) continue;
      const submenu: MenuItemConstructorOptions[] = [];
      if (rec.popupPath) {
        submenu.push({
          label: isZh ? "打开插件弹窗 (Popup)" : "Open Extension Popup",
          click: () => this.openChromeExtensionPage(entry.session, runtimeId, rec.popupPath!, `${rec.name} — Popup`, win, 440, 680),
        });
      }
      if (rec.optionsPath) {
        submenu.push({
          label: isZh ? "打开插件设置页 (Options)" : "Open Extension Options",
          click: () => this.openChromeExtensionPage(entry.session, runtimeId, rec.optionsPath!, `${rec.name} — Options`, win, 820, 680),
        });
      }
      if (submenu.length === 0) {
        submenu.push({
          label: isZh ? "已自动注入当前页面（无独立弹窗）" : "Active on page (no popup UI)",
          enabled: false,
        });
      }
      extItems.push({
        label: `${rec.name} (v${rec.version})`,
        submenu,
      });
    }
    extItems.push(
      { type: "separator" },
      {
        label: isZh ? "刷新当前页面（让插件重新挂载）" : "Reload Page (Re-attach Extensions)",
        accelerator: "F5",
        click: () => {
          if (!win.isDestroyed()) win.webContents.reload();
        },
      },
    );

    const menu = Menu.buildFromTemplate([
      {
        label: isZh ? `插件 (${entry.loaded.size})` : `Extensions (${entry.loaded.size})`,
        submenu: extItems,
      },
    ]);
    win.setAutoHideMenuBar(false);
    win.setMenuBarVisibility(true);
    win.setMenu(menu);
  }

  /** Opens an extension's `popup.html` or `options.html` in a dedicated child window sharing the exact target Session. */
  openChromeExtensionPage(
    ses: Session,
    runtimeId: string,
    relPath: string,
    title: string,
    parent?: BrowserWindow | null,
    width = 440,
    height = 680,
  ): void {
    const url = `chrome-extension://${runtimeId}/${relPath.replace(/^\/+/, "")}`;
    const key = `${runtimeId}:${relPath}`;
    const existing = this.popupWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return;
    }
    const win = new BrowserWindow({
      width,
      height,
      minWidth: 340,
      minHeight: 400,
      title,
      icon: this.opts.icon,
      autoHideMenuBar: true,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    win.setMenu(null);
    win.on("closed", () => {
      if (this.popupWindows.get(key) === win) this.popupWindows.delete(key);
    });
    this.popupWindows.set(key, win);
    void win.loadURL(url).catch((e) => {
      this.opts.log?.("warn", "extensions", "failed to load extension UI", { url, error: String(e) });
    });
  }

  /** Opens an extension's Popup or Options UI from the Settings panel against the most recent active matching browser session. */
  openUiForRecord(id: string, page: "popup" | "options"): { ok: boolean; openedOn: string } {
    const rec = this.records.find((r) => r.id === id);
    if (!rec) throw new CommandError("找不到该浏览器插件", "not_found");
    const rel = page === "options" ? rec.optionsPath : rec.popupPath;
    if (!rel) throw new CommandError(page === "options" ? "该插件未提供设置页" : "该插件未提供弹窗页面", "validation");

    // Prefer an active open window whose session has this extension loaded
    for (const entry of this.sessions.values()) {
      const runtimeId = entry.loaded.get(rec.id);
      if (!runtimeId) continue;
      const openWin = [...entry.windows].find((w) => !w.isDestroyed()) ?? null;
      this.openChromeExtensionPage(
        entry.session,
        runtimeId,
        rel,
        `${rec.name} — ${page === "options" ? "Options" : "Popup"}`,
        openWin,
        page === "options" ? 840 : 440,
        680,
      );
      return { ok: true, openedOn: entry.target.slotId ?? entry.target.kind };
    }
    throw new CommandError("请先打开对应的 Canva / Muse 浏览器窗口，再打开此插件界面", "unavailable");
  }
}
