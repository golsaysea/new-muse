import { CheckCircle2, Copy, ExternalLink, LogIn, Mail, Play, ShieldCheck, SkipForward, Square, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  clampSafeBatchSize,
  clampSafeCooldownSec,
  parseBulkAccountLines,
  SAFE_LOGIN_BATCH_DEFAULT,
  SAFE_LOGIN_BATCH_MAX,
  SAFE_LOGIN_COOLDOWN_DEFAULT_S,
  SAFE_LOGIN_COOLDOWN_MAX_S,
  SAFE_LOGIN_COOLDOWN_MIN_S,
} from "@shared/accountBulk";
import { t } from "@shared/i18n";
import type { Account } from "@shared/types";
import { TextArea } from "./EmployeeBits";
import { Dialog } from "./Overlay";
import { Button, Field, Pill, Switch, TextInput } from "./ui";
import { call } from "../lib/api";
import { pushToast, useUi } from "../lib/store";

const WEBMAIL_STORAGE_KEY = "new_muse_custom_webmail_url";

interface BulkImportResponse {
  created: { id: string; alias: string; email: string; webmailUrl?: string | null; proxyId: string | null; employeeId: string | null }[];
  skipped: { line: string; reason: string }[];
  strippedExtraColumns: number;
  hints: Record<string, string>;
  webmailUrls?: Record<string, string>;
}

/**
 * Bulk-import custom-domain Muse accounts (email + alias + optional HTTPS webmail shortcut, zero passwords)
 * with distinct proxy assignment and optional 1-click handoff into the Safe-Batch Guided Login Queue.
 */
