import {
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  EXTERNAL_PLATFORM_META,
  type ExternalAccount,
  type ExternalAccountState,
  type ExternalJob,
  type ExternalPlatform,
  type ExternalTransport,
} from "@shared/externalAccounts";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import type { Proxy } from "@shared/types";
import { Band, EmployeeAvatar, Select, TextArea } from "./EmployeeBits";
import { Confirm, Dialog } from "./Overlay";
import { Button, Empty, Field, Pill, Segmented, Spinner, TextInput } from "./ui";
import { call } from "../lib/api";
import { pushToast, useUi } from "../lib/store";
import { cx } from "../lib/ui";
import { AnswerBody, copyText } from "../screens/ChatResult";
import { SpeakReplyButton } from "./VoiceControls";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const EXT_STATE_LABEL: Record<ExternalAccountState, { label: string; tone: "ok" | "attention" | "neutral" }> = {
  ready: { label: "Sẵn sàng", tone: "ok" },
  new: { label: "Chờ đăng nhập", tone: "attention" },
  paused: { label: "Tạm dừng", tone: "neutral" },
};

const EXT_TRANSPORT_LABEL: Record<ExternalTransport, string> = {
  browser: "Trình duyệt giữ Cookie",
  api: "API tự động hàng loạt",
  cdp: "Trình duyệt máy (CDP)",
};

