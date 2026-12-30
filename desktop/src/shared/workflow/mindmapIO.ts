import { cleanMultiLine, cleanSingleLine, DEFAULT_NODE_SIZE, safeExternalHttpUrl, snapCoord } from "./graph";
import { boardToMuseSummary, docToMarkdown, tableToMarkdown } from "../mindmapPack";
import {
  WORKFLOW_TITLE_MAX,
  type WorkflowGraph,
  type WorkflowIdeaColor,
  type WorkflowNode,
  type WorkflowNodeAttachment,
} from "./types";

// Build 6.9 (v1.0.14) — Pure Mind-Map Import/Export (XMind, FreeMind .mm, OPML, Markdown, New-muse JSON),
// Google Sheets / Web HTML Clipboard Parsing, Auto-Layout, and Multimodal Branch-to-Muse Packaging.
// Zero Node/Electron/DOM dependencies so main process, renderer, and plain Node unit tests share one source of truth.

export interface MindMapTreeNode {
  title: string;
  note?: string;
  sourceUrl?: string;
  /** Relative resource paths inside an .xmind archive (e.g. `resources/abc.png`) resolved by main process on import. */
  archiveImagePaths?: string[];
  /** Already-saved reference attachments (for JSON round-trip). */
  attachments?: WorkflowNodeAttachment[];
  ideaColor?: WorkflowIdeaColor;
  children: MindMapTreeNode[];
}

export interface ParsedMindMapImport {
  format: "xmind" | "freemind" | "opml" | "markdown" | "json";
  title: string;
  roots: MindMapTreeNode[];
}

export interface LayoutNodePlan {
  tempId: string;
  parentTempId: string | null;
  title: string;
  note: string;
  sourceUrl?: string;
  archiveImagePaths?: string[];
  attachments?: WorkflowNodeAttachment[];
  ideaColor: WorkflowIdeaColor;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MuseAttachmentItem extends WorkflowNodeAttachment {
  fromNodeId: string;
  fromNodeTitle: string;
}

export interface MuseDispatchPackage {
  title: string;
  promptText: string;
  attachments: MuseAttachmentItem[];
  nodeCount: number;
  /** Pre-detected wired target on the canvas (employee or group node) if this node/branch is already connected. */
  suggestedTarget: { kind: "employee" | "group"; id: string; label: string } | null;
}

const BRANCH_COLORS: readonly WorkflowIdeaColor[] = ["amber", "sky", "violet", "emerald", "rose", "slate"];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const n = parseInt(h, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/g, "&");
}

function stripHtmlTags(html: string): string {
  return decodeXmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
}

