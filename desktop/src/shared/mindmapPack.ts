import type {
  BoardBgTheme,
  BoardImageItem,
  BoardNoteColor,
  BoardNoteItem,
  BoardSectionItem,
  WorkflowBoardData,
  WorkflowDocData,
  WorkflowEdge,
  WorkflowEdgeKind,
  WorkflowIdeaColor,
  WorkflowIdeaStage,
  WorkflowNode,
  WorkflowNodeAttachment,
  WorkflowNodeKind,
  WorkflowPortSide,
} from "./workflow/types";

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

/** Exports a Table Node to tab-separated TSV ready to paste directly into Google Sheets or Excel. */
export function tableToTsv(table: WorkflowTableData): string {
  const clean = sanitizeTableData(table);
  const cleanCell = (v: string) => String(v ?? "").replace(/\t/g, " ").replace(/\r?\n/g, " / ");
  return [
    clean.columns.map(cleanCell).join("\t"),
    ...clean.rows.map((r) => r.map(cleanCell).join("\t")),
  ].join("\n");
}

// =================================================================================================
// Google Docs-style Rich Document Node (`kind === "doc"`) — Sanitizer, Markdown & Word/Docs HTML
// =================================================================================================

export const MAX_DOC_BODY_LEN = 60_000;

export function defaultDocData(isZh = true): WorkflowDocData {
  return {
    body: isZh
      ? "# 核心主题\n\n## 一、核心思路\n- 记录灵感、脚本要点或团队决策\n- 点击上方麦克风可直接语音听写输入\n\n## 二、待办清单\n- [ ] 整理开场钩子\n- [ ] 发给 AI 员工生成初稿\n"
      : "# Main Topic\n\n## 1. Key Ideas\n- Capture ideas, outlines, or creative notes\n- Click the microphone above to dictate by voice\n\n## 2. Action Checklist\n- [ ] Draft opening hook\n- [ ] Send to AI team for production\n",
  };
}

export function sanitizeDocData(raw: unknown): WorkflowDocData {
  if (!raw || typeof raw !== "object") return { body: "" };
  const obj = raw as Record<string, unknown>;
  const body =
    typeof obj.body === "string"
      ? obj.body.replace(/\r\n?/g, "\n").slice(0, MAX_DOC_BODY_LEN)
      : "";
  let googleUrl: string | undefined;
  if (typeof obj.googleUrl === "string" && obj.googleUrl.trim()) {
    try {
      const u = new URL(obj.googleUrl.trim());
      if (u.protocol === "https:") googleUrl = u.toString().slice(0, 500);
    } catch {
      /* ignore invalid URL */
    }
  }
  return { body, ...(googleUrl ? { googleUrl } : {}) };
}

