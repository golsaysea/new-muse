import fs from "node:fs";
import {
  CARD_CHARS,
  CARD_FILES,
  checkProfileOp,
  parseTaskCode,
  PROFILE_TOTAL_MAX,
  profileGroup,
  type ApplyMode,
  type CrossMode,
  type EmployeeDetail,
  type ExportSaved,
  type FileText,
  type FileView,
  type GroupMode,
  type GroupPostAction,
  type GroupScope,
  type ProfileCard,
  type TaskPage,
  type TaskState,
} from "../../shared/employee";
import { CommandError } from "../commandError";
import type { Staff } from "./wire";

// Build 4.0 P8 — what the app window asks of the employee and task services (S1–S6). Every command arrives through
// the IPC dispatcher, already checked against its schema; the rules themselves stay in the services, which the REST
// API, MCP and the command line call as well. The person at the app sees every task (APP_VIEWER) and gives tasks as
// “Trong app” (no giver).

export interface StaffShell {
  openFileDialog(kind: "employee"): Promise<string | null>;
  saveFileDialog(defaultName: string, ext: "zip"): Promise<string | null>;
}

/** A ZIP larger than a whole profile plus its packaging cannot be an employee package: refused before it is read. */
const ZIP_READ_MAX = PROFILE_TOTAL_MAX + 16 * 1024 * 1024;
const TASK_PAGE = 50;

/** UTF-8 text of a profile file, or null when the bytes are not text (kept and loaded as they are, never shown). */
export function profileText(bytes: Uint8Array): string | null {
  try {
    // The byte-order mark stays in the text, so saving an edited file does not silently drop it.
    const s = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return s.includes("\u0000") ? null : s;
  } catch {
    return null;
  }
}

/** The start of a text for a card: at most `max` characters, never half of a surrogate pair. */
export function cardText(text: string, max = CARD_CHARS): { text: string; truncated: boolean } {
  const head = [...text.slice(0, max * 2)];
  if (head.length <= max && text.length <= max * 2) return { text, truncated: false };
  return { text: head.slice(0, max).join(""), truncated: true };
}

type Args = Record<string, unknown> & { id: string };

export class StaffIpc {
  constructor(
    private readonly staff: Staff,
    private readonly sh: StaffShell,
  ) {}

  static handles(name: string): boolean {
    return name.startsWith("employee.") || name.startsWith("task.") || name.startsWith("group.");
  }

  private card(id: string, path: string, files: readonly FileView[]): ProfileCard {
    if (!files.some((f) => f.path === path)) return { path, exists: false, text: "", truncated: false };
    const text = profileText(this.staff.employees.readFile(id, path).bytes);
    return text === null ? { path, exists: true, text: "", truncated: false } : { path, exists: true, ...cardText(text) };
  }

  private detail(id: string): EmployeeDetail {
    const e = this.staff.employees;
    const files = e.files(id);
    return { employee: e.get(id), files, skills: e.skills(id), snapshots: e.snapshots(id), swaps: e.swaps(id), cards: CARD_FILES.map((p) => this.card(id, p, files)) };
  }

  private fileText(id: string, path: string): FileText {
    const f = this.staff.employees.readFile(id, path);
    return { path: f.path, size: f.size, sha256: f.sha256, group: profileGroup(f.path) ?? "memory", editable: checkProfileOp("write", f.path).ok, text: profileText(f.bytes) };
  }

  /**
   * S2c — the editor says which bytes it opened (`base`: their SHA-256, null = the file did not exist). When the copy
   * here has changed since (a backup brought in what Muse wrote meanwhile), the save is refused instead of putting
   * the older text over it. Absent = no check (a caller that does not edit an opened copy).
   */
  private unchangedSince(id: string, path: string, base: unknown): void {
    if (base === undefined) return;
    const now = this.staff.employees.files(id).find((f) => f.path === path)?.sha256 ?? null;
    if (now !== (base ?? null)) throw new CommandError("Tệp đã đổi từ lúc mở — tải lại bản mới rồi sửa tiếp", "conflict");
  }

