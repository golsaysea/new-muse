import { ApiError } from "../../shared/api/problem";
import { parseOrThrow } from "../../shared/api/schemas";
import { MCP_FILE_TEXT_MAX_BYTES, mcpStaffSchemas, TASK_WAIT_DEFAULT_S, type StaffToolName } from "../../shared/api/staffTools";
import type { KeyCtx } from "./service";
import type { ApiTask, StaffApi } from "./staff";

// Build 4.0 §2.6 — the MCP tools for employees and their tasks. Each one parses its arguments and calls `StaffApi`,
// the same class the REST routes call (AC-API-01); nothing here decides a permission or touches a service itself.

export interface StaffToolOut {
  text: string;
  data: Record<string, unknown>;
  /** Files to offer as `resource_link` (a task's outputs, an employee's ZIP). */
  links: { uri: string; name: string; mimeType: string; size?: number; description?: string }[];
}

interface Caller {
  ctx: KeyCtx;
  base: string;
  signal: AbortSignal;
}

const asData = (v: unknown) => v as Record<string, unknown>;
const ANSWER_TEXT_MAX = 20_000;

function taskLine(t: ApiTask): string {
  const why = t.error ? ` — ${t.error.message}` : t.note ? ` — ${t.note}` : "";
  const r = t.result;
  const answer = r ? `\nMuse answered${r.truncated ? " (cut — the full text is in the task's files)" : ""}:\n${r.text.slice(0, ANSWER_TEXT_MAX)}${r.text.length > ANSWER_TEXT_MAX ? "\n[…see structured result.text]" : ""}` : "";
  const files = (r?.files ?? [])
    .filter((f) => f.download_url)
    .map((f) => `\n  file ${f.name} (${f.bytes} bytes): ${f.download_url}`)
    .join("");
  return `task ${t.id} for @${t.employee.handle}: ${t.status} (${t.label}) — ${t.title}${why}${answer}${files}`;
}

function taskLinks(t: ApiTask): StaffToolOut["links"] {
  return (t.result?.files ?? []).filter((f) => f.download_url).map((f) => ({ uri: f.download_url as string, name: f.name, mimeType: f.mime, size: f.bytes, description: `file of task ${t.id}` }));
}

const taskOut = (head: string, t: ApiTask, extra: Record<string, unknown> = {}): StaffToolOut => ({ text: `${head}${head ? "\n" : ""}${taskLine(t)}`, data: { task: t, ...extra }, links: taskLinks(t) });

interface EmployeeLine {
  handle: string;
  name: string;
  status: string;
  label: string;
  has_account: boolean;
  open_tasks: number;
  running_tasks: number;
  account?: string | null;
}
const employeeLine = (e: EmployeeLine) =>
  `@${e.handle} — ${e.name}: ${e.status} (${e.label})${e.account ? `, account ${e.account}` : e.has_account ? "" : ", no account"}, ${e.open_tasks} open task(s), ${e.running_tasks} running`;

