import { AtSign, BookOpen, Check, CheckCheck, ChevronLeft, ChevronRight, Copy, Crown, Download, FolderKanban, Library, Lightbulb, List, Maximize2, MessageSquare, MessagesSquare, Minimize2, PanelRightClose, PanelRightOpen, Pause, Pencil, Play, Plus, RefreshCw, Save, Send, Settings2, Trash2, Upload, Users, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  clampGroupRounds,
  GROUP_GOAL_MAX,
  GROUP_ROUNDS_DEFAULT,
  GROUP_ROUNDS_MAX,
  GROUP_ROUNDS_MIN,
  teamMemoryPath,
  validateGroupName,
  type CrossMode,
  type Group,
  type GroupLearningSyncResult,
  type GroupMode,
  type GroupPostAction,
  type GroupScope,
  type GroupSession,
  type GroupSessionState,
} from "@shared/employee/groups";
import type { EmployeeView } from "@shared/employee/types";
import type { StatusTone } from "@shared/accountMachine";
import { platformToToolProvider, type ExternalAccount, type ExternalPlatform } from "@shared/externalAccounts";
import type { Account } from "@shared/types";
import { formatNumber } from "@shared/format";
import { getLocale, t } from "@shared/i18n";
import {
  buildMountedBrowserContextPrompt,
  collectBranchContext,
  DEFAULT_TOOL_WEB_URL,
  DEFAULT_WORKFLOW_GRAPH_ID,
  defaultDocData,
  extractIdeasFromReply,
  getMountedBrowserTools,
  layoutDockedGroupMembers,
  layoutIdeaHierarchy,
  looksLikeSpreadsheetText,
  parseClipboardContent,
  parseDelimitedTable,
  type BrowserSessionSnapshot,
  type OpenToolBrowserResult,
  type WorkflowAssetSyncResult,
  type WorkflowBoardData,
  type WorkflowDocData,
  type WorkflowGraph,
  type WorkflowIdeaColor,
  type WorkflowNode,
  type WorkflowNodeAttachment,
  type WorkflowNodeKind,
  type WorkflowPoint,
  type WorkflowPortSide,
  type WorkflowPreset,
  type WorkflowStepState,
  type WorkflowTableData,
} from "@shared/workflow";
import { Band, EmployeeAvatar, Select, TextArea } from "../components/EmployeeBits";
import { mergeDictatedText } from "@shared/voice";
import { markReplySeenForAutoSpeak, speakReplyIfAuto } from "../lib/voice";
import { AutoSpeakToggle, SpeakReplyButton, VoiceInputButton } from "../components/VoiceControls";
import { FirefoxReplyDispatchBar } from "./SettingsApproverFirefox";
import { ImportMindMapDialog, SendMindMapToMuseDialog } from "../components/MindMapMuseBridgeDialogs";
import { MindMapDocModal, MindMapSheetModal, VoiceIdeaModal } from "../components/MindMapDocSheetEditor";
import { ExportProjectDialog, ImportProjectDialog, RenameProjectDialog } from "../components/ProjectManageDialogs";
import { PureRefBoardView } from "../components/PureRefBoardView";
import { WorkflowCanvas } from "../components/WorkflowCanvas";
import { WorkflowLibraryPane } from "../components/WorkflowLibraryPane";
import {
  BrowserReplyActions,
  EmployeeDirectChatPane,
  MountedBrowserBar,
  PackNodesToGroupDialog,
  QuickLoginBindAccountDialog,
  WorkflowInspectorPane,
} from "../components/WorkflowPanels";
import { WorkflowRunPanel } from "../components/WorkflowRunPanel";
import { Confirm, Dialog } from "../components/Overlay";
import { Button, Empty, Field, IconButton, Pill, Segmented, Spinner, Stepper, TextInput } from "../components/ui";
import { call } from "../lib/api";
import { bindOrLoginMuseAccountForEmployee, cancelAccountAutoBind } from "../lib/autoBind";
import { formatAgo, useEmployees, useGroups, useGroupSessionDetail, useGroupSessions } from "../lib/employees";
import { useNow } from "../lib/hooks";
import { usePortalOrders } from "../lib/portal";
import { useWorkflowProjects, useWorkflowRuns } from "../lib/workflow";
import { navigate } from "../lib/router";
import { pushToast, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import { CreateEmployeeDialog } from "./EmployeeDialogs";

const SESSION_TONE: Record<GroupSessionState, StatusTone> = {
  idle: "neutral",
  running: "accent",
  paused: "attention",
  done: "ok",
  failed: "danger",
};

const SESSION_LABEL: Record<GroupSessionState, string> = {
  idle: "Chờ bắt đầu",
  running: "Đang chạy",
  paused: "Tạm dừng",
  done: "Đã xong",
  failed: "Lỗi",
};

const MODE_LABEL: Record<GroupMode, string> = {
  study: "Tổ chức học",
  task: "Nhiệm vụ nhóm",
  chat: "Thảo luận",
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function EmployeeGroups({
  compactHeader = false,
  headerExtra,
}: {
  compactHeader?: boolean;
  headerExtra?: React.ReactNode;
} = {}) {
  const employees = useEmployees();
  const groups = useGroups();
  const sessions = useGroupSessions();
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const pendingBinds = useUi((s) => s.pendingBinds);
  const portalOrders = usePortalOrders();
  const wfProjects = useWorkflowProjects();
  const workflowGraph = wfProjects.activeGraph;
  const now = useNow(30_000);

  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedDirectEmpId, setSelectedDirectEmpId] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [floatingWide, setFloatingWide] = useState(false);
  const [showGroupListDrawer, setShowGroupListDrawer] = useState(false);
  const [bubbleTopPct, setBubbleTopPct] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem("nm_mindmap_bubble_y"));
      if (Number.isFinite(raw) && raw >= 14 && raw <= 72) return raw;
    } catch {
      /* ignore */
    }
    return 38;
  });
  const bubbleDragRef = useRef<{ active: boolean; startY: number; startPct: number; moved: boolean }>({
    active: false,
    startY: 0,
    startPct: 38,
    moved: false,
  });
  const canvasStageRef = useRef<HTMLDivElement>(null);
  const [viewPane, setViewPane] = useState<"chat" | "direct" | "library" | "inspector" | "runs" | "knowledge">("chat");
  const openFloatingPane = (pane: "chat" | "direct" | "library" | "inspector" | "runs" | "knowledge") => {
    setViewPane(pane);
    setFloatingOpen(true);
  };
  const [runEntryNodeId, setRunEntryNodeId] = useState<string | null>(null);
  const [editGroup, setEditGroup] = useState<Group | "new" | null>(null);
  const [pendingGroupCanvasPos, setPendingGroupCanvasPos] = useState<WorkflowPoint | null>(null);
  const [pendingGroupBindNodeId, setPendingGroupBindNodeId] = useState<string | null>(null);
  const [createEmpAt, setCreateEmpAt] = useState<WorkflowPoint | null>(null);
  const [packNodeIds, setPackNodeIds] = useState<string[] | null>(null);
  const [quickMembersGroup, setQuickMembersGroup] = useState<Group | null>(null);
  const [deleteGroup, setDeleteGroup] = useState<Group | null>(null);
  const [newSession, setNewSession] = useState<{ scope: GroupScope; mode: GroupMode; groupId: string | null; groupIds?: string[] } | null>(null);
  const [deleteSess, setDeleteSess] = useState<GroupSession | null>(null);
  const [pendingMention, setPendingMention] = useState<{ seq: number; text: string } | null>(null);
  const [pendingDirectPrompt, setPendingDirectPrompt] = useState<{ seq: number; text: string; sourceNodeId?: string } | null>(null);
  const [lastBrainstormAnchorId, setLastBrainstormAnchorId] = useState<string | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [newProjectTemplate, setNewProjectTemplate] = useState<"blank" | "brainstorm_starter" | "christian_studio" | "studio_pipeline">("brainstorm_starter");
  const [renameProjectOpen, setRenameProjectOpen] = useState(false);
  const [exportProjectOpen, setExportProjectOpen] = useState(false);
  const [importProjectOpen, setImportProjectOpen] = useState(false);
  const [deleteProjectOpen, setDeleteProjectOpen] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [openDocNodeId, setOpenDocNodeId] = useState<string | null>(null);
  const [openSheetNodeId, setOpenSheetNodeId] = useState<string | null>(null);
  const [forceRemoveEmpTarget, setForceRemoveEmpTarget] = useState<EmployeeView | null>(null);
  const [loginBindEmp, setLoginBindEmp] = useState<EmployeeView | null>(null);
  const [importMindMapOpen, setImportMindMapOpen] = useState(false);
  const [sendMuseDialog, setSendMuseDialog] = useState<{ mode: "node" | "branch" | "full"; nodeId: string | null } | null>(null);
  const [openBoardNodeId, setOpenBoardNodeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const brokenEmpCount = useMemo(() => {
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const brokenStates = new Set(["needs_login", "proxy_error", "checkpoint", "paused"]);
    return employees.filter((e) => {
      if (!e.accountId) return true;
      const a = accMap.get(e.accountId);
      return !a || brokenStates.has(a.state);
    }).length;
  }, [employees, accounts]);

  const activeGroup = useMemo(() => groups.find((g) => g.id === selectedGroupId) ?? groups[0] ?? null, [groups, selectedGroupId]);
  const directEmp = useMemo(() => employees.find((e) => e.id === selectedDirectEmpId) ?? employees[0] ?? null, [employees, selectedDirectEmpId]);
  const inspectedNode = useMemo(
    () => (selectedNodeIds.length === 1 ? (workflowGraph?.nodes.find((n) => n.id === selectedNodeIds[0]) ?? null) : null),
    [workflowGraph, selectedNodeIds],
  );
  const inspectedEdge = useMemo(
    () => (selectedEdgeId ? (workflowGraph?.edges.find((e) => e.id === selectedEdgeId) ?? null) : null),
    [workflowGraph, selectedEdgeId],
  );
  const packNodes = useMemo(
    () => (packNodeIds && workflowGraph ? workflowGraph.nodes.filter((n) => packNodeIds.includes(n.id)) : []),
    [packNodeIds, workflowGraph],
  );

  const filteredSessions = useMemo(() => {
    if (!selectedGroupId) return sessions;
    return sessions.filter((s) => s.groupIds.includes(selectedGroupId) || s.primaryGroupId === selectedGroupId);
  }, [sessions, selectedGroupId]);

  const resolvedSessionId = useMemo(() => {
    if (selectedSessionId && sessions.some((s) => s.id === selectedSessionId)) return selectedSessionId;
    return filteredSessions[0]?.id ?? sessions[0]?.id ?? null;
  }, [selectedSessionId, filteredSessions, sessions]);

  const { detail, loading: loadingDetail, reload } = useGroupSessionDetail(resolvedSessionId);
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  const removeGroupNow = async () => {
    if (!deleteGroup || busy) return;
    setBusy(true);
    try {
      await call("group.remove", { id: deleteGroup.id }, { quiet: true });
      if (selectedGroupId === deleteGroup.id) setSelectedGroupId(null);
      pushToast({ tone: "ok", title: t("Đã xoá nhóm {name}", { name: deleteGroup.name }) }, 3500);
      setDeleteGroup(null);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const removeSessionNow = async () => {
    if (!deleteSess || busy) return;
    setBusy(true);
    try {
      await call("group.sessionRemove", { id: deleteSess.id }, { quiet: true });
      if (selectedSessionId === deleteSess.id) setSelectedSessionId(null);
      setDeleteSess(null);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const setGroupLeaderNow = async (g: Group, empId: string) => {
    try {
      const nextMembers = g.memberIds.includes(empId) ? g.memberIds : [empId, ...g.memberIds];
      await call("group.update", { id: g.id, leaderId: empId, memberIds: nextMembers }, { quiet: true });
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const openChatForGroups = (targetIds: string[], mode: "chat" | "study" | "task") => {
    const ids = targetIds.filter((id) => groups.some((g) => g.id === id));
    if (ids.length === 0) return;
    setSelectedGroupId(ids[0]!);
    if (mode === "chat" && ids.length === 1) {
      const existing = sessions.find((s) => s.mode === "chat" && s.scope === "group" && s.primaryGroupId === ids[0]);
      if (existing) {
        setSelectedSessionId(existing.id);
        openFloatingPane("chat");
        return;
      }
    }
    setNewSession({
      scope: ids.length >= 2 ? "cross" : "group",
      mode,
      groupId: ids[0]!,
      groupIds: ids,
    });
  };

  const wfGraphId = wfProjects.activeGraphId || workflowGraph?.id || DEFAULT_WORKFLOW_GRAPH_ID;
  const wfRuns = useWorkflowRuns(wfGraphId);
  const [browserSnapshots, setBrowserSnapshots] = useState<Map<string, BrowserSessionSnapshot>>(() => new Map());
  const refreshBrowserSnapshots = async () => {
    try {
      const snaps = await call<BrowserSessionSnapshot[]>("workflow.inspectGraphBrowsers", { graphId: wfGraphId }, { quiet: true });
      setBrowserSnapshots(new Map(snaps.map((s) => [s.nodeId, s])));
    } catch {
      /* ignore while starting */
    }
  };
  useEffect(() => {
    void refreshBrowserSnapshots();
    const timer = setInterval(() => void refreshBrowserSnapshots(), 12_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wfGraphId, workflowGraph?.rev]);

  const wfOpenToolBrowser = async (node: WorkflowNode) => {
    try {
      const res = await call<OpenToolBrowserResult>(
        "workflow.openToolBrowser",
        { graphId: wfGraphId, nodeId: node.id },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title:
            res.mode === "local_browser_cdp"
              ? t("Đã mở {name} (cổng CDP {port})", { name: res.browserName ?? "Browser", port: res.cdpPort ?? 9222 })
              : t("Đã mở trình duyệt thành phần: {name}", { name: node.title }),
        },
        2800,
      );
      void refreshBrowserSnapshots();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const wfInspectToolBrowser = async (node: WorkflowNode) => {
    try {
      const snap = await call<BrowserSessionSnapshot>(
        "workflow.inspectToolBrowser",
        { graphId: wfGraphId, nodeId: node.id },
        { quiet: true },
      );
      setBrowserSnapshots((prev) => {
        const next = new Map(prev);
        next.set(snap.nodeId, snap);
        return next;
      });
      pushToast(
        {
          tone: snap.isOpen ? "ok" : "info",
          title: snap.isOpen
            ? t("Đã đọc trạng thái trang: {title}", { title: snap.pageTitle || snap.url })
            : t("Cửa sổ trình duyệt thành phần chưa mở — hãy bấm Mở cửa sổ trước"),
        },
        3200,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };
  const nodeRunStatus = useMemo(() => {
    const m = new Map<string, WorkflowStepState>();
    for (const s of wfRuns.detail?.steps ?? []) m.set(s.nodeId, s.state);
    return m;
  }, [wfRuns.detail]);

  const wfTogglePaused = async (paused: boolean) => {
    try {
      await call("workflow.updateGraph", { graphId: wfGraphId, paused }, { quiet: true });
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfMoveNodes = async (moves: { id: string; x: number; y: number; parentNodeId?: string | null }[]) => {
    try {
      await call("workflow.moveNodes", { graphId: wfGraphId, moves }, { quiet: true });
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  /** Expands or folds full-size Employee cards neatly underneath a Group card. */
  const wfToggleGroupExpand = async (groupNode: WorkflowNode, expand: boolean) => {
    if (!workflowGraph || !groupNode.refId) return;
    const grp = groups.find((g) => g.id === groupNode.refId);
    if (!grp) return;
    const isZh = getLocale() === "zh";
    try {
      if (!expand) {
        await call(
          "workflow.updateNode",
          { id: groupNode.id, config: { ...groupNode.config, collapsed: true } },
          { quiet: true },
        );
        return;
      }

      // Expand: ensure every member exists on canvas and arrange docked members cleanly below the group card
      const orderedIds = [
        ...(grp.leaderId ? [grp.leaderId] : []),
        ...grp.memberIds.filter((id) => id !== grp.leaderId),
      ].filter((id) => empMap.has(id));
      const slots = layoutDockedGroupMembers(groupNode, orderedIds.length);
      const existingByRef = new Map(
        workflowGraph.nodes.filter((n) => n.kind === "employee" && n.refId).map((n) => [n.refId!, n]),
      );
      const moves: { id: string; x: number; y: number; parentNodeId?: string | null }[] = [];

      for (let i = 0; i < orderedIds.length; i++) {
        const empId = orderedIds[i]!;
        const emp = empMap.get(empId)!;
        const pos = slots[i] ?? { x: groupNode.x, y: groupNode.y + groupNode.h + 44 + i * 128 };
        const ex = existingByRef.get(empId);
        if (ex) {
          // Only re-dock if not docked to another group
          if (!ex.parentNodeId || ex.parentNodeId === groupNode.id) {
            moves.push({ id: ex.id, x: pos.x, y: pos.y, parentNodeId: groupNode.id });
          }
        } else {
          await call(
            "workflow.createNode",
            {
              graphId: wfGraphId,
              kind: "employee",
              title: emp.name,
              refId: emp.id,
              parentNodeId: groupNode.id,
              x: pos.x,
              y: pos.y,
            },
            { quiet: true },
          );
        }
      }
      if (moves.length > 0) {
        await call("workflow.moveNodes", { graphId: wfGraphId, moves }, { quiet: true });
      }
      await call(
        "workflow.updateNode",
        { id: groupNode.id, config: { ...groupNode.config, collapsed: false } },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: isZh
            ? `已展开「${grp.name}」的 ${orderedIds.length} 张员工大卡片 — 可单独右键操控，拖出仍保组员身份`
            : `Expanded ${orderedIds.length} employee card(s) under "${grp.name}"`,
        },
        3200,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  /** Snaps ALL members of a group (including ones previously dragged out freely) neatly back under the group card. */
  const wfRecallGroupMembers = async (groupNode: WorkflowNode) => {
    await wfToggleGroupExpand(groupNode, true);
  };

  /** Dragging an Employee node onto a Group card auto-joins the group (if needed) and docks it cleanly underneath! */
  const wfDropEmployeeIntoGroup = async (empNode: WorkflowNode, groupNode: WorkflowNode) => {
    if (!workflowGraph || !empNode.refId || !groupNode.refId) return;
    const grp = groups.find((g) => g.id === groupNode.refId);
    const emp = empMap.get(empNode.refId);
    if (!grp || !emp) return;
    const isZh = getLocale() === "zh";
    try {
      if (!grp.memberIds.includes(emp.id)) {
        const nextMembers = [...grp.memberIds, emp.id];
        await call(
          "group.update",
          { id: grp.id, memberIds: nextMembers, ...(grp.leaderId ? {} : { leaderId: emp.id }) },
          { quiet: true },
        );
      }
      const existingDocked = workflowGraph.nodes.filter(
        (n) => n.kind === "employee" && n.parentNodeId === groupNode.id && n.id !== empNode.id,
      );
      const slots = layoutDockedGroupMembers(groupNode, existingDocked.length + 1);
      const moves: { id: string; x: number; y: number; parentNodeId?: string | null }[] = existingDocked.map((n, idx) => ({
        id: n.id,
        x: slots[idx]!.x,
        y: slots[idx]!.y,
        parentNodeId: groupNode.id,
      }));
      const lastSlot = slots[existingDocked.length]!;
      moves.push({ id: empNode.id, x: lastSlot.x, y: lastSlot.y, parentNodeId: groupNode.id });
      await call("workflow.moveNodes", { graphId: wfGraphId, moves }, { quiet: true });
      pushToast(
        {
          tone: "ok",
          title: isZh
            ? groupNode.config.collapsed
              ? `已将「${emp.name}」加入并收纳进「${grp.name}」（点群组「展开」可看大卡片）`
              : `已将「${emp.name}」加入并归队到「${grp.name}」下方`
            : `Joined & docked "${emp.name}" into "${grp.name}"`,
        },
        3600,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  /** Dragging a docked Employee card outside its Group tray undocks it freely on canvas WITHOUT removing group membership! */
  const wfUndockEmployeeFromGroup = async (empNode: WorkflowNode, pos: WorkflowPoint) => {
    const isZh = getLocale() === "zh";
    try {
      await call(
        "workflow.moveNodes",
        { graphId: wfGraphId, moves: [{ id: empNode.id, x: pos.x, y: pos.y, parentNodeId: null }] },
        { quiet: true },
      );
      pushToast(
        {
          tone: "info",
          title: isZh
            ? `已拖出「${empNode.title}」自由摆放（仍保留群组成员关系，拖回群组可再次收纳）`
            : `Floated "${empNode.title}" freely (still a group member; drag onto group to re-dock)`,
        },
        3200,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const wfDeleteNodes = async (ids: string[]) => {
    try {
      await call("workflow.deleteNodes", { graphId: wfGraphId, ids }, { quiet: true });
      setSelectedNodeIds((prev) => prev.filter((id) => !ids.includes(id)));
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfCreateNode = async (spec: {
    kind: WorkflowNodeKind;
    title?: string;
    refId?: string | null;
    x: number;
    y: number;
    config?: Record<string, unknown>;
  }) => {
    try {
      const res = await call<{ node: WorkflowNode }>("workflow.createNode", { graphId: wfGraphId, ...spec }, { quiet: true });
      setSelectedNodeIds([res.node.id]);
      setSelectedEdgeId(null);
      if (spec.kind === "board") {
        await wfProjects.reloadActive();
        setOpenBoardNodeId(res.node.id);
        return;
      }
      if (spec.kind !== "employee" && spec.kind !== "group") {
        setViewPane("inspector");
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfSaveNode = async (id: string, patch: Record<string, unknown>) => {
    await call("workflow.updateNode", { id, ...patch }, { quiet: true });
  };

  const wfCreateEdge = async (spec: { fromNodeId: string; fromPort: WorkflowPortSide; toNodeId: string; toPort: WorkflowPortSide }) => {
    try {
      const res = await call<{ edge: { id: string; kind: string } }>("workflow.createEdge", { graphId: wfGraphId, ...spec }, { quiet: true });
      setSelectedEdgeId(res.edge.id);
      setSelectedNodeIds([]);
      setViewPane("inspector");
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfSaveEdge = async (id: string, patch: Record<string, unknown>) => {
    await call("workflow.updateEdge", { id, ...patch }, { quiet: true });
  };

  const wfDeleteEdge = async (edgeId: string) => {
    try {
      await call("workflow.deleteEdge", { id: edgeId }, { quiet: true });
      if (selectedEdgeId === edgeId) setSelectedEdgeId(null);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfApplyPreset = async (preset: WorkflowPreset) => {
    try {
      await call("workflow.applyPreset", { graphId: wfGraphId, preset }, { quiet: true });
      pushToast(
        {
          tone: "ok",
          title:
            preset === "christian_studio"
              ? t("Đã chèn khung 8 nhóm sản xuất video ngắn Cơ Đốc (US/CA/AU/NZ)")
              : preset === "brainstorm_starter"
                ? t("Đã tạo cây phát tán ý tưởng cục bộ trên sơ đồ")
                : preset === "studio_pipeline"
                  ? t("Đã chèn mẫu dây chuyền xưởng phim AI + cổng duyệt sửa lỗi")
                  : preset === "video_loop"
                    ? t("Đã chèn mẫu vòng lặp đội ngũ Video lên sơ đồ")
                    : t("Đã đồng bộ nhóm & nhân viên lên sơ đồ"),
        },
        3200,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const wfSpawnIdea = async (anchorNodeId: string, mode: "child" | "sibling") => {
    try {
      const res = await call<{ createdNodes: WorkflowNode[] }>(
        "workflow.spawnIdeaBranches",
        {
          graphId: wfGraphId,
          parentNodeId: anchorNodeId,
          mode,
          items: [{ title: t("Ý tưởng mới") }],
        },
        { quiet: true },
      );
      const first = res.createdNodes[0];
      if (first) {
        setSelectedNodeIds([first.id]);
        setSelectedEdgeId(null);
        setLastBrainstormAnchorId(first.id);
        setViewPane("inspector");
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const wfToggleIdeaCollapse = async (node: WorkflowNode) => {
    try {
      await call("workflow.updateNode", { id: node.id, config: { ...node.config, collapsed: !node.config.collapsed } }, { quiet: true });
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Read failed")));
      reader.onerror = () => reject(new Error("Read failed"));
      reader.readAsDataURL(file);
    });

  const appendAttachmentsToIdea = async (
    targetNodeId: string | null,
    atts: WorkflowNodeAttachment[],
    fallbackTitle: string,
    fallbackNote: string,
    pos: WorkflowPoint,
    sourceUrl?: string,
  ) => {
    if (targetNodeId && workflowGraph) {
      const existing = workflowGraph.nodes.find((n) => n.id === targetNodeId);
      if (existing && existing.kind === "idea") {
        const merged = [...(existing.config.attachments ?? [])];
        const seen = new Set(merged.map((x) => x.refId));
        for (const a of atts) {
          if (!seen.has(a.refId)) {
            seen.add(a.refId);
            merged.push(a);
          }
        }
        const nextNote = fallbackNote
          ? existing.config.note
            ? `${existing.config.note}\n\n${fallbackNote}`.slice(0, 2000)
            : fallbackNote
          : existing.config.note;
        await call(
          "workflow.updateNode",
          {
            id: existing.id,
            config: {
              ...existing.config,
              ...(nextNote !== undefined ? { note: nextNote } : {}),
              ...(sourceUrl && !existing.config.sourceUrl ? { sourceUrl } : {}),
              attachments: merged.slice(0, 24),
            },
          },
          { quiet: true },
        );
        setSelectedNodeIds([existing.id]);
        return;
      }
    }
    const res = await call<{ node: WorkflowNode }>(
      "workflow.createNode",
      {
        graphId: wfGraphId,
        kind: "idea",
        title: fallbackTitle,
        x: pos.x,
        y: pos.y,
        h: atts.length > 0 ? 188 : undefined,
        config: {
          ideaColor: atts.length > 0 ? "emerald" : "amber",
          ideaStage: "spark",
          note: fallbackNote,
          ...(sourceUrl ? { sourceUrl } : {}),
          ...(atts.length > 0 ? { attachments: atts.slice(0, 24) } : {}),
        },
      },
      { quiet: true },
    );
    setSelectedNodeIds([res.node.id]);
    setSelectedEdgeId(null);
  };

  const handlePickImagePackAt = async (mode: "files" | "folder", targetNodeId: string | null, pos?: WorkflowPoint) => {
    try {
      const res = await call<{ label: string; attachments: WorkflowNodeAttachment[] } | null>(
        "workflow.pickImagePack",
        { mode },
        { quiet: true },
      );
      if (!res || res.attachments.length === 0) {
        if (res) pushToast({ tone: "attention", title: t("Không tìm thấy ảnh hợp lệ (PNG / JPG / WebP) để nhập") }, 3000);
        return;
      }
      await appendAttachmentsToIdea(
        targetNodeId,
        res.attachments,
        res.label || t("Bộ ảnh tham khảo ({n})", { n: formatNumber(res.attachments.length) }),
        "",
        pos ?? nextLibraryPlacePos(),
      );
      pushToast(
        {
          tone: "ok",
          title: t("Đã thêm {n} ảnh vào sơ đồ tư duy", { n: formatNumber(res.attachments.length) }),
        },
        3000,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const handlePasteImageFiles = async (files: File[], targetNodeId: string | null, pos: WorkflowPoint) => {
    const capped = files.slice(0, 16);
    const atts: WorkflowNodeAttachment[] = [];
    for (const f of capped) {
      try {
        const dataUrl = await readFileAsDataUrl(f);
        const ref = await call<{ id: string; name: string; mime: string }>(
          "reference.addBytes",
          { data: dataUrl, name: f.name || "screenshot.png" },
          { quiet: true },
        );
        atts.push({ refId: ref.id, name: ref.name, mime: ref.mime });
      } catch {
        /* skip unsupported image */
      }
    }
    if (atts.length === 0) {
      pushToast({ tone: "attention", title: t("Không đọc được ảnh dán / kéo thả") }, 3000);
      return;
    }
    const title =
      atts.length === 1
        ? (capped[0]?.name.replace(/\.[^.]+$/, "") || t("Ảnh tham khảo"))
        : t("Bộ ảnh tham khảo ({n})", { n: formatNumber(atts.length) });
    try {
      await appendAttachmentsToIdea(targetNodeId, atts, title, "", pos);
      pushToast(
        {
          tone: "ok",
          title: t("Đã dán {n} ảnh lên sơ đồ — có thể bấm Nhập Muse để gửi thẳng cho AI", { n: formatNumber(atts.length) }),
        },
        3400,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const handlePasteRichClipboard = async (html: string, text: string, targetNodeId: string | null, pos: WorkflowPoint) => {
    const isZh = getLocale() === "zh";
    if (!targetNodeId && looksLikeSpreadsheetText(text)) {
      try {
        const tableData = parseDelimitedTable(text);
        const created = await call<WorkflowNode>(
          "workflow.createNode",
          {
            graphId: wfGraphId,
            kind: "table",
            title: isZh ? "粘贴的表格" : "Pasted Table",
            x: pos.x,
            y: pos.y,
            config: { tableData },
          },
          { quiet: true },
        );
        setSelectedNodeIds([created.id]);
        pushToast(
          {
            tone: "ok",
            title: isZh
              ? `已将复制内容粘贴为导图表格节点（${tableData.rows.length} 行 · ${tableData.columns.length} 列）`
              : `Pasted spreadsheet as Table node (${tableData.rows.length} rows, ${tableData.columns.length} cols)`,
          },
          3200,
        );
        return;
      } catch (err) {
        pushToast({ tone: "danger", title: errText(err) }, 4500);
        return;
      }
    }
    const parsed = parseClipboardContent(html, text);
    try {
      if (parsed.kind === "outline" && !targetNodeId) {
        const res = await call<{ nodeCount: number; title: string }>(
          "workflow.importMindMap",
          { graphId: wfGraphId, mode: "text", text, startX: pos.x, startY: pos.y },
          { quiet: true },
        );
        pushToast(
          { tone: "ok", title: t("Đã dán dàn ý thành {n} nút trên sơ đồ", { n: formatNumber(res.nodeCount) }) },
          3200,
        );
        return;
      }

      const atts: WorkflowNodeAttachment[] = [];
      for (const di of parsed.dataImages.slice(0, 8)) {
        try {
          const ref = await call<{ id: string; name: string; mime: string }>(
            "reference.addBytes",
            { data: di.dataUrl, name: di.name },
            { quiet: true },
          );
          atts.push({ refId: ref.id, name: ref.name, mime: ref.mime });
        } catch {
          /* skip invalid inline image */
        }
      }

      let resolvedTitle = parsed.title;
      const urlsToFetch = parsed.kind === "web_url" && parsed.sourceUrl ? [parsed.sourceUrl] : parsed.imageUrls.slice(0, 6);
      for (const u of urlsToFetch) {
        try {
          const imgRes = await call<{ refId: string | null; name: string | null; mime: string | null; sourceUrl: string; pageTitle: string | null }>(
            "workflow.ingestUrlImage",
            { url: u },
            { quiet: true },
          );
          if (imgRes?.pageTitle && parsed.kind === "web_url") {
            resolvedTitle = imgRes.pageTitle;
          }
          if (imgRes?.refId) {
            atts.push({
              refId: imgRes.refId,
              name: imgRes.name || "web-image.jpg",
              mime: imgRes.mime || "image/jpeg",
              sourceUrl: imgRes.sourceUrl,
            });
          }
        } catch {
          /* keep text/sourceUrl even if preview image cannot be fetched */
        }
      }

      await appendAttachmentsToIdea(
        targetNodeId,
        atts,
        resolvedTitle,
        parsed.note,
        pos,
        parsed.sourceUrl,
      );
      pushToast(
        {
          tone: "ok",
          title:
            atts.length > 0
              ? t("Đã dán nội dung & {n} ảnh lên sơ đồ", { n: formatNumber(atts.length) })
              : parsed.kind === "sheet_table"
                ? t("Đã dán bảng dữ liệu ({n} dòng) lên sơ đồ", { n: formatNumber(parsed.rows.length) })
                : t("Đã dán thẻ ý tưởng mới lên sơ đồ"),
        },
        3000,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const handleDropMindMapFile = async (file: File, pos: WorkflowPoint) => {
    if (file.name.toLowerCase().endsWith(".xmind")) {
      setImportMindMapOpen(true);
      pushToast({ tone: "info", title: t("Hãy bấm Chọn tệp sơ đồ để nhập tệp XMind kèm toàn bộ ảnh bên trong") }, 3800);
      return;
    }
    try {
      const text = await file.text();
      const res = await call<{ title: string; nodeCount: number; imageCount: number }>(
        "workflow.importMindMap",
        { graphId: wfGraphId, mode: "text", text, startX: pos.x, startY: pos.y },
        { quiet: true },
      );
      pushToast(
        { tone: "ok", title: t("Đã nhập sơ đồ “{title}” ({n} nút)", { title: res.title, n: formatNumber(res.nodeCount) }) },
        3500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const sendIdeaToDirectChat = (nodeId: string) => {
    if (!workflowGraph) return;
    if (employees.length === 0) {
      pushToast({ tone: "attention", title: t("Chưa có nhân viên AI nào — hãy tạo nhân viên trước để chat trực tiếp") }, 4000);
      return;
    }
    const ctx = collectBranchContext(workflowGraph, nodeId);
    const prompt = `${t("Dựa trên nhánh tư duy dưới đây, hãy giúp tôi phát tán thêm 3–5 ý tưởng cụ thể (dạng gạch đầu dòng) và đề xuất hướng triển khai:")}\n\n${ctx}`;
    setLastBrainstormAnchorId(nodeId);
    setPendingDirectPrompt({ seq: Date.now(), text: prompt, sourceNodeId: nodeId });
    if (!selectedDirectEmpId && employees[0]) setSelectedDirectEmpId(employees[0].id);
    openFloatingPane("direct");
  };

  const sendIdeaToGroupChat = (nodeId: string) => {
    if (!workflowGraph) return;
    if (groups.length === 0) {
      pushToast({ tone: "attention", title: t("Chưa có nhóm AI nào — hãy tạo nhóm trước để thảo luận") }, 4000);
      return;
    }
    const ctx = collectBranchContext(workflowGraph, nodeId);
    const prompt = `${t("Cả nhóm cùng phát tán ý tưởng & phân công từ nhánh sơ đồ này:")}\n\n${ctx}`;
    setLastBrainstormAnchorId(nodeId);
    setPendingMention({ seq: Date.now(), text: prompt });
    if (!resolvedSessionId && activeGroup) {
      openChatForGroups([activeGroup.id], "chat");
    } else {
      openFloatingPane("chat");
    }
  };

  const extractReplyToCanvas = async (replyText: string, anchorNodeId?: string | null) => {
    const ideas = extractIdeasFromReply(replyText, 6);
    if (ideas.length === 0) {
      pushToast({ tone: "attention", title: t("Không tìm thấy nội dung để tách thành nhánh") }, 3000);
      return;
    }
    const anchor = anchorNodeId ?? lastBrainstormAnchorId ?? (selectedNodeIds.length === 1 ? selectedNodeIds[0]! : null);
    try {
      const res = await call<{ createdNodes: WorkflowNode[] }>(
        "workflow.spawnIdeaBranches",
        {
          graphId: wfGraphId,
          parentNodeId: anchor,
          mode: "child",
          items: ideas,
        },
        { quiet: true },
      );
      if (res.createdNodes[0]) setSelectedNodeIds(res.createdNodes.map((n) => n.id));
      pushToast(
        {
          tone: "ok",
          title: t("Đã tách {n} nhánh ý tưởng từ phản hồi AI lên sơ đồ", { n: formatNumber(res.createdNodes.length) }),
        },
        3500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const wfSyncAsset = async (nodeId: string) => {
    try {
      const r = await call<WorkflowAssetSyncResult>("workflow.syncAsset", { nodeId }, { quiet: true });
      pushToast(
        {
          tone: r.failedEmployees.length > 0 ? "attention" : "ok",
          title: t("Đã đồng bộ {name} tới {n} nhân viên ({path})", {
            name: r.assetTitle,
            n: formatNumber(r.syncedEmployees.length),
            path: r.targetPath,
          }),
        },
        4500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const wfPackSelectedGroup = async (input: { name: string; description: string; leaderEmployeeId: string | null }) => {
    if (!packNodeIds || packNodeIds.length === 0) return;
    const res = await call<{ groupNode: WorkflowNode; groupId: string }>(
      "workflow.groupNodes",
      { graphId: wfGraphId, nodeIds: packNodeIds, ...input },
      { quiet: true },
    );
    setSelectedGroupId(res.groupId);
    setSelectedNodeIds([res.groupNode.id]);
    pushToast({ tone: "ok", title: t("Đã đóng gói thành nhóm {name}", { name: input.name }) }, 3000);
  };

  const handleExportPack = async (nodeIds?: string[]) => {
    const isZh = getLocale() === "zh";
    try {
      const res = await call<{ saved: boolean; nodeCount?: number; imageCount?: number }>(
        "workflow.exportPack",
        { graphId: wfGraphId, ...(nodeIds && nodeIds.length > 0 ? { nodeIds } : {}) },
        { quiet: true },
      );
      if (res?.saved) {
        pushToast(
          {
            tone: "ok",
            title: isZh
              ? `已打包独立灵感包 (.nmpack.zip)：${res.nodeCount ?? 0} 个节点 · ${res.imageCount ?? 0} 张原图`
              : `Exported .nmpack bundle: ${res.nodeCount ?? 0} nodes, ${res.imageCount ?? 0} images`,
          },
          4000,
        );
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const handleImportPack = async (mode: "pack" | "folder", pos?: WorkflowPoint) => {
    const isZh = getLocale() === "zh";
    try {
      const res = await call<{ canceled?: boolean; name?: string; nodeCount?: number; imageCount?: number; nodeIds?: string[] }>(
        "workflow.importPack",
        { graphId: wfGraphId, mode, startX: pos?.x ?? 120, startY: pos?.y ?? 120 },
        { quiet: true },
      );
      if (res && !res.canceled) {
        if (res.nodeIds?.length) setSelectedNodeIds(res.nodeIds);
        await wfProjects.reloadActive();
        if (mode === "folder" && res.nodeIds?.[0]) {
          setOpenBoardNodeId(res.nodeIds[0]);
        }
        pushToast(
          {
            tone: "ok",
            title: isZh
              ? `已展开「${res.name || "灵感包"}」：${res.nodeCount ?? 0} 个节点 · ${res.imageCount ?? 0} 张原图`
              : `Unpacked "${res.name || "Pack"}": ${res.nodeCount ?? 0} nodes, ${res.imageCount ?? 0} images`,
          },
          4000,
        );
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const openDirectChatForEmp = (employeeId: string) => {
    setSelectedDirectEmpId(employeeId);
    openFloatingPane("direct");
  };

  const openLibraryPane = () => {
    openFloatingPane("library");
  };

  const controlMuseAccount = async (accountId: string) => {
    try {
      await call("account.takeoverStart", { id: accountId, mode: "now", site: "muse" }, { quiet: true });
      const acc = accounts.find((a) => a.id === accountId);
      pushToast(
        {
          tone: "ok",
          title: `${acc?.alias ?? "Muse"}: ${getLocale() === "zh" ? "已原地弹出控制窗（不跳转页面，右下角可收回）" : "Control window opened in place (bottom-right bar to release)"}`,
        },
        3500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const reloginMuseAccount = async (accountId: string) => {
    try {
      await call("account.openLogin", { id: accountId, site: "muse" }, { quiet: true });
      const acc = accounts.find((a) => a.id === accountId);
      pushToast(
        {
          tone: "info",
          title: `${acc?.alias ?? "Muse"}: ${getLocale() === "zh" ? "已原地弹出登录窗（完成后点右下角「我已登录」）" : "Login window opened in place (click Verify when done)"}`,
        },
        3800,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const bindAccountToEmployee = async (emp: EmployeeView, acc: Account) => {
    const res = await bindOrLoginMuseAccountForEmployee(emp, acc);
    if (res === "bound") void wfProjects.reloadActive();
  };

  const toolConfigFromExternalAccount = (extAcc: ExternalAccount): Record<string, unknown> => {
    const provider = platformToToolProvider(extAcc.platform, extAcc.transport);
    const toolMode =
      extAcc.platform === "google_flow" || extAcc.platform === "hedra" || extAcc.platform === "canva"
        ? "video"
        : extAcc.platform === "social"
          ? "compose"
          : extAcc.transport === "api"
            ? "image"
            : "text";
    return {
      provider,
      toolMode,
      browserMode: extAcc.transport === "api" ? "api" : extAcc.transport === "cdp" ? "local_browser_cdp" : "builtin_session",
      baseUrl: extAcc.apiBaseUrl,
      model: extAcc.model,
      cdpPort: extAcc.cdpPort,
      toolWebUrl: extAcc.webUrl,
      accountLabel: extAcc.alias,
      sessionSlot: extAcc.sessionSlot,
      proxyId: extAcc.proxyId,
      watchDir: extAcc.watchDir,
      note: extAcc.note,
      externalAccountId: extAcc.id,
    };
  };

  const createPooledExternalAccount = async (
    preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "facebook_studio" | "youtube_studio" | "web_browser",
    aliasHint: string,
  ): Promise<ExternalAccount | null> => {
    const platformMap: Record<typeof preset, ExternalPlatform> = {
      chatgpt_web: "chatgpt",
      google_flow: "google_flow",
      hedra: "hedra",
      canva: "canva",
      facebook_studio: "social",
      youtube_studio: "social",
      web_browser: "social",
    };
    const webUrl =
      preset === "web_browser"
        ? "https://www.google.com"
        : DEFAULT_TOOL_WEB_URL[preset] || "https://www.google.com";
    try {
      return await call<ExternalAccount>(
        "extAccount.create",
        {
          platform: platformMap[preset],
          alias: aliasHint,
          transport: "browser",
          webUrl,
        },
        { quiet: true },
      );
    } catch {
      return null;
    }
  };

  const placeExternalAccountOnCanvas = async (extAcc: ExternalAccount, pos: WorkflowPoint) => {
    try {
      const created = await call<{ node: WorkflowNode }>(
        "workflow.createNode",
        {
          graphId: wfGraphId,
          kind: "tool",
          title: extAcc.alias,
          x: pos.x,
          y: pos.y,
          config: toolConfigFromExternalAccount(extAcc),
        },
        { quiet: true },
      );
      setSelectedNodeIds([created.node.id]);
      setSelectedEdgeId(null);
      pushToast({ tone: "ok", title: t("Đã đặt tài khoản {alias} từ Kho lên sơ đồ", { alias: extAcc.alias }) }, 2600);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const mountExistingExternalAccount = async (empNode: WorkflowNode, extAcc: ExternalAccount) => {
    try {
      const created = await call<{ node: WorkflowNode }>(
        "workflow.createNode",
        {
          graphId: wfGraphId,
          kind: "tool",
          title: extAcc.alias,
          x: Math.max(24, empNode.x),
          y: Math.max(24, empNode.y - 168),
          config: toolConfigFromExternalAccount(extAcc),
        },
        { quiet: true },
      );
      await call(
        "workflow.createEdge",
        {
          graphId: wfGraphId,
          fromNodeId: created.node.id,
          fromPort: "asset_out",
          toNodeId: empNode.id,
          toPort: "asset",
        },
        { quiet: true },
      );
      setSelectedNodeIds([created.node.id]);
      setSelectedEdgeId(null);
      if (extAcc.transport !== "api") {
        await wfOpenToolBrowser(created.node);
      }
      pushToast(
        {
          tone: "ok",
          title: t("Đã gắn tài khoản {alias} từ Kho cho {name}", { alias: extAcc.alias, name: empNode.title }),
        },
        3500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const createAndPlaceBrowserOnCanvas = async (
    preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "facebook_studio" | "youtube_studio" | "web_browser",
    pos: WorkflowPoint,
  ) => {
    const labelMap: Record<typeof preset, string> = {
      chatgpt_web: "ChatGPT",
      google_flow: "Google Flow",
      hedra: "Hedra",
      canva: "Canva",
      facebook_studio: "Facebook Studio",
      youtube_studio: "YouTube Studio",
      web_browser: t("Thành phần trình duyệt web"),
    };
    const modeMap: Record<typeof preset, "text" | "video" | "compose"> = {
      chatgpt_web: "text",
      google_flow: "video",
      hedra: "video",
      canva: "video",
      facebook_studio: "compose",
      youtube_studio: "compose",
      web_browser: "text",
    };
    const count = externalAccounts.length + 1;
    const extAcc = await createPooledExternalAccount(preset, `${labelMap[preset]} #${count}`);
    try {
      const cfg = extAcc
        ? {
            ...toolConfigFromExternalAccount(extAcc),
            provider: preset,
            toolMode: modeMap[preset],
            toolWebUrl: preset === "web_browser" ? "https://" : extAcc.webUrl,
          }
        : {
            provider: preset,
            browserMode: "builtin_session",
            toolMode: modeMap[preset],
            toolWebUrl: preset === "web_browser" ? "https://" : DEFAULT_TOOL_WEB_URL[preset],
          };
      const created = await call<{ node: WorkflowNode }>(
        "workflow.createNode",
        {
          graphId: wfGraphId,
          kind: "tool",
          title: extAcc ? extAcc.alias : labelMap[preset],
          x: pos.x,
          y: pos.y,
          config: cfg,
        },
        { quiet: true },
      );
      setSelectedNodeIds([created.node.id]);
      setSelectedEdgeId(null);
      openFloatingPane("inspector");
      if (extAcc) {
        pushToast(
          { tone: "ok", title: t("Đã tạo {alias} trên sơ đồ và đồng bộ vào Kho tài khoản", { alias: extAcc.alias }) },
          3200,
        );
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const mountBrowserForEmployee = async (
    empNode: WorkflowNode,
    preset: "chatgpt_web" | "google_flow" | "hedra" | "canva" | "web_browser",
  ) => {
    const labelMap: Record<typeof preset, string> = {
      chatgpt_web: "ChatGPT",
      google_flow: "Google Flow",
      hedra: "Hedra",
      canva: "Canva",
      web_browser: t("Thành phần trình duyệt web"),
    };
    const modeMap: Record<typeof preset, "text" | "video"> = {
      chatgpt_web: "text",
      google_flow: "video",
      hedra: "video",
      canva: "video",
      web_browser: "text",
    };
    const alias = `${labelMap[preset]} · ${empNode.title}`;
    // Two-way sync: also register this browser account inside the Multi-Platform Accounts Pool.
    const extAcc = await createPooledExternalAccount(preset, alias);
    try {
      const cfg = extAcc
        ? {
            ...toolConfigFromExternalAccount(extAcc),
            provider: preset,
            toolMode: modeMap[preset],
            toolWebUrl: preset === "web_browser" ? "https://" : extAcc.webUrl,
          }
        : {
            provider: preset,
            browserMode: "builtin_session",
            toolMode: modeMap[preset],
            toolWebUrl: DEFAULT_TOOL_WEB_URL[preset],
            accountLabel: alias,
          };
      const created = await call<{ node: WorkflowNode }>(
        "workflow.createNode",
        {
          graphId: wfGraphId,
          kind: "tool",
          title: extAcc ? extAcc.alias : labelMap[preset],
          x: Math.max(24, empNode.x),
          y: Math.max(24, empNode.y - 168),
          config: cfg,
        },
        { quiet: true },
      );
      await call(
        "workflow.createEdge",
        {
          graphId: wfGraphId,
          fromNodeId: created.node.id,
          fromPort: "asset_out",
          toNodeId: empNode.id,
          toPort: "asset",
        },
        { quiet: true },
      );
      setSelectedNodeIds([created.node.id]);
      setSelectedEdgeId(null);
      if (preset === "web_browser") {
        openFloatingPane("inspector");
        pushToast({ tone: "ok", title: t("Đã gắn nút trình duyệt web cho {name} — hãy nhập URL rồi bấm Mở web", { name: empNode.title }) }, 3800);
      } else {
        await wfOpenToolBrowser(created.node);
        pushToast(
          {
            tone: "ok",
            title: t("Đã gắn và mở trình duyệt {site} cho {name}", { site: labelMap[preset], name: empNode.title }),
          },
          3800,
        );
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const approveGroupAll = async (groupId: string, nodeId?: string) => {
    try {
      const grpRes = await call<{ approvedTasks: string[] }>(
        "group.approvePending",
        { groupId },
        { quiet: true },
      );
      const targetNodeId = nodeId ?? workflowGraph?.nodes.find((n) => n.kind === "group" && n.refId === groupId)?.id;
      let approvedGates = 0;
      if (targetNodeId) {
        const wfRes = await call<{ approved: number }>(
          "workflow.approveNodePending",
          { graphId: wfGraphId, nodeId: targetNodeId },
          { quiet: true },
        );
        approvedGates = wfRes.approved;
      }
      void wfRuns.reloadAll();
      const taskCount = grpRes.approvedTasks.length;
      const total = taskCount + approvedGates;
      pushToast(
        {
          tone: total > 0 ? "ok" : "info",
          title:
            total > 0
              ? t("Đã phê duyệt {tasks} lượt Muse & {gates} cổng luồng cho cả nhóm", {
                  tasks: formatNumber(taskCount),
                  gates: formatNumber(approvedGates),
                })
              : t("Hiện không có yêu cầu chờ duyệt nào trong nhóm này"),
        },
        4500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const forceDetachEmpNow = async (emp: EmployeeView) => {
    try {
      await call("employee.forceDetach", { id: emp.id }, { quiet: true });
      void wfProjects.reloadActive();
      pushToast({ tone: "ok", title: t("Đã ngắt tài khoản lỗi khỏi {name}", { name: emp.name }) }, 3500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const forceRemoveEmpNow = async () => {
    if (!forceRemoveEmpTarget || busy) return;
    setBusy(true);
    try {
      const name = forceRemoveEmpTarget.name;
      await call("employee.forceRemove", { id: forceRemoveEmpTarget.id }, { quiet: true });
      await call("workflow.cleanupBroken", { removeBrokenAccountNodes: false }, { quiet: true }).catch(() => undefined);
      setForceRemoveEmpTarget(null);
      void wfProjects.reloadActive();
      void wfProjects.reloadProjects();
      pushToast({ tone: "ok", title: t("Đã xoá cưỡng chế nhân viên {name}", { name }) }, 3500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const nextLibraryPlacePos = (): WorkflowPoint => {
    const count = workflowGraph?.nodes.length ?? 0;
    const col = count % 4;
    const row = Math.floor(count / 4);
    return { x: 120 + col * 260, y: 120 + row * 170 };
  };

  const handleCreateProject = async () => {
    const title = newProjectName.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      const created = await wfProjects.createProject(title, newProjectDesc.trim());
      if (newProjectTemplate !== "blank") {
        await call("workflow.applyPreset", { graphId: created.id, preset: newProjectTemplate }, { quiet: true });
        await wfProjects.reloadActive();
      }
      setSelectedNodeIds([]);
      setSelectedEdgeId(null);
      setNewProjectName("");
      setNewProjectDesc("");
      setNewProjectOpen(false);
      pushToast({ tone: "ok", title: t("Đã tạo dự án sơ đồ {name}", { name: title }) }, 3000);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicateProject = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const cloned = await wfProjects.duplicateProject(wfGraphId);
      setSelectedNodeIds([]);
      setSelectedEdgeId(null);
      pushToast({ tone: "ok", title: t("Đã nhân bản sang dự án {name}", { name: cloned.name }) }, 3000);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteProject = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const curName = workflowGraph?.name ?? wfGraphId;
      await wfProjects.deleteProject(wfGraphId);
      setSelectedNodeIds([]);
      setSelectedEdgeId(null);
      setDeleteProjectOpen(false);
      pushToast({ tone: "ok", title: t("Đã xoá dự án {name}", { name: curName }) }, 3000);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const handleRenameProject = async (nextName: string, nextDesc: string) => {
    try {
      await wfProjects.renameProject(wfGraphId, nextName, nextDesc);
      pushToast(
        { tone: "ok", title: getLocale() === "zh" ? `项目已改名为「${nextName}」` : `Renamed project to "${nextName}"` },
        3000,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  const handleAutoLayoutTree = async () => {
    if (!workflowGraph) return;
    const anchor = selectedNodeIds.length === 1 ? selectedNodeIds[0]! : null;
    const moves = layoutIdeaHierarchy(workflowGraph.nodes, workflowGraph.edges, anchor);
    if (moves.length === 0) {
      pushToast(
        {
          tone: "info",
          title: getLocale() === "zh" ? "画布中暂无可整理的便签 / 想法 / 文档节点" : "No notes/docs to arrange",
        },
        3000,
      );
      return;
    }
    await wfMoveNodes(moves);
    pushToast(
      {
        tone: "ok",
        title: getLocale() === "zh" ? `已按一级/二级层级自动整理 ${moves.length} 个节点` : `Arranged ${moves.length} mind-map nodes`,
      },
      3000,
    );
  };

  const handleToggleStickyMode = async (node: WorkflowNode) => {
    await wfSaveNode(node.id, {
      config: { ...node.config, stickyMode: !node.config.stickyMode },
    });
  };

  const handleOpenGoogleUrl = (url: string, title: string) => {
    void call<OpenToolBrowserResult>(
      "workflow.openToolBrowser",
      { graphId: wfGraphId, url, mode: "builtin_session" },
      { quiet: true },
    )
      .then((res) => {
        pushToast(
          {
            tone: "ok",
            title: getLocale() === "zh" ? `已在内置浏览器打开：${title}` : `Opened in built-in browser: ${title}`,
            body: res?.url,
          },
          3500,
        );
      })
      .catch((err) => pushToast({ tone: "danger", title: errText(err) }, 4500));
  };

  const activeDocNode = useMemo(
    () => (openDocNodeId && workflowGraph ? workflowGraph.nodes.find((n) => n.id === openDocNodeId && n.kind === "doc") ?? null : null),
    [openDocNodeId, workflowGraph],
  );

  const activeSheetNode = useMemo(
    () => (openSheetNodeId && workflowGraph ? workflowGraph.nodes.find((n) => n.id === openSheetNodeId && n.kind === "table") ?? null : null),
    [openSheetNodeId, workflowGraph],
  );

  const handleSaveDoc = async (nodeId: string, nextTitle: string, docData: WorkflowDocData) => {
    const existing = workflowGraph?.nodes.find((n) => n.id === nodeId);
    await wfSaveNode(nodeId, {
      title: nextTitle,
      config: { ...(existing?.config ?? {}), docData, ...(docData.googleUrl ? { sourceUrl: docData.googleUrl } : {}) },
    });
  };

  const handleSaveSheet = async (nodeId: string, nextTitle: string, tableData: WorkflowTableData, sourceUrl: string) => {
    const existing = workflowGraph?.nodes.find((n) => n.id === nodeId);
    await wfSaveNode(nodeId, {
      title: nextTitle,
      config: { ...(existing?.config ?? {}), tableData, ...(sourceUrl ? { sourceUrl } : { sourceUrl: undefined }) },
    });
  };

  const handleCreateStickyFromVoice = async (title: string, note: string, color: WorkflowIdeaColor) => {
    const pos = nextLibraryPlacePos();
    await wfCreateNode({
      kind: "idea",
      title,
      x: pos.x,
      y: pos.y,
      config: { note, ideaColor: color, ideaStage: "spark", stickyMode: true },
    });
  };

  const handleAppendVoiceToNode = async (node: WorkflowNode, spoken: string) => {
    if (node.kind === "doc") {
      const cur = node.config.docData ?? defaultDocData(getLocale() === "zh");
      const nextBody = cur.body.trim() ? `${cur.body.trim()}\n\n${spoken}` : spoken;
      await wfSaveNode(node.id, { config: { ...node.config, docData: { ...cur, body: nextBody } } });
    } else {
      const curNote = (node.config.note ?? "").trim();
      const nextNote = curNote ? `${curNote}\n${spoken}` : spoken;
      await wfSaveNode(node.id, { config: { ...node.config, note: nextNote } });
    }
    pushToast({ tone: "ok", title: getLocale() === "zh" ? `已语音追加到「${node.title}」` : `Appended to "${node.title}"` }, 3000);
  };

  const handleCreateVoiceOutline = async (text: string, color: WorkflowIdeaColor, stickyMode: boolean) => {
    const parentId =
      selectedNodeIds.length === 1 && workflowGraph?.nodes.find((n) => n.id === selectedNodeIds[0] && n.kind === "idea")
        ? selectedNodeIds[0]!
        : null;
    const res = await call<{ createdNodes: WorkflowNode[]; rootNodeId: string }>(
      "workflow.spawnSpokenOutline",
      { graphId: wfGraphId, parentNodeId: parentId, text, stickyMode, ideaColor: color },
      { quiet: true },
    );
    await wfProjects.reloadActive();
    if (res?.rootNodeId) setSelectedNodeIds([res.rootNodeId]);
    pushToast(
      {
        tone: "ok",
        title:
          getLocale() === "zh"
            ? `已由语音生成 ${res?.createdNodes?.length ?? 1} 个层级思维导图节点`
            : `Created ${res?.createdNodes?.length ?? 1} hierarchy nodes from voice`,
      },
      3500,
    );
  };

  const handleCreateDocFromVoice = async (title: string, body: string) => {
    const pos = nextLibraryPlacePos();
    await wfCreateNode({
      kind: "doc",
      title,
      x: pos.x,
      y: pos.y,
      config: { docData: { body } },
    });
  };

  const activeBoardNode = useMemo(
    () => (openBoardNodeId && workflowGraph ? workflowGraph.nodes.find((n) => n.id === openBoardNodeId && n.kind === "board") ?? null : null),
    [openBoardNodeId, workflowGraph],
  );

  const handleSaveBoard = async (nodeId: string, nextTitle: string, boardData: WorkflowBoardData) => {
    const existing = workflowGraph?.nodes.find((n) => n.id === nodeId);
    await wfSaveNode(nodeId, {
      title: nextTitle,
      config: { ...(existing?.config ?? {}), boardData },
    });
  };

  const runningSessionCount = useMemo(() => sessions.filter((s) => s.state === "running").length, [sessions]);
  const floatingBadgeCount = wfRuns.approvals.length + runningSessionCount;

  useEffect(() => {
    if (!floatingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement as HTMLElement | null;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (typing) return;
      if (
        editGroup !== null ||
        createEmpAt !== null ||
        packNodeIds !== null ||
        quickMembersGroup !== null ||
        newSession !== null ||
        deleteGroup !== null ||
        deleteSess !== null ||
        newProjectOpen ||
        renameProjectOpen ||
        exportProjectOpen ||
        importProjectOpen ||
        deleteProjectOpen ||
        voiceModalOpen ||
        openDocNodeId !== null ||
        openSheetNodeId !== null ||
        forceRemoveEmpTarget !== null ||
        loginBindEmp !== null ||
        importMindMapOpen ||
        sendMuseDialog !== null
      ) {
        return;
      }
      setFloatingOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    floatingOpen,
    editGroup,
    createEmpAt,
    packNodeIds,
    quickMembersGroup,
    newSession,
    deleteGroup,
    deleteSess,
    newProjectOpen,
    renameProjectOpen,
    exportProjectOpen,
    importProjectOpen,
    deleteProjectOpen,
    voiceModalOpen,
    openDocNodeId,
    openSheetNodeId,
    forceRemoveEmpTarget,
    loginBindEmp,
    importMindMapOpen,
    sendMuseDialog,
  ]);

  const startBubblePointerDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    bubbleDragRef.current = { active: true, startY: e.clientY, startPct: bubbleTopPct, moved: false };
    let latestPct = bubbleTopPct;
    const onMove = (ev: PointerEvent) => {
      const drag = bubbleDragRef.current;
      if (!drag.active) return;
      const dy = ev.clientY - drag.startY;
      if (Math.abs(dy) > 5) drag.moved = true;
      if (!drag.moved) return;
      const rect = canvasStageRef.current?.getBoundingClientRect();
      const stageH = Math.max(260, rect?.height ?? 600);
      latestPct = Math.max(14, Math.min(72, Math.round((drag.startPct + (dy / stageH) * 100) * 10) / 10));
      setBubbleTopPct(latestPct);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const drag = bubbleDragRef.current;
      drag.active = false;
      if (drag.moved) {
        try {
          localStorage.setItem("nm_mindmap_bubble_y", String(latestPct));
        } catch {
          /* ignore */
        }
      } else {
        setFloatingOpen((cur) => !cur);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  if (activeBoardNode && workflowGraph) {
    return (
      <div className={cx("flex min-h-0 flex-1 flex-col gap-2", compactHeader ? "pb-3" : "mt-4 pb-5")}>
        <PureRefBoardView
          node={activeBoardNode}
          graph={workflowGraph}
          employees={employees}
          groups={groups}
          onSave={handleSaveBoard}
          onExit={() => setOpenBoardNodeId(null)}
          onExportPack={(ids) => void handleExportPack(ids)}
          onOpenExternalGroupSession={(sid, gid) => {
            setOpenBoardNodeId(null);
            setSelectedGroupId(gid);
            setSelectedSessionId(sid);
            openFloatingPane("chat");
          }}
        />
      </div>
    );
  }

  return (
    <div className={cx("flex min-h-0 flex-1 flex-col gap-2.5", compactHeader ? "pb-3" : "mt-4 pb-5")}>
      {/* Top Workspace Toolbar: Multi-Project Switcher + Quick actions + Fusion / Full / Tree / List switcher + Mind-Map Settings menu */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-[10px] border border-line bg-surface/80 px-1.5 py-0.5">
            <FolderKanban className="size-3.5 shrink-0 text-accent-ink" aria-hidden />
            <Select
              aria-label={t("Chọn dự án sơ đồ")}
              value={wfGraphId}
              onChange={(e) => {
                wfProjects.switchProject(e.target.value);
                setSelectedNodeIds([]);
                setSelectedEdgeId(null);
              }}
              className="h-7 w-auto max-w-[190px] border-0 bg-transparent py-0 text-xs font-medium shadow-none focus:ring-0"
            >
              {(wfProjects.projects.length > 0
                ? wfProjects.projects
                : [{ id: wfGraphId, name: workflowGraph?.name ?? t("Sơ đồ đội ngũ AI"), nodeCount: workflowGraph?.nodes.length ?? 0 }]
              ).map((p) => {
                const displayName =
                  p.name === "Sơ đồ vận hành đội ngũ AI"
                    ? getLocale() === "zh"
                      ? "AI 团队思维导图"
                      : "AI Team Mind Map"
                    : p.name;
                return (
                  <option key={p.id} value={p.id}>
                    {displayName} ({p.nodeCount})
                  </option>
                );
              })}
            </Select>
            <IconButton
              label={getLocale() === "zh" ? "重命名当前项目" : "Rename Project"}
              size="sm"
              onClick={() => setRenameProjectOpen(true)}
            >
              <Pencil className="size-3.5" />
            </IconButton>
            <IconButton label={t("Tạo dự án sơ đồ mới")} size="sm" onClick={() => setNewProjectOpen(true)}>
              <Plus className="size-3.5" />
            </IconButton>
            <IconButton label={t("Nhân bản dự án hiện tại")} size="sm" onClick={() => void handleDuplicateProject()}>
              <Copy className="size-3.5" />
            </IconButton>
            <IconButton
              label={getLocale() === "zh" ? "导出当前项目 (.nmpack / Markdown / JSON)" : "Export Project"}
              size="sm"
              onClick={() => setExportProjectOpen(true)}
            >
              <Download className="size-3.5" />
            </IconButton>
            <IconButton
              label={getLocale() === "zh" ? "导入项目 / 灵感包为新项目" : "Import Project"}
              size="sm"
              onClick={() => setImportProjectOpen(true)}
            >
              <Upload className="size-3.5" />
            </IconButton>
            {wfProjects.projects.length > 1 && (
              <IconButton label={t("Xoá dự án hiện tại")} size="sm" onClick={() => setDeleteProjectOpen(true)}>
                <Trash2 className="size-3.5" />
              </IconButton>
            )}
          </div>
          <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setEditGroup("new")}>
            {t("Tạo nhóm")}
          </Button>
          {groups.length > 0 && (
            <>
              <Button
                size="sm"
                icon={<MessagesSquare className="size-4" />}
                onClick={() =>
                  setNewSession({
                    scope: "group",
                    mode: "chat",
                    groupId: activeGroup?.id ?? groups[0]?.id ?? null,
                  })
                }
              >
                {t("Tạo nhóm chat")}
              </Button>
              <Button
                size="sm"
                icon={<BookOpen className="size-4" />}
                onClick={() =>
                  setNewSession({
                    scope: groups.length >= 2 ? "cross" : "group",
                    mode: groups.length >= 2 ? "chat" : "study",
                    groupId: activeGroup?.id ?? groups[0]?.id ?? null,
                  })
                }
              >
                {groups.length >= 2 ? t("Họp liên nhóm") : t("Tổ chức học")}
              </Button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={floatingOpen ? "primary" : "secondary"}
            icon={floatingOpen ? <PanelRightClose className="size-3.5" /> : <PanelRightOpen className="size-3.5" />}
            onClick={() => setFloatingOpen((v) => !v)}
            title={
              getLocale() === "zh"
                ? "展开或收起右侧悬浮工作窗（群聊、单聊、属性、总库、列表）"
                : "Toggle floating workspace drawer (Chat, Direct, Inspector, Library, Lists)"
            }
          >
            {floatingOpen
              ? getLocale() === "zh"
                ? "收起悬浮窗"
                : "Hide Panel"
              : getLocale() === "zh"
                ? floatingBadgeCount > 0
                  ? `悬浮工作窗 (${formatNumber(floatingBadgeCount)})`
                  : "悬浮工作窗"
                : floatingBadgeCount > 0
                  ? `Floating Panel (${formatNumber(floatingBadgeCount)})`
                  : "Floating Panel"}
          </Button>
          {headerExtra}
        </div>
      </div>

      {Object.values(pendingBinds).length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent-soft/45 px-3 py-2 text-xs">
          {Object.values(pendingBinds).map((info) => (
            <div key={info.accountId} className="flex flex-wrap items-center gap-2">
              <Spinner />
              <span className="font-medium text-ink">
                {t("Đang chờ bạn đăng nhập tài khoản Muse “{alias}” — xong sẽ tự gắn cho {name}", {
                  alias: info.alias,
                  name: info.employeeName,
                })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => navigate(`/accounts/${info.accountId}/takeover?login=1`)}
              >
                {t("Mở trang hướng dẫn đăng nhập")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => cancelAccountAutoBind(info.accountId)}
              >
                {t("Đóng")}
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Default 100% Full-Screen Mind-Map Canvas + Mobile-Style Floating Bubble & Overlay Workspace Drawer */}
      <div ref={canvasStageRef} className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-[380px] min-w-0 flex-1 flex-col">
          {workflowGraph ? (
            <WorkflowCanvas
              graph={workflowGraph}
              groups={groups}
              employees={employees}
              sessions={sessions}
              portalOrders={portalOrders}
              selectedNodeIds={selectedNodeIds}
              selectedEdgeId={selectedEdgeId}
              onSelectNodes={(ids) => {
                setSelectedNodeIds(ids);
                if (ids.length === 1) {
                  const n = workflowGraph.nodes.find((x) => x.id === ids[0]);
                  if (n?.kind === "group" && n.refId) setSelectedGroupId(n.refId);
                  else if (n?.kind === "employee" && n.refId) setSelectedDirectEmpId(n.refId);
                }
              }}
              onSelectEdge={(eid) => setSelectedEdgeId(eid)}
              onInspectNode={(nid) => {
                setSelectedNodeIds([nid]);
                setSelectedEdgeId(null);
                openFloatingPane("inspector");
              }}
              onInspectEdge={(eid) => {
                setSelectedEdgeId(eid);
                setSelectedNodeIds([]);
                openFloatingPane("inspector");
              }}
              onTogglePaused={(paused) => void wfTogglePaused(paused)}
              onMoveNodes={(moves) => void wfMoveNodes(moves)}
              onDeleteNodes={(ids) => void wfDeleteNodes(ids)}
              onToggleGroupExpand={(gNode, expand) => void wfToggleGroupExpand(gNode, expand)}
              onRecallGroupMembers={(gNode) => void wfRecallGroupMembers(gNode)}
              onDropEmployeeIntoGroup={(eNode, gNode) => void wfDropEmployeeIntoGroup(eNode, gNode)}
              onUndockEmployeeFromGroup={(eNode, pos) => void wfUndockEmployeeFromGroup(eNode, pos)}
              onCreateNode={(spec) => void wfCreateNode(spec)}
              onCreateEmployeeAt={(pos) => setCreateEmpAt(pos)}
              onCreateGroupAt={(pos) => {
                setPendingGroupCanvasPos(pos);
                setPendingGroupBindNodeId(null);
                setEditGroup("new");
              }}
              onGroupSelectedEmployees={(ids) => setPackNodeIds(ids)}
              onCreateEdge={(spec) => void wfCreateEdge(spec)}
              onDeleteEdge={(eid) => void wfDeleteEdge(eid)}
              onOpenGroupChat={(gid, mode) => openChatForGroups([gid], mode)}
              onOpenGroupKnowledge={(gid) => {
                setSelectedGroupId(gid);
                openFloatingPane("knowledge");
              }}
              onQuickAddGroupMembers={(g) => setQuickMembersGroup(g)}
              onSetGroupLeader={(g, empId) => void setGroupLeaderNow(g, empId)}
              onOpenEmployeeChat={openDirectChatForEmp}
              onOpenEmployeeProfile={(empId) => navigate(`/employees/${empId}`)}
              onOpenLibrary={openLibraryPane}
              onControlAccount={(accId) => void controlMuseAccount(accId)}
              onReloginAccount={(accId) => void reloginMuseAccount(accId)}
              accounts={accounts}
              externalAccounts={externalAccounts}
              onLoginNewAccountForEmployee={(emp) => setLoginBindEmp(emp)}
              onBindAccountToEmployee={(emp, acc) => void bindAccountToEmployee(emp, acc)}
              onMountBrowserForEmployee={(empNode, preset) => void mountBrowserForEmployee(empNode, preset)}
              onMountExistingExternalAccount={(empNode, extAcc) => void mountExistingExternalAccount(empNode, extAcc)}
              onPlaceExistingExternalAccount={(extAcc, pos) => void placeExternalAccountOnCanvas(extAcc, pos)}
              onCreateAndPlaceBrowser={(preset, pos) => void createAndPlaceBrowserOnCanvas(preset, pos)}
              onForceDetachEmployee={(emp) => void forceDetachEmpNow(emp)}
              onForceRemoveEmployee={(emp) => setForceRemoveEmpTarget(emp)}
              onApproveGroupNode={(gid, nid) => void approveGroupAll(gid, nid)}
              onSpawnIdeaChild={(pid) => void wfSpawnIdea(pid, "child")}
              onSpawnIdeaSibling={(aid) => void wfSpawnIdea(aid, "sibling")}
              onToggleIdeaCollapse={(node) => void wfToggleIdeaCollapse(node)}
              onSendIdeaToDirectChat={sendIdeaToDirectChat}
              onSendIdeaToGroupChat={sendIdeaToGroupChat}
              onSendMindMapToMuse={(mode, nid) => setSendMuseDialog({ mode, nodeId: nid ?? null })}
              onOpenImportMindMap={() => setImportMindMapOpen(true)}
              onOpenBoard={(nid) => setOpenBoardNodeId(nid)}
              onOpenDoc={(node) => setOpenDocNodeId(node.id)}
              onOpenSheet={(node) => setOpenSheetNodeId(node.id)}
              onOpenVoiceNote={() => setVoiceModalOpen(true)}
              onAutoLayoutTree={() => void handleAutoLayoutTree()}
              onToggleStickyMode={(node) => void handleToggleStickyMode(node)}
              onExportPack={(ids) => void handleExportPack(ids)}
              onImportPack={(mode, pos) => void handleImportPack(mode, pos)}
              onPickImagePackAt={(mode, tid, pos) => void handlePickImagePackAt(mode, tid, pos)}
              onPasteImageFiles={(files, tid, pos) => void handlePasteImageFiles(files, tid, pos)}
              onPasteRichClipboard={(html, text, tid, pos) => void handlePasteRichClipboard(html, text, tid, pos)}
              onDropMindMapFile={(file, pos) => void handleDropMindMapFile(file, pos)}
              onApplyPreset={(preset) => void wfApplyPreset(preset)}
              onSyncAsset={(nid) => void wfSyncAsset(nid)}
              onOpenToolBrowser={(node) => void wfOpenToolBrowser(node)}
              onInspectToolBrowser={(node) => void wfInspectToolBrowser(node)}
              onStartRunFromNode={(nid) => {
                setRunEntryNodeId(nid);
                openFloatingPane("runs");
              }}
              onOpenRunsPanel={() => openFloatingPane("runs")}
              pendingApprovalCount={wfRuns.approvals.length}
              nodeRunStatus={nodeRunStatus}
              browserSnapshots={browserSnapshots}
            />
          ) : (
            <div className="glass-card flex flex-1 items-center justify-center rounded-lg">
              <Spinner label={t("Đang tải")} />
            </div>
          )}
        </div>

        {/* Mobile-Style Floating Assistive Bubble (visible on right edge when floating panel is collapsed) */}
        {!floatingOpen && (
          <button
            type="button"
            onPointerDown={startBubblePointerDrag}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setFloatingOpen(true);
              }
            }}
            style={{ top: `${bubbleTopPct}%` }}
            aria-label={getLocale() === "zh" ? "打开悬浮工作窗" : "Open floating workspace panel"}
            title={
              getLocale() === "zh"
                ? "点一下弹出悬浮工作窗（群聊 / 单聊 / 节点属性 / 总库 / 群组列表）· 按住可上下拖动位置"
                : "Click to open floating workspace panel (drag vertically to move)"
            }
            className={cx(
              "group absolute right-3 z-30 flex size-12 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-accent/55 bg-surface/95 text-accent-ink shadow-xl backdrop-blur-md transition-transform duration-150 hover:scale-105 hover:border-accent hover:bg-surface active:scale-95",
              wfRuns.approvals.length > 0 && "ring-4 ring-attention/35",
            )}
          >
            <MessagesSquare className="size-5 transition-transform group-hover:scale-105" aria-hidden />
            <ChevronLeft className="absolute left-1 size-3 opacity-60 transition-transform group-hover:-translate-x-0.5" aria-hidden />
            {wfRuns.approvals.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-attention px-1 font-mono text-[10px] font-bold text-white shadow-sm">
                {wfRuns.approvals.length > 99 ? "99+" : formatNumber(wfRuns.approvals.length)}
              </span>
            )}
            {runningSessionCount > 0 && (
              <span
                className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-surface bg-ok"
                title={getLocale() === "zh" ? "有群聊正在运行" : "Active chat running"}
              />
            )}
          </button>
        )}

        {/* Floating Overlay Workspace Window (keeps full-screen canvas intact underneath) */}
        {floatingOpen && (
          <aside
            aria-label={getLocale() === "zh" ? "悬浮工作窗" : "Floating Workspace Panel"}
            className={cx(
              "absolute bottom-3 right-3 top-3 z-30 flex max-w-[calc(100%-24px)] flex-col transition-[width] duration-200",
              floatingWide ? "w-[min(700px,92vw)]" : "w-[min(490px,88vw)]",
            )}
          >
            {/* Docked Floating Bubble Handle on the left edge: click again to collapse back to full-screen canvas */}
            <button
              type="button"
              onPointerDown={startBubblePointerDrag}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setFloatingOpen(false);
                }
              }}
              style={{ top: `${bubbleTopPct}%` }}
              aria-label={getLocale() === "zh" ? "收起悬浮工作窗" : "Collapse floating workspace panel"}
              title={
                getLocale() === "zh"
                  ? "再次点击收起悬浮工作窗，回到全屏画布（按住可上下拖动位置）"
                  : "Click to collapse floating panel back to full-screen canvas"
              }
              className="group absolute -left-6 z-40 flex size-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-accent/60 bg-surface/95 text-accent-ink shadow-xl backdrop-blur-md transition-transform duration-150 hover:scale-105 hover:border-accent hover:bg-surface active:scale-95"
            >
              <ChevronRight className="size-5 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </button>

            <main className="glass-strong flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-line-strong shadow-2xl">
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <Segmented<"chat" | "direct" | "library" | "inspector" | "runs" | "knowledge">
                    label={t("Chế độ xem nhóm")}
                    size="sm"
                    dense
                    value={viewPane}
                    onChange={(v) => setViewPane(v)}
                    options={[
                      { value: "chat", label: t("Phòng chat"), icon: <MessagesSquare className="size-3.5" aria-hidden /> },
                      { value: "direct", label: t("Chat riêng"), icon: <MessageSquare className="size-3.5" aria-hidden />, disabled: employees.length === 0 },
                      {
                        value: "library",
                        label: brokenEmpCount > 0 ? t("Tổng kho ({n})", { n: formatNumber(brokenEmpCount) }) : t("Tổng kho"),
                        icon: <Library className="size-3.5" aria-hidden />,
                        disabled: !workflowGraph,
                      },
                      { value: "inspector", label: t("Thuộc tính"), icon: <Settings2 className="size-3.5" aria-hidden />, disabled: !workflowGraph },
                      {
                        value: "runs",
                        label: wfRuns.approvals.length > 0 ? t("Chạy & Duyệt ({n})", { n: formatNumber(wfRuns.approvals.length) }) : t("Chạy & Duyệt"),
                        icon: <Play className="size-3.5" aria-hidden />,
                        disabled: !workflowGraph,
                      },
                      { value: "knowledge", label: t("Kiến thức nhóm"), icon: <BookOpen className="size-3.5" aria-hidden />, disabled: !activeGroup },
                    ]}
                  />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <IconButton
                    size="sm"
                    label={floatingWide ? (getLocale() === "zh" ? "标准宽度" : "Normal width") : getLocale() === "zh" ? "加宽悬浮窗" : "Wider panel"}
                    onClick={() => setFloatingWide((w) => !w)}
                  >
                    {floatingWide ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                  </IconButton>
                  <IconButton
                    size="sm"
                    label={getLocale() === "zh" ? "收起悬浮窗 (Esc)" : "Collapse panel (Esc)"}
                    onClick={() => setFloatingOpen(false)}
                  >
                    <X className="size-4" />
                  </IconButton>
                </div>
              </div>

              {/* Merged Groups & Sessions Quick Bar inside Chat Pane (replaces standalone List View) */}
              {viewPane === "chat" && (
                <div className="flex flex-col border-b border-line/80 bg-surface/55">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-1.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowGroupListDrawer((v) => !v)}
                        className={cx(
                          "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors",
                          showGroupListDrawer
                            ? "border-accent bg-accent-soft/60 text-accent-ink"
                            : "border-line bg-surface/80 text-ink-2 hover:bg-surface hover:text-ink",
                        )}
                      >
                        <List className="size-3.5" aria-hidden />
                        <span>
                          {getLocale() === "zh"
                            ? `群组与会话 (${formatNumber(groups.length)}/${formatNumber(filteredSessions.length)})`
                            : `Groups & Chats (${formatNumber(groups.length)}/${formatNumber(filteredSessions.length)})`}
                        </span>
                      </button>
                      {filteredSessions.length > 0 && (
                        <div className="flex items-center gap-1">
                          <Select
                            aria-label={t("Chọn phòng chat")}
                            value={resolvedSessionId ?? ""}
                            onChange={(e) => {
                              setSelectedSessionId(e.target.value || null);
                              setShowGroupListDrawer(false);
                            }}
                            className="h-7 w-auto max-w-[175px] text-xs"
                          >
                            {filteredSessions.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.title} ({s.round})
                              </option>
                            ))}
                          </Select>
                          {detail?.session && (
                            <IconButton label={t("Xoá phiên trao đổi")} size="sm" onClick={() => setDeleteSess(detail.session)}>
                              <Trash2 className="size-3.5" />
                            </IconButton>
                          )}
                        </div>
                      )}
                    </div>
                    {activeGroup && (
                      <span className="truncate text-[11px] text-ink-2">
                        <strong className="text-ink">{activeGroup.name}</strong>
                      </span>
                    )}
                  </div>

                  {showGroupListDrawer && (
                    <div className="scroll-area grid max-h-[300px] grid-cols-1 gap-2 border-t border-line/70 bg-canvas/45 p-2.5 sm:grid-cols-2">
                      {/* Merged Groups list */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-xs font-semibold text-ink">{t("Các nhóm ({n})", { n: formatNumber(groups.length) })}</span>
                          {selectedGroupId && (
                            <button type="button" className="text-[11px] font-medium text-accent-ink hover:underline" onClick={() => setSelectedGroupId(null)}>
                              {t("Xem tất cả")}
                            </button>
                          )}
                        </div>
                        {groups.length === 0 ? (
                          <p className="px-1 py-2 text-xs text-ink-2">{t("Chưa có nhóm nào. Bấm “Tạo nhóm” để phân công trưởng nhóm và thành viên.")}</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {groups.map((g) => {
                              const leader = g.leaderId ? empMap.get(g.leaderId) : null;
                              const active = selectedGroupId === g.id;
                              return (
                                <div
                                  key={g.id}
                                  className={cx(
                                    "rounded-[10px] border p-2 transition-colors",
                                    active ? "border-accent bg-accent-soft/45" : "border-line bg-surface/80 hover:bg-surface",
                                  )}
                                >
                                  <div className="flex items-start gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedGroupId(active ? null : g.id)}
                                      className="min-w-0 flex-1 text-left"
                                    >
                                      <div className="flex items-center gap-1">
                                        <span className="truncate text-xs font-semibold text-ink">{g.name}</span>
                                        <span className="rounded-full bg-ink/8 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">{g.memberIds.length}</span>
                                      </div>
                                      <div className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-2">
                                        <Crown className="size-3 shrink-0 text-attention-ink" aria-hidden />
                                        <span className="truncate">
                                          {leader ? `${leader.name} (@${leader.handle})` : t("Chưa chọn trưởng nhóm")}
                                        </span>
                                      </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                      <IconButton label={t("Sửa nhóm")} size="sm" onClick={() => setEditGroup(g)}>
                                        <Users className="size-3" />
                                      </IconButton>
                                      <IconButton label={t("Xoá nhóm")} size="sm" onClick={() => setDeleteGroup(g)}>
                                        <Trash2 className="size-3" />
                                      </IconButton>
                                    </div>
                                  </div>
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 px-1.5 text-[11px]"
                                      icon={<BookOpen className="size-3" />}
                                      onClick={() => {
                                        setSelectedGroupId(g.id);
                                        setNewSession({ scope: "group", mode: "study", groupId: g.id });
                                      }}
                                    >
                                      {t("Tổ chức học")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 px-1.5 text-[11px]"
                                      icon={<Send className="size-3" />}
                                      onClick={() => {
                                        setSelectedGroupId(g.id);
                                        setNewSession({ scope: "group", mode: "task", groupId: g.id });
                                      }}
                                    >
                                      {t("Giao việc nhóm")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 px-1.5 text-[11px]"
                                      onClick={() => {
                                        setSelectedGroupId(g.id);
                                        setShowGroupListDrawer(false);
                                        setViewPane("knowledge");
                                      }}
                                    >
                                      {t("Kiến thức")}
                                    </Button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Merged Sessions list */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-xs font-semibold text-ink">{t("Phiên trao đổi ({n})", { n: formatNumber(filteredSessions.length) })}</span>
                          {groups.length > 0 && (
                            <button
                              type="button"
                              className="text-[11px] font-medium text-accent-ink hover:underline"
                              onClick={() => setNewSession({ scope: "group", mode: "chat", groupId: activeGroup?.id ?? groups[0]?.id ?? null })}
                            >
                              + {t("Mở phiên mới")}
                            </button>
                          )}
                        </div>
                        {filteredSessions.length === 0 ? (
                          <p className="px-1 py-2 text-xs text-ink-2">{t("Chưa có cuộc trao đổi nào. Chọn “Tổ chức học”, “Giao việc nhóm” hoặc “Họp liên nhóm” để bắt đầu.")}</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {filteredSessions.map((s) => {
                              const selected = resolvedSessionId === s.id;
                              return (
                                <div
                                  key={s.id}
                                  className={cx(
                                    "flex items-start gap-1.5 rounded-[10px] border p-2 transition-colors",
                                    selected ? "border-accent bg-accent-soft/45" : "border-line bg-surface/80 hover:bg-surface",
                                  )}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedSessionId(s.id);
                                      setShowGroupListDrawer(false);
                                    }}
                                    className="min-w-0 flex-1 text-left"
                                  >
                                    <div className="flex items-center gap-1">
                                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">{s.title}</span>
                                      <span className="font-mono text-[10px] text-ink-2">
                                        {s.round}/{s.maxRounds}
                                      </span>
                                    </div>
                                    <div className="mt-1 flex flex-wrap items-center gap-1">
                                      <Pill tone={SESSION_TONE[s.state]} className="h-4 px-1.5 text-[10px]">
                                        {t(SESSION_LABEL[s.state])}
                                      </Pill>
                                      <span className="rounded-full bg-ink/6 px-1.5 py-0.5 text-[10px] text-ink-2">
                                        {s.scope === "cross" ? t("Liên nhóm") : t(MODE_LABEL[s.mode])}
                                      </span>
                                      <span className="text-[10px] text-ink-3">{formatAgo(s.updatedAt, now)}</span>
                                    </div>
                                  </button>
                                  <IconButton label={t("Xoá phiên trao đổi")} size="sm" onClick={() => setDeleteSess(s)}>
                                    <Trash2 className="size-3" />
                                  </IconButton>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {viewPane === "runs" && workflowGraph ? (
                <WorkflowRunPanel
                  graph={workflowGraph}
                  runs={wfRuns.runs}
                  approvals={wfRuns.approvals}
                  audit={wfRuns.audit}
                  selectedRunId={wfRuns.selectedRunId}
                  detail={wfRuns.detail}
                  defaultEntryNodeId={runEntryNodeId}
                  onSelectRun={(rid) => wfRuns.setSelectedRunId(rid)}
                  onStarted={(d) => {
                    wfRuns.setSelectedRunId(d.run.id);
                    wfRuns.setDetail(d);
                    void wfRuns.reloadAll();
                  }}
                  onReload={() => void wfRuns.reloadAll()}
                />
              ) : viewPane === "inspector" && workflowGraph ? (
                <WorkflowInspectorPane
                  graph={workflowGraph}
                  node={inspectedNode}
                  edge={inspectedEdge}
                  groups={groups}
                  employees={employees}
                  onSaveNode={wfSaveNode}
                  onDeleteNode={(id) => void wfDeleteNodes([id])}
                  onSaveEdge={wfSaveEdge}
                  onDeleteEdge={(id) => void wfDeleteEdge(id)}
                  onCreateGroupForNode={(nodeId) => {
                    setPendingGroupBindNodeId(nodeId);
                    setPendingGroupCanvasPos(null);
                    setEditGroup("new");
                  }}
                  onOpenGroupChat={(gid) => openChatForGroups([gid], "chat")}
                  onOpenEmployeeChat={openDirectChatForEmp}
                  onSyncAsset={wfSyncAsset}
                  onSpawnIdeaChild={(nid) => void wfSpawnIdea(nid, "child")}
                  onSendIdeaToDirectChat={sendIdeaToDirectChat}
                  onSendIdeaToGroupChat={sendIdeaToGroupChat}
                  onLoginNewAccountForEmployee={(emp) => setLoginBindEmp(emp)}
                  onControlAccount={(accId) => void controlMuseAccount(accId)}
                  onReloginAccount={(accId) => void reloginMuseAccount(accId)}
                  onForceDetachEmployee={(emp) => void forceDetachEmpNow(emp)}
                  onMountExistingExternalAccount={(empNode, extAcc) => void mountExistingExternalAccount(empNode, extAcc)}
                  onOpenToolBrowser={(node) => void wfOpenToolBrowser(node)}
                  onSendMindMapToMuse={(mode, nid) => setSendMuseDialog({ mode, nodeId: nid ?? null })}
                  onOpenBoard={(nid) => setOpenBoardNodeId(nid)}
                  onExportPack={(ids) => void handleExportPack(ids)}
                />
              ) : viewPane === "library" && workflowGraph ? (
                <WorkflowLibraryPane
                  graph={workflowGraph}
                  employees={employees}
                  groups={groups}
                  templates={wfProjects.templates}
                  onPlaceEmployee={(emp) => {
                    const pos = nextLibraryPlacePos();
                    void wfCreateNode({ kind: "employee", title: emp.name, refId: emp.id, x: pos.x, y: pos.y });
                  }}
                  onPlaceGroup={(grp) => {
                    const pos = nextLibraryPlacePos();
                    void wfCreateNode({ kind: "group", title: grp.name, refId: grp.id, x: pos.x, y: pos.y });
                  }}
                  onPlaceTemplate={(tpl) => {
                    const pos = nextLibraryPlacePos();
                    void wfCreateNode({ kind: tpl.kind, title: tpl.title, x: pos.x, y: pos.y, config: { ...tpl.config } });
                  }}
                  onOpenEmployeeChat={openDirectChatForEmp}
                  onOpenGroupChat={(gid) => openChatForGroups([gid], "chat")}
                  onControlAccount={(accId) => void controlMuseAccount(accId)}
                  onLoginNewAccountForEmployee={(emp) => setLoginBindEmp(emp)}
                  onApproveGroup={(gid) => approveGroupAll(gid)}
                  onCleaned={() => {
                    void wfProjects.reloadActive();
                    void wfProjects.reloadProjects();
                  }}
                />
              ) : viewPane === "direct" ? (
                <EmployeeDirectChatPane
                  graph={workflowGraph}
                  employee={directEmp}
                  employees={employees}
                  onSelectEmployee={(id) => setSelectedDirectEmpId(id)}
                  onControlAccount={(accId) => void controlMuseAccount(accId)}
                  pendingPrompt={pendingDirectPrompt}
                  onExtractToCanvas={(replyText, anchorId) => void extractReplyToCanvas(replyText, anchorId)}
                />
              ) : viewPane === "knowledge" && activeGroup ? (
                <GroupKnowledgePane key={activeGroup.id} group={activeGroup} employees={employees} />
              ) : resolvedSessionId && detail ? (
                <GroupSessionRoom
                  graph={workflowGraph}
                  detail={detail}
                  groups={groups}
                  onReload={reload}
                  pendingMention={pendingMention}
                  onExtractToCanvas={(replyText) => void extractReplyToCanvas(replyText)}
                />
              ) : loadingDetail ? (
                <div className="flex flex-1 items-center justify-center">
                  <Spinner label={t("Đang tải")} />
                </div>
              ) : (
                <Empty
                  icon={<MessagesSquare className="size-6" />}
                  title={groups.length === 0 ? t("Chia nhân viên thành các nhóm chuyên trách") : t("Chọn một phiên trao đổi hoặc mở phiên mới")}
                  body={t("Mỗi nhóm có một trưởng nhóm đứng ra điều phối học tập, chia nhỏ công việc, trao đổi giữa các thành viên hoặc họp liên nhóm và đồng bộ kinh nghiệm vào ký ức cả nhóm.")}
                  action={
                    groups.length === 0 ? (
                      <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditGroup("new")}>
                        {t("Tạo nhóm đầu tiên")}
                      </Button>
                    ) : (
                      <Button variant="primary" icon={<MessagesSquare className="size-4" />} onClick={() => setNewSession({ scope: "group", mode: "chat", groupId: activeGroup?.id ?? groups[0]!.id })}>
                        {t("Tạo nhóm chat")}
                      </Button>
                    )
                  }
                />
              )}
            </main>
          </aside>
        )}
      </div>

      <GroupEditDialog
        open={editGroup !== null}
        initial={editGroup === "new" ? null : editGroup}
        employees={employees}
        groups={groups}
        onCreated={(g) => {
          setSelectedGroupId(g.id);
          if (pendingGroupBindNodeId) {
            void wfSaveNode(pendingGroupBindNodeId, { refId: g.id, title: g.name });
            setPendingGroupBindNodeId(null);
          } else if (pendingGroupCanvasPos) {
            void wfCreateNode({ kind: "group", title: g.name, refId: g.id, x: pendingGroupCanvasPos.x, y: pendingGroupCanvasPos.y });
            setPendingGroupCanvasPos(null);
          }
        }}
        onClose={() => {
          setEditGroup(null);
          setPendingGroupCanvasPos(null);
          setPendingGroupBindNodeId(null);
        }}
      />

      <CreateEmployeeDialog
        open={createEmpAt !== null}
        source="none"
        onCreated={(emp) => {
          const pos = createEmpAt ?? { x: 160, y: 160 };
          setCreateEmpAt(null);
          setSelectedDirectEmpId(emp.id);
          void wfCreateNode({ kind: "employee", title: emp.name, refId: emp.id, x: pos.x, y: pos.y });
        }}
        onClose={() => setCreateEmpAt(null)}
      />

      <PackNodesToGroupDialog
        open={packNodeIds !== null && packNodes.length > 0}
        selectedNodes={packNodes}
        employees={employees}
        onConfirm={wfPackSelectedGroup}
        onClose={() => setPackNodeIds(null)}
      />

      <QuickGroupMembersDialog
        group={quickMembersGroup}
        employees={employees}
        onClose={() => setQuickMembersGroup(null)}
      />

      <StartGroupSessionDialog
        open={newSession !== null}
        initial={newSession}
        groups={groups}
        onCreated={(sid) => {
          setSelectedSessionId(sid);
          setShowGroupListDrawer(false);
          openFloatingPane("chat");
        }}
        onClose={() => setNewSession(null)}
      />

      <Confirm
        open={deleteGroup !== null}
        danger
        safeFocus
        busy={busy}
        title={t("Xoá nhóm {name}?", { name: deleteGroup?.name ?? "" })}
        body={t("Các nhân viên trong nhóm không bị xoá, chỉ gỡ khỏi nhóm này.")}
        confirmLabel={t("Xoá nhóm")}
        onConfirm={() => void removeGroupNow()}
        onCancel={() => setDeleteGroup(null)}
      />

      <Confirm
        open={deleteSess !== null}
        danger
        safeFocus
        busy={busy}
        title={t("Xoá phiên trao đổi?")}
        body={t("Lịch sử tin nhắn trong phiên “{title}” sẽ bị xoá.", { title: deleteSess?.title ?? "" })}
        confirmLabel={t("Xoá")}
        onConfirm={() => void removeSessionNow()}
        onCancel={() => setDeleteSess(null)}
      />

      <Dialog
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        title={t("Tạo dự án sơ đồ mới")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewProjectOpen(false)}>
              {t("Huỷ")}
            </Button>
            <Button variant="primary" loading={busy} disabled={!newProjectName.trim()} onClick={() => void handleCreateProject()}>
              {t("Tạo dự án")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-ink-2">
            {t("Mỗi dự án là một bảng sơ đồ riêng biệt, dùng chung toàn bộ nhân viên, nhóm và mẫu nút từ Tổng kho.")}
          </p>
          <Field label={t("Tên dự án")} htmlFor="wf-project-name">
            <TextInput
              id="wf-project-name"
              value={newProjectName}
              placeholder={t("VD: Kênh YouTube Shorts tháng 5")}
              onChange={(e) => setNewProjectName(e.target.value)}
            />
          </Field>
          <Field label={t("Mô tả ngắn (tuỳ chọn)")} htmlFor="wf-project-desc">
            <TextArea
              id="wf-project-desc"
              rows={2}
              value={newProjectDesc}
              placeholder={t("Mục tiêu hoặc quy trình chính của dự án này…")}
              onChange={(e) => setNewProjectDesc(e.target.value)}
            />
          </Field>
          <Field label={t("Khung khởi tạo ban đầu")} htmlFor="wf-project-tpl">
            <Select
              id="wf-project-tpl"
              value={newProjectTemplate}
              onChange={(e) => setNewProjectTemplate(e.target.value as typeof newProjectTemplate)}
            >
              <option value="brainstorm_starter">{t("Bảng phát tán ý tưởng cục bộ (Tab / Enter mọc nhánh)")}</option>
              <option value="christian_studio">{t("Khung 8 nhóm video ngắn Cơ Đốc (Mỹ / Canada / Úc / NZ)")}</option>
              <option value="studio_pipeline">{t("Dây chuyền xưởng phim AI + Cổng duyệt sửa lỗi")}</option>
              <option value="blank">{t("Bảng trống (chỉ có 1 cổng đầu vào)")}</option>
            </Select>
          </Field>
        </div>
      </Dialog>

      <Confirm
        open={deleteProjectOpen}
        danger
        safeFocus
        busy={busy}
        title={t("Xoá dự án {name}?", { name: workflowGraph?.name ?? "" })}
        body={t("Chỉ xoá bố cục sơ đồ của dự án này. Tất cả nhân viên, nhóm và tài khoản Muse trong Tổng kho vẫn được giữ nguyên.")}
        confirmLabel={t("Xoá dự án")}
        onConfirm={() => void handleDeleteProject()}
        onCancel={() => setDeleteProjectOpen(false)}
      />

      <RenameProjectDialog
        open={renameProjectOpen}
        onClose={() => setRenameProjectOpen(false)}
        initialName={
          workflowGraph?.name === "Sơ đồ vận hành đội ngũ AI"
            ? getLocale() === "zh"
              ? "AI 团队思维导图"
              : "AI Team Mind Map"
            : (workflowGraph?.name ?? "")
        }
        initialDescription={workflowGraph?.description ?? ""}
        onSave={handleRenameProject}
      />

      <ExportProjectDialog
        open={exportProjectOpen}
        onClose={() => setExportProjectOpen(false)}
        graphId={wfGraphId}
        projectName={
          workflowGraph?.name === "Sơ đồ vận hành đội ngũ AI"
            ? getLocale() === "zh"
              ? "AI 团队思维导图"
              : "AI Team Mind Map"
            : (workflowGraph?.name ?? "New-muse")
        }
      />

      <ImportProjectDialog
        open={importProjectOpen}
        onClose={() => setImportProjectOpen(false)}
        graphId={wfGraphId}
        onImported={async (createdGraphId) => {
          await wfProjects.reloadProjects();
          if (createdGraphId) {
            wfProjects.switchProject(createdGraphId);
            setSelectedNodeIds([]);
            setSelectedEdgeId(null);
          } else {
            await wfProjects.reloadActive();
          }
        }}
      />

      <VoiceIdeaModal
        open={voiceModalOpen}
        onClose={() => setVoiceModalOpen(false)}
        selectedNode={inspectedNode}
        onCreateSticky={handleCreateStickyFromVoice}
        onAppendToSelected={handleAppendVoiceToNode}
        onCreateOutlineTree={handleCreateVoiceOutline}
        onCreateDoc={handleCreateDocFromVoice}
      />

      <MindMapDocModal
        node={activeDocNode}
        graphId={wfGraphId}
        onClose={() => setOpenDocNodeId(null)}
        onSave={handleSaveDoc}
        onOpenGoogleUrl={handleOpenGoogleUrl}
        onSendToMuse={(nid) => setSendMuseDialog({ mode: "branch", nodeId: nid })}
      />

      <MindMapSheetModal
        node={activeSheetNode}
        graphId={wfGraphId}
        onClose={() => setOpenSheetNodeId(null)}
        onSave={handleSaveSheet}
        onOpenGoogleUrl={handleOpenGoogleUrl}
        onSendToMuse={(nid) => setSendMuseDialog({ mode: "branch", nodeId: nid })}
      />

      <QuickLoginBindAccountDialog
        open={loginBindEmp !== null}
        employee={loginBindEmp}
        onClose={() => setLoginBindEmp(null)}
      />

      <SendMindMapToMuseDialog
        open={sendMuseDialog !== null}
        graph={workflowGraph ?? null}
        initialMode={sendMuseDialog?.mode ?? "full"}
        nodeId={sendMuseDialog?.nodeId ?? null}
        employees={employees}
        groups={groups}
        onDispatchedEmployee={(empId) => {
          setSelectedDirectEmpId(empId);
          openFloatingPane("direct");
        }}
        onDispatchedGroupSession={(sessionId, gid) => {
          setSelectedGroupId(gid);
          setSelectedSessionId(sessionId);
          openFloatingPane("chat");
        }}
        onClose={() => setSendMuseDialog(null)}
      />

      <ImportMindMapDialog
        open={importMindMapOpen}
        graphId={wfGraphId}
        onImported={(res) => {
          pushToast(
            {
              tone: "ok",
              title:
                res.imageCount > 0
                  ? t("Đã nhập sơ đồ “{title}” ({n} nút · {imgs} ảnh)", {
                      title: res.title,
                      n: formatNumber(res.nodeCount),
                      imgs: formatNumber(res.imageCount),
                    })
                  : t("Đã nhập sơ đồ “{title}” ({n} nút)", {
                      title: res.title,
                      n: formatNumber(res.nodeCount),
                    }),
            },
            4000,
          );
          void wfProjects.reloadActive();
        }}
        onClose={() => setImportMindMapOpen(false)}
      />

      <Confirm
        open={forceRemoveEmpTarget !== null}
        danger
        safeFocus
        busy={busy}
        title={t("Xoá cưỡng chế nhân viên {name}?", { name: forceRemoveEmpTarget?.name ?? "" })}
        body={t("Thao tác này sẽ huỷ mọi tác vụ đang treo, gỡ nhân viên khỏi tất cả nhóm và các dự án sơ đồ.")}
        confirmLabel={t("Xoá cưỡng chế")}
        onConfirm={() => void forceRemoveEmpNow()}
        onCancel={() => setForceRemoveEmpTarget(null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------- Session Room

function GroupSessionRoom({
  graph,
  detail,
  groups,
  onReload,
  pendingMention,
  onExtractToCanvas,
}: {
  graph?: WorkflowGraph | null;
  detail: NonNullable<ReturnType<typeof useGroupSessionDetail>["detail"]>;
  groups: Group[];
  onReload: () => void;
  pendingMention: { seq: number; text: string } | null;
  onExtractToCanvas?: (replyText: string) => void;
}) {
  const { session, messages, participants } = detail;
  const now = useNow(10_000);
  const [text, setText] = useState("");
  const [action, setAction] = useState<GroupPostAction>(() => (session.mode === "chat" ? "all" : "leader"));
  const [relayRounds, setRelayRounds] = useState(4);
  const [autoApprove, setAutoApprove] = useState(true);
  const [includeBrowserCtx, setIncludeBrowserCtx] = useState(true);
  const [targetId, setTargetId] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const seenVoiceSessRef = useRef<string | null>(null);

  useEffect(() => {
    if (seenVoiceSessRef.current !== session.id) {
      seenVoiceSessRef.current = session.id;
      for (const m of messages) {
        if (m.senderType !== "user" && m.senderType !== "system" && m.content.trim()) {
          markReplySeenForAutoSpeak(`grp-msg-${m.id}`);
        }
      }
      return;
    }
    for (const m of messages) {
      if (m.senderType !== "user" && m.senderType !== "system" && m.content.trim()) {
        speakReplyIfAuto(`grp-msg-${m.id}`, m.content);
      }
    }
  }, [session.id, messages]);

  const mountedTools = useMemo(
    () => (graph ? getMountedBrowserTools(graph, { groupIds: session.groupIds }) : []),
    [graph, session.groupIds],
  );

  const primaryGroup = useMemo(() => groups.find((g) => g.id === session.primaryGroupId) ?? groups.find((g) => session.groupIds.includes(g.id)) ?? null, [groups, session]);
  const activeEmp = useMemo(() => participants.find((p) => p.employeeId === session.activeEmployeeId) ?? null, [participants, session.activeEmployeeId]);
  const resolvedTarget = participants.some((p) => p.employeeId === targetId) ? targetId : (participants[0]?.employeeId ?? "");

  useEffect(() => {
    setAction(session.mode === "chat" ? "all" : "leader");
  }, [session.id, session.mode]);

  useEffect(() => {
    if (!pendingMention) return;
    setText((cur) => (cur ? (cur.endsWith(" ") ? `${cur}${pendingMention.text}` : `${cur} ${pendingMention.text}`) : pendingMention.text));
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [pendingMention?.seq]);

  const mentionMatch = useMemo(() => {
    const m = /(?:^|\s)@([a-z0-9_-]*)$/i.exec(text);
    if (!m) return null;
    const q = (m[1] ?? "").toLowerCase();
    const list: { key: string; label: string; handle: string; avatar?: number; isAll?: boolean }[] = [
      { key: "__all__", label: t("Tất cả thành viên"), handle: "all", isAll: true },
      ...participants.map((p) => ({
        key: p.employeeId,
        label: p.name,
        handle: p.handle,
        avatar: p.avatar,
      })),
    ].filter((x) => !q || x.handle.toLowerCase().includes(q) || x.label.toLowerCase().includes(q));
    return list.length > 0 ? { prefixLen: m[0].length - (m[0].startsWith("@") ? 0 : 1), items: list } : null;
  }, [text, participants]);

  const insertMentionHandle = (handle: string, replaceMatch = false) => {
    setText((cur) => {
      if (replaceMatch && mentionMatch) {
        const cut = cur.slice(0, cur.length - mentionMatch.prefixLen);
        return `${cut}@${handle} `;
      }
      return cur ? (cur.endsWith(" ") ? `${cur}@${handle} ` : `${cur} @${handle} `) : `@${handle} `;
    });
    setMentionIdx(0);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, session.state]);

  const startOrResume = async () => {
    setBusy(true);
    try {
      await call("group.sessionStart", { id: session.id }, { quiet: true });
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const pauseNow = async (cancelActive = false) => {
    setBusy(true);
    try {
      await call("group.sessionPause", { id: session.id, cancelActive }, { quiet: true });
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const sendMsg = async () => {
    const composerLocked = session.state === "running" && action !== "note";
    if (!text.trim() || busy || composerLocked) return;
    setBusy(true);
    try {
      let content = text.trim();
      if (includeBrowserCtx && graph && mountedTools.length > 0 && action !== "note") {
        const snapshots = new Map<string, BrowserSessionSnapshot>();
        await Promise.all(
          mountedTools.map(async (node) => {
            const snap = await call<BrowserSessionSnapshot>(
              "workflow.inspectToolBrowser",
              { graphId: graph.id, nodeId: node.id },
              { quiet: true },
            ).catch(() => null);
            if (snap) snapshots.set(node.id, snap);
          }),
        );
        const ctx = buildMountedBrowserContextPrompt(mountedTools, snapshots);
        if (ctx) content = `${ctx}\n\n${content}`;
      }
      await call(
        "group.sessionPost",
        {
          id: session.id,
          content,
          action,
          ...(action === "employee" && resolvedTarget ? { targetEmployeeId: resolvedTarget } : {}),
          ...(action === "relay" ? { relayRounds } : {}),
          ...(autoApprove ? { autonomous: true } : {}),
        },
        { quiet: true },
      );
      setText("");
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const approveGroupPendingNow = async () => {
    if (!primaryGroup || approving) return;
    setApproving(true);
    try {
      const res = await call<{ approvedTasks: string[] }>(
        "group.approvePending",
        { groupId: primaryGroup.id },
        { quiet: true },
      );
      const n = res.approvedTasks.length;
      pushToast(
        {
          tone: n > 0 ? "ok" : "info",
          title:
            n > 0
              ? t("Đã phê duyệt {n} lượt chờ trong nhóm {name}", { n: formatNumber(n), name: primaryGroup.name })
              : t("Không có lượt nào đang chờ phê duyệt trong nhóm này"),
        },
        4500,
      );
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setApproving(false);
    }
  };

  const syncChatToMembers = async () => {
    setSyncing(true);
    try {
      const res = await call<GroupLearningSyncResult>("group.syncSessionMemory", { sessionId: session.id }, { quiet: true });
      pushToast(
        {
          tone: res.failed.length ? "attention" : "ok",
          title: t("Đã đồng bộ ký ức cho {written} thành viên", { written: formatNumber(res.written) }),
          body: res.failed.length ? res.failed.map((f) => `${f.name}: ${f.error}`).join("; ") : res.path,
        },
        5500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSyncing(false);
    }
  };

  const saveSummaryToGroup = async () => {
    if (!primaryGroup || !session.summary) return;
    setSyncing(true);
    try {
      const merged = primaryGroup.sharedNotes.trim() ? `${primaryGroup.sharedNotes.trim()}\n\n---\n\n${session.summary}` : session.summary;
      await call("group.update", { id: primaryGroup.id, sharedNotes: merged }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã lưu vào kiến thức nhóm {name}", { name: primaryGroup.name }) }, 3500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSyncing(false);
    }
  };

  const syncSummaryToMembers = async () => {
    if (!primaryGroup || !session.summary) return;
    setSyncing(true);
    try {
      const merged = primaryGroup.sharedNotes.trim() ? `${primaryGroup.sharedNotes.trim()}\n\n---\n\n${session.summary}` : session.summary;
      const res = await call<GroupLearningSyncResult>("group.syncLearning", { id: primaryGroup.id, notes: merged }, { quiet: true });
      pushToast(
        {
          tone: res.failed.length ? "attention" : "ok",
          title: t("Đã đồng bộ ký ức cho {written} thành viên", { written: formatNumber(res.written) }),
          body: res.failed.length ? res.failed.map((f) => `${f.name}: ${f.error}`).join("; ") : res.path,
        },
        5500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Room header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-md font-semibold text-ink">{session.title}</h2>
            <Pill tone={SESSION_TONE[session.state]}>{t(SESSION_LABEL[session.state])}</Pill>
            <span className="rounded-full bg-ink/6 px-2.5 py-0.5 text-xs font-medium text-ink-2">
              {session.scope === "cross" ? t("Liên nhóm") : t(MODE_LABEL[session.mode])} · {session.round}/{session.maxRounds}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {participants.map((p) => (
              <span
                key={p.employeeId}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
                  p.employeeId === session.activeEmployeeId
                    ? "border-accent bg-accent-soft text-accent-ink"
                    : p.isLeader
                      ? "border-attention/40 bg-attention-soft/60 text-ink"
                      : "border-line bg-surface text-ink-2",
                )}
              >
                <EmployeeAvatar avatar={p.avatar} size={16} />
                {p.isLeader && <Crown className="size-3 text-attention-ink" aria-hidden />}
                <span>{p.name}</span>
                <span className="font-mono text-[11px] opacity-75">@{p.handle}</span>
                {session.scope === "cross" && <span className="text-[11px] opacity-70">· {p.groupName}</span>}
              </span>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <AutoSpeakToggle compact />
          {primaryGroup && (
            <Button size="sm" icon={<CheckCheck className="size-3.5" />} loading={approving} onClick={() => void approveGroupPendingNow()}>
              {t("Duyệt toàn nhóm")}
            </Button>
          )}
          {participants.length > 0 && (messages.length > 0 || session.goal.trim().length > 0) && (
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={syncing} onClick={() => void syncChatToMembers()}>
              {t("Đồng bộ chat vào ký ức")}
            </Button>
          )}
          {session.state === "running" ? (
            <>
              <Button size="sm" icon={<Pause className="size-3.5" />} loading={busy} onClick={() => void pauseNow(false)}>
                {t("Tạm dừng")}
              </Button>
              <Button size="sm" variant="danger" loading={busy} onClick={() => void pauseNow(true)}>
                {t("Dừng lượt này")}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} loading={busy} onClick={() => void startOrResume()}>
              {session.round > 0 ? t("Tiếp tục điều phối") : t("Bắt đầu")}
            </Button>
          )}
        </div>
      </div>

      {/* Live status / Error / Group Capture Tip / Summary */}
      <div className="flex flex-col gap-2 px-5 pt-3">
        {session.mode === "chat" && messages.length <= 2 && (
          <div className="rounded-[10px] border border-line bg-surface/65 px-3 py-2 text-xs text-ink-2">
            {t("Mọi tin nhắn và ghi chú bạn gửi trong nhóm đều được toàn bộ thành viên đọc và nắm bắt ở lượt trả lời kế tiếp. Dùng @tên để gọi riêng từng người, @all để cả nhóm cùng trả lời, hoặc bấm «Đồng bộ chat vào ký ức».")}
          </div>
        )}
        {session.state === "running" && activeEmp && (
          <Band tone="accent" icon={<Spinner />}>
            {t("{name} (@{handle}) đang xử lý lượt {round}/{maxRounds}…", {
              name: activeEmp.name,
              handle: activeEmp.handle,
              round: formatNumber(session.round),
              maxRounds: formatNumber(session.maxRounds),
            })}
          </Band>
        )}
        {session.error && (
          <Band
            tone="attention"
            actions={
              <Button size="sm" variant="primary" onClick={() => void startOrResume()}>
                {t("Thử tiếp tục")}
              </Button>
            }
          >
            {session.error}
          </Band>
        )}
        {session.summary && (
          <div className="rounded-[14px] border border-ok/35 bg-ok-soft/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-ok-ink">
                <Crown className="size-4" aria-hidden />
                <span>{t("Tổng kết của trưởng nhóm")}</span>
              </div>
              {primaryGroup && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" icon={<Save className="size-3.5" />} loading={syncing} onClick={() => void saveSummaryToGroup()}>
                    {t("Lưu vào kiến thức nhóm")}
                  </Button>
                  <Button size="sm" variant="primary" icon={<RefreshCw className="size-3.5" />} loading={syncing} onClick={() => void syncSummaryToMembers()}>
                    {t("Đồng bộ ký ức cả nhóm")}
                  </Button>
                </div>
              )}
            </div>
            <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-ink">{session.summary}</p>
          </div>
        )}
      </div>

      {/* Messages feed */}
      <div className="scroll-area min-h-0 flex-1 space-y-3 px-5 py-4">
        {messages.map((m) => {
          const isUser = m.senderType === "user";
          const isSys = m.senderType === "system";
          const isLeader = m.senderType === "leader";
          if (isSys) {
            return (
              <div key={m.id} className="rounded-[10px] bg-ink/5 px-3 py-2 text-xs text-ink-2">
                {m.content} · {formatAgo(m.createdAt, now)}
              </div>
            );
          }
          return (
            <div
              key={m.id}
              className={cx(
                "rounded-[14px] border p-3.5",
                isUser ? "ml-8 border-accent/30 bg-accent-soft/35" : isLeader ? "border-attention/35 bg-attention-soft/25" : "border-line bg-surface/75",
              )}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {isLeader && <Crown className="size-3.5 text-attention-ink" aria-hidden />}
                <span className="font-semibold text-ink">{isUser ? t("Bạn") : m.senderName}</span>
                {m.senderHandle && <span className="font-mono text-ink-2">@{m.senderHandle}</span>}
                {m.groupName && (
                  <span className="rounded-full bg-ink/8 px-2 py-0.5 text-[11px] text-ink-2">
                    {m.groupName}
                    {isLeader ? ` · ${t("Trưởng nhóm")}` : ""}
                  </span>
                )}
                {m.taskCode && (
                  <button
                    type="button"
                    onClick={() => navigate(`/employees/tasks/${m.taskCode}`)}
                    className="rounded-full bg-ink/8 px-2 py-0.5 font-mono text-[11px] text-accent-ink hover:underline"
                  >
                    {m.taskCode}
                  </button>
                )}
                {!isUser && m.content.trim().length > 0 && (
                  <SpeakReplyButton compact id={`grp-msg-${m.id}`} text={m.content} />
                )}
                <span className="ml-auto text-ink-3">{formatAgo(m.createdAt, now)}</span>
              </div>
              <div className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink">{m.content}</div>
              {!isUser && graph && mountedTools.length > 0 && m.content.trim().length > 0 && (
                <BrowserReplyActions graphId={graph.id} replyText={m.content} tools={mountedTools} />
              )}
              {!isUser && m.content.trim().length > 0 && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-line/50 pt-1.5">
                  <FirefoxReplyDispatchBar replyText={m.content} />
                  {onExtractToCanvas && (
                    <button
                      type="button"
                      onClick={() => onExtractToCanvas(m.content)}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                    >
                      <Lightbulb className="size-3" />
                      <span>{t("Tách thành nhánh sơ đồ")}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {/* Bottom composer with @mention popup & broadcast options */}
      <div className="relative border-t border-line bg-surface/50 px-5 py-3">
        {graph && mountedTools.length > 0 && (
          <MountedBrowserBar
            graphId={graph.id}
            tools={mountedTools}
            includeContext={includeBrowserCtx}
            onToggleIncludeContext={setIncludeBrowserCtx}
            onInsertFeedback={(snippet) => setText((cur) => (cur.trim() ? `${cur.trim()}\n\n${snippet}` : snippet))}
          />
        )}
        {mentionMatch && (
          <div className="absolute right-5 bottom-full left-5 z-20 mb-1.5 max-h-44 overflow-y-auto rounded-[12px] border border-line bg-surface p-1 shadow-lg">
            {mentionMatch.items.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMentionHandle(item.handle, true);
                }}
                className={cx(
                  "flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-xs",
                  idx === mentionIdx % mentionMatch.items.length ? "bg-accent-soft text-accent-ink" : "text-ink hover:bg-ink/5",
                )}
              >
                {item.isAll ? <Users className="size-4 text-accent-ink" /> : <EmployeeAvatar avatar={item.avatar ?? 1} size={18} />}
                <span className="font-medium">{item.label}</span>
                <span className="font-mono text-[11px] opacity-75">@{item.handle}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pb-2">
          <button
            type="button"
            onClick={() => {
              setAction("all");
              insertMentionHandle("all");
            }}
            className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft/50 px-2 py-0.5 text-[11px] font-medium text-accent-ink hover:bg-accent-soft"
          >
            <AtSign className="size-3" />
            <span>all</span>
          </button>
          {participants.map((p) => (
            <button
              key={p.employeeId}
              type="button"
              onClick={() => insertMentionHandle(p.handle)}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-ink"
            >
              <span>@{p.handle}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          <Select aria-label={t("Cách phản hồi")} value={action} onChange={(e) => setAction(e.target.value as GroupPostAction)} className="w-auto min-w-[230px]">
            <option value="all">{t("Gửi và để cả nhóm lần lượt đọc & trả lời")}</option>
            <option value="relay">{t("Tự tiếp sức thảo luận nhiều vòng (chủ động)")}</option>
            <option value="leader">{t("Gửi và trả lời theo @nhắc tên / trưởng nhóm")}</option>
            <option value="employee">{t("Gửi và chỉ định thành viên trả lời")}</option>
            <option value="note">{t("Chỉ ghi vào nhóm (cả nhóm đều đọc được)")}</option>
          </Select>
          {action === "relay" && (
            <Select aria-label={t("Số vòng tiếp sức")} value={String(relayRounds)} onChange={(e) => setRelayRounds(Number(e.target.value) || 4)} className="w-auto min-w-[110px]">
              {[2, 3, 4, 6, 8].map((r) => (
                <option key={r} value={r}>
                  {t("{n} vòng nối tiếp", { n: formatNumber(r) })}
                </option>
              ))}
            </Select>
          )}
          {action === "employee" && participants.length > 0 && (
            <Select aria-label={t("Chọn thành viên")} value={resolvedTarget} onChange={(e) => setTargetId(e.target.value)} className="w-auto min-w-[200px]">
              {participants.map((p) => (
                <option key={p.employeeId} value={p.employeeId}>
                  {p.name} (@{p.handle})
                </option>
              ))}
            </Select>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-2 select-none">
            <input
              type="checkbox"
              checked={autoApprove}
              onChange={(e) => setAutoApprove(e.target.checked)}
              className="accent-accent"
            />
            <span>{t("Tự duyệt toàn nhóm (tự chủ)")}</span>
          </label>
        </div>
        <div className="flex items-end gap-2">
          <VoiceInputButton
            compact
            targetRef={inputRef}
            disabled={busy || (session.state === "running" && action !== "note")}
            onText={(spoken) => setText((cur) => mergeDictatedText(cur, spoken))}
          />
          <TextArea
            ref={inputRef}
            rows={2}
            value={text}
            placeholder={t("Nhắn cho nhóm (@all gọi cả nhóm, @tên gọi riêng) hoặc dán tài liệu chung…")}
            onChange={(e) => {
              setText(e.target.value);
              setMentionIdx(0);
            }}
            onKeyDown={(e) => {
              if (mentionMatch) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIdx((i) => (i + 1) % mentionMatch.items.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIdx((i) => (i - 1 + mentionMatch.items.length) % mentionMatch.items.length);
                  return;
                }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                  e.preventDefault();
                  const chosen = mentionMatch.items[mentionIdx % mentionMatch.items.length];
                  if (chosen) insertMentionHandle(chosen.handle, true);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMsg();
              }
            }}
            disabled={busy || (session.state === "running" && action !== "note")}
          />
          <Button
            variant="primary"
            icon={<Send className="size-4" />}
            loading={busy}
            disabled={!text.trim() || (session.state === "running" && action !== "note")}
            onClick={() => void sendMsg()}
          >
            {t("Gửi")}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Group Shared Knowledge Pane

function GroupKnowledgePane({ group, employees }: { group: Group; employees: EmployeeView[] }) {
  const [notes, setNotes] = useState(group.sharedNotes);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const memPath = teamMemoryPath(group.id, group.name);
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const members = group.memberIds.map((id) => empMap.get(id)).filter((e): e is EmployeeView => !!e);

  useEffect(() => {
    setNotes(group.sharedNotes);
  }, [group.id, group.sharedNotes]);

  const saveNotes = async () => {
    setSaving(true);
    try {
      await call("group.update", { id: group.id, sharedNotes: notes }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã lưu ghi chú nhóm") }, 3500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSaving(false);
    }
  };

  const syncAll = async () => {
    setSyncing(true);
    try {
      const res = await call<GroupLearningSyncResult>("group.syncLearning", { id: group.id, notes }, { quiet: true });
      pushToast(
        {
          tone: res.failed.length ? "attention" : "ok",
          title: t("Đã đồng bộ ký ức cho {written} thành viên", { written: formatNumber(res.written) }),
          body: res.failed.length ? res.failed.map((f) => `${f.name}: ${f.error}`).join("; ") : res.path,
        },
        5500,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="scroll-area flex min-h-0 flex-1 flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{group.name}</h2>
          {group.description && <p className="mt-1 text-sm text-ink-2">{group.description}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" icon={<Save className="size-3.5" />} loading={saving} onClick={() => void saveNotes()}>
            {t("Lưu kiến thức")}
          </Button>
          <Button size="sm" variant="primary" icon={<RefreshCw className="size-3.5" />} loading={syncing} disabled={members.length === 0} onClick={() => void syncAll()}>
            {t("Đồng bộ tới {n} thành viên", { n: formatNumber(members.length) })}
          </Button>
        </div>
      </div>

      <Band tone="neutral" icon={<BookOpen className="size-4" />}>
        {t("Khi bấm đồng bộ, nội dung bên dưới được ghi thành tệp {path} vào hồ sơ của từng thành viên (kể cả tài khoản Muse đang gắn và bản lưu cục bộ).", { path: memPath })}
      </Band>

      <Field label={t("Kiến thức chung & quy chuẩn học tập của nhóm")} htmlFor="group-notes">
        <TextArea
          id="group-notes"
          rows={12}
          value={notes}
          placeholder={t("Ghi lại kiến thức, quy chuẩn làm việc, prompt mẫu hoặc kết quả tổng kết của trưởng nhóm để đồng bộ cho toàn nhóm…")}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">{t("Thành viên trong nhóm ({n})", { n: formatNumber(members.length) })}</h3>
        <div className="flex flex-wrap gap-2">
          {members.map((m) => (
            <div key={m.id} className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-sm">
              <EmployeeAvatar avatar={m.avatar} size={20} />
              {group.leaderId === m.id && <Crown className="size-3.5 text-attention-ink" aria-hidden />}
              <span className="font-medium text-ink">{m.name}</span>
              <span className="font-mono text-xs text-ink-2">@{m.handle}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Create / Edit Group Dialog

function GroupEditDialog({
  open,
  initial,
  employees,
  groups,
  onCreated,
  onClose,
}: {
  open: boolean;
  initial: Group | null;
  employees: EmployeeView[];
  groups: Group[];
  onCreated: (g: Group) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [leaderId, setLeaderId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setDescription(initial?.description ?? "");
    setMemberIds(initial?.memberIds ?? (employees[0] ? [employees[0].id] : []));
    setLeaderId(initial?.leaderId ?? employees[0]?.id ?? "");
    setBusy(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial?.id]);

  const check = validateGroupName(name);
  const dup = check.ok && groups.some((g) => g.id !== initial?.id && g.name.trim().toLowerCase() === check.value.toLowerCase());
  const toggleMember = (id: string) => {
    setMemberIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submit = async () => {
    if (!check.ok || dup || busy) return;
    setBusy(true);
    setError(null);
    try {
      const nextLeader = leaderId || null;
      const nextMembers = [...new Set([...(nextLeader ? [nextLeader] : []), ...memberIds])];
      if (initial) {
        await call("group.update", { id: initial.id, name, description, leaderId: nextLeader, memberIds: nextMembers }, { quiet: true });
        pushToast({ tone: "ok", title: t("Đã cập nhật nhóm {name}", { name: check.value }) }, 3500);
      } else {
        const g = await call<Group>("group.create", { name, description, leaderId: nextLeader, memberIds: nextMembers }, { quiet: true });
        pushToast({ tone: "ok", title: t("Đã tạo nhóm {name}", { name: g.name }) }, 3500);
        onCreated(g);
      }
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={initial ? t("Sửa nhóm {name}", { name: initial.name }) : t("Tạo nhóm nhân viên")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!check.ok || dup} onClick={() => void submit()}>
            {initial ? t("Lưu") : t("Tạo nhóm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("Tên nhóm")} htmlFor="grp-name" error={dup ? t("Tên nhóm đã có") : undefined}>
          <TextInput id="grp-name" value={name} placeholder={t("Ví dụ: Nhóm Kịch bản, Nhóm Thiết kế")} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label={t("Chức năng / mục tiêu của nhóm (tuỳ chọn)")} htmlFor="grp-desc">
          <TextArea id="grp-desc" rows={2} value={description} placeholder={t("Mô tả nhiệm vụ chính hoặc chuyên môn của nhóm…")} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={t("Trưởng nhóm")} htmlFor="grp-leader" hint={t("Trưởng nhóm sẽ mở đầu thảo luận, phân công thành viên và tổng hợp kết quả.")}>
          <Select id="grp-leader" value={leaderId} onChange={(e) => setLeaderId(e.target.value)}>
            <option value="">{t("Chưa chỉ định (lấy thành viên đầu tiên)")}</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} (@{e.handle})
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <div className="mb-1.5 text-sm font-medium text-ink">{t("Thành viên nhóm")}</div>
          <div className="scroll-area grid max-h-48 grid-cols-1 gap-1.5 sm:grid-cols-2">
            {employees.map((e) => {
              const checked = memberIds.includes(e.id) || leaderId === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => toggleMember(e.id)}
                  className={cx(
                    "flex items-center gap-2 rounded-[10px] border px-2.5 py-2 text-left text-sm transition-colors",
                    checked ? "border-accent bg-accent-soft/40 text-ink" : "border-line bg-surface text-ink-2 hover:bg-surface/80",
                  )}
                >
                  <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border", checked ? "border-accent bg-accent text-on-ink" : "border-line-strong")}>
                    {checked && <Check className="size-3" />}
                  </span>
                  <EmployeeAvatar avatar={e.avatar} size={22} />
                  <span className="min-w-0 flex-1 truncate">{e.name}</span>
                  <span className="font-mono text-[11px] opacity-75">@{e.handle}</span>
                </button>
              );
            })}
          </div>
        </div>
        {error && <Band tone="danger">{error}</Band>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Quick Add / Leader Picker Dialog (from Mind Map)

function QuickGroupMembersDialog({
  group,
  employees,
  onClose,
}: {
  group: Group | null;
  employees: EmployeeView[];
  onClose: () => void;
}) {
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [leaderId, setLeaderId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!group) return;
    setMemberIds(group.memberIds);
    setLeaderId(group.leaderId ?? "");
    setBusy(false);
  }, [group?.id]);

  const toggle = (id: string) => {
    setMemberIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (leaderId === id && !next.includes(id)) setLeaderId(next[0] ?? "");
      return next;
    });
  };

  const save = async () => {
    if (!group || busy) return;
    setBusy(true);
    try {
      const nextLeader = leaderId || memberIds[0] || null;
      const nextMembers = [...new Set([...(nextLeader ? [nextLeader] : []), ...memberIds])];
      await call("group.update", { id: group.id, leaderId: nextLeader, memberIds: nextMembers }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã cập nhật nhóm {name}", { name: group.name }) }, 2500);
      onClose();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={group !== null}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Thành viên nhóm {name}", { name: group?.name ?? "" })}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {t("Lưu thành viên")}
          </Button>
        </>
      }
    >
      <div className="scroll-area grid max-h-72 grid-cols-1 gap-1.5">
        {employees.map((e) => {
          const checked = memberIds.includes(e.id);
          const isLeader = leaderId === e.id;
          return (
            <div key={e.id} className={cx("flex items-center gap-2 rounded-[10px] border px-2.5 py-2", checked ? "border-accent bg-accent-soft/35" : "border-line bg-surface")}>
              <button type="button" onClick={() => toggle(e.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm">
                <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border", checked ? "border-accent bg-accent text-on-ink" : "border-line-strong")}>
                  {checked && <Check className="size-3" />}
                </span>
                <EmployeeAvatar avatar={e.avatar} size={22} />
                <span className="min-w-0 flex-1 truncate font-medium text-ink">{e.name}</span>
                <span className="font-mono text-[11px] text-ink-2">@{e.handle}</span>
              </button>
              <Button
                size="sm"
                variant={isLeader ? "primary" : "ghost"}
                className="h-7 px-2 text-xs"
                icon={<Crown className="size-3" />}
                onClick={() => {
                  if (!checked) setMemberIds((prev) => [...prev, e.id]);
                  setLeaderId(e.id);
                }}
              >
                {t("Trưởng nhóm")}
              </Button>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Start Group Session Dialog

function StartGroupSessionDialog({
  open,
  initial,
  groups,
  onCreated,
  onClose,
}: {
  open: boolean;
  initial: { scope: GroupScope; mode: GroupMode; groupId: string | null; groupIds?: string[] } | null;
  groups: Group[];
  onCreated: (sessionId: string) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<GroupScope>("group");
  const [mode, setMode] = useState<GroupMode>("study");
  const [crossMode, setCrossMode] = useState<CrossMode>("leaders");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [initialAction, setInitialAction] = useState<"leader" | "all">("all");
  const [maxRounds, setMaxRounds] = useState(GROUP_ROUNDS_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !initial) return;
    setScope(initial.scope);
    setMode(initial.mode);
    setCrossMode(initial.mode === "chat" ? "all" : "leaders");
    setInitialAction("all");
    if (initial.groupIds && initial.groupIds.length > 0) {
      setGroupIds(initial.groupIds);
    } else if (initial.scope === "cross") {
      setGroupIds(groups.slice(0, 4).map((g) => g.id));
    } else {
      const gid = initial.groupId ?? groups[0]?.id;
      setGroupIds(gid ? [gid] : []);
    }
    setTitle("");
    setGoal("");
    setMaxRounds(GROUP_ROUNDS_DEFAULT);
    setBusy(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggleGroup = (id: string) => {
    if (scope === "group") {
      setGroupIds([id]);
    } else {
      setGroupIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    }
  };

  const canOpenBlankChat = mode === "chat" && goal.trim().length === 0;
  const canSubmit = groupIds.length >= (scope === "cross" ? 2 : 1) && (mode === "chat" || goal.trim().length > 0) && [...goal].length <= GROUP_GOAL_MAX && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const res = await call<{ session: GroupSession }>(
        "group.sessionCreate",
        {
          title: title.trim() || undefined,
          scope,
          mode,
          crossMode,
          groupIds,
          primaryGroupId: groupIds[0] ?? null,
          goal,
          maxRounds: clampGroupRounds(maxRounds),
          startNow: !canOpenBlankChat,
          ...(mode === "chat" ? { initialAction } : {}),
        },
        { quiet: true },
      );
      onCreated(res.session.id);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={mode === "chat" ? t("Tạo nhóm chat mới") : scope === "cross" ? t("Mở phiên giao tiếp liên nhóm") : mode === "study" ? t("Trưởng nhóm tổ chức học") : t("Giao việc cho nhóm")}
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" icon={<Play className="size-4" />} loading={busy} disabled={!canSubmit} onClick={() => void submit()}>
            {canOpenBlankChat ? t("Mở phòng chat ngay") : t("Bắt đầu điều phối")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-3">
          <Field label={t("Phạm vi")}>
            <Segmented<GroupScope>
              label={t("Phạm vi")}
              size="sm"
              value={scope}
              onChange={(s) => {
                setScope(s);
                if (s === "group" && groupIds.length > 1) setGroupIds([groupIds[0]!]);
                if (s === "cross" && groupIds.length < 2) setGroupIds(groups.slice(0, 4).map((g) => g.id));
              }}
              options={[
                { value: "group", label: t("Trong một nhóm") },
                { value: "cross", label: t("Liên nhóm"), disabled: groups.length < 2 },
              ]}
            />
          </Field>
          <Field label={t("Mục đích")}>
            <Segmented<GroupMode>
              label={t("Mục đích")}
              size="sm"
              value={mode}
              onChange={setMode}
              options={[
                { value: "study", label: t("Tổ chức học") },
                { value: "task", label: t("Làm nhiệm vụ") },
                { value: "chat", label: t("Thảo luận tự do") },
              ]}
            />
          </Field>
        </div>

        {scope === "cross" && (
          <Field label={t("Cách họp liên nhóm")}>
            <Segmented<CrossMode>
              label={t("Cách họp liên nhóm")}
              size="sm"
              value={crossMode}
              onChange={setCrossMode}
              options={[
                { value: "leaders", label: t("Chỉ các trưởng nhóm họp (tiết kiệm lượt)") },
                { value: "all", label: t("Tất cả thành viên các nhóm") },
              ]}
            />
          </Field>
        )}

        <div>
          <div className="mb-1.5 text-sm font-medium text-ink">
            {scope === "cross" ? t("Chọn các nhóm tham gia (ít nhất 2)") : t("Chọn nhóm")}
          </div>
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => {
              const active = groupIds.includes(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => toggleGroup(g.id)}
                  className={cx(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors",
                    active ? "border-accent bg-accent-soft text-ink" : "border-line bg-surface text-ink-2 hover:bg-surface/80",
                  )}
                >
                  {active && <Check className="size-3.5 text-accent-ink" />}
                  <span>{g.name}</span>
                  <span className="font-mono text-xs opacity-70">({g.memberIds.length})</span>
                </button>
              );
            })}
          </div>
        </div>

        <Field label={t("Tiêu đề phiên (tuỳ chọn)")} htmlFor="gs-title">
          <TextInput id="gs-title" value={title} placeholder={t("Để trống sẽ tự đặt theo nội dung bên dưới")} onChange={(e) => setTitle(e.target.value)} />
        </Field>

        <Field
          label={
            mode === "study"
              ? t("Chủ đề hoặc tài liệu học tập")
              : mode === "chat"
                ? t("Lời mở đầu (tuỳ chọn — bỏ trống để vào chat ngay)")
                : t("Mục tiêu nhiệm vụ / nội dung trao đổi")
          }
          htmlFor="gs-goal"
        >
          <TextArea
            id="gs-goal"
            rows={mode === "chat" ? 3 : 4}
            value={goal}
            placeholder={
              mode === "study"
                ? t("Ví dụ: Học cách viết kịch bản video ngắn 15s theo phong cách mới, từng thành viên nêu ví dụ và trưởng nhóm đúc kết thành quy chuẩn…")
                : mode === "chat"
                  ? t("Có thể bỏ trống để mở phòng chat ngay, hoặc gõ câu chào / tài liệu mở đầu…")
                  : t("Ví dụ: Nhóm Kịch bản bàn bạc dàn ý 5 video Giáng sinh rồi chuyển trưởng nhóm Thiết kế lên bố cục hình ảnh…")
            }
            onChange={(e) => setGoal(e.target.value)}
            autoFocus
          />
        </Field>

        {mode === "chat" && goal.trim().length > 0 && (
          <Field label={t("Ai trả lời câu mở đầu?")}>
            <Segmented<"all" | "leader">
              label={t("Ai trả lời câu mở đầu?")}
              size="sm"
              value={initialAction}
              onChange={setInitialAction}
              options={[
                { value: "all", label: t("Cả nhóm lần lượt đọc & trả lời") },
                { value: "leader", label: t("Chỉ trưởng nhóm (hoặc người được @)") },
              ]}
            />
          </Field>
        )}

        <Field label={t("Giới hạn số lượt tối đa")} hint={t("Tránh các nhân viên trao đổi quá dài gây tốn hạn mức.")}>
          <Stepper value={maxRounds} onChange={setMaxRounds} min={GROUP_ROUNDS_MIN} max={GROUP_ROUNDS_MAX} label={t("Số lượt tối đa")} />
        </Field>

        {error && <Band tone="danger">{error}</Band>}
      </div>
    </Dialog>
  );
}
