import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { CommandError } from "../src/main/commandError";
import { SENT_NO_RESULT, TASK_ENDED, type Task } from "../src/shared/employee";
import { NO_LOOSE_CHAT_NOTE, NO_MEDIA_ACCOUNT_NOTE } from "../src/shared/employee/accounts";
import { publicJob } from "../src/shared/jobMachine";
import { job, seedAccounts, textJob } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

// Build 4.0 P5 — tasks and the rotation on the real coordinator, joined the way main.ts joins them (employee/wire.ts),
// with the fake Muse underneath: a turn is really sent over the account's channel, a stop really reaches Muse, and
// the scheduler really asks which accounts are kept for employees. The rules of the task service itself, case by
// case, are in employee-tasks.test.ts.

let h: StaffHarness;
let A: string, B: string;
const open = async (opts: Parameters<typeof makeStaffHarness>[0] = {}) => {
  h = makeStaffHarness(opts);
  [A, B] = await seedAccounts(h, ["Thử A", "Thử B"]);
};
beforeEach(() => open());
afterEach(async () => {
  await h.staff.idle().catch(() => undefined);
  h.close();
});

const fsOf = (id: string) => FakeHttpChannel.fsOf(id);
function seed(id: string, who = "Biên kịch"): void {
  fsOf(id).seed("SOUL.md", `Giọng của ${who}\n`).seed("IDENTITY.md", `Tôi là ${who}\n`).seed("memory/2026-12-04.md", "hôm nay viết ba cảnh\n");
}
async function employee(name: string, accountId: string) {
  seed(accountId, name);
  return h.staff.createFromAccount({ name, accountId });
}
async function until(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    h.coord.runScheduler();
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** Lets the scheduler run for a while: what could start, has started. */
async function rounds(n = 12): Promise<void> {
  for (let i = 0; i < n; i++) {
    h.coord.runScheduler();
    await new Promise((r) => setTimeout(r, 10));
  }
}
const give = (who: string, prompt: string): Task => h.tasks.assign({ employee: who, prompt });
const task = (code: string) => h.tasks.get(code);
const ended = (code: string) => TASK_ENDED.has(task(code).state);
const turnJob = (code: string) => h.tasks.detail(code).turns.at(-1)!.jobId;
const sent = (id: string) => (h.gwCfg(id).sent ?? []).map((s) => s.prompt);
const uiSends = (id: string) => h.adapters.get(id)?.calls.submit ?? 0;
const refused = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return `${e.code}: ${e.message}`;
    throw e;
  }
  return "allowed";
};
/** Each task's states in the order the window was told, without repeats. */
function taskTrail(): string[] {
  const out: string[] = [];
  for (const e of h.events) {
    if (e.type !== "task") continue;
    const t = e.payload as Task;
    const s = `${t.code}:${t.state}`;
    if (out[out.length - 1] !== s) out.push(s);
  }
  return out;
}

