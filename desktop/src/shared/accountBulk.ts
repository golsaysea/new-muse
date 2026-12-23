import { ALIAS_MAX } from "./constants";
import { validateAlias } from "./validate";

// Safe-Batch Bulk Account Import & Guided Login Queue rules (pure TypeScript — zero Node/Electron deps).
// Security invariant: ONLY parses aliases and email addresses (for login form pre-fill); NEVER accepts or stores passwords.

export const SAFE_LOGIN_BATCH_DEFAULT = 5;
export const SAFE_LOGIN_BATCH_MAX = 10;
export const SAFE_LOGIN_COOLDOWN_DEFAULT_S = 15;
export const SAFE_LOGIN_COOLDOWN_MIN_S = 5;
export const SAFE_LOGIN_COOLDOWN_MAX_S = 120;
export const BULK_IMPORT_MAX_ROWS = 50;

export interface ParsedBulkAccount {
  alias: string;
  email: string;
}

export interface BulkParseResult {
  items: ParsedBulkAccount[];
  skipped: { line: string; reason: string }[];
  strippedExtraColumns: number;
}

const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export function isValidLoginEmail(raw: string): boolean {
  const s = raw.trim();
  return s.length > 3 && s.length <= 254 && EMAIL_RE.test(s);
}

export function clampSafeBatchSize(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : SAFE_LOGIN_BATCH_DEFAULT;
  return Math.max(1, Math.min(SAFE_LOGIN_BATCH_MAX, n));
}

export function clampSafeCooldownSec(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : SAFE_LOGIN_COOLDOWN_DEFAULT_S;
  return Math.max(SAFE_LOGIN_COOLDOWN_MIN_S, Math.min(SAFE_LOGIN_COOLDOWN_MAX_S, n));
}

function makeUniqueAlias(base: string, taken: Set<string>): string {
  const clean = base.replace(/\s+/g, " ").trim().slice(0, ALIAS_MAX) || "Muse";
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let i = 2; i < 999; i++) {
    const suffix = ` ${i}`;
    const cand = `${clean.slice(0, ALIAS_MAX - suffix.length).trim()}${suffix}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return clean;
}

/**
 * Parses bulk lines of custom-domain emails or `alias, email` pairs.
 * - Accepts: `alice@domain.com`, `005 小安, alice@domain.com`, `alice@domain.com | 005 小安`, or plain alias.
 * - Explicitly strips any 3rd+ column (or `email:something` suffix) so passwords are NEVER retained.
 */
export function parseBulkAccountLines(raw: string, existingAliases: readonly string[] = []): BulkParseResult {
  const items: ParsedBulkAccount[] = [];
  const skipped: { line: string; reason: string }[] = [];
  const taken = new Set(existingAliases.map((a) => a.trim().toLowerCase()));
  let strippedExtraColumns = 0;

  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (items.length >= BULK_IMPORT_MAX_ROWS) {
      skipped.push({ line: trimmed.slice(0, 80), reason: "Vượt giới hạn 50 tài khoản mỗi lần nhập" });
      continue;
    }

    // Split on comma, tab, pipe or semicolon. If a single token uses `email:secret`, discard everything after `:`.
    const parts = trimmed
      .split(/[,|\t;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 2) strippedExtraColumns++;

    const firstTwo = parts.slice(0, 2).map((tok) => {
      if (tok.includes(":") && tok.includes("@") && !tok.includes(" ")) {
        strippedExtraColumns++;
        return tok.split(":")[0]!.trim();
      }
      return tok;
    });

    let email = "";
    let aliasRaw = "";
    if (firstTwo.length === 1) {
      const only = firstTwo[0]!;
      if (isValidLoginEmail(only)) {
        email = only.toLowerCase();
        aliasRaw = only.split("@")[0]!.replace(/[._-]+/g, " ").trim() || only;
      } else {
        aliasRaw = only;
      }
    } else {
      const [a, b] = firstTwo as [string, string];
      if (isValidLoginEmail(a) && !isValidLoginEmail(b)) {
        email = a.toLowerCase();
        aliasRaw = b;
      } else if (isValidLoginEmail(b)) {
        email = b.toLowerCase();
        aliasRaw = a;
      } else {
        aliasRaw = a;
      }
    }

    const unique = makeUniqueAlias(aliasRaw, taken);
    const check = validateAlias(unique, [...taken]);
    if (!check.ok) {
      skipped.push({ line: trimmed.slice(0, 80), reason: check.reason });
      continue;
    }
    taken.add(check.value.toLowerCase());
    items.push({ alias: check.value, email });
  }

  return { items, skipped, strippedExtraColumns };
}
