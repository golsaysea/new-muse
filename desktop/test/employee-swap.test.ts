import { describe, expect, it } from "vitest";
import type { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { sha256Hex } from "../src/main/employee/blobs";
import { isRestorable, PROFILE_WRITE_CHUNK, SNAPSHOT_REASON, SWAP_STEPS, type EmployeeView } from "../src/shared/employee";
import { KEEP_NAME } from "../src/shared/gateway/profileFs";
import { tl } from "../src/shared/i18n";
import { CATALOG } from "../src/shared/i18n/catalog";
import { acc, changes, fails, fsOf, h, localHashes, MIN, seedProfile, T0, useEmployeeHarness, utf8 } from "./employeeHarness";

// Build 4.0 P4 (spec §2.3) — moving an employee to another account against the fake Muse file service: both modes,
// the backup that must come first, the read-back, retry and undo, the refusals, and the automatic change.

useEmployeeHarness();

/** AC-SWP-01/02's destination: its own SOUL.md, an old memory file, a skill “x”, and files that are not a profile's. */
function seedDest(id = "acc-b"): void {
  fsOf(id)
    .seed("SOUL.md", "Giọng của tài khoản đích\n")
    .seed("memory/cu.md", "ghi nhớ cũ của đích\n")
    .seed("workspace/custom-skills/x/SKILL.md", "---\nname: x\n---\n")
    .seed("workspace/user/riêng.txt", "tệp riêng của người dùng\n")
    .seed("config/home.yaml", "home: đích\n")
    .seed("config/workspace-state.json", "{}");
}
const OUTSIDE: [string, string][] = [
  ["workspace/user/riêng.txt", "tệp riêng của người dùng\n"],
  ["config/home.yaml", "home: đích\n"],
  ["config/workspace-state.json", "{}"],
];
async function staff(name = "Biên kịch"): Promise<{ e: EmployeeView; files: Map<string, Uint8Array> }> {
  const files = seedProfile("acc-a");
  const e = await h.svc.createFromAccount({ name, accountId: "acc-a" });
  fsOf("acc-a").calls.length = 0;
  return { e, files };
}
/** Watches (and may alter) what one account's channel does. `read` gets the path, how many times it has been read, and the bytes. */
function spy(id: string, on: { write?: (path: string) => void; read?: (path: string, n: number, bytes: Uint8Array) => Uint8Array | void }): void {
  const reads = new Map<string, number>();
  h.wrap = (cid, ch: FakeHttpChannel) =>
    cid !== id
      ? ch
      : (new Proxy(ch, {
          get(target, prop, recv) {
            if (prop === "profileFs")
              return async (op: string, args: Record<string, unknown>) => {
                if (op === "write") on.write?.(String(args.path));
                return target.profileFs(op as never, args);
              };
            if (prop === "profileRead")
              return async (p: string, max: number, signal: AbortSignal) => {
                const b = await target.profileRead(p, max, signal);
                const n = (reads.get(p) ?? 0) + 1;
                reads.set(p, n);
                return on.read?.(p, n, b) ?? b;
              };
            const v = Reflect.get(target, prop, recv);
            return typeof v === "function" ? v.bind(target) : v;
          },
        }) as unknown as HttpChannel);
}
const restorableOn = (id: string) => fsOf(id).paths().filter((p) => isRestorable(p)).sort();

describe("AC-SWP-01 Nạp thêm", () => {
  it("overwrites the destination's SOUL.md, keeps its old memory and its skill, and every loadable file of the employee is there with the same hash", async () => {
    const { e, files } = await staff();
    seedDest();
    h.now += 5 * MIN;
    const sw = await h.svc.swap(e.id, "acc-b");

    expect(sw).toMatchObject({ state: "done", step: 7, mode: "merge", reason: "manual", fromAccountId: "acc-a", fromAlias: "Thử A", toAccountId: "acc-b", toAlias: "Thử B", written: 15, deleted: 0, matched: 0, kept: 2, error: null, errorPath: null, sourceAgeMs: null, endedAt: h.now });
    const b = fsOf("acc-b");
    expect(sha256Hex(b.get("SOUL.md")!)).toBe(sha256Hex(files.get("SOUL.md")!));
    expect(b.text("memory/cu.md")).toBe("ghi nhớ cũ của đích\n");
    expect(b.text("workspace/custom-skills/x/SKILL.md")).toBe("---\nname: x\n---\n");
    for (const [p, bytes] of files) expect(sha256Hex(b.get(p)!), p).toBe(sha256Hex(bytes));
    for (const [p, text] of OUTSIDE) expect(b.text(p), p).toBe(text);
    expect(b.dirDeletes).toEqual([]);
    expect(b.paths().some((p) => p.endsWith(KEEP_NAME))).toBe(false);
    expect(b.calls.some((c) => c.path.startsWith("workspace/user") || c.path === "config/workspace-state.json")).toBe(false);

    // ⑥ the employee is on the new account, the old one is loose and was only read.
    const after = h.svc.get(e.id);
    expect(after).toMatchObject({ accountId: "acc-b", accountAlias: "Thử B", status: "idle", syncedAt: h.now, syncError: null });
    expect([...h.store.attachedAccountIds()]).toEqual(["acc-b"]);
    expect(changes("acc-a")).toEqual([]);
    // The copy here is what the new account now holds: the employee's files, what the account kept, its settings file.
    expect([...localHashes(e.id).keys()].sort()).toEqual([...files.keys(), "memory/cu.md", "workspace/custom-skills/x/SKILL.md", "config/home.yaml"].sort());
    // ⑦ three snapshots belong to this change and are never pruned.
    const mine = h.store.listSnapshots(e.id).filter((s) => s.swapId === sw.id);
    expect(mine.map((s) => [s.kind, s.reason, s.accountAlias]).reverse()).toEqual([
      ["profile", SNAPSHOT_REASON.beforeSwap, "Thử A"],
      ["account_backup", SNAPSHOT_REASON.destBackup, "Thử B"],
      ["profile", SNAPSHOT_REASON.afterSwap, "Thử B"],
    ]);
    expect(h.svc.snapshots(e.id).every((s) => s.kind === "profile")).toBe(true);
    expect(h.holds).toEqual(["acc-b"]);
    expect(h.held.size).toBe(0);
  });
});

describe("AC-SWP-02 Làm sạch rồi nạp", () => {
  it("deletes the destination's old memory and skill; its loadable files equal the employee's profile; nothing outside the profile is touched", async () => {
    const { e, files } = await staff();
    seedDest();
    const sw = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    expect(sw).toMatchObject({ state: "done", mode: "clean", written: 15, deleted: 2, matched: 0, kept: 0 });
    const b = fsOf("acc-b");
    expect(b.get("memory/cu.md")).toBeUndefined();
    expect(b.get("workspace/custom-skills/x/SKILL.md")).toBeUndefined();
    expect(restorableOn("acc-b")).toEqual([...files.keys()].sort());
    for (const [p, bytes] of files) expect(sha256Hex(b.get(p)!), p).toBe(sha256Hex(bytes));
    for (const [p, text] of OUTSIDE) expect(b.text(p), p).toBe(text);
    expect(b.calls.some((c) => c.path.startsWith("workspace/user") || c.path === "config/workspace-state.json")).toBe(false);
    expect(b.calls.filter((c) => c.route === "write" || c.route === "delete").some((c) => c.path.startsWith("config/"))).toBe(false);
    expect(b.dirDeletes).toEqual([]);
    // Deletes happen after the last write: a run that stops early never leaves the account with less than it had.
    const order = b.calls.filter((c) => (c.route === "write" || c.route === "delete") && !c.path.endsWith(KEEP_NAME)).map((c) => c.route);
    expect(order.lastIndexOf("write")).toBeLessThan(order.indexOf("delete"));
    expect([...localHashes(e.id).keys()].sort()).toEqual([...files.keys(), "config/home.yaml"].sort());
  });

  it("is refused for an employee that has nothing to load: it would only delete", async () => {
    const e = h.svc.create({ name: "Trống" });
    seedDest();
    expect(await fails(h.svc.swap(e.id, "acc-b", { mode: "clean" }))).toMatchObject({ code: "invalid" });
    expect(h.svc.swaps(e.id)).toEqual([]);
    expect(changes("acc-b")).toEqual([]);
    expect(fsOf("acc-b").calls).toEqual([]);
  });
});

describe("AC-SWP-03 the destination is backed up before anything is written to it", () => {
  it("when the first write happens the backup of the destination is already stored, with the destination's own bytes", async () => {
    const { e } = await staff();
    seedDest();
    let seen: { count: number; soul: string | undefined } | null = null;
    spy("acc-b", {
      write: () => {
        if (seen) return;
        const backups = h.store.listSnapshots(e.id, "account_backup");
        const full = backups[0] ? h.store.getSnapshot(backups[0].id)! : null;
        seen = { count: backups.length, soul: full?.files.find((f) => f.path === "SOUL.md")?.sha256 };
      },
    });
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw.state).toBe("done");
    expect(seen).toEqual({ count: 1, soul: sha256Hex(utf8("Giọng của tài khoản đích\n")) });
    const backup = h.store.getSnapshot(sw.destSnapshotId!)!;
    expect(backup.files.map((f) => f.path).sort()).toEqual(["SOUL.md", "config/home.yaml", "memory/cu.md", "workspace/custom-skills/x/SKILL.md"]);
    expect(backup.dirs).toEqual(expect.arrayContaining(["memory", "workspace", "workspace/custom-skills", "workspace/custom-skills/x"]));
    for (const f of backup.files) expect(h.blobs.get(e.id, f.sha256).length, f.path).toBe(f.size);
  });

  it("when the backup cannot be finished the change stops and nothing was written to the destination; “Thử lại” then completes it", async () => {
    const { e, files } = await staff();
    seedDest();
    fsOf("acc-b").faults.push({ route: "raw", path: "memory/cu.md", status: 500, times: 9 });
    const sw = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    expect(sw).toMatchObject({ state: "failed", step: 2, destSnapshotId: null, errorPath: "memory/cu.md", written: 0, deleted: 0 });
    expect(SWAP_STEPS[sw.step - 1]).toBe("Sao lưu tài khoản đích");
    expect(changes("acc-b")).toEqual([]);
    expect(fsOf("acc-b").text("SOUL.md")).toBe("Giọng của tài khoản đích\n");
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-a", status: "idle" });
    expect(h.held.size).toBe(0);
    expect((await fails(h.svc.undoSwap(sw.id))).code).toBe("invalid"); // nothing to undo

    fsOf("acc-b").faults.length = 0;
    const again = await h.svc.retrySwap(sw.id);
    expect(again).toMatchObject({ id: sw.id, state: "done", step: 7, written: 15, deleted: 2 });
    expect(restorableOn("acc-b")).toEqual([...files.keys()].sort());
    expect(h.svc.get(e.id).accountId).toBe("acc-b");
    expect(h.svc.swaps(e.id)).toHaveLength(1);
  });
});

