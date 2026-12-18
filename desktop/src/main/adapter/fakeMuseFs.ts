import type { PfsJson } from "../../shared/gateway/profileFs";

// Build 4.0 — an in-memory stand-in for the file service of one Muse account, shaped after what the lab measured
// (docs/build-4.0/research.md §3, evidence/lab/results). It answers the same JSON routes the channel page calls, so
// the page's own code (shared/gateway/profileFs.ts) runs against it unchanged. Where a measurement left a question
// open, the fake takes the answer that is worst for the app, so a test can only pass when the app stays clear of it:
//  - `/fs/read` inserts a note at the top of a home file (measured) — the app must read through `raw` only;
//  - a write into two or more missing folders answers 502 and creates nothing (measured, O-1);
//  - `/fs/delete` on a folder removes it with everything inside whatever `recursive` says (not settled, O-2) and
//    records the call in `dirDeletes`, which every test expects to stay empty.

export type FakeFsRoute = "list" | "stat" | "write" | "delete" | "read" | "raw";

export interface FakeFsFault {
  route: FakeFsRoute;
  /** Only a call on exactly this path; any path when left out. */
  path?: string;
  /** The answer's HTTP status; null (the default) = no answer in time. */
  status?: number | null;
  /** The channel fails inside the page instead of answering. */
  lost?: boolean;
  /** The request still takes effect before its answer goes missing. */
  applied?: boolean;
  /** How many matching calls it hits (default 1). */
  times?: number;
  /** Matching calls let through first. */
  skip?: number;
}

type Reply = { status: number | null; data: unknown };
type Body = Record<string, unknown>;

/** The note Muse's `/fs/read` puts in front of a home file. */
export const FAKE_READ_NOTE = "<!-- muse: this file is managed by your agent -->\n";

