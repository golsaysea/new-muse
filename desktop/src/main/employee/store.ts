import { randomUUID } from "node:crypto";
import {
  comparePaths,
  EMPLOYEE_ID_PREFIX,
  GROUP_ID_PREFIX,
  GROUP_SESSION_ID_PREFIX,
  nameKey,
  TASK_OPEN,
  taskCode,
  type ApplyMode,
  type CrossMode,
  type Employee,
  type FileRef,
  type Group,
  type GroupMessage,
  type GroupMode,
  type GroupScope,
  type GroupSenderType,
  type GroupSession,
  type GroupSessionState,
  type LocalEntry,
  type SkippedFile,
  type Snapshot,
  type SnapshotInfo,
  type SnapshotKind,
  type SnapshotMeta,
  type Swap,
  type SwapReason,
  type SwapState,
  type Task,
  type TaskEvent,
  type TaskEventData,
  type TaskEventKind,
  type TaskState,
  type TaskTurn,
  type TurnState,
} from "../../shared/employee";
import type { Repo } from "../repo";

// Build 4.0 spec §1 — the store of “Nhân viên Muse”: employees, the current copy of their files, snapshots, changes of
// account, tasks with their turns and log. Rows only: the bytes live in BlobStore, the rules in shared/employee, the
// order of operations in the employee service. The main process is the only writer (AGENTS.md), and every record the
// renderer mirrors carries the store-wide `rev` so a re-read never overwrites a newer event.

type Row = Record<string, unknown>;
const N = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const S = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
function J<T>(v: unknown, d: T): T {
  if (typeof v !== "string" || v === "") return d;
  try {
    return JSON.parse(v) as T;
  } catch {
    return d;
  }
}
const B = (v: boolean) => (v ? 1 : 0);

export interface NewEmployee {
  name: string;
  handle: string;
  description?: string;
  avatar?: number;
  accountId?: string | null;
  swapMode?: ApplyMode;
  autoSwap?: boolean;
}
export type EmployeePatch = Partial<Pick<Employee, "name" | "handle" | "description" | "avatar" | "accountId" | "swapMode" | "autoSwap" | "syncedAt" | "syncError" | "syncErrorAt" | "skipped">>;

export interface NewSnapshot {
  employeeId: string;
  kind?: SnapshotKind;
  reason: string;
  accountId?: string | null;
  accountAlias?: string | null;
  files: readonly FileRef[];
  dirs?: readonly string[];
  skipped?: readonly SkippedFile[];
  swapId?: string | null;
}

export interface NewSwap {
  employeeId: string;
  fromAccountId: string | null;
  fromAlias: string | null;
  toAccountId: string;
  toAlias: string;
  mode: ApplyMode;
  reason: SwapReason;
}
export type SwapPatch = Partial<Pick<Swap, "state" | "step" | "sourceSnapshotId" | "sourceAgeMs" | "destSnapshotId" | "written" | "deleted" | "matched" | "kept" | "error" | "errorPath" | "endedAt" | "undoneAt">>;

export interface NewTask {
  employeeId: string;
  employeeName: string;
  employeeHandle: string;
  title: string;
  prompt: string;
  ownerId?: string | null;
  ownerLabel?: string | null;
  /** `api:<key>:<idempotency key>` — unique, so a repeated request finds its task (AC-TSK-07). */
  clientRequestId?: string | null;
  fingerprint?: string | null;
  autonomous?: boolean;
}
export type TaskPatch = Partial<Pick<Task, "employeeId" | "employeeName" | "employeeHandle" | "title" | "state" | "accountId" | "conversationId" | "jobId" | "error" | "note" | "startedAt" | "endedAt" | "autonomous" | "autoReplyCount">>;
export type TurnPatch = Partial<Pick<TaskTurn, "state" | "jobId" | "accountId" | "carried" | "error" | "startedAt" | "endedAt" | "message">>;

export interface TaskQuery {
  employeeId?: string;
  /** `undefined` = every owner (the app, a `staff` key); a string or null = only that owner's tasks (AC-TSK-11). */
  ownerId?: string | null;
  states?: readonly TaskState[];
  /** Tasks older than this number (paging, newest first). */
  beforeSeq?: number;
  limit?: number;
}

const EMP_COLS: Record<keyof EmployeePatch, string> = {
  name: "name",
  handle: "handle",
  description: "description",
  avatar: "avatar",
  accountId: "account_id",
  swapMode: "swap_mode",
  autoSwap: "auto_swap",
  syncedAt: "synced_at",
  syncError: "sync_error",
  syncErrorAt: "sync_error_at",
  skipped: "skipped",
};
const SWAP_COLS: Record<keyof SwapPatch, string> = {
  state: "state",
  step: "step",
  sourceSnapshotId: "source_snapshot_id",
  sourceAgeMs: "source_age_ms",
  destSnapshotId: "dest_snapshot_id",
  written: "written",
  deleted: "deleted",
  matched: "matched",
  kept: "kept",
  error: "error",
  errorPath: "error_path",
  endedAt: "ended_at",
  undoneAt: "undone_at",
};
const TASK_COLS: Record<keyof TaskPatch, string> = {
  employeeId: "employee_id",
  employeeName: "employee_name",
  employeeHandle: "employee_handle",
  title: "title",
  state: "state",
  autonomous: "autonomous",
  autoReplyCount: "auto_reply_count",
  accountId: "account_id",
  conversationId: "conversation_id",
  jobId: "job_id",
  error: "error",
  note: "note",
  startedAt: "started_at",
  endedAt: "ended_at",
};
const TURN_COLS: Record<keyof TurnPatch, string> = {
  state: "state",
  jobId: "job_id",
  accountId: "account_id",
  carried: "carried",
  error: "error",
  startedAt: "started_at",
  endedAt: "ended_at",
  message: "message",
};

