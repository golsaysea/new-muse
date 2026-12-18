import { describe, expect, it } from "vitest";
import { CommandError } from "../src/main/commandError";
import { ERROR_LABEL } from "../src/shared/jobMachine";
import type { Giver, Viewer } from "../src/main/employee/tasks";
import { CARRY_MAX, NEW_CONVERSATION_NOTE, SENT_NO_RESULT, taskEventText, type EmployeeView, type Task } from "../src/shared/employee";
import { acc, fails, flush, fsOf, h, jobAnswer, jobSet, MIN, seedProfile, T0, useEmployeeHarness } from "./employeeHarness";

// Build 4.0 P5 (spec §2.4) — tasks given to employees, with the test playing the coordinator and Muse: it sees every
// “Hỏi đáp” job the task service asks for and decides what becomes of it. The same rules on the real coordinator
// (sending, the real stop, the rotation) are in employee-tasks-coordinator.test.ts.

useEmployeeHarness();

async function staff(name = "Biên kịch", accountId = "acc-a"): Promise<EmployeeView> {
  seedProfile(accountId, name);
  const e = await h.svc.createFromAccount({ name, accountId });
  fsOf(accountId).calls.length = 0;
  return e;
}
const give = (employee: string, prompt: string, extra: { title?: string; by?: Giver; idempotencyKey?: string } = {}): Task => h.tasks.assign({ employee, prompt, ...extra });
const state = (code: string) => h.tasks.get(code).state;
const log = (code: string, opts: { showAccounts?: boolean } = {}) => h.tasks.detail(code).events.map((e) => taskEventText(e.kind, e.data, "vi", opts));
const lastJob = () => h.created[h.created.length - 1];
const KEY_A: Giver = { id: "key-a", label: "Agent Lịch" };
const KEY_B: Giver = { id: "key-b", label: "Agent Dựng" };
const viewer = (g: Giver, staffKey = false): Viewer => ({ keyId: g.id, staff: staffKey });

describe("AC-TSK-01 giving a task", () => {
  it("gets V-0001, V-0002… that never come back after a deletion; no title → the first line of the text, at most 80 characters", async () => {
    const e = await staff();
    const a = give(e.handle, "Viết ba cảnh mở đầu cho phim ngắn về chợ nổi\nDòng hai không vào tiêu đề");
    const b = give(e.id, "Tóm tắt kịch bản", { title: "  Tóm tắt   tập 1 " });
    expect([a.code, b.code]).toEqual(["V-0001", "V-0002"]);
    expect(a).toMatchObject({ title: "Viết ba cảnh mở đầu cho phim ngắn về chợ nổi", employeeId: e.id, employeeName: "Biên kịch", employeeHandle: "bien-kich", ownerId: null, turnCount: 1 });
    expect(b.title).toBe("Tóm tắt tập 1");
    const long = give(e.name, `${"chữ ".repeat(40)}\nphần sau`);
    expect([...long.title]).toHaveLength(80);
    expect(long.title.endsWith("…")).toBe(true);
    // Deleting an ended task frees nothing: the next one continues the count.
    h.tasks.cancel(long.code);
    h.tasks.remove(long.code);
    expect((await fails(() => h.tasks.get(long.code))).code).toBe("not_found");
    expect(give(e.handle, "Việc sau khi xoá").code).toBe("V-0004");
    expect(h.tasks.list().map((t) => t.code)).toEqual(["V-0004", "V-0002", "V-0001"]);
  });

  it("refuses an empty text, more than 32 000 characters, a title above 120 and an employee that does not exist — and makes nothing", async () => {
    const e = await staff();
    expect((await fails(() => give(e.handle, "   "))).code).toBe("validation");
    expect((await fails(() => give(e.handle, "a".repeat(32_001)))).code).toBe("validation");
    expect(give(e.handle, "a".repeat(32_000)).code).toBe("V-0001");
    expect((await fails(() => give(e.handle, "ổn", { title: "t".repeat(121) }))).code).toBe("validation");
    expect(give(e.handle, "ổn", { title: "t".repeat(120) }).code).toBe("V-0002");
    expect(await fails(() => give("khong-co-ai", "ổn"))).toMatchObject({ code: "not_found", message: "Không còn nhân viên này" });
    expect(h.tasks.list()).toHaveLength(2);
    expect((await fails(() => h.tasks.remove("V-0001"))).code).toBe("conflict"); // not ended: cannot be deleted
  });
});

