import { describe, expect, it } from "vitest";
import type { ExternalJob } from "../src/shared/externalAccounts";
import {
  activeSubTabForPath,
  collectExternalMediaItems,
  countActiveExternalJobs,
  hubForPath,
  matchesExternalQueueFilter,
  SIDEBAR_HUBS,
  subTabsForHub,
} from "../src/shared/navigation";

describe("Build 6.12 — 2-Hub navigation & unified multi-platform workbench helpers", () => {
  it("consolidates sidebar into top-level hubs (Automation Workbench, Mind-Map Studio, Life Helper, Settings, Guide)", () => {
    expect(SIDEBAR_HUBS.map((h) => h.id)).toEqual(["workbench", "workspace", "tools", "settings", "guide"]);
    expect(subTabsForHub("workspace").map((t) => t.id)).toEqual(["mindmap", "accounts"]);
    expect(subTabsForHub("workbench").map((t) => t.id)).toEqual(["studio", "queue", "batch", "library"]);
    expect(subTabsForHub("tools")).toEqual([]);
    expect(subTabsForHub("settings")).toEqual([]);
    expect(subTabsForHub("guide")).toEqual([]);
  });

  it("maps every legacy route to its right hub and top secondary tab without breaking deep links", () => {
    expect(hubForPath("/employees")).toBe("workspace");
    expect(activeSubTabForPath("/employees")).toBe("mindmap");
    expect(hubForPath("/employees/tasks/V-0025")).toBe("workspace");
    expect(activeSubTabForPath("/employees/tasks/V-0025")).toBe("mindmap");
    expect(hubForPath("/accounts?platform=chatgpt")).toBe("workspace");
    expect(activeSubTabForPath("/accounts?platform=chatgpt")).toBe("accounts");

    expect(hubForPath("/studio")).toBe("workbench");
    expect(activeSubTabForPath("/studio")).toBe("studio");
    expect(hubForPath("/queue/j123")).toBe("workbench");
    expect(activeSubTabForPath("/queue/j123")).toBe("queue");
    expect(hubForPath("/batch/new")).toBe("workbench");
    expect(activeSubTabForPath("/batch/new")).toBe("batch");
    expect(hubForPath("/library/a1")).toBe("workbench");
    expect(activeSubTabForPath("/library/a1")).toBe("library");

    expect(hubForPath("/tools")).toBe("tools");
    expect(activeSubTabForPath("/tools")).toBeNull();
    expect(hubForPath("/settings/proxy")).toBe("settings");
    expect(activeSubTabForPath("/settings/proxy")).toBeNull();
    expect(hubForPath("/guide/start")).toBe("guide");
    expect(activeSubTabForPath("/guide/start")).toBeNull();
  });

  it("counts active external jobs and filters them accurately for the unified Queue screen", () => {
    const base: ExternalJob = {
      id: "ej1",
      batchName: null,
      platform: "chatgpt",
      accountId: "ea1",
      accountPref: "auto",
      accountAlias: "GPT-Main",
      kind: "chat",
      prompt: "Write a morning prayer hook",
      aspectRatio: "9:16",
      state: "running",
      outputText: "",
      files: [],
      error: null,
      createdAt: 1000,
      updatedAt: 1000,
      completedAt: null,
      rev: 1,
    };
    const jobs: ExternalJob[] = [
      base,
      { ...base, id: "ej2", platform: "google_flow", kind: "video", state: "waiting_browser", prompt: "Sunset heaven clouds" },
      { ...base, id: "ej3", platform: "arena_ai", kind: "image", state: "queued", prompt: "Parchment rose border" },
      { ...base, id: "ej4", platform: "chatgpt", kind: "chat", state: "completed", outputText: "Amen!" },
      { ...base, id: "ej5", platform: "hedra", kind: "video", state: "failed", error: "timeout" },
    ];

    expect(countActiveExternalJobs(jobs)).toBe(3);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "chat", "")).map((j) => j.id)).toEqual(["ej1", "ej4"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "running", "")).map((j) => j.id)).toEqual(["ej1", "ej2"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "waiting", "")).map((j) => j.id)).toEqual(["ej3"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "review", "")).map((j) => j.id)).toEqual(["ej2"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "completed", "")).map((j) => j.id)).toEqual(["ej4"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "failed", "")).map((j) => j.id)).toEqual(["ej5"]);
    expect(jobs.filter((j) => matchesExternalQueueFilter(j, "all", "heaven")).map((j) => j.id)).toEqual(["ej2"]);
  });

  it("collects multi-platform images and videos into the unified Library gallery with filters", () => {
    const jobs: ExternalJob[] = [
      {
        id: "j1",
        batchName: null,
        platform: "chatgpt",
        accountId: "a1",
        accountPref: "auto",
        accountAlias: "GPT-Image",
        kind: "image",
        prompt: "Watercolor church dawn",
        aspectRatio: "9:16",
        state: "completed",
        outputText: "",
        files: [
          { path: "C:/out/church.png", name: "church.png", kind: "image", previewUrl: "muse-media://local/church.png" },
          { path: "C:/out/notes.txt", name: "notes.txt", kind: "file", previewUrl: null },
        ],
        error: null,
        createdAt: 100,
        updatedAt: 200,
        completedAt: 200,
        rev: 1,
      },
      {
        id: "j2",
        batchName: "Reels Batch",
        platform: "google_flow",
        accountId: "a2",
        accountPref: "auto",
        accountAlias: "Flow-US",
        kind: "video",
        prompt: "Golden meadow breeze",
        aspectRatio: "9:16",
        state: "completed",
        outputText: "",
        files: [{ path: "C:/out/meadow.mp4", name: "meadow.mp4", kind: "video", previewUrl: "muse-media://local/meadow.mp4" }],
        error: null,
        createdAt: 150,
        updatedAt: 300,
        completedAt: 300,
        rev: 1,
      },
    ];

    const all = collectExternalMediaItems(jobs, { kind: "all" });
    expect(all.map((x) => x.file.name)).toEqual(["meadow.mp4", "church.png"]);
    expect(collectExternalMediaItems(jobs, { kind: "image" }).map((x) => x.file.name)).toEqual(["church.png"]);
    expect(collectExternalMediaItems(jobs, { kind: "video" }).map((x) => x.file.name)).toEqual(["meadow.mp4"]);
    expect(collectExternalMediaItems(jobs, { kind: "all", accountAlias: "GPT-Image" }).map((x) => x.file.name)).toEqual(["church.png"]);
    expect(collectExternalMediaItems(jobs, { kind: "all", search: "meadow" }).map((x) => x.file.name)).toEqual(["meadow.mp4"]);
    expect(collectExternalMediaItems(jobs, { kind: "chat" })).toEqual([]);
  });
});
