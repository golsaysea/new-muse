import fs from "node:fs";
import path from "node:path";
import type { WebContents } from "electron";
import {
  clampKeePassAutoLock,
  DEFAULT_KEEPASS_AUTOLOCK_MIN,
  doesKeePassEntryMatchUrl,
  generateTotpCode,
  matchKeePassEntriesForUrl,
  parseKeePassFullXml,
  type KeePassEntryMeta,
  type KeePassInternalEntry,
  type KeePassStatus,
  type StreamUnprotector,
} from "../shared/keepass";
import { CommandError } from "./commandError";

// Pure-JS zero-dependency KDBX 3.1 / 4.x decryptor bundled directly into main process (zero network).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const kdbxEngine = require("./kdbxEngine.cjs") as {
  decryptKdbxToXml: (
    bytes: Uint8Array,
    password: string,
    keyfileBuffer?: Uint8Array | null,
  ) => Promise<{ xml: string; unprotector?: (StreamUnprotector & { wipe?: () => void }) | null; compositeKey?: Uint8Array }>;
  wipeCryptoMemory?: () => void;
};

export interface KeePassServiceHost {
  now(): number;
  copyText?(text: string): void;
  burnClipboard?(): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

const MAX_KDBX_BYTES = 50 * 1024 * 1024;

function stripSecret(entry: KeePassInternalEntry): KeePassEntryMeta {
  return {
    id: entry.id,
    title: entry.title,
    group: entry.group,
    username: entry.username,
    url: entry.url,
    domain: entry.domain,
    hasPassword: entry.hasPassword,
    hasTotp: entry.hasTotp,
    notesPreview: entry.notesPreview,
  };
}

/**
 * Pure in-memory KeePass (.kdbx 3.1 / 4.x & KeePass XML) manager.
 * Security invariants:
 * - Master password and plaintext entry passwords NEVER touch disk, SQLite, logs, or renderer IPC state.
 * - Auto-locks after configurable idle minutes and wipes decrypted entries from memory.
 * - Click-to-fill strictly verifies that the target open window's HTTPS domain matches the selected entry.
 */
export class KeePassService {
  private entries = new Map<string, KeePassInternalEntry>();
  private fileName = "";
  private unlockedAt: number | null = null;
  private lockAt: number | null = null;
  private autoLockMinutes = DEFAULT_KEEPASS_AUTOLOCK_MIN;
  private lockTimer: NodeJS.Timeout | null = null;
  private totpClearTimer: NodeJS.Timeout | null = null;

  constructor(private readonly host: KeePassServiceHost) {}

  status(): KeePassStatus {
    this.checkExpired();
    return {
      unlocked: this.unlockedAt !== null,
      fileName: this.fileName,
      entryCount: this.entries.size,
      unlockedAt: this.unlockedAt,
      lockAt: this.lockAt,
      autoLockMinutes: this.autoLockMinutes,
    };
  }

  private checkExpired(): void {
    if (this.lockAt !== null && this.host.now() >= this.lockAt) {
      this.lock();
    }
  }

  private scheduleAutoLock(): void {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    if (this.unlockedAt === null) {
      this.lockAt = null;
      return;
    }
    const ms = this.autoLockMinutes * 60_000;
    this.lockAt = this.host.now() + ms;
    this.lockTimer = setTimeout(() => this.lock(), ms);
    this.lockTimer.unref?.();
  }

  setAutoLockMinutes(minutes: number): KeePassStatus {
    this.autoLockMinutes = clampKeePassAutoLock(minutes);
    if (this.unlockedAt !== null) this.scheduleAutoLock();
    return this.status();
  }

  lock(): KeePassStatus {
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    for (const e of this.entries.values()) {
      e.password = "";
      e.totpSecret = "";
    }
    this.entries.clear();
    this.fileName = "";
    this.unlockedAt = null;
    this.lockAt = null;
    try {
      kdbxEngine.wipeCryptoMemory?.();
    } catch {
      /* ignore */
    }
    this.host.log?.("info", "keepass", "vault locked and memory cleared");
    return this.status();
  }

