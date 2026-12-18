import type { Check } from "../validate";

// Build 4.0 spec §1 — an employee's name, the handle agents call it by, and how a caller's reference is read. Pure.

export const EMPLOYEE_NAME_MAX = 60;
export const EMPLOYEE_DESCRIPTION_MAX = 280;
export const HANDLE_MIN = 2;
export const HANDLE_MAX = 40;
export const EMPLOYEE_ID_PREFIX = "em_";
/** Used when a name has no letter or digit to build a handle from (an emoji-only name). */
export const HANDLE_FALLBACK = "nhan-vien";

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

const count = (s: string) => [...s].length;
/** Names are compared without regard to case or to how an accent was typed (composed or combining). */
export const nameKey = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("vi");

/** AC-EMP-01 — a name is 1–60 characters and unique whatever the letter case. `self` is the employee being renamed. */
export function validateEmployeeName(raw: unknown, existing: readonly string[], self?: string | null): Check<string> {
  if (typeof raw !== "string") return { ok: false, reason: "Nhập tên nhân viên" };
  const v = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!v) return { ok: false, reason: "Nhập tên nhân viên" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, reason: "Tên không được có ký tự điều khiển" };
  if (count(v) > EMPLOYEE_NAME_MAX) return { ok: false, reason: `Tên tối đa ${EMPLOYEE_NAME_MAX} ký tự` };
  const k = nameKey(v);
  const mine = self === null || self === undefined ? null : nameKey(self);
  if (existing.some((e) => nameKey(e) === k && nameKey(e) !== mine)) return { ok: false, reason: "Tên đã có" };
  return { ok: true, value: v };
}

export function validateDescription(raw: unknown): Check<string> {
  if (raw === null || raw === undefined) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, reason: "Mô tả không hợp lệ" };
  const v = raw.normalize("NFC").trim();
  if (count(v) > EMPLOYEE_DESCRIPTION_MAX) return { ok: false, reason: `Mô tả tối đa ${EMPLOYEE_DESCRIPTION_MAX} ký tự` };
  return { ok: true, value: v };
}

/** “Biên kịch” → `bien-kich`: accents dropped, đ → d, lower case, anything else becomes one hyphen. May be empty. */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const clip = (s: string, max: number) => s.slice(0, max).replace(/-+$/g, "");

/**
 * AC-EMP-01 — the handle a new employee gets: the slug of its name (2–40 characters), and when that is taken the same
 * with `-2`, `-3`… The base is shortened so the suffix always fits.
 */
export function makeHandle(name: string, taken: readonly string[]): string {
  let base = clip(slugify(name), HANDLE_MAX);
  if (base.length < HANDLE_MIN) base = HANDLE_FALLBACK;
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${clip(base, HANDLE_MAX - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** A handle the user typed: lower-case ASCII letters, digits and hyphens, 2–40, starting and ending with a letter or digit. */
export function validateHandle(raw: unknown, taken: readonly string[], self?: string | null): Check<string> {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, reason: "Nhập tên gọi cho agent" };
  const v = raw.trim();
  if (v.length < HANDLE_MIN || v.length > HANDLE_MAX) return { ok: false, reason: `Tên gọi dài ${HANDLE_MIN}–${HANDLE_MAX} ký tự` };
  if (!HANDLE_RE.test(v)) return { ok: false, reason: "Tên gọi chỉ gồm chữ thường không dấu, số và gạch nối" };
  if (taken.some((t) => t === v && t !== self)) return { ok: false, reason: "Tên gọi đã có" };
  return { ok: true, value: v };
}

export function isEmployeeId(s: string): boolean {
  return s.startsWith(EMPLOYEE_ID_PREFIX) && s.length > EMPLOYEE_ID_PREFIX.length;
}

export interface EmployeeRefTarget {
  id: string;
  handle: string;
  name: string;
}

/**
 * How a caller names an employee (REST `{id|handle}`, MCP `employee`, the command line's `<tên>`): the id, else the
 * handle, else the display name whatever its case. A handle can never look like an id (no `_`), so the order only
 * matters between handle and name — the handle wins, it is the one agents are told to use.
 */
export function resolveEmployeeRef<T extends EmployeeRefTarget>(ref: unknown, all: readonly T[]): T | null {
  if (typeof ref !== "string") return null;
  const r = ref.trim();
  if (!r) return null;
  if (isEmployeeId(r)) return all.find((e) => e.id === r) ?? null;
  const lower = r.toLowerCase();
  const byHandle = all.find((e) => e.handle === lower);
  if (byHandle) return byHandle;
  const k = nameKey(r);
  return all.find((e) => nameKey(e.name) === k) ?? null;
}
