import type { DocArticle, L } from "../types";
import { FACTS, type StaffOperation } from "../facts";
import { RESEARCH, SINCE } from "./employees";

// Build 4.0 (AC-DOC-01) — employees and tasks for agents: the REST routes with their MCP tools. The table is built
// from FACTS.staff.operations, which `desktop/test/staff-docs.test.ts` checks against the app's own route list, tool
// list and permissions, so a route or tool can never be documented that the app does not have.

const S = FACTS.staff;
const HOST = `127.0.0.1:${FACTS.apiDefaultPort}`;

/** A cell that reads the same in both languages (a route, a tool name). */
const same = (v: string): L => ({ en: v, vi: v, zh: v });

/** The three permissions as Settings › API & agent names them. */
export const SCOPE_LABEL: Record<StaffOperation["scope"], L> = {
  read: { en: "View status only", vi: "Chỉ xem tình trạng", zh: "仅查看状态" },
  generate: { en: "Create and cancel", vi: "Tạo và huỷ", zh: "创建与取消" },
  staff: { en: "Manage employees", vi: "Quản lý nhân viên", zh: "管理员工" },
};

const REST_ONLY: L = { en: "REST only", vi: "Chỉ REST", zh: "仅 REST" };

export const DOCS_AGENTS_STAFF: DocArticle[] = [
  {
    slug: "employee-api",
    chapter: "agents",
    order: 7,
    advanced: true,
    title: { en: "Employees and tasks: REST and MCP reference", vi: "Nhân viên và việc: tra cứu REST và MCP", zh: "员工与任务：REST 与 MCP 参考" },
    summary: {
      en: "Let an AI agent call a Muse employee by its handle, assign a task once, wait by its task code and read the answer, over REST or MCP.",
      vi: "Cho AI agent gọi nhân viên Muse bằng tên gọi, giao việc một lần, chờ bằng mã việc và đọc câu trả lời, qua REST hoặc MCP.", zh: "让 AI Agent 通过句柄调用 Muse 员工、只派一次任务、通过任务代码等待并读取回答，可通过 REST 或 MCP 进行。",
    },
    before: [
      RESEARCH,
      SINCE,
      {
        en: `Connect your agent first: see [Connect your AI agent](/docs/connect-overview). Unless you changed the port, REST is at \`${FACTS.localRestUrl}\` and MCP at \`${FACTS.localMcpUrl}\`.`,
        vi: `Hãy kết nối agent trước: xem [Kết nối AI agent của bạn](/docs/connect-overview). Nếu bạn chưa đổi cổng, REST ở \`${FACTS.localRestUrl}\` và MCP ở \`${FACTS.localMcpUrl}\`.`, zh: `先连接你的 Agent：参见[连接你的 AI Agent](/docs/connect-overview)。除非你更改过端口，REST 位于 \`${FACTS.localRestUrl}\`，MCP 位于 \`${FACTS.localMcpUrl}\`。`,
      },
      {
        en: "At least one employee must exist. See [Muse employees](/docs/employees).",
        vi: "Cần có ít nhất một nhân viên. Xem [Nhân viên Muse](/docs/employees).", zh: "至少必须存在一名员工。参见 [Muse 员工](/docs/employees)。",
      },
    ],
    steps: [
      {
        title: { en: "Give the key the right permission", vi: "Cấp đúng quyền cho khoá", zh: "为密钥赋予正确权限" },
        body: {
          en: "Open **Settings › API & agent** and create a key for the agent, or connect the app with OAuth. Each key or connected app holds one of three permissions, and each includes the one before it:\n- **View status only** — list employees and see their status.\n- **Create and cancel** — also assign tasks, then follow, follow up, cancel or run again the tasks this key assigned.\n- **Manage employees** — also create, edit and delete employees, read and write their profile files, back up, restore and export them, and attach or switch their accounts. It sees every task, whoever assigned it.\n\nWithout **Manage employees** an agent never learns account names or file contents, and the management tools are not listed to it at all. Give that permission only to an agent you would trust with an employee’s memory.",
          vi: "Mở **Cài đặt › API & agent** và tạo một khoá cho agent, hoặc kết nối app bằng OAuth. Mỗi khoá hay app đã kết nối giữ một trong ba quyền, quyền sau gồm cả quyền trước:\n- **Chỉ xem tình trạng** — xem danh sách nhân viên và trạng thái của họ.\n- **Tạo và huỷ** — thêm quyền giao việc, rồi theo dõi, nhắn tiếp, huỷ hoặc chạy lại các việc do chính khoá này giao.\n- **Quản lý nhân viên** — thêm quyền tạo, sửa, xoá nhân viên, đọc và ghi tệp hồ sơ, sao lưu, khôi phục, xuất hồ sơ, gắn hoặc đổi tài khoản. Quyền này thấy mọi việc, bất kể ai giao.\n\nKhông có **Quản lý nhân viên** thì agent không bao giờ biết tên tài khoản hay nội dung tệp, và các công cụ quản lý hoàn toàn không hiện ra với nó. Chỉ cấp quyền này cho agent mà bạn dám giao cả bộ nhớ của nhân viên.", zh: "打开**设置 › API 与 Agent**并为 Agent 创建一个密钥，或用 OAuth 连接应用。每个密钥或已连接应用持有三种权限之一，且每种都包含前一种：\n- **仅查看状态** — 列出员工并查看其状态。\n- **创建与取消** — 还可派任务，然后跟踪、跟进、取消或再次运行此密钥派的任务。\n- **管理员工** — 还可创建、编辑和删除员工，读写其个人资料文件，备份、恢复和导出他们，并绑定或切换其账号。它能看到所有任务，无论由谁派发。\n\n没有**管理员工**权限，Agent 永远不会得知账号名称或文件内容，管理工具也根本不会向它列出。仅将此权限授予你愿意信任其掌握员工记忆的 Agent。",
        },
        shot: "settings-api-staff",
      },
      {
        title: { en: "Find the employee by its handle", vi: "Tìm nhân viên bằng tên gọi", zh: "通过句柄查找员工" },
        body: {
          en: `Call \`employee_list\` (REST: \`GET /v1/employees\`). Each employee comes with a \`handle\` such as \`${S.sampleHandle}\`, a \`name\`, a \`description\` of what it is for, a \`status\`, and \`open_tasks\` and \`running_tasks\`. Choose by the description and address the employee by its handle. Wherever a call takes an employee, the handle, the id (\`em_…\`) or the exact name all work.\n\n\`status\` is \`idle\`, \`working\`, \`syncing\`, \`swapping\` or \`needs_account\`. You may assign a task in any of them: while the employee is changing account or has none, the task waits and starts by itself once an account is ready.`,
          vi: `Gọi \`employee_list\` (REST: \`GET /v1/employees\`). Mỗi nhân viên có \`handle\` (tên gọi) như \`${S.sampleHandle}\`, \`name\`, \`description\` cho biết người này lo việc gì, \`status\`, cùng \`open_tasks\` và \`running_tasks\`. Chọn theo phần mô tả và gọi nhân viên bằng tên gọi. Chỗ nào lời gọi cần một nhân viên thì tên gọi, id (\`em_…\`) hoặc đúng tên đầy đủ đều dùng được.\n\n\`status\` là \`idle\`, \`working\`, \`syncing\`, \`swapping\` hoặc \`needs_account\`. Trạng thái nào cũng giao việc được: khi nhân viên đang đổi tài khoản hoặc chưa có tài khoản, việc sẽ chờ và tự chạy khi có tài khoản sẵn sàng.`, zh: `调用 \`employee_list\`（REST：\`GET /v1/employees\`）。每名员工都带有句柄 \`handle\`，例如 \`${S.sampleHandle}\`、名称 \`name\`、说明其用途的 \`description\`、\`status\`，以及 \`open_tasks\` 和 \`running_tasks\`。根据描述进行选择，并通过句柄称呼员工。凡调用需要指定员工的地方，句柄、id（\`em_…\`）或确切名称都可使用。\n\n\`status\` 为 \`idle\`、\`working\`、\`syncing\`、\`swapping\` 或 \`needs_account\`。在任何状态下都可以派任务：当员工正在切换账号或没有账号时，任务会等待，并在账号就绪后自行开始。`,
        },
      },
      {
        title: { en: "Assign once, with a request id", vi: "Giao một lần, kèm mã yêu cầu", zh: "只派一次，并带请求 ID" },
        body: {
          en: `Call \`task_create\` with \`employee\`, \`prompt\` (1–${S.promptMax.toLocaleString("en-US")} characters), an optional \`title\` (up to ${S.titleMax}) and a \`request_id\` you make up for this one assignment (up to ${S.requestIdMax} characters). Over REST the same id goes in the \`Idempotency-Key\` header of \`POST /v1/tasks\`, or as \`request_id\` in the body. The answer carries the task code in \`task.id\`, for example \`${S.taskCodeExample}\`.\n\nIf the call is cut off and you cannot tell whether it arrived, send exactly the same request with the same id. You get the same task back — REST answers 200 with the header \`Idempotent-Replayed: true\` instead of 201 — and nothing is sent to Muse twice. The same id with a different employee, prompt or title is refused with \`idempotency_conflict\`.\n\nNever assign the work again under a new id “to be sure”: that is a second task and a second use of the account’s usage.`,
          vi: `Gọi \`task_create\` với \`employee\`, \`prompt\` (1–${S.promptMax.toLocaleString("vi-VN")} ký tự), \`title\` nếu muốn (tối đa ${S.titleMax}) và một \`request_id\` bạn tự đặt cho đúng lần giao này (tối đa ${S.requestIdMax} ký tự). Qua REST, cùng mã đó nằm ở header \`Idempotency-Key\` của \`POST /v1/tasks\`, hoặc ở \`request_id\` trong thân yêu cầu. Câu trả lời mang mã việc trong \`task.id\`, ví dụ \`${S.taskCodeExample}\`.\n\nNếu lời gọi bị đứt và bạn không biết nó đã tới chưa, hãy gửi lại đúng yêu cầu đó với đúng mã đó. Bạn nhận lại chính việc cũ — REST trả 200 kèm header \`Idempotent-Replayed: true\` thay vì 201 — và không có gì được gửi tới Muse hai lần. Cùng mã mà khác nhân viên, khác nội dung hoặc khác tiêu đề thì bị từ chối với \`idempotency_conflict\`.\n\nĐừng bao giờ giao lại việc bằng một mã mới “cho chắc”: đó là việc thứ hai và là lần thứ hai dùng lượt của tài khoản.`, zh: `调用 \`task_create\`，传入 \`employee\`、\`prompt\`（1–${S.promptMax.toLocaleString("zh-CN")} 个字符）、可选的 \`title\`（最多 ${S.titleMax}）和你为这一次派发自创的 \`request_id\`（最多 ${S.requestIdMax} 个字符）。通过 REST 时，同一 ID 放在 \`POST /v1/tasks\` 的 \`Idempotency-Key\` 请求头中，或作为正文中的 \`request_id\`。响应在 \`task.id\` 中带有任务代码，例如 \`${S.taskCodeExample}\`。\n\n如果调用被中断，你无法判断它是否已到达，请用同一 ID 发送完全相同的请求。你会得到同一个任务——REST 返回 200 并带请求头 \`Idempotent-Replayed: true\`，而不是 201——且不会有任何内容向 Muse 发送两次。同一 ID 但员工、提示或标题不同，会以 \`idempotency_conflict\` 被拒绝。\n\n绝不要“为保险起见”用新 ID 再次派发这项工作：那是第二个任务，也是第二次使用账号用量。`,
        },
        code: {
          lang: "http",
          text: `POST /v1/tasks HTTP/1.1\nHost: ${HOST}\nAuthorization: Bearer ${FACTS.placeholderKey}\nContent-Type: application/json\nIdempotency-Key: launch-script-001\n\n{"employee": "${S.sampleHandle}", "prompt": "Write three opening lines for the launch video."}`,
        },
      },
      {
        title: { en: "Wait by the task code", vi: "Chờ bằng mã việc", zh: "通过任务代码等待" },
        body: {
          en: `Call \`task_wait\` with the code (REST: \`GET /v1/tasks/{code}/wait?timeout=…\`). It answers as soon as the task ends, or after the time you gave — ${S.waitDefaultSeconds} seconds unless you say otherwise, ${S.waitMaxSeconds} at most — with the task as it is and \`timed_out: true\`. Running out of time is not an error and the task keeps running: call \`task_wait\` again with the same code. \`task_create\` and \`task_reply\` take \`wait_seconds\` to wait in the same call.\n\nA task’s \`status\` is \`queued\`, \`running\`, \`waiting_account\`, \`done\`, \`failed\` or \`cancelled\`. One employee works on several tasks at once — up to the parallel-jobs setting of its account, ${S.concurrentDefault} by default and ${S.concurrentMax} at most — so you may assign several and wait for each by its own code.`,
          vi: `Gọi \`task_wait\` với mã việc (REST: \`GET /v1/tasks/{code}/wait?timeout=…\`). Lời gọi trả về ngay khi việc kết thúc, hoặc sau khoảng thời gian bạn đưa — ${S.waitDefaultSeconds} giây nếu không ghi, tối đa ${S.waitMaxSeconds} giây — kèm việc ở đúng tình trạng lúc đó và \`timed_out: true\`. Hết thời gian chờ không phải là lỗi và việc vẫn chạy: gọi lại \`task_wait\` với cùng mã. \`task_create\` và \`task_reply\` nhận \`wait_seconds\` để chờ ngay trong cùng lời gọi.\n\n\`status\` của một việc là \`queued\`, \`running\`, \`waiting_account\`, \`done\`, \`failed\` hoặc \`cancelled\`. Một nhân viên làm nhiều việc cùng lúc — nhiều nhất bằng số việc song song của tài khoản đang gắn, mặc định ${S.concurrentDefault} và tối đa ${S.concurrentMax} — nên bạn có thể giao nhiều việc rồi chờ từng việc bằng mã riêng của nó.`, zh: `用代码调用 \`task_wait\`（REST：\`GET /v1/tasks/{code}/wait?timeout=…\`）。它会在任务结束时立即响应，或在你给定的时间后响应——除非另行说明为 ${S.waitDefaultSeconds} 秒，最多 ${S.waitMaxSeconds} 秒——并返回当前状态的任务和 \`timed_out: true\`。超时不是错误，任务会继续运行：用同一代码再次调用 \`task_wait\`。\`task_create\` 和 \`task_reply\` 接受 \`wait_seconds\`，可在同一次调用中等待。\n\n任务的 \`status\` 为 \`queued\`、\`running\`、\`waiting_account\`、\`done\`、\`failed\` 或 \`cancelled\`。一名员工可同时处理多个任务——上限为其账号的并行任务设置，默认 ${S.concurrentDefault}，最多 ${S.concurrentMax}——因此你可以派多个任务，并通过各自的代码等待每个任务。`,
        },
        code: {
          lang: "http",
          text: `GET /v1/tasks/${S.sampleTask}/wait?timeout=${S.waitDefaultSeconds} HTTP/1.1\nHost: ${HOST}\nAuthorization: Bearer ${FACTS.placeholderKey}`,
        },
      },
      {
        title: { en: "Read the answer and its files", vi: "Đọc câu trả lời và tệp", zh: "读取回答及其文件" },
        body: {
          en: "`task_get` (REST: `GET /v1/tasks/{code}`) returns the task with every turn and its log. `result` holds what the newest message got back: `text` is Muse’s answer exactly as written, and `files` lists what Muse returned, each with a `download_url` and the time that link expires — read the task again for a fresh link. `result` is `null` while that message is still waiting or running. When `truncated` is true the answer was cut and the full text is among the task’s files.\n\nNew-muse does not check what Muse wrote. Verify anything that matters before you use it.",
          vi: "`task_get` (REST: `GET /v1/tasks/{code}`) trả về việc cùng mọi lượt và dòng việc. `result` chứa những gì lời nhắn mới nhất nhận lại: `text` là câu trả lời của Muse đúng như Muse viết, còn `files` liệt kê các tệp Muse trả về, mỗi tệp có `download_url` và thời điểm link đó hết hạn — đọc lại việc để lấy link mới. `result` là `null` khi lời nhắn đó còn đang chờ hoặc đang chạy. Khi `truncated` là true thì câu trả lời đã bị cắt và bản đầy đủ nằm trong các tệp của việc.\n\nNew-muse không kiểm chứng điều Muse viết. Hãy tự kiểm những gì quan trọng trước khi dùng.", zh: "`task_get`（REST：`GET /v1/tasks/{code}`）返回任务及其每一轮对话和日志。`result` 保存最新消息得到的内容：`text` 是 Muse 原样写下的回答，`files` 列出 Muse 返回的文件，每个都带有 `download_url` 和该链接的过期时间——重新读取任务可获得新链接。当该消息仍在等待或运行时，`result` 为 `null`。当 `truncated` 为 true 时，回答已被截断，完整文本在任务文件中。\n\nNew-muse 不会检查 Muse 写了什么。使用前请核实任何重要内容。",
        },
      },
      {
        title: { en: "Follow up, cancel, run again", vi: "Nhắn tiếp, huỷ, chạy lại", zh: "跟进、取消、再次运行" },
        body: {
          en: "`task_reply` sends a further message to a task that is done. It continues the same Muse conversation while the employee is still on the account that ran it. After a change of account the earlier conversation does not move, so the app opens a new one and sends a short summary of the request and the last answer along. `task_cancel` cancels a task that waits or runs. `task_rerun` sends the last message of a failed or cancelled task once more. The `actions` field of a task lists what it accepts right now.\n\nRules for an agent:\n- Do not create a second task because the first is slow, waits for an account or failed. Wait, or tell the user.\n- Do not call `task_rerun` on your own. A task that failed after its message reached Muse may already be answered there; ask the user first.\n- Every turn uses the usage limit of the employee’s Muse account, so do not loop tasks. Switching accounts gives no extra usage beyond what Muse sets for each account: work only on accounts that are the user’s own and follow Muse’s terms.",
          vi: "`task_reply` gửi thêm một lời nhắn vào việc đã xong. Lời nhắn tiếp tục đúng hội thoại Muse cũ khi nhân viên vẫn ở tài khoản đã chạy việc đó. Sau khi đổi tài khoản, hội thoại cũ không đi theo, nên app mở hội thoại mới và gửi kèm phần tóm lược yêu cầu cùng câu trả lời gần nhất. `task_cancel` huỷ một việc đang chờ hoặc đang chạy. `task_rerun` gửi lại lời nhắn cuối của một việc đã lỗi hoặc đã huỷ. Trường `actions` của việc cho biết ngay lúc này việc nhận những thao tác nào.\n\nLuật cho agent:\n- Không tạo việc thứ hai chỉ vì việc đầu chậm, đang chờ tài khoản hoặc bị lỗi. Hãy chờ, hoặc báo cho người dùng.\n- Không tự gọi `task_rerun`. Việc lỗi sau khi tin đã tới Muse có thể đã được trả lời ở đó; hãy hỏi người dùng trước.\n- Mỗi lượt đều tính vào hạn mức của tài khoản Muse mà nhân viên đang dùng, nên không chạy việc lặp vòng. Đổi tài khoản không cho thêm lượt ngoài mức Muse đặt cho từng tài khoản: chỉ làm việc trên tài khoản của chính người dùng và tuân theo điều khoản của Muse.", zh: "`task_reply` 向已完成的任务发送后续消息。只要员工仍在使用运行该任务的账号，它就会继续同一 Muse 对话。切换账号后，之前的对话不会迁移，因此应用会开启新对话，并附上请求和上次回答的简短摘要。`task_cancel` 取消正在等待或运行的任务。`task_rerun` 再次发送失败或已取消任务的最后一条消息。任务的 `actions` 字段列出它当前接受的操作。\n\nAgent 规则：\n- 不要因为第一个任务慢、等待账号或失败就创建第二个任务。等待，或告诉用户。\n- 不要自行调用 `task_rerun`。消息已到达 Muse 后失败的任务，可能已在那里得到回答；先询问用户。\n- 每一轮都会使用员工 Muse 账号的用量限额，因此不要循环派任务。切换账号不会带来超出 Muse 为每个账号所设限额的额外用量：仅在用户自己的账号上工作，并遵守 Muse 的条款。",
        },
      },
      {
        title: { en: "All routes and tools", vi: "Toàn bộ tuyến và công cụ", zh: "所有路由和工具" },
        body: {
          en: `A REST route and its MCP tool do the same thing, because both run the same code in the app. The live description of the routes is \`GET /v1/openapi.json\` (no key needed), and an MCP client sees in \`tools/list\` exactly the tools its permission allows.\n\nReading a task (\`task_get\`, \`task_wait\`, \`task_list\`) needs only **View status only**, but a key is still shown only the tasks it gave itself; **Manage employees** is shown all of them.\n\nTwo routes have no tool because they carry a ZIP file: importing an employee (up to ${S.importMaxMB} MB) and downloading an export. \`employee_export\` returns a signed download link instead, valid for ${S.exportLinkMinutes} minutes.\n\nLimits per key: ${S.openTasksPerKey} unfinished tasks (then \`queue_full\`, HTTP 429) and ${S.waitsPerKey} waits at the same time (then \`too_many_waits\`).`,
          vi: `Một tuyến REST và công cụ MCP tương ứng làm đúng một việc, vì cả hai chạy cùng một đoạn mã trong app. Mô tả đang chạy của các tuyến nằm ở \`GET /v1/openapi.json\` (không cần khoá), còn MCP client thấy trong \`tools/list\` đúng những công cụ mà quyền của nó cho phép.\n\nĐọc một việc (\`task_get\`, \`task_wait\`, \`task_list\`) chỉ cần quyền **Chỉ xem tình trạng**, nhưng khoá vẫn chỉ thấy những việc do chính nó giao; quyền **Quản lý nhân viên** thấy tất cả.\n\nHai tuyến không có công cụ vì chúng mang theo tệp ZIP: nhập một nhân viên (tối đa ${S.importMaxMB} MB) và tải bản xuất. Thay vào đó, \`employee_export\` trả về một link tải có chữ ký, dùng được trong ${S.exportLinkMinutes} phút.\n\nGiới hạn cho mỗi khoá: ${S.openTasksPerKey} việc chưa xong (vượt thì nhận \`queue_full\`, HTTP 429) và ${S.waitsPerKey} lần chờ cùng lúc (vượt thì nhận \`too_many_waits\`).`, zh: `REST 路由与其 MCP 工具做同一件事，因为两者运行应用中的同一代码。路由的实时说明是 \`GET /v1/openapi.json\`（无需密钥），MCP 客户端在 \`tools/list\` 中看到的正是其权限允许的工具。\n\n读取任务（\`task_get\`、\`task_wait\`、\`task_list\`）只需要**仅查看状态**，但密钥仍只能看到它自己派的任务；**管理员工**能看到全部任务。\n\n有两条路由没有对应工具，因为它们携带 ZIP 文件：导入员工（最多 ${S.importMaxMB} MB）和下载导出文件。\`employee_export\` 改为返回带签名的下载链接，有效期 ${S.exportLinkMinutes} 分钟。\n\n每个密钥的限额：${S.openTasksPerKey} 个未完成任务（超出则 \`queue_full\`，HTTP 429）和同时 ${S.waitsPerKey} 个等待（超出则 \`too_many_waits\`）。`,
        },
        table: {
          caption: {
            en: "REST routes of employees and tasks, with the MCP tool and the permission each one needs",
            vi: "Các tuyến REST của nhân viên và việc, kèm công cụ MCP và quyền cần có", zh: "员工与任务的 REST 路由，以及每个路由所需的 MCP 工具和权限",
          },
          head: [
            { en: "REST route", vi: "Tuyến REST", zh: "REST 路由" },
            { en: "MCP tool", vi: "Công cụ MCP", zh: "MCP 工具" },
            { en: "Permission", vi: "Quyền", zh: "权限" },
          ],
          rows: S.operations.map((op) => [same(`\`${op.rest}\``), op.tool ? same(`\`${op.tool}\``) : REST_ONLY, SCOPE_LABEL[op.scope]]),
        },
      },
    ],
    success: {
      en: "Your agent lists the employees, assigns one task with a request id and gets it back from task_wait with status done and Muse’s answer.",
      vi: "Agent liệt kê được nhân viên, giao một việc kèm mã yêu cầu và nhận lại việc đó từ task_wait với trạng thái done cùng câu trả lời của Muse.", zh: "你的 Agent 列出员工、用请求 ID 派一个任务，并从 task_wait 获得状态为 done 且包含 Muse 回答的该任务。",
    },
    troubleshoot: [
      {
        q: { en: "I get 403 insufficient_scope.", vi: "Tôi nhận 403 insufficient_scope.", zh: "我收到 403 insufficient_scope。" },
        a: {
          en: "The key or connected app does not hold the permission the table lists for that call. Create a key with that permission, or reconnect the app and allow it on the consent page.",
          vi: "Khoá hoặc app đã kết nối không có quyền mà bảng ghi cho lời gọi đó. Tạo một khoá có quyền ấy, hoặc kết nối lại app và cho phép quyền đó ở trang xác nhận.", zh: "该密钥或已连接应用不具备表格为该调用列出的权限。创建一个具有该权限的密钥，或重新连接应用并在同意页面上允许。",
        },
      },
      {
        q: { en: "A task code I can see in the app answers 404 not_found.", vi: "Mã việc tôi thấy trong app lại trả 404 not_found.", zh: "我在应用中能看到的任务代码返回 404 not_found。" },
        a: {
          en: "Each key sees only the tasks it assigned; someone else’s code looks exactly like one that does not exist. A Manage employees key sees every task.",
          vi: "Mỗi khoá chỉ thấy việc do chính nó giao; mã việc của người khác trông giống hệt mã không tồn tại. Khoá Quản lý nhân viên thì thấy mọi việc.", zh: "每个密钥只能看到自己派的任务；别人的代码看起来与不存在的代码完全一样。具有管理员工权限的密钥能看到所有任务。",
        },
      },
      {
        q: { en: "I get 409 employee_busy.", vi: "Tôi nhận 409 employee_busy.", zh: "我收到 409 employee_busy。" },
        a: {
          en: "The employee is changing account, or the account you named is in the middle of another change. Wait the seconds in the Retry-After header, then send the same call again.",
          vi: "Nhân viên đang đổi tài khoản, hoặc tài khoản bạn nêu đang nằm trong một lần đổi khác. Chờ đủ số giây ở header Retry-After rồi gửi lại đúng lời gọi đó.", zh: "该员工正在切换账号，或你指定的账号正处于另一次切换中。等待 Retry-After 请求头中的秒数，然后再次发送相同调用。",
        },
      },
      {
        q: { en: "The task stays on waiting_account.", vi: "Việc cứ ở waiting_account.", zh: "任务一直停留在 waiting_account。" },
        a: {
          en: "The employee’s account cannot be used: it is signed out, out of usage or not attached. The user signs it in again or switches the employee to another account in New-muse, and the task then runs by itself. Do not assign it a second time.",
          vi: "Tài khoản của nhân viên không dùng được: đã thoát đăng nhập, hết lượt hoặc chưa gắn. Người dùng đăng nhập lại hoặc đổi nhân viên sang tài khoản khác trong New-muse, rồi việc sẽ tự chạy. Đừng giao lại lần hai.", zh: "员工的账号无法使用：已退出登录、用量耗尽或未绑定。用户在 New-muse 中重新登录该账号，或将员工切换到另一个账号，任务随后会自行运行。不要第二次派它。",
        },
      },
      {
        q: { en: "I get 429 queue_full or too_many_waits.", vi: "Tôi nhận 429 queue_full hoặc too_many_waits.", zh: "我收到 429 queue_full 或 too_many_waits。" },
        a: {
          en: "The key has reached its number of unfinished tasks or of waits held at once. Let some tasks end, or wait less in parallel, and retry after the seconds in Retry-After.",
          vi: "Khoá đã chạm số việc chưa xong hoặc số lần chờ cùng lúc được phép. Để bớt việc kết thúc, hoặc giảm số lần chờ song song, rồi thử lại sau số giây ở Retry-After.", zh: "该密钥已达到未完成任务数或同时等待数的上限。让一些任务结束，或减少并行等待，并在 Retry-After 中的秒数后重试。",
        },
      },
    ],
    related: ["employees", "tasks-and-codes", "cli", "api-keys", "mcp-tools", "rest-api"],
    appRoute: "/settings/api",
    updated: "2026-12-05",
  },
];
