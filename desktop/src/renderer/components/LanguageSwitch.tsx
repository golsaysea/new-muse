import { useEffect, useRef } from "react";
import { getLocale, normalizeUiLocale, t, UI_LOCALES, type UiLocale } from "@shared/i18n";
import { call } from "../lib/api";
import { getState, pushToast, setState, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import { Segmented } from "./ui";

// R120 — language picker (Onboarding first step, Settings › General, sidebar footer): Simplified Chinese & English only.

let refocus: string | null = null;

function patchLanguage(l: UiLocale) {
  setState((s) => (s.snap ? { snap: { ...s.snap, settings: { ...s.snap.settings, language: l } } } : {}));
}

export async function chooseLanguage(l: UiLocale, origin: string): Promise<void> {
  const before = normalizeUiLocale(getState().snap?.settings.language ?? getLocale());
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

/** `compact` shows short labels (中文 · EN) where full names do not fit; each keeps its full name for screen readers. */
export function LanguageSwitch({ origin, size = "sm", className, compact }: { origin: string; size?: "sm" | "md"; className?: string; compact?: boolean }) {
  const lang = normalizeUiLocale(useUi((s) => s.snap?.settings.language ?? getLocale()));
  const ref = useRef<HTMLDivElement>(null);
  useRefocus(origin, ref);
  return (
    <div ref={ref} className={className}>
      <Segmented
        label={t("Ngôn ngữ giao diện")}
        size={size}
        value={lang}
        dense={compact}
        options={UI_LOCALES.map((l) => ({ value: l.id, label: compact ? l.short : l.label, lang: l.tag, ...(compact ? { ariaLabel: l.label, hint: l.label } : {}) }))}
        onChange={(v) => void chooseLanguage(v, origin)}
      />
    </div>
  );
}

/** Collapsed sidebar: one small button that toggles between Simplified Chinese and English. */
export function LanguageToggle({ origin }: { origin: string }) {
  const lang = normalizeUiLocale(useUi((s) => s.snap?.settings.language ?? getLocale()));
  const ref = useRef<HTMLDivElement>(null);
  const next: UiLocale = UI_LOCALES[(UI_LOCALES.findIndex((l) => l.id === lang) + 1) % UI_LOCALES.length]!.id;
  useEffect(() => {
    if (refocus !== origin) return;
    refocus = null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
  }, [origin]);
  const nextLabel = UI_LOCALES.find((l) => l.id === next)!.label;
  return (
    <div ref={ref}>
      <button
        type="button"
        onClick={() => void chooseLanguage(next, origin)}
        aria-label={t("Đổi ngôn ngữ sang {language}", { language: nextLabel })}
        title={nextLabel}
        className={cx("flex h-9 w-11 items-center justify-center rounded-[12px] text-xs font-semibold tracking-wide text-ink-2 transition-colors hover:bg-surface/60 hover:text-ink")}
      >
        {UI_LOCALES.find((l) => l.id === lang)?.short ?? lang}
      </button>
    </div>
  );
}
