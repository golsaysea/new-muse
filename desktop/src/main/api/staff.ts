import { publicMuseText } from "../../shared/museChoices";
import { API_LIST_DEFAULT } from "../../shared/api/constants";
import { ApiError } from "../../shared/api/problem";
import { parseOrThrow } from "../../shared/api/schemas";
import { scopeAllows, scopeRefusal } from "../../shared/api/scope";
import { downloadSignature, verifyDownloadSignature } from "../../shared/api/signing";
import {
  API_OPEN_TASKS_PER_KEY,
  employeeCreateSchema,
  employeeUpdateSchema,
  EXPORT_LINK_TTL_S,
  setAccountSchema,
  taskCreateSchema,
  taskReplySchema,
  TASK_WAITS_PER_KEY,
  TASK_WAITS_TOTAL,
} from "../../shared/api/staffTools";
import {
  EMPLOYEE_STATUS_LABEL,
  parseTaskCode,
  SKIP_REASON_LABEL,
  SWAP_REASON_LABEL,
  SWAP_STATE_LABEL,
  SWAP_STEPS,
  TASK_ENDED,
  TASK_LABEL,
  TASK_STATES,
  taskActions,
  taskCode,
  taskEventText,
  type ApplyMode,
  type EmployeeView,
  type SnapshotInfo,
  type Swap,
  type Task,
  type TaskState,
} from "../../shared/employee";
import { tl, type Locale } from "../../shared/i18n";
import type { Account, ApiScope, Asset } from "../../shared/types";
import { CommandError } from "../commandError";
import type { EmployeeService, FileView } from "../employee/service";
import type { Giver, TaskDetail, TaskFileView, TaskService, Viewer } from "../employee/tasks";
import { apiLocale } from "./requestLocale";
import { ACCOUNT_GROUP, type KeyCtx } from "./service";

// Build 4.0 §2.6 — employees and their tasks as an agent sees them. REST routes and MCP tools both call this class,
// and this class calls the same EmployeeService / TaskService as the app window, so there is one write path
// (AC-API-01). It decides three things the services do not: which permission an operation needs (AC-API-02), what a
// caller without the staff permission may learn (AC-API-03: no account names, no file contents), and how a refusal
// reads as an API problem (AC-API-05).

const iso = (t: number | null | undefined) => (typeof t === "number" && t > 0 ? new Date(t).toISOString() : null);

export interface StaffApiDeps {
  employees: EmployeeService;
  tasks: TaskService;
  accounts: () => Account[];
  /** A file Muse returned, by id. */
  asset: (id: string) => Asset | null;
  now: () => number;
  signingSecret: () => Buffer;
  /** The signed link the API hands out for an output file (same links as job outputs — R32). */
  assetLink: (base: string, assetId: string, subjectId: string) => { url: string; expiresAt: number };
  /** The permission a key or connected app holds now; null once it is revoked (its signed links die with it). */
  subject: (id: string) => { scope: ApiScope } | null;
}

export interface ApiTaskFile {
  asset_id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: string;
  download_url: string | null;
  download_expires_at: string | null;
}

export interface ApiTask {
  id: string;
  employee: { id: string; handle: string; name: string };
  title: string;
  status: TaskState;
  label: string;
  note: string | null;
  error: { message: string } | null;
  turn_count: number;
  autonomous: boolean;
  auto_reply_count: number;
  given_by: string | null;
  actions: string[];
  created_at: string | null;
  updated_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  version: number;
  /** Staff permission only (AC-API-03). */
  account?: string | null;
  // ---- the full view (GET /v1/tasks/{code}, task_get, task_wait and every call that changes a task)
  prompt?: string;
  result?: { text: string; truncated: boolean; choices?: import("../../shared/museChoices").MuseChoice[]; files: ApiTaskFile[] } | null;
  turns?: {
    no: number;
    message: string;
    status: string;
    new_conversation: boolean;
    error: string | null;
    created_at: string | null;
    started_at: string | null;
    ended_at: string | null;
    origin?: "user" | "autonomous";
    answer: { text: string; truncated: boolean; choices?: import("../../shared/museChoices").MuseChoice[] } | null;
    files: ApiTaskFile[];
    account?: string | null;
  }[];
  events?: { at: string | null; kind: string; text: string }[];
}

