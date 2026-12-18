import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { sha256Hex } from "../src/main/employee/blobs";
import { makeZip, readZip } from "../src/main/zip";
import { ARCHIVE_MANIFEST, HOME_FILES, isRestorable, SNAPSHOT_REASON, type ArchiveManifest } from "../src/shared/employee";
import { KEEP_NAME } from "../src/shared/gateway/profileFs";
import { acc, ALL_BYTES, changes, fails, fsOf, h, localHashes, MIN, reasons, seedProfile, T0, useEmployeeHarness, utf8 } from "./employeeHarness";

// Build 4.0 P4 — the employee service against the fake Muse file service: creating and deleting employees, backing
// them up, editing and restoring files and the ZIP package. The change of account is in employee-swap.test.ts.

useEmployeeHarness();

describe("AC-EMP-01 creating an employee", () => {
  it("gives “Biên kịch” an id and the handle bien-kich, refuses the same name in another case, numbers a taken handle", () => {
    const e = h.svc.create({ name: "Biên kịch" });
    expect(e.id).toMatch(/^em_/);
    expect(e.handle).toBe("bien-kich");
    expect(e).toMatchObject({ status: "needs_account", accountId: null, swapMode: "merge", autoSwap: false, fileCount: 0 });
    return fails(() => h.svc.create({ name: "biên KỊCH" })).then((err) => {
      expect(err.message).toBe("Tên đã có");
      expect(h.svc.create({ name: "Biển Kịch" }).handle).toBe("bien-kich-2");
      expect(h.svc.create({ name: "Bien-Kich" }).handle).toBe("bien-kich-3");
      expect(h.svc.list().map((x) => x.name)).toEqual(["Biên kịch", "Biển Kịch", "Bien-Kich"]);
      expect(h.svc.resolve("bien-kich-2")?.name).toBe("Biển Kịch");
      expect(h.svc.resolve("BIÊN KỊCH")?.id).toBe(e.id);
    });
  });

  it("refuses an empty name, a bad handle, a long description and a bad setting", async () => {
    expect((await fails(() => h.svc.create({ name: "  " }))).message).toBe("Nhập tên nhân viên");
    expect((await fails(() => h.svc.create({ name: "A", handle: "Có Dấu" }))).message).toBe("Tên gọi chỉ gồm chữ thường không dấu, số và gạch nối");
    expect((await fails(() => h.svc.create({ name: "A", description: "x".repeat(281) }))).code).toBe("invalid");
    expect((await fails(() => h.svc.create({ name: "A", swapMode: "wipe" }))).code).toBe("invalid");
    expect(h.svc.list()).toEqual([]);
  });
});

describe("AC-EMP-02 an employee made from a loose, ready account", () => {
  it("only reads the account, stores its profile, attaches it and takes the first snapshot “Nhận từ tài khoản”", async () => {
    const files = seedProfile("acc-a");
    fsOf("acc-a").seed("workspace/user/riêng.txt", "không thuộc hồ sơ").seed("config/skills.yaml", "skills: []\n");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    expect(e).toMatchObject({ accountId: "acc-a", accountAlias: "Thử A", status: "idle", fileCount: files.size + 1 });
    expect(e.syncedAt).toBe(T0);
    for (const [p, b] of files) expect(localHashes(e.id).get(p), p).toBe(sha256Hex(b));
    expect(localHashes(e.id).has("workspace/user/riêng.txt")).toBe(false);
    expect(h.store.listSnapshots(e.id).map((s) => [s.reason, s.accountAlias, s.fileCount])).toEqual([[SNAPSHOT_REASON.adopted, "Thử A", files.size + 1]]);
    // Nothing was written to Muse: only listings and exact-byte reads.
    expect(fsOf("acc-a").calls.every((c) => c.route === "list" || c.route === "raw")).toBe(true);
    expect(h.svc.skills(e.id).map((s) => [s.dir, s.name, s.description])).toEqual([
      ["tom-tat", "tom-tat", ""],
      ["viet-kich-ban", "Viết kịch bản", "Dàn ý ba hồi"],
    ]);
  });

  it("is refused for an account that is not ready, and leaves nothing behind when the reading fails", async () => {
    acc("acc-b").state = "needs_login";
    expect((await fails(h.svc.createFromAccount({ name: "X", accountId: "acc-b" }))).message).toBe("Tài khoản đích chưa sẵn sàng");
    expect((await fails(h.svc.createFromAccount({ name: "X", accountId: "acc-zzz" }))).code).toBe("not_found");
    seedProfile("acc-a");
    fsOf("acc-a").faults.push({ route: "raw", path: "memory/2026-12-03.md", status: 500, times: 9 });
    const err = await fails(h.svc.createFromAccount({ name: "X", accountId: "acc-a" }));
    expect(err.code).toBe("account");
    expect(h.svc.list()).toEqual([]);
    expect(fs.existsSync(path.join(h.dir, "employees")) ? fs.readdirSync(path.join(h.dir, "employees")) : []).toEqual([]);
    expect(changes("acc-a")).toEqual([]);
  });
});

