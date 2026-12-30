import { AlertTriangle, BookOpen, CheckCircle2, Clock3, Globe, HardDrive, Home, IdCard, Images, Info, Layers, Moon, Network, Pause, Play, Plug, RefreshCw, Settings as SettingsIcon, Sparkles, Users, Workflow, X, Wrench, type LucideIcon } from "lucide-react";
import { useState, type ComponentType } from "react";
import { EXTERNAL_PLATFORM_META } from "@shared/externalAccounts";
import { formatBytes, formatNumber } from "@shared/format";
import { activeSubTabForPath, countActiveExternalJobs, hubForPath, SIDEBAR_HUBS, subTabsForHub, type HubId } from "@shared/navigation";
import { formatWellnessCountdown } from "@shared/wellness";
import logo from "../assets/logo.png";
import { call } from "../lib/api";
import { IS_MAC } from "../lib/platform";
import { navigate, useRoute } from "../lib/router";
import { dismissToast, setState, useUi } from "../lib/store";
import { accountStatus, cx } from "../lib/ui";
import { setWellnessStatus, useWellnessStatus } from "../lib/wellness";
import { Avatar } from "./Avatar";
import { CuteCatFaceIcon, CuteCatPawIcon } from "./CuteWellnessIcons";
import { openAvatarContextMenu } from "./QuickAccountPopovers";
import { LanguageSwitch, LanguageToggle } from "./LanguageSwitch";
import { ThemeSwitch, ThemeToggle } from "./ThemeSwitch";
import { SidebarCredit } from "./MakerCredit";
import { useOverlays } from "./Overlay";
import { Button, IconButton } from "./ui";
import { useUpdateDot } from "../screens/SettingsUpdate";
import { getLocale, t, tc } from "@shared/i18n";

const HUB_ICON: Record<HubId, ComponentType<{ className?: string }>> = {
  workspace: Network,
  workbench: Sparkles,
  tools: CuteCatPawIcon,
  settings: SettingsIcon,
  guide: BookOpen,
};

const SUBTAB_ICON: Record<string, LucideIcon> = {
  mindmap: Workflow,
  accounts: Users,
  studio: Home,
  queue: Clock3,
  batch: Layers,
  library: Images,
};

export function TitleBar() {
  return <div className="drag pointer-events-auto fixed inset-x-0 top-0 z-30 h-11" aria-hidden />;
}

