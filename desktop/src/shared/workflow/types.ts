// Build 6.0 / 6.2 — Fusion-style Node-Graph Workflow types, Tool/Model Provider nodes, Runs & QA Rework Approvals.
// Pure TypeScript: zero Node/Electron/DOM imports so main, renderer and plain Node tests share identical types.

export const WORKFLOW_GRAPH_ID_PREFIX = "wg_";
export const WORKFLOW_NODE_ID_PREFIX = "wn_";
export const WORKFLOW_EDGE_ID_PREFIX = "we_";
export const WORKFLOW_RUN_ID_PREFIX = "wr_";
export const WORKFLOW_STEP_ID_PREFIX = "ws_";
export const WORKFLOW_APPROVAL_ID_PREFIX = "wa_";
export const DEFAULT_WORKFLOW_GRAPH_ID = "wg_default";

export const WORKFLOW_TITLE_MAX = 100;
export const WORKFLOW_DESC_MAX = 1_000;
export const WORKFLOW_CONTENT_MAX = 40_000;
export const WORKFLOW_EDGE_LABEL_MAX = 80;
export const WORKFLOW_KEYWORD_MAX = 120;
export const WORKFLOW_TEMPLATE_MAX = 8_000;
export const WORKFLOW_MAX_LOOPS_MIN = 1;
export const WORKFLOW_MAX_LOOPS_MAX = 20;
export const WORKFLOW_DEFAULT_MAX_LOOPS = 3;
export const WORKFLOW_DEFAULT_COOLDOWN_SEC = 60;
export const WORKFLOW_MAX_RUN_STEPS = 40;
export const WORKFLOW_DEDUP_WINDOW_MS = 5 * 60 * 1000;

export type WorkflowNodeKind = "employee" | "group" | "input" | "output" | "asset" | "router" | "tool" | "idea" | "table" | "board" | "doc";

export interface WorkflowDocData {
  /** Structured Markdown body supporting H1/H2/H3, bullets, checkboxes and voice dictation. */
  body: string;
  /** Optional linked real Google Docs URL (`https://docs.google.com/document/...`). */
  googleUrl?: string;
}

export type BoardBgTheme = "dark" | "charcoal" | "light";
export type BoardNoteColor = "amber" | "sky" | "violet" | "emerald" | "rose" | "slate";

export interface BoardImageItem {
  id: string;
  refId: string;
  name: string;
  mime: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  caption?: string;
  sourceUrl?: string;
}

export interface BoardNoteItem {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  color: BoardNoteColor;
}

export interface BoardSectionItem {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: BoardNoteColor;
}

export interface WorkflowBoardData {
  bg: BoardBgTheme;
  viewport?: { x: number; y: number; zoom: number };
  images: BoardImageItem[];
  notes: BoardNoteItem[];
  sections: BoardSectionItem[];
}

export type WorkflowIdeaColor = "amber" | "sky" | "violet" | "emerald" | "rose" | "slate";
export type WorkflowIdeaStage = "spark" | "hook" | "script" | "review" | "ready";
export type WorkflowPreset = "sync_team" | "video_loop" | "studio_pipeline" | "christian_studio" | "brainstorm_starter";

export interface WorkflowNodeAttachment {
  /** Local reference id in SQLite `refs` table (`muse-media://ref/<refId>`). */
  refId: string;
  name: string;
  mime: string;
  /** Optional public origin URL (e.g. Pinterest pin or web reference page). */
  sourceUrl?: string;
}

export type WorkflowInputSource = "manual" | "portal" | "webhook" | "schedule" | "local_watch";
export type WorkflowOutputTarget = "upstream" | "local_dir" | "portal" | "webhook" | "review_gate";
export type WorkflowAssetKind = "skill" | "doc" | "prompt_template" | "local_dir";
export type WorkflowToolProvider =
  | "openai_compat"
  | "chatgpt_web"
  | "arena_ai"
  | "google_flow"
  | "colab_bridge"
  | "ffmpeg_compose"
  | "web_browser"
  | "hedra"
  | "canva"
  | "facebook_studio"
  | "youtube_studio";
export type WorkflowToolMode = "text" | "image" | "video" | "compose";
export type WorkflowBrowserMode = "api" | "builtin_session" | "local_browser_cdp";
export type WorkflowEdgeKind = "flow" | "feedback" | "asset";
export type WorkflowTriggerMode = "approval" | "manual" | "auto";
export type WorkflowPortSide = "in" | "out" | "asset" | "asset_out";

