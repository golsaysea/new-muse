import { isDeletable, isRestorable, mergeSync, planSync, type ApplyMode, type FileRef, type LocalEntry, type SkippedFile } from "../../shared/employee";
import { sha256Hex, type BlobStore } from "./blobs";
import { MuseFilesError, type MuseFiles } from "./museFiles";

// Build 4.0 P4 — the two readings of an account every profile operation is built from: `pullProfile` brings what
// the account holds to this machine (a backup, a first take-over, the destination's own copy before a load), and
// `verifyLoaded` reads an account again after a load and says whether it holds exactly what it should (step ⑤).
// Both only read; bytes land in the employee's blob store, rows are the caller's to write once everything is here.

export interface PullResult {
  /** Every profile file of the account, with the hash of the bytes now stored on this machine. */
  entries: LocalEntry[];
  /** Folders of the profile that exist on the account. */
  dirs: string[];
  /** Folders holding a leftover placeholder of the app. */
  keeps: string[];
  /** On the account but not copied (too large, or a name the app cannot address). */
  skipped: SkippedFile[];
  /** How many files were downloaded this time (the rest was unchanged since `known`). */
  read: number;
}

export class PullError extends Error {
  constructor(
    /** Vietnamese source text. */
    message: string,
    readonly path: string | null = null,
  ) {
    super(message);
  }
}

/**
 * AC-PRF-01/03/04 — lists the account's profile and downloads what `known` does not already hold: home files always,
 * any other file only when Muse lists another size or time than the stored copy was read under (planSync). Nothing
 * is written to Muse. A failure throws and leaves no row changed; blobs already stored are harmless (same bytes,
 * same name) and are collected later if nothing ends up pointing at them.
 */
export async function pullProfile(
  files: MuseFiles,
  blobs: BlobStore,
  employeeId: string,
  known: readonly LocalEntry[],
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<PullResult> {
  const tree = await files.tree(signal);
  // A stored row whose bytes are gone is not a copy: read the file again.
  const have = known.filter((k) => blobs.has(employeeId, k.sha256));
  const plan = planSync(tree.files, have);
  if (!plan.ok) throw new PullError(plan.reason);
  const listed = new Map(plan.read.map((r) => [r.path, r]));
  const fresh: LocalEntry[] = [];
  let done = 0;
  onProgress?.(0, plan.read.length);
  await files.readEach(
    plan.read.map((r) => r.path),
    signal,
    (path, bytes) => {
      const put = blobs.put(employeeId, bytes);
      const r = listed.get(path)!;
      // A file that changed between the listing and the read keeps no time: the next backup reads it again.
      fresh.push({ path, sha256: put.sha256, size: put.size, mtime: put.size === r.size ? r.mtime : null });
      onProgress?.(++done, plan.read.length);
    },
  );
  return { entries: mergeSync(plan.keep, fresh), dirs: tree.dirs, keeps: tree.keeps, skipped: [...plan.skipped, ...tree.skipped], read: plan.read.length };
}

export interface VerifyResult {
  /** The account's profile files after the load, hashed from what was just read back. */
  entries: LocalEntry[];
  dirs: string[];
  keeps: string[];
  skipped: SkippedFile[];
}

/**
 * Spec §2.3 step ⑤ — after a load, the account is listed again and every file that can be loaded is read back and
 * hashed. `expected` is what its loadable files must be (plan.ts expectedAfterApply). A file that is missing or holds
 * other bytes fails with its path; so does, after “Làm sạch rồi nạp”, a memory or skill file that should be gone.
 * Files Muse lists but the app could not have backed up (`protect`) are left out of the comparison.
 */
export async function verifyLoaded(
  files: MuseFiles,
  blobs: BlobStore,
  employeeId: string,
  expected: readonly FileRef[],
  mode: ApplyMode,
  protect: ReadonlySet<string>,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<VerifyResult> {
  const pulled = await pullProfile(files, blobs, employeeId, [], signal, onProgress);
  const got = new Map(pulled.entries.map((e) => [e.path, e]));
  for (const want of expected) {
    const g = got.get(want.path);
    if (!g) throw new MuseFilesError("Đọc lại không thấy tệp vừa ghi", "mismatch", want.path);
    if (g.sha256 !== want.sha256 || g.size !== want.size) throw new MuseFilesError("Đọc lại không khớp với dữ liệu đã ghi", "mismatch", want.path);
  }
  const wanted = new Set(expected.map((f) => f.path));
  for (const e of pulled.entries) {
    if (wanted.has(e.path) || protect.has(e.path) || !isRestorable(e.path)) continue;
    // A home file the profile lacks stays in every mode; an extra memory or skill file may stay only in “Nạp thêm”.
    if (mode === "clean" && isDeletable(e.path)) throw new MuseFilesError("Tệp thừa vẫn còn trên tài khoản sau khi làm sạch", "mismatch", e.path);
  }
  return { entries: pulled.entries, dirs: pulled.dirs, keeps: pulled.keeps, skipped: pulled.skipped };
}