describe("AC-EMP-03 one account, one employee", () => {
  it("refuses an account another employee holds and names that employee", async () => {
    seedProfile("acc-a");
    await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const other = h.svc.create({ name: "Dựng phim" });
    const want = "Tài khoản này đang thuộc nhân viên “Biên kịch”";
    expect(await fails(h.svc.swap(other.id, "acc-a"))).toMatchObject({ message: want, code: "conflict" });
    expect(await fails(h.svc.createFromAccount({ name: "Thứ ba", accountId: "acc-a" }))).toMatchObject({ message: want });
    expect(await fails(h.svc.previewSwap(other.id, "acc-a"))).toMatchObject({ message: want });
    expect(h.svc.list().map((e) => e.name)).toEqual(["Biên kịch", "Dựng phim"]);
    // The h.store itself refuses too, whoever asks (unique index).
    expect(() => h.store.updateEmployee(other.id, { accountId: "acc-a" }, h.now)).toThrow();
  });
});

describe("AC-EMP-04 detaching the account", () => {
  it("backs up one last time, leaves Muse untouched, keeps the copy, and the employee needs an account", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    fsOf("acc-a").seed("memory/moi.md", "viết sau lần sao lưu trước");
    fsOf("acc-a").calls.length = 0;
    h.now += 5 * MIN;
    const after = await h.svc.detach(e.id);
    expect(after).toMatchObject({ accountId: null, accountAlias: null, status: "needs_account", syncError: null });
    expect(localHashes(e.id).get("memory/moi.md")).toBe(sha256Hex(utf8("viết sau lần sao lưu trước")));
    expect(reasons(e.id)[0]).toBe(SNAPSHOT_REASON.detached);
    expect(changes("acc-a")).toEqual([]);
    expect(fsOf("acc-a").text("memory/moi.md")).toBe("viết sau lần sao lưu trước");
    expect(h.store.attachedAccountIds().has("acc-a")).toBe(false);
    expect((await fails(h.svc.detach(e.id))).code).toBe("no_account");
  });

  it("still detaches when the account cannot be read any more: the copy already here stays", async () => {
    const files = seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    fsOf("acc-a").faults.push({ route: "list", status: 401, times: 99 });
    const after = await h.svc.detach(e.id);
    expect(after).toMatchObject({ accountId: null, status: "needs_account", fileCount: files.size });
    expect(changes("acc-a")).toEqual([]);
  });
});

describe("AC-EMP-05 deleting an employee", () => {
  it("needs the exact name, is refused while a task runs, removes the copy here and nothing on Muse; finished tasks keep the name", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const done = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "Viết ba mở đầu", prompt: "Viết ba mở đầu" }, h.now);
    h.store.updateTask(done.seq, { state: "done", endedAt: h.now }, h.now);
    const running = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "Đang làm", prompt: "x" }, h.now);
    h.store.updateTask(running.seq, { state: "running", startedAt: h.now }, h.now);
    const queued = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "Đang chờ", prompt: "y" }, h.now);

    expect(await fails(() => h.svc.remove(e.id, "biên kịch"))).toMatchObject({ code: "confirm" });
    expect(await fails(() => h.svc.remove(e.id, "Biên kịch"))).toMatchObject({ code: "busy", message: "Nhân viên đang làm việc — chờ các việc đang chạy xong hoặc huỷ chúng trước" });
    expect(h.svc.get(e.id).status).toBe("working");

    h.store.updateTask(running.seq, { state: "done", endedAt: h.now }, h.now);
    fsOf("acc-a").calls.length = 0;
    h.svc.remove(e.id, "Biên kịch");
    expect(h.store.getEmployee(e.id)).toBeNull();
    expect(h.store.listSnapshots(e.id)).toEqual([]);
    expect(h.store.listFiles(e.id)).toEqual([]);
    expect(fs.existsSync(h.blobs.employeeDir(e.id))).toBe(false);
    expect(fsOf("acc-a").calls).toEqual([]); // nothing on Muse
    expect(fsOf("acc-a").get("SOUL.md")).toBeDefined();
    expect(h.store.attachedAccountIds().size).toBe(0);
    expect(h.store.getTask(done.seq)).toMatchObject({ state: "done", employeeName: "Biên kịch", employeeHandle: "bien-kich" });
    expect(h.store.getTask(queued.seq)).toMatchObject({ state: "cancelled", employeeName: "Biên kịch" });
    expect(h.events.filter((ev) => ev.type === "employee.deleted")).toEqual([{ type: "employee.deleted", payload: { id: e.id } }]);
    // The task that was cancelled with the employee is reported as a task too (the window, and whoever waits for it).
    expect(h.events.at(-1)).toMatchObject({ type: "task", payload: { seq: queued.seq, state: "cancelled", error: "Nhân viên đã bị xoá" } });
    expect((await fails(() => h.svc.get(e.id))).code).toBe("not_found");
  });
});

