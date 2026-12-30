import type {
  BrowserBridgeAction,
  BrowserSessionSnapshot,
  WorkflowAssetKind,
  WorkflowBrowserMode,
  WorkflowEdge,
  WorkflowEdgeKind,
  WorkflowGraph,
  WorkflowIdeaColor,
  WorkflowIdeaStage,
  WorkflowInputSource,
  WorkflowNode,
  WorkflowNodeAttachment,
  WorkflowNodeConfig,
  WorkflowNodeKind,
  WorkflowOutputTarget,
  WorkflowPoint,
  WorkflowPortSide,
  WorkflowRect,
  WorkflowToolMode,
  WorkflowToolProvider,
  WorkflowTriggerMode,
} from "./types";
import { sanitizeBoardData, sanitizeDocData, sanitizeTableData } from "../mindmapPack";
import {
  WORKFLOW_CONTENT_MAX,
  WORKFLOW_DEFAULT_COOLDOWN_SEC,
  WORKFLOW_DEFAULT_MAX_LOOPS,
  WORKFLOW_EDGE_LABEL_MAX,
  WORKFLOW_KEYWORD_MAX,
  WORKFLOW_MAX_LOOPS_MAX,
  WORKFLOW_MAX_LOOPS_MIN,
  WORKFLOW_TEMPLATE_MAX,
  WORKFLOW_TITLE_MAX,
} from "./types";

// Pure geometry, port anchor calculation, validation, cycle detection, condition routing & Colab snippet helpers.
// Zero DOM / Node dependencies so both React canvas and unit tests share identical logic.

export const GRID_SNAP = 16;

export const DEFAULT_NODE_SIZE: Record<WorkflowNodeKind, { w: number; h: number }> = {
  employee: { w: 232, h: 108 },
  group: { w: 300, h: 210 },
  input: { w: 220, h: 104 },
  output: { w: 224, h: 108 },
  asset: { w: 224, h: 112 },
  router: { w: 210, h: 102 },
  tool: { w: 244, h: 122 },
  idea: { w: 240, h: 128 },
  table: { w: 320, h: 196 },
  board: { w: 300, h: 214 },
  doc: { w: 284, h: 178 },
};

export const VALID_NODE_KINDS: ReadonlySet<WorkflowNodeKind> = new Set([
  "employee",
  "group",
  "input",
  "output",
  "asset",
  "router",
  "tool",
  "idea",
  "table",
  "board",
  "doc",
]);

export const VALID_IDEA_COLORS: ReadonlySet<WorkflowIdeaColor> = new Set([
  "amber",
  "sky",
  "violet",
  "emerald",
  "rose",
  "slate",
]);

export const VALID_IDEA_STAGES: ReadonlySet<WorkflowIdeaStage> = new Set([
  "spark",
  "hook",
  "script",
  "review",
  "ready",
]);

export const VALID_INPUT_SOURCES: ReadonlySet<WorkflowInputSource> = new Set([
  "manual",
  "portal",
  "webhook",
  "schedule",
  "local_watch",
]);

export const VALID_OUTPUT_TARGETS: ReadonlySet<WorkflowOutputTarget> = new Set([
  "upstream",
  "local_dir",
  "portal",
  "webhook",
  "review_gate",
]);

export const VALID_ASSET_KINDS: ReadonlySet<WorkflowAssetKind> = new Set([
  "skill",
  "doc",
  "prompt_template",
  "local_dir",
]);

export const VALID_TOOL_PROVIDERS: ReadonlySet<WorkflowToolProvider> = new Set([
  "openai_compat",
  "chatgpt_web",
  "arena_ai",
  "google_flow",
  "colab_bridge",
  "ffmpeg_compose",
  "web_browser",
  "hedra",
  "canva",
  "facebook_studio",
  "youtube_studio",
]);

export const BROWSER_FIRST_PROVIDERS: ReadonlySet<WorkflowToolProvider> = new Set([
  "chatgpt_web",
  "google_flow",
  "web_browser",
  "hedra",
  "canva",
  "facebook_studio",
  "youtube_studio",
]);

export const VALID_TOOL_MODES: ReadonlySet<WorkflowToolMode> = new Set([
  "text",
  "image",
  "video",
  "compose",
]);

export const VALID_TRIGGER_MODES: ReadonlySet<WorkflowTriggerMode> = new Set([
  "approval",
  "manual",
  "auto",
]);

export const DEFAULT_TOOL_BASE_URL: Record<WorkflowToolProvider, string> = {
  openai_compat: "https://api.openai.com/v1",
  chatgpt_web: "https://chatgpt.com",
  arena_ai: "https://api.arena.ai/v1",
  google_flow: "https://labs.google/fx/tools/flow",
  colab_bridge: "",
  ffmpeg_compose: "",
  web_browser: "",
  hedra: "https://www.hedra.com/app",
  canva: "https://www.canva.com",
  facebook_studio: "https://business.facebook.com/latest/composer",
  youtube_studio: "https://studio.youtube.com",
};

export const DEFAULT_TOOL_MODEL: Record<WorkflowToolProvider, string> = {
  openai_compat: "gpt-image-1",
  chatgpt_web: "chatgpt-web",
  arena_ai: "gpt-image-1",
  google_flow: "veo-3",
  colab_bridge: "wan2.1-i2v",
  ffmpeg_compose: "slideshow-mp4",
  web_browser: "browser-session",
  hedra: "hedra-character",
  canva: "canva-studio",
  facebook_studio: "meta-business-suite",
  youtube_studio: "youtube-studio",
};

export const DEFAULT_TOOL_WEB_URL: Record<WorkflowToolProvider, string> = {
  openai_compat: "https://chatgpt.com",
  chatgpt_web: "https://chatgpt.com",
  arena_ai: "https://arena.ai",
  google_flow: "https://labs.google/fx/tools/flow",
  colab_bridge: "https://colab.research.google.com",
  ffmpeg_compose: "",
  web_browser: "https://",
  hedra: "https://www.hedra.com/app",
  canva: "https://www.canva.com",
  facebook_studio: "https://business.facebook.com/latest/composer",
  youtube_studio: "https://studio.youtube.com",
};

export const VALID_BROWSER_MODES: ReadonlySet<WorkflowBrowserMode> = new Set([
  "api",
  "builtin_session",
  "local_browser_cdp",
]);

export const DEFAULT_CDP_PORTS: readonly number[] = [9222, 9223, 9224, 9225, 9229, 9333];

export function clampCdpPort(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 9222;
  return Math.max(1024, Math.min(65535, n));
}

/** Copy-ready Python FastAPI server for any Google Colab notebook (ComfyUI / Wan2.1 / CogVideoX / AnimateDiff). */
export const COLAB_BRIDGE_SNIPPET = `# Paste into a Google Colab cell to connect your GPU notebook to New-muse
!pip -q install fastapi uvicorn pyngrok

import os, base64, uvicorn, threading
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

TOKEN = os.environ.get("MUSE_COLAB_TOKEN", "msk_YOUR_KEY")
app = FastAPI()

class JobReq(BaseModel):
    prompt: str
    model: str = "wan2.1-i2v"
    aspect_ratio: str = "9:16"
    images_base64: list[str] = []

@app.post("/generate")
def generate(req: JobReq, authorization: str = Header(default="")):
    if authorization != f"Bearer {TOKEN}":
        raise HTTPException(status_code=401, detail="Invalid token")
    # TODO: call your Colab image/video pipeline here and save output_path
    output_path = "/content/output.mp4"
    # Return text summary and optional base64 media file
    files = []
    if os.path.exists(output_path):
        with open(output_path, "rb") as f:
            files.append({
                "name": "colab_output.mp4",
                "mime": "video/mp4",
                "base64": base64.b64encode(f.read()).decode("ascii"),
            })
    return {"text": f"Generated with {req.model}: {req.prompt[:120]}", "files": files}

threading.Thread(target=lambda: uvicorn.run(app, host="127.0.0.1", port=8000), daemon=True).start()
# Expose with Cloudflare Quick Tunnel (copy the https://*.trycloudflare.com URL into New-muse):
# !cloudflared tunnel --url http://127.0.0.1:8000
`;

