import { validateDescription, validateEmployeeName } from "./identity";
import { compareProfilePaths, type FileRef } from "./plan";
import { checkRelPath, inProfile, PROFILE_FILE_MAX, PROFILE_FILES_MAX, PROFILE_TOTAL_MAX } from "./scope";

// Build 4.0 AC-PRF-09/10 — the ZIP an employee is exported to and imported from: `employee.json` plus `files/<path>`.
// This file decides what the package says and whether a package may be trusted; reading and writing the ZIP bytes and
// hashing are done by the main process. Pure.

export const ARCHIVE_FORMAT = 1;
export const ARCHIVE_MANIFEST = "employee.json";
export const ARCHIVE_FILES_DIR = "files/";
export const ARCHIVE_APP = "new-muse";
/** `employee.json` of a full profile (2 000 files) is about 300 KiB. */
export const ARCHIVE_MANIFEST_MAX = 2 * 1024 * 1024;

/** What `employee.json` holds — by construction nothing about accounts, logins, keys or proxies. */
export interface ArchiveManifest {
  format: typeof ARCHIVE_FORMAT;
  app: typeof ARCHIVE_APP;
  name: string;
  handle: string | null;
  description: string;
  exportedAt: string;
  files: FileRef[];
}

export function buildManifest(e: { name: string; handle: string | null; description: string }, files: readonly FileRef[], at: number): ArchiveManifest {
  return {
    format: ARCHIVE_FORMAT,
    app: ARCHIVE_APP,
    name: e.name,
    handle: e.handle,
    description: e.description,
    exportedAt: new Date(at).toISOString(),
    files: files
      .filter((f) => inProfile(f.path))
      .map((f) => ({ path: f.path, sha256: f.sha256, size: f.size }))
      .sort((a, b) => compareProfilePaths(a.path, b.path)),
  };
}

export function manifestJson(m: ArchiveManifest): string {
  return `${JSON.stringify(m, null, 2)}\n`;
}

export function archiveEntryName(path: string): string {
  return `${ARCHIVE_FILES_DIR}${path}`;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** `<handle>-<yyyymmdd-hhmm>.zip`, in the machine's time. */
export function archiveFileName(handle: string, at: number): string {
  const d = new Date(at);
  return `${handle}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
}

export interface ArchiveEntry {
  name: string;
  size: number;
}

export interface ArchiveFile extends FileRef {
  /** The ZIP entry holding the bytes. */
  entry: string;
}

export type ArchiveCheck = { ok: true; manifest: ArchiveManifest; files: ArchiveFile[] } | { ok: false; reason: string };

const SHA_RE = /^[0-9a-f]{64}$/;
const bad = (reason: string): ArchiveCheck => ({ ok: false, reason });

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * AC-PRF-10 — a package is accepted whole or not at all: `employee.json` must be format 1 with a valid name; every
 * listed file must be a profile path within the limits and present with the listed size; the ZIP may hold nothing
 * else (folder entries aside) and no entry may point outside `files/`. Hashes are compared by the caller once the
 * bytes are read; a single mismatch refuses the package there.
 */
export function checkArchive(entries: readonly ArchiveEntry[], manifestText: string | null): ArchiveCheck {
  if (manifestText === null) return bad("Gói không có employee.json");
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText);
  } catch {
    return bad("employee.json không đọc được");
  }
  if (!isRecord(raw)) return bad("employee.json không đọc được");
  if (raw.format !== ARCHIVE_FORMAT) return bad("Gói thuộc định dạng khác — bản này đọc định dạng 1");
  const name = validateEmployeeName(raw.name, []);
  if (!name.ok) return bad("employee.json thiếu tên nhân viên hợp lệ");
  const description = validateDescription(raw.description);
  if (!description.ok) return bad(description.reason);
  if (!Array.isArray(raw.files)) return bad("employee.json thiếu danh sách tệp");
  if (raw.files.length > PROFILE_FILES_MAX) return bad(`Gói có quá ${PROFILE_FILES_MAX} tệp`);

  const files = new Map<string, FileRef>();
  let total = 0;
  for (const f of raw.files) {
    if (!isRecord(f) || typeof f.path !== "string" || typeof f.sha256 !== "string" || typeof f.size !== "number") return bad("employee.json có dòng tệp không hợp lệ");
    if (!checkRelPath(f.path).ok) return bad("Gói có đường dẫn không hợp lệ");
    if (!inProfile(f.path)) return bad(`Gói có tệp ngoài hồ sơ nhân viên: ${f.path}`);
    if (!SHA_RE.test(f.sha256)) return bad("employee.json có mã băm không hợp lệ");
    if (!Number.isInteger(f.size) || f.size < 0) return bad("employee.json có kích thước không hợp lệ");
    if (f.size > PROFILE_FILE_MAX) return bad(`Tệp vượt ${PROFILE_FILE_MAX / 1024 / 1024} MiB: ${f.path}`);
    if (files.has(f.path)) return bad(`Gói khai báo trùng tệp: ${f.path}`);
    files.set(f.path, { path: f.path, sha256: f.sha256, size: f.size });
    total += f.size;
  }
  if (total > PROFILE_TOTAL_MAX) return bad(`Gói vượt ${PROFILE_TOTAL_MAX / 1024 / 1024} MiB`);

  const seen = new Map<string, number>();
  for (const e of entries) {
    const n = e.name;
    if (seen.has(n)) return bad(`Gói có hai mục trùng tên: ${n}`);
    seen.set(n, e.size);
    if (n === ARCHIVE_MANIFEST) continue;
    const dir = n.endsWith("/");
    const inner = dir ? n.slice(0, -1) : n;
    // The ZIP reader has already refused `\`, drive letters and absolute names; this is the path rule of the profile.
    if (!checkRelPath(inner).ok) return bad("Gói có đường dẫn không hợp lệ");
    if (inner !== ARCHIVE_FILES_DIR.slice(0, -1) && !inner.startsWith(ARCHIVE_FILES_DIR)) return bad(`Gói có mục nằm ngoài thư mục files: ${n}`);
    if (dir) continue;
    if (!files.has(inner.slice(ARCHIVE_FILES_DIR.length))) return bad(`Gói có tệp không được khai báo: ${n}`);
  }
  const out: ArchiveFile[] = [];
  for (const f of files.values()) {
    const entry = archiveEntryName(f.path);
    const size = seen.get(entry);
    if (size === undefined) return bad(`Gói thiếu tệp: ${f.path}`);
    if (size !== f.size) return bad(`Kích thước không khớp: ${f.path}`);
    out.push({ ...f, entry });
  }
  out.sort((a, b) => compareProfilePaths(a.path, b.path));
  const manifest: ArchiveManifest = {
    format: ARCHIVE_FORMAT,
    app: ARCHIVE_APP,
    name: name.value,
    handle: typeof raw.handle === "string" ? raw.handle : null,
    description: description.value,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
    files: out.map(({ path, sha256, size }) => ({ path, sha256, size })),
  };
  return { ok: true, manifest, files: out };
}
