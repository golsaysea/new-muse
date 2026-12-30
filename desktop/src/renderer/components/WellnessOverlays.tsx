import { Clock3, Moon, Power, ShieldAlert, SkipForward, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getLocale } from "@shared/i18n";
import {
  EYE_REST_TIPS_EN,
  EYE_REST_TIPS_ZH,
  formatWellnessCountdown,
  WARM_FILTER_STYLE,
  type CatBreakTheme,
  type WellnessStatus,
} from "@shared/wellness";
import { call, hasBridge } from "../lib/api";
import { cx } from "../lib/ui";
import { CuteCatFaceIcon, RunningCatScene, SleepyCatSvg } from "./CuteWellnessIcons";

const THEME_BG: Record<CatBreakTheme, string> = {
  orange_meadow:
    "bg-[radial-gradient(circle_at_50%_20%,rgba(64,145,108,0.34),transparent_60%),linear-gradient(180deg,#11201c_0%,#152922_52%,#1c362c_100%)]",
  white_starry:
    "bg-[radial-gradient(circle_at_75%_18%,rgba(125,211,252,0.22),transparent_55%),linear-gradient(180deg,#0b1020_0%,#121b33_55%,#1a2542_100%)]",
  tuxedo_cloud:
    "bg-[radial-gradient(circle_at_50%_20%,rgba(244,114,182,0.22),transparent_58%),linear-gradient(180deg,#1a142c_0%,#261d40_55%,#342554_100%)]",
};

