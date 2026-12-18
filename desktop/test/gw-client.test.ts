import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GatewayClient, MAX_FRAME_PAYLOAD, SOCKET_OPEN_MS, VM_UNSURE_SOCKET_MS, vmConnectFirst, type GatewayEnv, type SocketLike } from "../src/shared/gateway/client";
import { normaliseEvent, normaliseHistory, turnLooksDone, workspacePath } from "../src/shared/gateway/events";
import { responderHandshake, type Transport } from "../src/shared/gateway/noise";
import { bytes, concat, decodeFields, fieldBytes, fieldString, fieldVarint, num, str } from "../src/shared/gateway/proto";
import { classifyGatewaySignal, isDirect } from "../src/main/adapter/muse/httpProtocol";
import { ChannelError, ElectronHttpChannel, type ChannelPage } from "../src/main/adapter/muse/httpChannel";
import { ExecutionManager } from "../src/main/execution";

// A fake Muse gateway speaking Noise XX + the framed request protocol, over an in-memory socket (Build 2.0 P3a).

type Handler = (req: { method: string; path: string; body: unknown }, reply: (frames: { status?: number; headers?: [string, string][]; data?: Uint8Array; end?: boolean }[]) => void) => void;

function fakeGateway(opts: { handler: Handler; challenge?: boolean; tokenStatus?: number; vmStates?: string[]; calls?: { url: string; body?: string }[]; socketFails?: number; socketHangs?: number; socketSilent?: number; wakeNeverAnswers?: boolean }) {
  let server!: { onClient: (m: Uint8Array) => void };
  const states = opts.vmStates ? [...opts.vmStates] : null;
  /** The first `socketFails` sockets end in an error instead of opening: the machine behind them is not up yet. */
  let socketFails = opts.socketFails ?? 0;
  /** The first `socketHangs` sockets neither open nor fail; the first `socketSilent` open and never answer the handshake. */
  let socketHangs = opts.socketHangs ?? 0;
  let socketSilent = opts.socketSilent ?? 0;
  const env: GatewayEnv = {
    fetch: async (url, init) => {
      opts.calls?.push({ url, body: init?.body });
      if (url.startsWith("/api/session")) {
        const vm_state = states ? (states.length > 1 ? states.shift()! : states[0]) : "live";
        return { ok: true, status: 200, json: async () => ({ endpoint_url: "https://vm-123.metaaivm.com", vm_id: "vm-123", vm_state }) };
      }
      if (url === "/api/hatch/vm/wake") return opts.wakeNeverAnswers ? new Promise<never>(() => undefined) : { ok: true, status: 200, json: async () => ({}) };
      if (url.startsWith("/api/hatch/token")) return { ok: (opts.tokenStatus ?? 200) === 200, status: opts.tokenStatus ?? 200, json: async () => ({ token: "SECRET-TOKEN" }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
    openSocket: (url) => {
      expect(url).toContain("wss://hatch.metaaivm.com/v1/noise?");
      opts.calls?.push({ url: "socket" });
      if (socketFails > 0) {
        socketFails--;
        const dead: SocketLike = { binaryType: "", readyState: 3, send: () => undefined, close: () => undefined, onopen: null, onerror: null, onclose: null, onmessage: null };
        setTimeout(() => dead.onerror?.(), 0);
        return dead;
      }
      if (socketHangs > 0 || socketSilent > 0) {
        const quiet: SocketLike = { binaryType: "", readyState: 1, send: () => undefined, close: () => void (quiet.readyState = 3), onopen: null, onerror: null, onclose: null, onmessage: null };
        if (socketHangs > 0) socketHangs--;
        else {
          socketSilent--;
          setTimeout(() => quiet.onopen?.(), 0);
        }
        return quiet;
      }
      const sock: SocketLike = {
        binaryType: "",
        readyState: 1,
        send: (d) => server.onClient(d),
        close: () => {
          sock.readyState = 3;
        },
        onopen: null,
        onerror: null,
        onclose: null,
        onmessage: null,
      };
      const toClient = (m: Uint8Array) => setTimeout(() => sock.onmessage?.({ data: m }), 0);
      const inbox: Uint8Array[] = [];
      let waiter: ((m: Uint8Array) => void) | null = null;
      let tx: Transport | null = null;
      const receive = () => new Promise<Uint8Array>((res) => (inbox.length ? res(inbox.shift()!) : (waiter = res)));
      server = {
        onClient: (m) => {
          if (waiter) {
            const w = waiter;
            waiter = null;
            w(m);
          } else inbox.push(m);
        },
      };
      const serve = async (m: Uint8Array) => {
            const pt = await tx!.recv.decrypt(new Uint8Array(0), m);
            const f = decodeFields(pt);
            const outer = decodeFields(bytes(f, 4)!);
            const inner = decodeFields(bytes(outer, 2)!);
            const sid = num(inner, 1);
            const app = decodeFields(bytes(inner, 2)!);
            const bodyB = bytes(app, 4);
            const req = { method: str(app, 1), path: str(app, 2), body: bodyB ? JSON.parse(new TextDecoder().decode(bodyB)) : null };
            opts.handler(req, (frames) => {
              void (async () => {
                for (const fr of frames) {
                  let frame: Uint8Array;
                  if (fr.status !== undefined) {
                    let head = fieldVarint(1, fr.status);
                    for (const [k, v] of fr.headers ?? []) head = concat(head, fieldBytes(2, concat(fieldString(1, k), fieldString(2, v))));
                    if (fr.data) head = concat(head, fieldBytes(3, fr.data));
                    if (fr.end) head = concat(head, fieldVarint(4, 1));
                    frame = concat(fieldVarint(1, sid), fieldBytes(3, head));
                  } else {
                    let b = fr.data ? fieldBytes(1, fr.data) : new Uint8Array(0);
                    if (fr.end) b = concat(b, fieldVarint(2, 1));
                    frame = concat(fieldVarint(1, sid), fieldBytes(4, b));
                  }
                  const whole = fieldBytes(1, frame);
                  const total = Math.max(1, Math.ceil(whole.length / MAX_FRAME_PAYLOAD));
                  for (let i = 0; i < total; i++) {
                    const part = whole.subarray(i * MAX_FRAME_PAYLOAD, (i + 1) * MAX_FRAME_PAYLOAD);
                    toClient(await tx!.send.encrypt(new Uint8Array(0), concat(fieldVarint(1, 7), fieldVarint(2, i), fieldVarint(3, total), fieldBytes(4, part))));
                  }
                }
              })();
            });
      };
      setTimeout(() => sock.onopen?.(), 0);
      void (async () => {
        const payload2 = opts.challenge ? concat(fieldVarint(1, 1), fieldVarint(2, 1), fieldBytes(3, randomBytes(32))) : fieldVarint(1, 0);
        const r = await responderHandshake({ receive, send: toClient, payload2 });
        tx = r.transport;
        // Transport messages strictly in order (nonces), like a real socket.
        for (;;) await serve(await receive());
      })();
      return sock;
    },
    randomUUID: () => randomUUID(),
    randomBytes: (n) => new Uint8Array(randomBytes(n)),
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
  };
  return env;
}

describe("Build 2.0 P3a — gateway client (Noise XX over WebCrypto, framed requests)", () => {
  it("connects, sends a JSON request, reassembles a reply larger than one frame", async () => {
    const big = "x".repeat(MAX_FRAME_PAYLOAD * 2 + 123);
    const env = fakeGateway({
      handler: (req, reply) => {
        if (req.path.startsWith("/chat/history")) reply([{ status: 200, headers: [["content-type", "application/json"]], data: new TextEncoder().encode(JSON.stringify({ result: { chat_events: [], big } })), end: true }]);
      },
    });
    const c = new GatewayClient(env);
    await c.connect();
    expect(c.isOpen()).toBe(true);
    const r = await c.json("GET", "/chat/history?session_id=x", null, 5_000);
    expect(r.status).toBe(200);
    expect((r.data as { result: { big: string } }).result.big).toHaveLength(big.length);
    expect(c.errors).toEqual([]);
  });

  it("streams NDJSON events (subscribe) and the final ack record of /chat/stream", async () => {
    const env = fakeGateway({
      handler: (req, reply) => {
        const enc = (o: unknown) => new TextEncoder().encode(`${JSON.stringify(o)}\n`);
        if (req.path === "/chat/stream") reply([{ status: 200, data: enc({ event: "message.user", payload: { session_id: (req.body as { session_id: string }).session_id } }) }, { data: new TextEncoder().encode(JSON.stringify({ session_id: (req.body as { session_id: string }).session_id, is_thread: true, ok: true })), end: true }]);
      },
    });
    const c = new GatewayClient(env);
    await c.connect();
    const sid = randomUUID();
    const id = await c.sendChat(sid, [{ type: "text", text: "hi" }], "test");
    const st = await c.wait(id, 5_000);
    expect(st?.done).toBe(true);
    expect(c.streamInfo(id)?.last).toMatchObject({ session_id: sid, is_thread: true });
    const d = c.drain(0);
    expect(d.events.map((e) => normaliseEvent(e).kind)).toEqual(["user", "other"]);
  });

  it("a server challenge or a refused token is a connect failure that never exposes the token", async () => {
    const c1 = new GatewayClient(fakeGateway({ handler: () => undefined, challenge: true }));
    await expect(c1.connect()).rejects.toMatchObject({ reason: "connect_failed", detail: { step: "challenge" } });
    const c2 = new GatewayClient(fakeGateway({ handler: () => undefined, tokenStatus: 401 }));
    const err = await c2.connect().catch((e) => e);
    expect(err).toMatchObject({ reason: "connect_failed", detail: { step: "token", status: 401 } });
    expect(String(err.message) + JSON.stringify(err)).not.toContain("SECRET-TOKEN");
  });

  it("a file larger than the limit is cut (never buffered past the cap)", async () => {
    const env = fakeGateway({
      handler: (req, reply) => {
        if (req.path.startsWith("/fs/raw")) reply([{ status: 200, headers: [["content-type", "video/mp4"]], data: new Uint8Array(5_000) }, { data: new Uint8Array(5_000), end: true }]);
      },
    });
    const c = new GatewayClient(env);
    await c.connect();
    const ok = await c.fetchFile("/workspace/a.mp4", 5_000, 20_000);
    expect(ok).toMatchObject({ status: 200, contentType: "video/mp4" });
    expect(ok.data.length).toBe(10_000);
    const cut = await c.fetchFile("/workspace/a.mp4", 5_000, 6_000);
    expect(cut.reset).toMatchObject({ reason: "too large" });
  });

  it("a streamed download hands out pieces of at most `max` bytes; taken bytes leave the client; the cap still cuts", async () => {
    const env = fakeGateway({
      handler: (req, reply) => {
        if (req.path.startsWith("/fs/raw")) reply([{ status: 200, headers: [["content-type", "video/mp4"], ["content-length", "10000"]], data: new Uint8Array(5_000).fill(1) }, { data: new Uint8Array(5_000).fill(2), end: true }]);
      },
    });
    const c = new GatewayClient(env);
    await c.connect();
    const id = await c.startFile("/workspace/a.mp4", 20_000);
    expect(await c.fileHead(id, 5_000)).toMatchObject({ status: 200, contentType: "video/mp4", length: 10_000, reset: null });
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await c.takeFile(id, 3_000, 5_000);
      if (r.data.length) pieces.push(r.data);
      if (r.done) break;
    }
    expect(pieces.every((p) => p.length <= 3_000)).toBe(true);
    const all = Buffer.concat(pieces);
    expect(all.length).toBe(10_000);
    expect(all[4_999]).toBe(1);
    expect(all[5_000]).toBe(2);
    const cutId = await c.startFile("/workspace/a.mp4", 6_000);
    await c.fileHead(cutId, 5_000);
    let last = await c.takeFile(cutId, 100_000, 5_000);
    while (!last.done) last = await c.takeFile(cutId, 100_000, 5_000);
    expect(last.reset).toMatchObject({ reason: "too large" });
  });
});

describe("Build 2.0 — gateway data normalisation", () => {
  it("history → turns with the final text, readiness and files of each turn; user attachments are not outputs", () => {
    const h = normaliseHistory({
      result: {
        chat_events: [
          { event_name: "message.user", display_text: "Câu 1", attachments: [{ path: "/workspace/in.csv" }] },
          { event_name: "message.assistant", display_text: "Phần 1", display_text_ready: true, display_text_updated_at_ms: 10, payload: { status: "completed", metadata: { message_kind: "message" } } },
          { event_name: "message.assistant", display_text: "Phần 2", display_text_ready: true, display_text_updated_at_ms: 20, payload: { status: "completed", metadata: { message_kind: "message" } }, presentation: { files: [{ path: "sandbox:///workspace/out/a.csv", mime: "text/csv", byte_len: 12 }] } },
          { event_name: "message.user", display_text: "Câu 2" },
          { event_name: "message.assistant", display_text: "", display_text_ready: false },
        ],
      },
    })!;
    expect(h.userMsgs).toBe(2);
    expect(h.turns[0].assistant).toEqual({ text: "Phần 1\n\nPhần 2", ready: true, final: true, updatedAtMs: 20 });
    expect(h.turns[0].files).toEqual([{ path: "/workspace/out/a.csv", mime: "text/csv", byteLen: 12, name: null }]);
    expect(turnLooksDone(h.turns[0])).toBe(true);
    expect(turnLooksDone(h.turns[1])).toBe(false);
    expect(normaliseHistory({ unexpected: true })).toBeNull();
    expect(workspacePath("https://x/fs/raw/workspace/b.png?sig=1")).toBe("/workspace/b.png");
  });

  it("live 01/11 long answer: a commentary preamble and the first streamed words are 'ready' but not done; the completed answer is, without the preamble", () => {
    const user = { event_name: "message.user", display_text: "Mã kiểm tra: C1. Viết bài 1200 từ" };
    const commentary = (text: string, ready: boolean, status?: string) => ({ event_name: "message.assistant", display_text: text, display_text_ready: ready, display_text_updated_at_ms: 100, payload: { ...(status ? { status } : {}), metadata: { message_kind: "commentary", public_commentary: true } } });
    const answer = (text: string, status?: string) => ({ event_name: "message.assistant", display_text: text, display_text_ready: true, display_text_updated_at_ms: 200, payload: { ...(status ? { status } : {}), metadata: { message_kind: "message" } } });
    const at = (...ev: unknown[]) => normaliseHistory({ result: { chat_events: [user, ...ev] } })!.turns[0];
    // Snapshots in the order the capture saw them (every 1.5 s).
    expect(turnLooksDone(at(commentary("", false)))).toBe(false);
    const pre = at(commentary("Mình sẽ viết bài khoảng 1200 từ…", true, "completed"));
    expect(pre.assistant).toMatchObject({ text: "Mình sẽ viết bài khoảng 1200 từ…", final: false });
    expect(turnLooksDone(pre)).toBe(false);
    const streaming = at(commentary("Mình sẽ viết bài khoảng 1200 từ…", true, "completed"), answer("Lịch s"));
    expect(streaming.assistant).toMatchObject({ text: "Lịch s", ready: true, final: false });
    expect(turnLooksDone(streaming)).toBe(false);
    const done = at(commentary("Mình sẽ viết bài khoảng 1200 từ…", true, "completed"), answer("Lịch sử …\ncode=C1", "completed"));
    expect(done.assistant).toEqual({ text: "Lịch sử …\ncode=C1", ready: true, final: true, updatedAtMs: 200 });
    expect(turnLooksDone(done)).toBe(true);
    // A second answer message still streaming after a finished one keeps the turn open.
    expect(turnLooksDone(at(answer("Phần 1", "completed"), answer("Phần")))).toBe(false);
  });
});

describe("Build 2.0 R90/R96 — signals and proxy guard", () => {
  it("classifies Muse's own signals; unknown errors are technical", () => {
    expect(classifyGatewaySignal(403, null, "We've detected unusual activity")).toBe("anomaly");
    expect(classifyGatewaySignal(200, "checkpoint_required", null)).toBe("checkpoint");
    expect(classifyGatewaySignal(429, null, null)).toBe("quota");
    expect(classifyGatewaySignal(401, null, null)).toBe("needs_login");
    expect(classifyGatewaySignal(502, null, "bad gateway")).toBeNull();
  });
  it("DIRECT anywhere in the proxy resolution blocks the channel", () => {
    expect(isDirect("PROXY 10.0.0.1:8080")).toBe(false);
    expect(isDirect("SOCKS5 10.0.0.1:1080")).toBe(false);
    expect(isDirect("DIRECT")).toBe(true);
    expect(isDirect("PROXY 10.0.0.1:8080; DIRECT")).toBe(true);
  });
});

describe("Build 2.0 AC-GW-09 — every page reply is schema-checked", () => {
  const page = (answers: Record<string, unknown>, proxy = "PROXY 10.0.0.1:8080"): ChannelPage => ({
    eval: async <T,>(code: string) => {
      if (code.startsWith("typeof window.__msg")) return true as T;
          if (code === "location.origin") return "https://muse.ai" as T;
      for (const [k, v] of Object.entries(answers)) if (code.includes(`__msg.${k}(`)) return v as T;
      return undefined as T;
    },
    resolveProxy: async () => proxy,
    memoryBytes: () => null,
    destroy: () => undefined,
  });

  it("a malformed or oversized reply is a protocol mismatch; a DIRECT proxy never connects", async () => {
    const bad = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: null }, poll: { events: "nope" } }), script: () => "" });
    await bad.connect();
    await expect(bad.poll()).rejects.toMatchObject({ reason: "protocol_mismatch" });
    const huge = new ElectronHttpChannel({
      openPage: async () => page({ connect: { ok: true, vmState: null }, fileStart: { fid: "f1", status: 200, contentType: "image/png", length: null, reset: null }, fileNext: { b64: "A".repeat(6_000_000), done: true, reset: null, timedOut: false } }),
      script: () => "",
    });
    await huge.connect();
    await expect(huge.fetchFile("/workspace/a.png", 10_000_000, new AbortController().signal)).rejects.toMatchObject({ reason: "protocol_mismatch" });
    const direct = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: null } }, "DIRECT"), script: () => "" });
    await expect(direct.connect()).rejects.toBeInstanceOf(ChannelError);
    await expect(direct.connect()).rejects.toMatchObject({ reason: "proxy" });
    const deniedDirect = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: null } }, "DIRECT"), script: () => "", allowDirect: () => false });
    await expect(deniedDirect.connect()).rejects.toMatchObject({ reason: "proxy" });
    const systemDirect = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: null } }, "DIRECT"), script: () => "", allowDirect: () => true });
    await expect(systemDirect.connect()).resolves.toBeUndefined();
  });

  it("a channel page that is Chromium's error page (its first load failed on the network) is thrown away; the next attempt loads a fresh one and connects (Thử B 06/12: dead until the app was restarted)", async () => {
    let opened = 0;
    let destroyed = 0;
    const connects: number[] = [];
    const ch = new ElectronHttpChannel({
      openPage: async () => {
        const n = ++opened;
        return {
          eval: async <T,>(code: string) => {
            // The client is installed on the error page too — that is what kept it alive.
            if (code.startsWith("typeof window.__msg")) return true as T;
            if (code === "location.origin") return (n === 1 ? "chrome-error://chromewebdata" : "https://muse.ai") as T;
            if (code.includes("__msg.connect(")) {
              connects.push(n);
              return (n === 1 ? { ok: false, reason: "connect_failed", step: "network", status: 0, message: "Không kết nối được tới Muse qua mạng/proxy của tài khoản" } : { ok: true, vmState: null }) as T;
            }
            return undefined as T;
          },
          resolveProxy: async () => "PROXY 10.0.0.1:8080",
          memoryBytes: () => null,
          destroy: () => void destroyed++,
        };
      },
      script: () => "",
    });
    await expect(ch.connect()).rejects.toMatchObject({ reason: "connect_failed", message: "Không kết nối được tới Muse qua mạng/proxy của tài khoản" });
    // Nothing was asked of the dead page, and it is gone.
    expect([connects, destroyed, ch.hasPage(), ch.isOpen()]).toEqual([[], 1, false, false]);
    expect(await ch.probe()).toMatchObject({ ok: false });
    expect(opened).toBe(2); // the probe opened the fresh page; its own probe() call has no fake answer here
    await ch.connect();
    expect([opened, connects, ch.isOpen(), destroyed]).toEqual([2, [2], true, 1]);

    // Through the reconnect ladder one call is enough: attempt 1 drops the page, attempt 2 connects.
    opened = 0;
    const logs: unknown[][] = [];
    const again = new ElectronHttpChannel({
      openPage: async () => {
        const n = ++opened;
        return {
          eval: async <T,>(code: string) => {
            if (code.startsWith("typeof window.__msg")) return true as T;
            if (code === "location.origin") return (n === 1 ? "null" : "https://muse.ai") as T;
            if (code.includes("__msg.connect(")) return { ok: true, vmState: null } as T;
            return undefined as T;
          },
          resolveProxy: async () => "PROXY 10.0.0.1:8080",
          memoryBytes: () => null,
          destroy: () => undefined,
        };
      },
      script: () => "",
    });
    const m = new ExecutionManager({ channelFor: () => again, now: () => Date.now(), log: (...a) => void logs.push(a), changed: () => undefined, switchedToUi: () => undefined, incompatible: () => undefined, httpEnabled: () => true, timings: { reconnectDelaysMs: [1, 1, 1] } });
    await m.ensureConnected("acc-9");
    expect([opened, again.isOpen()]).toEqual([2, true]);
    expect(logs).toContainEqual(["info", "path", "gw.reconnect", { id: "acc-9", attempt: 1 }]);
  });

  it("the wake trace of a connect — successful or not — reaches the log through the checked page reply; an oversized trace is a protocol mismatch", async () => {
    const mgr = (ch: ElectronHttpChannel, logs: unknown[][]) =>
      new ExecutionManager({ channelFor: () => ch, now: () => Date.now(), log: (...a) => void logs.push(a), changed: () => undefined, switchedToUi: () => undefined, incompatible: () => undefined, httpEnabled: () => true, timings: { reconnectDelaysMs: [] } });
    const wake = { states: ["SUSPENDED", "UNKNOWN"], ms: 10_000, tries: 2 };
    const okLogs: unknown[][] = [];
    const ok = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: "UNKNOWN", woke: true, wake } }), script: () => "" });
    await mgr(ok, okLogs).ensureConnected("acc-1");
    expect(okLogs).toEqual([["info", "path", "gw.wake", { id: "acc-1", ...wake }]]);

    const failLogs: unknown[][] = [];
    const never = { states: ["SUSPENDED"], ms: 90_000, tries: 0 };
    const failed = new ElectronHttpChannel({
      openPage: async () => page({ connect: { ok: false, reason: "connect_failed", step: "wake", status: null, message: "Máy chạy Muse của tài khoản chưa thức dậy", wake: never } }),
      script: () => "",
    });
    await expect(mgr(failed, failLogs).ensureConnected("acc-2")).rejects.toMatchObject({ reason: "connect_failed" });
    expect(failLogs).toEqual([["warn", "path", "gw.wake", { id: "acc-2", failed: true, ...never }]]);

    // A connect that did not wake logs nothing about a wake.
    const quietLogs: unknown[][] = [];
    const quiet = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: "RUNNING", woke: false } }), script: () => "" });
    await mgr(quiet, quietLogs).ensureConnected("acc-3");
    expect(quietLogs).toEqual([]);

    const bad = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: true, vmState: null, woke: true, wake: { states: Array(13).fill("X"), ms: 1, tries: 1 } } }), script: () => "" });
    await expect(bad.connect()).rejects.toMatchObject({ reason: "protocol_mismatch" });
  });

  it("downloads are streamed: pieces arrive over several pulls, at most 2 files per page at once, lengths are checked", async () => {
    let live = 0;
    let peak = 0;
    const pulls = new Map<string, number>();
    let seq = 0;
    const ch = new ElectronHttpChannel({
      openPage: async () => ({
        eval: async <T,>(code: string) => {
          if (code.startsWith("typeof window.__msg")) return true as T;
          if (code === "location.origin") return "https://muse.ai" as T;
          if (code.includes("__msg.connect(")) return { ok: true, vmState: null } as T;
          if (code.includes("__msg.fileStart(")) {
            live++;
            peak = Math.max(peak, live);
            const short = code.includes("short.mp4");
            return { fid: `f${++seq}${short ? "s" : ""}`, status: 200, contentType: "video/mp4", length: short ? 9 : 6, reset: null } as T;
          }
          if (code.includes("__msg.fileNext(")) {
            const fid = /fileNext\("([^"]+)"/.exec(code)![1];
            const n = (pulls.get(fid) ?? 0) + 1;
            pulls.set(fid, n);
            await new Promise((r) => setTimeout(r, 5));
            // 1st pull: nothing yet; 2nd and 3rd: 3 bytes each; the 3rd is the end.
            if (n === 1) return { b64: "", done: false, reset: null, timedOut: true } as T;
            return { b64: Buffer.from(n === 2 ? [1, 2, 3] : [4, 5, 6]).toString("base64"), done: n >= 3, reset: null, timedOut: false } as T;
          }
          if (code.includes("__msg.fileDone(")) {
            live--;
            return true as T;
          }
          return undefined as T;
        },
        resolveProxy: async () => "PROXY 10.0.0.1:8080",
        memoryBytes: () => null,
        destroy: () => undefined,
      }),
      script: () => "",
    });
    await ch.connect();
    const got = await Promise.all([1, 2, 3, 4, 5].map((i) => ch.fetchFile(`/workspace/v${i}.mp4`, 1_000, new AbortController().signal)));
    expect(got.map((g) => [...g.data])).toEqual(Array(5).fill([1, 2, 3, 4, 5, 6]));
    expect(peak).toBe(2);
    expect(live).toBe(0);
    // Muse said 9 bytes but the stream ended after 6 → a failed download, never a short file.
    await expect(ch.fetchFile("/workspace/short.mp4", 1_000, new AbortController().signal)).rejects.toMatchObject({ reason: "fetch_failed", message: expect.stringMatching(/thiếu byte \(6\/9\)/) });
    // More bytes than the job allows → refused while streaming.
    await expect(ch.fetchFile("/workspace/v6.mp4", 4, new AbortController().signal)).rejects.toMatchObject({ reason: "fetch_failed", message: expect.stringMatching(/quá lớn/) });
    expect(live).toBe(0);
  });

  it("live 01/11: a socket Muse closed while nothing polled is noticed by checkOpen and by any failed call, so the next use reconnects", async () => {
    let socketOpen = false;
    let connects = 0;
    const ch = new ElectronHttpChannel({
      openPage: async () => ({
        eval: async <T,>(code: string) => {
          if (code.startsWith("typeof window.__msg")) return true as T;
          if (code === "location.origin") return "https://muse.ai" as T;
          if (code.includes("__msg.state()")) return { installed: true, open: socketOpen, openedAt: null, closedCode: socketOpen ? null : 1006, errors: 0 } as T;
          if (code.includes("__msg.connect(")) {
            connects++;
            socketOpen = true;
            return { ok: true, vmState: null } as T;
          }
          if (code.includes("__msg.history(")) {
            if (!socketOpen) throw new Error("Kết nối đã đóng");
            return { status: 200, history: { turns: [], userMsgs: 0, unknownShape: false }, reset: null } as T;
          }
          return undefined as T;
        },
        resolveProxy: async () => "PROXY 10.0.0.1:8080",
        memoryBytes: () => null,
        destroy: () => undefined,
      }),
      script: () => "",
    });
    await ch.connect();
    expect([ch.isOpen(), connects]).toEqual([true, 1]);
    socketOpen = false; // code 1006 while idle: the last known state still says open
    expect(ch.isOpen()).toBe(true);
    expect(await ch.checkOpen()).toBe(false);
    expect(ch.isOpen()).toBe(false);
    await ch.connect();
    expect([ch.isOpen(), connects]).toEqual([true, 2]);
    await ch.connect(); // still open: no second socket
    expect(connects).toBe(2);
    socketOpen = false;
    await expect(ch.history("s1")).rejects.toMatchObject({ reason: "stream_lost" });
    expect(ch.isOpen()).toBe(false);
  });

  it("AC-GW-05/R94: an idle close keeps the light page for the unload delay (the next job reuses it), then unloads it; unloadPage drops it at once", async () => {
    let opened = 0;
    let destroyed = 0;
    let socketCloses = 0;
    const mk = () =>
      new ElectronHttpChannel({
        openPage: async () => {
          opened++;
          return {
            eval: async <T,>(code: string) => {
              if (code.startsWith("typeof window.__msg")) return true as T;
          if (code === "location.origin") return "https://muse.ai" as T;
              if (code.includes("__msg.connect(")) return { ok: true, vmState: null } as T;
              if (code.includes("__msg.close()")) {
                socketCloses++;
                return true as T;
              }
              return undefined as T;
            },
            resolveProxy: async () => "PROXY 10.0.0.1:8080",
            memoryBytes: () => null,
            destroy: () => void destroyed++,
          };
        },
        script: () => "",
        unloadAfterMs: 60,
      });
    const ch = mk();
    await ch.connect();
    ch.close();
    expect(ch.isOpen()).toBe(false);
    expect(ch.hasPage()).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(socketCloses).toBe(1);
    expect(destroyed).toBe(0);
    // Used again before the delay: same page, no reload, and the pending unload is cancelled.
    await ch.connect();
    expect(opened).toBe(1);
    await new Promise((r) => setTimeout(r, 80));
    expect(destroyed).toBe(0);
    ch.close();
    await new Promise((r) => setTimeout(r, 90));
    expect(destroyed).toBe(1);
    expect(ch.hasPage()).toBe(false);
    // The next job opens a fresh page normally.
    await ch.connect();
    expect(opened).toBe(2);
    expect(ch.isOpen()).toBe(true);
    ch.close({ unloadPage: true });
    await new Promise((r) => setTimeout(r, 5));
    expect(destroyed).toBe(2);
    expect(ch.hasPage()).toBe(false);
  });

  it("401/403 once is a technical failure; twice in a row is needs_login (R90)", async () => {
    const ch = new ElectronHttpChannel({ openPage: async () => page({ connect: { ok: false, reason: "connect_failed", step: "token", status: 401, message: "unauthorized" } }), script: () => "" });
    await expect(ch.connect()).rejects.toMatchObject({ reason: "connect_failed" });
    await expect(ch.connect()).rejects.toMatchObject({ reason: "needs_login" });
  });

  describe("a suspended Muse machine is woken before connecting (live 01/11: idle accounts report SUSPENDED)", () => {
    // Virtual clock: each 2 s wait between session reads advances time without sleeping.
    const fastClock = (env: GatewayEnv) => {
      let t = 0;
      env.now = () => t;
      env.setTimeout = (fn, ms) => (ms === 2_000 ? ((t += ms), setTimeout(fn, 0)) : setTimeout(fn, ms));
      return env;
    };
    it("SUSPENDED → POST /api/hatch/vm/wake {vm_id, retry_count:0} → RUNNING → connects", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["SUSPENDED", "SUSPENDED", "RUNNING"], calls })));
      const r = await c.connect();
      expect(r).toMatchObject({ vmState: "RUNNING", woke: true });
      expect(c.isOpen()).toBe(true);
      const wakes = calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!));
      expect(wakes).toEqual([{ vm_id: "vm-123", retry_count: 0 }]);
      // The token is asked for only after the machine reports RUNNING.
      const order = calls.map((x) => x.url.split("?")[0]);
      expect(order.indexOf("/api/hatch/token")).toBeGreaterThan(order.lastIndexOf("/api/session"));
    });
    it("a running machine is not woken", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["RUNNING"], calls })));
      expect(await c.connect()).toMatchObject({ woke: false });
      expect(calls.some((x) => x.url === "/api/hatch/vm/wake")).toBe(false);
    });
    it("UNKNOWN (live 17/11 and 04/12: the socket opens at once, a wake-first wait failed after 90 s) connects without waiting for a wake — one is sent along, and its answer is never awaited", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], calls, wakeNeverAnswers: true })));
      expect(await c.connect()).toEqual({ vmState: "UNKNOWN", woke: false });
      expect(c.isOpen()).toBe(true);
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!))).toEqual([{ vm_id: "vm-123", retry_count: 0 }]);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(1);
    });
    it("the background watch (wake: false) on UNKNOWN connects and wakes nothing", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], calls })));
      expect(await c.connect({ wake: false })).toEqual({ vmState: "UNKNOWN", woke: false });
      expect(calls.some((x) => x.url === "/api/hatch/vm/wake")).toBe(false);
    });
    // Long waits (a socket or a handshake that gets no answer) pass in 40 ms and move the virtual clock by their
    // length; a socket that does answer has cleared its wait long before that.
    const longClock = (env: GatewayEnv, seen: number[]) => {
      let t = 0;
      env.now = () => t;
      env.setTimeout = (fn, ms) => {
        seen.push(ms);
        if (ms === 2_000) return (t += ms), setTimeout(fn, 0);
        if (ms >= 10_000) return setTimeout(() => ((t += ms), fn()), 40);
        return setTimeout(fn, ms);
      };
      return env;
    };
    it("cold start 06/12 (Thử A 103 s, Thử B 66 s): UNKNOWN for a machine that is asleep — the wake goes out before the first socket, which gets 15 s instead of 30; then the next wake at once and the socket opens", async () => {
      const calls: { url: string; body?: string }[] = [];
      const seen: number[] = [];
      const c = new GatewayClient(longClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], socketHangs: 1, calls }), seen));
      const r = await c.connect();
      expect(r).toEqual({ vmState: "UNKNOWN", woke: true, wake: { states: ["UNKNOWN"], ms: 2_000, tries: 1 } });
      expect(c.isOpen()).toBe(true);
      const order = calls.map((x) => x.url.split("?")[0]);
      expect(order.indexOf("/api/hatch/vm/wake")).toBeLessThan(order.indexOf("socket"));
      expect(seen[0]).toBe(VM_UNSURE_SOCKET_MS);
      expect(VM_UNSURE_SOCKET_MS).toBe(15_000);
      // 15 s after the wake that went along, the wait sends the next one (numbered on) without a pause.
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!).retry_count)).toEqual([0, 1]);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(2);
    });
    it("a machine that is still waking may take the socket and stay silent: after the wake that went along, a handshake without an answer goes on to the wake wait instead of failing the connect", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(longClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], socketSilent: 1, calls }), []));
      const r = await c.connect();
      expect(r).toMatchObject({ vmState: "UNKNOWN", woke: true, wake: { states: ["UNKNOWN"], tries: 1 } });
      expect(c.isOpen()).toBe(true);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(2);
    });
    it("a running machine keeps the full 30 s for its socket, and a handshake that fails there is still an error (no wake was sent)", async () => {
      const calls: { url: string; body?: string }[] = [];
      const seen: number[] = [];
      const c = new GatewayClient(longClock(fakeGateway({ handler: () => undefined, vmStates: ["RUNNING"], socketSilent: 1, calls }), seen));
      await expect(c.connect()).rejects.toMatchObject({ reason: "connect_failed", detail: { step: "handshake" } });
      expect(seen[0]).toBe(SOCKET_OPEN_MS);
      expect(calls.some((x) => x.url === "/api/hatch/vm/wake")).toBe(false);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(1);
    });
    it("two callers at once (the health probe while a job connects) share one connect: one session read, one socket, both get the connection", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fakeGateway({ handler: () => undefined, vmStates: ["RUNNING"], calls }));
      const [a, b, third] = await Promise.all([c.connect(), c.connect({ wake: false }), c.connect()]);
      expect(a).toEqual({ vmState: "RUNNING", woke: false });
      expect([b, third]).toEqual([a, a]);
      expect(c.isOpen()).toBe(true);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(1);
      expect(calls.filter((x) => x.url.startsWith("/api/session"))).toHaveLength(1);
      // Afterwards a new connect is a new connect.
      await c.connect();
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(2);
    });
    it("a caller that waited for a connect that failed tries for itself afterwards", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fakeGateway({ handler: () => undefined, vmStates: ["DISABLED", "RUNNING"], calls }));
      const [first, second] = await Promise.allSettled([c.connect(), c.connect()]);
      expect(first).toMatchObject({ status: "rejected", reason: { detail: { step: "disabled" } } });
      expect(second).toMatchObject({ status: "fulfilled", value: { vmState: "RUNNING", woke: false } });
      expect(c.isOpen()).toBe(true);
      expect(calls.map((x) => x.url.split("?")[0])).toEqual(["/api/session", "/api/session", "/api/hatch/token", "/api/hatch/noise-notary-token", "socket"]);
    });
    it("UNKNOWN whose first socket opens by itself but slowly (the machine was waking) says so — woke, how long, no extra tries — so the log can explain a slow cold start; under 5 s it is an ordinary connect", async () => {
      const slowed = (ms: number) => {
        const env = fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"] });
        let t = 0;
        env.now = () => t;
        const open = env.openSocket;
        env.openSocket = (u) => ((t += ms), open(u));
        return new GatewayClient(env);
      };
      expect(await slowed(8_000).connect()).toEqual({ vmState: "UNKNOWN", woke: true, wake: { states: ["UNKNOWN"], ms: 8_000, tries: 0 } });
      expect(await slowed(3_000).connect()).toEqual({ vmState: "UNKNOWN", woke: false });
    });
    it("vmConnectFirst: running states, a missing state and UNKNOWN only", () => {
      for (const s of [undefined, "", "RUNNING", "live", "ready", "UNKNOWN", "unknown"]) expect(vmConnectFirst(s)).toBe(true);
      for (const s of ["SUSPENDED", "STOPPED", "STARTING", "DISABLED"]) expect(vmConnectFirst(s)).toBe(false);
    });
    it("a DISABLED machine (Muse disconnected the account) fails at once as step disabled, without waking, and reads as a checkpoint", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["DISABLED"], calls })));
      const err = await c.connect().catch((e: unknown) => e);
      expect(err).toMatchObject({ reason: "connect_failed", detail: { step: "disabled" } });
      expect(classifyGatewaySignal(200, "disabled", (err as Error).message)).toBe("checkpoint");
      expect(calls.some((x) => x.url === "/api/hatch/vm/wake" || x.url === "/api/hatch/token")).toBe(false);
    });
    it("no HTTP answer at all (dead proxy) fails as step network — not as Muse having no machine — and asks nothing else", async () => {
      const calls: { url: string; body?: string }[] = [];
      const env = fastClock(fakeGateway({ handler: () => undefined, calls }));
      const c = new GatewayClient({ ...env, fetch: (url: string) => (calls.push({ url }), Promise.reject(new TypeError("Failed to fetch"))) } as never);
      const err = await c.connect().catch((e: unknown) => e);
      expect(err).toMatchObject({ reason: "connect_failed", detail: { step: "network", status: 0 } });
      expect((err as Error).message).toMatch(/mạng\/proxy/);
      expect(classifyGatewaySignal(0, "network", (err as Error).message)).toBeNull();
      expect(calls.map((x) => x.url)).toEqual(["/api/session?vm_state=live"]);
    });
    it("after a wake Muse may answer UNKNOWN for a machine that is up: the socket is tried while it says so, a failed try only means 'not up yet' (cold starts 06/12)", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["SUSPENDED", "SUSPENDED", "UNKNOWN"], socketFails: 1, calls })));
      const r = await c.connect();
      // Reads at 2 s (SUSPENDED) and 4 s (UNKNOWN → first try fails); the next try is 5 s later at the earliest → 10 s.
      expect(r).toEqual({ vmState: "UNKNOWN", woke: true, wake: { states: ["SUSPENDED", "UNKNOWN"], ms: 10_000, tries: 2 } });
      expect(c.isOpen()).toBe(true);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(2);
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!))).toEqual([{ vm_id: "vm-123", retry_count: 0 }]);
    });
    it("public issues #13/#14/#17 on the channel: UNKNOWN for a machine that is asleep → the socket fails once, one wake, the socket is tried again until it opens", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], socketFails: 2, calls })));
      const r = await c.connect();
      expect(r).toEqual({ vmState: "UNKNOWN", woke: true, wake: { states: ["UNKNOWN"], ms: 8_000, tries: 2 } });
      expect(c.isOpen()).toBe(true);
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(3);
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!).retry_count)).toEqual([0]);
    });
    it("UNKNOWN with a socket that never opens fails as step wake after 90 s; the tries are spaced (15, not one per read) and the trace says what was seen", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["UNKNOWN"], socketFails: Infinity, calls })));
      const err = (await c.connect().catch((e: unknown) => e)) as { reason: string; detail: { step: string; wake: unknown } };
      expect(err).toMatchObject({ reason: "connect_failed", detail: { step: "wake", wake: { states: ["UNKNOWN"], ms: 90_000, tries: 15 } } });
      expect(calls.filter((x) => x.url === "socket")).toHaveLength(1 + 15);
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!).retry_count)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    });
    it("a refused token during the wake is not waited out: it fails at once as step token", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["SUSPENDED", "UNKNOWN"], tokenStatus: 401, calls })));
      await expect(c.connect()).rejects.toMatchObject({ reason: "connect_failed", detail: { step: "token", status: 401 } });
      expect(calls.filter((x) => x.url === "/api/hatch/vm/wake")).toHaveLength(1);
      expect(calls.some((x) => x.url === "socket")).toBe(false);
    });
    it("a machine that never wakes fails as connect_failed step wake after 90 s, re-sending the wake every 10 s", async () => {
      const calls: { url: string; body?: string }[] = [];
      const c = new GatewayClient(fastClock(fakeGateway({ handler: () => undefined, vmStates: ["SUSPENDED"], calls })));
      await expect(c.connect()).rejects.toMatchObject({ reason: "connect_failed", detail: { step: "wake" } });
      const wakes = calls.filter((x) => x.url === "/api/hatch/vm/wake").map((x) => JSON.parse(x.body!).retry_count);
      expect(wakes).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(calls.some((x) => x.url === "/api/hatch/token")).toBe(false);
    });
  });
});