// eslint-disable-next-line no-control-regex
const CTRL_SINGLE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CTRL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function snapCoord(v: number, grid = GRID_SNAP): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v / grid) * grid;
}

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 0.9;
  return Math.max(0.35, Math.min(1.6, Number(z.toFixed(2))));
}

export function clampMaxLoops(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : WORKFLOW_DEFAULT_MAX_LOOPS;
  return Math.max(WORKFLOW_MAX_LOOPS_MIN, Math.min(WORKFLOW_MAX_LOOPS_MAX, n));
}

export function clampCooldownSec(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : WORKFLOW_DEFAULT_COOLDOWN_SEC;
  return Math.max(0, Math.min(86_400, n));
}

export function cleanSingleLine(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.normalize("NFC").replace(CTRL_SINGLE, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function cleanMultiLine(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.normalize("NFC").replace(/\r\n?/g, "\n").replace(CTRL_MULTI, "").slice(0, max);
}

export function sanitizeNodeTitle(raw: unknown, fallback: string): string {
  const s = cleanSingleLine(raw, WORKFLOW_TITLE_MAX);
  return s || fallback;
}

export function sanitizeEdgeLabel(raw: unknown): string {
  return cleanSingleLine(raw, WORKFLOW_EDGE_LABEL_MAX);
}

export function sanitizeKeyword(raw: unknown): string {
  return cleanSingleLine(raw, WORKFLOW_KEYWORD_MAX);
}

export function sanitizePromptTemplate(raw: unknown): string {
  return cleanMultiLine(raw, WORKFLOW_TEMPLATE_MAX);
}

/** Allows HTTPS URLs or loopback HTTP (`127.0.0.1` / `localhost`) and rejects link-local/metadata SSRF targets. */
export function safeExternalHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host === "169.254.169.254" || host === "metadata.google.internal") return null;
    if (u.protocol === "https:") return u.toString().replace(/\/+$/, "");
    if (u.protocol === "http:" && (host === "127.0.0.1" || host === "localhost" || host === "::1")) {
      return u.toString().replace(/\/+$/, "");
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeNodeConfig(kind: WorkflowNodeKind, raw: unknown): WorkflowNodeConfig {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: WorkflowNodeConfig = {};
  if (typeof src.note === "string") out.note = cleanMultiLine(src.note, 2_000);
  if (typeof src.tone === "string" && ["crimson", "pine", "amber", "sky", "violet", "teal"].includes(src.tone)) {
    out.tone = src.tone as WorkflowNodeConfig["tone"];
  }
  if (kind === "input") {
    out.sourceType = VALID_INPUT_SOURCES.has(src.sourceType as WorkflowInputSource) ? (src.sourceType as WorkflowInputSource) : "manual";
    if (typeof src.endpoint === "string") out.endpoint = cleanSingleLine(src.endpoint, 400);
    if (typeof src.scheduleCron === "string") out.scheduleCron = cleanSingleLine(src.scheduleCron, 120);
    if (typeof src.portalServiceType === "string" && ["renew", "copy", "design", "other"].includes(src.portalServiceType)) {
      out.portalServiceType = src.portalServiceType as WorkflowNodeConfig["portalServiceType"];
    }
    if (typeof src.defaultBrief === "string") out.defaultBrief = cleanMultiLine(src.defaultBrief, WORKFLOW_TEMPLATE_MAX);
  } else if (kind === "output") {
    out.targetType = VALID_OUTPUT_TARGETS.has(src.targetType as WorkflowOutputTarget) ? (src.targetType as WorkflowOutputTarget) : "review_gate";
    if (typeof src.localPath === "string") out.localPath = cleanSingleLine(src.localPath, 1_000);
    if (typeof src.webhookUrl === "string") out.webhookUrl = cleanSingleLine(src.webhookUrl, 500);
    if (src.returnToNodeId === null || typeof src.returnToNodeId === "string") {
      out.returnToNodeId = src.returnToNodeId ? cleanSingleLine(src.returnToNodeId, 100) : null;
    }
  } else if (kind === "asset") {
    out.assetKind = VALID_ASSET_KINDS.has(src.assetKind as WorkflowAssetKind) ? (src.assetKind as WorkflowAssetKind) : "skill";
    if (typeof src.slug === "string") {
      out.slug = cleanSingleLine(src.slug, 80)
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "");
    }
    if (typeof src.content === "string") out.content = cleanMultiLine(src.content, WORKFLOW_CONTENT_MAX);
    if (typeof src.localPath === "string") out.localPath = cleanSingleLine(src.localPath, 1_000);
  } else if (kind === "tool") {
    const prov: WorkflowToolProvider = VALID_TOOL_PROVIDERS.has(src.provider as WorkflowToolProvider)
      ? (src.provider as WorkflowToolProvider)
      : "arena_ai";
    out.provider = prov;
    const defaultMode: WorkflowToolMode =
      prov === "google_flow" || prov === "colab_bridge" || prov === "hedra" || prov === "canva"
        ? "video"
        : prov === "ffmpeg_compose" || prov === "facebook_studio" || prov === "youtube_studio"
          ? "compose"
          : prov === "web_browser" || prov === "chatgpt_web"
            ? "text"
            : "image";
    out.toolMode = VALID_TOOL_MODES.has(src.toolMode as WorkflowToolMode) ? (src.toolMode as WorkflowToolMode) : defaultMode;
    out.baseUrl = typeof src.baseUrl === "string" ? cleanSingleLine(src.baseUrl, 500) : DEFAULT_TOOL_BASE_URL[prov];
    out.model = typeof src.model === "string" ? cleanSingleLine(src.model, 120) : DEFAULT_TOOL_MODEL[prov];
    out.aspectRatio =
      typeof src.aspectRatio === "string" && ["9:16", "16:9", "1:1", "4:5"].includes(src.aspectRatio)
        ? (src.aspectRatio as WorkflowNodeConfig["aspectRatio"])
        : "9:16";
    if (typeof src.outputDir === "string") out.outputDir = cleanSingleLine(src.outputDir, 1_000);
    if (typeof src.promptPrefix === "string") out.promptPrefix = cleanMultiLine(src.promptPrefix, 2_000);
    out.browserMode = VALID_BROWSER_MODES.has(src.browserMode as WorkflowBrowserMode)
      ? (src.browserMode as WorkflowBrowserMode)
      : BROWSER_FIRST_PROVIDERS.has(prov)
        ? "builtin_session"
        : "api";
    if (typeof src.browserId === "string") out.browserId = cleanSingleLine(src.browserId, 60);
    if (typeof src.browserExePath === "string") out.browserExePath = cleanSingleLine(src.browserExePath, 1_000);
    if (typeof src.cdpPort === "number") out.cdpPort = clampCdpPort(src.cdpPort);
    if (typeof src.toolWebUrl === "string") out.toolWebUrl = cleanSingleLine(src.toolWebUrl, 500);
    if (typeof src.accountLabel === "string") out.accountLabel = cleanSingleLine(src.accountLabel, 80);
    if (typeof src.capabilityNote === "string") out.capabilityNote = cleanMultiLine(src.capabilityNote, 600);
    if (typeof src.sessionSlot === "string") {
      const cleaned = src.sessionSlot.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48);
      if (cleaned) out.sessionSlot = cleaned;
    }
    if (src.externalAccountId === null || typeof src.externalAccountId === "string") {
      out.externalAccountId = typeof src.externalAccountId === "string" ? cleanSingleLine(src.externalAccountId, 100) || null : null;
    }
    if (src.proxyId === null || typeof src.proxyId === "string") {
      out.proxyId = typeof src.proxyId === "string" ? cleanSingleLine(src.proxyId, 100) || null : null;
    }
    if (typeof src.watchDir === "string") out.watchDir = cleanSingleLine(src.watchDir, 1_000);
    if (typeof src.hasSecret === "boolean") out.hasSecret = src.hasSecret;
  } else if (kind === "router") {
    if (typeof src.defaultRouteLabel === "string") out.defaultRouteLabel = cleanSingleLine(src.defaultRouteLabel, 80);
  } else if (kind === "group") {
    if (typeof src.collapsed === "boolean") out.collapsed = src.collapsed;
  } else if (kind === "idea") {
    out.ideaColor = VALID_IDEA_COLORS.has(src.ideaColor as WorkflowIdeaColor) ? (src.ideaColor as WorkflowIdeaColor) : "amber";
    out.ideaStage = VALID_IDEA_STAGES.has(src.ideaStage as WorkflowIdeaStage) ? (src.ideaStage as WorkflowIdeaStage) : "spark";
    if (typeof src.stickyMode === "boolean") out.stickyMode = src.stickyMode;
    if (typeof src.collapsed === "boolean") out.collapsed = src.collapsed;
    if (typeof src.sourceUrl === "string") {
      const safe = safeExternalHttpUrl(src.sourceUrl);
      if (safe) out.sourceUrl = safe;
    }
    if (Array.isArray(src.attachments)) {
      const cleanAtts: WorkflowNodeAttachment[] = [];
      const seen = new Set<string>();
      for (const rawAtt of src.attachments) {
        if (!rawAtt || typeof rawAtt !== "object") continue;
        const a = rawAtt as Record<string, unknown>;
        const refId = cleanSingleLine(a.refId, 80);
        if (!refId || seen.has(refId)) continue;
        seen.add(refId);
        const name = cleanSingleLine(a.name, 120) || "image.png";
        const mime = cleanSingleLine(a.mime, 80) || "image/png";
        const sourceUrl = typeof a.sourceUrl === "string" ? (safeExternalHttpUrl(a.sourceUrl) ?? undefined) : undefined;
        cleanAtts.push({ refId, name, mime, ...(sourceUrl ? { sourceUrl } : {}) });
        if (cleanAtts.length >= 24) break;
      }
      if (cleanAtts.length > 0) out.attachments = cleanAtts;
    }
  } else if (kind === "table") {
    out.tableData = sanitizeTableData(src.tableData);
    if (typeof src.sourceUrl === "string") {
      const safe = safeExternalHttpUrl(src.sourceUrl);
      if (safe) out.sourceUrl = safe;
    }
  } else if (kind === "doc") {
    out.docData = sanitizeDocData(src.docData);
    if (typeof src.sourceUrl === "string") {
      const safe = safeExternalHttpUrl(src.sourceUrl);
      if (safe) out.sourceUrl = safe;
    }
    if (out.docData.googleUrl && !out.sourceUrl) out.sourceUrl = out.docData.googleUrl;
  } else if (kind === "board") {
    out.boardData = sanitizeBoardData(src.boardData);
  }
  return out;
}

