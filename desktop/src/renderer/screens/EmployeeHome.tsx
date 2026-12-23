import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowLeft, ChevronDown, Copy, FileArchive, Globe, IdCard, ListChecks, Plug, Search, Send, Settings2, UserPlus, Workflow } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TaskState } from "@shared/employee/tasks";
import type { EmployeeView } from "@shared/employee/types";
import { formatNumber } from "@shared/format";
import { t, tc } from "@shared/i18n";
import { Band, EmployeeAvatar, Select, useMeasure } from "../components/EmployeeBits";
import { Button, Empty, Pill, SectionTitle, Segmented, Spinner, TextInput } from "../components/ui";
import { EMPLOYEE_TONE, employeeStatusLabel, formatAgo, useEmployees, useTaskList } from "../lib/employees";
import { useDebounced, useNow } from "../lib/hooks";
import { usePortalOrders } from "../lib/portal";
import { navigate } from "../lib/router";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { ClientPortal } from "./ClientPortal";
import { AssignTaskDialog, CreateEmployeeDialog, type CreateSource } from "./EmployeeDialogs";
import { EmployeeGroups } from "./EmployeeGroups";
import { TASK_ROW_H, TaskRow } from "./TaskRow";

// Build 4.0 S1 (the team) and S5 (every task). Both lists are virtual: 200 employees and 2 000 tasks scroll like ten
// (AC-UI-07).

type TaskFilter = "all" | "open" | "done" | "failed" | "cancelled";
const FILTER_STATES: Record<TaskFilter, TaskState[]> = {
  all: [],
  open: ["queued", "running", "waiting_account"],
  done: ["done"],
  failed: ["failed"],
  cancelled: ["cancelled"],
};

/** What the lists were showing, kept while the app runs so coming back from an employee or a task lands where it was. */
const memory = { search: "", filter: "all" as TaskFilter, employee: "", code: "", teamScroll: 0, taskScroll: 0 };

/** “Xem tất cả” on an employee's page: the list of every task, narrowed to that employee. */
export function showTasksOf(employeeId: string): void {
  memory.employee = employeeId;
  memory.filter = "all";
  memory.code = "";
  memory.taskScroll = 0;
  navigate("/employees/tasks");
}

