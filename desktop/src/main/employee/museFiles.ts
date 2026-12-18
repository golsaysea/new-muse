import { ChannelError, type HttpChannel } from "../adapter/muse/httpChannel";
import { KEEP_NAME, type PfsCode, type PfsEntry, type PfsOp, type PfsReply } from "../../shared/gateway/profileFs";
import { checkProfileOp, checkRelPath, CONFIG_DIR, CONFIG_FILES, HOME_FILES, MEMORY_DIR, PROFILE_FILE_MAX, PROFILE_FILES_MAX, SKILLS_DIR, writePieces } from "../../shared/employee/scope";
import type { ApplyStep, FileRef, RemoteEntry, SkippedFile } from "../../shared/employee/plan";
import { sha256Hex } from "./blobs";

// Build 4.0 P3 (AC-PRF-02, AC-PRF-05, AC-SWP-05; rules.md §3, §6) — everything the main process does with the files
// of one Muse account. It checks every path against the profile scope before the channel is asked (the page checks
// again), reads contents through the exact-byte route only, writes in pieces of at most 256 KiB and trusts a write
// only after reading the file back. It keeps no state about employees: the service on top (P4) decides what to read
// and what to load, this class only carries it out and says precisely what went wrong.

export type MuseFilesCode =
  /** The path is outside the profile, or the operation is not allowed on it: nothing was sent to Muse. */
  | "refused"
  | "not_found"
  /** Something else is where a file or folder should be. */
  | "conflict"
  /** What Muse holds after a write is not what was written. */
  | "mismatch"
  | "limit"
  /** The account's channel could not be used (not connected, needs sign-in, proxy…): `reason` says which. */
  | "channel"
  /** Muse answered with an error, or not at all. */
  | "muse"
  | "cancelled";

export class MuseFilesError extends Error {
  constructor(
    /** Vietnamese source text (translated where it is shown). */
    message: string,
    readonly code: MuseFilesCode,
    readonly path: string | null = null,
    readonly status: number | null = null,
    /** Muse's own error text, as received (never translated). */
    readonly detail: string | null = null,
    /** Why the channel failed, when it did (`needs_login` and `quota` are what a change of account reacts to). */
    readonly reason: ChannelError["reason"] | null = null,
  ) {
    super(message);
    this.name = "MuseFilesError";
  }
}

export interface MuseTree {
  /** The profile's files as Muse lists them, the app's own placeholders left out. */
  files: RemoteEntry[];
  /** Folders of the profile that exist on the account, parents before children. */
  dirs: string[];
  /** Folders still holding a placeholder from a run that was interrupted (`sweep` removes them). */
  keeps: string[];
  /** Listed by Muse but not read. */
  skipped: SkippedFile[];
}

export interface ApplyResult {
  written: number;
  deleted: number;
  /** Placeholders that could not be removed; harmless, a later `sweep` takes them. */
  leftKeeps: string[];
}

export interface MuseFilesOptions {
  /** Waits before the 2nd, 3rd… attempt of a call that got no usable answer. Tests pass zeros. */
  retryDelaysMs?: readonly number[];
  /** Files read at once (the channel page itself allows two downloads). */
  parallel?: number;
  /**
   * How the account's channel is opened when it is not: the app passes the execution manager's connect (reconnect
   * ladder, re-subscription of followed turns). Left out, the channel's own `connect` is used.
   */
  connect?: (signal: AbortSignal) => Promise<void>;
  /** false = never open a closed channel (a periodic backup must not wake a sleeping Muse machine — AC-PRF-06e). */
  wake?: boolean;
}