describe("AC-EMP-06 the account of an employee is removed from the app", () => {
  it("names the employee for the question, and afterwards the employee keeps its copy and needs an account", async () => {
    const files = seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    expect(h.svc.ownerOf("acc-a")?.name).toBe("Biên kịch");
    expect(h.svc.ownerOf("acc-b")).toBeNull();
    h.accounts = h.accounts.filter((a) => a.id !== "acc-a");
    h.svc.accountRemoved("acc-a");
    const after = h.svc.get(e.id);
    expect(after).toMatchObject({ accountId: null, status: "needs_account", fileCount: files.size });
    for (const [p, b] of files) expect(h.svc.readFile(e.id, p).bytes.equals(Buffer.from(b)), p).toBe(true);
    expect(h.store.listSnapshots(e.id)).toHaveLength(1);
  });
});

describe("AC-EMP-07 renaming", () => {
  it("saves name, description and handle; the old handle points at nobody; a waiting task is still waiting", () => {
    const e = h.svc.create({ name: "Biên kịch", description: "Viết kịch bản" });
    const t = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "Chờ", prompt: "x" }, h.now);
    h.now += MIN;
    const u = h.svc.update(e.id, { name: "Biên kịch chính", handle: "bk", description: "Viết kịch bản video ngắn", autoSwap: true, swapMode: "clean" });
    expect(u).toMatchObject({ name: "Biên kịch chính", handle: "bk", description: "Viết kịch bản video ngắn", autoSwap: true, swapMode: "clean", updatedAt: h.now });
    expect(h.svc.resolve("bien-kich")).toBeNull();
    expect(h.svc.resolve("bk")?.id).toBe(e.id);
    expect(h.store.getTask(t.seq)).toMatchObject({ state: "queued", employeeId: e.id });
    expect(u.openTasks).toBe(1);
    // Its own name in another case is not "taken"; someone else's is.
    expect(h.svc.update(e.id, { name: "BIÊN KỊCH CHÍNH" }).name).toBe("BIÊN KỊCH CHÍNH");
    h.svc.create({ name: "Dựng phim" });
    return fails(() => h.svc.update(e.id, { name: "dựng PHIM" })).then((err) => expect(err.message).toBe("Tên đã có"));
  });
});

describe("AC-PRF-01 / 03 / 04 backing up", () => {
  it("AC-PRF-01: the copy has exactly the account's profile paths and every hash equals the original bytes", async () => {
    const files = seedProfile("acc-a");
    fsOf("acc-a").seed("README.md", "ngoài hồ sơ").seed("workspace/user/a.txt", "ngoài hồ sơ").seed("config/workspace-state.json", "{}");
    const e = h.svc.create({ name: "Biên kịch" });
    const sw = await h.svc.swap(e.id, "acc-a"); // attaching an empty employee adopts what the account holds
    expect(sw.state).toBe("done");
    const local = localHashes(e.id);
    expect([...local.keys()].sort()).toEqual([...files.keys()].sort());
    for (const [p, b] of files) expect(local.get(p), p).toBe(sha256Hex(b));
    expect(h.svc.readFile(e.id, "memory/bank/tất cả byte.bin").bytes.equals(Buffer.from(ALL_BYTES))).toBe(true);
    expect(h.svc.readFile(e.id, "MEMORY.md").size).toBe(0);
  });

  it("AC-PRF-03: after one memory file changed only that file is read again (home files + 1) and one snapshot is added; no change, no snapshot", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const f = fsOf("acc-a");
    h.now += MIN;
    f.calls.length = 0;
    expect(await h.svc.sync(e.id)).toMatchObject({ changed: false, read: HOME_FILES.length, snapshotId: null });
    expect(h.store.listSnapshots(e.id)).toHaveLength(1);

    h.now += MIN;
    f.seed("memory/2026-12-04.md", "ghi nhớ A 4 — viết thêm");
    f.calls.length = 0;
    const r = await h.svc.sync(e.id);
    expect(r).toMatchObject({ changed: true, read: HOME_FILES.length + 1 });
    expect(f.called("raw")).toHaveLength(HOME_FILES.length + 1);
    expect(f.called("raw")).toContain("memory/2026-12-04.md");
    expect(reasons(e.id)).toEqual([SNAPSHOT_REASON.sync, SNAPSHOT_REASON.adopted]);
    expect(localHashes(e.id).get("memory/2026-12-04.md")).toBe(sha256Hex(utf8("ghi nhớ A 4 — viết thêm")));
    expect(h.svc.get(e.id).syncedAt).toBe(h.now);
  });

  it("AC-PRF-04: a file deleted on Muse leaves the current copy and stays in earlier snapshots", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const first = h.store.listSnapshots(e.id)[0].id;
    fsOf("acc-a").drop("memory/2026-12-02.md");
    h.now += MIN;
    expect((await h.svc.sync(e.id)).changed).toBe(true);
    expect(localHashes(e.id).has("memory/2026-12-02.md")).toBe(false);
    expect(h.svc.snapshot(e.id, first).files.some((x) => x.path === "memory/2026-12-02.md")).toBe(true);
    expect(h.svc.snapshot(e.id, h.store.listSnapshots(e.id)[0].id).files.some((x) => x.path === "memory/2026-12-02.md")).toBe(false);
    // The old bytes are still on this machine: the earlier snapshot can be exported or restored.
    const old = h.svc.snapshot(e.id, first).files.find((x) => x.path === "memory/2026-12-02.md")!;
    expect(h.blobs.has(e.id, old.sha256)).toBe(true);
  });

  it("a file above 4 MiB is listed as skipped, not copied", async () => {
    seedProfile("acc-a");
    fsOf("acc-a").seed("memory/quá-lớn.bin", new Uint8Array(4 * 1024 * 1024 + 1));
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    expect(e.skipped).toEqual([{ path: "memory/quá-lớn.bin", size: 4 * 1024 * 1024 + 1, reason: "too_large" }]);
    expect(localHashes(e.id).has("memory/quá-lớn.bin")).toBe(false);
  });
});

