import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { getLocale } from "@shared/i18n";
import type { ThemeMode } from "@shared/types";
import { call } from "../lib/api";
import { getState, pushToast, setState, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import { Segmented } from "./ui";

const STORAGE_KEY = "new_muse_theme_mode";

export function readStoredThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    /* ignore */
  }
  return "system";
}

export function resolveEffectiveTheme(mode: ThemeMode, systemDark: boolean): "light" | "dark" {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return systemDark ? "dark" : "light";
}

export function applyDocumentTheme(mode: ThemeMode): "light" | "dark" {
  const sysDark = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
  const eff = resolveEffectiveTheme(mode, sysDark);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = eff;
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.classList.toggle("dark", eff === "dark");
  }
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
  return eff;
}

function patchTheme(mode: ThemeMode) {
  setState((s) => (s.snap ? { snap: { ...s.snap, settings: { ...s.snap.settings, themeMode: mode } } } : {}));
}

export async function chooseThemeMode(mode: ThemeMode): Promise<void> {
  const saved = getState().snap?.settings.themeMode;
  const before = (saved ?? readStoredThemeMode()) as ThemeMode;
  patchTheme(mode);
  applyDocumentTheme(mode);
  if (saved === mode) return;
  try {
    await call("settings.set", { key: "themeMode", value: mode }, { quiet: true });
  } catch (e) {
    patchTheme(before);
    applyDocumentTheme(before);
    const isZh = getLocale() === "zh";
    pushToast(
      { tone: "danger", title: isZh ? "切换主题失败" : "Could not change theme", body: e instanceof Error ? e.message : undefined },
      5000,
    );
  }
}

export function ThemeSwitch({
  size = "sm",
  compact = false,
  className,
}: {
  size?: "sm" | "md";
  compact?: boolean;
  className?: string;
}) {
  const mode = (useUi((s) => s.snap?.settings.themeMode) ?? readStoredThemeMode()) as ThemeMode;
  const isZh = getLocale() === "zh";
  const opts: { value: ThemeMode; label: string; icon?: ReactNode; hint: string }[] = [
    { value: "light", label: compact ? (isZh ? "白天" : "Day") : isZh ? "白天模式" : "Light", icon: <Sun className="size-3.5 shrink-0 text-amber-500" aria-hidden />, hint: isZh ? "白天明亮模式" : "Light mode" },
    { value: "dark", label: compact ? (isZh ? "夜间" : "Night") : isZh ? "夜间模式" : "Dark", icon: <Moon className="size-3.5 shrink-0 text-indigo-400" aria-hidden />, hint: isZh ? "护眼深色夜间模式" : "Eye-friendly dark mode" },
    { value: "system", label: compact ? (isZh ? "自动" : "Auto") : isZh ? "跟随系统" : "System", icon: compact ? undefined : <Monitor className="size-3.5 shrink-0" aria-hidden />, hint: isZh ? "跟随 Windows 系统深浅色" : "Follow OS theme" },
  ];
  return (
    <div className={className}>
      <Segmented
        label={isZh ? "界面主题（白天/夜间）" : "Appearance theme"}
        size={size}
        value={mode}
        dense={compact}
        options={opts}
        onChange={(v) => void chooseThemeMode(v)}
      />
    </div>
  );
}

/** Collapsed sidebar single button cycling Light -> Dark -> System. */
export function ThemeToggle() {
  const mode = (useUi((s) => s.snap?.settings.themeMode) ?? readStoredThemeMode()) as ThemeMode;
  const isZh = getLocale() === "zh";
  const next: ThemeMode = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
  const title =
    mode === "dark"
      ? isZh
        ? "当前：夜间模式（点击切换自动）"
        : "Dark mode (click for Auto)"
      : mode === "light"
        ? isZh
          ? "当前：白天模式（点击切换夜间）"
          : "Light mode (click for Dark)"
        : isZh
          ? "当前：跟随系统（点击切换白天）"
          : "Auto theme (click for Light)";
  return (
    <button
      type="button"
      onClick={() => void chooseThemeMode(next)}
      aria-label={title}
      title={title}
      className={cx(
        "flex h-9 w-11 items-center justify-center rounded-[12px] text-ink-2 transition-colors hover:bg-surface/60 hover:text-ink",
      )}
    >
      {mode === "dark" ? <Moon className="size-4 text-amber-300" aria-hidden /> : mode === "light" ? <Sun className="size-4 text-amber-600" aria-hidden /> : <Monitor className="size-4" aria-hidden />}
    </button>
  );
}