function dbValue(v: unknown): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "object") return JSON.stringify(v);
  return v as string | number;
}

function sets(cols: Record<string, string>, patch: Record<string, unknown>): { sql: string[]; vals: (string | number | null)[] } {
  const sql: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    const c = cols[k];
    if (!c || v === undefined) continue;
    sql.push(`${c}=?`);
    vals.push(dbValue(v));
  }
  return { sql, vals };
}

const sortFiles = <T extends FileRef>(files: readonly T[]): T[] => [...files].sort((a, b) => comparePaths(a.path, b.path));
const cleanRef = (f: FileRef): FileRef => ({ path: f.path, sha256: f.sha256, size: f.size });

export class EmployeeStore {
  constructor(private readonly repo: Repo) {}

  private get db() {
    return this.repo.db;
  }
  /** One transaction for a group of writes (nests inside a caller's — see Repo.tx). */
  tx<T>(fn: () => T): T {
    return this.repo.tx(fn);
  }

  // ---------------------------------------------------------------- employees
  private mapEmployee = (r: Row): Employee => ({
    id: String(r.id),
    name: String(r.name),
    handle: String(r.handle),
    description: String(r.description ?? ""),
    avatar: Number(r.avatar ?? 0),
    accountId: S(r.account_id),
    swapMode: r.swap_mode === "clean" ? "clean" : "merge",
    autoSwap: Number(r.auto_swap) === 1,
    syncedAt: N(r.synced_at),
    syncError: S(r.sync_error),
    syncErrorAt: N(r.sync_error_at),
    skipped: J<SkippedFile[]>(r.skipped, []),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    rev: Number(r.rev),
  });

  listEmployees(): Employee[] {
    return (this.db.prepare("SELECT * FROM employees ORDER BY created_at, rowid").all() as Row[]).map(this.mapEmployee);
  }
  getEmployee(id: string): Employee | null {
    const r = this.db.prepare("SELECT * FROM employees WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapEmployee(r) : null;
  }
  /** The employee an account works for, if any (AC-EMP-03: at most one — the store's unique index). */
  employeeOfAccount(accountId: string): Employee | null {
    const r = this.db.prepare("SELECT * FROM employees WHERE account_id=?").get(accountId) as Row | undefined;
    return r ? this.mapEmployee(r) : null;
  }
  /** Ids of accounts that have an employee — what "loose account" is measured against (AC-SWP-10, AC-ROT-01). */
  attachedAccountIds(): Set<string> {
    return new Set((this.db.prepare("SELECT account_id FROM employees WHERE account_id IS NOT NULL").all() as Row[]).map((r) => String(r.account_id)));
  }

  /**
   * Stores a new employee. Name (whatever its case), handle and account are unique in the store itself: a second
   * writer that skipped the service's checks still cannot break them (the statement throws).
   */
  insertEmployee(e: NewEmployee, now: number): Employee {
    const id = `${EMPLOYEE_ID_PREFIX}${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO employees(id,name,name_key,handle,description,avatar,account_id,swap_mode,auto_swap,skipped,created_at,updated_at,rev)
         VALUES(?,?,?,?,?,?,?,?,?,'[]',?,?,?)`,
      )
      .run(id, e.name, nameKey(e.name), e.handle, e.description ?? "", e.avatar ?? 0, e.accountId ?? null, e.swapMode ?? "merge", B(e.autoSwap ?? false), now, now, this.repo.nextRev());
    return this.getEmployee(id)!;
  }

  updateEmployee(id: string, patch: EmployeePatch, now: number): Employee | null {
    const { sql, vals } = sets(EMP_COLS, patch as Record<string, unknown>);
    if (patch.name !== undefined) {
      sql.push("name_key=?");
      vals.push(nameKey(patch.name));
    }
    sql.push("updated_at=?", "rev=?");
    vals.push(now, this.repo.nextRev());
    this.db.prepare(`UPDATE employees SET ${sql.join(",")} WHERE id=?`).run(...vals, id);
    return this.getEmployee(id);
  }

  /** AC-EMP-06 — the account is gone: its employee keeps everything else and now needs an account. */
  detachAccount(accountId: string, now: number): Employee | null {
    const e = this.employeeOfAccount(accountId);
    return e ? this.updateEmployee(e.id, { accountId: null }, now) : null;
  }

