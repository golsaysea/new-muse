import { ApiError, type ApiErrorCode } from "../../shared/api/problem";
import { parseOrThrow } from "../../shared/api/schemas";
import { mcpWorkflowSchemas, type WorkflowToolName } from "../../shared/api/workflowTools";
import { DEFAULT_WORKFLOW_GRAPH_ID } from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { GroupService } from "../employee/groups";
import type { BrowserBridge } from "../workflow/browserBridge";
import type { WorkflowEngine } from "../workflow/engine";
import type { WorkflowService } from "../workflow/service";
import type { StaffToolOut } from "./mcpStaff";

export interface AccountMcpDeps {
  listAccounts: () => { id: string; alias: string; state: string; proxyId: string | null }[];
  bulkImport: (input: { text: string; assignDistinctProxies?: boolean; createEmployees?: boolean }) => {
    created: { id: string; alias: string; email: string; webmailUrl: string | null; proxyId: string | null; employeeId: string | null }[];
    skipped: { line: string; reason: string }[];
    strippedExtraColumns: number;
  };
  openLogin: (id: string) => { id: string; alias: string; state: string; proxyId: string | null };
  emailHint: (id: string) => string | null;
  webmailUrl: (id: string) => string | null;
}

export interface WorkflowMcpDeps {
  workflow: WorkflowService;
  engine: WorkflowEngine;
  groups: GroupService;
  browsers: BrowserBridge;
  /** Optional local account import & interactive login window bridge (staff-scoped; strictly human-in-the-loop). */
  accounts?: AccountMcpDeps | null;
}

const asData = (v: unknown) => v as Record<string, unknown>;

function mapCommandError(e: unknown): never {
  if (e instanceof ApiError) throw e;
  if (e instanceof CommandError) {
    const [status, code]: [number, ApiErrorCode] =
      e.code === "not_found"
        ? [404, "not_found"]
        : e.code === "conflict"
          ? [409, "conflict"]
          : e.code === "unavailable"
            ? [503, "capability_unavailable"]
            : e.code === "forbidden"
              ? [403, "insufficient_scope"]
              : [400, "invalid_request"];
    throw new ApiError(status, code, e.message);
  }
  throw new ApiError(500, "internal_error", e instanceof Error ? e.message : String(e));
}