describe("AC-TSK-02 an employee works on many tasks at once, in the order given", () => {
  it("starts every task right away while its account has room, each on the employee's own account; two employees do not share places", async () => {
    const a = await staff("Biên kịch", "acc-a");
    const b = await staff("Dựng phim", "acc-b");
    give(a.handle, "A một");
    give(a.handle, "A hai");
    give(b.handle, "B một");
    give(a.handle, "A ba");
    await flush();
    // All of A's tasks run side by side on A's account; B's runs on B's.
    expect(h.created.map((j) => [j.prompt, j.accountId])).toEqual([["A một", "acc-a"], ["A hai", "acc-a"], ["A ba", "acc-a"], ["B một", "acc-b"]]);
    expect(["V-0001", "V-0002", "V-0003", "V-0004"].map(state)).toEqual(["running", "running", "running", "running"]);
    expect(h.svc.get(a.id)).toMatchObject({ status: "working", openTasks: 3, runningTasks: 3, currentTask: { code: "V-0001", state: "running" } });
    // They end in any order, and each task takes its own answer.
    await jobAnswer(h.created[2].id, "A ba xong");
    await jobAnswer(h.created[0].id, "A một xong");
    expect(["V-0001", "V-0002", "V-0004"].map(state)).toEqual(["done", "running", "done"]);
    expect(h.svc.get(a.id)).toMatchObject({ status: "working", openTasks: 1, runningTasks: 1, currentTask: { code: "V-0002", state: "running" } });
    expect(h.tasks.detail("V-0004").turns[0].answer?.text).toBe("A ba xong");
    expect(h.tasks.detail("V-0001").turns[0].answer?.text).toBe("A một xong");
    await jobAnswer(h.created[1].id, "A hai xong");
    await jobAnswer(h.created[3].id, "B xong");
    expect(h.svc.get(a.id)).toMatchObject({ status: "idle", openTasks: 0, runningTasks: 0, currentTask: null });
    expect(h.created).toHaveLength(4); // one job per task, never a second one
  });

  it.each([1, 3, 10, 20])("runs at most %i at once when that is how many its account runs at once; the rest wait and start in the order given as places free up", async (limit) => {
    const e = await staff();
    acc("acc-a").maxConcurrent = limit;
    const total = limit + 3;
    const name = (i: number) => `Việc ${String(i).padStart(2, "0")}`;
    for (let i = 1; i <= total; i++) give(e.handle, name(i));
    await flush();
    expect(h.created.map((j) => j.prompt)).toEqual(Array.from({ length: limit }, (_, i) => name(i + 1)));
    expect(h.svc.get(e.id)).toMatchObject({ openTasks: total, runningTasks: limit });
    expect(h.tasks.list({ states: ["queued"], limit: 100 })).toHaveLength(3);
    // The task started last ends first: one place is free, and exactly the next task in line takes it.
    await jobAnswer(h.created[limit - 1].id, `xong ${name(limit)}`);
    expect(h.created.map((j) => j.prompt).slice(limit)).toEqual([name(limit + 1)]);
    expect(h.svc.get(e.id).runningTasks).toBe(limit);
    for (;;) {
      const live = h.created.find((j) => h.jobs.get(j.id)!.state !== "completed");
      if (!live) break;
      await jobAnswer(live.id, `xong ${live.prompt}`);
      expect(h.svc.get(e.id).runningTasks).toBeLessThanOrEqual(limit);
    }
    // Started strictly in the order given, every one on the employee's account, one job each, each with its own answer.
    expect(h.created.map((j) => j.prompt)).toEqual(Array.from({ length: total }, (_, i) => name(i + 1)));
    expect(new Set(h.created.map((j) => j.accountId))).toEqual(new Set(["acc-a"]));
    const all = h.tasks.list({ limit: 100 });
    expect(all).toHaveLength(total);
    for (const t of all) expect(h.tasks.detail(t.code), t.code).toMatchObject({ task: { state: "done", accountId: "acc-a" }, turns: [{ answer: { text: `xong ${t.prompt}` } }] });
  });

  it("the account's number is read on every pass: raised, more start at once; lowered, the running ones finish and nothing new starts until there is room", async () => {
    const e = await staff();
    acc("acc-a").maxConcurrent = 2;
    for (let i = 1; i <= 6; i++) give(e.handle, `Việc ${i}`);
    await flush();
    expect(h.svc.get(e.id).runningTasks).toBe(2);
    acc("acc-a").maxConcurrent = 4;
    h.tasks.tick();
    expect(h.created.map((j) => j.prompt)).toEqual(["Việc 1", "Việc 2", "Việc 3", "Việc 4"]);
    acc("acc-a").maxConcurrent = 1;
    await jobAnswer(h.created[0].id, "xong 1");
    await jobAnswer(h.created[1].id, "xong 2");
    await jobAnswer(h.created[2].id, "xong 3");
    // Three ended, one still runs: that is the one place — nothing new was started.
    expect(h.created).toHaveLength(4);
    expect(h.svc.get(e.id)).toMatchObject({ openTasks: 3, runningTasks: 1 });
    await jobAnswer(h.created[3].id, "xong 4");
    expect(h.created.map((j) => j.prompt).slice(4)).toEqual(["Việc 5"]);
  });

  it("a follow-up joins the end of the line: tasks given before it start first", async () => {
    const e = await staff();
    acc("acc-a").maxConcurrent = 1; // one place: the order of the line is all there is to see
    give(e.handle, "Việc một");
    await flush();
    await jobAnswer(lastJob().id, "xong một");
    give(e.handle, "Việc hai");
    await flush();
    give(e.handle, "Việc ba");
    h.now += MIN;
    h.tasks.reply("V-0001", "Nhắn tiếp cho việc một");
    await jobAnswer(lastJob().id, "xong hai");
    expect(lastJob().prompt).toBe("Việc ba");
    await jobAnswer(lastJob().id, "xong ba");
    expect(lastJob().prompt).toBe("Nhắn tiếp cho việc một");
  });

  it("a follow-up runs beside the employee's other tasks, in its own task's conversation", async () => {
    const e = await staff();
    give(e.handle, "Việc một");
    await flush();
    await jobAnswer(lastJob().id, "xong một", { conversationId: "mc_1" });
    give(e.handle, "Việc hai");
    await flush();
    h.tasks.reply("V-0001", "Nhắn tiếp cho việc một");
    await flush();
    expect(h.created.slice(1)).toMatchObject([
      { prompt: "Việc hai", accountId: "acc-a", conversationId: null },
      { prompt: "Nhắn tiếp cho việc một", accountId: "acc-a", conversationId: "mc_1" },
    ]);
    expect(["V-0001", "V-0002"].map(state)).toEqual(["running", "running"]);
  });
});

describe("AC-TSK-03 a turn is a “Hỏi đáp” job on the employee's own account", () => {
  it("is pinned to that account, and the answer text and the files Muse returned are read at the task", async () => {
    const e = await staff();
    const t = give(e.handle, "Viết lời bình 30 giây");
    await flush();
    expect(h.created).toEqual([{ id: lastJob().id, prompt: "Viết lời bình 30 giây", accountId: "acc-a", conversationId: null }]);
    await jobAnswer(lastJob().id, "Đây là lời bình…", { files: 2, conversationId: "mc_1" });
    const d = h.tasks.detail(t.code);
    expect(d.task).toMatchObject({ state: "done", accountId: "acc-a", conversationId: "mc_1", error: null, endedAt: h.now });
    expect(d.turns).toHaveLength(1);
    expect(d.turns[0]).toMatchObject({ no: 1, message: "Viết lời bình 30 giây", state: "done", accountId: "acc-a", carried: false, answer: { text: "Đây là lời bình…", truncated: false }, jobState: "completed" });
    expect(d.turns[0].files).toEqual([
      { id: `${lastJob().id}-f0`, name: "tep-1.md", mime: "text/markdown", bytes: 10, kind: "file" },
      { id: `${lastJob().id}-f1`, name: "tep-2.md", mime: "text/markdown", bytes: 11, kind: "file" },
    ]);
  });

  it("an answer Muse cut at 1 MiB says so", async () => {
    const e = await staff();
    const t = give(e.handle, "Viết thật dài");
    await flush();
    await jobAnswer(lastJob().id, "x".repeat(1024));
    await jobSet(lastJob().id, "completed", { resultTextTruncated: true });
    expect(h.tasks.detail(t.code).turns[0].answer).toEqual({ text: "x".repeat(1024), truncated: true, choices: [] });
  });
});

