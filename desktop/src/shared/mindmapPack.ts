import type { WorkflowEdge, WorkflowEdgeKind, WorkflowIdeaColor, WorkflowIdeaStage, WorkflowNode, WorkflowNodeKind, WorkflowPortSide } from "./workflow/types";

export interface WorkflowTableData {
  columns: string[];
  rows: string[][];
}

export const NMPACK_FORMAT = "new-muse-pack-v1" as const;
export const MAX_TABLE_COLS = 24;
export const MAX_TABLE_ROWS = 200;

export function defaultTableData(isZh = true): WorkflowTableData {
  return isZh
    ? {
        columns: ["选题 / 镜头", "画面描述 / 提示词", "状态"],
        rows: [
          ["开场钩子 (0-3s)", "", "待构思"],
          ["主体画面 (3-8s)", "", "待构思"],
          ["结尾引导 / CTA", "", "待构思"],
        ],
      }
    : {
        columns: ["Scene / Topic", "Visual Prompt / Copy", "Status"],
        rows: [
          ["Opening Hook (0-3s)", "", "Draft"],
          ["Main Story (3-8s)", "", "Draft"],
          ["Closing / CTA", "", "Draft"],
        ],
      };
}

export function sanitizeTableData(raw: unknown): WorkflowTableData {
  if (!raw || typeof raw !== "object") return defaultTableData(true);
  const obj = raw as Record<string, unknown>;
  const rawCols = Array.isArray(obj.columns) ? obj.columns : [];
  const cols = rawCols
    .slice(0, MAX_TABLE_COLS)
    .map((c, idx) => String(c ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80) || `Col ${idx + 1}`);
  const finalCols = cols.length > 0 ? cols : ["Col 1", "Col 2"];
  const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
  const rows: string[][] = [];
  for (const r of rawRows.slice(0, MAX_TABLE_ROWS)) {
    if (!Array.isArray(r)) continue;
    const cells = finalCols.map((_, idx) => String(r[idx] ?? "").replace(/\r\n?/g, "\n").slice(0, 600));
    rows.push(cells);
  }
  return { columns: finalCols, rows };
}

