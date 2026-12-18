import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { CommandError } from "../src/main/commandError";
import { job, seedAccounts, settle, textJob } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

// Build 4.0 P4 — the employee service on the real coordinator: what a change of account keeps away from the
// destination (AC-SWP-07), and what removing an account does to its employee (AC-EMP-06).

let h: StaffHarness;
let A: string, B: string;
beforeEach(async () => {
  h = makeStaffHarness();
  [A, B] = await seedAccounts(h, ["Thử A", "Thử B"]);
});
afterEach(async () => {
  await h.staff.idle().catch(() => undefined);
  h.close();
});

const fsOf = (id: string) => FakeHttpChannel.fsOf(id);
const acc = (id: string) => h.coord.accounts().find((a) => a.id === id)!;
const refused = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return e.code;
    throw e;
  }
  return "allowed";
};
function seed(id: string): void {
  fsOf(id).seed("SOUL.md", "Giọng của Biên kịch\n").seed("IDENTITY.md", "Tôi là Biên kịch\n").seed("memory/2026-12-04.md", "hôm nay viết ba cảnh\n").seed("workspace/custom-skills/viet/SKILL.md", "---\nname: Viết\n---\n");
}

describe("AC-SWP-07 an account held for an employee's profile", () => {
  it("gets no image or video job — pinned or automatic — until the hold is released; then the queue moves on", async () => {
    const hold = h.coord.holdForEmployee(B)!;
    expect(hold).not.toBeNull();
    expect(acc(B).profileLoading).toBe(true);
    expect(h.events.some((e) => e.type === "account" && (e.payload as { id: string; profileLoading?: boolean }).id === B && (e.payload as { profileLoading?: boolean }).profileLoading)).toBe(true);
    const [pinned] = h.coord.createJobs(textJob("Ghim vào tài khoản đang nạp hồ sơ", { accountPref: B }));
    const [video] = h.coord.createJobs(textJob("Một đoạn phim ngắn", { kind: "video", accountPref: B }));
    const autos = h.coord.createJobs(textJob("Tự chọn tài khoản", { repeat: 3 })).map((id) => id);
    await settle(h, 12);
    expect(job(h, pinned).state).toBe("queued");
    expect(job(h, video).state).toBe("queued");
    // Automatic work went to the other account only.
    for (const id of autos) expect(job(h, id).accountId === B).toBe(false);
    expect(h.adapters.get(B)?.calls.submit ?? 0).toBe(0);
    expect(h.gwCfg(B).sent ?? []).toHaveLength(0);

    hold.release();
    expect(acc(B).profileLoading).toBe(false);
    await settle(h, 40);
    expect(job(h, pinned).state).toBe("completed");
    expect(job(h, pinned).accountId).toBe(B);
    hold.release(); // a second release changes nothing
    expect(h.coord.holdForEmployee(B)).not.toBeNull();
  });

  it("is refused while the account is doing something, and nothing else starts on the account while it is held", async () => {
    // Running a job: no hold.
    h.gwCfg(A).completeMs = 60_000;
    h.fakeCfg(A).generateDelayMs = 60_000;
    const [busy] = h.coord.createJobs(textJob("Đang chạy", { accountPref: A }));
    for (let i = 0; i < 20 && job(h, busy).state === "queued"; i++) {
      h.coord.runScheduler();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(job(h, busy).state).not.toBe("queued");
    expect(h.coord.holdForEmployee(A)).toBeNull();
    expect(h.coord.holdForEmployee("acc-khong-co")).toBeNull();

    // Held: sign-in, takeover and a proxy change are refused; a second hold too.
    const hold = h.coord.holdForEmployee(B)!;
    expect(h.coord.holdForEmployee(B)).toBeNull();
    expect(refused(() => h.coord.openLogin(B))).toBe("busy");
    expect(refused(() => h.coord.takeoverStart(B, "now"))).toBe("busy");
    await expect(h.coord.setAccountProxy(B, h.repo.getAccount(A)!.proxyId!)).rejects.toMatchObject({ code: "busy" });
    expect(acc(B).state).toBe("ready");
    hold.release();
  });

  it("removing the held account aborts whatever holds it", async () => {
    const hold = h.coord.holdForEmployee(B)!;
    expect(hold.signal.aborted).toBe(false);
    await h.coord.removeAccount(B, true);
    expect(hold.signal.aborted).toBe(true);
    hold.release(); // the account is gone: nothing to give back, nothing thrown
    expect(h.coord.holdForEmployee(B)).toBeNull();
  });

  it("a change of account on the real coordinator: the destination is locked from the backup to the last read-back, and a job pinned to it runs only afterwards", async () => {
    seed(A);
    fsOf(B).seed("SOUL.md", "Giọng của đích\n").seed("memory/cu.md", "cũ\n");
    const e = await h.staff.createFromAccount({ name: "Biên kịch", accountId: A });
    const [pinned] = h.coord.createJobs(textJob("Ảnh ghim vào đích", { accountPref: B }));
    // Before the change the job has not been scheduled yet (nothing ran the scheduler).
    const seen: { locked: boolean; jobState: string; status: string }[] = [];
    h.wrapFiles = (id, ch) =>
      id !== B
        ? ch
        : (new Proxy(ch, {
            get(target, prop, recv) {
              if (prop === "profileFs")
                return async (op: string, args: Record<string, unknown>) => {
                  if (op === "write" && seen.length < 3) {
                    h.coord.runScheduler(); // the scheduler runs in the middle of the load
                    await new Promise((r) => setTimeout(r, 5));
                    seen.push({ locked: !!acc(B).profileLoading, jobState: job(h, pinned).state, status: h.staff.get(e.id).status });
                  }
                  return target.profileFs(op as never, args);
                };
              const v = Reflect.get(target, prop, recv);
              return typeof v === "function" ? v.bind(target) : v;
            },
          }) as unknown as HttpChannel);
    const sw = await h.staff.swap(e.id, B);
    expect(sw).toMatchObject({ state: "done", step: 7, written: 4, kept: 1 });
    expect(seen).toHaveLength(3);
    for (const s of seen) expect(s).toEqual({ locked: true, jobState: "queued", status: "swapping" });
    expect(acc(B).profileLoading).toBe(false);
    expect(h.staff.get(e.id)).toMatchObject({ accountId: B, status: "idle" });
    expect(fsOf(B).text("SOUL.md")).toBe("Giọng của Biên kịch\n");
    await settle(h, 40);
    expect(job(h, pinned).state).toBe("completed");
  });

  it("a destination that is running a job refuses the change with “busy” and is not touched", async () => {
    seed(A);
    const e = await h.staff.createFromAccount({ name: "Biên kịch", accountId: A });
    h.gwCfg(B).completeMs = 60_000;
    h.fakeCfg(B).generateDelayMs = 60_000;
    const [busy] = h.coord.createJobs(textJob("Đang chạy trên đích", { accountPref: B }));
    for (let i = 0; i < 20 && job(h, busy).state === "queued"; i++) {
      h.coord.runScheduler();
      await new Promise((r) => setTimeout(r, 5));
    }
    await expect(h.staff.swap(e.id, B)).rejects.toMatchObject({ code: expect.stringMatching(/busy|account/) });
    expect(fsOf(B).calls.filter((c) => c.route === "write" || c.route === "delete")).toEqual([]);
    expect(h.staff.swaps(e.id)).toEqual([]);
    expect(h.staff.get(e.id).accountId).toBe(A);
  });
});

describe("AC-EMP-06 removing the account of an employee from the app", () => {
  it("the employee keeps every file on this machine and needs an account; Muse is not written to", async () => {
    seed(A);
    const e = await h.staff.createFromAccount({ name: "Biên kịch", accountId: A });
    expect(h.staff.ownerOf(A)?.name).toBe("Biên kịch"); // what the question names
    const before = h.staff.files(e.id).map((f) => [f.path, f.sha256]);
    fsOf(A).calls.length = 0;
    expect(await h.coord.removeAccount(A, true)).toEqual({ removed: true });
    expect(h.staff.get(e.id)).toMatchObject({ accountId: null, accountAlias: null, status: "needs_account" });
    expect(h.staff.files(e.id).map((f) => [f.path, f.sha256])).toEqual(before);
    expect(h.staff.ownerOf(A)).toBeNull();
    expect(fsOf(A).calls.filter((c) => c.route === "write" || c.route === "delete")).toEqual([]);
    expect(h.events.some((x) => x.type === "employee" && (x.payload as { id: string }).id === e.id)).toBe(true);
    // The freed profile can be loaded onto another account.
    const sw = await h.staff.swap(e.id, B);
    expect(sw).toMatchObject({ state: "done", reason: "attach", fromAccountId: null });
  });

  it("removing the destination in the middle of a change fails the change; the employee stays where it was", async () => {
    seed(A);
    const e = await h.staff.createFromAccount({ name: "Biên kịch", accountId: A });
    let removed: Promise<unknown> | null = null;
    h.wrapFiles = (id, ch) =>
      id !== B
        ? ch
        : (new Proxy(ch, {
            get(target, prop, recv) {
              if (prop === "profileFs")
                return async (op: string, args: Record<string, unknown>) => {
                  if (op === "write" && !removed) removed = h.coord.removeAccount(B, true);
                  return target.profileFs(op as never, args);
                };
              const v = Reflect.get(target, prop, recv);
              return typeof v === "function" ? v.bind(target) : v;
            },
          }) as unknown as HttpChannel);
    const sw = await h.staff.swap(e.id, B);
    await removed;
    expect(sw.state).toBe("failed");
    expect(h.staff.get(e.id)).toMatchObject({ accountId: A, status: "idle" });
    expect(h.repo.getAccount(B)).toBeNull();
  });
});
