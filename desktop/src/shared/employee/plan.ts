import { formatNumber } from "../format";
import { comparePaths, dirOf, HOME_FILES, inProfile, isDeletable, isRestorable, parentDirs, PROFILE_FILE_MAX, PROFILE_FILES_MAX, PROFILE_TOTAL_MAX, profileGroup } from "./scope";

// Build 4.0 — what a sync reads and what a change of account writes, decided before anything is sent to Muse. Pure:
// the main process executes these plans step by step and verifies every byte it wrote (rules.md §3, §4).

/** A file as the app knows it: where it is and what its bytes are. */
export interface FileRef {
  path: string;
  sha256: string;
  size: number;
}

/** A file as Muse lists it. `mtime` is whatever Muse reports for "modified", null when it reports none. */
export interface RemoteEntry {
  path: string;
  size: number;
  mtime: number | null;
}

/** The app's copy of a file, with the listing it was read under. */
export interface LocalEntry extends FileRef {
  mtime: number | null;
}

export interface SkippedFile {
  path: string;
  size: number;
  /** `bad_name`: Muse lists a name the app cannot address safely (a control character or `\`), so it is not read. */
  reason: "too_large" | "bad_name";
}
export const SKIP_REASON_LABEL: Record<SkippedFile["reason"], string> = { too_large: "Bỏ qua (quá lớn)", bad_name: "Bỏ qua (tên tệp lạ)" };

export type SyncPlan =
  | {
      ok: true;
      /** Read these, in this order (home files first). */
      read: RemoteEntry[];
      /** Unchanged since the last sync: the stored copy stands. */
      keep: LocalEntry[];
      /** In the stored copy, no longer on Muse. */
      removed: string[];
      /** On Muse but not backed up (AC: listed as "bỏ qua (quá lớn)"). */
      skipped: SkippedFile[];
    }
  | { ok: false; reason: string };

const HOME_ORDER = new Map<string, number>(HOME_FILES.map((f, i) => [f, i]));
const GROUP_ORDER = { home: 0, memory: 1, skills: 2, config: 3 } as const;

/** Home files in their fixed order, then memory, skills and settings, each by path. */
export function compareProfilePaths(a: string, b: string): number {
  const ga = profileGroup(a);
  const gb = profileGroup(b);
  const oa = ga ? GROUP_ORDER[ga] : 9;
  const ob = gb ? GROUP_ORDER[gb] : 9;
  if (oa !== ob) return oa - ob;
  if (ga === "home" && gb === "home") return HOME_ORDER.get(a)! - HOME_ORDER.get(b)!;
  return comparePaths(a, b);
}

/**
 * AC-PRF-03/04 — what a sync has to read. Home files are always read (eight small files, and the only way to be
 * sure of the identity); every other file only when Muse lists a different size or modified time than the stored copy
 * was read under, because Muse keeps no hashes for `memory/**`. Files outside the profile are ignored, files above
 * 4 MiB are skipped and reported, and a profile above 2 000 files or 64 MiB stops the sync before a single read.
 */
export function planSync(remote: readonly RemoteEntry[], local: readonly LocalEntry[]): SyncPlan {
  const seen = new Set<string>();
  const inScope: RemoteEntry[] = [];
  const skipped: SkippedFile[] = [];
  let total = 0;
  for (const r of remote) {
    if (!inProfile(r.path) || seen.has(r.path)) continue;
    seen.add(r.path);
    if (!Number.isFinite(r.size) || r.size < 0) return { ok: false, reason: "Muse trả lời khác dự kiến" };
    if (r.size > PROFILE_FILE_MAX) {
      skipped.push({ path: r.path, size: r.size, reason: "too_large" });
      continue;
    }
    inScope.push(r);
    total += r.size;
  }
  if (inScope.length > PROFILE_FILES_MAX) return { ok: false, reason: `Hồ sơ có ${formatNumber(inScope.length)} tệp — tối đa ${formatNumber(PROFILE_FILES_MAX)}` };
  if (total > PROFILE_TOTAL_MAX) return { ok: false, reason: `Hồ sơ nặng ${Math.ceil(total / 1024 / 1024)} MB — tối đa ${PROFILE_TOTAL_MAX / 1024 / 1024} MB` };
  const have = new Map(local.map((l) => [l.path, l]));
  const read: RemoteEntry[] = [];
  const keep: LocalEntry[] = [];
  for (const r of inScope) {
    const l = have.get(r.path);
    const unchanged = !!l && profileGroup(r.path) !== "home" && r.mtime !== null && l.mtime === r.mtime && l.size === r.size;
    if (unchanged) keep.push(l!);
    else read.push(r);
  }
  read.sort((a, b) => compareProfilePaths(a.path, b.path));
  keep.sort((a, b) => compareProfilePaths(a.path, b.path));
  // A skipped file is still on Muse: its old copy (from when it was small enough) is not reported as removed, but it
  // is no longer current either — it stays only in earlier snapshots.
  const removed = local.filter((l) => !seen.has(l.path)).map((l) => l.path).sort(compareProfilePaths);
  skipped.sort((a, b) => compareProfilePaths(a.path, b.path));
  return { ok: true, read, keep, removed, skipped };
}

