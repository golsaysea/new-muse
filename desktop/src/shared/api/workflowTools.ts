import { z } from "zod";
import type { ApiScope } from "../types";

// Build 6.3 — MCP tools for Mind-Map Workflows, AI Groups, QA Review/Rework Gates, and Local Browser/CDP Sessions.
// Pure TypeScript: zero Node/Electron imports so main, tests, and protocol helpers share one source of truth.

const id = z.string().min(1).max(120);

export const mcpWorkflowSchemas = {
  workflow_graph_get: z.object({ graph_id: id.optional() }).strict(),
  workflow_run_start: z
    .object({
      graph_id: id.optional(),
      entry_node_id: id.optional(),
      input_text: z.string().min(1).max(40_000),
      title: z.string().max(120).optional(),
    })
    .strict(),
  workflow_run_list: z.object({ graph_id: id.optional() }).strict(),
  workflow_run_get: z.object({ run_id: id }).strict(),
  workflow_run_cancel: z.object({ run_id: id }).strict(),
  workflow_approval_list: z.object({ graph_id: id.optional() }).strict(),
  workflow_approval_decide: z
    .object({
      approval_id: id,
      decision: z.enum(["approve", "reject"]),
      edge_id: id.nullable().optional(),
      edited_text: z.string().max(40_000).optional(),
      reviewer_note: z.string().max(4_000).optional(),
      attach_file_path: z.string().min(1).max(1_000).optional(),
    })
    .strict(),
  group_list: z.object({}).strict(),
  group_session_create: z
    .object({
      group_id: id,
      goal: z.string().min(1).max(32_000),
      title: z.string().max(120).optional(),
      mode: z.enum(["task", "chat", "study"]).optional(),
      start_now: z.boolean().optional(),
    })
    .strict(),
  group_session_get: z.object({ session_id: id }).strict(),
  browser_detect: z
    .object({
      extra_ports: z.array(z.number().int().min(1024).max(65535)).max(12).optional(),
    })
    .strict(),
  browser_open_tool: z
    .object({
      node_id: id.optional(),
      graph_id: id.optional(),
      url: z.string().min(1).max(500).optional(),
      mode: z.enum(["builtin_session", "local_browser_cdp"]).optional(),
      browser_id: z.string().max(60).optional(),
      browser_exe_path: z.string().max(1_000).optional(),
      cdp_port: z.number().int().min(1024).max(65535).optional(),
      prompt_to_copy: z.string().max(40_000).optional(),
    })
    .strict(),
  account_bulk_import: z
    .object({
      text: z.string().min(1).max(100_000),
      assign_distinct_proxies: z.boolean().optional(),
      create_employees: z.boolean().optional(),
    })
    .strict(),
  account_open_login: z
    .object({
      account: z.string().min(1).max(120),
    })
    .strict(),
} as const;

export type WorkflowToolName = keyof typeof mcpWorkflowSchemas;

