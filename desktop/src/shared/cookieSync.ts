import type { ExternalPlatform } from "./externalAccounts";

export type CookieSameSite = "unspecified" | "no_restriction" | "lax" | "strict";

export interface StandardCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: CookieSameSite | string;
  session?: boolean;
  expirationDate?: number;
}

export interface NormalizedElectronCookie {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
  expirationDate?: number;
  host: string;
}

export interface CookieImportReport {
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  domains: string[];
  errors: string[];
  clipboardBurned: boolean;
}

export interface CookieExportReport {
  count: number;
  domains: string[];
  cookies: StandardCookie[];
}

export interface InteropAccountRecord {
  id?: string;
  name: string;
  group?: string;
  color?: string;
  icon?: string;
  email?: string;
  platform?: "muse" | ExternalPlatform;
  platforms?: string[];
  running?: boolean;
  protected?: boolean;
  cookies?: StandardCookie[];
  cookieDomains?: string[];
}

export interface EncryptedBackupEnvelope {
  app: string;
  type: "account-backup";
  v: 1;
  kdf: "PBKDF2-SHA256";
  iter: number;
  salt: string;
  iv: string;
  data: string;
}

export interface EncryptedBackupBody {
  v: 1;
  at: number;
  groups: string[];
  accounts: Array<{
    name: string;
    color?: string;
    icon?: string;
    group?: string;
    email?: string;
    platforms?: string[];
    flow?: { email?: string; note?: string };
    cookies?: StandardCookie[];
  }>;
}

export const PLATFORM_COOKIE_DOMAINS: Record<string, string[]> = {
  all: [],
  muse: ["muse.ai", "metaaivm.com", "meta.com"],
  flow: ["labs.google", "flow.google.com", "google.com", "googleapis.com", "googleusercontent.com"],
  google_flow: ["labs.google", "flow.google.com", "google.com", "googleapis.com", "googleusercontent.com"],
  chatgpt: ["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com"],
  colab: ["colab.research.google.com", "google.com", "googleapis.com", "googleusercontent.com"],
  arena_ai: ["arena.ai", "lmarena.ai"],
  arena: ["arena.ai", "lmarena.ai"],
  runninghub: ["runninghub.ai", "runninghub.cn"],
  dreamina: ["dreamina.capcut.com", "capcut.com", "capcutapi.com", "capcutapi.us"],
  heygen: ["heygen.com", "heygen.ai"],
  canva: ["canva.com", "canva.cn"],
  social: ["facebook.com", "youtube.com", "tiktok.com", "instagram.com", "pinterest.com"],
  custom_web: [],
};

const VALID_SAME_SITE = new Set<CookieSameSite>(["unspecified", "no_restriction", "lax", "strict"]);
const PBKDF2_ITER = 310_000;
const MIN_ITER = 100_000;
const MAX_ITER = 2_000_000;

export function isValidCookieHost(host: string): boolean {
  const clean = String(host || "").trim().toLowerCase().replace(/^\.+/, "");
  if (!clean || clean.length > 253 || clean.includes("..") || !clean.includes(".")) return false;
  return clean.split(".").every((lbl) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(lbl));
}

