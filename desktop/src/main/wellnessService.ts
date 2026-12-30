import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BrowserWindow, nativeImage, screen, type WebContents } from "electron";
import { BRAND } from "../shared/brand";
import { getLocale } from "../shared/i18n";
import {
  clampInt,
  computeNextClockTarget,
  DEFAULT_WELLNESS_CONFIG,
  sanitizeWellnessConfig,
  VALID_POWER_ACTIONS,
  type EyeCarePhase,
  type PowerAction,
  type ShutdownMode,
  type ShutdownState,
  type WellnessConfig,
  type WellnessStatus,
} from "../shared/wellness";
import { CommandError } from "./commandError";

export interface WellnessHost {
  roamingDir: string;
  preloadPath: string;
  baseUrl: string;
  iconPath: string;
  testMode: boolean;
  inFlightJobs: () => number;
  emit: (type: string, payload: unknown) => void;
  notify?: (title: string, body: string, route?: string) => void;
  log?: (level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>) => void;
}

interface PersistedWellness {
  config: WellnessConfig;
  todayDate: string;
  todayBreaksCompleted: number;
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function emptyShutdown(): ShutdownState {
  return {
    active: false,
    action: "shutdown",
    mode: "countdown",
    targetAt: null,
    clockTime: null,
    waitForJobs: false,
    waitingForJobsCount: 0,
    inFinalCountdown: false,
    remainingSec: 0,
    previewOnly: false,
  };
}

/**
 * Main-process Wellness & Life Helper Engine:
 * - Eye-care break timer (20/5, 40/5, 20-20-20, custom) with 30s gentle pre-break warning
 * - Full-screen multi-display Running Cat Break Overlay windows (independent of main window visibility)
 * - Safe OS-native Scheduled Shutdown / Sleep / Lock with Wait-for-AI-Jobs & 60s Sleepy Cat Warning Window
 */
export class WellnessService {
  private readonly filePath: string;
  private config: WellnessConfig = { ...DEFAULT_WELLNESS_CONFIG };
  private todayDate: string = todayKey();
  private todayBreaksCompleted = 0;

  private eyePhase: EyeCarePhase = "idle";
  private eyeRemainingSec = 0;
  private eyeTotalSec = 0;
  private eyePreviewOnly = false;
  private savedBeforePreview: { phase: EyeCarePhase; remainingSec: number; totalSec: number } | null = null;
  private preBreakNotified = false;

  private shutdown: ShutdownState = emptyShutdown();
  private osShutdownArmed = false;

  private breakWindows: BrowserWindow[] = [];
  private shutdownWindow: BrowserWindow | null = null;
  private tickTimer: NodeJS.Timeout | null = null;

  constructor(private readonly host: WellnessHost) {
    this.filePath = path.join(host.roamingDir, "wellness.json");
    this.loadFromDisk();
    if (!host.testMode && this.config.eyeEnabled) {
      this.startWorkCycle(false);
    }
    if (!host.testMode) {
      this.tickTimer = setInterval(() => this.tick(), 1000);
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<PersistedWellness>;
      this.config = sanitizeWellnessConfig(raw.config, DEFAULT_WELLNESS_CONFIG);
      const today = todayKey();
      if (raw.todayDate === today && typeof raw.todayBreaksCompleted === "number") {
        this.todayDate = today;
        this.todayBreaksCompleted = Math.max(0, Math.min(200, Math.floor(raw.todayBreaksCompleted)));
      }
    } catch {
      this.config = { ...DEFAULT_WELLNESS_CONFIG };
    }
  }

