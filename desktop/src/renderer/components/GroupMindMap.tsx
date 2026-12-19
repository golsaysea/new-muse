import {
  ArrowRightLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  Globe,
  Link2,
  Maximize2,
  MessagesSquare,
  Minus,
  Pencil,
  Plus,
  Send,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Group, GroupSession } from "@shared/employee/groups";
import {
  bezierPath,
  computeGroupMindMapLayout,
  type BranchTone,
  type MindMapBranchNode,
  type MindMapLeafNode,
} from "@shared/employee/mindmap";
import type { EmployeeView } from "@shared/employee/types";
import type { ClientOrder } from "@shared/portal/types";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import { EmployeeAvatar } from "./EmployeeBits";
import { Button, IconButton } from "./ui";
import { cx } from "../lib/ui";

const TONE_STYLE: Record<
  BranchTone | "muted",
  {
    stroke: string;
    cardBorder: string;
    cardBg: string;
    badge: string;
    leafBorder: string;
  }
> = {
  crimson: {
    stroke: "#b4232c",
    cardBorder: "border-[#b4232c]/45",
    cardBg: "bg-[#b4232c]/[0.06]",
    badge: "bg-[#b4232c]/15 text-[#9f1d25]",
    leafBorder: "border-[#b4232c]/30",
  },
  pine: {
    stroke: "#1b6b4b",
    cardBorder: "border-[#1b6b4b]/45",
    cardBg: "bg-[#1b6b4b]/[0.06]",
    badge: "bg-[#1b6b4b]/15 text-[#14553b]",
    leafBorder: "border-[#1b6b4b]/30",
  },
  amber: {
    stroke: "#b45309",
    cardBorder: "border-[#b45309]/45",
    cardBg: "bg-[#b45309]/[0.06]",
    badge: "bg-[#b45309]/15 text-[#92400e]",
    leafBorder: "border-[#b45309]/30",
  },
  sky: {
    stroke: "#0284c7",
    cardBorder: "border-[#0284c7]/45",
    cardBg: "bg-[#0284c7]/[0.06]",
    badge: "bg-[#0284c7]/15 text-[#0369a1]",
    leafBorder: "border-[#0284c7]/30",
  },
  violet: {
    stroke: "#7c3aed",
    cardBorder: "border-[#7c3aed]/45",
    cardBg: "bg-[#7c3aed]/[0.06]",
    badge: "bg-[#7c3aed]/15 text-[#6d28d9]",
    leafBorder: "border-[#7c3aed]/30",
  },
  teal: {
    stroke: "#0f766e",
    cardBorder: "border-[#0f766e]/45",
    cardBg: "bg-[#0f766e]/[0.06]",
    badge: "bg-[#0f766e]/15 text-[#115e59]",
    leafBorder: "border-[#0f766e]/30",
  },
  muted: {
    stroke: "#94a3b8",
    cardBorder: "border-dashed border-line",
    cardBg: "bg-surface/60",
    badge: "bg-ink/8 text-ink-2",
    leafBorder: "border-dashed border-line",
  },
};

export interface GroupMindMapProps {
  groups: Group[];
  employees: EmployeeView[];
  sessions: GroupSession[];
  selectedGroupId: string | null;
  activeSession: GroupSession | null;
  onSelectGroup: (groupId: string | null) => void;
  onCreateGroup: () => void;
  onEditGroup: (group: Group) => void;
  onDeleteGroup: (group: Group) => void;
  onQuickAddMembers: (group: Group) => void;
  onSetLeader: (group: Group, employeeId: string) => Promise<void> | void;
  onRemoveMember: (group: Group, employeeId: string) => Promise<void> | void;
  onMoveMember?: (fromGroup: Group, toGroupId: string, employeeId: string) => Promise<void> | void;
  onAssignUnassigned: (groupId: string, employeeId: string) => Promise<void> | void;
  onStartChat: (groupIds: string[], mode: "chat" | "study" | "task") => void;
  onSelectEmployeeHandle: (employee: EmployeeView, groupId: string | null) => void;
  activeMessages?: readonly { senderId: string | null; content: string }[];
  portalOrders?: readonly ClientOrder[];
  portalConnected?: boolean;
  onOpenPortal?: (orderId?: string) => void;
}