export interface WorkflowNodeConfig {
  /** Input node settings */
  sourceType?: WorkflowInputSource;
  endpoint?: string;
  scheduleCron?: string;
  portalServiceType?: "renew" | "copy" | "design" | "other";
  defaultBrief?: string;
  /** Output node settings */
  targetType?: WorkflowOutputTarget;
  returnToNodeId?: string | null;
  webhookUrl?: string;
  /** Asset node settings (Skill / Doc / Prompt Template / Local Reference Directory) */
  assetKind?: WorkflowAssetKind;
  slug?: string;
  content?: string;
  localPath?: string;
  /** External Tool / Model Provider node settings (secrets stay in OS Vault, never here) */
  provider?: WorkflowToolProvider;
  toolMode?: WorkflowToolMode;
  baseUrl?: string;
  model?: string;
  aspectRatio?: "9:16" | "16:9" | "1:1" | "4:5";
  outputDir?: string;
  promptPrefix?: string;
  /** Tool execution transport: direct API/bridge, built-in persistent Electron login window, or user's local Chrome/Edge via CDP. */
  browserMode?: WorkflowBrowserMode;
  /** Detected local browser id (`chrome`, `edge`, `brave`, `vivaldi`, `opera`, `chromium`, `custom`). */
  browserId?: string;
  /** Optional custom browser executable path (e.g. portable Chrome or local browser binary). */
  browserExePath?: string;
  /** Localhost CDP debugging port (1024-65535, default 9222) when connecting to user's own browser. */
  cdpPort?: number;
  /** Web workspace URL opened in persistent window or local browser (e.g. https://chatgpt.com, https://labs.google/fx/tools/flow). */
  toolWebUrl?: string;
  /** Friendly account slot label shown to Muse & user (e.g. "FB-US-Main-1"; never stores passwords or cookies). */
  accountLabel?: string;
  /** Short description of what this browser component does for connected Muse employees. */
  capabilityNote?: string;
  /** Optional explicit persistent browser partition/profile slot id (defaults to node.id for per-node isolation). */
  sessionSlot?: string;
  /** Optional linked account id from the Multi-Platform External Account Pool (shares sessionSlot, proxy, and URL). */
  externalAccountId?: string | null;
  /** Optional proxy id from the user's Proxy Pool for built-in persistent browser windows (null = system network / VPN). */
  proxyId?: string | null;
  /** Optional local folder monitored/checked for newly exported media files from this browser component. */
  watchDir?: string;
  /** Read-only indicator populated by main process from OS Vault (never stores the raw secret). */
  hasSecret?: boolean;
  /** Router node settings */
  defaultRouteLabel?: string;
  /** Group / Idea node display / behavior (collapse child brainstorm branches) */
  collapsed?: boolean;
  /** Local brainstorm Idea card color tag */
  ideaColor?: WorkflowIdeaColor;
  /** Local brainstorm Idea card workflow stage */
  ideaStage?: WorkflowIdeaStage;
  /** Render Idea card with sticky-note pad styling (corner fold, warm note pad, quick voice append). */
  stickyMode?: boolean;
  /** Local reference images / screenshot pack attached to an Idea or Asset card (`muse-media://ref/<refId>`). */
  attachments?: WorkflowNodeAttachment[];
  /** Optional web source link (e.g. Pinterest pin, Google Sheet, Google Doc, inspiration URL). */
  sourceUrl?: string;
  /** Structured spreadsheet/table data for Mind-Map Table / Google Sheets nodes (`kind === "table"`). */
  tableData?: { columns: string[]; rows: string[][] };
  /** Google Docs-style rich note/document data (`kind === "doc"`). */
  docData?: WorkflowDocData;
  /** PureRef-style drill-down visual moodboard data (`kind === "board"`). */
  boardData?: WorkflowBoardData;
  /** Tone override for visual grouping */
  tone?: "crimson" | "pine" | "amber" | "sky" | "violet" | "teal";
  /** Optional subtitle / note displayed on node card */
  note?: string;
}