/** Which ports a node kind exposes for dragging wires. */
export function nodePorts(kind: WorkflowNodeKind): readonly WorkflowPortSide[] {
  switch (kind) {
    case "input":
      return ["out"];
    case "output":
      return ["in", "out"];
    case "asset":
      return ["asset_out"];
    case "tool":
      return ["in", "out", "asset_out"];
    case "router":
    case "idea":
    case "table":
    case "board":
    case "doc":
      return ["in", "out"];
    case "employee":
    case "group":
      return ["in", "out", "asset"];
  }
}

export function canConnectPorts(
  fromKind: WorkflowNodeKind,
  fromPort: WorkflowPortSide,
  toKind: WorkflowNodeKind,
  toPort: WorkflowPortSide,
  fromId: string,
  toId: string,
): { ok: true; edgeKind: WorkflowEdgeKind } | { ok: false; reason: string } {
  if (fromId === toId) return { ok: false, reason: "Không thể nối nút với chính nó" };
  if (!nodePorts(fromKind).includes(fromPort) || !nodePorts(toKind).includes(toPort)) {
    return { ok: false, reason: "Cổng kết nối không hợp lệ" };
  }
  if (fromPort === "asset_out" || toPort === "asset") {
    if (fromPort === "asset_out" && toPort === "asset") return { ok: true, edgeKind: "asset" };
    return { ok: false, reason: "Nút tài sản chỉ nối vào cổng gắn kiến thức của nhóm hoặc nhân viên" };
  }
  if (fromPort === "out" && toPort === "in") {
    return { ok: true, edgeKind: "flow" };
  }
  return { ok: false, reason: "Hãy nối từ cổng Đầu ra sang cổng Đầu vào" };
}

/** Exact anchor coordinates of a port in canvas space. */
export function portAnchor(node: Pick<WorkflowNode, "x" | "y" | "w" | "h">, port: WorkflowPortSide): WorkflowPoint {
  switch (port) {
    case "in":
      return { x: node.x, y: Math.round(node.y + node.h / 2) };
    case "out":
      return { x: node.x + node.w, y: Math.round(node.y + node.h / 2) };
    case "asset":
      return { x: Math.round(node.x + node.w / 2), y: node.y };
    case "asset_out":
      return { x: Math.round(node.x + node.w / 2), y: node.y + node.h };
  }
}

/**
 * Fusion-style smooth cubic Bezier curve between two ports.
 * Handles backward feedback/rework loops cleanly by arching below the nodes.
 */
