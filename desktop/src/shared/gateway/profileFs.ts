import { checkProfileOp, checkRelPath, dirOf, PROFILE_WRITE_CHUNK } from "../employee/scope";

// Build 4.0 P3 (spec §1.1, AC-PRF-02, AC-PRF-05, AC-SWP-05; rules.md §3, §6) — the only way the app touches Muse's
// file service for an employee's profile. `runProfileFs` runs INSIDE the account's channel page
// (src/page/gatewayPage.ts), so the path scope is checked a second time right where the request to Muse is made; the
// main process checks it first (main/employee/museFiles.ts). Pure TypeScript with one dependency (`json`), so the
// same code is tested in Node against the fake Muse file system (main/adapter/fakeMuseFs.ts).
//
// What the measurements (research §3) allow, and what this module therefore never does:
//  - File contents are read through `/fs/raw` only (profileRawPath). `/fs/read` inserts a note into home files.
//  - A write creates at most ONE missing folder, and only when asked (`makeParent`) after the page has seen that the
//    folder above it exists. Writing into two or more missing levels answered 502 and then nothing for 100 s (O-1).
//  - Muse has no measured "make folder" route. A folder that no file is written straight into is made by `mkdir`: a
//    small placeholder file (KEEP_NAME) written into it, removed again by `unkeep` once the folder holds real files.
//  - A folder path is never sent to `/fs/delete`, with or without `recursive`: what Muse does to a folder that still
//    holds files is not known (O-2). `delete` asks Muse what the path is first and goes on only for a file; there is
//    no "remove folder" operation at all, so emptied folders stay.

/** Placeholder that makes a folder exist. Name and bytes are fixed here, never chosen by a caller. */
export const KEEP_NAME = ".new-muse-keep";
/** `new-muse\n` — not empty, so `mkdir` does not depend on whether Muse accepts an empty write. */
export const KEEP_B64 = "bmV3LW11c2UK";
export const KEEP_SIZE = 9;
/** Entries one listing may return; a folder with more stops the sync with a clear error (profile limit: 2 000 files). */
export const PFS_LIST_MAX = 5000;
/** Wait for one list/stat/delete answer (`memory/bank` took 8.9 s live). */
export const PFS_CALL_TIMEOUT_MS = 45_000;
/** Wait for one write answer (300 KiB took 10.8 s live). */
export const PFS_WRITE_TIMEOUT_MS = 120_000;
/** Longest base64 text of one piece (AC-SWP-05: ≤ 256 KiB of bytes per request). */
export const PFS_B64_MAX = Math.ceil(PROFILE_WRITE_CHUNK / 3) * 4;

export type PfsOp = "list" | "stat" | "write" | "delete" | "mkdir" | "unkeep";
export const PFS_OPS: readonly PfsOp[] = ["list", "stat", "write", "delete", "mkdir", "unkeep"];
/** The most requests one operation makes, as (answers waited for as a call, as a write): the main process's time budget. */
export const PFS_OP_BUDGET_MS: Record<PfsOp, number> = {
  list: PFS_CALL_TIMEOUT_MS,
  stat: PFS_CALL_TIMEOUT_MS,
  write: PFS_CALL_TIMEOUT_MS + PFS_WRITE_TIMEOUT_MS,
  delete: 2 * PFS_CALL_TIMEOUT_MS,
  mkdir: 2 * PFS_CALL_TIMEOUT_MS + PFS_WRITE_TIMEOUT_MS,
  unkeep: 2 * PFS_CALL_TIMEOUT_MS,
};

export type PfsCode =
  | "ok"
  /** Refused by this bridge: nothing was sent to Muse. */
  | "refused"
  | "not_found"
  | "exists"
  | "not_file"
  | "not_dir"
  | "no_parent"
  | "too_many"
  | "denied"
  /** No answer in time: the request may or may not have taken effect. */
  | "timeout"
  /** A 5xx answer from the gateway in front of Muse. */
  | "gateway"
  /** The channel failed inside the page (socket closed). */
  | "lost"
  | "bad_reply"
  | "failed";
export const PFS_CODES: readonly PfsCode[] = ["ok", "refused", "not_found", "exists", "not_file", "not_dir", "no_parent", "too_many", "denied", "timeout", "gateway", "lost", "bad_reply", "failed"];

export type PfsKind = "file" | "dir" | "other";

export interface PfsEntry {
  name: string;
  kind: PfsKind;
  size: number | null;
  /** Milliseconds since 1970 as Muse reports "modified"; null when it reports none. */
  mtime: number | null;
}

export interface PfsStat {
  kind: PfsKind;
  size: number | null;
  mtime: number | null;
}

