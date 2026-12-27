import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyMuseAccountsForBind } from "../src/shared/employee/accounts";
import {
  formatExternalAccountPref,
  parseExternalAccountPref,
  pickPoolAccount,
} from "../src/shared/externalAccounts";
import { openDatabase, SCHEMA_VERSION } from "../src/main/db";
import { ExternalAccountService } from "../src/main/externalAccounts";
import { Repo } from "../src/main/repo";
import { Vault } from "../src/main/vault";
import { BrowserBridge } from "../src/main/workflow/browserBridge";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sqlite = require("node:sqlite") as typeof import("node:sqlite");

describe("Multi-Platform External Account Pool & Studio/Batch Runner (v1.0.12)", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("encodes/decodes external accountPref cleanly without disturbing Muse account prefs", () => {
    expect(parseExternalAccountPref("auto")).toBeNull();
    expect(parseExternalAccountPref("acc_123456")).toBeNull();
    expect(parseExternalAccountPref(formatExternalAccountPref("chatgpt"))).toEqual({
      platform: "chatgpt",
      accountId: null,
    });
    expect(parseExternalAccountPref(formatExternalAccountPref("google_flow", "ea_abc123"))).toEqual({
      platform: "google_flow",
      accountId: "ea_abc123",
    });
    expect(parseExternalAccountPref("ext:unknown:auto")).toBeNull();
  });

  it("manages multi-platform accounts in SQLite v14, keeps API keys in Vault, and runs automatic API batches", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nm-ext-api-"));
    temps.push(tmp);
    const { db } = openDatabase(sqlite, path.join(tmp, "muse.sqlite"), path.join(tmp, "backups"));
    try {
      expect(SCHEMA_VERSION).toBe(14);
      const repo = new Repo(db);
      const vault = new Vault(path.join(tmp, "vault.json"), {
        available: () => true,
        encrypt: (s) => Buffer.from(`enc:${s}`, "utf8"),
        decrypt: (b) => b.toString("utf8").replace(/^enc:/, ""),
      });
      const events: { type: string; payload: unknown }[] = [];
      let clock = 1_700_000_000_000;

      const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
      const fakeFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/images/generations")) {
          return new Response(JSON.stringify({ data: [{ b64_json: pngB64, revised_prompt: "Generated cleanly" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      const svc = new ExternalAccountService(repo, vault, {
        now: () => (clock += 1000),
        emit: (type, payload) => events.push({ type, payload }),
        outputRoot: () => path.join(tmp, "library"),
        makePreviewUrl: (p) => `muse-media://local/${path.basename(p)}`,
        fetchImpl: fakeFetch,
      });

      const a1 = svc.createAccount({
        platform: "arena_ai",
        alias: "Arena API #1",
        transport: "api",
        apiBaseUrl: "https://api.arena.ai/v1",
        model: "gpt-image-1",
        apiKey: "sk-arena-secret-key-1",
      });
      const a2 = svc.createAccount({
        platform: "arena_ai",
        alias: "Arena API #2",
        transport: "api",
        apiBaseUrl: "https://api.arena.ai/v1",
        model: "gpt-image-1",
        apiKey: "sk-arena-secret-key-2",
      });

      expect(a1.hasSecret).toBe(true);
      expect(a1.state).toBe("ready");
      // Raw API key is never written into SQLite
      const rawRow = db.prepare("SELECT * FROM external_accounts WHERE id=?").get(a1.id) as Record<string, unknown>;
      expect(JSON.stringify(rawRow)).not.toContain("sk-arena-secret-key-1");

      const batch = await svc.submitBatch({
        name: "Arena Test Batch",
        platform: "arena_ai",
        accountPref: "auto",
        kind: "image",
        prompts: ["Morning sunlight over mountain", "Peaceful lakeside chapel"],
      });

      expect(batch.jobs).toHaveLength(2);
      expect(batch.jobs.every((j) => j.state === "completed")).toBe(true);
      expect(batch.jobs.every((j) => j.files.length === 1 && j.files[0]!.kind === "image")).toBe(true);
      // Pool rotated cleanly across both accounts
      expect(new Set(batch.jobs.map((j) => j.accountId))).toEqual(new Set([a1.id, a2.id]));
      expect(events.some((e) => e.type === "external.job")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("drives assisted browser batch queue across Google Flow accounts with auto-fill, watch-file capture, and auto-advance", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nm-ext-browser-"));
    temps.push(tmp);
    const watchDir = path.join(tmp, "downloads");
    fs.mkdirSync(watchDir, { recursive: true });

    const { db } = openDatabase(sqlite, path.join(tmp, "muse.sqlite"), path.join(tmp, "backups"));
    try {
      const repo = new Repo(db);
      let clock = 1_700_000_100_000;
      const fills: { slotId: string; text: string; proxyId?: string | null }[] = [];
      const openSlots: { slotId: string; proxyId?: string | null }[] = [];

      const bridge = new BrowserBridge({
        profileRoot: () => path.join(tmp, "profiles"),
        openBuiltinSession: async (slotId, _url, _title, opts) => {
          openSlots.push({ slotId, proxyId: opts?.proxyId });
        },
        fillBuiltinSession: async (slotId, text) => {
          const last = openSlots[openSlots.length - 1];
          fills.push({ slotId, text, proxyId: last?.proxyId });
          return { filled: true, url: "https://labs.google/fx/tools/flow", pageTitle: "Google Flow", textExcerpt: "Ready" };
        },
        inspectBuiltinSession: async () => ({
          isOpen: true,
          url: "https://labs.google/fx/tools/flow",
          pageTitle: "Google Flow",
          textExcerpt: "Clip rendered",
        }),
        defaultWatchDir: () => watchDir,
      });

      const svc = new ExternalAccountService(repo, null, {
        now: () => (clock += 2000),
        emit: () => undefined,
        outputRoot: () => path.join(tmp, "library"),
        makePreviewUrl: (p) => `muse-media://local/${path.basename(p)}`,
        browsers: bridge,
      });

      const flow1 = svc.createAccount({
        platform: "google_flow",
        alias: "Flow Main US",
        transport: "browser",
        proxyId: "px_us_1",
        watchDir,
      });
      expect(pickPoolAccount([flow1], "google_flow", "auto")?.id).toBe(flow1.id);

      const batch = await svc.submitBatch({
        name: "Flow Batch",
        platform: "google_flow",
        accountPref: "auto",
        kind: "video",
        prompts: ["Scene 1: Sunrise over meadow", "Scene 2: Dove flying over clouds"],
      });

      // Only the 1st browser job opens & fills immediately; the 2nd waits in queue
      expect(batch.jobs[0]!.state).toBe("waiting_browser");
      expect(batch.jobs[1]!.state).toBe("queued");
      expect(fills).toHaveLength(1);
      expect(fills[0]!.text).toBe("Scene 1: Sunrise over meadow");
      expect(fills[0]!.proxyId).toBe("px_us_1");

      // Simulate user exporting an MP4 from Flow into watchDir
      const exportedMp4 = path.join(watchDir, "flow_scene1.mp4");
      fs.writeFileSync(exportedMp4, "fake-mp4");
      const futureSec = (clock + 5000) / 1000;
      fs.utimesSync(exportedMp4, futureSec, futureSec);

      const done1 = await svc.completeBrowserJob(batch.jobs[0]!.id, { captureWatchFiles: true });
      expect(done1.state).toBe("completed");
      expect(done1.files).toHaveLength(1);
      expect(done1.files[0]!.kind).toBe("video");
      expect(done1.files[0]!.name).toContain("flow_scene1.mp4");
      // Completing job 1 marks account ready AND automatically opens & fills job 2!
      expect(svc.getAccount(flow1.id)?.state).toBe("ready");
      expect(svc.getJob(batch.jobs[1]!.id)?.state).toBe("waiting_browser");
      expect(fills).toHaveLength(2);
      expect(fills[1]!.text).toBe("Scene 2: Dove flying over clouds");
    } finally {
      db.close();
    }
  });

  it("classifies 100% of Muse pool accounts for manual binding without truncating past 4 or hiding additional-token/needs-login accounts", () => {
    const now = Date.now();
    const accounts = [
      // 6 ready unbound accounts including weekly-100%+extra-tokens and weekly-100%-exhausted
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `acc_r${i + 1}`,
        alias: `121${i}-58`,
        state: "ready" as const,
        quota: {
          readAt: now - 1000,
          usedPercent: i === 0 ? 100 : 50,
          additional: i === 0 ? { remainingLabel: "19B tokens left", remainingApprox: 1.9e10, expiryLabel: "Never expires", usedPercent: 2 } : null,
        },
        lastActiveAt: now - 5000,
      })),
      {
        id: "acc_exhausted",
        alias: "1299-full",
        state: "ready" as const,
        quota: { readAt: now - 1000, usedPercent: 100, additional: null },
        lastActiveAt: now - 5000,
      },
      { id: "acc_new", alias: "new-slot", state: "new" as const, quota: null, lastActiveAt: null },
      { id: "acc_relogin", alias: "expired-slot", state: "needs_login" as const, quota: null, lastActiveAt: null },
      { id: "acc_bound_other", alias: "002小言", state: "ready" as const, quota: null, lastActiveAt: now },
      { id: "acc_bound_self", alias: "003小诺", state: "ready" as const, quota: null, lastActiveAt: now },
      { id: "acc_paused", alias: "paused-slot", state: "paused" as const, quota: null, lastActiveAt: null },
    ];
    const employees = [
      { id: "e_yan", name: "小言", accountId: "acc_bound_other" },
      { id: "e_nuo", name: "003 小诺", accountId: "acc_bound_self" },
      { id: "e_su", name: "004 小苏", accountId: null },
    ];

    const poolForSu = classifyMuseAccountsForBind(accounts, employees, now, "e_su");
    // All 6 ready unbound accounts preserved (no .slice(0, 4)!), exhausted sorted last
    expect(poolForSu.ready).toHaveLength(6);
    expect(poolForSu.ready[5]!.account.id).toBe("acc_exhausted");
    expect(poolForSu.ready[5]!.quotaExhausted).toBe(true);
    // Additional-token account (weekly 100% + 19B extra tokens) is NOT flagged exhausted
    expect(poolForSu.ready.find((x) => x.account.id === "acc_r1")?.quotaExhausted).toBe(false);
    // Unbound new / needs_login accounts preserved for 1-click login + auto-bind
    expect(poolForSu.needsLogin.map((x) => x.account.id).sort()).toEqual(["acc_new", "acc_relogin"]);
    // Already-bound accounts carry ownerName
    expect(poolForSu.boundOther).toHaveLength(2);
    expect(poolForSu.boundOther.find((x) => x.account.id === "acc_bound_other")?.ownerName).toBe("小言");
    // Paused account appears in unavailable with a reason
    expect(poolForSu.unavailable).toHaveLength(1);
    expect(poolForSu.unavailable[0]!.reason).toBeTruthy();
    // Total accounts across buckets = 100% of accounts!
    expect(poolForSu.all).toHaveLength(accounts.length);

    // When inspecting for 003 小诺, her own current account is excluded from target candidates
    const poolForNuo = classifyMuseAccountsForBind(accounts, employees, now, "e_nuo");
    expect(poolForNuo.all.some((x) => x.account.id === "acc_bound_self")).toBe(false);
    expect(poolForNuo.all).toHaveLength(accounts.length - 1);
  });
});
