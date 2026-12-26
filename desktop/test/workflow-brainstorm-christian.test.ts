import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GroupService } from "../src/main/employee/groups";
import { WorkflowEngine } from "../src/main/workflow/engine";
import { WorkflowIpc } from "../src/main/workflow/ipc";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import {
  canConnectPorts,
  collectBranchContext,
  DEFAULT_WORKFLOW_GRAPH_ID,
  extractIdeasFromReply,
  hiddenByCollapse,
} from "../src/shared/workflow";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("Local Brainstorming Idea Nodes, AI Branching & Christian 8-Group Blueprint", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let wfStore: WorkflowStore;
  let wf: WorkflowService;
  let engine: WorkflowEngine;
  let ipc: WorkflowIpc;

  beforeEach(() => {
    h = makeStaffHarness();
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
    };
    groups = new GroupService(h.staffStore, h.staff, h.tasks, { now: () => h.clock.t, emit });
    wfStore = new WorkflowStore(h.repo);
    wf = new WorkflowService(wfStore, h.staffStore, h.staff, groups, { now: () => h.clock.t, emit });
    engine = new WorkflowEngine(wfStore, wf, h.staffStore, h.tasks, groups, null, {
      now: () => h.clock.t,
      emit,
      outputRoot: () => h.dir,
      makePreviewUrl: (p) => `muse-media://local/${encodeURIComponent(p)}`,
    });
    ipc = new WorkflowIpc(wf, engine, { pickDirectory: async () => null, openFileDialog: async () => null });
  });

  afterEach(async () => {
    engine.stop();
    await h.staff.idle().catch(() => undefined);
    h.close();
  });

  it("supports Idea node wiring, Tab child & Enter sibling spawning, subtree collapse, and upstream context collection", async () => {
    expect(canConnectPorts("idea", "out", "idea", "in", "a", "b")).toEqual({ ok: true, edgeKind: "flow" });
    expect(canConnectPorts("idea", "out", "group", "in", "a", "g")).toEqual({ ok: true, edgeKind: "flow" });
    expect(canConnectPorts("employee", "out", "idea", "in", "e", "a")).toEqual({ ok: true, edgeKind: "flow" });

    const { node: root } = wf.createNode({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      kind: "idea",
      title: "US Morning Prayer Hooks",
      x: 80,
      y: 120,
      config: { note: "Focus on anxious parents in US/CA/AU/NZ", ideaColor: "amber", ideaStage: "spark" },
    });

    // Spawn 2 child branches (Tab / AI extract)
    const spawned = (await ipc.run("workflow.spawnIdeaBranches", {
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      parentNodeId: root.id,
      mode: "child",
      items: [
        { title: "Mother crying in car", note: "30s guided prayer + pinned fellowship invite", ideaStage: "hook" },
        { title: "Waiting for medical test", note: "Peace & Psalm 23 comfort", ideaStage: "script" },
      ],
    })) as { createdNodes: { id: string; x: number; y: number }[] };
    expect(spawned.createdNodes).toHaveLength(2);
    expect(spawned.createdNodes[0]!.x).toBeGreaterThan(root.x + root.w);

    // Spawn a sibling branch under the same parent (Enter)
    const sib = wf.spawnIdeaBranches({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      parentNodeId: spawned.createdNodes[0]!.id,
      mode: "sibling",
      items: [{ title: "2 AM insomnia comfort" }],
    });
    expect(sib.createdNodes).toHaveLength(1);
    expect(sib.createdNodes[0]!.x).toBe(spawned.createdNodes[0]!.x);

    // Upstream context walk includes root + target leaf cleanly
    const ctx = collectBranchContext(sib.graph, spawned.createdNodes[0]!.id);
    expect(ctx).toContain("US Morning Prayer Hooks");
    expect(ctx).toContain("Mother crying in car");

    // Collapsing root hides its 3 child idea branches
    wf.updateNode(root.id, { config: { ...root.config, collapsed: true } });
    const afterCollapse = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    const { hiddenNodeIds, collapsedCounts } = hiddenByCollapse(afterCollapse);
    expect(hiddenNodeIds.size).toBe(3);
    expect(collapsedCounts.get(root.id)).toBe(3);
  });

  it("extracts structured idea branches from numbered, bulleted, and plain-text AI replies", () => {
    const bulletReply = [
      "1. **Life Hook + Heaven**: Open with a tired commuter in rain, transition into peaceful golden dawn.",
      "2. **Specific Prayer**: Pray directly for parents waiting on hospital test results.",
      "- **Myth Busting**: Gently explain the true context of Jeremiah 29:11.",
    ].join("\n");
    const parsed = extractIdeasFromReply(bulletReply, 6);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]!.title).toBe("Life Hook + Heaven");
    expect(parsed[0]!.note).toContain("commuter");
    expect(parsed[2]!.title).toBe("Myth Busting");

    const plain = extractIdeasFromReply("First calm paragraph about trusting God in silence.\n\nSecond paragraph inviting prayer requests.", 4);
    expect(plain).toHaveLength(2);
  });

  it("applies the 8-group Christian short-form studio blueprint with 3 hubs, 5 specialized teams, SOP assets & sequel loop", async () => {
    const proj = wf.createGraph({ name: "US Christian Shorts" });
    const built = (await ipc.run("workflow.applyPreset", {
      graphId: proj.id,
      preset: "christian_studio",
    })) as { nodes: { kind: string; title: string; config: { content?: string } }[]; edges: { kind: string; conditionKeyword: string }[] };

    const groupNodes = built.nodes.filter((n) => n.kind === "group");
    const ideaNodes = built.nodes.filter((n) => n.kind === "idea");
    const assetNodes = built.nodes.filter((n) => n.kind === "asset");
    const outputNodes = built.nodes.filter((n) => n.kind === "output");
    const feedbackEdges = built.edges.filter((e) => e.kind === "feedback");

    expect(groupNodes).toHaveLength(8); // 3 mid-office hubs + 5 specialized content groups
    expect(ideaNodes.length).toBeGreaterThanOrEqual(1);
    expect(assetNodes).toHaveLength(2);
    expect(assetNodes.some((a) => a.config.content?.includes("Two-Tier Conversion Funnel"))).toBe(true);
    expect(outputNodes).toHaveLength(1);
    expect(feedbackEdges.length).toBeGreaterThanOrEqual(3); // QA rework + comment feedback + Part-2 sequel
    expect(feedbackEdges.some((e) => e.conditionKeyword === "续贴")).toBe(true);
  });
});
