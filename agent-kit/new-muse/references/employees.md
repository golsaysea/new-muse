# Muse employees and tasks

New-muse 1.0 (upstream 2.1.0-beta.1) and later. A Muse employee is a persistent identity — its own memory, skills and files — that works on one of the user's Muse accounts at a time. You give work to the employee by its `handle`; New-muse decides which account runs it. If `employee_list` is not among your tools, this app has no employees: use `muse_chat` instead.

New-muse is a non-commercial, open-source research project and is not affiliated with Meta. Every turn of a task uses the usage limit of the employee's Muse account.

## The loop

1. `employee_list` → choose by `description`, keep the `handle`.
2. `task_create` with `employee`, `prompt` and a unique `request_id` → keep the task code (`task.id`, such as `V-0012`).
3. `task_wait` with the code until `status` is `done`, `failed` or `cancelled`. `timed_out: true` means "not finished yet": call `task_wait` again with the same code.
4. Read `task.result.text` (Muse's answer, verbatim) and `task.result.files` (each with a `download_url`).
5. `task_reply` to continue a task that is done.

## Option follow-ups (2.1.1-beta.2+)

`task.result.choices` and each turn's `answer.choices` contain verified `{options: string[]}` labels. Reply with a label or your own scoped answer through `task_reply`; never execute widget code or invent an action endpoint. With explicit user delegation, pass `autonomous: true` when creating the task. Muse chooses within the original request through new same-conversation turns (six total at most). `autonomous`, `auto_reply_count` and turn `origin` show what happened. Cancellation stops further automatic turns; a lost or changed conversation never silently starts another automatic one. Plain-text questions still need the agent or user to reply. This is a new follow-up, never a resend of an uncertain generation.

## Rules

- One assignment, one `request_id`. If a `task_create` call is cut off, send exactly the same call with the same `request_id`: you get the same task back and nothing is sent to Muse twice. Never assign the work again under a new id "to be sure".
- Do not create a second task because the first is slow, is `waiting_account` or `failed`. Wait, or tell the user.
- Do not call `task_rerun` on your own. A task that failed after its message reached Muse may already be answered there; ask the user first.
- Do not loop tasks. Switching an employee to another account gives no extra usage beyond what Muse sets for each account. Work only on accounts that are the user's own and follow Muse's terms.
- After an employee changes account, the earlier Muse conversation does not move with it. A `task_reply` then opens a new conversation and sends a short summary of the request and the last answer along; the employee's profile files (identity, memory, skills) are what moves.
- New-muse does not check what Muse wrote. Verify what matters.
- Never put the API key in a URL, a file you share, or your reply.

## Permissions

A key or connected app holds one permission; each includes the one before it.

| Permission | Name in the app | Allows |
|---|---|---|
| `read` | View status only | List employees and see their status. |
| `generate` | Create and cancel | Also give tasks, then read, wait for, follow up, cancel or run again the tasks this key gave. |
| `staff` | Manage employees | Also create, edit and delete employees, read and write their profile files, back up, restore and export them, attach or switch accounts. Sees every task. |

Without `staff` you never see account names or file contents, and the management tools are not in `tools/list`. A call above your permission answers `403 insufficient_scope`. A task another key gave answers `404 not_found`, exactly like a code that does not exist.

## Tools and routes

Base `http://127.0.0.1:47821/v1`, header `Authorization: Bearer msk_YOUR_KEY`. A tool and its route run the same code. The live description is `GET /v1/openapi.json` (no key needed).

| MCP tool | REST route | Permission | What it does |
|---|---|---|---|
| `employee_list` | `GET /v1/employees` | read | Employees: `handle`, `name`, `description`, `status`, `open_tasks`, `running_tasks`. |
| `employee_get` | `GET /v1/employees/{ref}` | read | One employee by handle, id (`em_…`) or exact name. |
| `task_create` | `POST /v1/tasks` | generate | Give a task: `employee`, `prompt` (1–32,000 characters), `title` (≤ 120), `request_id` (≤ 100), `wait_seconds` (0–120), `autonomous` (boolean, default false; 2.1.1-beta.2+). REST takes the id in the `Idempotency-Key` header or as `request_id` in the body. |
| `task_wait` | `GET /v1/tasks/{code}/wait` | read | Wait until the task ends: `timeout_seconds` 1–120, default 50 (REST: `?timeout=`, 0–120). |
| `task_get` | `GET /v1/tasks/{code}` | read | The task with every turn, answer, file link and its log. |
| `task_list` | `GET /v1/tasks` | read | Tasks, newest first: `employee`, `status`, `before`, `limit` (≤ 100). |
| `task_reply` | `POST /v1/tasks/{code}/messages` | generate | Send a follow-up `message` to a task that is done. |
| `task_cancel` | `POST /v1/tasks/{code}/cancel` | generate | Cancel a task that waits or runs. |
| `task_rerun` | `POST /v1/tasks/{code}/rerun` | generate | Send the last message of a failed or cancelled task once more. Ask the user first. |
| `employee_create` | `POST /v1/employees` | staff | Create: `name`, optional `handle`, `description`, `account` (a loose, ready account), `swap_mode`, `auto_swap`. |
| — | `POST /v1/employees/import` | staff | Import an exported ZIP (≤ 80 MB). REST only. |
| `employee_update` | `PATCH /v1/employees/{ref}` | staff | Change name, handle, description, avatar, `swap_mode`, `auto_swap`. |
| `employee_delete` | `DELETE /v1/employees/{ref}` | staff | Delete the employee and its stored profile on this PC. Needs `confirm_name`. Nothing is deleted on Muse. |
| `employee_sync` | `POST /v1/employees/{ref}/sync` | staff | Back up the profile files from the Muse account now. |
| `employee_files` | `GET /v1/employees/{ref}/files` | staff | The stored profile files: path, size, SHA-256, group. |
| `employee_file_read` | `GET /v1/employees/{ref}/files/{path}` | staff | Read one file (IDENTITY.md, SOUL.md, MEMORY.md, a skill…). |
| `employee_file_write` | `PUT /v1/employees/{ref}/files/{path}` | staff | Write one file (≤ 4 MiB); the previous state is kept as a snapshot. |
| `employee_snapshots` | `GET /v1/employees/{ref}/snapshots` | staff | Stored snapshots, newest first. |
| `employee_restore` | `POST /v1/employees/{ref}/snapshots/{id}/restore` | staff | Put the profile back as it was in a snapshot. |
| `account_list` | `GET /v1/accounts` | staff | The user's Muse accounts and which employee each works for. |
| `employee_set_account` | `POST /v1/employees/{ref}/account` | staff | Attach or switch the account (`account`, `mode`: `merge` or `clean`). |
| `employee_set_account` | `DELETE /v1/employees/{ref}/account` | staff | Detach the account (the tool takes `account: null`). |
| `employee_swaps` | `GET /v1/employees/{ref}/swaps` | staff | History of changes of account. |
| `employee_swap_retry` | `POST /v1/employees/{ref}/swaps/{id}/retry` | staff | Run a failed change of account again. |
| `employee_swap_undo` | `POST /v1/employees/{ref}/swaps/{id}/undo` | staff | Put the destination account back as it was before a failed change. |
| `employee_export` | `POST /v1/employees/{ref}/export-link` | staff | A signed download link (10 minutes) to a ZIP of the profile. |
| — | `GET /v1/employees/{ref}/export` | staff | Download the ZIP. REST only. |

## Statuses

Employee `status`: `idle`, `working`, `syncing`, `swapping`, `needs_account`. You may give a task in any of them; while the employee changes account or has none, the task waits and starts by itself once an account is ready.

Task `status`: `queued` → `running` → `done` | `failed` | `cancelled`, or `waiting_account` while the employee's account cannot be used. `task.actions` lists what the task accepts right now (`reply`, `cancel`, `rerun`).

One employee works on several tasks at once — up to the parallel-jobs setting of its account, 10 by default and 20 at most — so you may give several and wait for each by its own code.

## Limits and errors

| What you see | What it means | What to do |
|---|---|---|
| `idempotency_conflict` (409) | This `request_id` was already used with another employee, prompt or title | Use a new id for a new assignment; keep the id only to repeat the same one. |
| `employee_busy` (409) | The employee is changing account | Wait the seconds in `Retry-After`, then send the same call again. |
| `queue_full` (429) | The key has 400 unfinished tasks | Let some end before giving more. |
| `too_many_waits` (429) | The key holds 40 waits at once | Wait for fewer tasks in parallel. |
| `insufficient_scope` (403) | The permission is too low for this call | Tell the user which permission the call needs. |
| `not_found` (404) | No such employee or task — or the task was given by another key | Check the handle or code; do not guess codes. |
| `waiting_account` (status) | The account is signed out, out of usage or not attached | Tell the user to sign it in again or switch the employee in New-muse. The task then runs by itself. Do not assign again. |
| `truncated: true` in `result` | The answer was cut | The full text is among the task's files. |

## Examples (MCP)

List the employees:

```json
{ "tool": "employee_list", "arguments": {} }
```

Give a task. The answer carries `task.id` (the first task of a fresh app is `V-0001`):

```json
{ "tool": "task_create", "arguments": { "employee": "scriptwriter", "prompt": "Write three opening lines for the launch video.", "request_id": "launch-script-001" } }
```

The call was cut off? Send it again unchanged. You get the same task and `replayed: true`:

```json
{ "tool": "task_create", "arguments": { "employee": "scriptwriter", "prompt": "Write three opening lines for the launch video.", "request_id": "launch-script-001" } }
```

Wait for the answer:

```json
{ "tool": "task_wait", "arguments": { "task": "V-0001", "timeout_seconds": 50 } }
```

Continue the same task and wait in one call:

```json
{ "tool": "task_reply", "arguments": { "task": "V-0001", "message": "Make the second line shorter.", "wait_seconds": 50 } }
```

Read the whole task:

```json
{ "tool": "task_get", "arguments": { "task": "V-0001" } }
```

## Examples (REST)

List the employees:

```http
GET /v1/employees HTTP/1.1
Host: 127.0.0.1:47821
Authorization: Bearer msk_YOUR_KEY
```

Give a task — `201` and the task; the same request again answers `200` with the header `Idempotent-Replayed: true` and the same task:

```http
POST /v1/tasks HTTP/1.1
Host: 127.0.0.1:47821
Authorization: Bearer msk_YOUR_KEY
Content-Type: application/json
Idempotency-Key: launch-script-001

{"employee": "scriptwriter", "prompt": "Write three opening lines for the launch video."}
```

Wait for the answer — `200` with `task` and `timed_out`:

```http
GET /v1/tasks/V-0001/wait?timeout=50 HTTP/1.1
Host: 127.0.0.1:47821
Authorization: Bearer msk_YOUR_KEY
```

Continue the same task:

```http
POST /v1/tasks/V-0001/messages HTTP/1.1
Host: 127.0.0.1:47821
Authorization: Bearer msk_YOUR_KEY
Content-Type: application/json

{"message": "Make the second line shorter."}
```

Read the whole task:

```http
GET /v1/tasks/V-0001 HTTP/1.1
Host: 127.0.0.1:47821
Authorization: Bearer msk_YOUR_KEY
```