export function workflowEdgePath(
  from: WorkflowPoint,
  to: WorkflowPoint,
  kind: WorkflowEdgeKind,
  fromPort: WorkflowPortSide = "out",
  toPort: WorkflowPortSide = "in",
): { d: string; labelPos: WorkflowPoint } {
  if (kind === "asset" || (fromPort === "asset_out" && toPort === "asset")) {
    const dy = Math.max(36, Math.abs(to.y - from.y) * 0.45);
    const c1 = { x: from.x, y: from.y + dy };
    const c2 = { x: to.x, y: to.y - dy };
    const d = `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
    return {
      d,
      labelPos: { x: Math.round((from.x + to.x) / 2), y: Math.round((from.y + to.y) / 2) },
    };
  }

  const backward = to.x < from.x - 24;
  if (backward) {
    const span = Math.abs(from.x - to.x);
    const drop = Math.min(240, Math.max(96, Math.round(span * 0.24)));
    const midY = Math.max(from.y, to.y) + drop;
    const c1 = { x: from.x + 88, y: midY };
    const c2 = { x: to.x - 88, y: midY };
    const d = `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
    return {
      d,
      labelPos: {
        x: Math.round((from.x + to.x) / 2),
        y: Math.round(0.125 * from.y + 0.75 * midY + 0.125 * to.y),
      },
    };
  }

  const dx = Math.max(48, Math.min(180, Math.abs(to.x - from.x) * 0.48));
  const c1 = { x: from.x + dx, y: from.y };
  const c2 = { x: to.x - dx, y: to.y };
  const d = `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
  return {
    d,
    labelPos: {
      x: Math.round((from.x + to.x) / 2),
      y: Math.round((from.y + to.y) / 2),
    },
  };
}

/** Detects whether adding edge `fromNodeId -> toNodeId` closes a directed cycle (feedback / rework loop). */
export function edgeCreatesCycle(
  edges: readonly Pick<WorkflowEdge, "fromNodeId" | "toNodeId" | "kind" | "enabled">[],
  fromNodeId: string,
  toNodeId: string,
): boolean {
  if (fromNodeId === toNodeId) return true;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind === "asset" || !e.enabled) continue;
    const list = adj.get(e.fromNodeId);
    if (list) list.push(e.toNodeId);
    else adj.set(e.fromNodeId, [e.toNodeId]);
  }
  const seen = new Set<string>([toNodeId]);
  const stack = [toNodeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const nxt of adj.get(cur) ?? []) {
      if (nxt === fromNodeId) return true;
      if (!seen.has(nxt)) {
        seen.add(nxt);
        stack.push(nxt);
      }
    }
  }
  return false;
}

/** Evaluates whether an edge's optional condition keyword matches the upstream output (supports `/` or `,` OR terms). */
export function edgeMatchesCondition(edge: Pick<WorkflowEdge, "conditionKeyword">, outputText: string): boolean {
  const raw = edge.conditionKeyword.trim();
  if (!raw) return true;
  const hay = outputText.toLowerCase();
  const terms = raw
    .split(/[/,|]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (terms.length === 0) return true;
  return terms.some((term) => hay.includes(term));
}

/** Renders an edge's prompt template using `{{input}}` (and optional `{{feedback}}`). */
export function renderEdgePrompt(template: string, input: string, feedback?: string): string {
  const cleanIn = input.trim();
  const cleanFb = (feedback ?? "").trim();
  const tpl = template.trim();
  if (!tpl) {
    return cleanFb ? `${cleanFb}\n\n${cleanIn}` : cleanIn;
  }
  let out = tpl.includes("{{input}}") ? tpl.replace(/\{\{input\}\}/g, cleanIn) : `${tpl}\n\n${cleanIn}`;
  if (out.includes("{{feedback}}")) {
    out = out.replace(/\{\{feedback\}\}/g, cleanFb);
  } else if (cleanFb) {
    out = `${cleanFb}\n\n${out}`;
  }
  return out.trim();
}

export function rectIntersects(a: WorkflowRect, b: WorkflowRect): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
}

export function normalizeSelectionRect(a: WorkflowPoint, b: WorkflowPoint): WorkflowRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function boundingBoxOfNodes(nodes: readonly Pick<WorkflowNode, "x" | "y" | "w" | "h">[], pad = 36): WorkflowRect {
  if (nodes.length === 0) return { x: 160, y: 120, w: DEFAULT_NODE_SIZE.group.w, h: DEFAULT_NODE_SIZE.group.h };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + n.w > maxX) maxX = n.x + n.w;
    if (n.y + n.h > maxY) maxY = n.y + n.h;
  }
  return {
    x: snapCoord(Math.max(24, minX - pad)),
    y: snapCoord(Math.max(24, minY - pad)),
    w: Math.max(DEFAULT_NODE_SIZE.group.w, snapCoord(maxX - minX + pad * 2)),
    h: Math.max(DEFAULT_NODE_SIZE.group.h, snapCoord(maxY - minY + pad * 2)),
  };
}

/**
 * Walks upstream connected idea/input/asset nodes (BFS with cycle guard) and formats a crisp structured brief
 * ready to send straight to live 1-on-1 AI chat or Group Relay discussion.
 */
export function collectBranchContext(graph: Pick<WorkflowGraph, "nodes" | "edges">, nodeId: string, maxDepth = 6): string {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const start = byId.get(nodeId);
  if (!start) return "";

  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (!e.enabled) continue;
    const list = incoming.get(e.toNodeId) ?? [];
    list.push(e.fromNodeId);
    incoming.set(e.toNodeId, list);
  }

  const visited = new Set<string>([nodeId]);
  const depthMap = new Map<string, number>([[nodeId, 0]]);
  const queue: { id: string; depth: number }[] = [{ id: nodeId, depth: 0 }];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const prevId of incoming.get(cur.id) ?? []) {
      if (visited.has(prevId)) continue;
      visited.add(prevId);
      depthMap.set(prevId, cur.depth + 1);
      queue.push({ id: prevId, depth: cur.depth + 1 });
    }
  }

  const ordered = [...visited]
    .map((id) => ({ node: byId.get(id)!, depth: depthMap.get(id) ?? 0 }))
    .filter((x) => !!x.node)
    .sort((a, b) => b.depth - a.depth || a.node.y - b.node.y);

  const lines: string[] = [];
  for (const { node } of ordered) {
    const body = (node.config.docData?.body || node.config.note || node.config.content || node.config.defaultBrief || "").trim();
    const header = node.id === nodeId ? `★ ${node.title}` : `• ${node.title}`;
    lines.push(body ? `${header}\n${body}` : header);
  }
  return lines.join("\n\n").trim();
}

/**
 * Extracts 1–6 structured idea cards from an AI reply (numbered lists, bullets, or headings) so users can drop
 * live AI brainstorm outputs straight back onto the mind-map canvas as connected child branches.
 */
export function extractIdeasFromReply(replyText: string, maxItems = 6): { title: string; note: string }[] {
  const clean = replyText.replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];
  const cap = Math.max(1, Math.min(8, maxItems));
  const items: { title: string; note: string }[] = [];

  // 1. Try extracting markdown bullet / numbered / heading items
  const lines = clean.split("\n");
  let cur: { title: string; notes: string[] } | null = null;
  const pushCur = () => {
    if (!cur) return;
    const title = cleanSingleLine(cur.title.replace(/^\*+|\*+$/g, ""), WORKFLOW_TITLE_MAX);
    const note = cur.notes.join("\n").trim().slice(0, 1200);
    if (title) items.push({ title, note });
    cur = null;
  };

  const itemRe = /^(?:\s*(?:[-*•]|(?:\d{1,2}[.)、]))\s+|\s*#{2,4}\s+)(.+)$/;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = itemRe.exec(rawLine);
    if (m) {
      pushCur();
      const body = m[1]!.replace(/\*\*(.+?)\*\*/g, "$1").trim();
      const splitIdx = body.search(/[:：—–-]\s+/);
      if (splitIdx > 2 && splitIdx <= 60) {
        cur = { title: body.slice(0, splitIdx).trim(), notes: [body.slice(splitIdx).replace(/^[:：—–-]\s*/, "").trim()] };
      } else {
        cur = { title: body.slice(0, 72), notes: body.length > 72 ? [body] : [] };
      }
    } else if (cur) {
      cur.notes.push(line.replace(/\*\*(.+?)\*\*/g, "$1"));
    }
  }
  pushCur();

  if (items.length > 0) return items.slice(0, cap);

  // 2. Fallback: split by paragraphs into concise cards
  const paras = clean
    .split(/\n{2,}/)
    .map((p) => p.replace(/\*\*(.+?)\*\*/g, "$1").trim())
    .filter(Boolean);
  for (const p of paras.slice(0, cap)) {
    const firstLine = p.split("\n")[0]!.trim();
    const title = cleanSingleLine(firstLine.slice(0, 72), WORKFLOW_TITLE_MAX) || "Ý tưởng AI";
    const note = p.length > 72 || p.includes("\n") ? p.slice(0, 1200) : "";
    items.push({ title, note });
  }
  return items;
}

/** Computes descendant idea nodes AND docked group employee cards hidden by any collapsed node (`config.collapsed === true`). */
export function hiddenByCollapse(graph: Pick<WorkflowGraph, "nodes" | "edges">): {
  hiddenNodeIds: Set<string>;
  collapsedCounts: Map<string, number>;
} {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, string[]>();
  const incomingCount = new Map<string, number>();
  const collapsibleChildKinds = new Set<WorkflowNodeKind>(["idea", "doc", "table", "board"]);
  for (const e of graph.edges) {
    if (!e.enabled || e.kind === "feedback" || e.kind === "asset") continue;
    const from = byId.get(e.fromNodeId);
    const to = byId.get(e.toNodeId);
    if (!from || !to || !collapsibleChildKinds.has(to.kind)) continue;
    const list = outgoing.get(e.fromNodeId) ?? [];
    list.push(e.toNodeId);
    outgoing.set(e.fromNodeId, list);
    incomingCount.set(e.toNodeId, (incomingCount.get(e.toNodeId) ?? 0) + 1);
  }

  const hiddenNodeIds = new Set<string>();
  const collapsedCounts = new Map<string, number>();

  for (const n of graph.nodes) {
    if (n.kind === "group" && n.config.collapsed) {
      let hiddenKids = 0;
      for (const child of graph.nodes) {
        if (child.kind === "employee" && child.parentNodeId === n.id) {
          hiddenNodeIds.add(child.id);
          hiddenKids++;
        }
      }
      if (hiddenKids > 0) collapsedCounts.set(n.id, hiddenKids);
      continue;
    }
    if (n.kind !== "idea" || !n.config.collapsed) continue;
    const sub = new Set<string>();
    const q = [...(outgoing.get(n.id) ?? [])];
    while (q.length > 0) {
      const cid = q.shift()!;
      if (cid === n.id || sub.has(cid)) continue;
      // Only hide descendants whose tree parent is in this branch (avoid hiding multi-parent hubs)
      if ((incomingCount.get(cid) ?? 1) > 1 && !sub.has(cid)) continue;
      sub.add(cid);
      hiddenNodeIds.add(cid);
      for (const next of outgoing.get(cid) ?? []) q.push(next);
    }
    if (sub.size > 0) collapsedCounts.set(n.id, sub.size);
  }

  return { hiddenNodeIds, collapsedCounts };
}

/**
 * Computes tidy full-size Employee card coordinates arranged directly underneath an expanded Group card.
 * Keeps large readable cards centered below the group header so each member can be right-clicked individually.
 */
export function layoutDockedGroupMembers(
  groupNode: Pick<WorkflowNode, "x" | "y" | "w" | "h">,
  count: number,
): WorkflowPoint[] {
  if (count <= 0) return [];
  const empW = DEFAULT_NODE_SIZE.employee.w;
  const empH = DEFAULT_NODE_SIZE.employee.h;
  const colGap = 24;
  const rowGap = 20;
  const cols = count === 1 ? 1 : count <= 4 ? 2 : 3;
  const totalRowW = cols * empW + (cols - 1) * colGap;
  const centerX = groupNode.x + groupNode.w / 2;
  const startX = Math.max(24, snapCoord(centerX - totalRowW / 2));
  const startY = snapCoord(groupNode.y + Math.max(groupNode.h, 210) + 40);
  const out: WorkflowPoint[] = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    out.push({
      x: snapCoord(startX + col * (empW + colGap)),
      y: snapCoord(startY + row * (empH + rowGap)),
    });
  }
  return out;
}

/** Computes the visual department tray bounding box around an expanded Group card and its docked Employee cards. */
export function groupTrayRect(
  groupNode: Pick<WorkflowNode, "x" | "y" | "w" | "h">,
  dockedChildren: readonly Pick<WorkflowNode, "x" | "y" | "w" | "h">[],
  pad = 22,
): WorkflowRect | null {
  if (dockedChildren.length === 0) return null;
  let minX = groupNode.x;
  let minY = groupNode.y;
  let maxX = groupNode.x + groupNode.w;
  let maxY = groupNode.y + groupNode.h;
  for (const c of dockedChildren) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x + c.w > maxX) maxX = c.x + c.w;
    if (c.y + c.h > maxY) maxY = c.y + c.h;
  }
  return {
    x: Math.max(8, minX - pad),
    y: Math.max(8, minY - pad),
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2 + 12,
  };
}

/** Tests whether an employee card rectangle is inside a Group card or its expanded dock zone (with generous margin). */
export function isInsideGroupDockZone(
  empRect: WorkflowRect,
  groupNode: Pick<WorkflowNode, "x" | "y" | "w" | "h">,
  dockedChildren: readonly Pick<WorkflowNode, "x" | "y" | "w" | "h">[],
  margin = 48,
): boolean {
  const base = groupTrayRect(groupNode, dockedChildren, 22) ?? {
    x: groupNode.x,
    y: groupNode.y,
    w: groupNode.w,
    h: groupNode.h,
  };
  const zone: WorkflowRect = {
    x: base.x - margin,
    y: base.y - margin,
    w: base.w + margin * 2,
    h: base.h + margin * 2,
  };
  return rectIntersects(empRect, zone);
}

// ---------------------------------------------------------------- Browser Component Bridge Helpers (v1.0.10)

const SENSITIVE_QUERY_RE = /(?:token|key|secret|auth|code|session|sig|signature|pass|pwd|cookie|jwt|bearer|credential|ticket|nonce)/i;
const OPAQUE_SECRET_VALUE_RE = /^(?:eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}|sk-[a-zA-Z0-9_-]{16,}|msk_[a-zA-Z0-9_-]{12,}|[A-Za-z0-9+/_-]{40,}={0,2})$/;

/**
 * Strips credentials, fragments, and sensitive query parameters from any URL before sharing it with a cloud AI employee.
 * Ensures no OAuth codes, API keys, session tokens, or basic-auth userinfo ever leave the user's machine.
 */
export function sanitizeUrlForAiContext(rawUrl: string): string {
  const safe = safeExternalHttpUrl(rawUrl);
  if (!safe) return "";
  try {
    const u = new URL(safe);
    u.username = "";
    u.password = "";
    u.hash = "";
    const keep = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (SENSITIVE_QUERY_RE.test(k) || OPAQUE_SECRET_VALUE_RE.test(v)) continue;
      keep.append(k, v.slice(0, 80));
    }
    const qs = keep.toString();
    return `${u.origin}${u.pathname}${qs ? `?${qs}` : ""}`.replace(/\/+$/, "") || u.origin;
  } catch {
    return "";
  }
}

/**
 * Redacts accidental secrets/tokens from captured browser page text before injecting it as AI context.
 * Never alters normal creative content, titles, or status messages.
 */
export function redactSensitivePageText(raw: string, maxLen = 1_200): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/\r\n?/g, "\n")
    .replace(CTRL_MULTI, " ")
    // Redact Bearer / JWT / API keys / key=value secrets
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|msk_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|cookie)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trimEnd()}…` : cleaned;
}