/** A refusal of the employee or task service as an API problem. The text stays the app's own (translated when sent). */
export function staffError(e: unknown): ApiError | null {
  if (e instanceof ApiError) return e;
  if (!(e instanceof CommandError)) return null;
  const m = e.message;
  switch (e.code) {
    case "not_found":
      return new ApiError(404, "not_found", m);
    case "busy":
      return new ApiError(409, "employee_busy", m, { retryAfterS: 5 });
    case "conflict":
      return new ApiError(409, "conflict", m);
    // AC-TSK-07 — the same key with other content.
    case "idempotency_conflict":
      return new ApiError(409, "idempotency_conflict", m);
    case "no_account":
      return new ApiError(409, "no_account", m);
    case "account":
      return new ApiError(409, "account_unavailable", m);
    case "confirm":
      return new ApiError(400, "confirmation_required", m);
    case "limit":
      return new ApiError(413, "limit_exceeded", m);
    // Muse refused a file call, or what was read back differs from what was written: the account's side failed.
    case "muse":
    case "mismatch":
      return new ApiError(502, "account_unavailable", m);
    case "cancelled":
      return new ApiError(409, "conflict", m);
    case "internal":
      return new ApiError(500, "internal_error", m);
    default:
      return new ApiError(400, "invalid_request", m);
  }
}

export class StaffApi {
  private waitsByKey = new Map<string, number>();
  private waitsTotal = 0;

  constructor(private d: StaffApiDeps) {}