  async unlockFromFile(input: {
    filePath: string;
    password: string;
    keyFilePath?: string | null;
    autoLockMinutes?: number;
  }): Promise<{ status: KeePassStatus; entries: KeePassEntryMeta[] }> {
    const filePath = String(input.filePath || "").trim();
    if (!filePath || !fs.existsSync(filePath)) {
      throw new CommandError("KeePass file does not exist", "validation");
    }
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_KDBX_BYTES) {
      throw new CommandError("KeePass file size is invalid (must be 1 B – 50 MB)", "validation");
    }
    const bytes = new Uint8Array(fs.readFileSync(filePath));
    let keyBytes: Uint8Array | null = null;
    if (input.keyFilePath && fs.existsSync(input.keyFilePath)) {
      keyBytes = new Uint8Array(fs.readFileSync(input.keyFilePath));
    }
    try {
      return await this.unlockFromBytes({
        fileName: path.basename(filePath),
        bytes,
        password: input.password,
        keyFileBytes: keyBytes,
        autoLockMinutes: input.autoLockMinutes,
      });
    } finally {
      bytes.fill(0);
      keyBytes?.fill(0);
    }
  }

  async unlockFromBytes(input: {
    fileName: string;
    bytes: Uint8Array;
    password: string;
    keyFileBytes?: Uint8Array | null;
    autoLockMinutes?: number;
  }): Promise<{ status: KeePassStatus; entries: KeePassEntryMeta[] }> {
    if (input.autoLockMinutes !== undefined) {
      this.autoLockMinutes = clampKeePassAutoLock(input.autoLockMinutes);
    }
    const bytes = input.bytes;
    if (!bytes || bytes.length < 8) {
      throw new CommandError("KeePass file is empty or invalid", "validation");
    }
    const name = String(input.fileName || "database.kdbx").trim();
    const isKdbxMagic =
      bytes.length >= 8 &&
      bytes[0] === 0x03 &&
      bytes[1] === 0xd9 &&
      bytes[2] === 0xa2 &&
      bytes[3] === 0x9a &&
      bytes[4] === 0x67 &&
      bytes[5] === 0xfb &&
      bytes[6] === 0x4b &&
      bytes[7] === 0xb5;

    let parsed: KeePassInternalEntry[] = [];
    try {
      if (isKdbxMagic || /\.kdbx$/i.test(name)) {
        const res = await kdbxEngine.decryptKdbxToXml(bytes, String(input.password || ""), input.keyFileBytes ?? null);
        try {
          if (res.compositeKey) res.compositeKey.fill(0);
          parsed = parseKeePassFullXml(res.xml, res.unprotector ?? null);
        } finally {
          res.unprotector?.wipe?.();
          kdbxEngine.wipeCryptoMemory?.();
        }
      } else {
        const text = new TextDecoder("utf-8").decode(bytes);
        parsed = parseKeePassFullXml(text, null);
      }
    } catch (e) {
      throw new CommandError(`Failed to unlock KeePass database: ${(e as Error).message}`, "validation");
    }

    this.lock();
    for (const entry of parsed) {
      this.entries.set(entry.id, entry);
    }
    this.fileName = name;
    this.unlockedAt = this.host.now();
    this.scheduleAutoLock();
    this.host.log?.("info", "keepass", "vault unlocked in memory", { count: this.entries.size });
    return { status: this.status(), entries: parsed.map(stripSecret) };
  }

  listEntries(query?: string): KeePassEntryMeta[] {
    this.checkExpired();
    if (this.unlockedAt === null) return [];
    const q = String(query || "").trim().toLowerCase();
    const out: KeePassEntryMeta[] = [];
    for (const entry of this.entries.values()) {
      if (
        !q ||
        entry.title.toLowerCase().includes(q) ||
        entry.username.toLowerCase().includes(q) ||
        entry.domain.toLowerCase().includes(q) ||
        entry.group.toLowerCase().includes(q)
      ) {
        out.push(stripSecret(entry));
      }
    }
    return out;
  }