describe("AC-TSK-04 the task's log", () => {
  it("records, in order: given (by whom), started (on which account), sent, answered, backed up (how many files changed)", async () => {
    const e = await staff();
    const t = give(e.handle, "Viết cảnh một", { by: KEY_A });
    await flush();
    await jobAnswer(lastJob().id, "Cảnh một…", { files: 1 });
    // AC-PRF-06a — the backup after the turn: Muse wrote a memory file meanwhile.
    fsOf("acc-a").seed("memory/2026-12-05.md", "hôm nay viết cảnh một\n");
    h.now += 2_000;
    h.svc.tick();
    await h.svc.idle();
    expect(log(t.code)).toEqual(["Giao việc · Agent Lịch", "Đã bắt đầu trên tài khoản Thử A", "Đã gửi cho Muse", "Muse đã trả lời, kèm 1 tệp", "Đã sao lưu (1 tệp đổi)"]);
    // A key without the staff permission never learns the account's name (AC-API-03).
    expect(log(t.code, { showAccounts: false })[1]).toBe("Đã bắt đầu");
    expect(h.svc.files(e.id).some((f) => f.path === "memory/2026-12-05.md")).toBe(true);
  });

  it("records a failure with its reason, waiting for an account, the change of account (from → to), running on, and a cancellation", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc một");
    await flush();
    await jobSet(lastJob().id, "failed", { errorClass: "PROVIDER_ERROR", errorMessage: "Muse từ chối lượt gửi: nội dung không được phép" });
    expect(log(t.code)).toEqual(["Giao việc · Trong app", "Đã bắt đầu trên tài khoản Thử A", "Lỗi: Muse từ chối lượt gửi: nội dung không được phép"]);

    const u = give(e.handle, "Việc hai");
    acc("acc-a").state = "needs_login";
    await flush();
    expect(state(u.code)).toBe("waiting_account");
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw.state).toBe("done");
    await flush();
    expect(state(u.code)).toBe("running");
    h.tasks.cancel(u.code, { by: KEY_B });
    expect(log(u.code)).toEqual(["Giao việc · Trong app", "Chờ tài khoản: Tài khoản cần đăng nhập lại", "Đổi tài khoản: Thử A → Thử B", "Chạy tiếp", "Đã bắt đầu trên tài khoản Thử B", "Đã huỷ · Agent Dựng"]);
    expect(log(u.code, { showAccounts: false })[2]).toBe("Đã đổi tài khoản");
  });

  it("the employee is left without an account (taken away by hand): every task it still has says from which account; a finished one is not written to", async () => {
    const e = await staff();
    const done = give(e.handle, "Việc đã xong");
    await flush();
    await jobAnswer(lastJob().id, "Xong");
    const t = give(e.handle, "Việc chờ");
    acc("acc-a").state = "paused";
    await flush();
    expect(state(t.code)).toBe("waiting_account");
    await h.svc.detach(e.id);
    await flush();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "waiting_account", note: "Nhân viên chưa có tài khoản", error: null });
    expect(log(t.code)).toEqual(["Giao việc · Trong app", "Chờ tài khoản: Tài khoản đang tạm dừng", "Đổi tài khoản: Thử A → —"]);
    // A key without “Manage employees” learns that the employee has no account, not which account it was.
    expect(log(t.code, { showAccounts: false })[2]).toBe("Nhân viên không còn tài khoản");
    const ev = h.tasks.detail(t.code).events[2];
    expect(ev).toMatchObject({ kind: "account_changed", data: { from: "Thử A" } });
    expect(ev.data.to ?? null).toBeNull(); // no account to go to: that is what makes it a loss
    expect(taskEventText(ev.kind, ev.data, "en")).toBe("Account changed: Thử A → —");
    expect(taskEventText(ev.kind, ev.data, "en", { showAccounts: false })).toBe("The employee no longer has an account");
    // The finished task only got the note of the last backup taken before the account was let go.
    expect(h.tasks.detail(done.code).events.map((x) => x.kind)).toEqual(["assigned", "started", "sent", "answered", "synced"]);
    // Given an account again, the log goes on from “—”.
    await h.svc.swap(e.id, "acc-b");
    await flush();
    expect(log(t.code).slice(3)).toEqual(["Đổi tài khoản: — → Thử B", "Chạy tiếp", "Đã bắt đầu trên tài khoản Thử B"]);
  });

  it("the account was removed from the app: the same line; without the account's name the line still says the employee has none", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc chờ");
    acc("acc-a").state = "paused";
    await flush();
    h.svc.accountRemoved("acc-a", "Thử A");
    await flush();
    expect(log(t.code)).toEqual(["Giao việc · Trong app", "Chờ tài khoản: Tài khoản đang tạm dừng", "Đổi tài khoản: Thử A → —"]);
    expect(h.tasks.get(t.code).note).toBe("Nhân viên chưa có tài khoản");
    expect(taskEventText("account_changed", { from: null, to: null }, "vi")).toBe("Nhân viên không còn tài khoản");
  });
});