const HOME_SET: ReadonlySet<string> = new Set(HOME_FILES);
const CONFIG_NAMES: ReadonlySet<string> = new Set(CONFIG_FILES.map((p) => p.slice(CONFIG_DIR.length + 1)));
/** An answer that may or may not have taken effect: worth asking again. */
const UNSURE: ReadonlySet<PfsCode> = new Set<PfsCode>(["timeout", "gateway", "lost"]);
const TRANSIENT: ReadonlySet<string> = new Set(["stream_lost", "connect_failed", "fetch_failed"]);
/** Folders one walk may visit and how deep, before the profile is called too big to be a profile. */
const DIRS_MAX = 2000;
const DEPTH_MAX = 32;

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export class MuseFiles {
  private readonly delays: readonly number[];
  private readonly parallel: number;
  private readonly connect: ((signal: AbortSignal) => Promise<void>) | null;
  private readonly wake: boolean;
  private ready = false;

  constructor(
    private readonly channel: HttpChannel,
    opts: MuseFilesOptions = {},
  ) {
    this.delays = opts.retryDelaysMs ?? [1_000, 3_000];
    this.parallel = Math.max(1, Math.min(2, opts.parallel ?? 2));
    this.connect = opts.connect ?? null;
    this.wake = opts.wake ?? true;
  }

  // ------------------------------------------------------------------ plumbing

  private check(signal: AbortSignal): void {
    if (signal.aborted) throw new MuseFilesError("Đã huỷ", "cancelled");
  }

  /** The channel is open, connecting it when needed. Asked again after every failed call. */
  private async open(signal: AbortSignal): Promise<void> {
    if (this.ready && this.channel.isOpen()) return;
    this.ready = false;
    if (!(await this.channel.checkOpen())) {
      if (!this.wake) throw new MuseFilesError("Kênh của tài khoản chưa mở", "channel", null, null, null, "stream_lost");
      if (this.connect) await this.connect(signal);
      else await this.channel.connect(signal);
    }
    this.ready = true;
  }

  private channelFailure(e: unknown, path: string | null): MuseFilesError {
    if (e instanceof MuseFilesError) return e;
    if (e instanceof ChannelError) return new MuseFilesError(e.message, e.status === 404 ? "not_found" : "channel", path, e.status, null, e.reason);
    return new MuseFilesError("Mất kết nối tới Muse giữa chừng", "channel", path, null, String((e as Error)?.message ?? e).slice(0, 200));
  }

  /**
   * One operation in the page, asked again when no usable answer came (every operation here can be repeated: a write
   * piece is not sent through this — see `write`). A reply that says what Muse did is returned as it is.
   */
  private async op(op: PfsOp, args: Record<string, unknown>, signal: AbortSignal, path: string): Promise<PfsReply> {
    for (let attempt = 0; ; attempt++) {
      this.check(signal);
      let reply: PfsReply;
      try {
        await this.open(signal);
        reply = await this.channel.profileFs(op, args);
      } catch (e) {
        this.ready = false;
        if (!(e instanceof ChannelError) || !TRANSIENT.has(e.reason)) throw this.channelFailure(e, path);
        reply = { ok: false, status: null, code: "lost", message: e.message };
      }
      if (reply.code === "lost") this.ready = false;
      if (reply.ok || !UNSURE.has(reply.code) || attempt >= this.delays.length) return reply;
      await sleep(this.delays[attempt]);
    }
  }

  private fail(r: PfsReply, path: string): never {
    const status = r.status;
    switch (r.code) {
      case "refused":
        throw new MuseFilesError(r.message ?? "Thao tác không được phép trên hồ sơ", "refused", path);
      case "not_found":
        throw new MuseFilesError("Không thấy tệp trên Muse", "not_found", path, status, r.message);
      case "no_parent":
        throw new MuseFilesError("Thiếu thư mục cha", "conflict", path, status, r.message);
      case "not_file":
        throw new MuseFilesError("Đường dẫn không phải là tệp", "conflict", path, status);
      case "not_dir":
        throw new MuseFilesError("Đường dẫn không phải là thư mục", "conflict", path, status);
      case "too_many":
        throw new MuseFilesError("Thư mục có quá nhiều mục", "limit", path, status);
      case "timeout":
        throw new MuseFilesError("Muse không trả lời kịp", "muse", path, null);
      case "gateway":
        throw new MuseFilesError(`Muse báo lỗi máy chủ (HTTP ${status})`, "muse", path, status, r.message);
      case "lost":
        throw new MuseFilesError("Mất kết nối tới Muse giữa chừng", "channel", path, null, r.message, "stream_lost");
      case "denied":
        throw new MuseFilesError(`Muse từ chối thao tác (HTTP ${status})`, "muse", path, status, r.message);
      case "bad_reply":
        throw new MuseFilesError("Muse trả lời khác dự kiến", "muse", path, status);
      default:
        throw new MuseFilesError(`Muse trả lời lỗi (HTTP ${status})`, "muse", path, status, r.message);
    }
  }

  /** The gate of the main process: a path that is not allowed for `what` never reaches the channel (AC-PRF-05). */
  private scoped(what: Parameters<typeof checkProfileOp>[0], path: string): string {
    const c = checkProfileOp(what, path);
    if (!c.ok) throw new MuseFilesError(c.reason, "refused", typeof path === "string" ? path : null);
    return c.path;
  }

  // ------------------------------------------------------------------ reading

  /** The entries of one profile folder; null when the folder is not there. */
  async list(dir: string, signal: AbortSignal): Promise<PfsEntry[] | null> {
    const path = this.scoped("list", dir);
    const r = await this.op("list", { path }, signal, path);
    if (r.ok) return r.entries ?? [];
    if (r.code === "not_found") return null;
    return this.fail(r, path);
  }

  /**
   * AC-PRF-01 — what the account holds of a profile: the eight home files, everything under `memory/` and
   * `workspace/custom-skills/`, and the two settings files. Names, sizes and times only; nothing is read yet.
   */
  async tree(signal: AbortSignal): Promise<MuseTree> {
    const out: MuseTree = { files: [], dirs: [], keeps: [], skipped: [] };
    const file = (path: string, e: PfsEntry) => {
      if (e.size === null) throw new MuseFilesError("Muse trả lời khác dự kiến", "muse", path);
      out.files.push({ path, size: e.size, mtime: e.mtime });
      if (out.files.length > PROFILE_FILES_MAX * 2) throw new MuseFilesError("Hồ sơ trên Muse có quá nhiều tệp hoặc thư mục", "limit", path);
    };
    const walk = async (dir: string, depth: number): Promise<void> => {
      const entries = await this.list(dir, signal);
      if (!entries) return; // gone since its parent was listed
      for (const e of entries) {
        const path = `${dir}/${e.name}`;
        if (e.name === KEEP_NAME && e.kind === "file") {
          out.keeps.push(dir);
          continue;
        }
        if (e.kind === "other") continue;
        if (!checkRelPath(path).ok) {
          if (e.kind === "file") out.skipped.push({ path, size: e.size ?? 0, reason: "bad_name" });
          continue;
        }
        if (e.kind === "file") file(path, e);
        else {
          out.dirs.push(path);
          if (out.dirs.length > DIRS_MAX || depth >= DEPTH_MAX) throw new MuseFilesError("Hồ sơ trên Muse có quá nhiều tệp hoặc thư mục", "limit", path);
          await walk(path, depth + 1);
        }
      }
    };

    const home = await this.list(".", signal);
    if (!home) throw new MuseFilesError("Muse trả lời khác dự kiến", "muse", ".");
    for (const e of home) if (e.kind === "file" && HOME_SET.has(e.name)) file(e.name, e);
    const hasDir = (name: string) => home.some((e) => e.name === name && e.kind === "dir");
    if (hasDir(MEMORY_DIR)) {
      out.dirs.push(MEMORY_DIR);
      await walk(MEMORY_DIR, 1);
    }
    if (hasDir("workspace")) {
      out.dirs.push("workspace");
      // `workspace` itself is never listed (it holds the user's own files): only the skills folder below it is.
      if ((await this.list(SKILLS_DIR, signal)) !== null) {
        out.dirs.push(SKILLS_DIR);
        await walk(SKILLS_DIR, 2);
      }
    }
    if (hasDir(CONFIG_DIR)) for (const e of (await this.list(CONFIG_DIR, signal)) ?? []) if (e.kind === "file" && CONFIG_NAMES.has(e.name)) file(`${CONFIG_DIR}/${e.name}`, e);
    return out;
  }

  /** AC-PRF-02 — the exact bytes of one profile file. An empty file is an empty array. */
  async read(path: string, signal: AbortSignal): Promise<Uint8Array> {
    const p = this.scoped("read", path);
    for (let attempt = 0; ; attempt++) {
      this.check(signal);
      try {
        await this.open(signal);
        return await this.channel.profileRead(p, PROFILE_FILE_MAX, signal);
      } catch (e) {
        this.ready = false;
        this.check(signal);
        const transient = e instanceof ChannelError && TRANSIENT.has(e.reason) && e.status !== 404;
        if (!transient || attempt >= this.delays.length) throw this.channelFailure(e, p);
        await sleep(this.delays[attempt]);
      }
    }
  }

  /**
   * Reads many files, two at a time, handing each to `sink` as it arrives so the caller can store it and let go of
   * the bytes. The first failure stops the rest and is thrown.
   */
  async readEach(paths: readonly string[], signal: AbortSignal, sink: (path: string, bytes: Uint8Array) => void | Promise<void>): Promise<void> {
    let next = 0;
    let failed: unknown = null;
    const worker = async () => {
      while (failed === null && next < paths.length) {
        const path = paths[next++];
        try {
          await sink(path, await this.read(path, signal));
        } catch (e) {
          failed ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.parallel, paths.length) }, worker));
    if (failed !== null) throw failed;
  }

  // ------------------------------------------------------------------ writing

  /**
   * AC-SWP-05, AC-PRF-11 — puts `bytes` at `path` and proves it: pieces of at most 256 KiB (the first replaces the
   * file, the rest are added), then the file is read back and compared byte for byte. A piece whose answer is lost
   * may or may not have been added, so the file is started again from its first piece rather than guessed at.
   * `makeParent` lets the first piece create the file's folder (one level; the page checks the level above).
   */
  async write(path: string, bytes: Uint8Array, signal: AbortSignal, opts: { makeParent?: boolean } = {}): Promise<void> {
    const p = this.scoped("write", path);
    if (bytes.length > PROFILE_FILE_MAX) throw new MuseFilesError("Tệp lớn hơn giới hạn của hồ sơ", "limit", p);
    const want = sha256Hex(bytes);
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let last: PfsReply | null = null;
    for (let attempt = 0; attempt <= this.delays.length; attempt++) {
      if (attempt > 0) await sleep(this.delays[attempt - 1]);
      last = null;
      for (const piece of writePieces(bytes.length)) {
        this.check(signal);
        let r: PfsReply;
        try {
          await this.open(signal);
          r = await this.channel.profileFs("write", { path: p, b64: buf.subarray(piece.offset, piece.offset + piece.length).toString("base64"), append: piece.append, makeParent: opts.makeParent === true && !piece.append });
        } catch (e) {
          this.ready = false;
          if (!(e instanceof ChannelError) || !TRANSIENT.has(e.reason)) throw this.channelFailure(e, p);
          r = { ok: false, status: null, code: "lost", message: e.message };
        }
        if (r.ok) continue;
        if (r.code === "lost") this.ready = false;
        if (!UNSURE.has(r.code)) this.fail(r, p);
        last = r;
        break;
      }
      // Whatever the answers said, only the bytes on Muse count.
      let back: Uint8Array | null = null;
      try {
        back = await this.read(p, signal);
      } catch (e) {
        if (!(e instanceof MuseFilesError) || e.code === "cancelled" || e.code === "refused") throw e;
        if (last === null && attempt >= this.delays.length) throw e;
      }
      if (back && back.length === bytes.length && sha256Hex(back) === want) return;
    }
    if (last) this.fail(last, p);
    throw new MuseFilesError("Đọc lại không khớp với dữ liệu đã ghi", "mismatch", p);
  }

  /** Deletes one file of the memory or skills folders. False when it was already gone. Never a folder. */
  async remove(path: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped("delete", path);
    const r = await this.op("delete", { path: p }, signal, p);
    if (r.ok) return true;
    if (r.code === "not_found") return false;
    return this.fail(r, p);
  }

  /** Makes one folder whose parent exists (with the app's placeholder). False when it was already there. */
  async mkdir(dir: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped("mkdir", dir);
    const r = await this.op("mkdir", { path: p }, signal, p);
    return r.ok ? r.created === true : this.fail(r, p);
  }

  /** Removes the app's placeholder from a folder. False when something else carries that name (it is left alone). */
  async unkeep(dir: string, signal: AbortSignal): Promise<boolean> {
    const p = this.scoped("mkdir", dir);
    const r = await this.op("unkeep", { path: p }, signal, p);
    if (r.ok) return true;
    if (r.code === "not_file") return false;
    return this.fail(r, p);
  }

  /** Clears placeholders an interrupted run left behind (`MuseTree.keeps`). Best effort: returns what is still there. */
  async sweep(keeps: readonly string[], signal: AbortSignal): Promise<string[]> {
    const left: string[] = [];
    for (const dir of keeps) {
      this.check(signal);
      try {
        if (!(await this.unkeep(dir, signal))) left.push(dir);
      } catch (e) {
        if (e instanceof MuseFilesError && e.code === "cancelled") throw e;
        left.push(dir);
      }
    }
    return left;
  }

  /**
   * AC-SWP-01/02/05 — carries out the steps of a plan (shared/employee/plan.ts applySteps) in order and stops at the
   * first one that fails, naming its path. `bytesOf` supplies a file's bytes from the copy on this machine; they are
   * hashed against the plan before anything is sent, so a damaged local copy is never loaded onto an account.
   */
  async apply(
    steps: readonly ApplyStep[],
    bytesOf: (file: FileRef) => Uint8Array | Promise<Uint8Array>,
    signal: AbortSignal,
    onStep?: (done: number, total: number, step: ApplyStep) => void,
    /** Counted into as each step is done, so a caller that passes it knows what was written when a later step fails. */
    out: ApplyResult = { written: 0, deleted: 0, leftKeeps: [] },
  ): Promise<ApplyResult> {
    for (let i = 0; i < steps.length; i++) {
      this.check(signal);
      const step = steps[i];
      onStep?.(i, steps.length, step);
      switch (step.kind) {
        case "delete":
          if (await this.remove(step.path, signal)) out.deleted++;
          break;
        case "mkdir":
          await this.mkdir(step.dir, signal);
          break;
        case "write": {
          const bytes = await bytesOf(step.file);
          if (bytes.length !== step.file.size || sha256Hex(bytes) !== step.file.sha256) throw new MuseFilesError("Dữ liệu tệp ở máy bị hỏng", "mismatch", step.file.path);
          await this.write(step.file.path, bytes, signal, { makeParent: step.makeParent });
          out.written++;
          break;
        }
        case "unkeep":
          try {
            if (!(await this.unkeep(step.dir, signal))) out.leftKeeps.push(step.dir);
          } catch (e) {
            if (e instanceof MuseFilesError && e.code === "cancelled") throw e;
            out.leftKeeps.push(step.dir); // everything is in place; a leftover placeholder does not undo that
          }
          break;
      }
    }
    onStep?.(steps.length, steps.length, steps[steps.length - 1]);
    return out;
  }
}
