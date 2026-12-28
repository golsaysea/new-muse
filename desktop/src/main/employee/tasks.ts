import { CHAT_ATTACH_MAX } from "../../shared/chat";
import { ERROR_LABEL } from "../../shared/jobMachine";
import {
  autonomousFollowup,
  carryOverPrompt,
  freeTaskSlots,
  NEW_CONVERSATION_NOTE,
  parseTaskCode,
  SENT_NO_RESULT,
  TASK_ENDED,
  TASK_OPEN,
  taskActions,
  taskTurnRequestId,
  turnBlockReason,
  validateTaskInput,
  type Employee,
  type Swap,
  type Task,
  type TaskEvent,
  type TaskEventKind,
  type TaskState,
  type TaskTurn,
} from "../../shared/employee";
import type { Account, Asset, AssetKind, JobState } from "../../shared/types";
import { CommandError } from "../commandError";
import type { TaskDetail, TaskFileView, TaskTurnView } from "../../shared/employee/views";
import type { JobRow } from "../repo";
import { sha256Hex } from "./blobs";
import type { EmployeeService, SyncResult } from "./service";
import type { EmployeeStore } from "./store";

// Build 4.0 P5 (spec §2.4) — the work given to employees. A task is a queue entry of one employee; each of its turns
// runs as an ordinary “Hỏi đáp” job pinned to that employee's account, so sending, reconciling after a lost answer,
// attachments of the answer and the 1 MiB text limit are the coordinator's and are not written a second time. This
// class decides only what the coordinator cannot know: whose turn it is (an employee works on many tasks at once, as
// many as its account runs at once — AC-TSK-02), whether the employee's account can take it, and what a job's outcome
// means for the task. It never sends a turn again by itself (AC-TSK-06).

/** What the task service needs from the rest of the main process. */
export interface TaskHost {
  now(): number;
  account(id: string): Account | null;
  job(id: string): JobRow | null;
  /** Files of a job's answer. */
  assets(jobId: string): Asset[];
  /** One “Hỏi đáp” turn on exactly this account, continuing `conversationId` when given. Throws CommandError. */
  createChatJob(input: { prompt: string; accountId: string; conversationId: string | null; clientRequestId: string; referenceIds?: readonly string[] }): string;
  /** Stops the wait for a job; `stopRemote` also tells Muse to stop a turn it already has (AC-TSK-09). */
  cancelJob(jobId: string, opts: { stopRemote: boolean }): void;
  emit(type: string, payload: unknown): void;
  /** AC-UI-08 — tells the person at the app that a task they gave has ended. */
  notify?(n: { kind: "task_done" | "task_failed"; title: string; body: string; route: string }): void;
  log(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
  /** Runs a function soon, outside the caller's stack (job changes arrive in the middle of the coordinator's work). */
  defer?(fn: () => void): void;
  /** Build 6.13 — optional native Auto-Approver & Domain Firewall evaluator on completed Muse turns. */
  evaluateAutoApprove?(ctx: {
    taskCode: string;
    employeeName: string;
    text: string;
    choices: readonly import("../../shared/museChoices").MuseChoice[];
    sameConversation: boolean;
  }): string | null;
}

/** Who gives a task or acts on it: an API key or connected app; null = the person at the app. */
export interface Giver {
  id: string;
  label: string;
}

/** Who reads tasks (AC-TSK-11): the app and `staff` keys see every task, any other key only the ones it gave. */
export interface Viewer {
  keyId: string | null;
  staff: boolean;
}
export const APP_VIEWER: Viewer = { keyId: null, staff: true };

export type { TaskDetail, TaskFileView, TaskTurnView } from "../../shared/employee/views";
export interface TaskListQuery {
  /** Employee id, handle or name. */
  employee?: unknown;
  states?: readonly TaskState[];
  /** Codes below this one (paging, newest first). */
  before?: unknown;
  limit?: number;
}

const NOT_FOUND = "Không tìm thấy việc này";
const NO_EMPLOYEE = "Không còn nhân viên này";
const EMPLOYEE_GONE = "Nhân viên của việc này đã bị xoá";
const JOB_GONE = "Lượt chạy của việc không còn trong hàng chờ";
const NO_REASON = "Lượt chạy bị lỗi không rõ nguyên nhân";
/** A job in one of these states has not been handed to Muse yet. */
const UNSENT: ReadonlySet<JobState> = new Set(["queued", "held", "retry_wait", "preparing"]);
/** A job in one of these states is still being worked on. */
const LIVE: ReadonlySet<JobState> = new Set(["queued", "held", "retry_wait", "preparing", "submitting", "submitted", "generating", "downloading", "download_retry"]);

/** A job in one of these states cannot be stopped: its send, or the download of its answer, is under way. */
const IN_THE_AIR: ReadonlySet<JobState> = new Set(["submitting", "downloading", "download_retry"]);

export class TaskService {
  private waiters = new Map<number, Set<() => void>>();
  private changeListeners = new Set<(task: Task) => void>();
  /** Jobs whose “Đã gửi cho Muse” line is written. */
  private sentLogged = new Set<string>();
  /** The tasks of an employee whose turn ended since its last backup: the next backup is noted on each (AC-TSK-04). */
  private awaitingSync = new Map<string, Set<number>>();
  /** Jobs cancelled while their send was in the air: stopped as soon as their state allows it. */
  private cancelLater = new Set<string>();
  /** Per-turn reference attachment ids (`${taskSeq}:${turnNo}`) queued for the next `createChatJob` dispatch. */
  private turnRefs = new Map<string, string[]>();
  private kicked = false;
  private pumping = false;
  private again = false;
  private stopped = false;