export function isValidCookiePath(cpath: string): boolean {
  const p = String(cpath || "/");
  if (!p.startsWith("/") || p.startsWith("//")) return false;
  if (/[\x00-\x1f\x7f\s\\?#;]/.test(p)) return false;
  if (/(?:^|\/)\.\.(?:\/|$)/.test(p)) return false;
  return true;
}

export function normalizeSameSite(raw: unknown): CookieSameSite {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s === "unspecified" || s === "null" || s === "undefined") return "unspecified";
  if (s === "none" || s === "no_restriction") return "no_restriction";
  if (s === "strict") return "strict";
  if (s === "lax") return "lax";
  return "unspecified";
}

export function resolveCookieDomainFilters(platformOrDomains?: string | string[] | null): string[] {
  if (!platformOrDomains) return [];
  if (Array.isArray(platformOrDomains)) {
    return platformOrDomains.map((s) => String(s || "").trim()).filter(Boolean);
  }
  const raw = String(platformOrDomains).trim();
  if (!raw || raw.toLowerCase() === "all") return [];
  const preset = PLATFORM_COOKIE_DOMAINS[raw.toLowerCase()];
  if (preset) return [...preset];
  return raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

export function cookieHostMatchesDomains(cookieDomain: string, allowDomains: string[]): boolean {
  if (!allowDomains.length) return true;
  const host = String(cookieDomain || "").trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (!host) return false;
  for (const raw of allowDomains) {
    const base = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]!
      .replace(/^\*+\./, "")
      .replace(/^\.+/, "")
      .replace(/\.+$/, "");
    if (!base) continue;
    if (host === base || host.endsWith(`.${base}`)) return true;
  }
  return false;
}

export function parseNetscapeCookieLines(text: string): StandardCookie[] {
  const out: StandardCookie[] = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    let body = line;
    if (body.startsWith("#HttpOnly_")) {
      httpOnly = true;
      body = body.slice("#HttpOnly_".length);
    } else if (body.startsWith("#")) {
      continue;
    }
    const cols = body.split("\t");
    if (cols.length < 7) continue;
    const [domain, includeSubdomains, cpath, secureFlag, expiryStr, name, ...valParts] = cols;
    const exp = Number(expiryStr);
    out.push({
      domain: String(domain || "").trim(),
      hostOnly: String(includeSubdomains || "").toUpperCase() !== "TRUE",
      path: String(cpath || "/").trim() || "/",
      secure: String(secureFlag || "").toUpperCase() === "TRUE",
      httpOnly,
      session: !Number.isFinite(exp) || exp <= 0,
      expirationDate: Number.isFinite(exp) && exp > 0 ? exp : undefined,
      name: String(name || ""),
      value: valParts.join("\t"),
      sameSite: "unspecified",
    });
  }
  return out;
}

export function parseCookieText(rawText: string): StandardCookie[] {
  const text = String(rawText || "").trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid Cookie JSON: ${(e as Error).message}`);
    }
    if (Array.isArray(parsed)) return parsed as StandardCookie[];
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.cookies)) return obj.cookies as StandardCookie[];
    if (obj.account && typeof obj.account === "object" && Array.isArray((obj.account as Record<string, unknown>).cookies)) {
      return (obj.account as { cookies: StandardCookie[] }).cookies;
    }
    throw new Error("Cookie JSON must be an array or an object with a cookies array");
  }
  const netscape = parseNetscapeCookieLines(text);
  if (netscape.length > 0) return netscape;
  throw new Error("Unsupported cookie format: paste standard Cookie JSON or Netscape cookies.txt");
}

export function normalizeCookieForElectron(
  ck: StandardCookie,
  allowDomains: string[] = [],
  nowSec: number = Date.now() / 1000,
): { ok: true; cookie: NormalizedElectronCookie } | { ok: false; reason: "expired" | "domain_filtered" | "invalid" } {
  if (!ck || typeof ck !== "object") return { ok: false, reason: "invalid" };
  const name = String(ck.name || "").trim();
  if (!name || /[\x00-\x1f\x7f;=\r\n]/.test(name)) return { ok: false, reason: "invalid" };
  const value = ck.value === undefined || ck.value === null ? "" : String(ck.value);
  if (/[\x00-\x1f\x7f\r\n]/.test(value)) return { ok: false, reason: "invalid" };

  const rawDomain = String(ck.domain || "").trim();
  const cleanHost = rawDomain.replace(/^\.+/, "").toLowerCase();
  if (!isValidCookieHost(cleanHost)) return { ok: false, reason: "invalid" };
  if (allowDomains.length > 0 && !cookieHostMatchesDomains(cleanHost, allowDomains)) {
    return { ok: false, reason: "domain_filtered" };
  }

  const cpath = isValidCookiePath(ck.path || "/") ? String(ck.path || "/") : "/";
  const sameSite = normalizeSameSite(ck.sameSite);
  const isHostPrefix = name.startsWith("__Host-");
  const isSecurePrefix = name.startsWith("__Secure-");
  const secure = Boolean(ck.secure) || sameSite === "no_restriction" || isHostPrefix || isSecurePrefix;
  const hostOnly = isHostPrefix ? true : ck.hostOnly === true || (!rawDomain.startsWith(".") && ck.hostOnly !== false);

  const exp = ck.expirationDate !== undefined ? Number(ck.expirationDate) : NaN;
  if (!ck.session && Number.isFinite(exp) && exp > 0 && exp < nowSec) {
    return { ok: false, reason: "expired" };
  }

  const normalized: NormalizedElectronCookie = {
    url: `https://${cleanHost}${isHostPrefix ? "/" : cpath}`,
    name,
    value,
    path: isHostPrefix ? "/" : cpath,
    secure,
    httpOnly: Boolean(ck.httpOnly),
    host: cleanHost,
  };
  if (VALID_SAME_SITE.has(sameSite) && sameSite !== "unspecified") {
    normalized.sameSite = sameSite;
  }
  if (!hostOnly) {
    normalized.domain = rawDomain.startsWith(".") ? rawDomain.toLowerCase() : `.${cleanHost}`;
  }
  if (!ck.session && Number.isFinite(exp) && exp > nowSec) {
    normalized.expirationDate = Math.floor(exp);
  }
  return { ok: true, cookie: normalized };
}