export function Sidebar({ collapsed }: { collapsed: boolean }) {
  const r = useRoute();
  const counts = useUi((s) => s.snap?.counts);
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const externalJobs = useUi((s) => s.snap?.externalJobs ?? []);
  const engine = useUi((s) => s.snap?.engine);
  const connected = useUi((s) => s.connected);
  const [hover, setHover] = useState<string | null>(null);
  const updateDot = useUpdateDot();
  const wellness = useWellnessStatus();
  const isZh = getLocale() === "zh";
  // An employee that has work waiting but no account to do it on is the one thing here that needs the person.
  const staffDot = useUi((s) => (s.snap?.employees ?? []).some((e) => e.openTasks > 0 && (e.status === "needs_account" || e.accountTrouble !== null)));
  const extActiveCount = countActiveExternalJobs(externalJobs);
  const totalUnfinished = (counts?.unfinished ?? 0) + extActiveCount;
  const reviewOrFailDot = Boolean(counts && (counts.review > 0 || counts.failedUnseen > 0)) || externalJobs.some((j) => j.state === "waiting_browser");
  const currentHub = hubForPath(r.path);
  const shown = accounts.slice(0, 5);
  const shownExt = externalAccounts.slice(0, Math.max(0, 6 - shown.length));
  const totalAccCount = accounts.length + externalAccounts.length;
  const more = totalAccCount - shown.length - shownExt.length;
  return (
    <nav aria-label={t("Điều hướng chính")} className={cx("glass relative z-20 m-3 mr-0 flex shrink-0 flex-col rounded-lg transition-[width] duration-200", IS_MAC ? "pt-9" : "pt-3", collapsed ? "w-[72px] items-center" : "w-[264px]")}>
      <div className={cx("drag flex h-12 items-center gap-2.5", collapsed ? "justify-center" : "px-5")}>
        <img src={logo} alt="" width={30} height={30} className="size-[30px] rounded-[9px]" />
        {!collapsed && (
          <span className="flex items-center gap-1.5 text-md font-semibold tracking-tight text-ink">
            <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-accent" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <path d="M12 2v20M4.93 6l14.14 12M19.07 6 4.93 18" />
              <path d="m9.5 4.5 2.5 2 2.5-2M9.5 19.5l2.5-2 2.5 2M4 9.5l2.7-.2-.8 2.6M18.1 12.1l-.8 2.6 2.7-.2" />
            </svg>
            <span>New-muse</span>
            <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-ink">
              {t("Phiên bản Giáng Sinh")}
            </span>
          </span>
        )}
      </div>
      <ul className={cx("mt-3 flex flex-col gap-1", collapsed ? "items-center px-2" : "px-3")}>
        {SIDEBAR_HUBS.map((hub) => {
          const Icon = HUB_ICON[hub.id];
          const on = currentHub === hub.id;
          const badge = hub.id === "workbench" && totalUnfinished > 0 ? totalUnfinished : 0;
          const dot = hub.id === "workbench" && reviewOrFailDot;
          const label = hub.id === "settings" || hub.id === "guide" ? tc("nav", hub.label) : t(hub.label);
          return (
            <li key={hub.id} className={collapsed ? "" : "w-full"}>
              <button
                type="button"
                onClick={() => navigate(hub.route)}
                aria-current={on ? "page" : undefined}
                aria-label={collapsed ? label : undefined}
                aria-keyshortcuts={`Control+${hub.shortcut}`}
                title={collapsed ? `${label} (Ctrl+${hub.shortcut})` : `Ctrl+${hub.shortcut}`}
                className={cx(
                  "relative flex h-11 items-center gap-3 rounded-[14px] text-base transition-colors duration-150",
                  collapsed ? "w-11 justify-center" : "w-full px-3.5",
                  on ? "bg-surface font-semibold text-ink shadow-sm" : "text-ink-2 hover:bg-surface/60 hover:text-ink",
                )}
              >
                <Icon className="size-[19px] shrink-0" aria-hidden />
                {!collapsed && <span className="flex-1 text-left">{label}</span>}
                {badge > 0 && !collapsed && (
                  <span className="min-w-6 rounded-full bg-ink/8 px-2 py-0.5 text-center text-xs font-semibold text-ink" aria-label={t("{badge} lượt chưa xong", { badge })}>
                    {badge > 999 ? "999+" : formatNumber(badge)}
                  </span>
                )}
                {dot && <span className={cx("rounded-full bg-attention", collapsed ? "absolute right-1.5 top-1.5 size-2" : "size-2")} aria-label={t("Có lượt cần anh xem")} />}
                {hub.id === "workspace" && staffDot && <span className={cx("rounded-full bg-attention", collapsed ? "absolute right-1.5 top-1.5 size-2" : "size-2")} aria-label={t("Có nhân viên đang chờ tài khoản")} />}
                {hub.id === "settings" && updateDot && <span className={cx("rounded-full bg-accent", collapsed ? "absolute right-1.5 top-1.5 size-2" : "size-2")} aria-label={t("Có bản mới")} />}
              </button>
            </li>
          );
        })}
      </ul>
      <div className={cx("mt-5 h-px bg-line", collapsed ? "mx-3 w-10" : "mx-5")} />
      <div className={cx("scroll-area mt-4 min-h-0 flex-1 overflow-x-hidden", collapsed ? "px-2" : "px-3")}>
        {!collapsed && (
          <div className="mb-2 flex items-center justify-between px-2 text-sm font-medium text-ink-2">
            <span>{tc("nav", "Tài khoản")}</span>
            {totalAccCount > 0 && <span className="font-mono text-xs text-ink-3">{formatNumber(totalAccCount)}</span>}
          </div>
        )}
        {totalAccCount === 0 && !collapsed && (
          <button type="button" onClick={() => navigate("/accounts")} className="w-full rounded-[14px] px-2 py-2 text-left text-sm text-ink-2 hover:bg-surface/60">
            {t("Chưa có tài khoản — bấm để thêm")}
          </button>
        )}
        <ul className={cx("flex flex-col", collapsed ? "items-center gap-2" : "gap-0.5")}>
          {shown.map((a) => {
            const st = accountStatus(a);
            return (
              <li key={a.id} className="relative w-full" onMouseEnter={() => setHover(a.id)} onMouseLeave={() => setHover(null)}>
                <button
                  type="button"
                  onClick={() => navigate(`/accounts?focus=${a.id}`)}
                  onContextMenu={(e) => openAvatarContextMenu(e, { kind: "muse", account: a })}
                  className={cx("flex w-full items-center gap-3 rounded-[14px] py-1.5 text-left hover:bg-surface/60", collapsed ? "justify-center px-0" : "px-2")}
                  aria-label={`${a.alias} — ${st.label}`}
                >
                  <span className="relative shrink-0">
                    <Avatar account={a} size={collapsed ? 40 : 44} />
                  </span>
                  {!collapsed && (
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-medium text-ink">{a.alias}</span>
                      <span className="block truncate text-sm text-ink-2">{a.state === "busy" && a.currentJobId ? t("Đang tạo") : st.label}</span>
                    </span>
                  )}
                </button>
                {hover === a.id && (a.stateNote || collapsed) && (
                  <div role="tooltip" className="glass-strong pointer-events-none absolute left-full top-1 z-50 ml-2 w-56 rounded-md px-3 py-2 text-sm text-ink">
                    <div className="font-medium">{a.alias}</div>
                    <div className="text-ink-2">{st.label}</div>
                    {a.stateNote && <div className="mt-1 text-ink-2">{t(a.stateNote)}</div>}
                  </div>
                )}
              </li>
            );
          })}
          {shownExt.map((ea) => {
            const meta = EXTERNAL_PLATFORM_META[ea.platform];
            const ready = ea.state === "ready";
            const paused = ea.state === "paused";
            return (
              <li key={`ext-${ea.id}`} className="relative w-full">
                <button
                  type="button"
                  onClick={() => navigate(`/accounts?platform=${ea.platform}&focus=${ea.id}`)}
                  onContextMenu={(e) => openAvatarContextMenu(e, { kind: "external", account: ea })}
                  className={cx("flex w-full items-center gap-3 rounded-[14px] py-1.5 text-left hover:bg-surface/60", collapsed ? "justify-center px-0" : "px-2")}
                  title={`${ea.alias} · ${t(meta.shortLabel)}`}
                >
                  <span className={cx("relative flex shrink-0 items-center justify-center rounded-full bg-cyan-500/12 text-cyan-700 dark:text-cyan-300", collapsed ? "size-10" : "size-11")}>
                    <Globe className="size-5" aria-hidden />
                    <span className={cx("absolute bottom-0 right-0 size-2.5 rounded-full ring-2 ring-surface", ready ? "bg-ok" : paused ? "bg-ink-3" : "bg-attention")} />
                  </span>
                  {!collapsed && (
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{ea.alias}</span>
                      <span className="block truncate text-xs text-ink-2">
                        {t(meta.shortLabel)} · {ea.transport === "api" ? "API" : t("Trình duyệt")}
                      </span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        {more > 0 && (
          <button type="button" onClick={() => navigate("/accounts")} className={cx("mt-1 rounded-[14px] py-1.5 text-sm font-medium text-ink-2 hover:bg-surface/60", collapsed ? "w-11" : "w-full px-2 text-left")}>
            +{more}
          </button>
        )}
      </div>
      {(!connected || engine?.diskState !== "ok") && (
        <div className={cx("m-3 rounded-md bg-attention-soft p-2.5 text-sm text-ink", collapsed && "p-2")} role="status">
          {!connected ? (
            <span className="flex items-center gap-2">
              <Plug className="size-4 shrink-0 text-attention-ink" aria-hidden />
              {!collapsed && t("Đang kết nối lại…")}
            </span>
          ) : (
            <span className="flex items-center gap-2">
              <HardDrive className="size-4 shrink-0 text-attention-ink" aria-hidden />
              {!collapsed && t("Ổ đĩa còn {diskFreeBytes}", { diskFreeBytes: formatBytes(engine?.diskFreeBytes ?? 0) })}
            </span>
          )}
        </div>
      )}
      {collapsed ? (
        <div className="flex flex-col items-center gap-1 pb-3 pt-1">
          <button
            type="button"
            onClick={() => navigate("/tools")}
            title={
              wellness?.shutdown.active && !wellness.shutdown.previewOnly
                ? `${isZh ? "定时关机" : "Shutdown"} ${formatWellnessCountdown(wellness.shutdown.remainingSec)}`
                : wellness?.eyePhase === "working" || wellness?.eyePhase === "pre_break"
                  ? `${isZh ? "护眼倒计时" : "Eye care"} ${formatWellnessCountdown(wellness.eyeRemainingSec)}`
                  : isZh
                    ? "小猫护眼与定时关机"
                    : "Eye Care & Shutdown"
            }
            className="relative flex h-9 w-11 items-center justify-center rounded-[12px] text-amber-600 transition-colors hover:bg-surface/60 dark:text-amber-300"
          >
            <CuteCatFaceIcon className="size-6" />
            {(wellness?.eyePhase === "working" || wellness?.eyePhase === "pre_break" || (wellness?.shutdown.active && !wellness.shutdown.previewOnly)) && (
              <span className="absolute right-1.5 top-1 size-2 rounded-full bg-ok" />
            )}
          </button>
          <ThemeToggle />
          <LanguageToggle origin="sidebar" />
        </div>
      ) : (
        <div className="flex flex-col gap-2 px-5 pb-3 pt-2">
          {/* Cozy Mini Running-Cat Eye-Care & Shutdown Capsule */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/8 px-2.5 py-1.5">
            <button
              type="button"
              onClick={() => navigate("/tools")}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              title={isZh ? "打开护眼小猫与定时关机助手" : "Open Eye Care & Power Helper"}
            >
              <CuteCatFaceIcon className="size-6 shrink-0" />
              <div className="min-w-0 flex-1">
                {wellness?.shutdown.active && !wellness.shutdown.previewOnly ? (
                  <>
                    <div className="flex items-center gap-1 truncate text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                      <Moon className="size-3 shrink-0" />
                      <span>{isZh ? "定时电源" : "Power"}</span>
                    </div>
                    <div className="font-mono text-[11px] font-bold text-ink">
                      {formatWellnessCountdown(wellness.shutdown.remainingSec)}
                    </div>
                  </>
                ) : wellness?.eyePhase === "working" || wellness?.eyePhase === "pre_break" || wellness?.eyePhase === "paused" ? (
                  <>
                    <div className="truncate text-[11px] font-semibold text-ink">
                      {wellness.eyePhase === "paused" ? (isZh ? "护眼已暂停" : "Eye Paused") : isZh ? "护眼守护中" : "Eye Care"}
                    </div>
                    <div className="font-mono text-[11px] font-bold text-accent-ink">
                      {formatWellnessCountdown(wellness.eyeRemainingSec)}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="truncate text-[11px] font-semibold text-ink">
                      {isZh ? "护眼小猫助手" : "Cat Eye Care"}
                    </div>
                    <div className="truncate text-[10px] text-ink-2">
                      {isZh ? "点此开启护屏/关机" : "Click to set timer"}
                    </div>
                  </>
                )}
              </div>
            </button>
            {(wellness?.eyePhase === "working" || wellness?.eyePhase === "pre_break" || wellness?.eyePhase === "paused") && (
              <button
                type="button"
                onClick={() => {
                  const cmd = wellness.eyePhase === "paused" ? "wellness.resumeEye" : "wellness.pauseEye";
                  void call(cmd, {}, { quiet: true })
                    .then((res) => res && setWellnessStatus(res as never))
                    .catch(() => undefined);
                }}
                title={wellness.eyePhase === "paused" ? (isZh ? "继续护眼计时" : "Resume") : isZh ? "暂停护眼计时" : "Pause"}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface/80 text-ink-2 hover:bg-surface hover:text-ink"
              >
                {wellness.eyePhase === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              </button>
            )}
          </div>
          <ThemeSwitch compact />
          <LanguageSwitch origin="sidebar" compact />
        </div>
      )}
      <SidebarCredit collapsed={collapsed} />
    </nav>
  );
}

/** Build 6.12 — Sleek secondary top navigation bar for the 2 core hubs (Workspace & Automation Workbench). */
export function HubTopBar() {
  const r = useRoute();
  const counts = useUi((s) => s.snap?.counts);
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const externalJobs = useUi((s) => s.snap?.externalJobs ?? []);
  const hub = hubForPath(r.path);
  const tabs = subTabsForHub(hub);
  if (tabs.length === 0) return null;

  const activeId = activeSubTabForPath(r.path);
  const extActive = countActiveExternalJobs(externalJobs);
  const queueBadge = (counts?.unfinished ?? 0) + extActive;
  const queueDot = Boolean(counts && (counts.review > 0 || counts.failedUnseen > 0)) || externalJobs.some((j) => j.state === "waiting_browser");
  const totalAccounts = accounts.length + externalAccounts.length;
  const hubTitle = SIDEBAR_HUBS.find((h) => h.id === hub)?.label ?? "";

  return (
    <div className="shrink-0 px-6 pt-1 pb-2">
      <div className="glass inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full px-2 py-1.5 shadow-xs">
        <span className="hidden px-2.5 text-xs font-semibold text-ink-3 sm:inline">{t(hubTitle)}</span>
        <span className="hidden h-4 w-px bg-line sm:inline-block" aria-hidden />
        <div role="tablist" aria-label={t(hubTitle)} className="flex flex-wrap items-center gap-1">
          {tabs.map((tab) => {
            const Icon = SUBTAB_ICON[tab.id] ?? Home;
            const on = activeId === tab.id;
            const label = tab.id === "queue" || tab.id === "batch" || tab.id === "library" ? tc("nav", tab.label) : t(tab.label);
            const badge = tab.id === "queue" && queueBadge > 0 ? queueBadge : tab.id === "accounts" && totalAccounts > 0 ? totalAccounts : 0;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={on}
                title={`${label} (Ctrl+${tab.shortcut})`}
                onClick={() => navigate(tab.route)}
                className={cx(
                  "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
                  on ? "bg-ink text-on-ink shadow-xs" : "text-ink-2 hover:bg-ink/6 hover:text-ink",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{label}</span>
                {badge > 0 && (
                  <span className={cx("rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none", on ? "bg-on-ink/20 text-on-ink" : "bg-ink/8 text-ink-2")}>
                    {badge > 999 ? "999+" : formatNumber(badge)}
                  </span>
                )}
                {tab.id === "queue" && queueDot && <span className="size-1.5 rounded-full bg-attention" aria-hidden />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** S10 — system banners: lost engine connection, Muse UI changed, disk low. */
export function SystemBanners() {
  const engine = useUi((s) => s.snap?.engine);
  const connected = useUi((s) => s.connected);
  const recovered = useUi((s) => s.snap?.recovered);
  const [hideDisk, setHideDisk] = useState(false);
  const items: React.ReactNode[] = [];
  if (!connected)
    items.push(
      <Banner key="conn" tone="danger" icon={<Plug className="size-4" />} title={t("Đang kết nối lại…")} body={t("Bộ máy chạy nền không trả lời. Các lượt vẫn được lưu an toàn trên máy; tạm khoá thao tác cho đến khi nối lại.")}>
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} onClick={() => location.reload()}>
          {t("Tải lại giao diện")}
        </Button>
      </Banner>,
    );
  if (engine?.uiChangedKinds.length)
    items.push(
      <Banner key="ui" tone="attention" icon={<Wrench className="size-4" />} title={t("Muse vừa đổi giao diện")} body={t("Em tạm dừng các lượt {value} để không gửi sai. Các lượt khác vẫn chạy.", { value: engine.uiChangedKinds.map((k) => (k === "image" ? t("ảnh") : "video")).join(t(" và ")) })}>
        <Button size="sm" variant="secondary" onClick={() => void call("engine.clearUiChanged", { site: "muse" })}>
          {t("Thử lại")}
        </Button>
      </Banner>,
    );
  if (engine && engine.diskState !== "ok" && !hideDisk)
    items.push(
      <Banner key="disk" tone={engine.diskState === "paused" ? "danger" : "attention"} icon={<HardDrive className="size-4" />} title={engine.diskState === "paused" ? t("Ổ đĩa gần đầy — đã tạm dừng tải về") : t("Ổ đĩa sắp đầy")} body={t("Còn {diskFreeBytes} trống ở thư mục thư viện.", { diskFreeBytes: formatBytes(engine.diskFreeBytes ?? 0) })}>
        <Button size="sm" variant="secondary" onClick={() => navigate("/settings/general")}>
          {t("Mở Cài đặt")}
        </Button>
        {engine.diskState === "warn" && (
          <IconButton label={t("Ẩn")} size="sm" onClick={() => setHideDisk(true)}>
            <X className="size-4" />
          </IconButton>
        )}
      </Banner>,
    );
  if (recovered && (recovered.recovered > 0 || recovered.review > 0))
    items.push(
      <Banner key="rec" tone="info" icon={<CheckCircle2 className="size-4" />} title={t("Đã khôi phục {recovered} lượt{value}", { recovered: formatNumber(recovered.recovered), value: recovered.review ? t(" · {review} cần xem", { review: formatNumber(recovered.review) }) : "" })} body={t("Hàng chờ được giữ nguyên từ lần mở trước.")}>
        {recovered.review > 0 && (
          <Button size="sm" variant="secondary" onClick={() => navigate("/queue?f=review")}>
            {t("Xem")}
          </Button>
        )}
        <IconButton
          label={t("Ẩn")}
          size="sm"
          onClick={() => {
            void call("app.dismissRecovered");
            setState((s) => ({ snap: s.snap ? { ...s.snap, recovered: null } : s.snap }));
          }}
        >
          <X className="size-4" />
        </IconButton>
      </Banner>,
    );
  if (!items.length) return null;
  return <div className="flex flex-col gap-2 px-8 pt-3">{items}</div>;
}

function Banner({ tone, icon, title, body, children }: { tone: "danger" | "attention" | "info"; icon: React.ReactNode; title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("glass-card flex items-center gap-3 rounded-md px-4 py-2.5", tone === "danger" ? "border-l-4 border-l-danger" : tone === "attention" ? "border-l-4 border-l-attention" : "border-l-4 border-l-accent")}>
      <span className={cx("shrink-0", tone === "danger" ? "text-danger-ink" : tone === "attention" ? "text-attention-ink" : "text-accent-ink")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-base font-medium text-ink">{title}</div>
        {body && <div className="text-sm text-ink-2">{body}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const live = useUi((s) => s.live);
  useUi((s) => s.snap?.settings.language); // notices on screen are worded again when the language changes
  const overlays = useOverlays();
  return (
    <>
      <div aria-live="polite" className="sr-only">
        {live}
      </div>
      {/* Never over an overlay's buttons: beneath a modal's scrim; top-left (empty canvas / page header) beside a right panel. */}
      {/* Bottom-right sits above the Studio composer (its height is published as --composer-clear) so the send button stays reachable. */}
      <div data-toasts className={cx("pointer-events-none fixed flex w-[360px] flex-col gap-2", overlays.modal ? "z-40" : "z-[70]", overlays.side && !overlays.modal ? "left-5 top-5" : "right-5 bottom-[calc(var(--composer-clear,0px)+20px)]")}>
        {toasts.map((item) => (
          <div key={item.id} role={item.tone === "danger" ? "alert" : "status"} className="glass-strong pointer-events-auto flex items-start gap-3 rounded-md px-4 py-3">
            <span className={cx("mt-0.5 shrink-0", item.tone === "ok" ? "text-ok-ink" : item.tone === "danger" ? "text-danger-ink" : item.tone === "attention" ? "text-attention-ink" : "text-accent-ink")}>
              {item.tone === "ok" ? <CheckCircle2 className="size-4" /> : item.tone === "info" ? <Info className="size-4" /> : <AlertTriangle className="size-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-base font-medium text-ink">{item.vi ? t(item.vi.title) : item.title}</div>
              {(item.vi ? item.vi.body : item.body) && <div className="mt-0.5 text-sm text-ink-2">{item.vi ? t(item.vi.body) : item.body}</div>}
              {(item.route || item.action) && (
                <button
                  type="button"
                  className="mt-1.5 text-sm font-semibold text-accent-ink hover:underline"
                  onClick={() => {
                    if (item.action) item.action.run();
                    else if (item.route) navigate(item.route);
                    dismissToast(item.id);
                  }}
                >
                  {item.action?.label ?? t("Mở")}
                </button>
              )}
            </div>
            <IconButton label={t("Đóng thông báo")} size="sm" className="-mr-2 -mt-1" onClick={() => dismissToast(item.id)}>
              <X className="size-3.5" />
            </IconButton>
          </div>
        ))}
      </div>
    </>
  );
}
