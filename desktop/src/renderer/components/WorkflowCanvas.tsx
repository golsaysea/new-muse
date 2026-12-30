import {
  BookOpen,
  Boxes,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Cpu,
  Crosshair,
  Crown,
  ExternalLink,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FileUp,
  Film,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  Library,
  Lightbulb,
  LogIn,
  LogOut,
  Map as MapIcon,
  Maximize2,
  MessageSquare,
  MessagesSquare,
  Mic,
  Minus,
  MonitorPlay,
  Network,
  Package,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  StickyNote,
  Table2,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  Wand2,
  Webhook,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Group, GroupSession } from "@shared/employee/groups";
import { classifyMuseAccountsForBind } from "@shared/employee/accounts";
import type { EmployeeView } from "@shared/employee/types";
import { EXTERNAL_PLATFORM_META, type ExternalAccount } from "@shared/externalAccounts";
import type { ClientOrder } from "@shared/portal/types";
import type { Account } from "@shared/types";
import { formatNumber } from "@shared/format";
import { getLocale, t } from "@shared/i18n";
import {
  canConnectPorts,
  clampZoom,
  computeIdeaDepthMap,
  computeMinimapLayout,
  DEFAULT_NODE_SIZE,
  DEFAULT_TOOL_WEB_URL,
  defaultBoardData,
  defaultDocData,
  defaultTableData,
  groupTrayRect,
  hiddenByCollapse,
  isBrowserComponentNode,
  isInsideGroupDockZone,
  minimapPointToScroll,
  normalizeSelectionRect,
  parseClipboardContent,
  portAnchor,
  rectIntersects,
  sanitizeUrlForAiContext,
  snapCoord,
  workflowEdgePath,
  type BrowserSessionSnapshot,
  type WorkflowAssetKind,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowIdeaColor,
  type WorkflowIdeaStage,
  type WorkflowInputSource,
  type WorkflowNode,
  type WorkflowNodeAttachment,
  type WorkflowNodeKind,
  type WorkflowOutputTarget,
  type WorkflowPoint,
  type WorkflowPortSide,
  type WorkflowPreset,
  type WorkflowStepState,
  type WorkflowToolProvider,
} from "@shared/workflow";
import { EmployeeAvatar } from "./EmployeeBits";
import { Button, IconButton } from "./ui";
import { cx } from "../lib/ui";

type ToneKey = "crimson" | "pine" | "amber" | "sky" | "violet" | "teal";

const GROUP_TONES: Record<ToneKey, { border: string; headerBg: string; badge: string; accent: string }> = {
  crimson: { border: "border-[#b4232c]/50", headerBg: "bg-[#b4232c]/12", badge: "bg-[#b4232c]/15 text-[#9f1d25]", accent: "#b4232c" },
  pine: { border: "border-[#1b6b4b]/50", headerBg: "bg-[#1b6b4b]/12", badge: "bg-[#1b6b4b]/15 text-[#14553b]", accent: "#1b6b4b" },
  amber: { border: "border-[#b45309]/50", headerBg: "bg-[#b45309]/12", badge: "bg-[#b45309]/15 text-[#92400e]", accent: "#b45309" },
  sky: { border: "border-[#0284c7]/50", headerBg: "bg-[#0284c7]/12", badge: "bg-[#0284c7]/15 text-[#0369a1]", accent: "#0284c7" },
  violet: { border: "border-[#7c3aed]/50", headerBg: "bg-[#7c3aed]/12", badge: "bg-[#7c3aed]/15 text-[#6d28d9]", accent: "#7c3aed" },
  teal: { border: "border-[#0f766e]/50", headerBg: "bg-[#0f766e]/12", badge: "bg-[#0f766e]/15 text-[#115e59]", accent: "#0f766e" },
};

const INPUT_SOURCE_LABEL: Record<WorkflowInputSource, string> = {
  manual: "Nhập tay",
  portal: "Cổng web 24/7",
  webhook: "Webhook / API",
  schedule: "Lịch định kỳ",
  local_watch: "Thư mục theo dõi",
};

const OUTPUT_TARGET_LABEL: Record<WorkflowOutputTarget, string> = {
  review_gate: "Cổng duyệt thủ công",
  upstream: "Trả về đầu nguồn",
  local_dir: "Lưu thư mục máy",
  portal: "Gửi về cổng khách",
  webhook: "Webhook đầu ra",
};

const ASSET_KIND_LABEL: Record<WorkflowAssetKind, string> = {
  skill: "Kho Skill",
  doc: "Tài liệu nhóm",
  prompt_template: "Thẻ mẫu lệnh",
  local_dir: "Thư mục tham khảo",
};

const TRIGGER_BADGE: Record<WorkflowEdge["triggerMode"], string> = {
  approval: "Duyệt tay",
  manual: "Thủ công",
  auto: "Tự động",
};

const TOOL_PROVIDER_LABEL: Record<WorkflowToolProvider, string> = {
  openai_compat: "ChatGPT / OpenAI API",
  chatgpt_web: "ChatGPT (Trình duyệt đăng nhập)",
  arena_ai: "Arena AI (Đa mô hình)",
  google_flow: "Google Flow Video",
  colab_bridge: "Google Colab GPU",
  ffmpeg_compose: "Ghép video FFmpeg",
  web_browser: "Thành phần trình duyệt web",
  hedra: "Hedra (Hoạt hình nhân vật)",
  canva: "Canva (Thiết kế & Video)",
  facebook_studio: "Facebook / Meta Đăng bài",
  youtube_studio: "YouTube Studio",
};

