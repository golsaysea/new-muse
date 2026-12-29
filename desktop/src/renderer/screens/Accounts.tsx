import { AppWindow, Check, ChevronDown, ChevronUp, Eye, Gauge, Globe, IdCard, LayoutGrid, LayoutList, LogIn, Maximize2, MessageSquare, MonitorPlay, MoreHorizontal, Pause, Pencil, Play, Plus, RefreshCw, Shield, ShieldCheck, Trash2, Unplug, Upload, Users, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CAPABILITY_LABEL } from "@shared/capabilities";
import { QUOTA_TIER_CHIP, quotaView } from "@shared/quota";
import { ALIAS_MAX } from "@shared/constants";
import { formatLatency, formatNumber, formatTime } from "@shared/format";
import type { Account, CapabilityKey, Proxy } from "@shared/types";
import { validateAlias } from "@shared/validate";
import { namesSummary, proxyUsers, suggestProxy } from "@shared/proxyShare";
import { Avatar } from "../components/Avatar";
import { BulkAccountImportDialog, SafeLoginQueuePanel } from "../components/BulkAccountDialog";
import { ExternalAccountDialog, ExternalAccountsGrid } from "../components/ExternalAccountsPanel";
import { AccountSecurityBar } from "../components/AccountSecurityBar";
import { openAvatarContextMenu, openQuickDirectChat } from "../components/QuickAccountPopovers";
import { EXTERNAL_PLATFORMS, EXTERNAL_PLATFORM_META, type ExternalAccount, type ExternalPlatform } from "@shared/externalAccounts";
import { Band } from "../components/EmployeeBits";
import { ProxyPicker, SYSTEM_PROXY_SENTINEL } from "../components/ProxyPicker";
import { Confirm, Dialog, Menu } from "../components/Overlay";
import { Button, Empty, Field, IconButton, Pill, SectionTitle, Spinner, Switch, TextInput } from "../components/ui";
import { act, call } from "../lib/api";
import { bindOrLoginMuseAccountForEmployee, cancelAccountAutoBind } from "../lib/autoBind";
import { useEmployees } from "../lib/employees";
import { navigate, useRoute } from "../lib/router";
import { pushToast, useUi, type LoginProgressView } from "../lib/store";
import { accountStatus, AVATARS, avatarNames, cx } from "../lib/ui";
import { QuotaPanel } from "./QuotaPanel";
import { ExecutionBlock } from "./Execution";
import { getLocale, t, tc } from "@shared/i18n";

// S07 roster · S07a add · S07b preview · S07c takeover/login · S07d remove (AC-ACC-*).