/** The stored copy after a sync: what was kept plus what was read, in display order. */
export function mergeSync(keep: readonly LocalEntry[], fresh: readonly LocalEntry[]): LocalEntry[] {
  const out = new Map<string, LocalEntry>();
  for (const k of keep) out.set(k.path, k);
  for (const f of fresh) out.set(f.path, f);
  return [...out.values()].sort((a, b) => compareProfilePaths(a.path, b.path));
}

/** Two file sets hold the same bytes under the same paths (a sync that changed nothing makes no snapshot). */
export function sameFiles(a: readonly FileRef[], b: readonly FileRef[]): boolean {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((f) => [f.path, f.sha256]));
  return b.every((f) => m.get(f.path) === f.sha256);
}

export interface FileDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

export function diffFiles(before: readonly FileRef[], after: readonly FileRef[]): FileDiff {
  const b = new Map(before.map((f) => [f.path, f.sha256]));
  const a = new Map(after.map((f) => [f.path, f.sha256]));
  const added: string[] = [];
  const changed: string[] = [];
  for (const [p, h] of a) {
    if (!b.has(p)) added.push(p);
    else if (b.get(p) !== h) changed.push(p);
  }
  const removed = [...b.keys()].filter((p) => !a.has(p));
  return { added: added.sort(compareProfilePaths), changed: changed.sort(compareProfilePaths), removed: removed.sort(compareProfilePaths) };
}

// ---------------------------------------------------------------- loading a profile onto an account

/** “Nạp thêm” keeps what the account has; “Làm sạch rồi nạp” makes the memory and skills folders equal the profile. */
export type ApplyMode = "merge" | "clean";
export const APPLY_MODES: readonly ApplyMode[] = ["merge", "clean"];
export const APPLY_MODE_LABEL: Record<ApplyMode, string> = { merge: "Nạp thêm", clean: "Làm sạch rồi nạp" };

export interface ApplyInput {
  /** The profile to load (an employee's files, a snapshot, or a destination's own backup for an undo). */
  source: readonly FileRef[];
  /** What the account holds now, from the backup taken just before (step ②). */
  dest: readonly FileRef[];
  /** Folders known to exist on the account. */
  destDirs: readonly string[];
  /** Files on the account that could not be backed up (too large): never overwritten, never deleted. */
  protect?: readonly string[];
  mode: ApplyMode;
}

export type ApplyPlan =
  | {
      ok: true;
      mode: ApplyMode;
      /** Folders to create, parents first, one level per call (AC-SWP-05). */
      mkdirs: string[];
      /** Files to write and read back. */
      writes: FileRef[];
      /** Already identical on the account (read and hashed in step ②). */
      same: FileRef[];
      /** `clean` only: extra files in the memory and skills folders. Folders are never removed (scope.ts). */
      deletes: string[];
      /** Files of the account left as they are (`merge`: everything extra; `clean`: home files the profile lacks). */
      kept: string[];
    }
  | { ok: false; reason: string; path?: string };

const depth = (p: string) => p.split("/").length;