/** Returns whether a tool node can operate as a connected local browser component. */
export function isBrowserComponentNode(node: Pick<WorkflowNode, "kind" | "config">): boolean {
  if (node.kind !== "tool") return false;
  const prov = node.config.provider ?? "arena_ai";
  if (prov === "ffmpeg_compose") return false;
  if (node.config.browserMode === "builtin_session" || node.config.browserMode === "local_browser_cdp") return true;
  if (BROWSER_FIRST_PROVIDERS.has(prov)) return true;
  return Boolean(safeExternalHttpUrl(node.config.toolWebUrl || ""));
}

/**
 * Resolves the persistent browser slot identifier for a tool node (allows custom named slots or isolated per-node default).
 */
export function resolveBrowserSlotId(node: Pick<WorkflowNode, "id" | "config">): string {
  const custom = (node.config.sessionSlot || "").trim().replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48);
  return custom || node.id.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48) || "default";
}

/**
 * Finds all browser component (`tool`) nodes attached to a target employee node, group node(s), or directly wired to them.
 */
export function getMountedBrowserTools(
  graph: Pick<WorkflowGraph, "nodes" | "edges">,
  target: { nodeId?: string | null; employeeId?: string | null; groupIds?: readonly string[] },
): WorkflowNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const targetNodeIds = new Set<string>();
  if (target.nodeId && byId.has(target.nodeId)) targetNodeIds.add(target.nodeId);
  if (target.employeeId) {
    for (const n of graph.nodes) {
      if (n.kind === "employee" && n.refId === target.employeeId) {
        targetNodeIds.add(n.id);
        if (n.parentNodeId && byId.has(n.parentNodeId)) targetNodeIds.add(n.parentNodeId);
      }
    }
  }
  if (target.groupIds && target.groupIds.length > 0) {
    const gSet = new Set(target.groupIds);
    for (const n of graph.nodes) {
      if (n.kind === "group" && n.refId && gSet.has(n.refId)) targetNodeIds.add(n.id);
    }
  }
  if (targetNodeIds.size === 0) return [];

  const foundIds = new Set<string>();
  for (const e of graph.edges) {
    if (!e.enabled) continue;
    const from = byId.get(e.fromNodeId);
    const to = byId.get(e.toNodeId);
    if (!from || !to) continue;
    if (targetNodeIds.has(to.id) && isBrowserComponentNode(from)) foundIds.add(from.id);
    if (targetNodeIds.has(from.id) && isBrowserComponentNode(to)) foundIds.add(to.id);
  }
  return [...foundIds].map((id) => byId.get(id)!).filter(Boolean);
}