describe("AC-SWP-04 a file that does not read back", () => {
  const broken = async () => {
    const { e, files } = await staff();
    seedDest();
    // SOUL.md on the destination is read for the backup, after its write, and in step ⑤ — the third time it lies once.
    spy("acc-b", { read: (p, n) => (p === "SOUL.md" && n === 3 ? utf8("bị đổi giữa chừng") : undefined) });
    const sw = await h.svc.swap(e.id, "acc-b");
    return { e, files, sw };
  };

  it("fails the change at step ⑤ naming the file, and the employee stays on its old account", async () => {
    const { e, sw } = await broken();
    expect(sw).toMatchObject({ state: "failed", step: 5, error: "Đọc lại không khớp với dữ liệu đã ghi", errorPath: "SOUL.md" });
    expect(SWAP_STEPS[sw.step - 1]).toBe("Đọc lại và so băm");
    // AC-SWP-11 — the history of a change that failed still says what it did to the account: all fifteen files were written.
    expect(sw).toMatchObject({ written: 15, deleted: 0, matched: 0, kept: 2 });
    expect(h.svc.swaps(e.id)[0]).toMatchObject({ id: sw.id, state: "failed", written: 15, deleted: 0 });
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-a", accountAlias: "Thử A", status: "idle" });
    expect([...h.store.attachedAccountIds()]).toEqual(["acc-a"]);
    expect(h.held.size).toBe(0);
    expect(h.events.filter((x) => x.type === "employee.swap").at(-1)!.payload).toMatchObject({ id: sw.id, state: "failed" });
  });

  it("“Thử lại” runs the plan, the writes and the read-back again and finishes", async () => {
    const { e, files, sw } = await broken();
    fsOf("acc-b").calls.length = 0;
    const again = await h.svc.retrySwap(sw.id);
    // Everything was already in place: nothing to write, fifteen files identical.
    expect(again).toMatchObject({ id: sw.id, state: "done", step: 7, written: 0, deleted: 0, matched: 15, kept: 2, error: null, errorPath: null });
    expect(changes("acc-b")).toEqual([]);
    expect(again.destSnapshotId).toBe(sw.destSnapshotId); // the backup of step ② is still the one from before the first write
    expect(h.svc.get(e.id).accountId).toBe("acc-b");
    for (const [p, bytes] of files) expect(sha256Hex(fsOf("acc-b").get(p)!), p).toBe(sha256Hex(bytes));
    expect((await fails(h.svc.retrySwap(sw.id))).code).toBe("invalid"); // only a failed change can be retried
  });

  it("“Hoàn tác” puts the destination back to its backup and checks the hashes", async () => {
    const { e, files, sw } = await broken();
    fsOf("acc-b").seed("memory/nguoi-dung-moi-viet.md", "viết trong lúc chờ"); // not the load's doing
    const undone = await h.svc.undoSwap(sw.id);
    expect(undone).toMatchObject({ id: sw.id, state: "undone", undoneAt: h.now });
    const b = fsOf("acc-b");
    const backup = h.store.getSnapshot(sw.destSnapshotId!)!;
    for (const f of backup.files) expect(sha256Hex(b.get(f.path)!), f.path).toBe(f.sha256);
    expect(b.text("SOUL.md")).toBe("Giọng của tài khoản đích\n");
    // What the load added to the memory and skills folders is gone again…
    for (const p of files.keys()) if (p.startsWith("memory/") || p.startsWith("workspace/")) expect(b.get(p), p).toBeUndefined();
    // …a file that appeared by other means is not the app's to delete, and nothing outside the profile was touched.
    expect(b.text("memory/nguoi-dung-moi-viet.md")).toBe("viết trong lúc chờ");
    for (const [p, text] of OUTSIDE) expect(b.text(p), p).toBe(text);
    expect(b.dirDeletes).toEqual([]);
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-a", status: "idle" });
    expect(h.held.size).toBe(0);
    expect((await fails(h.svc.undoSwap(sw.id))).code).toBe("invalid");
    expect((await fails(h.svc.retrySwap(sw.id))).code).toBe("invalid");
  });

  it("“Hoàn tác” leaves alone what the load never changed: an edit or a removal made on the account afterwards stays", async () => {
    const { files, sw } = await broken();
    const b = fsOf("acc-b");
    // The load (Nạp thêm) kept the account's own old memory file and its skill “x”. Someone has worked on them since.
    b.seed("memory/cu.md", "ghi nhớ cũ — đã sửa sau lần đổi bị lỗi\n");
    b.drop("workspace/custom-skills/x/SKILL.md");
    b.calls.length = 0;
    const undone = await h.svc.undoSwap(sw.id);
    expect(undone.state).toBe("undone");
    expect(b.text("memory/cu.md")).toBe("ghi nhớ cũ — đã sửa sau lần đổi bị lỗi\n");
    expect(b.get("workspace/custom-skills/x/SKILL.md")).toBeUndefined();
    expect(changes("acc-b").filter((c) => c.endsWith("memory/cu.md") || c.endsWith("x/SKILL.md"))).toEqual([]);
    // What the load did change is put back: the account's own SOUL.md, and the files it added are gone.
    expect(b.text("SOUL.md")).toBe("Giọng của tài khoản đích\n");
    for (const p of files.keys()) if (p.startsWith("memory/") || p.startsWith("workspace/")) expect(b.get(p), p).toBeUndefined();
    for (const [p, text] of OUTSIDE) expect(b.text(p), p).toBe(text);
  });

  it("“Hoàn tác” keeps a loaded file that someone rewrote after the change failed, takes back the rest, and says which file it left", async () => {
    const { e, files, sw } = await broken();
    const b = fsOf("acc-b");
    const added = [...files.keys()].find((p) => p.startsWith("memory/"))!;
    b.seed(added, "viết lại sau lần đổi bị lỗi\n");
    b.calls.length = 0;
    h.notices.length = 0;
    const undone = await h.svc.undoSwap(sw.id);
    expect(undone.state).toBe("undone");
    // The rewritten file is not the load's any more: neither deleted nor written over.
    expect(b.text(added)).toBe("viết lại sau lần đổi bị lỗi\n");
    expect(changes("acc-b").filter((c) => c.endsWith(added))).toEqual([]);
    // Every other file the load added is gone again, and the account's own SOUL.md is back.
    for (const p of files.keys()) if (p !== added && (p.startsWith("memory/") || p.startsWith("workspace/"))) expect(b.get(p), p).toBeUndefined();
    expect(b.text("SOUL.md")).toBe("Giọng của tài khoản đích\n");
    const body = `Biên kịch: giữ nguyên 1 tệp đã thay đổi sau lần đổi tài khoản, đầu tiên là ${added}`;
    expect(h.notices).toEqual([{ kind: "info", title: "Đã hoàn tác, trừ tệp bị sửa sau đó", body, route: `/employees/${e.id}` }]);
    expect(tl("en", body)).toBe(`Biên kịch: files changed after the account change were left as they are (1), starting with ${added}`);
    expect(tl("en", "Đã hoàn tác, trừ tệp bị sửa sau đó")).toBe("Undone, except files edited afterwards");
  });

  it("“Hoàn tác” after a change that stopped while writing: a file the load never got to, created by someone since, stays; the file the load choked on is taken back", async () => {
    const { files } = await staff();
    seedDest();
    const b = fsOf("acc-b");
    b.faults.push({ route: "write", path: "memory/2026-12-03.md", status: 403, times: 9 });
    const e = h.svc.list()[0]!;
    const sw = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    expect(sw).toMatchObject({ state: "failed", step: 4, errorPath: "memory/2026-12-03.md" });
    const never = [...files.keys()].filter((p) => (p.startsWith("memory/") || p.startsWith("workspace/")) && b.get(p) === undefined && p !== "memory/2026-12-03.md");
    expect(never.length).toBeGreaterThan(0);
    const theirs = never[0]!;
    b.seed(theirs, "tự tay viết sau đó\n");
    // Whatever is at the path the load reported is the load's to take back (here: something half-written).
    b.seed("memory/2026-12-03.md", "dở dang");
    h.notices.length = 0;
    const undone = await h.svc.undoSwap(sw.id);
    expect(undone.state).toBe("undone");
    expect(b.text(theirs)).toBe("tự tay viết sau đó\n");
    expect(b.get("memory/2026-12-03.md")).toBeUndefined();
    const backup = h.store.getSnapshot(sw.destSnapshotId!)!;
    for (const f of backup.files) expect(sha256Hex(b.get(f.path)!), f.path).toBe(f.sha256);
    expect(h.notices.map((n) => n.body)).toEqual([`Biên kịch: giữ nguyên 1 tệp đã thay đổi sau lần đổi tài khoản, đầu tiên là ${theirs}`]);
  });

  it("the move and the history entry that says “done” are one write: when it cannot be made, the employee has not moved", async () => {
    const { e } = await staff();
    seedDest();
    const real = h.store.updateSwap.bind(h.store);
    let broke = 0;
    h.store.updateSwap = ((id, patch) => {
      if (patch.state === "done" && !broke++) throw new Error("ổ đĩa đầy");
      return real(id, patch);
    }) as typeof h.store.updateSwap;
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(broke).toBe(1);
    // Before: the employee had already moved and the history then called the change failed. Now it is both or neither.
    expect(sw).toMatchObject({ state: "failed", step: 6 });
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-a", accountAlias: "Thử A" });
    expect([...h.store.attachedAccountIds()]).toEqual(["acc-a"]);
    expect(h.store.listSnapshots(e.id).filter((s) => s.reason === SNAPSHOT_REASON.afterSwap)).toEqual([]);
    // “Thử lại” finishes it: nothing left to write, and now the employee is on the new account with the history to match.
    const again = await h.svc.retrySwap(sw.id);
    expect(again).toMatchObject({ id: sw.id, state: "done", step: 7 });
    expect(h.svc.get(e.id).accountId).toBe("acc-b");
    expect(h.store.listSnapshots(e.id).filter((s) => s.reason === SNAPSHOT_REASON.afterSwap)).toHaveLength(1);
  });

  it("an employee whose old account is already gone needs an account after the failure", async () => {
    const e = h.svc.create({ name: "Chưa gắn" });
    await h.svc.writeFile(e.id, "SOUL.md", utf8("giọng"));
    seedDest();
    spy("acc-b", { read: (p, n) => (p === "SOUL.md" && n === 3 ? utf8("sai") : undefined) });
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw).toMatchObject({ state: "failed", step: 5, reason: "attach", fromAccountId: null });
    expect(h.svc.get(e.id)).toMatchObject({ accountId: null, status: "needs_account" });
  });

  it("a write that Muse refuses stops at step ④ with the file, and what was to be deleted is still there", async () => {
    const { e, files } = await staff();
    seedDest();
    fsOf("acc-b").faults.push({ route: "write", path: "memory/2026-12-03.md", status: 403, times: 9 });
    const sw = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    expect(sw).toMatchObject({ state: "failed", step: 4, errorPath: "memory/2026-12-03.md" });
    expect(SWAP_STEPS[sw.step - 1]).toBe("Ghi tệp");
    expect(fsOf("acc-b").text("memory/cu.md")).toBe("ghi nhớ cũ của đích\n");
    expect(h.svc.get(e.id).accountId).toBe("acc-a");
    // AC-SWP-11 — a change that stopped halfway records how far it got, not zero: the files that did reach the account
    // are counted (so “Hoàn tác” is known to have something to take back), and nothing was deleted yet.
    const b = fsOf("acc-b");
    const landed = [...files].filter(([p, bytes]) => b.get(p) !== undefined && sha256Hex(b.get(p)!) === sha256Hex(bytes)).map(([p]) => p);
    expect(landed).not.toContain("memory/2026-12-03.md");
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.length).toBeLessThan(files.size);
    expect(sw).toMatchObject({ written: landed.length, deleted: 0, matched: 0, kept: 0 });
  });

  it("a change that fails before anything is written leaves the counts of the run before it", async () => {
    const { e } = await staff();
    seedDest();
    spy("acc-b", { read: (p, n) => (p === "SOUL.md" && n === 3 ? utf8("bị đổi giữa chừng") : undefined) });
    const first = await h.svc.swap(e.id, "acc-b");
    expect(first).toMatchObject({ state: "failed", step: 5, written: 15, deleted: 0 });
    // “Thử lại” cannot even list the account this time: it stops at the plan, having written nothing more.
    fsOf("acc-b").faults.push({ route: "list", status: 500, times: 99 });
    const again = await h.svc.retrySwap(first.id);
    expect(again.state).toBe("failed");
    expect(again.step).toBeLessThan(4);
    expect(again).toMatchObject({ id: first.id, written: 15, deleted: 0, matched: 0, kept: 2 });
  });
});

