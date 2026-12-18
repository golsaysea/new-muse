// Build 4.0 spec §1.1 — which files of a Muse account make up an employee's profile. Pure TypeScript.
// This is the only place that decides whether a path may be read, written or deleted on a Muse account: the main
// process asks it before every call and the bridge inside the channel page asks it again (AC-PRF-05, rules.md §6).
// Paths are relative to the Muse home folder, `/`-separated, exactly as Muse lists them.

export const PROFILE_PATH_MAX = 512;
export const PROFILE_FILE_MAX = 4 * 1024 * 1024; // one file
export const PROFILE_FILES_MAX = 2000; // files in a profile
export const PROFILE_TOTAL_MAX = 64 * 1024 * 1024; // all files together
/** Files above this go up in pieces (AC-SWP-05); 300 KiB in one call was measured, 256 KiB keeps a margin. */
export const PROFILE_WRITE_CHUNK = 256 * 1024;

/** The eight files in the home folder itself. Order is the order the detail page shows them in. */
export const HOME_FILES = ["IDENTITY.md", "SOUL.md", "MEMORY.md", "USER.md", "AGENTS.md", "TOOLS.md", "HEARTBEAT.md", "PROACTIVE_PREFERENCES.md"] as const;
const HOME_SET: ReadonlySet<string> = new Set(HOME_FILES);
export const MEMORY_DIR = "memory";
export const SKILLS_DIR = "workspace/custom-skills";
export const CONFIG_DIR = "config";
/** Backed up, never written to another account (no measurement shows that is safe). */
export const CONFIG_FILES = ["config/skills.yaml", "config/home.yaml"] as const;
const CONFIG_SET: ReadonlySet<string> = new Set(CONFIG_FILES);