  private async importZip(name: string | undefined): Promise<unknown> {
    const file = await this.sh.openFileDialog("employee");
    if (!file) return null;
    let bytes: Buffer;
    try {
      if (fs.statSync(file).size > ZIP_READ_MAX) throw new CommandError("Tệp ZIP lớn hơn giới hạn của hồ sơ", "limit");
      bytes = fs.readFileSync(file);
    } catch (e) {
      if (e instanceof CommandError) throw e;
      throw new CommandError("Không đọc được tệp ZIP đã chọn", "invalid");
    }
    return this.staff.employees.importZip(bytes, name?.trim() ? { name } : {});
  }

  private async exportZip(id: string, snapshotId: string | null): Promise<ExportSaved> {
    const r = await this.staff.employees.exportZip(id, { snapshotId });
    const file = await this.sh.saveFileDialog(r.fileName, "zip");
    if (!file) return { saved: false, fileName: r.fileName, files: r.files, ageMs: r.ageMs };
    try {
      fs.writeFileSync(file, r.bytes);
    } catch {
      throw new CommandError("Không ghi được tệp ZIP vào thư mục đã chọn", "io");
    }
    return { saved: true, fileName: r.fileName, files: r.files, ageMs: r.ageMs };
  }

  /** AC-SWP-08 — “Làm sạch rồi nạp” deletes files on the destination: the caller must have typed that account's name. */
  private async swap(a: Args): Promise<unknown> {
    const e = this.staff.employees;
    const to = String(a.toAccountId);
    const mode = (a.mode as ApplyMode | undefined) ?? e.get(a.id).swapMode;
    if (mode === "clean") {
      const preview = await e.previewSwap(a.id, to, mode);
      if (typeof a.confirmAlias !== "string" || a.confirmAlias.trim() !== preview.toAlias) throw new CommandError("Gõ đúng tên tài khoản đích để xác nhận làm sạch", "confirm");
    }
    return e.swap(a.id, to, { mode });
  }

  private tasks(a: Args): TaskPage {
    const t = this.staff.tasks;
    if (typeof a.code === "string" && a.code.trim()) {
      // “Tìm theo mã” (S5): one task or nothing; a code that is not a task code finds nothing.
      const seq = parseTaskCode(a.code) ?? (/^\d{1,9}$/.test(a.code.trim()) ? Number(a.code.trim()) : null);
      if (seq === null || seq < 1) return { items: [], next: null };
      try {
        return { items: [t.get(seq)], next: null };
      } catch {
        return { items: [], next: null };
      }
    }
    const limit = typeof a.limit === "number" ? a.limit : TASK_PAGE;
    const items = t.list({ employee: a.employee, states: a.states as TaskState[] | undefined, before: a.before, limit: limit + 1 });
    const more = items.length > limit;
    const page = more ? items.slice(0, limit) : items;
    return { items: page, next: more ? page[page.length - 1].code : null };
  }