describe("AC-SWP-05 folders and large files through a change of account", () => {
  it("creates nested folders one level at a time and sends a 600 KiB file in pieces of at most 256 KiB", async () => {
    const f = fsOf("acc-a");
    const big = new Uint8Array(600 * 1024).map((_, i) => (i * 31 + 7) & 0xff);
    f.seed("SOUL.md", "giọng").seed("memory/a/b/c/sâu.md", "sâu ba tầng").seed("memory/lớn.bin", big).seed("workspace/custom-skills/y/refs/r.md", "tham khảo");
    const e = await h.svc.createFromAccount({ name: "Biên kịch", accountId: "acc-a" });
    const sw = await h.svc.swap(e.id, "acc-b"); // an account with no profile folders at all
    expect(sw).toMatchObject({ state: "done", written: 4 });
    const b = fsOf("acc-b");
    expect(b.text("memory/a/b/c/sâu.md")).toBe("sâu ba tầng");
    expect(sha256Hex(b.get("memory/lớn.bin")!)).toBe(sha256Hex(big));
    expect(b.maxWrite).toBe(PROFILE_WRITE_CHUNK);
    expect(b.calls.filter((c) => c.route === "write" && c.path === "memory/lớn.bin").map((c) => [c.body!.overwrite, c.body!.append])).toEqual([[true, false], [false, true], [false, true]]);
    expect(b.paths().some((p) => p.endsWith(KEEP_NAME))).toBe(false);
    expect(b.dirDeletes).toEqual([]);
    for (const d of ["memory", "memory/a", "memory/a/b", "memory/a/b/c", "workspace", "workspace/custom-skills", "workspace/custom-skills/y", "workspace/custom-skills/y/refs"]) expect(b.isDir(d), d).toBe(true);
  });
});

