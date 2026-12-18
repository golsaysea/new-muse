import { LOCALES, type L, type Locale } from "./types";

/**
 * Translations keyed by the English text, for strings that carry no inline zh/ja value (`locales/*.ts`, written by
 * scripts/i18n). They are registered, not imported here, so the website can load one language on demand while the
 * desktop app and the tests register both at start (`locales/all.ts`).
 */
const OVERLAY: Record<"zh" | "ja", Record<string, string>> = { zh: {}, ja: {} };
export type OverlayLocale = keyof typeof OVERLAY;
export function registerLocale(locale: OverlayLocale, dict: Record<string, string>): void {
  OVERLAY[locale] = dict;
}
export const isOverlayLocale = (l: Locale): l is OverlayLocale => l === "zh" || l === "ja";
export const hasLocale = (l: OverlayLocale): boolean => Object.keys(OVERLAY[l]).length > 0;

/** Picks the string for a locale: inline value, else the registered dictionary, else English. */
export function pick<T>(value: L<T>, locale: Locale): T {
  if (locale === "en") return value.en;
  if (locale === "vi") return value.vi;
  const own = value[locale];
  if (own !== undefined) return own;
  const en = value.en;
  return typeof en === "string" ? ((OVERLAY[locale][en] ?? en) as T) : en;
}

/** Shorthand to build an L value. */
export function l(en: string, vi: string, zh?: string): L {
  return zh === undefined ? { en, vi } : { en, vi, zh };
}

const PREFIXED = LOCALES.filter((x) => x !== "en");

/** "/agents/cursor" → "/vi/agents/cursor"; "/" → "/vi". English has no prefix. */
export function localizedPath(path: string, locale: Locale): string {
  if (locale === "en") return path;
  return path === "/" ? `/${locale}` : `/${locale}${path}`;
}

/** "/vi/agents/cursor" → { locale: "vi", path: "/agents/cursor" }. */
export function splitLocale(pathname: string): { locale: Locale; path: string } {
  for (const loc of PREFIXED) {
    if (pathname === `/${loc}` || pathname === `/${loc}/`) return { locale: loc, path: "/" };
    if (pathname.startsWith(`/${loc}/`)) return { locale: loc, path: pathname.slice(loc.length + 1) };
  }
  return { locale: "en", path: pathname || "/" };
}

/**
 * Lower-cases and strips Vietnamese diacritics so "hang cho" finds "Hàng chờ"
 * (AC-APP-GUIDE-05, AC-WEB-SRCH-01).
 */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}