export function BulkAccountImportDialog({
  open,
  onClose,
  existingAliases,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  existingAliases: string[];
  onImported: (createdIds: string[], hints: Record<string, string>, webmailUrls: Record<string, string>, startQueue: boolean) => void;
}) {
  const [rawText, setRawText] = useState("");
  const [assignDistinctProxies, setAssignDistinctProxies] = useState(true);
  const [createEmployees, setCreateEmployees] = useState(false);
  const [busy, setBusy] = useState(false);

  const preview = useMemo(() => parseBulkAccountLines(rawText, existingAliases), [rawText, existingAliases]);
  const webmailCount = useMemo(() => preview.items.filter((x) => !!x.webmailUrl).length, [preview.items]);

  const submit = async (startQueue: boolean) => {
    if (busy || preview.items.length === 0) return;
    setBusy(true);
    try {
      const res = await call<BulkImportResponse>(
        "account.bulkImport",
        { text: rawText, createEmployees, assignDistinctProxies },
        { quiet: true },
      );
      if (res.created.length === 0) {
        pushToast({ tone: "attention", title: res.skipped[0]?.reason || t("Không nhập được tài khoản nào") }, 4500);
        return;
      }
      pushToast(
        {
          tone: "ok",
          title: t("Đã thêm {n} tài khoản mới (bỏ qua {s})", { n: res.created.length, s: res.skipped.length }),
        },
        3500,
      );
      setRawText("");
      onImported(
        res.created.map((x) => x.id),
        res.hints,
        res.webmailUrls ?? {},
        startQueue,
      );
      onClose();
    } catch (err) {
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("Nhập hàng loạt tài khoản Muse (Email tên miền riêng)")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("Đóng")}
          </Button>
          <Button disabled={busy || preview.items.length === 0} onClick={() => void submit(false)}>
            {t("Chỉ nhập danh sách ({n})", { n: preview.items.length })}
          </Button>
          <Button
            variant="primary"
            icon={<Play className="size-3.5" />}
            disabled={busy || preview.items.length === 0}
            onClick={() => void submit(true)}
          >
            {t("Nhập & Mở hàng chờ đăng nhập an toàn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs text-ink">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="size-3.5" />
            <span>{t("Không lưu mật khẩu · Tự điền sẵn email · Chia đợt nhỏ chống khoá")}</span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-ink-2">
            {t("Dán mỗi dòng 1 email (ví dụ: team01@domain.com, Tên gợi nhớ, team01@domain.com hoặc email | https://mail.domain.com). Link https:// chỉ làm lối tắt mở hộp thư; cột mật khẩu luôn bị lược bỏ.")}
          </p>
        </div>

        <Field label={t("Danh sách tài khoản (tối đa 50 dòng/lần)")} htmlFor="bulk-acc-text">
          <TextArea
            id="bulk-acc-text"
            rows={7}
            value={rawText}
            placeholder={"001_video, video01@mydomain.com\nvideo02@mydomain.com | https://mail.mydomain.com/?email=video02%40mydomain.com\nvideo03@mydomain.com"}
            onChange={(e) => setRawText(e.target.value)}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Pill tone="ok">{t("Hợp lệ: {n}", { n: preview.items.length })}</Pill>
          {webmailCount > 0 && <Pill tone="accent">{t("Có link hộp thư: {n}", { n: webmailCount })}</Pill>}
          {preview.skipped.length > 0 && <Pill tone="attention">{t("Bỏ qua: {n}", { n: preview.skipped.length })}</Pill>}
          {preview.strippedExtraColumns > 0 && (
            <Pill tone="accent">{t("Đã lược bỏ cột thừa trên {n} dòng", { n: preview.strippedExtraColumns })}</Pill>
          )}
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2/50 p-2.5">
          <Switch
            checked={assignDistinctProxies}
            onChange={setAssignDistinctProxies}
            label={t("Tự phân bổ proxy khoẻ riêng biệt (ưu tiên 1 tài khoản / 1 proxy)")}
          />
          <Switch
            checked={createEmployees}
            onChange={setCreateEmployees}
            label={t("Tự tạo sẵn nhân viên AI tương ứng trên Sơ đồ tư duy")}
          />
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Safe-Batch Guided Login Queue:
 * - Processes a small safe batch (default 5 accounts, max 10) one-by-one with a configurable cooldown (default 15s).
 * - Automatically opens each account's isolated Muse login window, copies & pre-fills the email address,
 *   detects `/api/session` login completion automatically, closes the window, waits the safe cooldown, and advances to the next account.
 */
export function SafeLoginQueuePanel({
  accounts,
  loginHints,
  webmailUrls = {},
  pendingStartIds,
  onClearPendingStart,
}: {
  accounts: Account[];
  loginHints: Record<string, string>;
  webmailUrls?: Record<string, string>;
  pendingStartIds: string[] | null;
  onClearPendingStart: () => void;
}) {
  const logins = useUi((s) => s.logins);
  const sysNet = useUi((s) => !!s.snap?.settings.allowSystemNetwork);
  const [batchSize, setBatchSize] = useState(SAFE_LOGIN_BATCH_DEFAULT);
  const [cooldownSec, setCooldownSec] = useState(SAFE_LOGIN_COOLDOWN_DEFAULT_S);
  const [webmailUrl, setWebmailUrl] = useState(() => {
    try {
      return localStorage.getItem(WEBMAIL_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  });
  const [expanded, setExpanded] = useState(false);

  // Active queue state
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const [phase, setPhase] = useState<"idle" | "logging_in" | "cooldown" | "done">("idle");
  const [countdown, setCountdown] = useState(0);
  const [completedIds, setCompletedIds] = useState<string[]>([]);
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const openedRef = useRef<string | null>(null);

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const eligibleAccounts = useMemo(
    () => accounts.filter((a) => (a.state === "new" || a.state === "needs_login") && (!!a.proxyId || sysNet)),
    [accounts, sysNet],
  );

  const saveWebmail = (v: string) => {
    setWebmailUrl(v);
    try {
      localStorage.setItem(WEBMAIL_STORAGE_KEY, v.trim());
    } catch {
      /* ignore */
    }
  };

  const openUrlSafe = (rawUrl: string) => {
    const clean = rawUrl.trim();
    if (!clean) return;
    const url = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    void call("app.openUrl", { url }, { quiet: true }).catch((err) =>
      pushToast({ tone: "danger", title: err instanceof Error ? err.message : String(err) }, 3500),
    );
  };

  const openWebmail = () => openUrlSafe(webmailUrl);

  const startBatch = (customIds?: string[]) => {
    const limit = clampSafeBatchSize(batchSize);
    const pool = customIds?.length
      ? customIds.filter((id) => {
          const a = accMap.get(id);
          return !!a && (!!a.proxyId || sysNet);
        })
      : eligibleAccounts.map((a) => a.id);
    const slice = pool.slice(0, limit);
    if (slice.length === 0) {
      pushToast({ tone: "attention", title: t("Không có tài khoản nào cần đăng nhập (hoặc chưa có proxy/mạng hệ thống)") }, 3500);
      return;
    }
    openedRef.current = null;
    setQueueIds(slice);
    setCursor(0);
    setCompletedIds([]);
    setSkippedIds([]);
    setCountdown(0);
    setPhase("logging_in");
    setExpanded(true);
  };

  // Auto-open panel when user clicked "Import & Open Safe Login Queue"
  useEffect(() => {
    if (!pendingStartIds || pendingStartIds.length === 0) return;
    setExpanded(true);
    const readyToStart = pendingStartIds.some((id) => accMap.has(id));
    if (readyToStart) {
      startBatch(pendingStartIds);
      onClearPendingStart();
    }
  }, [pendingStartIds, accMap]);

  const currentId = phase === "logging_in" ? (queueIds[cursor] ?? null) : null;
  const currentAcc = currentId ? (accMap.get(currentId) ?? null) : null;
  const currentEmail = currentId ? (loginHints[currentId] ?? "") : "";
  const currentWebmail = currentId ? (webmailUrls[currentId] ?? "") : "";

  // Trigger `account.openLogin` once whenever `cursor` enters a new account in `logging_in` phase
  useEffect(() => {
    if (phase !== "logging_in" || !currentId) return;
    if (openedRef.current === currentId) return;
    openedRef.current = currentId;
    void call("account.openLogin", { id: currentId, site: "muse" }, { quiet: true }).catch((err) => {
      pushToast({ tone: "attention", title: err instanceof Error ? err.message : String(err) }, 3500);
      setSkippedIds((prev) => (prev.includes(currentId) ? prev : [...prev, currentId]));
      advanceAfterCurrent(false);
    });
  }, [phase, currentId]);

  const advanceAfterCurrent = (succeeded: boolean) => {
    const nextIndex = cursor + 1;
    if (nextIndex >= queueIds.length) {
      setPhase("done");
      setCountdown(0);
      pushToast(
        {
          tone: "ok",
          title: t("Hoàn tất đợt đăng nhập an toàn ({done}/{total} thành công)", {
            done: completedIds.length + (succeeded ? 1 : 0),
            total: queueIds.length,
          }),
        },
        4500,
      );
      return;
    }
    setCursor(nextIndex);
    openedRef.current = null;
    setCountdown(clampSafeCooldownSec(cooldownSec));
    setPhase("cooldown");
  };

  // Watch live account state / login progress to automatically detect completion and advance!
  useEffect(() => {
    if (phase !== "logging_in" || !currentId || openedRef.current !== currentId) return;
    const acc = accMap.get(currentId);
    const lp = logins[currentId];
    if (acc && acc.state === "ready") {
      setCompletedIds((prev) => (prev.includes(currentId) ? prev : [...prev, currentId]));
      advanceAfterCurrent(true);
      return;
    }
    if (lp && lp.done) {
      const museStep = lp.steps.find((s) => s.site === "muse");
      if (museStep?.state === "done") {
        setCompletedIds((prev) => (prev.includes(currentId) ? prev : [...prev, currentId]));
        advanceAfterCurrent(true);
      } else if (museStep && (museStep.state === "failed" || museStep.state === "cancelled" || museStep.state === "skipped")) {
        setSkippedIds((prev) => (prev.includes(currentId) ? prev : [...prev, currentId]));
        advanceAfterCurrent(false);
      }
    }
  }, [phase, currentId, accMap, logins]);

  // Cooldown timer between accounts (protects against Meta burst login throttling)
  useEffect(() => {
    if (phase !== "cooldown") return;
    if (countdown <= 0) {
      setPhase("logging_in");
      return;
    }
    const tmr = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(tmr);
  }, [phase, countdown]);

  const stopQueue = () => {
    if (currentId) {
      void call("account.cancelLogin", { id: currentId }, { quiet: true }).catch(() => undefined);
    }
    openedRef.current = null;
    setPhase("idle");
    setQueueIds([]);
    setCountdown(0);
  };

  const skipCurrent = () => {
    if (!currentId) return;
    void call("account.cancelLogin", { id: currentId }, { quiet: true }).catch(() => undefined);
    setSkippedIds((prev) => (prev.includes(currentId) ? prev : [...prev, currentId]));
    advanceAfterCurrent(false);
  };

  if (eligibleAccounts.length === 0 && phase === "idle") return null;

  return (
    <div className="mt-4 rounded-xl border border-accent/25 bg-accent-soft/25 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-accent-ink" />
          <span className="text-sm font-semibold text-ink">
            {t("Hàng chờ đăng nhập theo đợt an toàn ({n} tài khoản chờ)", { n: eligibleAccounts.length })}
          </span>
          {phase === "logging_in" && <Pill tone="accent">{t("Đang mở {i}/{total}", { i: cursor + 1, total: queueIds.length })}</Pill>}
          {phase === "cooldown" && <Pill tone="attention">{t("Nghỉ an toàn {s}s", { s: countdown })}</Pill>}
          {phase === "done" && (
            <Pill tone="ok">{t("Xong đợt: {done}/{total}", { done: completedIds.length, total: queueIds.length })}</Pill>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {webmailUrl.trim() && (
            <Button size="sm" variant="ghost" icon={<Mail className="size-3.5" />} onClick={openWebmail}>
              {t("Mở hộp thư tên miền")}
            </Button>
          )}
          {phase === "idle" || phase === "done" ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setExpanded((v) => !v)}>
                {expanded ? t("Thu gọn") : t("Cài đặt đợt")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<Play className="size-3.5" />}
                disabled={eligibleAccounts.length === 0}
                onClick={() => startBatch()}
              >
                {t("Bắt đầu đợt ({n} tài khoản)", { n: Math.min(eligibleAccounts.length, clampSafeBatchSize(batchSize)) })}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" icon={<Square className="size-3.5" />} onClick={stopQueue}>
              {t("Dừng đợt")}
            </Button>
          )}
        </div>
      </div>

      {/* Active step banner */}
      {phase === "logging_in" && currentAcc && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-1.5 font-semibold text-ink">
              <LogIn className="size-3.5 text-accent-ink" />
              <span>
                {t("Bước {i}/{total}: {alias}", { i: cursor + 1, total: queueIds.length, alias: currentAcc.alias })}
              </span>
            </div>
            <div className="text-[11px] text-ink-2">
              {currentEmail
                ? t("Email đã tự điền & chép sẵn: {email} — xác nhận đăng nhập xong sẽ tự chuyển tài khoản tiếp theo.", { email: currentEmail })
                : t("Hoàn tất đăng nhập trong cửa sổ Muse đang mở — xong sẽ tự đóng và chuyển sang tài khoản tiếp theo.")}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {currentWebmail && (
              <Button
                size="sm"
                variant="primary"
                icon={<ExternalLink className="size-3.5" />}
                onClick={() => openUrlSafe(currentWebmail)}
              >
                {t("Mở hộp thư tài khoản này")}
              </Button>
            )}
            {currentEmail && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy className="size-3.5" />}
                onClick={() => {
                  void navigator.clipboard.writeText(currentEmail);
                  pushToast({ tone: "ok", title: t("Đã chép {email}", { email: currentEmail }) }, 2000);
                }}
              >
                {t("Chép email")}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={<CheckCircle2 className="size-3.5" />}
              onClick={() => void call("account.loginCheckNow", { id: currentAcc.id }, { quiet: true })}
            >
              {t("Kiểm tra ngay")}
            </Button>
            <Button size="sm" variant="ghost" icon={<SkipForward className="size-3.5" />} onClick={skipCurrent}>
              {t("Bỏ qua")}
            </Button>
          </div>
        </div>
      )}

      {/* Safe cooldown banner */}
      {phase === "cooldown" && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
          <span>
            {t("Đang nghỉ an toàn {s} giây trước khi mở tài khoản tiếp theo ({i}/{total}) để tránh Meta giới hạn tần suất…", {
              s: countdown,
              i: cursor + 1,
              total: queueIds.length,
            })}
          </span>
          <Button size="sm" variant="ghost" icon={<SkipForward className="size-3.5" />} onClick={() => setCountdown(0)}>
            {t("Mở tiếp ngay")}
          </Button>
        </div>
      )}

      {/* Queue settings */}
      {expanded && (
        <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-line/60 pt-3 sm:grid-cols-3">
          <Field
            label={t("Số tài khoản mỗi đợt an toàn (1–{max})", { max: SAFE_LOGIN_BATCH_MAX })}
            htmlFor="safe-batch-size"
          >
            <TextInput
              id="safe-batch-size"
              type="number"
              value={String(batchSize)}
              onChange={(e) => setBatchSize(clampSafeBatchSize(Number(e.target.value)))}
            />
          </Field>
          <Field
            label={t("Thời gian nghỉ giữa mỗi tài khoản ({min}–{max}s)", {
              min: SAFE_LOGIN_COOLDOWN_MIN_S,
              max: SAFE_LOGIN_COOLDOWN_MAX_S,
            })}
            htmlFor="safe-batch-cd"
          >
            <TextInput
              id="safe-batch-cd"
              type="number"
              value={String(cooldownSec)}
              onChange={(e) => setCooldownSec(clampSafeCooldownSec(Number(e.target.value)))}
            />
          </Field>
          <Field label={t("Trang hộp thư tên miền của bạn (tuỳ chọn)")} htmlFor="safe-batch-mail">
            <div className="flex items-center gap-1.5">
              <TextInput
                id="safe-batch-mail"
                value={webmailUrl}
                placeholder="https://mail.mydomain.com"
                onChange={(e) => saveWebmail(e.target.value)}
              />
              {webmailUrl.trim() && (
                <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={openWebmail}>
                  {t("Mở")}
                </Button>
              )}
            </div>
          </Field>
        </div>
      )}

      {skippedIds.length > 0 && phase === "done" && (
        <p className="mt-2 text-[11px] text-ink-2">
          {t("Đã bỏ qua {n} tài khoản — bạn có thể bấm bắt đầu đợt mới bất cứ lúc nào.", { n: skippedIds.length })}
        </p>
      )}
    </div>
  );
}

export { Upload };