/**
 * AC-SWP-01/02, AC-PRF-12 — the file-by-file plan for loading `source` onto an account. Only restorable files travel
 * (settings are backed up, never loaded). Home files are overwritten, never deleted. Nothing outside the profile is
 * ever part of a plan, so `workspace/user/**` and `config/**` cannot be touched by executing one.
 */
export function planApply(i: ApplyInput): ApplyPlan {
  const src = new Map<string, FileRef>();
  for (const f of i.source) {
    if (!inProfile(f.path)) return { ok: false, reason: "Đường dẫn nằm ngoài hồ sơ nhân viên", path: f.path };
    if (isRestorable(f.path)) src.set(f.path, f);
  }
  const dst = new Map<string, FileRef>();
  for (const f of i.dest) if (isRestorable(f.path)) dst.set(f.path, f);
  const protect = new Set(i.protect ?? []);
  const writes: FileRef[] = [];
  const same: FileRef[] = [];
  for (const f of src.values()) {
    if (protect.has(f.path)) return { ok: false, reason: "Tệp trên tài khoản đích quá lớn để sao lưu nên không ghi đè", path: f.path };
    if (dst.get(f.path)?.sha256 === f.sha256) same.push(f);
    else writes.push(f);
  }
  const deletes: string[] = [];
  const kept: string[] = [];
  for (const p of dst.keys()) {
    if (src.has(p)) continue;
    if (i.mode === "clean" && isDeletable(p)) deletes.push(p);
    else kept.push(p);
  }
  for (const p of protect) if (!src.has(p) && !dst.has(p)) kept.push(p);

  const haveDirs = new Set(i.destDirs);
  const mk = new Set<string>();
  const goingAway = new Set(deletes);
  for (const f of writes) {
    // A name cannot be a file and a folder at once. The app never removes a folder, so a folder in the way of a file
    // stops the plan; a file in the way of a folder is fine only when this plan deletes it first (applySteps).
    if (haveDirs.has(f.path)) return { ok: false, reason: "Trên tài khoản đích có thư mục trùng tên với tệp cần ghi", path: f.path };
    for (const d of parentDirs(f.path)) {
      if (src.has(d)) return { ok: false, reason: "Hồ sơ có tệp trùng tên với thư mục", path: d };
      if ((dst.has(d) && !goingAway.has(d)) || protect.has(d)) return { ok: false, reason: "Trên tài khoản đích có tệp trùng tên với thư mục cần tạo", path: d };
      if (!haveDirs.has(d)) mk.add(d);
    }
  }
  const mkdirs = [...mk].sort((a, b) => depth(a) - depth(b) || comparePaths(a, b));
  return {
    ok: true,
    mode: i.mode,
    mkdirs,
    writes: writes.sort((a, b) => compareProfilePaths(a.path, b.path)),
    same: same.sort((a, b) => compareProfilePaths(a.path, b.path)),
    deletes: deletes.sort(compareProfilePaths),
    kept: kept.sort(compareProfilePaths),
  };
}

/** One call the main process makes for a plan, in the order it makes them (main/employee/museFiles.ts). */
export type ApplyStep =
  | { kind: "delete"; path: string }
  /** A folder none of the files to write sits in directly: made on its own, with the app's placeholder file. */
  | { kind: "mkdir"; dir: string }
  /** `makeParent`: the file's folder is new and this write creates it — one level, its parent already exists. */
  | { kind: "write"; file: FileRef; makeParent: boolean }
  /** Removes the placeholder of a folder made by `mkdir`, once the folder holds what it was made for. */
  | { kind: "unkeep"; dir: string };

/**
 * AC-SWP-05 — the order a plan is carried out in. New folders appear one level at a time, parents first: by the first
 * file written straight into them when there is one, else by a placeholder that is removed at the end. Extra files
 * are deleted last, so a run that stops halfway leaves the account with more than it should have, never with less;
 * the only deletes that come first are files standing where a new folder has to be.
 */