describe("AC-PRF-07 a backup that breaks halfway", () => {
  it("leaves the current copy and the newest snapshot as they were, records why, and the next one starts over", async () => {
    const f = fsOf("acc-a");
    for (const h of HOME_FILES) f.seed(h, `# ${h}`);
    f.seed("memory/a.md", "a1").seed("memory/b.md", "b1");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const before = [...localHashes(e.id)];
    const snaps = h.store.listSnapshots(e.id).map((s) => s.id);

    // Every file changes on Muse; the connection is lost at the third of the ten reads.
    for (const h of HOME_FILES) f.seed(h, `# ${h} mới`);
    f.seed("memory/a.md", "a2 dài hơn").seed("memory/b.md", "b2 dài hơn");
    f.faults.push({ route: "raw", status: null, skip: 2, times: 99 });
    h.now += MIN;
    const err = await fails(h.svc.sync(e.id));
    expect(err.code).toBe("account");
    expect([...localHashes(e.id)]).toEqual(before);
    expect(h.store.listSnapshots(e.id).map((s) => s.id)).toEqual(snaps);
    expect(h.svc.get(e.id)).toMatchObject({ syncError: err.message, syncErrorAt: h.now, syncedAt: T0, status: "idle" });

    f.faults.length = 0;
    f.calls.length = 0;
    h.now += MIN;
    expect(await h.svc.sync(e.id)).toMatchObject({ changed: true, read: 10 });
    expect(f.called("raw")).toHaveLength(10); // from the start
    expect(h.svc.get(e.id)).toMatchObject({ syncError: null, syncErrorAt: null, syncedAt: h.now });
    expect(localHashes(e.id).get("memory/a.md")).toBe(sha256Hex(utf8("a2 dài hơn")));
  });

  it("a profile above the limits stops before a single read and the old copy stays", async () => {
    const f = fsOf("acc-a");
    f.seed("SOUL.md", "x");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    for (let i = 0; i < 2001; i++) f.seed(`memory/n${i}.md`, "");
    f.calls.length = 0;
    const err = await fails(h.svc.sync(e.id));
    expect(err.message).toMatch(/tối đa 2\.000|tối đa 2,000|tối đa 2000/);
    expect(f.called("raw")).toEqual([]);
    expect(h.store.listFiles(e.id)).toHaveLength(1);
  });
});