export function Accounts() {
  const r = useRoute();
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const pendingBinds = useUi((s) => s.pendingBinds);
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const [platformTab, setPlatformTab] = useState<"muse" | ExternalPlatform>("muse");
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [subFilter, setSubFilter] = useState<"all" | "ready" | "busy" | "needs_login" | "bound" | "idle_pool">("all");
  const [viewMode, setViewMode] = useState<"compact" | "list" | "full">(() => {
    try {
      const saved = localStorage.getItem("new-muse-accounts-view");
      if (saved === "compact" || saved === "list" || saved === "full") return saved;
    } catch {
      /* ignore */
    }
    return "compact";
  });
  const chooseViewMode = (m: "compact" | "list" | "full") => {
    setViewMode(m);
    try {
      localStorage.setItem("new-muse-accounts-view", m);
    } catch {
      /* ignore */
    }
  };
  const employees = useEmployees();
  const employeeByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of employees) {
      if (emp.accountId) map.set(emp.accountId, emp.name);
    }
    return map;
  }, [employees]);
  const routePlatform = new URLSearchParams(r.path.split("?")[1] ?? "").get("platform");
  useEffect(() => {
    if (routePlatform === "muse") setPlatformTab("muse");
    else if (routePlatform && EXTERNAL_PLATFORMS.includes(routePlatform as ExternalPlatform)) {
      setPlatformTab(routePlatform as ExternalPlatform);
    }
  }, [routePlatform]);
  const [extDialog, setExtDialog] = useState<{ platform: ExternalPlatform; initial: ExternalAccount | null } | null>(null);
  const [adding, setAdding] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [loginHints, setLoginHints] = useState<Record<string, string>>({});
  const [webmailUrls, setWebmailUrls] = useState<Record<string, string>>({});
  const [pendingQueueIds, setPendingQueueIds] = useState<string[] | null>(null);
  const [rename, setRename] = useState<Account | null>(null);
  useEffect(() => {
    void call<Record<string, string>>("account.loginHints", {}, { quiet: true })
      .then((h) => h && setLoginHints(h))
      .catch(() => undefined);
    void call<Record<string, string>>("account.loginWebmails", {}, { quiet: true })
      .then((w) => w && setWebmailUrls(w))
      .catch(() => undefined);
  }, [accounts.length]);
  const [changeProxy, setChangeProxy] = useState<Account | null>(null);
  const [remove, setRemove] = useState<Account | null>(null);
  const [takeoverAsk, setTakeoverAsk] = useState<Account | null>(null);
  const focus = new URLSearchParams(r.path.split("?")[1] ?? "").get("focus");
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    if (focus) cardRefs.current.get(focus)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus]);
  const previewId = r.name === "accounts" && r.panel === "preview" ? r.id : undefined;
  const takeoverId = r.name === "accounts" && r.panel === "takeover" ? r.id : undefined;
  const takeoverQuery = new URLSearchParams(r.path.split("?")[1] ?? "");
  const takeoverSite = "muse" as const;
  const takeoverLogin = takeoverQuery.get("login") === "1";
  // In-app “Mở” on a “cần đăng nhập lại” notice: open only that site's login step, then show the stepper.
  const loginLinkId = r.name === "accounts" && r.panel === "login" ? r.id : undefined;
  const loginHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!loginLinkId || loginHandled.current === r.path) return;
    loginHandled.current = r.path;
    void act("account.openLogin", { id: loginLinkId, site: takeoverSite }).then((ok) =>
      navigate(ok ? `/accounts/${loginLinkId}/takeover?login=1` : `/accounts?focus=${loginLinkId}`, { replace: true }),
    );
  }, [loginLinkId, takeoverSite, r.path]);

  const startTakeover = (a: Account) => {
    if (a.state === "busy" && a.currentJobId) setTakeoverAsk(a);
    else {
      void act("account.takeoverStart", { id: a.id, mode: "now" }, L(`已原地打开「${a.alias}」控制窗`, `Opened "${a.alias}" control window in place`));
    }
  };

  const filteredMuseAccounts = useMemo(() => {
    return accounts.filter((a) => {
      if (subFilter === "ready") return a.state === "ready";
      if (subFilter === "busy") return a.state === "busy";
      if (subFilter === "needs_login") return a.state === "new" || a.state === "needs_login" || a.state === "checkpoint" || a.state === "proxy_error";
      if (subFilter === "bound") return employeeByAccountId.has(a.id);
      if (subFilter === "idle_pool") return !employeeByAccountId.has(a.id);
      return true;
    });
  }, [accounts, subFilter, employeeByAccountId]);

  const activeExternalAccounts = useMemo(
    () => (platformTab === "muse" ? [] : externalAccounts.filter((a) => a.platform === platformTab)),
    [externalAccounts, platformTab],
  );

  return (
    <div className="flex h-full">
      <div className="scroll-area min-w-0 flex-1 px-8 pt-6">
        <SectionTitle
          sub={
            platformTab === "muse"
              ? t("{accountsCount} tài khoản · {itemsCount} đang nhận việc", {
                  accountsCount: formatNumber(accounts.length),
                  itemsCount: formatNumber(accounts.filter((a) => a.state === "ready" || a.state === "busy").length),
                })
              : t("{accountsCount} tài khoản · {itemsCount} sẵn sàng", {
                  accountsCount: formatNumber(activeExternalAccounts.length),
                  itemsCount: formatNumber(activeExternalAccounts.filter((a) => a.state === "ready").length),
                })
          }
          actions={
            platformTab === "muse" ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button icon={<Upload className="size-4" />} onClick={() => setBulkOpen(true)}>
                  {t("Nhập hàng loạt")}
                </Button>
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                  {t("Thêm tài khoản")}
                </Button>
              </div>
            ) : (
              <Button
                variant="primary"
                icon={<Plus className="size-4" />}
                onClick={() => setExtDialog({ platform: platformTab, initial: null })}
              >
                {t("Thêm {platform}", { platform: t(EXTERNAL_PLATFORM_META[platformTab].label) })}
              </Button>
            )
          }
        >
          {tc("nav", "Tài khoản")}
        </SectionTitle>

        {/* Multi-Platform Account Series Tabs (Muse / ChatGPT / Flow-Google / Arena AI / Hedra / Social-Web) */}
        <AccountSecurityBar accounts={accounts} externalAccounts={externalAccounts} />

        <div className="mt-4 flex flex-wrap items-center gap-1.5 border-b border-line pb-3">
          <button
            type="button"
            onClick={() => setPlatformTab("muse")}
            className={cx(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors",
              platformTab === "muse"
                ? "border-accent bg-accent-soft text-accent-ink"
                : "border-line bg-surface/70 text-ink-2 hover:bg-surface hover:text-ink",
            )}
          >
            <span>{t("Tài khoản Muse")}</span>
            <span className="rounded-full bg-ink/8 px-1.5 py-0.5 font-mono text-[10px]">{formatNumber(accounts.length)}</span>
          </button>
          {EXTERNAL_PLATFORMS.map((pid) => {
            const count = externalAccounts.filter((x) => x.platform === pid).length;
            const active = platformTab === pid;
            return (
              <button
                key={pid}
                type="button"
                onClick={() => setPlatformTab(pid)}
                className={cx(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors",
                  active
                    ? "border-cyan-600/60 bg-cyan-500/15 text-cyan-800 dark:text-cyan-200"
                    : "border-line bg-surface/70 text-ink-2 hover:bg-surface hover:text-ink",
                )}
              >
                <span>{t(EXTERNAL_PLATFORM_META[pid].shortLabel)}</span>
                <span className="rounded-full bg-ink/8 px-1.5 py-0.5 font-mono text-[10px]">{formatNumber(count)}</span>
              </button>
            );
          })}
        </div>

        {platformTab === "muse" ? (
          <>
            {Object.values(pendingBinds).length > 0 && (
              <div className="mt-4 flex flex-col gap-1.5 rounded-xl border border-accent/40 bg-accent-soft/40 px-3.5 py-2.5 text-xs">
                {Object.values(pendingBinds).map((info) => (
                  <div key={info.accountId} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <Spinner />
                      {t("Đang chờ bạn đăng nhập tài khoản Muse “{alias}” — xong sẽ tự gắn cho {name}", {
                        alias: info.alias,
                        name: info.employeeName,
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => navigate(`/accounts/${info.accountId}/takeover?login=1`)}>
                        {t("Mở trang hướng dẫn đăng nhập")}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => cancelAccountAutoBind(info.accountId)}>
                        {t("Huỷ")}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <SafeLoginQueuePanel
              accounts={accounts}
              loginHints={loginHints}
              webmailUrls={webmailUrls}
              pendingStartIds={pendingQueueIds}
              onClearPendingStart={() => setPendingQueueIds(null)}
            />
            {accounts.length === 0 ? (
              <Empty
                icon={<Users className="size-6" />}
                title={t("Chưa có tài khoản nào")}
                body={t("Thêm tài khoản Muse đầu tiên: em gán cho nó một proxy rồi mở cửa sổ để anh đăng nhập. Em không lưu mật khẩu.")}
                action={
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                    {t("Thêm tài khoản")}
                  </Button>
                }
              />
            ) : (
              <>
                {/* 2nd-Level Sub-Category Filter + Local View Mode Switcher (Compact / List / Full Preview) */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {(
                      [
                        ["all", L("全部", "All"), accounts.length],
                        ["ready", L("就绪可用", "Ready"), accounts.filter((a) => a.state === "ready").length],
                        ["busy", L("忙碌中", "Busy"), accounts.filter((a) => a.state === "busy").length],
                        ["needs_login", L("需登录/异常", "Needs Login"), accounts.filter((a) => a.state === "new" || a.state === "needs_login" || a.state === "checkpoint" || a.state === "proxy_error").length],
                        ["bound", L("已绑员工", "Assigned"), accounts.filter((a) => employeeByAccountId.has(a.id)).length],
                        ["idle_pool", L("空闲账号池", "Free Pool"), accounts.filter((a) => !employeeByAccountId.has(a.id)).length],
                      ] as const
                    ).map(([key, label, count]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSubFilter(key)}
                        className={cx(
                          "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
                          subFilter === key
                            ? "border-ink/30 bg-ink text-on-ink font-medium"
                            : "border-line bg-surface/65 text-ink-2 hover:bg-surface hover:text-ink",
                        )}
                      >
                        <span>{label}</span>
                        <span className={cx("font-mono text-[10px]", subFilter === key ? "opacity-80" : "text-ink-3")}>{formatNumber(count)}</span>
                      </button>
                    ))}
                  </div>
                  <div className="inline-flex items-center rounded-full border border-line bg-surface/80 p-0.5 text-xs" role="group" aria-label={L("视图模式", "View Mode")}>
                    <button
                      type="button"
                      onClick={() => chooseViewMode("compact")}
                      className={cx("inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium transition-colors", viewMode === "compact" ? "bg-ink text-on-ink" : "text-ink-2 hover:text-ink")}
                    >
                      <LayoutGrid className="size-3.5" />
                      <span>{L("精简卡片", "Compact")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => chooseViewMode("list")}
                      className={cx("inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium transition-colors", viewMode === "list" ? "bg-ink text-on-ink" : "text-ink-2 hover:text-ink")}
                    >
                      <LayoutList className="size-3.5" />
                      <span>{L("紧凑列表", "List")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => chooseViewMode("full")}
                      className={cx("inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium transition-colors", viewMode === "full" ? "bg-ink text-on-ink" : "text-ink-2 hover:text-ink")}
                    >
                      <Maximize2 className="size-3.5" />
                      <span>{L("大图预览", "Expanded")}</span>
                    </button>
                  </div>
                </div>

                {filteredMuseAccounts.length === 0 ? (
                  <p className="mt-8 text-center text-sm text-ink-2">{L("当前二级分类下暂无账号", "No accounts in this category")}</p>
                ) : viewMode === "list" ? (
                  <div className="mt-4 flex flex-col gap-1.5 pb-8">
                    {filteredMuseAccounts.map((a) => (
                      <div key={a.id} ref={(el) => void (el ? cardRefs.current.set(a.id, el) : cardRefs.current.delete(a.id))}>
                        <AccountCard
                          account={a}
                          employeeName={employeeByAccountId.get(a.id) ?? null}
                          viewMode="list"
                          proxy={proxies.find((p) => p.id === a.proxyId) ?? null}
                          sharedWith={a.proxyId ? proxyUsers(a.proxyId, accounts, a.id).map((u) => u.alias) : []}
                          highlight={focus === a.id}
                          onRename={() => setRename(a)}
                          onProxy={() => setChangeProxy(a)}
                          onRemove={() => setRemove(a)}
                          onTakeover={() => startTakeover(a)}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className={cx("mt-4 grid grid-cols-1 gap-3 pb-8", viewMode === "compact" ? "md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" : "xl:grid-cols-2 2xl:grid-cols-3 gap-4")}>
                    {filteredMuseAccounts.map((a) => (
                      <div key={a.id} ref={(el) => void (el ? cardRefs.current.set(a.id, el) : cardRefs.current.delete(a.id))}>
                        <AccountCard
                          account={a}
                          employeeName={employeeByAccountId.get(a.id) ?? null}
                          viewMode={viewMode}
                          proxy={proxies.find((p) => p.id === a.proxyId) ?? null}
                          sharedWith={a.proxyId ? proxyUsers(a.proxyId, accounts, a.id).map((u) => u.alias) : []}
                          highlight={focus === a.id}
                          onRename={() => setRename(a)}
                          onProxy={() => setChangeProxy(a)}
                          onRemove={() => setRemove(a)}
                          onTakeover={() => startTakeover(a)}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <ExternalAccountsGrid
            platform={platformTab}
            accounts={activeExternalAccounts}
            proxies={proxies}
            onAdd={() => setExtDialog({ platform: platformTab, initial: null })}
            onEdit={(acc) => setExtDialog({ platform: acc.platform, initial: acc })}
          />
        )}
      </div>
      {previewId && <PreviewPanel id={previewId} onTakeover={(a) => startTakeover(a)} />}
      {takeoverId && <TakeoverOverlay key={`${takeoverId}${takeoverLogin ? ":login" : ""}`} id={takeoverId} site={takeoverSite} loginMode={takeoverLogin} />}
      <AddAccountDialog open={adding} onClose={() => setAdding(false)} />
      <ExternalAccountDialog
        open={extDialog !== null}
        platform={extDialog?.platform ?? "chatgpt"}
        initial={extDialog?.initial ?? null}
        onClose={() => setExtDialog(null)}
      />
      <BulkAccountImportDialog
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        existingAliases={accounts.map((a) => a.alias)}
        onImported={(createdIds, hints, webmails, startQueue) => {
          setLoginHints(hints);
          setWebmailUrls(webmails);
          if (startQueue && createdIds.length > 0) setPendingQueueIds(createdIds);
        }}
      />
      {rename && <RenameDialog account={rename} onClose={() => setRename(null)} />}
      {changeProxy && <ProxyDialog account={changeProxy} onClose={() => setChangeProxy(null)} />}
      {remove && <RemoveDialog account={remove} onClose={() => setRemove(null)} />}
      <Dialog
        open={!!takeoverAsk}
        onClose={() => setTakeoverAsk(null)}
        title={t("{alias} đang tạo một lượt", { alias: takeoverAsk?.alias ?? "" })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTakeoverAsk(null)}>
              {t("Không")}
            </Button>
            <Button
              onClick={() => {
                const a = takeoverAsk!;
                setTakeoverAsk(null);
                void act("account.takeoverStart", { id: a.id, mode: "now" }).then(() => navigate(`/accounts/${a.id}/takeover`));
              }}
            >
              {t("Dừng ngay")}
            </Button>
            <Button
              variant="primary"
              data-autofocus
              onClick={() => {
                const a = takeoverAsk!;
                setTakeoverAsk(null);
                void act("account.takeoverStart", { id: a.id, mode: "afterCurrent" }, t("Sẽ chuyển sang điều khiển khi xong lượt hiện tại"));
              }}
            >
              {t("Sau lượt hiện tại")}
            </Button>
          </>
        }
      >
        {t("“Dừng ngay” sẽ chuyển lượt đang tạo sang “Cần anh xem” để không gửi trùng. “Sau lượt hiện tại” chờ lượt xong rồi mới mở cửa sổ.")}
      </Dialog>
    </div>
  );
}

function AccountCard({
  account: a,
  employeeName,
  viewMode,
  proxy,
  sharedWith,
  highlight,
  onRename,
  onProxy,
  onRemove,
  onTakeover,
}: {
  account: Account;
  employeeName: string | null;
  viewMode: "compact" | "list" | "full";
  proxy: Proxy | null;
  sharedWith: string[];
  highlight: boolean;
  onRename: () => void;
  onProxy: () => void;
  onRemove: () => void;
  onTakeover: () => void;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const st = accountStatus(a);
  const sysNet = useUi((s) => !!s.snap?.settings?.allowSystemNetwork);
  const hasRoute = !!a.proxyId || sysNet;
  const [checking, setChecking] = useState(false);
  const [ip, setIp] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(viewMode === "full");
  useEffect(() => {
    setExpanded(viewMode === "full");
  }, [viewMode]);
  const needsLogin = a.state === "new" || a.state === "needs_login";
  const caps = (Object.keys(CAPABILITY_LABEL) as CapabilityKey[]).filter((k) => !k.startsWith("vibes.") && a.capabilities[k]);
  const qv = quotaView(a.quota, Date.now());
  const quotaChip = a.state !== "limit_reached" && !qv.stale ? QUOTA_TIER_CHIP[qv.tier] : undefined;
  const usingSummary =
    a.state === "busy" && a.currentJobId
      ? L("正在执行任务", "Running job")
      : employeeName
        ? L(`员工：${employeeName}`, `Employee: ${employeeName}`)
        : L("空闲账号池", "Free pool");
  const proxySummary = proxy
    ? `${proxy.label}${proxy.country ? ` · ${proxy.country}` : ""}`
    : sysNet
      ? L("系统网络(VPN)", "System VPN")
      : L("未设代理", "No proxy");

  const menuEl = (
    <Menu
      label={t("Thao tác cho {alias}", { alias: a.alias })}
      align="end"
      width={250}
      items={[
        {
          label: L("当前页直接对话", "Quick Chat Here"),
          icon: <MessageSquare className="size-4" />,
          onSelect: () => openQuickDirectChat({ kind: "muse", account: a }),
        },
        {
          label: t("Kiểm phiên đăng nhập"),
          icon: <ShieldCheck className="size-4" />,
          onSelect: async () => {
            setChecking(true);
            const r = await act<Account>("account.checkSession", { id: a.id });
            setChecking(false);
            if (r) pushToast({ tone: r.state === "ready" ? "ok" : "attention", title: `${r.alias}: ${accountStatus(r).label}` }, 3500);
          },
        },
        { label: t("Đọc hạn mức Muse"), icon: <Gauge className="size-4" />, onSelect: () => void act("account.readQuota", { id: a.id }, t("Đã cập nhật hạn mức")) },
        {
          label: t("Xem IP ra của proxy"),
          icon: <Globe className="size-4" />,
          onSelect: async () => {
            const r = await act<{ ip: string | null; country: string | null }>("account.exitIp", { id: a.id });
            if (r) setIp(`${r.ip ?? "?"}${r.country ? ` · ${r.country}` : ""}`);
          },
        },
        { label: "", separator: true },
        a.state === "paused" ? { label: t("Tiếp tục nhận việc"), icon: <Play className="size-4" />, onSelect: () => void act("account.resume", { id: a.id }) } : { label: t("Tạm dừng nhận việc"), icon: <Pause className="size-4" />, onSelect: () => void act("account.pause", { id: a.id }) },
        { label: t("Đổi proxy"), icon: <Unplug className="size-4" />, onSelect: onProxy },
        { label: t("Đổi tên / avatar"), icon: <Pencil className="size-4" />, onSelect: onRename },
        { label: "", separator: true },
        { label: t("Xoá tài khoản"), icon: <Trash2 className="size-4" />, danger: true, onSelect: onRemove },
      ]}
      trigger={(p) => (
        <IconButton label={t("Thao tác cho {alias}", { alias: a.alias })} size="sm" {...p}>
          {checking ? <Spinner /> : <MoreHorizontal className="size-4" />}
        </IconButton>
      )}
    />
  );

  if (viewMode === "list") {
    return (
      <article
        onContextMenu={(e) => openAvatarContextMenu(e, { kind: "muse", account: a })}
        className={cx("glass-card rounded-xl px-3.5 py-2.5 transition-shadow", highlight && "ring-2 ring-accent")}
        aria-label={`${a.alias} — ${st.label}`}
      >
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex min-w-[160px] items-center gap-2.5">
            <Avatar account={a} size={32} />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-ink">{a.alias}</div>
              {a.lastActiveAt && <div className="text-[11px] text-ink-3">{formatTime(a.lastActiveAt)}</div>}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Pill tone={st.tone}>{st.label}</Pill>
            {quotaChip && <Pill tone="attention">{t(quotaChip)}</Pill>}
          </div>
          <span className="truncate rounded-full bg-ink/5 px-2.5 py-0.5 text-[11px] font-medium text-ink-2">{usingSummary}</span>
          <span className="hidden truncate text-ink-2 md:inline">{proxySummary}</span>
          <span className="font-mono text-ink-2">{L(`今日 ${formatNumber(a.todayCount)}`, `Today ${formatNumber(a.todayCount)}`)}</span>
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<MessageSquare className="size-3.5" />} onClick={() => openQuickDirectChat({ kind: "muse", account: a })}>
              {L("直聊", "Chat")}
            </Button>
            <Button size="sm" className="h-7 px-2 text-xs" icon={<MonitorPlay className="size-3.5" />} onClick={onTakeover} disabled={!hasRoute}>
              {L("控制", "Control")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              icon={expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? L("收起", "Hide") : L("详情", "Details")}
            </Button>
            {menuEl}
          </div>
        </div>
        {expanded && (
          <div className="mt-3 flex flex-col gap-3 border-t border-line pt-3">
            <QuotaPanel account={a} />
            <ExecutionBlock account={a} />
            <StaffBlock account={a} />
            {caps.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {caps.map((k) => (
                  <span key={k} className="rounded-full bg-ink/5 px-2.5 py-1 text-xs text-ink-2">
                    {t(CAPABILITY_LABEL[k])}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </article>
    );
  }

  return (
    <article
      onContextMenu={(e) => openAvatarContextMenu(e, { kind: "muse", account: a })}
      className={cx("glass-card flex flex-col rounded-lg transition-shadow", viewMode === "compact" ? "gap-3 p-3.5" : "gap-4 p-5", highlight && "ring-2 ring-accent")}
      aria-label={`${a.alias} — ${st.label}`}
    >
      <header className="flex items-start gap-3">
        <Avatar account={a} size={viewMode === "compact" ? 42 : 60} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className={cx("truncate font-semibold text-ink", viewMode === "compact" ? "text-base" : "text-lg")}>{a.alias}</h2>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Pill tone={st.tone}>{st.label}</Pill>
            <span className="truncate rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-medium text-ink-2">{usingSummary}</span>
            {quotaChip && expanded && <Pill tone="attention">{t(quotaChip)}</Pill>}
            {a.lastActiveAt && <span className="text-[11px] text-ink-3">{formatTime(a.lastActiveAt)}</span>}
          </div>
          {a.stateNote && <p className="mt-1 line-clamp-1 text-xs text-ink-2">{t(a.stateNote)}</p>}
        </div>
        {menuEl}
      </header>
      <dl className={cx("grid grid-cols-2 gap-2", viewMode === "compact" ? "text-xs" : "gap-3 text-sm")}>
        <div className="rounded-[10px] bg-ink/4 px-2.5 py-1.5">
          <dt className="text-[11px] text-ink-2">{t("Proxy")}</dt>
          <dd className="mt-0.5 flex items-center gap-1.5 truncate text-ink">
            {proxy ? (
              <>
                <span className={cx("size-2 shrink-0 rounded-full", proxy.health === "healthy" ? "bg-ok" : proxy.health === "failed" ? "bg-danger" : "bg-neutral")} aria-hidden />
                <span className="truncate">{proxySummary}</span>
              </>
            ) : sysNet ? (
              <>
                <span className="size-2 shrink-0 rounded-full bg-ok" aria-hidden />
                <span className="truncate">{t("Mạng hệ thống (VPN)")}</span>
              </>
            ) : (
              <span className="text-danger-ink">{t("Chưa có proxy")}</span>
            )}
          </dd>
          {expanded && proxy && sharedWith.length > 0 && (
            <dd className="mt-0.5 truncate text-[11px] text-ink-2" title={sharedWith.join(", ")}>
              {t("dùng chung với {names}", { names: namesSummary(sharedWith) })}
            </dd>
          )}
          {ip && <dd className="mt-0.5 font-mono text-[11px] text-ink-2">{t("IP ra {ip}", { ip })}</dd>}
        </div>
        <div className="rounded-[10px] bg-ink/4 px-2.5 py-1.5">
          <dt className="text-[11px] text-ink-2">{t("Hôm nay")}</dt>
          <dd className="mt-0.5 font-medium text-ink">{t("{todayCount} lượt", { todayCount: formatNumber(a.todayCount) })}</dd>
        </div>
      </dl>

      {expanded && (
        <div className="flex flex-col gap-3 border-t border-line/70 pt-3">
          <QuotaPanel account={a} />
          <ExecutionBlock account={a} />
          <StaffBlock account={a} />
          {caps.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {caps.map((k) => (
                <span key={k} className="rounded-full bg-ink/5 px-2.5 py-1 text-xs text-ink-2">
                  {t(CAPABILITY_LABEL[k])}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-1.5">
        {needsLogin ? (
          <Button variant="primary" size="sm" icon={<LogIn className="size-3.5" />} onClick={() => void act("account.openLogin", { id: a.id }, L(`已原地打开「${a.alias}」登录窗`, `Opened "${a.alias}" login window`))} disabled={!hasRoute} title={!hasRoute ? t("Gán proxy trước") : undefined}>
            {t("Đăng nhập")}
          </Button>
        ) : a.state === "proxy_error" ? (
          <Button variant="primary" size="sm" icon={<Unplug className="size-3.5" />} onClick={onProxy}>
            {t("Đổi proxy")}
          </Button>
        ) : a.state === "paused" ? (
          <Button variant="primary" size="sm" icon={<Play className="size-3.5" />} onClick={() => void act("account.resume", { id: a.id })}>
            {t("Tiếp tục")}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" icon={<MessageSquare className="size-3.5" />} onClick={() => openQuickDirectChat({ kind: "muse", account: a })}>
          {L("直聊", "Chat")}
        </Button>
        {a.state !== "takeover" && a.state !== "logging_in" && (
          <Button size="sm" icon={<MonitorPlay className="size-3.5" />} onClick={onTakeover} disabled={!hasRoute}>
            {t("Điều khiển")}
          </Button>
        )}
        {expanded && (
          <Button size="sm" variant="ghost" icon={<Eye className="size-3.5" />} onClick={() => navigate(`/accounts/${a.id}/preview`)}>
            {t("Xem màn hình")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          icon={expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? L("收起详情", "Less") : L("展开详情", "Details")}
        </Button>
        {a.state === "checkpoint" && <span className="self-center text-xs text-attention-ink">{t("Mở Điều khiển để tự xác minh trên Muse")}</span>}
      </footer>
    </article>
  );
}

function PreviewPanel({ id, onTakeover }: { id: string; onTakeover: (a: Account) => void }) {
  const account = useUi((s) => s.snap?.accounts.find((a) => a.id === id) ?? null);
  const frame = useUi((s) => s.previews[id]);
  useEffect(() => {
    void call("account.previewStart", { id }, { quiet: true }).catch(() => undefined);
    return () => void call("account.previewStop", { id }, { quiet: true }).catch(() => undefined);
  }, [id]);
  if (!account) return null;
  return (
    <aside className="glass m-3 ml-0 flex w-[min(46vw,620px)] shrink-0 flex-col rounded-lg" aria-label={t("Màn hình của {alias}", { alias: account.alias })}>
      <div className="flex items-center gap-3 px-5 pt-4">
        <Avatar account={account} size={32} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-semibold text-ink">{account.alias}</div>
          <div className="text-xs text-ink-2">{t("Chỉ xem · cập nhật mỗi giây")}</div>
        </div>
        <Button size="sm" variant="primary" onClick={() => onTakeover(account)}>
          {t("Điều khiển")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => navigate("/accounts")}>
          {t("Đóng")}
        </Button>
      </div>
      <div className="m-4 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-canvas-deep ring-1 ring-line">
        {frame ? <img src={frame} alt={t("Ảnh chụp màn hình trình duyệt của {alias}", { alias: account.alias })} className="max-h-full max-w-full object-contain" /> : <p className="px-6 text-center text-sm text-ink-2">{t("Không có gì đang diễn ra. Khi tài khoản làm việc, màn hình Muse sẽ hiện ở đây.")}</p>}
      </div>
    </aside>
  );
}

/** S07c / S07c2. `login` = opened right after starting a login flow: show the stepper while it runs, then go back
 * (the store shows the one summary toast). Without it: takeover / checkpoint / needs-login panel as before. */
/** Build 3.2 R155 — where the pages the Muse window opens go. */
function ExtraPagesHint() {
  return (
    <p className="flex items-start gap-2 text-sm text-ink-2">
      <AppWindow className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{t("Trang Muse mở thêm (Trung tâm tài khoản Meta, nút Kết nối của công cụ…) hiện trong cửa sổ riêng, cùng proxy của tài khoản.")}</span>
    </p>
  );
}

function TakeoverOverlay({ id, site, loginMode }: { id: string; site: "muse" | "vibes"; loginMode: boolean }) {
  const account = useUi((s) => s.snap?.accounts.find((a) => a.id === id) ?? null);
  const sysNet = useUi((s) => !!s.snap?.settings?.allowSystemNetwork);
  const progress = useUi((s) => s.logins[id] ?? null);
  const [busy, setBusy] = useState(false);
  const [mountedAt] = useState(() => Date.now());
  const [tick, setTick] = useState(0);
  const sawLogin = useRef(false);
  const sawTakeover = useRef(false);
  const loginRunning = !!progress && !progress.done;
  useEffect(() => {
    if (!account) return;
    if (loginRunning || account.state === "logging_in") {
      sawLogin.current = true;
      return;
    }
    if (account.state === "takeover") {
      sawTakeover.current = true;
      return;
    }
    if (sawLogin.current) {
      navigate("/accounts", { replace: true });
      return;
    }
    if (sawTakeover.current) {
      sawTakeover.current = false;
      if (account.state === "ready") pushToast({ tone: "ok", title: t("{alias} đã sẵn sàng", { alias: account.alias }) }, 3500);
      navigate("/accounts", { replace: true });
      return;
    }
    if (loginMode) {
      // The flow's first event arrives within one event batch; a flow that finished at once (all steps already
      // logged in) never shows the stepper, so leave after a short grace period.
      const left = 1500 - (Date.now() - mountedAt);
      if (left <= 0) {
        navigate("/accounts", { replace: true });
        return;
      }
      const timer = setTimeout(() => setTick((x) => x + 1), left);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [account, loginRunning, loginMode, mountedAt, tick]);
  if (!account) return null;
  if (loginRunning) return <LoginStepper account={account} progress={progress!} />;
  if (loginMode) return null;
  const login = account.state === "logging_in";
  const takeover = account.state === "takeover";
  const needs = account.state === "needs_login" || account.state === "new" || account.state === "checkpoint";
  return (
    <Dialog
      open
      onClose={() => navigate("/accounts")}
      title={login ? t("Đăng nhập Muse cho {alias}", { alias: account.alias }) : takeover ? t("Anh đang điều khiển {alias}", { alias: account.alias }) : `${account.alias}: ${accountStatus(account).label}`}
      width={540}
      footer={
        login ? (
          <>
            <Button variant="ghost" onClick={() => void act("account.cancelLogin", { id }).then(() => navigate("/accounts"))}>
              {t("Huỷ đăng nhập")}
            </Button>
            <Button icon={<RefreshCw className="size-4" />} onClick={() => void act("account.showWindow", { id })}>
              {t("Mở lại cửa sổ")}
            </Button>
          </>
        ) : takeover ? (
          <>
            <Button icon={<RefreshCw className="size-4" />} onClick={() => void act("account.showWindow", { id, site })}>
              {t("Mở lại cửa sổ")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              data-autofocus
              onClick={async () => {
                setBusy(true);
                await act("account.takeoverEnd", { id });
                setBusy(false);
                navigate("/accounts");
              }}
            >
              {t("Đã xong, kiểm tra phiên")}
            </Button>
          </>
        ) : needs ? (
          <>
            <Button variant="ghost" onClick={() => navigate("/accounts")}>
              {t("Để sau")}
            </Button>
            {account.state === "checkpoint" ? (
              <Button variant="primary" onClick={() => void act("account.takeoverStart", { id, mode: "now" })}>
                {t("Mở điều khiển")}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void act("account.openLogin", { id }).then((r) => r && navigate(`/accounts/${id}/takeover?login=1`, { replace: true }))} disabled={!account.proxyId && !sysNet}>
                {t("Đăng nhập")}
              </Button>
            )}
          </>
        ) : (
          <Button onClick={() => navigate("/accounts")}>{t("Đóng")}</Button>
        )
      }
    >
      <div className="flex items-start gap-4">
        <Avatar account={account} size={56} />
        <div className="flex-1 space-y-2 leading-relaxed">
          {login && (
            <>
              <p>{t("Em đã mở một cửa sổ Muse riêng cho {alias}, đi qua proxy của tài khoản này.", { alias: account.alias })}</p>
              <ol className="list-decimal space-y-1 pl-5 text-ink">
                <li>{t("Nhập email hoặc số điện thoại của tài khoản Muse.")}</li>
                <li>{t("Nhập mã xác nhận Muse gửi về.")}</li>
                <li>{t("Chọn “Remember this device” nếu có.")}</li>
              </ol>
              <p className="flex items-center gap-2 text-sm">
                <Spinner />{" "}{t("Em tự nhận ra khi đăng nhập xong — anh không cần bấm gì thêm.")}
              </p>
              <ExtraPagesHint />
            </>
          )}
          {takeover && (
            <>
              <p>
                {t("Cửa sổ {value} của {alias} đang mở. Tài khoản tạm ngừng nhận việc cho tới khi anh bấm “Đã xong”.", { value: site === "vibes" ? "Vibes" : "Muse", alias: account.alias })}
              </p>
              <p className="text-xs text-ink-2">
                {t("Trò chuyện giọng nói: quyền micro mặc định luôn tắt, mỗi lần mở cửa sổ đều hỏi xác nhận và tự ngắt ngay khi đóng hoặc ẩn cửa sổ.")}
              </p>
              <ExtraPagesHint />
            </>
          )}
          {needs && <p>{account.state === "checkpoint" ? t("Muse cần anh tự xác minh tài khoản trong cửa sổ Muse. Em không vượt bước này.") : t("Phiên đăng nhập đã hết. Đăng nhập lại để tài khoản tiếp tục nhận việc.")}</p>}
          {!login && !takeover && !needs && <p>{t("Tài khoản đang {toLowerCase}.", { toLowerCase: accountStatus(account).label.toLowerCase() })}</p>}
          <p className="text-xs text-ink-3">{t("Em không lưu mật khẩu hay mã xác nhận. Phiên đăng nhập nằm trong hồ sơ trình duyệt riêng của tài khoản trên máy này.")}</p>
        </div>
      </div>
    </Dialog>
  );
}

const STEP_TEXT: Record<LoginProgressView["steps"][number]["state"], string> = {
  pending: "Chưa tới",
  active: "Đang chờ anh đăng nhập",
  done: "Đã đăng nhập",
  skipped: "Đã đăng nhập sẵn",
  deferred: "Để sau",
  cancelled: "Đã huỷ",
  timeout: "Bước này đã dừng",
  failed: "Chưa dùng được",
};

/** S07c2 — two-step login (R41): the web page is in the account's own window; this stepper stays in the app. */
function LoginStepper({ account, progress }: { account: Account; progress: LoginProgressView }) {
  const proxy = useUi((s) => s.snap?.proxies.find((p) => p.id === account.proxyId) ?? null);
  const active = progress.active;
  const name = () => "Muse";
  return (
    <Dialog
      open
      onClose={() => navigate("/accounts")}
      title={t("Đăng nhập tài khoản {alias}", { alias: account.alias })}
      width={720}
      footer={
        <>
          <Button variant="ghost" onClick={() => void act("account.cancelLogin", { id: account.id })}>
            {t("Huỷ")}
          </Button>
          <Button icon={<RefreshCw className="size-4" />} onClick={() => void act("account.showWindow", { id: account.id, site: active ?? "muse" })}>
            {t("Mở lại cửa sổ")}
          </Button>
          <Button variant="primary" data-autofocus onClick={() => void act("account.loginCheckNow", { id: account.id }, t("Đang kiểm tra phiên…"))}>
            {t("Đã xong, kiểm tra phiên")}
          </Button>
        </>
      }
    >
      <ol className="flex flex-wrap items-center gap-3" aria-label={t("Các bước đăng nhập")}>
        {progress.steps.map((st, i) => {
          const done = st.state === "done";
          const skipped = st.state === "skipped";
          const now = st.state === "active";
          return (
            <li key={st.site} className="flex items-center gap-3" aria-current={now ? "step" : undefined}>
              {i > 0 && <span className="h-px w-10 bg-line-strong" aria-hidden />}
              <span className={cx("flex size-8 items-center justify-center rounded-full text-sm font-semibold", done ? "bg-ok text-on-ink" : skipped ? "bg-ink/10 text-ink-2" : now ? "bg-accent text-on-ink" : "bg-ink/8 text-ink-2")}>
                {done || skipped ? <Check className="size-4" aria-hidden /> : i + 1}
              </span>
              <span className="text-base">
                <span className="font-semibold text-ink">{name()}</span>
                <span className="text-ink-2"> · {t(STEP_TEXT[st.state])}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-sm text-ink-2">
        {t("Cùng hồ sơ và proxy {label}{value}", { label: proxy?.label ?? t("của tài khoản"), value: proxy?.exitIpMasked ? ` · ${proxy.exitIpMasked}` : "" })}
      </p>
      <div className="mt-5 grid gap-4 sm:grid-cols-[1fr_240px]">
        <div className="space-y-2 leading-relaxed text-ink">
          <p>{t("Em đã mở trang Muse trong cửa sổ riêng của {alias}, đi qua proxy của tài khoản này.", { alias: account.alias })}</p>
          <p className="text-sm text-ink-2">{t("Nhập email hoặc số điện thoại, rồi mã xác nhận Muse gửi về.")}</p>
          <p className="flex items-center gap-2 text-sm">
            <Spinner />{" "}{t("Em tự nhận ra khi anh đăng nhập xong.")}
          </p>
          <ExtraPagesHint />
        </div>
        <ul className="space-y-3 rounded-md bg-ink/4 p-4 text-sm">
          <li className="flex gap-2">
            <Shield className="mt-0.5 size-4 shrink-0 text-ink-2" aria-hidden />
            <span>
              <b className="font-semibold text-ink">{t("App không điền mật khẩu hay mã xác minh")}</b>
              <span className="block text-ink-2">{t("Anh luôn là người kiểm soát tài khoản của mình.")}</span>
            </span>
          </li>
          <li className="flex gap-2">
            <Zap className="mt-0.5 size-4 shrink-0 text-ink-2" aria-hidden />
            <span>
              <b className="font-semibold text-ink">{t("Tự nhận ra khi anh đăng nhập xong")}</b>
              <span className="block text-ink-2">{t("Mỗi bước tối đa 15 phút.")}</span>
            </span>
          </li>
        </ul>
      </div>
    </Dialog>
  );
}

export function AvatarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div role="radiogroup" aria-label={t("Avatar")} className="grid grid-cols-8 gap-2">
      {AVATARS.map((src, i) => (
        <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={avatarNames()[i]} title={avatarNames()[i]} onClick={() => onChange(i)} className={cx("overflow-hidden rounded-full bg-surface p-0.5 ring-2 transition", value === i ? "ring-accent" : "ring-transparent hover:ring-line-strong")}>
          <img src={src} alt="" className="size-full rounded-full" />
        </button>
      ))}
    </div>
  );
}

/**
 * Build 4.0 S7 — which employee this account works for, and the one choice that goes with it: an account attached to
 * an employee does that employee's tasks only, unless it is also left in the rotation for images and video. Shown
 * once the app has an employee (or the choice was already made), so a list of accounts without employees stays as
 * it was.
 */
function StaffBlock({ account: a }: { account: Account }) {
  const employees = useEmployees();
  const owner = employees.find((e) => e.accountId === a.id) ?? null;
  const [on, setOn] = useState(a.mediaWhenStaffed);
  const [saving, setSaving] = useState(false);
  const [binding, setBinding] = useState(false);
  useEffect(() => setOn(a.mediaWhenStaffed), [a.mediaWhenStaffed]);
  if (!owner && employees.length === 0 && !a.mediaWhenStaffed) return null;
  const set = async (v: boolean) => {
    setOn(v);
    setSaving(true);
    const ok = (await act("account.setMediaWhenStaffed", { id: a.id, on: v })) !== undefined;
    setSaving(false);
    if (!ok) setOn(a.mediaWhenStaffed);
  };
  const canBindNow = a.state === "ready" || a.state === "new" || a.state === "needs_login";
  const unboundEmps = employees.filter((e) => !e.accountId);
  const boundEmps = employees.filter((e) => !!e.accountId && e.accountId !== a.id);
  const bindMenuItems = [
    ...unboundEmps.map((emp) => ({
      label: `${emp.name} (@${emp.handle})`,
      icon: <span className="size-2 rounded-full bg-emerald-500" />,
      onSelect: () => {
        setBinding(true);
        void bindOrLoginMuseAccountForEmployee(emp, a).finally(() => setBinding(false));
      },
    })),
    ...(unboundEmps.length > 0 && boundEmps.length > 0 ? [{ label: "", separator: true }] : []),
    ...boundEmps.map((emp) => ({
      label: `${emp.name} (@${emp.handle}) · ${t("Đổi")}`,
      icon: <span className="size-2 rounded-full bg-amber-500" />,
      onSelect: () => {
        setBinding(true);
        void bindOrLoginMuseAccountForEmployee(emp, a).finally(() => setBinding(false));
      },
    })),
  ];
  return (
    <div className="flex flex-col gap-2 rounded-[12px] bg-ink/4 px-3 py-2.5 text-sm">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <IdCard className="size-4 shrink-0 text-ink-2" aria-hidden />
          <span className="shrink-0 text-ink-2">{tc("field", "Nhân viên")}</span>
          {owner ? (
            <button type="button" onClick={() => navigate(`/employees/${owner.id}`)} className="min-w-0 truncate rounded font-medium text-accent-ink hover:underline focus-visible:ring-2 focus-visible:ring-accent" aria-label={t("Mở trang nhân viên {name}", { name: owner.name })}>
              {owner.name}
            </button>
          ) : (
            <span className="truncate text-ink">{t("Chưa gắn — tài khoản rời")}</span>
          )}
        </div>
        {owner ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 px-2 text-xs text-ink-2"
            loading={binding}
            onClick={async () => {
              setBinding(true);
              await act("employee.forceDetach", { id: owner.id }, t("Đã ngắt tài khoản khỏi {name}", { name: owner.name }));
              setBinding(false);
            }}
          >
            {t("Gỡ gắn")}
          </Button>
        ) : bindMenuItems.length > 0 && canBindNow ? (
          <Menu
            label={t("Gắn tài khoản {alias} cho nhân viên", { alias: a.alias })}
            align="end"
            width={240}
            items={bindMenuItems}
            trigger={(p) => (
              <Button size="sm" variant="primary" className="h-6 shrink-0 px-2 text-xs" loading={binding} {...p}>
                {a.state === "ready" ? t("Gắn cho nhân viên") : t("Đăng nhập & gắn")}
              </Button>
            )}
          />
        ) : null}
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-ink">{t("Vẫn dùng để tạo ảnh/video")}</p>
          <p className="text-xs leading-relaxed text-ink-2">
            {!owner
              ? t("Tài khoản rời luôn nhận việc tạo ảnh/video. Lựa chọn này có tác dụng khi tài khoản được gắn cho một nhân viên.")
              : on
                ? t("Nhận việc tạo ảnh/video khi {name} không có việc đang chờ hay đang chạy.", { name: owner.name })
                : t("Đang dành riêng cho {name}: không nhận việc tạo ảnh/video tự động.", { name: owner.name })}
          </p>
        </div>
        <Switch label={t("Vẫn dùng {alias} để tạo ảnh/video", { alias: a.alias })} checked={on} disabled={saving} onChange={(v) => void set(v)} />
      </div>
    </div>
  );
}

export function AddAccountDialog({ open, onClose, inline }: { open: boolean; onClose: () => void; inline?: boolean }) {
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const sysNet = useUi((s) => !!s.snap?.settings?.allowSystemNetwork);
  const healthy = useMemo(() => proxies.filter((p) => p.health === "healthy"), [proxies]);
  const freeCount = useMemo(() => healthy.filter((p) => !accounts.some((a) => a.proxyId === p.id)).length, [healthy, accounts]);
  const [avatar, setAvatar] = useState(accounts.length % 8);
  const [alias, setAlias] = useState("");
  const [proxyId, setProxyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [media, setMedia] = useState(false);
  useEffect(() => {
    if (open) {
      const n = accounts.length % 8;
      setAvatar(n);
      setAlias(avatarNames().find((x) => !accounts.some((a) => a.alias === x)) ?? "");
      setProxyId(null);
      setTouched(false);
      setMedia(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const v = validateAlias(alias, accounts.map((a) => a.alias));
  // R144: an unused healthy proxy is chosen by default; when System/VPN mode is enabled and none is free, fall back to it.
  const chosen = proxyId ?? suggestProxy(proxies, accounts)?.id ?? (sysNet ? SYSTEM_PROXY_SENTINEL : null);
  const submit = async () => {
    setTouched(true);
    if (!v.ok || !chosen) return;
    setBusy(true);
    try {
      const a = await call<Account>("account.add", { alias, avatar, proxyId: chosen === SYSTEM_PROXY_SENTINEL ? null : chosen, mediaWhenStaffed: media });
      onClose();
      if (inline) await call("settings.set", { key: "onboardingStep", value: 4 });
      await call("account.openLogin", { id: a.id });
      navigate(`/accounts/${a.id}/takeover?login=1`);
    } catch {
      /* toast */
    } finally {
      setBusy(false);
    }
  };
  const body = (
    <div className="flex flex-col gap-4">
      <AvatarPicker value={avatar} onChange={(i) => setAvatar(i)} />
      <Field label={t("Tên gọi")} htmlFor="acc-alias" hint={t("Chỉ để anh nhận ra trong app — không phải tên đăng nhập Muse.")} error={touched && !v.ok ? t(v.reason) : null}>
        <TextInput id="acc-alias" value={alias} maxLength={ALIAS_MAX + 4} onChange={(e) => setAlias(e.target.value)} invalid={touched && !v.ok} data-autofocus />
      </Field>
      <Field
        label={t("Proxy")}
        hint={
          healthy.length === 0
            ? undefined
            : freeCount > 0
              ? t("{freeCount} proxy chưa dùng · {usedCount} đang dùng (dùng chung được).", { freeCount, usedCount: healthy.length - freeCount })
              : t("Mọi proxy khoẻ đều đang dùng — chọn một proxy để dùng chung, hoặc nhập thêm proxy.")
        }
      >
        {healthy.length === 0 && !sysNet ? (
          <div className="flex items-center justify-between gap-3 rounded-[12px] bg-attention-soft px-3 py-2.5 text-sm text-ink">
            {t("Chưa có proxy khoẻ nào.")}
            <Button
              size="sm"
              onClick={() => {
                onClose();
                navigate("/settings/proxy");
              }}
            >
              {t("Nhập proxy")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <ProxyPicker proxies={proxies} accounts={accounts} value={chosen} onChange={setProxyId} healthyOnly allowSystem={sysNet} label={t("Chọn proxy")} />
            {freeCount === 0 && (
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onClose();
                    navigate("/settings/proxy");
                  }}
                >
                  {t("Nhập thêm proxy")}
                </Button>
              </div>
            )}
          </div>
        )}
      </Field>
      {!inline && (
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-ink)]" />
          <span className="min-w-0">
            <span className="block text-ink">{t("Vẫn dùng để tạo ảnh/video khi đã gắn nhân viên")}</span>
            <span className="block text-xs leading-relaxed text-ink-2">{t("Không tích: khi được gắn cho một nhân viên, tài khoản chỉ làm việc của nhân viên đó.")}</span>
          </span>
        </label>
      )}
    </div>
  );
  if (inline)
    return (
      <div className="flex flex-col gap-4">
        {body}
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!chosen}>
            {t("Tiếp tục đăng nhập")}
          </Button>
        </div>
      </div>
    );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("Thêm tài khoản Muse")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!chosen}>
            {t("Tiếp tục đăng nhập")}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}

function RenameDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const [alias, setAlias] = useState(account.alias);
  const [avatar, setAvatar] = useState(account.avatar);
  const [busy, setBusy] = useState(false);
  const v = validateAlias(alias, accounts.map((a) => a.alias), account.alias);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("Đổi tên / avatar")}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Huỷ")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!v.ok}
            onClick={async () => {
              setBusy(true);
              const r = await act("account.rename", { id: account.id, alias, avatar });
              setBusy(false);
              if (r) onClose();
            }}
          >
            {t("Lưu")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <AvatarPicker value={avatar} onChange={setAvatar} />
        <Field label={t("Tên gọi")} htmlFor="rn-alias" error={!v.ok ? t(v.reason) : null}>
          <TextInput id="rn-alias" value={alias} onChange={(e) => setAlias(e.target.value)} invalid={!v.ok} data-autofocus />
        </Field>
      </div>
    </Dialog>
  );
}

function ProxyDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const sysNet = useUi((s) => !!s.snap?.settings?.allowSystemNetwork);
  const currentVal = account.proxyId ?? SYSTEM_PROXY_SENTINEL;
  const [sel, setSel] = useState<string>(currentVal);
  // R102: the change waits up to 60 s for turns Muse already has, then asks “Dừng chờ”.
  const [phase, setPhase] = useState<"pick" | "waiting" | "force">("pick");
  const [left, setLeft] = useState(60);
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const targetProxyId = sel === SYSTEM_PROXY_SENTINEL ? null : sel;
  const canApply = (sel !== SYSTEM_PROXY_SENTINEL || sysNet) && targetProxyId !== account.proxyId;
  const run = async (force: boolean) => {
    if (!canApply) return;
    setPhase("waiting");
    setLeft(60);
    const r = await call<{ changed: boolean; needsForce?: boolean }>("account.setProxy", { id: account.id, proxyId: targetProxyId, force }).catch((e: unknown) => {
      pushToast({ tone: "danger", title: t("Chưa đổi được proxy"), body: e instanceof Error ? e.message : String(e) }, 6000);
      return null;
    });
    if (!r) return setPhase("pick");
    if (r.changed) {
      pushToast({ tone: "ok", title: t("Đã đổi proxy") }, 3500);
      onClose();
    } else if (r.needsForce) setPhase("force");
  };
  return (
    <>
      <Dialog
        open={phase === "pick"}
        onClose={onClose}
        title={t("Đổi proxy cho {alias}", { alias: account.alias })}
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("Huỷ")}
            </Button>
            <Button variant="primary" disabled={!canApply} onClick={() => void run(false)}>
              {t("Đổi proxy")}
            </Button>
          </>
        }
      >
        <p className="mb-3">{t("Proxy đang dùng cho tài khoản khác vẫn chọn được (dùng chung). Nếu tài khoản đang làm việc, app ngừng gửi việc mới và chờ lượt đang chạy xong (tối đa 60 giây) rồi mới đổi.")}</p>
        {proxies.length === 0 && !sysNet ? <p className="text-sm">{t("Chưa có proxy nào.")}</p> : <ProxyPicker proxies={proxies} accounts={accounts} value={sel} onChange={setSel} forAccountId={account.id} allowSystem={sysNet} label={t("Proxy")} />}
      </Dialog>
      <Dialog open={phase === "waiting"} onClose={() => undefined} dismissable={false} title={t("Đang chờ {alias} xong lượt đang chạy", { alias: account.alias })}>
        <p className="flex items-center gap-2">
          <Spinner />{" "}{t("Không gửi việc mới trong lúc chờ · còn tối đa {left} giây…", { left })}
        </p>
      </Dialog>
      <Confirm
        open={phase === "force"}
        title={t("Lượt đang tạo chưa xong")}
        body={t("Muse đã nhận các lượt này. Dừng chờ sẽ chuyển chúng sang “Cần anh xem” rồi đổi proxy.")}
        confirmLabel={t("Dừng chờ và đổi proxy")}
        danger
        onCancel={() => {
          void call("account.cancelProxyChange", { id: account.id }).catch(() => undefined);
          onClose();
        }}
        onConfirm={() => void run(true)}
      />
    </>
  );
}

function RemoveDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  // AC-EMP-06: an account that an employee works on is not removed without saying what happens to that employee.
  const owner = useEmployees().find((e) => e.accountId === account.id) ?? null;
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<"confirm" | "waiting" | "force">("confirm");
  const [left, setLeft] = useState(60);
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const run = async (force: boolean) => {
    setPhase("waiting");
    setLeft(60);
    const r = await call<{ removed: boolean; needsForce?: boolean }>("account.remove", { id: account.id, force }).catch(() => null);
    if (!r) return setPhase("confirm");
    if (r.removed) {
      pushToast({ tone: "ok", title: t("Đã xoá {alias}", { alias: account.alias }) }, 3500);
      onClose();
    } else if (r.needsForce) setPhase("force");
  };
  return (
    <>
      <Confirm
        open={phase === "confirm"}
        title={t("Xoá tài khoản {alias}?", { alias: account.alias })}
        confirmLabel={t("Xoá tài khoản")}
        danger
        onCancel={onClose}
        onConfirm={() => typed.trim() === account.alias && void run(false)}
        body={
          <div className="space-y-3">
            {owner && (
              <Band tone="attention" icon={<IdCard className="size-4 text-attention-ink" aria-hidden />}>
                {t("Tài khoản này đang gắn với nhân viên {name}. Xoá xong, {name} giữ nguyên hồ sơ đã sao lưu trên máy này và chuyển sang “Cần tài khoản”; việc của {name} chờ tới khi bạn gắn tài khoản khác. Muốn lấy thay đổi mới nhất trên Muse, bấm “Sao lưu ngay” ở trang nhân viên trước khi xoá.", { name: owner.name })}
              </Band>
            )}
            <p>{t("Lượt chưa gửi sẽ quay lại hàng chờ cho tài khoản khác. Hồ sơ trình duyệt và phiên đăng nhập của tài khoản này bị xoá khỏi máy; ảnh/video đã tải vẫn giữ trong thư viện.")}</p>
            <Field label={t("Gõ “{alias}” để xác nhận", { alias: account.alias })} htmlFor="rm-alias">
              <TextInput id="rm-alias" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </Field>
            {typed && typed.trim() !== account.alias && <p className="text-sm text-danger-ink">{t("Tên chưa khớp")}</p>}
          </div>
        }
      />
      <Dialog open={phase === "waiting"} onClose={() => undefined} dismissable={false} title={t("Đang chờ {alias} xong lượt hiện tại", { alias: account.alias })}>
        <p className="flex items-center gap-2">
          <Spinner />{" "}{t("Còn tối đa {left} giây…", { left })}
        </p>
      </Dialog>
      <Confirm
        open={phase === "force"}
        title={t("Lượt đang tạo chưa xong")}
        body={t("Muse đã nhận lượt này. Buộc dừng sẽ chuyển lượt sang “Cần anh xem” rồi xoá tài khoản.")}
        confirmLabel={t("Buộc dừng và xoá")}
        danger
        onCancel={onClose}
        onConfirm={() => void run(true)}
      />
    </>
  );
}
