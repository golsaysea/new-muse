import crypto from "node:crypto";
import { session, type Cookie } from "electron";
import {
  cookieHostMatchesDomains,
  normalizeCookieForElectron,
  openEncryptedAccountBackup,
  parseCookieText,
  resolveCookieDomainFilters,
  sealEncryptedAccountBackup,
  type CookieExportReport,
  type CookieImportReport,
  type EncryptedBackupBody,
  type EncryptedBackupEnvelope,
  type StandardCookie,
} from "../shared/cookieSync";
import { CommandError } from "./commandError";

export interface CookieSyncHost {
  burnClipboard(): void;
  readClipboard?(): string | Promise<string>;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

/**
 * Generates random gibberish and clears the system clipboard so pasted/imported
 * cookies leave zero plaintext residue (Burn-After-Reading security rule).
 */
export function makeClipboardOverwriteNoise(): string {
  return crypto.randomBytes(24).toString("hex");
}

function electronToStandardCookie(c: Cookie): StandardCookie {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain || "",
    hostOnly: Boolean(c.hostOnly),
    path: c.path || "/",
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    sameSite: c.sameSite || "unspecified",
    session: Boolean(c.session),
    ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}),
  };
}

export class CookieSyncService {
  constructor(private readonly host: CookieSyncHost) {}

  async importToPartition(
    partition: string,
    rawText: string,
    opts?: { platformOrDomains?: string | string[] | null; fromClipboard?: boolean },
  ): Promise<CookieImportReport> {
    const cleanPart = String(partition || "").trim();
    if (!cleanPart.startsWith("persist:")) {
      throw new CommandError("Target session partition must be an isolated persistent partition", "validation");
    }

    let sourceText = String(rawText || "");
    const fromClipboard = Boolean(opts?.fromClipboard);
    if (fromClipboard && !sourceText.trim() && this.host.readClipboard) {
      sourceText = await this.host.readClipboard();
    }

    let parsed: StandardCookie[];
    try {
      parsed = parseCookieText(sourceText);
    } catch (e) {
      if (fromClipboard) this.host.burnClipboard();
      throw new CommandError((e as Error).message, "validation");
    }

    const allowDomains = resolveCookieDomainFilters(opts?.platformOrDomains);
    const sess = session.fromPartition(cleanPart);
    const nowSec = Date.now() / 1000;

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    const domains = new Set<string>();
    const errors: string[] = [];

    try {
      for (const ck of parsed) {
        const res = normalizeCookieForElectron(ck, allowDomains, nowSec);
        if (!res.ok) {
          if (res.reason === "expired" || res.reason === "domain_filtered") skipped++;
          else failed++;
          continue;
        }
        try {
          await sess.cookies.set({
            url: res.cookie.url,
            name: res.cookie.name,
            value: res.cookie.value,
            ...(res.cookie.domain ? { domain: res.cookie.domain } : {}),
            path: res.cookie.path,
            secure: res.cookie.secure,
            httpOnly: res.cookie.httpOnly,
            ...(res.cookie.sameSite ? { sameSite: res.cookie.sameSite } : {}),
            ...(res.cookie.expirationDate ? { expirationDate: res.cookie.expirationDate } : {}),
          });
          imported++;
          domains.add(res.cookie.host);
        } catch (err) {
          failed++;
          if (errors.length < 5) {
            errors.push(`${res.cookie.host}/${res.cookie.name}: ${(err as Error).message}`);
          }
        }
      }
    } finally {
      sourceText = "";
      if (fromClipboard) this.host.burnClipboard();
    }

    this.host.log?.("info", "cookie-sync", "imported cookies to partition", {
      partition: cleanPart,
      imported,
      skipped,
      failed,
      clipboardBurned: fromClipboard,
    });

    return {
      total: parsed.length,
      imported,
      skipped,
      failed,
      domains: [...domains].sort(),
      errors,
      clipboardBurned: fromClipboard,
    };
  }

  async exportFromPartition(
    partition: string,
    opts?: { platformOrDomains?: string | string[] | null },
  ): Promise<CookieExportReport> {
    const cleanPart = String(partition || "").trim();
    if (!cleanPart.startsWith("persist:")) {
      throw new CommandError("Target session partition must be an isolated persistent partition", "validation");
    }
    const allowDomains = resolveCookieDomainFilters(opts?.platformOrDomains);
    const sess = session.fromPartition(cleanPart);
    const raw = await sess.cookies.get({});
    const domains = new Set<string>();
    const out: StandardCookie[] = [];

    for (const c of raw) {
      const host = String(c.domain || "").replace(/^\.+/, "").toLowerCase();
      if (!host) continue;
      if (allowDomains.length > 0 && !cookieHostMatchesDomains(host, allowDomains)) continue;
      domains.add(host);
      out.push(electronToStandardCookie(c));
    }

    return {
      count: out.length,
      domains: [...domains].sort(),
      cookies: out,
    };
  }

  async sealEncryptedBackup(body: EncryptedBackupBody, password: string): Promise<EncryptedBackupEnvelope> {
    try {
      return await sealEncryptedAccountBackup(body, password, "New-muse");
    } catch (e) {
      throw new CommandError((e as Error).message, "validation");
    }
  }

  async openEncryptedBackup(rawText: string, password: string): Promise<EncryptedBackupBody> {
    try {
      return await openEncryptedAccountBackup(rawText, password);
    } catch (e) {
      throw new CommandError((e as Error).message, "validation");
    }
  }
}
