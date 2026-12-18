import { PROFILE_FILE_MAX } from "../employee/scope";
import { EMPLOYEE_DESCRIPTION_MAX, EMPLOYEE_NAME_MAX } from "../employee/identity";
import { TASK_PROMPT_MAX, TASK_STATES, TASK_TITLE_MAX } from "../employee/tasks";
import { API_BUCKETS, API_CHAT_JSON_MAX_BYTES, API_LIST_MAX } from "./constants";
import { API_IMPORT_MAX_BYTES, API_OPEN_TASKS_PER_KEY, EXPORT_LINK_TTL_S, TASK_WAIT_DEFAULT_S, TASK_WAIT_MAX_S, TASK_WAITS_PER_KEY } from "./staffTools";

// Build 4.0 §2.6 — the OpenAPI description of employees and their tasks (AC-API-01). One entry per REST route of
// `main/api/server.ts`; a test compares the two lists, so a route cannot be added without being described here.

type Json = Record<string, unknown>;
type Errors = (...codes: number[]) => Json;

const MB = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;
const employeeRef = { name: "ref", in: "path", required: true, schema: { type: "string" }, description: "The employee's handle (e.g. `mai`), its id (`em_…`) or its exact name" };
const taskCode = { name: "code", in: "path", required: true, schema: { type: "string" }, description: "Task code, e.g. `V-0012`" };
const idParam = (what: string) => ({ name: "id", in: "path", required: true, schema: { type: "string" }, description: what });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const ok = (description: string, schema?: unknown) => (schema ? { description, ...json(schema) } : { description });
const obj = (properties: Json, required?: string[]) => ({ type: "object", ...(required ? { required } : {}), properties });
const refTo = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const dateTime = { type: ["string", "null"], format: "date-time" };
const nullable = (type: string) => ({ type: [type, "null"] });

/** What each scope may do, as every staff route states it. */
const SCOPE = {
  read: "Scope: read.",
  generate: "Scope: generate.",
  staff: "Scope: staff — a key “Quản lý nhân viên / Manage employees”, or a connected app the user granted it to.",
} as const;

