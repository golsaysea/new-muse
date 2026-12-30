import {
  CheckCircle2,
  Clock3,
  Eye,
  Lock,
  Moon,
  Pause,
  Play,
  Power,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Timer,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getLocale } from "@shared/i18n";
import {
  CAT_THEMES,
  EYE_CARE_PRESETS,
  formatWellnessCountdown,
  WARM_FILTER_STYLE,
  type CatBreakTheme,
  type PowerAction,
  type ShutdownMode,
  type WarmFilterLevel,
  type WellnessConfig,
  type WellnessStatus,
} from "@shared/wellness";
import {
  CuteCatFaceIcon,
  CuteCatPawIcon,
  CuteSleepMoonIcon,
  CuteWarmEyeIcon,
  RunningCatScene,
} from "../components/CuteWellnessIcons";
import { Confirm } from "../components/Overlay";
import { Button, Pill, SectionTitle, Segmented, Switch } from "../components/ui";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { setWellnessStatus, useWellnessStatus } from "../lib/wellness";

const SHUTDOWN_COUNTDOWN_PRESETS = [
  { mins: 30, zh: "30 分钟", en: "30 min" },
  { mins: 60, zh: "1 小时", en: "1 hour" },
  { mins: 90, zh: "1.5 小时", en: "1.5 hours" },
  { mins: 120, zh: "2 小时", en: "2 hours" },
];

const SHUTDOWN_CLOCK_PRESETS = ["22:30", "23:00", "23:30", "00:00", "00:30"];