function readXmlAttrs(tagAttrs: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagAttrs)) !== null) {
    out[m[1]!.toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return out;
}

function escapeXmlAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// ------------------------------------------------------------------ 1. XMind (`content.json`) Parser

interface RawXMindTopic {
  title?: unknown;
  href?: unknown;
  notes?: { plain?: { content?: unknown }; realHTML?: { content?: unknown } };
  image?: { src?: unknown };
  children?: { attached?: RawXMindTopic[]; detached?: RawXMindTopic[] };
}

function parseXMindTopic(raw: RawXMindTopic, depth = 0): MindMapTreeNode | null {
  if (!raw || typeof raw !== "object" || depth > 14) return null;
  const title = cleanSingleLine(raw.title ?? "", WORKFLOW_TITLE_MAX) || "Topic";
  const plainNote = typeof raw.notes?.plain?.content === "string" ? cleanMultiLine(raw.notes.plain.content, 2000) : "";
  const htmlNote = !plainNote && typeof raw.notes?.realHTML?.content === "string" ? cleanMultiLine(stripHtmlTags(raw.notes.realHTML.content), 2000) : "";
  const sourceUrl = typeof raw.href === "string" ? (safeExternalHttpUrl(raw.href) ?? undefined) : undefined;
  const archiveImagePaths: string[] = [];
  if (typeof raw.image?.src === "string") {
    const cleaned = raw.image.src.replace(/^xap:/i, "").replace(/^\/+/, "").trim();
    if (cleaned && !cleaned.includes("..")) archiveImagePaths.push(cleaned);
  }
  const kids: MindMapTreeNode[] = [];
  const rawKids = [...(raw.children?.attached ?? []), ...(raw.children?.detached ?? [])];
  for (const child of rawKids.slice(0, 80)) {
    const parsed = parseXMindTopic(child, depth + 1);
    if (parsed) kids.push(parsed);
  }
  return {
    title,
    ...(plainNote || htmlNote ? { note: plainNote || htmlNote } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(archiveImagePaths.length > 0 ? { archiveImagePaths } : {}),
    children: kids,
  };
}

/** Parses XMind Zen / XMind 2020+ `content.json` extracted from an `.xmind` archive. */
export function parseXMindContentJson(jsonText: string): ParsedMindMapImport {
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid XMind JSON");
  }
  const sheets = Array.isArray(data) ? data : [data];
  const roots: MindMapTreeNode[] = [];
  let title = "XMind";
  for (const sheet of sheets) {
    if (!sheet || typeof sheet !== "object") continue;
    const s = sheet as { title?: unknown; rootTopic?: RawXMindTopic };
    if (typeof s.title === "string" && s.title.trim() && roots.length === 0) {
      title = cleanSingleLine(s.title, WORKFLOW_TITLE_MAX) || title;
    }
    if (s.rootTopic) {
      const root = parseXMindTopic(s.rootTopic, 0);
      if (root) roots.push(root);
    }
  }
  if (roots.length === 0) throw new Error("Empty XMind workbook");
  return { format: "xmind", title: roots[0]?.title || title, roots };
}

// ------------------------------------------------------------------ 2. OPML (`.opml`) Parser

/** Parses standard OPML 1.0/2.0 files (Mubu, XMind, GitMind, Workflowy, Dynalist). */
export function parseOpmlXml(xmlText: string): ParsedMindMapImport {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(xmlText);
  const docTitle = titleMatch ? cleanSingleLine(decodeXmlEntities(titleMatch[1]!), WORKFLOW_TITLE_MAX) : "OPML";
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(xmlText);
  const body = bodyMatch ? bodyMatch[1]! : xmlText;

  const roots: MindMapTreeNode[] = [];
  const stack: MindMapTreeNode[] = [];
  const tokenRe = /<(\/?)outline\b([^>]*?)(\/?)>/gi;
  let m: RegExpExecArray | null;
  let count = 0;

  while ((m = tokenRe.exec(body)) !== null && count < 300) {
    const isClose = m[1] === "/";
    const attrsStr = m[2] ?? "";
    const selfClosing = m[3] === "/";
    if (isClose) {
      stack.pop();
      continue;
    }
    count++;
    const attrs = readXmlAttrs(attrsStr);
    const title = cleanSingleLine(attrs.text || attrs.title || "", WORKFLOW_TITLE_MAX) || "Topic";
    const note = cleanMultiLine(attrs._note || attrs.note || attrs.description || "", 2000);
    const sourceUrl = safeExternalHttpUrl(attrs.url || attrs.htmlurl || attrs.link || "") ?? undefined;
    const node: MindMapTreeNode = {
      title,
      ...(note ? { note } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      children: [],
    };
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return { format: "opml", title: docTitle || roots[0]?.title || "OPML", roots };
}

// ------------------------------------------------------------------ 3. FreeMind / Freeplane (`.mm`) Parser

/** Parses FreeMind / Freeplane `.mm` XML mind-map files. */
export function parseFreeMindXml(xmlText: string): ParsedMindMapImport {
  const roots: MindMapTreeNode[] = [];
  const stack: MindMapTreeNode[] = [];
  const tokenRe = /<(\/?)node\b([^>]*?)(\/?)>|<richcontent\b[^>]*type\s*=\s*["']NOTE["'][^>]*>([\s\S]*?)<\/richcontent>/gi;
  let m: RegExpExecArray | null;
  let count = 0;

  while ((m = tokenRe.exec(xmlText)) !== null && count < 300) {
    if (m[4] !== undefined) {
      const top = stack[stack.length - 1];
      if (top) {
        const noteText = cleanMultiLine(stripHtmlTags(m[4]), 2000);
        if (noteText) top.note = top.note ? `${top.note}\n${noteText}` : noteText;
      }
      continue;
    }
    const isClose = m[1] === "/";
    const attrsStr = m[2] ?? "";
    const selfClosing = m[3] === "/";
    if (isClose) {
      stack.pop();
      continue;
    }
    count++;
    const attrs = readXmlAttrs(attrsStr);
    const title = cleanSingleLine(attrs.text || "", WORKFLOW_TITLE_MAX) || "Topic";
    const sourceUrl = safeExternalHttpUrl(attrs.link || "") ?? undefined;
    const node: MindMapTreeNode = {
      title,
      ...(sourceUrl ? { sourceUrl } : {}),
      children: [],
    };
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return { format: "freemind", title: roots[0]?.title || "FreeMind", roots };
}

// ------------------------------------------------------------------ 4. Markdown Outline (`.md`) Parser

/** Parses Markdown headings (`# / ## / ###`) and indented bullet lists (`- / * / 1.`) into a Mind-Map tree. */
export function parseMarkdownMindMap(mdText: string): ParsedMindMapImport {
  const lines = mdText.replace(/\r\n?/g, "\n").split("\n");
  const roots: MindMapTreeNode[] = [];
  const stack: { level: number; node: MindMapTreeNode }[] = [];
  let headingBase = 0;
  let count = 0;

  const pushNode = (level: number, title: string, sourceUrl?: string) => {
    const cleanTitle = cleanSingleLine(title, WORKFLOW_TITLE_MAX);
    if (!cleanTitle || count >= 300) return;
    count++;
    const node: MindMapTreeNode = { title: cleanTitle, ...(sourceUrl ? { sourceUrl } : {}), children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
      stack.pop();
    }
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1]!.node.children.push(node);
    stack.push({ level, node });
  };

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(rawLine.trim());
    if (heading) {
      const lvl = heading[1]!.length;
      headingBase = lvl;
      pushNode(lvl, heading[2]!.replace(/\s+#+$/, ""));
      continue;
    }
    const bullet = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(rawLine);
    if (bullet) {
      const indent = bullet[1]!.replace(/\t/g, "  ").length;
      const lvl = headingBase + 1 + Math.floor(indent / 2);
      const rawText = bullet[2]!.trim();
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)(.*)$/.exec(rawText);
      if (linkMatch) {
        const safe = safeExternalHttpUrl(linkMatch[2]!) ?? undefined;
        pushNode(lvl, `${linkMatch[1]}${linkMatch[3]}`, safe);
      } else {
        pushNode(lvl, rawText);
      }
      continue;
    }
    // Plain paragraph line attaches as note to the latest node, or creates a root if none yet.
    const clean = cleanSingleLine(rawLine, 1000);
    if (!clean) continue;
    if (stack.length > 0) {
      const cur = stack[stack.length - 1]!.node;
      cur.note = cur.note ? `${cur.note}\n${clean}` : clean;
    } else {
      pushNode(1, clean);
    }
  }

  return { format: "markdown", title: roots[0]?.title || "Markdown", roots };
}

// ------------------------------------------------------------------ 5. New-muse JSON Mind-Map Import/Export

export function parseNewMuseMindMapJson(jsonText: string): ParsedMindMapImport {
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid JSON");
  }
  if (!data || typeof data !== "object") throw new Error("Invalid Mind-Map JSON");
  const obj = data as {
    name?: unknown;
    title?: unknown;
    roots?: MindMapTreeNode[];
    nodes?: { id: string; title: string; kind?: string; config?: { note?: string; sourceUrl?: string; attachments?: WorkflowNodeAttachment[]; ideaColor?: WorkflowIdeaColor } }[];
    edges?: { fromNodeId: string; toNodeId: string; enabled?: boolean; kind?: string }[];
  };

  if (Array.isArray(obj.roots) && obj.roots.length > 0) {
    return { format: "json", title: cleanSingleLine(obj.title ?? obj.name ?? "Mind Map", WORKFLOW_TITLE_MAX) || "Mind Map", roots: obj.roots };
  }
  if (Array.isArray(obj.nodes) && obj.nodes.length > 0) {
    const byId = new Map(obj.nodes.map((n) => [n.id, n]));
    const childrenMap = new Map<string, string[]>();
    const hasParent = new Set<string>();
    for (const e of obj.edges ?? []) {
      if (e.enabled === false || e.kind === "feedback" || e.kind === "asset") continue;
      if (!byId.has(e.fromNodeId) || !byId.has(e.toNodeId)) continue;
      const list = childrenMap.get(e.fromNodeId) ?? [];
      list.push(e.toNodeId);
      childrenMap.set(e.fromNodeId, list);
      hasParent.add(e.toNodeId);
    }
    const seen = new Set<string>();
    const build = (id: string, depth = 0): MindMapTreeNode | null => {
      if (seen.has(id) || depth > 14) return null;
      const n = byId.get(id);
      if (!n) return null;
      seen.add(id);
      const kids: MindMapTreeNode[] = [];
      for (const cid of childrenMap.get(id) ?? []) {
        const k = build(cid, depth + 1);
        if (k) kids.push(k);
      }
      return {
        title: cleanSingleLine(n.title, WORKFLOW_TITLE_MAX) || "Topic",
        ...(n.config?.note ? { note: cleanMultiLine(n.config.note, 2000) } : {}),
        ...(n.config?.sourceUrl ? { sourceUrl: n.config.sourceUrl } : {}),
        ...(n.config?.attachments?.length ? { attachments: n.config.attachments } : {}),
        ...(n.config?.ideaColor ? { ideaColor: n.config.ideaColor } : {}),
        children: kids,
      };
    };
    const rootIds = obj.nodes.filter((n) => !hasParent.has(n.id)).map((n) => n.id);
    const roots: MindMapTreeNode[] = [];
    for (const rid of rootIds) {
      const r = build(rid, 0);
      if (r) roots.push(r);
    }
    for (const n of obj.nodes) {
      if (!seen.has(n.id)) {
        const r = build(n.id, 0);
        if (r) roots.push(r);
      }
    }
    return {
      format: "json",
      title: cleanSingleLine(obj.name ?? obj.title ?? roots[0]?.title ?? "Mind Map", WORKFLOW_TITLE_MAX) || "Mind Map",
      roots,
    };
  }
  throw new Error("Unsupported JSON mind-map structure");
}

// ------------------------------------------------------------------ 6. Auto-Layout Tree to Canvas Coordinates

/** Lays out one or more Mind-Map trees cleanly left-to-right with zero vertical overlap. */
export function layoutMindMapTree(
  roots: readonly MindMapTreeNode[],
  startX = 96,
  startY = 96,
): LayoutNodePlan[] {
  const plans: LayoutNodePlan[] = [];
  const colStep = DEFAULT_NODE_SIZE.idea.w + 76;
  const rowGap = 28;
  let seq = 1;

  const nodeHeight = (n: MindMapTreeNode): number => {
    const hasImg = (n.attachments?.length ?? 0) > 0 || (n.archiveImagePaths?.length ?? 0) > 0;
    return hasImg ? 188 : DEFAULT_NODE_SIZE.idea.h;
  };

  const measureSpan = (n: MindMapTreeNode): number => {
    const selfH = nodeHeight(n);
    if (n.children.length === 0) return selfH;
    let total = 0;
    for (let i = 0; i < n.children.length; i++) {
      total += measureSpan(n.children[i]!);
      if (i > 0) total += rowGap;
    }
    return Math.max(selfH, total);
  };

  const place = (
    node: MindMapTreeNode,
    parentTempId: string | null,
    depth: number,
    topY: number,
    branchIdx: number,
  ): number => {
    const tempId = `imp_${seq++}`;
    const span = measureSpan(node);
    const h = nodeHeight(node);
    const w = DEFAULT_NODE_SIZE.idea.w;
    const x = snapCoord(startX + depth * colStep);
    const y = snapCoord(topY + Math.max(0, (span - h) / 2));
    const color: WorkflowIdeaColor =
      node.ideaColor ?? (depth === 0 ? "amber" : BRANCH_COLORS[(branchIdx + 1) % BRANCH_COLORS.length]!);

    plans.push({
      tempId,
      parentTempId,
      title: cleanSingleLine(node.title, WORKFLOW_TITLE_MAX) || "Topic",
      note: cleanMultiLine(node.note ?? "", 2000),
      sourceUrl: node.sourceUrl,
      archiveImagePaths: node.archiveImagePaths,
      attachments: node.attachments,
      ideaColor: color,
      x,
      y,
      w,
      h,
    });

    if (node.children.length > 0) {
      let cursorY = topY;
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]!;
        const childSpan = measureSpan(child);
        place(child, tempId, depth + 1, cursorY, depth === 0 ? i : branchIdx);
        cursorY += childSpan + rowGap;
      }
    }
    return span;
  };

  let cursorY = startY;
  for (let i = 0; i < roots.length; i++) {
    const used = place(roots[i]!, null, 0, cursorY, i);
    cursorY += used + rowGap * 2;
  }
  return plans;
}

// ------------------------------------------------------------------ 7. Export Mind Map (Markdown / OPML / JSON)

function graphToForest(graph: Pick<WorkflowGraph, "nodes" | "edges">): MindMapTreeNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const childrenMap = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of graph.edges) {
    if (!e.enabled || e.kind === "feedback" || e.kind === "asset") continue;
    if (!byId.has(e.fromNodeId) || !byId.has(e.toNodeId)) continue;
    const list = childrenMap.get(e.fromNodeId) ?? [];
    list.push(e.toNodeId);
    childrenMap.set(e.fromNodeId, list);
    hasParent.add(e.toNodeId);
  }
  const visited = new Set<string>();
  const walk = (id: string, depth = 0): MindMapTreeNode | null => {
    if (visited.has(id) || depth > 14) return null;
    const n = byId.get(id);
    if (!n) return null;
    visited.add(id);
    const kids: MindMapTreeNode[] = [];
    for (const cid of childrenMap.get(id) ?? []) {
      const k = walk(cid, depth + 1);
      if (k) kids.push(k);
    }
    const note = (n.config.docData?.body || n.config.note || n.config.content || n.config.defaultBrief || "").trim();
    return {
      title: n.title,
      ...(note ? { note } : {}),
      ...(n.config.sourceUrl ? { sourceUrl: n.config.sourceUrl } : {}),
      ...(n.config.attachments?.length ? { attachments: n.config.attachments } : {}),
      ...(n.config.ideaColor ? { ideaColor: n.config.ideaColor } : {}),
      children: kids,
    };
  };

  const ordered = [...graph.nodes].sort((a, b) => a.x - b.x || a.y - b.y);
  const roots: MindMapTreeNode[] = [];
  for (const n of ordered) {
    if (!hasParent.has(n.id) && !visited.has(n.id)) {
      const r = walk(n.id, 0);
      if (r) roots.push(r);
    }
  }
  for (const n of ordered) {
    if (!visited.has(n.id)) {
      const r = walk(n.id, 0);
      if (r) roots.push(r);
    }
  }
  return roots;
}