export function staffSchemas(): Json {
  const taskFile = obj({
    asset_id: { type: "string" },
    name: { type: "string" },
    mime: { type: "string" },
    bytes: { type: "integer" },
    kind: { type: "string" },
    download_url: { ...nullable("string"), description: "Signed link, same as job outputs; null once the file is gone from the PC" },
    download_expires_at: dateTime,
  });
  return {
    Employee: {
      type: "object",
      description:
        "An employee: a named profile (identity, soul, memory, skills, settings) kept by the app and worked by one Muse account. Without the staff scope only the first block of fields is returned — never which account it is (has_account only).",
      properties: {
        id: { type: "string" },
        handle: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        avatar: { type: "integer" },
        status: { type: "string", description: "ready, working, needs_account, swapping, …" },
        label: { type: "string", description: "status in words, in the request's language" },
        has_account: { type: "boolean" },
        open_tasks: { type: "integer" },
        running_tasks: { type: "integer", description: "Tasks with Muse right now. One employee works on several at once — up to what its account runs at once (1–20, 10 by default)." },
        current_task: { oneOf: [{ type: "null" }, obj({ id: { type: "string" }, title: { type: "string" }, status: { type: "string" } })] },
        last_backup_at: dateTime,
        created_at: dateTime,
        updated_at: dateTime,
        version: { type: "integer" },
        account: { ...nullable("string"), description: "staff only — alias of the account" },
        account_trouble: { ...nullable("string"), description: "staff only" },
        suggested_account: { description: "staff only — a loose account that could take over", oneOf: [{ type: "null" }, obj({ alias: { type: "string" }, reason: { type: "string" } })] },
        swap_mode: { type: "string", enum: ["merge", "clean"], description: "staff only — merge keeps what the new account already holds; clean empties it first" },
        auto_swap: { type: "boolean", description: "staff only — take a loose account by itself when this one is lost" },
        files: { type: "integer", description: "staff only" },
        bytes: { type: "integer", description: "staff only" },
        backup_error: { description: "staff only", oneOf: [{ type: "null" }, obj({ message: { type: "string" }, at: dateTime })] },
        progress: { description: "staff only — a backup or change of account under way", oneOf: [{ type: "null" }, obj({ kind: { type: "string" }, step: nullable("integer"), done: { type: "integer" }, total: { type: "integer" } })] },
        skills: { type: "array", description: "staff only, GET one employee", items: obj({ dir: { type: "string" }, name: { type: "string" }, description: { type: "string" }, path: { type: "string" }, files: { type: "integer" } }) },
        skipped_files: { type: "array", description: "staff only, GET one employee — files the backup left out and why", items: obj({ path: { type: "string" }, bytes: { type: "integer" }, reason: { type: "string" }, label: { type: "string" } }) },
      },
    },
    CreateEmployee: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: EMPLOYEE_NAME_MAX },
        handle: { type: "string", description: "Short name used in commands and URLs; made from the name when left out" },
        description: { type: "string", maxLength: EMPLOYEE_DESCRIPTION_MAX },
        avatar: { type: "integer" },
        swap_mode: { type: "string", enum: ["merge", "clean"] },
        auto_swap: { type: "boolean" },
        account: { type: "string", description: "Alias or id of a loose, ready account (GET /v1/accounts → available). The employee starts with what that account holds; left out, the employee has no account yet." },
      },
    },
    UpdateEmployee: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: EMPLOYEE_NAME_MAX },
        handle: { type: "string" },
        description: { type: "string", maxLength: EMPLOYEE_DESCRIPTION_MAX },
        avatar: { type: "integer" },
        swap_mode: { type: "string", enum: ["merge", "clean"] },
        auto_swap: { type: "boolean" },
      },
    },
    CreateTask: {
      type: "object",
      required: ["employee", "prompt"],
      additionalProperties: false,
      properties: {
        autonomous: { type: "boolean", default: false, description: "Explicitly delegate safe option follow-ups within this task; at most six, same conversation only." },
        employee: { type: "string", description: "Handle, id or exact name" },
        prompt: { type: "string", minLength: 1, maxLength: TASK_PROMPT_MAX, description: "Sent to Muse as written, on the employee's own account" },
        title: { type: "string", maxLength: TASK_TITLE_MAX, description: "Shown in lists; made from the prompt when left out" },
        request_id: { type: "string", maxLength: 100, description: "Same as the Idempotency-Key header (send one of the two)" },
      },
    },
    TaskFile: taskFile,
    Task: {
      type: "object",
      description:
        "Work given to an employee. Lists return the summary; GET one task, wait and every call that changes a task also return prompt, result, turns and events. A key sees only the tasks it gave; the staff scope sees all.",
      properties: {
        id: { type: "string", description: "Task code, e.g. V-0012" },
        employee: obj({ id: { type: "string" }, handle: { type: "string" }, name: { type: "string" } }),
        title: { type: "string" },
        status: { type: "string", enum: [...TASK_STATES], description: "done, failed and cancelled are final; waiting_account means the employee has no working account — nothing was lost, it runs when there is one" },
        label: { type: "string" },
        note: nullable("string"),
        error: { oneOf: [{ type: "null" }, obj({ message: { type: "string" } })] },
        turn_count: { type: "integer" },
        autonomous: { type: "boolean" },
        auto_reply_count: { type: "integer", minimum: 0, maximum: 6 },
        given_by: nullable("string"),
        actions: { type: "array", items: { type: "string", enum: ["reply", "cancel", "rerun"] }, description: "What may be done with the task in this state" },
        created_at: dateTime,
        updated_at: dateTime,
        started_at: dateTime,
        ended_at: dateTime,
        version: { type: "integer" },
        account: { ...nullable("string"), description: "staff only" },
        prompt: { type: "string" },
        result: {
          description: "What the newest message got back; null while it waits or runs",
          oneOf: [{ type: "null" }, obj({ text: { type: "string" }, choices: { type: "array", items: obj({ options: { type: "array", items: { type: "string" } } }) }, truncated: { type: "boolean" }, files: { type: "array", items: refTo("TaskFile") } })],
        },
        turns: {
          type: "array",
          items: obj({
            no: { type: "integer" },
            origin: { type: "string", enum: ["user", "autonomous"] },
            message: { type: "string" },
            status: { type: "string" },
            new_conversation: { type: "boolean", description: "true when this turn went on in a new Muse conversation because the employee changed account" },
            error: nullable("string"),
            created_at: dateTime,
            started_at: dateTime,
            ended_at: dateTime,
            answer: { oneOf: [{ type: "null" }, obj({ text: { type: "string" }, choices: { type: "array", items: obj({ options: { type: "array", items: { type: "string" } } }) }, truncated: { type: "boolean" } })] },
            files: { type: "array", items: refTo("TaskFile") },
            account: { ...nullable("string"), description: "staff only" },
          }),
        },
        events: { type: "array", items: obj({ at: dateTime, kind: { type: "string" }, text: { type: "string" } }) },
      },
    },
    ProfileFile: obj({
      path: { type: "string" },
      bytes: { type: "integer" },
      sha256: { type: "string" },
      group: { type: "string", description: "identity, soul, memory, skill, config, other" },
      editable: { type: "boolean" },
    }),
    Snapshot: obj({ id: { type: "string" }, reason: { type: "string" }, account: nullable("string"), files: { type: "integer" }, bytes: { type: "integer" }, created_at: dateTime }),
    Swap: {
      type: "object",
      description: "One change of account of an employee (7 steps: back up both sides, plan, write, read back and compare, attach, record).",
      properties: {
        id: { type: "string" },
        from_account: nullable("string"),
        to_account: nullable("string"),
        mode: { type: "string", enum: ["merge", "clean"] },
        reason: { type: "string" },
        reason_label: { type: "string" },
        status: { type: "string" },
        label: { type: "string" },
        step: { type: "integer" },
        step_label: nullable("string"),
        files_written: { type: "integer" },
        files_deleted: { type: "integer" },
        files_matched: { type: "integer" },
        files_kept: { type: "integer" },
        error: { oneOf: [{ type: "null" }, obj({ message: { type: "string" }, path: nullable("string") })] },
        started_at: dateTime,
        ended_at: dateTime,
        undone_at: dateTime,
      },
    },
    SetAccount: {
      type: "object",
      required: ["account"],
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Alias or id of a loose, ready account" },
        mode: { type: "string", enum: ["merge", "clean"], description: "Default: the employee's own swap_mode. merge (“Nạp thêm”) keeps what the account holds and adds the employee's files; clean (“Làm sạch rồi nạp”) empties the account's profile files first." },
      },
    },
    StaffAccount: obj({
      id: { type: "string" },
      alias: { type: "string" },
      group: { type: "string", description: "ready, busy, waiting, needs_user, paused" },
      state: { type: "string" },
      media_when_staffed: { type: "boolean", description: "The box “Vẫn dùng để tạo ảnh/video” of this account" },
      max_concurrent: { type: "integer", description: "How many turns this account runs at once — also how many tasks its employee works on at once" },
      employee: { oneOf: [{ type: "null" }, obj({ id: { type: "string" }, handle: { type: "string" }, name: { type: "string" } })] },
      available: { type: "boolean", description: "Loose and ready: can be given to an employee" },
      media_rotation: { type: "boolean", description: "Takes automatic image/video work" },
    }),
  };
}