describe("AC-PRF-06 when a backup runs", () => {
  const employee = async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    fsOf("acc-a").calls.length = 0;
    return e;
  };

  it("(a) within 60 seconds after a turn of the employee ends", async () => {
    const e = await employee();
    fsOf("acc-a").seed("memory/sau-việc.md", "Muse vừa ghi");
    h.svc.turnEnded(e.id);
    h.svc.tick();
    await h.svc.idle();
    expect(fsOf("acc-a").calls).toEqual([]); // not yet
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    expect(localHashes(e.id).has("memory/sau-việc.md")).toBe(true);
    expect(h.svc.get(e.id).syncedAt).toBe(h.now);
    expect(h.now - T0).toBeLessThanOrEqual(60_000);
  });

  it("(e) every 10 minutes only while the account's channel is already open — a closed channel is never opened for it", async () => {
    const e = await employee();
    const ch = h.channels.get("acc-a") as FakeHttpChannel;
    const connects = ch.cfg.connects;
    h.now += 9 * MIN;
    h.svc.tick();
    await h.svc.idle();
    expect(fsOf("acc-a").calls).toEqual([]); // too early

    h.now += MIN;
    await ch.close();
    h.svc.tick();
    await h.svc.idle();
    expect(fsOf("acc-a").calls).toEqual([]);
    expect(ch.cfg.connects).toBe(connects);
    expect(h.svc.get(e.id)).toMatchObject({ syncError: null, syncedAt: T0 });

    await ch.connect();
    fsOf("acc-a").seed("memory/dinh-ky.md", "x");
    h.now += 10 * MIN;
    h.svc.tick();
    await h.svc.idle();
    expect(localHashes(e.id).has("memory/dinh-ky.md")).toBe(true);
    expect(h.svc.get(e.id).syncedAt).toBe(h.now);
    // Not again before another ten minutes.
    fsOf("acc-a").calls.length = 0;
    h.now += 9 * MIN;
    h.svc.tick();
    await h.svc.idle();
    expect(fsOf("acc-a").calls).toEqual([]);
  });

  it("(e) a channel Muse closed without the app noticing is not reopened either", async () => {
    const e = await employee();
    const ch = h.channels.get("acc-a") as FakeHttpChannel;
    const connects = ch.cfg.connects;
    ch.cfg.serverDrop = true;
    h.now += 10 * MIN;
    h.svc.tick();
    await h.svc.idle();
    expect(ch.cfg.connects).toBe(connects);
    expect(fsOf("acc-a").calls).toEqual([]);
    expect(h.svc.get(e.id).syncError).toBeNull();
  });

  it("(b) on request, (c) when an account is attached, (d) before a change of account and before a ZIP export", async () => {
    const e = await employee();
    fsOf("acc-a").seed("memory/b.md", "theo yêu cầu");
    await h.svc.sync(e.id); // (b)
    expect(localHashes(e.id).has("memory/b.md")).toBe(true);

    fsOf("acc-a").seed("memory/d-zip.md", "trước khi xuất");
    const zip = await h.svc.exportZip(e.id); // (d)
    expect(zip.ageMs).toBeNull();
    expect(readZip(zip.bytes, { maxEntries: 100, maxFileBytes: 1e7, maxTotalBytes: 1e8 }).some((x) => x.name === "files/memory/d-zip.md")).toBe(true);

    fsOf("acc-a").seed("memory/d-doi.md", "trước khi đổi");
    const sw = await h.svc.swap(e.id, "acc-b"); // (d) then (c): the new account holds, and the copy has, the latest file
    expect(sw.state).toBe("done");
    expect(fsOf("acc-b").text("memory/d-doi.md")).toBe("trước khi đổi");
    expect(localHashes(e.id).get("memory/d-doi.md")).toBe(sha256Hex(utf8("trước khi đổi")));
    expect(h.svc.get(e.id).syncedAt).toBe(h.now);
  });
});

describe("AC-PRF-08 retention", () => {
  it("keeps the 30 newest snapshots of a busy day, never one a change of account depends on, and drops bytes nothing points at", async () => {
    const e = h.svc.create({ name: "Biên kịch" });
    for (let i = 1; i <= 40; i++) {
      h.now += MIN;
      await h.svc.writeFile(e.id, "SOUL.md", utf8(`bản ${i}`));
    }
    const snaps = h.store.listSnapshots(e.id);
    expect(snaps).toHaveLength(30);
    expect(snaps.every((s) => s.reason === SNAPSHOT_REASON.edit)).toBe(true);
    // 30 snapshots, each with its own version of the one file: 30 blobs, the ten oldest versions are gone.
    expect(h.blobs.list(e.id)).toHaveLength(30);
    expect(h.blobs.has(e.id, sha256Hex(utf8("bản 40")))).toBe(true);
    expect(h.blobs.has(e.id, sha256Hex(utf8("bản 10")))).toBe(false);

    // A change of account pins its snapshots: 40 more edits later they are all still there.
    const sw = await h.svc.swap(e.id, "acc-a");
    expect(sw.state).toBe("done");
    const pinned = h.store.listSnapshots(e.id).filter((s) => s.swapId === sw.id).map((s) => s.id);
    expect(pinned.length).toBeGreaterThanOrEqual(2);
    await h.svc.detach(e.id);
    for (let i = 41; i <= 80; i++) {
      h.now += MIN;
      await h.svc.writeFile(e.id, "SOUL.md", utf8(`bản ${i}`));
    }
    const kept = new Set(h.store.listSnapshots(e.id).map((s) => s.id));
    for (const id of pinned) expect(kept.has(id)).toBe(true);
    expect(h.store.getSnapshot(sw.destSnapshotId!)).not.toBeNull();
  });
});