export function exportMindMapToMarkdown(graph: Pick<WorkflowGraph, "name" | "nodes" | "edges">): string {
  const roots = graphToForest(graph);
  const lines: string[] = [`# ${graph.name}`, ""];
  const emit = (node: MindMapTreeNode, depth: number) => {
    const indent = "  ".repeat(depth);
    const link = node.sourceUrl ? ` ([link](${node.sourceUrl}))` : "";
    lines.push(`${indent}- ${node.title}${link}`);
    if (node.note) {
      for (const nl of node.note.split("\n")) {
        if (nl.trim()) lines.push(`${indent}  ${nl.trim()}`);
      }
    }
    if (node.attachments && node.attachments.length > 0) {
      lines.push(`${indent}  [Images: ${node.attachments.map((a) => a.name).join(", ")}]`);
    }
    for (const c of node.children) emit(c, depth + 1);
  };
  for (const r of roots) emit(r, 0);
  const tables = graph.nodes.filter((n) => n.kind === "table" && n.config.tableData);
  if (tables.length > 0) {
    lines.push("");
    for (const tn of tables) {
      lines.push(tableToMarkdown(tn.title, tn.config.tableData!));
      lines.push("");
    }
  }
  const docs = graph.nodes.filter((n) => n.kind === "doc" && n.config.docData);
  if (docs.length > 0) {
    lines.push("");
    for (const dn of docs) {
      lines.push(docToMarkdown(dn.title, dn.config.docData!));
    }
  }
  return lines.join("\n").trim() + "\n";
}

