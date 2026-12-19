export type PortalServiceType = "renew" | "copy" | "design" | "other";
export type PortalContactChannel = "wechat" | "telegram" | "whatsapp" | "email" | "phone";
export type PortalOrderStatus = "submitted" | "accepted" | "working" | "ready_review" | "delivered" | "followup";

export interface PortalAttachment {
  name: string;
  mime: string;
  dataUrl: string;
}

export interface PortalConfig {
  enabled: boolean;
  baseUrl: string;
  hasToken: boolean;
  pollSeconds: number;
  autoDispatch: boolean;
  autoDeliver: boolean;
  studioName: string;
  serviceRoutes: Partial<Record<PortalServiceType, string>>;
  lastSyncAt: number | null;
  lastError: string | null;
}

export interface ClientOrder {
  id: string;
  orderCode: string;
  clientUrl: string;
  pinCode: string;
  serviceType: PortalServiceType;
  customerName: string;
  contactChannel: PortalContactChannel;
  contactValue: string;
  refCode: string;
  title: string;
  brief: string;
  status: PortalOrderStatus;
  assignedGroupId: string | null;
  groupSessionId: string | null;
  draftDelivery: string;
  deliveredText: string;
  deliveredAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface ClientOrderMessage {
  id: number;
  remoteId: number | null;
  orderId: string;
  sender: "client" | "studio";
  senderName: string;
  content: string;
  attachments: PortalAttachment[];
  createdAt: number;
}

export interface ClientOrderDetail {
  order: ClientOrder;
  messages: ClientOrderMessage[];
}

export const PORTAL_POLL_MIN = 10;
export const PORTAL_POLL_MAX = 300;
export const PORTAL_POLL_DEFAULT = 20;

export const PORTAL_SERVICE_LABELS: Record<PortalServiceType, string> = {
  renew: "Gia hạn / viết tiếp",
  copy: "Kịch bản / nội dung",
  design: "Thiết kế / hình ảnh",
  other: "Yêu cầu tuỳ chỉnh",
};

export const PORTAL_CHANNEL_LABELS: Record<PortalContactChannel, string> = {
  wechat: "WeChat",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  email: "Email",
  phone: "Điện thoại",
};

export function clampPortalPollSeconds(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : PORTAL_POLL_DEFAULT;
  return Math.min(PORTAL_POLL_MAX, Math.max(PORTAL_POLL_MIN, n));
}

export function normalizePortalBaseUrl(raw: unknown): { ok: true; url: string } | { ok: false; reason: string } {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { ok: true, url: "" };
  try {
    const u = new URL(s);
    const isLoopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback)) {
      return { ok: false, reason: "Địa chỉ Cloudflare Worker phải dùng https://" };
    }
    if (u.username || u.password) return { ok: false, reason: "Địa chỉ không được chứa thông tin đăng nhập" };
    return { ok: true, url: `${u.origin}${u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")}` };
  } catch {
    return { ok: false, reason: "Địa chỉ Cloudflare Worker không hợp lệ" };
  }
}

export function buildOrderTaskGoal(order: ClientOrder, messages: readonly ClientOrderMessage[]): string {
  const lines = [
    `[客户工单 ${order.orderCode} · 类型: ${order.serviceType}${order.refCode ? ` · 原参考编号: ${order.refCode}` : ""}]`,
    `客户称呼: ${order.customerName}`,
    `标题: ${order.title}`,
    "",
    "核心需求:",
    order.brief,
  ];
  const extraClientMsgs = messages.filter((m) => m.sender === "client").slice(1);
  if (extraClientMsgs.length > 0) {
    lines.push("", "客户补充/续贴留言:");
    for (const m of extraClientMsgs) {
      lines.push(`- ${m.content}${m.attachments.length ? ` [附图 ${m.attachments.length} 张]` : ""}`);
    }
  }
  if (order.deliveredText.trim()) {
    lines.push("", "上一版已交付内容（供续贴衔接参考）:", order.deliveredText.trim().slice(0, 1800));
  }
  lines.push(
    "",
    "交付要求: 请由组长带领成员讨论分工并输出最终可直接发给客户的完整成品文本/执行内容，务必完整、友好、可直接交付。",
  );
  return lines.join("\n");
}

export function formatClientHandoffText(order: Pick<ClientOrder, "orderCode" | "pinCode" | "clientUrl" | "customerName" | "title" | "deliveredText">): string {
  const parts = [
    `${order.customerName} 您好，您的需求 [${order.orderCode}]（${order.title}）已完成并发布！`,
    "",
  ];
  if (order.deliveredText.trim()) {
    parts.push("【交付内容】", order.deliveredText.trim(), "");
  }
  if (order.clientUrl) {
    parts.push(`专属查看/下载/续贴链接：${order.clientUrl}`);
  }
  if (order.pinCode) {
    parts.push(`工单编号：${order.orderCode} · 提取码：${order.pinCode}`);
  }
  return parts.join("\n");
}