describe("AC-TSK-03 a turn is a real “Hỏi đáp” job on the employee's own account", () => {
  it("is sent once, on that account only — which is kept out of automatic work — and the answer is read at the task", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Viết ba câu mở đầu");
    await until(() => ended(t.code));
    const d = h.tasks.detail(t.code);
    expect(d.task).toMatchObject({ state: "done", accountId: A, error: null });
    expect(d.turns).toHaveLength(1);
    expect(d.turns[0]).toMatchObject({ state: "done", accountId: A, answer: { text: "Trả lời: Viết ba câu mở đầu", truncated: false }, jobState: "completed" });
    expect(job(h, d.turns[0].jobId!)).toMatchObject({ kind: "chat", state: "completed", accountPref: A, boundAccountId: A, accountId: A, execPath: "http" });
    expect(sent(A)).toEqual(["Viết ba câu mở đầu"]);
    expect(sent(B)).toEqual([]);
    expect(d.events.map((x) => x.kind)).toEqual(["assigned", "started", "sent", "answered"]);
    expect(d.task.conversationId).toMatch(/^mc_/);
  });

  it("the files Muse attached to the answer are listed at the turn", async () => {
    h.gwCfg(A).reply = () => ({ text: "Đây là dàn ý", files: [{ name: "dan-y.md", mime: "text/markdown", bytes: new TextEncoder().encode("# Dàn ý\n") }] });
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Lập dàn ý");
    await until(() => ended(t.code));
    const turn = h.tasks.detail(t.code).turns[0];
    expect(turn.answer?.text).toBe("Đây là dàn ý");
    expect(turn.files).toHaveLength(1);
    expect(turn.files[0]).toMatchObject({ mime: "text/markdown", bytes: 10, kind: "file" });
    expect(turn.files[0].name).toMatch(/dan-y\.md$/);
  });

  it("a turn of a task is not re-sent or moved to another account from the queue — only at the task", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc một");
    await until(() => ended(t.code));
    const id = turnJob(t.code)!;
    h.repo.updateJob(id, { state: "failed", errorClass: "UNKNOWN", errorMessage: "lỗi thử" }, h.clock.t);
    expect(refused(() => h.coord.retryJob(id))).toBe("state: Lượt này thuộc một việc của nhân viên — hãy bấm “Chạy lại” ở việc đó");
    h.repo.updateJob(id, { state: "queued" }, h.clock.t);
    expect(refused(() => h.coord.changeAccount(id, B))).toBe("state: Lượt này thuộc một việc của nhân viên nên chỉ chạy trên tài khoản của nhân viên đó");
    expect(refused(() => h.coord.changeAccount(id, "auto"))).toMatch(/^state: /);
  });

  it("AC-TSK-06 “Gửi lại” on a turn that needs a look is refused too; taking the answer from Muse's history and letting go stay allowed", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc cần xem");
    await until(() => ended(t.code));
    const id = turnJob(t.code)!;
    const before = sent(A).length;
    h.repo.updateJob(id, { state: "needs_review", errorClass: "AMBIGUOUS_SUBMIT", errorMessage: "Không xác minh được Muse đã nhận lượt này" }, h.clock.t);
    expect(refused(() => h.coord.resolveReview(id, "resend"))).toBe("state: Lượt này thuộc một việc của nhân viên — hãy bấm “Chạy lại” ở việc đó");
    expect(job(h, id).state).toBe("needs_review");
    await rounds(4);
    expect(sent(A)).toHaveLength(before); // nothing was sent behind the task's back
    expect(refused(() => h.coord.resolveReview(id, "dismiss"))).toBe("allowed");
    expect(job(h, id).state).toBe("cancelled");
  });
});

/** The most tasks that were running at one moment, read from what the window was told. */
function peakRunning(): number {
  const now = new Map<string, string>();
  let peak = 0;
  for (const e of h.events) {
    if (e.type !== "task") continue;
    const t = e.payload as Task;
    now.set(t.code, t.state);
    peak = Math.max(peak, [...now.values()].filter((st) => st === "running").length);
  }
  return peak;
}
/** Task codes in the order they first started. */
function startOrder(): string[] {
  const out: string[] = [];
  for (const e of h.events) {
    if (e.type !== "task") continue;
    const t = e.payload as Task;
    if (t.state === "running" && !out.includes(t.code)) out.push(t.code);
  }
  return out;
}

