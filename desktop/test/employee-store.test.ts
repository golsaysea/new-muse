import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/main/db";
import { BlobError, BlobStore, sha256Hex } from "../src/main/employee/blobs";
import { EmployeeStore } from "../src/main/employee/store";
import { Repo } from "../src/main/repo";
import { SNAPSHOT_REASON, snapshotsToPrune, unreferencedBlobs, type LocalEntry } from "../src/shared/employee";
import { sqlite } from "./helpers";

// Build 4.0 P2 — the employee store (rows) and the blob store (bytes), without Muse.

let dir: string;
let repo: Repo;
let store: EmployeeStore;
let blobs: BlobStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-emp-"));
  const { db } = openDatabase(sqlite, path.join(dir, "data", "muse.sqlite"), path.join(dir, "backups"));
  repo = new Repo(db);
  store = new EmployeeStore(repo);
  blobs = new BlobStore(path.join(dir, "employees"));
});
afterEach(() => {
  repo.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const file = (p: string, text: string, mtime: number | null = null): LocalEntry => {
  const bytes = Buffer.from(text, "utf8");
  return { path: p, sha256: sha256Hex(bytes), size: bytes.length, mtime };
};

describe("blob store", () => {
  it("AC-PRF-01 (local half): the stored bytes are the given bytes — Vietnamese, emoji, CRLF, empty, all 256 byte values", () => {
    const id = store.insertEmployee({ name: "Biên kịch", handle: "bien-kich" }, 1).id;
    const samples = [
      Buffer.from("Tôi là Biên kịch — viết kịch bản ngắn. 🎬✍️\n", "utf8"),
      Buffer.from("dòng 1\r\ndòng 2\r\n\r\n", "utf8"),
      Buffer.alloc(0),
      Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
      Buffer.from([0xef, 0xbb, 0xbf, 0x41, 0x00, 0xff, 0xfe]), // BOM, NUL and bytes that are not valid UTF-8
    ];
    for (const s of samples) {
      const { sha256, size } = blobs.put(id, s);
      expect(sha256).toBe(sha256Hex(s));
      expect(size).toBe(s.length);
      expect(blobs.has(id, sha256)).toBe(true);
      expect(blobs.get(id, sha256).equals(s)).toBe(true);
    }
    expect(blobs.list(id)).toHaveLength(samples.length);
    // The same bytes again are the same blob.
    blobs.put(id, samples[0]);
    expect(blobs.list(id)).toHaveLength(samples.length);
    expect(blobs.usage(id)).toBe(samples.reduce((n, s) => n + s.length, 0));
    expect(fs.existsSync(path.join(dir, "employees", id, "blobs", sha256Hex(samples[3])))).toBe(true);
  });

  it("a damaged or missing blob is an error, never wrong content", () => {
    const id = store.insertEmployee({ name: "A", handle: "a-1" }, 1).id;
    const { sha256 } = blobs.put(id, Buffer.from("đúng"));
    fs.writeFileSync(path.join(dir, "employees", id, "blobs", sha256), "sai");
    expect(() => blobs.get(id, sha256)).toThrow("Dữ liệu tệp ở máy bị hỏng");
    expect(() => blobs.get(id, "0".repeat(64))).toThrow("Thiếu dữ liệu tệp trong bản sao ở máy");
    // Writing the right bytes again repairs it (the size differs, so the blob is rewritten).
    blobs.put(id, Buffer.from("đúng"));
    expect(blobs.get(id, sha256).toString()).toBe("đúng");
  });

  it("ids and hashes that could name another folder are refused", () => {
    for (const bad of ["../x", "em_../../etc", "em_", "em_a/b", "em_a\\b", "abc", "", "em_a.b"]) {
      expect(() => blobs.put(bad, Buffer.from("x")), bad).toThrow(BlobError);
      expect(() => blobs.removeEmployee(bad), bad).toThrow(BlobError);
      expect(blobs.list.bind(blobs, bad), bad).toThrow(BlobError);
    }
    const id = store.insertEmployee({ name: "A", handle: "a-1" }, 1).id;
    for (const bad of ["../../x", "abc", "A".repeat(64), `${"a".repeat(63)}/`]) expect(() => blobs.get(id, bad), bad).toThrow(BlobError);
    expect(fs.existsSync(path.join(dir, "x"))).toBe(false);
  });

  it("AC-PRF-08: blobs nothing points to are removed, the rest stay; AC-EMP-05: an employee's folder goes as a whole", () => {
    const a = store.insertEmployee({ name: "A", handle: "a-1" }, 1).id;
    const b = store.insertEmployee({ name: "B", handle: "b-1" }, 1).id;
    const keep = blobs.put(a, Buffer.from("giữ")).sha256;
    const drop = blobs.put(a, Buffer.from("bỏ")).sha256;
    const other = blobs.put(b, Buffer.from("bỏ")).sha256; // same bytes, another employee: untouched
    fs.writeFileSync(path.join(dir, "employees", a, "blobs", `${keep}.123.456.tmp`), "dở");
    expect(unreferencedBlobs(blobs.list(a), [keep])).toEqual([drop]);
    expect(blobs.collect(a, [keep])).toBe(1);
    expect(blobs.list(a)).toEqual([keep]);
    expect(fs.readdirSync(path.join(dir, "employees", a, "blobs"))).toEqual([keep]);
    expect(blobs.has(b, other)).toBe(true);
    blobs.removeEmployee(a);
    expect(fs.existsSync(path.join(dir, "employees", a))).toBe(false);
    expect(blobs.list(a)).toEqual([]);
    expect(blobs.has(b, other)).toBe(true);
  });
});

describe("employee store", () => {
  it("AC-EMP-01 (store half): a name is unique whatever its case, a handle is unique; AC-EMP-07: a rename frees the old ones", () => {
    const e = store.insertEmployee({ name: "Biên kịch", handle: "bien-kich", description: "Viết kịch bản", avatar: 3 }, 100);
    expect(e).toMatchObject({ name: "Biên kịch", handle: "bien-kich", description: "Viết kịch bản", avatar: 3, accountId: null, swapMode: "merge", autoSwap: false, syncedAt: null, skipped: [], createdAt: 100, updatedAt: 100 });
    expect(e.id).toMatch(/^em_[0-9a-f-]{36}$/);
    expect(() => store.insertEmployee({ name: "biên KỊCH", handle: "bien-kich-2" }, 101)).toThrow(/UNIQUE/);
    expect(() => store.insertEmployee({ name: "  Biên   kịch ", handle: "bien-kich-3" }, 101)).toThrow(/UNIQUE/);
    expect(() => store.insertEmployee({ name: "Khác", handle: "bien-kich" }, 101)).toThrow(/UNIQUE/);
    expect(store.listEmployees()).toHaveLength(1);

    const r = store.updateEmployee(e.id, { name: "Biên tập", handle: "bien-tap", description: "", swapMode: "clean", autoSwap: true }, 200)!;
    expect(r).toMatchObject({ name: "Biên tập", handle: "bien-tap", description: "", swapMode: "clean", autoSwap: true, createdAt: 100, updatedAt: 200 });
    expect(r.rev).toBeGreaterThan(e.rev);
    // The old name and handle point at nobody and can be taken by a new employee.
    const again = store.insertEmployee({ name: "biên kịch", handle: "bien-kich" }, 201);
    expect(store.listEmployees().map((x) => x.handle)).toEqual(["bien-tap", "bien-kich"]);
    expect(again.id).not.toBe(e.id);
    expect(store.updateEmployee("em_khong-co", { name: "X" }, 1)).toBeNull();
  });

  it("sync state and skipped files are stored with the employee; AC-EMP-06: losing the account keeps everything else", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1", accountId: "acc1" }, 1);
    store.replaceFiles(e.id, [file("SOUL.md", "hồn"), file("memory/2026-12-04.md", "nhớ", 5)]);
    store.updateEmployee(e.id, { syncedAt: 50, syncError: "Sao lưu chưa xong", syncErrorAt: 60, skipped: [{ path: "memory/to.bin", size: 5_000_000, reason: "too_large" }] }, 60);
    expect(store.getEmployee(e.id)).toMatchObject({ syncedAt: 50, syncError: "Sao lưu chưa xong", syncErrorAt: 60, skipped: [{ path: "memory/to.bin", size: 5_000_000, reason: "too_large" }] });
    store.updateEmployee(e.id, { syncError: null, syncErrorAt: null }, 70);
    expect(store.getEmployee(e.id)).toMatchObject({ syncedAt: 50, syncError: null, syncErrorAt: null });

    expect(store.detachAccount("khac", 80)).toBeNull();
    const d = store.detachAccount("acc1", 80)!;
    expect(d).toMatchObject({ id: e.id, accountId: null, updatedAt: 80 });
    expect(store.employeeOfAccount("acc1")).toBeNull();
    expect(store.listFiles(e.id).map((f) => f.path)).toEqual(["SOUL.md", "memory/2026-12-04.md"]);
    expect(store.fileTotals(e.id)).toEqual({ count: 2, bytes: Buffer.byteLength("hồn") + Buffer.byteLength("nhớ") });
  });

  it("AC-PRF-07 (store half): the current copy is replaced as a whole or not at all", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const first = [file("SOUL.md", "một"), file("memory/a.md", "hai", 9)];
    store.replaceFiles(e.id, first);
    expect(store.listFiles(e.id)).toEqual(first);
    expect(store.getFile(e.id, "memory/a.md")).toEqual(first[1]);
    const bad = [file("SOUL.md", "mới"), { path: "memory/b.md", sha256: null as unknown as string, size: 1, mtime: null }];
    expect(() => store.replaceFiles(e.id, bad)).toThrow(/NOT NULL/);
    expect(store.listFiles(e.id)).toEqual(first);
    // An outer transaction that fails after a successful replace undoes the replace too.
    expect(() =>
      store.tx(() => {
        store.replaceFiles(e.id, [file("SOUL.md", "mới")]);
        store.updateEmployee(e.id, { syncedAt: 99 }, 99);
        throw new Error("mất kết nối");
      }),
    ).toThrow("mất kết nối");
    expect(store.listFiles(e.id)).toEqual(first);
    expect(store.getEmployee(e.id)!.syncedAt).toBeNull();
    // An inner failure the caller handles leaves the outer transaction's own writes in place.
    store.tx(() => {
      store.putFile(e.id, file("USER.md", "người dùng"));
      expect(() => store.replaceFiles(e.id, bad)).toThrow();
      store.removeFile(e.id, "memory/a.md");
    });
    expect(store.listFiles(e.id).map((f) => f.path)).toEqual(["SOUL.md", "USER.md"]);
    store.putFile(e.id, file("USER.md", "người dùng 2", 4));
    expect(store.getFile(e.id, "USER.md")).toEqual(file("USER.md", "người dùng 2", 4));
  });

  it("AC-PRF-04/08 (store half): snapshots keep their own file lists, newest first; pinned ones survive pruning; hashes they use stay referenced", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const f1 = file("SOUL.md", "v1");
    const f2 = file("memory/a.md", "nhớ");
    const s1 = store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.adopted, accountId: "acc1", accountAlias: "Mây", files: [f2, f1] }, 1000);
    expect(s1).toMatchObject({ kind: "profile", reason: "Nhận từ tài khoản", accountAlias: "Mây", fileCount: 2, totalBytes: f1.size + f2.size, swapId: null, dirs: [], skipped: [] });
    expect(s1.files).toEqual([{ path: "SOUL.md", sha256: f1.sha256, size: f1.size }, { path: "memory/a.md", sha256: f2.sha256, size: f2.size }]);
    // The file is deleted on Muse: gone from the current copy, still in the earlier snapshot.
    const f1b = file("SOUL.md", "v2");
    store.replaceFiles(e.id, [f1b]);
    const s2 = store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.sync, files: [f1b] }, 2000);
    const dest = store.insertSnapshot({ employeeId: e.id, kind: "account_backup", reason: SNAPSHOT_REASON.destBackup, accountId: "acc2", accountAlias: "Gió", files: [file("memory/cu.md", "cũ")], dirs: ["memory", "workspace/custom-skills/x"], skipped: [{ path: "memory/to.bin", size: 9_000_000, reason: "too_large" }] }, 3000);
    expect(store.getSnapshot(s1.id)!.files.map((f) => f.path)).toEqual(["SOUL.md", "memory/a.md"]);
    expect(store.listSnapshots(e.id).map((s) => s.id)).toEqual([dest.id, s2.id, s1.id]);
    expect(store.listSnapshots(e.id, "profile").map((s) => s.id)).toEqual([s2.id, s1.id]);
    expect(store.listSnapshots(e.id)[0]).not.toHaveProperty("files");
    expect(store.latestSnapshot(e.id)!.id).toBe(s2.id);
    expect(store.latestSnapshot(e.id, "account_backup")).toMatchObject({ id: dest.id, dirs: ["memory", "workspace/custom-skills/x"], skipped: [{ path: "memory/to.bin" }] });
    expect(store.getSnapshot("sn_khong-co")).toBeNull();

    expect([...store.referencedHashes(e.id)].sort()).toEqual([f1.sha256, f1b.sha256, f2.sha256, file("memory/cu.md", "cũ").sha256].sort());
    store.pinSnapshot(dest.id, "sw_1");
    expect(store.snapshotMetas(e.id).filter((m) => m.pinned).map((m) => m.id)).toEqual([dest.id]);
    // 40 more ordinary snapshots on one old day: the rule drops the oldest ordinary ones, never the pinned one.
    const day = 24 * 60 * 60 * 1000;
    for (let i = 0; i < 40; i++) store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.sync, files: [f1b] }, 4000 + i);
    const now = 100 * day;
    const prune = snapshotsToPrune(store.snapshotMetas(e.id), now, (t) => String(Math.floor(t / day)));
    expect(prune).toHaveLength(12); // 43 in all: the 30 newest stay, and the pinned one stays although it is older
    expect(prune).not.toContain(dest.id);
    expect(prune).toContain(s1.id);
    store.deleteSnapshots(prune);
    expect(store.listSnapshots(e.id)).toHaveLength(31);
    expect(store.listSnapshots(e.id, "profile")).toHaveLength(30);
    expect(store.getSnapshot(dest.id)).not.toBeNull();
    expect(store.getSnapshot(s1.id)).toBeNull();
    // Nothing points at v1 or the old memory file any more.
    expect([...store.referencedHashes(e.id)].sort()).toEqual([f1b.sha256, file("memory/cu.md", "cũ").sha256].sort());
  });

  it("AC-SWP-11 (store half): a change of account is recorded step by step and listed newest first", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1", accountId: "acc1" }, 1);
    const s = store.insertSwap({ employeeId: e.id, fromAccountId: "acc1", fromAlias: "Mây", toAccountId: "acc2", toAlias: "Gió", mode: "clean", reason: "needs_login" }, 500);
    expect(s).toMatchObject({ state: "running", step: 1, mode: "clean", reason: "needs_login", fromAlias: "Mây", toAlias: "Gió", written: 0, deleted: 0, matched: 0, kept: 0, error: null, startedAt: 500, endedAt: null, undoneAt: null });
    expect(s.id).toMatch(/^sw_/);
    expect(store.runningSwaps().map((x) => x.id)).toEqual([s.id]);
    const done = store.updateSwap(s.id, { state: "done", step: 7, sourceSnapshotId: "sn_a", sourceAgeMs: null, destSnapshotId: "sn_b", written: 12, deleted: 3, matched: 2, kept: 1, endedAt: 900 })!;
    expect(done).toMatchObject({ state: "done", step: 7, sourceSnapshotId: "sn_a", destSnapshotId: "sn_b", written: 12, deleted: 3, matched: 2, kept: 1, endedAt: 900 });
    expect(done.rev).toBeGreaterThan(s.rev);
    const failed = store.insertSwap({ employeeId: e.id, fromAccountId: null, fromAlias: null, toAccountId: "acc3", toAlias: "Nắng", mode: "merge", reason: "manual" }, 1000);
    store.updateSwap(failed.id, { state: "failed", step: 5, error: "Đọc lại không khớp", errorPath: "memory/a.md", sourceAgeMs: 3_600_000, endedAt: 1100 });
    expect(store.getSwap(failed.id)).toMatchObject({ state: "failed", step: 5, error: "Đọc lại không khớp", errorPath: "memory/a.md", sourceAgeMs: 3_600_000, fromAccountId: null });
    store.updateSwap(failed.id, { state: "undone", undoneAt: 1200 });
    expect(store.listSwaps(e.id).map((x) => [x.toAlias, x.state])).toEqual([["Nắng", "undone"], ["Gió", "done"]]);
    expect(store.runningSwaps()).toEqual([]);
    expect(store.getSwap("sw_khong-co")).toBeNull();
  });

  it("AC-EMP-05 (store half): deleting an employee removes its files, snapshots and swap history — its tasks stay with the name they carried", () => {
    const e = store.insertEmployee({ name: "Biên kịch", handle: "bien-kich", accountId: "acc1" }, 1);
    const other = store.insertEmployee({ name: "Thiết kế", handle: "thiet-ke" }, 1);
    store.replaceFiles(e.id, [file("SOUL.md", "a")]);
    store.replaceFiles(other.id, [file("SOUL.md", "b")]);
    store.insertSnapshot({ employeeId: e.id, reason: SNAPSHOT_REASON.sync, files: [file("SOUL.md", "a")] }, 2);
    const keepSnap = store.insertSnapshot({ employeeId: other.id, reason: SNAPSHOT_REASON.sync, files: [file("SOUL.md", "b")] }, 2);
    store.insertSwap({ employeeId: e.id, fromAccountId: null, fromAlias: null, toAccountId: "acc1", toAlias: "Mây", mode: "merge", reason: "attach" }, 3);
    const t = store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "Viết mở bài", prompt: "Viết mở bài" }, 4);
    store.insertTurn(t.seq, t.prompt, 4);
    store.addEvent(t.seq, "assigned", {}, 4);

    store.deleteEmployee(e.id);
    expect(store.getEmployee(e.id)).toBeNull();
    expect(store.listFiles(e.id)).toEqual([]);
    expect(store.listSnapshots(e.id)).toEqual([]);
    expect(store.listSwaps(e.id)).toEqual([]);
    expect(store.employeeOfAccount("acc1")).toBeNull(); // the account is loose again
    expect(store.getTask(t.seq)).toMatchObject({ code: "V-0001", employeeId: e.id, employeeName: "Biên kịch", employeeHandle: "bien-kich", title: "Viết mở bài" });
    expect(store.listTurns(t.seq)).toHaveLength(1);
    expect(store.listEvents(t.seq)).toHaveLength(1);
    // The other employee is untouched.
    expect(store.listFiles(other.id)).toHaveLength(1);
    expect(store.getSnapshot(keepSnap.id)).not.toBeNull();
  });
});

