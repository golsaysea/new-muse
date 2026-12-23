import type {
  WorkflowAssetKind,
  WorkflowBrowserMode,
  WorkflowEdge,
  WorkflowEdgeKind,
  WorkflowInputSource,
  WorkflowNode,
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
};

export const VALID_NODE_KINDS: ReadonlySet<WorkflowNodeKind> = new Set([
  "employee",
  "group",
  "input",
  "output",
  "asset",
  "router",
  "tool",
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
  "arena_ai",
  "google_flow",
  "colab_bridge",
  "ffmpeg_compose",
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
  arena_ai: "https://api.arena.ai/v1",
  google_flow: "https://labs.google/fx/tools/flow",
  colab_bridge: "",
  ffmpeg_compose: "",
};

export const DEFAULT_TOOL_MODEL: Record<WorkflowToolProvider, string> = {
  openai_compat: "gpt-image-1",
  arena_ai: "gpt-image-1",
  google_flow: "veo-3",
  colab_bridge: "wan2.1-i2v",
  ffmpeg_compose: "slideshow-mp4",
};

export const DEFAULT_TOOL_WEB_URL: Record<WorkflowToolProvider, string> = {
  openai_compat: "https://chatgpt.com",
  arena_ai: "https://arena.ai",
  google_flow: "https://labs.google/fx/tools/flow",
  colab_bridge: "https://colab.research.google.com",
  ffmpeg_compose: "",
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
      prov === "google_flow" || prov === "colab_bridge" ? "video" : prov === "ffmpeg_compose" ? "compose" : "image";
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
      : prov === "google_flow"
        ? "builtin_session"
        : "api";
    if (typeof src.browserId === "string") out.browserId = cleanSingleLine(src.browserId, 60);
    if (typeof src.browserExePath === "string") out.browserExePath = cleanSingleLine(src.browserExePath, 1_000);
    if (typeof src.cdpPort === "number") out.cdpPort = clampCdpPort(src.cdpPort);
    if (typeof src.toolWebUrl === "string") out.toolWebUrl = cleanSingleLine(src.toolWebUrl, 500);
    if (typeof src.hasSecret === "boolean") out.hasSecret = src.hasSecret;
  } else if (kind === "router") {
    if (typeof src.defaultRouteLabel === "string") out.defaultRouteLabel = cleanSingleLine(src.defaultRouteLabel, 80);
  } else if (kind === "group") {
    if (typeof src.collapsed === "boolean") out.collapsed = src.collapsed;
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
    case "router":
    case "tool":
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