  /**
   * AC-EMP-05 — removes the employee with its file list, snapshots and history of account changes. Tasks stay: they
   * carry the employee's name themselves. The blobs on disk are the caller's to remove (BlobStore.removeEmployee).
   */
  deleteEmployee(id: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM employee_group_members WHERE employee_id=?").run(id);
      this.db.prepare("UPDATE employee_groups SET leader_id=NULL WHERE leader_id=?").run(id);
      this.db.prepare("DELETE FROM employee_files WHERE employee_id=?").run(id);
      this.db.prepare("DELETE FROM employee_snapshots WHERE employee_id=?").run(id);
      this.db.prepare("DELETE FROM employee_swaps WHERE employee_id=?").run(id);
      this.db.prepare("DELETE FROM employees WHERE id=?").run(id);
    });
  }

  // ---------------------------------------------------------------- current copy of the files
  private mapFile = (r: Row): LocalEntry => ({ path: String(r.path), sha256: String(r.sha256), size: Number(r.size), mtime: N(r.mtime) });

  listFiles(employeeId: string): LocalEntry[] {
    return sortFiles((this.db.prepare("SELECT path, sha256, size, mtime FROM employee_files WHERE employee_id=?").all(employeeId) as Row[]).map(this.mapFile));
  }
  getFile(employeeId: string, path: string): LocalEntry | null {
    const r = this.db.prepare("SELECT path, sha256, size, mtime FROM employee_files WHERE employee_id=? AND path=?").get(employeeId, path) as Row | undefined;
    return r ? this.mapFile(r) : null;
  }
  fileTotals(employeeId: string): { count: number; bytes: number } {
    const r = this.db.prepare("SELECT COUNT(*) c, COALESCE(SUM(size),0) b FROM employee_files WHERE employee_id=?").get(employeeId) as { c: number; b: number };
    return { count: Number(r.c), bytes: Number(r.b) };
  }
  /** Replaces the whole current copy in one step — a sync either lands completely or not at all (AC-PRF-07). */
  replaceFiles(employeeId: string, files: readonly LocalEntry[]): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM employee_files WHERE employee_id=?").run(employeeId);
      const ins = this.db.prepare("INSERT INTO employee_files(employee_id,path,sha256,size,mtime) VALUES(?,?,?,?,?)");
      for (const f of files) ins.run(employeeId, f.path, f.sha256, f.size, f.mtime ?? null);
    });
  }
  putFile(employeeId: string, f: LocalEntry): void {
    this.db
      .prepare("INSERT INTO employee_files(employee_id,path,sha256,size,mtime) VALUES(?,?,?,?,?) ON CONFLICT(employee_id,path) DO UPDATE SET sha256=excluded.sha256, size=excluded.size, mtime=excluded.mtime")
      .run(employeeId, f.path, f.sha256, f.size, f.mtime ?? null);
  }
  removeFile(employeeId: string, path: string): void {
    this.db.prepare("DELETE FROM employee_files WHERE employee_id=? AND path=?").run(employeeId, path);
  }

  // ---------------------------------------------------------------- snapshots
  private mapSnapshotInfo = (r: Row): SnapshotInfo => ({
    id: String(r.id),
    employeeId: String(r.employee_id),
    kind: r.kind === "account_backup" ? "account_backup" : "profile",
    reason: String(r.reason),
    accountId: S(r.account_id),
    accountAlias: S(r.account_alias),
    fileCount: Number(r.file_count),
    totalBytes: Number(r.total_bytes),
    swapId: S(r.swap_id),
    createdAt: Number(r.created_at),
  });
  private mapSnapshot = (r: Row): Snapshot => ({
    ...this.mapSnapshotInfo(r),
    files: J<FileRef[]>(r.files, []),
    dirs: J<string[]>(r.dirs, []),
    skipped: J<SkippedFile[]>(r.skipped, []),
  });

  insertSnapshot(s: NewSnapshot, now: number): Snapshot {
    const id = `sn_${randomUUID()}`;
    const files = sortFiles(s.files.map(cleanRef));
    const bytes = files.reduce((n, f) => n + f.size, 0);
    this.db
      .prepare(
        `INSERT INTO employee_snapshots(id,employee_id,kind,reason,account_id,account_alias,files,dirs,skipped,file_count,total_bytes,swap_id,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, s.employeeId, s.kind ?? "profile", s.reason, s.accountId ?? null, s.accountAlias ?? null, JSON.stringify(files), JSON.stringify([...(s.dirs ?? [])].sort(comparePaths)), JSON.stringify(s.skipped ?? []), files.length, bytes, s.swapId ?? null, now);
    return this.getSnapshot(id)!;
  }
  getSnapshot(id: string): Snapshot | null {
    const r = this.db.prepare("SELECT * FROM employee_snapshots WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapSnapshot(r) : null;
  }
  /** Newest first, without the file lists. */
  listSnapshots(employeeId: string, kind?: SnapshotKind): SnapshotInfo[] {
    const rows = (kind
      ? this.db.prepare("SELECT id,employee_id,kind,reason,account_id,account_alias,file_count,total_bytes,swap_id,created_at FROM employee_snapshots WHERE employee_id=? AND kind=? ORDER BY created_at DESC, rowid DESC").all(employeeId, kind)
      : this.db.prepare("SELECT id,employee_id,kind,reason,account_id,account_alias,file_count,total_bytes,swap_id,created_at FROM employee_snapshots WHERE employee_id=? ORDER BY created_at DESC, rowid DESC").all(employeeId)) as Row[];
    return rows.map(this.mapSnapshotInfo);
  }
  latestSnapshot(employeeId: string, kind: SnapshotKind = "profile"): Snapshot | null {
    const r = this.db.prepare("SELECT * FROM employee_snapshots WHERE employee_id=? AND kind=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(employeeId, kind) as Row | undefined;
    return r ? this.mapSnapshot(r) : null;
  }
  /** AC-PRF-08 — a snapshot a change of account depends on is pinned and never pruned. */
  pinSnapshot(id: string, swapId: string): void {
    this.db.prepare("UPDATE employee_snapshots SET swap_id=? WHERE id=?").run(swapId, id);
  }
  /** What the retention rule decides on (shared/employee/retention.ts). */
  snapshotMetas(employeeId: string): SnapshotMeta[] {
    return (this.db.prepare("SELECT id, created_at, swap_id FROM employee_snapshots WHERE employee_id=?").all(employeeId) as Row[]).map((r) => ({ id: String(r.id), createdAt: Number(r.created_at), pinned: r.swap_id !== null && r.swap_id !== undefined }));
  }
  deleteSnapshots(ids: readonly string[]): void {
    if (!ids.length) return;
    this.tx(() => {
      const del = this.db.prepare("DELETE FROM employee_snapshots WHERE id=?");
      for (const id of ids) del.run(id);
    });
  }
  /** Every hash the employee's current copy or any of its snapshots still points at (AC-PRF-08: the rest may go). */
  referencedHashes(employeeId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.db.prepare("SELECT sha256 FROM employee_files WHERE employee_id=?").all(employeeId) as Row[]) out.add(String(r.sha256));
    for (const r of this.db.prepare("SELECT files FROM employee_snapshots WHERE employee_id=?").all(employeeId) as Row[]) for (const f of J<FileRef[]>(r.files, [])) out.add(f.sha256);
    return out;
  }

  // ---------------------------------------------------------------- changes of account
  private mapSwap = (r: Row): Swap => ({
    id: String(r.id),
    employeeId: String(r.employee_id),
    fromAccountId: S(r.from_account_id),
    fromAlias: S(r.from_alias),
    toAccountId: String(r.to_account_id),
    toAlias: String(r.to_alias),
    mode: r.mode === "clean" ? "clean" : "merge",
    reason: (["manual", "needs_login", "limit_reached", "attach"].includes(String(r.reason)) ? r.reason : "manual") as SwapReason,
    state: (["running", "done", "failed", "undone"].includes(String(r.state)) ? r.state : "failed") as SwapState,
    step: Number(r.step),
    sourceSnapshotId: S(r.source_snapshot_id),
    sourceAgeMs: N(r.source_age_ms),
    destSnapshotId: S(r.dest_snapshot_id),
    written: Number(r.written),
    deleted: Number(r.deleted),
    matched: Number(r.matched),
    kept: Number(r.kept),
    error: S(r.error),
    errorPath: S(r.error_path),
    startedAt: Number(r.started_at),
    endedAt: N(r.ended_at),
    undoneAt: N(r.undone_at),
    rev: Number(r.rev),
  });

  insertSwap(s: NewSwap, now: number): Swap {
    const id = `sw_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO employee_swaps(id,employee_id,from_account_id,from_alias,to_account_id,to_alias,mode,reason,state,step,started_at,rev)
         VALUES(?,?,?,?,?,?,?,?,'running',1,?,?)`,
      )
      .run(id, s.employeeId, s.fromAccountId, s.fromAlias, s.toAccountId, s.toAlias, s.mode, s.reason, now, this.repo.nextRev());
    return this.getSwap(id)!;
  }
  updateSwap(id: string, patch: SwapPatch): Swap | null {
    const { sql, vals } = sets(SWAP_COLS, patch as Record<string, unknown>);
    sql.push("rev=?");
    vals.push(this.repo.nextRev());
    this.db.prepare(`UPDATE employee_swaps SET ${sql.join(",")} WHERE id=?`).run(...vals, id);
    return this.getSwap(id);
  }
  getSwap(id: string): Swap | null {
    const r = this.db.prepare("SELECT * FROM employee_swaps WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapSwap(r) : null;
  }
  /** Newest first (AC-SWP-11). */
  listSwaps(employeeId: string, limit = 200): Swap[] {
    return (this.db.prepare("SELECT * FROM employee_swaps WHERE employee_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(employeeId, limit) as Row[]).map(this.mapSwap);
  }
  /** Changes of account still marked running — after a restart none of them is: the service fails them (rules.md §4). */
  runningSwaps(): Swap[] {
    return (this.db.prepare("SELECT * FROM employee_swaps WHERE state='running' ORDER BY started_at").all() as Row[]).map(this.mapSwap);
  }

  // ---------------------------------------------------------------- tasks
  private mapTask = (r: Row): Task => ({
    seq: Number(r.seq),
    code: taskCode(Number(r.seq)),
    employeeId: String(r.employee_id),
    employeeName: String(r.employee_name),
    employeeHandle: String(r.employee_handle),
    title: String(r.title),
    prompt: String(r.prompt),
    state: r.state as TaskState,
    ownerId: S(r.owner_id),
    ownerLabel: S(r.owner_label),
    turnCount: Number(r.turn_count),
    autonomous: Number(r.autonomous) === 1,
    autoReplyCount: Number(r.auto_reply_count ?? 0),
    accountId: S(r.account_id),
    conversationId: S(r.conversation_id),
    jobId: S(r.job_id),
    error: S(r.error),
    note: S(r.note),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    startedAt: N(r.started_at),
    endedAt: N(r.ended_at),
    rev: Number(r.rev),
  });

  /** AC-TSK-01 — the task gets the next number of a counter that never goes back, even after a task is deleted. */
  insertTask(t: NewTask, now: number): Task {
    const r = this.db
      .prepare(
        `INSERT INTO employee_tasks(employee_id,employee_name,employee_handle,title,prompt,state,owner_id,owner_label,client_request_id,fingerprint,created_at,updated_at,rev)
         VALUES(?,?,?,?,?,'queued',?,?,?,?,?,?,?)`,
      )
      .run(t.employeeId, t.employeeName, t.employeeHandle, t.title, t.prompt, t.ownerId ?? null, t.ownerLabel ?? null, t.clientRequestId ?? null, t.fingerprint ?? null, now, now, this.repo.nextRev());
    this.db.prepare("UPDATE employee_tasks SET autonomous=? WHERE seq=?").run(t.autonomous ? 1 : 0, Number(r.lastInsertRowid));
    return this.getTask(Number(r.lastInsertRowid))!;
  }
  getTask(seq: number): Task | null {
    const r = this.db.prepare("SELECT * FROM employee_tasks WHERE seq=?").get(seq) as Row | undefined;
    return r ? this.mapTask(r) : null;
  }
  /** AC-TSK-07 — the task an earlier request with the same idempotency key made, with what that request asked. */
  taskByClientRequest(clientRequestId: string): { task: Task; fingerprint: string | null } | null {
    const r = this.db.prepare("SELECT * FROM employee_tasks WHERE client_request_id=?").get(clientRequestId) as Row | undefined;
    return r ? { task: this.mapTask(r), fingerprint: S(r.fingerprint) } : null;
  }
  updateTask(seq: number, patch: TaskPatch, now: number): Task | null {
    const { sql, vals } = sets(TASK_COLS, patch as Record<string, unknown>);
    sql.push("updated_at=?", "rev=?");
    vals.push(now, this.repo.nextRev());
    this.db.prepare(`UPDATE employee_tasks SET ${sql.join(",")} WHERE seq=?`).run(...vals, seq);
    return this.getTask(seq);
  }
  /** Newest first. */
  listTasks(q: TaskQuery = {}): Task[] {
    const where: string[] = [];
    const vals: (string | number | null)[] = [];
    if (q.employeeId) {
      where.push("employee_id=?");
      vals.push(q.employeeId);
    }
    if (q.ownerId !== undefined) {
      if (q.ownerId === null) where.push("owner_id IS NULL");
      else {
        where.push("owner_id=?");
        vals.push(q.ownerId);
      }
    }
    if (q.states?.length) {
      where.push(`state IN (${q.states.map(() => "?").join(",")})`);
      vals.push(...q.states);
    }
    if (q.beforeSeq !== undefined) {
      where.push("seq<?");
      vals.push(q.beforeSeq);
    }
    const limit = Math.max(1, Math.min(q.limit ?? 100, 5000));
    return (this.db.prepare(`SELECT * FROM employee_tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`).all(...vals, limit) as Row[]).map(this.mapTask);
  }
  /** An employee's unfinished tasks in the order they were given (AC-TSK-02). */
  openTasks(employeeId?: string): Task[] {
    const states = [...TASK_OPEN];
    const marks = states.map(() => "?").join(",");
    const rows = (employeeId
      ? this.db.prepare(`SELECT * FROM employee_tasks WHERE employee_id=? AND state IN (${marks}) ORDER BY seq`).all(employeeId, ...states)
      : this.db.prepare(`SELECT * FROM employee_tasks WHERE state IN (${marks}) ORDER BY seq`).all(...states)) as Row[];
    return rows.map(this.mapTask);
  }
  /** How many unfinished tasks each employee has (the list page; AC-ROT-02). */
  openTaskCounts(): Map<string, number> {
    const states = [...TASK_OPEN];
    const out = new Map<string, number>();
    for (const r of this.db.prepare(`SELECT employee_id, COUNT(*) c FROM employee_tasks WHERE state IN (${states.map(() => "?").join(",")}) GROUP BY employee_id`).all(...states) as Row[]) out.set(String(r.employee_id), Number(r.c));
    return out;
  }
  deleteTask(seq: number): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM employee_task_events WHERE task_seq=?").run(seq);
      this.db.prepare("DELETE FROM employee_task_turns WHERE task_seq=?").run(seq);
      this.db.prepare("DELETE FROM employee_tasks WHERE seq=?").run(seq);
    });
  }

  // ---------------------------------------------------------------- turns
  private mapTurn = (r: Row): TaskTurn => ({
    no: Number(r.no),
    origin: r.origin === "autonomous" ? "autonomous" : "user",
    message: String(r.message),
    state: r.state as TurnState,
    jobId: S(r.job_id),
    accountId: S(r.account_id),
    carried: Number(r.carried) === 1,
    error: S(r.error),
    createdAt: Number(r.created_at),
    startedAt: N(r.started_at),
    endedAt: N(r.ended_at),
  });

  /** Adds the next turn of a task (queued) and counts it on the task. */
  insertTurn(taskSeq: number, message: string, now: number, origin: "user" | "autonomous" = "user"): TaskTurn {
    return this.tx(() => {
      const no = Number((this.db.prepare("SELECT COALESCE(MAX(no),0)+1 n FROM employee_task_turns WHERE task_seq=?").get(taskSeq) as { n: number }).n);
      this.db.prepare("INSERT INTO employee_task_turns(task_seq,no,message,state,created_at,origin) VALUES(?,?,?,'queued',?,?)").run(taskSeq, no, message, now, origin);
      this.db.prepare("UPDATE employee_tasks SET turn_count=?, updated_at=?, rev=? WHERE seq=?").run(no, now, this.repo.nextRev(), taskSeq);
      return this.getTurn(taskSeq, no)!;
    });
  }
  getTurn(taskSeq: number, no: number): TaskTurn | null {
    const r = this.db.prepare("SELECT * FROM employee_task_turns WHERE task_seq=? AND no=?").get(taskSeq, no) as Row | undefined;
    return r ? this.mapTurn(r) : null;
  }
  listTurns(taskSeq: number): TaskTurn[] {
    return (this.db.prepare("SELECT * FROM employee_task_turns WHERE task_seq=? ORDER BY no").all(taskSeq) as Row[]).map(this.mapTurn);
  }
  lastTurn(taskSeq: number): TaskTurn | null {
    const r = this.db.prepare("SELECT * FROM employee_task_turns WHERE task_seq=? ORDER BY no DESC LIMIT 1").get(taskSeq) as Row | undefined;
    return r ? this.mapTurn(r) : null;
  }
  updateTurn(taskSeq: number, no: number, patch: TurnPatch): TaskTurn | null {
    const { sql, vals } = sets(TURN_COLS, patch as Record<string, unknown>);
    if (!sql.length) return this.getTurn(taskSeq, no);
    this.db.prepare(`UPDATE employee_task_turns SET ${sql.join(",")} WHERE task_seq=? AND no=?`).run(...vals, taskSeq, no);
    return this.getTurn(taskSeq, no);
  }
  /** The turn a chat job runs — how a job change finds its task. */
  turnOfJob(jobId: string): { taskSeq: number; turn: TaskTurn } | null {
    const r = this.db.prepare("SELECT * FROM employee_task_turns WHERE job_id=?").get(jobId) as Row | undefined;
    return r ? { taskSeq: Number(r.task_seq), turn: this.mapTurn(r) } : null;
  }

  // ---------------------------------------------------------------- the task's log
  addEvent(taskSeq: number, kind: TaskEventKind, data: TaskEventData, at: number): TaskEvent {
    const clean: TaskEventData = {};
    for (const [k, v] of Object.entries(data)) if (v !== undefined && v !== null) (clean as Record<string, unknown>)[k] = v;
    const r = this.db.prepare("INSERT INTO employee_task_events(task_seq,at,kind,data) VALUES(?,?,?,?)").run(taskSeq, at, kind, JSON.stringify(clean));
    return { id: Number(r.lastInsertRowid), taskSeq, at, kind, data: clean };
  }
  /** In the order things happened (AC-TSK-04). */
  listEvents(taskSeq: number): TaskEvent[] {
    return (this.db.prepare("SELECT * FROM employee_task_events WHERE task_seq=? ORDER BY id").all(taskSeq) as Row[]).map((r) => ({
      id: Number(r.id),
      taskSeq: Number(r.task_seq),
      at: Number(r.at),
      kind: r.kind as TaskEventKind,
      data: J<TaskEventData>(r.data, {}),
    }));
  }

  // ---------------------------------------------------------------- groups & sessions (Build 5.0)
  private memberIdsFor(groupId: string): string[] {
    return (this.db.prepare("SELECT employee_id FROM employee_group_members WHERE group_id=? ORDER BY joined_at, rowid").all(groupId) as Row[]).map((r) => String(r.employee_id));
  }

  private mapGroup = (r: Row): Group => {
    const id = String(r.id);
    return {
      id,
      name: String(r.name),
      description: String(r.description ?? ""),
      leaderId: S(r.leader_id),
      memberIds: this.memberIdsFor(id),
      sharedNotes: String(r.shared_notes ?? ""),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      rev: Number(r.rev),
    };
  };

  listGroups(): Group[] {
    return (this.db.prepare("SELECT * FROM employee_groups ORDER BY created_at, rowid").all() as Row[]).map(this.mapGroup);
  }
  getGroup(id: string): Group | null {
    const r = this.db.prepare("SELECT * FROM employee_groups WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapGroup(r) : null;
  }
  groupByName(name: string): Group | null {
    const r = this.db.prepare("SELECT * FROM employee_groups WHERE name_key=?").get(nameKey(name)) as Row | undefined;
    return r ? this.mapGroup(r) : null;
  }
  groupsOfEmployee(employeeId: string): Group[] {
    const ids = new Set<string>();
    for (const r of this.db.prepare("SELECT group_id FROM employee_group_members WHERE employee_id=?").all(employeeId) as Row[]) ids.add(String(r.group_id));
    for (const r of this.db.prepare("SELECT id FROM employee_groups WHERE leader_id=?").all(employeeId) as Row[]) ids.add(String(r.id));
    return [...ids].map((id) => this.getGroup(id)).filter((g): g is Group => g !== null);
  }

  insertGroup(g: { name: string; description?: string; leaderId?: string | null; memberIds?: readonly string[]; sharedNotes?: string }, now: number): Group {
    const id = `${GROUP_ID_PREFIX}${randomUUID()}`;
    const leaderId = g.leaderId ?? null;
    const members = [...new Set([...(leaderId ? [leaderId] : []), ...(g.memberIds ?? [])])];
    this.tx(() => {
      this.db
        .prepare("INSERT INTO employee_groups(id,name,name_key,description,leader_id,shared_notes,created_at,updated_at,rev) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(id, g.name, nameKey(g.name), g.description ?? "", leaderId, g.sharedNotes ?? "", now, now, this.repo.nextRev());
      const ins = this.db.prepare("INSERT OR IGNORE INTO employee_group_members(group_id,employee_id,joined_at) VALUES(?,?,?)");
      for (const mid of members) ins.run(id, mid, now);
    });
    return this.getGroup(id)!;
  }

  updateGroup(
    id: string,
    patch: Partial<Pick<Group, "name" | "description" | "leaderId" | "sharedNotes">> & { memberIds?: readonly string[] },
    now: number,
  ): Group | null {
    return this.tx(() => {
      const cur = this.getGroup(id);
      if (!cur) return null;
      const setsArr: string[] = [];
      const vals: Array<string | number | null> = [];
      if (patch.name !== undefined) {
        setsArr.push("name=?", "name_key=?");
        vals.push(patch.name, nameKey(patch.name));
      }
      if (patch.description !== undefined) {
        setsArr.push("description=?");
        vals.push(patch.description);
      }
      if (patch.leaderId !== undefined) {
        setsArr.push("leader_id=?");
        vals.push(patch.leaderId);
      }
      if (patch.sharedNotes !== undefined) {
        setsArr.push("shared_notes=?");
        vals.push(patch.sharedNotes);
      }
      setsArr.push("updated_at=?", "rev=?");
      vals.push(now, this.repo.nextRev(), id);
      this.db.prepare(`UPDATE employee_groups SET ${setsArr.join(",")} WHERE id=?`).run(...vals);

      const nextLeader = patch.leaderId !== undefined ? patch.leaderId : cur.leaderId;
      if (patch.memberIds !== undefined || (nextLeader && !cur.memberIds.includes(nextLeader))) {
        const nextMembers = [...new Set([...(nextLeader ? [nextLeader] : []), ...(patch.memberIds ?? cur.memberIds)])];
        this.db.prepare("DELETE FROM employee_group_members WHERE group_id=?").run(id);
        const ins = this.db.prepare("INSERT OR IGNORE INTO employee_group_members(group_id,employee_id,joined_at) VALUES(?,?,?)");
        for (const mid of nextMembers) ins.run(id, mid, now);
      }
      return this.getGroup(id);
    });
  }

  deleteGroup(id: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM employee_group_members WHERE group_id=?").run(id);
      this.db.prepare("DELETE FROM employee_groups WHERE id=?").run(id);
    });
  }

  private mapGroupSession = (r: Row): GroupSession => ({
    id: String(r.id),
    title: String(r.title),
    scope: r.scope === "cross" ? "cross" : "group",
    mode: r.mode === "study" || r.mode === "task" ? r.mode : "chat",
    crossMode: r.cross_mode === "all" ? "all" : "leaders",
    groupIds: J<string[]>(r.group_ids, []),
    primaryGroupId: S(r.primary_group_id),
    goal: String(r.goal ?? ""),
    state: (r.state as GroupSessionState) || "idle",
    round: Number(r.round ?? 0),
    maxRounds: Number(r.max_rounds ?? 8),
    summary: S(r.summary),
    activeTaskSeq: N(r.active_task_seq),
    activeEmployeeId: S(r.active_employee_id),
    error: S(r.error),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    rev: Number(r.rev),
  });

  listGroupSessions(groupId?: string): GroupSession[] {
    const all = (this.db.prepare("SELECT * FROM group_sessions ORDER BY updated_at DESC, rowid DESC").all() as Row[]).map(this.mapGroupSession);
    return groupId ? all.filter((s) => s.groupIds.includes(groupId) || s.primaryGroupId === groupId) : all;
  }
  getGroupSession(id: string): GroupSession | null {
    const r = this.db.prepare("SELECT * FROM group_sessions WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapGroupSession(r) : null;
  }
  sessionsByActiveTask(taskSeq: number): GroupSession[] {
    return (this.db.prepare("SELECT * FROM group_sessions WHERE active_task_seq=?").all(taskSeq) as Row[]).map(this.mapGroupSession);
  }
  insertGroupSession(
    s: { title: string; scope: GroupScope; mode: GroupMode; crossMode: CrossMode; groupIds: readonly string[]; primaryGroupId: string | null; goal: string; maxRounds: number; state?: GroupSessionState },
    now: number,
  ): GroupSession {
    const id = `${GROUP_SESSION_ID_PREFIX}${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO group_sessions(id,title,scope,mode,cross_mode,group_ids,primary_group_id,goal,state,round,max_rounds,created_at,updated_at,rev)
         VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?)`,
      )
      .run(id, s.title, s.scope, s.mode, s.crossMode, JSON.stringify(s.groupIds), s.primaryGroupId, s.goal, s.state ?? "idle", s.maxRounds, now, now, this.repo.nextRev());
    return this.getGroupSession(id)!;
  }
  updateGroupSession(
    id: string,
    patch: Partial<Pick<GroupSession, "title" | "goal" | "state" | "round" | "maxRounds" | "summary" | "activeTaskSeq" | "activeEmployeeId" | "error">>,
    now: number,
  ): GroupSession | null {
    const colMap: Record<string, string> = {
      title: "title",
      goal: "goal",
      state: "state",
      round: "round",
      maxRounds: "max_rounds",
      summary: "summary",
      activeTaskSeq: "active_task_seq",
      activeEmployeeId: "active_employee_id",
      error: "error",
    };
    const { sql, vals } = sets(colMap, patch as Record<string, unknown>);
    if (!sql.length) return this.getGroupSession(id);
    sql.push("updated_at=?", "rev=?");
    vals.push(now, this.repo.nextRev(), id);
    this.db.prepare(`UPDATE group_sessions SET ${sql.join(",")} WHERE id=?`).run(...vals);
    return this.getGroupSession(id);
  }
  deleteGroupSession(id: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM group_messages WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM group_sessions WHERE id=?").run(id);
    });
  }

  private mapGroupMessage = (r: Row): GroupMessage => ({
    id: Number(r.id),
    sessionId: String(r.session_id),
    seq: Number(r.seq),
    senderType: (r.sender_type as GroupSenderType) || "member",
    senderId: S(r.sender_id),
    senderName: String(r.sender_name),
    senderHandle: S(r.sender_handle),
    senderRole: String(r.sender_role ?? ""),
    groupId: S(r.group_id),
    groupName: S(r.group_name),
    content: String(r.content ?? ""),
    taskSeq: N(r.task_seq),
    taskCode: S(r.task_code),
    createdAt: Number(r.created_at),
  });

  listGroupMessages(sessionId: string): GroupMessage[] {
    return (this.db.prepare("SELECT * FROM group_messages WHERE session_id=? ORDER BY seq, id").all(sessionId) as Row[]).map(this.mapGroupMessage);
  }
  appendGroupMessage(
    m: {
      sessionId: string;
      senderType: GroupSenderType;
      senderId: string | null;
      senderName: string;
      senderHandle: string | null;
      senderRole: string;
      groupId: string | null;
      groupName: string | null;
      content: string;
      taskSeq?: number | null;
      taskCode?: string | null;
    },
    now: number,
  ): GroupMessage {
    return this.tx(() => {
      const row = this.db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS next_seq FROM group_messages WHERE session_id=?").get(m.sessionId) as { next_seq: number };
      const seq = Number(row.next_seq);
      const r = this.db
        .prepare(
          `INSERT INTO group_messages(session_id,seq,sender_type,sender_id,sender_name,sender_handle,sender_role,group_id,group_name,content,task_seq,task_code,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(m.sessionId, seq, m.senderType, m.senderId, m.senderName, m.senderHandle, m.senderRole, m.groupId, m.groupName, m.content, m.taskSeq ?? null, m.taskCode ?? null, now);
      const inserted = this.db.prepare("SELECT * FROM group_messages WHERE id=?").get(Number(r.lastInsertRowid)) as Row;
      return this.mapGroupMessage(inserted);
    });
  }
}
