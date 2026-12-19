import {
  CheckCircle2,
  ClipboardCopy,
  Code2,
  ExternalLink,
  Globe,
  MessagesSquare,
  Play,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  clampPortalPollSeconds,
  formatClientHandoffText,
  normalizePortalBaseUrl,
  PORTAL_CHANNEL_LABELS,
  PORTAL_SERVICE_LABELS,
  type ClientOrder,
  type PortalConfig,
  type PortalOrderStatus,
  type PortalServiceType,
} from "@shared/portal/types";
import { CLIENT_PORTAL_WORKER_JS } from "@shared/portal/workerSource";
import type { StatusTone } from "@shared/accountMachine";
import type { Group } from "@shared/employee/groups";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import { Band, Select, TextArea } from "../components/EmployeeBits";
import { Confirm, Dialog } from "../components/Overlay";
import { Button, Empty, Field, IconButton, Pill, Spinner, Stepper, Switch, TextInput } from "../components/ui";
import { call } from "../lib/api";
import { formatAgo, useGroups } from "../lib/employees";
import { useNow } from "../lib/hooks";
import { useClientOrderDetail, usePortalConfig, usePortalOrders } from "../lib/portal";
import { navigate } from "../lib/router";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";

const ORDER_TONE: Record<PortalOrderStatus, StatusTone> = {
  submitted: "attention",
  followup: "attention",
  accepted: "accent",
  working: "accent",
  ready_review: "ok",
  delivered: "ok",
};

const ORDER_LABEL: Record<PortalOrderStatus, string> = {
  submitted: "Đơn mới",
  followup: "Khách nối bài",
  accepted: "Đã nhận",
  working: "Đang xử lý",
  ready_review: "Chờ duyệt gửi",
  delivered: "Đã bàn giao",
};