describe("AC-TSK-02 an employee works on many tasks at once, in the order given", () => {
  it("twenty tasks of one employee are with Muse at the same time on its own account — each in its own conversation, each with its own answer", async () => {
    h.gwCfg(A).completeMs = 2_000;
    h.coord.setExecution(A, { mode: "auto", maxConcurrent: 20, uiMaxConcurrent: 2 });
    const e = await employee("Biên kịch", A);
    const ts = Array.from({ length: 20 }, (_, i) => give(e.handle, `Cảnh ${String(i + 1).padStart(2, "0")}`));
    // All twenty have been sent before the first answer is back: twenty turns under way at once.
    await until(() => sent(A).length === 20, 10_000);
    expect(ts.filter((t) => ended(t.code))).toHaveLength(0);
    expect(h.staff.get(e.id)).toMatchObject({ status: "working", openTasks: 20, runningTasks: 20 });
    await until(() => ts.every((t) => ended(t.code)), 20_000);
    expect(peakRunning()).toBe(20);
    expect(startOrder()).toEqual(ts.map((t) => t.code));
    const details = ts.map((t) => h.tasks.detail(t.code));
    for (const [i, d] of details.entries()) {
      expect(d.task, d.task.code).toMatchObject({ state: "done", accountId: A, error: null });
      expect(d.turns, d.task.code).toHaveLength(1);
      expect(d.turns[0], d.task.code).toMatchObject({ state: "done", accountId: A, answer: { text: `Trả lời: ${ts[i].prompt}` } });
      expect(job(h, d.turns[0].jobId!), d.task.code).toMatchObject({ state: "completed", accountPref: A, boundAccountId: A, accountId: A });
    }
    // Twenty conversations, no answer in the wrong task, every turn sent exactly once, nothing on the other account.
    expect(new Set(details.map((d) => d.task.conversationId)).size).toBe(20);
    expect([...sent(A)].sort()).toEqual(ts.map((t) => t.prompt).sort());
    expect(sent(B)).toEqual([]);
    expect(h.staff.get(e.id)).toMatchObject({ openTasks: 0, runningTasks: 0 });
  }, 40_000);

  it("never more at once than the account runs at once (10 as accounts are made): the rest wait and start in the order given as places free up", async () => {
    h.gwCfg(A).completeMs = 250;
    const e = await employee("Biên kịch", A);
    const ts = Array.from({ length: 13 }, (_, i) => give(e.handle, `Việc ${String(i + 1).padStart(2, "0")}`));
    await until(() => sent(A).length === 10, 10_000);
    expect(h.staff.get(e.id)).toMatchObject({ openTasks: 13, runningTasks: 10 });
    expect(ts.slice(10).map((t) => task(t.code).state)).toEqual(["queued", "queued", "queued"]);
    await until(() => ts.every((t) => ended(t.code)), 20_000);
    expect(peakRunning()).toBe(10);
    expect(startOrder()).toEqual(ts.map((t) => t.code));
    expect(ts.map((t) => task(t.code).state)).toEqual(Array(13).fill("done"));
    expect([...sent(A)].sort()).toEqual(ts.map((t) => t.prompt).sort());
  }, 40_000);

  it("an account set to one at a time: the second task is sent only after the first has ended, while another employee's task runs meanwhile", async () => {
    h.gwCfg(A).completeMs = 150;
    h.coord.setExecution(A, { mode: "auto", maxConcurrent: 1, uiMaxConcurrent: 1 });
    const one = await employee("Biên kịch", A);
    const two = await employee("Dựng phim", B);
    const t1 = give(one.handle, "Cảnh một");
    const t2 = give(one.handle, "Cảnh hai");
    const t3 = give(two.handle, "Dựng cảnh một");
    await until(() => task(t3.code).state === "done");
    // The other employee finished while the first one was still on its first turn; the second task has not been sent.
    expect(task(t1.code).state).toBe("running");
    expect(task(t2.code).state).toBe("queued");
    expect(sent(A)).toEqual(["Cảnh một"]);
    await until(() => ended(t2.code));
    expect(sent(A)).toEqual(["Cảnh một", "Cảnh hai"]);
    expect(sent(B)).toEqual(["Dựng cảnh một"]);
    expect(peakRunning()).toBe(2); // one of each employee
    const trail = taskTrail();
    const at = (s: string) => trail.indexOf(s);
    expect(at(`${t1.code}:done`)).toBeGreaterThan(-1);
    expect(at(`${t2.code}:running`)).toBeGreaterThan(at(`${t1.code}:done`));
    expect(at(`${t3.code}:done`)).toBeLessThan(at(`${t1.code}:done`));
  });
});