/** Detects whether plain text pasted from clipboard looks like a multi-row, multi-column Excel/Google Sheets selection. */
export function looksLikeSpreadsheetText(raw: string): boolean {
  const text = String(raw || "").trim();
  if (!text || !text.includes("\t")) return false;
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return false;
  const tabRows = lines.filter((l) => l.includes("\t")).length;
  return tabRows >= 2;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** Parses pasted TSV (Excel / Google Sheets) or CSV text into a clean WorkflowTableData structure. */
export function parseDelimitedTable(rawText: string): WorkflowTableData {
  const lines = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return defaultTableData(true);

  const useTsv = lines.some((l) => l.includes("\t"));
  const parsed = lines.slice(0, MAX_TABLE_ROWS + 1).map((line) =>
    useTsv ? line.split("\t").map((c) => c.trim()) : splitCsvLine(line),
  );
  const colCount = Math.min(
    MAX_TABLE_COLS,
    Math.max(1, ...parsed.map((r) => r.length)),
  );
  const headerRow = parsed[0]!;
  const columns = Array.from({ length: colCount }, (_, idx) => headerRow[idx]?.trim() || `Col ${idx + 1}`);
  const rows = parsed.slice(1).map((r) => Array.from({ length: colCount }, (_, idx) => r[idx] ?? ""));
  return sanitizeTableData({ columns, rows });
}

function escapeMdCell(v: string): string {
  return String(v || "").replace(/\|/g, "\\|").replace(/\r?\n/g, " / ").trim();
}

/** Formats a Table Node as a clean GFM Markdown table ready for Muse AI employees. */
export function tableToMarkdown(title: string, table: WorkflowTableData): string {
  const clean = sanitizeTableData(table);
  const lines: string[] = [];
  if (title.trim()) lines.push(`### ${title.trim()}`);
  lines.push(`| ${clean.columns.map(escapeMdCell).join(" | ")} |`);
  lines.push(`| ${clean.columns.map(() => "---").join(" | ")} |`);
  for (const row of clean.rows) {
    lines.push(`| ${row.map(escapeMdCell).join(" | ")} |`);
  }
  return lines.join("\n");
}

function escapeCsvCell(v: string): string {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Exports a Table Node to RFC 4180 CSV (with optional UTF-8 BOM for Excel CJK compatibility). */
export function tableToCsv(table: WorkflowTableData, withBom = true): string {
  const clean = sanitizeTableData(table);
  const lines = [
    clean.columns.map(escapeCsvCell).join(","),
    ...clean.rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];
  return (withBom ? "\uFEFF" : "") + lines.join("\r\n");
}

// =================================================================================================
// Standalone Mind-Map Inspiration Pack (`.nmpack.zip`) — Open, portable bundle of images + text + tables
// =================================================================================================

export interface PackedMediaItem {
  archivePath: string;
  name: string;
  mime: string;
  sourceUrl?: string;
}

export interface PackedMindMapNode {
  tempId: string;
  kind: Extract<WorkflowNodeKind, "idea" | "table" | "asset" | "input" | "output">;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  note?: string;
  content?: string;
  ideaColor?: WorkflowIdeaColor;
  ideaStage?: WorkflowIdeaStage;
  sourceUrl?: string;
  tableData?: WorkflowTableData;
  mediaFiles?: PackedMediaItem[];
}

export interface PackedMindMapEdge {
  fromTempId: string;
  fromPort: WorkflowPortSide;
  toTempId: string;
  toPort: WorkflowPortSide;
  kind: WorkflowEdgeKind;
  label?: string;
}

export interface MindMapPackManifest {
  format: typeof NMPACK_FORMAT;
  version: 1;
  name: string;
  exportedAt: number;
  nodes: PackedMindMapNode[];
  edges: PackedMindMapEdge[];
}

const PACKABLE_KINDS = new Set<WorkflowNodeKind>(["idea", "table", "asset", "input", "output"]);

export function buildMindMapPackManifest(
  name: string,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  resolveMediaArchivePath: (refId: string, fileName: string) => string | null,
): MindMapPackManifest {
  const packable = nodes.filter((n) => PACKABLE_KINDS.has(n.kind));
  const minX = packable.length ? Math.min(...packable.map((n) => n.x)) : 0;
  const minY = packable.length ? Math.min(...packable.map((n) => n.y)) : 0;
  const idMap = new Map<string, string>();
  const packedNodes: PackedMindMapNode[] = [];

  for (let i = 0; i < packable.length; i++) {
    const n = packable[i]!;
    const tempId = `p_${i + 1}`;
    idMap.set(n.id, tempId);
    const mediaFiles: PackedMediaItem[] = [];
    for (const att of n.config.attachments ?? []) {
      const archivePath = resolveMediaArchivePath(att.refId, att.name);
      if (archivePath) {
        mediaFiles.push({
          archivePath,
          name: att.name,
          mime: att.mime,
          ...(att.sourceUrl ? { sourceUrl: att.sourceUrl } : {}),
        });
      }
    }
    packedNodes.push({
      tempId,
      kind: n.kind as PackedMindMapNode["kind"],
      title: n.title,
      x: Math.round(n.x - minX),
      y: Math.round(n.y - minY),
      w: n.w,
      h: n.h,
      ...(n.config.note ? { note: n.config.note } : {}),
      ...(n.config.content ? { content: n.config.content } : {}),
      ...(n.config.ideaColor ? { ideaColor: n.config.ideaColor } : {}),
      ...(n.config.ideaStage ? { ideaStage: n.config.ideaStage } : {}),
      ...(n.config.sourceUrl ? { sourceUrl: n.config.sourceUrl } : {}),
      ...(n.config.tableData ? { tableData: sanitizeTableData(n.config.tableData) } : {}),
      ...(mediaFiles.length > 0 ? { mediaFiles } : {}),
    });
  }

  const packedEdges: PackedMindMapEdge[] = [];
  for (const e of edges) {
    const fromTempId = idMap.get(e.fromNodeId);
    const toTempId = idMap.get(e.toNodeId);
    if (!fromTempId || !toTempId) continue;
    packedEdges.push({
      fromTempId,
      fromPort: e.fromPort,
      toTempId,
      toPort: e.toPort,
      kind: e.kind,
      ...(e.label ? { label: e.label } : {}),
    });
  }

  return {
    format: NMPACK_FORMAT,
    version: 1,
    name: String(name || "Mind-Map Pack").trim().slice(0, 100) || "Mind-Map Pack",
    exportedAt: Date.now(),
    nodes: packedNodes,
    edges: packedEdges,
  };
}

export function parseMindMapPackManifest(rawJson: string): MindMapPackManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(rawJson || ""));
  } catch (e) {
    throw new Error(`Invalid .nmpack manifest JSON: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid .nmpack manifest");
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== NMPACK_FORMAT || !Array.isArray(obj.nodes)) {
    throw new Error("Unsupported pack format (expected new-muse-pack-v1)");
  }
  const nodes: PackedMindMapNode[] = [];
  for (const raw of obj.nodes.slice(0, 300)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const kind = String(r.kind || "idea") as PackedMindMapNode["kind"];
    if (!PACKABLE_KINDS.has(kind)) continue;
    const tempId = String(r.tempId || `p_${nodes.length + 1}`).slice(0, 60);
    nodes.push({
      tempId,
      kind,
      title: String(r.title || "Node").slice(0, 120),
      x: Number.isFinite(Number(r.x)) ? Math.round(Number(r.x)) : 0,
      y: Number.isFinite(Number(r.y)) ? Math.round(Number(r.y)) : 0,
      w: Number.isFinite(Number(r.w)) ? Math.max(160, Math.min(900, Math.round(Number(r.w)))) : 240,
      h: Number.isFinite(Number(r.h)) ? Math.max(96, Math.min(700, Math.round(Number(r.h)))) : 140,
      ...(typeof r.note === "string" ? { note: r.note.slice(0, 8_000) } : {}),
      ...(typeof r.content === "string" ? { content: r.content.slice(0, 40_000) } : {}),
      ...(typeof r.ideaColor === "string" ? { ideaColor: r.ideaColor as WorkflowIdeaColor } : {}),
      ...(typeof r.ideaStage === "string" ? { ideaStage: r.ideaStage as WorkflowIdeaStage } : {}),
      ...(typeof r.sourceUrl === "string" ? { sourceUrl: r.sourceUrl } : {}),
      ...(r.tableData ? { tableData: sanitizeTableData(r.tableData) } : {}),
      ...(Array.isArray(r.mediaFiles)
        ? {
            mediaFiles: (r.mediaFiles as Record<string, unknown>[])
              .filter((m) => m && typeof m.archivePath === "string" && !String(m.archivePath).includes(".."))
              .slice(0, 24)
              .map((m) => ({
                archivePath: String(m.archivePath).replace(/^\/+/, ""),
                name: String(m.name || "image.png").slice(0, 120),
                mime: String(m.mime || "image/png").slice(0, 60),
                ...(typeof m.sourceUrl === "string" ? { sourceUrl: m.sourceUrl } : {}),
              })),
          }
        : {}),
    });
  }
  const validIds = new Set(nodes.map((n) => n.tempId));
  const edges: PackedMindMapEdge[] = [];
  if (Array.isArray(obj.edges)) {
    for (const raw of obj.edges.slice(0, 600)) {
      if (!raw || typeof raw !== "object") continue;
      const e = raw as Record<string, unknown>;
      const fromTempId = String(e.fromTempId || "");
      const toTempId = String(e.toTempId || "");
      if (!validIds.has(fromTempId) || !validIds.has(toTempId)) continue;
      edges.push({
        fromTempId,
        fromPort: (e.fromPort as WorkflowPortSide) || "out",
        toTempId,
        toPort: (e.toPort as WorkflowPortSide) || "in",
        kind: (e.kind as WorkflowEdgeKind) || "flow",
        ...(typeof e.label === "string" ? { label: e.label.slice(0, 80) } : {}),
      });
    }
  }
  return {
    format: NMPACK_FORMAT,
    version: 1,
    name: String(obj.name || "Mind-Map Pack").slice(0, 100),
    exportedAt: Number(obj.exportedAt) || Date.now(),
    nodes,
    edges,
  };
}
