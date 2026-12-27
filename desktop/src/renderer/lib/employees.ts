import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StatusTone } from "@shared/accountMachine";
import { classifyMuseAccountsForBind, isLooseCandidate, type ClassifiedMusePool } from "@shared/employee/accounts";
import { EMPLOYEE_STATUS_LABEL, type EmployeeStatus } from "@shared/employee/status";
import { TASK_LABEL, type TaskState } from "@shared/employee/tasks";
import type { Group, GroupMessage, GroupSession, GroupSessionDetail } from "@shared/employee/groups";
import type { EmployeeView, Swap, Task } from "@shared/employee/types";
import type { EmployeeDetail, TaskDetail, TaskPage } from "@shared/employee/views";
import { formatUntil } from "@shared/format";
import { t } from "@shared/i18n";
import type { Account, Asset, Job } from "@shared/types";
import { ApiError, call } from "./api";
import { onEntity, useUi } from "./store";

// Build 4.0 P8 — how the employee screens read. Employees come with the snapshot and stay live from `employee`
// events; one employee's files, one task and the lists of tasks are read when a screen needs them and re-read (or
// patched) from the event stream, never kept as a second copy the screens could edit (AGENTS.md: the renderer only
// shows main-process data).

export const EMPLOYEE_TONE: Record<EmployeeStatus, StatusTone> = { idle: "ok", working: "accent", syncing: "accent", swapping: "accent", needs_account: "attention" };
export const TASK_TONE: Record<TaskState, StatusTone> = { queued: "neutral", running: "accent", waiting_account: "attention", done: "ok", failed: "danger", cancelled: "neutral" };
export const employeeStatusLabel = (s: EmployeeStatus): string => t(EMPLOYEE_STATUS_LABEL[s]);
export const taskLabel = (s: TaskState): string => t(TASK_LABEL[s]);

const NO_EMPLOYEES: EmployeeView[] = [];
const NO_GROUPS: Group[] = [];
const NO_GROUP_SESSIONS: GroupSession[] = [];
const NO_ACCOUNTS: Account[] = [];

export function useEmployees(): EmployeeView[] {
  return useUi((s) => s.snap?.employees ?? NO_EMPLOYEES);
}
export function useGroups(): Group[] {
  return useUi((s) => s.snap?.groups ?? NO_GROUPS);
}
export function useGroupSessions(): GroupSession[] {
  return useUi((s) => s.snap?.groupSessions ?? NO_GROUP_SESSIONS);
}
export function useEmployee(id: string | undefined): EmployeeView | null {
  return useUi((s) => (id ? ((s.snap?.employees ?? NO_EMPLOYEES).find((e) => e.id === id) ?? null) : null));
}

/** Accounts an employee could move to now: ready, attached to nobody, quota left — the rule main applies (AC-SWP-10). */
export function useLooseAccounts(): Account[] {
  const accounts = useUi((s) => s.snap?.accounts ?? NO_ACCOUNTS);
  const employees = useEmployees();
  return useMemo(() => {
    const attached = new Set(employees.map((e) => e.accountId).filter((x): x is string => !!x));
    const now = Date.now();
    return accounts.filter((a) => isLooseCandidate(a, attached, now));
  }, [accounts, employees]);
}

/** Full Muse account pool classified for manual binding — never truncates or silently drops accounts. */
export function useClassifiedMusePool(forEmployeeId?: string | null): ClassifiedMusePool<Account> {
  const accounts = useUi((s) => s.snap?.accounts ?? NO_ACCOUNTS);
  const employees = useEmployees();
  return useMemo(
    () => classifyMuseAccountsForBind(accounts, employees, Date.now(), forEmployeeId),
    [accounts, employees, forEmployeeId],
  );
}