export async function runWorkflowTool(deps: WorkflowMcpDeps, name: WorkflowToolName, args: unknown): Promise<StaffToolOut> {
  try {
    switch (name) {
      case "workflow_graph_get": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_graph_get, args);
        const graph = deps.workflow.getGraph(a.graph_id ?? DEFAULT_WORKFLOW_GRAPH_ID);
        const nodeSummary = graph.nodes.map((n) => `• [${n.kind}] ${n.title} (${n.id})`).join("\n");
        const text = `Graph ${graph.name} (${graph.id})${graph.paused ? " [PAUSED]" : ""} — ${graph.nodes.length} nodes, ${graph.edges.length} edges\n${nodeSummary}`;
        return { text, data: asData({ graph }), links: [] };
      }

      case "workflow_run_start": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_run_start, args);
        const detail = await deps.engine.startRun({
          graphId: a.graph_id ?? DEFAULT_WORKFLOW_GRAPH_ID,
          entryNodeId: a.entry_node_id ?? null,
          inputText: a.input_text,
          title: a.title,
        });
        const pending = detail.approvals.filter((x) => x.state === "pending");
        const text = `Run ${detail.run.id} (${detail.run.state}) — ${detail.steps.length} step(s), ${pending.length} pending approval(s).`;
        return { text, data: asData(detail), links: [] };
      }

      case "workflow_run_list": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_run_list, args);
        const runs = deps.engine.listRuns(a.graph_id ?? DEFAULT_WORKFLOW_GRAPH_ID);
        const text = runs.length
          ? runs.map((r) => `${r.id} [${r.state}] ${r.title} (${r.stepCount} steps)`).join("\n")
          : "No workflow runs yet.";
        return { text, data: asData({ runs }), links: [] };
      }

      case "workflow_run_get": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_run_get, args);
        const detail = deps.engine.getRunDetail(a.run_id);
        const stepLines = detail.steps
          .map((s) => `• ${s.nodeTitle} [${s.state}]${s.files.length ? ` (${s.files.map((f) => f.name).join(", ")})` : ""}${s.error ? ` — ${s.error}` : ""}`)
          .join("\n");
        const text = `Run ${detail.run.id} [${detail.run.state}] ${detail.run.title}\n${stepLines}`;
        return { text, data: asData(detail), links: [] };
      }

      case "workflow_run_cancel": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_run_cancel, args);
        const detail = deps.engine.cancelRun(a.run_id);
        return { text: `Cancelled run ${detail.run.id}.`, data: asData(detail), links: [] };
      }

      case "workflow_approval_list": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_approval_list, args);
        const graphId = a.graph_id ?? DEFAULT_WORKFLOW_GRAPH_ID;
        const graph = deps.workflow.getGraph(graphId);
        const approvals = deps.engine.listPendingApprovals(graphId).map((ap) => {
          const choices = graph.edges
            .filter((e) => e.fromNodeId === ap.fromNodeId && e.enabled && e.kind !== "asset")
            .map((e) => ({
              edgeId: e.id,
              kind: e.kind,
              label: e.label,
              toNodeId: e.toNodeId,
              toNodeTitle: graph.nodes.find((n) => n.id === e.toNodeId)?.title ?? e.toNodeId,
            }));
          return { ...ap, choices };
        });
        const text = approvals.length
          ? approvals
              .map(
                (ap) =>
                  `${ap.id} [${ap.reason}] ${ap.fromNodeTitle} (run ${ap.runId}, ${ap.files.length} file(s)) — options: ${
                    ap.choices.map((c) => `${c.edgeId}:${c.label || c.toNodeTitle}`).join(", ") || "terminal approve"
                  }`,
              )
              .join("\n")
          : "No pending workflow approvals.";
        return { text, data: asData({ approvals }), links: [] };
      }

      case "workflow_approval_decide": {
        const a = parseOrThrow(mcpWorkflowSchemas.workflow_approval_decide, args);
        if (a.attach_file_path) {
          deps.engine.attachFileToApproval(a.approval_id, a.attach_file_path);
        }
        if (a.decision === "reject") {
          const detail = deps.engine.rejectApproval(a.approval_id, a.reviewer_note ?? "");
          return { text: `Rejected approval ${a.approval_id} (run ${detail.run.id} is now ${detail.run.state}).`, data: asData(detail), links: [] };
        }
        const detail = await deps.engine.approveAndContinue({
          approvalId: a.approval_id,
          edgeId: a.edge_id,
          editedText: a.edited_text,
          reviewerNote: a.reviewer_note,
        });
        return { text: `Approved ${a.approval_id} (run ${detail.run.id} is now ${detail.run.state}).`, data: asData(detail), links: [] };
      }

      case "group_list": {
        parseOrThrow(mcpWorkflowSchemas.group_list, args);
        const groups = deps.groups.listGroups();
        const text = groups.length
          ? groups.map((g) => `${g.id} — ${g.name} (${g.memberIds.length} member(s), leader=${g.leaderId ?? "none"})`).join("\n")
          : "No AI groups yet.";
        return { text, data: asData({ groups }), links: [] };
      }

      case "group_session_create": {
        const a = parseOrThrow(mcpWorkflowSchemas.group_session_create, args);
        const detail = deps.groups.createSession({
          title: a.title || a.goal.split("\n")[0]!.slice(0, 60),
          scope: "group",
          mode: a.mode ?? "task",
          groupIds: [a.group_id],
          primaryGroupId: a.group_id,
          goal: a.goal,
          startNow: a.start_now ?? true,
        });
        return {
          text: `Group session ${detail.session.id} [${detail.session.state}] started on ${a.group_id}.`,
          data: asData(detail),
          links: [],
        };
      }

      case "group_session_get": {
        const a = parseOrThrow(mcpWorkflowSchemas.group_session_get, args);
        const detail = deps.groups.sessionDetail(a.session_id);
        const text = `Session ${detail.session.id} [${detail.session.state}] ${detail.session.title} — ${detail.messages.length} message(s)${
          detail.session.summary ? `\nSummary: ${detail.session.summary}` : ""
        }`;
        return { text, data: asData(detail), links: [] };
      }

      case "browser_detect": {
        const a = parseOrThrow(mcpWorkflowSchemas.browser_detect, args);
        const env = await deps.browsers.detectEnvironment(a.extra_ports ?? []);
        const instLines = env.installed.map((b) => `• ${b.name} (${b.id}): ${b.exePath} [${b.profiles.length} profile(s)]`).join("\n");
        const cdpLines = env.runningCdp
          .map((c) => `• CDP 127.0.0.1:${c.port} (${c.browser}) — ${c.tabs.length} open tab(s)`)
          .join("\n");
        const text = [
          `Installed local browsers (${env.installed.length}):`,
          instLines || "(none found)",
          `Running localhost CDP browsers (${env.runningCdp.length}, scanned ${env.scannedPorts.join(", ")}):`,
          cdpLines || "(none listening on localhost CDP)",
        ].join("\n");
        return { text, data: asData(env), links: [] };
      }

      case "browser_open_tool": {
        const a = parseOrThrow(mcpWorkflowSchemas.browser_open_tool, args);
        const graph = deps.workflow.getGraph(a.graph_id ?? DEFAULT_WORKFLOW_GRAPH_ID);
        const node = a.node_id ? graph.nodes.find((n) => n.id === a.node_id) ?? null : null;
        const url = node ? deps.browsers.resolveToolWebUrl(node, a.url) : a.url || "https://chatgpt.com";
        const mode =
          a.mode ??
          (node?.config.browserMode === "local_browser_cdp" || a.cdp_port || a.browser_id || a.browser_exe_path
            ? "local_browser_cdp"
            : "builtin_session");
        const result = await deps.browsers.openToolBrowser({
          slotId: node?.id ?? "mcp_tool",
          title: node?.title ?? "New-muse Tool Browser",
          url,
          mode,
          browserId: a.browser_id ?? node?.config.browserId,
          browserExePath: a.browser_exe_path ?? node?.config.browserExePath,
          cdpPort: a.cdp_port ?? node?.config.cdpPort,
          promptToCopy: a.prompt_to_copy,
        });
        const text =
          result.mode === "local_browser_cdp"
            ? `Opened ${result.url} in ${result.browserName ?? "local browser"} on CDP 127.0.0.1:${result.cdpPort} (${
                result.reusedTab ? "activated existing tab" : result.launched ? "launched persistent CDP profile" : "opened new tab"
              }).`
            : `Opened ${result.url} in New-muse built-in persistent session window.`;
        return { text, data: asData(result), links: [] };
      }

      case "account_bulk_import": {
        if (!deps.accounts) throw new CommandError("Account management bridge is unavailable", "unavailable");
        const a = parseOrThrow(mcpWorkflowSchemas.account_bulk_import, args);
        const res = deps.accounts.bulkImport({
          text: a.text,
          assignDistinctProxies: a.assign_distinct_proxies ?? true,
          createEmployees: a.create_employees ?? false,
        });
        const lines = res.created.map(
          (x) => `• ${x.alias} (${x.id})${x.email ? ` <${x.email}>` : ""}${x.webmailUrl ? ` [webmail saved]` : ""}`,
        );
        const text = [
          `Imported ${res.created.length} account(s), skipped ${res.skipped.length}${
            res.strippedExtraColumns ? `, stripped extra columns on ${res.strippedExtraColumns} line(s)` : ""
          }.`,
          ...lines,
          res.created.length
            ? "Accounts are queued as not-yet-signed-in; open New-muse > Accounts > Safe-Batch Login Queue (or call account_open_login) to sign in manually."
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        return { text, data: asData(res), links: [] };
      }

      case "account_open_login": {
        if (!deps.accounts) throw new CommandError("Account management bridge is unavailable", "unavailable");
        const a = parseOrThrow(mcpWorkflowSchemas.account_open_login, args);
        const needle = a.account.trim();
        const needleLower = needle.toLowerCase();
        const all = deps.accounts.listAccounts();
        const found = all.find((x) => x.id === needle) ?? all.find((x) => x.alias.toLowerCase() === needleLower);
        if (!found) throw new CommandError("Không còn tài khoản này", "not_found");
        const updated = deps.accounts.openLogin(found.id);
        const email = deps.accounts.emailHint(found.id);
        const webmailUrl = deps.accounts.webmailUrl(found.id);
        const text = [
          `Opened interactive Muse login window for ${updated.alias} (${updated.id}) [state=${updated.state}].`,
          email ? `Email hint: ${email}` : "",
          webmailUrl ? `Saved webmail bookmark: ${webmailUrl}` : "",
          "Please complete verification and sign-in manually in the New-muse desktop window.",
        ]
          .filter(Boolean)
          .join("\n");
        return { text, data: asData({ account: updated, email, webmailUrl, opened: true }), links: [] };
      }
    }
  } catch (e) {
    mapCommandError(e);
  }
}