/** Text when the bytes are a text file (valid UTF-8, no NUL), else null. */
function asText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function fromBase64(s: string): Buffer {
  const clean = s.replace(/^data:[^;,]+;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new ApiError(400, "invalid_request", "base64 không phải base64 hợp lệ");
  return Buffer.from(clean, "base64");
}

export async function runStaffTool(staff: StaffApi, name: StaffToolName, args: unknown, who: Caller): Promise<StaffToolOut> {
  const { ctx, base, signal } = who;
  switch (name) {
    // ------------------------------------------------------------ employees (read)
    case "employee_list": {
      parseOrThrow(mcpStaffSchemas.employee_list, args);
      const out = staff.listEmployees(ctx);
      return { text: out.employees.length ? out.employees.map(employeeLine).join("\n") : "No employees yet.", data: asData(out), links: [] };
    }
    case "employee_get": {
      const a = parseOrThrow(mcpStaffSchemas.employee_get, args);
      const out = staff.getEmployee(ctx, a.employee);
      return { text: employeeLine(out.employee), data: asData(out), links: [] };
    }

    // ------------------------------------------------------------ tasks
    case "task_create": {
      const a = parseOrThrow(mcpStaffSchemas.task_create, args);
      const body: Record<string, unknown> = { employee: a.employee, prompt: a.prompt };
      if (a.title !== undefined) body.title = a.title;
      if (a.autonomous !== undefined) body.autonomous = a.autonomous;
      const r = staff.createTask(ctx, body, a.request_id ?? null, base);
      const task = a.wait_seconds ? (await staff.waitTask(ctx, r.task.id, a.wait_seconds, base, signal)).task : r.task;
      return taskOut(r.replayed ? "Same request_id as before — returning the existing task (nothing new was given)." : "Task given.", task, { replayed: r.replayed });
    }
    case "task_reply": {
      const a = parseOrThrow(mcpStaffSchemas.task_reply, args);
      const r = staff.replyTask(ctx, a.task, { message: a.message }, base);
      const task = a.wait_seconds ? (await staff.waitTask(ctx, r.task.id, a.wait_seconds, base, signal)).task : r.task;
      return taskOut("Follow-up sent.", task);
    }
    case "task_cancel": {
      const a = parseOrThrow(mcpStaffSchemas.task_cancel, args);
      return taskOut("", staff.cancelTask(ctx, a.task, base).task);
    }
    case "task_rerun": {
      const a = parseOrThrow(mcpStaffSchemas.task_rerun, args);
      return taskOut("Sent again.", staff.rerunTask(ctx, a.task, base).task);
    }
    case "task_get": {
      const a = parseOrThrow(mcpStaffSchemas.task_get, args);
      return taskOut("", staff.getTask(ctx, a.task, base).task);
    }
    case "task_wait": {
      const a = parseOrThrow(mcpStaffSchemas.task_wait, args);
      const r = await staff.waitTask(ctx, a.task, a.timeout_seconds ?? TASK_WAIT_DEFAULT_S, base, signal);
      return taskOut(r.timed_out ? "Still not finished — call task_wait again." : "", r.task, { timed_out: r.timed_out });
    }
    case "task_list": {
      const a = parseOrThrow(mcpStaffSchemas.task_list, args);
      const page = staff.listTasks(ctx, { employee: a.employee ?? null, status: a.status ?? null, before: a.before ?? null, limit: a.limit ?? null });
      const text = page.tasks.length ? page.tasks.map(taskLine).join("\n") + (page.next_before ? `\nMore: before=${page.next_before}` : "") : "No tasks.";
      return { text, data: asData(page), links: [] };
    }

    // ------------------------------------------------------------ employees (staff)
    case "employee_create": {
      const a = parseOrThrow(mcpStaffSchemas.employee_create, args);
      const out = await staff.createEmployee(ctx, a);
      return { text: `Created.\n${employeeLine(out.employee)}`, data: asData(out), links: [] };
    }
    case "employee_update": {
      const { employee, ...rest } = parseOrThrow(mcpStaffSchemas.employee_update, args);
      const out = staff.updateEmployee(ctx, employee, rest);
      return { text: `Saved.\n${employeeLine(out.employee)}`, data: asData(out), links: [] };
    }
    case "employee_delete": {
      const a = parseOrThrow(mcpStaffSchemas.employee_delete, args);
      const out = staff.deleteEmployee(ctx, a.employee, a.confirm_name);
      return { text: `Deleted employee ${out.id}.`, data: asData(out), links: [] };
    }
    case "employee_sync": {
      const a = parseOrThrow(mcpStaffSchemas.employee_sync, args);
      const out = await staff.syncEmployee(ctx, a.employee);
      return { text: out.changed ? `Backed up: ${out.changed_files} file(s) changed, ${out.files} in the profile.` : `Nothing changed since the last backup (${out.files} file(s)).`, data: asData(out), links: [] };
    }
    case "employee_files": {
      const a = parseOrThrow(mcpStaffSchemas.employee_files, args);
      const out = staff.listFiles(ctx, a.employee);
      return { text: out.files.length ? out.files.map((f) => `${f.path} (${f.bytes} bytes, ${f.group})`).join("\n") : "The profile holds no files yet.", data: asData(out), links: [] };
    }
    case "employee_file_read": {
      const a = parseOrThrow(mcpStaffSchemas.employee_file_read, args);
      const f = staff.readFile(ctx, a.employee, a.path);
      if (f.size > MCP_FILE_TEXT_MAX_BYTES) throw new ApiError(413, "limit_exceeded", `Tệp lớn hơn ${MCP_FILE_TEXT_MAX_BYTES / 1024} KB — đọc qua GET /v1/employees/{ref}/files/{path}`);
      const text = asText(f.bytes);
      const meta = { path: f.path, bytes: f.size, sha256: f.sha256 };
      if (text !== null) return { text: `${f.path} (${f.size} bytes):\n${text}`, data: { file: { ...meta, encoding: "utf8", text } }, links: [] };
      return { text: `${f.path} (${f.size} bytes) is not text — its bytes are in file.base64.`, data: { file: { ...meta, encoding: "base64", base64: Buffer.from(f.bytes).toString("base64") } }, links: [] };
    }
    case "employee_file_write": {
      const a = parseOrThrow(mcpStaffSchemas.employee_file_write, args);
      if ((a.text === undefined) === (a.base64 === undefined)) throw new ApiError(400, "invalid_request", "Gửi đúng một trong `text` hoặc `base64`");
      const bytes = a.text !== undefined ? Buffer.from(a.text, "utf8") : fromBase64(a.base64 as string);
      const out = await staff.writeFile(ctx, a.employee, a.path, bytes);
      return { text: `Written: ${out.file.path} (${out.file.bytes} bytes).`, data: asData(out), links: [] };
    }
    case "employee_snapshots": {
      const a = parseOrThrow(mcpStaffSchemas.employee_snapshots, args);
      const out = staff.listSnapshots(ctx, a.employee);
      return { text: out.snapshots.length ? out.snapshots.map((s) => `${s.id} — ${s.created_at}: ${s.reason} (${s.files} file(s))`).join("\n") : "No snapshots yet.", data: asData(out), links: [] };
    }
    case "employee_restore": {
      const a = parseOrThrow(mcpStaffSchemas.employee_restore, args);
      const out = await staff.restore(ctx, a.employee, a.snapshot_id);
      return { text: `Restored.\n${employeeLine(out.employee)}`, data: asData(out), links: [] };
    }

    // ------------------------------------------------------------ accounts (staff)
    case "employee_set_account": {
      const a = parseOrThrow(mcpStaffSchemas.employee_set_account, args);
      if (a.account === null) {
        const out = await staff.detachAccount(ctx, a.employee);
        return { text: `Detached.\n${employeeLine(out.employee)}`, data: asData(out), links: [] };
      }
      const body: Record<string, unknown> = { account: a.account };
      if (a.mode !== undefined) body.mode = a.mode;
      return swapOut(await staff.setAccount(ctx, a.employee, body));
    }
    case "employee_swaps": {
      const a = parseOrThrow(mcpStaffSchemas.employee_swaps, args);
      const out = staff.listSwaps(ctx, a.employee);
      return { text: out.swaps.length ? out.swaps.map(swapLine).join("\n") : "No change of account yet.", data: asData(out), links: [] };
    }
    case "employee_swap_retry": {
      const a = parseOrThrow(mcpStaffSchemas.employee_swap_retry, args);
      return swapOut(await staff.retrySwap(ctx, a.employee, a.swap_id));
    }
    case "employee_swap_undo": {
      const a = parseOrThrow(mcpStaffSchemas.employee_swap_undo, args);
      return swapOut(await staff.undoSwap(ctx, a.employee, a.swap_id));
    }
    case "account_list": {
      parseOrThrow(mcpStaffSchemas.account_list, args);
      const out = staff.listAccounts(ctx);
      const line = (x: (typeof out.accounts)[number]) => `${x.alias}: ${x.group}${x.employee ? `, works for @${x.employee.handle}` : ", loose"}${x.available ? ", can take an employee" : ""}${x.media_rotation ? ", in the image/video rotation" : ""}`;
      return { text: out.accounts.length ? out.accounts.map(line).join("\n") : "No accounts.", data: asData(out), links: [] };
    }

    // ------------------------------------------------------------ ZIP (staff)
    case "employee_export": {
      const a = parseOrThrow(mcpStaffSchemas.employee_export, args);
      const out = staff.exportLink(ctx, a.employee, a.snapshot_id ?? null, base);
      return {
        text: `ZIP of @${out.employee.handle} (${out.files} file(s)), link valid until ${out.download_expires_at}:\n${out.download_url}`,
        data: asData(out),
        links: [{ uri: out.download_url, name: `${out.employee.handle}.zip`, mimeType: "application/zip", description: `profile of ${out.employee.name}` }],
      };
    }
  }
}

interface SwapLine {
  id: string;
  from_account: string | null;
  to_account: string | null;
  status: string;
  label: string;
  mode: string;
  error: { message: string; path: string | null } | null;
}
const swapLine = (s: SwapLine) => `${s.id}: ${s.from_account ?? "(none)"} → ${s.to_account ?? "(none)"}, ${s.mode}: ${s.status} (${s.label})${s.error ? ` — ${s.error.message}${s.error.path ? ` [${s.error.path}]` : ""}` : ""}`;

function swapOut(out: { swap: SwapLine; employee: EmployeeLine }): StaffToolOut {
  return { text: `${swapLine(out.swap)}\n${employeeLine(out.employee)}`, data: asData(out), links: [] };
}