export function GroupMindMap({
  groups,
  employees,
  sessions,
  selectedGroupId,
  activeSession,
  onSelectGroup,
  onCreateGroup,
  onEditGroup,
  onDeleteGroup,
  onQuickAddMembers,
  onSetLeader,
  onRemoveMember,
  onMoveMember,
  onAssignUnassigned,
  onStartChat,
  onSelectEmployeeHandle,
  activeMessages = [],
  portalOrders = [],
  portalConnected = false,
  onOpenPortal,
}: GroupMindMapProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.92);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [linkMode, setLinkMode] = useState(false);
  const [linkedIds, setLinkedIds] = useState<string[]>([]);
  const [assignTarget, setAssignTarget] = useState<Record<string, string>>({});
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; sl: number; st: number }>({
    active: false,
    sx: 0,
    sy: 0,
    sl: 0,
    st: 0,
  });

  useEffect(() => {
    setLinkedIds((prev) => prev.filter((id) => groups.some((g) => g.id === id)));
  }, [groups]);

  const layout = useMemo(() => computeGroupMindMapLayout(groups, employees, collapsedIds), [groups, employees, collapsedIds]);

  const runningByGroup = useMemo(() => {
    const map = new Map<string, GroupSession>();
    for (const s of sessions) {
      if (s.state !== "running") continue;
      for (const gid of s.groupIds) if (!map.has(gid)) map.set(gid, s);
    }
    return map;
  }, [sessions]);

  const toggleCollapse = (key: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleLinkGroup = (gid: string) => {
    setLinkedIds((prev) => (prev.includes(gid) ? prev.filter((x) => x !== gid) : [...prev, gid]));
  };

  const fitToView = () => {
    const el = viewportRef.current;
    if (!el) return;
    const zW = (el.clientWidth - 24) / layout.width;
    const zH = (el.clientHeight - 24) / layout.height;
    const next = Math.max(0.55, Math.min(1.1, Math.min(zW, zH)));
    setZoom(Number.isFinite(next) ? Number(next.toFixed(2)) : 0.92);
  };

  const activeSessionGroups = useMemo(() => new Set(activeSession?.groupIds ?? []), [activeSession]);
  const lastReplyByEmp = useMemo(() => {
    const m = new Map<string, string>();
    for (const msg of activeMessages) {
      if (msg.senderId && msg.content.trim()) m.set(msg.senderId, msg.content.trim());
    }
    return m;
  }, [activeMessages]);
  const ordersByGroup = useMemo(() => {
    const m = new Map<string, ClientOrder>();
    for (const o of portalOrders) {
      if (o.assignedGroupId && o.status !== "delivered" && !m.has(o.assignedGroupId)) m.set(o.assignedGroupId, o);
    }
    return m;
  }, [portalOrders]);
  const pendingOrdersCount = useMemo(
    () => portalOrders.filter((o) => o.status === "submitted" || o.status === "followup" || o.status === "ready_review").length,
    [portalOrders],
  );

  return (
    <div className="glass-card relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg">
      {/* Top Mind-Map HUD */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/65 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-ink">
            {t("Sơ đồ tổ chức ({groups} nhóm · {employees} nhân viên)", {
              groups: formatNumber(groups.length),
              employees: formatNumber(employees.length),
            })}
          </span>
          {groups.length >= 2 && (
            <Button
              size="sm"
              variant={linkMode ? "primary" : "ghost"}
              icon={<Link2 className="size-3.5" />}
              onClick={() => {
                setLinkMode((v) => !v);
                if (linkMode) setLinkedIds([]);
              }}
            >
              {linkMode ? t("Đang nối nhóm ({n})", { n: formatNumber(linkedIds.length) }) : t("Nối liên nhóm")}
            </Button>
          )}
          {linkMode && linkedIds.length >= 2 && (
            <Button
              size="sm"
              variant="primary"
              icon={<MessagesSquare className="size-3.5" />}
              onClick={() => {
                onStartChat(linkedIds, "chat");
                setLinkMode(false);
                setLinkedIds([]);
              }}
            >
              {t("Tạo chat {n} nhóm đã chọn", { n: formatNumber(linkedIds.length) })}
            </Button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {groups.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => {
                if (collapsedIds.size > 0) setCollapsedIds(new Set());
                else setCollapsedIds(new Set(groups.map((g) => g.id)));
              }}
            >
              {collapsedIds.size > 0 ? t("Mở rộng hết") : t("Thu gọn nhánh")}
            </Button>
          )}
          <IconButton label={t("Thu nhỏ")} size="sm" onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}>
            <Minus className="size-3.5" />
          </IconButton>
          <span className="w-11 text-center font-mono text-xs text-ink-2">{Math.round(zoom * 100)}%</span>
          <IconButton label={t("Phóng to")} size="sm" onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}>
            <Plus className="size-3.5" />
          </IconButton>
          <IconButton label={t("Vừa khung")} size="sm" onClick={fitToView}>
            <Maximize2 className="size-3.5" />
          </IconButton>
        </div>
      </div>

      {/* Scrollable + Drag-to-Pan Mind Map Surface */}
      <div
        ref={viewportRef}
        className="scroll-area relative min-h-0 flex-1 overflow-auto bg-[radial-gradient(circle_at_1px_1px,rgba(120,120,120,0.16)_1px,transparent_0)] [background-size:22px_22px] select-none"
        onMouseDown={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-map-node]")) return;
          const vp = viewportRef.current;
          if (!vp) return;
          dragRef.current = { active: true, sx: e.clientX, sy: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
        }}
        onMouseMove={(e) => {
          if (!dragRef.current.active) return;
          const vp = viewportRef.current;
          if (!vp) return;
          vp.scrollLeft = dragRef.current.sl - (e.clientX - dragRef.current.sx);
          vp.scrollTop = dragRef.current.st - (e.clientY - dragRef.current.sy);
        }}
        onMouseUp={() => {
          dragRef.current.active = false;
        }}
        onMouseLeave={() => {
          dragRef.current.active = false;
        }}
      >
        <div
          style={{
            width: Math.ceil(layout.width * zoom),
            height: Math.ceil(layout.height * zoom),
            position: "relative",
          }}
        >
          <div
            style={{
              width: layout.width,
              height: layout.height,
              transform: `scale(${zoom})`,
              transformOrigin: "top left",
              position: "relative",
            }}
          >
            {/* SVG Bezier Curves */}
            <svg width={layout.width} height={layout.height} className="pointer-events-none absolute inset-0" aria-hidden>
              {layout.edges.map((edge) => {
                const st = TONE_STYLE[edge.tone];
                const highlighted =
                  (edge.groupId && edge.groupId === selectedGroupId) ||
                  (edge.groupId && activeSessionGroups.has(edge.groupId)) ||
                  (edge.groupId && linkedIds.includes(edge.groupId));
                return (
                  <path
                    key={edge.id}
                    d={bezierPath(edge.from, edge.to)}
                    fill="none"
                    stroke={st.stroke}
                    strokeWidth={highlighted ? 2.8 : 1.9}
                    strokeOpacity={highlighted ? 0.92 : 0.45}
                    strokeDasharray={edge.dashed ? "6 5" : undefined}
                  />
                );
              })}
            </svg>

            {/* Center Root Node */}
            <div
              data-map-node
              style={{ left: layout.root.x, top: layout.root.y, width: layout.root.w, height: layout.root.h }}
              className="absolute flex flex-col justify-between rounded-[16px] border-2 border-accent/55 bg-surface/95 p-3 shadow-sm"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{t("Đội ngũ AI")}</span>
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[11px] font-medium text-accent-ink">
                    {formatNumber(groups.length)}/{formatNumber(employees.length)}
                  </span>
                </div>
                {onOpenPortal ? (
                  <button
                    type="button"
                    onClick={() => onOpenPortal()}
                    className={cx(
                      "mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                      pendingOrdersCount > 0
                        ? "bg-attention-soft text-attention-ink hover:bg-attention/20"
                        : portalConnected
                          ? "bg-ok-soft text-ok-ink hover:bg-ok/20"
                          : "bg-ink/6 text-ink-2 hover:bg-ink/10",
                    )}
                  >
                    <Globe className="size-3" />
                    <span>
                      {pendingOrdersCount > 0
                        ? t("Đơn khách chờ: {n}", { n: formatNumber(pendingOrdersCount) })
                        : portalConnected
                          ? t("Trang khách 24/7 đang bật")
                          : t("Gắn trang khách Cloudflare")}
                    </span>
                  </button>
                ) : (
                  <p className="mt-0.5 text-xs text-ink-2">{t("Bấm + để tạo nhóm hoặc nối chat")}</p>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="primary" className="h-7 flex-1 px-2 text-xs" icon={<Plus className="size-3.5" />} onClick={onCreateGroup}>
                  {t("Tạo nhóm")}
                </Button>
                {groups.length > 0 && (
                  <Button
                    size="sm"
                    className="h-7 px-2 text-xs"
                    icon={<MessagesSquare className="size-3.5" />}
                    onClick={() => onStartChat(groups.map((g) => g.id), "chat")}
                  >
                    {t("Chat chung")}
                  </Button>
                )}
              </div>
            </div>

            {/* Level-1 Group Branch Nodes */}
            {layout.branches.map((br) => (
              <MindMapBranchCard
                key={br.key}
                branch={br}
                groups={groups}
                selected={!!br.group && selectedGroupId === br.group.id}
                inActiveSession={!!br.group && activeSessionGroups.has(br.group.id)}
                runningSession={br.group ? runningByGroup.get(br.group.id) ?? null : null}
                assignedOrder={br.group ? ordersByGroup.get(br.group.id) ?? null : null}
                onOpenOrder={(oid) => onOpenPortal?.(oid)}
                linkMode={linkMode}
                linked={!!br.group && linkedIds.includes(br.group.id)}
                onSelect={() => {
                  if (!br.group) return;
                  if (linkMode) toggleLinkGroup(br.group.id);
                  else onSelectGroup(selectedGroupId === br.group.id ? null : br.group.id);
                }}
                onToggleCollapse={() => toggleCollapse(br.key)}
                onEdit={() => br.group && onEditGroup(br.group)}
                onDelete={() => br.group && onDeleteGroup(br.group)}
                onChat={(mode) => br.group && onStartChat([br.group.id], mode)}
              />
            ))}

            {/* Level-2 Employee Leaf Nodes */}
            {layout.branches.flatMap((br) =>
              br.leaves.map((leaf) => {
                if (leaf.kind === "add_member" && br.group) {
                  return (
                    <button
                      key={leaf.key}
                      data-map-node
                      type="button"
                      onClick={() => onQuickAddMembers(br.group!)}
                      style={{ left: leaf.x, top: leaf.y, width: leaf.w, height: leaf.h }}
                      className="absolute flex items-center justify-center gap-1.5 rounded-[12px] border border-dashed border-line bg-surface/75 px-3 text-xs font-medium text-accent-ink transition-colors hover:border-accent hover:bg-accent-soft/40"
                    >
                      <UserPlus className="size-3.5" />
                      <span>{t("Thêm hoặc chọn thành viên")}</span>
                    </button>
                  );
                }

                const emp = leaf.employee;
                if (!emp) return null;

                if (leaf.kind === "unassigned") {
                  const chosen = assignTarget[emp.id] || groups[0]?.id || "";
                  return (
                    <div
                      key={leaf.key}
                      data-map-node
                      style={{ left: leaf.x, top: leaf.y, width: leaf.w, height: leaf.h }}
                      className="absolute flex items-center gap-2 rounded-[12px] border border-dashed border-line bg-surface/90 px-2.5 shadow-xs"
                    >
                      <EmployeeAvatar avatar={emp.avatar} size={26} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-ink">{emp.name}</div>
                        <div className="truncate font-mono text-[10px] text-ink-3">@{emp.handle}</div>
                      </div>
                      {groups.length > 0 && (
                        <div className="flex shrink-0 items-center gap-1">
                          <select
                            aria-label={t("Chọn nhóm cho {name}", { name: emp.name })}
                            value={chosen}
                            onChange={(e) => setAssignTarget((m) => ({ ...m, [emp.id]: e.target.value }))}
                            className="h-6 max-w-[82px] rounded border border-line bg-surface px-1 text-[11px] text-ink"
                          >
                            {groups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                          <IconButton
                            label={t("Thêm vào nhóm")}
                            size="sm"
                            onClick={() => chosen && void onAssignUnassigned(chosen, emp.id)}
                          >
                            <Plus className="size-3.5" />
                          </IconButton>
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <MindMapEmployeeLeaf
                    key={leaf.key}
                    leaf={leaf}
                    emp={emp}
                    group={br.group!}
                    otherGroups={groups.filter((x) => x.id !== br.group?.id)}
                    lastSnippet={lastReplyByEmp.get(emp.id) ?? null}
                    speaking={activeSession?.state === "running" && activeSession.activeEmployeeId === emp.id}
                    onClick={() => onSelectEmployeeHandle(emp, br.group?.id ?? null)}
                    onMakeLeader={() => br.group && void onSetLeader(br.group, emp.id)}
                    onMove={(toGroupId) => br.group && onMoveMember && void onMoveMember(br.group, toGroupId, emp.id)}
                    onRemove={() => br.group && void onRemoveMember(br.group, emp.id)}
                  />
                );
              }),
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function MindMapBranchCard({
  branch,
  selected,
  inActiveSession,
  runningSession,
  assignedOrder,
  onOpenOrder,
  linkMode,
  linked,
  onSelect,
  onToggleCollapse,
  onEdit,
  onDelete,
  onChat,
}: {
  branch: MindMapBranchNode;
  groups: Group[];
  selected: boolean;
  inActiveSession: boolean;
  runningSession: GroupSession | null;
  assignedOrder: ClientOrder | null;
  onOpenOrder: (orderId: string) => void;
  linkMode: boolean;
  linked: boolean;
  onSelect: () => void;
  onToggleCollapse: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onChat: (mode: "chat" | "study" | "task") => void;
}) {
  const st = TONE_STYLE[branch.tone];
  const g = branch.group;

  if (!g) {
    return (
      <div
        data-map-node
        style={{ left: branch.x, top: branch.y, width: branch.w, height: branch.h }}
        className="absolute flex flex-col justify-between rounded-[14px] border border-dashed border-line bg-surface/85 p-3 shadow-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Users className="size-4 text-ink-2" />
            <span className="text-sm font-semibold text-ink">{t("Chưa vào nhóm")}</span>
          </div>
          <button
            type="button"
            aria-label={branch.collapsed ? t("Mở nhánh") : t("Thu gọn nhánh")}
            onClick={onToggleCollapse}
            className="rounded p-1 text-ink-2 hover:bg-ink/8"
          >
            {branch.collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        </div>
        <p className="text-xs text-ink-2">
          {t("{n} nhân viên tự do — chọn nhóm ở nhánh bên phải để đưa vào đội.", { n: formatNumber(branch.memberCount) })}
        </p>
      </div>
    );
  }

  return (
    <div
      data-map-node
      onClick={onSelect}
      style={{ left: branch.x, top: branch.y, width: branch.w, height: branch.h }}
      className={cx(
        "group absolute flex cursor-pointer flex-col justify-between rounded-[14px] border p-3 shadow-xs transition-all",
        st.cardBg,
        linked
          ? "border-2 border-accent ring-2 ring-accent/25"
          : selected || inActiveSession
            ? "border-2 border-accent bg-surface shadow-md"
            : cx("border bg-surface/95 hover:shadow-sm", st.cardBorder),
      )}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {linkMode && (
              <span
                className={cx(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  linked ? "border-accent bg-accent text-white" : "border-line bg-surface",
                )}
              >
                {linked && <Check className="size-3" />}
              </span>
            )}
            <span className="truncate text-sm font-semibold text-ink">{g.name}</span>
            <span className={cx("rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold", st.badge)}>
              {formatNumber(branch.memberCount)}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-ink-2">
            {runningSession ? `● ${t("Đang chạy")}: ${runningSession.title}` : assignedOrder ? `📦 ${assignedOrder.orderCode}: ${assignedOrder.title}` : g.description || t("Nhấp để chọn nhóm hoặc mở chat")}
          </p>
          {assignedOrder && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenOrder(assignedOrder.id);
              }}
              className="mt-0.5 inline-flex max-w-full items-center gap-1 rounded bg-attention-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-attention-ink hover:underline"
            >
              <span>{assignedOrder.orderCode}</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          <IconButton label={t("Sửa nhóm")} size="sm" onClick={onEdit}>
            <Pencil className="size-3" />
          </IconButton>
          <IconButton label={t("Xoá nhóm")} size="sm" onClick={onDelete}>
            <Trash2 className="size-3" />
          </IconButton>
          <IconButton label={branch.collapsed ? t("Mở nhánh") : t("Thu gọn nhánh")} size="sm" onClick={onToggleCollapse}>
            {branch.collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </IconButton>
        </div>
      </div>

      <div className="flex items-center gap-1 pt-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="primary" className="h-7 flex-1 px-2 text-[11px]" icon={<MessagesSquare className="size-3" />} onClick={() => onChat("chat")}>
          {t("Nhóm chat")}
        </Button>
        <Button size="sm" className="h-7 px-2 text-[11px]" icon={<BookOpen className="size-3" />} onClick={() => onChat("study")}>
          {t("Học")}
        </Button>
        <Button size="sm" className="h-7 px-2 text-[11px]" icon={<Send className="size-3" />} onClick={() => onChat("task")}>
          {t("Việc")}
        </Button>
      </div>
    </div>
  );
}

function MindMapEmployeeLeaf({
  leaf,
  emp,
  otherGroups,
  lastSnippet,
  speaking,
  onClick,
  onMakeLeader,
  onMove,
  onRemove,
}: {
  leaf: MindMapLeafNode;
  emp: EmployeeView;
  group: Group;
  otherGroups: Group[];
  lastSnippet: string | null;
  speaking: boolean;
  onClick: () => void;
  onMakeLeader: () => void;
  onMove: (toGroupId: string) => void;
  onRemove: () => void;
}) {
  const st = TONE_STYLE[leaf.tone];
  const ready = emp.accountId !== null && emp.accountTrouble === null;
  const [moving, setMoving] = useState(false);
  return (
    <div
      data-map-node
      onClick={onClick}
      style={{ left: leaf.x, top: leaf.y, width: leaf.w, height: leaf.h }}
      title={lastSnippet ? `${emp.name}: ${lastSnippet.slice(0, 140)}` : t("Bấm để @nhắc {name} trong phòng chat", { name: emp.name })}
      className={cx(
        "group absolute flex cursor-pointer items-center gap-2 rounded-[12px] border bg-surface/95 px-2.5 shadow-xs transition-all hover:border-accent",
        speaking
          ? "border-2 border-accent ring-2 ring-accent/25"
          : leaf.isLeader
            ? "border-attention/60 bg-attention-soft/20"
            : st.leafBorder,
      )}
    >
      <div className="relative shrink-0">
        <EmployeeAvatar avatar={emp.avatar} size={28} />
        <span
          className={cx(
            "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface",
            speaking ? "animate-ping bg-accent" : ready ? "bg-ok" : "bg-attention",
          )}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          {leaf.isLeader && <Crown className="size-3 shrink-0 text-attention-ink" aria-label={t("Trưởng nhóm")} />}
          <span className="truncate text-xs font-semibold text-ink">{emp.name}</span>
        </div>
        {moving && otherGroups.length > 0 ? (
          <select
            aria-label={t("Chuyển {name} sang nhóm", { name: emp.name })}
            defaultValue=""
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const target = e.target.value;
              setMoving(false);
              if (target) onMove(target);
            }}
            onBlur={() => setMoving(false)}
            autoFocus
            className="mt-0.5 h-5 w-full rounded border border-accent bg-surface px-1 text-[10px] text-ink"
          >
            <option value="">{t("Chọn nhóm chuyển tới…")}</option>
            {otherGroups.map((og) => (
              <option key={og.id} value={og.id}>
                {og.name}
              </option>
            ))}
          </select>
        ) : (
          <div className="truncate font-mono text-[10px] text-ink-2">
            {lastSnippet ? `“${lastSnippet.slice(0, 26)}”` : `@${emp.handle}`}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
        {!leaf.isLeader && (
          <IconButton label={t("Đặt làm trưởng nhóm")} size="sm" onClick={onMakeLeader}>
            <Crown className="size-3" />
          </IconButton>
        )}
        {otherGroups.length > 0 && (
          <IconButton label={t("Chuyển sang nhóm khác")} size="sm" onClick={() => setMoving((v) => !v)}>
            <ArrowRightLeft className="size-3" />
          </IconButton>
        )}
        <IconButton label={t("Gỡ khỏi nhóm")} size="sm" onClick={onRemove}>
          <X className="size-3" />
        </IconButton>
      </div>
    </div>
  );
}