const err = (status: number, code: string): Reply => ({ status, data: { ok: false, error: { code, message: code.replace(/_/g, " ") } } });
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export class FakeMuseFs {
  private files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  private dirs = new Map<string, number>();
  private clock = 0;
  /** Every request, in order (`raw` reads included). */
  calls: { route: FakeFsRoute; path: string; body?: Body }[] = [];
  faults: FakeFsFault[] = [];
  /** Folder paths `/fs/delete` was asked to remove. The app must never do this. */
  dirDeletes: string[] = [];
  /** Most bytes one write request carried. */
  maxWrite = 0;
  now: () => number = () => Date.now();

  private stamp(): number {
    return (this.clock = Math.max(this.now(), this.clock + 1));
  }

  // ------------------------------------------------------------------ test set-up and inspection

  /** Puts a file in place (its folders with it), as if Muse or its agent had written it. */
  seed(path: string, data: Uint8Array | string, mtime?: number): this {
    this.mkdirp(parentOf(path));
    this.files.set(path, { bytes: typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data), mtime: mtime ?? this.stamp() });
    return this;
  }

  mkdirp(dir: string): this {
    if (dir === ".") return this;
    const segs = dir.split("/");
    for (let i = 1; i <= segs.length; i++) {
      const d = segs.slice(0, i).join("/");
      if (!this.dirs.has(d)) this.dirs.set(d, this.stamp());
    }
    return this;
  }

  get(path: string): Uint8Array | undefined {
    return this.files.get(path)?.bytes;
  }

  text(path: string): string | undefined {
    const b = this.get(path);
    return b && new TextDecoder().decode(b);
  }

  isDir(path: string): boolean {
    return path === "." || this.dirs.has(path);
  }

  /** Removes a file behind the app's back (Muse's agent deleting a memory file). */
  drop(path: string): this {
    this.files.delete(path);
    return this;
  }

  /** All file paths, sorted. */
  paths(): string[] {
    return [...this.files.keys()].sort();
  }

  /** All folder paths, sorted. */
  folders(): string[] {
    return [...this.dirs.keys()].sort();
  }

  /** Requests of one route, as paths. */
  called(route: FakeFsRoute): string[] {
    return this.calls.filter((c) => c.route === route).map((c) => c.path);
  }

  // ------------------------------------------------------------------ the service

  private fault(route: FakeFsRoute, path: string): FakeFsFault | null {
    for (const f of this.faults) {
      if (f.route !== route || (f.path !== undefined && f.path !== path)) continue;
      if ((f.skip ?? 0) > 0) {
        f.skip!--;
        continue;
      }
      f.times = (f.times ?? 1) - 1;
      if (f.times <= 0) this.faults.splice(this.faults.indexOf(f), 1);
      return f;
    }
    return null;
  }

  /** Muse refuses absolute paths and paths that climb out of the home folder. */
  private bad(path: unknown): path is undefined {
    return typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || (path !== "." && path.split("/").some((s) => !s || s === "." || s === ".."));
  }

  private run(route: Exclude<FakeFsRoute, "raw">, b: Body): Reply {
    const path = b.path as string;
    if (this.bad(path)) return err(400, "invalid_path");
    const file = this.files.get(path);
    switch (route) {
      case "list": {
        if (!this.isDir(path)) return file ? err(400, "not_a_directory") : err(404, "not_found");
        const inside = (p: string) => parentOf(p) === path;
        const entries = [
          ...[...this.dirs].filter(([d]) => inside(d)).map(([d, t]) => ({ name: baseOf(d), type: "directory", modifiedAt: new Date(t).toISOString(), read_only: false })),
          ...[...this.files].filter(([f]) => inside(f)).map(([f, v]) => ({ name: baseOf(f), type: "file", size: v.bytes.length, modifiedAt: new Date(v.mtime).toISOString(), read_only: false })),
        ].sort((x, y) => (x.name < y.name ? -1 : 1));
        return { status: 200, data: { ok: true, path, entries } };
      }
      case "stat": {
        if (file) return { status: 200, data: { ok: true, result: { path, kind: "file", size: file.bytes.length, modified_ms: file.mtime, read_only: false } } };
        if (this.isDir(path)) return { status: 200, data: { ok: true, result: { path, kind: "dir", size: null, modified_ms: this.dirs.get(path) ?? 0, read_only: false } } };
        return err(404, "not_found");
      }
      case "read": {
        if (!file) return err(404, "not_found");
        const text = new TextDecoder().decode(file.bytes);
        return { status: 200, data: { ok: true, content: path.includes("/") ? text : FAKE_READ_NOTE + text } };
      }
      case "write": {
        if (path === "." || this.isDir(path)) return err(400, "is_a_directory");
        if (typeof b.data_base64 !== "string") return err(400, "invalid_body");
        const piece = new Uint8Array(Buffer.from(b.data_base64, "base64"));
        this.maxWrite = Math.max(this.maxWrite, piece.length);
        const parent = parentOf(path);
        if (!this.isDir(parent)) {
          if (this.files.has(parent)) return err(400, "not_a_directory");
          if (b.create_parent !== true) return err(404, "parent_not_found");
          if (this.files.has(parentOf(parent))) return err(400, "not_a_directory");
          if (!this.isDir(parentOf(parent))) return err(502, "bad_gateway"); // O-1: two or more missing levels
          this.mkdirp(parent);
        }
        if (file && b.append !== true && b.overwrite !== true) return err(409, "already_exists");
        const prev = b.append === true && file ? file.bytes : new Uint8Array(0);
        const next = new Uint8Array(prev.length + piece.length);
        next.set(prev);
        next.set(piece, prev.length);
        this.files.set(path, { bytes: next, mtime: this.stamp() });
        return { status: 200, data: { ok: true } };
      }
      case "delete": {
        if (file) {
          this.files.delete(path);
          return { status: 200, data: { ok: true } };
        }
        if (path === "." || !this.dirs.has(path)) return err(404, "not_found");
        this.dirDeletes.push(path);
        for (const f of [...this.files.keys()]) if (f.startsWith(`${path}/`)) this.files.delete(f);
        for (const d of [...this.dirs.keys()]) if (d === path || d.startsWith(`${path}/`)) this.dirs.delete(d);
        return { status: 200, data: { ok: true } };
      }
    }
  }

  /** The JSON routes, as the channel client's `json()` reaches them from inside the page. */
  json: PfsJson = async (_method, url, body) => {
    const route = url.replace(/^\/fs\//, "") as Exclude<FakeFsRoute, "raw">;
    const b = (body && typeof body === "object" ? body : {}) as Body;
    this.calls.push({ route, path: String(b.path), body: b });
    if (!["list", "stat", "write", "delete", "read"].includes(route)) return err(404, "unknown_route");
    const f = this.fault(route, String(b.path));
    if (!f) return this.run(route, b);
    if (f.applied) this.run(route, b);
    if (f.lost) throw new Error("socket closed");
    const status = f.status ?? null;
    return status === null ? { status: null, data: null } : err(status, "fault");
  };

  /** `GET /fs/raw/<percent-encoded path>`: the stored bytes, untouched. Throws when the channel is lost. */
  raw(encoded: string): { status: number | null; bytes: Uint8Array } {
    let path: string;
    try {
      path = encoded.replace(/^\//, "").split("/").map(decodeURIComponent).join("/");
    } catch {
      return { status: 400, bytes: new Uint8Array(0) };
    }
    this.calls.push({ route: "raw", path });
    const f = this.fault("raw", path);
    if (f?.lost) throw new Error("socket closed");
    if (f) return { status: f.status ?? null, bytes: new Uint8Array(0) };
    const file = this.files.get(path);
    return file ? { status: 200, bytes: new Uint8Array(file.bytes) } : { status: 404, bytes: new Uint8Array(0) };
  }
}
