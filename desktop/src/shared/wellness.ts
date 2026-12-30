// Build 6.18 (v1.0.24) — Eye-Care Break Timer, Running Cat Full-Screen Saver, Warm Filter & Safe Scheduled Shutdown.
// Pure TypeScript: zero Node/Electron/DOM imports so main, renderer and Vitest share identical rules.

export type CatBreakTheme = "orange_meadow" | "white_starry" | "tuxedo_cloud";
export type WarmFilterLevel = "off" | "mild" | "medium" | "strong";
export type EyeCarePhase = "idle" | "working" | "pre_break" | "breaking" | "paused";
export type PowerAction = "shutdown" | "sleep" | "lock";
export type ShutdownMode = "countdown" | "clock";

export interface WellnessConfig {
  /** Eye-care timer active on app launch / currently enabled. */
  eyeEnabled: boolean;
  /** Work interval in minutes before each eye-care break (5..120). */
  workMinutes: number;
  /** Break duration in seconds (15..900, e.g. 300 = 5 minutes). */
  breakSeconds: number;
  /** Seconds before break to show gentle pre-break warning (0, 30, or 60). */
  warnBeforeSec: number;
  /** Running cat theme shown on the full-screen eye-care overlay. */
  catTheme: CatBreakTheme;
  /** When true, skipping a break early requires holding the button for 2 seconds to prevent reflex clicks. */
  strictHoldExit: boolean;
  /** Cover all connected displays during full-screen eye-care break. */
  multiDisplay: boolean;
  /** Optional gentle warm low-blue-light overlay inside the New-muse desktop window. */
  warmFilter: WarmFilterLevel;
}

export interface ShutdownState {
  active: boolean;
  action: PowerAction;
  mode: ShutdownMode;
  /** Epoch ms when the scheduled action is set to fire (null if inactive). */
  targetAt: number | null;
  /** Optional human-readable clock string such as "23:30" when mode === "clock". */
  clockTime: string | null;
  /** Wait until all active Muse & External AI jobs finish before entering the final 60s countdown. */
  waitForJobs: boolean;
  /** Number of active AI jobs currently delaying the final countdown. */
  waitingForJobsCount: number;
  /** True during the final <= 60s window when the top-most sleepy-cat warning overlay is active. */
  inFinalCountdown: boolean;
  /** Remaining seconds until execution (0 when inactive). */
  remainingSec: number;
  /** True when user clicked "Preview 60s warning" (dry-run; never executes OS power action!). */
  previewOnly?: boolean;
}

export interface WellnessStatus {
  config: WellnessConfig;
  eyePhase: EyeCarePhase;
  eyeRemainingSec: number;
  eyeTotalSec: number;
  /** True when the current full-screen break overlay is a manual preview (does not alter work timer). */
  eyePreviewOnly: boolean;
  todayBreaksCompleted: number;
  shutdown: ShutdownState;
}

