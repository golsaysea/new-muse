import {
  ArrowLeft,
  ArrowUpToLine,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Frame,
  Image as ImageIcon,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  MessagesSquare,
  Minus,
  Moon,
  Package,
  Plus,
  Send,
  Sparkles,
  StickyNote,
  Sun,
  Trash2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { CHAT_ATTACH_MAX } from "@shared/chat";
import type { Group, GroupMessage, GroupSession } from "@shared/employee/groups";
import type { EmployeeView, Task } from "@shared/employee/types";
import { getLocale } from "@shared/i18n";
import { mergeDictatedText } from "@shared/voice";
import {
  arrangeBoardMasonry,
  boardToMuseSummary,
  defaultBoardData,
  sanitizeBoardData,
  type BoardBgTheme,
  type BoardImageItem,
  type BoardNoteColor,
  type BoardSectionItem,
  type WorkflowBoardData,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeAttachment,
} from "@shared/workflow";
import { Button, Pill, Segmented, Spinner } from "./ui";
import { Select } from "./EmployeeBits";
import { SpeakReplyButton, VoiceInputButton } from "./VoiceControls";
import { call } from "../lib/api";
import { useGroupSessionDetail, useTaskDetail } from "../lib/employees";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";

const NOTE_PALETTE: Record<BoardNoteColor, { bg: string; border: string; dot: string; text: string; secBg: string }> = {
  amber: {
    bg: "bg-amber-100/95 dark:bg-amber-950/90",
    border: "border-amber-400/80",
    dot: "bg-amber-400",
    text: "text-amber-950 dark:text-amber-100",
    secBg: "bg-amber-500/10 border-amber-400/55 text-amber-200",
  },
  sky: {
    bg: "bg-sky-100/95 dark:bg-sky-950/90",
    border: "border-sky-400/80",
    dot: "bg-sky-400",
    text: "text-sky-950 dark:text-sky-100",
    secBg: "bg-sky-500/10 border-sky-400/55 text-sky-200",
  },
  violet: {
    bg: "bg-violet-100/95 dark:bg-violet-950/90",
    border: "border-violet-400/80",
    dot: "bg-violet-400",
    text: "text-violet-950 dark:text-violet-100",
    secBg: "bg-violet-500/10 border-violet-400/55 text-violet-200",
  },
  emerald: {
    bg: "bg-emerald-100/95 dark:bg-emerald-950/90",
    border: "border-emerald-400/80",
    dot: "bg-emerald-400",
    text: "text-emerald-950 dark:text-emerald-100",
    secBg: "bg-emerald-500/10 border-emerald-400/55 text-emerald-200",
  },
  rose: {
    bg: "bg-rose-100/95 dark:bg-rose-950/90",
    border: "border-rose-400/80",
    dot: "bg-rose-400",
    text: "text-rose-950 dark:text-rose-100",
    secBg: "bg-rose-500/10 border-rose-400/55 text-rose-200",
  },
  slate: {
    bg: "bg-slate-100/95 dark:bg-slate-800/95",
    border: "border-slate-400/70",
    dot: "bg-slate-400",
    text: "text-slate-900 dark:text-slate-100",
    secBg: "bg-slate-500/10 border-slate-400/55 text-slate-200",
  },
};

const BOARD_COLORS: BoardNoteColor[] = ["amber", "sky", "violet", "emerald", "rose", "slate"];

const BG_STYLES: Record<BoardBgTheme, { canvas: string; dot: string; isLight: boolean }> = {
  dark: { canvas: "#1b1d22", dot: "rgba(255,255,255,0.08)", isLight: false },
  charcoal: { canvas: "#101216", dot: "rgba(255,255,255,0.06)", isLight: false },
  light: { canvas: "#f3f4f6", dot: "rgba(15,23,42,0.10)", isLight: true },
};

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = typeof reader.result === "string" ? reader.result : "";
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
    reader.readAsDataURL(file);
  });
}

function clampBoardZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.max(0.15, Math.min(3.5, Number(z.toFixed(2))));
}

interface RefUploadRes {
  id: string;
  name: string;
  mime: string;
  width?: number;
  height?: number;
}

