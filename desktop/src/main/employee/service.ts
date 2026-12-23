import type { Account } from "../../shared/types";
import {
  APPLY_MODES,
  applyCounts,
  applySteps,
  archiveEntryName,
  archiveFileName,
  ARCHIVE_MANIFEST,
  ARCHIVE_MANIFEST_MAX,
  buildManifest,
  busyReason,
  checkArchive,
  checkProfileOp,
  diffFiles,
  employeeStatus,
  expectedAfterApply,
  hasNothingToLoad,
  isRestorable,
  listSkills,
  undoScope,
  makeHandle,
  manifestJson,
  parentDirs,
  pickLooseAccount,
  planApply,
  PROFILE_FILE_MAX,
  PROFILE_FILES_MAX,
  PROFILE_TOTAL_MAX,
  profileGroup,
  resolveEmployeeRef,
  sameFiles,
  SKILL_FILE,
  SNAPSHOT_REASON,
  snapshotsToPrune,
  swapTrigger,
  validateDescription,
  validateEmployeeName,
  validateHandle,
  type ApplyInput,
  type ApplyMode,
  type Employee,
  type EmployeeProgress,
  type EmployeeView,
  type FileRef,
  type LocalEntry,
  type ProfileGroup,
  type SkillInfo,
  type SkippedFile,
  type Snapshot,
  type SnapshotInfo,
  type Swap,
  type SwapReason,
} from "../../shared/employee";
import { CommandError } from "../commandError";
import type { FileView, SwapPreview } from "../../shared/employee/views";
import { makeZip, readZip, ZipError } from "../zip";
import { BlobError, sha256Hex, type BlobStore } from "./blobs";
import { MuseFilesError, type ApplyResult, type MuseFiles } from "./museFiles";
import { PullError, pullProfile, verifyLoaded, type PullResult } from "./pull";
import type { EmployeeStore } from "./store";

// Build 4.0 P4 (spec §2.1–2.3) — everything the app does with an employee other than giving it tasks: creating,
// renaming and deleting it, backing its files up from its Muse account, editing and restoring them, the ZIP package,
// and moving it to another account. IPC, REST and MCP all call this one class. It never talks to Muse itself: every
// file call goes through MuseFiles (scope, exact bytes, read-back), every decision about what to read or write comes
// from the pure rules in shared/employee, and rows change only after the bytes they describe are on this machine.

/** What the service needs from the rest of the main process. */
export type { FileView, SwapPreview } from "../../shared/employee/views";

export interface EmployeeHost {
  now(): number;
  /** Accounts as the coordinator shows them. */
  accounts(): Account[];
  account(id: string): Account | null;
  /** File calls of one account. `wake: false` never opens a closed channel (the periodic backup). */
  files(accountId: string, opts?: { wake?: boolean }): MuseFiles;
  /** The account's channel is open right now. */
  channelOpen(accountId: string): boolean;
  /** Keeps the account's channel from being closed for idleness while files move; returns the release. */
  useChannel?(accountId: string): () => void;
  /**
   * Takes a free account out of scheduling while a profile is loaded onto it (AC-SWP-07). Null when the account is
   * running something or is held by something else. `signal` aborts when the account is taken away (removed).
   */
  hold(accountId: string): { release(): void; signal: AbortSignal } | null;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: "info"; title: string; body: string; route: string }): void;
  log(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

export interface EmployeeServiceOptions {
  /** AC-PRF-06a — how long after a turn ends its backup starts (must stay well under 60 s). */
  afterTurnSyncMs?: number;
  /** AC-PRF-06e — the periodic backup of an account whose channel is already open. */
  periodicSyncMs?: number;
  /** How long a look at a destination account (the preview) spares the next one from re-reading unchanged files. */
  destCacheMs?: number;
}

export interface EmployeeInput {
  name: unknown;
  handle?: unknown;
  description?: unknown;
  avatar?: unknown;
  swapMode?: unknown;
  autoSwap?: unknown;
}
export type EmployeeUpdate = Partial<EmployeeInput>;

export interface SyncResult {
  /** The copy on this machine differs from before. */
  changed: boolean;
  /** Files that are new, different or gone compared with the copy before (AC-TSK-04 “đã sao lưu (số tệp đổi)”). */
  changedFiles: number;
  /** Files downloaded this time. */
  read: number;
  files: number;
  snapshotId: string | null;
}

export interface ExportResult {
  fileName: string;
  bytes: Buffer;
  files: number;
  /** How old the exported copy is when the account could not be read one last time; null = read just now. */
  ageMs: number | null;
}

const NOT_FOUND = "Không còn nhân viên này";
const NO_ACCOUNT = "Nhân viên chưa gắn tài khoản";
const DEST_BUSY = "Tài khoản đích đang bận — chờ nó rảnh rồi thử lại";
const INTERRUPTED = "App đã tắt khi đang đổi tài khoản";
const NOTHING_TO_LOAD = "Hồ sơ nhân viên chưa có tệp nào để nạp — hãy dùng “Nạp thêm”";

/** A failure inside a step of a change of account: what went wrong and on which file. */
class StepError extends Error {
  constructor(
    message: string,
    readonly path: string | null = null,
  ) {
    super(message);
  }
}

const CODE: Record<MuseFilesError["code"], string> = {
  refused: "invalid",
  not_found: "not_found",
  conflict: "conflict",
  mismatch: "mismatch",
  limit: "limit",
  channel: "account",
  muse: "muse",
  cancelled: "cancelled",
};

/** What an error says in the app's words, and the file it is about. */
function describe(e: unknown): { message: string; path: string | null; code: string } {
  if (e instanceof MuseFilesError) return { message: e.message, path: e.path, code: CODE[e.code] };
  if (e instanceof StepError || e instanceof PullError) return { message: e.message, path: e.path, code: "invalid" };
  if (e instanceof CommandError) return { message: e.message, path: null, code: e.code };
  if (e instanceof BlobError || e instanceof ZipError) return { message: e.message, path: null, code: "invalid" };
  return { message: "Lỗi không rõ khi xử lý hồ sơ", path: null, code: "internal" };
}

function asCommand(e: unknown): CommandError {
  if (e instanceof CommandError) return e;
  const d = describe(e);
  return new CommandError(d.message, d.code);
}

const decodeUtf8 = (b: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return null;
  }
};

export class EmployeeService {
  private readonly afterTurnMs: number;
  private readonly periodicMs: number;
  private readonly destCacheMs: number;
  /** Backups running now (a second request joins the first). */
  private syncs = new Map<string, Promise<SyncResult>>();
  /** Employees in a change of account, a retry or an undo. */
  private swapping = new Set<string>();
  /** Accounts being looked at or loaded as a destination. */
  private destBusy = new Set<string>();
  /** One profile operation per employee at a time (backup, edit, restore). */
  private chains = new Map<string, Promise<unknown>>();
  private progress = new Map<string, EmployeeProgress>();
  private afterTurn = new Map<string, number>();
  private lastAttempt = new Map<string, number>();
  /** What a look at a destination found, so the load right after re-reads only what changed. */
  private destCache = new Map<string, { employeeId: string; at: number; entries: LocalEntry[] }>();
  /** “No loose account left” was already said for this employee, account and reason (AC-SWP-10: said once). */
  private autoNoticed = new Set<string>();
  private aborts = new Set<AbortController>();
  private stopped = false;
  private syncListeners = new Set<(employeeId: string, r: SyncResult) => void>();
  private swapListeners = new Set<(s: Swap) => void>();
  private removedListeners = new Set<(employeeId: string, cancelledTasks: number[]) => void>();
  private lostListeners = new Set<(employeeId: string, alias: string | null) => void>();