describe("AC-TSK-05 the account breaks before the turn is sent", () => {
  it.each([
    ["needs_login", "Tài khoản cần đăng nhập lại"],
    ["limit_reached", "Tài khoản đã hết lượt"],
    ["proxy_error", "Proxy của tài khoản đang lỗi"],
    ["paused", "Tài khoản đang tạm dừng"],
  ] as const)("%s → the task waits for an account (not an error) and runs by itself once the account works again", async (bad, reason) => {
    const e = await staff();
    acc("acc-a").state = bad;
    const t = give(e.handle, "Việc chờ");
    await flush();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "waiting_account", note: reason, error: null, endedAt: null });
    expect(h.created).toEqual([]);
    expect(h.svc.get(e.id)).toMatchObject({ openTasks: 1, currentTask: { code: t.code, state: "waiting_account" } });
    // Looking again changes nothing and writes no second line.
    h.tasks.tick();
    h.tasks.tick();
    expect(log(t.code)).toEqual(["Giao việc · Trong app", `Chờ tài khoản: ${reason}`]);
    acc("acc-a").state = "ready";
    h.tasks.onAccount();
    await flush();
    expect(state(t.code)).toBe("running");
    expect(h.created.map((j) => j.accountId)).toEqual(["acc-a"]);
    await jobAnswer(lastJob().id, "xong");
    expect(h.tasks.get(t.code)).toMatchObject({ state: "done", note: null });
    expect(log(t.code).slice(1, 4)).toEqual([`Chờ tài khoản: ${reason}`, "Chạy tiếp", "Đã bắt đầu trên tài khoản Thử A"]);
  });

  it("a turn already handed to the queue but not yet sent is taken back: the job is cancelled unsent, the task waits, and a new job is made later", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc một");
    give(e.handle, "Việc hai");
    await flush();
    const [first, second] = h.created.map((j) => j.id);
    await jobSet(first, "preparing", { accountId: "acc-a" });
    // The channel finds the account signed out: the coordinator puts the job back, unsent.
    acc("acc-a").state = "needs_login";
    await jobSet(first, "queued", { accountId: null });
    // Both turns were with the queue and neither had been sent: both are taken back.
    expect(h.stops).toEqual([{ id: first, stopRemote: false }, { id: second, stopRemote: false }]);
    expect([first, second].map((id) => h.jobs.get(id)!.state)).toEqual(["cancelled", "cancelled"]);
    expect(["V-0001", "V-0002"].map(state)).toEqual(["waiting_account", "waiting_account"]);
    expect(h.tasks.detail(t.code).turns).toMatchObject([{ no: 1, state: "queued", jobId: null, accountId: null }]);
    expect(h.tasks.get(t.code).error).toBeNull();
    acc("acc-a").state = "ready";
    h.tasks.tick();
    expect(h.created).toHaveLength(4);
    expect(h.created.slice(2)).toMatchObject([{ prompt: "Việc một", accountId: "acc-a" }, { prompt: "Việc hai", accountId: "acc-a" }]);
    expect(["V-0001", "V-0002"].map(state)).toEqual(["running", "running"]);
    expect(h.tasks.detail(t.code).turns).toHaveLength(1); // the same turn, not a second one
  });

  it("the turn's job was cancelled unsent because the account went away (removed from the app): the task waits — it was not cancelled by anyone", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc một");
    await flush();
    const first = lastJob().id;
    // Removing the account pauses it, cancels the turns only it may run, then takes it from the employee.
    acc("acc-a").state = "paused";
    h.jobs.set(first, { ...h.jobs.get(first)!, state: "cancelled" });
    h.tasks.onJob(h.jobs.get(first)!);
    await flush();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "waiting_account", note: "Tài khoản đang tạm dừng", error: null, jobId: null });
    expect(log(t.code).at(-1)).toBe("Chờ tài khoản: Tài khoản đang tạm dừng");
    expect(h.stops).toEqual([]); // the job was already stopped: nothing to stop a second time
    acc("acc-a").state = "ready";
    h.tasks.onAccount();
    await flush();
    expect(state(t.code)).toBe("running");
    expect(lastJob().id).not.toBe(first);
    expect(h.tasks.detail(t.code).turns).toHaveLength(1);
  });

  it("an employee without an account: the task waits until one is attached, then runs there", async () => {
    const e = h.svc.create({ name: "Chưa gắn" });
    await h.svc.writeFile(e.id, "SOUL.md", new TextEncoder().encode("giọng"));
    const t = give(e.handle, "Việc đầu");
    await flush();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "waiting_account", note: "Nhân viên chưa có tài khoản" });
    await h.svc.swap(e.id, "acc-c");
    await flush();
    expect(state(t.code)).toBe("running");
    expect(lastJob().accountId).toBe("acc-c");
  });

  it("a security check or a hand-driven account also parks the task, with its own reason", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    acc("acc-a").state = "checkpoint";
    await flush();
    expect(h.tasks.get(t.code).note).toBe("Muse yêu cầu kiểm tra bảo mật trên tài khoản");
    acc("acc-a").state = "takeover";
    h.tasks.tick();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "waiting_account", note: "Tài khoản đang được điều khiển bằng tay" });
    expect(log(t.code)).toHaveLength(2); // the reason changed; the task did not start waiting a second time
  });
});

describe("AC-TSK-06 sent, but the result could not be fetched", () => {
  const sentNoResult = async () => {
    const e = await staff();
    const t = give(e.handle, "Viết cảnh hai");
    await flush();
    const id = lastJob().id;
    await jobSet(id, "preparing", { accountId: "acc-a" });
    await jobSet(id, "submitting", { submitIntentAt: h.now });
    // The coordinator's own reconciling could not prove what happened: the job needs a look.
    await jobSet(id, "needs_review", { errorClass: "AMBIGUOUS_SUBMIT", errorMessage: "Chưa xác minh được Muse đã nhận lượt này — kênh trực tiếp lỗi" });
    return { e, t, id };
  };

  it("fails with exactly “Đã gửi nhưng chưa lấy được kết quả” and is never sent again by the app — not on later passes, not after a change of account", async () => {
    const { e, t } = await sentNoResult();
    expect(SENT_NO_RESULT).toBe("Đã gửi nhưng chưa lấy được kết quả");
    expect(h.tasks.get(t.code)).toMatchObject({ state: "failed", error: SENT_NO_RESULT });
    expect(log(t.code).at(-1)).toBe("Lỗi: Đã gửi nhưng chưa lấy được kết quả");
    for (let i = 0; i < 5; i++) {
      h.now += MIN;
      h.tasks.tick();
      await flush();
    }
    acc("acc-a").state = "limit_reached";
    const sw = await h.svc.swap(e.id, "acc-b");
    expect(sw.state).toBe("done");
    await flush();
    h.tasks.tick();
    expect(h.created).toHaveLength(1);
    expect(state(t.code)).toBe("failed");
  });

  it("“Chạy lại” — asked for by a person or an agent — sends the same message once more as a new turn", async () => {
    const { t } = await sentNoResult();
    const again = h.tasks.rerun(t.code, { by: KEY_A });
    expect(again).toMatchObject({ state: "queued", error: null, turnCount: 2 });
    await flush();
    expect(h.created).toHaveLength(2);
    expect(lastJob()).toMatchObject({ prompt: "Viết cảnh hai", accountId: "acc-a" });
    await jobAnswer(lastJob().id, "Cảnh hai…");
    expect(state(t.code)).toBe("done");
    expect(log(t.code)).toContain("Chạy lại · Agent Lịch");
    expect(h.tasks.detail(t.code).turns.map((x) => x.state)).toEqual(["failed", "done"]);
    expect((await fails(() => h.tasks.rerun(t.code))).code).toBe("conflict"); // a finished task is not run again, it is replied to
  });

  it("the answer turns up after all (picked up from Muse in the queue): the task is done with it, and nothing was sent for that", async () => {
    const { t, id } = await sentNoResult();
    await jobSet(id, "downloading");
    await jobSet(id, "completed", { resultText: "Cảnh hai (lấy lại từ Muse)", conversationId: "mc_late" });
    expect(h.tasks.get(t.code)).toMatchObject({ state: "done", error: null, conversationId: "mc_late" });
    expect(h.tasks.detail(t.code).turns[0].answer?.text).toBe("Cảnh hai (lấy lại từ Muse)");
    expect(h.created).toHaveLength(1);
  });

  it("a given-up turn that is being worked on again from the queue holds one of the employee's places", async () => {
    const { e, id } = await sentNoResult();
    acc("acc-a").maxConcurrent = 1;
    await jobSet(id, "queued", { submitIntentAt: null }); // “Gửi lại” in the queue
    give(e.handle, "Việc kế");
    await flush();
    expect(h.created).toHaveLength(1); // the only place is taken: the next task waits
    await jobSet(id, "completed", { resultText: "xong", conversationId: "mc_x" });
    expect(h.created).toHaveLength(2);
    expect(lastJob().prompt).toBe("Việc kế");
  });

  it("with room for more, the next task runs beside a given-up turn that is being worked on again", async () => {
    const { e, id } = await sentNoResult();
    acc("acc-a").maxConcurrent = 2;
    await jobSet(id, "queued", { submitIntentAt: null });
    give(e.handle, "Việc kế");
    give(e.handle, "Việc sau nữa");
    await flush();
    // Two places: the late turn has one, “Việc kế” the other; the third waits.
    expect(h.created.map((j) => j.prompt)).toEqual(["Viết cảnh hai", "Việc kế"]);
    expect(state("V-0003")).toBe("queued");
    await jobSet(id, "completed", { resultText: "xong", conversationId: "mc_x" });
    expect(lastJob().prompt).toBe("Việc sau nữa");
  });

  it("a turn Muse answered with a failure, or one that failed before it was sent, fails with that reason", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    await jobSet(lastJob().id, "failed", { errorClass: "CONTENT_REFUSED", errorMessage: null });
    expect(h.tasks.get(t.code)).toMatchObject({ state: "failed", error: ERROR_LABEL.CONTENT_REFUSED });
    expect(h.tasks.get(t.code).error).not.toBe(SENT_NO_RESULT);
    // A failure the queue gave no reason for still says something.
    const u = give(e.handle, "Việc hai");
    await flush();
    await jobSet(lastJob().id, "failed", { errorClass: null, errorMessage: null });
    expect(h.tasks.get(u.code)).toMatchObject({ state: "failed", error: "Lượt chạy bị lỗi không rõ nguyên nhân" });
  });
});