export function ExternalAccountsGrid({
  platform,
  accounts,
  proxies,
  onAdd,
  onEdit,
}: {
  platform: ExternalPlatform;
  accounts: ExternalAccount[];
  proxies: Proxy[];
  onAdd: () => void;
  onEdit: (acc: ExternalAccount) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ExternalAccount | null>(null);
  const meta = EXTERNAL_PLATFORM_META[platform];

  const openBrowser = async (acc: ExternalAccount) => {
    setBusyId(`open:${acc.id}`);
    try {
      await call("extAccount.openBrowser", { id: acc.id }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã mở cửa sổ trình duyệt cho {alias}", { alias: acc.alias }) }, 2600);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  const setAccState = async (acc: ExternalAccount, state: ExternalAccountState) => {
    setBusyId(`st:${acc.id}`);
    try {
      await call("extAccount.update", { id: acc.id, state }, { quiet: true });
      pushToast(
        {
          tone: "ok",
          title:
            state === "ready"
              ? t("Đã đánh dấu {alias} sẵn sàng nhận việc", { alias: acc.alias })
              : t("Đã tạm dừng tài khoản {alias}", { alias: acc.alias }),
        },
        2400,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setBusyId(`rm:${removing.id}`);
    try {
      await call("extAccount.remove", { id: removing.id }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã xoá tài khoản {alias}", { alias: removing.alias }) }, 2500);
      setRemoving(null);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  if (accounts.length === 0) {
    return (
      <Empty
        icon={<Globe className="size-6" />}
        title={t("Chưa có {platform} nào", { platform: t(meta.label) })}
        body={t("Thêm tài khoản trình duyệt giữ Cookie hoặc khoá API để dùng chung trên Sơ đồ tư duy, Bàn làm việc và Hàng loạt.")}
        action={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={onAdd}>
            {t("Thêm {platform}", { platform: t(meta.label) })}
          </Button>
        }
      />
    );
  }

  return (
    <>
      <div className="mt-5 grid grid-cols-1 gap-4 pb-8 xl:grid-cols-2 2xl:grid-cols-3">
        {accounts.map((acc) => {
          const st = EXT_STATE_LABEL[acc.state];
          const proxy = acc.proxyId ? proxies.find((p) => p.id === acc.proxyId) ?? null : null;
          const host = (() => {
            try {
              return acc.transport === "api" && acc.apiBaseUrl ? new URL(acc.apiBaseUrl).host : acc.webUrl ? new URL(acc.webUrl).host : "";
            } catch {
              return acc.webUrl;
            }
          })();
          return (
            <div key={acc.id} className="glass-card flex flex-col gap-3 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <EmployeeAvatar avatar={acc.avatar} size={42} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-md font-semibold text-ink">{acc.alias}</span>
                    <Pill tone={st.tone} className="h-5 px-2 text-[11px]">
                      {t(st.label)}
                    </Pill>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-ink/6 px-2 py-0.5 text-[11px]">
                      {acc.transport === "api" ? <Cpu className="size-3" /> : <Globe className="size-3" />}
                      <span>{t(EXT_TRANSPORT_LABEL[acc.transport])}</span>
                    </span>
                    {acc.hasSecret && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        <KeyRound className="size-3" />
                        <span>Vault</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-md border border-line/70 bg-surface/65 p-2.5 text-xs">
                <div>
                  <div className="text-[11px] text-ink-3">{t("Proxy")}</div>
                  <div className="mt-0.5 truncate font-medium text-ink">
                    {proxy ? `${proxy.scheme}://${proxy.host}:${proxy.port}` : t("Mạng hệ thống / VPN")}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-ink-3">{t("Hôm nay")}</div>
                  <div className="mt-0.5 font-medium text-ink">{t("{n} lượt", { n: formatNumber(acc.todayCount) })}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-[11px] text-ink-3">{acc.transport === "api" ? t("Mô hình & API") : t("Trang web")}</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-ink-2">
                    {acc.transport === "api" ? `${acc.model} · ${host}` : host || acc.webUrl}
                  </div>
                </div>
              </div>

              {acc.note && <p className="line-clamp-2 text-xs text-ink-2">{acc.note}</p>}

              <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2.5">
                {acc.transport !== "api" && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Globe className="size-3.5" />}
                    loading={busyId === `open:${acc.id}`}
                    onClick={() => void openBrowser(acc)}
                  >
                    {acc.state === "new" ? t("Mở đăng nhập") : t("Mở trình duyệt")}
                  </Button>
                )}
                {acc.state !== "ready" ? (
                  <Button
                    size="sm"
                    icon={<Check className="size-3.5" />}
                    loading={busyId === `st:${acc.id}`}
                    onClick={() => void setAccState(acc, "ready")}
                  >
                    {t("Đánh dấu sẵn sàng")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Pause className="size-3.5" />}
                    loading={busyId === `st:${acc.id}`}
                    onClick={() => void setAccState(acc, "paused")}
                  >
                    {t("Tạm dừng")}
                  </Button>
                )}
                <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => onEdit(acc)}>
                  {t("Sửa")}
                </Button>
                <Button size="sm" variant="ghost" className="ml-auto text-danger-ink" icon={<Trash2 className="size-3.5" />} onClick={() => setRemoving(acc)}>
                  {t("Xoá")}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <Confirm
        open={removing !== null}
        danger
        safeFocus
        busy={busyId === `rm:${removing?.id}`}
        title={t("Xoá tài khoản {alias}?", { alias: removing?.alias ?? "" })}
        body={t("Tài khoản và khoá API lưu trong Vault (nếu có) sẽ bị xoá khỏi danh sách.")}
        confirmLabel={t("Xoá")}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
}

export function ExternalAccountDialog({
  open,
  platform,
  initial,
  onClose,
}: {
  open: boolean;
  platform: ExternalPlatform;
  initial: ExternalAccount | null;
  onClose: () => void;
}) {
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const activePlatform = initial?.platform ?? platform;
  const meta = EXTERNAL_PLATFORM_META[activePlatform];

  const [alias, setAlias] = useState("");
  const [transport, setTransport] = useState<ExternalTransport>(meta.defaultTransport);
  const [webUrl, setWebUrl] = useState(meta.defaultWebUrl);
  const [apiBaseUrl, setApiBaseUrl] = useState(meta.defaultApiBaseUrl);
  const [model, setModel] = useState(meta.defaultModel);
  const [proxyId, setProxyId] = useState("");
  const [cdpPort, setCdpPort] = useState(9222);
  const [watchDir, setWatchDir] = useState("");
  const [note, setNote] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const p = initial?.platform ?? platform;
    const m = EXTERNAL_PLATFORM_META[p];
    setAlias(initial?.alias ?? `${m.shortLabel} #1`);
    setTransport(initial?.transport ?? m.defaultTransport);
    setWebUrl(initial?.webUrl ?? m.defaultWebUrl);
    setApiBaseUrl(initial?.apiBaseUrl ?? m.defaultApiBaseUrl);
    setModel(initial?.model ?? m.defaultModel);
    setProxyId(initial?.proxyId ?? "");
    setCdpPort(initial?.cdpPort ?? 9222);
    setWatchDir(initial?.watchDir ?? "");
    setNote(initial?.note ?? "");
    setApiKey("");
    setBusy(false);
    setError(null);
  }, [open, platform, initial]);

  const pickWatch = async () => {
    const res = await call<{ path: string | null }>("workflow.pickDir", {}, { quiet: true }).catch(() => null);
    if (res?.path) setWatchDir(res.path);
  };

  const submit = async () => {
    if (!alias.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (initial) {
        await call(
          "extAccount.update",
          {
            id: initial.id,
            alias: alias.trim(),
            transport,
            webUrl: webUrl.trim(),
            apiBaseUrl: apiBaseUrl.trim(),
            model: model.trim(),
            proxyId: proxyId || null,
            cdpPort,
            watchDir: watchDir.trim(),
            note,
          },
          { quiet: true },
        );
        if (apiKey.trim()) {
          await call("extAccount.setSecret", { id: initial.id, secret: apiKey.trim() }, { quiet: true });
        }
        pushToast({ tone: "ok", title: t("Đã cập nhật tài khoản {alias}", { alias: alias.trim() }) }, 2600);
      } else {
        const created = await call<ExternalAccount>(
          "extAccount.create",
          {
            platform: activePlatform,
            alias: alias.trim(),
            transport,
            webUrl: webUrl.trim(),
            apiBaseUrl: apiBaseUrl.trim(),
            model: model.trim(),
            proxyId: proxyId || null,
            cdpPort,
            watchDir: watchDir.trim(),
            note,
            apiKey: apiKey.trim() || null,
          },
          { quiet: true },
        );
        pushToast({ tone: "ok", title: t("Đã thêm tài khoản {alias}", { alias: created.alias }) }, 2800);
        if (transport === "browser") {
          void call("extAccount.openBrowser", { id: created.id }, { quiet: true }).catch(() => undefined);
        }
      }
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={initial ? t("Sửa {platform}", { platform: t(meta.label) }) : t("Thêm {platform}", { platform: t(meta.label) })}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!alias.trim()} onClick={() => void submit()}>
            {initial ? t("Lưu thay đổi") : transport === "browser" ? t("Tạo & Mở cửa sổ đăng nhập") : t("Thêm tài khoản")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t("Tên gợi nhớ tài khoản")} htmlFor="ea-alias">
          <TextInput id="ea-alias" value={alias} onChange={(e) => setAlias(e.target.value)} autoFocus />
        </Field>

        <Field label={t("Kiểu kết nối")}>
          <Segmented<ExternalTransport>
            label={t("Kiểu kết nối")}
            size="sm"
            value={transport}
            onChange={setTransport}
            options={[
              { value: "browser", label: t("Trình duyệt đăng nhập") },
              ...(meta.supportsApi ? [{ value: "api" as const, label: t("API tự động") }] : []),
              { value: "cdp", label: t("Chrome / Edge (CDP)") },
            ]}
          />
        </Field>

        {transport !== "api" && (
          <>
            <Field
              label={t("Trang web đăng nhập")}
              htmlFor="ea-web"
              hint={t("Bạn tự đăng nhập trực tiếp trên cửa sổ trình duyệt cô lập — không bao giờ lưu mật khẩu.")}
            >
              <TextInput id="ea-web" value={webUrl} onChange={(e) => setWebUrl(e.target.value)} />
            </Field>
            {transport === "browser" && (
              <Field label={t("Proxy riêng cho trình duyệt này (tuỳ chọn)")} htmlFor="ea-proxy">
                <Select id="ea-proxy" value={proxyId} onChange={(e) => setProxyId(e.target.value)}>
                  <option value="">{t("Mạng hệ thống / VPN trên máy (mặc định)")}</option>
                  {proxies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.scheme}://{p.host}:{p.port}
                      {p.country ? ` (${p.country})` : ""}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {transport === "cdp" && (
              <Field label={t("Cổng CDP cục bộ")} htmlFor="ea-cdp">
                <TextInput
                  id="ea-cdp"
                  type="number"
                  value={String(cdpPort)}
                  onChange={(e) => setCdpPort(Math.max(1024, Math.min(65535, Number(e.target.value) || 9222)))}
                />
              </Field>
            )}
            <Field label={t("Thư mục tải tệp kết quả (tuỳ chọn)")} htmlFor="ea-watch">
              <div className="flex items-center gap-1.5">
                <TextInput id="ea-watch" value={watchDir} placeholder={t("Mặc định: Thư mục Downloads")} onChange={(e) => setWatchDir(e.target.value)} />
                <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickWatch()}>
                  {t("Chọn")}
                </Button>
              </div>
            </Field>
          </>
        )}

        {transport === "api" && (
          <>
            <Field label={t("Địa chỉ API / Endpoint")} htmlFor="ea-api-url">
              <TextInput
                id="ea-api-url"
                value={apiBaseUrl}
                placeholder={activePlatform === "google_flow" ? "https://*.trycloudflare.com (Colab GPU)" : "https://api.openai.com/v1"}
                onChange={(e) => setApiBaseUrl(e.target.value)}
              />
            </Field>
            <Field label={t("Tên mô hình")} htmlFor="ea-model">
              <TextInput id="ea-model" value={model} onChange={(e) => setModel(e.target.value)} />
            </Field>
            <Field
              label={t("Khoá API / Token xác thực (lưu mã hoá trong Vault)")}
              htmlFor="ea-key"
              hint={initial?.hasSecret ? t("Đã có khoá trong Vault — để trống nếu giữ nguyên.") : t("Lưu mã hoá an toàn, không hiển thị lại.")}
            >
              <TextInput
                id="ea-key"
                type="password"
                value={apiKey}
                placeholder={initial?.hasSecret ? "••••••••••••" : "sk-... / Bearer token"}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </Field>
          </>
        )}

        <Field label={t("Ghi chú (tuỳ chọn)")} htmlFor="ea-note">
          <TextArea id="ea-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <Band tone="danger">{error}</Band>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Shared Multi-Platform Jobs Strip (Studio + Batch)

const EXT_JOB_STATE: Record<ExternalJob["state"], { label: string; tone: "ok" | "accent" | "attention" | "danger" | "neutral" }> = {
  queued: { label: "Trong hàng", tone: "neutral" },
  running: { label: "Đang tạo API", tone: "accent" },
  waiting_browser: { label: "Chờ trên trình duyệt", tone: "attention" },
  completed: { label: "Hoàn tất", tone: "ok" },
  failed: { label: "Lỗi", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" },
};

export function ExternalJobsStrip({
  jobs,
  title,
  maxItems = 12,
}: {
  jobs: ExternalJob[];
  title?: string;
  maxItems?: number;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (jobs.length === 0) return null;

  const shown = jobs.slice(0, maxItems);
  const runAction = async (key: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusyId(key);
    try {
      await fn();
      if (okMsg) pushToast({ tone: "ok", title: okMsg }, 2800);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="glass-card flex flex-col gap-2.5 rounded-lg p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Globe className="size-4 text-cyan-600" />
          <span>{title ?? t("Lượt tạo đa nền tảng (ChatGPT / Flow / Arena AI / Hedra)")}</span>
        </div>
        <span className="font-mono text-xs text-ink-3">{formatNumber(jobs.length)}</span>
      </div>
      <div className="flex flex-col gap-2">
        {shown.map((job) => {
          const st = EXT_JOB_STATE[job.state];
          const meta = EXTERNAL_PLATFORM_META[job.platform];
          return (
            <div
              key={job.id}
              className={cx(
                "rounded-md border p-3 text-xs",
                job.state === "waiting_browser"
                  ? "border-attention/60 bg-attention-soft/25"
                  : job.state === "failed"
                    ? "border-danger/45 bg-danger-soft/25"
                    : "border-line bg-surface/75",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={st.tone} className="h-5 px-2 text-[10px]">
                  {t(st.label)}
                </Pill>
                <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-800 dark:text-cyan-200">
                  {t(meta.shortLabel)}
                </span>
                {job.accountAlias && <span className="font-medium text-ink">{job.accountAlias}</span>}
                {job.batchName && <span className="rounded bg-ink/6 px-1.5 py-0.5 text-[10px] text-ink-2">{job.batchName}</span>}
                {job.state === "running" && <Spinner />}
                <button
                  type="button"
                  onClick={() => void runAction(`del:${job.id}`, () => call("extJob.delete", { id: job.id }, { quiet: true }))}
                  className="ml-auto text-ink-3 hover:text-ink"
                  title={t("Xoá khỏi danh sách")}
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap text-sm font-medium text-ink">{job.prompt}</p>
              {job.outputText && (
                <div className="mt-2 rounded-md border border-line/70 bg-surface/80 p-3">
                  <AnswerBody text={job.outputText} clamp={false} className="text-sm leading-6" />
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line/50 pt-1.5">
                    <SpeakReplyButton compact id={`ext-job-${job.id}`} text={job.outputText} />
                    <button
                      type="button"
                      onClick={() => copyText(job.outputText, t("Đã chép câu trả lời"))}
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-ink-2 hover:bg-ink/8 hover:text-ink"
                    >
                      <Copy className="size-3" aria-hidden />
                      <span>{t("Chép")}</span>
                    </button>
                  </div>
                </div>
              )}
              {job.error && <p className="mt-1 text-[11px] text-danger-ink">{job.error}</p>}

              {job.files.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {job.files.map((f) => (
                    <div key={f.path} className="flex items-center gap-2 rounded-md border border-line bg-surface p-1.5">
                      {f.kind === "image" && f.previewUrl ? (
                        <button
                          type="button"
                          onClick={() => void call("extJob.openFile", { filePath: f.path }, { quiet: true })}
                          className="shrink-0 overflow-hidden rounded"
                          title={t("Mở tệp")}
                        >
                          <img src={f.previewUrl} alt={f.name} className="size-16 rounded object-cover transition-transform hover:scale-105" />
                        </button>
                      ) : f.kind === "video" && f.previewUrl ? (
                        <video src={f.previewUrl} className="h-16 w-28 rounded object-cover" controls preload="metadata" />
                      ) : null}
                      <div className="min-w-0">
                        <div className="max-w-[180px] truncate font-medium text-ink">{f.name}</div>
                        <div className="mt-1 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void call("extJob.openFile", { filePath: f.path }, { quiet: true })}
                            className="inline-flex items-center gap-0.5 text-[10px] font-medium text-accent-ink hover:underline"
                          >
                            <ExternalLink className="size-2.5" aria-hidden />
                            <span>{t("Mở")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void call("extJob.revealFile", { filePath: f.path }, { quiet: true })}
                            className="text-[10px] font-medium text-ink-2 hover:text-ink hover:underline"
                          >
                            {t("Mở thư mục")}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {job.state === "waiting_browser" && (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      className="h-7 px-2 text-[11px]"
                      icon={<Download className="size-3" />}
                      loading={busyId === `cap:${job.id}`}
                      onClick={() =>
                        void runAction(
                          `cap:${job.id}`,
                          () => call("extJob.complete", { id: job.id, captureWatchFiles: true }, { quiet: true }),
                          t("Đã thu tệp tải về & chuyển lượt tiếp theo"),
                        )
                      }
                    >
                      {t("Thu tệp vừa tải & xong")}
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      icon={<Paperclip className="size-3" />}
                      loading={busyId === `pick:${job.id}`}
                      onClick={() =>
                        void runAction(
                          `pick:${job.id}`,
                          () => call("extJob.completePickFile", { id: job.id }, { quiet: true }),
                          t("Đã đính kèm tệp & hoàn tất"),
                        )
                      }
                    >
                      {t("Chọn tệp kết quả")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px]"
                      icon={<Globe className="size-3" />}
                      loading={busyId === `reopen:${job.id}`}
                      onClick={() =>
                        void runAction(
                          `reopen:${job.id}`,
                          () => call("extJob.reopenBrowser", { id: job.id }, { quiet: true }),
                          t("Đã mở lại cửa sổ & điền lại prompt"),
                        )
                      }
                    >
                      {t("Mở lại & điền prompt")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px]"
                      icon={<Check className="size-3" />}
                      loading={busyId === `done:${job.id}`}
                      onClick={() =>
                        void runAction(
                          `done:${job.id}`,
                          () => call("extJob.complete", { id: job.id, captureWatchFiles: false }, { quiet: true }),
                          t("Đã đánh dấu hoàn tất & chuyển lượt tiếp"),
                        )
                      }
                    >
                      {t("Xong / Lượt tiếp")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px] text-danger-ink"
                      onClick={() => void runAction(`cancel:${job.id}`, () => call("extJob.cancel", { id: job.id }, { quiet: true }))}
                    >
                      {t("Huỷ")}
                    </Button>
                  </>
                )}
                {(job.state === "failed" || job.state === "cancelled") && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    icon={<RotateCcw className="size-3" />}
                    loading={busyId === `retry:${job.id}`}
                    onClick={() => void runAction(`retry:${job.id}`, () => call("extJob.retry", { id: job.id }, { quiet: true }))}
                  >
                    {t("Chạy lại")}
                  </Button>
                )}
                {job.state === "queued" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    icon={<Play className="size-3" />}
                    onClick={() => void runAction(`cancel:${job.id}`, () => call("extJob.cancel", { id: job.id }, { quiet: true }))}
                  >
                    {t("Bỏ lượt này")}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
