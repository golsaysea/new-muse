// Build 4.0 P11 — the MCP half of AC-API-08 and the agent skill's own MCP examples (AC-DOC-02), through the official
// MCP TypeScript SDK over Streamable HTTP against a running New-muse (driven by e2e/staff_api_e2e.py).
//
// Usage (from desktop/): node e2e/staff_mcp_e2e.mjs <mode> <baseUrl> <keysFile> <paramsFile>
//   mode = chain   the A–Z chain of AC-API-08 with a “Manage employees” key
//          docs    the examples of agent-kit/new-muse/references/employees.md, as written, with a “Create and cancel” key
//          scopes  what each of the three permissions lists and may call (AC-API-01/02/03, AC-TSK-11)
//          extras  the tools the chain does not reach: update, write a file, restore, cancel, rerun, a change of
//                  account that fails and is tried again, one that is undone, taking the account away
//          tokens  what two connected apps (OAuth access tokens: one without, one with the staff permission) are offered
// keysFile:   {"staff": "...", "generate": "...", "read": "..."} — never printed. (tokens: {"plain": "...", "staff": "..."})
// paramsFile: what the scenario needs (names, accounts, texts); see the Python driver.
// Prints one `PASS|FAIL <check> — <note>` line per check and exits 1 when one failed.
import { readFileSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [mode, base, keysFile, paramsFile] = process.argv.slice(2);
const keys = JSON.parse(readFileSync(keysFile, "utf8"));
const P = JSON.parse(readFileSync(paramsFile, "utf8"));
const secrets = Object.values(keys);
let fails = 0;
const clean = (s) => secrets.reduce((t, k) => t.split(k).join("msk_…"), String(s)).replace(/\s+/g, " ").slice(0, 500);
const check = (name, ok, note = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${note && !ok ? ` — ${clean(note)}` : ""}`);
};
const open = [];
async function connect(token) {
  const client = new Client({ name: "new-muse-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  open.push(client);
  return client;
}
const answered = new Set();
const textOf = (r) => (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Calls a tool; the answer's structured part, its text, and whether the app refused. */
async function call(c, name, args = {}) {
  try {
    const r = await c.callTool({ name, arguments: args }, undefined, { timeout: 200_000 });
    if (r.isError !== true) answered.add(name);
    return { ok: r.isError !== true, data: r.structuredContent ?? {}, text: textOf(r), links: (r.content ?? []).filter((x) => x.type === "resource_link") };
  } catch (e) {
    return { ok: false, data: {}, text: String(e), links: [] };
  }
}
const j = (v) => JSON.stringify(v);

async function chain() {
  const c = await connect(keys.staff);
  const e = P.employee; // { name, handle, description, from, to, identity, keepOnTo }
  const tag = "API-08 MCP";

  let r = await call(c, "account_list");
  const acc = (alias) => (r.data.accounts ?? []).find((a) => a.alias === alias);
  check(`${tag} 0: account_list shows ${e.from} and ${e.to} loose and ready to take an employee`, r.ok && acc(e.from)?.available === true && acc(e.to)?.available === true, r.text);

  r = await call(c, "employee_create", { name: e.name, description: e.description, account: e.from });
  check(`${tag} 1: employee_create makes “${e.name}” from account ${e.from}`, r.ok && r.data.employee?.handle === e.handle && r.data.employee?.account === e.from, r.text);
  r = await call(c, "employee_get", { employee: e.handle });
  check(`${tag} 1: read back — employee_get by handle shows the account, idle, and the profile's files`, r.ok && r.data.employee?.name === e.name && r.data.employee?.account === e.from && r.data.employee?.status === "idle" && r.data.employee?.files === P.files.length, j(r.data.employee));

  r = await call(c, "employee_sync", { employee: e.handle });
  check(`${tag} 2: employee_sync backs the profile up (${P.files.length} files, nothing changed since it was created)`, r.ok && r.data.files === P.files.length && r.data.changed === false, r.text);
  r = await call(c, "employee_files", { employee: e.handle });
  const listed = (r.data.files ?? []).map((f) => f.path).sort();
  check(`${tag} 2: read back — employee_files lists exactly the profile's files`, r.ok && j(listed) === j(P.files.map((f) => f.path).sort()), j(listed));
  r = await call(c, "employee_snapshots", { employee: e.handle });
  check(`${tag} 2: read back — employee_snapshots holds a backup with the ${P.files.length} files`, r.ok && (r.data.snapshots ?? []).length >= 1 && r.data.snapshots[0].files === P.files.length, r.text);

  r = await call(c, "employee_file_read", { employee: e.handle, path: "IDENTITY.md" });
  check(`${tag} 3: employee_file_read IDENTITY.md returns the file's exact text`, r.ok && r.data.file?.encoding === "utf8" && r.data.file?.text === e.identity, j(r.data.file));

  r = await call(c, "task_create", { employee: e.handle, prompt: P.prompt1, title: P.title1, request_id: P.requestId });
  const code = r.data.task?.id;
  check(`${tag} 4: task_create gives the task and answers its code`, r.ok && /^V-\d{4,}$/.test(code ?? "") && r.data.replayed === false && r.data.task?.employee?.handle === e.handle, r.text);
  const again = await call(c, "task_create", { employee: e.handle, prompt: P.prompt1, title: P.title1, request_id: P.requestId });
  check(`${tag} 4: the same request_id again answers the same task (replayed), not a second one`, again.ok && again.data.replayed === true && again.data.task?.id === code, again.text);

  r = await call(c, "task_wait", { task: code, timeout_seconds: 60 });
  check(`${tag} 5: task_wait returns when the task is done`, r.ok && r.data.timed_out === false && r.data.task?.status === "done", r.text);
  check(`${tag} 6: the result is Muse's answer to exactly this prompt`, r.data.task?.result?.text === `Trả lời: ${P.prompt1}`, j(r.data.task?.result));
  check(`${tag} 6: the task names the account it ran on (staff permission)`, r.data.task?.account === e.from, j(r.data.task?.account));
  r = await call(c, "task_get", { task: code });
  const kinds = (r.data.task?.events ?? []).map((x) => x.kind);
  check(`${tag} 6: read back — task_get shows one turn and the log assigned → started → sent → answered`, r.ok && (r.data.task?.turns ?? []).length === 1 && j(kinds.filter((k) => ["assigned", "started", "sent", "answered"].includes(k))) === j(["assigned", "started", "sent", "answered"]), j(kinds));

  r = await call(c, "task_reply", { task: code, message: P.followUp, wait_seconds: 60 });
  check(`${tag} 7: task_reply continues the same task and waits for the new answer`, r.ok && r.data.task?.id === code && r.data.task?.status === "done" && r.data.task?.turn_count === 2 && r.data.task?.result?.text === `Trả lời: ${P.followUp}`, r.text);
  r = await call(c, "task_get", { task: code });
  check(`${tag} 7: read back — the task has two turns, the second in the same conversation`, r.ok && (r.data.task?.turns ?? []).length === 2 && r.data.task.turns[1].new_conversation === false && r.data.task.turns[0].answer?.text === `Trả lời: ${P.prompt1}`, j(r.data.task?.turns));

  r = await call(c, "employee_export", { employee: e.handle });
  let zip = null;
  if (r.ok && r.data.download_url) {
    const got = await fetch(r.data.download_url); // no key: the link carries its own signature
    if (got.ok) zip = Buffer.from(await got.arrayBuffer());
  }
  check(`${tag} 8: employee_export gives a signed link; the ZIP downloads without the key`, !!zip && zip.subarray(0, 2).toString() === "PK" && r.links.length === 1 && r.data.files === P.files.length, r.text);
  if (zip) writeFileSync(P.zipOut, zip);

  r = await call(c, "employee_set_account", { employee: e.handle, account: e.to, mode: "merge" });
  check(`${tag} 9: employee_set_account moves the employee to loose account ${e.to} (merge)`, r.ok && r.data.swap?.status === "done" && r.data.swap?.mode === "merge" && r.data.swap?.from_account === e.from && r.data.swap?.to_account === e.to && r.data.employee?.account === e.to, r.text);
  check(`${tag} 9: every file was written and read back on ${e.to} (none was there already); none of the account's own files was deleted`, r.data.swap?.files_written === P.files.length && r.data.swap?.files_deleted === 0 && r.data.swap?.files_matched === 0, j(r.data.swap));
  r = await call(c, "account_list");
  check(`${tag} 9: read back — ${e.to} now works for the employee and ${e.from} is loose again`, r.ok && acc(e.to)?.employee?.handle === e.handle && acc(e.from)?.employee === null && acc(e.from)?.available === true, r.text);

  r = await call(c, "task_create", { employee: e.handle, prompt: P.prompt2, wait_seconds: 60 });
  const code2 = r.data.task?.id;
  check(`${tag} 10: a new task after the change is done on ${e.to}`, r.ok && code2 !== code && r.data.task?.status === "done" && r.data.task?.result?.text === `Trả lời: ${P.prompt2}` && r.data.task?.account === e.to, r.text);

  r = await call(c, "employee_swaps", { employee: e.handle });
  const last = (r.data.swaps ?? [])[0];
  check(`${tag} 11: employee_swaps shows the change ${e.from} → ${e.to}, done, with its reason`, r.ok && last?.from_account === e.from && last?.to_account === e.to && last?.status === "done" && last?.reason === "manual" && !!last?.ended_at, j(r.data.swaps));
  r = await call(c, "task_list", { employee: e.handle });
  check(`${tag} 11: task_list of the employee holds both tasks, newest first`, r.ok && j((r.data.tasks ?? []).map((t) => t.id)) === j([code2, code]), r.text);

  r = await call(c, "employee_delete", { employee: e.handle, confirm_name: "khong dung ten" });
  check(`${tag} 12: employee_delete with the wrong name is refused and deletes nothing`, !r.ok, r.text);
  r = await call(c, "employee_delete", { employee: e.handle, confirm_name: e.name });
  check(`${tag} 12: employee_delete with the exact name deletes the employee`, r.ok, r.text);
  r = await call(c, "employee_get", { employee: e.handle });
  check(`${tag} 12: read back — the employee is gone (not_found)`, !r.ok && /not_found/.test(r.text), r.text);
  r = await call(c, "account_list");
  check(`${tag} 12: read back — ${e.to} is loose again; the files the employee wrote there stay (nothing is wiped)`, r.ok && acc(e.to)?.employee === null && acc(e.to)?.available === true, r.text);
  r = await call(c, "task_get", { task: code });
  check(`${tag} 12: read back — its finished task stays in the history under the name it was done with`, r.ok && r.data.task?.status === "done" && r.data.task?.employee?.name === e.name, r.text);
  writeFileSync(P.stateOut, JSON.stringify({ code, code2 }));
}

function mcpExamples(md) {
  const from = md.indexOf("## Examples (MCP)");
  const to = md.indexOf("## Examples (REST)");
  if (from < 0 || to < from) throw new Error("the skill has no “Examples (MCP)” section before “Examples (REST)”");
  return [...md.slice(from, to).matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
}

async function docs() {
  const tag = "DOC-02 MCP";
  const calls = mcpExamples(readFileSync(P.skillPath, "utf8").replace(/\r\n/g, "\n"));
  check(`${tag}: the skill's examples are employee_list, task_create ×2, task_wait, task_reply, task_get`, j(calls.map((c) => c.tool)) === j(["employee_list", "task_create", "task_create", "task_wait", "task_reply", "task_get"]), j(calls.map((c) => c.tool)));
  const c = await connect(keys.generate);
  const listed = new Set((await c.listTools()).tools.map((t) => t.name));
  check(`${tag}: a “Create and cancel” key is offered every tool the examples use`, calls.every((x) => listed.has(x.tool)), j([...listed]));
  const out = [];
  for (const x of calls) out.push(await call(c, x.tool, x.arguments));
  check(`${tag}: every example, sent as written, is accepted`, out.every((r) => r.ok), j(out.filter((r) => !r.ok).map((r) => r.text)));
  const [list, given, again, waited, replied, whole] = out.map((r) => r.data);
  check(`${tag}: “List the employees” answers the employee by its handle, without naming its account`, j((list.employees ?? []).map((e) => e.handle)) === j([P.handle]) && !P.aliases.some((a) => out[0].text.includes(a) || j(list).includes(a)), j(list));
  check(`${tag}: “Give a task” answers ${P.task} on a fresh app`, given.task?.id === P.task && given.replayed === false, j(given.task?.id));
  check(`${tag}: “Send it again unchanged” gives the same task and replayed: true`, again.replayed === true && again.task?.id === P.task, j(again));
  check(`${tag}: “Wait for the answer” returns the finished task with Muse's answer`, waited.timed_out === false && waited.task?.status === "done" && waited.task?.result?.text === `Trả lời: ${P.prompt}`, j(waited.task?.result));
  check(`${tag}: “Continue the same task and wait in one call” answers the follow-up as turn 2`, replied.task?.id === P.task && replied.task?.status === "done" && replied.task?.turn_count === 2 && replied.task?.result?.text === `Trả lời: ${P.followUp}`, j(replied.task?.result));
  check(`${tag}: “Read the whole task” shows both turns`, (whole.task?.turns ?? []).length === 2, j(whole.task?.turns));
}

async function scopes() {
  const tag = "API-02 MCP";
  const names = {};
  for (const scope of ["read", "generate", "staff"]) names[scope] = new Set((await (await connect(keys[scope])).listTools()).tools.map((t) => t.name));
  const staffOnly = P.tools.filter((t) => t.scope === "staff").map((t) => t.name);
  const genOnly = P.tools.filter((t) => t.scope === "generate").map((t) => t.name);
  const readOnly = P.tools.filter((t) => t.scope === "read").map((t) => t.name);
  check(`API-01 MCP: tools/list of a “Manage employees” key has all ${P.tools.length} employee and task tools`, P.tools.every((t) => names.staff.has(t.name)), j(P.tools.map((t) => t.name).filter((n) => !names.staff.has(n))));
  check(`${tag}: a “View status” key is listed the ${readOnly.length} read tools and none of the others`, readOnly.every((n) => names.read.has(n)) && ![...genOnly, ...staffOnly].some((n) => names.read.has(n)), j([...names.read]));
  check(`${tag}: a “Create and cancel” key is listed the read and task tools and none of the ${staffOnly.length} staff tools`, [...readOnly, ...genOnly].every((n) => names.generate.has(n)) && !staffOnly.some((n) => names.generate.has(n)), j([...names.generate]));

  const read = open[0];
  const gen = open[1];
  let r = await call(read, "task_create", { employee: P.handle, prompt: "Không được phép" });
  check(`${tag}: a “View status” key calling task_create is refused with insufficient_scope`, !r.ok && /insufficient_scope/.test(r.text), r.text);
  for (const [tool, args] of [["account_list", {}], ["employee_file_read", { employee: P.handle, path: "IDENTITY.md" }], ["employee_export", { employee: P.handle }], ["employee_set_account", { employee: P.handle, account: P.aliases[1] }], ["employee_delete", { employee: P.handle, confirm_name: P.name }]]) {
    r = await call(gen, tool, args);
    check(`${tag}: a “Create and cancel” key calling ${tool} is refused with insufficient_scope`, !r.ok && /insufficient_scope/.test(r.text), r.text);
  }
  // AC-API-03 — no answer to a key below “Manage employees” names an account.
  const seen = [];
  for (const [c, who] of [[read, "read"], [gen, "generate"]]) {
    // (P.task was given with the “Create and cancel” key: only that key may read it — AC-TSK-11.)
    for (const [tool, args] of [["employee_list", {}], ["employee_get", { employee: P.handle }], ["task_list", {}], ...(who === "generate" ? [["task_get", { task: P.task }]] : [])]) {
      r = await call(c, tool, args);
      if (!r.ok) seen.push(`${who} ${tool} refused: ${r.text}`);
      for (const a of P.aliases) if (r.text.includes(a) || j(r.data).includes(a)) seen.push(`${who} ${tool} names ${a}`);
      if ("account" in (r.data.employee ?? {}) || "account" in (r.data.task ?? {})) seen.push(`${who} ${tool} carries an account field`);
    }
  }
  check(`API-03 MCP: employee_list, employee_get, task_list and task_get answer a key without “Manage employees” and never name an account`, seen.length === 0, j(seen));
  r = await call(gen, "employee_get", { employee: P.handle });
  check(`API-03 MCP: such a key is told only that the employee has an account`, r.ok && r.data.employee?.has_account === true, j(r.data.employee));
  r = await call(open[2], "employee_get", { employee: P.handle });
  check(`API-03 MCP: the same employee_get with “Manage employees” does name the account`, r.ok && r.data.employee?.account === P.account, j(r.data.employee?.account));
  r = await call(open[2], "task_get", { task: P.task });
  check(`API-03 MCP: and task_get names the account the task ran on`, r.ok && r.data.task?.account === P.account, j(r.data.task?.account));

  // AC-TSK-11 — P.task was given with the “Create and cancel” key, P.otherTask with the manager's.
  const mine = await call(gen, "task_list");
  const hidden = await call(gen, "task_get", { task: P.otherTask });
  const never = await call(gen, "task_get", { task: "V-9999" });
  const poke = [await call(gen, "task_reply", { task: P.otherTask, message: "Chen vào." }), await call(gen, "task_cancel", { task: P.otherTask }), await call(gen, "task_wait", { task: P.otherTask, timeout_seconds: 1 })];
  check(`TSK-11 MCP: a key's task_list holds only the tasks it gave; another key's task is not_found, worded like a code that does not exist — to read, follow up, cancel and wait`, mine.ok && j((mine.data.tasks ?? []).map((t) => t.id)) === j(P.ownTasks) && !hidden.ok && /not_found/.test(hidden.text) && hidden.text === never.text.split("V-9999").join(P.otherTask) && poke.every((x) => !x.ok && /not_found/.test(x.text)), j([mine.data.tasks?.map((t) => t.id), hidden.text, never.text, poke.map((x) => x.text)]));
  const all = await call(open[2], "task_list");
  const none = await call(read, "task_list");
  check(`TSK-11 MCP: “Manage employees” lists every task; a “View status” key, which gives none, lists none`, all.ok && [P.task, P.otherTask].every((id) => (all.data.tasks ?? []).some((t) => t.id === id)) && none.ok && (none.data.tasks ?? []).length === 0, j([all.data.tasks?.length, none.data.tasks]));
  r = await call(open[2], "task_get", { task: P.otherTask });
  check(`TSK-11 MCP: the manager's task is untouched by those attempts — still one turn, done`, r.ok && r.data.task?.status === "done" && r.data.task?.turn_count === 1, j(r.data.task?.status));
}

async function extras() {
  const tag = "API-01 MCP";
  const c = await connect(keys.staff);
  const g = await connect(keys.generate);
  const e = P.employee; // { name, handle, description, from, retryTo, undoTo, memory, newMemory, note }

  let r = await call(c, "employee_list");
  const known = (r.data.employees ?? []).find((x) => x.handle === P.known.handle);
  check(`${tag}: employee_list with “Manage employees” shows the employees with their accounts`, r.ok && known?.account === P.known.account && known?.has_account === true, j(r.data.employees));

  r = await call(c, "employee_create", { name: e.name, description: e.description, account: e.from });
  check(`${tag}: setup — “${e.name}” works on ${e.from}`, r.ok && r.data.employee?.handle === e.handle, r.text);
  r = await call(c, "employee_update", { employee: e.handle, description: e.description2 });
  const got = await call(c, "employee_get", { employee: e.handle });
  check(`${tag}: employee_update changes the description; read back`, r.ok && got.data.employee?.description === e.description2 && got.data.employee?.handle === e.handle, r.text);

  r = await call(c, "employee_file_write", { employee: e.handle, path: "MEMORY.md", text: e.newMemory });
  let back = await call(c, "employee_file_read", { employee: e.handle, path: "MEMORY.md" });
  check(`${tag}: employee_file_write stores new text in MEMORY.md; read back`, r.ok && back.data.file?.text === e.newMemory, r.text);
  const snaps = (await call(c, "employee_snapshots", { employee: e.handle })).data.snapshots ?? [];
  r = await call(c, "employee_restore", { employee: e.handle, snapshot_id: snaps.at(-1)?.id ?? "khong-co" });
  back = await call(c, "employee_file_read", { employee: e.handle, path: "MEMORY.md" });
  check(`${tag}: employee_restore puts the first backup back — MEMORY.md is the old text again`, r.ok && snaps.length >= 2 && back.data.file?.text === e.memory, `${r.text} / ${j(back.data.file)}`);
  r = await call(c, "employee_file_write", { employee: e.handle, path: e.note.path, text: e.note.text });
  check(`${tag}: employee_file_write adds a new note to the profile`, r.ok, r.text);

  // Tasks on a Muse that takes five seconds to answer: wait, cancel, rerun.
  r = await call(g, "task_create", { employee: e.handle, prompt: P.slowPrompt });
  const code = r.data.task?.id;
  let running = false;
  for (let i = 0; i < 40 && !running; i++) {
    running = (await call(g, "task_get", { task: code })).data.task?.status === "running";
    if (!running) await sleep(250);
  }
  const t0 = Date.now();
  const w1 = await call(g, "task_wait", { task: code, timeout_seconds: 1 });
  const took1 = Date.now() - t0;
  check(`TSK-12 MCP: task_wait with timeout_seconds 1 on a running task answers after about a second — timed_out true, the task as it is now, no error`, running && w1.ok && w1.data.timed_out === true && w1.data.task?.status === "running" && took1 >= 800 && took1 <= 3500, `${w1.text} in ${took1} ms`);
  r = await call(g, "task_cancel", { task: code });
  const twice = await call(g, "task_cancel", { task: code });
  check(`${tag}: task_cancel stops the running task (cancelled); cancelling it again is refused`, r.ok && r.data.task?.status === "cancelled" && !twice.ok, `${r.text} / ${twice.text}`);
  r = await call(g, "task_rerun", { task: code });
  const t1 = Date.now();
  const w2 = await call(g, "task_wait", { task: code, timeout_seconds: 60 });
  const took2 = Date.now() - t1;
  const w3 = await call(g, "task_wait", { task: code, timeout_seconds: 60 });
  check(`${tag}: task_rerun sends the cancelled task's message again; it ends done with Muse's answer`, r.ok && w2.data.task?.status === "done" && w2.data.task?.result?.text === `Trả lời: ${P.slowPrompt}`, `${r.text} / ${w2.text}`);
  check(`TSK-12 MCP: task_wait with timeout_seconds 60 returns when the task ends (not after 60 s), and at once on a finished task`, w2.ok && w2.data.timed_out === false && took2 < 30_000 && w3.ok && w3.data.timed_out === false && w3.data.task?.status === "done", `${took2} ms`);

  // A change of account whose first write Muse refuses → try again.
  r = await call(c, "employee_set_account", { employee: e.handle, account: e.retryTo, mode: "merge" });
  const failed = r.data.swap ?? {};
  check(`${tag}: employee_set_account to ${e.retryTo}, whose write Muse refuses, is answered as a change that failed at step 4 with the file; the employee stays on ${e.from}`, failed.status === "failed" && failed.step === 4 && failed.error?.path === "IDENTITY.md" && r.data.employee?.account === e.from, r.text);
  r = await call(c, "employee_swap_retry", { employee: e.handle, swap_id: failed.id ?? "khong-co" });
  check(`${tag}: employee_swap_retry finishes the same change — done, the employee is on ${e.retryTo}`, r.ok && r.data.swap?.id === failed.id && r.data.swap?.status === "done" && r.data.employee?.account === e.retryTo, r.text);

  // A change that fails after the files were written → undo.
  r = await call(c, "employee_set_account", { employee: e.handle, account: e.undoTo, mode: "merge" });
  const late = r.data.swap ?? {};
  check(`${tag}: a change to ${e.undoTo} whose read-back Muse refuses fails at step 5, after the files were written`, late.status === "failed" && late.step === 5 && !!late.error?.path, r.text);
  r = await call(c, "employee_swap_undo", { employee: e.handle, swap_id: late.id ?? "khong-co" });
  check(`${tag}: employee_swap_undo takes it back — undone, the employee is on ${e.retryTo} again`, r.ok && r.data.swap?.status === "undone" && !!r.data.swap?.undone_at && r.data.employee?.account === e.retryTo, r.text);
  r = await call(c, "employee_swaps", { employee: e.handle });
  const hist = r.data.swaps ?? [];
  check(`SWP-11 MCP: employee_swaps tells both changes, newest first — the one undone (to ${e.undoTo}) and the one done after a retry (to ${e.retryTo})`, r.ok && hist.length === 2 && hist[0].id === late.id && hist[0].status === "undone" && hist[0].to_account === e.undoTo && hist[1].id === failed.id && hist[1].status === "done" && hist[1].to_account === e.retryTo && hist[1].from_account === e.from, j(hist));

  r = await call(g, "task_create", { employee: e.handle, prompt: P.afterPrompt, wait_seconds: 60 });
  const after = await call(c, "task_get", { task: r.data.task?.id });
  check(`${tag}: after all that the employee works on — a new task is done on ${e.retryTo}`, r.ok && r.data.task?.status === "done" && after.data.task?.account === e.retryTo, r.text);

  r = await call(c, "employee_set_account", { employee: e.handle, account: null });
  const bare = await call(c, "employee_get", { employee: e.handle });
  check(`${tag}: employee_set_account with account null takes the account away — the employee needs an account`, r.ok && bare.data.employee?.account === null && bare.data.employee?.has_account === false && bare.data.employee?.status === "needs_account", `${r.text} / ${j(bare.data.employee)}`);
  r = await call(g, "task_create", { employee: e.handle, prompt: P.afterPrompt });
  const parked = await call(g, "task_get", { task: r.data.task?.id });
  check(`${tag}: a task given to an employee without an account is taken and waits for one — nothing is sent anywhere`, r.ok && ["queued", "waiting_account"].includes(parked.data.task?.status) && (parked.data.task?.turns ?? []).every((t) => !t.answer), `${r.text} / ${j(parked.data.task?.status)}`);
  r = await call(c, "employee_delete", { employee: e.handle, confirm_name: e.name });
  const gone = await call(g, "task_get", { task: parked.data.task?.id });
  check(`${tag}: employee_delete removes it; the task that was still waiting is cancelled and stays readable under its name`, r.ok && gone.ok && gone.data.task?.status === "cancelled" && gone.data.task?.employee?.name === e.name && (gone.data.task?.turns ?? []).every((t) => !t.answer), `${r.text} / ${gone.text}`);
}

async function tokens() {
  const tag = "API-04 MCP";
  const plain = await connect(keys.plain);
  const staff = await connect(keys.staff);
  const names = async (c) => new Set((await c.listTools()).tools.map((t) => t.name));
  const [a, b] = [await names(plain), await names(staff)];
  const staffOnly = P.tools.filter((t) => t.scope === "staff").map((t) => t.name);
  const rest = P.tools.filter((t) => t.scope !== "staff").map((t) => t.name);
  check(`${tag}: the app connected without the box is offered the task tools and none of the ${staffOnly.length} manager tools`, rest.every((n) => a.has(n)) && !staffOnly.some((n) => a.has(n)), j([...a]));
  check(`${tag}: the app connected with the box ticked is offered all ${P.tools.length}`, P.tools.every((t) => b.has(t.name)), j(P.tools.map((t) => t.name).filter((n) => !b.has(n))));
  let r = await call(plain, "account_list");
  check(`${tag}: without the box, calling account_list anyway is refused with insufficient_scope`, !r.ok && /insufficient_scope/.test(r.text), r.text);
  r = await call(plain, "employee_get", { employee: P.handle });
  check(`${tag}: without the box, employee_get answers without naming the account`, r.ok && !("account" in (r.data.employee ?? {})) && r.data.employee?.has_account === true && !P.aliases.some((x) => r.text.includes(x) || j(r.data).includes(x)), j(r.data.employee));
  r = await call(staff, "employee_get", { employee: P.handle });
  check(`${tag}: with the box ticked, employee_get names the account`, r.ok && r.data.employee?.account === P.account, j(r.data.employee?.account));
}

/** AC-TSK-03/04 — the log of a task whose account stopped, changed or was removed, read through MCP. */
async function log() {
  const staff = await connect(keys.staff);
  const agent = await connect(keys.generate);
  const lines = (r) => (r.data.task?.events ?? []).map((e) => `${e.kind}|${e.text}`);
  for (const t of P.tasks) {
    const a = await call(staff, "task_get", { task: t.code });
    const b = await call(agent, "task_get", { task: t.code });
    check(`TSK-04 MCP: task_get of ${t.what} tells the same log as REST, line for line (${t.staff.length} lines, ${t.status})`, a.ok && a.data.task?.status === t.status && j(lines(a).slice(0, t.staff.length)) === j(t.staff), j(lines(a)));
    check(`TSK-03 MCP: … and names the account it ran on last (${t.account}) to a manager's key only — an agent's key reads the same lines without any account name`,
      a.ok && (a.data.task?.account ?? null) === (t.account ?? null) && b.ok && !("account" in (b.data.task ?? {})) && j(lines(b).slice(0, t.plain.length)) === j(t.plain) && !P.aliases.some((x) => b.text.includes(x) || j(b.data).includes(x)), `${j(a.data.task?.account)} / ${j(lines(b))}`);
  }
}

try {
  await { chain, docs, scopes, extras, tokens, log }[mode]();
} catch (e) {
  check(`${mode}: finished without an exception`, false, e?.stack ?? String(e));
}
if (P.toolsOut) writeFileSync(P.toolsOut, JSON.stringify([...answered]));
for (const c of open) await c.close().catch(() => undefined);
process.exit(fails ? 1 : 0);