export function PureRefBoardView({
  node,
  graph,
  employees,
  groups,
  onSave,
  onExit,
  onExportPack,
  onOpenExternalGroupSession,
}: {
  node: WorkflowNode;
  graph: WorkflowGraph;
  employees: EmployeeView[];
  groups: Group[];
  onSave: (nodeId: string, title: string, boardData: WorkflowBoardData) => Promise<void> | void;
  onExit: () => void;
  onExportPack?: (nodeIds: string[]) => void;
  onOpenExternalGroupSession?: (sessionId: string, groupId: string) => void;
}) {
  const L = useCallback((zh: string, en: string) => (getLocale() === "zh" ? zh : en), []);
  const initialBoard = useMemo(
    () => (node.config.boardData ? sanitizeBoardData(node.config.boardData) : defaultBoardData("dark")),
    // Only reset local state when switching to a different board node id
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [node.id],
  );

  const [title, setTitle] = useState(node.title);
  const [board, setBoard] = useState<WorkflowBoardData>(initialBoard);
  const [vp, setVp] = useState<{ x: number; y: number; zoom: number }>(
    initialBoard.viewport ?? { x: 80, y: 60, zoom: 1 },
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [aiOpen, setAiOpen] = useState(false);
  const [lightboxImgId, setLightboxImgId] = useState<string | null>(null);
  const [editingCaptionId, setEditingCaptionId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOverFile, setDragOverFile] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [marquee, setMarquee] = useState<{ start: { x: number; y: number }; end: { x: number; y: number } } | null>(null);

  const canvasRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const latestRef = useRef<{ title: string; board: WorkflowBoardData; vp: { x: number; y: number; zoom: number }; dirty: boolean }>({
    title,
    board,
    vp,
    dirty: false,
  });

  useEffect(() => {
    setTitle(node.title);
    const next = node.config.boardData ? sanitizeBoardData(node.config.boardData) : defaultBoardData("dark");
    setBoard(next);
    setVp(next.viewport ?? { x: 80, y: 60, zoom: 1 });
    setSelectedIds([]);
    latestRef.current = { title: node.title, board: next, vp: next.viewport ?? { x: 80, y: 60, zoom: 1 }, dirty: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const flushSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!latestRef.current.dirty) return;
    latestRef.current.dirty = false;
    const payload: WorkflowBoardData = {
      ...latestRef.current.board,
      viewport: latestRef.current.vp,
    };
    void onSave(node.id, latestRef.current.title.trim() || L("图片灵感板", "Image Moodboard"), payload);
  }, [node.id, onSave, L]);

  const scheduleSave = useCallback(
    (nextTitle: string, nextBoard: WorkflowBoardData, nextVp: { x: number; y: number; zoom: number }) => {
      latestRef.current = { title: nextTitle, board: nextBoard, vp: nextVp, dirty: true };
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        flushSave();
      }, 380);
    },
    [flushSave],
  );

  useEffect(() => {
    return () => {
      flushSave();
    };
  }, [flushSave]);

  const updateBoard = useCallback(
    (updater: (cur: WorkflowBoardData) => WorkflowBoardData) => {
      setBoard((cur) => {
        const next = updater(cur);
        scheduleSave(latestRef.current.title, next, latestRef.current.vp);
        return next;
      });
    },
    [scheduleSave],
  );

  const updateTitle = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      scheduleSave(nextTitle, latestRef.current.board, latestRef.current.vp);
    },
    [scheduleSave],
  );

  const updateVp = useCallback(
    (updater: (cur: { x: number; y: number; zoom: number }) => { x: number; y: number; zoom: number }) => {
      setVp((cur) => {
        const next = updater(cur);
        scheduleSave(latestRef.current.title, latestRef.current.board, next);
        return next;
      });
    },
    [scheduleSave],
  );

  const maxZ = useMemo(() => {
    let m = 1;
    for (const i of board.images) if (i.z > m) m = i.z;
    for (const n of board.notes) if (n.z > m) m = n.z;
    return m;
  }, [board.images, board.notes]);

  const clientToBoard = useCallback(
    (clientX: number, clientY: number) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 100, y: 100 };
      return {
        x: Math.round((clientX - rect.left - vp.x) / vp.zoom),
        y: Math.round((clientY - rect.top - vp.y) / vp.zoom),
      };
    },
    [vp],
  );

  const viewportCenter = useCallback(() => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 240, y: 180 };
    return {
      x: Math.round((rect.width / 2 - vp.x) / vp.zoom),
      y: Math.round((rect.height / 2 - vp.y) / vp.zoom),
    };
  }, [vp]);

  // Fit all board elements neatly inside the viewport
  const fitAll = useCallback(
    (targetBoard?: WorkflowBoardData) => {
      const b = targetBoard ?? latestRef.current.board;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const boxes: { x: number; y: number; w: number; h: number }[] = [
        ...b.sections,
        ...b.images,
        ...b.notes,
      ];
      if (boxes.length === 0) {
        updateVp(() => ({ x: 80, y: 60, zoom: 1 }));
        return;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const box of boxes) {
        if (box.x < minX) minX = box.x;
        if (box.y < minY) minY = box.y;
        if (box.x + box.w > maxX) maxX = box.x + box.w;
        if (box.y + box.h > maxY) maxY = box.y + box.h;
      }
      const pad = 56;
      const bw = Math.max(200, maxX - minX + pad * 2);
      const bh = Math.max(160, maxY - minY + pad * 2);
      const zoom = clampBoardZoom(Math.min(rect.width / bw, rect.height / bh, 1.35));
      const x = Math.round((rect.width - (maxX - minX) * zoom) / 2 - minX * zoom);
      const y = Math.round((rect.height - (maxY - minY) * zoom) / 2 - minY * zoom);
      updateVp(() => ({ x, y, zoom }));
    },
    [updateVp],
  );

  // Add uploaded reference images onto the canvas around anchor position
  const appendRefsAsImages = useCallback(
    (
      refs: { refId: string; name: string; mime: string; width?: number; height?: number; sourceUrl?: string }[],
      anchor?: { x: number; y: number },
    ) => {
      if (refs.length === 0) return;
      const base = anchor ?? viewportCenter();
      updateBoard((cur) => {
        let z = cur.images.reduce((m, i) => Math.max(m, i.z), cur.notes.reduce((m, n) => Math.max(m, n.z), 1));
        const added: BoardImageItem[] = [];
        const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(refs.length))));
        const colW = 280;
        const gap = 18;
        const colY = new Array<number>(cols).fill(base.y - 120);
        for (let i = 0; i < refs.length; i++) {
          const r = refs[i]!;
          const c = i % cols;
          const aspect = r.width && r.height && r.width > 0 ? r.height / r.width : 0.75;
          const h = Math.max(120, Math.min(520, Math.round(colW * aspect)));
          const x = Math.round(base.x - (cols * colW) / 2 + c * (colW + gap));
          const y = Math.round(colY[c]!);
          colY[c] = y + h + gap;
          added.push({
            id: uid("bimg"),
            refId: r.refId,
            name: r.name,
            mime: r.mime,
            x,
            y,
            w: colW,
            h,
            z: ++z,
            ...(r.sourceUrl ? { sourceUrl: r.sourceUrl } : {}),
          });
        }
        return {
          ...cur,
          images: [...cur.images, ...added].slice(0, 120),
        };
      });
    },
    [updateBoard, viewportCenter],
  );

  const pickImages = async (mode: "files" | "folder") => {
    setUploading(true);
    try {
      const res = await call<{
        label: string;
        attachments: (WorkflowNodeAttachment & { width?: number; height?: number })[];
      } | null>("workflow.pickImagePack", { mode }, { quiet: true });
      if (!res || res.attachments.length === 0) return;
      appendRefsAsImages(res.attachments);
      pushToast(
        {
          tone: "ok",
          title: L(`已向图片板添加 ${res.attachments.length} 张参考图`, `Added ${res.attachments.length} image(s) to board`),
        },
        2800,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4000);
    } finally {
      setUploading(false);
    }
  };

  const addNoteAt = useCallback(
    (pos?: { x: number; y: number }, text = "", color: BoardNoteColor = "amber") => {
      const at = pos ?? viewportCenter();
      const id = uid("bnote");
      updateBoard((cur) => {
        const z = cur.images.reduce((m, i) => Math.max(m, i.z), cur.notes.reduce((m, n) => Math.max(m, n.z), 1)) + 1;
        return {
          ...cur,
          notes: [
            ...cur.notes,
            {
              id,
              text,
              x: Math.round(at.x - 120),
              y: Math.round(at.y - 70),
              w: 250,
              h: 150,
              z,
              color,
            },
          ].slice(0, 120),
        };
      });
      setSelectedIds([id]);
    },
    [updateBoard, viewportCenter],
  );

  const addSectionAt = useCallback(
    (pos?: { x: number; y: number }) => {
      const at = pos ?? viewportCenter();
      const id = uid("bsec");
      const nextSec: BoardSectionItem = {
        id,
        title: L("灵感分组区（点击改名）", "Section Group (click to rename)"),
        x: Math.round(at.x - 300),
        y: Math.round(at.y - 200),
        w: 620,
        h: 420,
        color: "violet",
      };
      updateBoard((cur) => ({
        ...cur,
        sections: [...cur.sections, nextSec].slice(0, 40),
      }));
      setSelectedIds([id]);
    },
    [updateBoard, viewportCenter, L],
  );

  const deleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    const del = new Set(selectedIds);
    updateBoard((cur) => ({
      ...cur,
      images: cur.images.filter((i) => !del.has(i.id)),
      notes: cur.notes.filter((n) => !del.has(n.id)),
      sections: cur.sections.filter((s) => !del.has(s.id)),
    }));
    setSelectedIds([]);
  }, [selectedIds, updateBoard]);

  // Global keyboard shortcuts inside the PureRef board (Space to pan, Delete to remove, Ctrl+V to paste)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable;
      if (e.code === "Space" && !editing) {
        e.preventDefault();
        setSpaceDown(true);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !editing && selectedIds.length > 0) {
        e.preventDefault();
        deleteSelected();
      } else if (e.key === "Escape") {
        if (lightboxImgId) {
          setLightboxImgId(null);
        } else if (selectedIds.length > 0) {
          setSelectedIds([]);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    const onPaste = async (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable;
      if (editing) return;
      const dt = e.clipboardData;
      if (!dt) return;

      // 1. Check pasted image blobs (screenshots, copied web images)
      const imgFiles: File[] = [];
      for (const item of Array.from(dt.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imgFiles.push(f);
        }
      }
      if (imgFiles.length > 0) {
        e.preventDefault();
        setUploading(true);
        try {
          const uploaded: { refId: string; name: string; mime: string; width?: number; height?: number }[] = [];
          for (const f of imgFiles.slice(0, 12)) {
            const b64 = await readFileAsBase64(f);
            const ext = f.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
            const ref = await call<RefUploadRes>(
              "reference.addBytes",
              { data: b64, name: f.name || `paste_${Date.now()}.${ext}` },
              { quiet: true },
            );
            uploaded.push({ refId: ref.id, name: ref.name, mime: ref.mime, width: ref.width, height: ref.height });
          }
          appendRefsAsImages(uploaded);
          pushToast({ tone: "ok", title: L(`已粘贴 ${uploaded.length} 张图片到画板`, `Pasted ${uploaded.length} image(s)`) }, 2200);
        } catch (err) {
          pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 3500);
        } finally {
          setUploading(false);
        }
        return;
      }

      // 2. Check pasted URL or plain text
      const text = dt.getData("text/plain")?.trim();
      if (!text) return;
      e.preventDefault();
      if (/^https?:\/\/\S+$/i.test(text)) {
        setUploading(true);
        try {
          const res = await call<{ refId: string | null; name: string | null; mime: string | null; sourceUrl?: string }>(
            "workflow.ingestUrlImage",
            { url: text },
            { quiet: true },
          );
          if (res?.refId) {
            appendRefsAsImages([{ refId: res.refId, name: res.name || "web.png", mime: res.mime || "image/png", sourceUrl: res.sourceUrl || text }]);
            pushToast({ tone: "ok", title: L("已抓取网页参考图到图片板", "Added web image to board") }, 2200);
            return;
          }
        } catch {
          /* fall back to sticky note with URL */
        } finally {
          setUploading(false);
        }
      }
      addNoteAt(undefined, text, "sky");
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("paste", onPaste);
    };
  }, [selectedIds, deleteSelected, lightboxImgId, appendRefsAsImages, addNoteAt, L]);

  // Drag & drop local files from OS straight onto PureRef canvas
  const handleDropFiles = async (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverFile(false);
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name));
    if (files.length === 0) return;
    const dropPos = clientToBoard(e.clientX, e.clientY);
    setUploading(true);
    try {
      const uploaded: { refId: string; name: string; mime: string; width?: number; height?: number }[] = [];
      for (const f of files.slice(0, 30)) {
        const b64 = await readFileAsBase64(f);
        const ref = await call<RefUploadRes>(
          "reference.addBytes",
          { data: b64, name: f.name || "drop.png" },
          { quiet: true },
        );
        uploaded.push({ refId: ref.id, name: ref.name, mime: ref.mime, width: ref.width, height: ref.height });
      }
      appendRefsAsImages(uploaded, dropPos);
      pushToast({ tone: "ok", title: L(`已拖入 ${uploaded.length} 张参考图`, `Dropped ${uploaded.length} image(s)`) }, 2400);
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4000);
    } finally {
      setUploading(false);
    }
  };

  // Smooth wheel zoom centered on cursor
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    updateVp((cur) => {
      const nextZoom = clampBoardZoom(cur.zoom * factor);
      const ratio = nextZoom / cur.zoom;
      return {
        x: Math.round(mx - (mx - cur.x) * ratio),
        y: Math.round(my - (my - cur.y) * ratio),
        zoom: nextZoom,
      };
    });
  };

  // Canvas background mousedown: Middle-click / Space = pan; Left-click = marquee select
  const handleCanvasMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-board-item]")) return;
    if (e.button === 1 || spaceDown) {
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const initX = vp.x;
      const initY = vp.y;
      const onMove = (ev: MouseEvent) => {
        setVp((cur) => ({ ...cur, x: initX + (ev.clientX - startX), y: initY + (ev.clientY - startY) }));
      };
      const onUp = (ev: MouseEvent) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        updateVp((cur) => ({ ...cur, x: initX + (ev.clientX - startX), y: initY + (ev.clientY - startY) }));
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return;
    }
    if (e.button !== 0) return;
    const startPt = clientToBoard(e.clientX, e.clientY);
    if (!e.shiftKey) setSelectedIds([]);
    setMarquee({ start: startPt, end: startPt });
    const onMove = (ev: MouseEvent) => {
      const endPt = clientToBoard(ev.clientX, ev.clientY);
      setMarquee({ start: startPt, end: endPt });
    };
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      const endPt = clientToBoard(ev.clientX, ev.clientY);
      setMarquee(null);
      const rx = Math.min(startPt.x, endPt.x);
      const ry = Math.min(startPt.y, endPt.y);
      const rw = Math.abs(endPt.x - startPt.x);
      const rh = Math.abs(endPt.y - startPt.y);
      if (rw < 6 && rh < 6) return;
      const hit: string[] = [];
      const cur = latestRef.current.board;
      const overlaps = (b: { x: number; y: number; w: number; h: number }) =>
        rx <= b.x + b.w && rx + rw >= b.x && ry <= b.y + b.h && ry + rh >= b.y;
      for (const img of cur.images) if (overlaps(img)) hit.push(img.id);
      for (const n of cur.notes) if (overlaps(n)) hit.push(n.id);
      for (const s of cur.sections) if (overlaps(s)) hit.push(s.id);
      setSelectedIds(hit);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Unified drag handler for moving selected images/notes/sections smoothly
  const startItemDrag = (
    e: ReactMouseEvent,
    itemId: string,
    itemKind: "image" | "note" | "section",
  ) => {
    if (e.button !== 0 || spaceDown) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, textarea, input, [data-resize-handle]")) return;
    e.stopPropagation();

    const activeIds = selectedIds.includes(itemId)
      ? selectedIds
      : e.shiftKey
        ? [...selectedIds, itemId]
        : [itemId];
    setSelectedIds(activeIds);

    // Bring clicked image/note to front
    if (itemKind !== "section") {
      const nextZ = maxZ + 1;
      updateBoard((cur) => ({
        ...cur,
        images: itemKind === "image" ? cur.images.map((i) => (i.id === itemId ? { ...i, z: nextZ } : i)) : cur.images,
        notes: itemKind === "note" ? cur.notes.map((n) => (n.id === itemId ? { ...n, z: nextZ } : n)) : cur.notes,
      }));
    }

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const snap = latestRef.current.board;
    const moveSet = new Set(activeIds);
    const origPos = new Map<string, { x: number; y: number }>();
    for (const i of snap.images) if (moveSet.has(i.id)) origPos.set(i.id, { x: i.x, y: i.y });
    for (const n of snap.notes) if (moveSet.has(n.id)) origPos.set(n.id, { x: n.x, y: n.y });
    for (const s of snap.sections) if (moveSet.has(s.id)) origPos.set(s.id, { x: s.x, y: s.y });

    const zoom = latestRef.current.vp.zoom;
    const onMove = (ev: MouseEvent) => {
      const dx = Math.round((ev.clientX - startClientX) / zoom);
      const dy = Math.round((ev.clientY - startClientY) / zoom);
      if (dx === 0 && dy === 0) return;
      setBoard((cur) => ({
        ...cur,
        images: cur.images.map((i) => {
          const o = origPos.get(i.id);
          return o ? { ...i, x: o.x + dx, y: o.y + dy } : i;
        }),
        notes: cur.notes.map((n) => {
          const o = origPos.get(n.id);
          return o ? { ...n, x: o.x + dx, y: o.y + dy } : n;
        }),
        sections: cur.sections.map((s) => {
          const o = origPos.get(s.id);
          return o ? { ...s, x: o.x + dx, y: o.y + dy } : s;
        }),
      }));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setBoard((cur) => {
        scheduleSave(latestRef.current.title, cur, latestRef.current.vp);
        return cur;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Smooth corner resize handler (preserves aspect ratio on images unless Shift is held!)
  const startResize = (
    e: ReactMouseEvent,
    itemId: string,
    kind: "image" | "note" | "section",
    origW: number,
    origH: number,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const zoom = latestRef.current.vp.zoom;
    const aspect = origW > 0 ? origH / origW : 0.75;

    const onMove = (ev: MouseEvent) => {
      const dx = Math.round((ev.clientX - startX) / zoom);
      const dy = Math.round((ev.clientY - startY) / zoom);
      const minW = kind === "section" ? 220 : kind === "note" ? 160 : 96;
      const minH = kind === "section" ? 160 : kind === "note" ? 96 : 72;
      const nextW = Math.max(minW, Math.min(2400, origW + dx));
      const nextH =
        kind === "image" && !ev.shiftKey
          ? Math.max(minH, Math.min(2400, Math.round(nextW * aspect)))
          : Math.max(minH, Math.min(2400, origH + dy));
      setBoard((cur) => ({
        ...cur,
        images: kind === "image" ? cur.images.map((i) => (i.id === itemId ? { ...i, w: nextW, h: nextH } : i)) : cur.images,
        notes: kind === "note" ? cur.notes.map((n) => (n.id === itemId ? { ...n, w: nextW, h: nextH } : n)) : cur.notes,
        sections: kind === "section" ? cur.sections.map((s) => (s.id === itemId ? { ...s, w: nextW, h: nextH } : s)) : cur.sections,
      }));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setBoard((cur) => {
        scheduleSave(latestRef.current.title, cur, latestRef.current.vp);
        return cur;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Detect connected AI employees & groups from outer Mind-Map edges
  const connectedTargets = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const empIds: string[] = [];
    const grpIds: string[] = [];
    for (const e of graph.edges) {
      if (!e.enabled) continue;
      const otherId = e.fromNodeId === node.id ? e.toNodeId : e.toNodeId === node.id ? e.fromNodeId : null;
      if (!otherId) continue;
      const other = byId.get(otherId);
      if (!other || !other.refId) continue;
      if (other.kind === "employee" && !empIds.includes(other.refId)) empIds.push(other.refId);
      if (other.kind === "group" && !grpIds.includes(other.refId)) grpIds.push(other.refId);
    }
    return { empIds, grpIds };
  }, [graph, node.id]);

  const bgStyle = BG_STYLES[board.bg] ?? BG_STYLES.dark;
  const lightboxIdx = lightboxImgId ? board.images.findIndex((i) => i.id === lightboxImgId) : -1;
  const lightboxImg = lightboxIdx >= 0 ? board.images[lightboxIdx]! : null;

  const handleExitClick = () => {
    flushSave();
    onExit();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-sm">
      {/* Top PureRef Navigation & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={<ArrowLeft className="size-3.5" />}
            onClick={handleExitClick}
          >
            {L("返回主思维导图", "Back to Mind Map")}
          </Button>
          <span className="text-ink-3">/</span>
          <input
            type="text"
            value={title}
            onChange={(e) => updateTitle(e.target.value)}
            aria-label={L("图片板名称", "Board Name")}
            className="min-w-[140px] max-w-[240px] rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-bold text-ink hover:border-line focus:border-accent focus:bg-surface focus:outline-none"
          />
          <Pill tone="neutral" className="h-5 px-2 text-[11px]">
            {L(`${board.images.length} 张图 · ${board.notes.length} 便签`, `${board.images.length} imgs · ${board.notes.length} notes`)}
          </Pill>
          {uploading && (
            <span className="inline-flex items-center gap-1 text-xs text-accent-ink">
              <Spinner />
              {L("导入图片中…", "Importing…")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="ghost" icon={<ImageIcon className="size-3.5 text-emerald-600" />} onClick={() => void pickImages("files")}>
            {L("+ 图片", "+ Images")}
          </Button>
          <Button size="sm" variant="ghost" icon={<FolderOpen className="size-3.5 text-violet-600" />} onClick={() => void pickImages("folder")}>
            {L("+ 文件夹", "+ Folder")}
          </Button>
          <Button size="sm" variant="ghost" icon={<StickyNote className="size-3.5 text-amber-500" />} onClick={() => addNoteAt()}>
            {L("+ 思路便签", "+ Note")}
          </Button>
          <VoiceInputButton
            compact
            onText={(spoken) => {
              if (spoken.trim()) addNoteAt(undefined, spoken.trim(), "amber");
            }}
          />
          <Button size="sm" variant="ghost" icon={<Frame className="size-3.5 text-sky-500" />} onClick={() => addSectionAt()}>
            {L("+ 分区框", "+ Section")}
          </Button>

          <div className="mx-0.5 h-4 w-px bg-line" />

          <Button
            size="sm"
            variant="ghost"
            icon={<LayoutGrid className="size-3.5" />}
            title={L("像 PureRef 一样一键整齐排列所有图片与便签", "Auto-arrange all images and notes neatly")}
            onClick={() => {
              const arranged = arrangeBoardMasonry(latestRef.current.board);
              setBoard(arranged);
              scheduleSave(latestRef.current.title, arranged, latestRef.current.vp);
              window.setTimeout(() => fitAll(arranged), 20);
            }}
          >
            {L("自动排版", "Auto Pack")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Maximize2 className="size-3.5" />}
            title={L("缩放适配全部内容", "Fit all items")}
            onClick={() => fitAll()}
          >
            {L("适配", "Fit")}
          </Button>

          <div className="inline-flex items-center rounded-lg border border-line bg-surface px-1">
            <button
              type="button"
              onClick={() => updateVp((c) => ({ ...c, zoom: clampBoardZoom(c.zoom - 0.15) }))}
              className="p-1 text-ink-2 hover:text-ink"
              title={L("缩小", "Zoom out")}
            >
              <Minus className="size-3" />
            </button>
            <span className="min-w-[38px] text-center font-mono text-[11px] text-ink-2">{Math.round(vp.zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => updateVp((c) => ({ ...c, zoom: clampBoardZoom(c.zoom + 0.15) }))}
              className="p-1 text-ink-2 hover:text-ink"
              title={L("放大", "Zoom in")}
            >
              <Plus className="size-3" />
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              updateBoard((c) => ({
                ...c,
                bg: c.bg === "dark" ? "charcoal" : c.bg === "charcoal" ? "light" : "dark",
              }))
            }
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-line bg-surface px-2 text-xs text-ink-2 hover:text-ink"
            title={L("切换 PureRef 画布背景（深灰 / 炭黑 / 浅白）", "Switch board background (Dark / Charcoal / Light)")}
          >
            {board.bg === "light" ? <Sun className="size-3.5 text-amber-500" /> : <Moon className="size-3.5 text-violet-400" />}
            <span>{board.bg === "dark" ? L("深灰", "Dark") : board.bg === "charcoal" ? L("炭黑", "Pure") : L("浅白", "Light")}</span>
          </button>

          {onExportPack && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Package className="size-3.5 text-violet-600" />}
              title={L("导出此图片板为独立 .nmpack.zip 灵感包", "Export this board as standalone .nmpack.zip")}
              onClick={() => {
                flushSave();
                onExportPack([node.id]);
              }}
            >
              {L("打包分享", "Pack")}
            </Button>
          )}

          {selectedIds.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="size-3.5 text-danger-ink" />}
              onClick={deleteSelected}
            >
              {L(`删选中(${selectedIds.length})`, `Del (${selectedIds.length})`)}
            </Button>
          )}

          <Button
            size="sm"
            variant={aiOpen ? "primary" : "ghost"}
            icon={<Sparkles className="size-3.5" />}
            onClick={() => setAiOpen((v) => !v)}
          >
            {L("AI 讨论此板", "Discuss with AI")}
            {connectedTargets.empIds.length + connectedTargets.grpIds.length > 0 && (
              <span className="ml-1 rounded-full bg-white/20 px-1.5 text-[10px]">
                {connectedTargets.empIds.length + connectedTargets.grpIds.length}
              </span>
            )}
          </Button>
        </div>
      </div>

      {/* Main Split: Infinite PureRef Canvas + Optional Right AI Collaboration Drawer */}
      <div className="flex min-h-0 flex-1">
        <div
          ref={canvasRef}
          onWheel={handleWheel}
          onMouseDown={handleCanvasMouseDown}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest("[data-board-item]")) return;
            addNoteAt(clientToBoard(e.clientX, e.clientY));
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverFile(true);
          }}
          onDragLeave={() => setDragOverFile(false)}
          onDrop={(e) => void handleDropFiles(e)}
          style={{
            backgroundColor: bgStyle.canvas,
            backgroundImage: `radial-gradient(${bgStyle.dot} 1.25px, transparent 1.25px)`,
            backgroundSize: `${Math.max(12, Math.round(24 * vp.zoom))}px ${Math.max(12, Math.round(24 * vp.zoom))}px`,
            backgroundPosition: `${vp.x}px ${vp.y}px`,
          }}
          className={cx(
            "relative min-h-0 min-w-0 flex-1 overflow-hidden select-none",
            spaceDown ? "cursor-grab active:cursor-grabbing" : "cursor-default",
            dragOverFile && "ring-4 ring-inset ring-accent",
          )}
        >
          {/* Transformed World Layer */}
          <div
            style={{
              transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`,
              transformOrigin: "0 0",
            }}
            className="absolute inset-0"
          >
            {/* 1. Section Frames (Background Layer) */}
            {board.sections.map((sec) => {
              const pal = NOTE_PALETTE[sec.color] ?? NOTE_PALETTE.violet;
              const isSel = selectedIds.includes(sec.id);
              return (
                <div
                  key={sec.id}
                  data-board-item
                  style={{ left: sec.x, top: sec.y, width: sec.w, height: sec.h, zIndex: 0 }}
                  onMouseDown={(e) => startItemDrag(e, sec.id, "section")}
                  className={cx(
                    "absolute rounded-2xl border-2 border-dashed transition-shadow",
                    pal.secBg,
                    isSel && "ring-2 ring-accent",
                  )}
                >
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <input
                      type="text"
                      value={sec.title}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateBoard((c) => ({
                          ...c,
                          sections: c.sections.map((x) => (x.id === sec.id ? { ...x, title: val } : x)),
                        }));
                      }}
                      className={cx(
                        "min-w-0 flex-1 bg-transparent text-xs font-bold focus:outline-none",
                        bgStyle.isLight ? "text-slate-800" : "text-white/90",
                      )}
                    />
                    <div className="flex items-center gap-1">
                      {BOARD_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() =>
                            updateBoard((cur) => ({
                              ...cur,
                              sections: cur.sections.map((x) => (x.id === sec.id ? { ...x, color: c } : x)),
                            }))
                          }
                          className={cx("size-2.5 rounded-full", NOTE_PALETTE[c].dot, sec.color === c && "ring-2 ring-white")}
                        />
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          updateBoard((cur) => ({ ...cur, sections: cur.sections.filter((x) => x.id !== sec.id) }))
                        }
                        className="ml-1 rounded p-0.5 text-white/60 hover:bg-black/25 hover:text-white"
                      >
                        <X className="size-3" />
                      </button>
                    </div>
                  </div>
                  <div
                    data-resize-handle
                    onMouseDown={(e) => startResize(e, sec.id, "section", sec.w, sec.h)}
                    className="absolute right-1 bottom-1 size-4 cursor-nwse-resize rounded-sm bg-white/25 hover:bg-accent"
                  />
                </div>
              );
            })}

            {/* 2. PureRef Images Layer */}
            {board.images.map((img) => {
              const isSel = selectedIds.includes(img.id);
              const showCap = editingCaptionId === img.id || Boolean(img.caption?.trim());
              return (
                <div
                  key={img.id}
                  data-board-item
                  style={{ left: img.x, top: img.y, width: img.w, zIndex: img.z }}
                  onMouseDown={(e) => startItemDrag(e, img.id, "image")}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setLightboxImgId(img.id);
                  }}
                  className={cx(
                    "group absolute rounded-lg shadow-lg transition-shadow",
                    isSel ? "ring-2 ring-accent shadow-2xl" : "ring-1 ring-white/15 hover:ring-white/40",
                  )}
                >
                  <div className="relative overflow-hidden rounded-lg bg-black/30" style={{ width: img.w, height: img.h }}>
                    <img
                      src={`muse-media://ref/${img.refId}`}
                      alt={img.name}
                      draggable={false}
                      className="size-full object-cover"
                    />
                    {/* Hover Quick Bar */}
                    <div className="pointer-events-none absolute inset-x-1.5 top-1.5 flex items-center justify-between gap-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
                      <span className="max-w-[65%] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white backdrop-blur-xs">
                        {img.name}
                      </span>
                      <div className="flex items-center gap-0.5 rounded bg-black/70 p-0.5 text-white backdrop-blur-xs">
                        <button
                          type="button"
                          title={L("放大查看原图", "View full image")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLightboxImgId(img.id);
                          }}
                          className="rounded p-1 hover:bg-white/20"
                        >
                          <ZoomIn className="size-3" />
                        </button>
                        <button
                          type="button"
                          title={L("写单图备注", "Edit image note")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingCaptionId((cur) => (cur === img.id ? null : img.id));
                          }}
                          className="rounded p-1 hover:bg-white/20"
                        >
                          <StickyNote className="size-3" />
                        </button>
                        <button
                          type="button"
                          title={L("置顶", "Bring to front")}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateBoard((c) => ({
                              ...c,
                              images: c.images.map((x) => (x.id === img.id ? { ...x, z: maxZ + 1 } : x)),
                            }));
                          }}
                          className="rounded p-1 hover:bg-white/20"
                        >
                          <ArrowUpToLine className="size-3" />
                        </button>
                        <button
                          type="button"
                          title={L("移除此图", "Remove image")}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateBoard((c) => ({ ...c, images: c.images.filter((x) => x.id !== img.id) }));
                            setSelectedIds((prev) => prev.filter((id) => id !== img.id));
                          }}
                          className="rounded p-1 text-rose-300 hover:bg-rose-500/40"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    </div>

                    {/* PureRef Bottom-Right Resize Corner */}
                    <div
                      data-resize-handle
                      title={L("拖动缩放图片（按住 Shift 自由比例）", "Drag to resize (hold Shift for free ratio)")}
                      onMouseDown={(e) => startResize(e, img.id, "image", img.w, img.h)}
                      className="absolute right-0 bottom-0 size-4 cursor-nwse-resize rounded-tl-md bg-accent/80 opacity-0 transition-opacity group-hover:opacity-100"
                    />
                  </div>

                  {/* Optional Image Caption / Comment Strip */}
                  {showCap && (
                    <div className="mt-1 rounded-md bg-black/75 px-2 py-1 backdrop-blur-xs">
                      <input
                        type="text"
                        value={img.caption ?? ""}
                        autoFocus={editingCaptionId === img.id}
                        placeholder={L("写下这张图的参考要点…", "Note what to learn from this image…")}
                        onBlur={() => setEditingCaptionId((c) => (c === img.id ? null : c))}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateBoard((cur) => ({
                            ...cur,
                            images: cur.images.map((x) => (x.id === img.id ? { ...x, caption: val } : x)),
                          }));
                        }}
                        className="w-full bg-transparent text-[11px] text-white placeholder:text-white/45 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              );
            })}

            {/* 3. Sticky Notes Layer */}
            {board.notes.map((note) => {
              const pal = NOTE_PALETTE[note.color] ?? NOTE_PALETTE.amber;
              const isSel = selectedIds.includes(note.id);
              return (
                <div
                  key={note.id}
                  data-board-item
                  style={{ left: note.x, top: note.y, width: note.w, height: note.h, zIndex: note.z }}
                  onMouseDown={(e) => startItemDrag(e, note.id, "note")}
                  className={cx(
                    "absolute flex flex-col overflow-hidden rounded-xl border-2 shadow-lg",
                    pal.bg,
                    pal.border,
                    isSel && "ring-2 ring-accent shadow-2xl",
                  )}
                >
                  <div className="flex cursor-move items-center justify-between gap-1 border-b border-black/10 px-2.5 py-1">
                    <div className="flex items-center gap-1">
                      {BOARD_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() =>
                            updateBoard((cur) => ({
                              ...cur,
                              notes: cur.notes.map((x) => (x.id === note.id ? { ...x, color: c } : x)),
                            }))
                          }
                          className={cx("size-2.5 rounded-full", NOTE_PALETTE[c].dot, note.color === c && "ring-1 ring-black/60")}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        updateBoard((cur) => ({ ...cur, notes: cur.notes.filter((x) => x.id !== note.id) }));
                        setSelectedIds((prev) => prev.filter((id) => id !== note.id));
                      }}
                      className="rounded p-0.5 text-black/45 hover:bg-black/10 hover:text-black dark:text-white/55 dark:hover:text-white"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                  <textarea
                    value={note.text}
                    onChange={(e) => {
                      const val = e.target.value;
                      updateBoard((cur) => ({
                        ...cur,
                        notes: cur.notes.map((x) => (x.id === note.id ? { ...x, text: val } : x)),
                      }));
                    }}
                    placeholder={L("在这里写下画面思路、脚本钩子或给 AI 的要求…", "Write visual ideas, hooks, or AI direction here…")}
                    className={cx(
                      "min-h-0 flex-1 resize-none bg-transparent p-2.5 text-xs leading-relaxed focus:outline-none",
                      pal.text,
                    )}
                  />
                  <div
                    data-resize-handle
                    onMouseDown={(e) => startResize(e, note.id, "note", note.w, note.h)}
                    className="absolute right-0.5 bottom-0.5 size-3.5 cursor-nwse-resize rounded-tl bg-black/20 hover:bg-accent"
                  />
                </div>
              );
            })}

            {/* Marquee Box Selection */}
            {marquee && (
              <div
                style={{
                  left: Math.min(marquee.start.x, marquee.end.x),
                  top: Math.min(marquee.start.y, marquee.end.y),
                  width: Math.abs(marquee.end.x - marquee.start.x),
                  height: Math.abs(marquee.end.y - marquee.start.y),
                  zIndex: 99999,
                }}
                className="pointer-events-none absolute rounded border border-sky-400 bg-sky-400/15"
              />
            )}
          </div>

          {/* Empty PureRef Onboarding Overlay */}
          {board.images.length === 0 && board.notes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <div className="pointer-events-auto max-w-md rounded-2xl border border-white/15 bg-black/45 p-6 text-center text-white backdrop-blur-md">
                <ImageIcon className="mx-auto mb-2.5 size-9 text-emerald-400" />
                <div className="text-base font-bold">{L("PureRef 灵感图片板已就绪", "PureRef Moodboard Ready")}</div>
                <p className="mt-1.5 text-xs leading-relaxed text-white/75">
                  {L(
                    "直接拖入多张本地图片 / Ctrl+V 粘贴截图或网页参考图 / 双击空白处贴思路便签。随时点右上角「AI 讨论此板」让员工和群组一起看，点左上角即可返回主思维导图。",
                    "Drop local images, press Ctrl+V to paste screenshots/web images, or double-click anywhere to drop a sticky note. Click Discuss with AI anytime or return to the main Mind Map.",
                  )}
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="primary" icon={<ImageIcon className="size-3.5" />} onClick={() => void pickImages("files")}>
                    {L("选择多张图片", "Pick Images")}
                  </Button>
                  <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickImages("folder")}>
                    {L("导入图片文件夹", "Import Folder")}
                  </Button>
                  <Button size="sm" icon={<StickyNote className="size-3.5" />} onClick={() => addNoteAt()}>
                    {L("贴一张思路便签", "Add Idea Note")}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Bottom PureRef Hint Bar */}
          <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-full bg-black/55 px-3 py-1 text-[11px] text-white/80 backdrop-blur-xs">
            <span>
              {L(
                "拖入图片 · Ctrl+V 粘贴截图 · 双击空白贴便签 · 滚轮缩放 · 空格/中键拖画布 · 框选发给 AI 讨论",
                "Drop images · Ctrl+V paste · Double-click for note · Scroll zoom · Space/Middle-drag pan · Marquee to discuss with AI",
              )}
            </span>
          </div>
        </div>

        {/* Right Collapsible In-Board AI Collaboration Drawer */}
        {aiOpen && (
          <BoardAiDrawer
            boardTitle={title}
            board={board}
            selectedIds={selectedIds}
            connectedEmpIds={connectedTargets.empIds}
            connectedGrpIds={connectedTargets.grpIds}
            employees={employees}
            groups={groups}
            onPinReplyAsNote={(text) => {
              addNoteAt(undefined, text.slice(0, 3500), "violet");
              pushToast({ tone: "ok", title: L("已将 AI 回复贴为新便签放到图片板", "Pinned AI reply as a sticky note on the board") }, 2400);
            }}
            onOpenExternalGroupSession={onOpenExternalGroupSession}
            onClose={() => setAiOpen(false)}
            L={L}
          />
        )}
      </div>

      {/* Fullscreen High-Res Image Lightbox */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImgId(null)}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/88 p-6 backdrop-blur-sm"
        >
          <button
            type="button"
            onClick={() => setLightboxImgId(null)}
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X className="size-5" />
          </button>
          {board.images.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const prev = (lightboxIdx - 1 + board.images.length) % board.images.length;
                  setLightboxImgId(board.images[prev]!.id);
                }}
                className="absolute left-4 rounded-full bg-white/15 p-2.5 text-white hover:bg-white/25"
              >
                <ChevronLeft className="size-6" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const next = (lightboxIdx + 1) % board.images.length;
                  setLightboxImgId(board.images[next]!.id);
                }}
                className="absolute right-4 rounded-full bg-white/15 p-2.5 text-white hover:bg-white/25"
              >
                <ChevronRight className="size-6" />
              </button>
            </>
          )}
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-full max-w-[90vw] flex-col items-center gap-2"
          >
            <img
              src={`muse-media://ref/${lightboxImg.refId}`}
              alt={lightboxImg.name}
              className="max-h-[82vh] max-w-[88vw] rounded-lg object-contain shadow-2xl"
            />
            <div className="flex items-center gap-3 text-xs text-white/85">
              <span className="font-semibold">{lightboxImg.name}</span>
              <span>
                {lightboxIdx + 1} / {board.images.length}
              </span>
              {lightboxImg.caption && <span className="text-amber-300">{lightboxImg.caption}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// =================================================================================================
// In-Board AI Collaboration Drawer (Direct Employee Chat OR Group Shared Discussion Right Inside Board)
// =================================================================================================

function BoardAiDrawer({
  boardTitle,
  board,
  selectedIds,
  connectedEmpIds,
  connectedGrpIds,
  employees,
  groups,
  onPinReplyAsNote,
  onOpenExternalGroupSession,
  onClose,
  L,
}: {
  boardTitle: string;
  board: WorkflowBoardData;
  selectedIds: string[];
  connectedEmpIds: string[];
  connectedGrpIds: string[];
  employees: EmployeeView[];
  groups: Group[];
  onPinReplyAsNote: (text: string) => void;
  onOpenExternalGroupSession?: (sessionId: string, groupId: string) => void;
  onClose: () => void;
  L: (zh: string, en: string) => string;
}) {
  const [targetKind, setTargetKind] = useState<"group" | "employee">(
    connectedGrpIds.length > 0 || (connectedEmpIds.length === 0 && groups.length > 0) ? "group" : "employee",
  );
  const [groupId, setGroupId] = useState(connectedGrpIds[0] ?? groups[0]?.id ?? "");
  const [employeeId, setEmployeeId] = useState(
    connectedEmpIds[0] ?? employees.find((e) => !!e.accountId)?.id ?? employees[0]?.id ?? "",
  );
  const [scope, setScope] = useState<"all" | "selected">(selectedIds.length > 0 ? "selected" : "all");
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);

  // Active in-board live thread state (either a Muse employee Task OR a GroupSession)
  const [activeTaskCode, setActiveTaskCode] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const taskDetail = useTaskDetail(targetKind === "employee" ? activeTaskCode : null);
  const groupDetail = useGroupSessionDetail(targetKind === "group" ? activeSessionId : null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selectedIds.length === 0 && scope === "selected") setScope("all");
  }, [selectedIds.length, scope]);

  const summary = useMemo(
    () => boardToMuseSummary(boardTitle, board, scope === "selected" && selectedIds.length > 0 ? selectedIds : undefined),
    [boardTitle, board, scope, selectedIds],
  );

  const [pickedRefs, setPickedRefs] = useState<string[]>(() => summary.attachments.slice(0, CHAT_ATTACH_MAX).map((a) => a.refId));
  useEffect(() => {
    setPickedRefs(summary.attachments.slice(0, CHAT_ATTACH_MAX).map((a) => a.refId));
  }, [summary.attachments]);

  const renderedTurns = useMemo(() => {
    if (targetKind === "employee") {
      const empName = employees.find((x) => x.id === employeeId)?.name ?? "AI";
      const out: { id: string; isUser: boolean; sender: string; text: string; pending?: boolean; error?: string | null }[] = [];
      for (const turn of taskDetail.detail?.turns ?? []) {
        if (turn.message.trim()) {
          out.push({ id: `u-${turn.no}`, isUser: true, sender: L("我", "Me"), text: turn.message });
        }
        if (turn.answer?.text?.trim()) {
          out.push({ id: `a-${turn.no}`, isUser: false, sender: empName, text: turn.answer.text });
        } else if (turn.state === "queued" || turn.state === "running") {
          out.push({ id: `p-${turn.no}`, isUser: false, sender: empName, text: "", pending: true });
        } else if (turn.error) {
          out.push({ id: `e-${turn.no}`, isUser: false, sender: empName, text: "", error: turn.error });
        }
      }
      return out;
    }
    return (groupDetail.detail?.messages ?? [])
      .filter((m) => m.senderType !== "system" && m.content.trim())
      .map((m) => ({
        id: m.id,
        isUser: m.senderType === "user",
        sender: m.senderType === "user" ? L("我", "Me") : m.senderName,
        text: m.content,
        pending: false,
        error: null as string | null,
      }));
  }, [targetKind, taskDetail.detail, groupDetail.detail, employees, employeeId, L]);

  useEffect(() => {
    feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight });
  }, [renderedTurns.length]);

  const toggleRef = (refId: string) => {
    setPickedRefs((prev) => {
      if (prev.includes(refId)) return prev.filter((x) => x !== refId);
      if (prev.length >= CHAT_ATTACH_MAX) {
        pushToast({ tone: "attention", title: L(`单次最多携带 ${CHAT_ATTACH_MAX} 张原图`, `Up to ${CHAT_ATTACH_MAX} images per send`) }, 2400);
        return prev;
      }
      return [...prev, refId];
    });
  };

  const sendToAi = async (includeBoardSnapshot: boolean) => {
    if (sending) return;
    const userMsg = prompt.trim();
    const body = includeBoardSnapshot
      ? [
          userMsg || L("请一起看看这块图片灵感板里的参考图和思路便签，给我分析亮点、统一风格建议和下一步创作方案：", "Review these reference images and notes on my moodboard and propose our creative direction:"),
          summary.text,
        ]
          .filter(Boolean)
          .join("\n\n")
      : userMsg;
    if (!body) return;
    const refs = includeBoardSnapshot ? pickedRefs : [];

    setSending(true);
    try {
      if (targetKind === "employee") {
        if (!employeeId) throw new Error(L("请先选择一位 AI 员工", "Select an AI employee first"));
        if (activeTaskCode) {
          await call("task.reply", { code: activeTaskCode, message: body, referenceIds: refs }, { quiet: true });
        } else {
          const created = await call<Task>(
            "task.assign",
            {
              employee: employeeId,
              title: `${L("图片板讨论", "Moodboard")}: ${boardTitle}`,
              prompt: body,
              referenceIds: refs,
              clientRequestId: `brd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            },
            { quiet: true },
          );
          setActiveTaskCode(created.code);
        }
      } else {
        if (!groupId) throw new Error(L("请先选择一个 AI 群组", "Select an AI group first"));
        if (activeSessionId) {
          await call(
            "group.sessionPost",
            { id: activeSessionId, content: body, action: "all", referenceIds: refs },
            { quiet: true },
          );
        } else {
          const created = await call<{ session: GroupSession; messages: GroupMessage[] }>(
            "group.sessionCreate",
            {
              title: `${L("图片板共创", "Moodboard")}: ${boardTitle}`,
              scope: "group",
              mode: "chat",
              groupIds: [groupId],
              primaryGroupId: groupId,
              goal: body,
              maxRounds: 4,
              startNow: true,
              referenceIds: refs,
            },
            { quiet: true },
          );
          setActiveSessionId(created.session.id);
        }
      }
      setPrompt("");
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4500);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex w-[370px] shrink-0 flex-col border-l border-line bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
          <Sparkles className="size-4 text-violet-500" />
          <span>{L("板内 AI 沟通（大家一起看图）", "In-Board AI Discussion")}</span>
        </div>
        <button type="button" onClick={onClose} className="rounded p-1 text-ink-2 hover:bg-ink/8 hover:text-ink">
          <X className="size-4" />
        </button>
      </div>

      {/* Target & Scope Picker */}
      <div className="space-y-2 border-b border-line bg-ink/3 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <Segmented<"group" | "employee">
            label={L("沟通对象", "Target")}
            size="sm"
            value={targetKind}
            onChange={(v) => {
              setTargetKind(v);
              setActiveTaskCode(null);
              setActiveSessionId(null);
            }}
            options={[
              { value: "group", label: L("AI 群组一起看", "AI Group"), icon: <MessagesSquare className="size-3" />, disabled: groups.length === 0 },
              { value: "employee", label: L("单个员工", "Employee"), icon: <MessageSquare className="size-3" />, disabled: employees.length === 0 },
            ]}
          />
          {selectedIds.length > 0 && (
            <Segmented<"all" | "selected">
              label={L("范围", "Scope")}
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                { value: "selected", label: L(`选中(${selectedIds.length})`, `Sel(${selectedIds.length})`) },
                { value: "all", label: L("全板", "All") },
              ]}
            />
          )}
        </div>

        {targetKind === "group" ? (
          <Select value={groupId} onChange={(e) => { setGroupId(e.target.value); setActiveSessionId(null); }}>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {connectedGrpIds.includes(g.id) ? "★ " : ""}
                {g.name} ({g.memberIds.length})
              </option>
            ))}
          </Select>
        ) : (
          <Select value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setActiveTaskCode(null); }}>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {connectedEmpIds.includes(e.id) ? "★ " : ""}
                {e.name} (@{e.handle})
              </option>
            ))}
          </Select>
        )}

        {/* Clickable thumbnail strip of board images to include */}
        {summary.attachments.length > 0 && (
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-ink-2">
              <span>{L(`勾选随本次发出的参考图 (${pickedRefs.length}/${Math.min(summary.attachments.length, CHAT_ATTACH_MAX)})`, `Attach images (${pickedRefs.length}/${Math.min(summary.attachments.length, CHAT_ATTACH_MAX)})`)}</span>
              {activeSessionId && groupId && onOpenExternalGroupSession && (
                <button
                  type="button"
                  onClick={() => onOpenExternalGroupSession(activeSessionId, groupId)}
                  className="text-accent-ink hover:underline"
                >
                  {L("回主界面全屏聊", "Open Full Chat")}
                </button>
              )}
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {summary.attachments.map((att) => {
                const checked = pickedRefs.includes(att.refId);
                return (
                  <button
                    key={att.refId}
                    type="button"
                    onClick={() => toggleRef(att.refId)}
                    className={cx(
                      "relative size-11 shrink-0 overflow-hidden rounded-md border-2 transition-all",
                      checked ? "border-accent opacity-100" : "border-transparent opacity-45 hover:opacity-80",
                    )}
                    title={att.name}
                  >
                    <img src={`muse-media://ref/${att.refId}`} alt={att.name} className="size-full object-cover" />
                    {checked && (
                      <span className="absolute top-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-full bg-accent text-white">
                        <Check className="size-2.5" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <Button
          size="sm"
          variant="primary"
          className="w-full"
          icon={<Send className="size-3.5" />}
          loading={sending}
          disabled={(targetKind === "group" && !groupId) || (targetKind === "employee" && !employeeId)}
          onClick={() => void sendToAi(true)}
        >
          {L(
            `把${scope === "selected" ? "选中" : "整板"} (${pickedRefs.length} 图 + ${summary.noteCount} 便签) 发给 AI 看`,
            `Send ${scope === "selected" ? "Selection" : "Board"} (${pickedRefs.length} imgs + ${summary.noteCount} notes)`,
          )}
        </Button>
      </div>

      {/* Live AI Discussion Feed */}
      <div ref={feedRef} className="scroll-area min-h-0 flex-1 space-y-2.5 p-3">
        {renderedTurns.length === 0 ? (
          <p className="mt-8 text-center text-xs leading-relaxed text-ink-2">
            {L(
              "点上方按钮把图片板和你的思路发给员工或群组，大家就会在这里一起看图讨论；你也可以把 AI 的好点子一键贴回图片板变成便签。",
              "Click above to share this board and your notes with an AI employee or group. Pin any reply straight back onto the canvas as a sticky note.",
            )}
          </p>
        ) : (
          renderedTurns.map((turn) => (
            <div
              key={turn.id}
              className={cx(
                "rounded-xl border p-2.5 text-xs",
                turn.isUser ? "ml-6 border-accent/30 bg-accent-soft/35" : "mr-2 border-line bg-surface",
              )}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-semibold text-ink">{turn.sender}</span>
                {!turn.isUser && turn.text && <SpeakReplyButton id={`brd-turn-${turn.id}`} text={turn.text} compact />}
              </div>
              {turn.pending ? (
                <span className="inline-flex items-center gap-1.5 text-ink-2">
                  <Spinner />
                  {L("AI 正在看图并整理思路…", "AI is reviewing your board…")}
                </span>
              ) : turn.error ? (
                <span className="text-danger-ink">{turn.error}</span>
              ) : (
                <div className="whitespace-pre-wrap leading-relaxed text-ink">{turn.text}</div>
              )}
              {!turn.isUser && turn.text && (
                <div className="mt-2 flex justify-end border-t border-line/50 pt-1.5">
                  <button
                    type="button"
                    onClick={() => onPinReplyAsNote(turn.text)}
                    className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-700 hover:bg-violet-500/20 dark:text-violet-300"
                  >
                    <StickyNote className="size-3" />
                    <span>{L("贴成新便签放到画板", "Pin as Board Note")}</span>
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Bottom Follow-up Composer */}
      <div className="border-t border-line bg-surface/80 p-2.5">
        <div className="flex items-end gap-1.5">
          <VoiceInputButton
            compact
            targetRef={inputRef}
            disabled={sending}
            onText={(spoken) => setPrompt((cur) => mergeDictatedText(cur, spoken))}
          />
          <textarea
            ref={inputRef}
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendToAi(!activeTaskCode && !activeSessionId);
              }
            }}
            placeholder={L("继续追问或补充思路（Enter 发送）…", "Follow up or add direction (Enter to send)…")}
            className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
          />
          <Button
            size="sm"
            variant="primary"
            icon={<Send className="size-3.5" />}
            loading={sending}
            disabled={!prompt.trim()}
            onClick={() => void sendToAi(!activeTaskCode && !activeSessionId)}
          >
            {L("发送", "Send")}
          </Button>
        </div>
      </div>
    </div>
  );
}