describe("AC-TSK-07 the same request made twice", () => {
  it("returns the same task for the same key and request; the same key with another request is refused; another caller's key is its own", async () => {
    const e = await staff();
    const first = give(e.handle, "Viết cảnh ba", { by: KEY_A, idempotencyKey: "k-1", title: "Cảnh ba" });
    const second = give(e.handle, "Viết cảnh ba", { by: KEY_A, idempotencyKey: "k-1", title: "Cảnh ba" });
    expect(second.code).toBe(first.code);
    expect(h.tasks.list()).toHaveLength(1);
    await flush();
    expect(h.created).toHaveLength(1);
    // Even after the task ended the key still answers with it.
    await jobAnswer(lastJob().id, "xong");
    expect(give(e.handle, "Viết cảnh ba", { by: KEY_A, idempotencyKey: "k-1", title: "Cảnh ba" })).toMatchObject({ code: first.code, state: "done" });
    for (const other of [{ prompt: "Viết cảnh bốn", title: "Cảnh ba" }, { prompt: "Viết cảnh ba", title: "Cảnh khác" }]) {
      expect(await fails(() => give(e.handle, other.prompt, { by: KEY_A, idempotencyKey: "k-1", title: other.title }))).toMatchObject({ code: "idempotency_conflict" });
    }
    const b = await staff("Dựng phim", "acc-b");
    expect((await fails(() => give(b.handle, "Viết cảnh ba", { by: KEY_A, idempotencyKey: "k-1", title: "Cảnh ba" }))).code).toBe("idempotency_conflict");
    expect(give(e.handle, "Viết cảnh ba", { by: KEY_B, idempotencyKey: "k-1", title: "Cảnh ba" }).code).toBe("V-0002");
    expect(give(e.handle, "Viết cảnh ba", { idempotencyKey: "k-1", title: "Cảnh ba" }).code).toBe("V-0003"); // in the app
    expect(give(e.handle, "Viết cảnh ba", { by: KEY_A }).code).toBe("V-0004"); // no key: always a new task
    expect(h.tasks.list()).toHaveLength(4);
  });
});

describe("AC-TSK-08 a further message for a finished task", () => {
  it("continues the same conversation while the task is still on the account that ran it", async () => {
    const e = await staff();
    const t = give(e.handle, "Viết dàn ý ba hồi");
    await flush();
    await jobAnswer(lastJob().id, "Hồi một… hồi hai… hồi ba…", { conversationId: "mc_dan_y" });
    const r = h.tasks.reply(t.code, "Rút gọn hồi hai", { by: KEY_A });
    expect(r).toMatchObject({ state: "queued", turnCount: 2, endedAt: null });
    await flush();
    expect(lastJob()).toMatchObject({ prompt: "Rút gọn hồi hai", accountId: "acc-a", conversationId: "mc_dan_y" });
    await jobAnswer(lastJob().id, "Hồi hai gọn…");
    const d = h.tasks.detail(t.code);
    expect(d.turns.map((x) => [x.no, x.message, x.state, x.carried])).toEqual([[1, "Viết dàn ý ba hồi", "done", false], [2, "Rút gọn hồi hai", "done", false]]);
    expect(d.task.conversationId).toBe("mc_dan_y");
    expect(log(t.code)).not.toContain(NEW_CONVERSATION_NOTE);
    expect(log(t.code)).toContain("Nhắn tiếp · Agent Lịch");
  });

  it("after the employee moved to another account: a new conversation that starts with the app's own summary (request + latest answer, at most 6 000 characters), and the log says why", async () => {
    const e = await staff();
    const t = give(e.handle, "Viết dàn ý ba hồi cho phim về chợ nổi");
    await flush();
    await jobAnswer(lastJob().id, `Hồi một: bình minh trên sông. ${"chi tiết ".repeat(2000)}`, { conversationId: "mc_dan_y" });
    expect((await h.svc.swap(e.id, "acc-b")).state).toBe("done");
    h.tasks.reply(t.code, "Viết tiếp hồi hai");
    await flush();
    const job = lastJob();
    expect(job).toMatchObject({ accountId: "acc-b", conversationId: null });
    expect(job.prompt.endsWith("Viết tiếp hồi hai")).toBe(true);
    expect(job.prompt).toContain("Original request:\nViết dàn ý ba hồi cho phim về chợ nổi");
    expect(job.prompt).toContain("Latest answer:\nHồi một: bình minh trên sông.");
    const summary = job.prompt.slice(0, job.prompt.length - "Viết tiếp hồi hai".length);
    expect([...summary].length).toBeLessThanOrEqual(CARRY_MAX + 400); // the summary itself is capped at 6 000; the rest is the frame
    expect(h.tasks.detail(t.code).turns[1]).toMatchObject({ carried: true, accountId: "acc-b", message: "Viết tiếp hồi hai" });
    expect(log(t.code)).toContain("Tiếp tục ở hội thoại mới vì đã đổi tài khoản");
    await jobAnswer(job.id, "Hồi hai…", { conversationId: "mc_moi" });
    expect(h.tasks.get(t.code)).toMatchObject({ state: "done", accountId: "acc-b", conversationId: "mc_moi" });
    // The next message continues the new conversation on the new account.
    h.tasks.reply(t.code, "Viết tiếp hồi ba");
    await flush();
    expect(lastJob()).toMatchObject({ prompt: "Viết tiếp hồi ba", accountId: "acc-b", conversationId: "mc_moi" });
  });

  it("a conversation that can no longer be continued falls back to a new one with the summary", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc gốc");
    await flush();
    await jobAnswer(lastJob().id, "Trả lời gốc", { conversationId: "mc_mat" });
    h.createFails = new CommandError("Không tìm thấy hội thoại", "not_found");
    h.tasks.reply(t.code, "Tiếp");
    await flush();
    expect(lastJob().conversationId).toBeNull();
    expect(lastJob().prompt).toContain("Latest answer:\nTrả lời gốc");
    expect(state(t.code)).toBe("running");
  });

  it("only a finished task takes a further message; an empty message and a deleted employee are refused", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    expect((await fails(() => h.tasks.reply(t.code, "sớm quá"))).code).toBe("conflict");
    await flush();
    await jobAnswer(lastJob().id, "xong");
    expect((await fails(() => h.tasks.reply(t.code, "  "))).code).toBe("validation");
    h.svc.remove(e.id, e.name);
    expect(await fails(() => h.tasks.reply(t.code, "còn ai không"))).toMatchObject({ code: "conflict", message: "Nhân viên của việc này đã bị xoá" });
    expect(h.tasks.get(t.code)).toMatchObject({ state: "done", employeeName: "Biên kịch" });
  });
});

