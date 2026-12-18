import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { readZip } from "../src/main/zip";
import { ARCHIVE_MANIFEST } from "../src/shared/employee";
import { TASK_LABEL } from "../src/shared/employee/tasks";
import { tl } from "../src/shared/i18n";
import { makeApi, type ApiRig } from "./apiHelpers";
import { seedAccounts } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

// Build 4.0 P7 — the `new-muse` command line (AC-API-06, AC-API-07). Every case starts the real file as its own
// process, the way a terminal or an agent's shell does, against the real API server on the real coordinator and the
// employee/task services (fake Muse underneath): what is checked is what a caller gets — stdout, stderr, exit code.

const CLI_DIR = path.resolve(__dirname, "../cli");
const CLI = path.join(CLI_DIR, "new-muse.mjs");
const PKG = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8")) as { version: string };
const WIN = process.platform === "win32";
/** The app's runtime (Electron), when this checkout has it: what the installed launcher starts the command line with. */
const APP_RUNTIME = ((): string | null => {
  try {
    const home = path.resolve(__dirname, "../node_modules/electron");
    const exe = path.join(home, "dist", fs.readFileSync(path.join(home, "path.txt"), "utf8").trim());
    return fs.existsSync(exe) ? exe : null;
  } catch {
    return null;
  }
})();

let h: StaffHarness;
let rig: ApiRig;
let A: string, B: string;
let staffKey: string;
let pump: NodeJS.Timeout;
let dir: string;
let cfg: string;
const servers: http.Server[] = [];

async function open(opts: Parameters<typeof makeStaffHarness>[0] = {}): Promise<void> {
  h = makeStaffHarness(opts);
  [A, B] = await seedAccounts(h, ["Thử A", "Thử B"]);
  rig = await makeApi(h, { deps: { staff: { employees: h.staff, tasks: h.tasks } } });
  staffKey = rig.api.createKey("Quản lý", "staff").token;
  // The app's scheduler ticks by itself; here the test keeps it going so tasks start and long polls end.
  pump = setInterval(() => h.coord.runScheduler(), 10);
}
async function shut(): Promise<void> {
  clearInterval(pump);
  await rig.close();
  await h.staff.idle().catch(() => undefined);
  await Promise.race([h.coord.idle(), new Promise((r) => setTimeout(r, 3000))]);
  await h.coord.stop();
  h.close();
}
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "m4cli-"));
  cfg = path.join(dir, "conf", "new-muse", "config.json");
  await open();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(() => r(null)));
  await shut();
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Out {
  code: number | null;
  out: string;
  err: string;
  raw: Buffer;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
interface RunOpts {
  /** The key in NEW_MUSE_KEY; null = none (default: the staff key). */
  key?: string | null;
  /** NEW_MUSE_URL; null = none (default: the test server). */
  url?: string | null;
  stdin?: string;
  env?: Record<string, string>;
  lang?: string;
}
function baseEnv(o: RunOpts): Record<string, string> {
  const env: Record<string, string> = { NEW_MUSE_CONFIG: cfg, NEW_MUSE_LANG: o.lang ?? "en", HOME: dir, USERPROFILE: dir, APPDATA: dir };
  for (const k of ["SystemRoot", "PATH", "Path", "TEMP", "TMP"]) if (process.env[k]) env[k] = process.env[k]!;
  if (o.url !== null) env.NEW_MUSE_URL = o.url ?? rig.base;
  if (o.key !== null) env.NEW_MUSE_KEY = o.key ?? staffKey;
  return { ...env, ...o.env };
}
function start(command: string, args: string[], env: Record<string, string>, stdin?: string, shell = false): Promise<Out> {
  return new Promise((resolve, reject) => {
    // shell: the line goes to the system's command interpreter as written (cmd.exe for a .cmd file).
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const kill = setTimeout(() => child.kill(), 45_000);
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(kill);
      const raw = Buffer.concat(out);
      const text = raw.toString("utf8");
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      resolve({ code, out: text, err: Buffer.concat(err).toString("utf8"), raw, json });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin ?? "");
  });
}
/** Runs `new-muse <args>` as its own process. */
const cli = (args: string[], o: RunOpts = {}): Promise<Out> => start(process.execPath, [CLI, ...args], baseEnv(o), o.stdin);

const fsOf = (id: string) => FakeHttpChannel.fsOf(id);
const IDENTITY = "Tôi là Biên kịch — viết kịch bản ba hồi\n";
const sent = (id: string) => (h.gwCfg(id).sent ?? []).map((s) => s.prompt);
/** The employee “Biên kịch” (handle bien-kich) on account A. */
async function bienKich(): Promise<void> {
  fsOf(A).seed("IDENTITY.md", IDENTITY).seed("SOUL.md", "Giọng ấm, câu ngắn\n").seed("memory/2026-12-04.md", "hôm nay viết ba cảnh\n");
  const r = await rig.req("POST", "/v1/employees", { token: staffKey, json: { name: "Biên kịch", account: "Thử A" } });
  expect(r.status, r.body.toString()).toBe(201);
}
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void;
/** A stand-in server for what the real app never does (hang up, redirect, echo a header). */
async function fake(handler: Handler): Promise<{ url: string; hits: { method: string; url: string }[] }> {
  const hits: { method: string; url: string }[] = [];
  const s = http.createServer((req, res) => {
    hits.push({ method: req.method ?? "", url: req.url ?? "" });
    req.resume();
    handler(req, res, hits.length);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, hits };
}
/** An address nothing listens on. */
async function closedUrl(): Promise<string> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(() => r(null)));
  return `http://127.0.0.1:${port}`;
}
const ZIP_LIMITS = { maxEntries: 5000, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024 };
const SPEC_COMMANDS = ["status", "employees", "employee", "assign", "task", "wait", "reply", "cancel", "tasks", "sync", "files", "cat", "export", "import", "accounts", "swap", "login"];

