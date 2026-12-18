const NEW_MUSE_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect x="2" y="2" width="28" height="28" rx="9" fill="#1b6b4b"/>
  <path d="M16 6.5v19M7.8 11.25l16.4 9.5M24.2 11.25l-16.4 9.5" stroke="#f3f7f4" stroke-width="1.9" stroke-linecap="round"/>
  <path d="M13.5 9l2.5 2 2.5-2M13.5 23l2.5-2 2.5 2" stroke="#f3f7f4" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="24" cy="8" r="2.6" fill="#b4232c"/>
</svg>`;
const NEW_MUSE_CREST_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 76" fill="none">
  <rect x="2" y="2" width="276" height="72" rx="16" fill="#f3f7f4" stroke="#b88228" stroke-opacity="0.35" stroke-width="1.5"/>
  <rect x="16" y="14" width="48" height="48" rx="14" fill="#1b6b4b"/>
  <path d="M40 22v32M26.2 30l27.6 16M53.8 30l-27.6 16" stroke="#fcfdfb" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M36 26l4 3.2 4-3.2M36 50l4-3.2 4 3.2" stroke="#fcfdfb" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="54" cy="22" r="4" fill="#b4232c" stroke="#fcfdfb" stroke-width="1.4"/>
  <text x="78" y="38" fill="#13211a" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="22" font-weight="700" letter-spacing="-0.4">New-muse</text>
  <text x="78" y="55" fill="#b4232c" font-family="system-ui,-apple-system,'Segoe UI',sans-serif" font-size="11" font-weight="600" letter-spacing="1.4">HOLIDAY EDITION</text>
</svg>`;
const logoFull = `data:image/svg+xml,${encodeURIComponent(NEW_MUSE_CREST_SVG)}`;
const logoMark = `data:image/svg+xml,${encodeURIComponent(NEW_MUSE_MARK_SVG)}`;
import { navigate } from "../lib/router";
import { cx } from "../lib/ui";
import { t } from "@shared/i18n";

/** Maker signature. A name, so it reads the same in both UI languages (R123). */
export const MAKER_NAME = "New-muse";
export const makerSignature = (): string => t("Made by {name}", { name: MAKER_NAME });

/**
 * R123 — quiet credit at the foot of the sidebar: the New-muse snowflake crest plus "Made by New-muse".
 * Collapsed, only the logo stays. Opens Settings › About.
 */
export function SidebarCredit({ collapsed }: { collapsed: boolean }) {
  return (
    <button
      type="button"
      data-maker-credit
      onClick={() => navigate("/settings/about")}
      title={collapsed ? makerSignature() : undefined}
      aria-label={`${makerSignature()} · ${t("Giới thiệu")}`}
      className={cx(
        "group no-drag flex items-center rounded-[12px] text-ink-3 opacity-80 transition-[opacity,background-color] duration-200 hover:bg-surface/60 hover:opacity-100",
        collapsed ? "mx-auto mb-3 size-10 justify-center" : "mx-4 mb-4 gap-2.5 px-2 py-1.5",
      )}
    >
      <img src={logoMark} alt="" aria-hidden draggable={false} className={cx("w-auto shrink-0 select-none", collapsed ? "h-[18px]" : "h-4")} />
      {!collapsed && (
        <span className="truncate text-xs leading-none tracking-[0.01em]">
          {t("Made by {name}", { name: "" }).trim()} <span className="font-medium text-ink-2 transition-colors group-hover:text-brand">{MAKER_NAME}</span>
        </span>
      )}
    </button>
  );
}

/** R123 — Settings › About: the New-muse Holiday crest on a frost-tinted panel. */
export function MakerCard() {
  return (
    <section data-maker-card className="glass-card mb-4 overflow-hidden rounded-lg">
      {/* Inner layer: the glass-card background (incl. the light-glass override) stays on the frame. */}
      <div className="brand-panel flex flex-col items-center px-6 pb-7 pt-8 text-center">
        <p className="text-xs font-medium uppercase tracking-[0.2em] text-ink-3">{t("Thiết kế và phát triển bởi")}</p>
        <img
          src={logoFull}
          alt={MAKER_NAME}
          draggable={false}
          width={720}
          height={426}
          className="mt-5 h-auto w-[264px] select-none"
        />
        <p className="mt-4 text-sm text-ink-3">© 2026 {MAKER_NAME}</p>
      </div>
    </section>
  );
}
