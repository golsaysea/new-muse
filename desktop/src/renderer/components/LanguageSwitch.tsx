import { useEffect, useRef } from "react";
import { getLocale, LOCALES, t, type Locale } from "@shared/i18n";
import { call } from "../lib/api";
import { getState, pushToast, setState, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import { Segmented } from "./ui";

// R120 — language picker (Onboarding first step, Settings › Chung, sidebar footer). The language names are shown in
// their own language so either reader can find theirs. Switching re-renders the whole UI at once (App keys its tree by
// language); focus returns to the picker the user used.

let refocus: string | null = null;

function patchLanguage(l: Locale) {
  setState((s) => (s.snap ? { snap: { ...s.snap, settings: { ...s.snap.settings, language: l } } } : {}));
}

export async function chooseLanguage(l: Locale, origin: string): Promise<void> {
  const before = getState().snap?.settings.language ?? getLocale();
  if (l === before) return;
  refocus = origin;
  patchLanguage(l); // instant; main confirms with its settings event
  try {
    await call("settings.set", { key: "language", value: l }, { quiet: true });
  } catch (e) {
    patchLanguage(before);
    pushToast({ tone: "danger", title: t("Chưa đổi được ngôn ngữ"), body: e instanceof Error ? e.message : undefined }, 6000);
  }
}

function useRefocus(origin: string, ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (refocus !== origin) return;
    refocus = null;
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [origin, ref]);
}

/** `compact` shows the short names (EN · VI · 中文 · 日本語) where four full names do not fit; each keeps its full name for screen readers. */
export function LanguageSwitch({ origin, size = "sm", className, compact }: { origin: string; size?: "sm" | "md"; className?: string; compact?: boolean }) {
  const lang = useUi((s) => s.snap?.settings.language ?? getLocale());
  const ref = useRef<HTMLDivElement>(null);
  useRefocus(origin, ref);
  return (
    <div ref={ref} className={className}>
      <Segmented
        label={t("Ngôn ngữ giao diện")}
        size={size}
        value={lang}
        dense={compact}
        options={LOCALES.map((l) => ({ value: l.id, label: compact ? l.short : l.label, lang: l.tag, ...(compact ? { ariaLabel: l.label, hint: l.label } : {}) }))}
        onChange={(v) => void chooseLanguage(v, origin)}
      />
    </div>
  );
}

/** Collapsed sidebar: one small button that steps to the next language. */
export function LanguageToggle({ origin }: { origin: string }) {
  const lang = useUi((s) => s.snap?.settings.language ?? getLocale());
  const ref = useRef<HTMLDivElement>(null);
  const next: Locale = LOCALES[(LOCALES.findIndex((l) => l.id === lang) + 1) % LOCALES.length].id;
  useEffect(() => {
    if (refocus !== origin) return;
    refocus = null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
  }, [origin]);
  const nextLabel = LOCALES.find((l) => l.id === next)!.label;
  return (
    <div ref={ref}>
      <button
        type="button"
        onClick={() => void chooseLanguage(next, origin)}
        aria-label={t("Đổi ngôn ngữ sang {language}", { language: nextLabel })}
        title={nextLabel}
        className={cx("flex h-9 w-11 items-center justify-center rounded-[12px] text-xs font-semibold tracking-wide text-ink-2 transition-colors hover:bg-surface/60 hover:text-ink")}
      >
        {LOCALES.find((l) => l.id === lang)?.short ?? lang}
      </button>
    </div>
  );
}