/** Lower case without accents, so “bien kich” finds “Biên kịch”. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

export function EmployeeHome({ tab }: { tab: "team" | "groups" | "portal" | "tasks" }) {
  const employees = useEmployees();
  const portalOrders = usePortalOrders();
  const [creating, setCreating] = useState<CreateSource | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const working = employees.filter((e) => e.runningTasks > 0).length;
  const portalActionCount = portalOrders.filter((o) => o.status === "submitted" || o.status === "followup" || o.status === "ready_review").length;

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const settingsMenu = (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setMenuOpen((v) => !v)}
        className={cx(
          "inline-flex h-8 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium transition-colors",
          menuOpen ? "border-accent bg-accent-soft text-accent-ink" : "border-line bg-surface/90 text-ink hover:bg-surface",
        )}
      >
        <Settings2 className="size-3.5" aria-hidden />
        <span>{t("Quản lý & Cài đặt")}</span>
        {portalActionCount > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 font-mono text-[10px] font-semibold text-white">
            {formatNumber(portalActionCount)}
          </span>
        )}
        <ChevronDown className="size-3.5 opacity-70" aria-hidden />
      </button>

      {menuOpen && (
        <div className="absolute right-0 top-full z-50 mt-1.5 w-60 rounded-xl border border-line bg-surface p-1.5 shadow-xl">
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">{t("Chuyển không gian")}</div>
          <WorkspaceMenuBtn
            active={tab === "groups"}
            icon={<Workflow className="size-3.5 text-accent-ink" />}
            label={t("Sơ đồ tư duy (Mặc định)")}
            onClick={() => {
              setMenuOpen(false);
              navigate("/employees");
            }}
          />
          <WorkspaceMenuBtn
            active={tab === "team"}
            icon={<IdCard className="size-3.5 text-sky-600" />}
            label={t("Đội ngũ nhân viên ({n})", { n: formatNumber(employees.length) })}
            onClick={() => {
              setMenuOpen(false);
              navigate("/employees/team");
            }}
          />
          <WorkspaceMenuBtn
            active={tab === "portal"}
            icon={<Globe className="size-3.5 text-emerald-600" />}
            label={portalActionCount > 0 ? t("Cổng nhận đơn khách ({n})", { n: formatNumber(portalActionCount) }) : t("Cổng nhận đơn khách")}
            onClick={() => {
              setMenuOpen(false);
              navigate("/employees/portal");
            }}
          />
          <WorkspaceMenuBtn
            active={tab === "tasks"}
            icon={<ListChecks className="size-3.5 text-amber-600" />}
            label={t("Tất cả việc")}
            onClick={() => {
              setMenuOpen(false);
              navigate("/employees/tasks");
            }}
          />
          <div className="my-1 border-t border-line/70" />
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">{t("Thao tác nhanh")}</div>
          <WorkspaceMenuBtn
            icon={<UserPlus className="size-3.5 text-ink-2" />}
            label={t("Tạo nhân viên")}
            onClick={() => {
              setMenuOpen(false);
              setCreating("account");
            }}
          />
          <WorkspaceMenuBtn
            icon={<FileArchive className="size-3.5 text-ink-2" />}
            label={t("Nhập ZIP")}
            onClick={() => {
              setMenuOpen(false);
              setCreating("zip");
            }}
          />
          {employees.length > 0 && (
            <WorkspaceMenuBtn
              icon={<Send className="size-3.5 text-ink-2" />}
              label={t("Giao việc")}
              onClick={() => {
                setMenuOpen(false);
                setAssigning(true);
              }}
            />
          )}
          <div className="my-1 border-t border-line/70" />
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-3">{t("Kết nối AI ngoài (MCP)")}</div>
          <WorkspaceMenuBtn
            icon={<Copy className="size-3.5 text-sky-600" />}
            label={t("Chép cấu hình MCP (Antigravity)")}
            onClick={() => {
              setMenuOpen(false);
              const snippet = JSON.stringify(
                {
                  mcpServers: {
                    "new-muse": {
                      url: "http://127.0.0.1:47821/mcp",
                      headers: { Authorization: "Bearer msk_YOUR_KEY" },
                    },
                  },
                },
                null,
                2,
              );
              void navigator.clipboard.writeText(snippet);
              pushToast({ tone: "ok", title: t("Đã chép cấu hình MCP — hãy thay msk_YOUR_KEY bằng khoá trong Cài đặt › API") }, 4000);
            }}
          />
          <WorkspaceMenuBtn
            icon={<Plug className="size-3.5 text-emerald-600" />}
            label={t("Mở cài đặt API & MCP")}
            onClick={() => {
              setMenuOpen(false);
              navigate("/settings");
            }}
          />
        </div>
      )}
    </div>
  );

  // Mind-Map-first full-bleed default workspace
  if (tab === "groups") {
    return (
      <div className="flex h-full flex-col px-5 pt-3">
        <EmployeeGroups
          compactHeader
          headerExtra={
            <div className="flex items-center gap-2">
              <span className="hidden text-xs text-ink-2 xl:inline">
                {t("{count} nhân viên · {working} đang làm việc", { count: formatNumber(employees.length), working: formatNumber(working) })}
              </span>
              {settingsMenu}
            </div>
          }
        />
        <CreateEmployeeDialog open={creating !== null} source={creating ?? "account"} onClose={() => setCreating(null)} />
        <AssignTaskDialog open={assigning} onClose={() => setAssigning(false)} />
      </div>
    );
  }

  const subTitle =
    tab === "team"
      ? t("Đội")
      : tab === "portal"
        ? t("Khách hàng")
        : t("Tất cả việc");

  return (
    <div className="flex h-full flex-col px-8 pt-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => navigate("/employees")}>
          {t("Quay lại sơ đồ tư duy")}
        </Button>
        {settingsMenu}
      </div>
      <SectionTitle
        sub={t("{count} nhân viên · {working} đang làm việc", { count: formatNumber(employees.length), working: formatNumber(working) })}
        actions={
          <>
            {employees.length > 0 && (
              <Button icon={<Send className="size-4" />} onClick={() => setAssigning(true)}>
                {t("Giao việc")}
              </Button>
            )}
            <Button icon={<FileArchive className="size-4" />} onClick={() => setCreating("zip")}>
              {t("Nhập ZIP")}
            </Button>
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setCreating("account")}>
              {t("Tạo nhân viên")}
            </Button>
          </>
        }
      >
        {tc("nav", "Nhân viên")} · {subTitle}
      </SectionTitle>
      {tab === "team" ? (
        <Team employees={employees} onCreate={() => setCreating("account")} />
      ) : tab === "portal" ? (
        <ClientPortal onJumpToSession={() => navigate("/employees")} />
      ) : (
        <AllTasks employees={employees} onAssign={() => setAssigning(true)} />
      )}
      <CreateEmployeeDialog open={creating !== null} source={creating ?? "account"} onClose={() => setCreating(null)} />
      <AssignTaskDialog open={assigning} onClose={() => setAssigning(false)} />
    </div>
  );
}

function WorkspaceMenuBtn({
  icon,
  label,
  active,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
        active ? "bg-accent-soft font-semibold text-accent-ink" : "text-ink hover:bg-ink/8",
      )}
    >
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- S1 — the team

const CARD_H = 168;
const CARD_GAP = 16;

function Team({ employees, onCreate }: { employees: EmployeeView[]; onCreate: () => void }) {
  const [search, setSearch] = useState(memory.search);
  const q = useDebounced(search, 150);
  const now = useNow(30_000);
  const [ref, width, el] = useMeasure<HTMLDivElement>();
  const list = useMemo(() => {
    const k = fold(q.trim());
    const all = k ? employees.filter((e) => fold(`${e.name} ${e.handle} ${e.description} ${e.accountAlias ?? ""}`).includes(k)) : employees;
    return [...all].sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [employees, q]);
  const cols = width >= 1040 ? 3 : width >= 640 ? 2 : 1;
  const rows = Math.ceil(list.length / cols);
  const v = useVirtualizer({ count: rows, getScrollElement: () => el, estimateSize: () => CARD_H + CARD_GAP, overscan: 4 });
  useEffect(() => {
    memory.search = search;
  }, [search]);
  useEffect(() => {
    if (el && memory.teamScroll) el.scrollTop = memory.teamScroll;
  }, [el]);

  if (employees.length === 0)
    return (
      <div className="min-h-0 flex-1">
        <Empty
          icon={<IdCard className="size-6" />}
          title={t("Chưa có nhân viên")}
          body={t("Nhân viên là một hồ sơ riêng — tính cách, bộ nhớ, skill — làm việc trên một tài khoản Muse và mang hồ sơ theo khi đổi tài khoản.")}
          action={
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={onCreate}>
              {t("Tạo nhân viên đầu tiên")}
            </Button>
          }
        />
      </div>
    );

  return (
    <>
      <div className="mt-4 flex items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput className="pl-9" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Tìm nhân viên")} aria-label={t("Tìm nhân viên")} />
        </div>
        {q.trim() && (
          <span className="text-sm text-ink-2" role="status">
            {t("{n} kết quả", { n: formatNumber(list.length) })}
          </span>
        )}
      </div>
      <div ref={ref} className="scroll-area -mx-2 mt-4 min-h-0 flex-1 px-2 pb-6" onScroll={(e) => (memory.teamScroll = e.currentTarget.scrollTop)}>
        {list.length === 0 ? (
          <Empty
            title={t("Không có nhân viên nào khớp")}
            action={
              <Button size="sm" onClick={() => setSearch("")}>
                {t("Xoá lọc")}
              </Button>
            }
          />
        ) : (
          <div role="list" aria-label={t("Danh sách nhân viên")} style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((row) => (
              <div key={row.key} className="grid gap-4" style={{ position: "absolute", top: row.start, left: 0, right: 0, height: CARD_H, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
                {list.slice(row.index * cols, row.index * cols + cols).map((e) => (
                  <EmployeeCard key={e.id} employee={e} now={now} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

const EmployeeCard = memo(function EmployeeCard({ employee: e, now }: { employee: EmployeeView; now: number }) {
  const status = employeeStatusLabel(e.status);
  const more = e.openTasks - (e.currentTask ? 1 : 0);
  return (
    <div role="listitem" className="min-w-0">
      <button
        type="button"
        onClick={() => navigate(`/employees/${e.id}`)}
        aria-label={t("{name} — {status}", { name: e.name, status })}
        className="glass-card flex h-full w-full flex-col gap-3 rounded-lg p-4 text-left transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="flex items-start gap-3">
          <EmployeeAvatar avatar={e.avatar} size={48} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-md font-semibold text-ink">{e.name}</span>
            <span className="block truncate font-mono text-xs text-ink-2">@{e.handle}</span>
          </span>
          <Pill tone={EMPLOYEE_TONE[e.status]}>{status}</Pill>
        </span>
        <span className="flex min-w-0 flex-col gap-1 text-sm">
          <Line label={t("Tài khoản")}>
            {e.accountAlias ? (
              <span className={cx(e.accountTrouble && "text-attention-ink")}>
                {e.accountAlias}
                {e.accountTrouble === "needs_login" ? ` · ${t("cần đăng nhập lại")}` : e.accountTrouble === "limit_reached" ? ` · ${t("hết lượt")}` : ""}
              </span>
            ) : (
              <span className="text-attention-ink">{t("Chưa gắn")}</span>
            )}
          </Line>
          <Line label={t("Việc")}>
            {e.currentTask ? (
              <>
                <span className="font-mono text-ink-2">{e.currentTask.code}</span> {e.currentTask.title}
                {more > 0 && <span className="text-ink-2"> · {t("+{n} việc", { n: more })}</span>}
              </>
            ) : (
              <span className="text-ink-2">{t("Không có việc đang mở")}</span>
            )}
          </Line>
          <Line label={t("Sao lưu")}>{e.syncError ? <span className="text-danger-ink">{t("chưa xong")}</span> : e.syncedAt ? formatAgo(e.syncedAt, now) : <span className="text-ink-2">{t("chưa có")}</span>}</Line>
        </span>
      </button>
    </div>
  );
});

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 gap-2">
      <span className="w-[72px] shrink-0 text-ink-2">{label}</span>
      <span className="min-w-0 flex-1 truncate text-ink">{children}</span>
    </span>
  );
}

// ---------------------------------------------------------------- S5 — every task

function AllTasks({ employees, onAssign }: { employees: EmployeeView[]; onAssign: () => void }) {
  const [filter, setFilter] = useState<TaskFilter>(memory.filter);
  const [employee, setEmployee] = useState(memory.employee);
  const [code, setCode] = useState(memory.code);
  const q = useDebounced(code.trim(), 250);
  const now = useNow(30_000);
  const [ref, width, el] = useMeasure<HTMLDivElement>();
  const narrow = width > 0 && width < 760;
  // An employee that was deleted meanwhile is no longer a choice: the filter falls back to everyone.
  const who = employees.some((e) => e.id === employee) ? employee : "";
  const list = useTaskList({ employee: who || undefined, states: FILTER_STATES[filter], code: q || undefined }, { key: `${who}|${filter}|${q}`, limit: 60 });
  const v = useVirtualizer({ count: list.items.length, getScrollElement: () => el, estimateSize: () => TASK_ROW_H, overscan: 12 });
  const items = v.getVirtualItems();
  const lastShown = items.length ? items[items.length - 1].index : -1;
  useEffect(() => {
    memory.filter = filter;
    memory.employee = who;
    memory.code = code;
  }, [filter, who, code]);
  // The next page is asked for as the end comes into view — once: a page that failed waits for “Thử lại”, it is not
  // asked for again and again while the end stays in view.
  useEffect(() => {
    if (list.hasMore && !list.loading && !list.error && lastShown >= list.items.length - 15) list.loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastShown, list.hasMore, list.loading, list.error, list.items.length]);
  useEffect(() => {
    if (el && memory.taskScroll && list.items.length) el.scrollTop = memory.taskScroll;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el, list.items.length > 0]);

  // The column titles sit above the list, outside its scroll box: they give up the width of its scrollbar so each title
  // stays over its column, whatever the platform draws (and nothing when the list is short enough not to scroll).
  const [bar, setBar] = useState(0);
  useLayoutEffect(() => {
    if (el) setBar(el.offsetWidth - el.clientWidth);
  }, [el, width, list.items.length]);

  const filtered = filter !== "all" || !!who || !!q;
  const clear = () => {
    setFilter("all");
    setEmployee("");
    setCode("");
  };
  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Segmented<TaskFilter>
          label={t("Lọc theo trạng thái")}
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("Tất cả") },
            { value: "open", label: tc("filter", "Đang mở") },
            { value: "done", label: t("Xong") },
            { value: "failed", label: t("Lỗi") },
            { value: "cancelled", label: t("Đã huỷ") },
          ]}
        />
        {/* The select fills its box (its own width class would lose to the component's): the box sets the width. */}
        <div className="w-52">
          <Select className="h-9 text-sm" value={who} onChange={(e) => setEmployee(e.target.value)} aria-label={t("Lọc theo nhân viên")}>
            <option value="">{t("Mọi nhân viên")}</option>
            {[...employees]
              .sort((a, b) => a.name.localeCompare(b.name, "vi"))
              .map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
          </Select>
        </div>
        <div className="relative w-44">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <TextInput className="h-9 pl-9 font-mono text-sm" type="search" value={code} onChange={(e) => setCode(e.target.value)} placeholder="V-0012" aria-label={t("Tìm theo mã việc")} spellCheck={false} />
        </div>
        {list.loading && <Spinner label={t("Đang tải")} />}
      </div>
      {list.error && (
        <div className="mt-3">
          <Band
            tone="danger"
            actions={
              <Button size="sm" onClick={list.retry}>
                {t("Thử lại")}
              </Button>
            }
          >
            {t("Không đọc được danh sách việc: {error}", { error: list.error })}
          </Band>
        </div>
      )}
      {!narrow && list.items.length > 0 && (
        <div className="mt-3 grid grid-cols-[72px_minmax(0,1fr)_150px_150px_88px] gap-3 pl-4 text-xs font-medium text-ink-2" style={{ paddingRight: 16 + bar }} aria-hidden>
          <span>{t("Mã")}</span>
          <span>{tc("column", "Việc")}</span>
          <span>{t("Trạng thái")}</span>
          <span>{t("Người giao")}</span>
          <span className="text-right">{tc("column", "Cập nhật")}</span>
        </div>
      )}
      <div ref={ref} className="scroll-area mt-1 min-h-0 flex-1 pb-6" aria-busy={list.loading} onScroll={(e) => (memory.taskScroll = e.currentTarget.scrollTop)}>
        {list.items.length === 0 ? (
          list.loading || list.error ? null : (
            <Empty
              icon={<ListChecks className="size-6" />}
              title={filtered ? t("Không có việc nào khớp bộ lọc") : t("Chưa có việc nào")}
              body={filtered ? undefined : employees.length ? t("Giao việc đầu tiên cho một nhân viên, hoặc để agent giao qua API.") : t("Tạo một nhân viên rồi giao việc cho nhân viên đó.")}
              action={
                filtered ? (
                  <Button size="sm" onClick={clear}>
                    {t("Xoá lọc")}
                  </Button>
                ) : employees.length ? (
                  <Button variant="primary" icon={<Send className="size-4" />} onClick={onAssign}>
                    {t("Giao việc")}
                  </Button>
                ) : undefined
              }
            />
          )
        ) : (
          <div role="list" aria-label={t("Danh sách việc")} style={{ height: v.getTotalSize(), position: "relative" }}>
            {items.map((vi) => {
              const task = list.items[vi.index];
              return task ? <TaskRow key={task.seq} task={task} now={now} narrow={narrow} top={vi.start} onOpen={(c) => navigate(`/employees/tasks/${c}`)} /> : null;
            })}
          </div>
        )}
      </div>
    </>
  );
}