describe("AC-PRF-09 / AC-PRF-10 the ZIP package", () => {
  const LIMITS = { maxEntries: 5000, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024 };

  it("AC-PRF-09: <handle>-<yyyymmdd-hhmm>.zip with employee.json and files/…, nothing about the account, hashes match after unpacking", async () => {
    const files = seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", description: "Viết kịch bản video ngắn", accountId: "acc-a" });
    const z = await h.svc.exportZip(e.id);
    const d = new Date(h.now);
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(z.fileName).toBe(`bien-kich-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`);
    expect(z.files).toBe(files.size);
    const entries = readZip(z.bytes, LIMITS);
    const manifest = JSON.parse(entries.find((x) => x.name === ARCHIVE_MANIFEST)!.data.toString("utf8")) as ArchiveManifest;
    expect(manifest).toMatchObject({ format: 1, name: "Biên kịch", handle: "bien-kich", description: "Viết kịch bản video ngắn" });
    expect(manifest.files.map((f) => f.path).sort()).toEqual([...files.keys()].sort());
    expect(entries.map((x) => x.name).sort()).toEqual([ARCHIVE_MANIFEST, ...manifest.files.map((f) => `files/${f.path}`)].sort());
    for (const f of manifest.files) {
      const data = entries.find((x) => x.name === `files/${f.path}`)!.data;
      expect(sha256Hex(data), f.path).toBe(f.sha256);
      expect(data.length).toBe(f.size);
      expect(f.sha256).toBe(sha256Hex(files.get(f.path)!));
    }
    // Nothing that identifies the account or lets anyone use it.
    const text = entries.find((x) => x.name === ARCHIVE_MANIFEST)!.data.toString("utf8");
    for (const secret of ["acc-a", "Thử A", "proxy", "cookie", "token", "accountId"]) expect(text.includes(secret), secret).toBe(false);
    expect(Object.keys(manifest).sort()).toEqual(["app", "description", "exportedAt", "files", "format", "handle", "name"]);
  });

  it("an export when the account cannot be read uses the copy here and says how old it is; a snapshot exports as it was", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const first = h.store.listSnapshots(e.id)[0].id;
    fsOf("acc-a").seed("memory/sau.md", "sau");
    await h.svc.sync(e.id);
    fsOf("acc-a").faults.push({ route: "list", status: 401, times: 99 });
    h.now += 7 * MIN;
    const z = await h.svc.exportZip(e.id);
    expect(z.ageMs).toBe(7 * MIN);
    expect(readZip(z.bytes, LIMITS).some((x) => x.name === "files/memory/sau.md")).toBe(true);
    const old = await h.svc.exportZip(e.id, { snapshotId: first });
    expect(readZip(old.bytes, LIMITS).some((x) => x.name === "files/memory/sau.md")).toBe(false);
  });

  it("AC-PRF-10: a valid package becomes a new employee without an account, holding exactly its files", async () => {
    const files = seedProfile("acc-a");
    const src = await h.svc.createFromAccount({ name: "Biên kịch", description: "Viết kịch bản", accountId: "acc-a" });
    const z = await h.svc.exportZip(src.id);
    const e = h.svc.importZip(z.bytes);
    expect(e).toMatchObject({ name: "Biên kịch (2)", handle: "bien-kich-2", description: "Viết kịch bản", accountId: null, status: "needs_account", fileCount: files.size });
    expect([...localHashes(e.id)].sort()).toEqual([...localHashes(src.id)].sort());
    expect(reasons(e.id)).toEqual([SNAPSHOT_REASON.imported]);
    expect(h.svc.readFile(e.id, "memory/bank/tất cả byte.bin").bytes.equals(Buffer.from(ALL_BYTES))).toBe(true);
    expect(h.svc.importZip(z.bytes, { name: "Biên kịch phụ" }).name).toBe("Biên kịch phụ");
    expect((await fails(() => h.svc.importZip(z.bytes, { name: "biên kịch" }))).message).toBe("Tên đã có");
  });

  it("AC-PRF-10: an escaping path, a file outside the profile, a wrong hash, a file above the limit or no employee.json refuses the whole package and creates nothing", async () => {
    const good = utf8("nội dung");
    const manifest = (files: { path: string; sha256: string; size: number }[], extra: Record<string, unknown> = {}) =>
      ({ name: ARCHIVE_MANIFEST, data: utf8(JSON.stringify({ format: 1, app: "new-muse", name: "Nhập thử", handle: "nhap-thu", description: "", exportedAt: "", files, ...extra })) });
    const ref = (p: string, b: Uint8Array) => ({ path: p, sha256: sha256Hex(b), size: b.length });
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    const cases: [string, { name: string; data: Uint8Array }[]][] = [
      ["no employee.json", [{ name: "files/SOUL.md", data: good }]],
      ["escaping path in the list", [manifest([ref("../SOUL.md", good)]), { name: "files/SOUL.md", data: good }]],
      ["escaping path deeper", [manifest([ref("memory/../../x.md", good)]), { name: "files/SOUL.md", data: good }]],
      ["outside the profile", [manifest([ref("workspace/user/a.txt", good)]), { name: "files/workspace/user/a.txt", data: good }]],
      ["wrong hash", [manifest([{ path: "SOUL.md", sha256: sha256Hex(utf8("khác")), size: good.length }]), { name: "files/SOUL.md", data: good }]],
      ["wrong size", [manifest([{ path: "SOUL.md", sha256: sha256Hex(good), size: good.length + 1 }]), { name: "files/SOUL.md", data: good }]],
      ["above 4 MiB", [manifest([ref("memory/big.bin", big)]), { name: "files/memory/big.bin", data: big }]],
      ["a file that is not listed", [manifest([ref("SOUL.md", good)]), { name: "files/SOUL.md", data: good }, { name: "files/memory/lậu.md", data: good }]],
      ["a listed file that is missing", [manifest([ref("SOUL.md", good), ref("memory/a.md", good)]), { name: "files/SOUL.md", data: good }]],
      ["another format", [manifest([ref("SOUL.md", good)], { format: 2 }), { name: "files/SOUL.md", data: good }]],
      ["no name", [manifest([ref("SOUL.md", good)], { name: "" }), { name: "files/SOUL.md", data: good }]],
    ];
    for (const [label, entries] of cases) {
      const err = await fails(() => h.svc.importZip(makeZip(entries)));
      expect(err.code, label).toBe("invalid");
    }
    expect((await fails(() => h.svc.importZip(utf8("không phải zip")))).code).toBe("invalid");
    expect(h.svc.list()).toEqual([]);
    expect(fs.existsSync(path.join(h.dir, "employees")) ? fs.readdirSync(path.join(h.dir, "employees")) : []).toEqual([]);
    // The same package with everything right is accepted.
    expect(h.svc.importZip(makeZip([manifest([ref("SOUL.md", good)]), { name: "files/SOUL.md", data: good }])).name).toBe("Nhập thử");
  });
});

