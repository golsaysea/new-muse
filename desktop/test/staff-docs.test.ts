import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAPTERS, DOCS, FACTS, doc, pick, type DocArticle, type L, type Locale } from "@content/index";
import { SCOPE_LABEL as DOC_SCOPE_LABEL } from "@content/docs/agentsStaff";
import { SKILL_SOURCES, skillBody } from "@content/skill";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { API_ROUTES } from "../src/main/api/server";
import { API_DEFAULT_PORT, API_IDEMPOTENCY_MAX } from "../src/shared/api/constants";
import { API_SCOPES, API_SCOPE_LABEL } from "../src/shared/api/scope";
import { API_IMPORT_MAX_BYTES, API_OPEN_TASKS_PER_KEY, EXPORT_LINK_TTL_S, mcpStaffSchemas, STAFF_TOOLS, TASK_WAIT_DEFAULT_S, TASK_WAIT_MAX_S, TASK_WAITS_PER_KEY } from "../src/shared/api/staffTools";
import { SNAPSHOT_KEEP_NEWEST } from "../src/shared/employee/retention";
import { PROFILE_FILE_MAX, PROFILE_FILES_MAX, PROFILE_TOTAL_MAX } from "../src/shared/employee/scope";
import { EMPLOYEE_STATUSES, EMPLOYEE_STATUS_LABEL } from "../src/shared/employee/status";
import { CARRY_MAX, TASK_LABEL, TASK_PROMPT_MAX, TASK_STATES, TASK_TITLE_MAX } from "../src/shared/employee/tasks";
import { SWAP_STEPS } from "../src/shared/employee/types";
import { EXEC_DEFAULTS, MAX_CONCURRENT_RANGE } from "../src/shared/execution";
import { guideOrder, guideToc, helpSlugFor } from "../src/shared/guideHelp";
import { tl } from "../src/shared/i18n";
import { makeApi, type ApiRig, type ReqOpts, type Res } from "./apiHelpers";
import { seedAccounts } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

// Build 4.0 P10 — the guide and the agent skill about Muse employees (AC-DOC-01, AC-DOC-02, AC-DOC-03, AC-LNX-03).
// Every number, route, tool, permission and button name the documents use is compared with the app's own source, and
// every example of the skill is run against the real API server and MCP handler (with the stand-in for Muse).

const S = FACTS.staff;
const LOCALES: Locale[] = ["en", "vi"];
const NEW_SLUGS = ["employees", "tasks-and-codes", "switch-account", "cli", "employee-api"] as const;
/** The example employee is “Scriptwriter” in English and “Biên kịch” in Vietnamese, so its handle differs by language. */
const EXAMPLE_HANDLES = new Set([S.sampleHandle, "bien-kich"]);
const must = (slug: string): DocArticle => {
  const d = doc(slug);
  if (!d) throw new Error(`missing article ${slug}`);
  return d;
};

/** Every string a reader of the article sees, in one language. */
function textOf(d: DocArticle, l: Locale): string {
  const out: string[] = [pick(d.title, l), pick(d.summary, l), ...d.before.map((b) => pick(b, l))];
  for (const s of d.steps) {
    out.push(pick(s.title, l), pick(s.body, l));
    if (s.code) out.push(s.code.text, s.code.caption ? pick(s.code.caption, l) : "");
    if (s.table) out.push(pick(s.table.caption, l), ...s.table.head.map((h) => pick(h, l)), ...s.table.rows.flatMap((r) => r.map((c) => pick(c, l))));
  }
  out.push(pick(d.success, l));
  for (const q of d.troubleshoot) out.push(pick(q.q, l), pick(q.a, l));
  return out.join("\n");
}
const chapterText = (l: Locale) => NEW_SLUGS.map((s) => textOf(must(s), l)).join("\n");
const SKILL_MD = SKILL_SOURCES["new-muse/SKILL.md"];
const EMPLOYEES_MD = SKILL_SOURCES["new-muse/references/employees.md"];
const skillText = Object.values(SKILL_SOURCES).join("\n");

