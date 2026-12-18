import type { ApplyMode, FileRef, LocalEntry, SkippedFile } from "./plan";
import type { SwapTrigger } from "./accounts";
import type { EmployeeStatus } from "./status";
import type { TaskEventData, TaskEventKind, TaskState } from "./tasks";

// Build 4.0 spec §1 — the records of “Nhân viên Muse” as main stores them and the renderer/API read them.
// No Electron or Node imports: shared by main, renderer and tests.

/** An employee: an identity with its own memory, attached to at most one Muse account at a time. */
export interface Employee {
  /** `em_<uuid>` — never reused. */
  id: string;
  name: string;
  /** What agents call it: lower-case, unaccented, unique. */
  handle: string;
  description: string;
  avatar: number;
  /** The Muse account it works on now; null = needs an account. One account belongs to one employee (store index). */
  accountId: string | null;
  /** How a change of account loads the profile unless the caller says otherwise. */
  swapMode: ApplyMode;
  /** AC-SWP-10 — pick a loose account by itself when the account must sign in again or ran out of quota. Off by default. */
  autoSwap: boolean;
  /** When the stored copy last matched Muse (or was last edited, for an employee without an account). */
  syncedAt: number | null;
  /** Why the last backup did not finish (Vietnamese source text), cleared by the next one that does. */
  syncError: string | null;
  syncErrorAt: number | null;
  /** Files on Muse that are too large to back up (listed as “bỏ qua (quá lớn)”). */
  skipped: SkippedFile[];
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export type SnapshotKind = "profile" | "account_backup";

/** Why a snapshot was taken (Vietnamese source text, translated when shown). */
export const SNAPSHOT_REASON = {
  adopted: "Nhận từ tài khoản",
  sync: "Sao lưu",
  edit: "Sửa tệp",
  imported: "Nhập từ ZIP",
  beforeRestore: "Trước khi khôi phục",
  restored: "Khôi phục bản sao lưu",
  beforeSwap: "Trước khi đổi tài khoản",
  destBackup: "Tài khoản đích trước khi nạp",
  afterSwap: "Sau khi đổi tài khoản",
  detached: "Trước khi gỡ tài khoản",
  beforeExport: "Trước khi xuất ZIP",
} as const;

/** The files of an employee (or of an account about to be loaded) at one moment. */
export interface Snapshot {
  id: string;
  employeeId: string;
  /** `profile` = the employee's own files; `account_backup` = what a destination account held before a load (step ②). */
  kind: SnapshotKind;
  reason: string;
  accountId: string | null;
  accountAlias: string | null;
  files: FileRef[];
  /** Folders seen on the account (`account_backup` only): what an undo may leave in place. */
  dirs: string[];
  /** Files that were too large to back up — never overwritten or deleted by a load. */
  skipped: SkippedFile[];
  fileCount: number;
  totalBytes: number;
  /** Set when a change of account depends on this snapshot: it is never pruned. */
  swapId: string | null;
  createdAt: number;
}

/** A snapshot without its file list (lists, API). */
export type SnapshotInfo = Omit<Snapshot, "files" | "dirs" | "skipped">;

export type SwapState = "running" | "done" | "failed" | "undone";
export type SwapReason = "manual" | "needs_login" | "limit_reached" | "attach";
export const SWAP_REASON_LABEL: Record<SwapReason, string> = {
  manual: "Tự tay",
  needs_login: "Thoát đăng nhập",
  limit_reached: "Hết lượt",
  attach: "Gắn tài khoản",
};
export const SWAP_STATE_LABEL: Record<SwapState, string> = {
  running: "Đang đổi",
  done: "Xong",
  failed: "Lỗi",
  undone: "Đã hoàn tác",
};

/** The seven steps of a change of account, in order (spec §2.3). */
export const SWAP_STEPS = ["Sao lưu tài khoản cũ", "Sao lưu tài khoản đích", "Lập kế hoạch", "Ghi tệp", "Đọc lại và so băm", "Gắn nhân viên", "Ghi lịch sử"] as const;

export interface Swap {
  id: string;
  employeeId: string;
  fromAccountId: string | null;
  fromAlias: string | null;
  toAccountId: string;
  toAlias: string;
  mode: ApplyMode;
  reason: SwapReason;
  state: SwapState;
  /** 1–7 while running or where it stopped; 7 when done. */
  step: number;
  /** The employee's files that were loaded. */
  sourceSnapshotId: string | null;
  /** How old the employee's copy was when the old account could not be read one last time (null = read just now). */
  sourceAgeMs: number | null;
  /** The destination's own files before the load (step ②) — what “Hoàn tác” restores. */
  destSnapshotId: string | null;
  written: number;
  deleted: number;
  matched: number;
  kept: number;
  /** Vietnamese source text. */
  error: string | null;
  errorPath: string | null;
  startedAt: number;
  endedAt: number | null;
  undoneAt: number | null;
  rev: number;
}

export type TurnState = "queued" | "running" | "done" | "failed" | "cancelled";

/** One message of a task and its run: an ordinary “Hỏi đáp” job on the employee's account. */
export interface TaskTurn {
  no: number;
  origin?: "user" | "autonomous";
  /** What was asked in this turn (the first turn's message is the task's request). */
  message: string;
  state: TurnState;
  /** The chat job that runs it; null until it starts. */
  jobId: string | null;
  accountId: string | null;
  /** The message opened a new Muse conversation carrying an app-made summary (AC-TSK-08). */
  carried: boolean;
  /** Vietnamese source text. */
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

export interface Task {
  /** The number behind the code: `V-0001` is seq 1. Never reused. */
  seq: number;
  code: string;
  employeeId: string;
  /** Kept on the task so history survives a rename or a deletion (AC-EMP-05). */
  employeeName: string;
  employeeHandle: string;
  title: string;
  /** The first request. */
  prompt: string;
  state: TaskState;
  /** Who gave the task: an API key / connected app id, or null = in the app. */
  ownerId: string | null;
  /** Its name at the time (shown in the log). */
  ownerLabel: string | null;
  turnCount: number;
  autonomous?: boolean;
  autoReplyCount?: number;
  /** The account its conversation lives on. */
  accountId: string | null;
  /** App conversation handle (never Muse's own id). */
  conversationId: string | null;
  /** The chat job of the newest turn. */
  jobId: string | null;
  /** Vietnamese source text. */
  error: string | null;
  /** Vietnamese source text: why it waits. */
  note: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  rev: number;
}

export interface TaskEvent {
  id: number;
  taskSeq: number;
  at: number;
  kind: TaskEventKind;
  data: TaskEventData;
}

export interface EmployeeProgress {
  kind: "sync" | "swap";
  /** Step of a change of account (1–7); absent for a backup. */
  step?: number;
  done: number;
  total: number;
}

/** What the renderer and `read` callers get for an employee: derived state included, account name included (app/staff only). */
export interface EmployeeView extends Employee {
  status: EmployeeStatus;
  accountAlias: string | null;
  fileCount: number;
  totalBytes: number;
  /** The task being worked on — the earliest one when several run at once — or the first in line. */
  currentTask: { code: string; title: string; state: TaskState } | null;
  /** Tasks not ended: running, waiting their turn or waiting for an account. */
  openTasks: number;
  /** Of those, the ones running right now (AC-TSK-02: an employee works on many at once). */
  runningTasks: number;
  /** Why its own account cannot take work now (must sign in again, out of quota); null when it can or there is none. */
  accountTrouble: SwapTrigger | null;
  /** A backup or a change of account in flight: how far it is. */
  progress: EmployeeProgress | null;
  /** AC-SWP-09 — a loose account the employee could move to now, when its own account must sign in again or ran out. */
  suggestion: { reason: SwapReason; accountId: string; alias: string } | null;
}

export type { ApplyMode, FileRef, LocalEntry, SkippedFile };