describe("AC-TSK-09 cancelling", () => {
  it("a waiting task is cancelled at once and never sent; a finished one cannot be cancelled", async () => {
    const e = await staff();
    acc("acc-a").maxConcurrent = 1; // one place, so the second task waits its turn
    give(e.handle, "Việc một");
    const second = give(e.handle, "Việc hai");
    await flush();
    expect(h.tasks.cancel(second.code)).toMatchObject({ state: "cancelled", endedAt: h.now });
    const first = h.created[0].id;
    await jobSet(first, "preparing", { accountId: "acc-a" });
    await jobSet(first, "submitting", { submitIntentAt: h.now });
    // The account is paused once the first turn is with Muse: that turn is followed to its end, the next one waits.
    acc("acc-a").state = "paused";
    const parked = give(e.handle, "Việc ba");
    await jobSet(first, "submitted", { acceptedAt: h.now });
    await jobSet(first, "completed", { resultText: "xong một", conversationId: "mc_1" });
    expect(state(parked.code)).toBe("waiting_account");
    expect(h.tasks.cancel(parked.code).state).toBe("cancelled");
    expect(h.created).toHaveLength(1);
    expect(h.stops).toEqual([]);
    for (const code of ["V-0001", "V-0002", "V-0003"]) expect(await fails(() => h.tasks.cancel(code)), code).toMatchObject({ code: "conflict", message: "Việc đã kết thúc nên không huỷ được" });
  });

  it("a running task stops being waited for here and Muse is told to stop the turn", async () => {
    const e = await staff();
    acc("acc-a").maxConcurrent = 1;
    const t = give(e.handle, "Việc dài");
    give(e.handle, "Việc sau");
    await flush();
    const id = lastJob().id;
    await jobSet(id, "preparing", { accountId: "acc-a" });
    await jobSet(id, "submitting", { submitIntentAt: h.now });
    await jobSet(id, "submitted", { acceptedAt: h.now });
    await jobSet(id, "generating");
    expect(h.tasks.cancel(t.code)).toMatchObject({ state: "cancelled" });
    expect(h.stops).toEqual([{ id, stopRemote: true }]);
    expect(h.jobs.get(id)!.state).toBe("cancelled");
    expect(h.tasks.detail(t.code).turns[0].state).toBe("cancelled");
    await flush();
    // Its place is free again: the next task starts.
    expect(lastJob().prompt).toBe("Việc sau");
    expect(state("V-0002")).toBe("running");
  });

  it("cancelled in the very moment of sending: the task is cancelled now and the turn is stopped as soon as Muse has it", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const id = lastJob().id;
    await jobSet(id, "preparing", { accountId: "acc-a" });
    await jobSet(id, "submitting", { submitIntentAt: h.now });
    expect(h.tasks.cancel(t.code).state).toBe("cancelled");
    expect(h.stops).toEqual([]); // the send itself cannot be interrupted
    await jobSet(id, "submitted", { acceptedAt: h.now });
    expect(h.stops).toEqual([{ id, stopRemote: true }]);
    expect(state(t.code)).toBe("cancelled");
  });

  it("cancelled during the send, and the send fell back to waiting: the job is stopped there and never sent after all", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const id = lastJob().id;
    await jobSet(id, "preparing", { accountId: "acc-a" });
    await jobSet(id, "submitting"); // on its way out, nothing written yet
    expect(h.tasks.cancel(t.code).state).toBe("cancelled");
    expect(h.stops).toEqual([]);
    // The channel was not ready: the coordinator puts the job back to try again later.
    await jobSet(id, "retry_wait", { accountId: null });
    expect(h.stops.map((s) => s.id)).toEqual([id]);
    expect(h.jobs.get(id)!.state).toBe("cancelled");
    expect(state(t.code)).toBe("cancelled");
    // Nothing reached Muse, so no backup after a turn is due.
    const syncedAt = h.svc.get(e.id).syncedAt;
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.get(e.id).syncedAt).toBe(syncedAt);
  });

  it("cancelled during the send, and the answer came anyway: nothing is stopped, the task stays cancelled, and the backup after a turn is due", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const id = lastJob().id;
    await jobSet(id, "submitting", { submitIntentAt: h.now, accountId: "acc-a" });
    h.tasks.cancel(t.code);
    await jobSet(id, "downloading", { acceptedAt: h.now });
    await jobSet(id, "completed", { resultText: "trả lời đến sau khi huỷ" });
    expect(h.stops).toEqual([]);
    expect(state(t.code)).toBe("cancelled");
    const syncedAt = h.svc.get(e.id).syncedAt!;
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.get(e.id).syncedAt).toBeGreaterThan(syncedAt);
  });

  it("deleting the employee cancels its waiting tasks: the window and whoever waits for them are told", async () => {
    const e = await staff();
    acc("acc-a").state = "paused";
    const t = give(e.handle, "Việc chờ");
    await flush();
    expect(state(t.code)).toBe("waiting_account");
    const waiting = h.tasks.wait(t.code, 60_000);
    h.svc.remove(e.id, e.name);
    expect((await waiting).state).toBe("cancelled");
    expect(h.events.filter((ev) => ev.type === "task").at(-1)!.payload).toMatchObject({ code: t.code, state: "cancelled", error: "Nhân viên đã bị xoá" });
    expect(h.tasks.detail(t.code).turns).toMatchObject([{ state: "cancelled" }]);
    // The history stays readable; nothing more can be asked of the task.
    expect((await fails(() => h.tasks.rerun(t.code))).code).toBe("conflict");
    h.tasks.tick();
    expect(h.created).toEqual([]);
  });

  it("a job cancelled in the queue cancels its task", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    await jobSet(lastJob().id, "cancelled");
    expect(state(t.code)).toBe("cancelled");
    expect(log(t.code).at(-1)).toBe("Đã huỷ · Trong app");
    expect(h.tasks.rerun(t.code).state).toBe("queued");
  });
});