describe("FACTS.staff — what the guide and the skill quote — equals the app", () => {
  it("every REST route of employees and tasks is listed once, with the methods the server answers", () => {
    const served = API_ROUTES.filter((r) => /^\/v1\/(employees|tasks|accounts)(\/|$)/.test(r.template))
      .flatMap((r) => r.methods.filter((m) => m !== "HEAD").map((m) => `${m} ${r.template}`))
      .sort();
    const listed = S.operations.map((o) => o.rest as string);
    expect([...listed].sort()).toEqual(served);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("every MCP tool of employees and tasks is listed with the permission the app asks for it", () => {
    const listed = new Map<string, string>();
    for (const o of S.operations) if (o.tool) listed.set(o.tool, o.scope);
    expect([...listed.keys()].sort()).toEqual(STAFF_TOOLS.map((t) => t.name as string).sort());
    for (const t of STAFF_TOOLS) expect(listed.get(t.name), t.name).toBe(t.scope);
    // Only the two ZIP routes have no tool.
    expect(S.operations.filter((o) => o.tool === null).map((o) => o.rest)).toEqual(["POST /v1/employees/import", "GET /v1/employees/{ref}/export"]);
  });

  it("limits, defaults and names are the app's constants", () => {
    expect(S.scopes).toEqual(API_SCOPES);
    expect(S.promptMax).toBe(TASK_PROMPT_MAX);
    expect(S.titleMax).toBe(TASK_TITLE_MAX);
    expect(S.concurrentDefault).toBe(EXEC_DEFAULTS.maxConcurrent);
    expect(S.concurrentMax).toBe(MAX_CONCURRENT_RANGE.max);
    expect(S.waitDefaultSeconds).toBe(TASK_WAIT_DEFAULT_S);
    expect(S.waitMaxSeconds).toBe(TASK_WAIT_MAX_S);
    expect(S.requestIdMax).toBe(API_IDEMPOTENCY_MAX);
    expect(S.exportLinkMinutes * 60).toBe(EXPORT_LINK_TTL_S);
    expect(S.fileMaxMiB * 1024 * 1024).toBe(PROFILE_FILE_MAX);
    expect(S.profileMaxFiles).toBe(PROFILE_FILES_MAX);
    expect(S.profileMaxMiB * 1024 * 1024).toBe(PROFILE_TOTAL_MAX);
    expect(S.summaryMax).toBe(CARRY_MAX);
    expect(S.snapshotsKept).toBe(SNAPSHOT_KEEP_NEWEST);
    expect(S.swapSteps).toBe(SWAP_STEPS.length);
    expect(S.openTasksPerKey).toBe(API_OPEN_TASKS_PER_KEY);
    expect(S.waitsPerKey).toBe(TASK_WAITS_PER_KEY);
    expect(S.importMaxMB * 1024 * 1024).toBe(API_IMPORT_MAX_BYTES);
    expect(FACTS.apiDefaultPort).toBe(API_DEFAULT_PORT);
    expect(S.cliDefaultUrl).toBe(`http://127.0.0.1:${API_DEFAULT_PORT}`);
    expect(S.sampleTask).toMatch(/^V-\d{4}$/);
    expect(S.taskCodeExample).toMatch(/^V-\d{4}$/);
  });

  it("the three permissions carry the names Settings › API & agent shows, in both languages", () => {
    for (const s of API_SCOPES) {
      expect(DOC_SCOPE_LABEL[s].vi, s).toBe(API_SCOPE_LABEL[s]);
      expect(DOC_SCOPE_LABEL[s].en, s).toBe(tl("en", API_SCOPE_LABEL[s]));
      expect(DOC_SCOPE_LABEL[s].en, s).not.toBe(DOC_SCOPE_LABEL[s].vi);
    }
  });

  it("the command line has exactly the commands, the address and the variables the guide names", () => {
    const cli = fs.readFileSync(path.resolve(__dirname, "../cli/new-muse.mjs"), "utf8");
    const block = /const COMMANDS = \{\n([\s\S]*?)\n\};/.exec(cli)![1]!;
    const commands = [...block.matchAll(/^ {2}"?([a-z-]+)"?: \{/gm)].map((m) => m[1]!);
    expect([...commands].sort()).toEqual([...S.cliCommands].sort());
    expect(/const DEFAULT_URL = "([^"]+)";/.exec(cli)![1]).toBe(S.cliDefaultUrl);
    expect(cli).toContain(`process.env.${S.cliEnvKey}`);
    expect(cli).toContain(`process.env.${S.cliEnvUrl}`);
  });
});

describe("AC-DOC-01 the guide has the new articles in Vietnamese and English, in the app and on the website", () => {
  it("“Muse employees”, “Assign tasks and task codes”, “Switch an employee's account” and “The new-muse command line” exist, complete, in both languages", () => {
    const titles: Record<string, L> = {
      employees: { en: "Muse employees", vi: "Nhân viên Muse", zh: "Muse 员工" },
      "tasks-and-codes": { en: "Assign tasks and task codes", vi: "Giao việc và mã việc", zh: "分配任务和任务代码" },
      "switch-account": { en: "Switch an employee’s account", vi: "Đổi tài khoản cho nhân viên", zh: "切换员工的账号" },
      cli: { en: "The new-muse command line", vi: "Dòng lệnh new-muse", zh: "new-muse 命令行" },
    };
    for (const [slug, title] of Object.entries(titles)) {
      const d = must(slug);
      expect(d.title, slug).toEqual(title);
      expect(d.chapter, slug).toBe("employees");
      expect(d.steps.length, slug).toBeGreaterThanOrEqual(5);
      expect(d.troubleshoot.length, slug).toBeGreaterThanOrEqual(3);
      for (const s of d.steps) {
        for (const l of LOCALES) expect(pick(s.body, l).trim().length, `${slug}/${s.title.en}/${l}`).toBeGreaterThan(60);
        expect(s.body.en, `${slug}/${s.title.en}`).not.toBe(s.body.vi);
        // The same structure in both languages: paragraphs, list items, inline code.
        expect(s.body.en.split("\n").length, `${slug}/${s.title.en} lines`).toBe(s.body.vi.split("\n").length);
        // Example handles follow the example name of each language (@scriptwriter / @bien-kich); everything else is the same token.
        const code = (t: string) => [...t.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).filter((c) => !/[<…]/.test(c) && !EXAMPLE_HANDLES.has(c.replace(/^@/, "")));
        expect(code(s.body.vi).sort(), `${slug}/${s.title.en} code`).toEqual(code(s.body.en).sort());
      }
      for (const r of d.related) expect(doc(r), `${slug} → ${r}`).toBeDefined();
    }
    expect(CHAPTERS.find((c) => c.id === "employees")?.title).toEqual({ en: expect.any(String), vi: expect.any(String), zh: expect.any(String) });
  });

  it("the in-app Guide shows them: its own chapter between Accounts and Connect an agent, and the “?” of the Employees screen opens the first one", () => {
    const toc = guideToc();
    const ids = toc.map((c) => c.id);
    expect(ids.indexOf("employees")).toBe(ids.indexOf("accounts") + 1);
    expect(ids.indexOf("agents")).toBe(ids.indexOf("employees") + 1);
    expect(toc.find((c) => c.id === "employees")!.docs.map((d) => d.slug)).toEqual(["employees", "tasks-and-codes", "switch-account", "cli"]);
    const order = guideOrder().map((d) => d.slug);
    for (const s of [...NEW_SLUGS, "install-linux"]) expect(order, s).toContain(s);
    expect(helpSlugFor("/employees")).toBe("employees");
    expect(helpSlugFor("/employees/em_abc")).toBe("employees");
    expect(helpSlugFor("/employees/tasks")).toBe("tasks-and-codes");
    expect(helpSlugFor("/employees/tasks/V-0007")).toBe("tasks-and-codes");
    expect(helpSlugFor("/employees/em_abc/tasks/V-0007")).toBe("employees");
    for (const s of ["employees", "tasks-and-codes", "switch-account", "cli"]) expect(must(s).appRoute, s).toBe("/employees");
  });

  it("the agent chapter has the table of every REST route with its MCP tool and permission", () => {
    const d = must("employee-api");
    expect(d.chapter).toBe("agents");
    const table = d.steps.find((s) => s.table)?.table;
    expect(table).toBeDefined();
    expect(table!.head).toHaveLength(3);
    expect(table!.rows).toHaveLength(S.operations.length);
    for (const l of LOCALES) {
      const rows = table!.rows.map((r) => r.map((c) => c[l]));
      for (const [i, op] of S.operations.entries()) {
        expect(rows[i]![0], op.rest).toBe(`\`${op.rest}\``);
        if (op.tool) expect(rows[i]![1], op.rest).toBe(`\`${op.tool}\``);
        else expect(rows[i]![1], op.rest).toBe(l === "en" ? "REST only" : "Chỉ REST");
        expect(rows[i]![2], op.rest).toBe(l === "en" ? tl("en", API_SCOPE_LABEL[op.scope]) : API_SCOPE_LABEL[op.scope]);
      }
      // The words the steps use for statuses are the API's own values.
      const t = textOf(d, l);
      for (const s of EMPLOYEE_STATUSES) expect(t, s).toContain(`\`${s}\``);
      for (const s of TASK_STATES) expect(t, s).toContain(`\`${s}\``);
      for (const code of ["idempotency_conflict", "queue_full", "too_many_waits", "insufficient_scope", "employee_busy", "not_found"]) expect(t, code).toContain(code);
      expect(t).toContain("Idempotency-Key");
      expect(t).toContain("Idempotent-Replayed: true");
    }
  });

  it("the guide calls buttons, statuses and ways of loading what the app calls them", () => {
    const vi = chapterText("vi");
    const en = chapterText("en");
    const ui = [
      "Nhân viên", "Đội", "Tạo nhân viên", "Sao lưu ngay", "Giao việc", "Đổi tài khoản", "Gắn tài khoản", "Gỡ tài khoản", "Xuất ZIP", "Nhập ZIP", "Xoá nhân viên",
      "Tất cả việc", "Tất cả tệp", "Bản sao lưu", "Nhắn tiếp", "Huỷ việc", "Chạy lại", "Tài khoản đích", "Bắt đầu đổi", "Thử lại", "Hoàn tác",
      "Lịch sử đổi tài khoản", "Tự thay tài khoản", "Vẫn dùng để tạo ảnh/video", "Nạp thêm", "Làm sạch rồi nạp",
      ...EMPLOYEE_STATUSES.map((s) => EMPLOYEE_STATUS_LABEL[s]),
      ...TASK_STATES.map((s) => TASK_LABEL[s]),
      ...SWAP_STEPS,
    ];
    for (const label of ui) {
      const english = tl("en", label);
      expect(english, `no English for “${label}” in the app`).not.toBe(label);
      expect(vi, `vi guide lacks “${label}”`).toContain(label);
      expect(en, `en guide lacks “${english}” (${label})`).toContain(english);
    }
  });

  it("the command-line article names every command, and its examples use only commands and options the command line has", () => {
    const d = must("cli");
    const cli = fs.readFileSync(path.resolve(__dirname, "../cli/new-muse.mjs"), "utf8");
    const kinds = Object.fromEntries([...(/const FLAG_KIND = \{\n([\s\S]*?)\n\};/.exec(cli)![1]!).matchAll(/"?([a-z-]+)"?: "(bool|value)"/g)].map((m) => [m[1]!, m[2]!]));
    const short = Object.fromEntries([...(/const SHORT = \{([^}]*)\}/.exec(cli)![1]!).matchAll(/(\w): "([a-z-]+)"/g)].map((m) => [m[1]!, m[2]!]));
    const global = new Set([...(/const GLOBAL = new Set\(\[([^\]]*)\]\)/.exec(cli)![1]!).matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!));
    const block = /const COMMANDS = \{\n([\s\S]*?)\n\};/.exec(cli)![1]!;
    const own = new Map<string, Set<string>>();
    for (const line of block.split("\n")) {
      const m = /^ {2}"?([a-z-]+)"?: \{(.*)\},?$/.exec(line);
      if (!m) continue;
      const flags = /flags: \[([^\]]*)\]/.exec(m[2]!);
      own.set(m[1]!, new Set(flags ? [...flags[1]!.matchAll(/"([a-z-]+)"/g)].map((x) => x[1]!) : []));
    }
    expect(own.size).toBe(S.cliCommands.length);

    for (const l of LOCALES) {
      const t = textOf(d, l);
      for (const c of S.cliCommands) expect(t, `${l}: ${c}`).toMatch(new RegExp(`(\`|new-muse )${c}\\b`));
      for (const code of ["`0`", "`1`", "`2`", "`3`", "`4`"]) expect(t, code).toContain(code);
    }
    const lines = d.steps.flatMap((s) => (s.code ? s.code.text.split("\n") : []));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    for (const line of lines) {
      const words = line.match(/"[^"]*"|\S+/g)!;
      expect(words[0], line).toBe("new-muse");
      const options = words.slice(1).filter((w) => w.startsWith("-") && w !== "-");
      const command = words.slice(1).find((w) => !w.startsWith("-"));
      if (!command) {
        expect(options, line).toEqual(["--help"]);
        continue;
      }
      expect(own.has(command), `${line}: no command “${command}”`).toBe(true);
      for (const o of options) {
        const name = o.startsWith("--") ? o.slice(2) : short[o.slice(1)];
        expect(name && kinds[name], `${line}: no option ${o}`).toBeTruthy();
        expect(global.has(name!) || own.get(command)!.has(name!), `${line}: ${command} does not take ${o}`).toBe(true);
      }
    }
  });

  it("the skill's reference lists the same routes, tools and permissions", () => {
    const rows = EMPLOYEES_MD.split("\n")
      .filter((l) => /^\| (`[a-z_]+`|—) \| `(GET|POST|PUT|PATCH|DELETE) /.test(l))
      .map((l) => l.split("|").map((c) => c.trim()));
    const listed = rows.map((r) => ({ tool: r[1] === "—" ? null : r[1]!.replace(/`/g, ""), rest: r[2]!.replace(/`/g, ""), scope: r[3]! }));
    expect(listed.map((r) => `${r.rest} ${r.tool} ${r.scope}`).sort()).toEqual(S.operations.map((o) => `${o.rest} ${o.tool} ${o.scope}`).sort());
    for (const n of [S.promptMax.toLocaleString("en-US"), String(S.titleMax), String(S.requestIdMax), String(S.waitMaxSeconds), String(S.openTasksPerKey), String(S.waitsPerKey), `${S.importMaxMB} MB`, `${S.fileMaxMiB} MiB`]) expect(EMPLOYEES_MD, n).toContain(n);
    for (const s of [...EMPLOYEE_STATUSES, ...TASK_STATES]) expect(EMPLOYEES_MD, s).toContain(`\`${s}\``);
    expect(EMPLOYEES_MD).toContain(S.since);
  });
});