  matchForUrl(targetUrl: string): Array<KeePassEntryMeta & { matchLevel: "exact" | "site" }> {
    this.checkExpired();
    if (this.unlockedAt === null) return [];
    return matchKeePassEntriesForUrl(this.listEntries(), targetUrl);
  }

  async copyTotp(entryId: string): Promise<{ remainingSec: number; copied: boolean }> {
    this.checkExpired();
    const entry = this.entries.get(entryId);
    if (!entry) throw new CommandError("KeePass entry not found or vault locked", "not_found");
    if (!entry.totpSecret) throw new CommandError("This entry has no TOTP/2FA secret", "validation");
    const { code, remainingSec } = await generateTotpCode(entry.totpSecret, this.host.now());
    this.host.copyText?.(code);
    if (this.totpClearTimer) clearTimeout(this.totpClearTimer);
    this.totpClearTimer = setTimeout(() => {
      this.host.burnClipboard?.();
    }, 25_000);
    this.totpClearTimer.unref?.();
    return { remainingSec, copied: true };
  }

  /**
   * Manually fills the selected KeePass entry into a visible open account/tool window
   * ONLY after verifying exact-domain/same-site match over HTTPS. Never auto-submits.
   */
  async fillIntoWebContents(
    entryId: string,
    wc: WebContents,
    opts?: { allowAnyDomainOverride?: boolean },
  ): Promise<{ filledUsername: boolean; filledPassword: boolean; url: string }> {
    this.checkExpired();
    const entry = this.entries.get(entryId);
    if (!entry) throw new CommandError("KeePass vault is locked or entry not found", "not_found");
    if (!wc || wc.isDestroyed()) throw new CommandError("Target browser window is not open", "validation");

    const currentUrl = wc.getURL() || "";
    if (!/^https:\/\//i.test(currentUrl)) {
      throw new CommandError("Refused to fill credentials on a non-HTTPS page", "validation");
    }
    if (!opts?.allowAnyDomainOverride) {
      const match = entry.domain ? doesKeePassEntryMatchUrl(entry.domain, currentUrl) : null;
      if (!match) {
        throw new CommandError(
          `Domain mismatch: KeePass entry (${entry.domain || "no domain"}) does not match active page (${currentUrl})`,
          "validation",
        );
      }
    }

    const payload = JSON.stringify({ u: entry.username, p: entry.password });
    const script = `(() => {
      const data = ${payload};
      const setNative = (el, val) => {
        if (!el || !val) return false;
        const proto = Object.getPrototypeOf(el);
        const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (desc && desc.set) desc.set.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      const isVisible = (el) => {
        if (!el || el.disabled || el.readOnly) return false;
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 10 && r.height > 10 && st.visibility !== 'hidden' && st.display !== 'none';
      };
      const inputs = Array.from(document.querySelectorAll('input')).filter(isVisible);
      const passInput = inputs.find((i) => i.type === 'password');
      const userInput = inputs.find((i) => i !== passInput && (
        i.type === 'email' ||
        /email|user|login|account|identifier|phone/i.test((i.name || '') + ' ' + (i.id || '') + ' ' + (i.autocomplete || '') + ' ' + (i.placeholder || ''))
      )) || inputs.find((i) => i !== passInput && (i.type === 'text' || !i.type));
      const filledUsername = Boolean(data.u && userInput && setNative(userInput, data.u));
      const filledPassword = Boolean(data.p && passInput && setNative(passInput, data.p));
      return { filledUsername, filledPassword };
    })()`;

    const res = (await wc.executeJavaScript(script, true)) as { filledUsername: boolean; filledPassword: boolean };
    this.scheduleAutoLock(); // refresh idle timer on active use
    this.host.log?.("info", "keepass", "manual click-to-fill executed", {
      filledUsername: res.filledUsername,
      filledPassword: res.filledPassword,
    });
    return { ...res, url: currentUrl };
  }
}