  constructor(
    private readonly store: EmployeeStore,
    private readonly employees: EmployeeService,
    private readonly host: TaskHost,
  ) {
    employees.onSynced((id, r) => this.synced(id, r));
    employees.onSwapDone((s) => this.moved(s));
    employees.onAccountLost((id, alias) => this.lost(id, alias));
    employees.onRemoved((_id, seqs) => this.employeeRemoved(seqs));
  }

  // ------------------------------------------------------------------ plumbing

  private now(): number {
    return this.host.now();
  }

  private visible(t: Task, v: Viewer): boolean {
    return v.staff || (v.keyId !== null && t.ownerId === v.keyId);
  }

  /** AC-TSK-11 — a code that does not exist and a task of another key are the same “not found”. */
  private mustSee(code: unknown, viewer: Viewer = APP_VIEWER): Task {
    const seq = typeof code === "number" ? code : parseTaskCode(code);
    const t = seq === null ? null : this.store.getTask(seq);
    if (!t || !this.visible(t, viewer)) throw new CommandError(NOT_FOUND, "not_found");
    return t;
  }

  /** Adds a line to the task's log and tells the window that the log of this task grew. */
  private log(seq: number, kind: TaskEventKind, data: TaskEvent["data"] = {}): void {
    this.store.addEvent(seq, kind, data, this.now());
    this.logged(seq);
  }
  private logged(seq: number): void {
    this.host.emit("task.event", { taskSeq: seq });
  }