export type ProfileGroup = "home" | "memory" | "skills" | "config";
export const PROFILE_GROUPS: readonly ProfileGroup[] = ["home", "memory", "skills", "config"];
export const PROFILE_GROUP_LABEL: Record<ProfileGroup, string> = {
  home: "Tệp nhà",
  memory: "Bộ nhớ",
  skills: "Skill riêng",
  config: "Thiết lập",
};

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * A relative path Muse could hold: 1–512 characters, no leading `/`, no `\`, no control characters, no empty, `.` or
 * `..` segment. Nothing is rewritten — a path that needs fixing is refused, so the bytes sent to Muse are the bytes
 * that were checked.
 */
export function checkRelPath(raw: unknown): PathCheck {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "Đường dẫn trống" };
  if (raw.length > PROFILE_PATH_MAX) return { ok: false, reason: `Đường dẫn dài quá ${PROFILE_PATH_MAX} ký tự` };
  if (raw.startsWith("/") || raw.includes("\\") || CONTROL.test(raw)) return { ok: false, reason: "Đường dẫn không hợp lệ" };
  for (const seg of raw.split("/")) if (seg === "" || seg === "." || seg === "..") return { ok: false, reason: "Đường dẫn không hợp lệ" };
  return { ok: true, path: raw };
}

/** The group a file path belongs to, or null when the path is not part of a profile. Case-sensitive, like Muse. */
export function profileGroup(path: string): ProfileGroup | null {
  if (!checkRelPath(path).ok) return null;
  if (HOME_SET.has(path)) return "home";
  if (path.startsWith(`${MEMORY_DIR}/`)) return "memory";
  if (path.startsWith(`${SKILLS_DIR}/`)) return "skills";
  if (CONFIG_SET.has(path)) return "config";
  return null;
}

export function inProfile(path: string): boolean {
  return profileGroup(path) !== null;
}

/** Files that travel with the employee to another account: everything in the profile except the settings group. */
export function isRestorable(path: string): boolean {
  const g = profileGroup(path);
  return g !== null && g !== "config";
}

/** Extra files of a destination may be deleted only here ("Làm sạch rồi nạp", restore); home files are never deleted. */
export function isDeletable(path: string): boolean {
  const g = profileGroup(path);
  return g === "memory" || g === "skills";
}

/** Folders the profile module lists, in the order a sync walks them. `.` is read for the eight home files only. */
export const PROFILE_LIST_ROOTS = [".", MEMORY_DIR, SKILLS_DIR, CONFIG_DIR] as const;

const under = (dir: string, root: string) => dir === root || dir.startsWith(`${root}/`);

function listable(dir: string): boolean {
  return dir === "." || dir === CONFIG_DIR || under(dir, MEMORY_DIR) || under(dir, SKILLS_DIR);
}

/** Folders the profile module may create — `workspace` only as the parent of the skills folder. */
function creatable(dir: string): boolean {
  return dir === "workspace" || under(dir, MEMORY_DIR) || under(dir, SKILLS_DIR);
}

// There is no "remove a folder" operation: what Muse's delete does to a folder that still holds files is not known
// (research §3, O-2), so the app only ever deletes files and leaves emptied folders where they are.
export type ProfileOp = "list" | "stat" | "read" | "write" | "delete" | "mkdir";
export const PROFILE_OPS: readonly ProfileOp[] = ["list", "stat", "read", "write", "delete", "mkdir"];

const OUTSIDE = "Đường dẫn nằm ngoài hồ sơ nhân viên";

/**
 * AC-PRF-05 — the single gate for a call to Muse's file service. `write`/`delete` need a restorable/deletable file,
 * `read` any profile file, `list`/`mkdir` a folder of the profile. Anything else is refused before a request
 * is made, whatever the caller meant.
 */
export function checkProfileOp(op: ProfileOp, raw: unknown): PathCheck {
  if (op === "list" && raw === ".") return { ok: true, path: "." };
  const c = checkRelPath(raw);
  if (!c.ok) return c;
  const p = c.path;
  switch (op) {
    case "list":
      return listable(p) ? c : { ok: false, reason: OUTSIDE };
    case "stat":
      return inProfile(p) || listable(p) || creatable(p) ? c : { ok: false, reason: OUTSIDE };
    case "read":
      return inProfile(p) ? c : { ok: false, reason: OUTSIDE };
    case "write":
      if (profileGroup(p) === "config") return { ok: false, reason: "Tệp thiết lập chỉ được sao lưu, không ghi từ app" };
      return isRestorable(p) ? c : { ok: false, reason: OUTSIDE };
    case "delete":
      if (profileGroup(p) === "home") return { ok: false, reason: "Tệp nhà không bao giờ bị xoá" };
      return isDeletable(p) ? c : { ok: false, reason: OUTSIDE };
    case "mkdir":
      return creatable(p) ? c : { ok: false, reason: OUTSIDE };
    default:
      return { ok: false, reason: OUTSIDE };
  }
}

/** `memory/a/b/c.md` → `["memory", "memory/a", "memory/a/b"]`: the folders a file needs, shallowest first (AC-SWP-05). */
export function parentDirs(path: string): string[] {
  const segs = path.split("/");
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join("/"));
  return out;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "." : path.slice(0, i);
}

export interface WritePiece {
  offset: number;
  length: number;
  /** false = the piece replaces the file (first piece), true = it is added to the end. */
  append: boolean;
}

/**
 * AC-SWP-05 — how a file of `size` bytes goes up: one piece when it fits, else pieces of at most `chunk` bytes, the
 * first overwriting and the rest appending. An empty file is one empty overwrite.
 */
export function writePieces(size: number, chunk = PROFILE_WRITE_CHUNK): WritePiece[] {
  if (!Number.isInteger(size) || size < 0) throw new Error("size");
  if (!Number.isInteger(chunk) || chunk <= 0) throw new Error("chunk");
  if (size === 0) return [{ offset: 0, length: 0, append: false }];
  const out: WritePiece[] = [];
  for (let off = 0; off < size; off += chunk) out.push({ offset: off, length: Math.min(chunk, size - off), append: off > 0 });
  return out;
}

/** Code-point order — the one order used for file lists, plans and manifests, so two runs give the same bytes. */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