describe("AC-PRF-11 editing a file", () => {
  it("with an account: written to Muse, read back identical, then the copy and a snapshot “Sửa tệp”", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const text = "# SOUL\r\nGiọng ấm, chậm rãi — 🎬\r\n";
    h.now += MIN;
    fsOf("acc-a").calls.length = 0;
    const f = await h.svc.writeFile(e.id, "SOUL.md", utf8(text));
    expect(f).toMatchObject({ path: "SOUL.md", sha256: sha256Hex(utf8(text)), group: "home", restorable: true });
    expect(fsOf("acc-a").text("SOUL.md")).toBe(text);
    expect(fsOf("acc-a").called("raw")).toEqual(["SOUL.md"]); // the read-back
    expect(h.svc.readFile(e.id, "SOUL.md").bytes.toString("utf8")).toBe(text);
    expect(reasons(e.id)[0]).toBe(SNAPSHOT_REASON.edit);
    expect(h.svc.snapshot(e.id, h.store.listSnapshots(e.id)[0].id).files.find((x) => x.path === "SOUL.md")!.sha256).toBe(sha256Hex(utf8(text)));
  });

  it("a new file in a new folder two levels down is created one level at a time and leaves no placeholder", async () => {
    seedProfile("acc-a");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    await h.svc.writeFile(e.id, "workspace/custom-skills/dung-phim/refs/mau.md", utf8("mẫu"));
    expect(fsOf("acc-a").text("workspace/custom-skills/dung-phim/refs/mau.md")).toBe("mẫu");
    expect(fsOf("acc-a").paths().some((p) => p.endsWith(KEEP_NAME))).toBe(false);
    expect(fsOf("acc-a").dirDeletes).toEqual([]);
    expect(localHashes(e.id).has("workspace/custom-skills/dung-phim/refs/mau.md")).toBe(true);
  });

  it("when Muse does not hold what was written: an error, and the copy and snapshots do not change", async () => {
    seedProfile("acc-a");
    // A channel that answers "written" and keeps the old bytes.
    h.wrap = (_id, ch) =>
      new Proxy(ch, {
        get(target, prop, recv) {
          if (prop === "profileFs") return async (op: string, args: Record<string, unknown>) => (op === "write" ? { ok: true, status: 200, code: "ok", message: null } : target.profileFs(op as never, args));
          const v = Reflect.get(target, prop, recv);
          return typeof v === "function" ? v.bind(target) : v;
        },
      }) as unknown as HttpChannel;
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const before = localHashes(e.id).get("SOUL.md");
    const snaps = h.store.listSnapshots(e.id).length;
    const err = await fails(h.svc.writeFile(e.id, "SOUL.md", utf8("bản mới")));
    expect(err).toMatchObject({ code: "mismatch", message: "Đọc lại không khớp với dữ liệu đã ghi" });
    expect(localHashes(e.id).get("SOUL.md")).toBe(before);
    expect(h.store.listSnapshots(e.id)).toHaveLength(snaps);
  });

  it("without an account the copy here is edited directly; settings files and paths outside the profile are refused", async () => {
    const e = h.svc.create({ name: "Biên kịch" });
    await h.svc.writeFile(e.id, "IDENTITY.md", utf8("Tên: Biên kịch"));
    await h.svc.writeFile(e.id, "memory/ghi-chu.md", utf8("ghi chú"));
    expect(h.svc.files(e.id).map((f) => f.path)).toEqual(["IDENTITY.md", "memory/ghi-chu.md"]);
    expect(h.svc.readFile(e.id, "IDENTITY.md").bytes.toString()).toBe("Tên: Biên kịch");
    expect(reasons(e.id)).toEqual([SNAPSHOT_REASON.edit, SNAPSHOT_REASON.edit]);
    expect(FakeHttpChannel.museFs.size).toBe(0); // no account was touched

    expect((await fails(h.svc.writeFile(e.id, "config/skills.yaml", utf8("x")))).message).toBe("Tệp thiết lập chỉ được sao lưu, không ghi từ app");
    for (const p of ["workspace/user/a.txt", "../x", "/etc/passwd", "memory/../../x", "config/workspace-state.json", "NOTES.md"]) {
      expect((await fails(h.svc.writeFile(e.id, p, utf8("x")))).code, p).toBe("invalid");
    }
    expect((await fails(h.svc.writeFile(e.id, "memory/big.bin", new Uint8Array(4 * 1024 * 1024 + 1)))).code).toBe("limit");
    expect(h.svc.files(e.id)).toHaveLength(2);
  });
});

