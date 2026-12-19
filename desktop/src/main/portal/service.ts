import type { GroupSession, CrossMode, GroupMode } from "../../shared/employee";
import {
  buildOrderTaskGoal,
  clampPortalPollSeconds,
  normalizePortalBaseUrl,
  type ClientOrder,
  type ClientOrderDetail,
  type PortalConfig,
  type PortalServiceType,
} from "../../shared/portal";
import { CommandError } from "../commandError";
import type { GroupService } from "../employee/groups";
import type { EmployeeStore } from "../employee/store";
import type { Vault } from "../vault";
import type { PortalStore } from "./store";

const VAULT_TOKEN_KEY = "portal_hub_token";

export interface PortalHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: "info"; title: string; body: string; route: string }): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
  fetchImpl?: typeof fetch;
}

export class PortalService {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private syncInFlight: Promise<{ synced: number; pending: number }> | null = null;
  private unsubSession: (() => void) | null = null;

  constructor(
    private readonly store: PortalStore,
    private readonly empStore: EmployeeStore,
    private readonly groups: GroupService,
    private readonly vault: Vault,
    private readonly host: PortalHost,
  ) {
    this.unsubSession = groups.onSessionChanged((s) => this.onGroupSessionChanged(s));
  }

  private get fetchFn(): typeof fetch {
    return this.host.fetchImpl ?? globalThis.fetch;
  }

  private readToken(): string | null {
    try {
      return this.vault.get(VAULT_TOKEN_KEY);
    } catch {
      return null;
    }
  }

  getConfig(): PortalConfig {
    return this.store.getConfig(Boolean(this.readToken()));
  }

  listOrders(): ClientOrder[] {
    return this.store.listOrders();
  }

  orderDetail(id: string): ClientOrderDetail {
    const d = this.store.getOrderDetail(id);
    if (!d) throw new CommandError("Không tìm thấy đơn khách hàng", "not_found");
    return d;
  }

  saveConfig(patch: {
    enabled?: boolean;
    baseUrl?: string;
    token?: string | null;
    pollSeconds?: number;
    autoDispatch?: boolean;
    autoDeliver?: boolean;
    studioName?: string;
    serviceRoutes?: Record<string, string>;
  }): PortalConfig {
    let nextUrl: string | undefined;
    if (patch.baseUrl !== undefined) {
      const check = normalizePortalBaseUrl(patch.baseUrl);
      if (!check.ok) throw new CommandError(check.reason, "validation");
      nextUrl = check.url;
    }
    if (patch.token !== undefined) {
      if (patch.token === null || patch.token.trim() === "") this.vault.delete(VAULT_TOKEN_KEY);
      else this.vault.set(VAULT_TOKEN_KEY, patch.token.trim());
    }
    let cleanRoutes: Partial<Record<PortalServiceType, string>> | undefined;
    if (patch.serviceRoutes !== undefined) {
      cleanRoutes = {};
      for (const k of ["renew", "copy", "design", "other"] as const) {
        const gid = patch.serviceRoutes[k]?.trim();
        if (gid) cleanRoutes[k] = gid;
      }
    }
    const cfg = this.store.saveConfig(
      {
        enabled: patch.enabled,
        baseUrl: nextUrl,
        pollSeconds: patch.pollSeconds !== undefined ? clampPortalPollSeconds(patch.pollSeconds) : undefined,
        autoDispatch: patch.autoDispatch,
        autoDeliver: patch.autoDeliver,
        studioName: patch.studioName?.trim().slice(0, 80),
        serviceRoutes: cleanRoutes,
        lastError: null,
      },
      Boolean(this.readToken()),
    );
    this.host.emit("portal.config", cfg);
    this.reschedule();
    return cfg;
  }

  start(): void {
    this.reschedule();
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.unsubSession?.();
    this.unsubSession = null;
  }

