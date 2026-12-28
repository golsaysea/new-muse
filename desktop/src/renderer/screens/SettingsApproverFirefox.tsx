import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  Flame,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ApprovalActionMode,
  ApprovalAuditEntry,
  AutoApproverConfig,
  DomainPolicyMode,
  RuleMatchType,
  SmartFollowupRule,
} from "@shared/autoApprover";
import {
  COMPANION_FIREFOX_TAG,
  COMPANION_FIREFOX_XPI_URL,
  COMPANION_FIREFOX_ZIP_URL,
  COMPANION_HELP_PAGE_URL,
  COMPANION_PROMO_PAGE_URL,
  extractFirefoxProposalsFromReply,
  FIREFOX_PLATFORM_META,
  type FirefoxBridgeConfig,
  type FirefoxBridgeStatus,
  type FirefoxInteropPermissionPolicy,
  type FirefoxPlatform,
  type FirefoxTaskSummary,
} from "@shared/firefoxBridge";
import { formatDateTime, formatNumber } from "@shared/format";
import { getLocale, t } from "@shared/i18n";
import { Band, Select } from "../components/EmployeeBits";
import { Button, Field, Pill, Spinner, Switch, TextInput } from "../components/ui";
import { act, call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";

interface ApproverSnap {
  config: AutoApproverConfig;
  logs: ApprovalAuditEntry[];
  today: { todayBlock: number; todayAlert: number; todaySmart: number; todayAllow: number };
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// =================================================================================================
// 1. Native Auto-Approver & Domain Firewall Settings (absorbed & hardened from Muse Auto Approver)
// =================================================================================================

export function AutoApproverSettings() {
  const [snap, setSnap] = useState<ApproverSnap | null>(null);
  const [subTab, setSubTab] = useState<"policy" | "lists" | "smart" | "logs">("policy");
  const [saving, setSaving] = useState(false);
  const [newAllowedOp, setNewAllowedOp] = useState("");
  const [newWl, setNewWl] = useState("");
  const [newBl, setNewBl] = useState("");
  const [wlFilter, setWlFilter] = useState("");
  const [blFilter, setBlFilter] = useState("");

  const load = async () => {
    try {
      const s = await call<ApproverSnap>("approver.get", {}, { quiet: true });
      setSnap(s);
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const savePatch = async (patch: Partial<AutoApproverConfig>, toast?: string) => {
    setSaving(true);
    try {
      const next = await call<ApproverSnap>("approver.save", { patch }, { quiet: true });
      setSnap(next);
      if (toast) pushToast({ tone: "ok", title: toast }, 2400);
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    } finally {
      setSaving(false);
    }
  };

  const updateDomain = async (listType: "whitelist" | "blacklist", domain: string, action: "add" | "remove") => {
    if (!domain.trim()) return;
    try {
      const next = await call<ApproverSnap>("approver.updateDomain", { listType, domain: domain.trim(), action }, { quiet: true });
      setSnap(next);
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    }
  };

  if (!snap) {
    return (
      <div className="flex justify-center py-12">
        <Spinner label={t("Đang tải")} />
      </div>
    );
  }

  const cfg = snap.config;
  const filteredWl = wlFilter.trim()
    ? cfg.whitelist.filter((d) => d.includes(wlFilter.trim().toLowerCase()))
    : cfg.whitelist;
  const filteredBl = blFilter.trim()
    ? cfg.blacklist.filter((d) => d.includes(blFilter.trim().toLowerCase()))
    : cfg.blacklist;

  const updateRule = (idx: number, patch: Partial<SmartFollowupRule>) => {
    const next = cfg.smartRules.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    void savePatch({ smartRules: next });
  };

  return (
    <div className="flex flex-col gap-4 pb-8">
      {/* Master Header + Alert Banner */}
      <section className="glass-card rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Shield className="size-5 text-accent-ink" aria-hidden />
              <h2 className="text-md font-semibold text-ink">{t("Tự động phê duyệt & Tường lửa tên miền")}</h2>
              <Pill tone={cfg.enabled ? "ok" : "neutral"}>{cfg.enabled ? t("Đang bật") : t("Đang tắt")}</Pill>
            </div>
            <p className="mt-1 text-sm text-ink-2">
              {t("Áp dụng tự động cho toàn bộ nhân viên AI Muse chạy nền: tự duyệt thao tác an toàn, chặn tên miền danh sách đen và gửi câu tiếp sức chống đứng việc. Thao tác rủi ro cao (thanh toán, xoá tài khoản, đăng công khai) luôn khoá cứng chờ bạn xác nhận.")}
            </p>
          </div>
          <Switch
            checked={cfg.enabled}
            disabled={saving}
            label={t("Bật tự động phê duyệt")}
            onChange={(v) => void savePatch({ enabled: v }, v ? t("Đã bật tự động phê duyệt") : t("Đã tạm dừng tự động phê duyệt"))}
          />
        </div>

        {cfg.blacklistAlertPending && (
          <div className="mt-4">
            <Band
              tone="danger"
              icon={<ShieldAlert className="size-4 text-danger-ink" />}
              actions={
                <Button
                  size="sm"
                  onClick={() => void call<ApproverSnap>("approver.ackAlert", {}, { quiet: true }).then(setSnap)}
                >
                  {t("Đã kiểm tra")}
                </Button>
              }
            >
              {cfg.blacklistAlertMessage || t("Đã liên tiếp chặn tên miền thuộc danh sách đen — hãy kiểm tra lại yêu cầu nhiệm vụ.")}
            </Band>
          </div>
        )}

        {/* Today 4-card summary */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-md bg-ok-soft/45 px-3 py-2.5">
            <div className="text-xs text-ink-2">{t("Hôm nay tự cho phép")}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold text-ok-ink">{formatNumber(snap.today.todayAllow)}</div>
          </div>
          <div className="rounded-md bg-danger-soft/45 px-3 py-2.5">
            <div className="text-xs text-ink-2">{t("Hôm nay chặn bảo mật")}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold text-danger-ink">{formatNumber(snap.today.todayBlock)}</div>
          </div>
          <div className="rounded-md bg-accent-soft/45 px-3 py-2.5">
            <div className="text-xs text-ink-2">{t("Hôm nay tiếp sức tự động")}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold text-accent-ink">{formatNumber(snap.today.todaySmart)}</div>
          </div>
          <div className="rounded-md bg-attention-soft/50 px-3 py-2.5">
            <div className="text-xs text-ink-2">{t("Hôm nay cảnh báo / tạm dừng")}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold text-attention-ink">{formatNumber(snap.today.todayAlert)}</div>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-3">
          {(
            [
              ["policy", t("Chính sách quyền")],
              ["lists", t("Danh sách trắng / đen")],
              ["smart", t("Quy tắc tiếp sức thông minh")],
              ["logs", t("Nhật ký kiểm toán ({n})", { n: formatNumber(snap.logs.length) })],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={cx(
                "h-8 rounded-full px-3 text-xs font-medium transition-colors",
                subTab === id ? "bg-ink text-on-ink" : "bg-ink/5 text-ink-2 hover:bg-ink/10 hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {subTab === "policy" && (
        <section className="glass-card flex flex-col gap-3 rounded-lg p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(
              [
                ["sheetsBasicMode", t("Google Sheets · thao tác cơ bản (đọc/sửa/thêm)")],
                ["sheetsDangerMode", t("Google Sheets · xoá / chia sẻ quyền")],
                ["driveBasicMode", t("Google Drive · thao tác cơ bản (tải lên/đọc/tạo thư mục)")],
                ["driveDangerMode", t("Google Drive · xoá / đổi chủ sở hữu")],
              ] as [keyof AutoApproverConfig, string][]
            ).map(([key, label]) => (
              <Field key={key} label={label} htmlFor={`ap-${key}`}>
                <Select
                  id={`ap-${key}`}
                  value={String(cfg[key])}
                  onChange={(e) => void savePatch({ [key]: e.target.value as ApprovalActionMode })}
                >
                  <option value="allow">{t("Tự động cho phép")}</option>
                  <option value="manual">{t("Hỏi thủ công")}</option>
                  <option value="deny">{t("Tự động từ chối")}</option>
                </Select>
              </Field>
            ))}
            {(
              [
                ["connectorsMode", t("Kết nối tài khoản / OAuth bên thứ ba")],
                ["websitesMode", t("Truy cập trang web ngoài")],
              ] as [keyof AutoApproverConfig, string][]
            ).map(([key, label]) => (
              <Field key={key} label={label} htmlFor={`ap-${key}`}>
                <Select
                  id={`ap-${key}`}
                  value={String(cfg[key])}
                  onChange={(e) => void savePatch({ [key]: e.target.value as DomainPolicyMode })}
                >
                  <option value="allow_whitelist_only">{t("Chỉ tự cho phép trong danh sách trắng")}</option>
                  <option value="ask">{t("Danh sách trắng cho phép · ngoài danh sách hỏi")}</option>
                  <option value="manual">{t("Luôn hỏi thủ công")}</option>
                  <option value="deny">{t("Luôn từ chối")}</option>
                </Select>
              </Field>
            ))}
          </div>

          <div className="mt-2 border-t border-line pt-3">
            <div className="text-sm font-medium text-ink">{t("Từ khoá thao tác được phép tuỳ chỉnh")}</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cfg.customAllowedOps.map((op) => (
                <span key={op} className="inline-flex items-center gap-1 rounded-full bg-ok-soft px-2.5 py-1 text-xs font-medium text-ok-ink">
                  <span>{op}</span>
                  <button
                    type="button"
                    onClick={() => void savePatch({ customAllowedOps: cfg.customAllowedOps.filter((x) => x !== op) })}
                    aria-label={t("Xoá")}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2">
              <TextInput
                value={newAllowedOp}
                placeholder={t("VD: read spreadsheet, export draft")}
                onChange={(e) => setNewAllowedOp(e.target.value)}
              />
              <Button
                size="sm"
                icon={<Plus className="size-3.5" />}
                disabled={!newAllowedOp.trim()}
                onClick={() => {
                  const val = newAllowedOp.trim();
                  if (!val) return;
                  setNewAllowedOp("");
                  if (!cfg.customAllowedOps.includes(val)) {
                    void savePatch({ customAllowedOps: [...cfg.customAllowedOps, val] });
                  }
                }}
              >
                {t("Thêm")}
              </Button>
            </div>
          </div>
        </section>
      )}

      {subTab === "lists" && (
        <section className="glass-card flex flex-col gap-4 rounded-lg p-5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Whitelist */}
            <div className="flex flex-col gap-2 rounded-md border border-line p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-ok-ink">
                  {t("Danh sách trắng ({n})", { n: formatNumber(cfg.whitelist.length) })}
                </span>
              </div>
              <div className="flex gap-1.5">
                <TextInput value={newWl} placeholder="docs.google.com" onChange={(e) => setNewWl(e.target.value)} />
                <Button
                  size="sm"
                  onClick={() => {
                    const v = newWl.trim();
                    setNewWl("");
                    void updateDomain("whitelist", v, "add");
                  }}
                >
                  {t("Thêm")}
                </Button>
              </div>
              <TextInput value={wlFilter} placeholder={t("Lọc tên miền…")} onChange={(e) => setWlFilter(e.target.value)} />
              <div className="scroll-area max-h-52 space-y-1">
                {filteredWl.map((dom) => (
                  <div key={dom} className="flex items-center justify-between rounded bg-ink/4 px-2.5 py-1 text-xs">
                    <code className="text-ink">{dom}</code>
                    <button type="button" onClick={() => void updateDomain("whitelist", dom, "remove")} className="text-ink-2 hover:text-danger-ink">
                      {t("Gỡ")}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Blacklist */}
            <div className="flex flex-col gap-2 rounded-md border border-line p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-danger-ink">
                  {t("Danh sách đen ({n})", { n: formatNumber(cfg.blacklist.length) })}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw className="size-3.5" />}
                  onClick={() => void call<ApproverSnap>("approver.resetBlacklist", {}, { quiet: true }).then((s) => { setSnap(s); pushToast({ tone: "ok", title: t("Đã khôi phục danh sách đen mặc định") }, 2500); })}
                >
                  {t("Khôi phục mặc định")}
                </Button>
              </div>
              <div className="flex gap-1.5">
                <TextInput value={newBl} placeholder="*.cn / example.com" onChange={(e) => setNewBl(e.target.value)} />
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    const v = newBl.trim();
                    setNewBl("");
                    void updateDomain("blacklist", v, "add");
                  }}
                >
                  {t("Chặn")}
                </Button>
              </div>
              <TextInput value={blFilter} placeholder={t("Lọc tên miền…")} onChange={(e) => setBlFilter(e.target.value)} />
              <div className="scroll-area max-h-52 space-y-1">
                {filteredBl.map((dom) => (
                  <div key={dom} className="flex items-center justify-between rounded bg-danger-soft/30 px-2.5 py-1 text-xs">
                    <code className="text-ink">{dom}</code>
                    <button type="button" onClick={() => void updateDomain("blacklist", dom, "remove")} className="text-ink-2 hover:text-ink">
                      {t("Gỡ")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={cfg.autoReplyOnBlacklist}
                onChange={(e) => void savePatch({ autoReplyOnBlacklist: e.target.checked })}
                className="size-4 accent-[var(--color-accent)]"
              />
              <span>{t("Khi chặn danh sách đen, tự gửi lời nhắc đổi nguồn hợp lệ")}</span>
            </label>
            <Field label={t("Ngưỡng cảnh báo chặn liên tiếp")} htmlFor="ap-streak">
              <TextInput
                id="ap-streak"
                type="number"
                min={1}
                max={20}
                value={String(cfg.blacklistStreakThreshold)}
                onChange={(e) => void savePatch({ blacklistStreakThreshold: Math.max(1, Number(e.target.value) || 3) })}
              />
            </Field>
          </div>
        </section>
      )}

      {subTab === "smart" && (
        <section className="glass-card flex flex-col gap-4 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Switch
              checked={cfg.smartFollowup}
              label={t("Bật tiếp sức hội thoại thông minh")}
              onChange={(v) => void savePatch({ smartFollowup: v })}
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1.5 text-ink-2">
                <span>{t("Tối đa / hội thoại")}</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={cfg.maxRepliesPerThread}
                  onChange={(e) => void savePatch({ maxRepliesPerThread: Math.max(1, Number(e.target.value) || 5) })}
                  className="h-7 w-14 rounded border border-line bg-surface px-2 text-ink"
                />
              </label>
              <label className="flex items-center gap-1.5 text-ink-2">
                <span>{t("Tối đa / giờ")}</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={cfg.smartMaxPerHour}
                  onChange={(e) => void savePatch({ smartMaxPerHour: Math.max(1, Number(e.target.value) || 15) })}
                  className="h-7 w-14 rounded border border-line bg-surface px-2 text-ink"
                />
              </label>
              <label className="flex items-center gap-1.5 text-ink-2">
                <span>{t("Nghỉ tối thiểu (giây)")}</span>
                <input
                  type="number"
                  min={3}
                  max={600}
                  value={cfg.smartGlobalCooldown}
                  onChange={(e) => void savePatch({ smartGlobalCooldown: Math.max(3, Number(e.target.value) || 15) })}
                  className="h-7 w-14 rounded border border-line bg-surface px-2 text-ink"
                />
              </label>
            </div>
          </div>

          <div className="space-y-2">
            {cfg.smartRules.map((rule, idx) => (
              <div key={rule.id} className="grid grid-cols-[auto_92px_1fr_1fr_70px_auto] items-center gap-2 rounded-md border border-line bg-surface/65 p-2 text-xs">
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(e) => updateRule(idx, { enabled: e.target.checked })}
                  className="size-4 accent-[var(--color-accent)]"
                />
                <select
                  value={rule.matchType}
                  onChange={(e) => updateRule(idx, { matchType: e.target.value as RuleMatchType })}
                  className="h-8 rounded border border-line bg-surface px-1.5 text-xs text-ink"
                >
                  <option value="contains">{t("Chứa")}</option>
                  <option value="regex">{t("Regex")}</option>
                  <option value="exact">{t("Chính xác")}</option>
                </select>
                <input
                  type="text"
                  value={rule.keywords}
                  placeholder={t("Từ khoá kích hoạt")}
                  onChange={(e) => updateRule(idx, { keywords: e.target.value })}
                  className="h-8 rounded border border-line bg-surface px-2 text-xs text-ink"
                />
                <input
                  type="text"
                  value={rule.reply}
                  placeholder={t("Nội dung tự trả lời")}
                  onChange={(e) => updateRule(idx, { reply: e.target.value })}
                  className="h-8 rounded border border-line bg-surface px-2 text-xs text-ink"
                />
                <input
                  type="number"
                  min={3}
                  max={600}
                  value={rule.cooldownSec}
                  onChange={(e) => updateRule(idx, { cooldownSec: Math.max(3, Number(e.target.value) || 20) })}
                  className="h-8 rounded border border-line bg-surface px-1.5 text-xs text-ink"
                  title={t("Thời gian nghỉ (giây)")}
                />
                <button
                  type="button"
                  onClick={() => void savePatch({ smartRules: cfg.smartRules.filter((_, i) => i !== idx) })}
                  className="p-1 text-ink-2 hover:text-danger-ink"
                  aria-label={t("Xoá")}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
            <Button
              size="sm"
              icon={<Plus className="size-3.5" />}
              onClick={() =>
                void savePatch({
                  smartRules: [
                    ...cfg.smartRules,
                    { id: `r_${Date.now()}`, enabled: true, matchType: "contains", keywords: "", reply: "", cooldownSec: 20 },
                  ],
                })
              }
            >
              {t("Thêm quy tắc tiếp sức")}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3 text-xs">
            <label className="flex items-center gap-2 text-ink">
              <input
                type="checkbox"
                checked={cfg.fallbackReplyEnabled}
                onChange={(e) => void savePatch({ fallbackReplyEnabled: e.target.checked })}
                className="size-4 accent-[var(--color-accent)]"
              />
              <span>{t("Bật trả lời mặc định dự phòng (khi không khớp từ khoá và không có rủi ro cao)")}</span>
            </label>
            <input
              type="text"
              value={cfg.fallbackReplyText}
              onChange={(e) => void savePatch({ fallbackReplyText: e.target.value })}
              className="h-8 w-44 rounded border border-line bg-surface px-2 text-xs text-ink"
            />
          </div>
        </section>
      )}

      {subTab === "logs" && (
        <section className="glass-card flex flex-col gap-3 rounded-lg p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-ink">{t("Nhật ký phê duyệt & chặn bảo mật")}</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="size-3.5" />}
              onClick={() => void call<ApproverSnap>("approver.clearLogs", {}, { quiet: true }).then(setSnap)}
            >
              {t("Xoá nhật ký")}
            </Button>
          </div>
          {snap.logs.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-2">{t("Chưa có bản ghi phê duyệt hoặc chặn nào.")}</p>
          ) : (
            <div className="scroll-area max-h-96 space-y-2">
              {snap.logs.map((entry) => (
                <div key={entry.id} className="rounded-md border border-line bg-surface/70 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={entry.category === "security_block" ? "danger" : entry.category === "system_alert" ? "attention" : entry.category === "smart" ? "accent" : "ok"}>
                      {entry.choice || entry.category}
                    </Pill>
                    <span className="font-medium text-ink">{entry.source}</span>
                    <span className="ml-auto font-mono text-[11px] text-ink-3">{formatDateTime(entry.time)}</span>
                  </div>
                  <p className="mt-1 text-ink-2">{entry.action}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// =================================================================================================
// 2. Firefox Multi-Account Manager Local Bridge Settings (`127.0.0.1:19774`)
// =================================================================================================

export function FirefoxBridgeSettings() {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [url, setUrl] = useState("http://127.0.0.1:19774");
  const [token, setToken] = useState("");
  const [cfg, setCfg] = useState<FirefoxBridgeConfig | null>(null);
  const [status, setStatus] = useState<FirefoxBridgeStatus | null>(null);
  const [tasks, setTasks] = useState<FirefoxTaskSummary[]>([]);
  const [ffPerm, setFfPerm] = useState<FirefoxInteropPermissionPolicy | null>(null);
  const [ffAuditCount, setFfAuditCount] = useState(0);
  const [syncCookies, setSyncCookies] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);

  const probe = async () => {
    setChecking(true);
    try {
      const c = await call<FirefoxBridgeConfig>("firefox.getConfig", {}, { quiet: true });
      setCfg(c);
      setUrl(c.url);
      const st = await call<FirefoxBridgeStatus>("firefox.status", {}, { quiet: true });
      setStatus(st);
      if (st.connected) {
        const [list, permRes] = await Promise.all([
          call<FirefoxTaskSummary[]>("firefox.listTasks", { limit: 25 }, { quiet: true }).catch(() => []),
          call<{ policy: FirefoxInteropPermissionPolicy; auditCount: number }>("firefox.getPermissions", {}, { quiet: true }).catch(() => null),
        ]);
        setTasks(list);
        if (permRes?.policy) {
          setFfPerm(permRes.policy);
          setFfAuditCount(permRes.auditCount || 0);
        }
      } else {
        setTasks([]);
        setFfPerm(null);
      }
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    } finally {
      setChecking(false);
    }
  };

  const updateFfPerm = async (patch: Partial<FirefoxInteropPermissionPolicy>) => {
    try {
      const res = await call<{ policy: FirefoxInteropPermissionPolicy }>("firefox.savePermissions", { patch }, { quiet: true });
      if (res?.policy) setFfPerm(res.policy);
      pushToast({ tone: "ok", title: L("已更新火狐 -Y 权限设置", "Updated Firefox -Y permissions") }, 2200);
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4000);
    }
  };

  const runSyncFromFirefox = async () => {
    setSyncBusy(true);
    try {
      const res = await call<{ totalRemote: number; created: number; matched: number; cookiesImported: number }>(
        "firefox.importAccounts",
        { includeCookies: syncCookies },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: L(
            `已从火狐 -Y 导入：共 ${res.totalRemote} 容器，新建 ${res.created}，匹配 ${res.matched}，同步 Cookie ${res.cookiesImported} 条`,
            `Imported from Firefox -Y: ${res.totalRemote} containers, ${res.created} created, ${res.matched} matched, ${res.cookiesImported} cookies`,
          ),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 5000);
    } finally {
      setSyncBusy(false);
    }
  };

  const runPushToFirefox = async () => {
    setSyncBusy(true);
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
            `已推送到火狐 -Y：新建 ${res.created}，匹配 ${res.matched}，主号保护跳过 ${res.skippedProtected}，同步 Cookie ${res.cookiesImported} 条`,
            `Pushed to Firefox -Y: ${res.created} created, ${res.matched} matched, ${res.skippedProtected} protected skipped, ${res.cookiesImported} cookies`,
          ),
        },
        4500,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 5000);
    } finally {
      setSyncBusy(false);
    }
  };

  useEffect(() => {
    void probe();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const next = await call<FirefoxBridgeConfig>(
        "firefox.saveConfig",
        { enabled: true, url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) },
        { quiet: true },
      );
      setCfg(next);
      setToken("");
      pushToast({ tone: "ok", title: t("Đã lưu cấu hình cầu nối Firefox") }, 2500);
      await probe();
    } catch (e) {
      pushToast({ tone: "danger", title: errMsg(e) }, 4500);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 pb-8">
      <section className="glass-card rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Flame className="size-5 text-orange-500" aria-hidden />
            <h2 className="text-md font-semibold text-ink">{t("Cầu nối trình duyệt Firefox đa tài khoản")}</h2>
            {status && (
              <Pill tone={status.connected ? "ok" : "neutral"}>
                {status.connected ? t("Đã kết nối") : t("Chưa kết nối")}
              </Pill>
            )}
          </div>
          <Button size="sm" icon={<RefreshCw className={cx("size-3.5", checking && "animate-spin")} />} onClick={() => void probe()}>
            {t("Kiểm tra kết nối")}
          </Button>
        </div>

        <p className="mt-2 text-sm leading-relaxed text-ink-2">
          {t("Kết nối trực tiếp với cổng nội bộ 127.0.0.1 của công cụ Firefox đa tài khoản trên cùng máy: bạn có thể dùng nhân viên AI Muse miễn phí viết kịch bản/prompt, rồi đẩy thẳng sang Firefox chạy đa container tiết kiệm RAM (Flow / Nano Banana / Colab H3 / ChatGPT).")}
        </p>

        {status && (
          <div className="mt-3">
            {status.connected ? (
              <Band tone="accent" icon={<CheckCircle2 className="size-4 text-ok-ink" />}>
                {status.summary} · {t("{n} lượt đang chạy / chờ trong Firefox", { n: formatNumber(status.activeTasks) })}
              </Band>
            ) : (
              <Band tone="attention" icon={<AlertTriangle className="size-4 text-attention-ink" />}>
                {status.error || t("Hãy mở trình duyệt Firefox đa tài khoản trên máy này rồi bấm Kiểm tra kết nối.")}
              </Band>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("Địa chỉ cổng nội bộ Firefox (chỉ 127.0.0.1)")} htmlFor="ff-url">
            <TextInput id="ff-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:19774" />
          </Field>
          <Field
            label={t("Bearer Token xác thực (lưu mã hoá trong Vault)")}
            htmlFor="ff-tok"
            hint={cfg?.hasToken ? t("Đã lưu Token trong Vault — để trống nếu giữ nguyên.") : t("Tuỳ chọn: dán Token từ cài đặt AI Gateway của Firefox nếu đã bật xác thực.")}
          >
            <TextInput
              id="ff-tok"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={cfg?.hasToken ? "••••••••••••" : "Bearer token"}
            />
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" icon={<Save className="size-3.5" />} loading={saving} onClick={() => void save()}>
            {t("Lưu & kiểm tra kết nối")}
          </Button>
          {cfg?.hasToken && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void call<FirefoxBridgeConfig>("firefox.saveConfig", { token: "" }, { quiet: true }).then((c) => { setCfg(c); pushToast({ tone: "ok", title: t("Đã xoá Token Firefox khỏi Vault") }, 2500); })}
            >
              {t("Xoá Token đã lưu")}
            </Button>
          )}
        </div>
      </section>

      {/* Companion Firefox -Y Download & Help Center Card */}
      <section className="glass-card rounded-lg border border-orange-500/30 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Download className="size-4 text-orange-500" aria-hidden />
              <h3 className="text-sm font-semibold text-ink">
                {L(`配套火狐多账户管理插件 -Y 专版 (v${COMPANION_FIREFOX_TAG})`, `Companion Firefox Multi-Account Extension -Y (v${COMPANION_FIREFOX_TAG})`)}
              </h3>
              <Pill tone="accent">{L("英语语系优化", "English Workflow")}</Pill>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-2">
              {L(
                "随 New-muse 独立维护并同步发版：新增单容器 Cookie 免密导入/导出、权限管理中心（主号保护锁 + 域名防火墙 + 互操作开关），以及 New-muse 双向账号互导与免费 Muse 员工一键派单。",
                "Independently maintained companion for New-muse: adds per-container Cookie import/export, Permission Manager (account lock + domain firewall + interop toggles), and live bidirectional sync.",
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<Download className="size-3.5" />} onClick={() => void act("app.openUrl", { url: COMPANION_FIREFOX_ZIP_URL })}>
              {L("下载安装包 (.zip 含说明)", "Download Bundle (.zip)")}
            </Button>
            <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void act("app.openUrl", { url: COMPANION_FIREFOX_XPI_URL })}>
              {L("直接下载 .xpi", "Direct .xpi")}
            </Button>
            <Button size="sm" variant="ghost" icon={<BookOpen className="size-3.5" />} onClick={() => void act("app.openUrl", { url: COMPANION_HELP_PAGE_URL })}>
              {L("联动帮助页", "Online Help")}
            </Button>
            <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => void act("app.openUrl", { url: COMPANION_PROMO_PAGE_URL })}>
              {L("官方推广页", "Promo Site")}
            </Button>
          </div>
        </div>
      </section>

      {/* Bidirectional Account & Cookie Interop Card */}
      <section className="glass-card rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{L("New-muse ↔ 火狐 -Y 双向账号配置互导", "New-muse ↔ Firefox -Y Bidirectional Account Sync")}</h3>
          {status?.interopReady && <Pill tone="ok">{L("互通接口已就绪", "Interop Ready")}</Pill>}
        </div>
        <p className="mt-1.5 text-xs text-ink-2">
          {L(
            "默认仅同步账号名称、分组、平台标签与邮箱提示；仅在下方手动勾选时才通过本机 127.0.0.1 同步目标域名登录态 Cookie（永不传输明文密码）。",
            "By default only syncs account names, groups, platform tags, and email hints. Login cookies are synced over 127.0.0.1 ONLY when explicitly checked below (never plaintext passwords).",
          )}
        </p>
        <label className="mt-3 flex items-center gap-2 text-xs font-medium text-ink">
          <input
            type="checkbox"
            checked={syncCookies}
            onChange={(e) => setSyncCookies(e.target.checked)}
            className="size-4 accent-[var(--color-accent)]"
          />
          <span>{L("同时同步目标平台登录态 Cookie（需火狐 -Y 已开启 Cookie 同步权限）", "Also sync target-domain login cookies (requires Cookie Sync enabled in Firefox -Y)")}</span>
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="primary" icon={<ArrowDownToLine className="size-3.5" />} loading={syncBusy} onClick={() => void runSyncFromFirefox()}>
            {L("从火狐 -Y 导入账号配置", "Import Accounts from Firefox -Y")}
          </Button>
          <Button size="sm" icon={<ArrowUpFromLine className="size-3.5" />} loading={syncBusy} onClick={() => void runPushToFirefox()}>
            {L("推送 New-muse 账号到火狐 -Y", "Push New-muse Accounts to Firefox -Y")}
          </Button>
        </div>
      </section>

      {/* Live Firefox -Y Permission Manager Controls (when connected) */}
      {ffPerm && (
        <section className="glass-card rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="size-4 text-accent-ink" aria-hidden />
              <h3 className="text-sm font-semibold text-ink">{L("火狐 -Y 插件权限管理快控", "Firefox -Y Permission Controls")}</h3>
            </div>
            <Pill tone="neutral">
              {L(`受保护主号 ${ffPerm.protectedContainers.length} 个 · 审计 ${ffAuditCount} 条`, `Protected ${ffPerm.protectedContainers.length} · Audit ${ffAuditCount}`)}
            </Pill>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Switch
              checked={ffPerm.allowListAccounts}
              label={L("允许 New-muse 读取火狐账号清单", "Allow New-muse to list Firefox containers")}
              onChange={(v) => void updateFfPerm({ allowListAccounts: v })}
            />
            <Switch
              checked={ffPerm.allowImportAccounts}
              label={L("允许 New-muse 推送新建火狐容器", "Allow New-muse to create/update containers")}
              onChange={(v) => void updateFfPerm({ allowImportAccounts: v })}
            />
            <Switch
              checked={ffPerm.allowCookieSync}
              label={L("允许本机接口同步单容器 Cookie（高敏）", "Allow local Cookie sync (high-sensitivity)")}
              onChange={(v) => void updateFfPerm({ allowCookieSync: v })}
            />
            <Switch
              checked={ffPerm.allowDispatchTasks}
              label={L("允许免费 Muse 员工派发火狐任务", "Allow free Muse dispatch to Firefox")}
              onChange={(v) => void updateFfPerm({ allowDispatchTasks: v })}
            />
            <Switch
              checked={ffPerm.autoApproveEnabled}
              label={L("火狐自动审批（高危操作永远人工锁死）", "Firefox Auto-Approve (hard danger always locked)")}
              onChange={(v) => void updateFfPerm({ autoApproveEnabled: v })}
            />
            <Switch
              checked={ffPerm.autoClearClipboardAfterCookieOp}
              label={L("Cookie 导入后自动清空系统剪贴板", "Auto-burn clipboard after Cookie import")}
              onChange={(v) => void updateFfPerm({ autoClearClipboardAfterCookieOp: v })}
            />
          </div>
        </section>
      )}

      {tasks.length > 0 && (
        <section className="glass-card rounded-lg p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{t("Hàng chờ trực tiếp từ Firefox ({n})", { n: formatNumber(tasks.length) })}</h3>
          </div>
          <div className="space-y-2">
            {tasks.map((tk) => (
              <div key={tk.id} className="rounded-md border border-line bg-surface/70 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={tk.status === "done" || tk.status === "completed" ? "ok" : tk.status === "failed" ? "danger" : "accent"}>
                    {tk.status}
                  </Pill>
                  <span className="font-semibold text-orange-600">{tk.platform}</span>
                  {tk.account && <span className="text-ink-2">{tk.account}</span>}
                  {tk.batchName && <span className="rounded bg-ink/6 px-1.5 py-0.5 text-[10px] text-ink-2">{tk.batchName}</span>}
                </div>
                <p className="mt-1 line-clamp-2 text-ink">{tk.prompt}</p>
                {tk.error && <p className="mt-1 text-danger-ink">{tk.error}</p>}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// =================================================================================================
// 3. Free Muse AI Employee -> Firefox Local Engine 1-Click Dispatch Bar
// =================================================================================================

export function FirefoxReplyDispatchBar({ replyText }: { replyText: string }) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const proposals = useMemo(() => extractFirefoxProposalsFromReply(replyText), [replyText]);
  if (!replyText.trim()) return null;

  const dispatch = async (key: string, platform: FirefoxPlatform, prompt: string, model?: string, aspect?: "9:16" | "16:9" | "1:1" | "4:5", footage?: "帧" | "素材") => {
    setBusyKey(key);
    try {
      const meta = FIREFOX_PLATFORM_META[platform];
      const res = await call<{ ok: boolean; count: number }>(
        "firefox.submit",
        {
          platform,
          batchName: `Muse_${meta.shortLabel}`,
          prompts: [prompt],
          params: {
            model: model || meta.defaultModel,
            aspect: aspect || meta.aspects[0] || "9:16",
            footage: footage || "帧",
          },
        },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: t("Đã gửi sang Firefox ({platform}) · {count} lượt", { platform: meta.shortLabel, count: res.count }),
        },
        3200,
      );
    } catch (e) {
      pushToast(
        {
          tone: "danger",
          title: t("Chưa gửi được sang Firefox"),
          body: errMsg(e),
        },
        5000,
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {proposals.map((p, idx) => {
        const k = `prop-${idx}`;
        return (
          <button
            key={k}
            type="button"
            disabled={busyKey !== null}
            onClick={() => void dispatch(k, p.platform, p.prompt, p.model, p.aspect, p.footage)}
            className="inline-flex items-center gap-1 rounded-full border border-orange-500/45 bg-orange-500/10 px-2.5 py-0.5 text-[11px] font-medium text-orange-800 hover:bg-orange-500/20 disabled:opacity-50 dark:text-orange-200"
            title={p.prompt.slice(0, 140)}
          >
            <Flame className="size-3" aria-hidden />
            <span>
              {busyKey === k
                ? t("Đang gửi…")
                : t("Đẩy sang Firefox ({platform})", { platform: FIREFOX_PLATFORM_META[p.platform].shortLabel })}
            </span>
          </button>
        );
      })}
      {proposals.length === 0 && (
        <button
          type="button"
          disabled={busyKey !== null}
          onClick={() => void dispatch("direct-flow", "flow", replyText.trim().slice(0, 2000))}
          className="inline-flex items-center gap-1 rounded-full border border-orange-500/35 bg-orange-500/8 px-2.5 py-0.5 text-[11px] font-medium text-orange-800 hover:bg-orange-500/18 disabled:opacity-50 dark:text-orange-200"
          title={t("Gửi thẳng nội dung gợi ý này sang cầu nối Firefox Flow để tạo video")}
        >
          <Flame className="size-3" aria-hidden />
          <span>{busyKey === "direct-flow" ? t("Đang gửi…") : t("Gửi Firefox tạo video")}</span>
        </button>
      )}
    </div>
  );
}