function bytesToB64(u8: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(u8).toString("base64");
  let s = "";
  for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768));
  return btoa(s);
}

function b64ToBytes(s: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(String(s || ""), "base64"));
  const bin = atob(String(s || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveBackupAesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const pwBytes = new TextEncoder().encode(String(password || ""));
  try {
    const base = await globalThis.crypto.subtle.importKey("raw", pwBytes, "PBKDF2", false, ["deriveKey"]);
    return await globalThis.crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    pwBytes.fill(0);
  }
}

/**
 * Seals an encrypted account backup JSON 100% wire-compatible with Firefox Companion (`src/backup.js` v1).
 */
export async function sealEncryptedAccountBackup(
  body: EncryptedBackupBody,
  password: string,
  appName = "New-muse",
): Promise<EncryptedBackupEnvelope> {
  if (String(password || "").length < 6) {
    throw new Error("Backup password must be at least 6 characters");
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(body));
  try {
    const key = await deriveBackupAesKey(password, salt, PBKDF2_ITER);
    const cipherBuf = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 },
      key,
      plainBytes as BufferSource,
    );
    return {
      app: appName,
      type: "account-backup",
      v: 1,
      kdf: "PBKDF2-SHA256",
      iter: PBKDF2_ITER,
      salt: bytesToB64(salt),
      iv: bytesToB64(iv),
      data: bytesToB64(new Uint8Array(cipherBuf)),
    };
  } finally {
    plainBytes.fill(0);
  }
}

/**
 * Opens an encrypted account backup JSON exported by either New-muse or Firefox Multi-Account Manager (`backup.js` v1).
 */
export async function openEncryptedAccountBackup(rawText: string, password: string): Promise<EncryptedBackupBody> {
  let env: Partial<EncryptedBackupEnvelope>;
  try {
    env = JSON.parse(String(rawText || "")) as Partial<EncryptedBackupEnvelope>;
  } catch {
    throw new Error("Not a valid account backup file");
  }
  if (!env || env.type !== "account-backup" || typeof env.salt !== "string" || typeof env.iv !== "string" || typeof env.data !== "string") {
    throw new Error("Not a valid account backup file");
  }
  if (env.v !== undefined && env.v !== 1) throw new Error("Unsupported backup version");
  if (env.kdf !== undefined && env.kdf !== "PBKDF2-SHA256") throw new Error("Unsupported backup KDF");
  const iter = env.iter === undefined ? PBKDF2_ITER : Number(env.iter);
  if (!Number.isInteger(iter) || iter < MIN_ITER || iter > MAX_ITER) throw new Error("Invalid backup KDF iteration count");

  const salt = b64ToBytes(env.salt);
  const iv = b64ToBytes(env.iv);
  const cipher = b64ToBytes(env.data);
  if (salt.length !== 16 || iv.length !== 12 || cipher.length < 18) {
    throw new Error("Corrupted account backup file");
  }

  let plainBytes: Uint8Array | null = null;
  try {
    const key = await deriveBackupAesKey(password, salt, iter);
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 },
      key,
      cipher as BufferSource,
    );
    plainBytes = new Uint8Array(plainBuf);
    return JSON.parse(new TextDecoder().decode(plainBytes)) as EncryptedBackupBody;
  } catch {
    throw new Error("Incorrect password or corrupted backup file");
  } finally {
    plainBytes?.fill(0);
  }
}