  // ------------------------------------------------------------------ who is asking
  private need(ctx: KeyCtx, scope: ApiScope): void {
    if (!scopeAllows(ctx.scope, scope)) throw new ApiError(403, "insufficient_scope", scopeRefusal(scope));
  }
  private isStaff(ctx: KeyCtx): boolean {
    return scopeAllows(ctx.scope, "staff");
  }
  private viewer(ctx: KeyCtx): Viewer {
    return { keyId: ctx.id, staff: this.isStaff(ctx) };
  }
  private giver(ctx: KeyCtx): Giver {
    return { id: ctx.id, label: ctx.name };
  }
  /** Runs a call into the services; their refusals leave as API problems. */
  private run<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      throw staffError(e) ?? e;
    }
  }
  private async runAsync<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw staffError(e) ?? e;
    }
  }
  /** The employee a caller named by handle, id or exact name. */
  private employeeId(ref: unknown): string {
    const e = typeof ref === "string" && ref.trim() ? this.d.employees.resolve(ref.trim()) : null;
    if (!e) throw new ApiError(404, "not_found", "Không còn nhân viên này");
    return e.id;
  }
  private alias(accountId: string | null): string | null {
    return accountId ? (this.d.accounts().find((a) => a.id === accountId)?.alias ?? null) : null;
  }

  // ------------------------------------------------------------------ views
  private employeeItem(v: EmployeeView, staff: boolean, locale: Locale, full = false, viewer: Viewer | null = null) {
    // AC-TSK-11 — “what it is doing now” names a task, so a key without the staff permission is told only about a task
    // it gave itself. The two counts stay for everyone: they say how busy the employee is, not what with.
    const current = staff ? v.currentTask : viewer ? this.d.tasks.currentFor(v.id, viewer) : null;
    const base = {
      id: v.id,
      handle: v.handle,
      name: v.name,
      description: v.description,
      avatar: v.avatar,
      status: v.status,
      label: tl(locale, EMPLOYEE_STATUS_LABEL[v.status]),
      // AC-API-03 — without the staff permission a caller learns only that there is an account, never which.
      has_account: v.accountId !== null,
      open_tasks: v.openTasks,
      running_tasks: v.runningTasks,
      current_task: current ? { id: current.code, title: current.title, status: current.state } : null,
      last_backup_at: iso(v.syncedAt),
      created_at: iso(v.createdAt),
      updated_at: iso(v.updatedAt),
      version: v.rev,
    };
    if (!staff) return base;
    const out = {
      ...base,
      account: v.accountAlias,
      account_trouble: v.accountTrouble,
      suggested_account: v.suggestion ? { alias: v.suggestion.alias, reason: v.suggestion.reason } : null,
      swap_mode: v.swapMode,
      auto_swap: v.autoSwap,
      files: v.fileCount,
      bytes: v.totalBytes,
      backup_error: v.syncError ? { message: tl(locale, v.syncError), at: iso(v.syncErrorAt) } : null,
      progress: v.progress ? { kind: v.progress.kind, step: v.progress.step ?? null, done: v.progress.done, total: v.progress.total } : null,
    };
    if (!full) return out;
    return {
      ...out,
      skills: this.d.employees.skills(v.id).map((s) => ({ dir: s.dir, name: s.name, description: s.description, path: s.path, files: s.files })),
      skipped_files: v.skipped.map((s) => ({ path: s.path, bytes: s.size, reason: s.reason, label: tl(locale, SKIP_REASON_LABEL[s.reason]) })),
    };
  }

  private fileItem(f: FileView) {
    return { path: f.path, bytes: f.size, sha256: f.sha256, group: f.group, editable: f.restorable };
  }

  private snapshotItem(s: SnapshotInfo, locale: Locale) {
    return { id: s.id, reason: tl(locale, s.reason), account: s.accountAlias, files: s.fileCount, bytes: s.totalBytes, created_at: iso(s.createdAt) };
  }

  private swapItem(s: Swap, locale: Locale) {
    return {
      id: s.id,
      from_account: s.fromAlias,
      to_account: s.toAlias,
      mode: s.mode,
      reason: s.reason,
      reason_label: tl(locale, SWAP_REASON_LABEL[s.reason]),
      status: s.state,
      label: tl(locale, SWAP_STATE_LABEL[s.state]),
      step: s.step,
      step_label: s.step >= 1 && s.step <= SWAP_STEPS.length ? tl(locale, SWAP_STEPS[s.step - 1]) : null,
      files_written: s.written,
      files_deleted: s.deleted,
      files_matched: s.matched,
      files_kept: s.kept,
      error: s.error ? { message: tl(locale, s.error), path: s.errorPath } : null,
      started_at: iso(s.startedAt),
      ended_at: iso(s.endedAt),
      undone_at: iso(s.undoneAt),
    };
  }

  private fileLinks(files: TaskFileView[], base: string, ctx: KeyCtx): ApiTaskFile[] {
    return files.map((f) => {
      const a = this.d.asset(f.id);
      const ok = !!a && !a.trashedAt && !a.missing;
      const l = ok ? this.d.assetLink(base, f.id, ctx.id) : null;
      return { asset_id: f.id, name: f.name, mime: f.mime, bytes: f.bytes, kind: f.kind, download_url: l?.url ?? null, download_expires_at: l ? new Date(l.expiresAt * 1000).toISOString() : null };
    });
  }

  private taskItem(t: Task, ctx: KeyCtx, locale: Locale): ApiTask {
    const out: ApiTask = {
      id: t.code,
      employee: { id: t.employeeId, handle: t.employeeHandle, name: t.employeeName },
      title: t.title,
      status: t.state,
      label: tl(locale, TASK_LABEL[t.state]),
      note: t.note ? tl(locale, t.note) : null,
      error: t.error ? { message: tl(locale, t.error) } : null,
      turn_count: t.turnCount,
      autonomous: !!t.autonomous,
      auto_reply_count: t.autoReplyCount ?? 0,
      given_by: t.ownerLabel,
      actions: [...taskActions(t.state)],
      created_at: iso(t.createdAt),
      updated_at: iso(t.updatedAt),
      started_at: iso(t.startedAt),
      ended_at: iso(t.endedAt),
      version: t.rev,
    };
    if (this.isStaff(ctx)) out.account = this.alias(t.accountId);
    return out;
  }

  private taskFull(d: TaskDetail, ctx: KeyCtx, base: string, locale: Locale): ApiTask {
    const staff = this.isStaff(ctx);
    const turns = d.turns.map((turn) => {
      const row: NonNullable<ApiTask["turns"]>[number] = {
        no: turn.no,
        message: turn.message,
        status: turn.state,
        new_conversation: turn.carried,
        error: turn.error ? tl(locale, turn.error) : null,
        created_at: iso(turn.createdAt),
        started_at: iso(turn.startedAt),
        ended_at: iso(turn.endedAt),
        origin: turn.origin ?? "user",
        answer: turn.answer ? { ...turn.answer, text: publicMuseText(turn.answer.text) } : null,
        files: this.fileLinks(turn.files, base, ctx),
      };
      if (staff) row.account = this.alias(turn.accountId);
      return row;
    });
    const last = turns[turns.length - 1];
    return {
      ...this.taskItem(d.task, ctx, locale),
      prompt: d.task.prompt,
      // What the newest message got back; null while that message is still waiting or running.
      result: last && last.status === "done" && last.answer ? { text: last.answer.text, truncated: last.answer.truncated, choices: last.answer.choices ?? [], files: last.files } : null,
      turns,
      events: d.events.map((e) => ({ at: iso(e.at), kind: e.kind, text: taskEventText(e.kind, e.data, locale, { showAccounts: staff }) })),
    };
  }

  private full(code: unknown, ctx: KeyCtx, base: string): ApiTask {
    return this.taskFull(this.d.tasks.detail(code, this.viewer(ctx)), ctx, base, apiLocale());
  }

  // ------------------------------------------------------------------ employees: read (scope read)
  listEmployees(ctx: KeyCtx) {
    this.need(ctx, "read");
    const staff = this.isStaff(ctx);
    const locale = apiLocale();
    const viewer = this.viewer(ctx);
    return { employees: this.d.employees.list().map((v) => this.employeeItem(v, staff, locale, false, viewer)) };
  }

  getEmployee(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "read");
    const id = this.employeeId(ref);
    return { employee: this.run(() => this.employeeItem(this.d.employees.get(id), this.isStaff(ctx), apiLocale(), true, this.viewer(ctx))) };
  }

  // ------------------------------------------------------------------ tasks
  /** AC-TSK-01, 07 — gives a task; the same `idem` with the same content returns the task it made the first time. */
  createTask(ctx: KeyCtx, raw: unknown, idem: string | null, base: string): { task: ApiTask; replayed: boolean } {
    this.need(ctx, "generate");
    const b = parseOrThrow(taskCreateSchema, raw);
    return this.run(() => {
      // A request that only repeats an earlier one adds nothing, so the ceiling is looked at for new tasks only.
      const before = this.d.tasks.openCountOf(ctx.id);
      const r = this.d.tasks.assignOnce({ employee: b.employee, prompt: b.prompt, title: b.title, autonomous: b.autonomous, by: this.giver(ctx), idempotencyKey: idem });
      if (!r.replayed && before + 1 > API_OPEN_TASKS_PER_KEY) {
        // Over the ceiling: the task just made is taken back before anything was sent for it.
        this.d.tasks.cancel(r.task.code, { by: this.giver(ctx), viewer: this.viewer(ctx) });
        this.d.tasks.remove(r.task.code, this.viewer(ctx));
        throw new ApiError(429, "queue_full", `Khoá này đã có ${API_OPEN_TASKS_PER_KEY} việc chưa xong — chờ bớt rồi giao tiếp`, { retryAfterS: 60 });
      }
      return { task: this.full(r.task.code, ctx, base), replayed: r.replayed };
    });
  }

  replyTask(ctx: KeyCtx, code: unknown, raw: unknown, base: string): { task: ApiTask } {
    this.need(ctx, "generate");
    const b = parseOrThrow(taskReplySchema, raw);
    return this.run(() => ({ task: this.full(this.d.tasks.reply(code, b.message, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code, ctx, base) }));
  }

  rerunTask(ctx: KeyCtx, code: unknown, base: string): { task: ApiTask } {
    this.need(ctx, "generate");
    return this.run(() => ({ task: this.full(this.d.tasks.rerun(code, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code, ctx, base) }));
  }

  cancelTask(ctx: KeyCtx, code: unknown, base: string): { task: ApiTask } {
    this.need(ctx, "generate");
    return this.run(() => ({ task: this.full(this.d.tasks.cancel(code, { by: this.giver(ctx), viewer: this.viewer(ctx) }).code, ctx, base) }));
  }

  getTask(ctx: KeyCtx, code: unknown, base: string): { task: ApiTask } {
    this.need(ctx, "read");
    return this.run(() => ({ task: this.full(code, ctx, base) }));
  }

  /**
   * AC-TSK-12 — answers as soon as the task has ended, or with the task as it is once `seconds` have passed (never an
   * error for running out of time). A caller that hangs up stops waiting at once.
   */
  async waitTask(ctx: KeyCtx, code: unknown, seconds: number, base: string, signal?: AbortSignal): Promise<{ task: ApiTask; timed_out: boolean }> {
    this.need(ctx, "read");
    const viewer = this.viewer(ctx);
    const first = this.run(() => this.d.tasks.get(code, viewer));
    if (!TASK_ENDED.has(first.state) && seconds > 0 && !signal?.aborted) {
      const mine = this.waitsByKey.get(ctx.id) ?? 0;
      if (mine >= TASK_WAITS_PER_KEY || this.waitsTotal >= TASK_WAITS_TOTAL) {
        throw new ApiError(429, "too_many_waits", `Tối đa ${TASK_WAITS_PER_KEY} lần chờ việc đồng thời mỗi khoá — gọi lại sau`, { retryAfterS: 2 });
      }
      this.waitsByKey.set(ctx.id, mine + 1);
      this.waitsTotal++;
      try {
        await this.d.tasks.wait(first.seq, seconds * 1000, viewer, signal);
      } finally {
        const left = (this.waitsByKey.get(ctx.id) ?? 1) - 1;
        if (left <= 0) this.waitsByKey.delete(ctx.id);
        else this.waitsByKey.set(ctx.id, left);
        this.waitsTotal--;
      }
    }
    // The task may have been deleted while it was waited for: that reads as “not found”, like any code that is gone.
    const task = this.run(() => this.full(first.code, ctx, base));
    return { task, timed_out: !TASK_ENDED.has(task.status) };
  }

  waitsInFlight(): number {
    return this.waitsTotal;
  }

  /** Newest first; `before` = the last code of the previous page. A key sees only the tasks it gave (AC-TSK-11). */
  listTasks(ctx: KeyCtx, q: { employee?: string | null; status?: string | null; before?: string | null; limit?: number | null }) {
    this.need(ctx, "read");
    if (q.status && !(TASK_STATES as readonly string[]).includes(q.status)) throw new ApiError(400, "invalid_request", `\`status\` chỉ nhận ${TASK_STATES.join(", ")}`);
    if (q.before && parseTaskCode(q.before) === null) throw new ApiError(400, "invalid_request", "`before` phải là một mã việc, ví dụ V-0012");
    // An employee that was deleted keeps its tasks; a name that never existed is an empty list, not an error.
    const limit = q.limit ?? API_LIST_DEFAULT;
    const locale = apiLocale();
    const rows = this.run(() => this.d.tasks.list({ employee: q.employee || undefined, states: q.status ? [q.status as TaskState] : undefined, before: q.before || undefined, limit: limit + 1 }, this.viewer(ctx)));
    const page = rows.slice(0, limit);
    return { tasks: page.map((t) => this.taskItem(t, ctx, locale)), next_before: rows.length > limit && page.length ? taskCode(page[page.length - 1].seq) : null };
  }

  // ------------------------------------------------------------------ files Muse returned (AC-TSK-03, 11)
  /** May this caller read the asset as a file of a task it can see? Its own jobs' outputs are checked elsewhere. */
  taskFileVisible(assetId: string, who: { id: string; scope: ApiScope }): boolean {
    const a = this.d.asset(assetId);
    if (!a?.jobId) return false;
    return this.d.tasks.taskOfJob(a.jobId, { keyId: who.id, staff: scopeAllows(who.scope, "staff") }) !== null;
  }

  // ------------------------------------------------------------------ employees: managing (scope staff)
  async createEmployee(ctx: KeyCtx, raw: unknown) {
    this.need(ctx, "staff");
    const b = parseOrThrow(employeeCreateSchema, raw);
    const input = { name: b.name, handle: b.handle, description: b.description, avatar: b.avatar, swapMode: b.swap_mode, autoSwap: b.auto_swap };
    const v = await this.runAsync(async () => (b.account === undefined ? this.d.employees.create(input) : this.d.employees.createFromAccount({ ...input, accountId: this.accountId(b.account) })));
    return { employee: this.employeeItem(v, true, apiLocale(), true) };
  }

  updateEmployee(ctx: KeyCtx, ref: unknown, raw: unknown) {
    this.need(ctx, "staff");
    const b = parseOrThrow(employeeUpdateSchema, raw);
    const id = this.employeeId(ref);
    const v = this.run(() => this.d.employees.update(id, { name: b.name, handle: b.handle, description: b.description, avatar: b.avatar, swapMode: b.swap_mode, autoSwap: b.auto_swap }));
    return { employee: this.employeeItem(v, true, apiLocale(), true) };
  }

  deleteEmployee(ctx: KeyCtx, ref: unknown, confirmName: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    this.run(() => this.d.employees.remove(id, confirmName));
    return { deleted: true, id };
  }

  async syncEmployee(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const r = await this.runAsync(() => this.d.employees.sync(id));
    return { changed: r.changed, changed_files: r.changedFiles, files: r.files, files_read: r.read, snapshot_id: r.snapshotId, employee: this.employeeItem(this.d.employees.get(id), true, apiLocale()) };
  }

  listFiles(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    return { files: this.run(() => this.d.employees.files(id)).map((f) => this.fileItem(f)) };
  }

  /** The stored bytes of one profile file (AC-API-03: staff only). */
  readFile(ctx: KeyCtx, ref: unknown, path: unknown): { path: string; bytes: Buffer; sha256: string; size: number } {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    if (typeof path !== "string" || !path) throw new ApiError(400, "invalid_request", "Thiếu đường dẫn tệp");
    return this.run(() => this.d.employees.readFile(id, path));
  }

  async writeFile(ctx: KeyCtx, ref: unknown, path: unknown, bytes: Uint8Array) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const f = await this.runAsync(() => this.d.employees.writeFile(id, path, bytes));
    return { file: this.fileItem(f) };
  }

  listSnapshots(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const locale = apiLocale();
    return { snapshots: this.run(() => this.d.employees.snapshots(id)).map((s) => this.snapshotItem(s, locale)) };
  }

  async restore(ctx: KeyCtx, ref: unknown, snapshotId: string) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const v = await this.runAsync(() => this.d.employees.restore(id, snapshotId));
    return { employee: this.employeeItem(v, true, apiLocale(), true) };
  }

  // ------------------------------------------------------------------ accounts (scope staff)
  /** An account a caller named by alias (as the app shows it) or id. */
  private accountId(ref: string): string {
    const want = ref.trim();
    const all = this.d.accounts();
    const key = want.toLocaleLowerCase("vi");
    const a = all.find((x) => x.id === want) ?? all.find((x) => x.alias.toLocaleLowerCase("vi") === key);
    if (!a) throw new ApiError(404, "not_found", "Không còn tài khoản này");
    return a.id;
  }

  listAccounts(ctx: KeyCtx) {
    this.need(ctx, "staff");
    return {
      accounts: this.d.accounts().map((a) => {
        const owner = this.d.employees.ownerOf(a.id);
        return {
          id: a.id,
          alias: a.alias,
          group: ACCOUNT_GROUP[a.state],
          state: a.state,
          employee: owner ? { id: owner.id, handle: owner.handle, name: owner.name } : null,
          // An employee can be moved here: ready and working for nobody (AC-SWP-06).
          available: !owner && a.state === "ready",
          // AC-ROT-01…03 — takes automatic image/video work: every loose account, an attached one only when ticked.
          media_rotation: !owner || a.mediaWhenStaffed,
          media_when_staffed: a.mediaWhenStaffed,
          max_concurrent: a.maxConcurrent,
        };
      }),
    };
  }

  /** Attaches the first account or moves to another one. A change that started returns its record, also when it failed. */
  async setAccount(ctx: KeyCtx, ref: unknown, raw: unknown) {
    this.need(ctx, "staff");
    const b = parseOrThrow(setAccountSchema, raw);
    const id = this.employeeId(ref);
    const to = this.accountId(b.account);
    const swap = await this.runAsync(() => this.d.employees.swap(id, to, { mode: b.mode as ApplyMode | undefined }));
    return this.swapResult(swap);
  }

  async detachAccount(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const v = await this.runAsync(() => this.d.employees.detach(id));
    return { employee: this.employeeItem(v, true, apiLocale(), true) };
  }

  listSwaps(ctx: KeyCtx, ref: unknown) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    const locale = apiLocale();
    return { swaps: this.run(() => this.d.employees.swaps(id)).map((s) => this.swapItem(s, locale)) };
  }

  /** A change of account of this employee, or 404 — a swap id never reaches another employee's record. */
  private ownSwap(employeeId: string, swapId: string): void {
    if (!this.d.employees.swaps(employeeId).some((s) => s.id === swapId)) throw new ApiError(404, "not_found", "Không còn lần đổi tài khoản này");
  }

  async retrySwap(ctx: KeyCtx, ref: unknown, swapId: string) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    this.run(() => this.ownSwap(id, swapId));
    return this.swapResult(await this.runAsync(() => this.d.employees.retrySwap(swapId)));
  }

  async undoSwap(ctx: KeyCtx, ref: unknown, swapId: string) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    this.run(() => this.ownSwap(id, swapId));
    return this.swapResult(await this.runAsync(() => this.d.employees.undoSwap(swapId)));
  }

  private swapResult(swap: Swap) {
    const locale = apiLocale();
    return { swap: this.swapItem(swap, locale), employee: this.employeeItem(this.d.employees.get(swap.employeeId), true, locale) };
  }

  // ------------------------------------------------------------------ ZIP (scope staff)
  async exportZip(ctx: KeyCtx, ref: unknown, snapshotId: string | null) {
    this.need(ctx, "staff");
    return this.zipOf(this.employeeId(ref), snapshotId);
  }

  private async zipOf(id: string, snapshotId: string | null) {
    const r = await this.runAsync(() => this.d.employees.exportZip(id, { snapshotId }));
    return { fileName: r.fileName, bytes: r.bytes, files: r.files, ageMs: r.ageMs };
  }

  /** What a signed export link signs: the employee and the snapshot, so a link to one never opens another. */
  private exportResource(employeeId: string, snapshotId: string | null): string {
    return `employee-export\n${employeeId}\n${snapshotId ?? ""}`;
  }

  /** A link that downloads the ZIP without the key, for ten minutes (spec §2.6). */
  exportLink(ctx: KeyCtx, ref: unknown, snapshotId: string | null, base: string) {
    this.need(ctx, "staff");
    const id = this.employeeId(ref);
    if (snapshotId) this.run(() => this.d.employees.snapshot(id, snapshotId));
    const exp = Math.floor(this.d.now() / 1000) + EXPORT_LINK_TTL_S;
    const sig = downloadSignature(this.d.signingSecret(), this.exportResource(id, snapshotId), ctx.id, exp);
    const snap = snapshotId ? `&snapshot=${encodeURIComponent(snapshotId)}` : "";
    const e = this.d.employees.get(id);
    return {
      download_url: `${base}/v1/employees/${encodeURIComponent(id)}/export?exp=${exp}&kid=${encodeURIComponent(ctx.id)}&sig=${sig}${snap}`,
      download_expires_at: new Date(exp * 1000).toISOString(),
      employee: { id: e.id, handle: e.handle, name: e.name },
      files: snapshotId ? this.d.employees.snapshot(id, snapshotId).fileCount : e.fileCount,
    };
  }

  /**
   * Whose signed link this is: the signature must be ours and unexpired, and whoever got it must still hold `staff`.
   * Nothing is read or packed here — the caller counts the download against that key first, then asks for the ZIP.
   */
  verifyExportLink(employeeId: string, q: { exp: string | null; kid: string | null; sig: string | null; snapshot: string | null }): { keyId: string; snapshotId: string | null } {
    const bad = () => new ApiError(403, "download_expired", "Link tải sai hoặc đã hết hạn — xin link mới");
    if (!q.exp || !q.kid || !q.sig || !/^\d{1,12}$/.test(q.exp)) throw bad();
    const subject = this.d.subject(q.kid);
    if (!subject || !scopeAllows(subject.scope, "staff")) throw bad();
    const snapshotId = q.snapshot || null;
    if (!verifyDownloadSignature(this.d.signingSecret(), this.exportResource(employeeId, snapshotId), q.kid, Number(q.exp), q.sig, Math.floor(this.d.now() / 1000), EXPORT_LINK_TTL_S)) throw bad();
    return { keyId: q.kid, snapshotId };
  }

  /** The ZIP behind a link `verifyExportLink` accepted. */
  exportSigned(employeeId: string, snapshotId: string | null) {
    return this.zipOf(employeeId, snapshotId);
  }

  importZip(ctx: KeyCtx, zip: Uint8Array, name?: string | null) {
    this.need(ctx, "staff");
    const v = this.run(() => this.d.employees.importZip(zip, name ? { name } : {}));
    return { employee: this.employeeItem(v, true, apiLocale(), true) };
  }
}
