import { z } from "zod";
import { TASK_STATES } from "../employee/tasks";
import type { ApiScope } from "../types";
import { API_IDEMPOTENCY_MAX, API_LIST_MAX } from "./constants";

// Build 4.0 §2.6 — what REST and MCP accept for employees and their tasks, and the MCP tools as agents see them.
// Pure: the limits of a name, a prompt or a profile file are checked by the services that own them; these schemas
// only refuse the wrong shape and unknown fields, so a typo surfaces instead of being ignored.

/** The longest an agent may wait for a task in one call (AC-TSK-12). */
export const TASK_WAIT_MAX_S = 120;
/** What `task_wait` waits when the agent gives no time. */
export const TASK_WAIT_DEFAULT_S = 50;
/** A signed link to an employee's ZIP lives this long (spec §2.6). */
export const EXPORT_LINK_TTL_S = 600;
/** Unfinished tasks one key may have given. */
export const API_OPEN_TASKS_PER_KEY = 400;
/** The largest ZIP `POST /v1/employees/import` reads (a profile is at most 64 MiB of files). */
export const API_IMPORT_MAX_BYTES = 80 * 1024 * 1024;
/** Waits for a task one key may hold at once (twice the most tasks an employee runs at once), and all keys together. */
export const TASK_WAITS_PER_KEY = 40;
export const TASK_WAITS_TOTAL = 200;
/** The largest file text an MCP tool result carries; larger files are read over REST. */
export const MCP_FILE_TEXT_MAX_BYTES = 256 * 1024;

const ref = z.string().min(1).max(200);
const code = z.string().min(1).max(40);
const requestId = z.string().min(1).max(API_IDEMPOTENCY_MAX);
const applyMode = z.enum(["merge", "clean"]);

export const taskCreateSchema = z.object({ autonomous: z.boolean().optional(), employee: ref, prompt: z.string(), title: z.string().optional() }).strict();
export const taskReplySchema = z.object({ message: z.string() }).strict();
export const employeeCreateSchema = z
  .object({
    name: z.string(),
    handle: z.string().optional(),
    description: z.string().optional(),
    avatar: z.number().int().optional(),
    swap_mode: applyMode.optional(),
    auto_swap: z.boolean().optional(),
    /** Alias or id of a loose, ready account: the employee starts with what that account holds. */
    account: ref.optional(),
  })
  .strict();
export const employeeUpdateSchema = employeeCreateSchema.omit({ account: true, name: true }).extend({ name: z.string().optional() }).strict();
export const employeeDeleteSchema = z.object({ confirm_name: z.string() }).strict();
export const setAccountSchema = z.object({ account: ref, mode: applyMode.optional() }).strict();

const emp = { employee: ref };
export const mcpStaffSchemas = {
  employee_list: z.object({}).strict(),
  employee_get: z.object(emp).strict(),
  task_create: z.object({ autonomous: z.boolean().optional(), employee: ref, prompt: z.string(), title: z.string().optional(), request_id: requestId.optional(), wait_seconds: z.number().int().min(0).max(TASK_WAIT_MAX_S).optional() }).strict(),
  task_reply: z.object({ task: code, message: z.string(), wait_seconds: z.number().int().min(0).max(TASK_WAIT_MAX_S).optional() }).strict(),
  task_cancel: z.object({ task: code }).strict(),
  task_rerun: z.object({ task: code }).strict(),
  task_get: z.object({ task: code }).strict(),
  task_wait: z.object({ task: code, timeout_seconds: z.number().int().min(1).max(TASK_WAIT_MAX_S).optional() }).strict(),
  task_list: z.object({ employee: ref.optional(), status: z.enum(TASK_STATES as [string, ...string[]]).optional(), before: code.optional(), limit: z.number().int().min(1).max(API_LIST_MAX).optional() }).strict(),
  employee_create: employeeCreateSchema,
  employee_update: employeeUpdateSchema.extend(emp).strict(),
  employee_delete: z.object({ ...emp, confirm_name: z.string() }).strict(),
  employee_sync: z.object(emp).strict(),
  employee_files: z.object(emp).strict(),
  employee_file_read: z.object({ ...emp, path: z.string().min(1) }).strict(),
  employee_file_write: z.object({ ...emp, path: z.string().min(1), text: z.string().optional(), base64: z.string().optional() }).strict(),
  employee_snapshots: z.object(emp).strict(),
  employee_restore: z.object({ ...emp, snapshot_id: z.string().min(1).max(100) }).strict(),
  employee_set_account: z.object({ ...emp, account: ref.nullable(), mode: applyMode.optional() }).strict(),
  employee_swaps: z.object(emp).strict(),
  employee_swap_retry: z.object({ ...emp, swap_id: z.string().min(1).max(100) }).strict(),
  employee_swap_undo: z.object({ ...emp, swap_id: z.string().min(1).max(100) }).strict(),
  account_list: z.object({}).strict(),
  employee_export: z.object({ ...emp, snapshot_id: z.string().min(1).max(100).optional() }).strict(),
} as const;
export type StaffToolName = keyof typeof mcpStaffSchemas;