describe("task store", () => {
  const mk = (emp: { id: string; name: string; handle: string }, prompt: string, extra: Partial<Parameters<EmployeeStore["insertTask"]>[0]> = {}, now = 10) =>
    store.insertTask({ employeeId: emp.id, employeeName: emp.name, employeeHandle: emp.handle, title: prompt.slice(0, 20), prompt, ...extra }, now);

  it("AC-TSK-01: codes V-0001, V-0002… grow and are never handed out twice, even after a task is deleted or the app restarts", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const t1 = mk(e, "một");
    const t2 = mk(e, "hai");
    expect([t1.code, t2.code]).toEqual(["V-0001", "V-0002"]);
    expect(t1).toMatchObject({ seq: 1, state: "queued", ownerId: null, ownerLabel: null, turnCount: 0, accountId: null, conversationId: null, jobId: null, error: null, note: null, createdAt: 10, startedAt: null, endedAt: null });
    store.deleteTask(t2.seq);
    expect(store.getTask(2)).toBeNull();
    expect(mk(e, "ba").code).toBe("V-0003");
    store.deleteTask(3);
    store.deleteTask(1);
    expect(store.listTasks()).toEqual([]);
    // A new connection to the same store continues the counter.
    const again = new EmployeeStore(new Repo(repo.db));
    expect(again.insertTask({ employeeId: e.id, employeeName: "A", employeeHandle: "a-1", title: "bốn", prompt: "bốn" }, 11).code).toBe("V-0004");
  });

  it("AC-TSK-07 (store half): one idempotency key, one task; AC-TSK-11 (store half): tasks can be listed per owner", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const f = store.insertEmployee({ name: "B", handle: "b-1" }, 1);
    const a = mk(e, "của khoá 1", { ownerId: "k1", ownerLabel: "Claude", clientRequestId: "api:k1:abc", fingerprint: "fp1" });
    expect(store.taskByClientRequest("api:k1:abc")).toEqual({ task: a, fingerprint: "fp1" });
    expect(store.taskByClientRequest("api:k2:abc")).toBeNull();
    expect(() => mk(e, "lần hai", { ownerId: "k1", clientRequestId: "api:k1:abc", fingerprint: "fp1" })).toThrow(/UNIQUE/);
    const next = mk(e, "sau lỗi");
    expect(next.code).toBe("V-0002"); // the refused request took no code: the next task follows on without a gap
    const b = mk(f, "của khoá 2", { ownerId: "k2", ownerLabel: "Cursor" });
    const c = mk(f, "trong app");
    expect(store.listTasks().map((t) => t.code)).toEqual([c.code, b.code, next.code, a.code]);
    expect([a.code, next.code, b.code, c.code]).toEqual(["V-0001", "V-0002", "V-0003", "V-0004"]);
    expect(store.listTasks({ ownerId: "k1" }).map((t) => t.code)).toEqual([a.code]);
    expect(store.listTasks({ ownerId: "k2" }).map((t) => t.code)).toEqual([b.code]);
    expect(store.listTasks({ ownerId: null }).map((t) => t.code)).toEqual([c.code, next.code]);
    expect(store.listTasks({ employeeId: f.id }).map((t) => t.code)).toEqual([c.code, b.code]);
    expect(store.listTasks({ employeeId: f.id, ownerId: "k1" })).toEqual([]);
    expect(store.listTasks({ limit: 2 }).map((t) => t.code)).toEqual([c.code, b.code]);
    expect(store.listTasks({ beforeSeq: b.seq, limit: 1 }).map((t) => t.code)).toEqual([next.code]);
  });

  it("AC-TSK-02/10 (store half): unfinished tasks come back in the order they were given, per employee, after any change", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const f = store.insertEmployee({ name: "B", handle: "b-1" }, 1);
    const [t1, t2, t3, t4] = [mk(e, "1"), mk(f, "2"), mk(e, "3"), mk(e, "4")];
    store.updateTask(t1.seq, { state: "running", accountId: "acc1", jobId: "job1", startedAt: 20 }, 20);
    store.updateTask(t3.seq, { state: "waiting_account", note: "Tài khoản cần đăng nhập lại" }, 21);
    expect(store.openTasks(e.id).map((t) => [t.code, t.state])).toEqual([["V-0001", "running"], ["V-0003", "waiting_account"], ["V-0004", "queued"]]);
    expect(store.openTasks().map((t) => t.code)).toEqual(["V-0001", "V-0002", "V-0003", "V-0004"]);
    expect([...store.openTaskCounts()].sort()).toEqual([[e.id, 3], [f.id, 1]].sort());
    const done = store.updateTask(t1.seq, { state: "done", endedAt: 30, conversationId: "mc_1" }, 30)!;
    expect(done).toMatchObject({ state: "done", accountId: "acc1", jobId: "job1", conversationId: "mc_1", startedAt: 20, endedAt: 30, updatedAt: 30 });
    store.updateTask(t4.seq, { state: "cancelled", endedAt: 31 }, 31);
    store.updateTask(t3.seq, { state: "queued", note: null }, 32);
    expect(store.openTasks(e.id).map((t) => [t.code, t.state, t.note])).toEqual([["V-0003", "queued", null]]);
    expect(store.listTasks({ states: ["done", "cancelled"] }).map((t) => t.code)).toEqual(["V-0004", "V-0001"]);
    expect(store.openTaskCounts().get(e.id)).toBe(1);
    expect(t2.code).toBe("V-0002");
  });

  it("AC-TSK-03/04/08 (store half): turns are numbered, found by their chat job, and the log keeps the order things happened in", () => {
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    const t = mk(e, "Viết mở bài", { ownerId: "k1", ownerLabel: "Claude" });
    const turn1 = store.insertTurn(t.seq, "Viết mở bài", 10);
    expect(turn1).toEqual({ no: 1, origin: "user", message: "Viết mở bài", state: "queued", jobId: null, accountId: null, carried: false, error: null, createdAt: 10, startedAt: null, endedAt: null });
    expect(store.getTask(t.seq)!.turnCount).toBe(1);
    store.updateTurn(t.seq, 1, { state: "running", jobId: "job-1", accountId: "acc1", startedAt: 11 });
    expect(store.turnOfJob("job-1")).toEqual({ taskSeq: t.seq, turn: { ...turn1, state: "running", jobId: "job-1", accountId: "acc1", startedAt: 11 } });
    expect(store.turnOfJob("job-khac")).toBeNull();
    store.updateTurn(t.seq, 1, { state: "done", endedAt: 20 });
    const turn2 = store.insertTurn(t.seq, "Ngắn hơn nữa", 30);
    store.updateTurn(t.seq, 2, { carried: true, state: "failed", error: "Đã gửi nhưng chưa lấy được kết quả", jobId: "job-2", endedAt: 40 });
    expect(turn2.no).toBe(2);
    expect(store.getTask(t.seq)!.turnCount).toBe(2);
    expect(store.listTurns(t.seq).map((x) => [x.no, x.state, x.carried, x.jobId])).toEqual([[1, "done", false, "job-1"], [2, "failed", true, "job-2"]]);
    expect(store.lastTurn(t.seq)).toMatchObject({ no: 2, error: "Đã gửi nhưng chưa lấy được kết quả" });
    expect(store.updateTurn(t.seq, 2, {})).toMatchObject({ no: 2 });
    expect(store.getTurn(t.seq, 3)).toBeNull();

    const ev = [
      store.addEvent(t.seq, "assigned", { by: "Claude" }, 10),
      store.addEvent(t.seq, "started", { account: "Mây" }, 11),
      store.addEvent(t.seq, "sent", {}, 12),
      store.addEvent(t.seq, "answered", { files: 2, reason: null, by: undefined }, 20),
      store.addEvent(t.seq, "account_changed", { from: "Mây", to: "Gió" }, 25),
      store.addEvent(t.seq, "new_conversation", {}, 30),
    ];
    expect(ev.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(store.listEvents(t.seq).map((x) => [x.kind, x.at, x.data])).toEqual([
      ["assigned", 10, { by: "Claude" }],
      ["started", 11, { account: "Mây" }],
      ["sent", 12, {}],
      ["answered", 20, { files: 2 }],
      ["account_changed", 25, { from: "Mây", to: "Gió" }],
      ["new_conversation", 30, {}],
    ]);
    expect(store.listEvents(999)).toEqual([]);
  });

  it("every employee, swap and task change takes a new store-wide revision", () => {
    const seen: number[] = [];
    const e = store.insertEmployee({ name: "A", handle: "a-1" }, 1);
    seen.push(e.rev);
    seen.push(store.updateEmployee(e.id, { description: "x" }, 2)!.rev);
    const s = store.insertSwap({ employeeId: e.id, fromAccountId: null, fromAlias: null, toAccountId: "a", toAlias: "A", mode: "merge", reason: "attach" }, 3);
    seen.push(s.rev);
    seen.push(store.updateSwap(s.id, { step: 2 })!.rev);
    const t = store.insertTask({ employeeId: e.id, employeeName: "A", employeeHandle: "a-1", title: "t", prompt: "t" }, 4);
    seen.push(t.rev);
    store.insertTurn(t.seq, "t", 4);
    seen.push(store.getTask(t.seq)!.rev);
    seen.push(store.updateTask(t.seq, { state: "running" }, 5)!.rev);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(seen.length);
    expect(repo.currentRev()).toBe(seen[seen.length - 1]);
  });
});