describe("AC-SWP-06 when a change of account may not start", () => {
  it("refuses with the reason: another employee's account, an account that is not ready, the same account, a busy destination", async () => {
    const { e } = await staff();
    seedProfile("acc-b", "B");
    await h.svc.createFromAccount({ name: "Dựng phim", accountId: "acc-b" });
    expect(await fails(h.svc.swap(e.id, "acc-b"))).toMatchObject({ code: "conflict", message: "Tài khoản này đang thuộc nhân viên “Dựng phim”" });
    for (const state of ["needs_login", "checkpoint", "paused", "cooling_down", "limit_reached", "proxy_error", "logging_in", "busy", "new"] as const) {
      acc("acc-c").state = state;
      expect(await fails(h.svc.swap(e.id, "acc-c")), state).toMatchObject({ code: "account", message: "Tài khoản đích chưa sẵn sàng" });
    }
    acc("acc-c").state = "ready";
    expect(await fails(h.svc.swap(e.id, "acc-a"))).toMatchObject({ message: "Nhân viên đang ở tài khoản này rồi" });
    expect((await fails(h.svc.swap(e.id, "acc-zzz"))).code).toBe("not_found");
    expect((await fails(h.svc.swap("em_khong_co", "acc-c"))).code).toBe("not_found");
    h.holdRefused.add("acc-c"); // the account is running an image job
    expect(await fails(h.svc.swap(e.id, "acc-c"))).toMatchObject({ code: "busy" });
    expect(h.svc.swaps(e.id)).toEqual([]);
    expect(fsOf("acc-c").calls).toEqual([]);
  });

  it("refuses while a turn of the employee is running, and while another change or a backup of the same employee is in flight", async () => {
    const { e } = await staff();
    const t = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "x", prompt: "x" }, h.now);
    h.store.updateTask(t.seq, { state: "running" }, h.now);
    expect(await fails(h.svc.swap(e.id, "acc-b"))).toMatchObject({ code: "busy", message: "Nhân viên đang làm việc — chờ các việc đang chạy xong hoặc huỷ chúng trước" });
    h.store.updateTask(t.seq, { state: "queued" }, h.now); // a task that only waits does not stop a change

    const backup = h.svc.sync(e.id);
    expect(await fails(h.svc.swap(e.id, "acc-b"))).toMatchObject({ code: "busy", message: "Nhân viên đang sao lưu" });
    await backup;

    const first = h.svc.swap(e.id, "acc-b");
    expect(await fails(h.svc.swap(e.id, "acc-c"))).toMatchObject({ code: "busy", message: "Nhân viên đang đổi tài khoản" });
    expect(await fails(h.svc.sync(e.id))).toMatchObject({ code: "busy", message: "Nhân viên đang đổi tài khoản" });
    expect(await fails(h.svc.writeFile(e.id, "SOUL.md", utf8("x")))).toMatchObject({ code: "busy" });
    expect((await first).state).toBe("done");
    expect(h.svc.swaps(e.id)).toHaveLength(1);
    expect(fsOf("acc-c").calls).toEqual([]);
  });
});