  private reschedule(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.baseUrl || !cfg.hasToken) return;
    const ms = clampPortalPollSeconds(cfg.pollSeconds) * 1000;
    this.pollTimer = setInterval(() => {
      void this.syncNow().catch(() => undefined);
    }, ms);
  }

  private async bridgeFetch<T>(baseUrl: string, token: string, route: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchFn(`${baseUrl}${route}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* non-json body */
    }
    if (!res.ok) {
      const errMsg = typeof parsed.error === "string" && parsed.error ? parsed.error : `HTTP ${res.status}`;
      throw new CommandError(`Cloudflare Worker trả lỗi: ${errMsg}`, res.status === 401 ? "unauthorized" : "remote");
    }
    return parsed as T;
  }

  async testConnection(opts: { baseUrl?: string; token?: string } = {}): Promise<{ ok: true; totalOrders: number; pendingOrders: number }> {
    const cfg = this.getConfig();
    const rawUrl = opts.baseUrl !== undefined ? opts.baseUrl : cfg.baseUrl;
    const check = normalizePortalBaseUrl(rawUrl);
    if (!check.ok || !check.url) throw new CommandError(check.ok ? "Chưa nhập địa chỉ Cloudflare Worker" : check.reason, "validation");
    const token = opts.token?.trim() || this.readToken();
    if (!token) throw new CommandError("Chưa nhập mã HUB_TOKEN khớp với Cloudflare", "validation");
    const data = await this.bridgeFetch<{ ok: true; totalOrders?: number; pendingOrders?: number }>(check.url, token, "/api/bridge/ping");
    return {
      ok: true,
      totalOrders: Number(data.totalOrders ?? 0),
      pendingOrders: Number(data.pendingOrders ?? 0),
    };
  }

  async syncNow(): Promise<{ synced: number; pending: number }> {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = this.doSync().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async doSync(): Promise<{ synced: number; pending: number }> {
    const cfg = this.getConfig();
    const token = this.readToken();
    if (!cfg.baseUrl || !token) throw new CommandError("Chưa cấu hình địa chỉ và mã kết nối Cloudflare", "config");

    try {
      const since = cfg.lastSyncAt ? Math.max(0, cfg.lastSyncAt - 5000) : 0;
      const data = await this.bridgeFetch<{
        ok: boolean;
        serverNow?: number;
        orders?: {
          id: string;
          orderCode: string;
          viewToken?: string;
          pinCode?: string;
          serviceType: PortalServiceType;
          customerName: string;
          contactChannel: ClientOrder["contactChannel"];
          contactValue: string;
          refCode: string;
          title: string;
          brief: string;
          status: ClientOrder["status"];
          deliveryText?: string;
          deliveredAt?: number | null;
          createdAt: number;
          updatedAt: number;
          messages?: { id: number; sender: "client" | "studio"; senderName: string; content: string; attachments?: ClientOrderDetail["messages"][0]["attachments"]; createdAt: number }[];
        }[];
      }>(cfg.baseUrl, token, `/api/bridge/orders?since=${since}`);

      const list = data.orders ?? [];
      for (const ro of list) {
        const clientUrl = ro.viewToken
          ? `${cfg.baseUrl}/t/${encodeURIComponent(ro.orderCode)}?token=${encodeURIComponent(ro.viewToken)}`
          : `${cfg.baseUrl}/t/${encodeURIComponent(ro.orderCode)}`;
        const res = this.store.upsertSyncedOrder({
          id: ro.id,
          orderCode: ro.orderCode,
          clientUrl,
          pinCode: ro.pinCode ?? "",
          serviceType: ro.serviceType,
          customerName: ro.customerName,
          contactChannel: ro.contactChannel,
          contactValue: ro.contactValue,
          refCode: ro.refCode ?? "",
          title: ro.title,
          brief: ro.brief,
          status: ro.status,
          deliveredText: ro.deliveryText ?? "",
          deliveredAt: ro.deliveredAt ?? null,
          createdAt: ro.createdAt,
          updatedAt: ro.updatedAt,
          messages: (ro.messages ?? []).map((m) => ({
            id: m.id,
            sender: m.sender,
            senderName: m.senderName,
            content: m.content,
            attachments: m.attachments ?? [],
            createdAt: m.createdAt,
          })),
        });
        this.host.emit("portal.order", res.order);

        if (res.isNew || (res.hasNewClientMessage && res.order.status === "followup")) {
          this.host.notify?.({
            kind: "info",
            title: res.isNew
              ? `Đơn mới từ ${res.order.customerName} (${res.order.orderCode})`
              : `Khách ${res.order.customerName} nhắn nối bài (${res.order.orderCode})`,
            body: res.order.title,
            route: "/employees/portal",
          });
          if (cfg.autoDispatch) {
            const targetGroupId = res.order.assignedGroupId ?? cfg.serviceRoutes[res.order.serviceType] ?? null;
            if (targetGroupId && this.empStore.getGroup(targetGroupId)) {
              try {
                await this.dispatchToGroup(res.order.id, { groupId: targetGroupId, mode: "task" });
              } catch (err) {
                this.host.log?.("warn", "portal", "auto-dispatch failed", { orderId: res.order.id, error: String(err) });
              }
            }
          }
        }
      }

      const nextCfg = this.store.saveConfig({ lastSyncAt: data.serverNow ?? this.host.now(), lastError: null }, true);
      this.host.emit("portal.config", nextCfg);
      const pending = this.store.listOrders().filter((o) => o.status === "submitted" || o.status === "followup").length;
      return { synced: list.length, pending };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errCfg = this.store.saveConfig({ lastError: msg }, Boolean(this.readToken()));
      this.host.emit("portal.config", errCfg);
      throw err;
    }
  }

  async dispatchToGroup(
    orderId: string,
    opts: { groupId: string; mode?: GroupMode; crossMode?: CrossMode; maxRounds?: number },
  ): Promise<ClientOrder> {
    const detail = this.orderDetail(orderId);
    const { order, messages } = detail;
    const grp = this.empStore.getGroup(opts.groupId);
    if (!grp) throw new CommandError("Không tìm thấy nhóm để giao việc", "not_found");

    let sessionId = order.groupSessionId;
    const existingSession = sessionId ? this.empStore.getGroupSession(sessionId) : null;

    if (existingSession && existingSession.primaryGroupId === grp.id && existingSession.round < 20) {
      const latestClient = [...messages].reverse().find((m) => m.sender === "client");
      const followPrompt = latestClient
        ? `[Khách ${order.customerName} nhắn nối bài trên đơn ${order.orderCode}]\n${latestClient.content}\n\nHãy cập nhật nội dung hoàn chỉnh mới để bàn giao cho khách.`
        : buildOrderTaskGoal(order, messages);
      if (existingSession.state === "running" && existingSession.activeTaskSeq !== null) {
        this.groups.pauseSession(existingSession.id, { cancelActive: false });
      }
      this.groups.postMessage(existingSession.id, followPrompt, { action: "leader" });
    } else {
      const created = this.groups.createSession({
        title: `[Khách ${order.orderCode}] ${order.title}`,
        scope: "group",
        mode: opts.mode ?? "task",
        crossMode: opts.crossMode,
        groupIds: [grp.id],
        primaryGroupId: grp.id,
        goal: buildOrderTaskGoal(order, messages),
        maxRounds: opts.maxRounds ?? 6,
        startNow: true,
      });
      sessionId = created.session.id;
    }

    const updated = this.store.updateOrder(orderId, {
      status: "working",
      assignedGroupId: grp.id,
      groupSessionId: sessionId,
      lastError: null,
      updatedAt: this.host.now(),
    })!;
    this.host.emit("portal.order", updated);

    const cfg = this.getConfig();
    const token = this.readToken();
    if (cfg.baseUrl && token) {
      void this.bridgeFetch(cfg.baseUrl, token, `/api/bridge/orders/${encodeURIComponent(orderId)}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "working" }),
      }).catch(() => undefined);
    }
    return updated;
  }

  private onGroupSessionChanged(session: GroupSession): void {
    const order = this.store.findOrderBySession(session.id);
    if (!order || order.status !== "working") return;
    if (session.state !== "done" && !(session.mode === "chat" && session.state === "idle" && session.round > 0)) return;

    const msgs = this.empStore.listGroupMessages(session.id);
    const lastAi = [...msgs].reverse().find((m) => m.senderType === "leader" || m.senderType === "member");
    const draft = (session.summary?.trim() || lastAi?.content?.trim() || "").trim();
    if (!draft) return;

    const updated = this.store.updateOrder(order.id, {
      status: "ready_review",
      draftDelivery: draft,
      lastError: null,
      updatedAt: this.host.now(),
    })!;
    this.host.emit("portal.order", updated);
    this.host.notify?.({
      kind: "info",
      title: `Đơn ${updated.orderCode} đã làm xong — chờ bạn duyệt`,
      body: updated.title,
      route: "/employees/portal",
    });

    if (this.getConfig().autoDeliver) {
      void this.deliver(order.id, draft).catch((err) => {
        this.store.updateOrder(order.id, { lastError: err instanceof Error ? err.message : String(err), updatedAt: this.host.now() });
      });
    }
  }

  async sendReply(orderId: string, content: string): Promise<ClientOrderDetail> {
    this.orderDetail(orderId);
    const txt = content.trim();
    if (!txt) throw new CommandError("Nhập nội dung phản hồi khách", "validation");
    const cfg = this.getConfig();
    const token = this.readToken();
    if (!cfg.baseUrl || !token) throw new CommandError("Chưa cấu hình Cloudflare Worker", "config");

    await this.bridgeFetch(cfg.baseUrl, token, `/api/bridge/orders/${encodeURIComponent(orderId)}/reply`, {
      method: "POST",
      body: JSON.stringify({ content: txt, senderName: cfg.studioName }),
    });
    const now = this.host.now();
    this.store.appendLocalMessage({ orderId, sender: "studio", senderName: cfg.studioName, content: txt }, now);
    const next = this.store.updateOrder(orderId, { updatedAt: now, lastError: null })!;
    this.host.emit("portal.order", next);
    return this.orderDetail(orderId);
  }

  async deliver(orderId: string, deliveryText: string): Promise<ClientOrderDetail> {
    this.orderDetail(orderId);
    const txt = deliveryText.trim();
    if (!txt) throw new CommandError("Nhập nội dung thành phẩm trước khi gửi cho khách", "validation");
    const cfg = this.getConfig();
    const token = this.readToken();
    if (!cfg.baseUrl || !token) throw new CommandError("Chưa cấu hình Cloudflare Worker", "config");

    await this.bridgeFetch(cfg.baseUrl, token, `/api/bridge/orders/${encodeURIComponent(orderId)}/deliver`, {
      method: "POST",
      body: JSON.stringify({ deliveryText: txt, senderName: cfg.studioName }),
    });
    const now = this.host.now();
    this.store.appendLocalMessage({ orderId, sender: "studio", senderName: cfg.studioName, content: txt }, now);
    const next = this.store.updateOrder(
      orderId,
      { status: "delivered", deliveredText: txt, deliveredAt: now, draftDelivery: txt, updatedAt: now, lastError: null },
    )!;
    this.host.emit("portal.order", next);
    return this.orderDetail(orderId);
  }

  removeOrder(id: string): void {
    this.orderDetail(id);
    this.store.deleteOrder(id);
    this.host.emit("portal.order.deleted", { id });
  }
}
