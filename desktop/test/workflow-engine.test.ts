import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GroupService } from "../src/main/employee/groups";
import { Vault } from "../src/main/vault";
import { WorkflowEngine } from "../src/main/workflow/engine";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import { DEFAULT_WORKFLOW_GRAPH_ID, edgeMatchesCondition, renderEdgePrompt, safeExternalHttpUrl } from "../src/shared/workflow";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("WorkflowEngine, Tool Runners, Asset Sync & Rework Loop", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let wfStore: WorkflowStore;
  let wf: WorkflowService;
  let engine: WorkflowEngine;
  let vault: Vault;
  let fetchMock: typeof fetch;

  beforeEach(() => {
    h = makeStaffHarness();
    vault = new Vault(path.join(h.dir, "vault.json"), {
      available: () => true,
      encrypt: (s) => Buffer.from(`enc:${s}`, "utf8"),
      decrypt: (b) => b.toString("utf8").replace(/^enc:/, ""),
    });
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
    };
    groups = new GroupService(h.staffStore, h.staff, h.tasks, { now: () => h.clock.t, emit });
    wfStore = new WorkflowStore(h.repo);
    wf = new WorkflowService(wfStore, h.staffStore, h.staff, groups, { now: () => h.clock.t, emit }, vault);

    fetchMock = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/images/generations")) {
        // Tiny 1x1 PNG base64
        const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
        return new Response(JSON.stringify({ data: [{ b64_json: pngB64, revised_prompt: "Storyboard frame ready" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/generate")) {
        return new Response(
          JSON.stringify({
            text: "Colab animation finished",
            files: [{ name: "scene1.mp4", mime: "video/mp4", base64: Buffer.from("fake-mp4-bytes").toString("base64") }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    engine = new WorkflowEngine(wfStore, wf, h.staffStore, h.tasks, groups, vault, {
      now: () => h.clock.t,
      emit,
      fetchImpl: fetchMock,
      outputRoot: () => path.join(h.dir, "library"),
      makePreviewUrl: (p) => `muse-media://local/${Buffer.from(p, "utf8").toString("base64url")}`,
    });
  });

  afterEach(() => {
    engine.stop();
    h.close();
  });

  it("validates external URLs, condition matching and prompt templates safely", () => {
    expect(safeExternalHttpUrl("https://api.arena.ai/v1/")).toBe("https://api.arena.ai/v1");
    expect(safeExternalHttpUrl("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000");
    expect(safeExternalHttpUrl("http://169.254.169.254/latest/meta-data")).toBeNull();
    expect(safeExternalHttpUrl("http://example.com")).toBeNull();

    expect(edgeMatchesCondition({ conditionKeyword: "续贴 / viral" }, "这条爆款需要续贴")).toBe(true);
    expect(edgeMatchesCondition({ conditionKeyword: "续贴" }, "普通复盘报告")).toBe(false);
    expect(renderEdgePrompt("Rework:\n{{feedback}}\nBase:\n{{input}}", "Scene 1", "Fix face")).toBe("Rework:\nFix face\nBase:\nScene 1");
  });

  it("syncs Skill and Local Reference Directory assets to all members of a connected group", async () => {
    const e1 = h.staff.create({ name: "Linh", description: "Lead" });
    const e2 = h.staff.create({ name: "An", description: "Writer" });
    const grp = groups.createGroup({ name: "Script", leaderId: e1.id, memberIds: [e1.id, e2.id] });

    const g0 = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    const grpNode = g0.nodes.find((n) => n.kind === "group" && n.refId === grp.id)!;

    const { node: skillNode } = wf.createNode({
      kind: "asset",
      title: "Hook Guide",
      x: 200,
      y: 32,
      config: { assetKind: "skill", slug: "hook-guide", content: "# 3-Second Hook Rules" },
    });
    wf.createEdge({ fromNodeId: skillNode.id, fromPort: "asset_out", toNodeId: grpNode.id, toPort: "asset" });

    const res = await wf.syncAssetNode(skillNode.id);
    expect(res.targetPath).toBe("workspace/custom-skills/hook-guide/SKILL.md");
    expect(res.syncedEmployees).toHaveLength(2);
    expect(h.staff.readFile(e1.id, res.targetPath).bytes.toString("utf8")).toContain("3-Second Hook Rules");
    expect(h.staff.readFile(e2.id, res.targetPath).bytes.toString("utf8")).toContain("3-Second Hook Rules");

    // Local directory indexing
    const refDir = path.join(h.dir, "refs-sample");
    fs.mkdirSync(refDir, { recursive: true });
    fs.writeFileSync(path.join(refDir, "viral_01.mp4"), "demo");
    const { node: dirNode } = wf.createNode({
      kind: "asset",
      title: "Viral Refs",
      x: 420,
      y: 32,
      config: { assetKind: "local_dir", slug: "viral-refs", localPath: refDir },
    });
    wf.createEdge({ fromNodeId: dirNode.id, fromPort: "asset_out", toNodeId: grpNode.id, toPort: "asset" });
    const dirRes = await wf.syncAssetNode(dirNode.id);
    expect(dirRes.targetPath).toBe("memory/ref-dir-viral-refs.md");
    expect(h.staff.readFile(e1.id, dirRes.targetPath).bytes.toString("utf8")).toContain("viral_01.mp4");
  });

  it("executes Arena AI image -> Colab video -> QA Review Gate -> Rework Image loop with Vault secrets and loop guard", async () => {
    const g0 = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    const inputNode = g0.nodes.find((n) => n.kind === "input")!;

    const { node: imgTool } = wf.createNode({
      kind: "tool",
      title: "Arena Image",
      x: 320,
      y: 160,
      config: { provider: "arena_ai", toolMode: "image", baseUrl: "https://api.arena.ai/v1", model: "gpt-image-1" },
    });
    const { node: colabTool } = wf.createNode({
      kind: "tool",
      title: "Colab Motion",
      x: 640,
      y: 160,
      config: { provider: "colab_bridge", toolMode: "video", baseUrl: "https://demo.trycloudflare.com", model: "wan2.1-i2v" },
    });
    const { node: qaGate } = wf.createNode({
      kind: "output",
      title: "QA Review",
      x: 960,
      y: 160,
      config: { targetType: "review_gate" },
    });

    // Store secrets strictly in OS Vault (verify graph only exposes boolean hasSecret)
    const afterSecret = wf.setNodeSecret(imgTool.id, "msk_YOUR_KEY");
    expect(afterSecret.nodes.find((n) => n.id === imgTool.id)?.config.hasSecret).toBe(true);
    wf.setNodeSecret(colabTool.id, "msk_KHOA_CUA_BAN");

    wf.createEdge({ fromNodeId: inputNode.id, toNodeId: imgTool.id, triggerMode: "auto" });
    wf.createEdge({ fromNodeId: imgTool.id, toNodeId: colabTool.id, triggerMode: "auto" });
    wf.createEdge({ fromNodeId: colabTool.id, toNodeId: qaGate.id, triggerMode: "auto" });
    const { edge: reworkImgEdge } = wf.createEdge({
      fromNodeId: qaGate.id,
      toNodeId: imgTool.id,
      kind: "feedback",
      label: "Redraw Frame",
      triggerMode: "approval",
      promptTemplate: "Fix according to note: {{feedback}}\n{{input}}",
      maxLoops: 2,
    });

    // Run end-to-end: Input -> Arena Image (saves PNG) -> Colab Motion (saves MP4) -> stops at QA Review Gate!
    const started = await engine.startRun({ entryNodeId: inputNode.id, inputText: "Snowy Christmas village" });
    expect(started.run.state).toBe("waiting_approval");
    expect(started.steps.map((s) => s.nodeTitle)).toEqual(["Cổng tiếp nhận yêu cầu", "Arena Image", "Colab Motion", "QA Review"]);
    const pending = started.approvals.find((a) => a.state === "pending" && a.reason === "review_gate")!;
    expect(pending).toBeTruthy();
    expect(pending.files.some((f) => f.kind === "video" && f.name.endsWith("scene1.mp4"))).toBe(true);

    // Choose Rework Image branch at the QA Review Gate with reviewer note -> loops back to Arena Image -> Colab -> QA Gate!
    h.clock.t += 120_000;
    const reworked = await engine.approveAndContinue({
      approvalId: pending.id,
      edgeId: reworkImgEdge.id,
      reviewerNote: "Make lighting warmer",
    });
    expect(reworked.run.edgeCounts[reworkImgEdge.id]).toBe(1);
    expect(reworked.steps.filter((s) => s.nodeId === imgTool.id)).toHaveLength(2);
    expect(reworked.approvals.some((a) => a.state === "reworked")).toBe(true);

    // Final approve with no outgoing edge completes the run cleanly
    const latestPending = reworked.approvals.find((a) => a.state === "pending")!;
    const finished = await engine.approveAndContinue({ approvalId: latestPending.id, edgeId: null });
    expect(finished.run.state).toBe("done");

    // Verify studio_pipeline preset lays out all nodes and rework feedback edges cleanly
    const studio = wf.applyPreset(DEFAULT_WORKFLOW_GRAPH_ID, "studio_pipeline");
    expect(studio.nodes.some((n) => n.kind === "tool" && n.config.provider === "arena_ai")).toBe(true);
    expect(studio.nodes.some((n) => n.kind === "tool" && n.config.provider === "colab_bridge")).toBe(true);
    expect(studio.edges.filter((e) => e.kind === "feedback").length).toBeGreaterThanOrEqual(3);
  });
});