describe("AC-SWP-07 while the change runs", () => {
  it("the destination is held from the first read to the end, the employee shows “đang đổi tài khoản”, and both are free afterwards", async () => {
    const { e } = await staff();
    seedDest();
    const seen: { held: boolean; swapping: boolean; status: string; step: number | undefined }[] = [];
    const look = () => seen.push({ held: h.held.has("acc-b"), swapping: h.svc.isSwapping(e.id), status: h.svc.get(e.id).status, step: h.svc.get(e.id).progress?.step });
    let reads = 0;
    spy("acc-b", { write: () => seen.length < 2 && look(), read: () => void (reads++ === 0 && look()) });
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw.state).toBe("done");
    expect(seen).toEqual([
      { held: true, swapping: true, status: "swapping", step: 2 },
      { held: true, swapping: true, status: "swapping", step: 4 },
    ]);
    expect(h.held.size).toBe(0);
    expect(h.svc.isSwapping(e.id)).toBe(false);
    expect(h.svc.get(e.id)).toMatchObject({ status: "idle", progress: null });
    // The steps were announced in order as they began.
    const steps = h.events.filter((x) => x.type === "employee.swap" && x.payload.state === "running").map((x) => x.payload.step);
    expect(steps).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("AC-SWP-08 what “Làm sạch rồi nạp” says before it deletes (the part without a window)", () => {
  const NOTE = "Hội thoại cũ của tài khoản này không xoá được từ app; muốn xoá hết, dùng nút Reset trong Settings › Data controls của Muse.";

  it("the preview names the target account and counts the files that will be deleted, path by path", async () => {
    const { e } = await staff();
    seedDest();
    const clean = await h.svc.previewSwap(e.id, "acc-b", "clean");
    expect(clean.toAlias).toBe("Thử B");
    expect(clean.deleted).toBe(2);
    expect(clean.deletePaths).toHaveLength(clean.deleted);
    expect(tl("vi", "Làm sạch tài khoản {alias}: {n} tệp trên tài khoản này sẽ bị xoá.", { alias: clean.toAlias, n: clean.deleted })).toBe("Làm sạch tài khoản Thử B: 2 tệp trên tài khoản này sẽ bị xoá.");
    expect(tl("en", "Làm sạch tài khoản {alias}: {n} tệp trên tài khoản này sẽ bị xoá.", { alias: clean.toAlias, n: clean.deleted })).toBe("Clean account Thử B: 2 files on this account will be deleted.");
  });

  it("says in both languages that old conversations cannot be deleted from the app, and where Muse's own Reset is", () => {
    expect(CATALOG[NOTE]).toBe("This account's old conversations cannot be deleted from the app; to delete everything, use the Reset button under Settings › Data controls in Muse.");
  });

  it("no text of the app, in either language, claims that conversations were deleted", () => {
    const claimVi = /(đã|sẽ|vừa)\s+(được\s+|bị\s+)?xo[áà]\s[^.;]*hội thoại|hội thoại[^.;]*(đã|sẽ|vừa)\s+(được\s+|bị\s+)?xo[áà]/i;
    const claimEn = /conversations?\s+(was|were|is|are|will be|has been|have been)\s+(deleted|removed|cleared|wiped|erased)|(deleted|removed|cleared|wiped|erased)\s+(the\s+|all\s+|its\s+|old\s+|your\s+|every\s+)*conversations?/i;
    const said = Object.entries(CATALOG).filter(([vi, en]) => claimVi.test(vi) || claimEn.test(typeof en === "string" ? en : String(en)));
    expect(said).toEqual([]);
    // The one sentence about deleting conversations is the refusal itself.
    const about = Object.keys(CATALOG).filter((vi) => /hội thoại/i.test(vi) && /xo[áà]/i.test(vi));
    expect(about).toEqual([NOTE]);
  });
});

describe("AC-SWP-09 the suggestion", () => {
  it("appears with one loose account when the employee's account must sign in again or ran out of quota — never for a security check, a pause or a cool-down", async () => {
    const { e } = await staff();
    acc("acc-b").lastActiveAt = T0 - MIN; // used before; acc-c never was, so it is picked first
    expect(h.svc.get(e.id)).toMatchObject({ suggestion: null, accountTrouble: null, status: "idle" });

    acc("acc-a").state = "needs_login";
    expect(h.svc.get(e.id)).toMatchObject({ status: "needs_account", accountTrouble: "needs_login", suggestion: { reason: "needs_login", accountId: "acc-c", alias: "Thử C" }, accountAlias: "Thử A" });
    acc("acc-a").state = "limit_reached";
    expect(h.svc.get(e.id).suggestion).toEqual({ reason: "limit_reached", accountId: "acc-c", alias: "Thử C" });

    for (const state of ["checkpoint", "paused", "cooling_down", "proxy_error", "takeover", "logging_in"] as const) {
      acc("acc-a").state = state;
      expect(h.svc.get(e.id), state).toMatchObject({ suggestion: null, accountTrouble: null });
    }
    // No loose account that is ready: the trouble is shown, there is nothing to suggest.
    acc("acc-a").state = "needs_login";
    acc("acc-b").state = "paused";
    acc("acc-c").state = "needs_login";
    expect(h.svc.get(e.id)).toMatchObject({ suggestion: null, accountTrouble: "needs_login", status: "needs_account" });
    // The suggestion is one call away from done.
    acc("acc-c").state = "ready";
    const s = h.svc.get(e.id).suggestion!;
    const sw = await h.svc.swap(e.id, s.accountId, { reason: s.reason });
    expect(sw).toMatchObject({ state: "done", reason: "needs_login", toAccountId: "acc-c" });
  });
});

describe("AC-SWP-10 automatic change of account", () => {
  it("is off by default: trouble on the account starts nothing", async () => {
    const { e } = await staff();
    acc("acc-a").state = "needs_login";
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(h.svc.get(e.id).accountId).toBe("acc-a");
  });

  it("switched on: picks the loose account by the rule and runs all seven steps in the employee's own mode", async () => {
    const { e, files } = await staff();
    h.svc.update(e.id, { autoSwap: true, swapMode: "clean" });
    seedDest("acc-c");
    acc("acc-b").lastActiveAt = T0 - MIN;
    h.now += 20 * MIN;
    acc("acc-a").state = "needs_login";
    fsOf("acc-a").faults.push({ route: "list", status: 401, times: 99 }); // signed out: it cannot be read one last time
    h.svc.tick();
    await h.svc.idle();
    const [sw] = h.svc.swaps(e.id);
    expect(sw).toMatchObject({ state: "done", step: 7, reason: "needs_login", mode: "clean", fromAccountId: "acc-a", toAccountId: "acc-c", written: 15, deleted: 2, sourceAgeMs: 20 * MIN });
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-c", status: "idle", suggestion: null });
    expect(restorableOn("acc-c")).toEqual([...files.keys()].sort());
    expect(fsOf("acc-b").calls).toEqual([]);
    h.svc.tick(); // nothing more to do
    await h.svc.idle();
    expect(h.svc.swaps(e.id)).toHaveLength(1);
  });

  it("out of quota triggers it too; a security check never does", async () => {
    const { e } = await staff();
    h.svc.update(e.id, { autoSwap: true });
    acc("acc-a").state = "checkpoint";
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)).toEqual([]);
    acc("acc-a").state = "limit_reached";
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)[0]).toMatchObject({ state: "done", reason: "limit_reached", mode: "merge" });
  });

  it("with no loose account the employee needs an account and the user is told once", async () => {
    const { e } = await staff();
    h.svc.update(e.id, { autoSwap: true });
    acc("acc-b").state = "paused";
    acc("acc-c").state = "needs_login";
    acc("acc-a").state = "needs_login";
    for (let i = 0; i < 3; i++) {
      h.svc.tick();
      await h.svc.idle();
    }
    expect(h.svc.swaps(e.id)).toEqual([]);
    expect(h.svc.get(e.id)).toMatchObject({ status: "needs_account", accountTrouble: "needs_login", suggestion: null });
    expect(h.notices).toEqual([{ kind: "info", title: "Nhân viên cần tài khoản", body: "Biên kịch: không còn tài khoản rời nào để thay", route: `/employees/${e.id}` }]);
    // A loose account turns up: the next pass moves the employee.
    acc("acc-b").state = "ready";
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.get(e.id).accountId).toBe("acc-b");
  });

  it("does not start again by itself after a change that failed: “Thử lại” or “Hoàn tác” is the user's call", async () => {
    const { e } = await staff();
    h.svc.update(e.id, { autoSwap: true });
    fsOf("acc-b").faults.push({ route: "write", status: 403, times: 999 });
    acc("acc-a").state = "limit_reached";
    acc("acc-c").state = "paused";
    for (let i = 0; i < 3; i++) {
      h.svc.tick();
      await h.svc.idle();
    }
    expect(h.svc.swaps(e.id).map((s) => s.state)).toEqual(["failed"]);
    expect(h.svc.get(e.id).accountId).toBe("acc-a");
  });

  it("never while a turn of the employee is running", async () => {
    const { e } = await staff();
    h.svc.update(e.id, { autoSwap: true });
    const t = h.store.insertTask({ employeeId: e.id, employeeName: e.name, employeeHandle: e.handle, title: "x", prompt: "x" }, h.now);
    h.store.updateTask(t.seq, { state: "running" }, h.now);
    acc("acc-a").state = "limit_reached";
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)).toEqual([]);
  });
});