// ── AC-DOC-02: the skill's examples against the real API ────────────────────────────────────────────────────────────

interface HttpExample {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | null;
}
function httpExamples(text: string): HttpExample[] {
  return [...text.matchAll(/```http\n([\s\S]*?)\n```/g)].map((m) => parseHttp(m[1]!));
}
function parseHttp(text: string): HttpExample {
  const cut = text.indexOf("\n\n");
  const head = (cut < 0 ? text : text.slice(0, cut)).split("\n");
  const first = /^(GET|POST|PUT|PATCH|DELETE) (\/\S*) HTTP\/1\.1$/.exec(head[0]!);
  if (!first) throw new Error(`not a request line: ${head[0]}`);
  const headers: Record<string, string> = {};
  for (const h of head.slice(1)) {
    const m = /^([A-Za-z-]+): (.+)$/.exec(h);
    if (!m) throw new Error(`not a header: ${h}`);
    headers[m[1]!.toLowerCase()] = m[2]!;
  }
  return { method: first[1]!, path: first[2]!, headers, body: cut < 0 ? null : text.slice(cut + 2) };
}
function mcpExamples(md: string): { tool: string; arguments: Record<string, unknown> }[] {
  const from = md.indexOf("## Examples (MCP)");
  const to = md.indexOf("## Examples (REST)");
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return [...md.slice(from, to).matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]!));
}