describe("AC-TSK-10 closing and opening the app", () => {
  it("waiting tasks are still there and run on; a task that was running is matched with its job again and nothing is sent twice", async () => {
    const e = await staff();
    acc("acc-a").maxConcurrent = 1;
    const running = give(e.handle, "Đang chạy lúc tắt");
    const queued = give(e.handle, "Đang chờ lúc tắt");
    const b = await staff("Dựng phim", "acc-b");
    acc("acc-b").state = "needs_login";
    const parked = give(b.handle, "Chờ tài khoản lúc tắt");
    await flush();
    const id = h.created[0].id;
    await jobSet(id, "preparing", { accountId: "acc-a" });
    await jobSet(id, "submitting", { submitIntentAt: h.now });
    await jobSet(id, "submitted", { acceptedAt: h.now });

    // — the app closes and opens again: new services on the same store; the coordinator keeps following the job —
    h.restart();
    h.tasks.recover();
    await flush();
    expect([running.code, queued.code, parked.code].map(state)).toEqual(["running", "queued", "waiting_account"]);
    expect(h.created).toHaveLength(1);
    await jobSet(id, "generating");
    await jobSet(id, "completed", { resultText: "xong sau khi mở lại", conversationId: "mc_r" });
    expect(state(running.code)).toBe("done");
    expect(log(running.code).filter((l) => l === "Đã gửi cho Muse")).toHaveLength(1);
    expect(h.created.map((j) => j.prompt)).toEqual(["Đang chạy lúc tắt", "Đang chờ lúc tắt"]);
    acc("acc-b").state = "ready";
    h.tasks.tick();
    expect(state(parked.code)).toBe("running");
  });

  it("several tasks that were running at once are each matched with their own job again; none is sent a second time", async () => {
    const e = await staff();
    const ts = [1, 2, 3].map((i) => give(e.handle, `Song song ${i}`));
    await flush();
    for (const j of h.created) {
      await jobSet(j.id, "preparing", { accountId: "acc-a" });
      await jobSet(j.id, "submitting", { submitIntentAt: h.now });
      await jobSet(j.id, "submitted", { acceptedAt: h.now });
    }
    h.restart();
    h.tasks.recover();
    await flush();
    expect(ts.map((t) => state(t.code))).toEqual(["running", "running", "running"]);
    expect(h.created).toHaveLength(3);
    await jobSet(h.created[1].id, "completed", { resultText: "xong hai", conversationId: "mc_2" });
    expect(ts.map((t) => state(t.code))).toEqual(["running", "done", "running"]);
    expect(h.tasks.detail(ts[1].code).turns[0].answer?.text).toBe("xong hai");
    for (const t of ts) expect(log(t.code).filter((l) => l === "Đã gửi cho Muse"), t.code).toHaveLength(1);
    expect(h.created).toHaveLength(3);
  });

  it("the app closed between marking a task and making its job: nothing was sent, the task simply waits its turn again", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    h.store.updateTask(t.seq, { state: "running" }, h.now); // as the store would look after such a crash
    h.restart();
    h.tasks.recover();
    await flush();
    expect(h.created).toHaveLength(1);
    expect(state(t.code)).toBe("running");
    expect(h.tasks.detail(t.code).turns).toHaveLength(1);
  });

  it("a running task whose job the reconciling gave up on while the app was closed fails as “sent, no result” and is not sent again", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const id = lastJob().id;
    h.jobs.set(id, { ...h.jobs.get(id)!, state: "needs_review", submitIntentAt: h.now, errorClass: "AMBIGUOUS_SUBMIT" } as never);
    h.restart();
    h.tasks.recover();
    expect(h.tasks.get(t.code)).toMatchObject({ state: "failed", error: SENT_NO_RESULT });
    expect(h.created).toHaveLength(1);
  });
});

