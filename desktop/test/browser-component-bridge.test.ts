import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GroupService } from "../src/main/employee/groups";
import { WorkflowEngine } from "../src/main/workflow/engine";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import {
  buildMountedBrowserContextPrompt,
  canConnectPorts,
  DEFAULT_WORKFLOW_GRAPH_ID,
  extractBrowserActionsFromReply,
  getMountedBrowserTools,
  isBrowserComponentNode,
  nodePorts,
  redactSensitivePageText,
  resolveBrowserSlotId,
  sanitizeNodeConfig,
  sanitizeUrlForAiContext,
  type BrowserSessionSnapshot,
  type WorkflowGraph,
  type WorkflowNode,
} from "../src/shared/workflow";
import { BrowserBridge } from "../src/main/workflow/browserBridge";
import { makeStaffHarness } from "./staffHarness";

function makeNode(overrides: Partial<WorkflowNode> & Pick<WorkflowNode, "id" | "kind" | "title">): WorkflowNode {
  return {
    graphId: "wg_default",
    refId: null,
    parentNodeId: null,
    x: 100,
    y: 100,
    w: 240,
    h: 120,
    config: {},
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
    ...overrides,
  };
}

describe("Browser Component Nodes & Bidirectional Muse Bridge (v1.0.10)", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("sanitizes URLs and redacts secrets/tokens before sharing context with cloud AI", () => {
    const dirty = "https://user:superpass@studio.youtube.com/channel/UC123?tab=reels&access_token=secret123&code=oauth999&api_key=sk-abc#id_token=jwtpart";
    const clean = sanitizeUrlForAiContext(dirty);
    expect(clean).toBe("https://studio.youtube.com/channel/UC123?tab=reels");
    expect(clean).not.toContain("superpass");
    expect(clean).not.toContain("secret123");
    expect(clean).not.toContain("oauth999");
    expect(clean).not.toContain("jwtpart");

    // Rejects SSRF & unsafe schemes
    expect(sanitizeUrlForAiContext("http://169.254.169.254/latest/meta-data")).toBe("");
    expect(sanitizeUrlForAiContext("file:///C:/Users/secret.txt")).toBe("");
    expect(sanitizeUrlForAiContext("javascript:alert(1)")).toBe("");

    // Redacts accidental tokens/keys/passwords from page text while preserving creative content
    const rawPage = [
      "Hedra Character Studio — Draft 3 ready",
      "Authorization: Bearer abcdefghijklmnop123456",
      "JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890",
      "Key sk-proj-1234567890abcdefghij and msk_secretvalue12345",
      "password=myRealPassword123",
    ].join("\n");
    const safeText = redactSensitivePageText(rawPage);
    expect(safeText).toContain("Hedra Character Studio — Draft 3 ready");
    expect(safeText).not.toContain("abcdefghijklmnop123456");
    expect(safeText).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(safeText).not.toContain("sk-proj-1234567890");
    expect(safeText).not.toContain("msk_secretvalue12345");
    expect(safeText).not.toContain("myRealPassword123");
  });

  it("allows mounting browser component nodes onto employee and group nodes and builds desensitized AI context", () => {
    expect(nodePorts("tool")).toContain("asset_out");
    expect(canConnectPorts("tool", "asset_out", "employee", "asset", "wn_hedra", "wn_emp")).toEqual({
      ok: true,
      edgeKind: "asset",
    });
    expect(canConnectPorts("tool", "asset_out", "group", "asset", "wn_fb", "wn_grp")).toEqual({
      ok: true,
      edgeKind: "asset",
    });

    const hedra = makeNode({
      id: "wn_hedra",
      kind: "tool",
      title: "Hedra US Studio",
      config: {
        provider: "hedra",
        browserMode: "builtin_session",
        toolWebUrl: "https://www.hedra.com/app?token=should-never-leak",
        accountLabel: "Hedra-US-1",
        capabilityNote: "Generate 9:16 character lip-sync clips",
        sessionSlot: "hedra_us_1",
      },
    });
    const fb = makeNode({
      id: "wn_fb",
      kind: "tool",
      title: "Facebook Reels Hub",
      config: {
        provider: "facebook_studio",
        browserMode: "builtin_session",
        toolWebUrl: "https://business.facebook.com/latest/composer",
        accountLabel: "FB-Faith-Main",
      },
    });
    const ffmpeg = makeNode({
      id: "wn_ff",
      kind: "tool",
      title: "FFmpeg Local",
      config: { provider: "ffmpeg_compose", browserMode: "api" },
    });
    const grp = makeNode({ id: "wn_grp", kind: "group", title: "Animation Team", refId: "eg_anim" });
    const emp = makeNode({ id: "wn_emp", kind: "employee", title: "Xiao Nuo", refId: "emp_1", parentNodeId: "wn_grp" });

    expect(isBrowserComponentNode(hedra)).toBe(true);
    expect(isBrowserComponentNode(fb)).toBe(true);
    expect(isBrowserComponentNode(ffmpeg)).toBe(false);
    expect(resolveBrowserSlotId(hedra)).toBe("hedra_us_1");

    const graph: Pick<WorkflowGraph, "nodes" | "edges"> = {
      nodes: [hedra, fb, ffmpeg, grp, emp],
      edges: [
        {
          id: "we_1",
          graphId: "wg_default",
          fromNodeId: "wn_hedra",
          fromPort: "asset_out",
          toNodeId: "wn_emp",
          toPort: "asset",
          kind: "asset",
          label: "",
          triggerMode: "approval",
          conditionKeyword: "",
          promptTemplate: "",
          maxLoops: 3,
          cooldownSec: 60,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
          rev: 1,
        },
        {
          id: "we_2",
          graphId: "wg_default",
          fromNodeId: "wn_fb",
          fromPort: "asset_out",
          toNodeId: "wn_grp",
          toPort: "asset",
          kind: "asset",
          label: "",
          triggerMode: "approval",
          conditionKeyword: "",
          promptTemplate: "",
          maxLoops: 3,
          cooldownSec: 60,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
          rev: 1,
        },
        {
          id: "we_3",
          graphId: "wg_default",
          fromNodeId: "wn_ff",
          fromPort: "asset_out",
          toNodeId: "wn_emp",
          toPort: "asset",
          kind: "asset",
          label: "",
          triggerMode: "approval",
          conditionKeyword: "",
          promptTemplate: "",
          maxLoops: 3,
          cooldownSec: 60,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
          rev: 1,
        },
      ],
    };

    // Employee inherits group-mounted browser components AND keeps directly-mounted ones; FFmpeg excluded
    const empMounted = getMountedBrowserTools(graph, { employeeId: "emp_1" });
    expect(empMounted.map((n) => n.id).sort()).toEqual(["wn_fb", "wn_hedra"]);

    const snaps = new Map<string, BrowserSessionSnapshot>([
      [
        "wn_hedra",
        {
          nodeId: "wn_hedra",
          slotId: "hedra_us_1",
          title: "Hedra US Studio",
          accountLabel: "Hedra-US-1",
          provider: "hedra",
          mode: "builtin_session",
          isOpen: true,
          url: "https://www.hedra.com/app/project/42",
          pageTitle: "Hedra — Project 42",
          textExcerpt: "Scene ready to render Bearer hiddenToken999999999",
          capturedAt: Date.now(),
        },
      ],
    ]);

    const prompt = buildMountedBrowserContextPrompt(empMounted, snaps);
    expect(prompt).toContain("[LOCAL BROWSER COMPONENTS CONNECTED TO YOU]");
    expect(prompt).toContain("Hedra-US-1");
    expect(prompt).toContain("https://www.hedra.com/app/project/42");
    expect(prompt).toContain("Never ask for passwords or cookies");
    expect(prompt).not.toContain("should-never-leak");
    expect(prompt).not.toContain("hiddenToken999999999");

    // Parses Muse fenced browser-action blocks and filters unsafe URLs
    const museReply = [
      "Here is the video prompt to load into Hedra:",
      "```browser-action",
      JSON.stringify({
        component: "Hedra-US-1",
        action: "fill_prompt",
        url: "https://www.hedra.com/app",
        text: "Warm golden morning light over peaceful American meadow, gentle narration",
        summary: "Fill morning prayer visual prompt in Hedra",
      }),
      "```",
      "```browser-action",
      JSON.stringify({
        component: "wn_fb",
        action: "open",
        url: "http://169.254.169.254/latest/meta-data",
        summary: "Unsafe metadata url should be stripped",
      }),
      "```",
    ].join("\n");

    const parsed = extractBrowserActionsFromReply(museReply, empMounted);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.nodeId).toBe("wn_hedra");
    expect(parsed[0]!.action).toBe("fill_prompt");
    expect(parsed[0]!.url).toBe("https://www.hedra.com/app");
    expect(parsed[0]!.text).toContain("Warm golden morning light");
    expect(parsed[1]!.nodeId).toBe("wn_fb");
    expect(parsed[1]!.url).toBeUndefined(); // SSRF target stripped
  });

  it("inspects sessions, fills prompts via builtin bridge, and lists safe recent watch files", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nm-bridge-v10-"));
    temps.push(tmp);
    const watchDir = path.join(tmp, "downloads");
    fs.mkdirSync(watchDir, { recursive: true });
    const oldImg = path.join(watchDir, "scene1.png");
    const newVid = path.join(watchDir, "final_cut.mp4");
    const blockedExe = path.join(watchDir, "installer.exe");
    fs.writeFileSync(oldImg, "pngdata");
    fs.writeFileSync(newVid, "mp4data");
    fs.writeFileSync(blockedExe, "MZ");
    const nowSec = Date.now() / 1000;
    fs.utimesSync(oldImg, nowSec - 60, nowSec - 60);
    fs.utimesSync(newVid, nowSec, nowSec);

    const opened: { slotId: string; url: string }[] = [];
    const filled: { slotId: string; text: string }[] = [];
    const copied: string[] = [];

    const bridge = new BrowserBridge({
      profileRoot: () => path.join(tmp, "profiles"),
      openBuiltinSession: async (slotId, url) => {
        opened.push({ slotId, url });
      },
      inspectBuiltinSession: async () => ({
        isOpen: true,
        url: "https://labs.google/fx/tools/flow?code=oauthSecret123",
        pageTitle: "Google Flow Studio",
        textExcerpt: "Ready to render sk-secretkey1234567890abcdef",
      }),
      fillBuiltinSession: async (slotId, text) => {
        filled.push({ slotId, text });
        return {
          filled: true,
          url: "https://labs.google/fx/tools/flow",
          pageTitle: "Google Flow Studio",
          textExcerpt: "Prompt filled successfully",
        };
      },
      copyText: (t) => copied.push(t),
    });

    const node = makeNode({
      id: "wn_flow",
      kind: "tool",
      title: "Flow Main",
      config: {
        provider: "google_flow",
        browserMode: "builtin_session",
        toolWebUrl: "https://labs.google/fx/tools/flow",
        accountLabel: "Flow-1",
        sessionSlot: "flow_main",
        watchDir,
      },
    });

    const snap = await bridge.inspectToolSession(node);
    expect(snap.isOpen).toBe(true);
    expect(snap.slotId).toBe("flow_main");
    expect(snap.url).toBe("https://labs.google/fx/tools/flow");
    expect(snap.textExcerpt).not.toContain("sk-secretkey1234567890abcdef");

    const execRes = await bridge.executeToolBridgeAction(node, {
      action: "fill_prompt",
      text: "Cinematic sunrise over Rocky Mountains, 9:16 vertical",
    });
    expect(execRes.ok).toBe(true);
    expect(execRes.filled).toBe(true);
    expect(execRes.copiedToClipboard).toBe(true);
    expect(opened).toEqual([{ slotId: "flow_main", url: "https://labs.google/fx/tools/flow" }]);
    expect(filled).toEqual([{ slotId: "flow_main", text: "Cinematic sunrise over Rocky Mountains, 9:16 vertical" }]);
    expect(copied).toEqual(["Cinematic sunrise over Rocky Mountains, 9:16 vertical"]);

    // Rejects SSRF target override
    await expect(
      bridge.executeToolBridgeAction(node, {
        action: "open",
        url: "http://169.254.169.254/latest/meta-data",
      }),
    ).rejects.toThrow();

    // Lists newest safe media files and excludes .exe
    const files = bridge.listRecentWatchFiles(node, 5);
    expect(files.map((f) => f.name)).toEqual(["final_cut.mp4", "scene1.png"]);
    expect(files[0]!.kind).toBe("video");
    expect(files[1]!.kind).toBe("image");
  });

  it("injects desensitized mounted browser context into WorkflowEngine employee prompts", async () => {
    const h = makeStaffHarness();
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
    };
    const groups = new GroupService(h.staffStore, h.staff, h.tasks, { now: () => h.clock.t, emit });
    const wfStore = new WorkflowStore(h.repo);
    const wf = new WorkflowService(wfStore, h.staffStore, h.staff, groups, { now: () => h.clock.t, emit }, null);
    const engine = new WorkflowEngine(wfStore, wf, h.staffStore, h.tasks, groups, null, {
      now: () => h.clock.t,
      emit,
      outputRoot: () => path.join(h.dir, "library"),
      makePreviewUrl: (p) => `muse-media://local/${path.basename(p)}`,
      inspectToolSession: async (node) => ({
        nodeId: node.id,
        slotId: resolveBrowserSlotId(node),
        title: node.title,
        accountLabel: node.config.accountLabel || "",
        provider: node.config.provider ?? "web_browser",
        mode: "builtin_session",
        isOpen: true,
        url: "https://www.hedra.com/app",
        pageTitle: "Hedra Studio Live",
        textExcerpt: "Ready for voiceover & prompt",
        capturedAt: h.clock.t,
      }),
    });

    try {
      const emp = h.staff.create({ name: "Animator", description: "Video creator" });
      const g0 = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
      const empNode = g0.nodes.find((n) => n.kind === "employee" && n.refId === emp.id)!;
      const { node: hedraNode } = wf.createNode({
        kind: "tool",
        title: "Hedra Channel 1",
        x: 320,
        y: 40,
        config: {
          provider: "hedra",
          browserMode: "builtin_session",
          toolWebUrl: "https://www.hedra.com/app?token=topsecret999",
          accountLabel: "Hedra-Main-1",
          capabilityNote: "Animate Christian morning prayer avatar",
        },
      });
      wf.createEdge({
        fromNodeId: hedraNode.id,
        fromPort: "asset_out",
        toNodeId: empNode.id,
        toPort: "asset",
      });

      const detail = await engine.startRun({
        graphId: DEFAULT_WORKFLOW_GRAPH_ID,
        entryNodeId: empNode.id,
        inputText: "Prepare a 15-second morning prayer animation prompt.",
      });
      const step = detail.steps.find((s) => s.nodeId === empNode.id);
      expect(step?.externalRef).toMatch(/^task:/);
      const taskCode = step!.externalRef!.replace(/^task:/, "");
      const sentTurn = h.tasks.detail(taskCode).turns[0]!;
      expect(sentTurn.message).toContain("[LOCAL BROWSER COMPONENTS CONNECTED TO YOU]");
      expect(sentTurn.message).toContain("Hedra-Main-1");
      expect(sentTurn.message).toContain("https://www.hedra.com/app");
      expect(sentTurn.message).toContain("Hedra Studio Live");
      expect(sentTurn.message).not.toContain("topsecret999");
    } finally {
      engine.stop();
      h.close();
    }
  });

  it("supports chatgpt_web preset and passes dedicated proxyId through to builtin browser sessions", async () => {
    const cfg = sanitizeNodeConfig("tool", {
      provider: "chatgpt_web",
      proxyId: "px_us_01",
      accountLabel: "GPT-Plus-1",
    });
    expect(cfg.provider).toBe("chatgpt_web");
    expect(cfg.browserMode).toBe("builtin_session");
    expect(cfg.proxyId).toBe("px_us_01");

    const gptNode = makeNode({
      id: "wn_gpt_web",
      kind: "tool",
      title: "ChatGPT Account 1",
      config: cfg,
    });
    expect(isBrowserComponentNode(gptNode)).toBe(true);

    const openCalls: { slotId: string; url: string; proxyId: string | null | undefined }[] = [];
    const bridge = new BrowserBridge({
      profileRoot: () => os.tmpdir(),
      openBuiltinSession: async (slotId, url, _title, opts) => {
        openCalls.push({ slotId, url, proxyId: opts?.proxyId });
      },
      fillBuiltinSession: async () => ({
        filled: true,
        url: "https://chatgpt.com",
        pageTitle: "ChatGPT",
        textExcerpt: "Ready",
      }),
    });

    const res = await bridge.executeToolBridgeAction(gptNode, {
      action: "fill_prompt",
      text: "Draft 3 US Christian morning prayer hooks",
    });
    expect(res.ok).toBe(true);
    expect(res.filled).toBe(true);
    expect(openCalls).toEqual([{ slotId: "wn_gpt_web", url: "https://chatgpt.com", proxyId: "px_us_01" }]);
  });
});