const IDEA_COLOR_STYLE: Record<WorkflowIdeaColor, { border: string; bg: string; iconBg: string; badge: string }> = {
  amber: { border: "border-amber-500/60", bg: "bg-amber-50/90 dark:bg-amber-950/35", iconBg: "bg-amber-500/20 text-amber-700 dark:text-amber-300", badge: "bg-amber-500/15 text-amber-800 dark:text-amber-200" },
  sky: { border: "border-sky-500/60", bg: "bg-sky-50/90 dark:bg-sky-950/35", iconBg: "bg-sky-500/20 text-sky-700 dark:text-sky-300", badge: "bg-sky-500/15 text-sky-800 dark:text-sky-200" },
  violet: { border: "border-violet-500/60", bg: "bg-violet-50/90 dark:bg-violet-950/35", iconBg: "bg-violet-500/20 text-violet-700 dark:text-violet-300", badge: "bg-violet-500/15 text-violet-800 dark:text-violet-200" },
  emerald: { border: "border-emerald-500/60", bg: "bg-emerald-50/90 dark:bg-emerald-950/35", iconBg: "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300", badge: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200" },
  rose: { border: "border-rose-500/60", bg: "bg-rose-50/90 dark:bg-rose-950/35", iconBg: "bg-rose-500/20 text-rose-700 dark:text-rose-300", badge: "bg-rose-500/15 text-rose-800 dark:text-rose-200" },
  slate: { border: "border-slate-400/60", bg: "bg-surface/95", iconBg: "bg-ink/10 text-ink-2", badge: "bg-ink/10 text-ink-2" },
};

const IDEA_STAGE_LABEL: Record<WorkflowIdeaStage, string> = {
  spark: "Cảm hứng",
  hook: "Móc nối",
  script: "Kịch bản",
  review: "Chờ kiểm",
  ready: "Chốt sản xuất",
};

type ContextMenuState =
  | { kind: "canvas"; clientX: number; clientY: number; canvasX: number; canvasY: number }
  | { kind: "node"; clientX: number; clientY: number; nodeId: string }
  | { kind: "edge"; clientX: number; clientY: number; edgeId: string };

export interface WorkflowCanvasProps {
  graph: WorkflowGraph;
  groups: Group[];
  employees: EmployeeView[];
  sessions: GroupSession[];
  portalOrders?: readonly ClientOrder[];
  selectedNodeIds: string[];
  selectedEdgeId: string | null;
  onSelectNodes: (ids: string[]) => void;
  onSelectEdge: (edgeId: string | null) => void;
  onInspectNode: (nodeId: string) => void;
  onInspectEdge: (edgeId: string) => void;
  onTogglePaused: (paused: boolean) => void;
  onMoveNodes: (moves: { id: string; x: number; y: number; parentNodeId?: string | null }[]) => void;
  onDeleteNodes: (ids: string[]) => void;
  onToggleGroupExpand?: (groupNode: WorkflowNode, expand: boolean) => void;
  onRecallGroupMembers?: (groupNode: WorkflowNode) => void;
  onDropEmployeeIntoGroup?: (empNode: WorkflowNode, groupNode: WorkflowNode) => void;
  onUndockEmployeeFromGroup?: (empNode: WorkflowNode, pos: WorkflowPoint) => void;
  onCreateNode: (spec: {
    kind: WorkflowNodeKind;
    title?: string;
    refId?: string | null;
    x: number;
    y: number;
    config?: Record<string, unknown>;
  }) => void;
  onCreateEmployeeAt: (pos: WorkflowPoint) => void;
  onCreateGroupAt: (pos: WorkflowPoint) => void;
  onGroupSelectedEmployees: (nodeIds: string[]) => void;
  onCreateEdge: (spec: { fromNodeId: string; fromPort: WorkflowPortSide; toNodeId: string; toPort: WorkflowPortSide }) => void;
  onDeleteEdge: (edgeId: string) => void;
  onOpenGroupChat: (groupId: string, mode: "chat" | "task" | "study") => void;
  onOpenGroupKnowledge: (groupId: string) => void;
  onQuickAddGroupMembers: (group: Group) => void;
  onSetGroupLeader: (group: Group, employeeId: string) => void;
  onOpenEmployeeChat: (employeeId: string) => void;
  onOpenEmployeeProfile: (employeeId: string) => void;
  onOpenLibrary?: () => void;
  onControlAccount?: (accountId: string) => void;
  onReloginAccount?: (accountId: string) => void;
  accounts?: readonly Account[];
  externalAccounts?: readonly ExternalAccount[];
  onLoginNewAccountForEmployee?: (emp: EmployeeView) => void;
  onBindAccountToEmployee?: (emp: EmployeeView, acc: Account) => void;
  onMountBrowserForEmployee?: (empNode: WorkflowNode, preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "web_browser") => void;
  onMountExistingExternalAccount?: (empNode: WorkflowNode, extAcc: ExternalAccount) => void;
  onPlaceExistingExternalAccount?: (extAcc: ExternalAccount, pos: WorkflowPoint) => void;
  onCreateAndPlaceBrowser?: (
    preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "facebook_studio" | "youtube_studio" | "web_browser",
    pos: WorkflowPoint,
  ) => void;
  onForceDetachEmployee?: (emp: EmployeeView) => void;
  onForceRemoveEmployee?: (emp: EmployeeView) => void;
  onApproveGroupNode?: (groupId: string, nodeId: string) => void;
  onSpawnIdeaChild?: (parentNodeId: string) => void;
  onSpawnIdeaSibling?: (anchorNodeId: string) => void;
  onToggleIdeaCollapse?: (node: WorkflowNode) => void;
  onSendIdeaToDirectChat?: (nodeId: string) => void;
  onSendIdeaToGroupChat?: (nodeId: string) => void;
  onSendMindMapToMuse?: (mode: "node" | "branch" | "full", nodeId?: string | null) => void;
  onOpenImportMindMap?: () => void;
  onOpenBoard?: (nodeId: string) => void;
  onOpenDoc?: (node: WorkflowNode) => void;
  onOpenSheet?: (node: WorkflowNode) => void;
  onOpenVoiceNote?: () => void;
  onAutoLayoutTree?: () => void;
  onToggleStickyMode?: (node: WorkflowNode) => void;
  onExportPack?: (nodeIds?: string[]) => void;
  onImportPack?: (mode: "pack" | "folder", pos?: WorkflowPoint) => void;
  onPickImagePackAt?: (mode: "files" | "folder", targetNodeId: string | null, pos?: WorkflowPoint) => void;
  onPasteImageFiles?: (files: File[], targetNodeId: string | null, pos: WorkflowPoint) => void;
  onPasteRichClipboard?: (html: string, text: string, targetNodeId: string | null, pos: WorkflowPoint) => void;
  onDropMindMapFile?: (file: File, pos: WorkflowPoint) => void;
  onApplyPreset: (preset: WorkflowPreset) => void;
  onSyncAsset?: (nodeId: string) => void;
  onOpenToolBrowser?: (node: WorkflowNode) => void;
  onInspectToolBrowser?: (node: WorkflowNode) => void;
  onStartRunFromNode?: (nodeId: string | null) => void;
  onOpenRunsPanel?: () => void;
  pendingApprovalCount?: number;
  nodeRunStatus?: ReadonlyMap<string, WorkflowStepState>;
  browserSnapshots?: ReadonlyMap<string, BrowserSessionSnapshot>;
}

export function WorkflowCanvas({
  graph,
  groups,
  employees,
  sessions,
  portalOrders = [],
  selectedNodeIds,
  selectedEdgeId,
  onSelectNodes,
  onSelectEdge,
  onInspectNode,
  onInspectEdge,
  onTogglePaused,
  onMoveNodes,
  onDeleteNodes,
  onToggleGroupExpand,
  onRecallGroupMembers,
  onDropEmployeeIntoGroup,
  onUndockEmployeeFromGroup,
  onCreateNode,
  onCreateEmployeeAt,
  onCreateGroupAt,
  onGroupSelectedEmployees,
  onCreateEdge,
  onDeleteEdge,
  onOpenGroupChat,
  onOpenGroupKnowledge,
  onQuickAddGroupMembers,
  onSetGroupLeader,
  onOpenEmployeeChat,
  onOpenEmployeeProfile,
  onOpenLibrary,
  onControlAccount,
  onReloginAccount,
  accounts = [],
  externalAccounts = [],
  onLoginNewAccountForEmployee,
  onBindAccountToEmployee,
  onMountBrowserForEmployee,
  onMountExistingExternalAccount,
  onPlaceExistingExternalAccount,
  onCreateAndPlaceBrowser,
  onForceDetachEmployee,
  onForceRemoveEmployee,
  onApproveGroupNode,
  onSpawnIdeaChild,
  onSpawnIdeaSibling,
  onToggleIdeaCollapse,
  onSendIdeaToDirectChat,
  onSendIdeaToGroupChat,
  onSendMindMapToMuse,
  onOpenImportMindMap,
  onOpenBoard,
  onOpenDoc,
  onOpenSheet,
  onOpenVoiceNote,
  onAutoLayoutTree,
  onToggleStickyMode,
  onExportPack,
  onImportPack,
  onPickImagePackAt,
  onPasteImageFiles,
  onPasteRichClipboard,
  onDropMindMapFile,
  onApplyPreset,
  onSyncAsset,
  onOpenToolBrowser,
  onInspectToolBrowser,
  onStartRunFromNode,
  onOpenRunsPanel,
  pendingApprovalCount = 0,
  nodeRunStatus,
  browserSnapshots,
}: WorkflowCanvasProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(() => clampZoom(graph.viewport.zoom || 0.9));
  const [dragOffsets, setDragOffsets] = useState<Record<string, WorkflowPoint>>({});
  const [marquee, setMarquee] = useState<{ start: WorkflowPoint; end: WorkflowPoint } | null>(null);
  const [wireDrag, setWireDrag] = useState<{
    fromNodeId: string;
    fromPort: WorkflowPortSide;
    fromKind: WorkflowNodeKind;
    start: WorkflowPoint;
    current: WorkflowPoint;
  } | null>(null);
  const [hoverPort, setHoverPort] = useState<{ nodeId: string; port: WorkflowPortSide } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [openMenuSection, setOpenMenuSection] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [dragOverCanvas, setDragOverCanvas] = useState(false);
  const [dropTargetGroupNodeId, setDropTargetGroupNodeId] = useState<string | null>(null);
  const [showMinimap, setShowMinimap] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("nm_mindmap_show_minimap");
      if (saved === "0") return false;
    } catch {
      /* ignore */
    }
    return true;
  });
  const [vpMetrics, setVpMetrics] = useState({ scrollLeft: 0, scrollTop: 0, clientWidth: 1200, clientHeight: 720 });
  const scrollRafRef = useRef<number | null>(null);
  const minimapSvgRef = useRef<SVGSVGElement | null>(null);
  const minimapDraggingRef = useRef(false);

  const toggleMinimap = () => {
    setShowMinimap((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("nm_mindmap_show_minimap", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const syncViewportMetrics = () => {
    const vp = viewportRef.current;
    if (!vp) return;
    setVpMetrics((cur) => {
      if (
        cur.scrollLeft === vp.scrollLeft &&
        cur.scrollTop === vp.scrollTop &&
        cur.clientWidth === vp.clientWidth &&
        cur.clientHeight === vp.clientHeight
      ) {
        return cur;
      }
      return {
        scrollLeft: vp.scrollLeft,
        scrollTop: vp.scrollTop,
        clientWidth: vp.clientWidth,
        clientHeight: vp.clientHeight,
      };
    });
  };

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    syncViewportMetrics();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => syncViewportMetrics()) : null;
    ro?.observe(vp);
    return () => {
      ro?.disconnect();
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, [zoom, graph.id]);

  const interactionRef = useRef<
    | { mode: "none" }
    | { mode: "pan"; sx: number; sy: number; sl: number; st: number }
    | { mode: "node"; ids: string[]; sx: number; sy: number; moved: boolean }
    | { mode: "marquee"; start: WorkflowPoint }
  >({ mode: "none" });

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const grpMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  /** Maps each Employee.id -> the Groups it belongs to (so freed/undocked employee cards still display their team badge). */
  const groupsByEmpId = useMemo(() => {
    const m = new Map<string, Group[]>();
    for (const g of groups) {
      for (const mid of g.memberIds) {
        const list = m.get(mid);
        if (list) list.push(g);
        else m.set(mid, [g]);
      }
    }
    return m;
  }, [groups]);

  const runningByGroup = useMemo(() => {
    const m = new Map<string, GroupSession>();
    for (const s of sessions) {
      if (s.state !== "running") continue;
      for (const gid of s.groupIds) if (!m.has(gid)) m.set(gid, s);
    }
    return m;
  }, [sessions]);

  const activeOrderByGroup = useMemo(() => {
    const m = new Map<string, ClientOrder>();
    for (const o of portalOrders) {
      if (o.assignedGroupId && o.status !== "delivered" && !m.has(o.assignedGroupId)) m.set(o.assignedGroupId, o);
    }
    return m;
  }, [portalOrders]);

  const { hiddenNodeIds, collapsedCounts } = useMemo(() => hiddenByCollapse(graph), [graph]);

  const liveNodes = useMemo(
    () =>
      graph.nodes
        .filter((n) => !hiddenNodeIds.has(n.id))
        .map((n) => {
          const d = dragOffsets[n.id];
          return d ? { ...n, x: n.x + d.x, y: n.y + d.y } : n;
        }),
    [graph.nodes, dragOffsets, hiddenNodeIds],
  );
  const nodeMap = useMemo(() => new Map(liveNodes.map((n) => [n.id, n])), [liveNodes]);
  /** Maps each visible Group node.id -> its visible docked Employee child cards (`parentNodeId === groupNode.id`). */
  const dockedByGroupNode = useMemo(() => {
    const m = new Map<string, WorkflowNode[]>();
    for (const n of liveNodes) {
      if (n.kind !== "employee" || !n.parentNodeId) continue;
      const list = m.get(n.parentNodeId);
      if (list) list.push(n);
      else m.set(n.parentNodeId, [n]);
    }
    return m;
  }, [liveNodes]);
  const ideaChildCount = useMemo(() => {
    const m = new Map<string, number>();
    const allById = new Map(graph.nodes.map((n) => [n.id, n]));
    const childKinds = new Set<WorkflowNodeKind>(["idea", "doc", "table", "board"]);
    for (const e of graph.edges) {
      if (!e.enabled || e.kind === "feedback" || e.kind === "asset") continue;
      const target = allById.get(e.toNodeId);
      if (target && childKinds.has(target.kind)) {
        m.set(e.fromNodeId, (m.get(e.fromNodeId) ?? 0) + 1);
      }
    }
    return m;
  }, [graph.nodes, graph.edges]);
  const ideaDepthMap = useMemo(() => computeIdeaDepthMap(graph.nodes, graph.edges), [graph.nodes, graph.edges]);

  const canvasSize = useMemo(() => {
    let maxX = 1440;
    let maxY = 860;
    for (const n of liveNodes) {
      if (n.x + n.w + 360 > maxX) maxX = n.x + n.w + 360;
      if (n.y + n.h + 320 > maxY) maxY = n.y + n.h + 320;
    }
    return { w: maxX, h: maxY };
  }, [liveNodes]);

  const minimap = useMemo(
    () =>
      computeMinimapLayout({
        nodes: liveNodes,
        canvasSize,
        viewport: { ...vpMetrics, zoom },
        mapW: 216,
        mapH: 136,
        pad: 8,
      }),
    [liveNodes, canvasSize, vpMetrics, zoom],
  );

  const minimapNodeColor = (node: WorkflowNode): string => {
    switch (node.kind) {
      case "group":
        return GROUP_TONES[(node.config.tone as ToneKey) ?? "crimson"]?.accent ?? "#b4232c";
      case "employee":
        return "#0284c7";
      case "idea": {
        const c = node.config.ideaColor ?? "amber";
        if (c === "sky") return "#38bdf8";
        if (c === "violet") return "#8b5cf6";
        if (c === "emerald") return "#10b981";
        if (c === "rose") return "#f43f5e";
        if (c === "slate") return "#64748b";
        return "#f59e0b";
      }
      case "doc":
        return "#2563eb";
      case "table":
        return "#0d9488";
      case "board":
        return "#6366f1";
      case "tool":
        return "#06b6d4";
      case "asset":
        return "#7c3aed";
      case "input":
        return "#16a34a";
      case "output":
        return "#ea580c";
      case "router":
        return "#9333ea";
    }
  };

  const panCanvasFromMinimapClient = (clientX: number, clientY: number) => {
    const svg = minimapSvgRef.current;
    const vp = viewportRef.current;
    if (!svg || !vp) return;
    const rect = svg.getBoundingClientRect();
    const mx = ((clientX - rect.left) / Math.max(1, rect.width)) * minimap.mapW;
    const my = ((clientY - rect.top) / Math.max(1, rect.height)) * minimap.mapH;
    const next = minimapPointToScroll(minimap, mx, my, {
      clientWidth: vp.clientWidth,
      clientHeight: vp.clientHeight,
      zoom,
      maxScrollLeft: Math.max(0, vp.scrollWidth - vp.clientWidth),
      maxScrollTop: Math.max(0, vp.scrollHeight - vp.clientHeight),
    });
    vp.scrollLeft = next.scrollLeft;
    vp.scrollTop = next.scrollTop;
    syncViewportMetrics();
  };

  const selectedSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);
  const selectedEmployeeNodeIds = useMemo(
    () => selectedNodeIds.filter((id) => nodeMap.get(id)?.kind === "employee"),
    [selectedNodeIds, nodeMap],
  );

  // Keyboard shortcuts: Space to pan, Escape to clear menu/wire, Delete/Backspace to remove selected,
  // Tab to spawn a child brainstorm Idea branch, Enter on an Idea node to spawn a sibling branch.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.code === "Space" && !typing) {
        setSpaceHeld(true);
      } else if (e.key === "Escape") {
        setCtxMenu(null);
        setWireDrag(null);
        setMarquee(null);
      } else if (e.key === "Tab" && !typing && selectedNodeIds.length === 1 && onSpawnIdeaChild) {
        const cur = nodeMap.get(selectedNodeIds[0]!);
        if (cur && cur.kind !== "asset") {
          e.preventDefault();
          onSpawnIdeaChild(cur.id);
        }
      } else if (e.key === "Enter" && !typing && selectedNodeIds.length === 1 && onSpawnIdeaSibling) {
        const cur = nodeMap.get(selectedNodeIds[0]!);
        if (cur && cur.kind === "idea") {
          e.preventDefault();
          onSpawnIdeaSibling(cur.id);
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && !typing) {
        if (selectedEdgeId) {
          onDeleteEdge(selectedEdgeId);
        } else if (selectedNodeIds.length > 0) {
          onDeleteNodes(selectedNodeIds);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [selectedEdgeId, selectedNodeIds, nodeMap, onDeleteEdge, onDeleteNodes, onSpawnIdeaChild, onSpawnIdeaSibling]);

  // Dismiss context menu on outside click.
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [ctxMenu]);

  // Universal Ctrl+V Paste onto the Mind Map (screenshots, Google Sheets tables+images, Pinterest images/links, outlines).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (typing) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const selectedIdeaId =
        selectedNodeIds.length === 1 && nodeMap.get(selectedNodeIds[0]!)?.kind === "idea" ? selectedNodeIds[0]! : null;
      const vp = viewportRef.current;
      const pos: WorkflowPoint = vp
        ? { x: snapCoord((vp.scrollLeft + vp.clientWidth * 0.32) / zoom), y: snapCoord((vp.scrollTop + vp.clientHeight * 0.32) / zoom) }
        : { x: 160, y: 160 };

      const imgFiles: File[] = [];
      for (const item of Array.from(cd.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imgFiles.push(f);
        }
      }
      if (imgFiles.length > 0 && onPasteImageFiles) {
        e.preventDefault();
        onPasteImageFiles(imgFiles, selectedIdeaId, pos);
        return;
      }

      const html = cd.getData("text/html") || "";
      const text = cd.getData("text/plain") || "";
      if ((html.trim() || text.trim()) && onPasteRichClipboard) {
        // Only intercept structured content (tables, URLs, outlines, HTML with images, or multi-char pasted notes)
        const parsed = parseClipboardContent(html, text);
        if (parsed.dataImages.length > 0 || parsed.imageUrls.length > 0 || parsed.kind !== "text" || text.trim().length > 0) {
          e.preventDefault();
          onPasteRichClipboard(html, text, selectedIdeaId, pos);
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [selectedNodeIds, nodeMap, zoom, onPasteImageFiles, onPasteRichClipboard]);

  const toCanvasPoint = (clientX: number, clientY: number): WorkflowPoint => {
    const vp = viewportRef.current;
    if (!vp) return { x: 120, y: 120 };
    const rect = vp.getBoundingClientRect();
    return {
      x: Math.round((clientX - rect.left + vp.scrollLeft) / zoom),
      y: Math.round((clientY - rect.top + vp.scrollTop) / zoom),
    };
  };

  const fitToView = () => {
    const vp = viewportRef.current;
    if (!vp || liveNodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of liveNodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    const spanW = Math.max(320, maxX - minX + 120);
    const spanH = Math.max(240, maxY - minY + 180);
    const nextZoom = clampZoom(Math.min((vp.clientWidth - 32) / spanW, (vp.clientHeight - 32) / spanH, 1.05));
    setZoom(nextZoom);
    requestAnimationFrame(() => {
      vp.scrollLeft = Math.max(0, Math.round((minX - 60) * nextZoom));
      vp.scrollTop = Math.max(0, Math.round((minY - 60) * nextZoom));
      syncViewportMetrics();
    });
  };

  const startNodeDrag = (e: React.MouseEvent, node: WorkflowNode) => {
    if (e.button !== 0 || spaceHeld) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, input, select, textarea, [data-port]")) return;
    e.stopPropagation();
    setCtxMenu(null);
    onSelectEdge(null);
    let nextSelected: string[];
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      nextSelected = selectedSet.has(node.id) ? selectedNodeIds.filter((id) => id !== node.id) : [...selectedNodeIds, node.id];
      onSelectNodes(nextSelected);
    } else if (selectedSet.has(node.id)) {
      nextSelected = selectedNodeIds;
    } else {
      nextSelected = [node.id];
      onSelectNodes(nextSelected);
    }
    const baseDragIds = nextSelected.includes(node.id) ? nextSelected : [node.id];
    // Dragging a Group card smoothly glides all its visible docked member cards together as one department!
    const dragIdSet = new Set(baseDragIds);
    for (const id of baseDragIds) {
      const n = nodeMap.get(id);
      if (n?.kind === "group") {
        for (const child of dockedByGroupNode.get(n.id) ?? []) dragIdSet.add(child.id);
      }
    }
    interactionRef.current = {
      mode: "node",
      ids: [...dragIdSet],
      sx: e.clientX,
      sy: e.clientY,
      moved: false,
    };
  };

  const startPortDrag = (e: React.MouseEvent, node: WorkflowNode, port: WorkflowPortSide) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setCtxMenu(null);
    if (port !== "out" && port !== "asset_out") return;
    const anchor = portAnchor(node, port);
    setWireDrag({
      fromNodeId: node.id,
      fromPort: port,
      fromKind: node.kind,
      start: anchor,
      current: toCanvasPoint(e.clientX, e.clientY),
    });
  };

  const finishPortDrop = (targetNode: WorkflowNode, targetPort: WorkflowPortSide) => {
    if (!wireDrag) return;
    const check = canConnectPorts(wireDrag.fromKind, wireDrag.fromPort, targetNode.kind, targetPort, wireDrag.fromNodeId, targetNode.id);
    if (check.ok) {
      onCreateEdge({
        fromNodeId: wireDrag.fromNodeId,
        fromPort: wireDrag.fromPort,
        toNodeId: targetNode.id,
        toPort: targetPort,
      });
    }
    setWireDrag(null);
    setHoverPort(null);
  };

  const handleSurfaceMouseDown = (e: React.MouseEvent) => {
    if (ctxMenu) setCtxMenu(null);
    const vp = viewportRef.current;
    if (!vp) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-wf-node], [data-wf-edge-pill]")) return;

    // Middle click or Space+Left click -> Pan canvas
    if (e.button === 1 || (e.button === 0 && spaceHeld)) {
      e.preventDefault();
      interactionRef.current = { mode: "pan", sx: e.clientX, sy: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
      return;
    }

    // Left click on empty canvas -> Marquee multi-select (Fusion-style box selection)
    if (e.button === 0) {
      const pt = toCanvasPoint(e.clientX, e.clientY);
      interactionRef.current = { mode: "marquee", start: pt };
      setMarquee({ start: pt, end: pt });
      if (!e.shiftKey) {
        onSelectNodes([]);
        onSelectEdge(null);
      }
    }
  };

  const handleSurfaceMouseMove = (e: React.MouseEvent) => {
    if (wireDrag) {
      setWireDrag((cur) => (cur ? { ...cur, current: toCanvasPoint(e.clientX, e.clientY) } : null));
      return;
    }
    const act = interactionRef.current;
    if (act.mode === "none") return;
    if (act.mode === "pan") {
      const vp = viewportRef.current;
      if (!vp) return;
      vp.scrollLeft = act.sl - (e.clientX - act.sx);
      vp.scrollTop = act.st - (e.clientY - act.sy);
      return;
    }
    if (act.mode === "node") {
      const dx = Math.round((e.clientX - act.sx) / zoom);
      const dy = Math.round((e.clientY - act.sy) / zoom);
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) act.moved = true;
      const next: Record<string, WorkflowPoint> = {};
      for (const id of act.ids) next[id] = { x: dx, y: dy };
      setDragOffsets(next);

      // Highlight target Group card when dragging a single Employee card over it (drag-in to join & dock!)
      if (act.ids.length === 1 && onDropEmployeeIntoGroup) {
        const dragged = graph.nodes.find((n) => n.id === act.ids[0]);
        if (dragged && dragged.kind === "employee") {
          const cx = dragged.x + dx + dragged.w / 2;
          const cy = dragged.y + dy + dragged.h / 2;
          let hitGroupId: string | null = null;
          for (const gNode of liveNodes) {
            if (gNode.kind !== "group" || !gNode.refId) continue;
            if (cx >= gNode.x - 16 && cx <= gNode.x + gNode.w + 16 && cy >= gNode.y - 16 && cy <= gNode.y + gNode.h + 16) {
              hitGroupId = gNode.id;
              break;
            }
          }
          setDropTargetGroupNodeId(hitGroupId);
        } else if (dropTargetGroupNodeId) {
          setDropTargetGroupNodeId(null);
        }
      } else if (dropTargetGroupNodeId) {
        setDropTargetGroupNodeId(null);
      }
      return;
    }
    if (act.mode === "marquee") {
      const pt = toCanvasPoint(e.clientX, e.clientY);
      setMarquee({ start: act.start, end: pt });
      const box = normalizeSelectionRect(act.start, pt);
      if (box.w > 6 || box.h > 6) {
        const hit = liveNodes.filter((n) => rectIntersects(box, { x: n.x, y: n.y, w: n.w, h: n.h })).map((n) => n.id);
        onSelectNodes(hit);
      }
    }
  };

  const handleSurfaceMouseUp = () => {
    if (wireDrag) {
      setWireDrag(null);
      setHoverPort(null);
    }
    const pendingDropGroupId = dropTargetGroupNodeId;
    setDropTargetGroupNodeId(null);
    const act = interactionRef.current;
    interactionRef.current = { mode: "none" };
    if (act.mode === "marquee") {
      setMarquee(null);
      return;
    }
    if (act.mode === "node") {
      if (act.moved) {
        // Case A: Single employee dropped directly onto a Group card -> join & dock into that group!
        if (act.ids.length === 1 && pendingDropGroupId && onDropEmployeeIntoGroup) {
          const empNode = graph.nodes.find((n) => n.id === act.ids[0]);
          const targetGrpNode = graph.nodes.find((n) => n.id === pendingDropGroupId && n.kind === "group");
          if (empNode && empNode.kind === "employee" && targetGrpNode) {
            setDragOffsets({});
            onDropEmployeeIntoGroup(empNode, targetGrpNode);
            return;
          }
        }

        // Case B: Docked employee dragged cleanly outside its parent Group tray -> undock freely while keeping group membership!
        if (act.ids.length === 1 && onUndockEmployeeFromGroup) {
          const orig = graph.nodes.find((n) => n.id === act.ids[0]);
          const off = dragOffsets[act.ids[0]!];
          if (orig && orig.kind === "employee" && orig.parentNodeId && off) {
            const parentGrp = graph.nodes.find((n) => n.id === orig.parentNodeId && n.kind === "group");
            if (parentGrp) {
              const newPos = { x: Math.max(16, snapCoord(orig.x + off.x)), y: Math.max(16, snapCoord(orig.y + off.y)) };
              const siblings = graph.nodes.filter((n) => n.kind === "employee" && n.parentNodeId === parentGrp.id && n.id !== orig.id);
              const stillInside = isInsideGroupDockZone(
                { x: newPos.x, y: newPos.y, w: orig.w, h: orig.h },
                parentGrp,
                siblings,
                56,
              );
              if (!stillInside) {
                setDragOffsets({});
                onUndockEmployeeFromGroup(orig, newPos);
                return;
              }
            }
          }
        }

        const moves: { id: string; x: number; y: number }[] = [];
        for (const id of act.ids) {
          const orig = graph.nodes.find((n) => n.id === id);
          const off = dragOffsets[id];
          if (!orig || !off) continue;
          moves.push({
            id,
            x: Math.max(16, snapCoord(orig.x + off.x)),
            y: Math.max(16, snapCoord(orig.y + off.y)),
          });
        }
        setDragOffsets({});
        if (moves.length > 0) onMoveNodes(moves);
      } else {
        setDragOffsets({});
      }
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.08 : -0.08;
    setZoom((z) => clampZoom(z + delta));
  };

  const openCanvasMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const target = e.target as HTMLElement;
    if (target.closest("[data-wf-node], [data-wf-edge-pill]")) return;
    const pt = toCanvasPoint(e.clientX, e.clientY);
    setOpenMenuSection(null);
    setCtxMenu({ kind: "canvas", clientX: e.clientX, clientY: e.clientY, canvasX: snapCoord(pt.x), canvasY: snapCoord(pt.y) });
  };

  const openNodeMenu = (e: React.MouseEvent, node: WorkflowNode) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedSet.has(node.id)) {
      onSelectNodes([node.id]);
      onSelectEdge(null);
    }
    setOpenMenuSection(null);
    setCtxMenu({ kind: "node", clientX: e.clientX, clientY: e.clientY, nodeId: node.id });
  };

  const openEdgeMenu = (e: React.MouseEvent, edge: WorkflowEdge) => {
    e.preventDefault();
    e.stopPropagation();
    onSelectEdge(edge.id);
    onSelectNodes([]);
    setOpenMenuSection(null);
    setCtxMenu({ kind: "edge", clientX: e.clientX, clientY: e.clientY, edgeId: edge.id });
  };

  const unplacedEmployees = useMemo(() => {
    const placed = new Set(graph.nodes.filter((n) => n.kind === "employee" && n.refId).map((n) => n.refId!));
    return employees.filter((e) => !placed.has(e.id));
  }, [graph.nodes, employees]);

  const unplacedGroups = useMemo(() => {
    const placed = new Set(graph.nodes.filter((n) => n.kind === "group" && n.refId).map((n) => n.refId!));
    return groups.filter((g) => !placed.has(g.id));
  }, [graph.nodes, groups]);

  const menuPosition = useMemo(() => {
    if (!ctxMenu) return { left: 0, top: 0, maxHeight: 460 };
    const w = 276;
    const left = Math.min(ctxMenu.clientX, Math.max(8, window.innerWidth - w - 12));
    // Clamp top so there is always comfortable room below for expanded submenus, and cap maxHeight to viewport.
    const desiredRoom = 360;
    const top = Math.max(12, Math.min(ctxMenu.clientY, Math.max(12, window.innerHeight - desiredRoom)));
    const maxHeight = Math.max(200, Math.min(520, window.innerHeight - top - 12));
    return { left, top, maxHeight };
  }, [ctxMenu]);

  const centerNewPos = (): WorkflowPoint => {
    const vp = viewportRef.current;
    if (!vp) return { x: 160, y: 160 };
    return {
      x: snapCoord((vp.scrollLeft + vp.clientWidth * 0.35) / zoom),
      y: snapCoord((vp.scrollTop + vp.clientHeight * 0.35) / zoom),
    };
  };

  return (
    <div className="glass-card relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg">
      {/* Top Fusion HUD */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/75 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onTogglePaused(!graph.paused)}
            className={cx(
              "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
              graph.paused
                ? "border-attention/50 bg-attention-soft text-attention-ink hover:bg-attention/20"
                : "border-ok/40 bg-ok-soft text-ok-ink hover:bg-ok/20",
            )}
            title={t("Tạm dừng hoặc bật lại luồng tự động trên sơ đồ")}
          >
            {graph.paused ? <Pause className="size-3" /> : <Play className="size-3" />}
            <span>{graph.paused ? t("Luồng đang tạm dừng") : t("Luồng sẵn sàng")}</span>
          </button>

          {onOpenVoiceNote && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 border border-rose-500/35 bg-rose-500/10 px-2 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-200"
              icon={<Mic className="size-3.5" />}
              onClick={onOpenVoiceNote}
              title={getLocale() === "zh" ? "边说边记：语音生成彩色便签、一级/二级导图分支或 Google 风格文档" : "Voice dictation: speak to create sticky notes, L1/L2 branches, or docs"}
            >
              {getLocale() === "zh" ? "语音记灵感" : "Voice Note"}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
            icon={<StickyNote className="size-3.5" />}
            onClick={() => {
              const isZh = getLocale() === "zh";
              onCreateNode({
                kind: "idea",
                title: isZh ? "新便签" : "Sticky Note",
                ...centerNewPos(),
                config: { ideaColor: "amber", ideaStage: "spark", stickyMode: true },
              });
            }}
            title={getLocale() === "zh" ? "新建彩色便签笔记（可按 Tab 长出二级思路、支持语音追加）" : "Create colorful sticky note (press Tab for sub-branches)"}
          >
            {getLocale() === "zh" ? "+ 便签" : "+ Sticky"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
            icon={<Lightbulb className="size-3.5" />}
            onClick={() => onCreateNode({ kind: "idea", title: t("Ý tưởng mới"), ...centerNewPos(), config: { ideaColor: "amber", ideaStage: "spark" } })}
            title={t("Thêm nút phát tán ý tưởng cục bộ (hoặc nhấp đúp vùng trống, bấm Tab để mọc nhánh)")}
          >
            {t("+ Ý tưởng")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-blue-700 hover:bg-blue-500/15 dark:text-blue-300"
            icon={<FileText className="size-3.5" />}
            onClick={() => {
              const isZh = getLocale() === "zh";
              onCreateNode({
                kind: "doc",
                title: isZh ? "新建 Google 文档" : "New Google Doc",
                ...centerNewPos(),
                config: { docData: defaultDocData(isZh) },
              });
            }}
            title={getLocale() === "zh" ? "新建 Google 文档风格富文本笔记（支持标题/待办/语音听写/绑定云端链接/导出 .doc）" : "Create Google Docs-style document node (headings, checklist, voice, .doc export)"}
          >
            {getLocale() === "zh" ? "+ Google 文档" : "+ Doc"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-teal-700 hover:bg-teal-500/15 dark:text-teal-300"
            icon={<FileSpreadsheet className="size-3.5" />}
            onClick={() => {
              const isZh = getLocale() === "zh";
              onCreateNode({
                kind: "table",
                title: isZh ? "新建 Google 表格" : "New Google Sheet",
                ...centerNewPos(),
                config: { tableData: defaultTableData(isZh) },
              });
            }}
            title={getLocale() === "zh" ? "新建 Google Sheets 风格表格节点（大窗行列编辑、粘贴自动分列、绑定云端表格、导出 CSV）" : "Create Google Sheets-style table node"}
          >
            {getLocale() === "zh" ? "+ Google 表格" : "+ Sheet"}
          </Button>
          {onAutoLayoutTree && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              icon={<Network className="size-3.5" />}
              onClick={onAutoLayoutTree}
              title={getLocale() === "zh" ? "一键将所有便签/想法/文档整理成规整的一级/二级/三级思维导图树" : "Auto-arrange mind-map notes into a neat L1/L2/L3 hierarchy tree"}
            >
              {getLocale() === "zh" ? "整理脑图树" : "Auto Tree"}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-indigo-700 hover:bg-indigo-500/15 dark:text-indigo-300"
            icon={<LayoutGrid className="size-3.5" />}
            onClick={() => {
              const isZh = getLocale() === "zh";
              onCreateNode({
                kind: "board",
                title: isZh ? "PureRef 图片板" : "PureRef Board",
                ...centerNewPos(),
                config: { boardData: defaultBoardData("dark") },
              });
            }}
            title={getLocale() === "zh" ? "新建可钻入的类 PureRef 图片灵感板（放多张参考图、写思路便签、连线 AI 群组一起看）" : "Create drill-down PureRef visual moodboard (arrange images, sticky notes & share with AI)"}
          >
            {getLocale() === "zh" ? "+ 图片板" : "+ Board"}
          </Button>
          {onImportPack && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-violet-700 hover:bg-violet-500/15 dark:text-violet-300"
              icon={<Package className="size-3.5" />}
              onClick={() => onImportPack("pack", centerNewPos())}
              title={getLocale() === "zh" ? "打开独立思维导图灵感包 (.nmpack.zip)" : "Open standalone inspiration pack (.nmpack.zip)"}
            >
              {getLocale() === "zh" ? "打开灵感包" : "Open Pack"}
            </Button>
          )}
          {onPickImagePackAt && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              icon={<ImageIcon className="size-3.5" />}
              onClick={() => onPickImagePackAt("files", selectedNodeIds.length === 1 && nodeMap.get(selectedNodeIds[0]!)?.kind === "idea" ? selectedNodeIds[0]! : null, centerNewPos())}
              title={t("Thêm ảnh chụp màn hình hoặc bộ ảnh Pinterest vào sơ đồ (hỗ trợ Ctrl+V hoặc kéo thả thẳng vào bảng)")}
            >
              {t("+ Bộ ảnh")}
            </Button>
          )}
          {onOpenImportMindMap && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              icon={<FileUp className="size-3.5" />}
              onClick={onOpenImportMindMap}
              title={t("Nhập sơ đồ từ XMind / FreeMind / OPML / Markdown / JSON hoặc xuất sơ đồ hiện tại")}
            >
              {t("Nhập / Xuất")}
            </Button>
          )}
          {onSendMindMapToMuse && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 border border-sky-500/35 bg-sky-500/10 px-2 text-xs font-semibold text-sky-800 hover:bg-sky-500/20 dark:text-sky-200"
              icon={<Send className="size-3.5" />}
              onClick={() => onSendMindMapToMuse(selectedNodeIds.length === 1 && nodeMap.get(selectedNodeIds[0]!)?.kind === "idea" ? "branch" : "full", selectedNodeIds.length === 1 ? selectedNodeIds[0]! : null)}
              title={t("Gói toàn bộ ý tưởng và ảnh tham khảo trên sơ đồ gửi thẳng cho nhân viên hoặc nhóm Muse xử lý")}
            >
              {t("Nhập dữ liệu vào Muse")}
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<UserPlus className="size-3.5" />} onClick={() => onCreateEmployeeAt(centerNewPos())}>
            {t("+ Nhân viên")}
          </Button>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<Users className="size-3.5" />} onClick={() => onCreateGroupAt(centerNewPos())}>
            {t("+ Nhóm")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<LogIn className="size-3.5" />}
            onClick={() => onCreateNode({ kind: "input", ...centerNewPos(), config: { sourceType: "manual" } })}
          >
            {t("+ Đầu vào")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<LogOut className="size-3.5" />}
            onClick={() => onCreateNode({ kind: "output", ...centerNewPos(), config: { targetType: "review_gate" } })}
          >
            {t("+ Đầu ra")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Sparkles className="size-3.5" />}
            onClick={() => onCreateNode({ kind: "asset", ...centerNewPos(), config: { assetKind: "skill" } })}
          >
            {t("+ Skill / Tài liệu")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-cyan-700 hover:bg-cyan-500/15 dark:text-cyan-300"
            icon={<Globe className="size-3.5" />}
            onClick={() =>
              onCreateNode({
                kind: "tool",
                title: t("Thành phần trình duyệt web"),
                ...centerNewPos(),
                config: { provider: "web_browser", browserMode: "builtin_session", toolMode: "text", toolWebUrl: "https://" },
              })
            }
            title={t("Thêm thành phần trình duyệt có sẵn phiên đăng nhập riêng để nối vào nhân viên Muse")}
          >
            {t("+ Trình duyệt web")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Cpu className="size-3.5" />}
            onClick={() => onCreateNode({ kind: "tool", title: t("Phụ kiện Arena AI / GPT"), ...centerNewPos(), config: { provider: "arena_ai", toolMode: "image" } })}
          >
            {t("+ Phụ kiện AI")}
          </Button>

          {selectedEmployeeNodeIds.length >= 1 && (
            <Button
              size="sm"
              variant="primary"
              className="h-7 px-2.5 text-xs"
              icon={<Boxes className="size-3.5" />}
              onClick={() => onGroupSelectedEmployees(selectedEmployeeNodeIds)}
            >
              {t("Gộp thành nhóm ({n})", { n: formatNumber(selectedEmployeeNodeIds.length) })}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {pendingApprovalCount > 0 && onOpenRunsPanel && (
            <button
              type="button"
              onClick={onOpenRunsPanel}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-attention/60 bg-attention-soft px-2.5 text-xs font-semibold text-attention-ink hover:bg-attention/25"
            >
              <ShieldCheck className="size-3.5" />
              <span>{t("Chờ duyệt ({n})", { n: formatNumber(pendingApprovalCount) })}</span>
            </button>
          )}
          {onStartRunFromNode && (
            <Button
              size="sm"
              variant="primary"
              className="h-7 px-2.5 text-xs"
              icon={<Play className="size-3.5" />}
              onClick={() => onStartRunFromNode(selectedNodeIds.length === 1 ? selectedNodeIds[0]! : null)}
            >
              {t("Chạy luồng")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Sparkles className="size-3.5" />}
            onClick={() => onApplyPreset("christian_studio")}
            title={t("Chèn khung 8 nhóm sản xuất video ngắn Cơ Đốc (Mỹ / Canada / Úc / NZ): 3 trung tâm + 5 nhóm nội dung + vòng lặp tiếp phần 2")}
          >
            {t("Khung 8 nhóm Cơ Đốc")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Film className="size-3.5" />}
            onClick={() => onApplyPreset("studio_pipeline")}
            title={t("Chèn dây chuyền hoàn chỉnh: Kịch bản → Sinh ảnh → Hoạt hình Colab/Flow → Ghép FFmpeg → Duyệt & Sửa lỗi → Đăng bài")}
          >
            {t("Mẫu xưởng phim AI")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Wand2 className="size-3.5" />}
            onClick={() => onApplyPreset("video_loop")}
            title={t("Chèn nhanh mẫu đội ngũ tự vận hành: Tham khảo → Video → Đăng bài → Phản hồi & Làm tiếp")}
          >
            {t("Mẫu vòng lặp Video")}
          </Button>
          <IconButton label={t("Đồng bộ nhân viên & nhóm chưa đặt lên sơ đồ")} size="sm" onClick={() => onApplyPreset("sync_team")}>
            <RefreshCw className="size-3.5" />
          </IconButton>
          <IconButton label={t("Thu nhỏ")} size="sm" onClick={() => setZoom((z) => clampZoom(z - 0.1))}>
            <Minus className="size-3.5" />
          </IconButton>
          <span className="w-10 text-center font-mono text-xs text-ink-2">{Math.round(zoom * 100)}%</span>
          <IconButton label={t("Phóng to")} size="sm" onClick={() => setZoom((z) => clampZoom(z + 0.1))}>
            <Plus className="size-3.5" />
          </IconButton>
          <IconButton label={t("Vừa khung")} size="sm" onClick={fitToView}>
            <Maximize2 className="size-3.5" />
          </IconButton>
          <button
            type="button"
            onClick={toggleMinimap}
            title={
              getLocale() === "zh"
                ? showMinimap
                  ? "隐藏右下角小地图"
                  : "显示右下角游戏风格小地图（超大导图快速定位）"
                : showMinimap
                  ? "Hide minimap"
                  : "Show game-style minimap"
            }
            className={cx(
              "inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors",
              showMinimap
                ? "border-accent/45 bg-accent-soft/60 text-accent-ink"
                : "border-line bg-surface/70 text-ink-2 hover:bg-surface hover:text-ink",
            )}
          >
            <MapIcon className="size-3.5" aria-hidden />
            <span>{getLocale() === "zh" ? "小地图" : "Map"}</span>
          </button>
        </div>
      </div>

      {/* Interactive Fusion Canvas */}
      <div
        ref={viewportRef}
        onScroll={() => {
          if (scrollRafRef.current !== null) return;
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null;
            syncViewportMetrics();
          });
        }}
        onMouseDown={handleSurfaceMouseDown}
        onMouseMove={handleSurfaceMouseMove}
        onMouseUp={handleSurfaceMouseUp}
        onMouseLeave={handleSurfaceMouseUp}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-wf-node]") || target.closest("[data-wf-edge-pill]")) return;
          const pt = toCanvasPoint(e.clientX, e.clientY);
          onCreateNode({
            kind: "idea",
            title: t("Ý tưởng mới"),
            x: snapCoord(Math.max(24, pt.x - DEFAULT_NODE_SIZE.idea.w / 2)),
            y: snapCoord(Math.max(24, pt.y - DEFAULT_NODE_SIZE.idea.h / 2)),
            config: { ideaColor: "amber", ideaStage: "spark" },
          });
        }}
        onWheel={handleWheel}
        onContextMenu={openCanvasMenu}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (!dragOverCanvas) setDragOverCanvas(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOverCanvas(false);
        }}
        onDrop={(e) => {
          setDragOverCanvas(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length === 0) return;
          e.preventDefault();
          const pt = toCanvasPoint(e.clientX, e.clientY);
          const pos = { x: snapCoord(Math.max(24, pt.x - 100)), y: snapCoord(Math.max(24, pt.y - 60)) };
          const mindMapExts = [".xmind", ".mm", ".opml", ".md", ".markdown", ".json"];
          const mapFile = files.find((f) => mindMapExts.some((ext) => f.name.toLowerCase().endsWith(ext)));
          if (mapFile && onDropMindMapFile) {
            onDropMindMapFile(mapFile, pos);
            return;
          }
          const imgFiles = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name));
          if (imgFiles.length > 0 && onPasteImageFiles) {
            const targetIdea =
              selectedNodeIds.length === 1 && nodeMap.get(selectedNodeIds[0]!)?.kind === "idea" ? selectedNodeIds[0]! : null;
            onPasteImageFiles(imgFiles, targetIdea, pos);
          }
        }}
        className={cx(
          "scroll-area relative min-h-0 flex-1 overflow-auto select-none bg-[radial-gradient(circle_at_1px_1px,rgba(120,125,135,0.22)_1px,transparent_0)] [background-size:20px_20px]",
          spaceHeld ? "cursor-grab active:cursor-grabbing" : "cursor-default",
          dragOverCanvas && "ring-2 ring-inset ring-accent",
        )}
      >
        {dragOverCanvas && (
          <div className="pointer-events-none sticky left-0 top-0 z-40 flex h-12 items-center justify-center bg-accent/15 text-xs font-semibold text-accent-ink backdrop-blur-xs">
            {t("Thả ảnh (bộ ảnh Pinterest / ảnh chụp) hoặc tệp sơ đồ (.mm / .opml / .md / .json) vào đây")}
          </div>
        )}
        <div style={{ width: Math.ceil(canvasSize.w * zoom), height: Math.ceil(canvasSize.h * zoom), position: "relative" }}>
          <div
            style={{
              width: canvasSize.w,
              height: canvasSize.h,
              transform: `scale(${zoom})`,
              transformOrigin: "top left",
              position: "relative",
            }}
          >
            {/* SVG Edges Layer */}
            <svg width={canvasSize.w} height={canvasSize.h} className="pointer-events-none absolute inset-0" aria-hidden>
              <defs>
                <marker id="wf-arrow-flow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#0284c7" />
                </marker>
                <marker id="wf-arrow-feedback" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#b45309" />
                </marker>
                <marker id="wf-arrow-asset" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#7c3aed" />
                </marker>
              </defs>

              {graph.edges.map((edge) => {
                const from = nodeMap.get(edge.fromNodeId);
                const to = nodeMap.get(edge.toNodeId);
                if (!from || !to) return null;
                const p1 = portAnchor(from, edge.fromPort);
                const p2 = portAnchor(to, edge.toPort);
                const { d } = workflowEdgePath(p1, p2, edge.kind, edge.fromPort, edge.toPort);
                const selected = selectedEdgeId === edge.id;
                const stroke =
                  !edge.enabled
                    ? "#94a3b8"
                    : edge.kind === "feedback"
                      ? "#b45309"
                      : edge.kind === "asset"
                        ? "#7c3aed"
                        : "#0284c7";
                const marker =
                  edge.kind === "feedback"
                    ? "url(#wf-arrow-feedback)"
                    : edge.kind === "asset"
                      ? "url(#wf-arrow-asset)"
                      : "url(#wf-arrow-flow)";
                return (
                  <g key={edge.id}>
                    {/* Invisible wide hit-area for clicking edges */}
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      className="pointer-events-auto cursor-pointer"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onSelectEdge(edge.id);
                        onSelectNodes([]);
                        onInspectEdge(edge.id);
                      }}
                      onContextMenu={(ev) => openEdgeMenu(ev, edge)}
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={selected ? 3.2 : 2.2}
                      strokeOpacity={!edge.enabled ? 0.35 : selected ? 0.98 : 0.72}
                      strokeDasharray={edge.kind === "feedback" ? "7 4" : edge.kind === "asset" ? "4 4" : undefined}
                      markerEnd={marker}
                    />
                  </g>
                );
              })}

              {/* Gentle branch connectors from expanded Group cards down to their docked full-size Employee cards */}
              {liveNodes
                .filter((n) => n.kind === "group" && !n.config.collapsed)
                .flatMap((gNode) => {
                  const kids = dockedByGroupNode.get(gNode.id) ?? [];
                  const tone = GROUP_TONES[(gNode.config.tone as ToneKey) ?? "crimson"] ?? GROUP_TONES.crimson;
                  const gx = Math.round(gNode.x + gNode.w / 2);
                  const gy = Math.round(gNode.y + gNode.h);
                  return kids.map((kid) => {
                    const kx = Math.round(kid.x + kid.w / 2);
                    const ky = Math.round(kid.y);
                    const midY = Math.round((gy + ky) / 2);
                    return (
                      <path
                        key={`dock-${gNode.id}-${kid.id}`}
                        d={`M ${gx} ${gy} C ${gx} ${midY}, ${kx} ${midY}, ${kx} ${ky}`}
                        fill="none"
                        stroke={tone.accent}
                        strokeWidth={1.8}
                        strokeOpacity={0.45}
                        strokeDasharray="4 4"
                      />
                    );
                  });
                })}

              {/* Live wire preview while dragging from a port */}
              {wireDrag && (
                <path
                  d={workflowEdgePath(wireDrag.start, wireDrag.current, wireDrag.fromPort === "asset_out" ? "asset" : "flow", wireDrag.fromPort, wireDrag.fromPort === "asset_out" ? "asset" : "in").d}
                  fill="none"
                  stroke={wireDrag.fromPort === "asset_out" ? "#7c3aed" : "#0284c7"}
                  strokeWidth={2.5}
                  strokeDasharray="6 4"
                />
              )}
            </svg>

            {/* Edge Midpoint Label Pills (clickable to edit routing & approval rules) */}
            {graph.edges.map((edge) => {
              const from = nodeMap.get(edge.fromNodeId);
              const to = nodeMap.get(edge.toNodeId);
              if (!from || !to) return null;
              const p1 = portAnchor(from, edge.fromPort);
              const p2 = portAnchor(to, edge.toPort);
              const { labelPos } = workflowEdgePath(p1, p2, edge.kind, edge.fromPort, edge.toPort);
              const selected = selectedEdgeId === edge.id;
              const badgeText = edge.label || (edge.kind === "feedback" ? t("Vòng phản hồi") : edge.kind === "asset" ? t("Gắn tài sản") : t(TRIGGER_BADGE[edge.triggerMode]));
              return (
                <button
                  key={`lbl-${edge.id}`}
                  data-wf-edge-pill
                  type="button"
                  style={{ left: labelPos.x, top: labelPos.y, transform: "translate(-50%, -50%)" }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectEdge(edge.id);
                    onSelectNodes([]);
                    onInspectEdge(edge.id);
                  }}
                  onContextMenu={(ev) => openEdgeMenu(ev, edge)}
                  className={cx(
                    "absolute inline-flex max-w-[210px] items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium shadow-xs transition-colors",
                    selected
                      ? "border-accent bg-accent text-white"
                      : edge.kind === "feedback"
                        ? "border-amber-500/50 bg-surface/95 text-amber-700 hover:border-amber-600 dark:text-amber-300"
                        : edge.kind === "asset"
                          ? "border-violet-500/45 bg-surface/95 text-violet-700 hover:border-violet-600 dark:text-violet-300"
                          : "border-sky-500/40 bg-surface/95 text-ink hover:border-sky-500",
                    !edge.enabled && "opacity-55 line-through",
                  )}
                >
                  <span className="truncate">{badgeText}</span>
                  {edge.kind !== "asset" && (
                    <span className={cx("rounded px-1 text-[9px]", selected ? "bg-white/20" : "bg-ink/8 text-ink-2")}>
                      {edge.conditionKeyword ? `#${edge.conditionKeyword}` : t(TRIGGER_BADGE[edge.triggerMode])}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Marquee Multi-Selection Rectangle */}
            {marquee && (
              <div
                style={{
                  left: Math.min(marquee.start.x, marquee.end.x),
                  top: Math.min(marquee.start.y, marquee.end.y),
                  width: Math.abs(marquee.end.x - marquee.start.x),
                  height: Math.abs(marquee.end.y - marquee.start.y),
                }}
                className="pointer-events-none absolute rounded border border-accent bg-accent/12"
              />
            )}

            {/* Expanded Group Department Tray Backdrops (behind nodes, wraps Group + its docked full-size Employee cards) */}
            {liveNodes
              .filter((n) => n.kind === "group" && !n.config.collapsed)
              .map((gNode) => {
                const kids = dockedByGroupNode.get(gNode.id) ?? [];
                const tray = groupTrayRect(gNode, kids, 20);
                if (!tray) return null;
                const tone = GROUP_TONES[(gNode.config.tone as ToneKey) ?? "crimson"] ?? GROUP_TONES.crimson;
                const isZh = getLocale() === "zh";
                return (
                  <div
                    key={`tray-${gNode.id}`}
                    style={{ left: tray.x, top: tray.y, width: tray.w, height: tray.h }}
                    className={cx(
                      "pointer-events-none absolute rounded-[20px] border-2 border-dashed bg-surface/35",
                      tone.border,
                    )}
                  >
                    <span className="absolute right-3 bottom-1.5 text-[10px] font-medium text-ink-3">
                      {isZh
                        ? "已展开成员大卡片 · 可单独右键操控 · 拖出框外仍保留群组关系"
                        : "Expanded member cards · Right-click any card · Drag outside to float freely"}
                    </span>
                  </div>
                );
              })}

            {/* Nodes Layer */}
            {liveNodes.map((node) => {
              const selected = selectedSet.has(node.id);
              const boundEmp = node.kind === "employee" && node.refId ? empMap.get(node.refId) ?? null : null;
              const boundGroup = node.kind === "group" && node.refId ? grpMap.get(node.refId) ?? null : null;

              const renderPort = (port: WorkflowPortSide) => {
                const isSource = port === "out" || port === "asset_out";
                const isTarget = port === "in" || port === "asset";
                const validDrop =
                  !!wireDrag &&
                  isTarget &&
                  canConnectPorts(wireDrag.fromKind, wireDrag.fromPort, node.kind, port, wireDrag.fromNodeId, node.id).ok;
                const hovered = hoverPort?.nodeId === node.id && hoverPort.port === port;
                const posClass =
                  port === "in"
                    ? "-left-2.5 top-1/2 -translate-y-1/2"
                    : port === "out"
                      ? "-right-2.5 top-1/2 -translate-y-1/2"
                      : port === "asset"
                        ? "-top-2.5 left-1/2 -translate-x-1/2"
                        : "-bottom-2.5 left-1/2 -translate-x-1/2";
                const colorClass =
                  port === "in"
                    ? "border-emerald-600 bg-emerald-500"
                    : port === "out"
                      ? "border-sky-600 bg-sky-500"
                      : "border-violet-600 bg-violet-500";
                return (
                  <div
                    key={port}
                    data-port={port}
                    title={
                      port === "in"
                        ? t("Cổng đầu vào (thả dây nối vào đây)")
                        : port === "out"
                          ? t("Cổng đầu ra (kéo từ đây để nối sang nút khác)")
                          : port === "asset"
                            ? t("Cổng gắn Skill / Tài liệu / Trình duyệt vào nhóm hoặc nhân viên")
                            : node.kind === "tool"
                              ? t("Kéo cổng dưới để gắn thành phần trình duyệt này cho nhân viên hoặc nhóm Muse")
                              : t("Kéo để gắn tài sản vào nhóm hoặc nhân viên")
                    }
                    onMouseDown={(ev) => startPortDrag(ev, node, port)}
                    onMouseEnter={() => {
                      if (wireDrag && isTarget) setHoverPort({ nodeId: node.id, port });
                    }}
                    onMouseLeave={() => {
                      if (hoverPort?.nodeId === node.id && hoverPort.port === port) setHoverPort(null);
                    }}
                    onMouseUp={(ev) => {
                      if (wireDrag && isTarget) {
                        ev.stopPropagation();
                        finishPortDrop(node, port);
                      }
                    }}
                    className={cx(
                      "absolute z-20 flex size-4 items-center justify-center rounded-full border-2 shadow-xs transition-transform",
                      posClass,
                      colorClass,
                      isSource && "cursor-crosshair hover:scale-125",
                      validDrop && "scale-125 ring-4 ring-accent/35",
                      hovered && validDrop && "scale-150",
                    )}
                  >
                    <span className="size-1.5 rounded-full bg-white" />
                  </div>
                );
              };

              if (node.kind === "group") {
                const tone = GROUP_TONES[(node.config.tone as ToneKey) ?? "crimson"] ?? GROUP_TONES.crimson;
                const running = boundGroup ? runningByGroup.get(boundGroup.id) : undefined;
                const activeOrder = boundGroup ? activeOrderByGroup.get(boundGroup.id) : undefined;
                const members = boundGroup
                  ? [
                      ...(boundGroup.leaderId ? [boundGroup.leaderId] : []),
                      ...boundGroup.memberIds.filter((id) => id !== boundGroup.leaderId),
                    ]
                      .map((id) => empMap.get(id))
                      .filter((e): e is EmployeeView => !!e)
                  : [];
                const dockedKids = dockedByGroupNode.get(node.id) ?? [];
                const isGroupExpanded = !node.config.collapsed && dockedKids.length > 0;
                const isDropTarget = dropTargetGroupNodeId === node.id;
                const isZh = getLocale() === "zh";
                const undockedCount = Math.max(0, members.length - dockedKids.length);

                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col rounded-[14px] border-2 bg-surface/95 shadow-sm transition-shadow",
                      tone.border,
                      selected && "ring-2 ring-accent shadow-md",
                      isDropTarget && "ring-4 ring-emerald-500 shadow-2xl scale-[1.02]",
                    )}
                  >
                    {isDropTarget && (
                      <div className="pointer-events-none absolute -top-8 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white shadow-lg">
                        {isZh ? `松手加入并归队到「${boundGroup?.name ?? node.title}」` : `Drop to join & dock into "${boundGroup?.name ?? node.title}"`}
                      </div>
                    )}
                    {renderPort("in")}
                    {renderPort("out")}
                    {renderPort("asset")}

                    <div className={cx("flex items-center justify-between gap-2 rounded-t-[12px] border-b border-line/70 px-3 py-2", tone.headerBg)}>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <Users className="size-3.5 shrink-0 text-ink" />
                          <span className="truncate text-xs font-bold text-ink">{boundGroup?.name ?? node.title}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {running && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-white">
                            <span className="size-1.5 animate-pulse rounded-full bg-white" />
                            {t("Đang chạy")}
                          </span>
                        )}
                        {boundGroup && members.length > 0 && onToggleGroupExpand && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onToggleGroupExpand(node, !isGroupExpanded);
                            }}
                            title={
                              isGroupExpanded
                                ? isZh
                                  ? "收起下方员工大卡片，让思维导图更清爽"
                                  : "Collapse docked employee cards"
                                : isZh
                                  ? "在群组下方整齐展开完整员工大卡片（方便单独右键操控）"
                                  : "Expand full-size employee cards directly below this group"
                            }
                            className="inline-flex items-center gap-0.5 rounded-full bg-surface/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink shadow-xs hover:bg-surface"
                          >
                            {isGroupExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                            <span>{isGroupExpanded ? (isZh ? "收起" : "Fold") : isZh ? "展开" : "Expand"}</span>
                          </button>
                        )}
                        <span className={cx("rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold", tone.badge)}>
                          {formatNumber(members.length)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      {(boundGroup?.description || node.config.note) && (
                        <p className="line-clamp-2 text-[11px] leading-snug text-ink-2">{boundGroup?.description || node.config.note}</p>
                      )}

                      {activeOrder && (
                        <div className="flex items-center gap-1 rounded bg-attention-soft/70 px-2 py-0.5 text-[10px] font-medium text-attention-ink">
                          <Globe className="size-3 shrink-0" />
                          <span className="truncate">
                            {activeOrder.orderCode}: {activeOrder.title}
                          </span>
                        </div>
                      )}

                      {boundGroup ? (
                        <div className="flex flex-wrap gap-1">
                          {members.length === 0 ? (
                            <span className="text-[11px] italic text-ink-3">
                              {isZh ? "暂无成员 — 可直接把员工卡片拖进这里" : t("Chưa có thành viên — bấm + Thành viên")}
                            </span>
                          ) : (
                            members.slice(0, 6).map((emp) => {
                              const isLeader = emp.id === boundGroup.leaderId;
                              return (
                                <button
                                  key={emp.id}
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    onOpenEmployeeChat(emp.id);
                                  }}
                                  title={t("Bấm để mở chat riêng với {name}", { name: emp.name })}
                                  className={cx(
                                    "inline-flex max-w-[132px] items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] transition-colors hover:border-accent",
                                    isLeader ? "border-amber-500/45 bg-amber-500/10 text-ink" : "border-line bg-surface text-ink-2",
                                  )}
                                >
                                  <EmployeeAvatar avatar={emp.avatar} size={18} />
                                  <span className="truncate font-medium">{emp.name}</span>
                                  {isLeader && <Crown className="size-3 shrink-0 text-amber-600" />}
                                </button>
                              );
                            })
                          )}
                          {members.length > 6 && (
                            <span className="rounded-full bg-ink/8 px-1.5 py-0.5 text-[10px] text-ink-2">+{members.length - 6}</span>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onInspectNode(node.id);
                          }}
                          className="rounded-md border border-dashed border-accent/55 bg-accent-soft/40 px-2 py-1.5 text-left text-[11px] font-medium text-accent-ink hover:bg-accent-soft"
                        >
                          {t("Chưa gắn nhóm thực tế — bấm để gắn hoặc tạo nhóm")}
                        </button>
                      )}

                      <div className="flex items-center gap-1 border-t border-line/60 pt-1.5">
                        {boundGroup ? (
                          <>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onOpenGroupChat(boundGroup.id, "chat");
                              }}
                              className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded bg-accent/12 px-2 text-[11px] font-medium text-accent-ink hover:bg-accent/20"
                            >
                              <MessagesSquare className="size-3" />
                              <span>{t("Chat nhóm")}</span>
                            </button>
                            {members.length > 0 && onRecallGroupMembers && undockedCount > 0 && isGroupExpanded && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  onRecallGroupMembers(node);
                                }}
                                className="inline-flex h-6 items-center gap-1 rounded bg-emerald-500/15 px-1.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                                title={isZh ? "把拖在画布外面的组员全部整齐归队到群组下方" : "Snap all floating members back neatly under this group"}
                              >
                                <span>{isZh ? "归队" : "Dock"}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onQuickAddGroupMembers(boundGroup);
                              }}
                              className="inline-flex h-6 items-center gap-1 rounded bg-ink/6 px-2 text-[11px] text-ink-2 hover:bg-ink/12 hover:text-ink"
                              title={t("Thêm hoặc đổi thành viên")}
                            >
                              <UserPlus className="size-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                onOpenGroupKnowledge(boundGroup.id);
                              }}
                              className="inline-flex h-6 items-center gap-1 rounded bg-ink/6 px-2 text-[11px] text-ink-2 hover:bg-ink/12 hover:text-ink"
                              title={t("Kiến thức nhóm")}
                            >
                              <BookOpen className="size-3" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onInspectNode(node.id);
                            }}
                            className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded bg-ink/6 px-2 text-[11px] text-ink-2 hover:bg-ink/12 hover:text-ink"
                          >
                            <Settings2 className="size-3" />
                            <span>{t("Cấu hình nút")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              if (node.kind === "employee") {
                const memberOfGroups = boundEmp ? (groupsByEmpId.get(boundEmp.id) ?? []) : [];
                const isFloatingMember = !node.parentNodeId && memberOfGroups.length > 0;
                const isZh = getLocale() === "zh";
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => (boundEmp ? onOpenEmployeeChat(boundEmp.id) : onInspectNode(node.id))}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[13px] border-2 border-sky-500/45 bg-surface/95 p-2.5 shadow-sm transition-shadow",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    {renderPort("asset")}

                    {isFloatingMember && (
                      <div className="mb-1 flex flex-wrap gap-1">
                        {memberOfGroups.slice(0, 2).map((g) => (
                          <span
                            key={g.id}
                            className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-violet-500/12 px-1.5 py-0.5 text-[9px] font-semibold text-violet-700 dark:text-violet-300"
                            title={isZh ? `仍属于「${g.name}」群组，拖回群组卡片可收纳归队` : `Member of "${g.name}" — drag onto group card to dock`}
                          >
                            <Users className="size-2.5 shrink-0" />
                            <span className="truncate">{g.name}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      {boundEmp ? (
                        <EmployeeAvatar avatar={boundEmp.avatar} size={30} />
                      ) : (
                        <div className="flex size-8 items-center justify-center rounded-full bg-sky-500/15 text-sky-600">
                          <UserPlus className="size-4" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{boundEmp?.name ?? node.title}</div>
                        <div className="truncate font-mono text-[10px] text-ink-2">
                          {boundEmp ? `@${boundEmp.handle}` : t("Chưa gắn nhân viên")}
                        </div>
                      </div>
                      {boundEmp && (
                        <span
                          className={cx(
                            "size-2 shrink-0 rounded-full",
                            boundEmp.status === "working"
                              ? "animate-pulse bg-accent"
                              : boundEmp.status === "needs_account"
                                ? "bg-attention"
                                : "bg-ok",
                          )}
                        />
                      )}
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-1 border-t border-line/60 pt-1.5">
                      <span className="truncate text-[10px] text-ink-3">
                        {boundEmp
                          ? boundEmp.description || (boundEmp.accountAlias ? boundEmp.accountAlias : t("Chưa gắn"))
                          : node.config.note || t("Nhấp đúp để gắn nhân viên")}
                      </span>
                      {boundEmp && (
                        boundEmp.accountId ? (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenEmployeeChat(boundEmp.id);
                            }}
                            className="inline-flex h-5 shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 text-[10px] font-medium text-sky-700 hover:bg-sky-500/25 dark:text-sky-300"
                          >
                            <MessageSquare className="size-2.5" />
                            <span>{t("Chat")}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onInspectNode(node.id);
                            }}
                            className="inline-flex h-5 shrink-0 items-center gap-1 rounded bg-emerald-500/18 px-1.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-500/28 dark:text-emerald-200"
                            title={t("Chọn từ toàn bộ Kho tài khoản Muse để gắn cho nhân viên này")}
                          >
                            <KeyRound className="size-2.5" />
                            <span>{t("Gắn tài khoản")}</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              }

              if (node.kind === "input") {
                const src = (node.config.sourceType ?? "manual") as WorkflowInputSource;
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[13px] border-2 border-emerald-600/50 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        {src === "portal" ? <Globe className="size-4" /> : src === "webhook" ? <Webhook className="size-4" /> : <LogIn className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                        <div className="text-[10px] font-medium text-emerald-700 dark:text-emerald-300">{t(INPUT_SOURCE_LABEL[src])}</div>
                      </div>
                    </div>
                    <p className="mt-1.5 truncate text-[10px] text-ink-2">
                      {node.config.endpoint || node.config.scheduleCron || node.config.note || t("Kéo cổng phải để cấp yêu cầu cho nhóm")}
                    </p>
                  </div>
                );
              }

              if (node.kind === "output") {
                const target = (node.config.targetType ?? "review_gate") as WorkflowOutputTarget;
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[13px] border-2 border-amber-600/50 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300">
                        {target === "local_dir" ? <FolderOpen className="size-4" /> : <LogOut className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                        <div className="text-[10px] font-medium text-amber-700 dark:text-amber-300">{t(OUTPUT_TARGET_LABEL[target])}</div>
                      </div>
                    </div>
                    <p className="mt-1.5 truncate text-[10px] text-ink-2">
                      {node.config.localPath || node.config.webhookUrl || node.config.note || t("Nhận kết quả từ nhóm hoặc trả về đầu nguồn")}
                    </p>
                  </div>
                );
              }

              if (node.kind === "asset") {
                const ak = (node.config.assetKind ?? "skill") as WorkflowAssetKind;
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[13px] border-2 border-dashed border-violet-500/55 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("asset_out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-700 dark:text-violet-300">
                        {ak === "local_dir" ? <FolderOpen className="size-4" /> : ak === "doc" ? <FileText className="size-4" /> : <Sparkles className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                        <div className="text-[10px] font-medium text-violet-700 dark:text-violet-300">{t(ASSET_KIND_LABEL[ak])}</div>
                      </div>
                    </div>
                    <p className="mt-1.5 truncate text-[10px] text-ink-2">
                      {ak === "local_dir"
                        ? node.config.localPath || t("Chưa chọn thư mục — nhấp đúp để chọn")
                        : node.config.slug || node.config.content?.slice(0, 60) || t("Kéo chấm tím bên dưới để gắn vào nhóm")}
                    </p>
                    {onSyncAsset && (
                      <div className="mt-1.5 flex items-center justify-end border-t border-line/60 pt-1">
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSyncAsset(node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-violet-500/15 px-1.5 text-[10px] font-medium text-violet-700 hover:bg-violet-500/25 dark:text-violet-300"
                        >
                          <RefreshCw className="size-2.5" />
                          <span>{t("Đồng bộ vào nhóm")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              }

              if (node.kind === "tool") {
                const prov = (node.config.provider ?? "arena_ai") as WorkflowToolProvider;
                const runSt = nodeRunStatus?.get(node.id);
                const isBrowserComp = isBrowserComponentNode(node);
                const snap = browserSnapshots?.get(node.id);
                const displayUrl = sanitizeUrlForAiContext(snap?.url || node.config.toolWebUrl || DEFAULT_TOOL_WEB_URL[prov] || "");
                const hostLabel = (() => {
                  try {
                    return displayUrl ? new URL(displayUrl).host : "";
                  } catch {
                    return "";
                  }
                })();
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[13px] border-2 border-cyan-600/55 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                      runSt === "running" && "ring-2 ring-sky-500",
                      runSt === "waiting_review" && "ring-2 ring-amber-500",
                      runSt === "failed" && "ring-2 ring-danger",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    {renderPort("asset_out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-700 dark:text-cyan-300">
                        {isBrowserComp ? <Globe className="size-4" /> : <Cpu className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-bold text-ink">{node.title}</span>
                          {snap?.isOpen && (
                            <span
                              className="size-2 shrink-0 rounded-full bg-emerald-500"
                              title={t("Cửa sổ trình duyệt đang mở")}
                            />
                          )}
                        </div>
                        <div className="truncate text-[10px] font-medium text-cyan-700 dark:text-cyan-300">
                          {node.config.accountLabel
                            ? `${t(TOOL_PROVIDER_LABEL[prov])} · ${node.config.accountLabel}`
                            : t(TOOL_PROVIDER_LABEL[prov])}
                        </div>
                      </div>
                      {runSt && (
                        <span
                          className={cx(
                            "size-2 shrink-0 rounded-full",
                            runSt === "running"
                              ? "animate-pulse bg-sky-500"
                              : runSt === "waiting_review"
                                ? "bg-amber-500"
                                : runSt === "failed"
                                  ? "bg-danger"
                                  : "bg-ok",
                          )}
                        />
                      )}
                    </div>
                    <p className="mt-1 truncate text-[10px] text-ink-2">
                      {isBrowserComp
                        ? hostLabel || node.config.capabilityNote || node.config.note || t("Kéo cổng dưới để gắn cho nhân viên Muse")
                        : node.config.model || node.config.baseUrl || node.config.note || t("Nhấp đúp để gắn khoá API / cầu nối")}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-1 border-t border-line/60 pt-1">
                      <span className="inline-flex items-center gap-1 text-[10px] text-ink-3">
                        {isBrowserComp ? <Globe className="size-2.5" /> : <KeyRound className="size-2.5" />}
                        <span>
                          {node.config.browserMode === "local_browser_cdp"
                            ? `CDP :${node.config.cdpPort ?? 9222}`
                            : node.config.browserMode === "builtin_session" || isBrowserComp
                              ? snap?.isOpen
                                ? t("Cửa sổ đang mở")
                                : t("Giữ Cookie")
                              : node.config.hasSecret
                                ? t("Đã lưu khoá")
                                : node.config.aspectRatio || "9:16"}
                        </span>
                      </span>
                      <div className="flex items-center gap-1">
                        {isBrowserComp && onOpenToolBrowser && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              onOpenToolBrowser(node);
                            }}
                            className="inline-flex h-5 items-center gap-1 rounded bg-emerald-500/15 px-1.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                            title={t("Mở cửa sổ trình duyệt đã lưu phiên đăng nhập của thành phần này")}
                          >
                            <Globe className="size-2.5" />
                            <span>{t("Mở web")}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onInspectNode(node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-cyan-500/15 px-1.5 text-[10px] font-medium text-cyan-700 hover:bg-cyan-500/25 dark:text-cyan-300"
                        >
                          <Settings2 className="size-2.5" />
                          <span>{t("Cấu hình")}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              if (node.kind === "idea") {
                const isZh = getLocale() === "zh";
                const ic = (node.config.ideaColor ?? "amber") as WorkflowIdeaColor;
                const st = (node.config.ideaStage ?? "spark") as WorkflowIdeaStage;
                const isSticky = Boolean(node.config.stickyMode);
                const sty = IDEA_COLOR_STYLE[ic] ?? IDEA_COLOR_STYLE.amber;
                const childTotal = ideaChildCount.get(node.id) ?? 0;
                const depth = ideaDepthMap.get(node.id) ?? 0;
                const showLevelBadge = depth > 0 || childTotal > 0;
                const levelLabel =
                  depth === 0
                    ? isZh ? "中心主题" : "Root"
                    : depth === 1
                      ? isZh ? "一级" : "L1"
                      : depth === 2
                        ? isZh ? "二级" : "L2"
                        : isZh ? `${depth}级` : `L${depth}`;
                const levelBadgeCls =
                  depth === 0
                    ? "bg-accent-soft text-accent-ink"
                    : depth === 1
                      ? "bg-sky-500/18 text-sky-800 dark:text-sky-200"
                      : depth === 2
                        ? "bg-violet-500/18 text-violet-800 dark:text-violet-200"
                        : "bg-ink/10 text-ink-2";
                const hiddenCount = collapsedCounts.get(node.id) ?? 0;
                const isCollapsed = !!node.config.collapsed && hiddenCount > 0;
                const atts: WorkflowNodeAttachment[] = node.config.attachments ?? [];
                const sourceHost = (() => {
                  if (!node.config.sourceUrl) return "";
                  try {
                    return new URL(node.config.sourceUrl).hostname.replace(/^www\./, "");
                  } catch {
                    return "";
                  }
                })();
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: node.w, minHeight: atts.length > 0 ? Math.max(node.h, 178) : node.h }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={() => onInspectNode(node.id)}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between border-2 p-2.5 shadow-sm transition-shadow",
                      isSticky ? "rounded-[6px] border-dashed pt-3 shadow-md" : "rounded-[14px]",
                      sty.border,
                      sty.bg,
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {isSticky && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute -top-2 left-1/2 h-3.5 w-14 -translate-x-1/2 rounded-sm bg-amber-300/65 shadow-xs dark:bg-amber-400/35"
                      />
                    )}
                    {renderPort("in")}
                    {renderPort("out")}
                    <div className="flex items-start gap-2">
                      <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-lg", sty.iconBg)}>
                        {atts.length > 0 ? <ImageIcon className="size-4" /> : isSticky ? <StickyNote className="size-4" /> : <Lightbulb className="size-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-xs font-bold leading-snug text-ink">{node.title}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          {showLevelBadge && (
                            <span className={cx("inline-block rounded px-1.5 py-0.5 text-[9px] font-bold", levelBadgeCls)}>
                              {levelLabel}
                            </span>
                          )}
                          <span className={cx("inline-block rounded px-1.5 py-0.5 text-[9px] font-semibold", sty.badge)}>
                            {isSticky ? (isZh ? "便签" : "Sticky") : t(IDEA_STAGE_LABEL[st])}
                          </span>
                          {atts.length > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-800 dark:text-emerald-200">
                              <ImageIcon className="size-2.5" />
                              {atts.length}
                            </span>
                          )}
                          {sourceHost && (
                            <span className="max-w-[96px] truncate rounded bg-ink/8 px-1 py-0.5 text-[9px] text-ink-2">
                              {sourceHost}
                            </span>
                          )}
                        </div>
                      </div>
                      {childTotal > 0 && onToggleIdeaCollapse && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onToggleIdeaCollapse(node);
                          }}
                          title={isCollapsed ? t("Mở nhánh đã gập") : t("Gập các nhánh con")}
                          className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded bg-ink/10 px-1 text-[10px] font-medium text-ink hover:bg-ink/20"
                        >
                          {isCollapsed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
                          {isCollapsed && <span>+{hiddenCount}</span>}
                        </button>
                      )}
                    </div>

                    {atts.length === 1 ? (
                      <div className="mt-1.5 overflow-hidden rounded-lg border border-line/70 bg-black/5">
                        <img
                          src={`muse-media://ref/${atts[0]!.refId}`}
                          alt={atts[0]!.name}
                          draggable={false}
                          className="h-24 w-full object-cover"
                        />
                      </div>
                    ) : atts.length > 1 ? (
                      <div className="mt-1.5 grid grid-cols-2 gap-1">
                        {atts.slice(0, 4).map((att, idx) => (
                          <div key={att.refId} className="relative overflow-hidden rounded-md border border-line/70 bg-black/5">
                            <img
                              src={`muse-media://ref/${att.refId}`}
                              alt={att.name}
                              draggable={false}
                              className="h-12 w-full object-cover"
                            />
                            {idx === 3 && atts.length > 4 && (
                              <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-[11px] font-bold text-white">
                                +{atts.length - 4}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {(node.config.note?.trim() || atts.length === 0) && (
                      <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[10px] leading-relaxed text-ink-2">
                        {node.config.note?.trim() || t("Nhấp đúp ghi chú · Ctrl+V dán ảnh / bảng · Tab thêm nhánh con")}
                      </p>
                    )}

                    <div className="mt-1.5 flex items-center justify-between gap-1 border-t border-line/60 pt-1">
                      {onSpawnIdeaChild && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSpawnIdeaChild(node.id);
                          }}
                          className="inline-flex h-5 items-center gap-0.5 rounded bg-ink/8 px-1.5 text-[10px] font-medium text-ink hover:bg-ink/15"
                          title={t("Thêm nhánh ý tưởng con (Tab)")}
                        >
                          <Plus className="size-2.5" />
                          <span>{t("Nhánh (Tab)")}</span>
                        </button>
                      )}
                      {onSendMindMapToMuse ? (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSendMindMapToMuse("branch", node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-sky-500/18 px-1.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-500/28 dark:text-sky-200"
                          title={t("Gói ý tưởng và tất cả ảnh trong nhánh này gửi thẳng vào Muse cho nhân viên/nhóm làm việc")}
                        >
                          <Send className="size-2.5" />
                          <span>{t("Nhập Muse")}</span>
                        </button>
                      ) : onSendIdeaToDirectChat ? (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSendIdeaToDirectChat(node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-sky-500/15 px-1.5 text-[10px] font-medium text-sky-700 hover:bg-sky-500/25 dark:text-sky-300"
                          title={t("Mang cả nhánh ý tưởng này chat trực tiếp với AI")}
                        >
                          <Send className="size-2.5" />
                          <span>{t("Hỏi AI")}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              }

              if (node.kind === "doc") {
                const isZh = getLocale() === "zh";
                const dd = node.config.docData ?? defaultDocData(isZh);
                const previewLines = dd.body
                  .split("\n")
                  .map((l) => l.replace(/^#+\s+/, "").trim())
                  .filter(Boolean)
                  .slice(0, 4);
                const hasCloud = Boolean(dd.googleUrl || node.config.sourceUrl);
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: Math.max(node.w, 276), minHeight: Math.max(node.h, 168) }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (onOpenDoc) onOpenDoc(node);
                      else onInspectNode(node.id);
                    }}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[14px] border-2 border-blue-500/55 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-blue-500/15 text-blue-700 dark:text-blue-300">
                        <FileText className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                        <div className="flex items-center gap-1.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                          <span>{isZh ? "Google 文档笔记" : "Google Doc"}</span>
                          {hasCloud && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-blue-500/15 px-1 py-0.2 text-[9px]">
                              <ExternalLink className="size-2.5" />
                              {isZh ? "已连云端" : "Cloud"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 rounded-lg border border-line/70 bg-canvas/60 px-2.5 py-2 text-[10px] leading-relaxed text-ink-2">
                      {previewLines.length > 0 ? (
                        previewLines.map((line, i) => (
                          <div key={i} className="truncate">
                            {line}
                          </div>
                        ))
                      ) : (
                        <div className="text-ink-3">{isZh ? "双击打开白纸文档编辑或语音听写..." : "Double-click to write or dictate..."}</div>
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (onOpenDoc) onOpenDoc(node);
                          else onInspectNode(node.id);
                        }}
                        className="inline-flex h-5 items-center gap-1 rounded bg-blue-500/15 px-1.5 text-[10px] font-medium text-blue-800 hover:bg-blue-500/25 dark:text-blue-200"
                      >
                        <FileText className="size-2.5" />
                        <span>{isZh ? "打开文档" : "Open Doc"}</span>
                      </button>
                      {onSendMindMapToMuse && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSendMindMapToMuse("branch", node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-sky-500/18 px-1.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-500/28 dark:text-sky-200"
                        >
                          <Send className="size-2.5" />
                          <span>{isZh ? "发给 Muse" : "Send Muse"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              if (node.kind === "table") {
                const isZh = getLocale() === "zh";
                const td = node.config.tableData ?? defaultTableData(isZh);
                const previewCols = td.columns.slice(0, 4);
                const previewRows = td.rows.slice(0, 4);
                const hasCloud = Boolean(node.config.sourceUrl);
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: Math.max(node.w, 300), minHeight: Math.max(node.h, 176) }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (onOpenSheet) onOpenSheet(node);
                      else onInspectNode(node.id);
                    }}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[14px] border-2 border-teal-500/55 bg-surface/95 p-2.5 shadow-sm",
                      selected && "ring-2 ring-accent shadow-md",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-teal-500/15 text-teal-700 dark:text-teal-300">
                        <FileSpreadsheet className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                        <div className="flex items-center gap-1.5 text-[10px] font-medium text-teal-700 dark:text-teal-300">
                          <span>
                            {isZh
                              ? `Google 表格 · ${td.rows.length} 行 · ${td.columns.length} 列`
                              : `Sheet · ${td.rows.length} rows · ${td.columns.length} cols`}
                          </span>
                          {hasCloud && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 text-[9px]">
                              <ExternalLink className="size-2.5" />
                              {isZh ? "云端" : "Cloud"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 overflow-hidden rounded-lg border border-line/80 bg-ink/3 text-[10px]">
                      <table className="w-full table-fixed border-collapse">
                        <thead>
                          <tr className="bg-teal-500/10 text-ink">
                            {previewCols.map((c, idx) => (
                              <th key={idx} className="truncate border-b border-r border-line/60 px-1.5 py-1 text-left font-semibold last:border-r-0">
                                {c}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {previewRows.map((r, rIdx) => (
                            <tr key={rIdx} className="border-b border-line/40 last:border-b-0">
                              {previewCols.map((_c, cIdx) => (
                                <td key={cIdx} className="truncate border-r border-line/40 px-1.5 py-1 text-ink-2 last:border-r-0">
                                  {r[cIdx] || "—"}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (onOpenSheet) onOpenSheet(node);
                          else onInspectNode(node.id);
                        }}
                        className="inline-flex h-5 items-center gap-1 rounded bg-teal-500/15 px-1.5 text-[10px] font-medium text-teal-800 hover:bg-teal-500/25 dark:text-teal-200"
                      >
                        <FileSpreadsheet className="size-2.5" />
                        <span>{isZh ? "大窗编辑表格" : "Open Sheet"}</span>
                      </button>
                      {onSendMindMapToMuse && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSendMindMapToMuse("branch", node.id);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded bg-sky-500/18 px-1.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-500/28 dark:text-sky-200"
                        >
                          <Send className="size-2.5" />
                          <span>{isZh ? "发给 Muse" : "Send Muse"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              if (node.kind === "board") {
                const isZh = getLocale() === "zh";
                const bd = node.config.boardData ?? defaultBoardData("dark");
                const imgs = bd.images ?? [];
                const notes = bd.notes ?? [];
                const previewImgs = imgs.slice(0, 4);
                const firstNote = notes.find((n) => n.text.trim().length > 0)?.text.trim() ?? "";
                return (
                  <div
                    key={node.id}
                    data-wf-node
                    style={{ left: node.x, top: node.y, width: Math.max(node.w, 296), minHeight: Math.max(node.h, 206) }}
                    onMouseDown={(e) => startNodeDrag(e, node)}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (onOpenBoard) onOpenBoard(node.id);
                      else onInspectNode(node.id);
                    }}
                    onContextMenu={(e) => openNodeMenu(e, node)}
                    className={cx(
                      "absolute flex flex-col justify-between rounded-[14px] border-2 border-indigo-500/60 bg-slate-900/95 p-2.5 text-white shadow-md",
                      selected && "ring-2 ring-accent shadow-xl",
                    )}
                  >
                    {renderPort("in")}
                    {renderPort("out")}
                    <div className="flex items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/25 text-indigo-300">
                        <LayoutGrid className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-white">{node.title}</div>
                        <div className="text-[10px] text-indigo-200/80">
                          {isZh
                            ? `PureRef 图片板 · ${imgs.length} 图 · ${notes.length} 便签`
                            : `PureRef Board · ${imgs.length} imgs · ${notes.length} notes`}
                        </div>
                      </div>
                    </div>

                    {/* PureRef Dark Collage Preview Grid */}
                    <div
                      onClick={(ev) => {
                        if (ev.detail === 2 && onOpenBoard) {
                          ev.stopPropagation();
                          onOpenBoard(node.id);
                        }
                      }}
                      className="mt-2 overflow-hidden rounded-lg border border-white/10 bg-[#14161a] p-1.5"
                    >
                      {previewImgs.length > 0 ? (
                        <div className={cx("grid gap-1", previewImgs.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
                          {previewImgs.map((im, idx) => (
                            <div key={im.id} className="relative h-16 overflow-hidden rounded bg-black/40">
                              <img
                                src={`muse-media://ref/${im.refId}`}
                                alt={im.name}
                                draggable={false}
                                className="size-full object-cover"
                              />
                              {idx === previewImgs.length - 1 && imgs.length > previewImgs.length && (
                                <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-xs font-bold text-white">
                                  +{imgs.length - previewImgs.length}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="flex h-20 flex-col items-center justify-center gap-1 text-center text-[10px] text-white/55">
                          <ImageIcon className="size-4 text-indigo-300/80" />
                          <span>{isZh ? "双击进入放图与写思路" : "Double-click to open moodboard"}</span>
                        </div>
                      )}
                      {firstNote && (
                        <p className="mt-1.5 line-clamp-2 rounded bg-amber-300/15 px-1.5 py-1 text-[10px] text-amber-200">
                          {firstNote}
                        </p>
                      )}
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (onOpenBoard) onOpenBoard(node.id);
                          else onInspectNode(node.id);
                        }}
                        className="inline-flex h-6 items-center gap-1 rounded-md bg-indigo-500 px-2 text-[10px] font-semibold text-white hover:bg-indigo-400"
                      >
                        <Maximize2 className="size-3" />
                        <span>{isZh ? "进入图片板" : "Open Board"}</span>
                      </button>
                      {onSendMindMapToMuse && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSendMindMapToMuse("branch", node.id);
                          }}
                          className="inline-flex h-6 items-center gap-1 rounded-md bg-sky-500/25 px-2 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/35"
                        >
                          <Send className="size-2.5" />
                          <span>{isZh ? "发给 AI 看" : "Share w/ AI"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              // Router node
              return (
                <div
                  key={node.id}
                  data-wf-node
                  style={{ left: node.x, top: node.y, width: node.w, minHeight: node.h }}
                  onMouseDown={(e) => startNodeDrag(e, node)}
                  onDoubleClick={() => onInspectNode(node.id)}
                  onContextMenu={(e) => openNodeMenu(e, node)}
                  className={cx(
                    "absolute flex flex-col justify-between rounded-[13px] border-2 border-indigo-500/50 bg-surface/95 p-2.5 shadow-sm",
                    selected && "ring-2 ring-accent shadow-md",
                  )}
                >
                  {renderPort("in")}
                  {renderPort("out")}
                  <div className="flex items-center gap-2">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                      <GitBranch className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-ink">{node.title}</div>
                      <div className="text-[10px] font-medium text-indigo-700 dark:text-indigo-300">{t("Phân nhánh điều kiện")}</div>
                    </div>
                  </div>
                  <p className="mt-1.5 truncate text-[10px] text-ink-2">
                    {node.config.note || t("Nối nhiều tuyến đầu ra theo từ khoá điều kiện")}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bottom-left Fusion Hint Pill */}
        <div className="pointer-events-none sticky bottom-2 left-3 inline-flex items-center gap-2 rounded-full border border-line bg-surface/90 px-3 py-1 text-[11px] text-ink-2 shadow-xs backdrop-blur">
          <span>{t("Nhấp đúp tạo ý tưởng · Tab mọc nhánh con · Enter thêm nhánh ngang · Chuột phải gọi AI · Kéo chấm cổng nối dây · Space + kéo di chuyển")}</span>
        </div>
      </div>

      {/* Game-Style Collapsible Minimap (Bottom-Right Corner) */}
      <div className="pointer-events-auto absolute bottom-3 right-3 z-20 flex flex-col items-end">
        {showMinimap ? (
          <div className="glass-strong w-[232px] overflow-hidden rounded-xl border border-line-strong shadow-xl">
            <div className="flex items-center justify-between gap-1 border-b border-line/80 bg-surface/80 px-2.5 py-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
                <MapIcon className="size-3.5 text-accent-ink" aria-hidden />
                <span>{getLocale() === "zh" ? "导图小地图" : "Minimap"}</span>
                <span className="rounded-full bg-ink/8 px-1.5 py-0.2 font-mono text-[10px] font-medium text-ink-2">
                  {formatNumber(liveNodes.length)}
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={fitToView}
                  title={getLocale() === "zh" ? "居中总览全部节点" : "Fit all nodes in view"}
                  className="flex size-6 items-center justify-center rounded-md text-ink-2 hover:bg-ink/8 hover:text-ink"
                >
                  <Crosshair className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={toggleMinimap}
                  title={getLocale() === "zh" ? "隐藏小地图" : "Hide minimap"}
                  className="flex size-6 items-center justify-center rounded-md text-ink-2 hover:bg-ink/8 hover:text-ink"
                >
                  <EyeOff className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>

            <div className="bg-canvas-deep/75 p-2">
              <svg
                ref={minimapSvgRef}
                width={minimap.mapW}
                height={minimap.mapH}
                viewBox={`0 0 ${minimap.mapW} ${minimap.mapH}`}
                role="application"
                aria-label={getLocale() === "zh" ? "思维导图小地图（点击或拖动快速定位）" : "Mind-map minimap (click or drag to pan)"}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  minimapDraggingRef.current = true;
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  panCanvasFromMinimapClient(e.clientX, e.clientY);
                }}
                onPointerMove={(e) => {
                  if (!minimapDraggingRef.current) return;
                  e.stopPropagation();
                  panCanvasFromMinimapClient(e.clientX, e.clientY);
                }}
                onPointerUp={(e) => {
                  minimapDraggingRef.current = false;
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                }}
                onPointerCancel={() => {
                  minimapDraggingRef.current = false;
                }}
                className="block cursor-crosshair rounded-lg border border-line bg-surface/85 shadow-inner"
              >
                {/* Subtle radar crosshair lines */}
                <line
                  x1={minimap.worldRect.x}
                  y1={minimap.worldRect.y + minimap.worldRect.h / 2}
                  x2={minimap.worldRect.x + minimap.worldRect.w}
                  y2={minimap.worldRect.y + minimap.worldRect.h / 2}
                  stroke="currentColor"
                  strokeOpacity={0.07}
                  strokeDasharray="2 3"
                />
                <line
                  x1={minimap.worldRect.x + minimap.worldRect.w / 2}
                  y1={minimap.worldRect.y}
                  x2={minimap.worldRect.x + minimap.worldRect.w / 2}
                  y2={minimap.worldRect.y + minimap.worldRect.h}
                  stroke="currentColor"
                  strokeOpacity={0.07}
                  strokeDasharray="2 3"
                />

                {/* Edge connections */}
                {graph.edges.map((edge) => {
                  const a = nodeMap.get(edge.fromNodeId);
                  const b = nodeMap.get(edge.toNodeId);
                  if (!a || !b) return null;
                  const x1 = minimap.offsetX + (a.x + a.w / 2 - minimap.worldX) * minimap.scale;
                  const y1 = minimap.offsetY + (a.y + a.h / 2 - minimap.worldY) * minimap.scale;
                  const x2 = minimap.offsetX + (b.x + b.w / 2 - minimap.worldX) * minimap.scale;
                  const y2 = minimap.offsetY + (b.y + b.h / 2 - minimap.worldY) * minimap.scale;
                  return (
                    <line
                      key={`mm-e-${edge.id}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={edge.kind === "feedback" ? "#d97706" : edge.kind === "asset" ? "#7c3aed" : "#0284c7"}
                      strokeWidth={1}
                      strokeOpacity={edge.enabled ? 0.45 : 0.16}
                    />
                  );
                })}

                {/* Color-coded Node Blocks */}
                {minimap.nodes.map((mn) => {
                  const orig = nodeMap.get(mn.id);
                  if (!orig) return null;
                  const selected = selectedSet.has(mn.id);
                  const fill = minimapNodeColor(orig);
                  return (
                    <rect
                      key={`mm-n-${mn.id}`}
                      x={mn.x}
                      y={mn.y}
                      width={mn.w}
                      height={mn.h}
                      rx={1.5}
                      fill={fill}
                      fillOpacity={selected ? 1 : 0.85}
                      stroke={selected ? "var(--color-ink)" : "transparent"}
                      strokeWidth={selected ? 1.2 : 0}
                    />
                  );
                })}

                {/* Interactive Live Camera Viewport Frame */}
                <rect
                  x={minimap.viewportRect.x}
                  y={minimap.viewportRect.y}
                  width={minimap.viewportRect.w}
                  height={minimap.viewportRect.h}
                  rx={2.5}
                  fill="var(--color-accent)"
                  fillOpacity={0.14}
                  stroke="var(--color-accent)"
                  strokeWidth={1.8}
                />
              </svg>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line/70 bg-surface/75 px-2.5 py-1 text-[10px] text-ink-2">
              <div className="flex items-center gap-2 truncate">
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-[#b4232c]" />
                  {getLocale() === "zh" ? "群组" : "Grp"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-[#0284c7]" />
                  {getLocale() === "zh" ? "员工" : "AI"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-[#f59e0b]" />
                  {getLocale() === "zh" ? "便签" : "Note"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-[#2563eb]" />
                  {getLocale() === "zh" ? "文档/表" : "Doc"}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[10px] text-ink-3">{Math.round(zoom * 100)}%</span>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={toggleMinimap}
            title={getLocale() === "zh" ? "展开右下角游戏风格小地图" : "Show minimap"}
            className="glass-strong inline-flex h-8 items-center gap-1.5 rounded-full border border-line-strong px-3 text-xs font-medium text-ink shadow-lg transition-transform hover:scale-105 hover:border-accent"
          >
            <MapIcon className="size-3.5 text-accent-ink" aria-hidden />
            <span>{getLocale() === "zh" ? "显示小地图" : "Minimap"}</span>
          </button>
        )}
      </div>

      {/* Right-Click Context Menu — Scrollable 2-level categorized menus, viewport-clamped */}
      {ctxMenu && (
        <div
          style={{ left: menuPosition.left, top: menuPosition.top, maxHeight: menuPosition.maxHeight }}
          onMouseDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          className="scroll-area fixed z-50 w-[272px] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 shadow-xl"
        >
          {ctxMenu.kind === "canvas" && (() => {
            const toggle = (key: string) => setOpenMenuSection((cur) => (cur === key ? null : key));
            const canvasPos = { x: ctxMenu.canvasX, y: ctxMenu.canvasY };
            const createBrowserPreset = (
              preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "facebook_studio" | "youtube_studio" | "web_browser",
              fallbackTitle: string,
              toolMode: "text" | "video" | "compose",
            ) => {
              setCtxMenu(null);
              if (onCreateAndPlaceBrowser) {
                onCreateAndPlaceBrowser(preset, canvasPos);
              } else {
                onCreateNode({
                  kind: "tool",
                  title: fallbackTitle,
                  x: canvasPos.x,
                  y: canvasPos.y,
                  config: {
                    provider: preset,
                    browserMode: "builtin_session",
                    toolMode,
                    toolWebUrl: DEFAULT_TOOL_WEB_URL[preset] || "https://",
                  },
                });
              }
            };
            const unplacedTotal = unplacedGroups.length + unplacedEmployees.length;
            return (
              <div className="flex flex-col gap-0.5 text-xs">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">{t("Tạo nút mới tại đây")}</div>
                <MenuBtn
                  icon={<Lightbulb className="size-3.5 text-amber-600" />}
                  label={t("Tạo nút ý tưởng phát tán cục bộ")}
                  onClick={() => {
                    onCreateNode({
                      kind: "idea",
                      title: t("Ý tưởng mới"),
                      x: canvasPos.x,
                      y: canvasPos.y,
                      config: { ideaColor: "amber", ideaStage: "spark" },
                    });
                    setCtxMenu(null);
                  }}
                />

                {/* Level-2 Category: Employees & Groups */}
                <MenuSection
                  icon={<Users className="size-3.5 text-[#b4232c]" />}
                  label={t("Nhân viên & Nhóm AI")}
                  badge={unplacedTotal > 0 ? `+${unplacedTotal}` : undefined}
                  open={openMenuSection === "canvas_team"}
                  onToggle={() => toggle("canvas_team")}
                >
                  <MenuBtn
                    icon={<UserPlus className="size-3.5 text-sky-600" />}
                    label={t("Tạo nhân viên AI mới")}
                    onClick={() => {
                      setCtxMenu(null);
                      onCreateEmployeeAt(canvasPos);
                    }}
                  />
                  <MenuBtn
                    icon={<Users className="size-3.5 text-[#b4232c]" />}
                    label={t("Tạo nhóm / phòng ban mới")}
                    onClick={() => {
                      setCtxMenu(null);
                      onCreateGroupAt(canvasPos);
                    }}
                  />
                  {unplacedTotal > 0 && (
                    <>
                      <div className="my-0.5 border-t border-line/60" />
                      <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">
                        {t("Đặt nhân viên / nhóm có sẵn ({n})", { n: formatNumber(unplacedTotal) })}
                      </div>
                      <div className="max-h-40 overflow-y-auto">
                        {unplacedGroups.map((g) => (
                          <MenuBtn
                            key={g.id}
                            icon={<Users className="size-3.5 text-ink-2" />}
                            label={g.name}
                            onClick={() => {
                              onCreateNode({ kind: "group", title: g.name, refId: g.id, x: canvasPos.x, y: canvasPos.y });
                              setCtxMenu(null);
                            }}
                          />
                        ))}
                        {unplacedEmployees.map((emp) => (
                          <MenuBtn
                            key={emp.id}
                            icon={<UserPlus className="size-3.5 text-ink-2" />}
                            label={`${emp.name} (@${emp.handle})`}
                            onClick={() => {
                              onCreateNode({ kind: "employee", title: emp.name, refId: emp.id, x: canvasPos.x, y: canvasPos.y });
                              setCtxMenu(null);
                            }}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </MenuSection>

                {/* Level-2 Category: Multi-Platform Account Pool & Browser Components */}
                <MenuSection
                  icon={<Globe className="size-3.5 text-emerald-600" />}
                  label={t("Kho tài khoản & Trình duyệt")}
                  badge={externalAccounts.length > 0 ? String(externalAccounts.length) : undefined}
                  open={openMenuSection === "canvas_browsers"}
                  onToggle={() => toggle("canvas_browsers")}
                >
                  {externalAccounts.length > 0 && (
                    <>
                      <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">
                        {t("Tài khoản đã có trong Kho ({n})", { n: formatNumber(externalAccounts.length) })}
                      </div>
                      <div className="max-h-36 overflow-y-auto">
                        {externalAccounts.map((extAcc) => (
                          <MenuBtn
                            key={extAcc.id}
                            icon={<span className={cx("size-2 rounded-full", extAcc.state === "ready" ? "bg-emerald-500" : extAcc.state === "paused" ? "bg-slate-400" : "bg-amber-500")} />}
                            label={`${extAcc.alias} · ${t(EXTERNAL_PLATFORM_META[extAcc.platform].shortLabel)}`}
                            onClick={() => {
                              setCtxMenu(null);
                              onPlaceExistingExternalAccount?.(extAcc, canvasPos);
                            }}
                          />
                        ))}
                      </div>
                      <div className="my-0.5 border-t border-line/60" />
                    </>
                  )}
                  <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">{t("Tạo mới & đồng bộ vào Kho tài khoản")}</div>
                  <MenuBtn
                    icon={<Globe className="size-3.5 text-emerald-600" />}
                    label={t("ChatGPT (Cửa sổ đăng nhập)")}
                    onClick={() => createBrowserPreset("chatgpt_web", "ChatGPT", "text")}
                  />
                  <MenuBtn
                    icon={<Film className="size-3.5 text-cyan-600" />}
                    label={t("Google Flow (Cửa sổ đăng nhập)")}
                    onClick={() => createBrowserPreset("google_flow", "Google Flow", "video")}
                  />
                  <MenuBtn
                    icon={<Film className="size-3.5 text-cyan-600" />}
                    label={t("Hedra (Hoạt hình nhân vật)")}
                    onClick={() => createBrowserPreset("hedra", "Hedra", "video")}
                  />
                  <MenuBtn
                    icon={<Film className="size-3.5 text-violet-600" />}
                    label={getLocale() === "zh" ? "Canva（视频剪辑 / 字幕 / 设计）" : "Canva (Video / Captions / Design)"}
                    onClick={() => createBrowserPreset("canva", "Canva", "video")}
                  />
                  <MenuBtn
                    icon={<Globe className="size-3.5 text-cyan-600" />}
                    label={t("Facebook / Meta Đăng bài")}
                    onClick={() => createBrowserPreset("facebook_studio", "Facebook Studio", "compose")}
                  />
                  <MenuBtn
                    icon={<Globe className="size-3.5 text-cyan-600" />}
                    label={t("YouTube Studio")}
                    onClick={() => createBrowserPreset("youtube_studio", "YouTube Studio", "compose")}
                  />
                  <MenuBtn
                    icon={<Globe className="size-3.5 text-cyan-600" />}
                    label={t("Trình duyệt web tuỳ chọn (mọi URL)")}
                    onClick={() => createBrowserPreset("web_browser", t("Thành phần trình duyệt web"), "text")}
                  />
                </MenuSection>

                {/* Level-2 Category: Input / Output & Router */}
                <MenuSection
                  icon={<GitBranch className="size-3.5 text-indigo-600" />}
                  label={t("Đầu vào · Đầu ra · Phân nhánh")}
                  open={openMenuSection === "canvas_io"}
                  onToggle={() => toggle("canvas_io")}
                >
                  <MenuBtn
                    icon={<LogIn className="size-3.5 text-emerald-600" />}
                    label={t("Cổng đầu vào (Web / API / Thủ công)")}
                    onClick={() => {
                      onCreateNode({ kind: "input", x: canvasPos.x, y: canvasPos.y, config: { sourceType: "manual" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<LogOut className="size-3.5 text-amber-600" />}
                    label={t("Cổng đầu ra (Duyệt / Lưu / Trả nguồn)")}
                    onClick={() => {
                      onCreateNode({ kind: "output", x: canvasPos.x, y: canvasPos.y, config: { targetType: "review_gate" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<GitBranch className="size-3.5 text-indigo-600" />}
                    label={t("Nút phân nhánh điều kiện")}
                    onClick={() => {
                      onCreateNode({ kind: "router", x: canvasPos.x, y: canvasPos.y });
                      setCtxMenu(null);
                    }}
                  />
                </MenuSection>

                {/* Level-2 Category: Model APIs & FFmpeg */}
                <MenuSection
                  icon={<Cpu className="size-3.5 text-cyan-600" />}
                  label={t("Phụ kiện API & Ghép video")}
                  open={openMenuSection === "canvas_api"}
                  onToggle={() => toggle("canvas_api")}
                >
                  <MenuBtn
                    icon={<Cpu className="size-3.5 text-cyan-600" />}
                    label={t("Arena AI (Đa mô hình sinh ảnh)")}
                    onClick={() => {
                      onCreateNode({ kind: "tool", title: "Arena AI", x: canvasPos.x, y: canvasPos.y, config: { provider: "arena_ai", toolMode: "image" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<Cpu className="size-3.5 text-cyan-600" />}
                    label={t("ChatGPT / OpenAI API")}
                    onClick={() => {
                      onCreateNode({ kind: "tool", title: "ChatGPT API", x: canvasPos.x, y: canvasPos.y, config: { provider: "openai_compat", toolMode: "image" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<Film className="size-3.5 text-cyan-600" />}
                    label={t("Google Colab / Flow Tạo hoạt hình")}
                    onClick={() => {
                      onCreateNode({ kind: "tool", title: "Colab / Flow Video", x: canvasPos.x, y: canvasPos.y, config: { provider: "colab_bridge", toolMode: "video" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<ExternalLink className="size-3.5 text-cyan-600" />}
                    label={t("Ghép thành phẩm FFmpeg")}
                    onClick={() => {
                      onCreateNode({ kind: "tool", title: "FFmpeg Compose", x: canvasPos.x, y: canvasPos.y, config: { provider: "ffmpeg_compose", toolMode: "compose" } });
                      setCtxMenu(null);
                    }}
                  />
                </MenuSection>

                {/* Level-2 Category: Team Assets & Knowledge */}
                <MenuSection
                  icon={<Sparkles className="size-3.5 text-violet-600" />}
                  label={t("Tài sản & Kiến thức đội nhóm")}
                  open={openMenuSection === "canvas_assets"}
                  onToggle={() => toggle("canvas_assets")}
                >
                  <MenuBtn
                    icon={<Sparkles className="size-3.5 text-violet-600" />}
                    label={t("Kho Skill (SKILL.md)")}
                    onClick={() => {
                      onCreateNode({ kind: "asset", title: t("Kho Skill"), x: canvasPos.x, y: canvasPos.y, config: { assetKind: "skill" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<FileText className="size-3.5 text-violet-600" />}
                    label={t("Tài liệu văn bản nhóm")}
                    onClick={() => {
                      onCreateNode({ kind: "asset", title: t("Tài liệu nhóm"), x: canvasPos.x, y: canvasPos.y, config: { assetKind: "doc" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<Wand2 className="size-3.5 text-violet-600" />}
                    label={t("Thẻ mẫu lệnh (Prompt)")}
                    onClick={() => {
                      onCreateNode({ kind: "asset", title: t("Thẻ mẫu lệnh"), x: canvasPos.x, y: canvasPos.y, config: { assetKind: "prompt_template" } });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<FolderOpen className="size-3.5 text-violet-600" />}
                    label={t("Thư mục tham khảo cục bộ")}
                    onClick={() => {
                      onCreateNode({ kind: "asset", title: t("Thư mục tham khảo"), x: canvasPos.x, y: canvasPos.y, config: { assetKind: "local_dir" } });
                      setCtxMenu(null);
                    }}
                  />
                  {onOpenVoiceNote && (
                    <MenuBtn
                      icon={<Mic className="size-3.5 text-rose-600" />}
                      label={getLocale() === "zh" ? "语音记灵感 / 拆成一级二级分支…" : "Voice Note / L1-L2 Tree…"}
                      onClick={() => {
                        setCtxMenu(null);
                        onOpenVoiceNote();
                      }}
                    />
                  )}
                  <MenuBtn
                    icon={<StickyNote className="size-3.5 text-amber-600" />}
                    label={getLocale() === "zh" ? "+ 新建彩色便签" : "+ New Sticky Note"}
                    onClick={() => {
                      const isZh = getLocale() === "zh";
                      onCreateNode({
                        kind: "idea",
                        title: isZh ? "新便签" : "Sticky Note",
                        x: canvasPos.x,
                        y: canvasPos.y,
                        config: { ideaColor: "amber", ideaStage: "spark", stickyMode: true },
                      });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<FileText className="size-3.5 text-blue-600" />}
                    label={getLocale() === "zh" ? "+ 新建 Google 文档笔记（大窗编辑/语音/导出 .doc）" : "+ New Google Doc Note"}
                    onClick={() => {
                      const isZh = getLocale() === "zh";
                      onCreateNode({
                        kind: "doc",
                        title: isZh ? "新建 Google 文档" : "New Google Doc",
                        x: canvasPos.x,
                        y: canvasPos.y,
                        config: { docData: defaultDocData(isZh) },
                      });
                      setCtxMenu(null);
                    }}
                  />
                  <MenuBtn
                    icon={<FileSpreadsheet className="size-3.5 text-teal-600" />}
                    label={getLocale() === "zh" ? "+ 新建 Google 表格（大窗表格/分列粘贴/导出 CSV）" : "+ New Google Sheet Node"}
                    onClick={() => {
                      const isZh = getLocale() === "zh";
                      onCreateNode({
                        kind: "table",
                        title: isZh ? "新建 Google 表格" : "New Google Sheet",
                        x: canvasPos.x,
                        y: canvasPos.y,
                        config: { tableData: defaultTableData(isZh) },
                      });
                      setCtxMenu(null);
                    }}
                  />
                  {onAutoLayoutTree && (
                    <MenuBtn
                      icon={<Network className="size-3.5 text-emerald-600" />}
                      label={getLocale() === "zh" ? "一键整理一级/二级思维导图树" : "Auto-Layout Hierarchy Tree"}
                      onClick={() => {
                        setCtxMenu(null);
                        onAutoLayoutTree();
                      }}
                    />
                  )}
                  <MenuBtn
                    icon={<LayoutGrid className="size-3.5 text-indigo-600" />}
                    label={getLocale() === "zh" ? "+ 新建 PureRef 图片灵感板（可钻入放图写思路）" : "+ New PureRef Visual Board (Drill-Down)"}
                    onClick={() => {
                      const isZh = getLocale() === "zh";
                      onCreateNode({
                        kind: "board",
                        title: isZh ? "PureRef 图片板" : "PureRef Board",
                        x: canvasPos.x,
                        y: canvasPos.y,
                        config: { boardData: defaultBoardData("dark") },
                      });
                      setCtxMenu(null);
                    }}
                  />
                  {onImportPack && (
                    <>
                      <MenuBtn
                        icon={<Package className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "打开独立灵感包 (.nmpack.zip)…" : "Open Standalone Pack (.nmpack.zip)…"}
                        onClick={() => {
                          setCtxMenu(null);
                          onImportPack("pack", canvasPos);
                        }}
                      />
                      <MenuBtn
                        icon={<FolderOpen className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "导入 PureRef / 本地图片文件夹包…" : "Import PureRef / Image Folder Pack…"}
                        onClick={() => {
                          setCtxMenu(null);
                          onImportPack("folder", canvasPos);
                        }}
                      />
                    </>
                  )}
                  {onExportPack && (
                    <MenuBtn
                      icon={<Package className="size-3.5 text-emerald-600" />}
                      label={getLocale() === "zh" ? "打包当前导图为独立灵感包 (.nmpack)…" : "Export Mind Map as .nmpack Bundle…"}
                      onClick={() => {
                        setCtxMenu(null);
                        onExportPack(selectedNodeIds.length > 0 ? selectedNodeIds : undefined);
                      }}
                    />
                  )}
                  {onPickImagePackAt && (
                    <>
                      <div className="my-0.5 border-t border-line/60" />
                      <MenuBtn
                        icon={<ImageIcon className="size-3.5 text-emerald-600" />}
                        label={t("Chọn nhiều ảnh / Bộ ảnh Pinterest…")}
                        onClick={() => {
                          setCtxMenu(null);
                          onPickImagePackAt("files", null, canvasPos);
                        }}
                      />
                      <MenuBtn
                        icon={<FolderOpen className="size-3.5 text-emerald-600" />}
                        label={t("Nhập cả thư mục ảnh tham khảo…")}
                        onClick={() => {
                          setCtxMenu(null);
                          onPickImagePackAt("folder", null, canvasPos);
                        }}
                      />
                    </>
                  )}
                  {onOpenImportMindMap && (
                    <MenuBtn
                      icon={<FileUp className="size-3.5 text-sky-600" />}
                      label={t("Nhập sơ đồ (.xmind / .mm / .opml / .md)")}
                      onClick={() => {
                        setCtxMenu(null);
                        onOpenImportMindMap();
                      }}
                    />
                  )}
                </MenuSection>

                {onOpenLibrary && (
                  <>
                    <div className="my-1 border-t border-line/70" />
                    <MenuBtn
                      icon={<Library className="size-3.5 text-accent-ink" />}
                      label={t("Mở Tổng kho (Tất cả nhân viên & mẫu)")}
                      onClick={() => {
                        onOpenLibrary();
                        setCtxMenu(null);
                      }}
                    />
                  </>
                )}
              </div>
            );
          })()}

          {ctxMenu.kind === "node" && (() => {
            const node = nodeMap.get(ctxMenu.nodeId);
            if (!node) return null;
            const boundGroup = node.kind === "group" && node.refId ? grpMap.get(node.refId) ?? null : null;
            const boundEmp = node.kind === "employee" && node.refId ? empMap.get(node.refId) ?? null : null;
            const currentMuseAcc = boundEmp?.accountId ? accounts.find((a) => a.id === boundEmp.accountId) ?? null : null;
            const musePool = boundEmp ? classifyMuseAccountsForBind(accounts, employees, Date.now(), boundEmp.id) : null;
            const toggle = (key: string) => setOpenMenuSection((cur) => (cur === key ? null : key));

            return (
              <div className="flex flex-col gap-0.5 text-xs">
                <div className="flex items-center justify-between gap-2 px-2 py-1">
                  <span className="truncate text-[11px] font-semibold text-ink">{boundGroup?.name ?? boundEmp?.name ?? node.title}</span>
                  {boundEmp && (
                    <span className={cx("shrink-0 rounded-full px-1.5 py-0.5 text-[10px]", currentMuseAcc ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300")}>
                      {currentMuseAcc ? currentMuseAcc.alias : t("Chưa gắn")}
                    </span>
                  )}
                </div>

                {node.kind === "group" && boundGroup && (
                  <>
                    <MenuBtn
                      icon={<MessagesSquare className="size-3.5 text-accent-ink" />}
                      label={t("Mở / Tạo hội thoại nhóm")}
                      onClick={() => {
                        onOpenGroupChat(boundGroup.id, "chat");
                        setCtxMenu(null);
                      }}
                    />
                    <MenuBtn
                      icon={<Play className="size-3.5 text-emerald-600" />}
                      label={t("Giao việc nhóm (Trưởng nhóm điều phối)")}
                      onClick={() => {
                        onOpenGroupChat(boundGroup.id, "task");
                        setCtxMenu(null);
                      }}
                    />
                    <MenuBtn
                      icon={<BookOpen className="size-3.5 text-violet-600" />}
                      label={t("Kiến thức & ghi chú nhóm")}
                      onClick={() => {
                        onOpenGroupKnowledge(boundGroup.id);
                        setCtxMenu(null);
                      }}
                    />
                    <MenuBtn
                      icon={<UserPlus className="size-3.5 text-sky-600" />}
                      label={t("Quản lý thành viên & trưởng nhóm")}
                      onClick={() => {
                        onQuickAddGroupMembers(boundGroup);
                        setCtxMenu(null);
                      }}
                    />
                    {onApproveGroupNode && (
                      <MenuBtn
                        icon={<CheckCheck className="size-3.5 text-emerald-600" />}
                        label={t("Phê duyệt toàn nhóm (Tuỳ chọn & Cổng duyệt)")}
                        onClick={() => {
                          onApproveGroupNode(boundGroup.id, node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {boundGroup.memberIds.length > 1 && (
                      <MenuSection
                        icon={<Crown className="size-3.5 text-amber-600" />}
                        label={t("Đổi trưởng nhóm")}
                        badge={String(boundGroup.memberIds.length)}
                        open={openMenuSection === "grp_leader"}
                        onToggle={() => toggle("grp_leader")}
                      >
                        <div className="max-h-36 overflow-y-auto">
                          {boundGroup.memberIds.map((mid) => {
                            const m = empMap.get(mid);
                            if (!m || m.id === boundGroup.leaderId) return null;
                            return (
                              <MenuBtn
                                key={mid}
                                icon={<Crown className="size-3.5 text-amber-600" />}
                                label={t("Chọn {name} làm trưởng nhóm", { name: m.name })}
                                onClick={() => {
                                  onSetGroupLeader(boundGroup, m.id);
                                  setCtxMenu(null);
                                }}
                              />
                            );
                          })}
                        </div>
                      </MenuSection>
                    )}
                  </>
                )}

                {node.kind === "employee" && (
                  <>
                    {boundEmp && (
                      <>
                        <MenuBtn
                          icon={<MessageSquare className="size-3.5 text-sky-600" />}
                          label={t("Chat riêng ngay trên sơ đồ")}
                          onClick={() => {
                            onOpenEmployeeChat(boundEmp.id);
                            setCtxMenu(null);
                          }}
                        />

                        {/* Level-2 Category: Muse Account Binding & Control (Full Pool, NO truncation!) */}
                        <MenuSection
                          icon={<KeyRound className="size-3.5 text-emerald-600" />}
                          label={boundEmp.accountId ? t("Tài khoản Muse (Đổi / Điều khiển)") : t("Gắn / Đăng nhập tài khoản Muse")}
                          badge={musePool ? String(musePool.ready.length + musePool.needsLogin.length) : undefined}
                          open={openMenuSection === "emp_muse"}
                          onToggle={() => toggle("emp_muse")}
                        >
                          {onLoginNewAccountForEmployee && (
                            <MenuBtn
                              icon={<Plus className="size-3.5 text-emerald-600" />}
                              label={boundEmp.accountId ? t("Đăng nhập tài khoản Muse mới (đổi)") : t("Đăng nhập tài khoản Muse mới & gắn")}
                              onClick={() => {
                                onLoginNewAccountForEmployee(boundEmp);
                                setCtxMenu(null);
                              }}
                            />
                          )}
                          {boundEmp.accountId && onControlAccount && (
                            <MenuBtn
                              icon={<MonitorPlay className="size-3.5 text-emerald-600" />}
                              label={t("Điều khiển cửa sổ Muse")}
                              onClick={() => {
                                onControlAccount(boundEmp.accountId!);
                                setCtxMenu(null);
                              }}
                            />
                          )}
                          {boundEmp.accountId && onReloginAccount && (
                            <MenuBtn
                              icon={<KeyRound className="size-3.5 text-amber-600" />}
                              label={t("Đăng nhập lại tài khoản Muse")}
                              onClick={() => {
                                onReloginAccount(boundEmp.accountId!);
                                setCtxMenu(null);
                              }}
                            />
                          )}
                          {boundEmp.accountId && onForceDetachEmployee && (
                            <MenuBtn
                              icon={<Unlink className="size-3.5 text-amber-600" />}
                              label={t("Ngắt tài khoản khỏi nhân viên")}
                              onClick={() => {
                                onForceDetachEmployee(boundEmp);
                                setCtxMenu(null);
                              }}
                            />
                          )}

                          {musePool && musePool.ready.length > 0 && onBindAccountToEmployee && (
                            <>
                              <div className="my-0.5 border-t border-line/60" />
                              <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">
                                {t("Tài khoản rảnh sẵn sàng ({n})", { n: formatNumber(musePool.ready.length) })}
                              </div>
                              <div className="max-h-44 overflow-y-auto">
                                {musePool.ready.map((item) => (
                                  <MenuBtn
                                    key={item.account.id}
                                    icon={<span className={cx("size-2 rounded-full", item.quotaExhausted ? "bg-amber-500" : "bg-emerald-500")} />}
                                    label={
                                      item.quotaExhausted
                                        ? `${item.account.alias} (${t("Hết hạn mức tuần")})`
                                        : item.account.alias
                                    }
                                    onClick={() => {
                                      onBindAccountToEmployee(boundEmp, item.account);
                                      setCtxMenu(null);
                                    }}
                                  />
                                ))}
                              </div>
                            </>
                          )}

                          {musePool && musePool.needsLogin.length > 0 && onBindAccountToEmployee && (
                            <>
                              <div className="my-0.5 border-t border-line/60" />
                              <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">
                                {t("Cần đăng nhập rồi tự gắn ({n})", { n: formatNumber(musePool.needsLogin.length) })}
                              </div>
                              <div className="max-h-32 overflow-y-auto">
                                {musePool.needsLogin.map((item) => (
                                  <MenuBtn
                                    key={item.account.id}
                                    icon={<span className="size-2 rounded-full bg-amber-500" />}
                                    label={`${item.account.alias} · ${t("Đăng nhập & gắn")}`}
                                    onClick={() => {
                                      onBindAccountToEmployee(boundEmp, item.account);
                                      setCtxMenu(null);
                                    }}
                                  />
                                ))}
                              </div>
                            </>
                          )}

                          {musePool && (musePool.boundOther.length > 0 || musePool.unavailable.length > 0) && (
                            <>
                              <div className="my-0.5 border-t border-line/60" />
                              <div className="px-2 py-0.5 text-[10px] text-ink-3">
                                {t("Khác trong kho: {bound} đã gắn nhân viên khác · {busy} chưa sẵn sàng", {
                                  bound: formatNumber(musePool.boundOther.length),
                                  busy: formatNumber(musePool.unavailable.length),
                                })}
                              </div>
                            </>
                          )}
                        </MenuSection>

                        {/* Level-2 Category: Mount External Browser / Multi-Platform Account Pool */}
                        {(onMountBrowserForEmployee || onMountExistingExternalAccount) && (
                          <MenuSection
                            icon={<Globe className="size-3.5 text-cyan-600" />}
                            label={t("Gắn trình duyệt / Kho đa nền tảng")}
                            badge={externalAccounts.length > 0 ? String(externalAccounts.length) : undefined}
                            open={openMenuSection === "emp_browser"}
                            onToggle={() => toggle("emp_browser")}
                          >
                            {externalAccounts.length > 0 && onMountExistingExternalAccount && (
                              <>
                                <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">
                                  {t("Chọn từ Kho tài khoản ({n})", { n: formatNumber(externalAccounts.length) })}
                                </div>
                                <div className="max-h-36 overflow-y-auto">
                                  {externalAccounts.map((extAcc) => (
                                    <MenuBtn
                                      key={extAcc.id}
                                      icon={<span className={cx("size-2 rounded-full", extAcc.state === "ready" ? "bg-emerald-500" : extAcc.state === "paused" ? "bg-slate-400" : "bg-amber-500")} />}
                                      label={`${extAcc.alias} · ${t(EXTERNAL_PLATFORM_META[extAcc.platform].shortLabel)}`}
                                      onClick={() => {
                                        onMountExistingExternalAccount(node, extAcc);
                                        setCtxMenu(null);
                                      }}
                                    />
                                  ))}
                                </div>
                                <div className="my-0.5 border-t border-line/60" />
                              </>
                            )}
                            {onMountBrowserForEmployee && (
                              <>
                                <div className="px-2 py-0.5 text-[10px] font-semibold text-ink-3">{t("Tạo mới & đồng bộ vào Kho tài khoản")}</div>
                                <MenuBtn
                                  icon={<Globe className="size-3.5 text-emerald-600" />}
                                  label={t("Gắn & Mở trình duyệt ChatGPT")}
                                  onClick={() => {
                                    onMountBrowserForEmployee(node, "chatgpt_web");
                                    setCtxMenu(null);
                                  }}
                                />
                                <MenuBtn
                                  icon={<Film className="size-3.5 text-cyan-600" />}
                                  label={t("Gắn & Mở trình duyệt Google Flow")}
                                  onClick={() => {
                                    onMountBrowserForEmployee(node, "google_flow");
                                    setCtxMenu(null);
                                  }}
                                />
                                <MenuBtn
                                  icon={<Film className="size-3.5 text-cyan-600" />}
                                  label={t("Gắn & Mở trình duyệt Hedra")}
                                  onClick={() => {
                                    onMountBrowserForEmployee(node, "hedra");
                                    setCtxMenu(null);
                                  }}
                                />
                                <MenuBtn
                                  icon={<Film className="size-3.5 text-violet-600" />}
                                  label={getLocale() === "zh" ? "挂载并打开 Canva 浏览器" : "Mount & Open Canva Browser"}
                                  onClick={() => {
                                    onMountBrowserForEmployee(node, "canva");
                                    setCtxMenu(null);
                                  }}
                                />
                                <MenuBtn
                                  icon={<Globe className="size-3.5 text-cyan-600" />}
                                  label={t("Gắn & Mở trình duyệt web tuỳ chọn")}
                                  onClick={() => {
                                    onMountBrowserForEmployee(node, "web_browser");
                                    setCtxMenu(null);
                                  }}
                                />
                              </>
                            )}
                          </MenuSection>
                        )}
                      </>
                    )}

                    <MenuBtn
                      icon={<Boxes className="size-3.5 text-[#b4232c]" />}
                      label={
                        selectedEmployeeNodeIds.length > 1
                          ? t("Gộp {n} nhân viên đã chọn thành nhóm", { n: formatNumber(selectedEmployeeNodeIds.length) })
                          : t("Đóng gói thành nhóm mới")
                      }
                      onClick={() => {
                        const ids = selectedEmployeeNodeIds.includes(node.id) ? selectedEmployeeNodeIds : [node.id];
                        setCtxMenu(null);
                        onGroupSelectedEmployees(ids);
                      }}
                    />
                  </>
                )}

                {node.kind === "doc" && (
                  <>
                    <MenuBtn
                      icon={<FileText className="size-3.5 text-blue-600" />}
                      label={getLocale() === "zh" ? "打开 Google 文档大窗编辑" : "Open Document Editor"}
                      onClick={() => {
                        if (onOpenDoc) onOpenDoc(node);
                        else onInspectNode(node.id);
                        setCtxMenu(null);
                      }}
                    />
                    {onSendMindMapToMuse && (
                      <MenuBtn
                        icon={<Send className="size-3.5 text-sky-600" />}
                        label={getLocale() === "zh" ? "发送此文档给 Muse AI" : "Send Doc to Muse AI"}
                        onClick={() => {
                          onSendMindMapToMuse("branch", node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line" />
                  </>
                )}

                {node.kind === "table" && (
                  <>
                    <MenuBtn
                      icon={<FileSpreadsheet className="size-3.5 text-teal-600" />}
                      label={getLocale() === "zh" ? "打开 Google Sheets 大窗编辑" : "Open Spreadsheet Editor"}
                      onClick={() => {
                        if (onOpenSheet) onOpenSheet(node);
                        else onInspectNode(node.id);
                        setCtxMenu(null);
                      }}
                    />
                    {onSendMindMapToMuse && (
                      <MenuBtn
                        icon={<Send className="size-3.5 text-sky-600" />}
                        label={getLocale() === "zh" ? "发送此表格给 Muse AI" : "Send Table to Muse AI"}
                        onClick={() => {
                          onSendMindMapToMuse("branch", node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onExportPack && (
                      <MenuBtn
                        icon={<Package className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "打包所选为独立灵感包 (.nmpack)" : "Export Selected as .nmpack"}
                        onClick={() => {
                          const ids = selectedNodeIds.includes(node.id) ? selectedNodeIds : [node.id];
                          setCtxMenu(null);
                          onExportPack(ids);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line" />
                  </>
                )}

                {node.kind === "idea" && (
                  <>
                    {onToggleStickyMode && (
                      <MenuBtn
                        icon={<StickyNote className="size-3.5 text-amber-600" />}
                        label={
                          node.config.stickyMode
                            ? getLocale() === "zh" ? "切换为普通导图卡片" : "Switch to Standard Card"
                            : getLocale() === "zh" ? "切换为彩色便签样式" : "Switch to Sticky Note Style"
                        }
                        onClick={() => {
                          onToggleStickyMode(node);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onExportPack && (
                      <MenuBtn
                        icon={<Package className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "打包此卡/所选为独立灵感包 (.nmpack)" : "Export Card / Selection as .nmpack"}
                        onClick={() => {
                          const ids = selectedNodeIds.includes(node.id) ? selectedNodeIds : [node.id];
                          setCtxMenu(null);
                          onExportPack(ids);
                        }}
                      />
                    )}
                    {onSendMindMapToMuse && (
                      <MenuBtn
                        icon={<Send className="size-3.5 text-sky-600" />}
                        label={t("Nhập dữ liệu nhánh (Chữ & Ảnh) vào Muse")}
                        onClick={() => {
                          onSendMindMapToMuse("branch", node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onPickImagePackAt && (
                      <>
                        <MenuBtn
                          icon={<ImageIcon className="size-3.5 text-emerald-600" />}
                          label={t("Thêm ảnh / ảnh chụp vào thẻ này…")}
                          onClick={() => {
                            onPickImagePackAt("files", node.id);
                            setCtxMenu(null);
                          }}
                        />
                        <MenuBtn
                          icon={<FolderOpen className="size-3.5 text-emerald-600" />}
                          label={t("Thêm cả thư mục ảnh Pinterest vào thẻ này…")}
                          onClick={() => {
                            onPickImagePackAt("folder", node.id);
                            setCtxMenu(null);
                          }}
                        />
                      </>
                    )}
                    {onSpawnIdeaChild && (
                      <MenuBtn
                        icon={<Plus className="size-3.5 text-amber-600" />}
                        label={t("Thêm nhánh ý tưởng con (Tab)")}
                        onClick={() => {
                          onSpawnIdeaChild(node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onSpawnIdeaSibling && (
                      <MenuBtn
                        icon={<Lightbulb className="size-3.5 text-amber-600" />}
                        label={t("Thêm nhánh ý tưởng cùng cấp (Enter)")}
                        onClick={() => {
                          onSpawnIdeaSibling(node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onSendIdeaToDirectChat && (
                      <MenuBtn
                        icon={<MessageSquare className="size-3.5 text-sky-600" />}
                        label={t("Gửi nhánh này chat AI riêng (phát tán tiếp)")}
                        onClick={() => {
                          onSendIdeaToDirectChat(node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onSendIdeaToGroupChat && (
                      <MenuBtn
                        icon={<MessagesSquare className="size-3.5 text-emerald-600" />}
                        label={t("Gửi nhánh này cho nhóm AI thảo luận")}
                        onClick={() => {
                          onSendIdeaToGroupChat(node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line/70" />
                  </>
                )}

                {node.kind === "table" && (
                  <>
                    <MenuBtn
                      icon={<Table2 className="size-3.5 text-teal-600" />}
                      label={getLocale() === "zh" ? "编辑表格内容与导入/导出 CSV" : "Edit Table Cells & Import/Export CSV"}
                      onClick={() => {
                        onInspectNode(node.id);
                        setCtxMenu(null);
                      }}
                    />
                    {onSendMindMapToMuse && (
                      <MenuBtn
                        icon={<Send className="size-3.5 text-sky-600" />}
                        label={getLocale() === "zh" ? "发送表格给 Muse AI 处理" : "Send Table to Muse AI"}
                        onClick={() => {
                          onSendMindMapToMuse("branch", node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onExportPack && (
                      <MenuBtn
                        icon={<Package className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "打包此表/所选为独立灵感包 (.nmpack)" : "Export Table / Selection as .nmpack"}
                        onClick={() => {
                          const ids = selectedNodeIds.includes(node.id) ? selectedNodeIds : [node.id];
                          setCtxMenu(null);
                          onExportPack(ids);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line/70" />
                  </>
                )}

                {node.kind === "board" && (
                  <>
                    {onOpenBoard && (
                      <MenuBtn
                        icon={<Maximize2 className="size-3.5 text-indigo-600" />}
                        label={getLocale() === "zh" ? "进入 PureRef 全屏图片板（摆图 / 写思路）" : "Enter Fullscreen PureRef Board"}
                        onClick={() => {
                          setCtxMenu(null);
                          onOpenBoard(node.id);
                        }}
                      />
                    )}
                    {onSendMindMapToMuse && (
                      <MenuBtn
                        icon={<Send className="size-3.5 text-sky-600" />}
                        label={getLocale() === "zh" ? "把整块图片板发给 AI 员工 / 群组一起看" : "Share Entire Board with AI / Group"}
                        onClick={() => {
                          onSendMindMapToMuse("branch", node.id);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onExportPack && (
                      <MenuBtn
                        icon={<Package className="size-3.5 text-violet-600" />}
                        label={getLocale() === "zh" ? "打包此图片板为独立灵感包 (.nmpack)" : "Export Board as .nmpack Bundle"}
                        onClick={() => {
                          const ids = selectedNodeIds.includes(node.id) ? selectedNodeIds : [node.id];
                          setCtxMenu(null);
                          onExportPack(ids);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line/70" />
                  </>
                )}

                {node.kind === "tool" && isBrowserComponentNode(node) && (
                  <>
                    {onOpenToolBrowser && (
                      <MenuBtn
                        icon={<Globe className="size-3.5 text-emerald-600" />}
                        label={t("Mở cửa sổ trình duyệt thành phần")}
                        onClick={() => {
                          onOpenToolBrowser(node);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    {onInspectToolBrowser && (
                      <MenuBtn
                        icon={<FileText className="size-3.5 text-cyan-600" />}
                        label={t("Đọc tóm tắt trang hiện tại (đã lọc nhạy cảm)")}
                        onClick={() => {
                          onInspectToolBrowser(node);
                          setCtxMenu(null);
                        }}
                      />
                    )}
                    <div className="my-1 border-t border-line/70" />
                  </>
                )}

                {node.kind === "asset" && onSyncAsset && (
                  <MenuBtn
                    icon={<RefreshCw className="size-3.5 text-violet-600" />}
                    label={t("Đồng bộ ngay vào các nhóm đã nối")}
                    onClick={() => {
                      onSyncAsset(node.id);
                      setCtxMenu(null);
                    }}
                  />
                )}

                {node.kind !== "asset" && onStartRunFromNode && (
                  <MenuBtn
                    icon={<Play className="size-3.5 text-emerald-600" />}
                    label={t("Chạy luồng bắt đầu từ nút này")}
                    onClick={() => {
                      onStartRunFromNode(node.id);
                      setCtxMenu(null);
                    }}
                  />
                )}

                {/* Level-2 Category: Profile / Inspector & Remove */}
                {node.kind === "employee" && boundEmp ? (
                  <>
                    <MenuSection
                      icon={<Settings2 className="size-3.5 text-ink-2" />}
                      label={t("Thuộc tính & Hồ sơ nhân viên")}
                      open={openMenuSection === "emp_meta"}
                      onToggle={() => toggle("emp_meta")}
                    >
                      <MenuBtn
                        icon={<Settings2 className="size-3.5 text-ink-2" />}
                        label={t("Cấu hình thuộc tính nút")}
                        onClick={() => {
                          onInspectNode(node.id);
                          setCtxMenu(null);
                        }}
                      />
                      <MenuBtn
                        icon={<Users className="size-3.5 text-ink-2" />}
                        label={t("Mở trang hồ sơ nhân viên")}
                        onClick={() => {
                          onOpenEmployeeProfile(boundEmp.id);
                          setCtxMenu(null);
                        }}
                      />
                    </MenuSection>
                    <MenuSection
                      icon={<Trash2 className="size-3.5 text-danger-ink" />}
                      label={t("Gỡ nút / Xoá nhân viên")}
                      danger
                      open={openMenuSection === "emp_danger"}
                      onToggle={() => toggle("emp_danger")}
                    >
                      <MenuBtn
                        danger
                        icon={<Trash2 className="size-3.5" />}
                        label={selectedNodeIds.length > 1 ? t("Gỡ {n} nút khỏi sơ đồ", { n: formatNumber(selectedNodeIds.length) }) : t("Gỡ nút khỏi sơ đồ")}
                        onClick={() => {
                          const ids = selectedSet.has(node.id) ? selectedNodeIds : [node.id];
                          onDeleteNodes(ids);
                          setCtxMenu(null);
                        }}
                      />
                      {onForceRemoveEmployee && (
                        <MenuBtn
                          danger
                          icon={<Trash2 className="size-3.5" />}
                          label={t("Xoá cưỡng chế nhân viên lỗi")}
                          onClick={() => {
                            onForceRemoveEmployee(boundEmp);
                            setCtxMenu(null);
                          }}
                        />
                      )}
                    </MenuSection>
                  </>
                ) : (
                  <>
                    <MenuBtn
                      icon={<Settings2 className="size-3.5 text-ink-2" />}
                      label={t("Cấu hình thuộc tính nút")}
                      onClick={() => {
                        onInspectNode(node.id);
                        setCtxMenu(null);
                      }}
                    />
                    <div className="my-1 border-t border-line/70" />
                    <MenuBtn
                      danger
                      icon={<Trash2 className="size-3.5" />}
                      label={selectedNodeIds.length > 1 ? t("Gỡ {n} nút khỏi sơ đồ", { n: formatNumber(selectedNodeIds.length) }) : t("Gỡ nút khỏi sơ đồ")}
                      onClick={() => {
                        const ids = selectedSet.has(node.id) ? selectedNodeIds : [node.id];
                        onDeleteNodes(ids);
                        setCtxMenu(null);
                      }}
                    />
                  </>
                )}
              </div>
            );
          })()}

          {ctxMenu.kind === "edge" && (
            <div className="flex flex-col gap-0.5 text-xs">
              <MenuBtn
                icon={<Settings2 className="size-3.5 text-ink-2" />}
                label={t("Cấu hình luật dây nối")}
                onClick={() => {
                  onInspectEdge(ctxMenu.edgeId);
                  setCtxMenu(null);
                }}
              />
              <MenuBtn
                danger
                icon={<Trash2 className="size-3.5" />}
                label={t("Xoá dây nối")}
                onClick={() => {
                  onDeleteEdge(ctxMenu.edgeId);
                  setCtxMenu(null);
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MenuSection({
  icon,
  label,
  badge,
  danger,
  open,
  onToggle,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  badge?: string;
  danger?: boolean;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cx(
          "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left font-medium transition-colors",
          open ? "bg-ink/8" : "",
          danger ? "text-danger-ink hover:bg-danger-soft/70" : "text-ink hover:bg-ink/8",
        )}
      >
        <span className="shrink-0">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {badge && (
          <span className="shrink-0 rounded-full bg-ink/8 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
            {badge}
          </span>
        )}
        {open ? (
          <ChevronDown className="size-3.5 shrink-0 text-ink-3" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-ink-3" />
        )}
      </button>
      {open && (
        <div className="my-0.5 ml-2.5 flex flex-col gap-0.5 border-l-2 border-line/80 pl-1.5">
          {children}
        </div>
      )}
    </div>
  );
}

function MenuBtn({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
        danger ? "text-danger-ink hover:bg-danger-soft/70" : "text-ink hover:bg-ink/8",
      )}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}