export interface WorkflowToolDef {
  name: WorkflowToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  scope: ApiScope;
  heavy: boolean;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const out = { type: "object" } as const;
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WR = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const WR_OPEN = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const DANGER = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

export const WORKFLOW_TOOLS: WorkflowToolDef[] = [
  {
    name: "workflow_graph_get",
    title: "Get mind-map workflow graph",
    description:
      "Read the user's Fusion-style mind-map workflow graph: all AI employee nodes, AI group containers, input/output ports, external AI tool nodes (Arena AI, ChatGPT, Google Flow, Colab GPU, FFmpeg, showing hasSecret without revealing secrets), team assets, edges, and paused state.",
    inputSchema: obj({ graph_id: { type: "string", description: "Graph id (defaults to wg_default)." } }),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "workflow_run_start",
    title: "Start a mind-map workflow run",
    description:
      "Start executing the mind-map workflow from an entry node (defaults to the first Input node). Drives connected AI employees, AI groups, and external AI tools (API keys stay inside New-muse's encrypted Vault — never exposed to MCP) and pauses at QA Review Gates or manual browser steps.",
    inputSchema: obj(
      {
        graph_id: { type: "string", description: "Graph id (defaults to wg_default)." },
        entry_node_id: { type: "string", description: "Optional node id to start from." },
        input_text: { type: "string", minLength: 1, maxLength: 40000, description: "Initial creative brief or instruction." },
        title: { type: "string", maxLength: 120, description: "Optional run title." },
      },
      ["input_text"],
    ),
    outputSchema: out,
    annotations: WR_OPEN,
    scope: "generate",
    heavy: true,
  },
  {
    name: "workflow_run_list",
    title: "List workflow runs",
    description: "List recent mind-map workflow runs and their current statuses (running, waiting_approval, done, failed, cancelled).",
    inputSchema: obj({ graph_id: { type: "string", description: "Graph id (defaults to wg_default)." } }),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "workflow_run_get",
    title: "Get workflow run details",
    description: "Get every step, output text, generated local media file path (images/MP4), and pending approvals for one workflow run.",
    inputSchema: obj({ run_id: { type: "string", description: "Workflow run id (wr_...)." } }, ["run_id"]),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "workflow_run_cancel",
    title: "Cancel a workflow run",
    description: "Stop an active or paused workflow run and reject its pending approval gates.",
    inputSchema: obj({ run_id: { type: "string", description: "Workflow run id (wr_...)." } }, ["run_id"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "generate",
    heavy: false,
  },
  {
    name: "workflow_approval_list",
    title: "List pending workflow approvals & QA gates",
    description:
      "List all pending human/QA Review Gates and handoffs waiting for a decision, including produced files and outgoing forward/rework branch edges (e.g. Approve -> Publish, Rework Image, Rework Animation).",
    inputSchema: obj({ graph_id: { type: "string", description: "Graph id (defaults to wg_default)." } }),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "workflow_approval_decide",
    title: "Approve, rework, or reject a workflow gate",
    description:
      "Resolve a pending workflow approval or QA Review Gate. Pass decision='approve' with an optional edge_id to route forward or down a rework feedback wire (with reviewer_note / edited_text), or decision='reject'. Optionally attach a local image/MP4 file via attach_file_path before forwarding.",
    inputSchema: obj(
      {
        approval_id: { type: "string", description: "Approval id (wa_...)." },
        decision: { type: "string", enum: ["approve", "reject"] },
        edge_id: { type: ["string", "null"], description: "Outgoing wire id to follow (omit or null for default/terminal approval)." },
        edited_text: { type: "string", maxLength: 40000, description: "Optional edited payload forwarded to the next step." },
        reviewer_note: { type: "string", maxLength: 4000, description: "Review comment or rework instruction injected into {{feedback}}." },
        attach_file_path: { type: "string", maxLength: 1000, description: "Optional local file path (image/MP4) to attach before continuing." },
      },
      ["approval_id", "decision"],
    ),
    outputSchema: out,
    annotations: WR_OPEN,
    scope: "generate",
    heavy: true,
  },
  {
    name: "group_list",
    title: "List AI employee groups",
    description: "List all AI departments/groups on the mind map, including leader employee id, member ids, and shared notes.",
    inputSchema: obj({}),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "group_session_create",
    title: "Start an AI group task or chat session",
    description:
      "Create and run a collaborative session on an AI employee group. In mode='task' (default), the group leader breaks down the goal and dispatches tasks to members.",
    inputSchema: obj(
      {
        group_id: { type: "string", description: "Group id (eg_...)." },
        goal: { type: "string", minLength: 1, maxLength: 32000, description: "Task brief or discussion prompt for the team." },
        title: { type: "string", maxLength: 120 },
        mode: { type: "string", enum: ["task", "chat", "study"], default: "task" },
        start_now: { type: "boolean", default: true },
      },
      ["group_id", "goal"],
    ),
    outputSchema: out,
    annotations: WR_OPEN,
    scope: "generate",
    heavy: true,
  },
  {
    name: "group_session_get",
    title: "Get AI group session messages & summary",
    description: "Read the status, leader summary, and messages of an AI group session.",
    inputSchema: obj({ session_id: { type: "string", description: "Group session id (gs_...)." } }, ["session_id"]),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "browser_detect",
    title: "Detect installed local browsers & running CDP ports",
    description:
      "Discover locally installed Chromium browsers (Chrome, Edge, Brave, Vivaldi, Opera, Chromium) with their profile display names, AND scan localhost CDP ports (127.0.0.1:9222 etc.) to detect already-running debuggable browsers and open tabs. Never reads cookies or passwords.",
    inputSchema: obj({
      extra_ports: {
        type: "array",
        items: { type: "integer", minimum: 1024, maximum: 65535 },
        maxItems: 12,
        description: "Additional localhost CDP ports to probe (e.g. a local Chrome or fingerprint browser debug port).",
      },
    }),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "browser_open_tool",
    title: "Open persistent tool window or user's local browser",
    description:
      "Open a web AI tool (ChatGPT, Google Flow, Arena AI, Colab, or a mind-map tool node) either inside New-muse's sandboxed persistent login window (builtin_session) OR inside the user's own local Chrome/Edge/Brave browser via localhost CDP (local_browser_cdp). Users sign in once manually so passwords are never shared with AI.",
    inputSchema: obj({
      node_id: { type: "string", description: "Optional tool node id on the mind map to use its saved URL/browser settings." },
      graph_id: { type: "string", description: "Graph id (defaults to wg_default)." },
      url: { type: "string", maxLength: 500, description: "Optional HTTPS URL override (e.g. https://chatgpt.com or https://labs.google/fx/tools/flow)." },
      mode: { type: "string", enum: ["builtin_session", "local_browser_cdp"], description: "Built-in persistent window or user's local browser via CDP." },
      browser_id: { type: "string", maxLength: 60, description: "Detected browser id (chrome, edge, brave, vivaldi, opera, chromium)." },
      browser_exe_path: { type: "string", maxLength: 1000, description: "Optional custom browser executable path." },
      cdp_port: { type: "integer", minimum: 1024, maximum: 65535, description: "Localhost CDP debugging port (default 9222)." },
      prompt_to_copy: { type: "string", maxLength: 40000, description: "Optional prompt copied to clipboard for quick pasting." },
    }),
    outputSchema: out,
    annotations: WR,
    scope: "generate",
    heavy: false,
  },
  {
    name: "account_bulk_import",
    title: "Bulk import local Muse account entries",
    description:
      "Import up to 50 local Muse account entries into New-muse (one per line: email, 'alias, email', 'email | https://webmail', or 'alias, email | https://webmail'). Assigns distinct healthy proxies when enabled, saves non-secret email prefill hints and HTTPS-only webmail bookmarks, and always strips password columns. Does not fetch webmail or sign in automatically; the user signs in manually via the Safe-Batch Login Queue or account_open_login.",
    inputSchema: obj(
      {
        text: {
          type: "string",
          minLength: 1,
          maxLength: 100000,
          description: "Newline-separated account list (max 50 rows per call). Passwords are always stripped.",
        },
        assign_distinct_proxies: {
          type: "boolean",
          default: true,
          description: "Auto-assign distinct healthy proxies when available (default true).",
        },
        create_employees: {
          type: "boolean",
          default: false,
          description: "Also create matching AI employees on the Mind Map (default false).",
        },
      },
      ["text"],
    ),
    outputSchema: out,
    annotations: WR,
    scope: "staff",
    heavy: true,
  },
  {
    name: "account_open_login",
    title: "Open interactive Muse login window for an account",
    description:
      "Open New-muse's isolated interactive Muse sign-in window on the user's desktop for one account (by id or exact alias) so the user can manually complete verification and login. Returns the account's current status, email prefill hint, and saved HTTPS webmail bookmark. Never fetches verification codes or submits credentials automatically.",
    inputSchema: obj(
      {
        account: {
          type: "string",
          minLength: 1,
          maxLength: 120,
          description: "Account id or exact alias (case-insensitive).",
        },
      },
      ["account"],
    ),
    outputSchema: out,
    annotations: WR,
    scope: "staff",
    heavy: false,
  },
];

export const WORKFLOW_TOOL_NAMES = new Set<string>(WORKFLOW_TOOLS.map((t) => t.name));