describe("AC-TSK-05 the account cannot take a turn before it is sent", () => {
  it("a paused account: the task waits (nothing failed, nothing sent) and runs by itself when the account works again", async () => {
    const e = await employee("Biên kịch", A);
    h.coord.pauseAccount(A);
    const t = give(e.handle, "Việc chờ tài khoản");
    await rounds(6);
    expect(task(t.code)).toMatchObject({ state: "waiting_account", note: "Tài khoản đang tạm dừng", error: null, jobId: null });
    expect(h.repo.jobsInStates(["queued", "preparing", "submitting", "submitted", "generating"])).toEqual([]);
    expect(sent(A)).toEqual([]);
    h.coord.resumeAccount(A);
    await until(() => ended(t.code));
    expect(task(t.code)).toMatchObject({ state: "done", note: null, accountId: A });
    expect(sent(A)).toEqual(["Việc chờ tài khoản"]);
    expect(h.tasks.detail(t.code).events.map((x) => x.kind)).toEqual(["assigned", "waiting_account", "resumed", "started", "sent", "answered"]);
  });

  it("a turn waiting in the queue is taken back when the account breaks: its job is cancelled unsent and cannot be re-sent from the queue; a new one is made later", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc bị lấy lại");
    await Promise.resolve();
    await Promise.resolve();
    const first = turnJob(t.code)!;
    expect(job(h, first).state).toBe("queued"); // nothing has run the scheduler yet
    h.coord.pauseAccount(A);
    await rounds(4);
    expect(job(h, first)).toMatchObject({ state: "cancelled", submitIntentAt: null });
    expect(task(t.code)).toMatchObject({ state: "waiting_account", jobId: null });
    expect(refused(() => h.coord.retryJob(first))).toMatch(/^state: Lượt này thuộc một việc của nhân viên/);
    h.coord.resumeAccount(A);
    await until(() => ended(t.code));
    expect(turnJob(t.code)).not.toBe(first);
    expect(sent(A)).toEqual(["Việc bị lấy lại"]);
  });

  it("the account is removed from the app: the unsent turn is never handed to another account; the task waits until the employee has an account again", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc của nhân viên mất tài khoản");
    await Promise.resolve();
    await Promise.resolve();
    const first = turnJob(t.code)!;
    const aliasA = h.repo.getAccount(A)!.alias;
    await h.coord.removeAccount(A, true);
    await rounds(10);
    expect(job(h, first)).toMatchObject({ state: "cancelled", accountPref: A, submitIntentAt: null });
    expect(task(t.code)).toMatchObject({ state: "waiting_account", note: "Nhân viên chưa có tài khoản", error: null });
    expect(h.staff.get(e.id).accountId).toBeNull();
    // AC-TSK-04 — the log says which account the employee lost (the coordinator hands the name on: the row is gone).
    const lost = h.tasks.detail(t.code).events.filter((x) => x.kind === "account_changed");
    expect(lost.map((x) => ({ from: x.data.from, to: x.data.to ?? null }))).toEqual([{ from: aliasA, to: null }]);
    // The loose account never got the employee's turn.
    expect(sent(B)).toEqual([]);
    expect(uiSends(B)).toBe(0);
    // The employee moves onto the loose account: the task runs there.
    await h.staff.swap(e.id, B);
    await until(() => ended(t.code));
    expect(task(t.code)).toMatchObject({ state: "done", accountId: B });
    expect(sent(B)).toEqual(["Việc của nhân viên mất tài khoản"]);
  });
});

describe("AC-TSK-06 sent, but the result could not be fetched", () => {
  it("fails with exactly that reason after the coordinator's own reconciling, and nothing is sent again until someone asks", async () => {
    h.close();
    await open({ httpTimings: { timeoutMs: { chat: 300, image: 300, video: 300 } } });
    h.gwCfg(A).completeMs = 60_000;
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc dài quá hạn");
    await until(() => ended(t.code));
    expect(task(t.code)).toMatchObject({ state: "failed", error: SENT_NO_RESULT });
    expect(job(h, turnJob(t.code)!).state).toBe("needs_review");
    expect(sent(A)).toEqual(["Việc dài quá hạn"]);
    // Later passes, the account changing state, a second task: the failed turn is not sent again.
    h.gwCfg(A).completeMs = 10;
    h.tasks.tick();
    h.coord.pauseAccount(A);
    h.coord.resumeAccount(A);
    const next = give(e.handle, "Việc sau");
    await until(() => ended(next.code));
    expect(task(next.code).state).toBe("done");
    expect(task(t.code).state).toBe("failed");
    expect(sent(A)).toEqual(["Việc dài quá hạn", "Việc sau"]);
    // “Chạy lại”, asked for: one more send, as a new turn.
    h.tasks.rerun(t.code);
    await until(() => ended(t.code));
    expect(task(t.code)).toMatchObject({ state: "done", error: null });
    expect(sent(A)).toEqual(["Việc dài quá hạn", "Việc sau", "Việc dài quá hạn"]);
    expect(h.tasks.detail(t.code).turns.map((x) => x.state)).toEqual(["failed", "done"]);
  });
});

