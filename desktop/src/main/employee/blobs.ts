import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isEmployeeId } from "../../shared/employee";

// Build 4.0 spec §1 — the bytes of an employee's files, kept by their SHA-256 under `employees/<id>/blobs/<sha256>`
// (AC-MIG-03: app data, never the media library). A blob is written once and never changed: a snapshot is a list of
// hashes, so two snapshots that share a file share its bytes, and a read always re-checks the hash (rules.md §3).

const SHA_RE = /^[0-9a-f]{64}$/;
/** Ids the app makes (`em_<uuid>`): letters, digits and `-` only, so an id can never name another folder. */
const ID_RE = /^em_[A-Za-z0-9-]{1,64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export class BlobError extends Error {}

export class BlobStore {
  constructor(private readonly root: string) {}

  /** `employees/<id>` — refused unless the id is one the app made, so no caller can step outside the root. */
  employeeDir(employeeId: string): string {
    if (!isEmployeeId(employeeId) || !ID_RE.test(employeeId)) throw new BlobError("Mã nhân viên không hợp lệ");
    return path.join(this.root, employeeId);
  }
  private blobDir(employeeId: string): string {
    return path.join(this.employeeDir(employeeId), "blobs");
  }
  private file(employeeId: string, sha256: string): string {
    if (!SHA_RE.test(sha256)) throw new BlobError("Mã băm không hợp lệ");
    return path.join(this.blobDir(employeeId), sha256);
  }

  has(employeeId: string, sha256: string): boolean {
    return fs.existsSync(this.file(employeeId, sha256));
  }

  /** Stores the bytes (temp file + rename, so a crash never leaves half a blob) and returns their hash and size. */
  put(employeeId: string, bytes: Uint8Array): { sha256: string; size: number } {
    const sha256 = sha256Hex(bytes);
    const target = this.file(employeeId, sha256);
    if (fs.existsSync(target) && fs.statSync(target).size === bytes.length) return { sha256, size: bytes.length };
    fs.mkdirSync(this.blobDir(employeeId), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, target);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { sha256, size: bytes.length };
  }

  /** The stored bytes — only when they still hash to their name; a damaged blob is an error, never wrong content. */
  get(employeeId: string, sha256: string): Buffer {
    const f = this.file(employeeId, sha256);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(f);
    } catch {
      throw new BlobError("Thiếu dữ liệu tệp trong bản sao ở máy");
    }
    if (sha256Hex(buf) !== sha256) throw new BlobError("Dữ liệu tệp ở máy bị hỏng");
    return buf;
  }

  /** Hashes on disk for one employee (temp files of an interrupted write are not blobs). */
  list(employeeId: string): string[] {
    const dir = this.blobDir(employeeId); // a bad id is an error, not "no blobs"
    try {
      return fs
        .readdirSync(dir)
        .filter((n) => SHA_RE.test(n))
        .sort();
    } catch {
      return [];
    }
  }

  remove(employeeId: string, sha256: string): void {
    fs.rmSync(this.file(employeeId, sha256), { force: true });
  }

  /** AC-PRF-08 — deletes the blobs nothing points to any more; returns how many went. Stale temp files go too. */
  collect(employeeId: string, referenced: Iterable<string>): number {
    const keep = new Set(referenced);
    let n = 0;
    for (const sha of this.list(employeeId)) {
      if (keep.has(sha)) continue;
      this.remove(employeeId, sha);
      n++;
    }
    const dir = this.blobDir(employeeId);
    try {
      for (const name of fs.readdirSync(dir)) if (name.endsWith(".tmp")) fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      /* no folder yet */
    }
    return n;
  }

  /** AC-EMP-05 — everything the app keeps for an employee on this machine. */
  removeEmployee(employeeId: string): void {
    fs.rmSync(this.employeeDir(employeeId), { recursive: true, force: true });
  }

  /** Bytes on disk for one employee (diagnostics, tests). */
  usage(employeeId: string): number {
    let total = 0;
    for (const sha of this.list(employeeId)) total += fs.statSync(this.file(employeeId, sha)).size;
    return total;
  }
}
