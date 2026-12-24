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
  const loginOpened: string[] = [];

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
    loginOpened.length = 0;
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
    const mockAccounts: { id: string; alias: string; state: string; proxyId: string | null }[] = [];
    const mockEmails: Record<string, string> = {};
    const mockWebmails: Record<string, string> = {};
    mcp = new McpHandler({
      service: {} as ApiService,
      staff: null,
      workflow: {
        workflow: wf,
        engine,
        groups,
        browsers,
        accounts: {
          listAccounts: () => [...mockAccounts],
          bulkImport: ({ text }) => {
            const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
            const created = lines.map((line, i) => {
              const id = `acc_${mockAccounts.length + 1}`;
              const parts = line.split(/[|,]/).map((x) => x.trim()).filter(Boolean);
              const url = parts.find((x) => x.startsWith("https://")) ?? null;
              const nonUrl = parts.filter((x) => x !== url);
              const email = nonUrl.find((x) => x.includes("@")) ?? "";
              const alias = nonUrl.find((x) => x !== email) ?? email.split("@")[0] ?? `Acc${i + 1}`;
              const rec = { id, alias, state: "new", proxyId: "p1" };
              mockAccounts.push(rec);
              if (email) mockEmails[id] = email;
              if (url) mockWebmails[id] = url;
              return { id, alias, email, webmailUrl: url, proxyId: "p1", employeeId: null };
            });
            return { created, skipped: [], strippedExtraColumns: 0 };
          },
          openLogin: (id) => {
            const found = mockAccounts.find((x) => x.id === id)!;
            loginOpened.push(found.id);
            return found;
          },
          emailHint: (id) => mockEmails[id] ?? null,
          webmailUrl: (id) => mockWebmails[id] ?? null,
        },
      },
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

  it("enforces staff scope on account_bulk_import and account_open_login and returns webmail bookmarks for manual login", async () => {
    // Generate-scoped key must not see or invoke staff-only account tools
    const genList = await callMcp("generate", { jsonrpc: "2.0", id: 20, method: "tools/list" });
    const genNames = ((genList.json as { result: { tools: { name: string }[] } }).result.tools).map((x) => x.name);
    expect(genNames).not.toContain("account_bulk_import");
    expect(genNames).not.toContain("account_open_login");

    const denied = await callMcp("generate", {
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "account_bulk_import", arguments: { text: "a@example.com" } },
    });
    expect((denied.json as { result: { isError?: boolean } }).result.isError).toBe(true);

    // Staff-scoped key imports account + HTTPS webmail bookmark and opens interactive desktop login window
    const imp = await callMcp("staff", {
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: {
        name: "account_bulk_import",
        arguments: {
          text: "M001, alice01@example.com | https://webmail.example.com/?email=alice01%40example.com",
          assign_distinct_proxies: true,
        },
      },
    });
    const impData = (imp.json as { result: { isError?: boolean; structuredContent: { created: { id: string; alias: string; webmailUrl: string | null }[] } } }).result;
    expect(impData.isError).toBeFalsy();
    expect(impData.structuredContent.created).toHaveLength(1);
    expect(impData.structuredContent.created[0]!.alias).toBe("M001");
    expect(impData.structuredContent.created[0]!.webmailUrl).toBe("https://webmail.example.com/?email=alice01%40example.com");

    const opened = await callMcp("staff", {
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "account_open_login", arguments: { account: "m001" } },
    });
    const openData = (opened.json as { result: { isError?: boolean; structuredContent: { opened: boolean; email: string; webmailUrl: string } } }).result;
    expect(openData.isError).toBeFalsy();
    expect(openData.structuredContent.opened).toBe(true);
    expect(openData.structuredContent.email).toBe("alice01@example.com");
    expect(openData.structuredContent.webmailUrl).toBe("https://webmail.example.com/?email=alice01%40example.com");
    expect(loginOpened).toEqual([impData.structuredContent.created[0]!.id]);
  });
});