export interface EyeCarePreset {
  id: string;
  workMinutes: number;
  breakSeconds: number;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const EYE_CARE_PRESETS: readonly EyeCarePreset[] = [
  {
    id: "20-5",
    workMinutes: 20,
    breakSeconds: 300,
    labelZh: "20 分钟工作 · 休息 5 分钟",
    labelEn: "20m Work · 5m Break",
    descZh: "高频护眼模式，适合长时间盯屏剪辑与写文案",
    descEn: "Frequent eye protection for long editing & writing sessions",
  },
  {
    id: "40-5",
    workMinutes: 40,
    breakSeconds: 300,
    labelZh: "40 分钟工作 · 休息 5 分钟",
    labelEn: "40m Work · 5m Break",
    descZh: "深度专注模式，完整做完一段再起来远眺放松",
    descEn: "Deep focus blocks with a full 5-minute cat rest screen",
  },
  {
    id: "20-20-20",
    workMinutes: 20,
    breakSeconds: 20,
    labelZh: "20-20-20 护眼法则 (20 秒)",
    labelEn: "20-20-20 Rule (20s Look Away)",
    descZh: "眼科医生推荐：每 20 分钟向 6 米外远眺 20 秒",
    descEn: "Optometrist standard: every 20 min look 20 ft away for 20 sec",
  },
  {
    id: "50-10",
    workMinutes: 50,
    breakSeconds: 600,
    labelZh: "50 分钟专注 · 休息 10 分钟",
    labelEn: "50m Focus · 10m Rest",
    descZh: "长周期节奏，每小时起身喝水走动伸展肩颈",
    descEn: "Hourly stretch, hydrate and eye relaxation rhythm",
  },
];

export const CAT_THEMES: readonly {
  id: CatBreakTheme;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
}[] = [
  {
    id: "orange_meadow",
    nameZh: "草地奔跑小橘猫",
    nameEn: "Meadow Orange Cat",
    descZh: "柔软草坡、白云微风与追着小星星跑的小橘猫",
    descEn: "Breezy green meadow with a cheerful tabby chasing stars",
  },
  {
    id: "white_starry",
    nameZh: "星空追月小白猫",
    nameEn: "Starry Night White Cat",
    descZh: "深邃护眼夜空、弯弯小月亮与银河星尘小白猫",
    descEn: "Calm midnight sky with a glowing crescent moon & white kitten",
  },
  {
    id: "tuxedo_cloud",
    nameZh: "云端漫步小奶牛",
    nameEn: "Cloudberry Tuxedo Cat",
    descZh: "晚霞暖云与戴着金色小铃铛的软萌小奶牛猫",
    descEn: "Warm sunset clouds with a cozy tuxedo cat & golden bell",
  },
];

export const WARM_FILTER_STYLE: Record<WarmFilterLevel, { opacity: number; tint: string; labelZh: string; labelEn: string }> = {
  off: { opacity: 0, tint: "transparent", labelZh: "关闭", labelEn: "Off" },
  mild: { opacity: 0.08, tint: "#ffb84d", labelZh: "轻柔暖纸", labelEn: "Mild" },
  medium: { opacity: 0.15, tint: "#ff9d2e", labelZh: "舒适护眼", labelEn: "Medium" },
  strong: { opacity: 0.24, tint: "#ff851b", labelZh: "深度低蓝光", labelEn: "Strong" },
};

export const VALID_CAT_THEMES = new Set<CatBreakTheme>(["orange_meadow", "white_starry", "tuxedo_cloud"]);
export const VALID_WARM_FILTERS = new Set<WarmFilterLevel>(["off", "mild", "medium", "strong"]);
export const VALID_POWER_ACTIONS = new Set<PowerAction>(["shutdown", "sleep", "lock"]);

export const DEFAULT_WELLNESS_CONFIG: WellnessConfig = {
  eyeEnabled: false,
  workMinutes: 20,
  breakSeconds: 300,
  warnBeforeSec: 30,
  catTheme: "orange_meadow",
  strictHoldExit: false,
  multiDisplay: true,
  warmFilter: "off",
};

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function sanitizeWellnessConfig(raw: unknown, base: WellnessConfig = DEFAULT_WELLNESS_CONFIG): WellnessConfig {
  if (!raw || typeof raw !== "object") return { ...base };
  const r = raw as Record<string, unknown>;
  const warnRaw = r.warnBeforeSec !== undefined ? clampInt(r.warnBeforeSec, 0, 120, base.warnBeforeSec) : base.warnBeforeSec;
  const warnBeforeSec = warnRaw === 0 ? 0 : warnRaw >= 45 ? 60 : 30;
  return {
    eyeEnabled: typeof r.eyeEnabled === "boolean" ? r.eyeEnabled : base.eyeEnabled,
    workMinutes: r.workMinutes !== undefined ? clampInt(r.workMinutes, 5, 120, base.workMinutes) : base.workMinutes,
    breakSeconds: r.breakSeconds !== undefined ? clampInt(r.breakSeconds, 15, 900, base.breakSeconds) : base.breakSeconds,
    warnBeforeSec,
    catTheme: VALID_CAT_THEMES.has(r.catTheme as CatBreakTheme) ? (r.catTheme as CatBreakTheme) : base.catTheme,
    strictHoldExit: typeof r.strictHoldExit === "boolean" ? r.strictHoldExit : base.strictHoldExit,
    multiDisplay: typeof r.multiDisplay === "boolean" ? r.multiDisplay : base.multiDisplay,
    warmFilter: VALID_WARM_FILTERS.has(r.warmFilter as WarmFilterLevel) ? (r.warmFilter as WarmFilterLevel) : base.warmFilter,
  };
}

/**
 * Computes the next upcoming epoch timestamp for an "HH:MM" 24-hour local clock time.
 * If that clock time has already passed today (or is <= 60s away), rolls cleanly to tomorrow.
 */
export function computeNextClockTarget(hhmm: string, nowMs: number): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const d = new Date(nowMs);
  d.setHours(hh, mm, 0, 0);
  if (d.getTime() <= nowMs + 60_000) {
    d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

export function formatWellnessCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export const EYE_REST_TIPS_ZH: readonly string[] = [
  "眺望 6 米外的窗外远方，让眼睛睫状肌彻底放松一下吧",
  "轻柔地多眨几次眼，给眼表补充一层天然泪膜",
  "起身喝口温水，顺时针和逆时针慢慢转动肩膀",
  "闭上眼睛深呼吸 5 秒，把刚才忙碌的思绪先放下",
  "看看小猫跑呀跑，工作重要，你的健康更重要",
];

export const EYE_REST_TIPS_EN: readonly string[] = [
  "Look out at something 20 feet away to relax your focus muscles.",
  "Blink gently a few times to refresh your eyes.",
  "Stand up, take a sip of warm water, and roll your shoulders.",
  "Close your eyes for a slow deep breath — work can wait 5 minutes.",
  "Watch the little cat run — your wellbeing comes first.",
];

export const WELLNESS_OVERLAY_ALLOWED_COMMANDS: ReadonlySet<string> = new Set([
  "wellness.status",
  "wellness.skipBreak",
  "wellness.snoozeBreak",
  "wellness.cancelShutdown",
  "wellness.delayShutdown",
]);
