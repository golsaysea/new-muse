export interface KeePassEntryMeta {
  id: string;
  title: string;
  group: string;
  username: string;
  url: string;
  domain: string;
  hasPassword: boolean;
  hasTotp: boolean;
  notesPreview: string;
}

export interface KeePassInternalEntry extends KeePassEntryMeta {
  password: string;
  totpSecret: string;
}

export interface KeePassStatus {
  unlocked: boolean;
  fileName: string;
  entryCount: number;
  unlockedAt: number | null;
  lockAt: number | null;
  autoLockMinutes: number;
}

export const DEFAULT_KEEPASS_AUTOLOCK_MIN = 15;
export const MIN_KEEPASS_AUTOLOCK_MIN = 1;
export const MAX_KEEPASS_AUTOLOCK_MIN = 120;

const MULTI_PART_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "com.cn",
  "com.hk",
  "com.tw",
  "co.jp",
  "co.kr",
  "com.sg",
  "com.br",
  "co.nz",
  "github.io",
  "workers.dev",
  "pages.dev",
]);

export function clampKeePassAutoLock(minutes: unknown): number {
  const n = Math.round(Number(minutes));
  if (!Number.isFinite(n)) return DEFAULT_KEEPASS_AUTOLOCK_MIN;
  return Math.max(MIN_KEEPASS_AUTOLOCK_MIN, Math.min(MAX_KEEPASS_AUTOLOCK_MIN, n));
}

export function extractSafeHostname(rawUrlOrHost: string): string {
  const raw = String(rawUrlOrHost || "").trim().toLowerCase();
  if (!raw) return "";
  try {
    const withProto = raw.includes("://") ? raw : `https://${raw}`;
    const u = new URL(withProto);
    const h = u.hostname.toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
    if (!h || h.includes("..")) return "";
    return h;
  } catch {
    return "";
  }
}

export function registrableDomain(host: string): string {
  const h = extractSafeHostname(host);
  if (!h) return "";
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  const last2 = parts.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(last2) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return last2;
}

/**
 * Exact-domain / same-registrable-domain matcher so KeePass click-to-fill
 * NEVER suggests or fills credentials across unrelated domains.
 */
export function doesKeePassEntryMatchUrl(entryDomain: string, targetUrl: string): "exact" | "site" | null {
  const targetHost = extractSafeHostname(targetUrl);
  const eHost = extractSafeHostname(entryDomain);
  if (!targetHost || !eHost) return null;
  if (targetHost === eHost) return "exact";
  if (targetHost.endsWith(`.${eHost}`) || eHost.endsWith(`.${targetHost}`)) return "exact";
  const targetReg = registrableDomain(targetHost);
  const entryReg = registrableDomain(eHost);
  if (targetReg && entryReg && targetReg === entryReg) return "site";
  return null;
}

export function matchKeePassEntriesForUrl<T extends Pick<KeePassEntryMeta, "domain" | "title" | "username">>(
  entries: T[],
  targetUrl: string,
): Array<T & { matchLevel: "exact" | "site" }> {
  const out: Array<T & { matchLevel: "exact" | "site" }> = [];
  for (const e of entries) {
    const level = doesKeePassEntryMatchUrl(e.domain, targetUrl);
    if (level) out.push({ ...e, matchLevel: level });
  }
  out.sort((a, b) => {
    if (a.matchLevel !== b.matchLevel) return a.matchLevel === "exact" ? -1 : 1;
    return `${a.title}:${a.username}`.localeCompare(`${b.title}:${b.username}`);
  });
  return out;
}

function decodeXmlEntities(raw: string): string {
  return String(raw || "").replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, code: string) => {
    const lc = code.toLowerCase();
    if (lc === "amp") return "&";
    if (lc === "lt") return "<";
    if (lc === "gt") return ">";
    if (lc === "quot") return '"';
    if (lc === "apos") return "'";
    if (code.startsWith("#x") || code.startsWith("#X")) {
      const n = parseInt(code.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    if (code.startsWith("#")) {
      const n = parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return m;
  });
}

function b64ToU8(raw: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(String(raw || ""), "base64"));
  const bin = atob(String(raw || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const OTP_KEYS = new Set([
  "otp",
  "totp",
  "timeotp-secret-base32",
  "timeotp-secret",
  "totp seed",
  "totp-seed",
  "2fa",
  "2fa secret",
  "2fa密钥",
  "动态码",
]);

export function extractBase32OtpSecret(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^otpauth:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const sec = u.searchParams.get("secret") || "";
      return sec.replace(/[\s-]/g, "").toUpperCase();
    } catch {
      return "";
    }
  }
  const clean = s.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z2-7]{12,}=*$/.test(clean) ? clean : "";
}