describe("AC-PRF-12 restoring a snapshot", () => {
  it("backs up what is there, then makes the loadable files on Muse equal the snapshot and reads them back", async () => {
    const files = seedProfile("acc-a");
    fsOf("acc-a").seed("config/skills.yaml", "skills: [a]\n").seed("workspace/user/riêng.txt", "của người dùng");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const first = h.store.listSnapshots(e.id)[0].id;

    // Since then: one file rewritten, one deleted, two added, a setting changed.
    const f = fsOf("acc-a");
    f.seed("SOUL.md", "giọng khác hẳn");
    f.drop("memory/2026-12-01.md");
    f.seed("memory/thua.md", "thừa").seed("workspace/custom-skills/la/SKILL.md", "skill lạ").seed("config/skills.yaml", "skills: [b]\n");
    h.now += MIN;
    await h.svc.sync(e.id);
    h.now += MIN;

    const after = await h.svc.restore(e.id, first);
    expect(after.fileCount).toBe(files.size + 1);
    // The loadable files on Muse are exactly the snapshot's.
    const want = new Map(h.svc.snapshot(e.id, first).files.filter((x) => isRestorable(x.path)).map((x) => [x.path, x.sha256]));
    const on = f.paths().filter((p) => isRestorable(p));
    expect(on.sort()).toEqual([...want.keys()].sort());
    for (const p of on) expect(sha256Hex(f.get(p)!), p).toBe(want.get(p));
    expect(f.get("memory/thua.md")).toBeUndefined();
    expect(f.get("workspace/custom-skills/la/SKILL.md")).toBeUndefined();
    // Settings and the user's own files are not part of a restore.
    expect(f.text("config/skills.yaml")).toBe("skills: [b]\n");
    expect(f.text("workspace/user/riêng.txt")).toBe("của người dùng");
    expect(f.dirDeletes).toEqual([]);
    // The state before the restore is itself a snapshot, and the copy here matches Muse again.
    expect(reasons(e.id).slice(0, 2)).toEqual([SNAPSHOT_REASON.restored, SNAPSHOT_REASON.beforeRestore]);
    const pre = h.svc.snapshot(e.id, h.store.listSnapshots(e.id)[1].id);
    expect(pre.files.find((x) => x.path === "SOUL.md")!.sha256).toBe(sha256Hex(utf8("giọng khác hẳn")));
    expect(pre.files.some((x) => x.path === "memory/thua.md")).toBe(true);
    expect(localHashes(e.id).get("SOUL.md")).toBe(want.get("SOUL.md"));
    expect(localHashes(e.id).get("config/skills.yaml")).toBe(sha256Hex(utf8("skills: [b]\n")));
  });

  it("without an account the copy here becomes the snapshot; refused while a task runs", async () => {
    const e = h.svc.create({ name: "Biên kịch" });
    await h.svc.writeFile(e.id, "SOUL.md", utf8("bản 1"));
    const first = h.store.listSnapshots(e.id)[0].id;
    h.now += MIN;
    await h.svc.writeFile(e.id, "SOUL.md", utf8("bản 2"));
    await h.svc.writeFile(e.id, "memory/them.md", utf8("thêm"));
    const t = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "x", prompt: "x" }, h.now);
    h.store.updateTask(t.seq, { state: "running" }, h.now);
    expect((await fails(h.svc.restore(e.id, first))).code).toBe("busy");
    h.store.updateTask(t.seq, { state: "done" }, h.now);
    h.now += MIN;
    await h.svc.restore(e.id, first);
    expect(h.svc.files(e.id).map((f) => f.path)).toEqual(["SOUL.md"]);
    expect(h.svc.readFile(e.id, "SOUL.md").bytes.toString()).toBe("bản 1");
    expect((await fails(h.svc.restore(e.id, "sn_khong_co"))).code).toBe("not_found");
  });
});