describe("AC-API-06 the new-muse command line: commands, --json, exit codes", () => {
  it("names the build it came with, lists every command of the spec in both languages, and answers wrong use with exit 1", async () => {
    const v = await cli(["--version"], { key: null });
    expect(v).toMatchObject({ code: 0, out: `${PKG.version}\n`, err: "" });
    expect((await cli(["--version", "--json"], { key: null })).json).toEqual({ version: PKG.version });
    const help = await cli(["help"], { key: null });
    expect(help.code).toBe(0);
    for (const c of SPEC_COMMANDS) expect(help.out, c).toMatch(new RegExp(`^  ${c}( |$)`, "m"));
    expect(help.out).toContain("Exit codes: 0 done · 1 wrong use");
    const vi = await cli(["--help"], { key: null, lang: "vi" });
    expect(vi.out).toContain("Cách dùng: new-muse <lệnh>");
    for (const c of SPEC_COMMANDS) expect(vi.out, c).toMatch(new RegExp(`^  ${c}( |$)`, "m"));
    // Wrong use: nothing on stdout, one line that says what is wrong, exit 1 — and nothing was sent anywhere.
    const wrong: string[][] = [[], ["bogus"], ["assign", "bien-kich"], ["status", "extra"], ["status", "--wait"], ["tasks", "--limit", "0"], ["tasks", "--limit", "abc"], ["status", "--nope"], ["swap", "bien-kich"], ["swap", "bien-kich", "--to", "Thử B", "--clean", "--merge"], ["assign", "bien-kich", "   "], ["status", "--url", "ftp://x"], ["status", "--url"], ["__proto__"]];
    for (const args of wrong) {
      const r = await cli(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.out, args.join(" ")).toBe("");
      expect(r.err, args.join(" ")).toMatch(/^new-muse: \S/);
    }
    const j = await cli(["bogus", "--json"]);
    expect(j.code).toBe(1);
    expect(j.json).toMatchObject({ error: { code: "usage" } });
    expect(sent(A)).toEqual([]);
  }, 60_000);

  it("status, employees, employee: words for a person, the app's own answer with --json; a key without the staff permission never learns the account", async () => {
    await bienKich();
    const s = await cli(["status"]);
    expect(s.code, s.err).toBe(0);
    expect(s.out).toContain(rig.base);
    expect(s.out).toContain("Key: Quản lý (manage employees)");
    expect(s.out).toMatch(/Accounts: 2 — ready \d/);
    expect(s.out).toMatch(/Employees: 1/);
    const sj = await cli(["status", "--json"]);
    expect(sj.json).toMatchObject({ url: rig.base, status: { key: { name: "Quản lý", scope: "staff" }, accounts: { total: 2 } }, employees: [{ handle: "bien-kich" }] });

    const list = await cli(["employees"]);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/^HANDLE\s+NAME\s+STATUS\s+TASKS\s+ACCOUNT\s+LAST BACKUP$/m);
    expect(list.out).toMatch(/^bien-kich\s+Biên kịch\s+.*Thử A/m);
    const asAgent = await cli(["employees"], { key: rig.gen });
    expect(asAgent.out).toMatch(/^bien-kich\s+Biên kịch\s+.*has one/m);
    expect(asAgent.out + (await cli(["employee", "bien-kich", "--json"], { key: rig.gen })).out).not.toContain("Thử A");

    const one = await cli(["employee", "bien-kich"]);
    expect(one.out).toContain("Biên kịch (bien-kich)");
    expect(one.out).toContain("Account: Thử A");
    expect(one.out).toMatch(/Profile: 3 files/);
    // The exact name works where the handle does.
    expect((await cli(["employee", "Biên kịch", "--json"])).json).toMatchObject({ employee: { handle: "bien-kich", account: "Thử A", files: 3 } });
    const none = await cli(["employee", "khong-co"]);
    expect(none).toMatchObject({ code: 1, out: "" });
    expect(none.err).toContain("(not_found)");
    const noneJson = await cli(["employee", "khong-co", "--json"]);
    expect(noneJson.code).toBe(1);
    expect(noneJson.json).toMatchObject({ error: { status: 404, code: "not_found" } });
  }, 60_000);

  it("assign → wait → task → reply → tasks: the code on stdout, the answer on stdout, the rest on stderr, exit 0", async () => {
    await bienKich();
    const given = await cli(["assign", "bien-kich", "Viết dàn ý ba hồi"]);
    expect(given.code, given.err).toBe(0);
    expect(given.out).toMatch(/^V-\d{4}\n$/);
    expect(given.err).toContain("given to Biên kịch");
    const code = given.out.trim();

    const waited = await cli(["wait", code]);
    expect(waited).toMatchObject({ code: 0, out: "Trả lời: Viết dàn ý ba hồi\n" });
    expect(waited.err).toContain(`${code} · ${tl("en", TASK_LABEL.done)}`);

    const shown = await cli(["task", code]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(`${code} · Biên kịch (bien-kich) · ${tl("en", TASK_LABEL.done)}`);
    expect(shown.out).toContain("[1] ▸ Viết dàn ý ba hồi");
    expect(shown.out).toContain("[1] ◂ Trả lời: Viết dàn ý ba hồi");
    expect(shown.out).toContain("account Thử A");
    expect((await cli(["task", code, "--json"])).json).toMatchObject({ task: { id: code, status: "done", turns: [{ no: 1, message: "Viết dàn ý ba hồi" }] } });
    // The same task in Vietnamese: the app answers in the language the command asks for (AC-API-05).
    expect((await cli(["task", code], { lang: "vi" })).out).toContain(`${code} · Biên kịch (bien-kich) · ${TASK_LABEL.done}`);
    expect((await cli(["task", code, "--lang", "vi"])).out).toContain(`· ${TASK_LABEL.done}`);

    const replied = await cli(["reply", code, "Thêm một cảnh mở đầu", "--wait"]);
    expect(replied.code, replied.err).toBe(0);
    expect(replied.out).toContain("Thêm một cảnh mở đầu");
    expect((await cli(["task", code, "--json"])).json.task.turns).toHaveLength(2);

    // Standard input, a title, and the whole answer as JSON in one call.
    const piped = await cli(["assign", "bien-kich", "-", "--title", "Từ ống dẫn", "--wait", "--json"], { stdin: "Việc đọc từ đầu vào chuẩn\n" });
    expect(piped.code, piped.err).toBe(0);
    expect(piped.json).toMatchObject({ timed_out: false, task: { title: "Từ ống dẫn", status: "done", prompt: "Việc đọc từ đầu vào chuẩn", result: { text: "Trả lời: Việc đọc từ đầu vào chuẩn" } } });
    expect(piped.err).toBe("");
    expect(sent(A)).toContain("Việc đọc từ đầu vào chuẩn");

    const all = await cli(["tasks"]);
    expect(all.out).toMatch(/^CODE\s+EMPLOYEE\s+STATUS\s+TITLE\s+UPDATED$/m);
    expect(all.out).toContain(code);
    expect(all.out).toContain("Từ ống dẫn");
    const page = await cli(["tasks", "--employee", "bien-kich", "--status", "done", "--limit", "1", "--json"]);
    expect(page.json.tasks).toHaveLength(1);
    expect(page.json.next_before).toBe(page.json.tasks[0].id);
    expect((await cli(["tasks", "--before", page.json.next_before, "--json"])).json.tasks.map((t: { id: string }) => t.id)).toEqual([code]);
    expect((await cli(["tasks", "--status", "nonsense"])).code).toBe(1);
    expect((await cli(["task", "V-9999"])).code).toBe(1);
  }, 90_000);

  it("a task still going: --timeout ends the waiting with exit 4 and the task goes on; cancel ends it and waiting then exits 3; rerun sends it again", async () => {
    await shut();
    await open({ httpTimings: { timeoutMs: { chat: 30_000, image: 30_000, video: 30_000 } } });
    await bienKich();
    h.gwCfg(A).completeMs = 60_000;
    const code = (await cli(["assign", "bien-kich", "Việc rất dài"])).out.trim();
    const t0 = Date.now();
    const short = await cli(["wait", code, "--timeout", "1"]);
    expect(short.code).toBe(4);
    expect(short.out).toBe("");
    expect(short.err).toContain(`${code} is still going after 1 s`);
    expect(Date.now() - t0).toBeLessThan(10_000);
    const now = await cli(["wait", code, "--timeout", "0", "--json"]);
    expect(now.code).toBe(4);
    expect(now.json).toMatchObject({ timed_out: true, task: { id: code, status: "running" } });
    const blocked = await cli(["assign", "bien-kich", "Chờ một giây thôi", "--wait", "--timeout", "1", "--json"]);
    expect(blocked.code).toBe(4);
    expect(blocked.json.timed_out).toBe(true);

    const cancelled = await cli(["cancel", code]);
    expect(cancelled, cancelled.err).toMatchObject({ code: 0, out: `${code} · ${tl("en", TASK_LABEL.cancelled)}\n` });
    const after = await cli(["wait", code]);
    expect(after.code).toBe(3);
    expect(after.err).toContain(tl("en", TASK_LABEL.cancelled));
    // An ended task is never reported as still going, whatever the time given.
    expect((await cli(["wait", code, "--timeout", "0", "--json"])).json.timed_out).toBe(false);

    h.gwCfg(A).completeMs = 10;
    const again = await cli(["rerun", code, "--wait"]);
    expect(again.code, again.err).toBe(0);
    expect(again.out).toContain("Việc rất dài");
  }, 90_000);

  it("--timeout bounds the waiting even when the app stops answering: no fresh minute per attempt, no second and third try past the time given", async () => {
    // Takes the long poll and never answers it — an app that hangs, or a tunnel that swallows the reply.
    const silent = await fake(() => undefined);
    const t0 = Date.now();
    const r = await cli(["wait", "V-0001", "--timeout", "2"], { url: silent.url });
    const took = Date.now() - t0;
    expect(r.code).toBe(2);
    expect(r.err).toContain(`Cannot reach New-muse at ${silent.url}`);
    expect(silent.hits.map((x) => `${x.method} ${x.url}`)).toEqual(["GET /v1/tasks/V-0001/wait?timeout=2"]);
    // Two seconds asked for, ten more for a late answer; before, it was seventy seconds three times over.
    expect(took).toBeGreaterThanOrEqual(2_000);
    expect(took).toBeLessThan(25_000);
  }, 60_000);

  it("a task that failed: exit 3, with the reason", async () => {
    await shut();
    await open({ httpTimings: { timeoutMs: { chat: 300, image: 300, video: 300 } } });
    await bienKich();
    h.gwCfg(A).completeMs = 60_000;
    const failed = await cli(["assign", "bien-kich", "Việc dài quá hạn", "--wait", "--json"]);
    expect(failed.code).toBe(3);
    expect(failed.json).toMatchObject({ timed_out: false, task: { status: "failed", result: null } });
    expect(failed.json.task.error.message).toBeTruthy();
    const code = failed.json.task.id as string;
    const again = await cli(["wait", code]);
    expect(again.code).toBe(3);
    expect(again.out).toBe("");
    expect(again.err).toContain(`${code} · ${tl("en", TASK_LABEL.failed)} — ${failed.json.task.error.message}`);
  }, 90_000);

  it("the same --request-id gives the same task, never a second one (AC-TSK-07 from the command line)", async () => {
    await bienKich();
    const a = await cli(["assign", "bien-kich", "Chỉ một lần", "--request-id", "run-2026-12-05-a"]);
    const b = await cli(["assign", "bien-kich", "Chỉ một lần", "--request-id", "run-2026-12-05-a"]);
    expect(a.code).toBe(0);
    expect(b).toMatchObject({ code: 0, out: a.out });
    await cli(["wait", a.out.trim()]);
    expect(sent(A).filter((p) => p === "Chỉ một lần")).toHaveLength(1);
    const other = await cli(["assign", "bien-kich", "Nội dung khác", "--request-id", "run-2026-12-05-a", "--json"]);
    expect(other.code).toBe(1);
    expect(other.json).toMatchObject({ error: { status: 409, code: "idempotency_conflict" } });
    // Without an id of the caller's, each run is its own task.
    const c = await cli(["assign", "bien-kich", "Chỉ một lần"]);
    expect(c.out).not.toBe(a.out);
  }, 60_000);

  it("profile: sync, files, cat (the file's bytes and nothing else), export and import", async () => {
    await bienKich();
    fsOf(A).seed("memory/2026-12-05.md", "hôm nay thêm một cảnh\n");
    const sync = await cli(["sync", "bien-kich"]);
    expect(sync).toMatchObject({ code: 0, out: "Backed up Biên kịch: 1 of 4 files changed.\n" });
    expect((await cli(["sync", "bien-kich", "--json"])).json).toMatchObject({ changed: false, files: 4, employee: { handle: "bien-kich" } });

    const files = await cli(["files", "bien-kich"]);
    expect(files.out).toMatch(/^PATH\s+SIZE\s+KIND$/m);
    for (const f of ["IDENTITY.md", "SOUL.md", "memory/2026-12-04.md", "memory/2026-12-05.md"]) expect(files.out).toMatch(new RegExp(`^${f.replace(/[.]/g, "\\.")}\\s`, "m"));
    expect((await cli(["files", "bien-kich", "--json"])).json.files).toHaveLength(4);

    const cat = await cli(["cat", "bien-kich", "IDENTITY.md"]);
    expect(cat.code).toBe(0);
    expect(cat.raw.equals(Buffer.from(IDENTITY, "utf8"))).toBe(true);
    expect((await cli(["cat", "bien-kich", "memory/2026-12-05.md"])).out).toBe("hôm nay thêm một cảnh\n");
    expect((await cli(["cat", "bien-kich", "IDENTITY.md", "--json"])).json).toMatchObject({ file: { path: "IDENTITY.md", encoding: "utf8", text: IDENTITY, bytes: Buffer.byteLength(IDENTITY) } });
    expect((await cli(["cat", "bien-kich", "khong-co.md"])).code).toBe(1);
    expect((await cli(["cat", "bien-kich", "../../etc/passwd"])).code).toBe(1);

    const zip = path.join(dir, "bien-kich.zip");
    const exported = await cli(["export", "bien-kich", "-o", zip]);
    expect(exported).toMatchObject({ code: 0, out: `${zip}\n` });
    const names = readZip(fs.readFileSync(zip), ZIP_LIMITS).map((e) => e.name);
    expect(names).toContain(ARCHIVE_MANIFEST);
    expect(names).toContain("files/IDENTITY.md");
    const twice = await cli(["export", "bien-kich", "-o", zip]);
    expect(twice.code).toBe(1);
    expect(twice.err).toContain("--force");
    expect((await cli(["export", "bien-kich", "-o", zip, "--force", "--json"])).json).toMatchObject({ file: zip, bytes: fs.statSync(zip).size });
    const piped = await cli(["export", "bien-kich", "-o", "-"]);
    expect(piped.code).toBe(0);
    expect(readZip(piped.raw, ZIP_LIMITS).map((e) => e.name)).toContain(ARCHIVE_MANIFEST);

    const imported = await cli(["import", zip, "--name", "Bản sao", "--json"]);
    expect(imported.code, imported.err).toBe(0);
    expect(imported.json).toMatchObject({ employee: { name: "Bản sao", account: null, files: 4 } });
    expect((await cli(["cat", imported.json.employee.handle, "IDENTITY.md"])).out).toBe(IDENTITY);
    const notZip = path.join(dir, "not.zip");
    fs.writeFileSync(notZip, "đây không phải ZIP");
    expect((await cli(["import", notZip])).code).toBe(1);
    const missing = await cli(["import", path.join(dir, "khong-co.zip")]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("ENOENT");
  }, 90_000);

  it("accounts and swap: exit 0 when the employee moved, exit 3 with the step when the change stopped, exit 1 for an account that is not there", async () => {
    await bienKich();
    const accounts = await cli(["accounts"]);
    expect(accounts.out).toMatch(/^ACCOUNT\s+STATUS\s+EMPLOYEE\s+FREE\s+AT ONCE\s+IMAGES\/VIDEO$/m);
    expect(accounts.out).toMatch(/^Thử A\s+ready\s+Biên kịch \(bien-kich\)/m);
    expect(accounts.out).toMatch(/^Thử B\s+ready\s+—\s+yes/m);
    expect((await cli(["accounts", "--json"])).json.accounts.map((a: { alias: string; available: boolean }) => [a.alias, a.available])).toEqual([["Thử A", false], ["Thử B", true]]);

    const none = await cli(["swap", "bien-kich", "--to", "Thử C"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("(not_found)");

    fsOf(B).faults.push({ route: "write", status: 500, times: 99 });
    const stopped = await cli(["swap", "bien-kich", "--to", "Thử B", "--merge"]);
    expect(stopped.code).toBe(3);
    expect(stopped.out).toMatch(/Stopped at step \d/);
    const stoppedJson = await cli(["employee", "bien-kich", "--json"]);
    expect(stoppedJson.json.employee.account).toBe("Thử A");
  }, 90_000);

  it("swap moves the employee to the account named, with the mode asked for", async () => {
    await bienKich();
    const moved = await cli(["swap", "bien-kich", "--to", "Thử B", "--merge", "--json"]);
    expect(moved.code, moved.err).toBe(0);
    expect(moved.json).toMatchObject({ swap: { status: "done", mode: "merge", from_account: "Thử A", to_account: "Thử B" }, employee: { account: "Thử B" } });
    expect(fsOf(B).text("IDENTITY.md")).toBe(IDENTITY);
    const back = await cli(["swap", "bien-kich", "--to", "Thử A", "--clean"]);
    expect(back.code, back.err).toBe(0);
    expect(back.out).toContain("Biên kịch → Thử A:");
  }, 90_000);

  it("permissions reach the command line as exit 1 with the app's reason (AC-API-02)", async () => {
    await bienKich();
    const readOnly = await cli(["assign", "bien-kich", "Không được giao"], { key: rig.read });
    expect(readOnly.code).toBe(1);
    expect(readOnly.err).toContain("(insufficient_scope)");
    expect((await cli(["employees"], { key: rig.read })).code).toBe(0);
    for (const args of [["accounts"], ["files", "bien-kich"], ["cat", "bien-kich", "IDENTITY.md"], ["export", "bien-kich", "-o", path.join(dir, "x.zip")], ["sync", "bien-kich"], ["swap", "bien-kich", "--to", "Thử B"]]) {
      const r = await cli([...args, "--json"], { key: rig.gen });
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.json, args.join(" ")).toMatchObject({ error: { status: 403, code: "insufficient_scope" } });
    }
    expect(fs.existsSync(path.join(dir, "x.zip"))).toBe(false);
    expect(sent(A)).toEqual([]);
  }, 60_000);

  it("exit 2 when the app cannot be reached or fails; a broken connection is tried again only where a second arrival is harmless", async () => {
    const closed = await closedUrl();
    const down = await cli(["status"], { url: closed });
    expect(down).toMatchObject({ code: 2, out: "" });
    expect(down.err).toContain(`Cannot reach New-muse at ${closed}`);
    expect((await cli(["status", "--json"], { url: closed })).json).toMatchObject({ error: { code: "unreachable" } });
    // --url wins over NEW_MUSE_URL; an address pasted with /v1 or /mcp means the same app.
    expect((await cli(["status", "--url", `${rig.base}/v1/`], { url: closed })).code).toBe(0);
    expect((await cli(["status", "--url", `${rig.base}/mcp`], { url: closed })).code).toBe(0);

    const broken = await fake((_req, res) => {
      res.writeHead(500, { "content-type": "application/problem+json" });
      res.end(JSON.stringify({ status: 500, code: "internal_error", title: "Internal", detail: "boom" }));
    });
    expect((await cli(["employees"], { url: broken.url })).code).toBe(2);

    const hangs = await fake((req) => req.socket.destroy());
    const assign = await cli(["assign", "bien-kich", "Có đến nơi không"], { url: hangs.url });
    expect(assign.code).toBe(2);
    // Carries an Idempotency-Key: sent three times in all, each time with the same key.
    expect(hangs.hits.map((x) => `${x.method} ${x.url}`)).toEqual(["POST /v1/tasks", "POST /v1/tasks", "POST /v1/tasks"]);
    hangs.hits.length = 0;
    const reply = await cli(["reply", "V-0001", "Có đến nơi không"], { url: hangs.url });
    expect(reply.code).toBe(2);
    expect(reply.err).toContain("it is not known whether the request arrived");
    expect(hangs.hits).toHaveLength(1);

    const later = await fake((_req, res, n) => {
      if (n === 1) {
        res.writeHead(429, { "content-type": "application/problem+json", "retry-after": "1" });
        res.end(JSON.stringify({ status: 429, code: "rate_limited", title: "Too many" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ employees: [] }));
    });
    expect(await cli(["employees"], { url: later.url })).toMatchObject({ code: 0, out: "Nothing to show.\n" });
    expect(later.hits).toHaveLength(2);
    const full = await fake((_req, res) => {
      res.writeHead(429, { "content-type": "application/problem+json", "retry-after": "60" });
      res.end(JSON.stringify({ status: 429, code: "queue_full", title: "Queue full", detail: "wait" }));
    });
    const refused = await cli(["assign", "bien-kich", "Hàng đầy"], { url: full.url });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("(queue_full)");
    expect(full.hits).toHaveLength(1);

    const other = await fake((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>router</html>");
    });
    const html = await cli(["status"], { url: other.url });
    expect(html.code).toBe(2);
    expect(html.err).toContain("did not answer like New-muse");

    // A refusal that is not the app's own (another program on that port, a router's page, a tunnel with nothing
    // behind it) is a wrong address — exit 2 — never “you used the command wrong” (1).
    const stranger = await fake((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Unknown command: v1/employees");
    });
    const lost = await cli(["employees"], { url: stranger.url });
    expect(lost.code).toBe(2);
    expect(lost.out).toBe("");
    expect(lost.err).toContain("did not answer like New-muse (HTTP 404)");
    const otherApi = await fake((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Unauthorized" }));
    });
    const foreign = await cli(["employees", "--json"], { url: otherApi.url });
    expect(foreign.code).toBe(2);
    expect(JSON.parse(foreign.out).error.code).toBe("not_new_muse");
    // The app's own refusal stays what it was: exit 1, in the app's words.
    const ours = await fake((_req, res) => {
      res.writeHead(404, { "content-type": "application/problem+json" });
      res.end(JSON.stringify({ status: 404, code: "not_found", title: "Not found", detail: "No such employee" }));
    });
    const refusedByApp = await cli(["employee", "khong-co"], { url: ours.url });
    expect(refusedByApp.code).toBe(1);
    expect(refusedByApp.err).toContain("No such employee (not_found)");
  }, 90_000);

  it("the idempotency key is the same on every attempt of one run and new on the next run", async () => {
    const keys: string[] = [];
    const hangs = await fake((req) => {
      keys.push(String(req.headers["idempotency-key"]));
      req.socket.destroy();
    });
    await cli(["assign", "bien-kich", "Một"], { url: hangs.url });
    await cli(["assign", "bien-kich", "Một"], { url: hangs.url });
    expect(keys).toHaveLength(6);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(new Set(keys.slice(3)).size).toBe(1);
    expect(keys[0]).not.toBe(keys[3]);
    expect(keys[0]).toMatch(/^cli-[0-9a-f-]{36}$/);
  }, 60_000);
});

describe("AC-API-07 where the key comes from, and that it is never shown", () => {
  const WELL_FORMED_UNKNOWN = `msk_AAAAAAAA_${"A".repeat(43)}`;
  const saved = () => (fs.existsSync(cfg) ? fs.readFileSync(cfg, "utf8") : null);

  it("without NEW_MUSE_KEY or a saved key the command says where a key comes from and exits 1", async () => {
    const r = await cli(["status"], { key: null });
    expect(r).toMatchObject({ code: 1, out: "" });
    expect(r.err).toContain("NEW_MUSE_KEY");
    expect(r.err).toContain("new-muse login");
  });

  it("login checks the key, saves address and key for this user only, and never prints the key; the saved file then serves every command", async () => {
    const r = await cli(["login", "--url", `${rig.base}/v1`], { key: null, url: null, stdin: `${staffKey}\n` });
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`Saved for ${rig.base} — key “Quản lý” (manage employees)`);
    expect(r.out + r.err).not.toContain(staffKey);
    expect(JSON.parse(saved()!)).toEqual({ url: rig.base, key: staffKey });
    if (!WIN) {
      expect(fs.statSync(cfg).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(cfg)).mode & 0o777).toBe(0o700);
    }
    const s = await cli(["status"], { key: null, url: null });
    expect(s.code, s.err).toBe(0);
    expect(s.out).toContain(rig.base);
    expect(s.out + s.err).not.toContain(staffKey);
    // The environment wins over the file: another key, and it is that key's permission that counts.
    expect((await cli(["status", "--json"], { key: rig.read, url: null })).json.status.key).toMatchObject({ name: "Chỉ xem", scope: "read" });
    const jsonLogin = await cli(["login", "--url", rig.base, "--json"], { key: null, url: null, stdin: rig.gen });
    expect(jsonLogin.json).toMatchObject({ saved: true, url: rig.base, config: cfg, key_name: "Agent n8n", scope: "generate" });
    expect(jsonLogin.out + jsonLogin.err).not.toContain(rig.gen);

    const out = await cli(["logout"], { key: null, url: null });
    expect(out).toMatchObject({ code: 0, out: `Removed ${cfg}\n` });
    expect(saved()).toBeNull();
    expect((await cli(["status"], { key: null, url: null })).code).toBe(1);
    expect(await cli(["logout", "--json"], { key: null, url: null })).toMatchObject({ code: 0, json: { removed: false, config: cfg } });
  }, 60_000);

  it("login saves nothing for a key that is not one, a key the app refuses, or an app it cannot reach (unless told --no-check)", async () => {
    await cli(["login", "--url", rig.base], { key: null, url: null, stdin: staffKey });
    const before = saved();
    const notKey = await cli(["login", "--url", rig.base, "--key", "password123"], { key: null, url: null });
    expect(notKey.code).toBe(1);
    expect(notKey.err).toContain("not a New-muse key");
    const refused = await cli(["login", "--url", rig.base], { key: null, url: null, stdin: WELL_FORMED_UNKNOWN });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`The app at ${rig.base} does not accept this key. Nothing was saved.`);
    expect(refused.out + refused.err).not.toContain(WELL_FORMED_UNKNOWN);
    const closed = await closedUrl();
    const down = await cli(["login", "--url", closed], { key: null, url: null, stdin: staffKey });
    expect(down.code).toBe(2);
    expect(down.err).toContain("--no-check");
    expect(saved()).toBe(before);
    const unchecked = await cli(["login", "--url", closed, "--no-check"], { key: null, url: null, stdin: staffKey });
    expect(unchecked).toMatchObject({ code: 0, out: `Saved for ${closed} without checking the key. File: ${cfg}\n` });
    expect(JSON.parse(saved()!)).toEqual({ url: closed, key: staffKey });
    // A key on the command line is saved too, with a word about the shell's history — and still never printed.
    const typed = await cli(["login", "--url", rig.base, "--key", staffKey], { key: null, url: null });
    expect(typed.code).toBe(0);
    expect(typed.err).toContain("shell's history");
    expect(typed.out + typed.err).not.toContain(staffKey);
    // A saved key the app no longer accepts: exit 1 and what to do.
    fs.writeFileSync(cfg, JSON.stringify({ url: rig.base, key: WELL_FORMED_UNKNOWN }));
    const stale = await cli(["status"], { key: null, url: null });
    expect(stale.code).toBe(1);
    expect(stale.err).toContain("new-muse login");
    fs.writeFileSync(cfg, "{ not json");
    expect((await cli(["status"], { key: null, url: null })).code).toBe(1);
  }, 60_000);

  it.skipIf(WIN)("a saved key other users of the computer could read is closed to them before it is used", async () => {
    fs.mkdirSync(path.dirname(cfg), { recursive: true });
    fs.writeFileSync(cfg, JSON.stringify({ url: rig.base, key: staffKey }), { mode: 0o644 });
    fs.chmodSync(cfg, 0o644);
    const r = await cli(["status"], { key: null, url: null });
    expect(r.code, r.err).toBe(0);
    expect(r.err).toContain("readable by you only");
    expect(fs.statSync(cfg).mode & 0o777).toBe(0o600);
    expect((await cli(["status"], { key: null, url: null })).err).toBe("");
  });

  it("a saved file other users can read that cannot be closed again: its key is not used, the command says what to do, and NEW_MUSE_KEY still works", async () => {
    if (WIN) return; // Windows protects the user's folder by its own rules; there is no mode to check
    fs.mkdirSync(path.dirname(cfg), { recursive: true });
    fs.writeFileSync(cfg, JSON.stringify({ url: rig.base, key: staffKey }), { mode: 0o644 });
    // The file can be closed here (the test owns it), so the command closes it, says so, and goes on…
    const fixed = await cli(["status"], { key: null, url: null });
    expect(fixed.code, fixed.err).toBe(0);
    expect(fixed.err).toContain("it is now readable by you only");
    expect(fs.statSync(cfg).mode & 0o777).toBe(0o600);

    // …and when it cannot be (someone else's file, a read-only volume), the key in it is withheld.
    const mod = (await import(/* @vite-ignore */ pathToFileURL(CLI).href)) as { readConfigFile: (file: string, io: unknown, platform: string) => { url?: string; key?: string; exposed?: string } };
    const body = JSON.stringify({ url: rig.base, key: staffKey });
    const denied = () => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    };
    const open = { readFileSync: () => body, statSync: () => ({ mode: 0o100644 }), chmodSync: denied };
    expect(mod.readConfigFile(cfg, open, "linux")).toEqual({ url: rig.base, key: undefined, exposed: "EPERM" });
    // A chmod that reports success but changes nothing (some network volumes) is treated the same.
    expect(mod.readConfigFile(cfg, { ...open, chmodSync: () => undefined }, "linux")).toEqual({ url: rig.base, key: undefined, exposed: "EPERM" });
    // Closed already, or no key in it: read as it is. Windows has no such mode.
    expect(mod.readConfigFile(cfg, { ...open, statSync: () => ({ mode: 0o100600 }) }, "linux")).toEqual({ url: rig.base, key: staffKey });
    expect(mod.readConfigFile(cfg, { ...open, readFileSync: () => JSON.stringify({ url: rig.base }) }, "linux")).toEqual({ url: rig.base, key: undefined });
    expect(mod.readConfigFile(cfg, open, "win32")).toEqual({ url: rig.base, key: staffKey });
  }, 60_000);

  it("the key never appears in what is printed, even when the other side sends it back", async () => {
    const echo = await fake((req, res) => {
      res.writeHead(400, { "content-type": "application/problem+json" });
      res.end(JSON.stringify({ status: 400, code: "invalid_request", title: "Bad", detail: `you sent ${req.headers.authorization}` }));
    });
    for (const extra of [[], ["--json"]]) {
      const r = await cli(["employees", ...extra], { url: echo.url });
      expect(r.code).toBe(1);
      expect(r.out + r.err).not.toContain(staffKey);
      expect(r.out + r.err).toContain("you sent Bearer msk_…");
    }
    const page = await fake((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ employees: [{ handle: "x", name: String(req.headers.authorization), label: "ok" }] }));
    });
    for (const extra of [[], ["--json"]]) {
      const r = await cli(["employees", ...extra], { url: page.url });
      expect(r.code).toBe(0);
      expect(r.out).not.toContain(staffKey);
      expect(r.out).toContain("msk_…");
    }
  }, 60_000);

  it("a redirect is not followed: the key is not sent to the address it points to", async () => {
    const elsewhere = await fake((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    const moved = await fake((req, res) => {
      res.writeHead(307, { location: `${elsewhere.url}${req.url}` });
      res.end();
    });
    const r = await cli(["status"], { url: moved.url });
    expect(r.code).toBe(1);
    expect(r.err).toContain(elsewhere.url);
    expect(moved.hits).toHaveLength(1);
    expect(elsewhere.hits).toEqual([]);
  });

  it("a key that could not be a key is refused before anything is sent", async () => {
    const any = await fake((_req, res) => res.end("{}"));
    for (const key of ["khoá có dấu", "two words", "short"]) {
      const r = await cli(["status"], { url: any.url, key });
      expect(r.code, key).toBe(1);
      expect(r.err, key).toContain("NEW_MUSE_KEY");
      expect(r.out + r.err, key).not.toContain(key);
    }
    expect(any.hits).toEqual([]);
  });

  it("refuses sending the key over non-loopback plain HTTP unless --allow-insecure-http is passed", async () => {
    const r = await cli(["status", "--url", "http://192.168.1.50:47821"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("HTTP");
    expect(r.err).toContain("--allow-insecure-http");

    const login = await cli(["login", "--url", "http://192.168.1.50:47821", "--no-check"], { key: null, stdin: `${staffKey}\n` });
    expect(login.code).toBe(1);
    expect(login.err).toContain("--allow-insecure-http");
    expect(saved()).toBeNull();
  });
});

describe("the wrappers start the same file (AC-API-06: Windows and Linux)", () => {
  it.skipIf(!APP_RUNTIME)("the app's own runtime as a plain script host (what the launchers start): arguments, standard input, exact output bytes, exit codes", async () => {
    const env: Record<string, string> = { ...baseEnv({}), ELECTRON_RUN_AS_NODE: "1" };
    // Where this machine's loader finds the shared libraries of a downloaded binary (NixOS, custom library paths).
    for (const k of ["NIX_LD", "NIX_LD_LIBRARY_PATH", "LD_LIBRARY_PATH"]) if (process.env[k]) env[k] = process.env[k]!;
    const run = (args: string[], stdin?: string, extra: Record<string, string> = {}) => start(APP_RUNTIME!, [CLI, ...args], { ...env, ...extra }, stdin);
    expect(await run(["--version"])).toMatchObject({ code: 0, out: `${PKG.version}\n`, err: "" });
    await bienKich();
    const given = await run(["assign", "bien-kich", "-", "--wait", "--json"], "Việc qua bộ máy của app, có “ngoặc” & dấu\n");
    expect(given.code, given.err).toBe(0);
    expect(given.json).toMatchObject({ timed_out: false, task: { status: "done", prompt: "Việc qua bộ máy của app, có “ngoặc” & dấu" } });
    expect(given.err).toBe("");
    const typed = await run(["assign", "bien-kich", "Việc gõ thẳng trên dòng lệnh", "--wait"]);
    expect(typed).toMatchObject({ code: 0, out: "Trả lời: Việc gõ thẳng trên dòng lệnh\n" });
    const cat = await run(["cat", "bien-kich", "IDENTITY.md"]);
    expect(cat.code).toBe(0);
    expect(cat.raw.equals(Buffer.from(IDENTITY, "utf8"))).toBe(true);
    const zip = await run(["export", "bien-kich", "-o", "-"]);
    expect(zip.code, zip.err).toBe(0);
    expect(readZip(zip.raw, ZIP_LIMITS).map((e) => e.name)).toContain(ARCHIVE_MANIFEST);
    expect((await run(["bogus"])).code).toBe(1);
    expect((await run(["status"], undefined, { NEW_MUSE_URL: await closedUrl() })).code).toBe(2);
    h.gwCfg(A).completeMs = 60_000;
    expect((await run(["assign", "bien-kich", "Việc dài", "--wait", "--timeout", "1"])).code).toBe(4);
    // The key from standard input, saved and then used from the file — never printed.
    const noEnv = { ...env };
    delete (noEnv as Record<string, string | undefined>).NEW_MUSE_KEY;
    const login = await start(APP_RUNTIME!, [CLI, "login", "--url", rig.base], noEnv, `${staffKey}\n`);
    expect(login.code, login.err).toBe(0);
    expect(login.out + login.err).not.toContain(staffKey);
    expect(JSON.parse(fs.readFileSync(cfg, "utf8"))).toEqual({ url: rig.base, key: staffKey });
    expect((await start(APP_RUNTIME!, [CLI, "status", "--json"], noEnv)).json).toMatchObject({ status: { key: { name: "Quản lý" } } });
  }, 90_000);

  it.skipIf(WIN)("new-muse (sh): passes arguments and the exit code through, also through a symlink; says what is missing without Node.js", async () => {
    const wrapper = path.join(CLI_DIR, "new-muse");
    expect(fs.statSync(wrapper).mode & 0o111).not.toBe(0);
    // Node.js first, then the system's own tools (the wrapper follows a symlink with readlink).
    const env = { ...baseEnv({}), PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":") };
    expect(await start("/bin/sh", [wrapper, "--version"], env)).toMatchObject({ code: 0, out: `${PKG.version}\n` });
    expect((await start("/bin/sh", [wrapper, "bogus"], env)).code).toBe(1);
    expect((await start("/bin/sh", [wrapper, "status"], { ...env, NEW_MUSE_URL: await closedUrl() })).code).toBe(2);
    const link = path.join(dir, "new-muse");
    fs.symlinkSync(wrapper, link);
    expect((await start(link, ["--version"], env)).out).toBe(`${PKG.version}\n`);
    const binDir = path.join(dir, "bin");
    fs.mkdirSync(binDir);
    // Resolve /var -> /private/var symlink on macOS so relative symlink traversal matches real filesystem depth.
    fs.symlinkSync(path.relative(fs.realpathSync(binDir), fs.realpathSync(wrapper)), path.join(binDir, "m4"));
    expect((await start(path.join(binDir, "m4"), ["--version"], env)).out).toBe(`${PKG.version}\n`);
    const bare = await start("/bin/sh", [wrapper, "--version"], { ...env, PATH: "" });
    expect(bare).toMatchObject({ code: 1, out: "" });
    expect(bare.err).toContain("Node.js 20 or newer is needed");
  });

  it.skipIf(!WIN)("new-muse.cmd: passes arguments, standard input and the exit code through cmd.exe", async () => {
    const wrapper = `"${path.join(CLI_DIR, "new-muse.cmd")}"`;
    const env = { ...baseEnv({}), ComSpec: process.env.ComSpec ?? "cmd.exe", PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD" };
    const run = (args: string[], stdin?: string, extra: Record<string, string> = {}) => start(wrapper, args, { ...env, ...extra }, stdin, true);
    expect(await run(["--version"])).toMatchObject({ code: 0, out: `${PKG.version}\n` });
    expect((await run(["bogus"])).code).toBe(1);
    expect((await run(["status"], undefined, { NEW_MUSE_URL: await closedUrl() })).code).toBe(2);
    await bienKich();
    // Quoted words with spaces and an ampersand arrive as one argument; any text at all arrives through standard input.
    const given = await run(["assign", "bien-kich", '"Task with spaces & an ampersand"', "--wait"]);
    expect(given.code, given.err).toBe(0);
    expect(given.out).toContain("Task with spaces & an ampersand");
    const piped = await run(["assign", "bien-kich", "-", "--wait", "--json"], "Việc có dấu, “ngoặc kép” & ký tự %PATH% ^ lạ\n");
    expect(piped.code, piped.err).toBe(0);
    expect(piped.json.task.prompt).toBe("Việc có dấu, “ngoặc kép” & ký tự %PATH% ^ lạ");
    h.gwCfg(A).completeMs = 60_000;
    const slow = await run(["assign", "bien-kich", '"Still going"', "--wait", "--timeout", "1"]);
    expect(slow.code).toBe(4);
  }, 90_000);

  it("the Windows wrapper keeps CRLF line ends and the shell wrapper LF, whatever the checkout", () => {
    const cmd = fs.readFileSync(path.join(CLI_DIR, "new-muse.cmd"), "utf8");
    expect(cmd.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(cmd).toContain("set ELECTRON_RUN_AS_NODE=1");
    expect(cmd).toContain('"%M4_APP%" "%M4_CLI%" %*');
    expect(fs.readFileSync(path.join(CLI_DIR, "new-muse"), "utf8")).not.toContain("\r");
    expect(fs.readFileSync(CLI, "utf8")).not.toContain("\r");
    expect(fs.readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });
});
