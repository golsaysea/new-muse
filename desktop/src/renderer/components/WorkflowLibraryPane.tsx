import {
  AlertTriangle,
  CheckCheck,
  Cpu,
  KeyRound,
  MessageSquare,
  MonitorPlay,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Unlink,
  Users,
  Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import { classifyMuseAccountsForBind } from "@shared/employee/accounts";
import type { Group } from "@shared/employee/groups";
import type { EmployeeView } from "@shared/employee/types";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import type { Account } from "@shared/types";
import type { WorkflowCleanupResult, WorkflowGraph, WorkflowTemplateItem } from "@shared/workflow";
import { EmployeeAvatar } from "./EmployeeBits";
import { Confirm, Menu } from "./Overlay";
import { Button, Pill, TextInput } from "./ui";
import { call } from "../lib/api";
import { bindOrLoginMuseAccountForEmployee } from "../lib/autoBind";
import { pushToast, useUi } from "../lib/store";
import { accountStatus } from "../lib/ui";

const BROKEN_ACCOUNT_STATES = new Set(["needs_login", "proxy_error", "checkpoint", "paused"]);

/**
 * Global Master Library ("Tổng kho / 全局统库"):
 * - Displays ALL employees, ALL groups, and ALL reusable Tool/Asset templates across projects so deleting a node
 *   from one project canvas NEVER hides an employee or config.
 * - Flags broken/disconnected accounts and orphan nodes with 1-click browser control, force-detach, force-delete,
 *   and cross-project zombie node cleanup.
 */
export function WorkflowLibraryPane({
  graph,
  employees,
  groups,
  templates,
  onPlaceEmployee,
  onPlaceGroup,
  onPlaceTemplate,
  onOpenEmployeeChat,
  onOpenGroupChat,
  onControlAccount,
  onLoginNewAccountForEmployee,
  onApproveGroup,
  onCleaned,
}: {
  graph: WorkflowGraph;
  employees: EmployeeView[];
  groups: Group[];
  templates: WorkflowTemplateItem[];
  onPlaceEmployee: (emp: EmployeeView) => void;
  onPlaceGroup: (grp: Group) => void;
  onPlaceTemplate: (tpl: WorkflowTemplateItem) => void;
  onOpenEmployeeChat: (empId: string) => void;
  onOpenGroupChat: (groupId: string) => void;
  onControlAccount: (accountId: string) => void;
  onLoginNewAccountForEmployee?: (emp: EmployeeView) => void;
  onApproveGroup: (groupId: string) => Promise<void>;
  onCleaned: () => void;
}) {
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmForceDelete, setConfirmForceDelete] = useState<EmployeeView | null>(null);

  const accById = useMemo(() => new Map<string, Account>(accounts.map((a) => [a.id, a])), [accounts]);
  const empIds = useMemo(() => new Set(employees.map((e) => e.id)), [employees]);
  const grpIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups]);
  const placedEmpIds = useMemo(
    () => new Set(graph.nodes.filter((n) => n.kind === "employee" && n.refId).map((n) => n.refId!)),
    [graph.nodes],
  );
  const placedGrpIds = useMemo(
    () => new Set(graph.nodes.filter((n) => n.kind === "group" && n.refId).map((n) => n.refId!)),
    [graph.nodes],
  );

  const brokenEmployees = useMemo(
    () =>
      employees.filter((e) => {
        if (!e.accountId) return true;
        const a = accById.get(e.accountId);
        return !a || BROKEN_ACCOUNT_STATES.has(a.state);
      }),
    [employees, accById],
  );

  const orphanNodeCount = useMemo(
    () =>
      graph.nodes.filter(
        (n) =>
          (n.kind === "employee" && (!n.refId || !empIds.has(n.refId))) ||
          (n.kind === "group" && n.refId !== null && !grpIds.has(n.refId)),
      ).length,
    [graph.nodes, empIds, grpIds],
  );

  const q = query.trim().toLowerCase();
  const filteredEmployees = useMemo(() => {
    if (!q) return employees;
    return employees.filter((e) => {
      const a = e.accountId ? accById.get(e.accountId) : null;
      return (
        e.name.toLowerCase().includes(q) ||
        e.handle.toLowerCase().includes(q) ||
        (a?.alias.toLowerCase().includes(q) ?? false)
      );
    });
  }, [employees, accById, q]);

  const filteredGroups = useMemo(() => {
    if (!q) return groups;
    return groups.filter((g) => g.name.toLowerCase().includes(q) || g.description.toLowerCase().includes(q));
  }, [groups, q]);

  const filteredTemplates = useMemo(() => {
    if (!q) return templates;
    return templates.filter((x) => x.title.toLowerCase().includes(q) || x.sourceGraphName.toLowerCase().includes(q));
  }, [templates, q]);

  const runCleanup = async (removeBrokenAccountNodes: boolean) => {
    setBusyId("cleanup");
    try {
      const res = await call<WorkflowCleanupResult>(
        "workflow.cleanupBroken",
        { removeBrokenAccountNodes },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: t("Đã dọn {nodes} nút mồ côi/lỗi và làm sạch {groups} nhóm", {
            nodes: formatNumber(res.removedNodes),
            groups: formatNumber(res.cleanedGroups),
          }),
        },
        3500,
      );
      onCleaned();
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  const forceDetach = async (emp: EmployeeView) => {
    setBusyId(emp.id);
    try {
      await call("employee.forceDetach", { id: emp.id }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã cưỡng chế ngắt tài khoản hỏng khỏi {name}", { name: emp.name }) }, 3000);
      onCleaned();
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  const forceRemove = async (emp: EmployeeView) => {
    setBusyId(emp.id);
    try {
      await call("employee.forceRemove", { id: emp.id }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã cưỡng chế xoá hoàn toàn {name}", { name: emp.name }) }, 3000);
      onCleaned();
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 4500);
    } finally {
      setBusyId(null);
      setConfirmForceDelete(null);
    }
  };

  return (
    <div className="scroll-area flex min-h-0 flex-1 flex-col gap-3.5 p-3.5">
      {/* Search + Health Audit Bar */}
      <div className="flex flex-col gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
          <TextInput
            value={query}
            placeholder={t("Tìm nhân viên, nhóm, phụ kiện hoặc mẫu tài sản trong tổng kho…")}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8 text-xs"
          />
        </div>

        {(brokenEmployees.length > 0 || orphanNodeCount > 0) && (
          <div className="rounded-xl border border-attention/40 bg-attention-soft/35 p-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-attention-ink">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span>
                {t("Phát hiện {broken} nhân viên lỗi/chưa gắn tài khoản · {orphan} nút mồ côi", {
                  broken: formatNumber(brokenEmployees.length),
                  orphan: formatNumber(orphanNodeCount),
                })}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                icon={<Wrench className="size-3" />}
                loading={busyId === "cleanup"}
                onClick={() => void runCleanup(false)}
              >
                {t("Dọn nút mồ côi toàn dự án")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px] text-danger"
                icon={<Trash2 className="size-3" />}
                loading={busyId === "cleanup"}
                onClick={() => void runCleanup(true)}
              >
                {t("Gỡ cả nút tài khoản hỏng khỏi sơ đồ")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 1. Master Employee Library */}
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-xs font-bold uppercase tracking-wide text-ink-2">
            {t("Tổng kho nhân viên ({n})", { n: formatNumber(filteredEmployees.length) })}
          </h3>
        </div>
        {filteredEmployees.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-3 text-xs text-ink-3">{t("Chưa có nhân viên nào phù hợp.")}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filteredEmployees.map((emp) => {
              const acc = emp.accountId ? accById.get(emp.accountId) ?? null : null;
              const isBroken = !acc || BROKEN_ACCOUNT_STATES.has(acc.state);
              const isPlaced = placedEmpIds.has(emp.id);
              const accBadge = acc ? accountStatus(acc) : null;
              const pool = classifyMuseAccountsForBind(accounts, employees, Date.now(), emp.id);
              const bindItems = [
                ...(onLoginNewAccountForEmployee
                  ? [
                      {
                        label: emp.accountId ? t("Đăng nhập tài khoản Muse mới (đổi)") : t("Đăng nhập tài khoản Muse mới & gắn"),
                        icon: <Plus className="size-3.5" />,
                        onSelect: () => onLoginNewAccountForEmployee(emp),
                      },
                    ]
                  : []),
                ...(pool.ready.length > 0 && onLoginNewAccountForEmployee ? [{ label: "", separator: true }] : []),
                ...pool.ready.map((item) => ({
                  label: item.quotaExhausted ? `${item.account.alias} (${t("Hết hạn mức tuần")})` : item.account.alias,
                  icon: <span className={`size-2 rounded-full ${item.quotaExhausted ? "bg-amber-500" : "bg-emerald-500"}`} />,
                  onSelect: () => void bindOrLoginMuseAccountForEmployee(emp, item.account).then(() => onCleaned()),
                })),
                ...(pool.needsLogin.length > 0 && (pool.ready.length > 0 || onLoginNewAccountForEmployee) ? [{ label: "", separator: true }] : []),
                ...pool.needsLogin.map((item) => ({
                  label: `${item.account.alias} · ${t("Đăng nhập & gắn")}`,
                  icon: <span className="size-2 rounded-full bg-amber-500" />,
                  onSelect: () => void bindOrLoginMuseAccountForEmployee(emp, item.account),
                })),
              ];
              return (
                <div
                  key={emp.id}
                  className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface/80 p-2.5 text-xs transition-colors hover:border-accent/40"
                >
                  <div className="flex items-center gap-2">
                    <EmployeeAvatar avatar={emp.avatar} size={26} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-ink">{emp.name}</span>
                        <span className="truncate font-mono text-[10px] text-ink-3">@{emp.handle}</span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1">
                        {accBadge ? (
                          <Pill tone={accBadge.tone} className="h-4 px-1.5 text-[10px]">
                            {acc?.alias}: {accBadge.label}
                          </Pill>
                        ) : (
                          <Pill tone="attention" className="h-4 px-1.5 text-[10px]">
                            {t("Chưa gắn tài khoản")}
                          </Pill>
                        )}
                        {isPlaced && (
                          <Pill tone="ok" className="h-4 px-1.5 text-[10px]">
                            {t("Có trên dự án này")}
                          </Pill>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <Button
                      size="sm"
                      variant="primary"
                      className="h-6 px-2 text-[11px]"
                      icon={<Plus className="size-3" />}
                      onClick={() => onPlaceEmployee(emp)}
                    >
                      {t("Đặt vào dự án")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px]"
                      icon={<MessageSquare className="size-3" />}
                      onClick={() => onOpenEmployeeChat(emp.id)}
                    >
                      {t("Chat")}
                    </Button>
                    {bindItems.length > 0 && (
                      <Menu
                        label={t("Gắn tài khoản Muse cho {name}", { name: emp.name })}
                        width={250}
                        items={bindItems}
                        trigger={(p) => (
                          <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-emerald-700 dark:text-emerald-300" icon={<KeyRound className="size-3" />} {...p}>
                            {emp.accountId ? t("Đổi tài khoản") : t("Gắn tài khoản")}
                          </Button>
                        )}
                      />
                    )}
                    {acc && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px]"
                        icon={<MonitorPlay className="size-3" />}
                        onClick={() => onControlAccount(acc.id)}
                      >
                        {t("Điều khiển Muse")}
                      </Button>
                    )}
                    {emp.accountId && isBroken && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px] text-attention-ink"
                        icon={<Unlink className="size-3" />}
                        loading={busyId === emp.id}
                        onClick={() => void forceDetach(emp)}
                      >
                        {t("Ngắt tài khoản hỏng")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-danger"
                      icon={<Trash2 className="size-3" />}
                      loading={busyId === emp.id}
                      onClick={() => setConfirmForceDelete(emp)}
                    >
                      {t("Xoá cưỡng chế")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Master Groups Library */}
      <section className="flex flex-col gap-1.5">
        <h3 className="px-0.5 text-xs font-bold uppercase tracking-wide text-ink-2">
          {t("Tổng kho nhóm ({n})", { n: formatNumber(filteredGroups.length) })}
        </h3>
        {filteredGroups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-2.5 text-xs text-ink-3">{t("Chưa có nhóm nào.")}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filteredGroups.map((g) => (
              <div key={g.id} className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface/80 p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Users className="size-3.5 shrink-0 text-accent-ink" />
                    <span className="truncate font-semibold text-ink">{g.name}</span>
                    <span className="rounded-full bg-ink/8 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">{g.memberIds.length}</span>
                  </div>
                  {placedGrpIds.has(g.id) && (
                    <Pill tone="ok" className="h-4 px-1.5 text-[10px]">
                      {t("Có trên dự án này")}
                    </Pill>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="primary" className="h-6 px-2 text-[11px]" icon={<Plus className="size-3" />} onClick={() => onPlaceGroup(g)}>
                    {t("Đặt vào dự án")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<MessageSquare className="size-3" />} onClick={() => onOpenGroupChat(g.id)}>
                    {t("Chat nhóm")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<CheckCheck className="size-3" />} onClick={() => void onApproveGroup(g.id)}>
                    {t("Duyệt toàn nhóm")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Global Tool & Asset Templates across all projects */}
      <section className="flex flex-col gap-1.5">
        <h3 className="px-0.5 text-xs font-bold uppercase tracking-wide text-ink-2">
          {t("Kho phụ kiện & Tài sản dùng chung ({n})", { n: formatNumber(filteredTemplates.length) })}
        </h3>
        {filteredTemplates.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-2.5 text-xs text-ink-3">
            {t("Các nút phụ kiện AI (GPT / Flow / Colab) và Skill / tài liệu bạn tạo sẽ tự gom về đây để dùng lại ở mọi dự án.")}
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filteredTemplates.map((tpl) => (
              <div key={`${tpl.sourceGraphId}:${tpl.sourceNodeId}`} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface/80 p-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  {tpl.kind === "tool" ? (
                    <Cpu className="size-3.5 shrink-0 text-cyan-600" />
                  ) : (
                    <Sparkles className="size-3.5 shrink-0 text-violet-600" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-ink">{tpl.title}</div>
                    <div className="truncate text-[10px] text-ink-3">
                      {tpl.sourceGraphName}
                      {tpl.config.model ? ` · ${tpl.config.model}` : ""}
                    </div>
                  </div>
                </div>
                <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-[11px]" icon={<Plus className="size-3" />} onClick={() => onPlaceTemplate(tpl)}>
                  {t("Dùng")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <Confirm
        open={!!confirmForceDelete}
        danger
        safeFocus
        title={t("Xoá cưỡng chế nhân viên {name}?", { name: confirmForceDelete?.name ?? "" })}
        body={t("Sẽ huỷ mọi việc đang kẹt của nhân viên này, gỡ khỏi tất cả nhóm và mọi dự án sơ đồ tư duy. Tài khoản Muse gốc không bị xoá.")}
        confirmLabel={t("Xoá cưỡng chế")}
        onConfirm={() => {
          if (confirmForceDelete) void forceRemove(confirmForceDelete);
        }}
        onCancel={() => setConfirmForceDelete(null)}
      />
    </div>
  );
}
