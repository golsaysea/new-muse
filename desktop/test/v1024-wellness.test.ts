import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/shared/ipc";
import { hubForPath, SIDEBAR_HUBS } from "../src/shared/navigation";
import {
  CAT_THEMES,
  computeNextClockTarget,
  DEFAULT_WELLNESS_CONFIG,
  EYE_CARE_PRESETS,
  formatWellnessCountdown,
  sanitizeWellnessConfig,
  WARM_FILTER_STYLE,
  WELLNESS_OVERLAY_ALLOWED_COMMANDS,
} from "../src/shared/wellness";

describe("v1.0.24 Wellness Life Helper (Eye-Care Running Cat Saver, Warm Filter & Scheduled Shutdown)", () => {
  it("sanitizes wellness configuration bounds and rejects invalid theme/filter inputs", () => {
    const clean = sanitizeWellnessConfig({
      eyeEnabled: true,
      workMinutes: 999,
      breakSeconds: 3,
      warnBeforeSec: 50,
      catTheme: "invalid_cat",
      strictHoldExit: true,
      multiDisplay: false,
      warmFilter: "ultra_invalid",
    });
    expect(clean.eyeEnabled).toBe(true);
    expect(clean.workMinutes).toBe(120);
    expect(clean.breakSeconds).toBe(15);
    expect(clean.warnBeforeSec).toBe(60);
    expect(clean.catTheme).toBe(DEFAULT_WELLNESS_CONFIG.catTheme);
    expect(clean.strictHoldExit).toBe(true);
    expect(clean.multiDisplay).toBe(false);
    expect(clean.warmFilter).toBe("off");
  });

  it("includes 20/5, 40/5, and 20-20-20 presets, 3 cat themes, and 4 warm filter levels", () => {
    expect(EYE_CARE_PRESETS.some((p) => p.workMinutes === 20 && p.breakSeconds === 300)).toBe(true);
    expect(EYE_CARE_PRESETS.some((p) => p.workMinutes === 40 && p.breakSeconds === 300)).toBe(true);
    expect(EYE_CARE_PRESETS.some((p) => p.workMinutes === 20 && p.breakSeconds === 20)).toBe(true);
    expect(CAT_THEMES.map((c) => c.id)).toEqual(["orange_meadow", "white_starry", "tuxedo_cloud"]);
    expect(WARM_FILTER_STYLE.off.opacity).toBe(0);
    expect(WARM_FILTER_STYLE.strong.opacity).toBeGreaterThan(WARM_FILTER_STYLE.mild.opacity);
  });

  it("computes upcoming clock shutdown timestamp cleanly (rolls to next day when already passed)", () => {
    const base = new Date(2026, 11, 30, 22, 0, 0, 0).getTime();
    const tonight = computeNextClockTarget("23:30", base);
    expect(tonight).not.toBeNull();
    expect(new Date(tonight!).getDate()).toBe(30);
    expect(new Date(tonight!).getHours()).toBe(23);
    expect(new Date(tonight!).getMinutes()).toBe(30);

    const tomorrow = computeNextClockTarget("21:00", base);
    expect(tomorrow).not.toBeNull();
    expect(new Date(tomorrow!).getDate()).toBe(31);
    expect(new Date(tomorrow!).getHours()).toBe(21);

    expect(computeNextClockTarget("25:99", base)).toBeNull();
    expect(computeNextClockTarget("abc", base)).toBeNull();
  });

  it("formats countdown durations cleanly for seconds, minutes, and hours", () => {
    expect(formatWellnessCountdown(0)).toBe("00:00");
    expect(formatWellnessCountdown(59)).toBe("00:59");
    expect(formatWellnessCountdown(300)).toBe("05:00");
    expect(formatWellnessCountdown(3665)).toBe("1:01:05");
  });

  it("strictly limits overlay window IPC allowlist and exposes Life Helper sidebar hub", () => {
    expect(WELLNESS_OVERLAY_ALLOWED_COMMANDS.has("wellness.skipBreak")).toBe(true);
    expect(WELLNESS_OVERLAY_ALLOWED_COMMANDS.has("wellness.cancelShutdown")).toBe(true);
    expect(WELLNESS_OVERLAY_ALLOWED_COMMANDS.has("wellness.scheduleShutdown")).toBe(false);
    expect(WELLNESS_OVERLAY_ALLOWED_COMMANDS.has("settings.set")).toBe(false);
    expect(WELLNESS_OVERLAY_ALLOWED_COMMANDS.has("job.create")).toBe(false);

    expect(COMMANDS["wellness.scheduleShutdown"].safeParse({ action: "shutdown", mode: "countdown", minutes: 60, waitForJobs: true }).success).toBe(true);
    expect(COMMANDS["wellness.scheduleShutdown"].safeParse({ action: "reboot_hack", mode: "countdown" }).success).toBe(false);

    expect(SIDEBAR_HUBS.some((h) => h.id === "tools" && h.route === "/tools")).toBe(true);
    expect(hubForPath("/tools")).toBe("tools");
  });
});