export function staffPaths(errors: Errors): Json {
  const employee = obj({ employee: refTo("Employee") });
  const task = obj({ task: refTo("Task") });
  const swap = obj({ swap: refTo("Swap"), employee: refTo("Employee") });
  return {
    "/v1/employees": {
      get: {
        summary: "List employees",
        description: `${SCOPE.read} No file contents; account names only with the staff scope.`,
        responses: { "200": ok("OK", obj({ employees: { type: "array", items: refTo("Employee") } })), ...errors(401, 403, 429) },
      },
      post: {
        summary: "Create an employee",
        description: `${SCOPE.staff} With \`account\` the employee takes over that loose account and its current profile files are backed up as the employee's own.`,
        requestBody: { required: true, ...json(refTo("CreateEmployee")) },
        responses: { "201": ok("Created (Location: /v1/employees/{id})", employee), ...errors(400, 401, 403, 404, 409, 413, 415, 429, 502) },
      },
    },
    "/v1/employees/import": {
      post: {
        summary: "Create an employee from an exported ZIP (raw bytes)",
        description: `${SCOPE.staff} Body: the ZIP made by GET /v1/employees/{ref}/export, ≤ ${MB(API_IMPORT_MAX_BYTES)}. The new employee has no account; give it one with POST /v1/employees/{ref}/account. ${API_BUCKETS.upload.perMinute}/min.`,
        parameters: [{ name: "name", in: "query", required: false, schema: { type: "string" }, description: "Name for the new employee; the one in the ZIP when left out" }],
        requestBody: { required: true, content: { "application/zip": {}, "application/octet-stream": {} } },
        responses: { "201": ok("Created (Location: /v1/employees/{id})", employee), ...errors(400, 401, 403, 409, 413, 429) },
      },
    },
    "/v1/employees/{ref}": {
      get: { summary: "Get one employee", description: SCOPE.read, parameters: [employeeRef], responses: { "200": ok("OK", employee), ...errors(401, 403, 404, 429) } },
      patch: {
        summary: "Rename or change an employee's settings",
        description: SCOPE.staff,
        parameters: [employeeRef],
        requestBody: { required: true, ...json(refTo("UpdateEmployee")) },
        responses: { "200": ok("OK", employee), ...errors(400, 401, 403, 404, 409, 413, 415, 429) },
      },
      delete: {
        summary: "Delete an employee",
        description: `${SCOPE.staff} Needs the employee's exact name as \`confirm_name\` (query, or JSON body {confirm_name}). Its tasks end, its backups are removed from the app; nothing is deleted on Muse and its account becomes a loose account.`,
        parameters: [employeeRef, { name: "confirm_name", in: "query", required: false, schema: { type: "string" } }],
        responses: { "200": ok("Deleted", obj({ deleted: { type: "boolean" }, id: { type: "string" } })), ...errors(400, 401, 403, 404, 409, 429) },
      },
    },
    "/v1/employees/{ref}/sync": {
      post: {
        summary: "Back up the employee's profile from its account now",
        description: `${SCOPE.staff} Reads the profile files on Muse and keeps a snapshot when anything changed. 409 employee_busy while a backup or a change of account runs.`,
        parameters: [employeeRef],
        responses: { "200": ok("OK", obj({ changed: { type: "boolean" }, changed_files: { type: "integer" }, files: { type: "integer" }, files_read: { type: "integer" }, snapshot_id: nullable("string"), employee: refTo("Employee") })), ...errors(401, 403, 404, 409, 429, 502) },
      },
    },
    "/v1/employees/{ref}/files": {
      get: { summary: "List the files of the employee's profile (latest backup)", description: SCOPE.staff, parameters: [employeeRef], responses: { "200": ok("OK", obj({ files: { type: "array", items: refTo("ProfileFile") } })), ...errors(401, 403, 404, 429) } },
    },
    "/v1/employees/{ref}/files/{path}": {
      get: {
        summary: "Read one profile file (raw bytes)",
        description: `${SCOPE.staff} \`path\` is the file's path inside the profile, e.g. IDENTITY.md or memory/2026-12-05.md. ETag is the file's SHA-256.`,
        parameters: [employeeRef, { name: "path", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "The file" }, ...errors(400, 401, 403, 404, 429) },
      },
      put: {
        summary: "Write one profile file (raw bytes)",
        description: `${SCOPE.staff} ≤ ${MB(PROFILE_FILE_MAX)}. Written to the employee's account on Muse, read back and compared, then kept as a new snapshot. Only paths inside the profile are accepted. ${API_BUCKETS.upload.perMinute}/min.`,
        parameters: [employeeRef, { name: "path", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/octet-stream": {}, "text/markdown": {}, "text/plain": {} } },
        responses: { "200": ok("Written", obj({ file: refTo("ProfileFile"), snapshot_id: nullable("string") })), ...errors(400, 401, 403, 404, 409, 413, 429, 502) },
      },
    },
    "/v1/employees/{ref}/snapshots": {
      get: { summary: "List the employee's backups (newest first)", description: SCOPE.staff, parameters: [employeeRef], responses: { "200": ok("OK", obj({ snapshots: { type: "array", items: refTo("Snapshot") } })), ...errors(401, 403, 404, 429) } },
    },
    "/v1/employees/{ref}/snapshots/{id}/restore": {
      post: {
        summary: "Put a backup back on the employee's account",
        description: `${SCOPE.staff} The current state is backed up first, so a restore can itself be undone by restoring that backup.`,
        parameters: [employeeRef, idParam("Snapshot id")],
        responses: { "200": ok("Restored", employee), ...errors(401, 403, 404, 409, 429, 502) },
      },
    },
    "/v1/employees/{ref}/account": {
      post: {
        summary: "Give the employee an account, or move it to another one",
        description: `${SCOPE.staff} The app copies the employee's profile to the new account, reads it back and compares before the account is attached. Tasks given meanwhile wait and run on the new account.`,
        parameters: [employeeRef],
        requestBody: { required: true, ...json(refTo("SetAccount")) },
        responses: { "200": ok("Done, or stopped at a step (swap.status, swap.error)", swap), ...errors(400, 401, 403, 404, 409, 413, 415, 429, 502) },
      },
      delete: { summary: "Take the account away from the employee (it becomes a loose account)", description: SCOPE.staff, parameters: [employeeRef], responses: { "200": ok("OK", employee), ...errors(401, 403, 404, 409, 429) } },
    },
    "/v1/employees/{ref}/swaps": {
      get: { summary: "History of the employee's changes of account (newest first)", description: SCOPE.staff, parameters: [employeeRef], responses: { "200": ok("OK", obj({ swaps: { type: "array", items: refTo("Swap") } })), ...errors(401, 403, 404, 429) } },
    },
    "/v1/employees/{ref}/swaps/{id}/retry": {
      post: { summary: "Run a stopped change of account again from the step it stopped at", description: SCOPE.staff, parameters: [employeeRef, idParam("Swap id")], responses: { "200": ok("OK", swap), ...errors(401, 403, 404, 409, 429, 502) } },
    },
    "/v1/employees/{ref}/swaps/{id}/undo": {
      post: { summary: "Undo the latest change of account (back to the account before it)", description: SCOPE.staff, parameters: [employeeRef, idParam("Swap id")], responses: { "200": ok("OK", swap), ...errors(401, 403, 404, 409, 429, 502) } },
    },
    "/v1/employees/{ref}/export": {
      get: {
        summary: "Download the employee as a ZIP (bearer key with the staff scope, or signed link parameters)",
        description: `${SCOPE.staff} The ZIP holds the profile files and a manifest — no account, no login, no task history. A link from POST …/export-link works without a key for ${EXPORT_LINK_TTL_S / 60} minutes and dies when the key that made it is revoked.`,
        parameters: [
          employeeRef,
          { name: "snapshot", in: "query", schema: { type: "string" }, description: "A snapshot id; the latest backup when left out" },
          { name: "exp", in: "query", schema: { type: "integer" } },
          { name: "kid", in: "query", schema: { type: "string" } },
          { name: "sig", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "application/zip" }, ...errors(401, 403, 404, 429) },
      },
    },
    "/v1/employees/{ref}/export-link": {
      post: {
        summary: "Make a signed download link for the employee's ZIP",
        description: `${SCOPE.staff} Valid ${EXPORT_LINK_TTL_S / 60} minutes. Same as the MCP tool employee_export.`,
        parameters: [employeeRef, { name: "snapshot", in: "query", schema: { type: "string" } }],
        responses: {
          "200": ok("OK", obj({ employee: obj({ id: { type: "string" }, handle: { type: "string" }, name: { type: "string" } }), files: { type: "integer" }, download_url: { type: "string" }, download_expires_at: { type: "string", format: "date-time" } })),
          ...errors(401, 403, 404, 429),
        },
      },
    },
    "/v1/accounts": {
      get: {
        summary: "List the Muse accounts: state, which employee each works for, whether it takes automatic image/video work",
        description: SCOPE.staff,
        responses: { "200": ok("OK", obj({ accounts: { type: "array", items: refTo("StaffAccount") } })), ...errors(401, 403, 429) },
      },
    },
    "/v1/tasks": {
      post: {
        summary: "Give an employee a task",
        description: `${SCOPE.generate} The prompt runs as a Muse turn on the employee's own account, in a conversation of its own. An employee works on several tasks at once (up to what its account runs at once); the rest wait and start in the order given. 201 for a new task, 200 with \`Idempotent-Replayed: true\` when the same Idempotency-Key (or request_id) and content were sent before; the same key with other content is 409 idempotency_conflict. JSON body ≤ ${API_CHAT_JSON_MAX_BYTES} bytes. At most ${API_OPEN_TASKS_PER_KEY} unfinished tasks per key. ${API_BUCKETS.create.perMinute}/min.`,
        parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 100 } }],
        requestBody: { required: true, ...json(refTo("CreateTask")) },
        responses: { "201": ok("Created (Location: /v1/tasks/{code})", task), "200": ok("The task this key made before", task), ...errors(400, 401, 403, 404, 409, 413, 415, 429) },
      },
      get: {
        summary: "List tasks (newest first) — this key's own; all with the staff scope",
        description: SCOPE.read,
        parameters: [
          { name: "employee", in: "query", schema: { type: "string" } },
          { name: "status", in: "query", schema: { type: "string", enum: [...TASK_STATES, "open"] }, description: "`open` = queued, running or waiting_account" },
          { name: "before", in: "query", schema: { type: "string" }, description: "Task code from next_before of the page before" },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: API_LIST_MAX, default: 20 } },
        ],
        responses: { "200": ok("OK", obj({ tasks: { type: "array", items: refTo("Task") }, next_before: nullable("string") })), ...errors(400, 401, 403, 429) },
      },
    },
    "/v1/tasks/{code}": {
      get: { summary: "Get a task with its turns, result and history", description: `${SCOPE.read} A task another key gave is 404.`, parameters: [taskCode], responses: { "200": ok("OK", task), ...errors(401, 403, 404, 429) } },
    },
    "/v1/tasks/{code}/wait": {
      get: {
        summary: "Wait until the task ends (long poll)",
        description: `${SCOPE.read} Answers at once when the task has ended, as soon as it ends, or with the current state and timed_out=true after \`timeout\` seconds — then call again. At most ${TASK_WAITS_PER_KEY} waits at once per key (429 with Retry-After beyond that).`,
        parameters: [taskCode, { name: "timeout", in: "query", schema: { type: "integer", minimum: 0, maximum: TASK_WAIT_MAX_S, default: TASK_WAIT_DEFAULT_S } }],
        responses: { "200": ok("OK", obj({ task: refTo("Task"), timed_out: { type: "boolean" } })), ...errors(400, 401, 403, 404, 429) },
      },
    },
    "/v1/tasks/{code}/messages": {
      post: {
        summary: "Send a follow-up message in the task's conversation",
        description: `${SCOPE.generate} Allowed once the newest message has an answer (actions contains reply). The employee keeps the conversation; after a change of account it goes on in a new conversation with the last answer carried over.`,
        parameters: [taskCode],
        requestBody: { required: true, ...json({ type: "object", required: ["message"], additionalProperties: false, properties: { message: { type: "string", minLength: 1, maxLength: TASK_PROMPT_MAX } } }) },
        responses: { "200": ok("OK", task), ...errors(400, 401, 403, 404, 409, 413, 415, 429) },
      },
    },
    "/v1/tasks/{code}/cancel": {
      post: { summary: "Cancel an unfinished task", description: `${SCOPE.generate} A waiting task is never sent; a running one is stopped on Muse. 409 when it has already ended.`, parameters: [taskCode], responses: { "200": ok("Cancelled", task), ...errors(401, 403, 404, 409, 429) } },
    },
    "/v1/tasks/{code}/rerun": {
      post: { summary: "Send a failed or cancelled task's newest message again", description: `${SCOPE.generate} Nothing is sent a second time by itself: this is the only way a failed turn runs again.`, parameters: [taskCode], responses: { "200": ok("OK", task), ...errors(401, 403, 404, 409, 429) } },
    },
  };
}
