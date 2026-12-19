import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { GroupService } from "../src/main/employee/groups";
import { PortalIpc } from "../src/main/portal/ipc";
import { PortalService } from "../src/main/portal/service";
import { PortalStore } from "../src/main/portal/store";
import { Vault, type Cipher } from "../src/main/vault";
import { COMMANDS } from "../src/shared/ipc";
import { CLIENT_PORTAL_WORKER_JS, formatClientHandoffText, normalizePortalBaseUrl } from "../src/shared/portal";
// @ts-expect-error standalone Cloudflare Worker ES module tested directly against an in-memory D1 shim.
import worker from "../../cloudflare/client-portal-worker.js";
import { seedAccounts, sqlite } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

/** In-memory Cloudflare D1 shim backed by Node built-in sqlite so every Worker SQL statement runs for real. */
function makeMockD1() {
  const db = new sqlite.DatabaseSync(":memory:");
  const prepare = (sql: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        params = args.map((v) => (v === undefined ? null : v));
        return stmt;
      },
      async run() {
        const res = db.prepare(sql).run(...(params as never[]));
        return { success: true, meta: { changes: res.changes, last_row_id: Number(res.lastInsertRowid ?? 0) } };
      },
      async first() {
        const row = db.prepare(sql).get(...(params as never[]));
        return row ?? null;
      },
      async all() {
        const results = db.prepare(sql).all(...(params as never[]));
        return { results };
      },
    };
    return stmt;
  };
  return { prepare, close: () => db.close() };
}