export interface WorkflowNode {
  id: string;
  graphId: string;
  kind: WorkflowNodeKind;
  title: string;
  /** Bound entity id: Employee.id for `employee`, Group.id for `group`, null for standalone nodes. */
  refId: string | null;
  /** Optional container group node id when an employee node is visually grouped inside a group frame. */
  parentNodeId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  config: WorkflowNodeConfig;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface WorkflowEdge {
  id: string;
  graphId: string;
  fromNodeId: string;
  fromPort: WorkflowPortSide;
  toNodeId: string;
  toPort: WorkflowPortSide;
  kind: WorkflowEdgeKind;
  label: string;
  /** Default is `"approval"` so users confirm handoffs before enabling full auto-loops. */
  triggerMode: WorkflowTriggerMode;
  conditionKeyword: string;
  promptTemplate: string;
  maxLoops: number;
  cooldownSec: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface WorkflowViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface WorkflowGraph {
  id: string;
  name: string;
  description: string;
  paused: boolean;
  viewport: WorkflowViewport;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface WorkflowGraphSummary {
  id: string;
  name: string;
  description: string;
  paused: boolean;
  nodeCount: number;
  edgeCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowTemplateItem {
  sourceNodeId: string;
  sourceGraphId: string;
  sourceGraphName: string;
  kind: "tool" | "asset";
  title: string;
  config: WorkflowNodeConfig;
}

export interface WorkflowCleanupResult {
  removedNodes: number;
  cleanedGroups: number;
  affectedGraphIds: string[];
}

export interface WorkflowPoint {
  x: number;
  y: number;
}

export interface WorkflowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---------------------------------------------------------------- Runs, Steps, Approvals & Asset Sync (Phase 2 & 3)

export type WorkflowRunState = "running" | "waiting_approval" | "paused" | "done" | "failed" | "cancelled";
export type WorkflowStepState = "queued" | "running" | "waiting_review" | "done" | "failed" | "cancelled";
export type WorkflowApprovalState = "pending" | "approved" | "reworked" | "rejected";

export interface WorkflowRunFile {
  path: string;
  name: string;
  kind: "image" | "video" | "audio" | "file";
  /** Safe `muse-media://...` or `data:...` preview url when available. */
  previewUrl?: string | null;
}

export interface WorkflowRun {
  id: string;
  graphId: string;
  entryNodeId: string;
  title: string;
  initialInput: string;
  state: WorkflowRunState;
  stepCount: number;
  edgeCounts: Record<string, number>;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  rev: number;
}

export interface WorkflowRunStep {
  id: string;
  runId: string;
  graphId: string;
  nodeId: string;
  nodeKind: WorkflowNodeKind;
  nodeTitle: string;
  edgeId: string | null;
  state: WorkflowStepState;
  inputText: string;
  outputText: string;
  files: WorkflowRunFile[];
  /** Bound Task code (`V-0012`) or GroupSession id (`gs_...`) when backed by Muse. */
  externalRef: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface WorkflowApproval {
  id: string;
  runId: string;
  graphId: string;
  stepId: string;
  fromNodeId: string;
  fromNodeTitle: string;
  /** Next edge being gated (null when gated at an Output Review Gate node with multiple outgoing branches). */
  edgeId: string | null;
  toNodeId: string | null;
  toNodeTitle: string;
  reason: "approval" | "review_gate" | "loop_limit" | "paused" | "manual_tool";
  state: WorkflowApprovalState;
  payloadText: string;
  files: WorkflowRunFile[];
  reviewerNote: string;
  createdAt: number;
  decidedAt: number | null;
}

export interface WorkflowRunDetail {
  run: WorkflowRun;
  steps: WorkflowRunStep[];
  approvals: WorkflowApproval[];
}

export interface WorkflowAssetSyncResult {
  assetNodeId: string;
  assetTitle: string;
  targetPath: string;
  syncedEmployees: { id: string; name: string }[];
  failedEmployees: { id: string; name: string; error: string }[];
}

export interface WorkflowAuditEntry {
  id: string;
  at: number;
  kind: "run_start" | "step_done" | "step_failed" | "approval" | "rework" | "asset_sync" | "pause_toggle" | "guard_blocked";
  summary: string;
  runId?: string | null;
  nodeId?: string | null;
}

export interface DetectedBrowserProfile {
  dirName: string;
  displayName: string;
}

export interface DetectedBrowser {
  id: string;
  name: string;
  exePath: string;
  userDataDir: string | null;
  profiles: DetectedBrowserProfile[];
}

export interface RunningCdpTab {
  id: string;
  title: string;
  url: string;
}

export interface RunningCdpBrowser {
  port: number;
  browser: string;
  webSocketDebuggerUrl: string | null;
  tabs: RunningCdpTab[];
}

export interface BrowserEnvironmentInfo {
  installed: DetectedBrowser[];
  runningCdp: RunningCdpBrowser[];
  scannedPorts: number[];
}

export interface OpenToolBrowserResult {
  mode: "builtin_session" | "local_browser_cdp";
  url: string;
  cdpPort?: number;
  browserName?: string;
  reusedTab?: boolean;
  launched?: boolean;
}

/** Safe, credential-free snapshot of a mounted browser component window/tab shared with Muse employees. */
export interface BrowserSessionSnapshot {
  nodeId: string;
  slotId: string;
  title: string;
  accountLabel: string;
  provider: WorkflowToolProvider;
  mode: "builtin_session" | "local_browser_cdp";
  isOpen: boolean;
  url: string;
  pageTitle: string;
  textExcerpt: string;
  capturedAt: number;
}

/** Structured browser bridge command proposed by a Muse employee (executed locally only after user approval). */
export interface BrowserBridgeAction {
  component: string;
  nodeId?: string;
  action: "open" | "fill_prompt" | "inspect";
  url?: string;
  text?: string;
  summary?: string;
}

/** Result returned by New-muse's local browser bridge after safely opening/navigating/filling a component browser. */
export interface BrowserBridgeExecuteResult {
  ok: boolean;
  mode: "builtin_session" | "local_browser_cdp";
  url: string;
  filled: boolean;
  copiedToClipboard: boolean;
  pageTitle: string;
  textExcerpt: string;
  message: string;
}

/** Latest media/output file discovered in a component browser's download or watch folder. */
export interface BrowserWatchFileResult {
  path: string;
  name: string;
  kind: WorkflowRunFile["kind"];
  sizeBytes: number;
  modifiedAt: number;
}