function useOverlayWellness(): WellnessStatus | null {
  const [st, setSt] = useState<WellnessStatus | null>(null);
  useEffect(() => {
    if (!hasBridge()) return;
    let alive = true;
    void call<WellnessStatus>("wellness.status", {}, { quiet: true })
      .then((res) => {
        if (alive && res) setSt(res);
      })
      .catch(() => undefined);
    const off = window.muse.onEvents((batch) => {
      for (const item of batch) {
        if (item.type === "wellness" && item.payload) {
          setSt(item.payload as WellnessStatus);
        }
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, []);
  return st;
}

/**
 * Full-Screen Running Cat Eye-Care Rest Screen (rendered in dedicated top-most fullscreen Electron windows at ?overlay=break).
 */
export function BreakOverlayApp() {
  const st = useOverlayWellness();
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const tips = isZh ? EYE_REST_TIPS_ZH : EYE_REST_TIPS_EN;
  const [tipIdx, setTipIdx] = useState(0);
  const [holdPct, setHoldPct] = useState(0);
  const holdTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setTipIdx((n) => (n + 1) % tips.length), 9000);
    return () => window.clearInterval(id);
  }, [tips.length]);

  const stopHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setHoldPct(0);
  };

  useEffect(() => () => stopHold(), []);

  const theme: CatBreakTheme = st?.config.catTheme ?? "orange_meadow";
  const strictHold = Boolean(st?.config.strictHoldExit) && !st?.eyePreviewOnly;
  const rem = st?.eyeRemainingSec ?? 300;
  const total = Math.max(1, st?.eyeTotalSec ?? 300);
  const progress = Math.max(0, Math.min(100, ((total - rem) / total) * 100));

  const doSkip = () => {
    stopHold();
    void call("wellness.skipBreak", {}, { quiet: true }).catch(() => undefined);
  };

  const doSnooze = () => {
    stopHold();
    void call("wellness.snoozeBreak", { minutes: 5 }, { quiet: true }).catch(() => undefined);
  };

  const startHoldSkip = () => {
    if (!strictHold) {
      doSkip();
      return;
    }
    stopHold();
    const started = Date.now();
    holdTimerRef.current = window.setInterval(() => {
      const pct = Math.min(100, Math.round(((Date.now() - started) / 2000) * 100));
      setHoldPct(pct);
      if (pct >= 100) {
        doSkip();
      }
    }, 40);
  };

  return (
    <div
      className={cx(
        "relative flex h-screen w-screen flex-col items-center justify-center overflow-hidden px-8 text-white select-none",
        THEME_BG[theme],
      )}
    >
      {/* Ambient soft breathing halo */}
      <div
        aria-hidden
        className="anim-breathe-ring pointer-events-none absolute size-[520px] rounded-full bg-amber-200/8 blur-3xl"
      />

      <div className="relative z-10 flex w-full max-w-2xl flex-col items-center text-center">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-1.5 text-xs font-medium text-amber-100 backdrop-blur-md">
          <Sparkles className="size-3.5 text-amber-300" />
          <span>
            {st?.eyePreviewOnly
              ? L("小猫护眼护屏预览模式 · 点击下方即可随时退出", "Eye-Care Cat Saver Preview · Click below anytime to exit")
              : L("护眼休息时间到了 · 让双眼和大脑歇一会儿吧", "Time for an Eye-Care Break · Relax your eyes")}
          </span>
        </div>

        {/* Animated running kitten scene */}
        <RunningCatScene theme={theme} />

        {/* Calm large countdown */}
        <div className="mt-4 font-mono text-6xl font-bold tracking-wider text-white drop-shadow-sm sm:text-7xl">
          {formatWellnessCountdown(rem)}
        </div>

        {/* Progress bar */}
        <div className="mt-4 h-2 w-72 overflow-hidden rounded-full bg-white/15">
          <div
            className="h-full rounded-full bg-gradient-to-r from-amber-300 via-emerald-300 to-sky-300 transition-[width] duration-700"
            style={{ width: `${progress}%` }}
          />
        </div>

        {/* Gentle rotating rest tip */}
        <p className="mt-5 max-w-lg text-base leading-relaxed text-white/85">
          {tips[tipIdx]}
        </p>

        {/* Action controls */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          {!st?.eyePreviewOnly && (
            <button
              type="button"
              onClick={doSnooze}
              className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/12 px-5 py-2.5 text-sm font-medium text-white backdrop-blur-md transition hover:bg-white/22"
            >
              <Clock3 className="size-4 text-amber-300" />
              {L("推迟 5 分钟再提醒", "Snooze 5 Min")}
            </button>
          )}

          <button
            type="button"
            onMouseDown={strictHold ? startHoldSkip : undefined}
            onMouseUp={strictHold ? stopHold : undefined}
            onMouseLeave={strictHold ? stopHold : undefined}
            onClick={strictHold ? undefined : doSkip}
            className="relative inline-flex items-center gap-2 overflow-hidden rounded-full border border-white/20 bg-white/10 px-5 py-2.5 text-sm font-medium text-white/90 backdrop-blur-md transition hover:bg-white/20"
          >
            {strictHold && holdPct > 0 && (
              <span
                className="pointer-events-none absolute inset-y-0 left-0 bg-emerald-400/35"
                style={{ width: `${holdPct}%` }}
              />
            )}
            <SkipForward className="relative z-10 size-4" />
            <span className="relative z-10">
              {st?.eyePreviewOnly
                ? L("关闭预览，返回工作", "Close Preview")
                : strictHold
                  ? L("按住 2 秒提前结束休息", "Hold 2s to Skip Break")
                  : L("跳过本次休息", "Skip Break")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Top-most 60-Second Sleepy Cat Scheduled Shutdown / Sleep / Lock Warning Window (?overlay=shutdown).
 */
export function ShutdownWarningApp() {
  const st = useOverlayWellness();
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);

  const sd = st?.shutdown;
  const action = sd?.action ?? "shutdown";
  const rem = sd?.remainingSec ?? 60;
  const isPreview = Boolean(sd?.previewOnly);

  const actionTitle =
    action === "sleep"
      ? L("电脑即将进入睡眠待机", "Computer Entering Sleep Soon")
      : action === "lock"
        ? L("电脑即将自动锁屏", "Screen Locking Soon")
        : L("电脑即将定时关机，早点休息哦", "Scheduled Shutdown Soon — Time to Rest");

  return (
    <div className="flex h-screen w-screen flex-col items-center justify-between bg-gradient-to-b from-[#131829] via-[#1a2238] to-[#121624] p-6 text-center text-white select-none">
      <div className="flex w-full items-center justify-between">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-200">
          <Moon className="size-3.5" />
          {isPreview ? L("试看预览 · 不会真实关机", "Preview Only · Safe Dry-Run") : L("New-muse 定时关机助手", "New-muse Sleep & Power Helper")}
        </span>
        <button
          type="button"
          onClick={() => void call("wellness.cancelShutdown", {}, { quiet: true })}
          className="rounded-lg p-1 text-white/60 hover:bg-white/10 hover:text-white"
          title={L("取消并关闭", "Cancel & Close")}
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex flex-col items-center">
        <SleepyCatSvg className="h-28 w-40" />
        <h1 className="mt-1 text-lg font-bold text-white">{actionTitle}</h1>
        <div className="mt-2 font-mono text-5xl font-extrabold tracking-wider text-amber-300">
          {formatWellnessCountdown(rem)}
        </div>
        <p className="mt-2 max-w-sm text-xs leading-relaxed text-white/75">
          {isPreview
            ? L("这是 60 秒关机前提醒窗预览，倒计时归零后会自动关闭，不会执行关机。", "Preview mode: closes automatically at 00:00 without touching OS power.")
            : L("请确认重要文件已保存。点击下方「取消」可立刻安全终止系统关机。", "Save any open files. Click Cancel below to abort safely anytime.")}
        </p>
      </div>

      <div className="flex w-full items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => void call("wellness.cancelShutdown", {}, { quiet: true })}
          className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-emerald-400"
        >
          <ShieldAlert className="size-4" />
          {isPreview ? L("关闭预览", "Close Preview") : L("立即取消", "Cancel Now")}
        </button>
        {!isPreview && (
          <button
            type="button"
            onClick={() => void call("wellness.delayShutdown", { minutes: 15 }, { quiet: true })}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-sm font-semibold text-white transition hover:bg-white/20"
          >
            <Power className="size-4 text-amber-300" />
            {L("延后 15 分钟", "+15 min")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Gentle bottom-right floating pre-break notice inside the main app during the 30s warning before full-screen cat rest. */
export function WellnessPreBreakBanner({ wellness }: { wellness: WellnessStatus | null }) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  if (!wellness || wellness.eyePhase !== "pre_break") return null;

  return (
    <div className="glass-strong fixed bottom-5 right-5 z-40 flex w-80 items-start gap-3 rounded-2xl border border-amber-400/50 p-3.5 shadow-xl">
      <CuteCatFaceIcon className="mt-0.5 size-9 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-ink">{L("小猫护眼预告", "Eye-Care Break Soon")}</span>
          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-800 dark:text-amber-200">
            {wellness.eyeRemainingSec}s
          </span>
        </div>
        <p className="mt-1 text-xs text-ink-2">
          {L("即将开启全屏小猫护眼休息，准备好眺望远方放松眼睛啦！", "Full-screen cat eye-care rest is about to begin.")}
        </p>
        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void call("wellness.triggerBreakNow", { previewOnly: false }, { quiet: true })}
            className="rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
          >
            {L("现在休息", "Rest Now")}
          </button>
          <button
            type="button"
            onClick={() => void call("wellness.snoozeBreak", { minutes: 5 }, { quiet: true })}
            className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-2 hover:text-ink"
          >
            {L("推迟 5 分钟", "Snooze 5m")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pointer-events-none warm low-blue-light overlay across the New-muse desktop UI. */
export function WarmEyeFilterOverlay({ level }: { level?: WellnessStatus["config"]["warmFilter"] }) {
  const cfg = WARM_FILTER_STYLE[level ?? "off"] ?? WARM_FILTER_STYLE.off;
  if (cfg.opacity <= 0) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[9990] mix-blend-multiply transition-opacity duration-300 dark:mix-blend-soft-light"
      style={{ backgroundColor: cfg.tint, opacity: cfg.opacity }}
    />
  );
}