  private saveToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const data: PersistedWellness = {
        config: this.config,
        todayDate: this.todayDate,
        todayBreaksCompleted: this.todayBreaksCompleted,
      };
      fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2), "utf8");
    } catch (e) {
      this.host.log?.("warn", "wellness", "save failed", { error: String(e) });
    }
  }

  private rollTodayCounter(): void {
    const today = todayKey();
    if (this.todayDate !== today) {
      this.todayDate = today;
      this.todayBreaksCompleted = 0;
    }
  }

  status(): WellnessStatus {
    this.rollTodayCounter();
    return {
      config: { ...this.config },
      eyePhase: this.eyePhase,
      eyeRemainingSec: Math.max(0, Math.ceil(this.eyeRemainingSec)),
      eyeTotalSec: Math.max(0, Math.ceil(this.eyeTotalSec)),
      eyePreviewOnly: this.eyePreviewOnly,
      todayBreaksCompleted: this.todayBreaksCompleted,
      shutdown: { ...this.shutdown },
    };
  }

  /** Used by ipcMain security guard so overlay windows can ONLY invoke the 5 safe wellness overlay actions. */
  isOverlayWebContents(wc: WebContents): boolean {
    if (this.shutdownWindow && !this.shutdownWindow.isDestroyed() && this.shutdownWindow.webContents === wc) {
      return true;
    }
    return this.breakWindows.some((w) => !w.isDestroyed() && w.webContents === wc);
  }

  private broadcast(): void {
    const snap = this.status();
    this.host.emit("wellness", snap);
    const batch = [{ type: "wellness", payload: snap, rev: Date.now() }];
    for (const w of this.breakWindows) {
      if (!w.isDestroyed()) {
        try {
          w.webContents.send("muse:events", batch);
        } catch {
          /* ignore closing window */
        }
      }
    }
    if (this.shutdownWindow && !this.shutdownWindow.isDestroyed()) {
      try {
        this.shutdownWindow.webContents.send("muse:events", batch);
      } catch {
        /* ignore */
      }
    }
  }

  private startWorkCycle(emitUpdate = true): void {
    const total = this.config.workMinutes * 60;
    this.eyePhase = "working";
    this.eyeTotalSec = total;
    this.eyeRemainingSec = total;
    this.eyePreviewOnly = false;
    this.preBreakNotified = false;
    if (emitUpdate) this.broadcast();
  }

  updateConfig(patch: Partial<WellnessConfig>): WellnessStatus {
    const wasEnabled = this.config.eyeEnabled;
    const prevWork = this.config.workMinutes;
    this.config = sanitizeWellnessConfig(patch, this.config);
    this.saveToDisk();

    if (this.config.eyeEnabled && (!wasEnabled || this.eyePhase === "idle")) {
      this.startWorkCycle(false);
    } else if (!this.config.eyeEnabled && wasEnabled) {
      this.closeBreakOverlays();
      this.eyePhase = "idle";
      this.eyeRemainingSec = 0;
      this.eyeTotalSec = 0;
      this.eyePreviewOnly = false;
      this.savedBeforePreview = null;
    } else if (this.config.eyeEnabled && prevWork !== this.config.workMinutes && (this.eyePhase === "working" || this.eyePhase === "pre_break")) {
      this.startWorkCycle(false);
    }
    this.broadcast();
    return this.status();
  }

  pauseEye(): WellnessStatus {
    if (this.eyePhase === "working" || this.eyePhase === "pre_break") {
      this.eyePhase = "paused";
      this.broadcast();
    }
    return this.status();
  }

  resumeEye(): WellnessStatus {
    if (this.eyePhase === "paused") {
      this.eyePhase = this.config.warnBeforeSec > 0 && this.eyeRemainingSec <= this.config.warnBeforeSec ? "pre_break" : "working";
      this.broadcast();
    } else if (this.eyePhase === "idle") {
      this.config.eyeEnabled = true;
      this.saveToDisk();
      this.startWorkCycle(true);
    }
    return this.status();
  }

  resetEye(): WellnessStatus {
    this.closeBreakOverlays();
    this.savedBeforePreview = null;
    if (this.config.eyeEnabled) {
      this.startWorkCycle(true);
    } else {
      this.eyePhase = "idle";
      this.eyeRemainingSec = 0;
      this.eyeTotalSec = 0;
      this.broadcast();
    }
    return this.status();
  }

  triggerBreakNow(previewOnly = false): WellnessStatus {
    if (this.eyePhase === "breaking") {
      this.focusBreakOverlays();
      return this.status();
    }
    if (previewOnly) {
      this.savedBeforePreview = {
        phase: this.eyePhase,
        remainingSec: this.eyeRemainingSec,
        totalSec: this.eyeTotalSec,
      };
    } else {
      this.savedBeforePreview = null;
    }
    this.eyePreviewOnly = previewOnly;
    this.eyePhase = "breaking";
    this.eyeTotalSec = previewOnly ? Math.min(this.config.breakSeconds, 60) : this.config.breakSeconds;
    this.eyeRemainingSec = this.eyeTotalSec;
    this.preBreakNotified = false;
    this.openBreakOverlays();
    this.broadcast();
    return this.status();
  }

  snoozeBreak(minutes = 5): WellnessStatus {
    const mins = clampInt(minutes, 1, 30, 5);
    this.closeBreakOverlays();
    this.eyePreviewOnly = false;
    this.savedBeforePreview = null;
    this.config.eyeEnabled = true;
    this.saveToDisk();
    this.eyePhase = "working";
    this.eyeTotalSec = mins * 60;
    this.eyeRemainingSec = mins * 60;
    this.preBreakNotified = false;
    this.broadcast();
    return this.status();
  }

  skipBreak(): WellnessStatus {
    this.closeBreakOverlays();
    if (this.eyePreviewOnly && this.savedBeforePreview) {
      const prev = this.savedBeforePreview;
      this.savedBeforePreview = null;
      this.eyePreviewOnly = false;
      this.eyePhase = prev.phase;
      this.eyeRemainingSec = prev.remainingSec;
      this.eyeTotalSec = prev.totalSec;
      this.broadcast();
      return this.status();
    }
    this.eyePreviewOnly = false;
    this.savedBeforePreview = null;
    if (this.config.eyeEnabled) {
      this.startWorkCycle(true);
    } else {
      this.eyePhase = "idle";
      this.eyeRemainingSec = 0;
      this.eyeTotalSec = 0;
      this.broadcast();
    }
    return this.status();
  }

  // ------------------------------------------------------------------ Full-Screen Running Cat Overlays

  private openBreakOverlays(): void {
    this.closeBreakOverlays();
    if (this.host.testMode) return;
    const displays = this.config.multiDisplay ? screen.getAllDisplays() : [screen.getPrimaryDisplay()];
    const url = `${this.host.baseUrl}?overlay=break#lang=${getLocale()}`;
    const winIcon = process.platform === "win32" ? nativeImage.createFromPath(this.host.iconPath) : undefined;
    for (let i = 0; i < displays.length; i++) {
      const d = displays[i]!;
      const win = new BrowserWindow({
        x: d.bounds.x,
        y: d.bounds.y,
        width: d.bounds.width,
        height: d.bounds.height,
        frame: false,
        fullscreen: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        movable: false,
        resizable: false,
        backgroundColor: this.config.catTheme === "white_starry" ? "#0d1324" : this.config.catTheme === "tuxedo_cloud" ? "#1d1830" : "#13221d",
        icon: this.host.iconPath,
        webPreferences: {
          preload: this.host.preloadPath,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          spellcheck: false,
          webSecurity: true,
        },
      });
      if (winIcon && !winIcon.isEmpty()) {
        try {
          win.setIcon(winIcon);
        } catch {
          /* ignore */
        }
      }
      win.setMenu(null);
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.on("closed", () => {
        this.breakWindows = this.breakWindows.filter((w) => w !== win);
        // If user closed overlay via Alt+F4 while still in breaking phase, cleanly exit break
        if (this.breakWindows.length === 0 && this.eyePhase === "breaking") {
          this.skipBreak();
        }
      });
      this.breakWindows.push(win);
      void win.loadURL(url);
    }
  }

  private focusBreakOverlays(): void {
    for (const w of this.breakWindows) {
      if (!w.isDestroyed()) {
        w.show();
        w.focus();
      }
    }
  }

  private closeBreakOverlays(): void {
    const wins = [...this.breakWindows];
    this.breakWindows = [];
    for (const w of wins) {
      if (!w.isDestroyed()) {
        w.removeAllListeners("closed");
        w.destroy();
      }
    }
  }

  // ------------------------------------------------------------------ Safe Scheduled Shutdown / Sleep / Lock

  scheduleShutdown(input: {
    action: PowerAction;
    mode: ShutdownMode;
    minutes?: number;
    clockTime?: string;
    waitForJobs?: boolean;
  }): WellnessStatus {
    const action: PowerAction = VALID_POWER_ACTIONS.has(input.action) ? input.action : "shutdown";
    const mode: ShutdownMode = input.mode === "clock" ? "clock" : "countdown";
    const now = Date.now();
    let targetAt: number | null = null;
    let clockTime: string | null = null;
    if (mode === "clock") {
      clockTime = String(input.clockTime ?? "").trim();
      targetAt = computeNextClockTarget(clockTime, now);
      if (!targetAt) throw new CommandError(getLocale() === "zh" ? "请输入有效时间（如 23:30）" : "Invalid time format (use HH:MM)", "validation");
    } else {
      const mins = clampInt(input.minutes, 1, 720, 60);
      targetAt = now + mins * 60_000;
    }

    this.abortOsShutdownIfArmed();
    this.closeShutdownWarning();
    this.shutdown = {
      active: true,
      action,
      mode,
      targetAt,
      clockTime,
      waitForJobs: Boolean(input.waitForJobs),
      waitingForJobsCount: 0,
      inFinalCountdown: false,
      remainingSec: Math.max(1, Math.ceil((targetAt - now) / 1000)),
      previewOnly: false,
    };
    this.host.log?.("info", "wellness", "scheduled power action", {
      action,
      mode,
      targetAt,
      waitForJobs: this.shutdown.waitForJobs,
    });
    this.broadcast();
    return this.status();
  }

  previewShutdownWarning(action: PowerAction = "shutdown"): WellnessStatus {
    if (this.shutdown.active && !this.shutdown.previewOnly) {
      throw new CommandError(
        getLocale() === "zh" ? "当前已有真实定时关机任务，请先取消后再预览提醒窗" : "Cancel active scheduled shutdown before previewing",
        "conflict",
      );
    }
    const now = Date.now();
    this.shutdown = {
      active: true,
      action: VALID_POWER_ACTIONS.has(action) ? action : "shutdown",
      mode: "countdown",
      targetAt: now + 60_000,
      clockTime: null,
      waitForJobs: false,
      waitingForJobsCount: 0,
      inFinalCountdown: true,
      remainingSec: 60,
      previewOnly: true,
    };
    this.openShutdownWarning();
    this.broadcast();
    return this.status();
  }

  cancelShutdown(): WellnessStatus {
    this.abortOsShutdownIfArmed();
    this.closeShutdownWarning();
    this.shutdown = emptyShutdown();
    this.host.log?.("info", "wellness", "power schedule cancelled");
    this.broadcast();
    return this.status();
  }

  delayShutdown(extraMinutes = 15): WellnessStatus {
    if (!this.shutdown.active) return this.status();
    if (this.shutdown.previewOnly) return this.cancelShutdown();
    const mins = clampInt(extraMinutes, 5, 180, 15);
    this.abortOsShutdownIfArmed();
    this.closeShutdownWarning();
    const now = Date.now();
    const base = Math.max(now, this.shutdown.targetAt ?? now);
    this.shutdown.targetAt = base + mins * 60_000;
    this.shutdown.inFinalCountdown = false;
    this.shutdown.remainingSec = Math.ceil((this.shutdown.targetAt - now) / 1000);
    this.host.log?.("info", "wellness", "power schedule delayed", { extraMinutes: mins });
    this.broadcast();
    return this.status();
  }

  private openShutdownWarning(): void {
    if (this.host.testMode) return;
    if (this.shutdownWindow && !this.shutdownWindow.isDestroyed()) {
      this.shutdownWindow.show();
      this.shutdownWindow.focus();
      return;
    }
    const url = `${this.host.baseUrl}?overlay=shutdown#lang=${getLocale()}`;
    const win = new BrowserWindow({
      width: 480,
      height: 410,
      resizable: false,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      frame: false,
      transparent: false,
      backgroundColor: "#141824",
      title: `${BRAND.name} — Shutdown Countdown`,
      icon: this.host.iconPath,
      webPreferences: {
        preload: this.host.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        webSecurity: true,
      },
    });
    win.setMenu(null);
    win.setAlwaysOnTop(true, "screen-saver");
    win.center();
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => {
      this.shutdownWindow = null;
      if (this.shutdown.previewOnly) {
        this.shutdown = emptyShutdown();
        this.broadcast();
      }
    });
    this.shutdownWindow = win;
    void win.loadURL(url);
  }

  private closeShutdownWarning(): void {
    if (this.shutdownWindow && !this.shutdownWindow.isDestroyed()) {
      this.shutdownWindow.removeAllListeners("closed");
      this.shutdownWindow.destroy();
    }
    this.shutdownWindow = null;
  }

  private armWindowsShutdown60s(): void {
    if (this.host.testMode || this.shutdown.previewOnly || this.osShutdownArmed) return;
    if (process.platform !== "win32") return;
    this.osShutdownArmed = true;
    const msg =
      getLocale() === "zh"
        ? "New-muse 定时关机：60 秒后将关闭电脑，可在 New-muse 弹窗中随时取消。"
        : "New-muse scheduled shutdown in 60 seconds. Cancel anytime in New-muse.";
    execFile("shutdown.exe", ["/s", "/t", "60", "/c", msg], { windowsHide: true }, (err) => {
      if (err) {
        this.osShutdownArmed = false;
        this.host.log?.("warn", "wellness", "shutdown.exe /s failed", { error: String(err) });
      }
    });
  }

  private abortOsShutdownIfArmed(): void {
    if (!this.osShutdownArmed) return;
    this.osShutdownArmed = false;
    if (this.host.testMode || process.platform !== "win32") return;
    execFile("shutdown.exe", ["/a"], { windowsHide: true }, () => undefined);
  }

  private executeFinalPowerAction(action: PowerAction): void {
    if (this.host.testMode || this.shutdown.previewOnly) return;
    this.host.log?.("info", "wellness", "executing scheduled power action", { action });
    if (process.platform === "win32") {
      if (action === "shutdown") {
        if (!this.osShutdownArmed) {
          execFile("shutdown.exe", ["/s", "/t", "5"], { windowsHide: true }, () => undefined);
        }
      } else if (action === "sleep") {
        execFile("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"], { windowsHide: true }, () => undefined);
      } else if (action === "lock") {
        execFile("rundll32.exe", ["user32.dll,LockWorkStation"], { windowsHide: true }, () => undefined);
      }
    } else if (process.platform === "darwin") {
      if (action === "lock") execFile("pmset", ["displaysleepnow"], () => undefined);
      else if (action === "sleep") execFile("pmset", ["sleepnow"], () => undefined);
    } else {
      if (action === "lock") execFile("loginctl", ["lock-session"], () => undefined);
      else if (action === "sleep") execFile("systemctl", ["suspend"], () => undefined);
    }
  }

  // ------------------------------------------------------------------ 1-Second Heartbeat Loop

  private tick(): void {
    let changed = false;
    this.rollTodayCounter();

    // 1. Eye-care break timer
    if (this.eyePhase === "working" || this.eyePhase === "pre_break") {
      this.eyeRemainingSec = Math.max(0, this.eyeRemainingSec - 1);
      changed = true;
      if (this.config.warnBeforeSec > 0 && this.eyeRemainingSec <= this.config.warnBeforeSec && this.eyeRemainingSec > 0) {
        if (this.eyePhase !== "pre_break") {
          this.eyePhase = "pre_break";
          if (!this.preBreakNotified) {
            this.preBreakNotified = true;
            const isZh = getLocale() === "zh";
            this.host.notify?.(
              isZh ? "🐱 小猫护眼提醒" : "🐱 Eye-Care Break Soon",
              isZh
                ? `${this.eyeRemainingSec} 秒后将开启全屏护眼休息，准备好放松眼睛吧！`
                : `Full-screen eye-care rest starts in ${this.eyeRemainingSec}s.`,
              "/tools",
            );
          }
        }
      }
      if (this.eyeRemainingSec <= 0) {
        this.eyePhase = "breaking";
        this.eyePreviewOnly = false;
        this.eyeTotalSec = this.config.breakSeconds;
        this.eyeRemainingSec = this.config.breakSeconds;
        this.preBreakNotified = false;
        this.openBreakOverlays();
      }
    } else if (this.eyePhase === "breaking") {
      this.eyeRemainingSec = Math.max(0, this.eyeRemainingSec - 1);
      changed = true;
      if (this.eyeRemainingSec <= 0) {
        this.closeBreakOverlays();
        if (this.eyePreviewOnly && this.savedBeforePreview) {
          const prev = this.savedBeforePreview;
          this.savedBeforePreview = null;
          this.eyePreviewOnly = false;
          this.eyePhase = prev.phase;
          this.eyeRemainingSec = prev.remainingSec;
          this.eyeTotalSec = prev.totalSec;
        } else {
          this.todayBreaksCompleted += 1;
          this.saveToDisk();
          this.eyePreviewOnly = false;
          if (this.config.eyeEnabled) {
            this.startWorkCycle(false);
          } else {
            this.eyePhase = "idle";
            this.eyeRemainingSec = 0;
            this.eyeTotalSec = 0;
          }
        }
      }
    }

    // 2. Scheduled shutdown / sleep / lock timer
    if (this.shutdown.active && this.shutdown.targetAt !== null) {
      const now = Date.now();
      const rem = Math.max(0, Math.ceil((this.shutdown.targetAt - now) / 1000));
      const inFlight = this.shutdown.waitForJobs && !this.shutdown.previewOnly ? this.host.inFlightJobs() : 0;
      this.shutdown.waitingForJobsCount = inFlight;

      if (rem <= 60 && !this.shutdown.inFinalCountdown) {
        if (inFlight > 0) {
          // Hold targetAt 61s ahead until AI tasks complete
          this.shutdown.targetAt = now + 61_000;
          this.shutdown.remainingSec = 61;
          changed = true;
        } else {
          this.shutdown.inFinalCountdown = true;
          this.shutdown.remainingSec = rem;
          this.openShutdownWarning();
          if (this.shutdown.action === "shutdown") {
            this.armWindowsShutdown60s();
          }
          changed = true;
        }
      } else {
        this.shutdown.remainingSec = rem;
        changed = true;
        if (rem <= 0) {
          const act = this.shutdown.action;
          const isPreview = Boolean(this.shutdown.previewOnly);
          this.closeShutdownWarning();
          this.shutdown = emptyShutdown();
          if (!isPreview) {
            this.executeFinalPowerAction(act);
          }
        }
      }
    }

    if (changed) this.broadcast();
  }

  dispose(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.closeBreakOverlays();
    this.closeShutdownWarning();
  }
}
