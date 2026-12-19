import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDatabase, readSchemaVersion, SCHEMA_VERSION } from "../src/main/db";
import { EmployeeStore } from "../src/main/employee/store";
import { Repo } from "../src/main/repo";
import { sqlite } from "./helpers";

it("upgrades v9 database with backup, preserves employees and tasks, adds group tables, and persists after reopen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-v10-"));
  const file = path.join(dir, "store.sqlite");
  const backups = path.join(dir, "backups");
  const dbs: { close(): void }[] = [];

  try {
    const v9 = openDatabase(sqlite, file, backups, { targetVersion: 9 });
    dbs.push(v9.db);
    v9.db
      .prepare("INSERT INTO employees(id,name,name_key,handle,avatar,description,account_id,created_at,updated_at,rev) VALUES('emp_1','Linh','linh','linh',1,'Writer',NULL,10,10,1)")
      .run();
    v9.db
      .prepare("INSERT INTO jobs(id,kind,mode,prompt,state,created_at,updated_at,rev) VALUES('j_old','chat','text','hello','completed',10,10,2)")
      .run();
    v9.db
      .prepare("INSERT INTO employee_tasks(seq,employee_id,employee_name,employee_handle,title,prompt,state,turn_count,conversation_id,job_id,created_at,updated_at,rev) VALUES(1,'emp_1','Linh','linh','Old','hello','done',1,'mc_1','j_old',10,10,3)")
      .run();
    v9.db
      .prepare("INSERT INTO employee_task_turns(task_seq,no,message,state,job_id,created_at) VALUES(1,1,'hello','done','j_old',10)")
      .run();
    v9.db.close();

    const v10 = openDatabase(sqlite, file, backups);
    dbs.push(v10.db);
    expect(v10.migratedFrom).toBe(9);
    expect(v10.backupPath).toBeTruthy();
    const bak = new sqlite.DatabaseSync(v10.backupPath!, { readOnly: true });
    dbs.push(bak);
    expect(readSchemaVersion(bak)).toBe(9);
    bak.close();
    expect(readSchemaVersion(v10.db)).toBe(SCHEMA_VERSION);

    let repo = new Repo(v10.db);
    let store = new EmployeeStore(repo);
    expect(store.getEmployee("emp_1")).toMatchObject({ name: "Linh", handle: "linh" });
    expect(store.getTask(1)).toMatchObject({ employeeId: "emp_1", title: "Old", state: "done" });

    const grp = store.insertGroup(
      { name: "Kịch bản", description: "Nhóm sáng tạo", leaderId: "emp_1", memberIds: ["emp_1"], sharedNotes: "Quy chuẩn 1" },
      100,
    );
    const ses = store.insertGroupSession(
      {
        title: "Học viết hook",
        scope: "group",
        mode: "study",
        crossMode: "leaders",
        groupIds: [grp.id],
        primaryGroupId: grp.id,
        goal: "Học viết hook 3 giây",
        maxRounds: 6,
      },
      101,
    );
    store.appendGroupMessage(
      {
        sessionId: ses.id,
        senderType: "leader",
        senderId: "emp_1",
        senderName: "Linh",
        senderHandle: "linh",
        senderRole: "leader",
        groupId: grp.id,
        groupName: grp.name,
        content: "Bắt đầu học",
      },
      102,
    );
    v10.db.close();

    const again = openDatabase(sqlite, file, backups);
    dbs.push(again.db);
    expect(readSchemaVersion(again.db)).toBe(SCHEMA_VERSION);
    repo = new Repo(again.db);
    store = new EmployeeStore(repo);
    expect(store.getGroup(grp.id)).toMatchObject({
      name: "Kịch bản",
      leaderId: "emp_1",
      memberIds: ["emp_1"],
      sharedNotes: "Quy chuẩn 1",
    });
    expect(store.getGroupSession(ses.id)).toMatchObject({
      title: "Học viết hook",
      mode: "study",
      maxRounds: 6,
      primaryGroupId: grp.id,
    });
    expect(store.listGroupMessages(ses.id)).toHaveLength(1);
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