export interface StreamUnprotector {
  xor(bytes: Uint8Array): Uint8Array;
}

/**
 * Parses KeePass 2.x / KDBX inner XML in exact document order so KDBX Protected="True"
 * stream ciphers stay synchronized, skipping Recycle Bin and History entries.
 */
export function parseKeePassFullXml(xmlText: string, unprotector?: StreamUnprotector | null): KeePassInternalEntry[] {
  const src = String(xmlText || "");
  if (!/<KeePassFile[\s>]|<Entry[\s>]/i.test(src)) {
    throw new Error("Invalid KeePass XML structure");
  }

  let recycleUuid = "";
  const metaM = src.match(/<Meta>([\s\S]*?)<\/Meta>/i);
  if (metaM) {
    const rbOn = /<RecycleBinEnabled>\s*True\s*<\/RecycleBinEnabled>/i.test(metaM[1]!);
    const rbM = metaM[1]!.match(/<RecycleBinUUID>\s*([^<\s]+)\s*<\/RecycleBinUUID>/i);
    if (rbOn && rbM && rbM[1] !== "AAAAAAAAAAAAAAAAAAAAAA==") recycleUuid = rbM[1]!;
  }

  const tokenRe =
    /<Group\b[^>]*>|<\/Group>|<History\b[^>]*>|<\/History>|<Entry\b[^>]*>|<\/Entry>|<UUID>([\s\S]*?)<\/UUID>|<Name>([\s\S]*?)<\/Name>|<String>([\s\S]*?)<\/String>/gi;
  const groupStack: Array<{ uuid: string; name: string; isTrash: boolean }> = [];
  let inHistory = 0;
  let inEntry = false;
  let curFields: Record<string, string> | null = null;
  let curUuid = "";
  const entries: KeePassInternalEntry[] = [];
  const td = new TextDecoder("utf-8");

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(src)) !== null) {
    const tok = m[0];
    const selfClosing = /\/\s*>$/.test(tok);
    if (/^<Group\b/i.test(tok)) {
      if (!selfClosing) {
        const parentTrash = groupStack.length ? groupStack[groupStack.length - 1]!.isTrash : false;
        groupStack.push({ uuid: "", name: "", isTrash: parentTrash });
      }
    } else if (/^<\/Group>/i.test(tok)) {
      groupStack.pop();
    } else if (/^<History\b/i.test(tok)) {
      if (!selfClosing) inHistory++;
    } else if (/^<\/History>/i.test(tok)) {
      if (inHistory > 0) inHistory--;
    } else if (/^<Entry\b/i.test(tok)) {
      if (!selfClosing && inHistory === 0) {
        inEntry = true;
        curFields = {};
        curUuid = "";
      }
    } else if (/^<\/Entry>/i.test(tok)) {
      if (inHistory === 0 && inEntry && curFields) {
        const isTrash = groupStack.some((g) => g.isTrash);
        if (!isTrash) {
          const title = String(curFields.title || "").trim();
          const username = String(curFields.username || "").trim();
          const password = String(curFields.password || "");
          const url = String(curFields.url || "").trim();
          const notes = String(curFields.notes || "").trim();
          let totpSecret = "";
          for (const [k, v] of Object.entries(curFields)) {
            if (OTP_KEYS.has(k) || /^otpauth:\/\//i.test(v)) {
              const sec = extractBase32OtpSecret(v);
              if (sec) {
                totpSecret = sec;
                break;
              }
            }
          }
          const groupPath = groupStack
            .map((g) => g.name)
            .filter(Boolean)
            .slice(-2)
            .join(" / ");
          const domain = extractSafeHostname(url) || inferDomainFromHints(title, username);
          if (title || username || url) {
            entries.push({
              id: curUuid || `kp_${entries.length + 1}`,
              title: title || domain || username || `Entry #${entries.length + 1}`,
              group: groupPath || "Root",
              username,
              password,
              url,
              domain,
              hasPassword: password.length > 0,
              hasTotp: totpSecret.length > 0,
              totpSecret,
              notesPreview: notes.slice(0, 120),
            });
          }
        }
        inEntry = false;
        curFields = null;
      }
    } else if (m[1] !== undefined) {
      if (inEntry && inHistory === 0 && !curUuid) {
        curUuid = m[1].trim();
      } else if (!inEntry && groupStack.length) {
        const g = groupStack[groupStack.length - 1]!;
        if (!g.uuid) {
          g.uuid = m[1].trim();
          if (recycleUuid && g.uuid === recycleUuid) g.isTrash = true;
        }
      }
    } else if (m[2] !== undefined && !inEntry && groupStack.length) {
      const g = groupStack[groupStack.length - 1]!;
      if (!g.name) {
        g.name = decodeXmlEntities(m[2]).trim();
        if (/^(recycle bin|回收站|trash|backup)$/i.test(g.name)) g.isTrash = true;
      }
    } else if (m[3] !== undefined) {
      const body = m[3];
      const kM = body.match(/<Key>([\s\S]*?)<\/Key>/i);
      const vM = body.match(/<Value([^>]*)>([\s\S]*?)<\/Value>/i);
      const key = kM ? decodeXmlEntities(kM[1]!).trim().toLowerCase() : "";
      let val = "";
      if (vM) {
        const attrs = vM[1] || "";
        const rawVal = vM[2] || "";
        if (/\bProtected\s*=\s*["']True["']/i.test(attrs)) {
          const enc = b64ToU8(decodeXmlEntities(rawVal));
          if (enc.length && unprotector) {
            const dec = unprotector.xor(enc);
            val = td.decode(dec);
            dec.fill(0);
          } else {
            val = decodeXmlEntities(rawVal);
          }
        } else {
          val = decodeXmlEntities(rawVal);
        }
      }
      if (inHistory === 0 && inEntry && curFields && key) {
        curFields[key] = val;
      }
    }
  }

  return entries;
}