describe("AC-DOC-02 the agent skill teaches the safe way and its examples run on the app's real API", () => {
  let h: StaffHarness;
  let rig: ApiRig;
  let A: string;
  let pump: NodeJS.Timeout;
  const clients: Client[] = [];
  const PROMPT = "Write three opening lines for the launch video.";
  const FOLLOW_UP = "Make the second line shorter.";

  beforeEach(async () => {
    h = makeStaffHarness();
    [A] = await seedAccounts(h, ["Thử A", "Thử B"]);
    rig = await makeApi(h, { deps: { staff: { employees: h.staff, tasks: h.tasks } } });
    pump = setInterval(() => h.coord.runScheduler(), 10);
    // The employee of the examples, made the way a user's manager key makes it.
    FakeHttpChannel.fsOf(A!).seed("IDENTITY.md", "I am the scriptwriter.\n").seed("SOUL.md", "Short, warm lines.\n");
    const staffKey = rig.api.createKey("Manager", "staff").token;
    const made = await rig.req("POST", "/v1/employees", { token: staffKey, json: { name: "Scriptwriter", description: "Writes scripts for short videos", account: "Thử A" } });
    expect(made.status, made.body.toString()).toBe(201);
    expect(made.json.employee.handle).toBe(S.sampleHandle);
  });
  afterEach(async () => {
    clearInterval(pump);
    for (const c of clients.splice(0)) await c.close().catch(() => undefined);
    await rig.close();
    await h.staff.idle().catch(() => undefined);
    await Promise.race([h.coord.idle(), new Promise((r) => setTimeout(r, 3000))]);
    await h.coord.stop();
    h.close();
  });

  const sent = () => (h.gwCfg(A!).sent ?? []).map((s) => s.prompt);
  /** Sends a documented request as written, with a real key in place of the placeholder and this rig's port. */
  function send(ex: HttpExample, token: string): Promise<Res> {
    const headers = { ...ex.headers };
    expect(headers.host, ex.path).toBe(`127.0.0.1:${FACTS.apiDefaultPort}`);
    expect(headers.authorization, ex.path).toBe(`Bearer ${FACTS.placeholderKey}`);
    delete headers.host;
    delete headers.authorization;
    const o: ReqOpts = { token, headers };
    if (ex.body !== null) o.body = ex.body;
    return rig.req(ex.method, ex.path, o);
  }
  async function mcp(token: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${rig.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const c = new Client({ name: "skill-examples", version: "1.0.0" });
    await c.connect(transport);
    clients.push(c);
    return c;
  }

  it("has LF line ends on every checkout (Windows hands the files over with CRLF), so the skill is the same bytes wherever it is built", () => {
    for (const [name, text] of Object.entries(SKILL_SOURCES)) expect(text.includes("\r"), name).toBe(false);
  });

  it("teaches: call by handle, give once with a request id, wait by the task code, never give or run again on its own", () => {
    const body = skillBody();
    expect(SKILL_MD).toMatch(/^---\nname: new-muse\ndescription: .+\n---\n/);
    const description = /^description: (.+)$/m.exec(SKILL_MD)![1]!;
    expect(description.length).toBeLessThanOrEqual(1024);
    for (const w of ["employee", "employee_list", "task_create", "task_wait"]) expect(description, w).toContain(w);
    for (const must of [
      "`employee_list`",
      "by its `handle`",
      "`task_create`",
      "unique `request_id`",
      "send exactly the same call with the same `request_id`",
      "nothing is sent to Muse twice",
      "`task_wait`",
      "task code",
      "`timed_out: true` is not an error",
      "Never create a second task",
      "never call `task_rerun` on your own",
      "`task.result.text`",
      "`task_reply`",
      "references/employees.md",
    ])
      expect(body, must).toContain(must);
    for (const must of ["Idempotency-Key", "Idempotent-Replayed: true", "request_id", "Do not create a second task", "Do not call `task_rerun` on your own", `${S.waitDefaultSeconds}`, "V-0001"]) expect(EMPLOYEES_MD, must).toContain(must);
    // Every file of the skill is in the ZIP the website and the app hand out.
    expect(Object.keys(SKILL_SOURCES)).toContain("new-muse/references/employees.md");
    for (const f of ["tools.md", "workflows.md", "troubleshooting.md", "setup.md"]) expect(SKILL_SOURCES[`new-muse/references/${f}` as keyof typeof SKILL_SOURCES], f).toMatch(/employee/i);
  });

  it("the MCP examples are valid calls and, run in order through the official SDK with a “Create and cancel” key, do what the skill says", async () => {
    const calls = mcpExamples(EMPLOYEES_MD);
    expect(calls.map((c) => c.tool)).toEqual(["employee_list", "task_create", "task_create", "task_wait", "task_reply", "task_get"]);
    const c = await mcp(rig.gen);
    const listed = new Set((await c.listTools()).tools.map((t) => t.name));
    for (const call of calls) {
      expect(listed, call.tool).toContain(call.tool);
      const schema = (mcpStaffSchemas as Record<string, { safeParse: (v: unknown) => { success: boolean } }>)[call.tool]!;
      expect(schema.safeParse(call.arguments).success, JSON.stringify(call)).toBe(true);
    }
    const out: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const call of calls) {
      const r = await c.callTool({ name: call.tool, arguments: call.arguments });
      expect(r.isError === true, `${call.tool}: ${JSON.stringify(r.content)}`).toBe(false);
      out.push(r.structuredContent);
    }
    expect(out[0].employees.map((e: { handle: string }) => e.handle)).toEqual([S.sampleHandle]);
    expect(out[1].task.id).toBe(S.sampleTask);
    expect(out[1].replayed).toBe(false);
    expect(out[2]).toMatchObject({ replayed: true, task: { id: S.sampleTask } });
    expect(out[3]).toMatchObject({ timed_out: false, task: { id: S.sampleTask, status: "done", result: { text: `Trả lời: ${PROMPT}` } } });
    expect(out[4].task).toMatchObject({ id: S.sampleTask, status: "done", turn_count: 2, result: { text: `Trả lời: ${FOLLOW_UP}` } });
    expect(out[5].task.turns).toHaveLength(2);
    // Given twice with one request id, followed up once: Muse got each message exactly once.
    expect(sent()).toEqual([PROMPT, FOLLOW_UP]);
  });

  it("the REST examples, sent as written with a “Create and cancel” key, answer as the skill says", async () => {
    const ex = httpExamples(EMPLOYEES_MD);
    expect(ex.map((e) => `${e.method} ${e.path}`)).toEqual([
      "GET /v1/employees",
      "POST /v1/tasks",
      `GET /v1/tasks/${S.sampleTask}/wait?timeout=${S.waitDefaultSeconds}`,
      `POST /v1/tasks/${S.sampleTask}/messages`,
      `GET /v1/tasks/${S.sampleTask}`,
    ]);
    const list = await send(ex[0]!, rig.gen);
    expect(list.status).toBe(200);
    expect(list.json.employees.map((e: { handle: string }) => e.handle)).toEqual([S.sampleHandle]);
    // Without the staff permission the account is never named.
    expect(JSON.stringify(list.json)).not.toContain("Thử A");

    const given = await send(ex[1]!, rig.gen);
    expect(given.status, given.body.toString()).toBe(201);
    expect(given.json.task.id).toBe(S.sampleTask);
    const again = await send(ex[1]!, rig.gen);
    expect(again.status).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.json.task.id).toBe(S.sampleTask);

    const waited = await send(ex[2]!, rig.gen);
    expect(waited.status).toBe(200);
    expect(waited.json).toMatchObject({ timed_out: false, task: { id: S.sampleTask, status: "done", result: { text: `Trả lời: ${PROMPT}` } } });

    const reply = await send(ex[3]!, rig.gen);
    expect(reply.status, reply.body.toString()).toBe(200);
    expect((await send(ex[2]!, rig.gen)).json.task).toMatchObject({ status: "done", turn_count: 2, result: { text: `Trả lời: ${FOLLOW_UP}` } });

    const whole = await send(ex[4]!, rig.gen);
    expect(whole.status).toBe(200);
    expect(whole.json.task.turns).toHaveLength(2);
    expect(sent()).toEqual([PROMPT, FOLLOW_UP]);

    // A key that may only view status is told which permission the call needs — the row of the skill's error table.
    const refused = await send(ex[1]!, rig.read);
    expect(refused.json).toMatchObject({ status: 403, code: "insufficient_scope" });
    // Another key cannot see this task: it looks like a code that does not exist.
    const other = rig.api.createKey("Other agent", "generate").token;
    expect((await send(ex[4]!, other)).json).toMatchObject({ status: 404, code: "not_found" });
  });

  it("the guide's own REST examples run the same way", async () => {
    const ex = must("employee-api").steps.flatMap((s) => (s.code?.lang === "http" ? [parseHttp(s.code.text)] : []));
    expect(ex.map((e) => `${e.method} ${e.path}`)).toEqual(["POST /v1/tasks", `GET /v1/tasks/${S.sampleTask}/wait?timeout=${S.waitDefaultSeconds}`]);
    const given = await send(ex[0]!, rig.gen);
    expect(given.status, given.body.toString()).toBe(201);
    expect(given.json.task).toMatchObject({ id: S.sampleTask, employee: { handle: S.sampleHandle } });
    expect((await send(ex[0]!, rig.gen)).headers["idempotent-replayed"]).toBe("true");
    const waited = await send(ex[1]!, rig.gen);
    expect(waited.json).toMatchObject({ timed_out: false, task: { status: "done", result: { text: `Trả lời: ${PROMPT}` } } });
    expect(sent()).toEqual([PROMPT]);
  });
});