describe("AC-SWP-11 history of account changes", () => {
  it("records when, from → to, the mode, the reason, the counts and the result, newest first", async () => {
    const { e } = await staff();
    seedDest();
    const first = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    h.now += 60 * MIN;
    const second = await h.svc.swap(e.id, "acc-c");
    const hist = h.svc.swaps(e.id);
    expect(hist.map((s) => s.id)).toEqual([second.id, first.id]);
    expect(hist[1]).toMatchObject({ startedAt: T0, endedAt: T0, fromAlias: "Thử A", toAlias: "Thử B", mode: "clean", reason: "manual", written: 15, deleted: 2, matched: 0, kept: 0, state: "done" });
    expect(hist[0]).toMatchObject({ startedAt: T0 + 60 * MIN, fromAlias: "Thử B", toAlias: "Thử C", mode: "merge", reason: "manual", written: 15, deleted: 0, state: "done" });
    expect(h.events.filter((x) => x.type === "employee.swap" && x.payload.state === "done").map((x) => x.payload.id)).toEqual([first.id, second.id]);
  });

  it("a change that was running when the app closed is marked failed at the step it had reached", async () => {
    const { e } = await staff();
    const row = h.store.insertSwap({ employeeId: e.id, fromAccountId: "acc-a", fromAlias: "Thử A", toAccountId: "acc-b", toAlias: "Thử B", mode: "merge", reason: "manual" }, h.now);
    h.store.updateSwap(row.id, { step: 4 });
    const svc = h.restart();
    svc.recover();
    expect(svc.swaps(e.id)[0]).toMatchObject({ id: row.id, state: "failed", step: 4, error: "App đã tắt khi đang đổi tài khoản" });
    expect(svc.get(e.id)).toMatchObject({ accountId: "acc-a", status: "idle" });
  });
});