/** “2 phút trước”, then the clock time once it is a day old. */
export function formatAgo(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return t("vừa xong");
  const m = Math.floor(s / 60);
  if (m < 60) return t("{m} phút trước", { m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("{h} giờ trước", { h });
  return formatUntil(at, now);
}

/** “5 phút”, “3 giờ”, “2 ngày”: how old a copy is. */
export function formatSpan(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return t("{m} phút", { m });
  const h = Math.round(m / 60);
  if (h < 48) return t("{h} giờ", { h });
  return t("{d} ngày", { d: Math.round(h / 24) });
}

/** AC-TSK-04 — who gave a task: the key's or connected app's name, else “Trong app”. */
export function giverLabel(task: Pick<Task, "ownerId" | "ownerLabel">): string {
  return task.ownerId === null ? t("Trong app") : (task.ownerLabel ?? t("Agent"));
}

/** Characters as people count them (an emoji is one), the way the task rules count (AC-TSK-01). */
export const charCount = (s: string): number => [...s].length;

// ---------------------------------------------------------------- one employee (S2)

export function useEmployeeDetail(id: string | undefined) {
  const [detail, setDetail] = useState<EmployeeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const req = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    const n = ++req.current;
    try {
      const d = await call<EmployeeDetail>("employee.detail", { id }, { quiet: true });
      if (n !== req.current) return; // a newer read is on its way
      setDetail(d);
      setError(null);
      setMissing(false);
    } catch (e) {
      if (n !== req.current) return;
      if (e instanceof ApiError && e.code === "not_found") setMissing(true);
      else setError((e as Error).message);
    } finally {
      if (n === req.current) setLoading(false);
    }
  }, [id]);
  /** Many events in one moment (a backup's steps) make one read. */
  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 180);
  }, [load]);

  useEffect(() => {
    setDetail(null);
    setLoading(true);
    setError(null);
    setMissing(false);
    void load();
    return () => {
      req.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  // What the page lists changes when the stored copy does (a backup, an edit, a change of account), not on every
  // step of a task: those only move the header, which reads the snapshot.
  const e = useEmployee(id);
  const mark = e ? `${e.rev}:${e.syncedAt}:${e.fileCount}:${e.totalBytes}:${e.accountId}` : "";
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (mark) soon();
  }, [mark, soon]);
  useEffect(
    () =>
      onEntity((type, payload) => {
        if (type === "employee.swap" && (payload as Swap).employeeId === id) soon();
        else if (type === "employee.deleted" && (payload as { id: string }).id === id) setMissing(true);
      }),
    [id, soon],
  );

  return { detail, loading, error, missing, reload: () => void load() };
}

export function useGroupSessionDetail(id: string | null) {
  const [detail, setDetail] = useState<GroupSessionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const req = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const curId = useRef<string | null>(id);
  curId.current = id;

  const load = useCallback(async () => {
    if (!id) return;
    const n = ++req.current;
    try {
      const d = await call<GroupSessionDetail>("group.sessionDetail", { id }, { quiet: true });
      if (n !== req.current) return;
      setDetail(d);
      setError(null);
    } catch (e) {
      if (n !== req.current) return;
      if (e instanceof ApiError && e.code === "not_found") setDetail(null);
      else setError((e as Error).message);
    } finally {
      if (n === req.current) setLoading(false);
    }
  }, [id]);

  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 100);
  }, [load]);

  useEffect(() => {
    setDetail(null);
    setError(null);
    setLoading(!!id);
    void load();
    return () => {
      req.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [id, load]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        const sid = curId.current;
        if (!sid) return;
        if (type === "group.session" && (payload as GroupSession).id === sid) soon();
        else if (type === "group.message" && (payload as GroupMessage).sessionId === sid) soon();
        else if (type === "group.session.deleted" && (payload as { id: string }).id === sid) setDetail(null);
        else if (type === "group" || type === "employee") soon();
      }),
    [soon],
  );

  return { detail, loading, error, reload: () => void load() };
}

// ---------------------------------------------------------------- tasks (S2 “Việc gần đây”, S5)

export interface TaskQuery {
  /** Employee id. */
  employee?: string;
  states?: TaskState[];
  /** “Tìm theo mã”: one task or nothing. */
  code?: string;
}

