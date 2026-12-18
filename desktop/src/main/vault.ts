import fs from "node:fs";
import path from "node:path";
import type { SecretStore } from "../shared/platform";

// B11 — secrets encrypted by the operating system (safeStorage: DPAPI on Windows, the desktop's key store on Linux).
// Never stored in SQLite or logs. Build 4.0 (AC-LNX-03): a machine without a key store keeps them unencrypted in a
// file only this user can read, and says so (`status()`), instead of pretending.

export interface Cipher {
  /** True only when what `encrypt` returns is really protected for this user (shared/platform.ts secretsEncrypted). */
  available(): boolean;
  encrypt(s: string): Buffer;
  decrypt(b: Buffer): string;
}

/** A saved secret is there but cannot be opened here: another user's data, or a session without the key store that encrypted it. */
export class SecretUnreadableError extends Error {
  readonly code = "secret_unreadable";
  constructor(readonly ref: string) {
    super("Không mở được bí mật đã lưu: kho khoá của máy không sẵn sàng trong phiên này, hoặc dữ liệu thuộc tài khoản máy khác");
  }
}

// "dpapi:" is the historical name of "encrypted by the operating system"; it stays on every platform because an
// older build must still read a vault a newer one wrote.
const ENCRYPTED = "dpapi:";
const PLAIN = "plain:";

export class Vault {
  private data: Record<string, string> = {};
  private unreadable = new Set<string>();

  constructor(
    private file: string,
    private cipher: Cipher,
    private backend = "dpapi",
  ) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      this.data = {};
    }
  }

  get secure(): boolean {
    return this.cipher.available();
  }

  /** What Cài đặt › Bảo mật and the diagnostics show. */
  status(): SecretStore {
    return { level: this.secure ? "os" : "plain", backend: this.backend, unreadable: this.unreadable.size };
  }

  set(ref: string, value: string): void {
    const enc = this.cipher.available() ? ENCRYPTED + this.cipher.encrypt(value).toString("base64") : PLAIN + Buffer.from(value, "utf8").toString("base64");
    this.data[ref] = enc;
    this.unreadable.delete(ref);
    this.flush();
  }

  /**
   * Null when nothing is saved under `ref`. Throws SecretUnreadableError when something is saved but cannot be
   * opened — never null, so no caller takes it for "not set yet" and writes a fresh secret over one that a session
   * with the key store could still read.
   */
  get(ref: string): string | null {
    const v = this.data[ref];
    if (!v) return null;
    if (v.startsWith(PLAIN)) return Buffer.from(v.slice(PLAIN.length), "base64").toString("utf8");
    if (!v.startsWith(ENCRYPTED)) return null;
    try {
      const s = this.cipher.decrypt(Buffer.from(v.slice(ENCRYPTED.length), "base64"));
      this.unreadable.delete(ref);
      return s;
    } catch {
      this.unreadable.add(ref);
      throw new SecretUnreadableError(ref);
    }
  }

  delete(ref: string): void {
    delete this.data[ref];
    this.unreadable.delete(ref);
    this.flush();
  }

  /**
   * Encrypts what an earlier session had to save unencrypted, once this session has a key store. Returns how many
   * entries changed; nothing happens while the machine still has no key store.
   */
  protectPlain(): number {
    if (!this.cipher.available()) return 0;
    let n = 0;
    for (const [k, v] of Object.entries(this.data)) {
      if (!v.startsWith(PLAIN)) continue;
      const value = Buffer.from(v.slice(PLAIN.length), "base64").toString("utf8");
      this.data[k] = ENCRYPTED + this.cipher.encrypt(value).toString("base64");
      n++;
    }
    if (n) this.flush();
    return n;
  }

  /** Every secret that opens here (for log redaction at start-up); the ones that do not are counted in `status()`. */
  values(): string[] {
    const out: string[] = [];
    for (const k of Object.keys(this.data)) {
      try {
        const v = this.get(k);
        if (v) out.push(v);
      } catch {
        /* counted by get() */
      }
    }
    return out;
  }

  private flush(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + ".tmp";
    fs.rmSync(tmp, { force: true });
    // Owner-only from the first byte (POSIX; Windows keeps the profile folder's own protection).
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    if (process.platform !== "win32") fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
  }
}