describe("AC-TSK-09 cancelling a running task", () => {
  it("stops the wait here and tells Muse to stop that turn only: the task running beside it goes on to its answer, and a waiting one takes the freed place", async () => {
    h.gwCfg(A).completeMs = 60_000;
    h.coord.setExecution(A, { mode: "auto", maxConcurrent: 2, uiMaxConcurrent: 1 });
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc sẽ bị huỷ");
    const beside = give(e.handle, "Việc chạy cạnh");
    const waiting = give(e.handle, "Việc chờ chỗ");
    const withMuse = (code: string) => ["submitted", "generating"].includes(job(h, turnJob(code) ?? "")?.state ?? "");
    await until(() => withMuse(t.code) && withMuse(beside.code));
    expect(task(waiting.code).state).toBe("queued");
    const id = turnJob(t.code)!;
    expect(h.tasks.cancel(t.code).state).toBe("cancelled");
    expect(job(h, id).state).toBe("cancelled");
    await until(() => (h.gwCfg(A).cancelled ?? []).length === 1);
    expect(h.gwCfg(A).cancelled).toEqual([job(h, id).remoteSessionId]); // that turn and no other
    await until(() => withMuse(waiting.code));
    expect(task(beside.code).state).toBe("running");
    // Muse finishes the two turns that are still under way.
    const stopped = new Set(h.gwCfg(A).cancelled ?? []);
    for (const [sid, sess] of FakeHttpChannel.sessions) if (sess.account === A && !stopped.has(sid)) for (const turn of sess.turns) turn.doneAt = Date.now();
    await until(() => ended(beside.code) && ended(waiting.code));
    expect([t, beside, waiting].map((x) => task(x.code).state)).toEqual(["cancelled", "done", "done"]);
    expect(h.tasks.detail(beside.code).turns[0].answer?.text).toBe("Trả lời: Việc chạy cạnh");
    expect(refused(() => h.tasks.cancel(t.code))).toBe("conflict: Việc đã kết thúc nên không huỷ được");
    expect(sent(A)).toEqual(["Việc sẽ bị huỷ", "Việc chạy cạnh", "Việc chờ chỗ"]);
    expect(h.gwCfg(A).cancelled).toHaveLength(1);
  });

  it("a waiting task is cancelled at once and its queued job never reaches Muse", async () => {
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc huỷ trước khi gửi");
    await Promise.resolve();
    await Promise.resolve();
    const id = turnJob(t.code)!;
    h.tasks.cancel(t.code);
    await rounds(8);
    expect(job(h, id).state).toBe("cancelled");
    expect(sent(A)).toEqual([]);
    expect(h.gwCfg(A).cancelled ?? []).toEqual([]); // Muse never had it: nothing to stop there
  });

  it("the turn's job cancelled in the queue cancels the task", async () => {
    h.gwCfg(A).completeMs = 60_000;
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Việc huỷ ở hàng chờ");
    await until(() => ["submitted", "generating"].includes(job(h, turnJob(t.code) ?? "")?.state ?? ""));
    h.coord.cancelJob(turnJob(t.code)!);
    await rounds(3);
    expect(task(t.code).state).toBe("cancelled");
  });
});