/** Tasks newest first, a page at a time, kept current from `task` events. */
export function useTaskList(q: TaskQuery, opts: { key: string; limit?: number; enabled?: boolean }) {
  const [items, setItems] = useState<Task[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const req = useRef(0);
  const qRef = useRef(q);
  qRef.current = q;
  const nextRef = useRef<string | null>(null);
  nextRef.current = next;
  const limit = opts.limit ?? 50;

  const load = useCallback(
    async (before: string | null) => {
      const n = ++req.current;
      setLoading(true);
      try {
        const c = qRef.current;
        const page = await call<TaskPage>("task.list", { ...(c.employee ? { employee: c.employee } : {}), ...(c.states?.length ? { states: c.states } : {}), ...(c.code ? { code: c.code } : {}), ...(before ? { before } : {}), limit }, { quiet: true });
        if (n !== req.current) return; // an older answer (the filter changed meanwhile)
        setItems((prev) => {
          if (!before) return page.items;
          const have = new Set(prev.map((x) => x.seq));
          return [...prev, ...page.items.filter((x) => !have.has(x.seq))];
        });
        setNext(page.next);
        setError(null);
      } catch (e) {
        if (n === req.current) setError((e as Error).message);
      } finally {
        if (n === req.current) setLoading(false);
      }
    },
    [limit],
  );

  useEffect(() => {
    if (opts.enabled === false) return;
    setItems([]);
    setNext(null);
    void load(null);
    return () => {
      req.current++;
    };
  }, [opts.key, opts.enabled, load]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        if (type === "task.deleted") {
          const seq = (payload as { seq: number }).seq;
          setItems((prev) => (prev.some((x) => x.seq === seq) ? prev.filter((x) => x.seq !== seq) : prev));
          return;
        }
        if (type !== "task") return;
        const task = payload as Task;
        const c = qRef.current;
        if (c.employee && task.employeeId !== c.employee) return;
        const fits = c.code ? false : !c.states?.length || c.states.includes(task.state);
        setItems((prev) => {
          const i = prev.findIndex((x) => x.seq === task.seq);
          if (i >= 0) {
            // A task found by its code stays on screen whatever its state becomes.
            if (!fits && !c.code) return prev.filter((x) => x.seq !== task.seq);
            if (prev[i].rev > task.rev) return prev;
            const out = prev.slice();
            out[i] = task;
            return out;
          }
          if (!fits) return prev;
          // Below the loaded rows while more pages wait: it arrives with its page.
          const last = prev[prev.length - 1];
          if (last && task.seq < last.seq && nextRef.current !== null) return prev;
          const at = prev.findIndex((x) => x.seq < task.seq);
          const out = prev.slice();
          out.splice(at < 0 ? prev.length : at, 0, task);
          return limit <= 10 ? out.slice(0, limit) : out;
        });
      }),
    [limit],
  );

  return {
    items,
    loading,
    error,
    hasMore: next !== null,
    loadMore: () => {
      if (next !== null && !loading) void load(next);
    },
    reload: () => void load(null),
    /** After a read that failed: the page that did not arrive — the next one when rows are on screen, else the first. */
    retry: () => void load(items.length && next !== null ? next : null),
  };
}

// ---------------------------------------------------------------- one task (S4)

export function useTaskDetail(code: string | null) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const req = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cur = useRef<TaskDetail | null>(null);
  cur.current = detail;

  const load = useCallback(async () => {
    if (!code) return;
    const n = ++req.current;
    try {
      const d = await call<TaskDetail>("task.detail", { code }, { quiet: true });
      if (n !== req.current) return;
      setDetail(d);
      setError(null);
      setMissing(false);
    } catch (e) {
      if (n !== req.current) return;
      if (e instanceof ApiError && e.code === "not_found") setMissing(true);
      else setError((e as Error).message);
    } finally {
      if (n === req.current) setLoading(false);
    }
  }, [code]);
  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(), 150);
  }, [load]);

  useEffect(() => {
    setDetail(null);
    setError(null);
    setMissing(false);
    setLoading(!!code);
    void load();
    return () => {
      req.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [code, load]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        const d = cur.current;
        if (!d) return;
        const seq = d.task.seq;
        if (type === "task" && (payload as Task).seq === seq) soon();
        else if (type === "task.event" && (payload as { taskSeq: number }).taskSeq === seq) soon();
        else if (type === "task.deleted" && (payload as { seq: number }).seq === seq) setMissing(true);
        // The answer and its files belong to the turn's job: a late file shows up without waiting for the task.
        else if (type === "job" && d.turns.some((x) => x.jobId === (payload as Job).id)) soon();
        else if (type === "asset" && d.turns.some((x) => x.jobId === (payload as Asset).jobId)) soon();
      }),
    [soon],
  );

  return { detail, loading, error, missing, reload: () => void load() };
}
