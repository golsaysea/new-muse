import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Cookie,
  Copy,
  Download,
  FileKey2,
  Flame,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CookieExportReport, CookieImportReport } from "@shared/cookieSync";
import type { ExternalAccount } from "@shared/externalAccounts";
import {
  COMPANION_FIREFOX_TAG,
  COMPANION_FIREFOX_XPI_URL,
  COMPANION_FIREFOX_ZIP_URL,
  COMPANION_HELP_PAGE_URL,
} from "@shared/firefoxBridge";
import { getLocale } from "@shared/i18n";
import type { AccountWindowStats } from "@shared/idleHibernation";
import type { KeePassEntryMeta, KeePassStatus } from "@shared/keepass";
import type { Account } from "@shared/types";
import { Dialog } from "./Overlay";
import { Band } from "./EmployeeBits";
import { Button, Field, Pill, TextInput } from "./ui";
import { act, call } from "../lib/api";
import { pushToast } from "../lib/store";

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type TargetOption = {
  key: string;
  targetKind: "muse" | "external";
  accountId: string;
  label: string;
  platformHint: string;
};

export function AccountSecurityBar({
  accounts,
  externalAccounts,
}: {
  accounts: Account[];
  externalAccounts: ExternalAccount[];
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);

  const [kpStatus, setKpStatus] = useState<KeePassStatus | null>(null);
  const [winStats, setWinStats] = useState<AccountWindowStats | null>(null);
  const [hibernating, setHibernating] = useState(false);

  const [kpModalOpen, setKpModalOpen] = useState(false);
  const [cookieModalOpen, setCookieModalOpen] = useState(false);
  const [interopModalOpen, setInteropModalOpen] = useState(false);

  const targets = useMemo<TargetOption[]>(() => {
    const out: TargetOption[] = [];
    for (const a of accounts) {
      out.push({
        key: `muse:${a.id}`,
        targetKind: "muse",
        accountId: a.id,
        label: `Muse · ${a.alias}`,
        platformHint: "muse",
      });
    }
    for (const e of externalAccounts) {
      out.push({
        key: `external:${e.id}`,
        targetKind: "external",
        accountId: e.id,
        label: `${e.platform.toUpperCase()} · ${e.alias}`,
        platformHint: e.platform,
      });
    }
    return out;
  }, [accounts, externalAccounts]);

  const refreshStatus = async () => {
    const [kp, ws] = await Promise.all([
      call<KeePassStatus>("keepass.status", {}, { quiet: true }).catch(() => null),
      call<AccountWindowStats>("accounts.windowStats", {}, { quiet: true }).catch(() => null),
    ]);
    if (kp) setKpStatus(kp);
    if (ws) setWinStats(ws);
  };

  useEffect(() => {
    void refreshStatus();
    const t = setInterval(() => void refreshStatus(), 15_000);
    return () => clearInterval(t);
  }, []);

  const handleHibernate = async () => {
    setHibernating(true);
    try {
      const res = await call<{ hibernated: number; stats: AccountWindowStats }>(
        "accounts.hibernateIdle",
        { includeToolWindows: true },
        { quiet: true },
      );
      setWinStats(res.stats);
      pushToast(
        {
          tone: "ok",
          title: L(
            `已休眠 ${res.hibernated} 个闲置账号窗口（登录态已保留）`,
            `Hibernated ${res.hibernated} idle account window(s) (sessions kept)`,
          ),
        },
        3000,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    } finally {
      setHibernating(false);
    }
  };

  const handleIdleMinutesChange = async (minutes: number) => {
    try {
      const st = await call<AccountWindowStats>("accounts.setIdleMinutes", { minutes }, { quiet: true });
      setWinStats(st);
      pushToast(
        {
          tone: "ok",
          title:
            minutes === 0
              ? L("已关闭自动休眠（仍可随时手动一键休眠）", "Auto-hibernation disabled (manual hibernate still available)")
              : L(`闲置窗口将在 ${minutes} 分钟后自动休眠瘦身`, `Idle windows will auto-hibernate after ${minutes} min`),
        },
        2800,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 3500);
    }
  };

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface/75 px-3.5 py-2.5 text-xs">
        {/* KeePass Pure-Memory Button */}
        <Button
          size="sm"
          variant={kpStatus?.unlocked ? "primary" : "secondary"}
          icon={kpStatus?.unlocked ? <Unlock className="size-3.5" /> : <KeyRound className="size-3.5" />}
          onClick={() => setKpModalOpen(true)}
        >
          {kpStatus?.unlocked
            ? L(`KeePass 已解锁 (${kpStatus.entryCount})`, `KeePass Unlocked (${kpStatus.entryCount})`)
            : L("KeePass 填表库", "KeePass Autofill")}
        </Button>

        {/* Cookie Burn-After-Reading Sync Button */}
        <Button size="sm" icon={<Cookie className="size-3.5" />} onClick={() => setCookieModalOpen(true)}>
          {L("Cookie 阅后即焚同步", "Cookie Burn-Sync")}
        </Button>

        {/* Firefox -Y Bidirectional Sync & Encrypted Backup Button */}
        <Button size="sm" icon={<Flame className="size-3.5 text-orange-500" />} onClick={() => setInteropModalOpen(true)}>
          {L("火狐 -Y 互导 / 加密包", "Firefox -Y Sync & Backup")}
        </Button>

        {/* Idle Window Hibernation Controls */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Pill tone={(winStats?.totalOpen ?? 0) > 4 ? "attention" : "neutral"}>
            {L(
              `活跃窗口 ${winStats?.totalOpen ?? 0}（Muse ${winStats?.museOpen ?? 0} · 外接 ${winStats?.toolOpen ?? 0}）`,
              `Open Windows ${winStats?.totalOpen ?? 0} (Muse ${winStats?.museOpen ?? 0} · Ext ${winStats?.toolOpen ?? 0})`,
            )}
          </Pill>
          <select
            aria-label={L("自动休眠时长", "Auto-hibernate idle timeout")}
            value={String(winStats?.idleMinutes ?? 10)}
            onChange={(e) => void handleIdleMinutesChange(Number(e.target.value))}
            className="h-7 rounded-md border border-line bg-surface px-2 text-xs text-ink"
          >
            <option value="0">{L("自动休眠：关闭", "Auto-sleep: Off")}</option>
            <option value="5">{L("闲置 5 分钟休眠", "Sleep after 5m")}</option>
            <option value="10">{L("闲置 10 分钟休眠", "Sleep after 10m")}</option>
            <option value="20">{L("闲置 20 分钟休眠", "Sleep after 20m")}</option>
            <option value="30">{L("闲置 30 分钟休眠", "Sleep after 30m")}</option>
          </select>
          <Button size="sm" variant="ghost" icon={<Moon className="size-3.5" />} loading={hibernating} onClick={() => void handleHibernate()}>
            {L("一键休眠闲置", "Sleep Idle")}
          </Button>
        </div>
      </div>

      <KeePassDialog
        open={kpModalOpen}
        onClose={() => {
          setKpModalOpen(false);
          void refreshStatus();
        }}
        status={kpStatus}
        onStatus={setKpStatus}
        targets={targets}
        L={L}
      />

      <CookieSyncDialog
        open={cookieModalOpen}
        onClose={() => setCookieModalOpen(false)}
        targets={targets}
        L={L}
      />

      <FirefoxInteropDialog
        open={interopModalOpen}
        onClose={() => setInteropModalOpen(false)}
        L={L}
      />
    </>
  );
}

function KeePassDialog({
  open,
  onClose,
  status,
  onStatus,
  targets,
  L,
}: {
  open: boolean;
  onClose: () => void;
  status: KeePassStatus | null;
  onStatus: (s: KeePassStatus) => void;
  targets: TargetOption[];
  L: (zh: string, en: string) => string;
}) {
  const [filePath, setFilePath] = useState("");
  const [keyFilePath, setKeyFilePath] = useState("");
  const [password, setPassword] = useState("");
  const [autoLockMinutes, setAutoLockMinutes] = useState(15);
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<KeePassEntryMeta[]>([]);
  const [query, setQuery] = useState("");
  const [selectedTargetKey, setSelectedTargetKey] = useState("");
  const [matchedUrl, setMatchedUrl] = useState("");
  const [onlyMatched, setOnlyMatched] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (!selectedTargetKey && targets[0]) setSelectedTargetKey(targets[0].key);
    if (status?.unlocked) {
      void call<KeePassEntryMeta[]>("keepass.list", {}, { quiet: true }).then(setEntries).catch(() => undefined);
    }
  }, [open, status?.unlocked, targets]);

  const activeTarget = targets.find((x) => x.key === selectedTargetKey) ?? targets[0] ?? null;

  const pickFile = async (kind: "kdbx" | "keyfile") => {
    const picked = await call<string | null>("keepass.pickFile", { kind }, { quiet: true }).catch(() => null);
    if (!picked) return;
    if (kind === "kdbx") setFilePath(picked);
    else setKeyFilePath(picked);
  };

  const unlock = async () => {
    if (!filePath.trim()) {
      pushToast({ tone: "attention", title: L("请先选择 .kdbx 或 KeePass XML 文件", "Choose a .kdbx or KeePass XML file first") }, 3000);
      return;
    }
    setBusy(true);
    try {
      const res = await call<{ status: KeePassStatus; entries: KeePassEntryMeta[] }>(
        "keepass.unlock",
        {
          filePath: filePath.trim(),
          password,
          keyFilePath: keyFilePath.trim() || null,
          autoLockMinutes,
        },
        { quiet: true },
      );
      setPassword("");
      onStatus(res.status);
      setEntries(res.entries);
      pushToast(
        {
          tone: "ok",
          title: L(`已在纯内存中解锁 ${res.entries.length} 条记录`, `Unlocked ${res.entries.length} entries in memory`),
        },
        3000,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const lockNow = async () => {
    const st = await call<KeePassStatus>("keepass.lock", {}, { quiet: true }).catch(() => null);
    if (st) onStatus(st);
    setEntries([]);
    setOnlyMatched(false);
    pushToast({ tone: "ok", title: L("已锁定密码库并清空内存凭据", "KeePass locked & memory wiped") }, 2500);
  };

  const loadDomainMatches = async () => {
    if (!activeTarget) return;
    try {
      const res = await call<{ url: string; windowOpen: boolean; matches: KeePassEntryMeta[] }>(
        "keepass.matchForAccount",
        { targetKind: activeTarget.targetKind, accountId: activeTarget.accountId },
        { quiet: true },
      );
      setMatchedUrl(res.url);
      setEntries(res.matches);
      setOnlyMatched(true);
      if (!res.windowOpen) {
        pushToast(
          {
            tone: "attention",
            title: L("该账号窗口尚未打开：已按平台默认域名筛选，点填表前请先打开账号登录窗", "Account window not open yet: matched by platform domain; open login window before filling"),
          },
          4000,
        );
      }
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    }
  };

  const fillEntry = async (entryId: string) => {
    if (!activeTarget) return;
    try {
      const res = await call<{ filledUsername: boolean; filledPassword: boolean; url: string }>(
        "keepass.fillAccount",
        { targetKind: activeTarget.targetKind, accountId: activeTarget.accountId, entryId },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: L(
            `已按精确域名填入（账号：${res.filledUsername ? "✓" : "-"} / 密码：${res.filledPassword ? "✓" : "-"}），请在页面手动点登录`,
            `Filled on exact domain (User: ${res.filledUsername ? "✓" : "-"} / Pass: ${res.filledPassword ? "✓" : "-"}). Click Login in the window.`,
          ),
        },
        4000,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    }
  };

  const copyTotp = async (entryId: string) => {
    try {
      const res = await call<{ remainingSec: number }>("keepass.copyTotp", { entryId }, { quiet: true });
      pushToast(
        {
          tone: "ok",
          title: L(`已复制 6 位 2FA 验证码（剩余 ${res.remainingSec}s，25 秒后自动清空剪贴板）`, `Copied 6-digit 2FA code (${res.remainingSec}s left, auto-clears clipboard in 25s)`),
        },
        3500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    }
  };

  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.username.toLowerCase().includes(q) ||
        e.domain.toLowerCase().includes(q) ||
        e.group.toLowerCase().includes(q),
    );
  }, [entries, query]);

  return (
    <Dialog open={open} onClose={onClose} title={L("KeePass 离线纯内存填表库 (.kdbx 3.1 / 4.x)", "KeePass Offline In-Memory Autofill (.kdbx 3.1 / 4.x)")} width={640}>
      <div className="flex flex-col gap-3">
        <Band tone="accent" icon={<ShieldCheck className="size-4 text-ok-ink" />}>
          {L(
            "纯本地零联网解密：主密码与密码条目仅驻留内存、绝不写磁盘或日志；点选填表严格校验 HTTPS 精确域名，且绝不自动提交表单。",
            "100% offline in-memory decryption: master password & secrets never touch disk or logs. Manual click-to-fill enforces exact HTTPS domain match and never auto-submits.",
          )}
        </Band>

        {!status?.unlocked ? (
          <div className="flex flex-col gap-3">
            <Field label={L("选择 KeePass 数据库文件 (.kdbx / .xml)", "KeePass database file (.kdbx / .xml)")}>
              <div className="flex gap-2">
                <TextInput value={filePath} onChange={(e) => setFilePath(e.target.value)} placeholder="vault.kdbx" />
                <Button size="sm" icon={<FileKey2 className="size-3.5" />} onClick={() => void pickFile("kdbx")}>
                  {L("浏览…", "Browse…")}
                </Button>
              </div>
            </Field>
            <Field label={L("主密码（仅用于本次内存解密，绝不保存）", "Master password (memory-only, never stored)")}>
              <TextInput
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void unlock()}
                placeholder="••••••••"
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={L("可选密钥文件 (.key / .keyx)", "Optional key file (.key / .keyx)")}>
                <div className="flex gap-2">
                  <TextInput value={keyFilePath} onChange={(e) => setKeyFilePath(e.target.value)} placeholder={L("留空表示不用密钥文件", "Leave empty if none")} />
                  <Button size="sm" onClick={() => void pickFile("keyfile")}>
                    {L("选择", "Pick")}
                  </Button>
                </div>
              </Field>
              <Field label={L("超时自动锁库（分钟）", "Auto-lock timeout (minutes)")}>
                <TextInput
                  type="number"
                  min={1}
                  max={120}
                  value={String(autoLockMinutes)}
                  onChange={(e) => setAutoLockMinutes(Math.max(1, Math.min(120, Number(e.target.value) || 15)))}
                />
              </Field>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button onClick={onClose}>{L("取消", "Cancel")}</Button>
              <Button variant="primary" icon={<Unlock className="size-4" />} loading={busy} onClick={() => void unlock()}>
                {L("内存解锁密码库", "Unlock in Memory")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface/60 px-3 py-2 text-xs">
              <span className="font-medium text-ink">
                {status.fileName} · {L(`共 ${status.entryCount} 条 · ${status.autoLockMinutes} 分钟自动锁库`, `${status.entryCount} entries · auto-locks in ${status.autoLockMinutes}m`)}
              </span>
              <Button size="sm" variant="danger" icon={<Lock className="size-3.5" />} onClick={() => void lockNow()}>
                {L("立即锁库清内存", "Lock & Wipe RAM")}
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
              <select
                value={selectedTargetKey}
                onChange={(e) => setSelectedTargetKey(e.target.value)}
                className="h-9 rounded-md border border-line bg-surface px-2.5 text-xs text-ink"
              >
                {targets.length === 0 && <option value="">{L("暂无账号，请先添加账号", "No accounts yet")}</option>}
                {targets.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
              <Button size="sm" onClick={() => void loadDomainMatches()}>
                {L("仅看匹配该账号域名", "Match Account Domain")}
              </Button>
              {onlyMatched && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setOnlyMatched(false);
                    setMatchedUrl("");
                    void call<KeePassEntryMeta[]>("keepass.list", {}, { quiet: true }).then(setEntries);
                  }}
                >
                  {L("显示全部", "Show All")}
                </Button>
              )}
            </div>

            {matchedUrl && (
              <p className="text-[11px] text-ink-2">
                {L("当前域名筛选目标：", "Matched domain target: ")}
                <code className="text-ink">{matchedUrl}</code>
              </p>
            )}

            <TextInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={L("搜索标题 / 邮箱 / 域名 / 分组…", "Search title / username / domain / group…")}
            />

            <div className="scroll-area max-h-64 space-y-1.5">
              {visibleEntries.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-2">{L("没有匹配的密码条目", "No matching entries")}</p>
              ) : (
                visibleEntries.slice(0, 80).map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface/70 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-semibold text-ink">{entry.title}</span>
                        {entry.domain && <code className="rounded bg-ink/6 px-1.5 py-0.5 text-[10px] text-ink-2">{entry.domain}</code>}
                      </div>
                      <p className="truncate text-[11px] text-ink-2">
                        {entry.username || L("（无用户名）", "(no username)")} · {entry.group}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {entry.hasTotp && (
                        <Button size="sm" variant="ghost" icon={<Copy className="size-3" />} onClick={() => void copyTotp(entry.id)}>
                          2FA
                        </Button>
                      )}
                      <Button size="sm" variant="primary" onClick={() => void fillEntry(entry.id)}>
                        {L("按域名填表", "Fill Window")}
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function CookieSyncDialog({
  open,
  onClose,
  targets,
  L,
}: {
  open: boolean;
  onClose: () => void;
  targets: TargetOption[];
  L: (zh: string, en: string) => string;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const [domainFilter, setDomainFilter] = useState("all");
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && !selectedKey && targets[0]) {
      setSelectedKey(targets[0].key);
      setDomainFilter(targets[0].platformHint || "all");
    }
  }, [open, selectedKey, targets]);

  const activeTarget = targets.find((x) => x.key === selectedKey) ?? targets[0] ?? null;

  const runImport = async (fromClipboard: boolean) => {
    if (!activeTarget) {
      pushToast({ tone: "attention", title: L("请先添加一个账号", "Add an account first") }, 3000);
      return;
    }
    setBusy(true);
    try {
      const res = await call<CookieImportReport>(
        "cookies.import",
        {
          targetKind: activeTarget.targetKind,
          accountId: activeTarget.accountId,
          rawText: fromClipboard ? "" : rawText,
          platformOrDomains: domainFilter,
          fromClipboard,
        },
        { quiet: true },
      );
      setRawText("");
      pushToast(
        {
          tone: res.imported > 0 ? "ok" : "attention",
          title: L(
            `已写入 ${res.imported} 条 Cookie（跳过 ${res.skipped}，失败 ${res.failed}）${res.clipboardBurned ? " · 剪贴板已乱码覆写清空" : ""}`,
            `Imported ${res.imported} cookies (skipped ${res.skipped}, failed ${res.failed})${res.clipboardBurned ? " · Clipboard burned & cleared" : ""}`,
          ),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const runExport = async () => {
    if (!activeTarget) return;
    setBusy(true);
    try {
      const res = await call<CookieExportReport>(
        "cookies.export",
        {
          targetKind: activeTarget.targetKind,
          accountId: activeTarget.accountId,
          platformOrDomains: domainFilter,
          copyToClipboard: true,
        },
        { quiet: true },
      );
      pushToast(
        {
          tone: res.count > 0 ? "ok" : "attention",
          title:
            res.count > 0
              ? L(`已复制 ${res.count} 条 Cookie JSON（可直接粘贴到火狐 -Y 容器免密登录）`, `Copied ${res.count} cookies as JSON (paste into Firefox -Y container to sign in)`)
              : L("该账号在当前域名筛选下暂无可导出的 Cookie", "No cookies found for this account & domain filter"),
        },
        4000,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={L("单域名 Cookie 阅后即焚快速同步", "Single-Domain Cookie Burn-After-Reading Sync")} width={580}>
      <div className="flex flex-col gap-3">
        <Band tone="accent" icon={<Cookie className="size-4 text-accent-ink" />}>
          {L(
            "兼容 Cookie-Editor / EditThisCookie / 火狐 -Y 导出的 JSON 与 Netscape cookies.txt。使用「从剪贴板阅后即焚导入」时，Cookie 写入后会自动乱码覆写并清空系统剪贴板。",
            "Compatible with Cookie-Editor / EditThisCookie / Firefox -Y JSON and Netscape cookies.txt. Clipboard Burn-Import immediately overwrites and clears your system clipboard after setting cookies.",
          )}
        </Band>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label={L("选择目标账号分区", "Target account partition")}>
            <select
              value={selectedKey}
              onChange={(e) => {
                setSelectedKey(e.target.value);
                const found = targets.find((x) => x.key === e.target.value);
                if (found) setDomainFilter(found.platformHint || "all");
              }}
              className="h-9 w-full rounded-md border border-line bg-surface px-2.5 text-xs text-ink"
            >
              {targets.length === 0 && <option value="">{L("暂无账号", "No accounts")}</option>}
              {targets.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L("目标 HTTPS 域名过滤", "Target HTTPS domain filter")}>
            <select
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              className="h-9 w-full rounded-md border border-line bg-surface px-2.5 text-xs text-ink"
            >
              <option value="muse">{L("仅 Muse (muse.ai / meta)", "Muse only (muse.ai / meta)")}</option>
              <option value="flow">{L("仅 Google Flow / Labs", "Google Flow / Labs only")}</option>
              <option value="chatgpt">{L("仅 ChatGPT / OpenAI", "ChatGPT / OpenAI only")}</option>
              <option value="colab">{L("仅 Google Colab", "Google Colab only")}</option>
              <option value="arena_ai">{L("仅 Arena AI", "Arena AI only")}</option>
              <option value="all">{L("全部合法 HTTPS 域名", "All valid HTTPS domains")}</option>
            </select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" icon={<ArrowDownToLine className="size-3.5" />} loading={busy} onClick={() => void runImport(true)}>
            {L("从剪贴板阅后即焚导入（推荐）", "Burn-Import from Clipboard (Recommended)")}
          </Button>
          <Button size="sm" icon={<ArrowUpFromLine className="size-3.5" />} loading={busy} onClick={() => void runExport()}>
            {L("导出此账号 Cookies (JSON)", "Export Account Cookies (JSON)")}
          </Button>
        </div>

        <Field label={L("或手动粘贴 Cookie JSON / Netscape cookies.txt", "Or paste Cookie JSON / Netscape cookies.txt manually")}>
          <textarea
            rows={5}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder='[{"name":"...","value":"...","domain":".muse.ai","path":"/","secure":true}]'
            className="w-full rounded-md border border-line bg-surface p-2.5 font-mono text-xs text-ink"
          />
        </Field>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{L("关闭", "Close")}</Button>
          <Button variant="primary" disabled={!rawText.trim()} loading={busy} onClick={() => void runImport(false)}>
            {L("写入目标账号分区", "Import Pasted Cookies")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function FirefoxInteropDialog({
  open,
  onClose,
  L,
}: {
  open: boolean;
  onClose: () => void;
  L: (zh: string, en: string) => string;
}) {
  const [syncCookies, setSyncCookies] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const importFromFirefox = async () => {
    setBusy(true);
    try {
      const res = await call<{ created: number; matched: number; cookiesImported: number; totalRemote: number }>(
        "firefox.importAccounts",
        { includeCookies: syncCookies },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: L(
            `已从火狐 -Y 同步：共发现 ${res.totalRemote} 个容器，新建 ${res.created}，匹配 ${res.matched}，同步 Cookie ${res.cookiesImported} 条`,
            `Synced from Firefox -Y: ${res.totalRemote} containers, ${res.created} created, ${res.matched} matched, ${res.cookiesImported} cookies`,
          ),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const pushToFirefox = async () => {
    setBusy(true);
    try {
      const res = await call<{ created: number; matched: number; skippedProtected: number; cookiesImported: number }>(
        "firefox.pushAccounts",
        { includeCookies: syncCookies },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: L(
            `已推送到火狐 -Y：新建容器 ${res.created}，匹配 ${res.matched}，受保护跳过 ${res.skippedProtected}，同步 Cookie ${res.cookiesImported} 条`,
            `Pushed to Firefox -Y: ${res.created} created, ${res.matched} matched, ${res.skippedProtected} protected skipped, ${res.cookiesImported} cookies`,
          ),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const exportEncryptedBackup = async () => {
    if (backupPassword.length < 6) {
      pushToast({ tone: "attention", title: L("请设置至少 6 位加密密码", "Enter an encryption password (6+ chars)") }, 3000);
      return;
    }
    setBusy(true);
    try {
      const res = await call<{ canceled: boolean; accounts?: number; cookies?: number }>(
        "cookies.exportBackup",
        { password: backupPassword, includeCookies: syncCookies },
        { quiet: true },
      );
      setBackupPassword("");
      if (!res.canceled) {
        pushToast(
          {
            tone: "ok",
            title: L(
              `已导出加密互导包（${res.accounts ?? 0} 个账号，${res.cookies ?? 0} 条 Cookie），可在火狐 -Y 直接导入`,
              `Exported encrypted bundle (${res.accounts ?? 0} accounts, ${res.cookies ?? 0} cookies) — compatible with Firefox -Y`,
            ),
          },
          4500,
        );
      }
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const importEncryptedBackup = async () => {
    if (!backupPassword) {
      pushToast({ tone: "attention", title: L("请先输入该加密备份包的解密密码", "Enter the backup password first") }, 3000);
      return;
    }
    setBusy(true);
    try {
      const res = await call<{ canceled: boolean; created?: number; matched?: number; cookiesImported?: number }>(
        "cookies.importBackup",
        { password: backupPassword, includeCookies: syncCookies },
        { quiet: true },
      );
      setBackupPassword("");
      if (!res.canceled) {
        pushToast(
          {
            tone: "ok",
            title: L(
              `已导入加密备份包：新建 ${res.created ?? 0}，匹配 ${res.matched ?? 0}，同步 Cookie ${res.cookiesImported ?? 0} 条`,
              `Imported encrypted bundle: ${res.created ?? 0} created, ${res.matched ?? 0} matched, ${res.cookiesImported ?? 0} cookies`,
            ),
          },
          4500,
        );
      }
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={L(`New-muse ↔ 火狐多账户管理-Y (v${COMPANION_FIREFOX_TAG}) 双向互导`, `New-muse ↔ Firefox Companion -Y (v${COMPANION_FIREFOX_TAG}) Sync`)} width={580}>
      <div className="flex flex-col gap-4">
        <div className="rounded-lg border border-orange-500/30 bg-orange-500/8 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink">
              {L(`配套火狐插件独立维护版 (-Y · 英语语系优化 v${COMPANION_FIREFOX_TAG})`, `Companion Firefox Extension (-Y · English Workflow v${COMPANION_FIREFOX_TAG})`)}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="primary" icon={<Download className="size-3.5" />} onClick={() => void act("app.openUrl", { url: COMPANION_FIREFOX_ZIP_URL })}>
                {L("下载插件包 (.zip)", "Download Bundle (.zip)")}
              </Button>
              <Button size="sm" onClick={() => void act("app.openUrl", { url: COMPANION_FIREFOX_XPI_URL })}>
                .xpi
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void act("app.openUrl", { url: COMPANION_HELP_PAGE_URL })}>
                {L("联动帮助", "Help Guide")}
              </Button>
            </div>
          </div>
        </div>

        <label className="flex items-start gap-2 rounded-md border border-line bg-surface/60 px-3 py-2 text-xs text-ink">
          <input
            type="checkbox"
            checked={syncCookies}
            onChange={(e) => setSyncCookies(e.target.checked)}
            className="mt-0.5 size-4 accent-[var(--color-accent)]"
          />
          <span>
            <strong>{L("同时同步目标平台登录态 Cookie（默认关闭）", "Also sync target-domain login cookies (OFF by default)")}</strong>
            <span className="mt-0.5 block text-[11px] text-ink-2">
              {L(
                "仅通过本机 127.0.0.1 或 PBKDF2+AES-GCM 加密文件传输，不传明文密码。在线同步需先在火狐 -Y「设置 → 权限管理」中手动打开 Cookie 同步权限。",
                "Transferred strictly over local 127.0.0.1 or PBKDF2+AES-GCM encrypted file (never plaintext passwords). Live sync also requires enabling Cookie Sync in Firefox -Y Permissions.",
              )}
            </span>
          </span>
        </label>

        <div className="rounded-lg border border-line p-3">
          <h3 className="text-xs font-semibold text-ink">{L("方式 A：本机实时直连互导 (127.0.0.1:19774)", "Mode A: Live Localhost Sync (127.0.0.1:19774)")}</h3>
          <p className="mt-1 text-[11px] text-ink-2">
            {L("需先开启火狐多账户管理-Y，并在「设置 → 火狐桥接」连通本地网关。", "Open Firefox Multi-Account Manager -Y and connect in Settings → Firefox Bridge.")}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<ArrowDownToLine className="size-3.5" />} loading={busy} onClick={() => void importFromFirefox()}>
              {L("从火狐 -Y 导入账号配置", "Import Accounts from Firefox -Y")}
            </Button>
            <Button size="sm" icon={<ArrowUpFromLine className="size-3.5" />} loading={busy} onClick={() => void pushToFirefox()}>
              {L("推送 New-muse 账号到火狐 -Y", "Push Accounts to Firefox -Y")}
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-line p-3">
          <h3 className="text-xs font-semibold text-ink">{L("方式 B：离线加密配置包互导（兼容火狐 backup v1 格式）", "Mode B: Offline Encrypted Backup File (Firefox backup v1 compatible)")}</h3>
          <p className="mt-1 text-[11px] text-ink-2">
            {L("使用 PBKDF2-SHA256 (31 万次) + AES-256-GCM 端到端加密，两台电脑之间也可安全互导。", "End-to-end encrypted with PBKDF2-SHA256 (310k iters) + AES-256-GCM; works across machines.")}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <TextInput
              type="password"
              value={backupPassword}
              onChange={(e) => setBackupPassword(e.target.value)}
              placeholder={L("输入加密/解密密码（至少 6 位）", "Encryption / decryption password (6+ chars)")}
              className="min-w-[200px] flex-1"
            />
            <Button size="sm" icon={<ArrowUpFromLine className="size-3.5" />} loading={busy} onClick={() => void exportEncryptedBackup()}>
              {L("导出加密包", "Export Encrypted")}
            </Button>
            <Button size="sm" icon={<ArrowDownToLine className="size-3.5" />} loading={busy} onClick={() => void importEncryptedBackup()}>
              {L("导入加密包", "Import Encrypted")}
            </Button>
          </div>
        </div>

        <div className="flex justify-end">
          <Button onClick={onClose}>{L("完成", "Done")}</Button>
        </div>
      </div>
    </Dialog>
  );
}