describe("Cloudflare Client Portal Worker & Desktop PortalService integration", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let portal: PortalService;
  let portalIpc: PortalIpc;
  let d1: ReturnType<typeof makeMockD1>;
  let accA: string;
  let accB: string;
  const HUB_TOKEN = "nm_hub_test_secret_123456";
  const PORTAL_ORIGIN = "https://kf.example.com";

  beforeEach(async () => {
    h = makeStaffHarness();
    [accA, accB] = await seedAccounts(h, ["Leader Acc", "Member Acc"]);
    d1 = makeMockD1();
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
      for (const l of h.listeners) l(type, payload);
    };
    groups = new GroupService(h.staffStore, h.staff, h.tasks, {
      now: () => h.clock.t,
      emit,
      notify: (n) => void h.notices.push(n),
      log: (level, scope, msg, data) => void h.logs.push(`${level} ${scope} ${msg} ${JSON.stringify(data ?? {})}`),
    });
    const cipher: Cipher = {
      available: () => true,
      encrypt: (s) => Buffer.from(s, "utf8"),
      decrypt: (b) => b.toString("utf8"),
    };
    const vault = new Vault(path.join(h.dir, "vault.json"), cipher);
    const workerFetch: typeof fetch = async (input, init) => {
      const req = new Request(typeof input === "string" ? input : input.toString(), init);
      return worker.fetch(req, { DB: d1, HUB_TOKEN, STUDIO_NAME: "Noel AI Studio" });
    };
    portal = new PortalService(new PortalStore(h.repo), h.staffStore, groups, vault, {
      now: () => h.clock.t,
      emit,
      notify: (n) => void h.notices.push(n),
      log: (level, scope, msg, data) => void h.logs.push(`${level} ${scope} ${msg} ${JSON.stringify(data ?? {})}`),
      fetchImpl: workerFetch,
    });
    portalIpc = new PortalIpc(portal);
  });

  afterEach(async () => {
    portal.stop();
    await h.staff.idle().catch(() => undefined);
    d1.close();
    h.close();
  });

  async function until(cond: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("timeout waiting for portal workflow condition");
      h.coord.runScheduler();
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it("embeds the exact cloudflare/client-portal-worker.js source and validates URLs safely", () => {
    const repoWorker = fs.readFileSync(path.resolve(__dirname, "../../cloudflare/client-portal-worker.js"), "utf8");
    expect(CLIENT_PORTAL_WORKER_JS).toBe(repoWorker);
    expect(normalizePortalBaseUrl("https://kf.example.com/")).toEqual({ ok: true, url: "https://kf.example.com" });
    expect(normalizePortalBaseUrl("http://evil.example.com").ok).toBe(false);
    expect(normalizePortalBaseUrl("http://127.0.0.1:8787").ok).toBe(true);
  });

  it("serves client HTML, protects bridge with HUB_TOKEN, auto-dispatches orders to AI group, holds ready_review locally, approves & delivers, and handles renewal follow-up", async () => {
    // 1. Setup AI Team
    FakeHttpChannel.fsOf(accA).seed("SOUL.md", "# Leader\n");
    FakeHttpChannel.fsOf(accB).seed("SOUL.md", "# Member\n");
    const linh = await h.staff.createFromAccount({ name: "Linh", handle: "linh", accountId: accA });
    const an = await h.staff.createFromAccount({ name: "An", handle: "an", accountId: accB });
    const grp = groups.createGroup({ name: "Nhóm Xử Lý Khách", leaderId: linh.id, memberIds: [linh.id, an.id] });

    let roundNum = 0;
    h.gwCfg(accA).reply = () =>
      roundNum++ === 0
        ? { text: "Đã nhận đơn khách, chuyển @an lên phương án.\n【点名下一位：@an】" }
        : { text: "Bản hoàn chỉnh cho khách: Hook 3s + 3 cảnh sản phẩm Giáng sinh.\n【总结完成】" };
    h.gwCfg(accB).reply = () => ({ text: "Em đã chuẩn bị 3 cảnh chi tiết theo ảnh tham khảo." });

    // 2. Configure Desktop Portal & test unauthorized bridge call rejection
    const unauth = await worker.fetch(new Request(`${PORTAL_ORIGIN}/api/bridge/ping`), { DB: d1, HUB_TOKEN });
    expect(unauth.status).toBe(401);

    await portalIpc.run(
      "portal.saveConfig",
      COMMANDS["portal.saveConfig"].parse({
        enabled: true,
        baseUrl: PORTAL_ORIGIN,
        token: HUB_TOKEN,
        autoDispatch: true,
        autoDeliver: false,
        studioName: "Noel AI Studio",
        serviceRoutes: { renew: grp.id },
      }),
    );

    const ping = (await portalIpc.run("portal.testConnection", {})) as { ok: boolean; totalOrders: number };
    expect(ping).toEqual({ ok: true, totalOrders: 0, pendingOrders: 0 });

    // 3. Verify public HTML renders cleanly
    const htmlRes = await worker.fetch(new Request(`${PORTAL_ORIGIN}/`), { DB: d1, HUB_TOKEN, STUDIO_NAME: "Noel AI Studio" });
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("Noel AI Studio");

    // 4. Customer submits a renewal order with compressed attachment & WeChat handle on Cloudflare Worker
    const createRes = await worker.fetch(
      new Request(`${PORTAL_ORIGIN}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceType: "renew",
          customerName: "Trần An",
          contactChannel: "wechat",
          contactValue: "tranan_wx",
          refCode: "OLD-99",
          title: "Gia hạn bộ bài Noel",
          brief: "Giúp mình viết tiếp 3 bài theo ảnh hộp quà này.",
          attachments: [{ name: "gift.jpg", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" }],
        }),
      }),
      { DB: d1, HUB_TOKEN },
    );
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as { order: { id: string; orderCode: string; viewToken: string }; pinCode: string };
    const { orderCode, viewToken, id: orderId } = createdPayload.order;

    // 5. Desktop syncs from Worker -> autoDispatch sends to AI group -> finishes in `ready_review`
    const sync1 = (await portalIpc.run("portal.syncNow", {})) as { synced: number; pending: number };
    expect(sync1.synced).toBe(1);

    await until(() => portal.orderDetail(orderId).order.status === "ready_review");
    const reviewOrder = portal.orderDetail(orderId);
    expect(reviewOrder.order.assignedGroupId).toBe(grp.id);
    expect(reviewOrder.order.draftDelivery).toContain("Hook 3s + 3 cảnh sản phẩm Giáng sinh");
    expect(reviewOrder.messages[0]?.attachments).toHaveLength(1);

    // Crucial privacy guarantee: before studio approval, client page shows `working` with NO unreleased draft!
    const beforeApproval = (await (
      await worker.fetch(new Request(`${PORTAL_ORIGIN}/api/orders/${orderCode}?token=${viewToken}`), { DB: d1, HUB_TOKEN })
    ).json()) as { order: { status: string; deliveryText: string } };
    expect(beforeApproval.order.status).toBe("working");
    expect(beforeApproval.order.deliveryText).toBe("");

    // 6. Studio approves & publishes deliverable -> public page receives delivery + handoff text is ready for WeChat
    await portalIpc.run(
      "portal.deliver",
      COMMANDS["portal.deliver"].parse({
        id: orderId,
        deliveryText: "Bản chốt cuối: Hook 3s + 3 cảnh sản phẩm Giáng sinh (đã kiểm duyệt).",
      }),
    );

    const afterApproval = (await (
      await worker.fetch(new Request(`${PORTAL_ORIGIN}/api/orders/${orderCode}?token=${viewToken}`), { DB: d1, HUB_TOKEN })
    ).json()) as { order: { status: string; deliveryText: string } };
    expect(afterApproval.order.status).toBe("delivered");
    expect(afterApproval.order.deliveryText).toBe("Bản chốt cuối: Hook 3s + 3 cảnh sản phẩm Giáng sinh (đã kiểm duyệt).");

    const handoff = formatClientHandoffText(portal.orderDetail(orderId).order);
    expect(handoff).toContain(orderCode);
    expect(handoff).toContain(createdPayload.pinCode);
    expect(handoff).toContain(`/t/${orderCode}?token=${viewToken}`);

    // 7. Customer posts follow-up renewal message on web -> lookup by Code + PIN works -> next desktop sync captures `followup`
    const lookupRes = await worker.fetch(
      new Request(`${PORTAL_ORIGIN}/api/orders/lookup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderCode, pin: createdPayload.pinCode }),
      }),
      { DB: d1, HUB_TOKEN },
    );
    expect(lookupRes.status).toBe(200);

    h.clock.t += 1000;
    const replyRes = await worker.fetch(
      new Request(`${PORTAL_ORIGIN}/api/orders/${orderCode}/reply?token=${viewToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Nhờ làm thêm phiên bản 15 giây ạ!" }),
      }),
      { DB: d1, HUB_TOKEN },
    );
    expect(replyRes.status).toBe(200);

    // Disable autoDispatch briefly just to inspect the captured `followup` status cleanly
    portal.saveConfig({ autoDispatch: false });
    await portalIpc.run("portal.syncNow", {});
    const afterFollowup = portal.orderDetail(orderId);
    expect(afterFollowup.order.status).toBe("followup");
    expect(afterFollowup.messages.at(-1)?.content).toBe("Nhờ làm thêm phiên bản 15 giây ạ!");
  });
});