  constructor(
    private readonly store: EmployeeStore,
    private readonly blobs: BlobStore,
    private readonly host: EmployeeHost,
    opts: EmployeeServiceOptions = {},
  ) {
    this.afterTurnMs = opts.afterTurnSyncMs ?? 2_000;
    this.periodicMs = opts.periodicSyncMs ?? 10 * 60_000;
    this.destCacheMs = opts.destCacheMs ?? 10 * 60_000;
  }

  // ------------------------------------------------------------------ plumbing

  private now(): number {
    return this.host.now();
  }

  private must(id: string): Employee {
    const e = typeof id === "string" ? this.store.getEmployee(id) : null;
    if (!e) throw new CommandError(NOT_FOUND, "not_found");
    return e;
  }

  private signal(): { signal: AbortSignal; done(): void; abort(): void } {
    const ac = new AbortController();
    if (this.stopped) ac.abort();
    this.aborts.add(ac);
    return { signal: ac.signal, done: () => void this.aborts.delete(ac), abort: () => ac.abort() };
  }

  /** Runs after everything already queued for this employee; a failure does not hold up what comes next. */
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.chains.set(id, tail);
    void tail.then(() => {
      if (this.chains.get(id) === tail) this.chains.delete(id);
    });
    return next;
  }

  private working(id: string): boolean {
    return this.store.openTasks(id).some((t) => t.state === "running");
  }

  private setProgress(id: string, p: EmployeeProgress | null): void {
    if (p) this.progress.set(id, p);
    else this.progress.delete(id);
    this.host.emit("employee.progress", { employeeId: id, progress: p });
  }

  private changed(id: string): void {
    const e = this.store.getEmployee(id);
    if (e) this.host.emit("employee", this.view(e));
  }

  private emitSwap(s: Swap): void {
    this.host.emit("employee.swap", s);
    if (s.state === "done") for (const fn of this.swapListeners) fn(s);
  }

  /** Told after every backup that finished (the task service notes it on the task whose turn caused it). */
  onSynced(fn: (employeeId: string, r: SyncResult) => void): void {
    this.syncListeners.add(fn);
  }
  /** Told when an employee has moved to another account (its waiting tasks note it and may run again). */
  onSwapDone(fn: (s: Swap) => void): void {
    this.swapListeners.add(fn);
  }
  /** Told when an employee is left without an account (taken away, or removed from the app), with the name it had. */
  onAccountLost(fn: (employeeId: string, alias: string | null) => void): void {
    this.lostListeners.add(fn);
  }
  /** Told when an employee was deleted, with the tasks that were cancelled with it. */
  onRemoved(fn: (employeeId: string, cancelledTasks: number[]) => void): void {
    this.removedListeners.add(fn);
  }
  /**
   * AC-ROT-01/02 — the employee an account works for, and whether that employee has a task that is not finished
   * (waiting, running or waiting for an account). Null for a loose account. Read from the store on every call: the
   * scheduler must see a task the moment it is given.
   */
  staffOf(accountId: string): { employeeId: string; busy: boolean } | null {
    const e = this.store.employeeOfAccount(accountId);
    return e ? { employeeId: e.id, busy: this.store.openTasks(e.id).length > 0 } : null;
  }
  /** Sends the employee's current view again (its tasks changed what it is doing). */
  touch(id: string): void {
    this.changed(id);
  }

  /** AC-PRF-08 — drops snapshots past the retention rule and the bytes nothing points at any more. */
  private prune(id: string): void {
    // While a change of account downloads into this employee's store, its new bytes have no row yet.
    if (this.swapping.has(id)) return;
    try {
      this.store.deleteSnapshots(snapshotsToPrune(this.store.snapshotMetas(id), this.now()));
      this.blobs.collect(id, this.store.referencedHashes(id));
    } catch (e) {
      this.host.log("warn", "employee", "prune failed", { id, error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }

  private bytesOf(employeeId: string, f: FileRef): Buffer {
    return this.blobs.get(employeeId, f.sha256);
  }

  // ------------------------------------------------------------------ reading

  view(e: Employee, accounts?: readonly Account[], attached?: ReadonlySet<string>): EmployeeView {
    const now = this.now();
    const acc = e.accountId ? (accounts ? (accounts.find((a) => a.id === e.accountId) ?? null) : this.host.account(e.accountId)) : null;
    const trouble = acc ? swapTrigger(acc, now) : null;
    const open = this.store.openTasks(e.id);
    const running = open.filter((t) => t.state === "running");
    const current = running[0] ?? open[0] ?? null;
    const totals = this.store.fileTotals(e.id);
    const swapping = this.swapping.has(e.id);
    let suggestion: EmployeeView["suggestion"] = null;
    if (acc && trouble && !swapping) {
      const loose = pickLooseAccount(accounts ?? this.host.accounts(), attached ?? this.store.attachedAccountIds(), now);
      if (loose) suggestion = { reason: trouble, accountId: loose.id, alias: loose.alias };
    }
    return {
      ...e,
      // An account that must sign in again or ran out of quota cannot work either: the employee needs an account.
      status: employeeStatus({ accountId: acc && !trouble ? e.accountId : null, swapping, syncing: this.syncs.has(e.id), working: running.length > 0 }),
      accountAlias: acc?.alias ?? null,
      accountTrouble: trouble,
      progress: this.progress.get(e.id) ?? null,
      fileCount: totals.count,
      totalBytes: totals.bytes,
      currentTask: current ? { code: current.code, title: current.title, state: current.state } : null,
      openTasks: open.length,
      runningTasks: running.length,
      suggestion,
    };
  }

  list(): EmployeeView[] {
    const accounts = this.host.accounts();
    const attached = this.store.attachedAccountIds();
    return this.store.listEmployees().map((e) => this.view(e, accounts, attached));
  }

  /** By id, handle or name (REST `{id|handle}`, MCP `employee`, the command line). */
  resolve(ref: unknown): Employee | null {
    return resolveEmployeeRef(ref, this.store.listEmployees());
  }

  get(id: string): EmployeeView {
    return this.view(this.must(id));
  }

  /** The employee an account works for (AC-EMP-06: named in the question before the account is removed). */
  ownerOf(accountId: string): Employee | null {
    return this.store.employeeOfAccount(accountId);
  }

  isSwapping(employeeId: string): boolean {
    return this.swapping.has(employeeId);
  }

  files(id: string): FileView[] {
    this.must(id);
    return this.store.listFiles(id).map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, group: profileGroup(f.path) ?? "memory", restorable: isRestorable(f.path) }));
  }

  /** The stored bytes of one file (always the copy on this machine; a backup brings it up to date). */
  readFile(id: string, path: string): { path: string; bytes: Buffer; sha256: string; size: number } {
    this.must(id);
    const f = typeof path === "string" ? this.store.getFile(id, path) : null;
    if (!f) throw new CommandError("Không có tệp này trong hồ sơ", "not_found");
    try {
      return { path: f.path, bytes: this.bytesOf(id, f), sha256: f.sha256, size: f.size };
    } catch (e) {
      throw asCommand(e);
    }
  }

  /** AC-PRF-13. */
  skills(id: string): SkillInfo[] {
    this.must(id);
    const files = new Map(this.store.listFiles(id).map((f) => [f.path, f]));
    return listSkills([...files.keys()], (p) => {
      const f = files.get(p);
      if (!f || !p.endsWith(`/${SKILL_FILE}`)) return null;
      try {
        return decodeUtf8(this.bytesOf(id, f));
      } catch {
        return null;
      }
    });
  }

  snapshots(id: string): SnapshotInfo[] {
    this.must(id);
    return this.store.listSnapshots(id, "profile");
  }

  snapshot(id: string, snapshotId: string): Snapshot {
    this.must(id);
    const s = typeof snapshotId === "string" ? this.store.getSnapshot(snapshotId) : null;
    if (!s || s.employeeId !== id) throw new CommandError("Không còn bản sao lưu này", "not_found");
    return s;
  }

  /** AC-SWP-11 — newest first. */
  swaps(id: string): Swap[] {
    this.must(id);
    return this.store.listSwaps(id);
  }

  // ------------------------------------------------------------------ creating, renaming, deleting

  private checked(input: EmployeeUpdate, self: Employee | null): { name?: string; handle?: string; description?: string; avatar?: number; swapMode?: ApplyMode; autoSwap?: boolean } {
    const all = this.store.listEmployees();
    const out: ReturnType<EmployeeService["checked"]> = {};
    if (input.name !== undefined || !self) {
      const n = validateEmployeeName(input.name, all.map((e) => e.name), self?.name);
      if (!n.ok) throw new CommandError(n.reason, "invalid");
      out.name = n.value;
    }
    const handles = all.map((e) => e.handle);
    if (input.handle !== undefined && input.handle !== null && input.handle !== "") {
      const h = validateHandle(input.handle, handles, self?.handle);
      if (!h.ok) throw new CommandError(h.reason, "invalid");
      out.handle = h.value;
    } else if (!self) out.handle = makeHandle(out.name!, handles);
    if (input.description !== undefined || !self) {
      const d = validateDescription(input.description);
      if (!d.ok) throw new CommandError(d.reason, "invalid");
      out.description = d.value;
    }
    if (input.avatar !== undefined) {
      if (typeof input.avatar !== "number" || !Number.isInteger(input.avatar) || input.avatar < 0 || input.avatar > 999) throw new CommandError("Hình đại diện không hợp lệ", "invalid");
      out.avatar = input.avatar;
    }
    if (input.swapMode !== undefined) {
      if (!APPLY_MODES.includes(input.swapMode as ApplyMode)) throw new CommandError("Chế độ đổi tài khoản không hợp lệ", "invalid");
      out.swapMode = input.swapMode as ApplyMode;
    }
    if (input.autoSwap !== undefined) {
      if (typeof input.autoSwap !== "boolean") throw new CommandError("Tuỳ chọn tự thay tài khoản không hợp lệ", "invalid");
      out.autoSwap = input.autoSwap;
    }
    return out;
  }

  /** AC-EMP-01 — an employee with no account and no files yet. */
  create(input: EmployeeInput): EmployeeView {
    const c = this.checked(input, null);
    const e = this.store.insertEmployee({ name: c.name!, handle: c.handle!, description: c.description, avatar: c.avatar, swapMode: c.swapMode, autoSwap: c.autoSwap }, this.now());
    this.changed(e.id);
    return this.view(e);
  }

  /**
   * AC-EMP-02 — an employee made from a loose, ready account: the account's profile is only read (nothing is written
   * to Muse), stored here, and becomes the first snapshot “Nhận từ tài khoản”. When the reading fails nothing is kept.
   */
  async createFromAccount(input: EmployeeInput & { accountId: string }): Promise<EmployeeView> {
    const c = this.checked(input, null);
    const acc = this.looseReady(input.accountId, null);
    if (this.destBusy.has(acc.id)) throw new CommandError(DEST_BUSY, "busy");
    this.destBusy.add(acc.id);
    const e = this.store.insertEmployee({ name: c.name!, handle: c.handle!, description: c.description, avatar: c.avatar, swapMode: c.swapMode, autoSwap: c.autoSwap }, this.now());
    const s = this.signal();
    const release = this.host.useChannel?.(acc.id);
    try {
      const pulled = await pullProfile(this.host.files(acc.id), this.blobs, e.id, [], s.signal);
      const now = this.now();
      this.store.tx(() => {
        this.store.replaceFiles(e.id, pulled.entries);
        this.store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.adopted, accountId: acc.id, accountAlias: acc.alias, files: pulled.entries }, now);
        this.store.updateEmployee(e.id, { accountId: acc.id, syncedAt: now, skipped: pulled.skipped }, now);
      });
    } catch (err) {
      this.store.deleteEmployee(e.id);
      this.blobs.removeEmployee(e.id);
      throw asCommand(err);
    } finally {
      release?.();
      s.done();
      this.destBusy.delete(acc.id);
    }
    this.changed(e.id);
    return this.get(e.id);
  }

  /** AC-EMP-07 — name, handle, description, avatar and the two settings of a change of account. */
  update(id: string, input: EmployeeUpdate): EmployeeView {
    const e = this.must(id);
    const c = this.checked(input, e);
    const u = this.store.updateEmployee(id, c, this.now())!;
    this.changed(id);
    return this.view(u);
  }

  /**
   * AC-EMP-05 — the name must be typed exactly; refused while a task of the employee is running. The files and
   * snapshots on this machine go, nothing on Muse is touched, its account becomes loose, and tasks that had not
   * started are cancelled; the history of finished tasks stays with the name it was done under.
   */
  remove(id: string, confirmName: unknown): void {
    const e = this.must(id);
    if (typeof confirmName !== "string" || confirmName !== e.name) throw new CommandError("Gõ đúng tên nhân viên để xoá", "confirm");
    const busy = busyReason({ swapping: this.swapping.has(id), syncing: this.syncs.has(id), working: this.working(id) });
    if (busy) throw new CommandError(busy, "busy");
    const now = this.now();
    const cancelled: number[] = [];
    this.store.tx(() => {
      for (const t of this.store.openTasks(id)) {
        const turn = this.store.lastTurn(t.seq);
        if (turn && turn.state !== "done") this.store.updateTurn(t.seq, turn.no, { state: "cancelled", endedAt: now });
        this.store.updateTask(t.seq, { state: "cancelled", endedAt: now, note: null, error: "Nhân viên đã bị xoá" }, now);
        this.store.addEvent(t.seq, "cancelled", { reason: "Nhân viên đã bị xoá" }, now);
        cancelled.push(t.seq);
      }
      this.store.deleteEmployee(id);
    });
    try {
      this.blobs.removeEmployee(id);
    } catch (err) {
      this.host.log("warn", "employee", "blob removal failed", { id, error: String((err as Error)?.message ?? err).slice(0, 200) });
    }
    for (const m of [this.progress, this.afterTurn, this.lastAttempt, this.chains]) m.delete(id);
    for (const [k, v] of this.destCache) if (v.employeeId === id) this.destCache.delete(k);
    this.host.emit("employee.deleted", { id });
    for (const fn of this.removedListeners) fn(id, cancelled);
  }

  /**
   * Force-removes a stuck or broken-account employee: cancels every open/running task first,
   * clears any stuck sync/swap locks, and removes the employee cleanly so dead accounts never jam the canvas.
   */
  forceRemove(id: string): void {
    this.must(id);
    this.syncs.delete(id);
    this.swapping.delete(id);
    const now = this.now();
    const cancelled: number[] = [];
    this.store.tx(() => {
      for (const t of this.store.openTasks(id)) {
        const turn = this.store.lastTurn(t.seq);
        if (turn && turn.state !== "done") this.store.updateTurn(t.seq, turn.no, { state: "cancelled", endedAt: now });
        this.store.updateTask(t.seq, { state: "cancelled", endedAt: now, note: null, error: "Đã cưỡng chế xoá nhân viên lỗi" }, now);
        this.store.addEvent(t.seq, "cancelled", { reason: "Đã cưỡng chế xoá nhân viên lỗi" }, now);
        cancelled.push(t.seq);
      }
      this.store.deleteEmployee(id);
    });
    try {
      this.blobs.removeEmployee(id);
    } catch (err) {
      this.host.log("warn", "employee", "force blob removal failed", { id, error: String((err as Error)?.message ?? err).slice(0, 200) });
    }
    for (const m of [this.progress, this.afterTurn, this.lastAttempt, this.chains]) m.delete(id);
    for (const [k, v] of this.destCache) if (v.employeeId === id) this.destCache.delete(k);
    this.host.emit("employee.deleted", { id });
    for (const fn of this.removedListeners) fn(id, cancelled);
  }

  /**
   * Force-detaches a broken account from an employee (cancelling any stuck running tasks and skipping remote backup)
   * so the employee can immediately be re-bound to a healthy account or removed.
   */
  forceDetach(id: string): EmployeeView {
    const e = this.must(id);
    this.syncs.delete(id);
    this.swapping.delete(id);
    const now = this.now();
    this.store.tx(() => {
      for (const t of this.store.openTasks(id)) {
        const turn = this.store.lastTurn(t.seq);
        if (turn && turn.state !== "done") this.store.updateTurn(t.seq, turn.no, { state: "cancelled", endedAt: now });
        this.store.updateTask(t.seq, { state: "cancelled", endedAt: now, note: null, error: "Đã cưỡng chế ngắt tài khoản hỏng" }, now);
        this.store.addEvent(t.seq, "cancelled", { reason: "Đã cưỡng chế ngắt tài khoản hỏng" }, now);
      }
    });
    const alias = e.accountId ? (this.host.account(e.accountId)?.alias ?? null) : null;
    this.store.updateEmployee(id, { accountId: null, syncError: null, syncErrorAt: null }, now);
    this.afterTurn.delete(id);
    this.changed(id);
    for (const fn of this.lostListeners) fn(id, alias);
    return this.get(id);
  }

  /**
   * AC-EMP-04 — the account becomes loose and its files on Muse stay as they are. The copy here is brought up to date
   * one last time when the account can still be read; when it cannot, the copy already here is what the employee keeps.
   */
  async detach(id: string): Promise<EmployeeView> {
    const e = this.must(id);
    if (!e.accountId) throw new CommandError(NO_ACCOUNT, "no_account");
    const busy = busyReason({ swapping: this.swapping.has(id), syncing: false, working: this.working(id) });
    if (busy) throw new CommandError(busy, "busy");
    try {
      await this.runSync(e, SNAPSHOT_REASON.detached, { snapshot: "always" });
    } catch (err) {
      if (asCommand(err).code === "cancelled") throw asCommand(err);
      this.host.log("info", "employee", "last backup before detach failed", { id, error: asCommand(err).message });
    }
    if (this.swapping.has(id)) throw new CommandError("Nhân viên đang đổi tài khoản", "busy");
    const alias = this.host.account(e.accountId)?.alias ?? null;
    this.store.updateEmployee(id, { accountId: null, syncError: null, syncErrorAt: null }, this.now());
    this.afterTurn.delete(id);
    this.changed(id);
    for (const fn of this.lostListeners) fn(id, alias);
    return this.get(id);
  }

  /** AC-EMP-06 — the account was removed from the app: its employee keeps every file here and needs an account. */
  accountRemoved(accountId: string, alias: string | null = null): void {
    this.destCache.delete(accountId);
    const e = this.store.detachAccount(accountId, this.now());
    if (!e) return;
    this.store.updateEmployee(e.id, { syncError: null, syncErrorAt: null }, this.now());
    this.afterTurn.delete(e.id);
    this.changed(e.id);
    for (const fn of this.lostListeners) fn(e.id, alias);
  }

  // ------------------------------------------------------------------ backup (AC-PRF-01, 03, 04, 06, 07)

  /** “Sao lưu ngay” (AC-PRF-06b). */
  sync(id: string): Promise<SyncResult> {
    return this.runSync(this.must(id), SNAPSHOT_REASON.sync);
  }

  /** AC-PRF-06a — a turn of one of the employee's tasks has ended: its backup starts shortly. */
  turnEnded(employeeId: string): void {
    this.afterTurn.set(employeeId, this.now() + this.afterTurnMs);
  }

  private runSync(e: Employee, reason: string, o: { wake?: boolean; snapshot?: "auto" | "always" | "never"; inSwap?: boolean } = {}): Promise<SyncResult> {
    if (!e.accountId) return Promise.reject(new CommandError(NO_ACCOUNT, "no_account"));
    if (this.swapping.has(e.id) && !o.inSwap) return Promise.reject(new CommandError("Nhân viên đang đổi tài khoản", "busy"));
    const running = this.syncs.get(e.id);
    if (running) return running;
    const run = () => this.doSync(e.id, reason, o);
    const p = (o.inSwap ? run() : this.serial(e.id, run)).finally(() => {
      this.syncs.delete(e.id);
      this.setProgress(e.id, null);
      this.changed(e.id);
    });
    this.syncs.set(e.id, p);
    this.changed(e.id);
    return p;
  }

  private async doSync(id: string, reason: string, o: { wake?: boolean; snapshot?: "auto" | "always" | "never" }): Promise<SyncResult> {
    const e = this.must(id);
    if (!e.accountId) throw new CommandError(NO_ACCOUNT, "no_account");
    const acc = this.host.account(e.accountId);
    this.lastAttempt.set(id, this.now());
    const s = this.signal();
    const release = this.host.useChannel?.(e.accountId);
    try {
      const before = this.store.listFiles(id);
      const pulled = await pullProfile(this.host.files(e.accountId, { wake: o.wake !== false }), this.blobs, id, before, s.signal, (done, total) => this.setProgress(id, { kind: "sync", done, total }));
      const changed = !sameFiles(before, pulled.entries);
      const now = this.now();
      let snapshotId: string | null = null;
      this.store.tx(() => {
        // The copy lands whole or not at all (AC-PRF-07); a backup that found nothing new makes no snapshot (AC-PRF-03).
        this.store.replaceFiles(id, pulled.entries);
        const want = o.snapshot ?? "auto";
        if (want === "always" || (want === "auto" && (changed || this.store.latestSnapshot(id) === null))) {
          snapshotId = this.store.insertSnapshot({ employeeId: id, reason, accountId: e.accountId, accountAlias: acc?.alias ?? null, files: pulled.entries }, now).id;
        }
        this.store.updateEmployee(id, { syncedAt: now, syncError: null, syncErrorAt: null, skipped: pulled.skipped }, now);
      });
      this.prune(id);
      const d = diffFiles(before, pulled.entries);
      const result: SyncResult = { changed, changedFiles: d.added.length + d.changed.length + d.removed.length, read: pulled.read, files: pulled.entries.length, snapshotId };
      for (const fn of this.syncListeners) fn(id, result);
      return result;
    } catch (err) {
      const d = describe(err);
      // A periodic backup that found the channel closed did not fail: it simply did not run (AC-PRF-06e).
      const skipped = o.wake === false && err instanceof MuseFilesError && err.code === "channel";
      if (!skipped && d.code !== "cancelled" && this.store.getEmployee(id)) this.store.updateEmployee(id, { syncError: d.message, syncErrorAt: this.now() }, this.now());
      // The caller gets the app's one sentence; why the channel or Muse failed is only here. Without this line a backup
      // that kept failing left nothing to look at (Thử B, 06/12). File names and error texts only, never contents.
      if (!skipped && d.code !== "cancelled") {
        const m = err instanceof MuseFilesError ? err : null;
        this.host.log("warn", "employee", "backup failed", { id, code: d.code, path: d.path, reason: m?.reason ?? null, status: m?.status ?? null, detail: m?.detail ? m.detail.slice(0, 200) : null, error: d.code === "internal" ? String((err as Error)?.stack ?? err).slice(0, 600) : d.message });
      }
      throw asCommand(err);
    } finally {
      release?.();
      s.done();
    }
  }

  // ------------------------------------------------------------------ editing and restoring (AC-PRF-11, 12)

  /**
   * AC-PRF-11 — saves one loadable file. With an account the bytes go to Muse first and count only once they read
   * back identical; then the copy here and a snapshot “Sửa tệp” follow. Without an account the copy here is the
   * original and is edited directly. Settings files and anything outside the profile are refused.
   */
  async writeFile(id: string, path: unknown, bytes: Uint8Array): Promise<FileView> {
    const e = this.must(id);
    const c = checkProfileOp("write", path);
    if (!c.ok) throw new CommandError(c.reason, "invalid");
    if (!(bytes instanceof Uint8Array)) throw new CommandError("Nội dung tệp không hợp lệ", "invalid");
    if (bytes.length > PROFILE_FILE_MAX) throw new CommandError("Tệp lớn hơn giới hạn của hồ sơ", "limit");
    if (this.swapping.has(id)) throw new CommandError("Nhân viên đang đổi tài khoản", "busy");
    const had = this.store.getFile(id, c.path);
    const totals = this.store.fileTotals(id);
    if (!had && totals.count + 1 > PROFILE_FILES_MAX) throw new CommandError("Hồ sơ đã đủ số tệp tối đa", "limit");
    if (totals.bytes - (had?.size ?? 0) + bytes.length > PROFILE_TOTAL_MAX) throw new CommandError("Hồ sơ vượt dung lượng tối đa", "limit");
    return this.serial(id, async () => {
      const now0 = this.must(id);
      if (this.swapping.has(id)) throw new CommandError("Nhân viên đang đổi tài khoản", "busy");
      if (now0.accountId) {
        const s = this.signal();
        const release = this.host.useChannel?.(now0.accountId);
        try {
          const files = this.host.files(now0.accountId);
          const made: string[] = [];
          for (const d of parentDirs(c.path)) if (await files.mkdir(d, s.signal)) made.push(d);
          await files.write(c.path, bytes, s.signal);
          if (made.length) await files.sweep(made.reverse(), s.signal);
        } catch (err) {
          throw asCommand(err);
        } finally {
          release?.();
          s.done();
        }
      }
      const put = this.blobs.put(id, bytes);
      const now = this.now();
      this.store.tx(() => {
        // No listing time is known for what was just written: the next backup reads this file once more.
        this.store.putFile(id, { path: c.path, sha256: put.sha256, size: put.size, mtime: null });
        const acc = now0.accountId ? this.host.account(now0.accountId) : null;
        this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.edit, accountId: now0.accountId, accountAlias: acc?.alias ?? null, files: this.store.listFiles(id) }, now);
        this.store.updateEmployee(id, { syncedAt: now }, now);
      });
      this.prune(id);
      this.changed(id);
      return { path: c.path, size: put.size, sha256: put.sha256, group: profileGroup(c.path)!, restorable: true };
    });
  }

  /**
   * AC-PRF-12 — brings a snapshot back. With an account: back up what is there now, make the loadable files on Muse
   * equal the snapshot (write what differs, delete extra memory and skill files), read everything back. Without an
   * account the copy here simply becomes the snapshot.
   */
  async restore(id: string, snapshotId: string): Promise<EmployeeView> {
    const e = this.must(id);
    const snap = this.snapshot(id, snapshotId);
    if (snap.kind !== "profile") throw new CommandError("Không còn bản sao lưu này", "not_found");
    const busy = busyReason({ swapping: this.swapping.has(id), syncing: false, working: this.working(id) });
    if (busy) throw new CommandError(busy, "busy");
    if (e.accountId && hasNothingToLoad(snap.files)) throw new CommandError("Bản sao lưu này không có tệp nào để nạp lên tài khoản", "invalid");
    return this.serial(id, async () => {
      const cur = this.must(id);
      const again = busyReason({ swapping: this.swapping.has(id), syncing: false, working: this.working(id) });
      if (again) throw new CommandError(again, "busy");
      const now = this.now();
      if (!cur.accountId) {
        const files = snap.files.map((f) => ({ ...f, mtime: null }));
        for (const f of files) if (!this.blobs.has(id, f.sha256)) throw new CommandError("Thiếu dữ liệu tệp trong bản sao ở máy", "invalid");
        this.store.tx(() => {
          this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.beforeRestore, files: this.store.listFiles(id) }, now);
          this.store.replaceFiles(id, files);
          this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.restored, files }, now + 1);
          this.store.updateEmployee(id, { syncedAt: now }, now);
        });
      } else {
        const acc = this.host.account(cur.accountId);
        const s = this.signal();
        const release = this.host.useChannel?.(cur.accountId);
        try {
          const files = this.host.files(cur.accountId);
          // What is on the account now, kept as its own snapshot before anything is changed.
          const current = await pullProfile(files, this.blobs, id, this.store.listFiles(id), s.signal, (done, total) => this.setProgress(id, { kind: "sync", done, total }));
          this.store.tx(() => {
            this.store.replaceFiles(id, current.entries);
            this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.beforeRestore, accountId: cur.accountId, accountAlias: acc?.alias ?? null, files: current.entries }, this.now());
            this.store.updateEmployee(id, { syncedAt: this.now(), syncError: null, syncErrorAt: null, skipped: current.skipped }, this.now());
          });
          const protect = current.skipped.map((x) => x.path);
          const input: ApplyInput = { source: snap.files, dest: current.entries, destDirs: current.dirs, protect, mode: "clean" };
          const plan = planApply(input);
          if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
          if (current.keeps.length) await files.sweep(current.keeps, s.signal);
          await files.apply(applySteps(plan), (f) => this.bytesOf(id, f), s.signal, (done, total) => this.setProgress(id, { kind: "sync", done, total }));
          const verified = await verifyLoaded(files, this.blobs, id, expectedAfterApply(input), "clean", new Set(protect), s.signal);
          const at = this.now();
          this.store.tx(() => {
            this.store.replaceFiles(id, verified.entries);
            this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.restored, accountId: cur.accountId, accountAlias: acc?.alias ?? null, files: verified.entries }, at);
            this.store.updateEmployee(id, { syncedAt: at, skipped: verified.skipped }, at);
          });
        } catch (err) {
          throw asCommand(err);
        } finally {
          release?.();
          s.done();
          this.setProgress(id, null);
        }
      }
      this.prune(id);
      this.changed(id);
      return this.get(id);
    });
  }

  // ------------------------------------------------------------------ the ZIP package (AC-PRF-09, 10)

  /**
   * AC-PRF-09 — `<handle>-<yyyymmdd-hhmm>.zip` with `employee.json` and `files/<path>`. The current copy is brought
   * up to date first when the account can be read (AC-PRF-06d); a snapshot is exported exactly as it was taken.
   */
  async exportZip(id: string, opts: { snapshotId?: string | null } = {}): Promise<ExportResult> {
    let e = this.must(id);
    let files: FileRef[];
    let ageMs: number | null = null;
    if (opts.snapshotId) files = this.snapshot(id, opts.snapshotId).files;
    else {
      if (e.accountId && !this.swapping.has(id)) {
        try {
          await this.runSync(e, SNAPSHOT_REASON.beforeExport);
        } catch (err) {
          if (asCommand(err).code === "cancelled") throw asCommand(err);
          e = this.must(id);
          ageMs = e.syncedAt === null ? null : Math.max(0, this.now() - e.syncedAt);
        }
      }
      files = this.store.listFiles(id);
    }
    e = this.must(id);
    const at = this.now();
    const manifest = buildManifest({ name: e.name, handle: e.handle, description: e.description }, files, at);
    try {
      const entries = [{ name: ARCHIVE_MANIFEST, data: Buffer.from(manifestJson(manifest), "utf8") as Uint8Array }];
      for (const f of manifest.files) entries.push({ name: archiveEntryName(f.path), data: this.bytesOf(id, f) });
      return { fileName: archiveFileName(e.handle, at), bytes: makeZip(entries, new Date(at)), files: manifest.files.length, ageMs };
    } catch (err) {
      throw asCommand(err);
    }
  }

  /**
   * AC-PRF-10 — a valid package becomes a new employee without an account, holding exactly the package's files. A
   * package that fails any check (the ZIP itself, `employee.json`, a path, a size, a hash) creates nothing.
   */
  importZip(zip: Uint8Array, opts: { name?: unknown } = {}): EmployeeView {
    let entries;
    try {
      entries = readZip(zip, { maxEntries: PROFILE_FILES_MAX * 2 + 64, maxFileBytes: Math.max(PROFILE_FILE_MAX, ARCHIVE_MANIFEST_MAX), maxTotalBytes: PROFILE_TOTAL_MAX + ARCHIVE_MANIFEST_MAX });
    } catch (err) {
      throw asCommand(err);
    }
    const m = entries.find((x) => x.name === ARCHIVE_MANIFEST && !x.dir);
    const text = m ? (m.data.length > ARCHIVE_MANIFEST_MAX ? "" : (decodeUtf8(m.data) ?? "")) : null;
    const check = checkArchive(entries.map((x) => ({ name: x.name, size: x.data.length })), text);
    if (!check.ok) throw new CommandError(check.reason, "invalid");
    const data = new Map(entries.map((x) => [x.name, x.data]));
    for (const f of check.files) {
      if (sha256Hex(data.get(f.entry)!) !== f.sha256) throw new CommandError(`Tệp trong gói không khớp mã băm: ${f.path}`, "invalid");
    }
    const all = this.store.listEmployees();
    let name: string;
    if (opts.name !== undefined && opts.name !== null && opts.name !== "") {
      const n = validateEmployeeName(opts.name, all.map((x) => x.name));
      if (!n.ok) throw new CommandError(n.reason, "invalid");
      name = n.value;
    } else {
      // The package's own name, numbered when an employee here already carries it.
      name = check.manifest.name;
      for (let i = 2; !validateEmployeeName(name, all.map((x) => x.name)).ok; i++) {
        const suffix = ` (${i})`;
        name = `${[...check.manifest.name].slice(0, 60 - suffix.length).join("")}${suffix}`;
        if (i > all.length + 2) throw new CommandError("Tên đã có", "invalid");
      }
    }
    const now = this.now();
    const e = this.store.insertEmployee({ name, handle: makeHandle(name, all.map((x) => x.handle)), description: check.manifest.description }, now);
    try {
      const files: LocalEntry[] = check.files.map((f) => {
        const put = this.blobs.put(e.id, data.get(f.entry)!);
        return { path: f.path, sha256: put.sha256, size: put.size, mtime: null };
      });
      this.store.tx(() => {
        this.store.replaceFiles(e.id, files);
        this.store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.imported, files }, now);
        this.store.updateEmployee(e.id, { syncedAt: now }, now);
      });
    } catch (err) {
      this.store.deleteEmployee(e.id);
      this.blobs.removeEmployee(e.id);
      throw asCommand(err);
    }
    this.changed(e.id);
    return this.get(e.id);
  }

  // ------------------------------------------------------------------ change of account (spec §2.3)

  /** AC-EMP-03, AC-SWP-06 — an account an employee may move to: it exists, belongs to nobody else and is ready. */
  private looseReady(accountId: unknown, forEmployee: Employee | null): Account {
    const acc = typeof accountId === "string" ? this.host.account(accountId) : null;
    if (!acc) throw new CommandError("Không còn tài khoản này", "not_found");
    if (forEmployee && forEmployee.accountId === acc.id) throw new CommandError("Nhân viên đang ở tài khoản này rồi", "invalid");
    const owner = this.store.employeeOfAccount(acc.id);
    if (owner && owner.id !== forEmployee?.id) throw new CommandError(`Tài khoản này đang thuộc nhân viên “${owner.name}”`, "conflict");
    if (acc.state !== "ready") throw new CommandError("Tài khoản đích chưa sẵn sàng", "account");
    return acc;
  }

  private cachedDest(accountId: string, employeeId: string): LocalEntry[] {
    const c = this.destCache.get(accountId);
    if (!c || c.employeeId !== employeeId || this.now() - c.at > this.destCacheMs) return [];
    return c.entries;
  }

  /** S6 — what moving to this account would do, from a look at the account (read only; nothing is saved as a backup). */
  async previewSwap(id: string, toAccountId: string, mode?: ApplyMode): Promise<SwapPreview> {
    const e = this.must(id);
    const m = mode ?? e.swapMode;
    if (!APPLY_MODES.includes(m)) throw new CommandError("Chế độ đổi tài khoản không hợp lệ", "invalid");
    const to = this.looseReady(toAccountId, e);
    if (this.destBusy.has(to.id)) throw new CommandError(DEST_BUSY, "busy");
    this.destBusy.add(to.id);
    const s = this.signal();
    const release = this.host.useChannel?.(to.id);
    try {
      const pulled = await pullProfile(this.host.files(to.id), this.blobs, id, this.cachedDest(to.id, id), s.signal);
      this.destCache.set(to.id, { employeeId: id, at: this.now(), entries: pulled.entries });
      const plan = planApply({ source: this.store.listFiles(id), dest: pulled.entries, destDirs: pulled.dirs, protect: pulled.skipped.map((x) => x.path), mode: m });
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
      const c = applyCounts(plan);
      return { toAccountId: to.id, toAlias: to.alias, mode: m, written: c.written, deleted: c.deleted, matched: c.matched, kept: c.kept, deletePaths: plan.deletes, skipped: pulled.skipped };
    } catch (err) {
      throw asCommand(err);
    } finally {
      release?.();
      s.done();
      this.destBusy.delete(to.id);
    }
  }

  /**
   * Moves the employee to another account (also how an employee without an account gets one). Refusals that happen
   * before anything starts throw (AC-SWP-06); once a change has started the returned record says how it ended —
   * `done`, or `failed` with the step and file, after which “Thử lại” and “Hoàn tác” apply (AC-SWP-04).
   */
  async swap(id: string, toAccountId: string, opts: { mode?: ApplyMode; reason?: SwapReason } = {}): Promise<Swap> {
    const e = this.must(id);
    const mode = opts.mode ?? e.swapMode;
    if (!APPLY_MODES.includes(mode)) throw new CommandError("Chế độ đổi tài khoản không hợp lệ", "invalid");
    const to = this.looseReady(toAccountId, e);
    const busy = busyReason({ swapping: this.swapping.has(id), syncing: this.syncs.has(id), working: this.working(id) });
    if (busy) throw new CommandError(busy, "busy");
    if (this.destBusy.has(to.id)) throw new CommandError(DEST_BUSY, "busy");
    if (!e.accountId && mode === "clean" && hasNothingToLoad(this.store.listFiles(id))) throw new CommandError(NOTHING_TO_LOAD, "invalid");
    const held = this.host.hold(to.id);
    if (!held) throw new CommandError(DEST_BUSY, "busy");
    const from = e.accountId ? this.host.account(e.accountId) : null;
    const swap = this.store.insertSwap({ employeeId: id, fromAccountId: e.accountId, fromAlias: from?.alias ?? null, toAccountId: to.id, toAlias: to.alias, mode, reason: opts.reason ?? (e.accountId ? "manual" : "attach") }, this.now());
    return this.runSwap(swap, held, false);
  }

  /** AC-SWP-04 “Thử lại” — runs the plan, the writes and the read-back again against what the account holds now. */
  async retrySwap(swapId: string): Promise<Swap> {
    const swap = this.failedSwap(swapId);
    const e = this.must(swap.employeeId);
    if (e.accountId !== swap.fromAccountId) throw new CommandError("Nhân viên đã ở tài khoản khác — hãy bắt đầu một lần đổi mới", "conflict");
    const to = this.looseReady(swap.toAccountId, e);
    const busy = busyReason({ swapping: this.swapping.has(e.id), syncing: this.syncs.has(e.id), working: this.working(e.id) });
    if (busy) throw new CommandError(busy, "busy");
    if (this.destBusy.has(to.id)) throw new CommandError(DEST_BUSY, "busy");
    const held = this.host.hold(to.id);
    if (!held) throw new CommandError(DEST_BUSY, "busy");
    const again = this.store.updateSwap(swap.id, { state: "running", error: null, errorPath: null, endedAt: null })!;
    return this.runSwap(again, held, true);
  }

  private failedSwap(swapId: string): Swap {
    const swap = typeof swapId === "string" ? this.store.getSwap(swapId) : null;
    if (!swap) throw new CommandError("Không còn lần đổi tài khoản này", "not_found");
    if (swap.state !== "failed") throw new CommandError("Chỉ lần đổi tài khoản bị lỗi mới thử lại hoặc hoàn tác được", "invalid");
    return swap;
  }

  private async runSwap(started: Swap, held: { release(): void; signal: AbortSignal }, retry: boolean): Promise<Swap> {
    let swap = started;
    const id = swap.employeeId;
    const to = swap.toAccountId;
    this.swapping.add(id);
    this.destBusy.add(to);
    const s = this.signal();
    const onGone = () => s.abort();
    held.signal.addEventListener("abort", onGone);
    if (held.signal.aborted) s.abort();
    const release = this.host.useChannel?.(to);
    let step = swap.step;
    const at = (n: number) => {
      step = n;
      swap = this.store.updateSwap(swap.id, { step: n })!;
      this.setProgress(id, { kind: "swap", step: n, done: 0, total: 0 });
      this.emitSwap(swap);
    };
    const tick = (n: number) => (done: number, total: number) => this.setProgress(id, { kind: "swap", step: n, done, total });
    // What this run did to the destination, counted as it happens: the history must say it even when the run fails.
    const done: ApplyResult = { written: 0, deleted: 0, leftKeeps: [] };
    let planned: { matched: number; kept: number } | null = null;
    this.changed(id);
    try {
      // Whatever was queued for this employee (a backup, an edit) finishes first; nothing new starts meanwhile.
      await this.chains.get(id);
      let e = this.must(id);

      // ① the employee's own files, read one last time when the old account still answers.
      let source = retry && swap.sourceSnapshotId ? this.store.getSnapshot(swap.sourceSnapshotId) : null;
      if (!source) {
        at(1);
        let age: number | null = null;
        if (e.accountId) {
          try {
            await this.runSync(e, SNAPSHOT_REASON.beforeSwap, { inSwap: true, snapshot: "never" });
          } catch (err) {
            if (asCommand(err).code === "cancelled") throw err;
            e = this.must(id);
            if (e.syncedAt === null) throw new StepError("Chưa có bản sao lưu nào của nhân viên và tài khoản cũ không đọc được");
            age = Math.max(0, this.now() - e.syncedAt);
          }
          this.setProgress(id, { kind: "swap", step: 1, done: 0, total: 0 });
        }
        const old = e.accountId ? this.host.account(e.accountId) : null;
        source = this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.beforeSwap, accountId: e.accountId, accountAlias: old?.alias ?? swap.fromAlias, files: this.store.listFiles(id), swapId: swap.id }, this.now());
        swap = this.store.updateSwap(swap.id, { sourceSnapshotId: source.id, sourceAgeMs: age })!;
      }

      // ② the destination's own files, saved here before a single byte is written to it (AC-SWP-03).
      const files = this.host.files(to);
      let backup = swap.destSnapshotId ? this.store.getSnapshot(swap.destSnapshotId) : null;
      let current: PullResult;
      if (!backup) {
        at(2);
        current = await pullProfile(files, this.blobs, id, this.cachedDest(to, id), s.signal, tick(2));
        backup = this.store.insertSnapshot(
          { employeeId: id, kind: "account_backup", reason: SNAPSHOT_REASON.destBackup, accountId: to, accountAlias: swap.toAlias, files: current.entries, dirs: current.dirs, skipped: current.skipped, swapId: swap.id },
          this.now(),
        );
        swap = this.store.updateSwap(swap.id, { destSnapshotId: backup.id })!;
      } else {
        // A retry plans against what the account holds now; the backup of step ② stays what “Hoàn tác” returns to.
        at(3);
        current = await pullProfile(files, this.blobs, id, [], s.signal, tick(3));
      }
      this.destCache.delete(to);

      // ③ the plan.
      at(3);
      const protect = [...new Set([...backup.skipped, ...current.skipped].map((x) => x.path))];
      const input: ApplyInput = { source: source.files, dest: current.entries, destDirs: current.dirs, protect, mode: swap.mode };
      if (swap.mode === "clean" && hasNothingToLoad(source.files)) throw new StepError(NOTHING_TO_LOAD);
      const plan = planApply(input);
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);

      // ④ write and delete.
      at(4);
      const c = applyCounts(plan);
      planned = { matched: c.matched, kept: c.kept };
      if (current.keeps.length) await files.sweep(current.keeps, s.signal);
      await files.apply(applySteps(plan), (f) => this.bytesOf(id, f), s.signal, tick(4), done);

      // ⑤ read everything back.
      at(5);
      const verified = await verifyLoaded(files, this.blobs, id, expectedAfterApply(input), swap.mode, new Set(protect), s.signal, tick(5));

      // ⑥ the employee moves; the old account is loose from here on.
      at(6);
      const now = this.now();
      // ⑦ the history — in the same write as the move. An app that stops right here has both or neither: never an
      // employee that has moved next to a change of account that a restart would call failed.
      swap = this.store.tx(() => {
        this.store.updateEmployee(id, { accountId: to, syncedAt: now, syncError: null, syncErrorAt: null, skipped: verified.skipped }, now);
        this.store.replaceFiles(id, verified.entries);
        this.store.insertSnapshot({ employeeId: id, reason: SNAPSHOT_REASON.afterSwap, accountId: to, accountAlias: swap.toAlias, files: verified.entries, swapId: swap.id }, now);
        return this.store.updateSwap(swap.id, { state: "done", step: 7, written: done.written, deleted: done.deleted, matched: c.matched, kept: c.kept, error: null, errorPath: null, endedAt: now })!;
      });
      this.lastAttempt.set(id, now);
    } catch (err) {
      const d = describe(err);
      if (d.code === "internal") this.host.log("error", "employee", "swap failed unexpectedly", { id, step, error: String((err as Error)?.stack ?? err).slice(0, 600) });
      // A run that got as far as writing says how much it wrote; one that stopped earlier leaves the counts of the run before it.
      const reached = planned ? { written: done.written, deleted: done.deleted, matched: planned.matched, kept: planned.kept } : {};
      swap = this.store.updateSwap(swap.id, { state: "failed", step, ...reached, error: held.signal.aborted ? "Tài khoản đích đã bị gỡ khỏi app giữa chừng" : d.message, errorPath: d.path, endedAt: this.now() })!;
    } finally {
      held.signal.removeEventListener("abort", onGone);
      release?.();
      held.release();
      s.done();
      this.swapping.delete(id);
      this.destBusy.delete(to);
      this.setProgress(id, null);
      this.prune(id);
      this.emitSwap(swap);
      this.changed(id);
    }
    return swap;
  }

  /**
   * AC-SWP-04 “Hoàn tác” — puts the destination account back to the backup taken in step ②: files the load
   * overwrote get their old bytes, files it added to the memory and skills folders are deleted, everything is read
   * back. Files that appeared on the account by other means are left alone, and a home file the account did not
   * have before stays (home files are never deleted).
   */
  async undoSwap(swapId: string): Promise<Swap> {
    let swap = this.failedSwap(swapId);
    const backup = swap.destSnapshotId ? this.store.getSnapshot(swap.destSnapshotId) : null;
    if (!backup) throw new CommandError("Lần đổi này chưa ghi gì lên tài khoản đích nên không có gì để hoàn tác", "invalid");
    const id = swap.employeeId;
    this.must(id);
    const acc = this.host.account(swap.toAccountId);
    if (!acc) throw new CommandError("Không còn tài khoản này", "not_found");
    const owner = this.store.employeeOfAccount(acc.id);
    if (owner) throw new CommandError(`Tài khoản này đang thuộc nhân viên “${owner.name}”`, "conflict");
    if (acc.state !== "ready") throw new CommandError("Tài khoản đích chưa sẵn sàng", "account");
    if (this.swapping.has(id)) throw new CommandError("Nhân viên đang đổi tài khoản", "busy");
    if (this.destBusy.has(acc.id)) throw new CommandError(DEST_BUSY, "busy");
    const held = this.host.hold(acc.id);
    if (!held) throw new CommandError(DEST_BUSY, "busy");
    this.swapping.add(id);
    this.destBusy.add(acc.id);
    const s = this.signal();
    const onGone = () => s.abort();
    held.signal.addEventListener("abort", onGone);
    const release = this.host.useChannel?.(acc.id);
    try {
      const files = this.host.files(acc.id);
      const current = await pullProfile(files, this.blobs, id, [], s.signal);
      const source = swap.sourceSnapshotId ? this.store.getSnapshot(swap.sourceSnapshotId) : null;
      // Only what the load changed, and only where its work is still what the account holds, is ours to put back. A
      // file it found identical or left alone belongs to the account, and so does one that was edited, replaced or
      // written anew after the load stopped: those stay as they are, and the user is told which.
      const { restore: ours, changed } = undoScope(source?.files ?? [], backup.files, current.entries, swap.mode, swap.errorPath);
      const foreign = current.entries.filter((f) => !ours.has(f.path)).map((f) => f.path);
      const protect = [...new Set([...backup.skipped, ...current.skipped].map((x) => x.path).concat(foreign, changed))];
      const input: ApplyInput = { source: backup.files.filter((f) => ours.has(f.path)), dest: current.entries.filter((f) => ours.has(f.path)), destDirs: current.dirs, protect, mode: "clean" };
      const plan = planApply(input);
      if (!plan.ok) throw new StepError(plan.reason, plan.path ?? null);
      if (current.keeps.length) await files.sweep(current.keeps, s.signal);
      await files.apply(applySteps(plan), (f) => this.bytesOf(id, f), s.signal);
      await verifyLoaded(files, this.blobs, id, expectedAfterApply(input), "clean", new Set(protect), s.signal);
      swap = this.store.updateSwap(swap.id, { state: "undone", undoneAt: this.now() })!;
      if (changed.length) {
        this.host.log("info", "employee", "undo left files that were changed after the load", { id, swap: swap.id, paths: changed.slice(0, 20), count: changed.length });
        const name = this.store.getEmployee(id)?.name ?? "";
        const n = changed.length;
        const path = changed[0];
        this.host.notify?.({ kind: "info", title: "Đã hoàn tác, trừ tệp bị sửa sau đó", body: `${name}: giữ nguyên ${n} tệp đã thay đổi sau lần đổi tài khoản, đầu tiên là ${path}`, route: `/employees/${id}` });
      }
    } catch (err) {
      throw asCommand(err);
    } finally {
      held.signal.removeEventListener("abort", onGone);
      release?.();
      held.release();
      s.done();
      this.swapping.delete(id);
      this.destBusy.delete(acc.id);
      this.prune(id);
      this.emitSwap(swap);
      this.changed(id);
    }
    return swap;
  }

  // ------------------------------------------------------------------ clockwork

  /** After a restart no change of account is running any more: the ones left open are failed where they stopped. */
  recover(): void {
    for (const sw of this.store.runningSwaps()) this.emitSwap(this.store.updateSwap(sw.id, { state: "failed", error: INTERRUPTED, endedAt: this.now() })!);
  }

  /**
   * Called every few seconds. Starts the backups that are due (AC-PRF-06a, e) and, for employees that asked for it,
   * the automatic change of account (AC-SWP-10). Never waits for what it starts.
   */
  tick(): void {
    if (this.stopped) return;
    const now = this.now();
    const accounts = this.host.accounts();
    const byId = new Map(accounts.map((a) => [a.id, a]));
    for (const e of this.store.listEmployees()) {
      if (!e.accountId || this.swapping.has(e.id)) continue;
      const acc = byId.get(e.accountId);
      if (!acc) continue;
      const trouble = swapTrigger(acc, now);

      // AC-SWP-10 — off unless the employee was told to; never while one of its turns runs or a change waits for the user.
      if (trouble && e.autoSwap && !this.working(e.id) && !this.syncs.has(e.id)) {
        const last = this.store.listSwaps(e.id, 1)[0];
        const stuck = last?.state === "failed" && last.fromAccountId === e.accountId;
        if (!stuck) {
          const loose = pickLooseAccount(accounts, this.store.attachedAccountIds(), now);
          const key = `${e.id}|${e.accountId}|${trouble}`;
          if (loose && !this.destBusy.has(loose.id)) {
            this.autoNoticed.delete(key);
            void this.swap(e.id, loose.id, { mode: e.swapMode, reason: trouble }).catch((err) => this.host.log("warn", "employee", "automatic change of account refused", { id: e.id, error: asCommand(err).message }));
            continue;
          }
          if (!loose && !this.autoNoticed.has(key)) {
            this.autoNoticed.add(key);
            this.host.notify?.({ kind: "info", title: "Nhân viên cần tài khoản", body: `${e.name}: không còn tài khoản rời nào để thay`, route: `/employees/${e.id}` });
            this.changed(e.id);
          }
        }
      }
      if (trouble || this.syncs.has(e.id)) continue;

      const due = this.afterTurn.get(e.id);
      if (due !== undefined && due <= now) {
        this.afterTurn.delete(e.id);
        void this.runSync(e, SNAPSHOT_REASON.sync).catch(() => undefined);
        continue;
      }
      // AC-PRF-06e — only on a channel that is already open: a backup never wakes a sleeping Muse machine.
      const last = Math.max(e.syncedAt ?? 0, this.lastAttempt.get(e.id) ?? 0);
      if (now - last >= this.periodicMs && this.host.channelOpen(e.accountId)) {
        this.lastAttempt.set(e.id, now);
        void this.runSync(e, SNAPSHOT_REASON.sync, { wake: false }).catch(() => undefined);
      }
    }
  }

  /** Everything in flight has ended (tests, shutdown). */
  async idle(): Promise<void> {
    for (;;) {
      const waits = [...this.syncs.values(), ...this.chains.values()];
      if (!waits.length && !this.swapping.size) return;
      await Promise.allSettled(waits);
      if (this.swapping.size) await new Promise((r) => setTimeout(r, 5));
    }
  }

  stop(): void {
    this.stopped = true;
    for (const a of this.aborts) a.abort();
  }
}