export function WellnessTools() {
  const st = useWellnessStatus();
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);

  const [customWork, setCustomWork] = useState(20);
  const [customBreakMin, setCustomBreakMin] = useState(5);

  const [sdMode, setSdMode] = useState<ShutdownMode>("countdown");
  const [sdAction, setSdAction] = useState<PowerAction>("shutdown");
  const [sdMinutes, setSdMinutes] = useState(60);
  const [sdClock, setSdClock] = useState("23:30");
  const [sdWaitJobs, setSdWaitJobs] = useState(true);
  const [confirmSchedule, setConfirmSchedule] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!st) return;
    setCustomWork(st.config.workMinutes);
    setCustomBreakMin(Math.max(1, Math.round(st.config.breakSeconds / 60)));
  }, [st?.config.workMinutes, st?.config.breakSeconds]);

  const updateCfg = async (patch: Partial<WellnessConfig>, toastMsg?: string) => {
    try {
      const next = await call<WellnessStatus>("wellness.updateConfig", patch, { quiet: true });
      if (next) setWellnessStatus(next);
      if (toastMsg) pushToast({ tone: "ok", title: toastMsg }, 2800);
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    }
  };

  const runCmd = async (cmd: string, args: Record<string, unknown> = {}, toastMsg?: string) => {
    try {
      const next = await call<WellnessStatus>(cmd as never, args, { quiet: true });
      if (next) setWellnessStatus(next);
      if (toastMsg) pushToast({ tone: "ok", title: toastMsg }, 3200);
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    }
  };

  const confirmAndScheduleShutdown = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await call<WellnessStatus>(
        "wellness.scheduleShutdown",
        {
          action: sdAction,
          mode: sdMode,
          ...(sdMode === "clock" ? { clockTime: sdClock } : { minutes: sdMinutes }),
          waitForJobs: sdWaitJobs,
        },
        { quiet: true },
      );
      if (next) setWellnessStatus(next);
      setConfirmSchedule(false);
      pushToast(
        {
          tone: "ok",
          title:
            sdAction === "sleep"
              ? L("已开启定时睡眠计划", "Scheduled sleep active")
              : sdAction === "lock"
                ? L("已开启定时锁屏计划", "Scheduled lock active")
                : L("已开启定时关机计划（最后 60 秒会弹出提醒，随时可取消）", "Scheduled shutdown active (60s warning before execution)"),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const cfg = st?.config;
  const sd = st?.shutdown;
  const eyePhase = st?.eyePhase ?? "idle";
  const catTheme: CatBreakTheme = cfg?.catTheme ?? "orange_meadow";

  const phaseText =
    eyePhase === "breaking"
      ? L("正在护眼休息中", "Resting now")
      : eyePhase === "pre_break"
        ? L("即将开始休息", "Break starting soon")
        : eyePhase === "paused"
          ? L("已暂停计时", "Paused")
          : eyePhase === "working"
            ? L("守护用眼中", "Eye-care active")
            : L("未开启", "Off");

  const actionLabel = (act: PowerAction) =>
    act === "sleep" ? L("睡眠待机", "Sleep") : act === "lock" ? L("仅锁屏", "Lock Screen") : L("自动关机", "Shut Down");

  const targetClockFormatted = sd?.targetAt
    ? new Date(sd.targetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";

  return (
    <div className="scroll-area flex h-full flex-col px-6 pb-10 pt-5 lg:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            <CuteCatPawIcon className="size-6" />
          </div>
          <div>
            <SectionTitle>{L("生活小助手 · 护眼与定时关机", "Life Helper · Eye Care & Power")}</SectionTitle>
            <p className="mt-0.5 text-sm text-ink-2">
              {L(
                "定时提醒放松双眼、全屏萌猫护屏陪伴、暖光低蓝光滤镜与安全定时关机，照顾熬夜工作的你。",
                "Timed eye-care breaks with a running cat screensaver, warm low-blue-light filter, and safe scheduled shutdown.",
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Pill tone={eyePhase === "working" || eyePhase === "breaking" ? "ok" : "neutral"}>
            <CuteCatFaceIcon className="size-4" />
            <span>
              {L(`今日已护眼休息 ${st?.todayBreaksCompleted ?? 0} 次`, `Breaks today: ${st?.todayBreaksCompleted ?? 0}`)}
            </span>
          </Pill>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* LEFT COLUMN: Running Cat Eye-Care Timer & Full-Screen Saver */}
        <section className="glass-card flex flex-col gap-4 rounded-2xl p-5 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <CuteCatFaceIcon className="size-9 shrink-0" />
              <div>
                <h2 className="text-md font-semibold text-ink">
                  {L("护眼定时休息 · 全屏小猫护屏", "Eye-Care Timer & Full-Screen Cat Saver")}
                </h2>
                <p className="text-xs text-ink-2">
                  {L("每隔 20 / 40 分钟弹出全屏柔和护屏，可爱小猫陪你休息 5 分钟（托盘后台也会准时提醒）", "Opens a soothing full-screen cat rest screen on schedule even while minimized to tray.")}
                </p>
              </div>
            </div>
            <Switch
              label={L("开启护眼定时提醒", "Enable eye-care timer")}
              checked={Boolean(cfg?.eyeEnabled)}
              onChange={(on) =>
                void updateCfg(
                  { eyeEnabled: on },
                  on ? L("已开启小猫护眼定时提醒", "Eye-care timer started") : L("已关闭护眼定时提醒", "Eye-care timer stopped"),
                )
              }
            />
          </div>

          {/* Live Status Banner + Animated Mini Cat Preview */}
          <div className="overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-[#13221d] via-[#192f28] to-[#1d253b] p-4 text-white">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                  <Sparkles className="size-3" />
                  {phaseText}
                </span>
                <div className="mt-1.5 font-mono text-4xl font-bold tracking-wider">
                  {eyePhase === "idle"
                    ? `${String(cfg?.workMinutes ?? 20).padStart(2, "0")}:00`
                    : formatWellnessCountdown(st?.eyeRemainingSec ?? 0)}
                </div>
                <div className="mt-1 text-xs text-white/75">
                  {L(
                    `当前节奏：工作 ${cfg?.workMinutes ?? 20} 分钟 · 休息 ${
                      (cfg?.breakSeconds ?? 300) >= 60
                        ? `${Math.round((cfg?.breakSeconds ?? 300) / 60)} 分钟`
                        : `${cfg?.breakSeconds ?? 20} 秒`
                    }`,
                    `Rhythm: ${cfg?.workMinutes ?? 20}m work / ${
                      (cfg?.breakSeconds ?? 300) >= 60
                        ? `${Math.round((cfg?.breakSeconds ?? 300) / 60)}m`
                        : `${cfg?.breakSeconds ?? 20}s`
                    } rest`,
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {eyePhase === "working" || eyePhase === "pre_break" ? (
                  <Button size="sm" icon={<Pause className="size-3.5" />} onClick={() => void runCmd("wellness.pauseEye")}>
                    {L("暂停", "Pause")}
                  </Button>
                ) : eyePhase === "paused" ? (
                  <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} onClick={() => void runCmd("wellness.resumeEye")}>
                    {L("继续", "Resume")}
                  </Button>
                ) : null}
                {eyePhase !== "idle" && (
                  <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={() => void runCmd("wellness.resetEye")}>
                    {L("重置", "Reset")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Eye className="size-3.5" />}
                  onClick={() => void runCmd("wellness.triggerBreakNow", { previewOnly: true })}
                >
                  {L("试看全屏小猫护屏", "Preview Cat Screen")}
                </Button>
              </div>
            </div>

            <div className="mt-3">
              <RunningCatScene theme={catTheme} compact />
            </div>
          </div>

          {/* Eye-care Rhythm Presets */}
          <div>
            <div className="mb-2 text-xs font-semibold text-ink-2">{L("一键选择护眼节奏", "Quick Presets")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {EYE_CARE_PRESETS.map((preset) => {
                const active = cfg?.workMinutes === preset.workMinutes && cfg?.breakSeconds === preset.breakSeconds;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      void updateCfg(
                        { workMinutes: preset.workMinutes, breakSeconds: preset.breakSeconds, eyeEnabled: true },
                        L(`已切换为「${preset.labelZh}」并启动计时`, `Switched to ${preset.labelEn}`),
                      )
                    }
                    className={cx(
                      "rounded-xl border p-3 text-left transition-colors",
                      active
                        ? "border-accent bg-accent-soft/65 text-ink shadow-xs"
                        : "border-line bg-surface/70 text-ink hover:border-line-strong hover:bg-surface",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{isZh ? preset.labelZh : preset.labelEn}</span>
                      {active && <CheckCircle2 className="size-3.5 shrink-0 text-accent-ink" />}
                    </div>
                    <div className="mt-1 text-[11px] text-ink-2">{isZh ? preset.descZh : preset.descEn}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Rhythm + Cat Theme + Guard Options */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface/60 p-3.5 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-ink">{L("自定义时间", "Custom Interval")}</div>
              <div className="flex items-center gap-2 text-xs text-ink-2">
                <span>{L("工作", "Work")}</span>
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={customWork}
                  onChange={(e) => setCustomWork(Math.max(5, Math.min(120, Number(e.target.value) || 20)))}
                  className="w-16 rounded-lg border border-line bg-canvas px-2 py-1 text-center font-mono text-xs text-ink"
                />
                <span>{L("分钟 · 休", "min · Rest")}</span>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={customBreakMin}
                  onChange={(e) => setCustomBreakMin(Math.max(1, Math.min(15, Number(e.target.value) || 5)))}
                  className="w-14 rounded-lg border border-line bg-canvas px-2 py-1 text-center font-mono text-xs text-ink"
                />
                <span>{L("分", "m")}</span>
                <Button
                  size="sm"
                  onClick={() =>
                    void updateCfg(
                      { workMinutes: customWork, breakSeconds: customBreakMin * 60, eyeEnabled: true },
                      L("已应用自定义护眼节奏", "Custom rhythm saved"),
                    )
                  }
                >
                  {L("应用", "Apply")}
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-ink">{L("选择奔跑小猫主题", "Running Cat Theme")}</div>
              <div className="flex flex-wrap gap-1.5">
                {CAT_THEMES.map((ct) => (
                  <button
                    key={ct.id}
                    type="button"
                    onClick={() => void updateCfg({ catTheme: ct.id })}
                    className={cx(
                      "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                      catTheme === ct.id
                        ? "border-accent bg-accent-soft text-accent-ink"
                        : "border-line bg-canvas/70 text-ink-2 hover:text-ink",
                    )}
                  >
                    {isZh ? ct.nameZh : ct.nameEn}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line/70 pt-2.5">
              <div className="text-xs">
                <div className="font-medium text-ink">{L("提前 30 秒柔和预告", "30s Gentle Heads-Up")}</div>
                <div className="text-[11px] text-ink-2">{L("避免剪片或打字时突然弹出全屏", "Lets you snooze before full screen opens")}</div>
              </div>
              <Switch
                label={L("提前 30 秒预告", "30s heads-up")}
                checked={(cfg?.warnBeforeSec ?? 30) > 0}
                onChange={(v) => void updateCfg({ warnBeforeSec: v ? 30 : 0 })}
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line/70 pt-2.5">
              <div className="text-xs">
                <div className="font-medium text-ink">{L("防手滑严格护眼（长按 2 秒退出）", "Hold 2s to Skip Break")}</div>
                <div className="text-[11px] text-ink-2">{L("防止条件反射秒关，多屏同步覆盖", "Prevents accidental instant dismissal")}</div>
              </div>
              <Switch
                label={L("防手滑严格护眼", "Strict hold exit")}
                checked={Boolean(cfg?.strictHoldExit)}
                onChange={(v) => void updateCfg({ strictHoldExit: v })}
              />
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Warm Eye Filter + Safe Scheduled Shutdown + More Life Tools */}
        <div className="flex flex-col gap-5 xl:col-span-5">
          {/* Card 2: Warm Low-Blue-Light Filter */}
          <section className="glass-card rounded-2xl p-5">
            <div className="flex items-center gap-3">
              <CuteWarmEyeIcon className="size-8 shrink-0" />
              <div>
                <h2 className="text-md font-semibold text-ink">{L("软件暖光护眼滤镜", "Warm Low-Blue-Light Filter")}</h2>
                <p className="text-xs text-ink-2">
                  {L("给工作台叠一层柔和暖色调，减少刺眼蓝光，配合夜间模式更舒适。", "Adds a soft warm tint over New-muse to ease eye strain at night.")}
                </p>
              </div>
            </div>
            <div className="mt-3.5">
              <Segmented
                label={L("暖光护眼滤镜强度", "Warm eye filter level")}
                value={(cfg?.warmFilter ?? "off") as WarmFilterLevel}
                onChange={(v) => void updateCfg({ warmFilter: v })}
                options={(["off", "mild", "medium", "strong"] as WarmFilterLevel[]).map((lvl) => ({
                  value: lvl,
                  label: isZh ? WARM_FILTER_STYLE[lvl].labelZh : WARM_FILTER_STYLE[lvl].labelEn,
                }))}
              />
            </div>
          </section>

          {/* Card 3: Safe Scheduled Shutdown / Sleep / Lock */}
          <section className="glass-card flex flex-col gap-3.5 rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <CuteSleepMoonIcon className="size-8 shrink-0" />
                <div>
                  <h2 className="text-md font-semibold text-ink">{L("定时关机 / 睡眠小助手", "Scheduled Shutdown & Sleep")}</h2>
                  <p className="text-xs text-ink-2">
                    {L("设好时间安心休息，最后 60 秒弹出小猫提醒窗，随时可一键取消。", "Includes a 60s sleepy-cat warning window so you can always cancel safely.")}
                  </p>
                </div>
              </div>
            </div>

            {/* Active Schedule Banner */}
            {sd?.active && !sd.previewOnly && (
              <div className="rounded-xl border border-amber-500/45 bg-amber-500/12 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Moon className="size-4 text-amber-600 dark:text-amber-300" />
                    <span className="text-sm font-bold text-ink">
                      {actionLabel(sd.action)} · {formatWellnessCountdown(sd.remainingSec)}
                    </span>
                  </div>
                  {targetClockFormatted && (
                    <span className="rounded-full bg-surface/80 px-2 py-0.5 font-mono text-xs text-ink-2">
                      {L(`预计 ${targetClockFormatted}`, `At ${targetClockFormatted}`)}
                    </span>
                  )}
                </div>
                {sd.waitingForJobsCount > 0 && (
                  <p className="mt-1.5 text-xs font-medium text-accent-ink">
                    {L(
                      `⏳ 正在等待 ${sd.waitingForJobsCount} 个进行中的 AI 任务全部完成保存后再进入 60 秒倒计时…`,
                      `Waiting for ${sd.waitingForJobsCount} active AI job(s) to finish before countdown…`,
                    )}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<XCircle className="size-3.5" />}
                    onClick={() => void runCmd("wellness.cancelShutdown", {}, L("已取消定时关机计划", "Scheduled power action cancelled"))}
                  >
                    {L("立即取消", "Cancel")}
                  </Button>
                  <Button
                    size="sm"
                    icon={<Clock3 className="size-3.5" />}
                    onClick={() => void runCmd("wellness.delayShutdown", { minutes: 15 }, L("已顺延 15 分钟", "Delayed by 15 minutes"))}
                  >
                    {L("延后 15 分钟", "+15 min")}
                  </Button>
                </div>
              </div>
            )}

            {/* Action & Mode selectors */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Segmented
                label={L("电源动作", "Power action")}
                size="sm"
                value={sdAction}
                onChange={(v) => setSdAction(v as PowerAction)}
                options={[
                  { value: "shutdown", label: L("定时关机", "Shut Down") },
                  { value: "sleep", label: L("睡眠待机", "Sleep") },
                  { value: "lock", label: L("仅锁屏", "Lock") },
                ]}
              />
              <Segmented
                label={L("定时方式", "Timer mode")}
                size="sm"
                value={sdMode}
                onChange={(v) => setSdMode(v as ShutdownMode)}
                options={[
                  { value: "countdown", label: L("倒计时", "Countdown") },
                  { value: "clock", label: L("指定时间", "Clock Time") },
                ]}
              />
            </div>

            {sdMode === "countdown" ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {SHUTDOWN_COUNTDOWN_PRESETS.map((p) => (
                    <button
                      key={p.mins}
                      type="button"
                      onClick={() => setSdMinutes(p.mins)}
                      className={cx(
                        "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                        sdMinutes === p.mins
                          ? "border-accent bg-accent-soft text-accent-ink"
                          : "border-line bg-surface/70 text-ink-2 hover:text-ink",
                      )}
                    >
                      {isZh ? p.zh : p.en}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs text-ink-2">
                  <Timer className="size-3.5" />
                  <span>{L("自定义倒计时：", "Custom:")}</span>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={sdMinutes}
                    onChange={(e) => setSdMinutes(Math.max(1, Math.min(720, Number(e.target.value) || 30)))}
                    className="w-20 rounded-lg border border-line bg-surface px-2.5 py-1 text-center font-mono text-xs text-ink"
                  />
                  <span>{L("分钟后执行", "minutes")}</span>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {SHUTDOWN_CLOCK_PRESETS.map((tm) => (
                    <button
                      key={tm}
                      type="button"
                      onClick={() => setSdClock(tm)}
                      className={cx(
                        "rounded-full border px-3 py-1 font-mono text-xs font-medium transition-colors",
                        sdClock === tm
                          ? "border-accent bg-accent-soft text-accent-ink"
                          : "border-line bg-surface/70 text-ink-2 hover:text-ink",
                      )}
                    >
                      {tm}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs text-ink-2">
                  <Clock3 className="size-3.5" />
                  <span>{L("指定时刻（24 小时制）：", "Clock time (24h):")}</span>
                  <input
                    type="time"
                    value={sdClock}
                    onChange={(e) => setSdClock(e.target.value)}
                    className="rounded-lg border border-line bg-surface px-2.5 py-1 font-mono text-xs text-ink"
                  />
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line bg-surface/65 p-2.5 text-xs text-ink">
              <input
                type="checkbox"
                checked={sdWaitJobs}
                onChange={(e) => setSdWaitJobs(e.target.checked)}
                className="mt-0.5 size-4 accent-accent"
              />
              <span>
                <span className="font-semibold">{L("等当前 AI 生图/视频队列全部完成后再执行", "Wait for active AI jobs to finish first")}</span>
                <span className="mt-0.5 block text-[11px] text-ink-2">
                  {L("如果到点时仍有 Muse 或外部生图/视频任务在跑，会自动暂缓关机直到全部保存完毕。", "Automatically delays shutdown until queued/running tasks save cleanly.")}
                </span>
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                variant="primary"
                size="sm"
                icon={sdAction === "lock" ? <Lock className="size-3.5" /> : <Power className="size-3.5" />}
                onClick={() => setConfirmSchedule(true)}
              >
                {L(`启动${actionLabel(sdAction)}计划`, `Start ${actionLabel(sdAction)}`)}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<ShieldCheck className="size-3.5" />}
                disabled={Boolean(sd?.active && !sd.previewOnly)}
                onClick={() => void runCmd("wellness.previewShutdownWarning", { action: sdAction })}
              >
                {L("试看 60 秒小猫提醒窗（安全不关机）", "Preview 60s Warning")}
              </Button>
            </div>
          </section>

          {/* Card 4: Cozy Future Life Helper Expansion Note */}
          <section className="glass-card rounded-2xl border-dashed p-4">
            <div className="flex items-start gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-300">
                <Sparkles className="size-4" />
              </span>
              <div className="text-xs leading-relaxed text-ink-2">
                <div className="font-semibold text-ink">{L("你的生活化 AI 贴心助手百宝箱", "Your Cozy Everyday Companion")}</div>
                <p className="mt-0.5">
                  {L(
                    "这里预留了独立的小工具扩展空间：以后想加喝水打卡、番茄专注白噪音、肩颈伸展提醒等生活化功能，都可以直接添进来！",
                    "Modular space ready for future everyday tools like hydration reminders, focus ambience, or stretch prompts.",
                  )}
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Mandatory safety confirmation before arming real OS power schedule */}
      <Confirm
        open={confirmSchedule}
        busy={busy}
        title={L(`确认启动「${actionLabel(sdAction)}」计划？`, `Confirm ${actionLabel(sdAction)} Schedule?`)}
        body={
          <div className="space-y-2 text-sm">
            <p>
              {sdMode === "clock"
                ? L(`系统将在 ${sdClock} 执行「${actionLabel(sdAction)}」。`, `Will ${actionLabel(sdAction).toLowerCase()} at ${sdClock}.`)
                : L(`系统将在 ${sdMinutes} 分钟后执行「${actionLabel(sdAction)}」。`, `Will ${actionLabel(sdAction).toLowerCase()} in ${sdMinutes} minutes.`)}
            </p>
            <p className="text-xs text-ink-2">
              {L(
                "安全保护：到达前 60 秒会自动弹出置顶小猫提醒窗，你随时可以点击「立即取消」或「延后 15 分钟」。",
                "Safety guard: a top-most 60-second warning window pops up first so you can cancel or delay anytime.",
              )}
            </p>
          </div>
        }
        confirmLabel={L(`确认启动${actionLabel(sdAction)}`, `Confirm ${actionLabel(sdAction)}`)}
        onConfirm={() => void confirmAndScheduleShutdown()}
        onCancel={() => setConfirmSchedule(false)}
      />
    </div>
  );
}