/** What the page hands to main: never file contents. */
export interface PfsReply {
  ok: boolean;
  /** HTTP status of the last request made to Muse; null = none made, or no answer. */
  status: number | null;
  code: PfsCode;
  /** Vietnamese source text for a refusal, else Muse's own error text (shortened). */
  message: string | null;
  entries?: PfsEntry[];
  stat?: PfsStat | null;
  /** mkdir: the folder was made by this call (its placeholder is in place). */
  created?: boolean;
}

/** One JSON request to Muse's gateway daemon. May throw when the channel is down. */
export type PfsJson = (method: "POST", path: string, body: unknown, ms: number) => Promise<{ status: number | null; data: unknown }>;

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});

/** Muse's "modified" as milliseconds: a number in ms or seconds, a numeric string, or an ISO date. */
export function toMillis(v: unknown): number | null {
  let n: number | null = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && v.trim()) n = /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : Date.parse(v);
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  // Seconds stay below 1e11 until the year 5138; milliseconds passed it in 1973.
  return Math.round(n < 1e11 ? n * 1000 : n);
}

function kindOf(v: unknown): PfsKind {
  return v === "file" ? "file" : v === "dir" || v === "directory" || v === "folder" ? "dir" : "other";
}

function sizeOf(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function errorText(status: number | null, data: unknown): string | null {
  const d = rec(data);
  const e = rec(d.error);
  const text = `${typeof e.code === "string" ? e.code : ""} ${typeof e.message === "string" ? e.message : typeof d.error === "string" ? d.error : ""}`.trim();
  return (text || (status === null ? "" : `HTTP ${status}`)).slice(0, 200) || null;
}

function failure(status: number | null, data: unknown, lost = false): PfsReply {
  const code: PfsCode = lost
    ? "lost"
    : status === null
      ? "timeout"
      : status === 404
        ? "not_found"
        : status === 409
          ? "exists"
          : status === 401 || status === 403
            ? "denied"
            : status >= 500
              ? "gateway"
              : "failed";
  return { ok: false, status, code, message: errorText(status, data) };
}

const refused = (message: string): PfsReply => ({ ok: false, status: null, code: "refused", message });
const done = (status: number | null = 200): PfsReply => ({ ok: true, status, code: "ok", message: null });
const nope = (code: PfsCode, status: number | null, message: string): PfsReply => ({ ok: false, status, code, message });

/** A 200 answer that does not say `ok: false`. */
function accepted(r: { status: number | null; data: unknown }): boolean {
  return r.status === 200 && rec(r.data).ok !== false;
}

/** `/fs/list` answer → entries, or null when the answer has no entry list. Names that cannot be a path segment are dropped. */
export function normaliseList(data: unknown): { entries: PfsEntry[]; tooMany: boolean } | null {
  const d = rec(data);
  const raw = Array.isArray(d.entries) ? d.entries : Array.isArray(rec(d.result).entries) ? (rec(d.result).entries as unknown[]) : null;
  if (!raw) return null;
  if (raw.length > PFS_LIST_MAX) return { entries: [], tooMany: true };
  const entries: PfsEntry[] = [];
  for (const item of raw) {
    const e = rec(item);
    const name = e.name;
    if (typeof name !== "string" || !name || name.length > 512 || name.includes("/") || name === "." || name === "..") continue;
    const kind = kindOf(e.type ?? e.kind);
    entries.push({ name, kind, size: kind === "file" ? sizeOf(e.size) : null, mtime: toMillis(e.modifiedAt ?? e.modified_ms ?? e.mtime) });
  }
  return { entries, tooMany: false };
}

/** `/fs/stat` answer → what the path is, or null when the answer has no result. */
export function normaliseStat(data: unknown): PfsStat | null {
  const d = rec(data);
  const r = d.result && typeof d.result === "object" ? rec(d.result) : d;
  if (r.kind === undefined && r.type === undefined) return null;
  const kind = kindOf(r.kind ?? r.type);
  return { kind, size: kind === "file" ? sizeOf(r.size) : null, mtime: toMillis(r.modified_ms ?? r.modifiedAt ?? r.mtime) };
}

/**
 * The `/fs/raw` path of a profile file (percent-encoded per segment, as measured with names holding spaces, accents
 * and `&+#?`), or null when the path is not a readable profile file. The page refuses a null.
 */
export function profileRawPath(path: unknown): string | null {
  const c = checkProfileOp("read", path);
  if (!c.ok) return null;
  try {
    return `/${c.path.split("/").map(encodeURIComponent).join("/")}`;
  } catch {
    return null; // a lone surrogate cannot be sent
  }
}

/**
 * One profile file operation, gated and carried out against Muse. Every path is checked by `checkProfileOp` before
 * the first request; an operation that is refused makes no request at all (AC-PRF-05).
 */
export async function runProfileFs(json: PfsJson, op: unknown, args: unknown): Promise<PfsReply> {
  const a = rec(args);
  const call = async (route: string, body: Rec, ms: number): Promise<{ status: number | null; data: unknown; lost: boolean }> => {
    try {
      const r = await json("POST", `/fs/${route}`, body, ms);
      return { status: r.status, data: r.data, lost: false };
    } catch (e) {
      return { status: null, data: { error: { message: String((e as Error)?.message ?? e) } }, lost: true };
    }
  };
  const stat = async (path: string): Promise<PfsReply> => {
    const r = await call("stat", { path }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return failure(r.status, r.data, r.lost);
    const st = normaliseStat(r.data);
    return st ? { ...done(r.status), stat: st } : nope("bad_reply", r.status, "Muse trả lời khác dự kiến");
  };
  const list = async (path: string): Promise<PfsReply> => {
    const r = await call("list", { path }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return failure(r.status, r.data, r.lost);
    const l = normaliseList(r.data);
    if (!l) return nope("bad_reply", r.status, "Muse trả lời khác dự kiến");
    if (l.tooMany) return nope("too_many", r.status, "Thư mục có quá nhiều mục");
    return { ...done(r.status), entries: l.entries };
  };
  const drop = async (path: string): Promise<PfsReply> => {
    const r = await call("delete", { path, recursive: false }, PFS_CALL_TIMEOUT_MS);
    return accepted(r) ? done(r.status) : failure(r.status, r.data, r.lost);
  };

  /** The folder exists: `.` always does, anything else is asked for. */
  const isDir = async (dir: string): Promise<PfsReply> => {
    if (dir === ".") return done(null);
    const st = await stat(dir);
    if (!st.ok) return st.code === "not_found" ? nope("no_parent", st.status, "Thiếu thư mục cha") : st;
    return st.stat?.kind === "dir" ? st : nope("not_dir", st.status, "Đường dẫn không phải là thư mục");
  };

  switch (op) {
    case "list": {
      const c = checkProfileOp("list", a.path);
      return c.ok ? list(c.path) : refused(c.reason);
    }
    case "stat": {
      const c = checkProfileOp("stat", a.path);
      return c.ok ? stat(c.path) : refused(c.reason);
    }
    case "write": {
      const c = checkProfileOp("write", a.path);
      if (!c.ok) return refused(c.reason);
      const b64 = a.b64;
      if (typeof b64 !== "string" || b64.length > PFS_B64_MAX || b64.length % 4 !== 0 || !B64_RE.test(b64)) return refused("Dữ liệu ghi không hợp lệ");
      const append = a.append === true;
      const makeParent = a.makeParent === true;
      if (makeParent) {
        // Only the first piece may create the file's folder, and only one level of it (O-1).
        const parent = checkProfileOp("mkdir", dirOf(c.path));
        if (append || !parent.ok) return refused("Thao tác không được phép trên hồ sơ");
        const up = await isDir(dirOf(parent.path));
        if (!up.ok) return up;
      }
      const r = await call("write", { path: c.path, data_base64: b64, overwrite: !append, append, create_parent: makeParent }, PFS_WRITE_TIMEOUT_MS);
      if (accepted(r)) return done(r.status);
      return r.status === 404 ? nope("no_parent", 404, errorText(404, r.data) ?? "HTTP 404") : failure(r.status, r.data, r.lost);
    }
    case "delete": {
      const c = checkProfileOp("delete", a.path);
      if (!c.ok) return refused(c.reason);
      const st = await stat(c.path);
      if (!st.ok) return st;
      if (st.stat?.kind !== "file") return nope("not_file", st.status, "Đường dẫn không phải là tệp");
      return drop(c.path);
    }
    case "mkdir": {
      const c = checkProfileOp("mkdir", a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelPath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(c.path);
      if (st.ok) return st.stat?.kind === "dir" ? { ...done(st.status), created: false } : nope("not_dir", st.status, "Đường dẫn không phải là thư mục");
      if (st.code !== "not_found") return st;
      const up = await isDir(dirOf(c.path));
      if (!up.ok) return up;
      const w = await call("write", { path: keep.path, data_base64: KEEP_B64, overwrite: true, append: false, create_parent: true }, PFS_WRITE_TIMEOUT_MS);
      return accepted(w) ? { ...done(w.status), created: true } : failure(w.status, w.data, w.lost);
    }
    case "unkeep": {
      const c = checkProfileOp("mkdir", a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelPath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(keep.path);
      if (!st.ok) return st.code === "not_found" ? done(st.status) : st;
      // Only the app's own placeholder is removed; anything else under that name is not ours.
      if (st.stat?.kind !== "file" || st.stat.size !== KEEP_SIZE) return nope("not_file", st.status, "Đường dẫn không phải là tệp");
      return drop(keep.path);
    }
    default:
      return refused("Thao tác không được phép trên hồ sơ");
  }
}