/**
 * Builds a concise, strictly credential-free summary of mounted local browser components to prepend to a Muse prompt.
 * Never contains passwords, cookies, or Vault secrets.
 */
export function buildMountedBrowserContextPrompt(
  tools: readonly WorkflowNode[],
  snapshots?: ReadonlyMap<string, BrowserSessionSnapshot>,
): string {
  if (tools.length === 0) return "";
  const lines: string[] = [
    "[LOCAL BROWSER COMPONENTS CONNECTED TO YOU]",
    "Security: Login sessions/cookies remain strictly on the user's PC. Never ask for passwords or cookies.",
  ];
  for (const node of tools) {
    const snap = snapshots?.get(node.id);
    const prov = node.config.provider ?? "web_browser";
    const rawUrl = snap?.url || node.config.toolWebUrl || DEFAULT_TOOL_WEB_URL[prov] || "";
    const safeUrl = sanitizeUrlForAiContext(rawUrl) || "(not configured)";
    const slotLabel = node.config.accountLabel ? ` | Slot: ${node.config.accountLabel}` : "";
    const modeLabel = node.config.browserMode === "local_browser_cdp" ? `Local CDP :${node.config.cdpPort ?? 9222}` : "Persistent Window";
    const stateLabel = snap?.isOpen ? "Window Open" : "Ready (Opens on Local PC)";
    const note = (node.config.capabilityNote || node.config.note || "").trim();
    lines.push(`- [${node.id}] ${node.title}${slotLabel} | URL: ${safeUrl} | Mode: ${modeLabel} | Status: ${stateLabel}`);
    if (note) lines.push(`  Role: ${note.slice(0, 240)}`);
    if (snap?.pageTitle) lines.push(`  Current Page Title: ${cleanSingleLine(snap.pageTitle, 140)}`);
    if (snap?.textExcerpt) lines.push(`  Current Page Excerpt: ${redactSensitivePageText(snap.textExcerpt, 450)}`);
  }
  lines.push(
    "To propose a local browser step for the user to approve & run in one click, emit a fenced JSON block:",
    "```browser-action",
    '{"component":"<node_id_or_title>","action":"fill_prompt","url":"https://...","text":"<prompt or caption>","summary":"<short reason>"}',
    "```",
  );
  return lines.join("\n");
}

/**
 * Parses fenced `browser-action` JSON blocks from a Muse AI reply and matches each action to a mounted browser component.
 */