// ── AC-DOC-03: what the documents may and may not say ───────────────────────────────────────────────────────────────

/** Sentences that would promise what the spec rules out. A question, or a sentence that denies it, is not a promise. */
function promises(text: string, l: Locale): string[] {
  const sentences = text
    .replace(/`[^`]*`/g, "x")
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const denies = l === "en" ? /\b(no|not|never|nor|nothing|cannot|without|neither|none)\b/i : /(không|chưa|chẳng|đừng)/i;
  const rules: { re: RegExp; unless?: RegExp }[] =
    l === "en"
      ? [
          { re: /(?<!\b(costs?|uses?|spends?|takes?|consumes?)\s)\b(more|extra|additional|unlimited|double[sd]?)\s+(usage|quota|credits?|limits?)\b/i },
          { re: /\b(bypass|circumvent|get around|work around|evade|dodge)\b[^.]*\b(limit|quota|terms|ban|restriction)/i },
          { re: /conversations?\b[^.]*\b(moves?|moved|transfer(s|red)?|migrate[sd]?|carr(y|ies|ied) over|cop(y|ies|ied))\b/i, unless: /new conversation/i },
          { re: /\b(moves?|transfers?|migrates?|copies|carries over)\b[^.]*\bconversations?\b/i, unless: /new conversation/i },
          { re: /\b(wipe[sd]?|erase[sd]?|delete[sd]?|remove[sd]?|clear(s|ed)?)\b[^.]*\b(everything|completely|entirely|for good|permanently|all (data|traces|conversations))\b/i, unless: /Reset/ },
        ]
      : [
          // “tốn thêm lượt” (costs more usage) is the opposite of a promise.
          { re: /(?<!(tốn|mất|trừ|dùng|hết)\s)(thêm|tăng|gấp đôi)\s+(lượt|hạn mức|quota)/i },
          { re: /(vô hạn|không giới hạn)/i, unless: /^$/ },
          { re: /(lách|vượt|né|tránh)\s+(hạn mức|giới hạn|điều khoản|luật)/i },
          { re: /hội thoại[^.]*(chuyển|đi theo|mang theo|sao chép|dời)/i, unless: /hội thoại mới/i },
          { re: /(xoá|xóa)[^.]*(sạch|toàn bộ|vĩnh viễn|hoàn toàn|hết mọi)/i, unless: /Reset/ },
        ];
  const out: string[] = [];
  for (const s of sentences) {
    if (/[?？]["”’)]*$/.test(s)) continue;
    for (const r of rules) {
      if (!r.re.test(s)) continue;
      if (r.unless ? r.unless.test(s) : denies.test(s)) continue;
      if (r.unless && denies.test(s) && r.unless.source !== "^$") continue;
      out.push(s);
    }
  }
  return out;
}

describe("AC-DOC-03 every statement agrees with the spec", () => {
  it("the checker itself catches a promise and lets a denial through", () => {
    expect(promises("Switching accounts gives you extra usage.", "en")).toHaveLength(1);
    expect(promises("Your conversations move to the new account.", "en")).toHaveLength(1);
    expect(promises("Clean, then load deletes everything on the account.", "en")).toHaveLength(1);
    expect(promises("Use it to get around the limit of an account.", "en")).toHaveLength(1);
    expect(promises("Switching accounts adds no usage. The earlier conversation does not move with it. Does switching give more usage?", "en")).toEqual([]);
    expect(promises("Đổi tài khoản cho bạn thêm lượt.", "vi")).toHaveLength(1);
    expect(promises("Hội thoại cũ được chuyển sang tài khoản mới.", "vi")).toHaveLength(1);
    expect(promises("Làm sạch rồi nạp xoá sạch tài khoản đích.", "vi")).toHaveLength(1);
    expect(promises("Dùng để lách hạn mức của Muse.", "vi")).toHaveLength(1);
    expect(promises("Nhân viên dùng được không giới hạn.", "vi")).toHaveLength(1);
    expect(promises("Đổi tài khoản không cho thêm lượt. Hội thoại cũ không đi theo. Hội thoại cũ có sang tài khoản mới không?", "vi")).toEqual([]);
    expect(promises("Chạy lại gửi tin thêm một lần và tốn thêm lượt của tài khoản.", "vi")).toEqual([]);
    expect(promises("Running it again costs extra usage on the account.", "en")).toEqual([]);
  });

  it("no article and no skill file promises moved conversations, a total wipe, or more usage", () => {
    for (const slug of [...NEW_SLUGS, "install-linux", "accounts-and-limits", "api-keys", "mcp-tools", "rest-api"]) for (const l of LOCALES) expect(promises(textOf(must(slug), l), l), `${slug}/${l}`).toEqual([]);
    for (const [name, text] of Object.entries(SKILL_SOURCES)) expect(promises(text, "en"), name).toEqual([]);
  });

  it("every new article opens with the non-commercial research note, in both languages", () => {
    for (const slug of NEW_SLUGS) {
      const d = must(slug);
      expect(d.before[0]!.en, slug).toMatch(/non-commercial, open-source research project and is not affiliated with Meta/);
      expect(d.before[0]!.vi, slug).toMatch(/dự án nghiên cứu phi thương mại, mã nguồn mở và không liên kết với Meta/);
    }
    expect(SKILL_MD).toMatch(/non-commercial, open-source research project and is not affiliated with Meta/);
    expect(EMPLOYEES_MD).toMatch(/non-commercial, open-source research project and is not affiliated with Meta/);
  });

  it("says what the spec says about conversations, deleting and usage", () => {
    const say = (slug: string, en: RegExp, vi: RegExp) => {
      expect(textOf(must(slug), "en"), `${slug}/en ${en}`).toMatch(en);
      expect(textOf(must(slug), "vi"), `${slug}/vi ${vi}`).toMatch(vi);
    };
    // Conversations stay with the account; a follow-up after a change is a new conversation with a summary (spec §2.4).
    say("tasks-and-codes", /the earlier conversation does not move with it: the app opens a new conversation/, /hội thoại cũ không đi theo: app mở hội thoại mới/);
    say("switch-account", /Muse keeps conversations with the account that had them/, /Muse giữ hội thoại ở đúng tài khoản đã tạo ra nó/);
    say("employee-api", /the earlier conversation does not move, so the app opens a new one/, /hội thoại cũ không đi theo, nên app mở hội thoại mới/);
    say("employees", /Not part of the profile, so never backed up or moved: Muse conversations/, /Không thuộc hồ sơ nên không bao giờ được sao lưu hay chuyển đi: hội thoại Muse/);
    // Deleting: nothing on Muse, and “Clean” cannot remove conversations.
    say("employees", /nothing is deleted on Muse/, /không xoá gì trên Muse/);
    say("employees", /the app has no way to delete Muse conversations/, /app không có cách nào xoá hội thoại của Muse/);
    say("switch-account", /It does not delete the target account’s old Muse conversations — the app cannot/, /Không xoá hội thoại Muse cũ của tài khoản đích — app không làm được việc đó/);
    say("switch-account", /The target account is always backed up before anything is written/, /Tài khoản đích luôn được sao lưu trước khi ghi bất cứ gì/);
    // Usage and Muse's terms.
    say("switch-account", /Switching accounts adds no usage\./, /Đổi tài khoản không cho thêm lượt\./);
    say("switch-account", /within that account’s own limit and Muse’s terms/, /trong hạn mức của chính tài khoản đó và theo điều khoản của Muse/);
    say("switch-account", /Use only accounts that are yours and follow Muse’s terms/, /Chỉ dùng tài khoản của chính bạn và tuân theo điều khoản của Muse/);
    say("employee-api", /Switching accounts gives no extra usage beyond what Muse sets for each account/, /Đổi tài khoản không cho thêm lượt ngoài mức Muse đặt cho từng tài khoản/);
    say("tasks-and-codes", /The app never does this by itself/, /App không bao giờ tự làm việc này/);
    say("tasks-and-codes", /New-muse does not check facts/, /New-muse không kiểm chứng nội dung/);
    for (const text of [SKILL_MD, EMPLOYEES_MD]) {
      expect(text).toMatch(/gives no extra usage beyond what Muse sets for each account/);
      expect(text).toMatch(/accounts that are the user's own and follow Muse's terms/);
      expect(text).toMatch(/does not move with it/);
    }
    // Automatic replacement is off unless the user turns it on, and only for the two cases of the spec.
    say("switch-account", /is off by default\. Turned on, it acts in two cases only: the account must sign in again, or it has run out of usage/, /mặc định tắt\. Khi bật, nó chỉ chạy trong hai trường hợp: tài khoản phải đăng nhập lại, hoặc đã hết lượt/);
  });
});

describe("AC-LNX-03 the guide says plainly that the Linux build is experimental", () => {
  it("experimental in the title, a screen to sign in (desktop or VNC), and how secrets are kept with and without a key store", () => {
    const d = must("install-linux");
    expect(d.title.en).toMatch(/\(experimental\)$/);
    expect(d.title.vi).toMatch(/\(thử nghiệm\)$/);
    const en = textOf(d, "en");
    const vi = textOf(d, "vi");
    expect(en).toMatch(/The Linux build is experimental\./);
    expect(vi).toMatch(/Bản Linux là bản thử nghiệm\./);
    expect(en).toMatch(/Signing in to the real Muse on Linux has not been tested by us yet/);
    expect(vi).toMatch(/đăng nhập Muse thật trên Linux thì chúng tôi chưa thử/);
    expect(en).toMatch(/needs a screen you can see: a desktop session, or VNC to a virtual screen/);
    expect(vi).toMatch(/cần một màn hình bạn nhìn thấy được: phiên desktop, hoặc VNC vào màn hình ảo/);
    expect(en).toMatch(/\*\*With a desktop key store\*\* \(GNOME Keyring, KWallet\) — encrypted for your account/);
    expect(en).toMatch(/stored \*\*not encrypted\*\*/);
    expect(en).toMatch(/and the screen says which/);
    expect(vi).toMatch(/\*\*Có kho khoá của desktop\*\* \(GNOME Keyring, KWallet\) — được mã hoá cho tài khoản của bạn/);
    expect(vi).toMatch(/lưu \*\*không mã hoá\*\*/);
    expect(vi).toMatch(/màn hình ghi rõ đang là cách nào/);
    expect(d.chapter).toBe("start");
    expect(d.related).toContain("cli");
  });
});