describe("AC-TSK-11 who sees which task", () => {
  it("a key sees only the tasks it gave; a staff key and the app see all; another key's code is the same “not found” as a code that does not exist", async () => {
    const e = await staff();
    const a = give(e.handle, "Của A", { by: KEY_A });
    const b = give(e.handle, "Của B", { by: KEY_B });
    const app = give(e.handle, "Trong app");
    expect(h.tasks.list({}, viewer(KEY_A)).map((t) => t.code)).toEqual([a.code]);
    expect(h.tasks.list({}, viewer(KEY_B)).map((t) => t.code)).toEqual([b.code]);
    expect(h.tasks.list({}, viewer(KEY_A, true)).map((t) => t.code)).toEqual([app.code, b.code, a.code]);
    expect(h.tasks.list().map((t) => t.code)).toEqual([app.code, b.code, a.code]);
    expect(h.tasks.get(a.code, viewer(KEY_A)).code).toBe(a.code);
    const foreign = await fails(() => h.tasks.get(b.code, viewer(KEY_A)));
    const missing = await fails(() => h.tasks.get("V-9999", viewer(KEY_A)));
    expect([foreign.code, foreign.message]).toEqual([missing.code, missing.message]);
    expect(foreign.code).toBe("not_found");
    // The same wall for every action, not only for reading.
    for (const act of [() => h.tasks.detail(b.code, viewer(KEY_A)), () => h.tasks.cancel(b.code, { viewer: viewer(KEY_A) }), () => h.tasks.reply(b.code, "x", { viewer: viewer(KEY_A) }), () => h.tasks.rerun(b.code, { viewer: viewer(KEY_A) }), () => h.tasks.remove(b.code, viewer(KEY_A)), () => h.tasks.wait(b.code, 10, viewer(KEY_A))]) {
      expect((await fails(act)).code).toBe("not_found");
    }
    expect(state(b.code)).not.toBe("cancelled");
    expect((await fails(() => h.tasks.get(app.code, viewer(KEY_A)))).code).toBe("not_found");
    expect(h.tasks.cancel(b.code, { viewer: viewer(KEY_A, true) }).state).toBe("cancelled"); // staff may act on any task
    for (const bad of ["", "V-", "V-0", "7", null, undefined, {}]) expect((await fails(() => h.tasks.get(bad))).code).toBe("not_found");
    expect(h.tasks.get("v-1").code).toBe("V-0001");
  });

  it("lists by employee, by state and in pages, newest first", async () => {
    const a = await staff("Biên kịch", "acc-a");
    const b = await staff("Dựng phim", "acc-b");
    for (let i = 0; i < 5; i++) give(i % 2 ? b.handle : a.handle, `Việc ${i + 1}`);
    await flush();
    expect(h.tasks.list({ employee: a.handle }).map((t) => t.code)).toEqual(["V-0005", "V-0003", "V-0001"]);
    expect(h.tasks.list({ employee: b.id, states: ["running"] }).map((t) => t.code)).toEqual(["V-0004", "V-0002"]);
    expect(h.tasks.list({ limit: 2 }).map((t) => t.code)).toEqual(["V-0005", "V-0004"]);
    expect(h.tasks.list({ limit: 2, before: "V-0004" }).map((t) => t.code)).toEqual(["V-0003", "V-0002"]);
    expect(h.tasks.list({ employee: "khong-co" })).toEqual([]);
  });
});

describe("AC-TSK-12 waiting for the result", () => {
  it("answers at once for an ended task, as soon as a running one ends, and with the current state when the time is up", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const started = Date.now();
    const timedOut = await h.tasks.wait(t.code, 40);
    expect(timedOut.state).toBe("running");
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);

    const waiting = h.tasks.wait(t.code, 5_000);
    const t0 = Date.now();
    await jobAnswer(lastJob().id, "xong");
    expect((await waiting).state).toBe("done");
    expect(Date.now() - t0).toBeLessThan(1_000);

    const again = Date.now();
    expect((await h.tasks.wait(t.code, 5_000)).state).toBe("done");
    expect(Date.now() - again).toBeLessThan(200);
  });

  it("several callers waiting for one task all get it; a cancellation ends the wait too", async () => {
    const e = await staff();
    const t = give(e.handle, "Việc");
    await flush();
    const waits = [h.tasks.wait(t.code, 5_000), h.tasks.wait(t.code, 5_000), h.tasks.wait(t.code, 5_000)];
    h.tasks.cancel(t.code);
    expect((await Promise.all(waits)).map((x) => x.state)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });
});

describe("AC-SWP-07 no turn of the employee is sent while it changes account", () => {
  it("a task given during the change waits, and runs on the new account once the change is done", async () => {
    const e = await staff();
    const moving = h.svc.swap(e.id, "acc-b");
    expect(h.svc.isSwapping(e.id)).toBe(true);
    const t = give(e.handle, "Việc giao giữa lúc đổi");
    await flush();
    h.tasks.tick();
    expect(h.created).toEqual([]);
    expect(state(t.code)).toBe("queued");
    expect((await moving).state).toBe("done");
    await flush();
    expect(h.created).toHaveLength(1);
    expect(lastJob()).toMatchObject({ accountId: "acc-b", conversationId: null, prompt: "Việc giao giữa lúc đổi" });
    expect(log(t.code)).toEqual(["Giao việc · Trong app", "Đổi tài khoản: Thử A → Thử B", "Đã bắt đầu trên tài khoản Thử B"]);
  });

  it("a change of account does not start while a turn runs, and the automatic change waits for the turn too", async () => {
    const e = await staff();
    h.svc.update(e.id, { autoSwap: true });
    give(e.handle, "Việc");
    await flush();
    expect(await fails(h.svc.swap(e.id, "acc-b"))).toMatchObject({ code: "busy", message: "Nhân viên đang làm việc — chờ các việc đang chạy xong hoặc huỷ chúng trước" });
    acc("acc-a").state = "limit_reached"; // runs out in the middle of the turn (it was already sent)
    await jobSet(lastJob().id, "submitting", { submitIntentAt: h.now, accountId: "acc-a" });
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)).toEqual([]);
    await jobSet(lastJob().id, "submitted", { acceptedAt: h.now });
    await jobSet(lastJob().id, "completed", { resultText: "xong", conversationId: "mc_1" });
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.swaps(e.id)[0]).toMatchObject({ state: "done", reason: "limit_reached", toAccountId: "acc-b" });
  });
});

describe("AC-PRF-06a the backup after a turn", () => {
  it("starts within 60 seconds after a turn of the employee's task ends — answered, failed after sending, or stopped after sending", async () => {
    const e = await staff();
    const before = h.svc.get(e.id).syncedAt;
    give(e.handle, "Việc một");
    await flush();
    await jobAnswer(lastJob().id, "xong");
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    const afterFirst = h.svc.get(e.id).syncedAt!;
    expect(afterFirst).toBeGreaterThan(before!);
    expect(afterFirst - T0).toBeLessThanOrEqual(60_000);

    const t2 = give(e.handle, "Việc hai");
    await flush();
    await jobSet(lastJob().id, "submitting", { submitIntentAt: h.now, accountId: "acc-a" });
    await jobSet(lastJob().id, "submitted", { acceptedAt: h.now });
    h.tasks.cancel(t2.code);
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.get(e.id).syncedAt).toBeGreaterThan(afterFirst);
    const afterSecond = h.svc.get(e.id).syncedAt!;

    // A turn that never reached Muse changed nothing there: no backup is asked for.
    const t3 = give(e.handle, "Việc ba");
    await flush();
    h.tasks.cancel(t3.code);
    h.now += 30_000;
    h.svc.tick();
    await h.svc.idle();
    expect(h.svc.get(e.id).syncedAt).toBe(afterSecond);
  });
});