function inferDomainFromHints(title: string, username: string): string {
  const hint = `${title} ${username}`.toLowerCase();
  if (hint.includes("muse.ai") || /\bmuse\b/.test(hint)) return "muse.ai";
  if (hint.includes("flow") || hint.includes("labs.google")) return "labs.google";
  if (hint.includes("chatgpt") || hint.includes("openai")) return "chatgpt.com";
  if (hint.includes("colab")) return "colab.research.google.com";
  if (hint.includes("arena.ai") || hint.includes("lmarena")) return "arena.ai";
  if (hint.includes("gmail.com") || hint.includes("google")) return "accounts.google.com";
  return "";
}

function base32ToBytes(secret: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** Computes a standard 6-digit RFC 6238 TOTP code using WebCrypto HMAC-SHA1. */
export async function generateTotpCode(base32Secret: string, nowMs = Date.now()): Promise<{ code: string; remainingSec: number }> {
  const keyBytes = base32ToBytes(base32Secret);
  if (!keyBytes.length) throw new Error("Invalid TOTP secret");
  const step = Math.floor(nowMs / 1000 / 30);
  const remainingSec = 30 - (Math.floor(nowMs / 1000) % 30);
  const counter = new Uint8Array(8);
  let t = step;
  for (let i = 7; i >= 0; i--) {
    counter[i] = t & 0xff;
    t = Math.floor(t / 256);
  }
  try {
    const hmacKey = await globalThis.crypto.subtle.importKey(
      "raw",
      keyBytes as BufferSource,
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", hmacKey, counter as BufferSource));
    const offset = sig[sig.length - 1]! & 0x0f;
    const bin =
      ((sig[offset]! & 0x7f) << 24) |
      ((sig[offset + 1]! & 0xff) << 16) |
      ((sig[offset + 2]! & 0xff) << 8) |
      (sig[offset + 3]! & 0xff);
    return { code: String(bin % 1_000_000).padStart(6, "0"), remainingSec };
  } finally {
    keyBytes.fill(0);
  }
}