  async run(name: string, a: Args): Promise<unknown> {
    const e = this.staff.employees;
    const t = this.staff.tasks;
    switch (name) {
      case "employee.detail":
        return this.detail(a.id);
      case "employee.create": {
        const input = { name: a.name, description: a.description, avatar: a.avatar };
        return typeof a.accountId === "string" && a.accountId ? e.createFromAccount({ ...input, accountId: a.accountId }) : e.create(input);
      }
      case "employee.importZip":
        return this.importZip(a.name as string | undefined);
      case "employee.update": {
        const { id, ...patch } = a;
        return e.update(id, patch);
      }
      case "employee.remove":
        e.remove(a.id, a.confirmName);
        return null;
      case "employee.forceRemove":
        e.forceRemove(a.id);
        return null;
      case "employee.detach":
        return e.detach(a.id);
      case "employee.forceDetach":
        return e.forceDetach(a.id);
      case "employee.sync":
        return e.sync(a.id);
      case "employee.readFile":
        return this.fileText(a.id, String(a.path));
      case "employee.writeFile":
        this.unchangedSince(a.id, String(a.path), a.baseSha256);
        return e.writeFile(a.id, a.path, Buffer.from(String(a.text), "utf8"));
      case "employee.restore":
        return e.restore(a.id, String(a.snapshotId));
      case "employee.exportZip":
        return this.exportZip(a.id, typeof a.snapshotId === "string" ? a.snapshotId : null);
      case "employee.previewSwap":
        return e.previewSwap(a.id, String(a.toAccountId), a.mode as ApplyMode | undefined);
      case "employee.swap":
        return this.swap(a);
      case "employee.retrySwap":
        return e.retrySwap(String(a.swapId));
      case "employee.undoSwap":
        return e.undoSwap(String(a.swapId));
      case "task.list":
        return this.tasks(a);
      case "task.detail":
        return t.detail(a.code);
      case "task.assign":
        // The window's request id makes a double click (or a retry after a lost answer) one task, not two (AC-TSK-07).
        return t.assignOnce({
          employee: a.employee,
          prompt: a.prompt,
          title: a.title,
          autonomous: a.autonomous,
          referenceIds: Array.isArray(a.referenceIds) ? (a.referenceIds as string[]) : undefined,
          by: null,
          idempotencyKey: String(a.clientRequestId),
        }).task;
      case "task.reply":
        return t.reply(a.code, a.message, {
          referenceIds: Array.isArray(a.referenceIds) ? (a.referenceIds as string[]) : undefined,
        });
      case "task.rerun":
        return t.rerun(a.code);
      case "task.cancel":
        return t.cancel(a.code);
      case "task.remove":
        t.remove(a.code);
        return null;
      case "group.create":
        return this.mustGroups().createGroup({
          name: a.name,
          description: a.description,
          leaderId: a.leaderId as string | null | undefined,
          memberIds: a.memberIds as string[] | undefined,
          sharedNotes: a.sharedNotes,
        });
      case "group.update":
        return this.mustGroups().updateGroup(a.id, {
          name: a.name,
          description: a.description,
          leaderId: a.leaderId as string | null | undefined,
          memberIds: a.memberIds as string[] | undefined,
          sharedNotes: a.sharedNotes,
        });
      case "group.remove":
        this.mustGroups().removeGroup(a.id);
        return null;
      case "group.syncLearning":
        return this.mustGroups().syncLearning(a.id, a.notes);
      case "group.syncSessionMemory":
        return this.mustGroups().syncSessionMemory(
          String(a.sessionId),
          typeof a.groupId === "string" ? a.groupId : undefined,
        );
      case "group.sessionList":
        return this.mustGroups().listSessions(typeof a.groupId === "string" ? a.groupId : undefined);
      case "group.sessionDetail":
        return this.mustGroups().sessionDetail(a.id);
      case "group.sessionCreate":
        return this.mustGroups().createSession({
          title: a.title,
          scope: a.scope as GroupScope,
          mode: a.mode as GroupMode,
          crossMode: a.crossMode as CrossMode | undefined,
          groupIds: a.groupIds as string[],
          primaryGroupId: a.primaryGroupId as string | null | undefined,
          goal: a.goal,
          maxRounds: a.maxRounds,
          startNow: typeof a.startNow === "boolean" ? a.startNow : undefined,
          initialAction: a.initialAction === "all" ? "all" : undefined,
          referenceIds: Array.isArray(a.referenceIds) ? (a.referenceIds as string[]) : undefined,
        });
      case "group.sessionStart":
        return this.mustGroups().startSession(a.id, {
          maxRounds: typeof a.maxRounds === "number" ? a.maxRounds : undefined,
          targetEmployeeId: a.targetEmployeeId as string | null | undefined,
        });
      case "group.sessionPause":
        return this.mustGroups().pauseSession(a.id, { cancelActive: typeof a.cancelActive === "boolean" ? a.cancelActive : undefined });
      case "group.sessionPost":
        return this.mustGroups().postMessage(a.id, a.content, {
          action: a.action as GroupPostAction | undefined,
          targetEmployeeId: a.targetEmployeeId as string | null | undefined,
          relayRounds: typeof a.relayRounds === "number" ? a.relayRounds : undefined,
          autonomous: typeof a.autonomous === "boolean" ? a.autonomous : undefined,
          referenceIds: Array.isArray(a.referenceIds) ? (a.referenceIds as string[]) : undefined,
        });
      case "group.approvePending":
        return this.mustGroups().approvePendingForGroup(
          String(a.groupId),
          typeof a.replyText === "string" ? a.replyText : undefined,
        );
      case "group.sessionRemove":
        this.mustGroups().deleteSession(a.id);
        return null;
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }

  private mustGroups() {
    if (!this.staff.groups) throw new CommandError("Nhóm nhân viên chưa sẵn sàng", "unavailable");
    return this.staff.groups;
  }
}