export function extractBrowserActionsFromReply(
  replyText: string,
  availableTools: readonly WorkflowNode[],
): BrowserBridgeAction[] {
  if (!replyText) return [];
  const out: BrowserBridgeAction[] = [];
  const blockRe = /```browser-action\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(replyText)) !== null && out.length < 8) {
    const rawBody = (m[1] ?? "").trim();
    if (!rawBody) continue;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const component = cleanSingleLine(rec.component ?? rec.tool ?? rec.nodeId ?? "", 120);
        const rawAct = String(rec.action ?? "fill_prompt").trim().toLowerCase();
        const action: BrowserBridgeAction["action"] =
          rawAct === "open" || rawAct === "navigate"
            ? "open"
            : rawAct === "inspect" || rawAct === "read"
              ? "inspect"
              : "fill_prompt";
        const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
        const safeUrl = rawUrl ? safeExternalHttpUrl(rawUrl) ?? undefined : undefined;
        const text = typeof rec.text === "string" ? cleanMultiLine(rec.text, 12_000).trim() : typeof rec.prompt === "string" ? cleanMultiLine(rec.prompt, 12_000).trim() : undefined;
        const summary = typeof rec.summary === "string" ? cleanSingleLine(rec.summary, 160) : undefined;
        if (!component && !safeUrl && !text) continue;

        // Match against available browser component nodes
        const needle = component.toLowerCase();
        const matched =
          availableTools.find((n) => n.id === component) ??
          availableTools.find((n) => (n.config.accountLabel || "").toLowerCase() === needle && needle.length > 0) ??
          availableTools.find((n) => n.title.toLowerCase() === needle && needle.length > 0) ??
          availableTools.find((n) => needle.length > 1 && (n.title.toLowerCase().includes(needle) || (n.config.accountLabel || "").toLowerCase().includes(needle))) ??
          (availableTools.length === 1 ? availableTools[0] : undefined);

        out.push({
          component: component || matched?.title || "Browser Component",
          nodeId: matched?.id,
          action,
          ...(safeUrl ? { url: safeUrl } : {}),
          ...(text ? { text } : {}),
          ...(summary ? { summary } : {}),
        });
      }
    } catch {
      /* ignore malformed JSON block */
    }
  }
  return out;
}

// =================================================================================================
// Build 6.17 (v1.0.23) — Mind-Map Hierarchy Depth, Auto Tree Layout & Spoken Voice Outline Parser
// =================================================================================================

const HIERARCHY_NODE_KINDS = new Set<WorkflowNodeKind>(["idea", "doc", "table", "board"]);

/**
 * Computes hierarchy depth (`0` = Center Topic / Root, `1` = Level 1 Branch, `2` = Level 2 Sub-branch, `3+` = Deep)
 * for all content nodes (`idea`, `doc`, `table`, `board`) via enabled non-feedback/non-asset edges, safely guarded against cycles.
 */
export function computeIdeaDepthMap(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): Map<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!e.enabled || e.kind === "feedback" || e.kind === "asset") continue;
    const from = byId.get(e.fromNodeId);
    const to = byId.get(e.toNodeId);
    if (!from || !to) continue;
    if (!HIERARCHY_NODE_KINDS.has(from.kind) || !HIERARCHY_NODE_KINDS.has(to.kind)) continue;
    const list = children.get(from.id) ?? [];
    list.push(to.id);
    children.set(from.id, list);
    hasParent.add(to.id);
  }
  const depthMap = new Map<string, number>();
  const contentNodes = nodes
    .filter((n) => HIERARCHY_NODE_KINDS.has(n.kind))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const queue: { id: string; depth: number }[] = [];
  for (const n of contentNodes) {
    if (!hasParent.has(n.id)) {
      depthMap.set(n.id, 0);
      queue.push({ id: n.id, depth: 0 });
    }
  }
  const bfs = () => {
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.depth >= 12) continue;
      for (const cid of children.get(cur.id) ?? []) {
        if (!depthMap.has(cid)) {
          depthMap.set(cid, cur.depth + 1);
          queue.push({ id: cid, depth: cur.depth + 1 });
        }
      }
    }
  };
  bfs();
  // Pure cycles without an in-degree-0 root still get depth 0 on the leftmost node
  for (const n of contentNodes) {
    if (!depthMap.has(n.id)) {
      depthMap.set(n.id, 0);
      queue.push({ id: n.id, depth: 0 });
      bfs();
    }
  }
  return depthMap;
}

/**
 * Automatically arranges content mind-map trees (`idea`, `doc`, `table`, `board`) into a crisp left-to-right
 * hierarchical layout (Center Topic -> Level 1 -> Level 2 -> Level 3) without touching Employee/Group nodes.
 */
export function layoutIdeaHierarchy(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  rootNodeId?: string | null,
): { id: string; x: number; y: number }[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const childrenMap = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!e.enabled || e.kind === "feedback" || e.kind === "asset") continue;
    const from = byId.get(e.fromNodeId);
    const to = byId.get(e.toNodeId);
    if (!from || !to) continue;
    if (!HIERARCHY_NODE_KINDS.has(from.kind) || !HIERARCHY_NODE_KINDS.has(to.kind)) continue;
    const list = childrenMap.get(from.id) ?? [];
    if (!list.includes(to.id)) list.push(to.id);
    childrenMap.set(from.id, list);
    hasParent.add(to.id);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => (byId.get(a)?.y ?? 0) - (byId.get(b)?.y ?? 0));
  }

  let roots: WorkflowNode[];
  if (rootNodeId && byId.has(rootNodeId) && HIERARCHY_NODE_KINDS.has(byId.get(rootNodeId)!.kind)) {
    roots = [byId.get(rootNodeId)!];
  } else {
    roots = nodes
      .filter((n) => HIERARCHY_NODE_KINDS.has(n.kind) && !hasParent.has(n.id))
      .sort((a, b) => a.y - b.y || a.x - b.x);
  }
  if (roots.length === 0) return [];

  const colGap = 76;
  const rowGap = 28;
  const visitedMeasure = new Set<string>();
  const spanCache = new Map<string, number>();

  const measure = (id: string, depth = 0): number => {
    if (spanCache.has(id)) return spanCache.get(id)!;
    const node = byId.get(id);
    if (!node) return 128;
    const ownH = node.h || DEFAULT_NODE_SIZE[node.kind].h;
    if (visitedMeasure.has(id) || depth > 12 || node.config.collapsed) {
      spanCache.set(id, ownH);
      return ownH;
    }
    visitedMeasure.add(id);
    const kids = (childrenMap.get(id) ?? []).filter((cid) => !visitedMeasure.has(cid));
    if (kids.length === 0) {
      spanCache.set(id, ownH);
      return ownH;
    }
    const kidsSpan = kids.reduce((sum, cid, i) => sum + measure(cid, depth + 1) + (i > 0 ? rowGap : 0), 0);
    const total = Math.max(ownH, kidsSpan);
    spanCache.set(id, total);
    return total;
  };

  const moves: { id: string; x: number; y: number }[] = [];
  const placed = new Set<string>();

  const place = (id: string, leftX: number, topY: number, depth = 0) => {
    if (placed.has(id) || depth > 12) return;
    const node = byId.get(id);
    if (!node) return;
    placed.add(id);
    const ownW = node.w || DEFAULT_NODE_SIZE[node.kind].w;
    const ownH = node.h || DEFAULT_NODE_SIZE[node.kind].h;
    const span = measure(id, depth);
    const y = snapCoord(Math.max(24, topY + Math.max(0, (span - ownH) / 2)));
    const x = snapCoord(Math.max(24, leftX));
    moves.push({ id, x, y });
    if (node.config.collapsed) return;
    const kids = (childrenMap.get(id) ?? []).filter((cid) => !placed.has(cid));
    let cursorY = topY;
    for (const cid of kids) {
      const kSpan = measure(cid, depth + 1);
      place(cid, x + ownW + colGap, cursorY, depth + 1);
      cursorY += kSpan + rowGap;
    }
  };

  const baseX = Math.max(48, Math.min(...roots.map((r) => r.x)));
  let cursorY = Math.max(48, Math.min(...roots.map((r) => r.y)));
  for (const r of roots) {
    const rSpan = measure(r.id, 0);
    place(r.id, rootNodeId ? r.x : baseX, rootNodeId ? r.y : cursorY, 0);
    cursorY += rSpan + rowGap * 2;
  }
  return moves;
}

export interface SpokenOutlineBranch {
  title: string;
  note: string;
  subItems: { title: string; note: string }[];
}

export interface SpokenOutlinePlan {
  rootTitle: string;
  rootNote: string;
  branches: SpokenOutlineBranch[];
}

/**
 * Splits spoken voice dictation (or quick brainstorm text) into a clean Mind-Map hierarchy:
 * Center Topic -> Level-1 Branches -> Level-2 Sub-branches.
 */
export function parseSpokenTextToOutline(rawText: string, fallbackTitle = "语音灵感主题"): SpokenOutlinePlan {
  const cleaned = String(rawText || "").replace(/\r\n?/g, "\n").trim();
  if (!cleaned) {
    return { rootTitle: fallbackTitle, rootNote: "", branches: [] };
  }

  // Normalize lines; if single long dictated paragraph without newlines, split on Chinese/English sentence boundaries or ordinals
  let rawLines = cleaned
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (rawLines.length === 1) {
    const single = rawLines[0]!;
    const byOrdinal = single
      .replace(/(?=(?:第[一二三四五六七八九十\d]+[点条步项部分]?|[一二三四五六七八九十]+、|\d+[.、)]))(?<!^)/g, "\n")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (byOrdinal.length >= 2) {
      rawLines = byOrdinal;
    } else {
      const bySentence = single
        .split(/[。！？；;!?]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (bySentence.length >= 2) rawLines = bySentence;
    }
  }

  const stripMarker = (s: string) =>
    s
      .replace(/^\s*(?:#{1,4}\s+|[-*•+]\s+|\d{1,2}[.)、]\s*|[一二三四五六七八九十]+[、.．]\s*)/, "")
      .trim();

  // If indented hierarchy exists, honor indent depth (root -> L1 -> L2)
  const hasIndent = rawLines.some((l) => /^\s{2,}/.test(l));
  if (hasIndent && rawLines.length >= 2) {
    const rootTitle = cleanSingleLine(stripMarker(rawLines[0]!), 72) || fallbackTitle;
    const branches: SpokenOutlineBranch[] = [];
    for (const line of rawLines.slice(1)) {
      const indent = /^(\s*)/.exec(line)?.[1]?.replace(/\t/g, "  ").length ?? 0;
      const body = stripMarker(line);
      if (!body) continue;
      if (indent >= 2 && branches.length > 0) {
        const parent = branches[branches.length - 1]!;
        if (parent.subItems.length < 6) {
          parent.subItems.push({
            title: cleanSingleLine(body.slice(0, 68), WORKFLOW_TITLE_MAX) || body.slice(0, 40),
            note: body.length > 68 ? body.slice(0, 800) : "",
          });
        }
      } else if (branches.length < 8) {
        branches.push({
          title: cleanSingleLine(body.slice(0, 68), WORKFLOW_TITLE_MAX) || body.slice(0, 40),
          note: body.length > 68 ? body.slice(0, 800) : "",
          subItems: [],
        });
      }
    }
    return { rootTitle, rootNote: "", branches };
  }

  // Flat list of spoken clauses: first clause is root if >= 3 items, otherwise synthesize root + branches
  if (rawLines.length === 1) {
    const only = stripMarker(rawLines[0]!);
    return {
      rootTitle: cleanSingleLine(only.slice(0, 64), WORKFLOW_TITLE_MAX) || fallbackTitle,
      rootNote: only.length > 64 ? only.slice(0, 1800) : "",
      branches: [],
    };
  }

  const first = stripMarker(rawLines[0]!);
  const rest = rawLines.slice(1).map(stripMarker).filter(Boolean);
  const branches: SpokenOutlineBranch[] = [];
  for (const item of rest.slice(0, 8)) {
    // Allow "一级标题：子要点A，子要点B" or "标题 - 细节" to auto-split into L1 + L2
    const colonIdx = item.search(/[:：]/);
    if (colonIdx > 1 && colonIdx <= 36) {
      const head = cleanSingleLine(item.slice(0, colonIdx), WORKFLOW_TITLE_MAX);
      const tail = item.slice(colonIdx + 1).trim();
      const subParts = tail
        .split(/[、，,;；]+/)
        .map((p) => p.trim())
        .filter((p) => p.length >= 2);
      if (subParts.length >= 2) {
        branches.push({
          title: head || cleanSingleLine(item.slice(0, 64), WORKFLOW_TITLE_MAX),
          note: "",
          subItems: subParts.slice(0, 5).map((p) => ({
            title: cleanSingleLine(p.slice(0, 64), WORKFLOW_TITLE_MAX),
            note: p.length > 64 ? p.slice(0, 600) : "",
          })),
        });
        continue;
      }
      branches.push({
        title: head || cleanSingleLine(item.slice(0, 64), WORKFLOW_TITLE_MAX),
        note: tail.slice(0, 1000),
        subItems: [],
      });
      continue;
    }
    branches.push({
      title: cleanSingleLine(item.slice(0, 64), WORKFLOW_TITLE_MAX) || item.slice(0, 40),
      note: item.length > 64 ? item.slice(0, 1000) : "",
      subItems: [],
    });
  }
  return {
    rootTitle: cleanSingleLine(first.slice(0, 64), WORKFLOW_TITLE_MAX) || fallbackTitle,
    rootNote: first.length > 64 ? first.slice(0, 1000) : "",
    branches,
  };
}

export interface MinimapNodeRect {
  id: string;
  kind: WorkflowNodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MinimapLayout {
  mapW: number;
  mapH: number;
  worldX: number;
  worldY: number;
  worldW: number;
  worldH: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  worldRect: { x: number; y: number; w: number; h: number };
  nodes: MinimapNodeRect[];
  viewportRect: { x: number; y: number; w: number; h: number };
}

/**
 * Pure geometry projection for the game-style collapsible Mind-Map Minimap.
 * Scales all visible nodes and the live camera viewport cleanly inside `[mapW, mapH]`.
 */
export function computeMinimapLayout(input: {
  nodes: readonly Pick<WorkflowNode, "id" | "kind" | "x" | "y" | "w" | "h">[];
  canvasSize: { w: number; h: number };
  viewport: { scrollLeft: number; scrollTop: number; clientWidth: number; clientHeight: number; zoom: number };
  mapW?: number;
  mapH?: number;
  pad?: number;
}): MinimapLayout {
  const mapW = Math.max(80, input.mapW ?? 216);
  const mapH = Math.max(60, input.mapH ?? 136);
  const pad = Math.max(2, input.pad ?? 8);
  const zoom = Math.max(0.1, Number.isFinite(input.viewport.zoom) ? input.viewport.zoom : 1);

  let minX = 0;
  let minY = 0;
  let maxX = Math.max(400, input.canvasSize.w);
  let maxY = Math.max(300, input.canvasSize.h);
  for (const n of input.nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + n.w > maxX) maxX = n.x + n.w;
    if (n.y + n.h > maxY) maxY = n.y + n.h;
  }

  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxY - minY);
  const innerW = Math.max(1, mapW - pad * 2);
  const innerH = Math.max(1, mapH - pad * 2);
  const scale = Math.min(innerW / worldW, innerH / worldH);
  const drawW = worldW * scale;
  const drawH = worldH * scale;
  const offsetX = (mapW - drawW) / 2;
  const offsetY = (mapH - drawH) / 2;

  const nodes: MinimapNodeRect[] = input.nodes.map((n) => ({
    id: n.id,
    kind: n.kind,
    x: offsetX + (n.x - minX) * scale,
    y: offsetY + (n.y - minY) * scale,
    w: Math.max(4, n.w * scale),
    h: Math.max(3, n.h * scale),
  }));

  const vpWorldX = Math.max(minX, input.viewport.scrollLeft / zoom);
  const vpWorldY = Math.max(minY, input.viewport.scrollTop / zoom);
  const vpWorldW = Math.min(worldW, Math.max(120, input.viewport.clientWidth / zoom));
  const vpWorldH = Math.min(worldH, Math.max(90, input.viewport.clientHeight / zoom));
  const rawVpX = offsetX + (vpWorldX - minX) * scale;
  const rawVpY = offsetY + (vpWorldY - minY) * scale;
  const rawVpW = Math.max(10, Math.min(drawW, vpWorldW * scale));
  const rawVpH = Math.max(8, Math.min(drawH, vpWorldH * scale));
  const vpX = Math.max(offsetX, Math.min(offsetX + drawW - rawVpW, rawVpX));
  const vpY = Math.max(offsetY, Math.min(offsetY + drawH - rawVpH, rawVpY));

  return {
    mapW,
    mapH,
    worldX: minX,
    worldY: minY,
    worldW,
    worldH,
    scale,
    offsetX,
    offsetY,
    worldRect: { x: offsetX, y: offsetY, w: drawW, h: drawH },
    nodes,
    viewportRect: { x: vpX, y: vpY, w: rawVpW, h: rawVpH },
  };
}

/** Converts a pointer position inside the minimap SVG back into main-canvas scrollLeft/scrollTop centered on that spot. */
export function minimapPointToScroll(
  layout: Pick<MinimapLayout, "worldX" | "worldY" | "worldW" | "worldH" | "scale" | "offsetX" | "offsetY">,
  mapX: number,
  mapY: number,
  viewport: { clientWidth: number; clientHeight: number; zoom: number; maxScrollLeft?: number; maxScrollTop?: number },
): { scrollLeft: number; scrollTop: number } {
  const zoom = Math.max(0.1, Number.isFinite(viewport.zoom) ? viewport.zoom : 1);
  const scale = Math.max(1e-6, layout.scale);
  const targetWorldX = layout.worldX + (mapX - layout.offsetX) / scale;
  const targetWorldY = layout.worldY + (mapY - layout.offsetY) / scale;
  const rawLeft = Math.round(targetWorldX * zoom - viewport.clientWidth / 2);
  const rawTop = Math.round(targetWorldY * zoom - viewport.clientHeight / 2);
  const maxL = viewport.maxScrollLeft ?? Math.max(0, Math.ceil((layout.worldX + layout.worldW) * zoom) - viewport.clientWidth);
  const maxT = viewport.maxScrollTop ?? Math.max(0, Math.ceil((layout.worldY + layout.worldH) * zoom) - viewport.clientHeight);
  return {
    scrollLeft: Math.max(0, Math.min(Math.max(0, maxL), rawLeft)),
    scrollTop: Math.max(0, Math.min(Math.max(0, maxT), rawTop)),
  };
}
