import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpHandler, type McpHttpRequest } from "../src/main/api/mcp";
import type { ApiService, KeyCtx } from "../src/main/api/service";
import { GroupService } from "../src/main/employee/groups";
import { Vault } from "../src/main/vault";
import { BrowserBridge } from "../src/main/workflow/browserBridge";
import { WorkflowEngine } from "../src/main/workflow/engine";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import { toolsFor } from "../src/shared/api/mcpProtocol";
import { STAFF_TOOLS } from "../src/shared/api/staffTools";
import { WORKFLOW_TOOLS } from "../src/shared/api/workflowTools";
import { DEFAULT_WORKFLOW_GRAPH_ID } from "../src/shared/workflow";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("Antigravity MCP Tools for Workflows, Groups & Local Browser/CDP", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let wfStore: WorkflowStore;
  let wf: WorkflowService;
  let browsers: BrowserBridge;
  let engine: WorkflowEngine;
  let mcp: McpHandler;
  const builtinOpened: string[] = [];

  const callMcp = async (scope: KeyCtx["scope"], body: Record<string, unknown>) => {
    const req: McpHttpRequest = {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-protocol-version": "2025-11-25" },
      body: Buffer.from(JSON.stringify(body), "utf8"),
      ctx: { id: "k1", name: "antigravity", scope },
      base: "http://127.0.0.1:47821",
      signal: new AbortController().signal,
    };
    return mcp.handle(req);
  };

  beforeEach(() => {
    builtinOpened.length = 0;
    h = makeStaffHarness();
    const vault = new Vault(path.join(h.dir, "vault.json"), {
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
    browsers = new BrowserBridge({
      profileRoot: () => path.join(h.dir, "tool-browsers"),
      openBuiltinSession: async (_slot, url) => {
        builtinOpened.push(url);
      },
      platform: "win32",
      env: { PROGRAMFILES: h.dir, "PROGRAMFILES(X86)": h.dir, LOCALAPPDATA: h.dir, APPDATA: h.dir },
      exists: (p) => fs.existsSync(p),
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
    });
    engine = new WorkflowEngine(wfStore, wf, h.staffStore, h.tasks, groups, vault, {
      now: () => h.clock.t,
      emit,
      outputRoot: () => path.join(h.dir, "library"),
      makePreviewUrl: (p) => `muse-media://local/${Buffer.from(p, "utf8").toString("base64url")}`,
      openBrowser: (opts) => browsers.openToolBrowser(opts),
    });
    mcp = new McpHandler({
      service: {} as ApiService,
      staff: null,
      workflow: { workflow: wf, engine, groups, browsers },
      version: "1.0.7",
      take: () => undefined,
    });
  });

  afterEach(() => {
    engine.stop();
    h.close();
  });

  it("keeps legacy toolsFor default unchanged and exposes scoped workflow/group/browser tools when enabled", async () => {
    // Legacy tests expect exact 9 + 24 tools when workflow flag is omitted
    expect(toolsFor("2025-11-25", "staff")).toHaveLength(9 + STAFF_TOOLS.length);
    expect(toolsFor("2025-11-25", "staff", true, true)).toHaveLength(9 + STAFF_TOOLS.length + WORKFLOW_TOOLS.length);

    // Read-only key only sees read-only workflow tools
    const readList = await callMcp("read", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const readNames = ((readList.json as { result: { tools: { name: string }[] } }).result.tools).map((x) => x.name);
    expect(readNames).toContain("workflow_graph_get");
    expect(readNames).toContain("browser_detect");
    expect(readNames).not.toContain("workflow_run_start");
    expect(readNames).not.toContain("browser_open_tool");

    // Calling a generate-scoped workflow tool with a read key returns isError insufficient_scope
    const denied = await callMcp("read", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "workflow_run_start", arguments: { input_text: "hello" } },
    });
    expect((denied.json as { result: { isError?: boolean } }).result.isError).toBe(true);
  });

  it("lets an MCP agent read the graph, open a persistent Flow/GPT window, run a workflow, attach output and approve", async () => {
    const g0 = wf.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    const inputNode = g0.nodes.find((n) => n.kind === "input")!;
    const { node: flowNode } = wf.createNode({
      kind: "tool",
      title: "Google Flow Persistent",
      x: 340,
      y: 160,
      config: {
        provider: "google_flow",
        toolMode: "video",
        browserMode: "builtin_session",
        toolWebUrl: "https://labs.google/fx/tools/flow",
      },
    });
    wf.createEdge({ fromNodeId: inputNode.id, toNodeId: flowNode.id, triggerMode: "auto" });

    // 1. Inspect graph via MCP
    const gRes = await callMcp("generate", {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "workflow_graph_get", arguments: {} },
    });
    const gData = (gRes.json as { result: { structuredContent: { graph: { nodes: { id: string }[] } } } }).result.structuredContent;
    expect(gData.graph.nodes.some((n) => n.id === flowNode.id)).toBe(true);

    // 2. Start workflow run -> automatically opens persistent Google Flow window and holds for media attachment!
    const runRes = await callMcp("generate", {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "workflow_run_start", arguments: { entry_node_id: inputNode.id, input_text: "Winter puppy short film" } },
    });
    const runData = (runRes.json as { result: { structuredContent: { run: { id: string; state: string } } } }).result.structuredContent;
    expect(runData.run.state).toBe("waiting_approval");
    expect(builtinOpened).toEqual(["https://labs.google/fx/tools/flow"]);

    // 3. List pending approvals via MCP
    const apList = await callMcp("read", {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "workflow_approval_list", arguments: {} },
    });
    const approvals = (apList.json as { result: { structuredContent: { approvals: { id: string }[] } } }).result.structuredContent.approvals;
    expect(approvals).toHaveLength(1);

    // 4. Attach a real local file and approve via MCP -> completes the run!
    const sampleMp4 = path.join(h.dir, "flow_clip.mp4");
    fs.writeFileSync(sampleMp4, "fake-mp4-output");
    const decided = await callMcp("generate", {
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "workflow_approval_decide",
        arguments: {
          approval_id: approvals[0]!.id,
          decision: "approve",
          attach_file_path: sampleMp4,
          reviewer_note: "Looks clean",
        },
      },
    });
    const finalRun = (decided.json as { result: { structuredContent: { run: { state: string } } } }).result.structuredContent.run;
    expect(finalRun.state).toBe("done");

    // 5. Verify browser_detect & group_list via MCP
    const bRes = await callMcp("read", {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "browser_detect", arguments: {} },
    });
    expect((bRes.json as { result: { isError?: boolean } }).result.isError).toBeFalsy();

    const e1 = h.staff.create({ name: "Minh", description: "Director" });
    const grp = groups.createGroup({ name: "Film Team", leaderId: e1.id, memberIds: [e1.id] });
    const grpList = await callMcp("read", {
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: { name: "group_list", arguments: {} },
    });
    const listedGroups = (grpList.json as { result: { structuredContent: { groups: { id: string }[] } } }).result.structuredContent.groups;
    expect(listedGroups.some((x) => x.id === grp.id)).toBe(true);
  });
});