describe("AC-TSK-10 closing and opening the app", () => {
  it("waiting tasks are still there and run on; a turn that was with Muse is reconciled, not sent again", async () => {
    h.gwCfg(B).completeMs = 60_000;
    const one = await employee("Biên kịch", A);
    const two = await employee("Dựng phim", B);
    h.coord.pauseAccount(A);
    const w1 = give(one.handle, "Chờ một");
    const w2 = give(one.handle, "Chờ hai");
    const r = give(two.handle, "Đang chạy lúc tắt");
    await until(() => ["submitted", "generating"].includes(job(h, turnJob(r.code) ?? "")?.state ?? ""));
    const running = turnJob(r.code)!;
    expect(sent(B)).toEqual(["Đang chạy lúc tắt"]);
    expect(task(w1.code).state).toBe("waiting_account");

    // Hard stop, then the app opens on the same store. Muse (the fake's conversations and files) is still there.
    const dir = h.dir;
    const museFs = new Map(FakeHttpChannel.museFs);
    h.close();
    h = makeStaffHarness({ dir });
    for (const [k, v] of museFs) FakeHttpChannel.museFs.set(k, v);
    h.coord.recover();
    h.staff.recover();
    h.tasks.recover();
    expect(task(w1.code).state).toBe("waiting_account");
    expect(task(w2.code).state).toBe("waiting_account");
    expect(task(r.code)).toMatchObject({ state: "running", jobId: running });

    // The turn that was with Muse: found again by the coordinator's reconciling, answered, never sent a second time.
    const turn = [...FakeHttpChannel.sessions.values()].find((s) => s.account === B)!.turns[0];
    turn.doneAt = Date.now();
    await until(() => ended(r.code));
    expect(task(r.code)).toMatchObject({ state: "done", jobId: running });
    expect(sent(B)).toEqual([]); // this run of the app sent nothing on that account

    h.coord.resumeAccount(A);
    await until(() => ended(w1.code) && ended(w2.code));
    expect([w1, w2].map((t) => task(t.code).state)).toEqual(["done", "done"]);
    expect(startOrder()).toEqual([w1.code, w2.code]); // in the order they were given
    expect([...sent(A)].sort()).toEqual(["Chờ hai", "Chờ một"]);
  });
});

describe("AC-SWP-07 / AC-PRF-06a on the real coordinator", () => {
  it("a task given while the employee changes account is not sent until the change is done, then runs on the new account; the backup after its turn is due", async () => {
    const e = await employee("Biên kịch", A);
    let given: Task | null = null;
    let during: { state: string; jobs: number } | null = null;
    h.wrapFiles = (id, ch) =>
      id !== B
        ? ch
        : (new Proxy(ch, {
            get(target, prop, recv) {
              if (prop === "profileFs")
                return async (op: string, args: Record<string, unknown>) => {
                  if (op === "write" && !given) {
                    given = give(e.handle, "Việc giao giữa lúc đổi tài khoản");
                    await rounds(3);
                    during = { state: task(given.code).state, jobs: h.repo.jobsInStates(["queued", "preparing", "submitting", "submitted", "generating", "completed"]).filter((j) => j.kind === "chat").length };
                  }
                  return target.profileFs(op as never, args);
                };
              const v = Reflect.get(target, prop, recv);
              return typeof v === "function" ? v.bind(target) : v;
            },
          }) as never);
    const sw = await h.staff.swap(e.id, B);
    expect(sw.state).toBe("done");
    expect(during).toEqual({ state: "queued", jobs: 0 });
    await until(() => ended(given!.code));
    expect(task(given!.code)).toMatchObject({ state: "done", accountId: B });
    expect(sent(A)).toEqual([]);
    expect(sent(B)).toEqual(["Việc giao giữa lúc đổi tài khoản"]);
    // AC-PRF-06a — the turn ended: a backup of the employee is due within the minute.
    const before = h.staffStore.listSnapshots(e.id).length;
    fsOf(B).seed("memory/2026-12-05.md", "ghi sau lượt\n");
    h.clock.t += 59_000;
    h.staff.tick();
    await h.staff.idle();
    expect(h.staffStore.listFiles(e.id).some((f) => f.path === "memory/2026-12-05.md")).toBe(true);
    expect(h.staffStore.listSnapshots(e.id).length).toBeGreaterThanOrEqual(before);
    expect(h.tasks.detail(given!.code).events.at(-1)).toMatchObject({ kind: "synced" });
  });

  it("the employee does not change account while its turn runs", async () => {
    h.gwCfg(A).completeMs = 60_000;
    const e = await employee("Biên kịch", A);
    const t = give(e.handle, "Lượt đang chạy");
    await until(() => ["submitted", "generating"].includes(job(h, turnJob(t.code) ?? "")?.state ?? ""));
    await expect(h.staff.swap(e.id, B)).rejects.toMatchObject({ code: "busy" });
    expect(h.staff.get(e.id).accountId).toBe(A);
    h.tasks.cancel(t.code);
  });
});

