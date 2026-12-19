import type {
  ClientOrder,
  ClientOrderDetail,
  ClientOrderMessage,
  PortalAttachment,
  PortalConfig,
  PortalContactChannel,
  PortalOrderStatus,
  PortalServiceType,
} from "../../shared/portal";
import type { Repo } from "../repo";

type Row = Record<string, unknown>;
const S = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const SN = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const N = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export class PortalStore {
  constructor(private readonly repo: Repo) {}

  private get db() {
    return this.repo.db;
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore rollback failure */
      }
      throw e;
    }
  }

  getConfig(hasToken: boolean): PortalConfig {
    const r = this.db.prepare("SELECT * FROM portal_config WHERE id=1").get() as Row | undefined;
    if (!r) {
      return {
        enabled: false,
        baseUrl: "",
        hasToken,
        pollSeconds: 20,
        autoDispatch: false,
        autoDeliver: false,
        studioName: "New-muse Studio",
        serviceRoutes: {},
        lastSyncAt: null,
        lastError: null,
      };
    }
    return {
      enabled: Number(r.enabled) === 1,
      baseUrl: S(r.base_url),
      hasToken,
      pollSeconds: Number(r.poll_seconds || 20),
      autoDispatch: Number(r.auto_dispatch) === 1,
      autoDeliver: Number(r.auto_deliver) === 1,
      studioName: S(r.studio_name) || "New-muse Studio",
      serviceRoutes: parseJson<Partial<Record<PortalServiceType, string>>>(r.service_routes_json, {}),
      lastSyncAt: N(r.last_sync_at),
      lastError: SN(r.last_error),
    };
  }

  saveConfig(
    patch: Partial<{
      enabled: boolean;
      baseUrl: string;
      pollSeconds: number;
      autoDispatch: boolean;
      autoDeliver: boolean;
      studioName: string;
      serviceRoutes: Partial<Record<PortalServiceType, string>>;
      lastSyncAt: number | null;
      lastError: string | null;
    }>,
    hasToken: boolean,
  ): PortalConfig {
    const cur = this.getConfig(hasToken);
    const next = {
      enabled: patch.enabled ?? cur.enabled,
      baseUrl: patch.baseUrl ?? cur.baseUrl,
      pollSeconds: patch.pollSeconds ?? cur.pollSeconds,
      autoDispatch: patch.autoDispatch ?? cur.autoDispatch,
      autoDeliver: patch.autoDeliver ?? cur.autoDeliver,
      studioName: patch.studioName ?? cur.studioName,
      serviceRoutes: patch.serviceRoutes ?? cur.serviceRoutes,
      lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : cur.lastSyncAt,
      lastError: patch.lastError !== undefined ? patch.lastError : cur.lastError,
    };
    this.db
      .prepare(
        `INSERT INTO portal_config(id,enabled,base_url,poll_seconds,auto_dispatch,auto_deliver,studio_name,service_routes_json,last_sync_at,last_error)
         VALUES(1,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           enabled=excluded.enabled,
           base_url=excluded.base_url,
           poll_seconds=excluded.poll_seconds,
           auto_dispatch=excluded.auto_dispatch,
           auto_deliver=excluded.auto_deliver,
           studio_name=excluded.studio_name,
           service_routes_json=excluded.service_routes_json,
           last_sync_at=excluded.last_sync_at,
           last_error=excluded.last_error`,
      )
      .run(
        next.enabled ? 1 : 0,
        next.baseUrl,
        next.pollSeconds,
        next.autoDispatch ? 1 : 0,
        next.autoDeliver ? 1 : 0,
        next.studioName,
        JSON.stringify(next.serviceRoutes ?? {}),
        next.lastSyncAt,
        next.lastError,
      );
    return this.getConfig(hasToken);
  }

  private mapOrder = (r: Row): ClientOrder => ({
    id: S(r.id),
    orderCode: S(r.order_code),
    clientUrl: S(r.client_url),
    pinCode: S(r.pin_code),
    serviceType: (S(r.service_type) || "renew") as PortalServiceType,
    customerName: S(r.customer_name),
    contactChannel: (S(r.contact_channel) || "wechat") as PortalContactChannel,
    contactValue: S(r.contact_value),
    refCode: S(r.ref_code),
    title: S(r.title),
    brief: S(r.brief),
    status: (S(r.status) || "submitted") as PortalOrderStatus,
    assignedGroupId: SN(r.assigned_group_id),
    groupSessionId: SN(r.group_session_id),
    draftDelivery: S(r.draft_delivery),
    deliveredText: S(r.delivered_text),
    deliveredAt: N(r.delivered_at),
    lastError: SN(r.last_error),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    rev: Number(r.rev),
  });

  private mapMessage = (r: Row): ClientOrderMessage => ({
    id: Number(r.id),
    remoteId: N(r.remote_id),
    orderId: S(r.order_id),
    sender: S(r.sender) === "studio" ? "studio" : "client",
    senderName: S(r.sender_name),
    content: S(r.content),
    attachments: parseJson<PortalAttachment[]>(r.attachments_json, []),
    createdAt: Number(r.created_at),
  });

  listOrders(): ClientOrder[] {
    return (this.db.prepare("SELECT * FROM client_orders ORDER BY updated_at DESC, created_at DESC").all() as Row[]).map(this.mapOrder);
  }

  getOrder(id: string): ClientOrder | null {
    const r = this.db.prepare("SELECT * FROM client_orders WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapOrder(r) : null;
  }

  findOrderBySession(sessionId: string): ClientOrder | null {
    const r = this.db.prepare("SELECT * FROM client_orders WHERE group_session_id=?").get(sessionId) as Row | undefined;
    return r ? this.mapOrder(r) : null;
  }

  listMessages(orderId: string): ClientOrderMessage[] {
    return (this.db.prepare("SELECT * FROM client_order_messages WHERE order_id=? ORDER BY created_at ASC, id ASC").all(orderId) as Row[]).map(
      this.mapMessage,
    );
  }

  getOrderDetail(id: string): ClientOrderDetail | null {
    const order = this.getOrder(id);
    return order ? { order, messages: this.listMessages(id) } : null;
  }

  upsertSyncedOrder(
    remote: {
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
      deliveredText: string;
      deliveredAt: number | null;
      createdAt: number;
      updatedAt: number;
      messages: { id: number; sender: "client" | "studio"; senderName: string; content: string; attachments: PortalAttachment[]; createdAt: number }[];
    },
  ): { order: ClientOrder; isNew: boolean; hasNewClientMessage: boolean } {
    return this.tx(() => {
      const existing = this.getOrder(remote.id);
      let hasNewClientMessage = false;

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO client_orders(id,order_code,client_url,pin_code,service_type,customer_name,contact_channel,contact_value,ref_code,title,brief,status,draft_delivery,delivered_text,delivered_at,created_at,updated_at,rev)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            remote.id,
            remote.orderCode,
            remote.clientUrl,
            remote.pinCode,
            remote.serviceType,
            remote.customerName,
            remote.contactChannel,
            remote.contactValue,
            remote.refCode,
            remote.title,
            remote.brief,
            remote.status,
            "",
            remote.deliveredText,
            remote.deliveredAt,
            remote.createdAt,
            remote.updatedAt,
            this.repo.nextRev(),
          );
        hasNewClientMessage = remote.messages.some((m) => m.sender === "client");
      } else {
        const insMsg = this.db.prepare(
          `INSERT OR IGNORE INTO client_order_messages(remote_id,order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?,?)`,
        );
        for (const m of remote.messages) {
          const res = insMsg.run(m.id, remote.id, m.sender, m.senderName, m.content, JSON.stringify(m.attachments ?? []), m.createdAt);
          if (res.changes > 0 && m.sender === "client") hasNewClientMessage = true;
        }

        // Preserve local `ready_review` / `working` unless client just sent a followup message or remote was already delivered elsewhere.
        let nextStatus = existing.status;
        if (hasNewClientMessage && remote.status === "followup") {
          nextStatus = "followup";
        } else if (remote.status === "delivered" && existing.status !== "delivered") {
          nextStatus = "delivered";
        }
        this.db
          .prepare(
            `UPDATE client_orders SET client_url=?,pin_code=?,status=?,delivered_text=?,delivered_at=?,updated_at=?,rev=? WHERE id=?`,
          )
          .run(
            remote.clientUrl || existing.clientUrl,
            remote.pinCode || existing.pinCode,
            nextStatus,
            remote.deliveredText || existing.deliveredText,
            remote.deliveredAt ?? existing.deliveredAt,
            Math.max(existing.updatedAt, remote.updatedAt),
            this.repo.nextRev(),
            remote.id,
          );
      }

      if (!existing) {
        const insMsg = this.db.prepare(
          `INSERT OR IGNORE INTO client_order_messages(remote_id,order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?,?)`,
        );
        for (const m of remote.messages) {
          insMsg.run(m.id, remote.id, m.sender, m.senderName, m.content, JSON.stringify(m.attachments ?? []), m.createdAt);
        }
      }

      return {
        order: this.getOrder(remote.id)!,
        isNew: !existing,
        hasNewClientMessage,
      };
    });
  }

  updateOrder(
    id: string,
    patch: Partial<
      Pick<
        ClientOrder,
        "status" | "assignedGroupId" | "groupSessionId" | "draftDelivery" | "deliveredText" | "deliveredAt" | "lastError" | "updatedAt"
      >
    >,
  ): ClientOrder | null {
    const colMap: Record<string, string> = {
      status: "status",
      assignedGroupId: "assigned_group_id",
      groupSessionId: "group_session_id",
      draftDelivery: "draft_delivery",
      deliveredText: "delivered_text",
      deliveredAt: "delivered_at",
      lastError: "last_error",
      updatedAt: "updated_at",
    };
    const setsArr: string[] = [];
    const vals: Array<string | number | null> = [];
    for (const [k, col] of Object.entries(colMap)) {
      const v = (patch as Record<string, unknown>)[k];
      if (v !== undefined) {
        setsArr.push(`${col}=?`);
        vals.push(v as string | number | null);
      }
    }
    if (!setsArr.length) return this.getOrder(id);
    setsArr.push("rev=?");
    vals.push(this.repo.nextRev(), id);
    this.db.prepare(`UPDATE client_orders SET ${setsArr.join(",")} WHERE id=?`).run(...vals);
    return this.getOrder(id);
  }

  appendLocalMessage(
    m: {
      remoteId?: number | null;
      orderId: string;
      sender: "client" | "studio";
      senderName: string;
      content: string;
      attachments?: PortalAttachment[];
    },
    now: number,
  ): ClientOrderMessage {
    const res = this.db
      .prepare(
        `INSERT INTO client_order_messages(remote_id,order_id,sender,sender_name,content,attachments_json,created_at) VALUES(?,?,?,?,?,?,?)`,
      )
      .run(m.remoteId ?? null, m.orderId, m.sender, m.senderName, m.content, JSON.stringify(m.attachments ?? []), now);
    return this.mapMessage(this.db.prepare("SELECT * FROM client_order_messages WHERE id=?").get(res.lastInsertRowid) as Row);
  }

  deleteOrder(id: string): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM client_order_messages WHERE order_id=?").run(id);
      this.db.prepare("DELETE FROM client_orders WHERE id=?").run(id);
    });
  }
}