export function exportMindMapToOpml(graph: Pick<WorkflowGraph, "name" | "nodes" | "edges">): string {
  const roots = graphToForest(graph);
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXmlAttr(graph.name)}</title>`,
    "  </head>",
    "  <body>",
  ];
  const emit = (node: MindMapTreeNode, pad: string) => {
    const attrs = [`text="${escapeXmlAttr(node.title)}"`];
    if (node.note) attrs.push(`_note="${escapeXmlAttr(node.note)}"`);
    if (node.sourceUrl) attrs.push(`url="${escapeXmlAttr(node.sourceUrl)}"`);
    if (node.children.length === 0) {
      out.push(`${pad}<outline ${attrs.join(" ")} />`);
    } else {
      out.push(`${pad}<outline ${attrs.join(" ")}>`);
      for (const c of node.children) emit(c, `${pad}  `);
      out.push(`${pad}</outline>`);
    }
  };
  for (const r of roots) emit(r, "    ");
  out.push("  </body>", "</opml>", "");
  return out.join("\n");
}

export function exportMindMapToJson(graph: WorkflowGraph): string {
  return JSON.stringify(
    {
      format: "new-muse-mindmap",
      version: 1,
      name: graph.name,
      description: graph.description,
      roots: graphToForest(graph),
      nodes: graph.nodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        x: n.x,
        y: n.y,
        config: { ...n.config, hasSecret: undefined },
      })),
      edges: graph.edges.map((e) => ({
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        kind: e.kind,
        label: e.label,
        enabled: e.enabled,
      })),
    },
    null,
    2,
  );
}

// ------------------------------------------------------------------ 8. Google Sheets & Rich HTML Clipboard Parser

export interface ParsedClipboardPayload {
  kind: "sheet_table" | "web_url" | "outline" | "text";
  title: string;
  note: string;
  /** Structured rows when pasted from Google Sheets / Excel (can optionally split into child idea cards). */
  rows: { title: string; note: string; imageUrls: string[] }[];
  /** Embedded data:image/... URIs extracted from clipboard HTML. */
  dataImages: { dataUrl: string; name: string }[];
  /** Public https:// image URLs found in `<img src="...">` tags (Google Sheets =IMAGE / Pinterest / web copy). */
  imageUrls: string[];
  /** Detected source webpage URL (e.g. pasted Pinterest pin or web article link). */
  sourceUrl?: string;
}

/**
 * Parses rich HTML + plain text from the clipboard (Google Sheets cells, Pinterest images/links,
 * Markdown outlines, or plain notes) so Ctrl+V onto the Mind-Map canvas works seamlessly.
 */
export function parseClipboardContent(html: string, plainText: string): ParsedClipboardPayload {
  const cleanHtml = (html || "").trim();
  const cleanText = (plainText || "").replace(/\r\n?/g, "\n").trim();
  const dataImages: { dataUrl: string; name: string }[] = [];
  const imageUrls: string[] = [];
  const seenUrls = new Set<string>();

  if (cleanHtml) {
    const imgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi;
    let m: RegExpExecArray | null;
    let idx = 1;
    while ((m = imgRe.exec(cleanHtml)) !== null && dataImages.length + imageUrls.length < 16) {
      const src = decodeXmlEntities((m[1] ?? m[2] ?? "").trim());
      if (!src) continue;
      if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(src)) {
        dataImages.push({ dataUrl: src, name: `pasted-${idx++}.png` });
      } else {
        const safe = safeExternalHttpUrl(src);
        if (safe && !seenUrls.has(safe)) {
          seenUrls.add(safe);
          imageUrls.push(safe);
        }
      }
    }
  }

  // 1. HTML Table (Google Sheets / Excel / Notion copy)
  if (cleanHtml && /<tr\b/i.test(cleanHtml)) {
    const rows: { title: string; note: string; imageUrls: string[] }[] = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = trRe.exec(cleanHtml)) !== null && rows.length < 40) {
      const rowHtml = tm[1]!;
      const cells: string[] = [];
      const rowImgs: string[] = [];
      const tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = tdRe.exec(rowHtml)) !== null) {
        const cellHtml = cm[1]!;
        const cImgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
        let im: RegExpExecArray | null;
        while ((im = cImgRe.exec(cellHtml)) !== null) {
          const safe = safeExternalHttpUrl(decodeXmlEntities(im[1] ?? im[2] ?? ""));
          if (safe) rowImgs.push(safe);
        }
        const txt = stripHtmlTags(cellHtml).replace(/\s+/g, " ").trim();
        if (txt) cells.push(txt);
      }
      if (cells.length === 0 && rowImgs.length === 0) continue;
      const rTitle = cleanSingleLine(cells[0] ?? `Row ${rows.length + 1}`, WORKFLOW_TITLE_MAX) || `Row ${rows.length + 1}`;
      const rNote = cells.slice(1).join(" · ").slice(0, 1200);
      rows.push({ title: rTitle, note: rNote, imageUrls: rowImgs });
    }
    if (rows.length > 0) {
      const summaryLines = rows.map((r) => (r.note ? `• ${r.title}: ${r.note}` : `• ${r.title}`));
      return {
        kind: "sheet_table",
        title: rows.length === 1 ? rows[0]!.title : cleanSingleLine(rows[0]!.title, 60) || "Google Sheets",
        note: summaryLines.join("\n").slice(0, 2000),
        rows,
        dataImages,
        imageUrls,
      };
    }
  }

  // 2. Tab-separated table (plain TSV from Google Sheets / Excel)
  const rawLines = cleanText.split("\n").filter((l) => l.trim());
  if (rawLines.length >= 1 && rawLines.some((l) => l.includes("\t"))) {
    const rows = rawLines.slice(0, 40).map((line, i) => {
      const cols = line.split("\t").map((c) => c.trim()).filter(Boolean);
      return {
        title: cleanSingleLine(cols[0] ?? `Row ${i + 1}`, WORKFLOW_TITLE_MAX) || `Row ${i + 1}`,
        note: cols.slice(1).join(" · ").slice(0, 1200),
        imageUrls: [] as string[],
      };
    });
    const summaryLines = rows.map((r) => (r.note ? `• ${r.title}: ${r.note}` : `• ${r.title}`));
    return {
      kind: "sheet_table",
      title: rows.length === 1 ? rows[0]!.title : cleanSingleLine(rows[0]!.title, 60) || "Table",
      note: summaryLines.join("\n").slice(0, 2000),
      rows,
      dataImages,
      imageUrls,
    };
  }

  // 3. Single URL (e.g. Pinterest pin, Google Drive/Sheet link, or direct image URL)
  if (rawLines.length === 1) {
    const safe = safeExternalHttpUrl(rawLines[0]!);
    if (safe) {
      let hostTitle = safe;
      try {
        const u = new URL(safe);
        hostTitle = u.hostname.replace(/^www\./, "");
      } catch {
        /* keep url */
      }
      return {
        kind: "web_url",
        title: cleanSingleLine(hostTitle, WORKFLOW_TITLE_MAX) || "Web Link",
        note: safe,
        rows: [],
        dataImages,
        imageUrls,
        sourceUrl: safe,
      };
    }
  }

  // 4. Multi-line Markdown bullet / outline text
  if (rawLines.length >= 2 && rawLines.filter((l) => /^\s*(?:[-*+]|\d+[.)]|#+)\s+/.test(l)).length >= 2) {
    return {
      kind: "outline",
      title: cleanSingleLine(rawLines[0]!.replace(/^[\s#*-]+/, ""), WORKFLOW_TITLE_MAX) || "Outline",
      note: cleanText.slice(0, 2000),
      rows: [],
      dataImages,
      imageUrls,
    };
  }

  // 5. Generic text + optional inline HTML images
  const firstLine = cleanSingleLine(rawLines[0] ?? "", WORKFLOW_TITLE_MAX) || (imageUrls.length + dataImages.length > 0 ? "Image Reference" : "Note");
  const rest = rawLines.length > 1 ? rawLines.slice(1).join("\n").slice(0, 2000) : cleanText.length > firstLine.length ? cleanText.slice(0, 2000) : "";
  return {
    kind: "text",
    title: firstLine,
    note: rest,
    rows: [],
    dataImages,
    imageUrls,
  };
}

// ------------------------------------------------------------------ 9. Multimodal Branch / Full Mind-Map Packager for Muse

/**
 * Packages a node, an entire connected Mind-Map branch (upstream + downstream idea/asset tree), OR the entire Mind Map
 * into one rich structured text outline + deduplicated image attachment list ready to send straight to Muse Employees or Groups.
 */
export function collectMindMapPackageForMuse(
  graph: Pick<WorkflowGraph, "name" | "nodes" | "edges">,
  opts: { mode: "node" | "branch" | "full"; nodeId?: string | null },
): MuseDispatchPackage {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const includedIds = new Set<string>();
  let suggestedTarget: MuseDispatchPackage["suggestedTarget"] = null;

  const pickTargetFromNode = (n: WorkflowNode | undefined) => {
    if (!n || suggestedTarget) return;
    if (n.kind === "employee" && n.refId) {
      suggestedTarget = { kind: "employee", id: n.refId, label: n.title };
    } else if (n.kind === "group" && n.refId) {
      suggestedTarget = { kind: "group", id: n.refId, label: n.title };
    }
  };

  if (opts.mode === "node" && opts.nodeId && byId.has(opts.nodeId)) {
    includedIds.add(opts.nodeId);
    // Check direct outgoing edge to an Employee or Group for pre-selection
    for (const e of graph.edges) {
      if (!e.enabled) continue;
      if (e.fromNodeId === opts.nodeId) pickTargetFromNode(byId.get(e.toNodeId));
      if (e.toNodeId === opts.nodeId) pickTargetFromNode(byId.get(e.fromNodeId));
    }
  } else if (opts.mode === "branch" && opts.nodeId && byId.has(opts.nodeId)) {
    // Walk upstream AND downstream across idea/input/asset nodes (stopping when hitting an employee/group, which becomes suggestedTarget!)
    const contentKinds = new Set(["idea", "table", "board", "doc", "input", "asset", "output"]);
    const queue = [opts.nodeId];
    includedIds.add(opts.nodeId);
    while (queue.length > 0 && includedIds.size < 120) {
      const cur = queue.shift()!;
      for (const e of graph.edges) {
        if (!e.enabled || e.kind === "feedback") continue;
        if (e.fromNodeId === cur) {
          const nxt = byId.get(e.toNodeId);
          if (!nxt) continue;
          if (nxt.kind === "employee" || nxt.kind === "group") {
            pickTargetFromNode(nxt);
          } else if (contentKinds.has(nxt.kind) && !includedIds.has(nxt.id)) {
            includedIds.add(nxt.id);
            queue.push(nxt.id);
          }
        } else if (e.toNodeId === cur) {
          const prev = byId.get(e.fromNodeId);
          if (!prev) continue;
          if (prev.kind === "employee" || prev.kind === "group") {
            pickTargetFromNode(prev);
          } else if (contentKinds.has(prev.kind) && !includedIds.has(prev.id)) {
            includedIds.add(prev.id);
            queue.push(prev.id);
          }
        }
      }
    }
  } else {
    // Full mind map: include all idea / input / asset nodes; also suggest first wired employee or group
    for (const n of graph.nodes) {
      if (n.kind === "idea" || n.kind === "table" || n.kind === "board" || n.kind === "doc" || n.kind === "asset" || (n.kind === "input" && (n.config.defaultBrief || n.config.note))) {
        includedIds.add(n.id);
      } else if (n.kind === "group" || n.kind === "employee") {
        pickTargetFromNode(n);
      }
    }
    if (includedIds.size === 0) {
      for (const n of graph.nodes) includedIds.add(n.id);
    }
  }

  const subNodes = graph.nodes.filter((n) => includedIds.has(n.id));
  const subEdges = graph.edges.filter((e) => includedIds.has(e.fromNodeId) && includedIds.has(e.toNodeId));
  const forest = graphToForest({ nodes: subNodes, edges: subEdges });

  const lines: string[] = [];
  const attachments: MuseAttachmentItem[] = [];
  const seenRefs = new Set<string>();

  // Collect attachments in visual tree order (including PureRef Moodboard images!)
  const collectNodeAttachments = (n: WorkflowNode) => {
    for (const att of n.config.attachments ?? []) {
      if (seenRefs.has(att.refId)) continue;
      seenRefs.add(att.refId);
      attachments.push({ ...att, fromNodeId: n.id, fromNodeTitle: n.title });
    }
    if (n.kind === "board" && n.config.boardData) {
      for (const bimg of n.config.boardData.images ?? []) {
        if (seenRefs.has(bimg.refId)) continue;
        seenRefs.add(bimg.refId);
        attachments.push({
          refId: bimg.refId,
          name: bimg.name,
          mime: bimg.mime,
          ...(bimg.sourceUrl ? { sourceUrl: bimg.sourceUrl } : {}),
          fromNodeId: n.id,
          fromNodeTitle: n.title,
        });
      }
    }
  };
  for (const n of [...subNodes].sort((a, b) => a.x - b.x || a.y - b.y)) {
    collectNodeAttachments(n);
  }

  const emitTree = (node: MindMapTreeNode, depth: number) => {
    const indent = "  ".repeat(depth);
    const marker = depth === 0 ? "★" : "•";
    const imgBadge = node.attachments && node.attachments.length > 0 ? ` [${node.attachments.length} img]` : "";
    lines.push(`${indent}${marker} ${node.title}${imgBadge}`);
    if (node.note) {
      for (const nl of node.note.split("\n")) {
        if (nl.trim()) lines.push(`${indent}  ${nl.trim()}`);
      }
    }
    if (node.sourceUrl) {
      lines.push(`${indent}  Source: ${node.sourceUrl}`);
    }
    for (const c of node.children) emitTree(c, depth + 1);
  };
  for (const r of forest) emitTree(r, 0);

  // Append structured Markdown tables for any Table nodes included in the branch/package
  const tableNodes = subNodes.filter((n) => n.kind === "table" && n.config.tableData);
  if (tableNodes.length > 0) {
    lines.push("");
    for (const tn of tableNodes) {
      lines.push(tableToMarkdown(tn.title, tn.config.tableData!));
      lines.push("");
    }
  }

  // Append structured PureRef Moodboard summaries (sections, notes, image captions)
  const boardNodes = subNodes.filter((n) => n.kind === "board" && n.config.boardData);
  if (boardNodes.length > 0) {
    lines.push("");
    for (const bn of boardNodes) {
      lines.push(boardToMuseSummary(bn.title, bn.config.boardData!).text);
      lines.push("");
    }
  }

  const anchorNode = opts.nodeId ? byId.get(opts.nodeId) : null;
  const title =
    opts.mode === "full"
      ? graph.name
      : anchorNode?.title ?? forest[0]?.title ?? graph.name;

  return {
    title,
    promptText: lines.join("\n").trim(),
    attachments,
    nodeCount: subNodes.length,
    suggestedTarget,
  };
}