export function applySteps(p: Extract<ApplyPlan, { ok: true }>): ApplyStep[] {
  const steps: ApplyStep[] = [];
  const mk = new Set(p.mkdirs);
  const early = p.deletes.filter((d) => mk.has(d));
  for (const path of early) steps.push({ kind: "delete", path });
  const pending = [...p.writes];
  const keeps: string[] = [];
  for (const dir of p.mkdirs) {
    const at = pending.findIndex((f) => dirOf(f.path) === dir);
    if (at < 0) {
      steps.push({ kind: "mkdir", dir });
      keeps.push(dir);
    } else steps.push({ kind: "write", file: pending.splice(at, 1)[0], makeParent: true });
  }
  for (const file of pending) steps.push({ kind: "write", file, makeParent: false });
  for (const dir of keeps.reverse()) steps.push({ kind: "unkeep", dir });
  const first = new Set(early);
  for (const path of p.deletes) if (!first.has(path)) steps.push({ kind: "delete", path });
  return steps;
}

/** What the account's restorable files must be once a plan has run — the list a final listing is compared with. */
export function expectedAfterApply(i: ApplyInput): FileRef[] {
  const out = new Map<string, FileRef>();
  for (const f of i.dest) if (isRestorable(f.path) && !(i.mode === "clean" && isDeletable(f.path))) out.set(f.path, f);
  for (const f of i.source) if (isRestorable(f.path)) out.set(f.path, f);
  return [...out.values()].sort((a, b) => compareProfilePaths(a.path, b.path));
}

/**
 * AC-SWP-04 — the paths a load of `source` onto an account that held `backup` could have changed: files it wrote
 * over or added, and (`clean`) the extra memory and skill files it deleted. “Hoàn tác” puts back these and only
 * these: a file the load found identical or left alone is the account's own, whatever has happened to it since.
 */
export function loadTouched(source: readonly FileRef[], backup: readonly FileRef[], mode: ApplyMode): Set<string> {
  const before = new Map<string, string>();
  for (const f of backup) if (isRestorable(f.path)) before.set(f.path, f.sha256);
  const loaded = new Set<string>();
  const touched = new Set<string>();
  for (const f of source) {
    if (!isRestorable(f.path)) continue;
    loaded.add(f.path);
    if (before.get(f.path) !== f.sha256) touched.add(f.path);
  }
  if (mode === "clean") for (const p of before.keys()) if (!loaded.has(p) && isDeletable(p)) touched.add(p);
  return touched;
}

/**
 * AC-SWP-04 — what “Hoàn tác” may put back, given what the account holds now. A path the load could have changed
 * (`loadTouched`) is put back when it still holds what the load left there — the loaded bytes, or nothing where
 * the load deleted — or when it is the file the load itself reported it could not get right (`errorPath`). A path
 * that holds something else has been changed since, by a person or by Muse: it is `changed`, and stays as it is.
 * A path that already equals the backup needs no work and is not listed in either.
 */
export function undoScope(
  source: readonly FileRef[],
  backup: readonly FileRef[],
  current: readonly FileRef[],
  mode: ApplyMode,
  errorPath: string | null,
): { restore: Set<string>; changed: string[] } {
  const loaded = new Map(source.map((f) => [f.path, f.sha256]));
  const before = new Map(backup.map((f) => [f.path, f.sha256]));
  const now = new Map(current.map((f) => [f.path, f.sha256]));
  const restore = new Set<string>();
  const changed: string[] = [];
  for (const path of loadTouched(source, backup, mode)) {
    const cur = now.get(path);
    if (cur === before.get(path)) continue;
    if (cur === loaded.get(path) || path === errorPath) restore.add(path);
    else changed.push(path);
  }
  changed.sort(compareProfilePaths);
  return { restore, changed };
}

/** A profile with nothing to load: “Làm sạch rồi nạp” with it would only delete, so it is refused. */
export function hasNothingToLoad(files: readonly FileRef[]): boolean {
  return !files.some((f) => isRestorable(f.path));
}

export interface ApplyCounts {
  written: number;
  deleted: number;
  matched: number;
  kept: number;
}

export function applyCounts(p: Extract<ApplyPlan, { ok: true }>): ApplyCounts {
  return { written: p.writes.length, deleted: p.deletes.length, matched: p.same.length, kept: p.kept.length };
}
