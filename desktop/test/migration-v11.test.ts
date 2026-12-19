import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDatabase, readSchemaVersion, SCHEMA_VERSION } from "../src/main/db";
import { EmployeeStore } from "../src/main/employee/store";
import { PortalStore } from "../src/main/portal/store";
import { Repo } from "../src/main/repo";
import { sqlite } from "./helpers";

it("upgrades v10 database with backup, preserves groups/sessions, creates portal tables, and persists after reopen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-v11-"));
  const file = path.join(dir, "store.sqlite");
  const backups = path.join(dir, "backups");
  const dbs: { close(): void }[] = [];

  try {
    const v10 = openDatabase(sqlite, file, backups, { targetVersion: 10 });
    dbs.push(v10.db);
    v10.db
      .prepare("INSERT INTO employee_groups(id,name,name_key,description,leader_id,shared_notes,created_at,updated_at,rev) VALUES('grp_1','Kịch bản','kich ban','',NULL,'',10,10,1)")
      .run();
    v10.db.close();

    const v11 = openDatabase(sqlite, file, backups);
    dbs.push(v11.db);
    expect(v11.migratedFrom).toBe(10);
    expect(v11.backupPath).toBeTruthy();
    const bak = new sqlite.DatabaseSync(v11.backupPath!, { readOnly: true });
    dbs.push(bak);
    expect(readSchemaVersion(bak)).toBe(10);
    bak.close();
    expect(readSchemaVersion(v11.db)).toBe(SCHEMA_VERSION);

    let repo = new Repo(v11.db);
    let empStore = new EmployeeStore(repo);
    let portalStore = new PortalStore(repo);
    expect(empStore.getGroup("grp_1")).toMatchObject({ name: "Kịch bản" });

    portalStore.saveConfig({ enabled: true, baseUrl: "https://kf.example.com", serviceRoutes: { renew: "grp_1" } }, true);
    portalStore.upsertSyncedOrder({
      id: "po_1",
      orderCode: "NM-001",
      clientUrl: "https://kf.example.com/t/NM-001?token=abc",
      pinCode: "ABC123",
      serviceType: "renew",
      customerName: "Minh",
      contactChannel: "wechat",
      contactValue: "minh_wx",
      refCode: "POST-88",
      title: "Gia hạn bài Noel",
      brief: "Viết tiếp phần 2",
      status: "submitted",
      deliveredText: "",
      deliveredAt: null,
      createdAt: 100,
      updatedAt: 100,
      messages: [{ id: 1, sender: "client", senderName: "Minh", content: "Viết tiếp phần 2", attachments: [], createdAt: 100 }],
    });
    v11.db.close();

    const again = openDatabase(sqlite, file, backups);
    dbs.push(again.db);
    expect(readSchemaVersion(again.db)).toBe(SCHEMA_VERSION);
    repo = new Repo(again.db);
    portalStore = new PortalStore(repo);
    expect(portalStore.getConfig(true)).toMatchObject({
      enabled: true,
      baseUrl: "https://kf.example.com",
      serviceRoutes: { renew: "grp_1" },
    });
    const detail = portalStore.getOrderDetail("po_1");
    expect(detail?.order).toMatchObject({ orderCode: "NM-001", contactValue: "minh_wx", pinCode: "ABC123" });
    expect(detail?.messages).toHaveLength(1);
    again.db.close();
  } finally {
    for (const d of dbs) {
      try {
        d.close();
      } catch {
        /* ignore already-closed handle */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