describe("attaching an account and looking before the leap", () => {
  it("an employee without an account gets one through the same seven steps (reason: gắn tài khoản)", async () => {
    const { e, files } = await staff();
    await h.svc.detach(e.id);
    seedDest();
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw).toMatchObject({ state: "done", reason: "attach", fromAccountId: null, fromAlias: null, written: 15, kept: 2 });
    for (const [p, bytes] of files) expect(sha256Hex(fsOf("acc-b").get(p)!), p).toBe(sha256Hex(bytes));
    expect(h.svc.get(e.id)).toMatchObject({ accountId: "acc-b", status: "idle" });
  });

  it("the preview counts what the change will then do, deletes nothing and writes nothing", async () => {
    const { e } = await staff();
    seedDest();
    fsOf("acc-b").seed("IDENTITY.md", fsOf("acc-a").get("IDENTITY.md")!); // already identical
    const merge = await h.svc.previewSwap(e.id, "acc-b");
    expect(merge).toMatchObject({ toAccountId: "acc-b", toAlias: "Thử B", mode: "merge", written: 14, deleted: 0, matched: 1, kept: 2, deletePaths: [] });
    const clean = await h.svc.previewSwap(e.id, "acc-b", "clean");
    expect(clean).toMatchObject({ mode: "clean", written: 14, deleted: 2, matched: 1, kept: 0, deletePaths: ["memory/cu.md", "workspace/custom-skills/x/SKILL.md"] });
    expect(changes("acc-b")).toEqual([]);
    expect(h.store.listSnapshots(e.id, "account_backup")).toEqual([]);
    expect(h.held.size).toBe(0);
    const sw = await h.svc.swap(e.id, "acc-b", { mode: "clean" });
    expect(sw).toMatchObject({ state: "done", written: clean.written, deleted: clean.deleted, matched: clean.matched, kept: clean.kept });
  });
});