describe("AC-ROT-01 an employee's account is kept out of automatic image/video work", () => {
  it("automatic jobs never land on it; a job that names it, and the employee's own turn, still run there", async () => {
    const e = await employee("Biên kịch", A);
    expect(h.coord.account(A)!.mediaWhenStaffed).toBe(false);
    const autos = [...h.coord.createJobs(textJob("Ảnh tự chọn tài khoản", { repeat: 4 })), ...h.coord.createJobs(textJob("Phim tự chọn tài khoản", { kind: "video" }))];
    const autoChat = h.coord.createChatJob({ prompt: "Hỏi đáp tự chọn tài khoản", referenceIds: [], accountPref: "auto", clientRequestId: "req-auto-chat" });
    await until(() => [...autos, autoChat].every((id) => job(h, id).state === "completed"));
    for (const id of [...autos, autoChat]) expect(job(h, id).accountId).toBe(B);
    expect(sent(A)).toEqual([]);
    expect(uiSends(A)).toBe(0);

    const [pinned] = h.coord.createJobs(textJob("Ảnh chỉ đích danh tài khoản của nhân viên", { accountPref: A }));
    const t = give(e.handle, "Việc của nhân viên");
    await until(() => job(h, pinned).state === "completed" && ended(t.code));
    expect(job(h, pinned).accountId).toBe(A);
    expect(task(t.code)).toMatchObject({ state: "done", accountId: A });
  });
});

describe("AC-ROT-02 “Vẫn dùng để tạo ảnh/video” on an employee's account", () => {
  it("takes automatic image/video work while the employee is free, none while the employee has a task waiting or running — and never automatic “Hỏi đáp”", async () => {
    const e = await employee("Biên kịch", A);
    h.coord.pauseAccount(B); // only the employee's account can work
    const [kept] = h.coord.createJobs(textJob("Ảnh khi chưa tích"));
    await rounds(8);
    expect(job(h, kept)).toMatchObject({ state: "queued", accountId: null });

    expect(h.coord.setMediaWhenStaffed(A, true).mediaWhenStaffed).toBe(true);
    await until(() => job(h, kept).state === "completed");
    expect(job(h, kept).accountId).toBe(A);

    // The employee gets a long turn: automatic work stays away from its account until the turn is over.
    h.gwCfg(A).completeMs = 250;
    const t = give(e.handle, "Lượt dài của nhân viên");
    await until(() => task(t.code).state === "running");
    const [whileBusy] = h.coord.createJobs(textJob("Ảnh khi nhân viên đang bận"));
    const autoChat = h.coord.createChatJob({ prompt: "Hỏi đáp tự động", referenceIds: [], accountPref: "auto", clientRequestId: "req-auto-chat-2" });
    await rounds(10);
    expect(task(t.code).state).toBe("running");
    expect(job(h, whileBusy)).toMatchObject({ state: "queued", accountId: null });
    await until(() => ended(t.code));
    h.gwCfg(A).completeMs = 10;
    await until(() => job(h, whileBusy).state === "completed");
    expect(job(h, whileBusy).accountId).toBe(A);
    // The task was over before the automatic job was handed to the account.
    const done = h.events.findIndex((x) => x.type === "task" && (x.payload as Task).code === t.code && (x.payload as Task).state === "done");
    const taken = h.events.findIndex((x) => x.type === "job" && (x.payload as { id: string; state: string }).id === whileBusy && (x.payload as { state: string }).state !== "queued");
    expect(done).toBeGreaterThan(-1);
    expect(taken).toBeGreaterThan(done);
    // An automatic “Hỏi đáp” would be answered as the employee: it is never given to the employee's account.
    await rounds(6);
    expect(job(h, autoChat)).toMatchObject({ state: "queued", accountId: null });
  });
});