  onTaskChanged(fn: (task: Task) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  /** Latest finished answer text and non-trashed output file names of a task. */
  answerOf(seq: number): { text: string | null; files: string[] } {
    const turns = this.store.listTurns(seq);
    for (let i = turns.length - 1; i >= 0; i--) {
      const jobId = turns[i]?.jobId;
      if (!jobId) continue;
      const job = this.host.job(jobId);
      if (!job || job.state !== "completed") continue;
      const files = this.host.assets(jobId).filter((a) => !a.trashedAt).map((a) => a.path.split(/[\\/]/).pop() ?? a.path);
      return { text: job.resultText ?? null, files };
    }
    return { text: null, files: [] };
  }

  /** Tells everyone a task changed: the window, whoever waits for its end, and the employee's own card. */
  private changed(t: Task): void {
    this.host.emit("task", t);
    this.employees.touch(t.employeeId);
    for (const fn of [...this.changeListeners]) {
      try {
        fn(t);
      } catch {
        /* listener isolate */
      }
    }
    if (!TASK_ENDED.has(t.state)) return;
    const set = this.waiters.get(t.seq);
    if (!set) return;
    this.waiters.delete(t.seq);
    for (const done of set) done();
  }

  private set(t: Task, patch: Parameters<EmployeeStore["updateTask"]>[1]): Task {
    return this.told(t, this.store.updateTask(t.seq, patch, this.now())!);
  }
  /** Says that `prev` has become `next` — after the write that made it so is safely in the store. */
  private told(prev: Task, next: Task): Task {
    this.changed(next);
    if (next.state !== prev.state) this.announce(next);
    return next;
  }

  /**
   * AC-UI-08 — a task given in the app says so when it is done or has failed, and the notice opens that task. A task
   * an agent gave says nothing here (the agent reads the result itself), and neither does a cancelled one.
   */
  private announce(t: Task): void {
    if (t.ownerId !== null || (t.state !== "done" && t.state !== "failed")) return;
    const route = `/employees/${t.employeeId}/tasks/${t.code}`;
    if (t.state === "done") this.host.notify?.({ kind: "task_done", title: `${t.employeeName} đã xong việc ${t.code}`, body: t.title, route });
    else this.host.notify?.({ kind: "task_failed", title: `${t.employeeName}: việc ${t.code} bị lỗi`, body: t.error ?? "", route });
  }

  /** Looks at the queues soon. Many changes in one moment (a job's steps, several accounts) make one pass. */
  kick(): void {
    if (this.kicked || this.stopped) return;
    this.kicked = true;
    (this.host.defer ?? queueMicrotask)(() => {
      this.kicked = false;
      this.pump();
    });
  }

  // ------------------------------------------------------------------ reading (AC-TSK-03, 04, 11, 12)

  get(code: unknown, viewer: Viewer = APP_VIEWER): Task {
    return this.mustSee(code, viewer);
  }

  list(q: TaskListQuery = {}, viewer: Viewer = APP_VIEWER): Task[] {
    let employeeId: string | undefined;
    if (q.employee !== undefined && q.employee !== null && q.employee !== "") {
      const e = this.employees.resolve(q.employee);
      // An employee that was deleted keeps its tasks: its id still finds them.
      employeeId = e?.id ?? (typeof q.employee === "string" ? q.employee : "");
    }
    const before = q.before === undefined || q.before === null ? undefined : (parseTaskCode(q.before) ?? undefined);
    return this.store.listTasks({ employeeId, ownerId: viewer.staff ? undefined : viewer.keyId, states: q.states, beforeSeq: before, limit: q.limit });
  }

  /** The task with what was asked and answered in each turn and its log, oldest first. */
  detail(code: unknown, viewer: Viewer = APP_VIEWER): TaskDetail {
    const task = this.mustSee(code, viewer);
    const turns = this.store.listTurns(task.seq).map((turn): TaskTurnView => {
      const job = turn.jobId ? this.host.job(turn.jobId) : null;
      const files = job ? this.host.assets(job.id).filter((a) => !a.trashedAt).map((a) => ({ id: a.id, name: a.filename || a.path.split(/[\\/]/).pop() || a.id, mime: a.mime, bytes: a.bytes, kind: a.kind })) : [];
      return { ...turn, answer: job && job.resultText !== null ? { text: job.resultText, truncated: job.resultTextTruncated, choices: job.choices ?? [] } : null, files, jobState: job?.state ?? null };
    });
    return { task, turns, events: this.store.listEvents(task.seq) };
  }

  /**
   * AC-TSK-12 — the task as soon as it has ended, or as it is when the time is up (never an error for running out of
   * time). A task that has already ended answers at once.
   */
  async wait(code: unknown, timeoutMs: number, viewer: Viewer = APP_VIEWER, signal?: AbortSignal): Promise<Task> {
    const t = this.mustSee(code, viewer);
    if (TASK_ENDED.has(t.state) || this.stopped || signal?.aborted) return t;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(t.seq) ?? new Set<() => void>();
      this.waiters.set(t.seq, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size) this.waiters.delete(t.seq);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, timeoutMs));
      set.add(done);
      // A caller that has gone away (a closed connection) stops waiting at once.
      signal?.addEventListener("abort", done, { once: true });
    });
    return this.store.getTask(t.seq) ?? t;
  }

  /**
   * AC-TSK-11 — the task an employee shows as “what it is doing now”, as this viewer may know it: the running one
   * first, else the oldest waiting one, and never a task the viewer could not open.
   */
  currentFor(employeeId: string, viewer: Viewer = APP_VIEWER): Task | null {
    const open = this.store.openTasks(employeeId).filter((t) => this.visible(t, viewer));
    return open.find((t) => t.state === "running") ?? open[0] ?? null;
  }

  /** The task a chat job is a turn of, when the viewer may see it (a download of a file Muse returned — AC-TSK-11). */
  taskOfJob(jobId: string, viewer: Viewer = APP_VIEWER): Task | null {
    const hit = this.store.turnOfJob(jobId);
    const t = hit ? this.store.getTask(hit.taskSeq) : null;
    return t && this.visible(t, viewer) ? t : null;
  }

  /** How many unfinished tasks a key or connected app has given (the API's per-key ceiling). */
  openCountOf(ownerId: string): number {
    return this.store.listTasks({ ownerId, states: [...TASK_OPEN], limit: 1000 }).length;
  }

  // ------------------------------------------------------------------ giving work (AC-TSK-01, 07, 08)

  private cleanRefs(raw: readonly string[] | undefined): string[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= CHAT_ATTACH_MAX) break;
    }
    return out;
  }

  /**
   * AC-TSK-01 — a new task at the end of the employee's queue. With an idempotency key the same request made again
   * returns the task it made the first time; the same key with another request is refused (AC-TSK-07).
   */
  assign(input: { employee: unknown; prompt: unknown; title?: unknown; autonomous?: unknown; referenceIds?: readonly string[]; by?: Giver | null; idempotencyKey?: string | null }): Task {
    return this.assignOnce(input).task;
  }

  /** `assign`, also saying whether the task already existed (the same request made again — AC-TSK-07). */
  assignOnce(input: { employee: unknown; prompt: unknown; title?: unknown; autonomous?: unknown; referenceIds?: readonly string[]; by?: Giver | null; idempotencyKey?: string | null }): { task: Task; replayed: boolean } {
    const e = this.employees.resolve(input.employee);
    if (!e) throw new CommandError(NO_EMPLOYEE, "not_found");
    const v = validateTaskInput({ prompt: input.prompt, title: input.title });
    if (!v.ok) throw new CommandError(v.reason, "validation");
    if (input.autonomous !== undefined && typeof input.autonomous !== "boolean") throw new CommandError("Tự quyết không hợp lệ", "validation");
    const autonomous = input.autonomous === true;
    const refs = this.cleanRefs(input.referenceIds);
    const by = input.by ?? null;
    let clientRequestId: string | null = null;
    let fingerprint: string | null = null;
    if (input.idempotencyKey) {
      clientRequestId = `${by?.id ?? "app"}:${input.idempotencyKey}`;
      const givenTitle = typeof input.title === "string" ? input.title.normalize("NFC").replace(/\s+/g, " ").trim() : "";
      fingerprint = sha256Hex(Buffer.from(JSON.stringify([e.id, v.value.prompt, givenTitle, autonomous]), "utf8"));
      const prior = this.store.taskByClientRequest(clientRequestId);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CommandError("Idempotency-Key này đã dùng cho một yêu cầu khác", "idempotency_conflict");
        return { task: prior.task, replayed: true };
      }
    }
    const now = this.now();
    const { task, turnNo } = this.store.tx(() => {
      const t = this.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: v.value.title, prompt: v.value.prompt, autonomous, ownerId: by?.id ?? null, ownerLabel: by?.label ?? null, clientRequestId, fingerprint }, now);
      const turn = this.store.insertTurn(t.seq, v.value.prompt, now);
      this.store.addEvent(t.seq, "assigned", { by: by?.label ?? null }, now);
      return { task: this.store.getTask(t.seq)!, turnNo: turn.no };
    });
    if (refs.length > 0) this.turnRefs.set(`${task.seq}:${turnNo}`, refs);
    this.logged(task.seq);
    this.changed(task);
    this.kick();
    return { task, replayed: false };
  }

  /** AC-TSK-08 — a further message for a finished task: it goes back in line and continues its conversation if it can. */
  reply(code: unknown, message: unknown, o: { by?: Giver | null; viewer?: Viewer; referenceIds?: readonly string[] } = {}): Task {
    const t = this.mustSee(code, o.viewer);
    if (!taskActions(t.state).includes("reply")) throw new CommandError("Chỉ nhắn tiếp được cho việc đã xong", "conflict");
    const v = validateTaskInput({ prompt: message });
    if (!v.ok) throw new CommandError(v.reason, "validation");
    return this.requeue(t, v.value.prompt, "replied", o.by ?? null, this.cleanRefs(o.referenceIds));
  }

  /** AC-TSK-06 — “Chạy lại”: the last message is sent once more because someone asked for it. */
  rerun(code: unknown, o: { by?: Giver | null; viewer?: Viewer } = {}): Task {
    const t = this.mustSee(code, o.viewer);
    if (!taskActions(t.state).includes("rerun")) throw new CommandError("Chỉ chạy lại được việc bị lỗi hoặc đã huỷ", "conflict");
    return this.requeue(t, this.store.lastTurn(t.seq)?.message ?? t.prompt, "rerun", o.by ?? null);
  }

  private requeue(t: Task, message: string, kind: "replied" | "rerun", by: Giver | null, refs: string[] = []): Task {
    if (!this.store.getEmployee(t.employeeId)) throw new CommandError(EMPLOYEE_GONE, "conflict");
    const now = this.now();
    const { task, turnNo } = this.store.tx(() => {
      const turn = this.store.insertTurn(t.seq, message, now);
      this.store.addEvent(t.seq, kind, { by: by?.label ?? null }, now);
      return { task: this.store.updateTask(t.seq, { state: "queued", error: null, note: null, endedAt: null }, now)!, turnNo: turn.no };
    });
    if (refs.length > 0) this.turnRefs.set(`${task.seq}:${turnNo}`, refs);
    this.logged(task.seq);
    this.changed(task);
    this.kick();
    return task;
  }

  // ------------------------------------------------------------------ cancelling and deleting (AC-TSK-09)

  /**
   * AC-TSK-09 — a task that waits is cancelled at once; a task that runs stops being waited for here and Muse is told
   * to stop the turn; a task that has ended cannot be cancelled.
   */
  cancel(code: unknown, o: { by?: Giver | null; viewer?: Viewer } = {}): Task {
    const t = this.mustSee(code, o.viewer);
    if (!taskActions(t.state).includes("cancel")) throw new CommandError("Việc đã kết thúc nên không huỷ được", "conflict");
    const now = this.now();
    const turn = this.store.lastTurn(t.seq);
    const jobId = t.state === "running" ? (turn?.jobId ?? null) : null;
    const task = this.store.tx(() => {
      if (turn && turn.state !== "done") this.store.updateTurn(t.seq, turn.no, { state: "cancelled", endedAt: now });
      this.store.addEvent(t.seq, "cancelled", { by: o.by?.label ?? null }, now);
      return this.store.updateTask(t.seq, { state: "cancelled", note: null, error: null, endedAt: now }, now)!;
    });
    if (jobId) this.stopJob(jobId, turn);
    this.logged(task.seq);
    this.changed(task);
    this.kick();
    return task;
  }

  private stopJob(jobId: string, turn: TaskTurn | null): void {
    const job = this.host.job(jobId);
    if (!job || !LIVE.has(job.state)) return;
    try {
      this.host.cancelJob(jobId, { stopRemote: true });
      // A turn Muse may already have changed the account's memory: the backup after a turn applies (AC-PRF-06a).
      if (job.submitIntentAt !== null && turn) this.turnOver(this.store.turnOfJob(jobId)?.taskSeq ?? null);
    } catch {
      // The send (or the download of the answer) is in the air and cannot be interrupted: stopped as soon as it can be.
      this.cancelLater.add(jobId);
    }
  }

  /** Removes an ended task from the history. Its code is never given to another task (AC-TSK-01). */
  remove(code: unknown, viewer: Viewer = APP_VIEWER): void {
    const t = this.mustSee(code, viewer);
    if (!TASK_ENDED.has(t.state)) throw new CommandError("Chỉ xoá được việc đã kết thúc", "conflict");
    this.store.deleteTask(t.seq);
    this.host.emit("task.deleted", { seq: t.seq, code: t.code });
    this.employees.touch(t.employeeId);
  }

  // ------------------------------------------------------------------ what the rest of the app reports

  /** A job changed. Only chat jobs that run a turn matter; anything else returns at once. */
  onJob(job: Pick<JobRow, "id" | "kind"> | null | undefined): void {
    if (!job || job.kind !== "chat" || this.stopped) return;
    const row = this.host.job(job.id);
    const hit = this.store.turnOfJob(job.id);
    if (row && this.cancelLater.has(row.id)) {
      // The task was cancelled while its turn was on the way to Muse (or its answer on the way here). The job is
      // stopped at the first state that allows it — also when the send fell back to waiting, so it is never sent
      // after all. A turn Muse did get may have changed the account's memory: the backup after a turn applies
      // (AC-PRF-06a).
      const sent = row.submitIntentAt !== null;
      if (!LIVE.has(row.state)) {
        this.cancelLater.delete(row.id);
        if (sent) this.turnOver(hit?.taskSeq ?? null);
      } else if (!IN_THE_AIR.has(row.state)) {
        this.cancelLater.delete(row.id);
        try {
          this.host.cancelJob(row.id, { stopRemote: true });
        } catch {
          /* it ended in the meantime */
        }
        if (sent) this.turnOver(hit?.taskSeq ?? null);
      }
    }
    if (!hit) return;
    const task = this.store.getTask(hit.taskSeq);
    if (!task) return;
    if (task.state === "running") return this.kick();
    // The answer of a turn that was given up on (“Đã gửi nhưng chưa lấy được kết quả”) turned up after all — the user
    // picked it up from Muse in the queue. Nothing is sent for this.
    if (task.state === "failed" && task.error === SENT_NO_RESULT && row?.state === "completed" && this.store.lastTurn(task.seq)?.jobId === job.id) this.finish(task, hit.turn, row);
    // Either way a place may be free now: the next tasks in the employee's line are looked at.
    if (row && !LIVE.has(row.state)) this.kick();
  }

  /** An account changed state: tasks waiting for it may run, a turn not yet sent may have to wait. */
  onAccount(): void {
    this.kick();
  }

  private synced(employeeId: string, r: SyncResult): void {
    const seqs = this.awaitingSync.get(employeeId);
    if (!seqs) return;
    this.awaitingSync.delete(employeeId);
    for (const seq of seqs) if (this.store.getTask(seq)) this.log(seq, "synced", { changed: r.changedFiles });
  }

  /** The employee moved to another account: every task it still has says so, and tasks that waited may run. */
  private moved(s: Swap): void {
    for (const t of this.store.openTasks(s.employeeId)) this.log(t.seq, "account_changed", { from: s.fromAlias, to: s.toAlias });
    this.kick();
  }

  /**
   * AC-TSK-04 — the employee is left without an account (taken away, or removed from the app): every task it still has
   * says from which account, so the log does not jump from “waiting” to an account nobody saw it leave.
   */
  private lost(employeeId: string, alias: string | null): void {
    for (const t of this.store.openTasks(employeeId)) this.log(t.seq, "account_changed", { from: alias, to: null });
    this.kick();
  }

  /** The employee was deleted and its waiting tasks were cancelled with it: the window and whoever waits hear of it. */
  private employeeRemoved(seqs: readonly number[]): void {
    for (const seq of seqs) {
      const t = this.store.getTask(seq);
      if (!t) continue;
      this.logged(seq);
      this.host.emit("task", t);
      const set = this.waiters.get(seq);
      if (!set) continue;
      this.waiters.delete(seq);
      for (const done of set) done();
    }
  }

  private turnOver(taskSeq: number | null): void {
    const t = taskSeq === null ? null : this.store.getTask(taskSeq);
    if (!t) return;
    const seqs = this.awaitingSync.get(t.employeeId) ?? new Set<number>();
    seqs.add(t.seq);
    this.awaitingSync.set(t.employeeId, seqs);
    this.employees.turnEnded(t.employeeId);
  }

  // ------------------------------------------------------------------ the lines (AC-TSK-02, 05, 06, 10; AC-SWP-07)

  /** After a restart: every task is where the store left it; a running one is matched with its job again. */
  recover(): void {
    for (const t of this.store.openTasks()) {
      if (t.state !== "running") continue;
      const turn = this.store.lastTurn(t.seq);
      if (turn?.jobId && this.store.listEvents(t.seq).some((e) => e.kind === "sent" && e.at >= (turn.startedAt ?? 0))) this.sentLogged.add(turn.jobId);
    }
    this.pump();
  }

  /** Called every few seconds as a safety net; everything else reaches `kick`. */
  tick(): void {
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    for (const set of this.waiters.values()) for (const done of [...set]) done();
    this.waiters.clear();
  }

  /** One pass over every employee that has unfinished tasks. Never waits for anything. */
  pump(): void {
    if (this.stopped) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        const byEmployee = new Map<string, Task[]>();
        for (const t of this.store.openTasks()) byEmployee.set(t.employeeId, [...(byEmployee.get(t.employeeId) ?? []), t]);
        for (const [employeeId, tasks] of byEmployee) {
          try {
            this.pumpEmployee(employeeId, tasks);
          } catch (e) {
            this.host.log("error", "task", "queue pass failed", { employeeId, error: String((e as Error)?.stack ?? e).slice(0, 600) });
          }
        }
      } while (this.again);
    } finally {
      this.pumping = false;
    }
  }

  private pumpEmployee(employeeId: string, tasks: Task[]): void {
    const e = this.store.getEmployee(employeeId);
    if (!e) return; // deleted: its open tasks were cancelled with it
    let running = 0;
    for (const t of tasks) if (t.state === "running" && this.follow(e, t)) running++;
    // AC-SWP-07 — nothing is sent while the employee's files are being moved to another account.
    if (this.employees.isSwapping(employeeId)) return;
    const waiting = this.store.openTasks(employeeId).filter((t) => t.state !== "running");
    if (!waiting.length) return;
    const account = e.accountId ? this.host.account(e.accountId) : null;
    const block = turnBlockReason(account, this.now());
    if (block) {
      // AC-TSK-05 — the account cannot take a turn: the tasks wait for an account. Nothing has failed.
      for (const t of waiting) {
        if (t.state === "queued") {
          this.log(t.seq, "waiting_account", { reason: block });
          this.set(t, { state: "waiting_account", note: block });
        } else if (t.note !== block) this.set(t, { note: block });
      }
      return;
    }
    for (const t of waiting) {
      if (t.state !== "waiting_account") continue;
      this.log(t.seq, "resumed");
      this.set(t, { state: "queued", note: null });
    }
    // In the order the messages were given: a follow-up joins the end of the line, not the place of its old task.
    const order = waiting
      .map((t) => ({ t, turn: this.store.lastTurn(t.seq) }))
      .sort((a, b) => (a.turn?.createdAt ?? a.t.createdAt) - (b.turn?.createdAt ?? b.t.createdAt) || a.t.seq - b.t.seq);
    // AC-TSK-02 (spec R5) — many at once, as many as the employee's account runs at once, the earliest first. A task
    // that cannot start now (its conversation still has a turn under way) keeps its place and takes no slot.
    let free = freeTaskSlots(account!.maxConcurrent, running + this.lateTurnsLive(employeeId));
    for (const next of order) {
      if (free <= 0) break;
      if (this.start(e, account!, this.store.getTask(next.t.seq)!, next.turn)) free--;
    }
  }

  /** Turns of tasks that failed as “sent, no result” and are being worked on again from the queue: each holds a slot. */
  private lateTurnsLive(employeeId: string): number {
    let n = 0;
    for (const t of this.store.listTasks({ employeeId, states: ["failed"], limit: 50 })) {
      if (t.error !== SENT_NO_RESULT || !t.jobId) continue;
      const job = this.host.job(t.jobId);
      if (job && LIVE.has(job.state)) n++;
    }
    return n;
  }

  /** AC-TSK-03 — hands the task's waiting turn to the employee's own account as one “Hỏi đáp” job. True when it runs. */
  private start(e: Employee, account: Account, task: Task, turn: TaskTurn | null): boolean {
    const now = this.now();
    if (!turn || turn.state !== "queued") turn = this.store.insertTurn(task.seq, turn?.message ?? task.prompt, now);
    // AC-TSK-08 — the conversation lives on one account. Still there: continue it. The employee has moved since:
    // a new conversation that starts with what the app kept of the old one.
    const sameAccount = !!task.conversationId && task.accountId === account.id;
    if (turn.origin === "autonomous" && !sameAccount) {
      this.store.updateTurn(task.seq, turn.no, { state: "failed", error: NEW_CONVERSATION_NOTE, endedAt: now });
      this.set(task, { state: "failed", error: NEW_CONVERSATION_NOTE, endedAt: now });
      return false;
    }
    let conversationId = sameAccount ? task.conversationId : null;
    let prompt = turn.message;
    let carried = false;
    if (!sameAccount && task.conversationId) {
      const c = carryOverPrompt({ request: task.prompt, answer: this.lastAnswer(task.seq), message: turn.message });
      prompt = c.prompt;
      carried = c.carried;
    }
    const turnRefKey = `${task.seq}:${turn.no}`;
    const turnReferenceIds = this.turnRefs.get(turnRefKey) ?? [];
    const create = (conv: string | null, text: string) =>
      this.host.createChatJob({
        prompt: text,
        accountId: account.id,
        conversationId: conv,
        clientRequestId: taskTurnRequestId(task.seq, turn!.no, `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`),
        referenceIds: turnReferenceIds,
      });
    const out: { moved: Task | null; waits: boolean } = { moved: null, waits: false };
    try {
      // The job and the turn that owns it are one write. Were they two, an app that stopped between them would find
      // the turn still waiting after a restart and send the same message to Muse a second time.
      this.store.tx(() => {
        let jobId: string;
        try {
          jobId = create(conversationId, prompt);
        } catch (err) {
          if (!(err instanceof CommandError) || !conversationId) throw err;
          // The conversation has a turn of its own under way: this one waits for it.
          if (err.code === "conversation_busy") {
            out.waits = true;
            return;
          }
          if (err.code !== "not_found" && err.code !== "capability" && err.code !== "conversation_account_mismatch") throw err;
          if (turn!.origin === "autonomous") throw err; // Never auto-open a different conversation/account.
          // The conversation cannot be continued any more: a new one, with the summary.
          const c = carryOverPrompt({ request: task.prompt, answer: this.lastAnswer(task.seq), message: turn!.message });
          conversationId = null;
          prompt = c.prompt;
          carried = c.carried;
          jobId = create(null, prompt);
        }
        this.store.updateTurn(task.seq, turn!.no, { state: "running", jobId, accountId: account.id, carried, startedAt: now, error: null });
        if (!conversationId && task.conversationId) this.store.addEvent(task.seq, "new_conversation", { reason: NEW_CONVERSATION_NOTE }, now);
        this.store.addEvent(task.seq, "started", { account: account.alias }, now);
        out.moved = this.store.updateTask(task.seq, { state: "running", jobId, accountId: account.id, conversationId, note: null, error: null, startedAt: task.startedAt ?? now, endedAt: null }, this.now())!;
      });
    } catch (err) {
      // Nothing was sent. The reason is the user's to fix (the direct channel is off, the text is refused…).
      const reason = err instanceof CommandError ? err.message : "Không tạo được lượt chạy cho việc";
      if (!(err instanceof CommandError)) this.host.log("error", "task", "turn could not start", { code: task.code, error: String((err as Error)?.stack ?? err).slice(0, 400) });
      this.store.updateTurn(task.seq, turn.no, { state: "failed", error: reason, endedAt: now });
      this.log(task.seq, "failed", { reason });
      this.set(task, { state: "failed", error: reason, note: null, endedAt: now });
      return false;
    }
    if (out.waits || !out.moved) return false;
    this.turnRefs.delete(turnRefKey);
    this.logged(task.seq);
    this.told(task, out.moved);
    return true;
  }

  private lastAnswer(seq: number): string | null {
    const turns = this.store.listTurns(seq);
    for (let i = turns.length - 1; i >= 0; i--) {
      const job = turns[i].jobId ? this.host.job(turns[i].jobId!) : null;
      if (job?.resultText) return job.resultText;
    }
    return null;
  }

  /**
   * Looks at the job of a running task and moves the task accordingly. True while the task still runs.
   */
  private follow(e: Employee, task: Task): boolean {
    const turn = this.store.lastTurn(task.seq);
    const now = this.now();
    if (!turn || !turn.jobId) {
      // The app closed between marking the task and making its job: nothing was sent, it simply waits again.
      if (turn && turn.state !== "queued") this.store.updateTurn(task.seq, turn.no, { state: "queued", jobId: null, accountId: null, startedAt: null });
      this.set(task, { state: "queued", jobId: null, note: null });
      return false;
    }
    const job = this.host.job(turn.jobId);
    if (!job) {
      this.store.updateTurn(task.seq, turn.no, { state: "failed", error: JOB_GONE, endedAt: now });
      this.log(task.seq, "failed", { reason: JOB_GONE });
      this.set(task, { state: "failed", error: JOB_GONE, endedAt: now });
      return false;
    }
    if (job.acceptedAt !== null && !this.sentLogged.has(job.id)) {
      this.sentLogged.add(job.id);
      this.log(task.seq, "sent");
    }
    if (job.state === "completed") {
      this.finish(task, turn, job);
      return false;
    }
    if (job.state === "failed" || job.state === "needs_review" || job.state === "cancelled") {
      this.sentLogged.delete(job.id);
      // AC-TSK-05 — never sent, and the employee's account cannot take a turn (the account was removed from the app,
      // which cancels the turns only it may run): nothing has failed and nobody cancelled the task — it waits.
      const block = job.state === "cancelled" && job.submitIntentAt === null ? turnBlockReason(e.accountId ? this.host.account(e.accountId) : null, now) : null;
      if (block) {
        this.store.updateTurn(task.seq, turn.no, { state: "queued", jobId: null, accountId: null, startedAt: null });
        this.log(task.seq, "waiting_account", { reason: block });
        this.set(task, { state: "waiting_account", jobId: null, note: block });
      } else if (job.state === "cancelled") {
        // Cancelled where jobs are listed (the queue) rather than on the task: the task is cancelled all the same.
        this.store.updateTurn(task.seq, turn.no, { state: "cancelled", endedAt: now });
        this.log(task.seq, "cancelled", {});
        this.set(task, { state: "cancelled", endedAt: now, note: null });
      } else {
        // AC-TSK-06 — sent, and the result could not be fetched even after the coordinator's own reconciling: the
        // task fails with exactly that reason and is never sent again unless someone asks for it.
        const reason = job.state === "needs_review" ? SENT_NO_RESULT : job.errorMessage || (job.errorClass ? ERROR_LABEL[job.errorClass] : null) || NO_REASON;
        this.store.updateTurn(task.seq, turn.no, { state: "failed", error: reason, endedAt: now });
        this.log(task.seq, "failed", { reason });
        this.set(task, { state: "failed", error: reason, endedAt: now, note: null, conversationId: job.conversationId ?? task.conversationId });
      }
      if (job.submitIntentAt !== null) this.turnOver(task.seq);
      return false;
    }
    // AC-TSK-05 — the account broke before the turn was handed to Muse: the turn is taken back (it was never sent)
    // and the task waits for an account. Once Muse may have it, the task stays with the job whatever the account does.
    if (UNSENT.has(job.state) && job.submitIntentAt === null) {
      const block = turnBlockReason(e.accountId ? this.host.account(e.accountId) : null, now);
      if (block) {
        try {
          this.host.cancelJob(job.id, { stopRemote: false });
        } catch {
          return true; // it moved on in this very moment: looked at again on its next change
        }
        this.store.updateTurn(task.seq, turn.no, { state: "queued", jobId: null, accountId: null, startedAt: null });
        this.log(task.seq, "waiting_account", { reason: block });
        this.set(task, { state: "waiting_account", jobId: null, note: block });
        return false;
      }
    }
    return true;
  }

  private finish(task: Task, turn: TaskTurn, job: JobRow): void {
    const latest = this.store.lastTurn(task.seq);
    if (!latest || latest.no !== turn.no || latest.state === "done") return;
    const now = this.now();
    const files = this.host.assets(job.id).filter((a) => !a.trashedAt).length;
    this.sentLogged.delete(job.id);
    const sameConversation = !!job.conversationId && job.accountId === task.accountId;
    const autonomousMsg = autonomousFollowup({ enabled: !!task.autonomous, count: task.autoReplyCount ?? 0, request: task.prompt, choices: job.choices ?? [], sameConversation });
    const message =
      autonomousMsg ??
      this.host.evaluateAutoApprove?.({
        taskCode: task.code,
        employeeName: task.employeeName,
        text: job.resultText ?? "",
        choices: job.choices ?? [],
        sameConversation,
      }) ??
      null;
    this.store.tx(() => {
      this.store.updateTurn(task.seq, turn.no, { state: "done", endedAt: now, error: null });
      this.store.addEvent(task.seq, "answered", { files: files || null }, now);
      if (message) {
        this.store.insertTurn(task.seq, message, now, "autonomous");
        this.store.updateTask(task.seq, { state: "queued", jobId: null, error: null, note: null, endedAt: null, conversationId: job.conversationId!, autoReplyCount: (task.autoReplyCount ?? 0) + 1 }, now);
      } else {
        this.store.updateTask(task.seq, { state: "done", error: null, note: null, endedAt: now, accountId: job.accountId ?? task.accountId, conversationId: job.conversationId ?? task.conversationId }, now);
      }
    });
    this.logged(task.seq);
    if (message) { this.changed(this.store.getTask(task.seq)!); this.turnOver(task.seq); this.kick(); return; }
    this.told(task, this.store.getTask(task.seq)!);
    this.turnOver(task.seq);
  }
}