type FilterKey = "all" | "pending" | "working" | "ready_review" | "delivered";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ClientPortal({
  initialOrderId,
  onJumpToSession,
}: {
  initialOrderId?: string | null;
  onJumpToSession?: (groupId: string | null, sessionId: string | null) => void;
}) {
  const cfg = usePortalConfig();
  const orders = usePortalOrders();
  const groups = useGroups();
  const now = useNow(20_000);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initialOrderId ?? null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [deleteOrder, setDeleteOrder] = useState<ClientOrder | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialOrderId) setSelectedId(initialOrderId);
  }, [initialOrderId]);

  const counts = useMemo(() => {
    let pending = 0;
    let working = 0;
    let review = 0;
    let delivered = 0;
    for (const o of orders) {
      if (o.status === "submitted" || o.status === "followup" || o.status === "accepted") pending++;
      else if (o.status === "working") working++;
      else if (o.status === "ready_review") review++;
      else if (o.status === "delivered") delivered++;
    }
    return { total: orders.length, pending, working, review, delivered };
  }, [orders]);

  const filtered = useMemo(() => {
    return orders.filter((o) => {
      if (filter === "pending") return o.status === "submitted" || o.status === "followup" || o.status === "accepted";
      if (filter === "working") return o.status === "working";
      if (filter === "ready_review") return o.status === "ready_review";
      if (filter === "delivered") return o.status === "delivered";
      return true;
    });
  }, [orders, filter]);

  const resolvedId = useMemo(() => {
    if (selectedId && orders.some((o) => o.id === selectedId)) return selectedId;
    return filtered[0]?.id ?? orders[0]?.id ?? null;
  }, [selectedId, filtered, orders]);

  const { detail, loading, reload } = useClientOrderDetail(resolvedId);

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await call<{ synced: number; pending: number }>("portal.syncNow", {}, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã đồng bộ {n} đơn từ Cloudflare", { n: formatNumber(r.synced) }) }, 3000);
      reload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setSyncing(false);
    }
  };

  const removeNow = async () => {
    if (!deleteOrder || busy) return;
    setBusy(true);
    try {
      await call("portal.removeOrder", { id: deleteOrder.id }, { quiet: true });
      if (selectedId === deleteOrder.id) setSelectedId(null);
      setDeleteOrder(null);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col gap-3 pb-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={cfg.enabled && cfg.baseUrl && cfg.hasToken ? (cfg.lastError ? "attention" : "ok") : "neutral"}>
            <Globe className="mr-1 inline size-3.5" />
            {cfg.enabled && cfg.baseUrl && cfg.hasToken
              ? cfg.lastError
                ? t("Đồng bộ lỗi")
                : t("Đã kết nối Cloudflare")
              : t("Chưa bật cổng khách hàng")}
          </Pill>
          {cfg.lastSyncAt && <span className="text-xs text-ink-2">{t("Đồng bộ {ago}", { ago: formatAgo(cfg.lastSyncAt, now) })}</span>}
          {cfg.baseUrl && (
            <>
              <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => void call("app.openUrl", { url: cfg.baseUrl })}>
                {t("Mở trang khách")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<ClipboardCopy className="size-3.5" />}
                onClick={() => {
                  void navigator.clipboard.writeText(cfg.baseUrl);
                  pushToast({ tone: "ok", title: t("Đã chép địa chỉ trang khách") }, 2500);
                }}
              >
                {t("Chép link gửi khách")}
              </Button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {cfg.baseUrl && cfg.hasToken && (
            <Button size="sm" icon={<RefreshCw className={cx("size-3.5", syncing && "animate-spin")} />} loading={syncing} onClick={() => void syncNow()}>
              {t("Đồng bộ ngay")}
            </Button>
          )}
          <Button size="sm" variant="primary" icon={<Settings2 className="size-3.5" />} onClick={() => setSetupOpen(true)}>
            {t("Cài đặt & Mã Cloudflare")}
          </Button>
        </div>
      </div>

      {cfg.lastError && (
        <Band tone="attention" actions={<Button size="sm" onClick={() => setSetupOpen(true)}>{t("Kiểm tra cấu hình")}</Button>}>
          {cfg.lastError}
        </Band>
      )}

      {/* Main Split: Orders Queue + Order Workbench */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <aside className="glass-card flex w-full shrink-0 flex-col gap-2.5 rounded-lg p-3 lg:w-[340px]">
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["all", t("Tất cả ({n})", { n: formatNumber(counts.total) })],
                ["pending", t("Cần làm ({n})", { n: formatNumber(counts.pending) })],
                ["working", t("Đang làm ({n})", { n: formatNumber(counts.working) })],
                ["ready_review", t("Chờ duyệt ({n})", { n: formatNumber(counts.review) })],
                ["delivered", t("Đã giao ({n})", { n: formatNumber(counts.delivered) })],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={cx(
                  "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                  filter === k ? "border-accent bg-accent-soft text-accent-ink" : "border-line bg-surface text-ink-2 hover:bg-surface/80",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <p className="px-1 py-6 text-center text-sm text-ink-2">
              {orders.length === 0 ? t("Chưa có đơn nào từ trang khách hàng.") : t("Không có đơn nào trong mục lọc này.")}
            </p>
          ) : (
            <div className="scroll-area flex min-h-0 flex-1 flex-col gap-1.5 pr-0.5">
              {filtered.map((o) => {
                const selected = o.id === resolvedId;
                return (
                  <div
                    key={o.id}
                    className={cx(
                      "flex items-start gap-2 rounded-[12px] border p-2.5 transition-colors",
                      selected ? "border-accent bg-accent-soft/45" : "border-line bg-surface/65 hover:bg-surface",
                    )}
                  >
                    <button type="button" onClick={() => setSelectedId(o.id)} className="min-w-0 flex-1 text-left">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-accent-ink">{o.orderCode}</span>
                        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{o.title}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Pill tone={ORDER_TONE[o.status]} className="h-5 px-2 text-[11px]">
                          {t(ORDER_LABEL[o.status])}
                        </Pill>
                        <span className="truncate text-[11px] text-ink-2">
                          {o.customerName} · {t(PORTAL_CHANNEL_LABELS[o.contactChannel] ?? o.contactChannel)}
                        </span>
                        <span className="ml-auto text-[11px] text-ink-3">{formatAgo(o.updatedAt, now)}</span>
                      </div>
                    </button>
                    <IconButton label={t("Xoá đơn")} size="sm" onClick={() => setDeleteOrder(o)}>
                      <Trash2 className="size-3.5" />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        <main className="glass-card flex min-h-[380px] min-w-0 flex-1 flex-col overflow-hidden rounded-lg">
          {detail ? (
            <ClientOrderWorkbench detail={detail} groups={groups} onReload={reload} onJumpToSession={onJumpToSession} />
          ) : loading ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner label={t("Đang tải")} />
            </div>
          ) : (
            <Empty
              icon={<Globe className="size-6" />}
              title={cfg.baseUrl && cfg.hasToken ? t("Chọn một đơn khách hàng để xử lý") : t("Kết nối trang tiếp nhận khách hàng 24/7")}
              body={t("Khách gửi yêu cầu nối bài, kịch bản hoặc ảnh qua tên miền Cloudflare của bạn kèm thông tin liên hệ. Đơn tự đồng bộ về đây để giao cho nhóm AI xử lý, duyệt xong gửi lại chỉ bằng 1 bấm.")}
              action={
                <Button variant="primary" icon={<Settings2 className="size-4" />} onClick={() => setSetupOpen(true)}>
                  {t("Thiết lập & lấy mã Cloudflare")}
                </Button>
              }
            />
          )}
        </main>
      </div>

      <PortalSetupDialog open={setupOpen} config={cfg} groups={groups} onClose={() => setSetupOpen(false)} />

      <Confirm
        open={deleteOrder !== null}
        danger
        safeFocus
        busy={busy}
        title={t("Xoá đơn {code} khỏi danh sách trên máy?", { code: deleteOrder?.orderCode ?? "" })}
        body={t("Chỉ xoá bản lưu cục bộ trên máy này.")}
        confirmLabel={t("Xoá")}
        onConfirm={() => void removeNow()}
        onCancel={() => setDeleteOrder(null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------- Order Workbench

function ClientOrderWorkbench({
  detail,
  groups,
  onReload,
  onJumpToSession,
}: {
  detail: NonNullable<ReturnType<typeof useClientOrderDetail>["detail"]>;
  groups: Group[];
  onReload: () => void;
  onJumpToSession?: (groupId: string | null, sessionId: string | null) => void;
}) {
  const { order, messages } = detail;
  const now = useNow(15_000);
  const [groupId, setGroupId] = useState(order.assignedGroupId || groups[0]?.id || "");
  const [replyText, setReplyText] = useState("");
  const [deliveryDraft, setDeliveryDraft] = useState(order.draftDelivery || order.deliveredText || "");
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGroupId(order.assignedGroupId || groups[0]?.id || "");
    setDeliveryDraft(order.draftDelivery || order.deliveredText || "");
  }, [order.id, order.assignedGroupId, order.draftDelivery, order.deliveredText, groups]);

  const dispatchNow = async () => {
    if (!groupId || busy) return;
    setBusy(true);
    try {
      await call("portal.dispatch", { id: order.id, groupId, mode: "task" }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã giao đơn {code} cho nhóm xử lý", { code: order.orderCode }) }, 3500);
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const sendReplyNow = async () => {
    if (!replyText.trim() || busy) return;
    setBusy(true);
    try {
      await call("portal.reply", { id: order.id, content: replyText }, { quiet: true });
      setReplyText("");
      pushToast({ tone: "ok", title: t("Đã gửi lời nhắn lên trang khách") }, 3000);
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const deliverNow = async () => {
    if (!deliveryDraft.trim() || busy) return;
    setBusy(true);
    try {
      await call("portal.deliver", { id: order.id, deliveryText: deliveryDraft }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã duyệt và gửi kết quả lên trang khách") }, 4000);
      onReload();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const copyHandoff = () => {
    const msg = formatClientHandoffText({ ...order, deliveredText: deliveryDraft.trim() || order.deliveredText });
    void navigator.clipboard.writeText(msg);
    pushToast({ tone: "ok", title: t("Đã chép tin nhắn bàn giao kèm link & mã PIN cho khách") }, 3500);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header & Contact & Group Dispatch */}
      <div className="space-y-3 border-b border-line px-5 py-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-ink/8 px-2 py-0.5 font-mono text-xs font-bold text-ink">{order.orderCode}</span>
              <h2 className="truncate text-md font-semibold text-ink">{order.title}</h2>
              <Pill tone={ORDER_TONE[order.status]}>{t(ORDER_LABEL[order.status])}</Pill>
              <span className="rounded-full bg-ink/6 px-2.5 py-0.5 text-xs text-ink-2">
                {t(PORTAL_SERVICE_LABELS[order.serviceType] ?? order.serviceType)}
              </span>
              {order.refCode && (
                <span className="rounded-full bg-attention-soft px-2 py-0.5 font-mono text-[11px] text-attention-ink">
                  {t("Tham chiếu")}: {order.refCode}
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
              <span>
                <strong className="text-ink">{order.customerName}</strong> · {t(PORTAL_CHANNEL_LABELS[order.contactChannel] ?? order.contactChannel)}:{" "}
                <strong className="font-mono text-ink">{order.contactValue}</strong>
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                icon={<ClipboardCopy className="size-3" />}
                onClick={() => {
                  void navigator.clipboard.writeText(order.contactValue);
                  pushToast({ tone: "ok", title: t("Đã chép thông tin liên hệ") }, 2500);
                }}
              >
                {t("Chép liên hệ")}
              </Button>
              {order.pinCode && (
                <span className="rounded bg-ink/6 px-2 py-0.5 font-mono text-[11px]">
                  PIN: {order.pinCode}
                </span>
              )}
              {order.clientUrl && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  icon={<ExternalLink className="size-3" />}
                  onClick={() => void call("app.openUrl", { url: order.clientUrl })}
                >
                  {t("Xem trang khách")}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {groups.length > 0 && (
              <>
                <Select aria-label={t("Chọn nhóm xử lý")} value={groupId} onChange={(e) => setGroupId(e.target.value)} className="h-8 w-auto min-w-[150px] text-xs">
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.memberIds.length})
                    </option>
                  ))}
                </Select>
                <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} loading={busy} disabled={!groupId} onClick={() => void dispatchNow()}>
                  {order.groupSessionId ? t("Giao nhóm làm tiếp") : t("Giao nhóm AI làm")}
                </Button>
              </>
            )}
            {order.groupSessionId && (
              <Button
                size="sm"
                icon={<Users className="size-3.5" />}
                onClick={() => {
                  if (onJumpToSession) onJumpToSession(order.assignedGroupId, order.groupSessionId);
                  else navigate("/employees/groups");
                }}
              >
                {t("Mở nhóm đang làm")}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Body: Messages + Review/Delivery */}
      <div className="scroll-area min-h-0 flex-1 space-y-4 px-5 py-4">
        <div className="space-y-2.5">
          {messages.map((m) => (
            <div
              key={m.id}
              className={cx(
                "rounded-[12px] border p-3",
                m.sender === "studio" ? "ml-6 border-ok/30 bg-ok-soft/30" : "border-line bg-surface/75",
              )}
            >
              <div className="flex items-center justify-between text-xs text-ink-2">
                <strong className="text-ink">{m.senderName}</strong>
                <span>{formatAgo(m.createdAt, now)}</span>
              </div>
              <div className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-ink">{m.content}</div>
              {m.attachments.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {m.attachments.map((att, idx) => (
                    <button key={idx} type="button" onClick={() => setPreviewImg(att.dataUrl)} className="overflow-hidden rounded-[8px] border border-line hover:border-accent">
                      <img src={att.dataUrl} alt={att.name} className="size-20 object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Quick Reply onto Web Page */}
        <div className="rounded-[12px] border border-line bg-surface/65 p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink">
            <MessagesSquare className="size-3.5 text-accent-ink" />
            <span>{t("Nhắn trao đổi nhanh lên trang web của khách")}</span>
          </div>
          <div className="flex items-end gap-2">
            <TextArea
              rows={2}
              value={replyText}
              placeholder={t("Hỏi thêm khách hoặc báo tiến độ…")}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <Button size="sm" icon={<Send className="size-3.5" />} loading={busy} disabled={!replyText.trim()} onClick={() => void sendReplyNow()}>
              {t("Gửi")}
            </Button>
          </div>
        </div>

        {/* Review & Publish Delivery Box */}
        <div className="rounded-[14px] border-2 border-ok/40 bg-ok-soft/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-ok-ink">
              <CheckCircle2 className="size-4" />
              <span>{t("Duyệt & gửi thành phẩm cho khách")}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} onClick={copyHandoff}>
                {t("Chép tin nhắn gửi khách")}
              </Button>
              <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} loading={busy} disabled={!deliveryDraft.trim()} onClick={() => void deliverNow()}>
                {order.status === "delivered" ? t("Cập nhật lại bản giao") : t("Duyệt & gửi lên web khách")}
              </Button>
            </div>
          </div>
          <TextArea
            className="mt-2.5"
            rows={5}
            value={deliveryDraft}
            placeholder={t("Khi nhóm AI hoàn thành, kết quả của trưởng nhóm sẽ tự điền vào đây để bạn kiểm tra, chỉnh sửa rồi bấm gửi cho khách…")}
            onChange={(e) => setDeliveryDraft(e.target.value)}
          />
        </div>
      </div>

      <Dialog open={previewImg !== null} onClose={() => setPreviewImg(null)} title={t("Xem ảnh đính kèm")} width={720}>
        {previewImg && <img src={previewImg} alt="" className="max-h-[70vh] w-full rounded object-contain" />}
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- Cloudflare Setup & Code Dialog

function PortalSetupDialog({
  open,
  config,
  groups,
  onClose,
}: {
  open: boolean;
  config: PortalConfig;
  groups: Group[];
  onClose: () => void;
}) {
  const [enabled, setEnabled] = useState(config.enabled);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [token, setToken] = useState("");
  const [studioName, setStudioName] = useState(config.studioName);
  const [pollSeconds, setPollSeconds] = useState(config.pollSeconds);
  const [autoDispatch, setAutoDispatch] = useState(config.autoDispatch);
  const [autoDeliver, setAutoDeliver] = useState(config.autoDeliver);
  const [routes, setRoutes] = useState<Partial<Record<PortalServiceType, string>>>(config.serviceRoutes);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEnabled(config.enabled);
    setBaseUrl(config.baseUrl);
    setToken("");
    setStudioName(config.studioName);
    setPollSeconds(config.pollSeconds);
    setAutoDispatch(config.autoDispatch);
    setAutoDeliver(config.autoDeliver);
    setRoutes(config.serviceRoutes);
    setStatusMsg(null);
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const urlCheck = normalizePortalBaseUrl(baseUrl);

  const generateSecret = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    setToken(`nm_hub_${hex}`);
  };

  const testNow = async () => {
    setTesting(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const r = await call<{ ok: true; totalOrders: number; pendingOrders: number }>(
        "portal.testConnection",
        { baseUrl: baseUrl.trim(), ...(token.trim() ? { token: token.trim() } : {}) },
        { quiet: true },
      );
      setStatusMsg(t("Kết nối thành công! Hiện có {total} đơn ({pending} đang chờ).", { total: formatNumber(r.totalOrders), pending: formatNumber(r.pendingOrders) }));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!urlCheck.ok) {
      setErr(urlCheck.reason);
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await call(
        "portal.saveConfig",
        {
          enabled,
          baseUrl: urlCheck.url,
          ...(token.trim() ? { token: token.trim() } : {}),
          pollSeconds: clampPortalPollSeconds(pollSeconds),
          autoDispatch,
          autoDeliver,
          studioName,
          serviceRoutes: routes as Record<string, string>,
        },
        { quiet: true },
      );
      pushToast({ tone: "ok", title: t("Đã lưu cấu hình cổng khách hàng") }, 3000);
      onClose();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={saving ? () => undefined : onClose}
      dismissable={!saving}
      title={t("Kết nối trang khách hàng Cloudflare")}
      width={700}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("Đóng")}
          </Button>
          <Button onClick={() => void testNow()} loading={testing} disabled={!baseUrl.trim() || !urlCheck.ok}>
            {t("Thử kết nối")}
          </Button>
          <Button variant="primary" loading={saving} disabled={!urlCheck.ok} onClick={() => void save()}>
            {t("Lưu cấu hình")}
          </Button>
        </>
      }
    >
      <div className="scroll-area max-h-[70vh] space-y-4 pr-1">
        <Switch checked={enabled} onChange={setEnabled} label={t("Bật tự động đồng bộ đơn từ trang khách hàng Cloudflare")} />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("Địa chỉ tên miền Worker")} htmlFor="pt-url" error={!urlCheck.ok ? urlCheck.reason : undefined}>
            <TextInput id="pt-url" value={baseUrl} placeholder="https://kf.tenmiencuaban.com" onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
          <Field label={t("Tên thương hiệu hiển thị cho khách")} htmlFor="pt-name">
            <TextInput id="pt-name" value={studioName} onChange={(e) => setStudioName(e.target.value)} />
          </Field>
        </div>

        <Field
          label={config.hasToken ? t("Mã bí mật HUB_TOKEN (để trống nếu giữ nguyên mã cũ)") : t("Mã bí mật HUB_TOKEN")}
          htmlFor="pt-tok"
          hint={t("Phải khớp với Secret HUB_TOKEN cài trong Cloudflare Worker Settings.")}
        >
          <div className="flex items-center gap-2">
            <TextInput id="pt-tok" type="password" value={token} placeholder={config.hasToken ? "••••••••••••" : "nm_hub_..."} onChange={(e) => setToken(e.target.value)} />
            <Button size="sm" onClick={generateSecret}>
              {t("Tạo mã ngẫu nhiên")}
            </Button>
            {token && (
              <Button
                size="sm"
                icon={<ClipboardCopy className="size-3.5" />}
                onClick={() => {
                  void navigator.clipboard.writeText(token);
                  pushToast({ tone: "ok", title: t("Đã chép HUB_TOKEN") }, 2500);
                }}
              >
                {t("Chép")}
              </Button>
            )}
          </div>
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("Chu kỳ đồng bộ (giây)")}>
            <Stepper value={pollSeconds} onChange={setPollSeconds} min={10} max={300} label={t("Chu kỳ đồng bộ")} />
          </Field>
          <div className="space-y-2 pt-1">
            <Switch checked={autoDispatch} onChange={setAutoDispatch} label={t("Tự động giao nhóm AI ngay khi có đơn mới")} />
            <Switch checked={autoDeliver} onChange={setAutoDeliver} label={t("Tự động gửi ngay khi làm xong (tắt để duyệt tay)")} />
          </div>
        </div>

        {groups.length > 0 && (
          <div className="rounded-[12px] border border-line bg-surface/65 p-3">
            <div className="mb-2 text-xs font-semibold text-ink">{t("Phân công nhóm mặc định theo loại yêu cầu")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(["renew", "copy", "design", "other"] as const).map((srv) => (
                <div key={srv} className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-ink-2">{t(PORTAL_SERVICE_LABELS[srv])}</span>
                  <Select
                    value={routes[srv] ?? ""}
                    onChange={(e) => setRoutes((r) => ({ ...r, [srv]: e.target.value }))}
                    className="h-8 w-40 text-xs"
                  >
                    <option value="">{t("Chưa gán nhóm")}</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3-step Cloudflare Worker copy box */}
        <div className="rounded-[14px] border border-accent/30 bg-accent-soft/20 p-3.5 text-xs leading-relaxed text-ink">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="flex items-center gap-1.5 text-sm text-ink">
              <Code2 className="size-4 text-accent-ink" />
              {t("Hướng dẫn tự triển khai lên Cloudflare (không cần lộ mật khẩu)")}
            </strong>
            <Button
              size="sm"
              variant="primary"
              icon={<ClipboardCopy className="size-3.5" />}
              onClick={() => {
                void navigator.clipboard.writeText(CLIENT_PORTAL_WORKER_JS);
                pushToast({ tone: "ok", title: t("Đã chép toàn bộ mã Worker Cloudflare") }, 3500);
              }}
            >
              {t("Chép toàn bộ mã Worker")}
            </Button>
          </div>
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-ink-2">
            <li>{t("Trong Cloudflare, tạo mới 1 D1 Database riêng và 1 Worker mới, dán đoạn mã vừa chép vào Worker rồi nhấn Deploy.")}</li>
            <li>{t("Vào Settings → Bindings gắn D1 với tên biến DB; vào Variables & Secrets thêm Secret tên HUB_TOKEN trùng với mã bạn điền ở trên.")}</li>
            <li>{t("Vào Settings → Domains & Routes thêm tên miền của bạn (ví dụ kf.tenmiencuaban.com), nhập lại vào ô Địa chỉ phía trên và bấm Thử kết nối.")}</li>
          </ol>
        </div>

        {statusMsg && <Band tone="accent">{statusMsg}</Band>}
        {err && <Band tone="danger">{err}</Band>}
      </div>
    </Dialog>
  );
}