export function docToMarkdown(title: string, doc: WorkflowDocData): string {
  const clean = sanitizeDocData(doc);
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`);
  if (clean.googleUrl) lines.push(`> Google Docs: ${clean.googleUrl}`);
  if (lines.length > 0 && clean.body.trim()) lines.push("");
  if (clean.body.trim()) lines.push(clean.body.trim());
  return lines.join("\n").trim() + "\n";
}

function escapeHtmlText(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInlineMarkdownHtml(line: string): string {
  let out = escapeHtmlText(line);
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  return out;
}

/** Converts a Google Docs-style document node into clean standalone HTML (opens cleanly in Google Docs, Word & browsers). */
export function docToHtml(title: string, doc: WorkflowDocData): string {
  const clean = sanitizeDocData(doc);
  const bodyLines = clean.body.split("\n");
  const blocks: string[] = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      blocks.push("</ul>");
      inList = false;
    }
  };
  for (const raw of bodyLines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      closeList();
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      closeList();
      blocks.push("<hr />");
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) {
      closeList();
      const lvl = h[1]!.length;
      blocks.push(`<h${lvl}>${renderInlineMarkdownHtml(h[2]!)}</h${lvl}>`);
      continue;
    }
    const chk = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (chk) {
      if (!inList) {
        blocks.push('<ul style="list-style:none;padding-left:8px;">');
        inList = true;
      }
      const mark = chk[1]!.toLowerCase() === "x" ? "&#9745;" : "&#9744;";
      blocks.push(`<li>${mark} ${renderInlineMarkdownHtml(chk[2]!)}</li>`);
      continue;
    }
    const li = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (li) {
      if (!inList) {
        blocks.push("<ul>");
        inList = true;
      }
      blocks.push(`<li>${renderInlineMarkdownHtml(li[1]!)}</li>`);
      continue;
    }
    closeList();
    blocks.push(`<p>${renderInlineMarkdownHtml(line)}</p>`);
  }
  closeList();
  const safeTitle = escapeHtmlText(title || "Document");
  const linkBanner = clean.googleUrl
    ? `<p style="font-size:12px;color:#4b5563;">Google Docs: <a href="${escapeHtmlText(clean.googleUrl)}">${escapeHtmlText(clean.googleUrl)}</a></p>`
    : "";
  return `<!DOCTYPE html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  body { font-family: "Microsoft YaHei", "Segoe UI", Arial, sans-serif; max-width: 780px; margin: 36px auto; padding: 0 24px; line-height: 1.7; color: #1a1814; }
  h1 { font-size: 26px; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px; }
  h2 { font-size: 20px; margin-top: 24px; }
  h3 { font-size: 16px; margin-top: 18px; }
  code { background: #f3f4f6; padding: 2px 5px; border-radius: 4px; font-family: Consolas, monospace; }
  hr { border: none; border-top: 1px solid #e5e7eb; margin: 20px 0; }
</style>
</head>
<body>
<h1>${safeTitle}</h1>
${linkBanner}
${blocks.join("\n")}
</body>
</html>`;
}

// =================================================================================================
// PureRef-style Visual Inspiration Board (`kind === "board"`) — Helpers, Auto-Layout & AI Summary
// =================================================================================================

export const MAX_BOARD_IMAGES = 120;
export const MAX_BOARD_NOTES = 120;
export const MAX_BOARD_SECTIONS = 40;

const VALID_BOARD_BGS = new Set<BoardBgTheme>(["dark", "charcoal", "light"]);
const VALID_BOARD_COLORS = new Set<BoardNoteColor>(["amber", "sky", "violet", "emerald", "rose", "slate"]);

export function defaultBoardData(bg: BoardBgTheme = "dark"): WorkflowBoardData {
  return {
    bg,
    viewport: { x: 80, y: 60, zoom: 1 },
    images: [],
    notes: [],
    sections: [],
  };
}

function clampBoardNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function sanitizeBoardData(raw: unknown): WorkflowBoardData {
  if (!raw || typeof raw !== "object") return defaultBoardData();
  const obj = raw as Record<string, unknown>;
  const bg: BoardBgTheme = VALID_BOARD_BGS.has(obj.bg as BoardBgTheme) ? (obj.bg as BoardBgTheme) : "dark";
  const vpRaw = obj.viewport && typeof obj.viewport === "object" ? (obj.viewport as Record<string, unknown>) : null;
  const viewport = vpRaw
    ? {
        x: clampBoardNum(vpRaw.x, -40_000, 40_000, 80),
        y: clampBoardNum(vpRaw.y, -40_000, 40_000, 60),
        zoom: Math.max(0.15, Math.min(4, Number.isFinite(Number(vpRaw.zoom)) ? Number(Number(vpRaw.zoom).toFixed(2)) : 1)),
      }
    : { x: 80, y: 60, zoom: 1 };

  const images: BoardImageItem[] = [];
  if (Array.isArray(obj.images)) {
    const seenIds = new Set<string>();
    for (const item of obj.images.slice(0, MAX_BOARD_IMAGES)) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const refId = String(r.refId ?? "").trim().slice(0, 80);
      if (!refId) continue;
      let id = String(r.id ?? "").trim().slice(0, 64) || `bimg_${images.length + 1}`;
      while (seenIds.has(id)) id = `${id}_${images.length + 1}`;
      seenIds.add(id);
      const caption = typeof r.caption === "string" ? r.caption.replace(/\r\n?/g, "\n").slice(0, 1_000) : "";
      const sourceUrl = typeof r.sourceUrl === "string" && /^https?:\/\//i.test(r.sourceUrl.trim()) ? r.sourceUrl.trim().slice(0, 500) : undefined;
      images.push({
        id,
        refId,
        name: String(r.name ?? "image.png").trim().slice(0, 140) || "image.png",
        mime: String(r.mime ?? "image/png").trim().slice(0, 80) || "image/png",
        x: clampBoardNum(r.x, -20_000, 20_000, 60),
        y: clampBoardNum(r.y, -20_000, 20_000, 60),
        w: clampBoardNum(r.w, 80, 2400, 260),
        h: clampBoardNum(r.h, 60, 2400, 200),
        z: clampBoardNum(r.z, 1, 10_000, images.length + 1),
        ...(caption ? { caption } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
      });
    }
  }

  const notes: BoardNoteItem[] = [];
  if (Array.isArray(obj.notes)) {
    const seenIds = new Set<string>();
    for (const item of obj.notes.slice(0, MAX_BOARD_NOTES)) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      let id = String(r.id ?? "").trim().slice(0, 64) || `bnote_${notes.length + 1}`;
      while (seenIds.has(id)) id = `${id}_${notes.length + 1}`;
      seenIds.add(id);
      notes.push({
        id,
        text: String(r.text ?? "").replace(/\r\n?/g, "\n").slice(0, 4_000),
        x: clampBoardNum(r.x, -20_000, 20_000, 80),
        y: clampBoardNum(r.y, -20_000, 20_000, 80),
        w: clampBoardNum(r.w, 140, 1200, 240),
        h: clampBoardNum(r.h, 80, 1200, 140),
        z: clampBoardNum(r.z, 1, 10_000, images.length + notes.length + 1),
        color: VALID_BOARD_COLORS.has(r.color as BoardNoteColor) ? (r.color as BoardNoteColor) : "amber",
      });
    }
  }

  const sections: BoardSectionItem[] = [];
  if (Array.isArray(obj.sections)) {
    const seenIds = new Set<string>();
    for (const item of obj.sections.slice(0, MAX_BOARD_SECTIONS)) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      let id = String(r.id ?? "").trim().slice(0, 64) || `bsec_${sections.length + 1}`;
      while (seenIds.has(id)) id = `${id}_${sections.length + 1}`;
      seenIds.add(id);
      sections.push({
        id,
        title: String(r.title ?? "Section").replace(/[\r\n\t]+/g, " ").trim().slice(0, 100) || "Section",
        x: clampBoardNum(r.x, -20_000, 20_000, 40),
        y: clampBoardNum(r.y, -20_000, 20_000, 40),
        w: clampBoardNum(r.w, 220, 6000, 640),
        h: clampBoardNum(r.h, 160, 6000, 420),
        color: VALID_BOARD_COLORS.has(r.color as BoardNoteColor) ? (r.color as BoardNoteColor) : "violet",
      });
    }
  }

  return { bg, viewport, images, notes, sections };
}

/** PureRef-style 1-click neat masonry packing for board images + side-by-side notes. */
export function arrangeBoardMasonry(board: WorkflowBoardData, preferredCols?: number): WorkflowBoardData {
  const clean = sanitizeBoardData(board);
  const gap = 18;
  const colW = 280;
  const cols = Math.max(1, Math.min(6, preferredCols ?? (clean.images.length <= 2 ? Math.max(1, clean.images.length) : clean.images.length <= 6 ? 3 : 4)));
  const colHeights = new Array<number>(cols).fill(48);

  const arrangedImages = clean.images.map((img, idx) => {
    // Pick shortest column for clean PureRef masonry balance
    let bestCol = 0;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c]! < colHeights[bestCol]!) bestCol = c;
    }
    const aspect = img.w > 0 && img.h > 0 ? img.h / img.w : 0.75;
    const h = Math.max(120, Math.min(520, Math.round(colW * aspect)));
    const x = 48 + bestCol * (colW + gap);
    const y = colHeights[bestCol]!;
    colHeights[bestCol] = y + h + gap;
    return { ...img, x, y, w: colW, h, z: idx + 1 };
  });

  const notesStartX = clean.images.length > 0 ? 48 + cols * (colW + gap) + 32 : 48;
  let noteY = 48;
  const arrangedNotes = clean.notes.map((n, idx) => {
    const out = { ...n, x: notesStartX, y: noteY, z: arrangedImages.length + idx + 1 };
    noteY += Math.max(120, n.h) + gap;
    return out;
  });

  return {
    ...clean,
    images: arrangedImages,
    notes: arrangedNotes,
  };
}

/**
 * Formats a PureRef board (or a selected subset of its image/note/section ids) into a clean
 * creative brief + deduplicated attachments list ready to send to Muse AI employees or groups.
 */
export function boardToMuseSummary(
  title: string,
  board: WorkflowBoardData,
  selectedIds?: readonly string[],
): { text: string; attachments: WorkflowNodeAttachment[]; imageCount: number; noteCount: number } {
  const clean = sanitizeBoardData(board);
  const filterSet = selectedIds && selectedIds.length > 0 ? new Set(selectedIds) : null;

  // If a section is selected, include items whose center falls inside that section
  const selectedSections = filterSet ? clean.sections.filter((s) => filterSet.has(s.id)) : [];
  const insideSelectedSection = (x: number, y: number, w: number, h: number) => {
    if (selectedSections.length === 0) return false;
    const cx = x + w / 2;
    const cy = y + h / 2;
    return selectedSections.some((s) => cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h);
  };

  const images = filterSet
    ? clean.images.filter((i) => filterSet.has(i.id) || insideSelectedSection(i.x, i.y, i.w, i.h))
    : clean.images;
  const notes = filterSet
    ? clean.notes.filter((n) => filterSet.has(n.id) || insideSelectedSection(n.x, n.y, n.w, n.h))
    : clean.notes;

  const lines: string[] = [];
  lines.push(`### [PureRef Moodboard] ${title.trim() || "Image Moodboard"} (${images.length} images, ${notes.length} notes)`);

  const findSectionTitle = (x: number, y: number, w: number, h: number): string => {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const sec = clean.sections.find((s) => cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h);
    return sec?.title ?? "";
  };

  if (clean.sections.length > 0) {
    const activeSecs = filterSet
      ? clean.sections.filter(
          (s) =>
            filterSet.has(s.id) ||
            images.some((i) => findSectionTitle(i.x, i.y, i.w, i.h) === s.title) ||
            notes.some((n) => findSectionTitle(n.x, n.y, n.w, n.h) === s.title),
        )
      : clean.sections;
    if (activeSecs.length > 0) {
      lines.push(`Sections: ${activeSecs.map((s) => s.title).join(" / ")}`);
    }
  }

  const orderedNotes = [...notes].sort((a, b) => a.y - b.y || a.x - b.x);
  if (orderedNotes.length > 0) {
    lines.push("Ideas & Notes:");
    for (const n of orderedNotes) {
      const txt = n.text.trim();
      if (!txt) continue;
      const sec = findSectionTitle(n.x, n.y, n.w, n.h);
      lines.push(`- ${sec ? `[${sec}] ` : ""}${txt.replace(/\n+/g, " / ")}`);
    }
  }

  const orderedImages = [...images].sort((a, b) => a.y - b.y || a.x - b.x);
  const attachments: WorkflowNodeAttachment[] = [];
  const seenRefs = new Set<string>();
  const annotatedImages: string[] = [];
  for (let i = 0; i < orderedImages.length; i++) {
    const img = orderedImages[i]!;
    if (!seenRefs.has(img.refId)) {
      seenRefs.add(img.refId);
      attachments.push({
        refId: img.refId,
        name: img.name,
        mime: img.mime,
        ...(img.sourceUrl ? { sourceUrl: img.sourceUrl } : {}),
      });
    }
    const sec = findSectionTitle(img.x, img.y, img.w, img.h);
    if (img.caption?.trim() || sec) {
      annotatedImages.push(
        `- Image #${i + 1} (${img.name})${sec ? ` [${sec}]` : ""}${img.caption?.trim() ? `: ${img.caption.trim()}` : ""}`,
      );
    }
  }
  if (annotatedImages.length > 0) {
    lines.push("Reference Image Notes:");
    lines.push(...annotatedImages);
  }

  return {
    text: lines.join("\n").trim(),
    attachments,
    imageCount: attachments.length,
    noteCount: orderedNotes.filter((n) => n.text.trim().length > 0).length,
  };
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
  kind: Extract<WorkflowNodeKind, "idea" | "table" | "board" | "doc" | "asset" | "input" | "output">;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  note?: string;
  content?: string;
  ideaColor?: WorkflowIdeaColor;
  ideaStage?: WorkflowIdeaStage;
  stickyMode?: boolean;
  sourceUrl?: string;
  tableData?: WorkflowTableData;
  docData?: WorkflowDocData;
  boardData?: WorkflowBoardData;
  /** Maps board image item `id` -> archive path inside `media/` for lossless PureRef board packing. */
  boardImageArchiveMap?: Record<string, string>;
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

const PACKABLE_KINDS = new Set<WorkflowNodeKind>(["idea", "table", "board", "doc", "asset", "input", "output"]);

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
    const cleanBoard = n.kind === "board" && n.config.boardData ? sanitizeBoardData(n.config.boardData) : undefined;
    const boardImageArchiveMap: Record<string, string> = {};
    if (cleanBoard) {
      for (const bimg of cleanBoard.images) {
        const archivePath = resolveMediaArchivePath(bimg.refId, bimg.name);
        if (archivePath) boardImageArchiveMap[bimg.id] = archivePath;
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
      ...(n.config.stickyMode ? { stickyMode: true } : {}),
      ...(n.config.sourceUrl ? { sourceUrl: n.config.sourceUrl } : {}),
      ...(n.config.tableData ? { tableData: sanitizeTableData(n.config.tableData) } : {}),
      ...(n.config.docData ? { docData: sanitizeDocData(n.config.docData) } : {}),
      ...(cleanBoard ? { boardData: cleanBoard } : {}),
      ...(Object.keys(boardImageArchiveMap).length > 0 ? { boardImageArchiveMap } : {}),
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
      ...(r.stickyMode === true ? { stickyMode: true } : {}),
      ...(typeof r.sourceUrl === "string" ? { sourceUrl: r.sourceUrl } : {}),
      ...(r.tableData ? { tableData: sanitizeTableData(r.tableData) } : {}),
      ...(r.docData ? { docData: sanitizeDocData(r.docData) } : {}),
      ...(r.boardData ? { boardData: sanitizeBoardData(r.boardData) } : {}),
      ...(r.boardImageArchiveMap && typeof r.boardImageArchiveMap === "object"
        ? {
            boardImageArchiveMap: Object.fromEntries(
              Object.entries(r.boardImageArchiveMap as Record<string, unknown>)
                .filter(([, v]) => typeof v === "string" && !String(v).includes(".."))
                .slice(0, MAX_BOARD_IMAGES)
                .map(([k, v]) => [String(k).slice(0, 64), String(v).replace(/^\/+/, "")]),
            ),
          }
        : {}),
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
