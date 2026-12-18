import type { AssetKind, JobState } from "../types";
import type { ApplyMode, SkippedFile } from "./plan";
import type { ProfileGroup } from "./scope";
import type { SkillInfo } from "./skills";
import type { EmployeeView, SnapshotInfo, Swap, Task, TaskEvent, TaskTurn } from "./types";

// Build 4.0 — what the services hand to a reader (the window, REST, MCP). Shapes only, shared by main and renderer.

export interface FileView {
  path: string;
  size: number;
  sha256: string;
  group: ProfileGroup;
  /** false = backed up only (settings): shown, never edited or loaded. */
  restorable: boolean;
}

export interface SwapPreview {
  toAccountId: string;
  toAlias: string;
  mode: ApplyMode;
  /** Files that will be written / deleted / are already identical / stay as they are on the destination. */
  written: number;
  deleted: number;
  matched: number;
  kept: number;
  /** The files “Làm sạch rồi nạp” would delete (AC-SWP-08 shows how many). */
  deletePaths: string[];
  /** Files on the destination that cannot be backed up and are therefore left alone. */
  skipped: SkippedFile[];
}

export interface TaskFileView {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: AssetKind;
}
export interface TaskTurnView extends TaskTurn {
  /** Muse's answer as stored with the job (≤ 1 MiB; the whole text is among the files when cut). */
  answer: { text: string; truncated: boolean; choices?: import("../museChoices").MuseChoice[] } | null;
  files: TaskFileView[];
  jobState: JobState | null;
}
export interface TaskDetail {
  task: Task;
  turns: TaskTurnView[];
  events: TaskEvent[];
}

// ---------------------------------------------------------------- the window (S1–S6)

/** How much of a home file a card on the employee page shows (S2a). */
export const CARD_CHARS = 1200;
/** The three cards of the employee page, in order. */
export const CARD_FILES = ["IDENTITY.md", "SOUL.md", "MEMORY.md"] as const;

export interface ProfileCard {
  path: string;
  /** false = the profile has no such file yet. */
  exists: boolean;
  /** The first CARD_CHARS characters; empty when the file is missing or is not text. */
  text: string;
  truncated: boolean;
}

/** Everything the employee page shows at once (AC-UI-02). */
export interface EmployeeDetail {
  employee: EmployeeView;
  files: FileView[];
  skills: SkillInfo[];
  snapshots: SnapshotInfo[];
  swaps: Swap[];
  cards: ProfileCard[];
}

/** One profile file opened in the window (S2c). */
export interface FileText {
  path: string;
  size: number;
  sha256: string;
  group: ProfileGroup;
  /** May be changed from the app (AC-PRF-11: never a settings file). */
  editable: boolean;
  /** null = the bytes are not UTF-8 text: backed up and loaded, never shown or edited here. */
  text: string | null;
}

/** A page of tasks, newest first (S5). */
export interface TaskPage {
  items: Task[];
  /** The code to pass as `before` for the next page; null = no more. */
  next: string | null;
}

/** Where an exported ZIP went (S2). */
export interface ExportSaved {
  saved: boolean;
  fileName: string;
  files: number;
  /** How old the exported copy is when the account could not be read one last time; null = read just now. */
  ageMs: number | null;
}
