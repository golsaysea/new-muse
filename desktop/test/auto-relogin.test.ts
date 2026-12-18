import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHarness, seedAccounts, type Harness } from "./helpers";

let h: Harness;
afterEach(async () => {
  await h?.coord.stop();
  vi.useRealTimers();
  h?.close();
});

async function signedOut(result: "in" | "needs_user" | "no_offer") {
  h = makeHarness({ cfg: () => ({ resumeLogin: result }) });
  const [id] = await seedAccounts(h, ["Thử đăng nhập"]);
  h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
  vi.useFakeTimers();
  await h.coord.checkSession(id, true);
  return id;
}

describe("H53-03 remembered-account re-login", () => {
  it("an explicit check also tries once for an account already stored as needs_login", async () => {
    h = makeHarness({ cfg: () => ({ resumeLogin: "needs_user" }) });
    const [id] = await seedAccounts(h, ["Thử đăng nhập"]);
    h.repo.updateAccount(id, { state: "needs_login" });
    h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
    vi.useFakeTimers();
    await h.coord.checkSession(id, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(1);
    expect(h.notices.filter((n) => n.kind === "needs_login")).toHaveLength(1);
    h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
    await h.coord.checkSession(id, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(1);
  });
  it("waits for the failed check's lease, clicks once, verifies session and returns ready without a notice", async () => {
    const id = await signedOut("in");
    expect(h.repo.getAccount(id)!.state).toBe("needs_login");
    expect(h.adapters.get(id)!.resumeCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(1);
    expect(h.adapters.get(id)!.calls.session).toBe(2);
    expect(h.repo.getAccount(id)!.state).toBe("ready");
    expect(h.notices).toEqual([]);
  });

  it.each(["needs_user", "no_offer"] as const)("%s stays signed out, notifies once and never retries on another failed check", async (result) => {
    const id = await signedOut(result);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.repo.getAccount(id)!.state).toBe("needs_login");
    expect(h.notices.filter((n) => n.kind === "needs_login")).toHaveLength(1);
    h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
    await h.coord.checkSession(id, true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(1);
    expect(h.notices.filter((n) => n.kind === "needs_login")).toHaveLength(1);
  });

  it("a click is not proof: a failed verification remains needs_login", async () => {
    const id = await signedOut("in");
    h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.repo.getAccount(id)!.state).toBe("needs_login");
    expect(h.notices.filter((n) => n.kind === "needs_login")).toHaveLength(1);
  });

  it("a later genuinely restored session permits one attempt for a new sign-out", async () => {
    const id = await signedOut("needs_user");
    await vi.advanceTimersByTimeAsync(1000);
    await h.coord.checkSession(id, true);
    expect(h.repo.getAccount(id)!.state).toBe("ready");
    h.fakeCfg(id).script = [{ phase: "session", error: "SESSION_EXPIRED" }];
    await h.coord.checkSession(id, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(2);
  });

  it("does not click after the user pauses the account while waiting for the lease", async () => {
    const id = await signedOut("in");
    h.repo.updateAccount(id, { state: "paused" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(0);
    expect(h.repo.getAccount(id)!.state).toBe("paused");
    expect(h.notices).toEqual([]);
  });

  it("does not click after shutdown", async () => {
    const id = await signedOut("in");
    await h.coord.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.adapters.get(id)!.resumeCalls).toBe(0);
  });

  it("does not mark ready when the proxy changed during the login wait", async () => {
    const id = await signedOut("in");
    let finish!: (r: "in") => void;
    h.adapters.get(id)!.resumeLogin = () => new Promise((r) => { finish = r; });
    await vi.advanceTimersByTimeAsync(1000);
    h.repo.updateAccount(id, { proxyId: null });
    finish("in");
    await vi.advanceTimersByTimeAsync(1);
    expect(h.repo.getAccount(id)!.state).toBe("needs_login");
    expect(h.adapters.get(id)!.calls.session).toBe(1);
  });

  it.each(["takeover", "login", "remove", "stop"] as const)("cancels automatic DOM work when %s supersedes it", async (action) => {
    const id = await signedOut("in");
    let finish!: (r: "in") => void;
    let signal: AbortSignal | undefined;
    h.adapters.get(id)!.resumeLogin = (s) => { signal = s; return new Promise((r) => { finish = r; }); };
    await vi.advanceTimersByTimeAsync(1000);
    expect(signal?.aborted).toBe(false);
    if (action === "takeover") h.coord.takeoverStart(id, "now");
    if (action === "login") h.coord.openLogin(id);
    if (action === "remove") await h.coord.removeAccount(id);
    if (action === "stop") await h.coord.stop();
    expect(signal?.aborted).toBe(true);
    finish("in");
    await vi.advanceTimersByTimeAsync(1);
    expect(h.notices).toEqual([]);
    if (action === "takeover") expect(h.repo.getAccount(id)!.state).toBe("takeover");
    if (action === "remove") expect(h.repo.getAccount(id)).toBeNull();
    if (action === "stop") expect(h.repo.getAccount(id)!.state).toBe("needs_login");
  });
});