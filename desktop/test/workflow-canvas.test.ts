import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GroupService } from "../src/main/employee/groups";
import { WorkflowIpc } from "../src/main/workflow/ipc";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import { COMMANDS } from "../src/shared/ipc";
import {
  boundingBoxOfNodes,
  canConnectPorts,
  DEFAULT_WORKFLOW_GRAPH_ID,
  edgeCreatesCycle,
  portAnchor,
  rectIntersects,
  workflowEdgePath,
} from "../src/shared/workflow";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("shared workflow geometry & cycle rules", () => {
  it("validates port wiring and prevents self-connections or invalid asset links", () => {
    expect(canConnectPorts("input", "out", "group", "in", "n1", "n2")).toEqual({ ok: true, edgeKind: "flow" });
    expect(canConnectPorts("asset", "asset_out", "group", "asset", "a1", "g1")).toEqual({ ok: true, edgeKind: "asset" });
    expect(canConnectPorts("asset", "asset_out", "group", "in", "a1", "g1").ok).toBe(false);
    expect(canConnectPorts("group", "out", "group", "in", "g1", "g1").ok).toBe(false);
  });

  it("detects directed cycles for feedback loops and ignores asset wires", () => {
    const edges = [
      { fromNodeId: "ref", toNodeId: "vid", kind: "flow" as const, enabled: true },
      { fromNodeId: "vid", toNodeId: "pub", kind: "flow" as const, enabled: true },
    ];
    expect(edgeCreatesCycle(edges, "pub", "ref")).toBe(true);
    expect(edgeCreatesCycle(edges, "pub", "vid")).toBe(true);
    expect(edgeCreatesCycle(edges, "in", "ref")).toBe(false);
  });

  it("computes port anchors, forward/backward bezier paths, marquee intersection, and bounding box", () => {
    const a = { x: 100, y: 100, w: 200, h: 100 };
    const b = { x: 500, y: 100, w: 200, h: 100 };
    expect(portAnchor(a, "out")).toEqual({ x: 300, y: 150 });
    expect(portAnchor(b, "in")).toEqual({ x: 500, y: 150 });
    const fwd = workflowEdgePath(portAnchor(a, "out"), portAnchor(b, "in"), "flow");
    expect(fwd.d).toContain("M 300 150");
    const back = workflowEdgePath(portAnchor(b, "out"), portAnchor(a, "in"), "feedback");
    expect(back.labelPos.y).toBeGreaterThan(180);
    expect(rectIntersects({ x: 80, y: 80, w: 50, h: 50 }, a)).toBe(true);
    expect(rectIntersects({ x: 0, y: 0, w: 20, h: 20 }, a)).toBe(false);
    const box = boundingBoxOfNodes([a, b], 24);
    expect(box.x).toBeLessThanOrEqual(80);
    expect(box.w).toBeGreaterThanOrEqual(600);
  });
});

describe("WorkflowService & WorkflowIpc", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let wf: WorkflowService;
  let ipc: WorkflowIpc;

  beforeEach(() => {
    h = makeStaffHarness();
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
    };
    groups = new GroupService(h.staffStore, h.staff, h.tasks, { now: () => h.clock.t, emit });
    wf = new WorkflowService(new WorkflowStore(h.repo), h.staffStore, h.staff, groups, { now: () => h.clock.t, emit });
    ipc = new WorkflowIpc(wf, null, { pickDirectory: async () => "D:\\Refs", openFileDialog: async () => null });
  });

  afterEach(() => h.close());

  it("seeds default graph, supports creating all node kinds, packing employees into a group with edge rewiring, and auto-marking feedback loops", async () => {
    const e1 = h.staff.create({ name: "An", description: "Script" });
    const e2 = h.staff.create({ name: "Binh", description: "Edit" });

    const g0 = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    expect(g0.nodes.some((n) => n.kind === "input")).toBe(true);
    const n1 = g0.nodes.find((n) => n.kind === "employee" && n.refId === e1.id)!;
    const n2 = g0.nodes.find((n) => n.kind === "employee" && n.refId === e2.id)!;
    const inNode = g0.nodes.find((n) => n.kind === "input")!;
    expect(n1).toBeTruthy();
    expect(n2).toBeTruthy();

    // Connect Input -> An, and add an Output node connected from Binh
    wf.createEdge({ fromNodeId: inNode.id, toNodeId: n1.id, label: "Brief" });
    const { node: outNode } = wf.createNode({ kind: "output", title: "Review", x: 700, y: 160, config: { targetType: "review_gate" } });
    wf.createEdge({ fromNodeId: n2.id, toNodeId: outNode.id, label: "Delivery" });

    // Create a local_dir asset node & a prompt_template asset node
    const { node: dirAsset } = wf.createNode({
      kind: "asset",
      title: "Ref Folder",
      x: 400,
      y: 32,
      config: { assetKind: "local_dir", localPath: "D:\\Refs" },
    });
    expect(dirAsset.config.assetKind).toBe("local_dir");

    // Pack An + Binh into a Video Group -> should create real Group & re-wire Input -> Group -> Output
    const packed = wf.groupNodes({ nodeIds: [n1.id, n2.id], name: "Video Team", leaderEmployeeId: e1.id });
    expect(groups.listGroups().some((g) => g.id === packed.groupId && g.leaderId === e1.id && g.memberIds.length === 2)).toBe(true);
    expect(packed.graph.nodes.some((n) => n.id === n1.id || n.id === n2.id)).toBe(false);
    expect(packed.graph.edges.some((e) => e.fromNodeId === inNode.id && e.toNodeId === packed.groupNode.id)).toBe(true);
    expect(packed.graph.edges.some((e) => e.fromNodeId === packed.groupNode.id && e.toNodeId === outNode.id)).toBe(true);

    // Connect Asset -> Group asset port
    const assetEdge = wf.createEdge({
      fromNodeId: dirAsset.id,
      fromPort: "asset_out",
      toNodeId: packed.groupNode.id,
      toPort: "asset",
    });
    expect(assetEdge.edge.kind).toBe("asset");

    // Apply video_loop preset -> creates Research -> Video -> Publishing + feedback & sequel edges with default approval mode
    const presetGraph = wf.applyPreset(DEFAULT_WORKFLOW_GRAPH_ID, "video_loop");
    const feedbackEdges = presetGraph.edges.filter((e) => e.kind === "feedback");
    expect(feedbackEdges.length).toBeGreaterThanOrEqual(2);
    expect(feedbackEdges.every((e) => e.triggerMode === "approval")).toBe(true);
    expect(feedbackEdges.some((e) => e.conditionKeyword === "续贴")).toBe(true);

    // IPC schema & pickDir check
    expect(COMMANDS["workflow.createNode"].safeParse({ kind: "asset", x: 100, y: 200 }).success).toBe(true);
    expect(await ipc.run("workflow.pickDir", {})).toEqual({ path: "D:\\Refs" });
  });
});
