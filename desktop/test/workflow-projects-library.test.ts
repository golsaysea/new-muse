import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { CommandError } from "../src/main/commandError";
import { GroupService } from "../src/main/employee/groups";
import { WorkflowIpc } from "../src/main/workflow/ipc";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import {
  pickNextSpeaker,
  type GroupMessage,
  type GroupParticipant,
  type GroupSession,
} from "../src/shared/employee";
import { DEFAULT_WORKFLOW_GRAPH_ID } from "../src/shared/workflow";
import { seedAccounts } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("Multi-project mind maps, global library, force-clean & active relay", () => {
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
    wf = new WorkflowService(new WorkflowStore(h.repo), h.staffStore, h.staff, groups, {
      now: () => h.clock.t,
      emit,
    });
    ipc = new WorkflowIpc(wf, null, {
      pickDirectory: async () => null,
      openFileDialog: async () => null,
    });
  });

  afterEach(async () => {
    await h.staff.idle().catch(() => undefined);
    h.close();
  });

  it("supports multi-project CRUD, duplication, global template aggregation, and protects the final project", async () => {
    const initial = await ipc.run("workflow.listGraphs", {});
    expect((initial as { id: string }[]).some((g) => g.id === DEFAULT_WORKFLOW_GRAPH_ID)).toBe(true);

    // Create a second project and add reusable Tool + Asset nodes
    const projB = wf.createGraph({ name: "YouTube Shorts Q2", description: "Daily short videos" });
    expect(projB.id).not.toBe(DEFAULT_WORKFLOW_GRAPH_ID);
    expect(projB.nodes.some((n) => n.kind === "input")).toBe(true);

    const { node: toolNode } = wf.createNode({
      graphId: projB.id,
      kind: "tool",
      title: "Arena Image Gen",
      x: 320,
      y: 160,
      config: { provider: "arena_ai", outputKind: "image", model: "flux-pro" },
    });
    const { node: assetNode } = wf.createNode({
      graphId: projB.id,
      kind: "asset",
      title: "Hook Prompts",
      x: 320,
      y: 340,
      config: { assetKind: "prompt_template", content: "Write a 3-second scroll-stopping hook." },
    });
    const inNode = projB.nodes.find((n) => n.kind === "input")!;
    wf.createEdge({ graphId: projB.id, fromNodeId: inNode.id, toNodeId: toolNode.id, label: "Prompt" });

    // Duplicate project B -> C
    const projC = wf.duplicateGraph(projB.id, "TikTok Clone");
    expect(projC.name).toBe("TikTok Clone");
    expect(projC.nodes.length).toBe(projB.nodes.length + 2); // input + tool + asset
    expect(projC.edges.length).toBe(1);

    // Global templates deduplicate identical tool/asset configs across projects B and C
    const templates = wf.listGlobalTemplates();
    const arenaTpls = templates.filter((t) => t.title === "Arena Image Gen");
    const hookTpls = templates.filter((t) => t.title === "Hook Prompts");
    expect(arenaTpls.length).toBe(1);
    expect(hookTpls.length).toBe(1);
    expect(assetNode.kind).toBe("asset");

    // Delete projC and projB cleanly
    const delC = wf.deleteGraph(projC.id);
    expect(delC.deleted).toBe(true);
    const delB = wf.deleteGraph(projB.id);
    expect(delB.deleted).toBe(true);

    // Deleting the sole remaining project must throw validation error
    expect(() => wf.deleteGraph(DEFAULT_WORKFLOW_GRAPH_ID)).toThrow(CommandError);
  });

  it("force-detaches and force-deletes stuck/broken employees and sweeps orphan/broken nodes across projects", async () => {
    const [accBad, accGood] = await seedAccounts(h, ["BadAcc", "GoodAcc"]);
    FakeHttpChannel.fsOf(accBad).seed("SOUL.md", "# BrokenBot\n");
    FakeHttpChannel.fsOf(accGood).seed("SOUL.md", "# ZombieBot\n");

    const brokenEmp = await h.staff.createFromAccount({ name: "BrokenBot", handle: "brokenbot", accountId: accBad });
    const stuckEmp = await h.staff.createFromAccount({ name: "ZombieBot", handle: "zombiebot", accountId: accGood });
    h.repo.updateAccount(accBad, { state: "needs_login" });

    // Simulate a stuck running task on ZombieBot so standard remove() refuses with "busy"
    const stuckTask = h.staffStore.insertTask(
      {
        employeeId: stuckEmp.id,
        employeeName: stuckEmp.name,
        employeeHandle: stuckEmp.handle,
        title: "Frozen render",
        prompt: "Render clip",
        clientRequestId: "req_stuck_001",
      },
      h.clock.t,
    );
    h.staffStore.updateTask(stuckTask.seq, { state: "running", startedAt: h.clock.t }, h.clock.t);

    expect(() => h.staff.remove(stuckEmp.id, stuckEmp.name)).toThrow(CommandError);

    // Place both employees into a group and onto a second project
    const g = groups.createGroup({ name: "Video Squad", memberIds: [brokenEmp.id, stuckEmp.id], leaderId: brokenEmp.id });
    const proj2 = wf.createGraph({ name: "Project 2" });
    wf.createNode({ graphId: proj2.id, kind: "employee", title: brokenEmp.name, refId: brokenEmp.id, x: 260, y: 120 });
    wf.createNode({ graphId: proj2.id, kind: "employee", title: stuckEmp.name, refId: stuckEmp.id, x: 520, y: 120 });

    // Force-detach works on BrokenBot without blocking
    const detached = h.staff.forceDetach(brokenEmp.id);
    expect(detached.accountId).toBeNull();

    // Force-delete works on ZombieBot even while its task is running and auto-removes it from groups!
    h.staff.forceRemove(stuckEmp.id);
    expect(h.staffStore.getEmployee(stuckEmp.id)).toBeNull();
    expect(h.staffStore.getTask(stuckTask.seq)?.state).toBe("cancelled");
    expect(h.staffStore.getGroup(g.id)!.memberIds).not.toContain(stuckEmp.id);

    // Also simulate a stale/zombie member reference left in SQLite from an older build
    h.repo.db
      .prepare("INSERT OR IGNORE INTO employee_group_members(group_id,employee_id,joined_at) VALUES(?,?,?)")
      .run(g.id, "emp_deleted_ghost", h.clock.t);

    // Cross-project cleanup removes broken/unlinked employee nodes + repairs stale group members
    const cleanup = wf.cleanupBrokenNodes({ removeBrokenAccountNodes: true });
    expect(cleanup.removedNodes).toBeGreaterThanOrEqual(1);
    expect(cleanup.cleanedGroups).toBe(1);

    const updatedProj2 = wf.getGraph(proj2.id);
    expect(updatedProj2.nodes.some((n) => n.refId === stuckEmp.id)).toBe(false);
    expect(updatedProj2.nodes.some((n) => n.refId === brokenEmp.id)).toBe(false);

    const updatedGroup = h.staffStore.getGroup(g.id)!;
    expect(updatedGroup.memberIds).not.toContain("emp_deleted_ghost");
  });

  it("drives active multi-round group relay chats and skips members without accounts", () => {
    const participants: GroupParticipant[] = [
      { employeeId: "e1", name: "Linh", handle: "linh", avatar: 1, description: "Lead", groupId: "g1", groupName: "Team", isLeader: true, hasAccount: true },
      { employeeId: "e2", name: "Broken", handle: "broken", avatar: 2, description: "No account", groupId: "g1", groupName: "Team", isLeader: false, hasAccount: false },
      { employeeId: "e3", name: "An", handle: "an", avatar: 3, description: "Editor", groupId: "g1", groupName: "Team", isLeader: false, hasAccount: true },
    ];
    const baseSession: Pick<GroupSession, "mode" | "round" | "maxRounds" | "primaryGroupId"> = {
      mode: "chat",
      round: 0,
      maxRounds: 8,
      primaryGroupId: "g1",
    };
    const msgs: (Pick<GroupMessage, "senderType" | "senderId" | "content"> & { senderRole?: string })[] = [
      { senderType: "user", senderId: null, senderRole: "user:relay:3", content: "Coordinate our shared link" },
    ];

    // Round 1 -> e1 (Linh)
    const d1 = pickNextSpeaker({ session: baseSession, participants, messages: msgs });
    expect(d1).toMatchObject({ action: "ask", participant: { employeeId: "e1" }, reason: "leader_open" });
    msgs.push({ senderType: "leader", senderId: "e1", content: "Here is my plan" });

    // Round 2 -> skips e2 (hasAccount: false), picks e3 (An)
    const d2 = pickNextSpeaker({ session: { ...baseSession, round: 1 }, participants, messages: msgs });
    expect(d2).toMatchObject({ action: "ask", participant: { employeeId: "e3" }, reason: "round_robin" });
    msgs.push({ senderType: "member", senderId: "e3", content: "Got it, confirmed" });

    // Round 3 -> wraps back to e1 (Linh) for final relay turn
    const d3 = pickNextSpeaker({ session: { ...baseSession, round: 2 }, participants, messages: msgs });
    expect(d3).toMatchObject({ action: "ask", participant: { employeeId: "e1" }, reason: "round_robin" });
    msgs.push({ senderType: "leader", senderId: "e1", content: "All set!" });

    // After 3 relay replies -> waits for user
    const d4 = pickNextSpeaker({ session: { ...baseSession, round: 3 }, participants, messages: msgs });
    expect(d4).toEqual({ action: "wait_user" });
  });

  it("handles group approve-all cleanly when no pending approvals exist", async () => {
    const [acc] = await seedAccounts(h, ["CoreAcc"]);
    FakeHttpChannel.fsOf(acc).seed("SOUL.md", "# Linh\n");
    const emp = await h.staff.createFromAccount({ name: "Linh", handle: "linh", accountId: acc });
    const g = groups.createGroup({ name: "Core", memberIds: [emp.id], leaderId: emp.id });
    const res = groups.approvePendingForGroup(g.id);
    expect(res).toEqual({ approvedTasks: [] });
  });
});