export interface StaffToolDef {
  name: StaffToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  /** The least permission that may call it (AC-API-02): the tool is not even listed below it. */
  scope: ApiScope;
  /** Charged to the `create` bucket (it starts work on Muse or changes an employee); the others are reads. */
  heavy: boolean;
}

const S = { type: "string" } as const;
const EMP = { type: "string", description: "The employee: its handle (e.g. bien-kich), id (em_…) or exact name." } as const;
const TASK = { type: "string", description: "Task code, e.g. V-0012." } as const;
const MODE = { type: "string", enum: ["merge", "clean"], description: "merge = add the employee's files and keep what the account already has (default of the employee); clean = also delete the account's other profile files." } as const;
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const out = { type: "object" } as const;
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WR = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const WR_IDEM = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const DANGER = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const waitProp = { type: "integer", minimum: 0, maximum: TASK_WAIT_MAX_S, description: "Wait up to this many seconds for the task to end before answering (0 = answer at once)." } as const;

export const STAFF_TOOLS: StaffToolDef[] = [
  {
    name: "employee_list",
    title: "List Muse employees",
    description:
      "List the user's Muse employees: each is a persistent identity with its own memory and skills that works on one Muse account at a time. Returns handle, name, description, status (idle, working, syncing, swapping, needs_account) and how many tasks are open or running. Give work to an employee by its handle with task_create — never to an account.",
    inputSchema: obj({}),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "employee_get",
    title: "Get one Muse employee",
    description: "One employee by handle, id or name: status, open and running tasks, last backup. With the staff permission also the account it works on, its skills and what its profile holds.",
    inputSchema: obj({ employee: EMP }, ["employee"]),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "task_create",
    title: "Give a task to an employee",
    description:
      "Give an employee a task in plain words (1–32,000 characters). It runs as one Muse conversation on the employee's own account, with the employee's identity, memory and skills. An employee works on many tasks at once (up to its account's limit, 10 by default, at most 20); the rest wait in the order given. Returns the task code (V-0001…). Pass a unique request_id: the same request_id with the same content returns the same task instead of creating a second one. Then call task_wait until status is done, failed or cancelled; the answer is in result.text and result.files.",
    inputSchema: obj({ autonomous: { type: "boolean", default: false, description: "Opt in to at most six safe option follow-ups within this task on the same conversation." }, employee: EMP, prompt: { type: "string", minLength: 1, maxLength: 32000 }, title: { type: "string", maxLength: 120 }, request_id: { type: "string", minLength: 1, maxLength: API_IDEMPOTENCY_MAX }, wait_seconds: waitProp }, ["employee", "prompt"]),
    outputSchema: out,
    annotations: WR_IDEM,
    scope: "generate",
    heavy: true,
  },
  {
    name: "task_reply",
    title: "Send a follow-up to a finished task",
    description:
      "Send a further message to a task that is done. It continues the same Muse conversation while the employee is still on the account that ran it; after a change of account the app opens a new conversation and sends a short summary of the request and the last answer along.",
    inputSchema: obj({ task: TASK, message: { type: "string", minLength: 1, maxLength: 32000 }, wait_seconds: waitProp }, ["task", "message"]),
    outputSchema: out,
    annotations: WR,
    scope: "generate",
    heavy: true,
  },
  {
    name: "task_cancel",
    title: "Cancel a task",
    description: "Cancel a task that waits or runs. A running turn is stopped on Muse too. A task that has ended cannot be cancelled.",
    inputSchema: obj({ task: TASK }, ["task"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "generate",
    heavy: false,
  },
  {
    name: "task_rerun",
    title: "Run a failed or cancelled task again",
    description:
      "Send the last message of a failed or cancelled task once more. The app never resends by itself: a task that failed with “sent but no result” may already have been answered on Muse, so run it again only when a second answer is acceptable.",
    inputSchema: obj({ task: TASK }, ["task"]),
    outputSchema: out,
    annotations: WR,
    scope: "generate",
    heavy: true,
  },
  {
    name: "task_get",
    title: "Get a task",
    description: "A task with every turn (what was asked, Muse's answer, returned files with download links) and its log. A key sees only the tasks it gave; the staff permission sees all.",
    inputSchema: obj({ task: TASK }, ["task"]),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "task_wait",
    title: "Wait for a task to end",
    description: `Wait until the task is done, failed or cancelled, at most timeout_seconds (1–${TASK_WAIT_MAX_S}, default ${TASK_WAIT_DEFAULT_S}). When the time is up it returns the task as it is — that is not an error; call again.`,
    inputSchema: obj({ task: TASK, timeout_seconds: { type: "integer", minimum: 1, maximum: TASK_WAIT_MAX_S } }, ["task"]),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "task_list",
    title: "List tasks",
    description: "Tasks, newest first, optionally of one employee or in one status (queued, running, waiting_account, done, failed, cancelled). Page with `before` = the last code of the previous page.",
    inputSchema: obj({ employee: EMP, status: { type: "string", enum: [...TASK_STATES] }, before: TASK, limit: { type: "integer", minimum: 1, maximum: API_LIST_MAX } }),
    outputSchema: out,
    annotations: RO,
    scope: "read",
    heavy: false,
  },
  {
    name: "employee_create",
    title: "Create an employee",
    description:
      "Create an employee. With `account` (alias or id of a ready account that belongs to no employee) the employee takes over what that account already holds — nothing is written to Muse. Without it the employee starts empty and needs an account before it can work.",
    inputSchema: obj({ name: { type: "string", maxLength: 60 }, handle: S, description: { type: "string", maxLength: 280 }, avatar: { type: "integer" }, swap_mode: MODE, auto_swap: { type: "boolean", description: "Move to a loose account by itself when its account must sign in again or runs out of quota (off by default)." }, account: S }, ["name"]),
    outputSchema: out,
    annotations: WR,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_update",
    title: "Change an employee's details",
    description: "Change name, handle, description, avatar, the default way a change of account loads the profile, or automatic replacement.",
    inputSchema: obj({ employee: EMP, name: S, handle: S, description: S, avatar: { type: "integer" }, swap_mode: MODE, auto_swap: { type: "boolean" } }, ["employee"]),
    outputSchema: out,
    annotations: WR_IDEM,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_delete",
    title: "Delete an employee",
    description: "Delete an employee and its stored profile on this PC (backups included). Its unfinished tasks are cancelled; finished tasks stay in the history. Nothing is deleted on Muse. `confirm_name` must be the employee's exact name.",
    inputSchema: obj({ employee: EMP, confirm_name: S }, ["employee", "confirm_name"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_sync",
    title: "Back up an employee now",
    description: "Read the employee's profile files from its Muse account and store what changed on this PC. Returns how many files changed.",
    inputSchema: obj({ employee: EMP }, ["employee"]),
    outputSchema: out,
    annotations: WR_IDEM,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_files",
    title: "List an employee's profile files",
    description: "The files of the employee's profile as stored on this PC: path, size, SHA-256, group (home, memory, skills, config). Config files are backed up only and cannot be edited or loaded.",
    inputSchema: obj({ employee: EMP }, ["employee"]),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_file_read",
    title: "Read a profile file",
    description: `Read one file of the profile (e.g. IDENTITY.md, SOUL.md, MEMORY.md, memory/…, workspace/custom-skills/<skill>/SKILL.md). Text up to ${MCP_FILE_TEXT_MAX_BYTES / 1024} KB comes back as text, anything else as base64.`,
    inputSchema: obj({ employee: EMP, path: S }, ["employee", "path"]),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_file_write",
    title: "Write a profile file",
    description:
      "Create or replace one file of the profile (give `text`, or `base64` for other bytes). With an account attached the file is written to Muse and read back before it counts; a snapshot of the profile before the change is kept. Refused while the employee is working, backing up or changing account.",
    inputSchema: obj({ employee: EMP, path: S, text: S, base64: S }, ["employee", "path"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_snapshots",
    title: "List an employee's snapshots",
    description: "The stored snapshots of the profile, newest first: when, why, how many files.",
    inputSchema: obj({ employee: EMP }, ["employee"]),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_restore",
    title: "Restore a snapshot",
    description: "Put the profile back as it was in a snapshot (on Muse too when an account is attached). The state before the restore is kept as a snapshot.",
    inputSchema: obj({ employee: EMP, snapshot_id: S }, ["employee", "snapshot_id"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_set_account",
    title: "Attach, change or detach an employee's account",
    description:
      "Move the employee to another account (alias or id from account_list; it must be ready and belong to no employee): the old account is backed up, the destination is backed up, the profile is written and read back, then the employee is attached. `account: null` detaches. Returns the record of the change: state done, or failed with the step and file — then employee_swap_retry or employee_swap_undo.",
    inputSchema: obj({ employee: EMP, account: { type: ["string", "null"] }, mode: MODE }, ["employee", "account"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_swaps",
    title: "List an employee's changes of account",
    description: "The history of changes of account, newest first: from, to, why, how it ended, files written and deleted.",
    inputSchema: obj({ employee: EMP }, ["employee"]),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_swap_retry",
    title: "Retry a failed change of account",
    description: "Run a failed change of account again against what the destination holds now.",
    inputSchema: obj({ employee: EMP, swap_id: S }, ["employee", "swap_id"]),
    outputSchema: out,
    annotations: WR,
    scope: "staff",
    heavy: true,
  },
  {
    name: "employee_swap_undo",
    title: "Undo a failed change of account",
    description: "After a change of account failed part-way: put the destination account back as it was before the change (from the backup taken first), read back and compared. The employee stays on its previous account.",
    inputSchema: obj({ employee: EMP, swap_id: S }, ["employee", "swap_id"]),
    outputSchema: out,
    annotations: DANGER,
    scope: "staff",
    heavy: true,
  },
  {
    name: "account_list",
    title: "List Muse accounts",
    description: "The user's Muse accounts: alias, state group, which employee each works for (null = loose) and whether automatic image/video work may use it.",
    inputSchema: obj({}),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
  {
    name: "employee_export",
    title: "Export an employee as a ZIP",
    description: `Returns a signed download link (valid ${EXPORT_LINK_TTL_S / 60} minutes) to a ZIP of the employee's profile, or of one snapshot. The ZIP can be imported on another PC.`,
    inputSchema: obj({ employee: EMP, snapshot_id: S }, ["employee"]),
    outputSchema: out,
    annotations: RO,
    scope: "staff",
    heavy: false,
  },
];

export const STAFF_TOOL_NAMES: ReadonlySet<string> = new Set(STAFF_TOOLS.map((t) => t.name));
