import { describe, expect, it } from "vitest";
import { COMMANDS, SETTINGS_VALIDATORS } from "../src/shared/ipc";
import { computeMinimapLayout, minimapPointToScroll } from "../src/shared/workflow";
import { applyEvents, onEntity } from "../src/renderer/lib/store";

describe("v1.0.25 Day/Night theme IPC, wellness live events & game-style minimap", () => {
  it("accepts themeMode and every SETTINGS_VALIDATORS key in settings.set IPC schema", () => {
    for (const mode of ["light", "dark", "system"] as const) {
      expect(COMMANDS["settings.set"].safeParse({ key: "themeMode", value: mode }).success).toBe(true);
      expect(SETTINGS_VALIDATORS.themeMode.safeParse(mode).success).toBe(true);
    }
    expect(SETTINGS_VALIDATORS.themeMode.safeParse("neon").success).toBe(false);

    // Anti-regression: every validator key must be accepted by COMMANDS["settings.set"]
    const sampleValue: Record<string, unknown> = {
      perAccountConcurrency: 2,
      globalConcurrency: 6,
      concurrencyUiPages: 2,
      bridgeHttpEnabled: true,
      preSubmitRetries: 1,
      notifications: true,
      launchAtLogin: false,
      displayMode: "auto",
      themeMode: "dark",
      onboardingStep: 2,
      riskAccepted: true,
      lastRoute: "/studio",
      closeToTrayExplained: true,
      extendMaxSteps: 10,
      language: "zh",
      updateCheck: false,
      allowSystemNetwork: true,
    };
    for (const key of Object.keys(SETTINGS_VALIDATORS)) {
      expect(key in sampleValue, `missing test sample for setting key ${key}`).toBe(true);
      const parsed = COMMANDS["settings.set"].safeParse({ key, value: sampleValue[key] });
      expect(parsed.success, `settings.set rejected key=${key}`).toBe(true);
      expect(SETTINGS_VALIDATORS[key].safeParse(sampleValue[key]).success, `validator rejected key=${key}`).toBe(true);
    }
  });

  it("forwards live wellness tick events to onEntity subscribers", () => {
    const received: unknown[] = [];
    const off = onEntity((type, payload) => {
      if (type === "wellness") received.push(payload);
    });
    try {
      applyEvents([{ type: "wellness", payload: { eyePhase: "working", eyeRemainingSec: 1199 }, rev: 1 }]);
      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ eyePhase: "working", eyeRemainingSec: 1199 });
    } finally {
      off();
    }
  });

  it("computes game-style minimap geometry and click/drag pan coordinates accurately", () => {
    const nodes = [
      { id: "n1", kind: "group" as const, x: 100, y: 120, w: 300, h: 210 },
      { id: "n2", kind: "employee" as const, x: 900, y: 620, w: 232, h: 108 },
      { id: "n3", kind: "idea" as const, x: 2400, y: 1400, w: 240, h: 128 },
    ];
    const layout = computeMinimapLayout({
      nodes,
      canvasSize: { w: 3000, h: 1848 },
      viewport: { scrollLeft: 600, scrollTop: 300, clientWidth: 1200, clientHeight: 720, zoom: 1 },
      mapW: 216,
      mapH: 136,
      pad: 8,
    });

    expect(layout.nodes).toHaveLength(3);
    for (const mn of layout.nodes) {
      expect(mn.x).toBeGreaterThanOrEqual(layout.offsetX - 0.01);
      expect(mn.y).toBeGreaterThanOrEqual(layout.offsetY - 0.01);
      expect(mn.x + mn.w).toBeLessThanOrEqual(layout.mapW + 0.01);
      expect(mn.y + mn.h).toBeLessThanOrEqual(layout.mapH + 0.01);
      expect(mn.w).toBeGreaterThanOrEqual(4);
      expect(mn.h).toBeGreaterThanOrEqual(3);
    }

    // Viewport rectangle sits inside the world box
    expect(layout.viewportRect.x).toBeGreaterThanOrEqual(layout.worldRect.x);
    expect(layout.viewportRect.y).toBeGreaterThanOrEqual(layout.worldRect.y);
    expect(layout.viewportRect.w).toBeGreaterThanOrEqual(10);
    expect(layout.viewportRect.h).toBeGreaterThanOrEqual(8);

    // Clicking on the far node's center inside the minimap scrolls main canvas to center near n3
    const n3Map = layout.nodes[2]!;
    const scrolled = minimapPointToScroll(layout, n3Map.x + n3Map.w / 2, n3Map.y + n3Map.h / 2, {
      clientWidth: 1200,
      clientHeight: 720,
      zoom: 1,
      maxScrollLeft: 1800,
      maxScrollTop: 1128,
    });
    expect(scrolled.scrollLeft).toBeGreaterThan(1500);
    expect(scrolled.scrollLeft).toBeLessThanOrEqual(1800);
    expect(scrolled.scrollTop).toBeGreaterThan(900);
    expect(scrolled.scrollTop).toBeLessThanOrEqual(1128);

    // Clicking top-left corner clamps cleanly to 0, 0
    const topLeft = minimapPointToScroll(layout, 0, 0, {
      clientWidth: 1200,
      clientHeight: 720,
      zoom: 1,
      maxScrollLeft: 1800,
      maxScrollTop: 1128,
    });
    expect(topLeft).toEqual({ scrollLeft: 0, scrollTop: 0 });
  });
});