describe("AC-ROT-03 the box (the part without a window)", () => {
  it("is off by default, can be set when an account is added, and a loose account takes automatic work whatever it says", async () => {
    expect(h.coord.accounts().map((a) => a.mediaWhenStaffed)).toEqual([false, false]);
    expect(h.repo.getAccount(A)!.mediaWhenStaffed).toBe(false);
    const C = h.coord.addAccount({ alias: "Thử C", avatar: 0, proxyId: h.repo.getAccount(A)!.proxyId, mediaWhenStaffed: true });
    h.coord.pauseAccount(C.id); // a third account that takes no part in what follows
    expect(h.coord.account(C.id)!.mediaWhenStaffed).toBe(true);
    await employee("Biên kịch", A);
    // B is loose with the box off: it still takes automatic work.
    const [off] = h.coord.createJobs(textJob("Tài khoản rời, không tích"));
    await until(() => job(h, off).state === "completed");
    expect(job(h, off).accountId).toBe(B);
    h.coord.setMediaWhenStaffed(B, true);
    const [on] = h.coord.createJobs(textJob("Tài khoản rời, có tích"));
    await until(() => job(h, on).state === "completed");
    expect(job(h, on).accountId).toBe(B);
  });
});

describe("AC-ROT-04 every account is kept for an employee", () => {
  it("an automatic job waits with a note — not an error — and runs as soon as an account is free for it", async () => {
    await employee("Biên kịch", A);
    const two = await employee("Dựng phim", B);
    const [img] = h.coord.createJobs(textJob("Ảnh không có tài khoản nào nhận"));
    const chat = h.coord.createChatJob({ prompt: "Hỏi đáp không có tài khoản rời", referenceIds: [], accountPref: "auto", clientRequestId: "req-no-loose" });
    await rounds(8);
    expect(job(h, img)).toMatchObject({ state: "queued", errorClass: null, errorMessage: NO_MEDIA_ACCOUNT_NOTE, accountId: null });
    expect(job(h, chat)).toMatchObject({ state: "queued", errorClass: null, errorMessage: NO_LOOSE_CHAT_NOTE });
    expect(publicJob(job(h, img))).toMatchObject({ state: "queued" });
    expect(sent(A)).toEqual([]);
    expect(sent(B)).toEqual([]);
    // One employee lets go of its account: the account is loose, the note goes and the jobs run.
    await h.staff.detach(two.id);
    await until(() => job(h, img).state === "completed" && job(h, chat).state === "completed");
    expect(job(h, img)).toMatchObject({ accountId: B, errorMessage: null });
    expect(job(h, chat).accountId).toBe(B);
  });
});

describe("AC-TSK-03 the turn and its job are one write", () => {
  it("a turn that cannot be recorded leaves no job behind: nothing reaches Muse, and “Chạy lại” sends the message exactly once", async () => {
    await employee("Biên kịch", A);
    const chatJobs = () => (h.repo.db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='chat'").get() as { n: number }).n;
    const real = h.staffStore.updateTurn.bind(h.staffStore);
    let broke = 0;
    h.staffStore.updateTurn = ((seq, no, patch) => {
      if (patch.state === "running" && !broke++) throw new Error("ổ đĩa đầy");
      return real(seq, no, patch);
    }) as typeof h.staffStore.updateTurn;

    const t = give("bien-kich", "Viết một câu thoại");
    await rounds();
    expect(broke).toBe(1);
    // Were the job written on its own, it would be in the queue now with no turn that knows it — sent once by the
    // scheduler and once more when the task is started again.
    expect(chatJobs()).toBe(0);
    expect(sent(A)).toEqual([]);
    expect(task(t.code)).toMatchObject({ state: "failed", jobId: null });
    expect(h.tasks.detail(t.code).turns.map((x) => x.state)).toEqual(["failed"]);

    h.tasks.rerun(t.code);
    await until(() => ended(t.code));
    expect(task(t.code).state).toBe("done");
    expect(sent(A)).toEqual(["Viết một câu thoại"]);
    expect(chatJobs()).toBe(1);
  });
});
