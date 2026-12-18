import type { DocArticle } from "../types";
import { FACTS } from "../facts";

// Build 4.0 (AC-DOC-01/03) — the "Muse employees" chapter. Every number and name comes from FACTS.staff, which the
// desktop test `staff-docs.test.ts` checks against the app. Wording follows docs/build-4.0/spec.md: no promise that
// conversations move, none that anything is wiped for good, and the non-commercial research note on every article.

const S = FACTS.staff;

export const RESEARCH = {
  en: `${FACTS.productName} is a non-commercial, open-source research project and is not affiliated with Meta. Employees work on your own Muse accounts and use those accounts’ usage limits.`,
  vi: `${FACTS.productName} là dự án nghiên cứu phi thương mại, mã nguồn mở và không liên kết với Meta. Nhân viên làm việc trên chính tài khoản Muse của bạn và dùng hạn mức của các tài khoản đó.`,
  zh: `${FACTS.productName} 是一个非商业的开源研究项目，与 Meta 无关。员工在你自己的 Muse 账号上工作，并使用这些账号的用量上限。`,
};

export const SINCE = {
  en: `Employees are part of ${FACTS.productName} from version ${S.since}.`,
  vi: `Nhân viên có trong ${FACTS.productName} từ phiên bản ${S.since}.`,
  zh: `${FACTS.productName} 从 ${S.since} 版起包含员工功能。`,
};

export const DOCS_EMPLOYEES: DocArticle[] = [
  {
    slug: "employees",
    chapter: "employees",
    order: 1,
    title: { en: "Muse employees", vi: "Nhân viên Muse", zh: "Muse 员工" },
    summary: {
      en: "Give a Muse account a lasting identity, memory and skills as an employee, keep its profile backed up on your computer and export it as a ZIP.",
      vi: "Biến một tài khoản Muse thành nhân viên có danh tính, bộ nhớ và skill riêng, luôn được sao lưu về máy bạn và xuất được thành tệp ZIP.",
      zh: "为 Muse 账号赋予持久的身份、记忆和技能，使其成为一名员工；将其档案备份在你的电脑上，并可导出为 ZIP。",
    },
    before: [
      RESEARCH,
      SINCE,
      {
        en: "You need at least one Muse account that is signed in and ready. See [Add your Muse account](/docs/add-muse-account).",
        vi: "Bạn cần ít nhất một tài khoản Muse đã đăng nhập và sẵn sàng. Xem [Thêm tài khoản Muse](/docs/add-muse-account).",
        zh: "你需要至少一个已登录且就绪的 Muse 账号。见 [添加你的 Muse 账号](/docs/add-muse-account)。",
      },
    ],
    steps: [
      {
        title: { en: "Open Employees", vi: "Mở Nhân viên", zh: "打开员工" },
        body: {
          en: "Click **Employees** in the sidebar. The **Team** tab shows one card per employee: its name, its handle for agents (for example `@scriptwriter`), its status, the account it works on, its open tasks and its last backup.\n\nAn employee is not an account. It is a profile — identity, memory and skills — that works on one Muse account at a time and keeps that profile when it moves to another account. The status is one of:\n- **Idle** — ready for work.\n- **Working** — at least one task is with Muse.\n- **Backing up** — the app is reading the profile from the account.\n- **Changing account** — the profile is being moved to another account.\n- **Needs an account** — no account is attached, so tasks wait.",
          vi: "Bấm **Nhân viên** ở thanh bên. Thẻ **Đội** hiện mỗi nhân viên một thẻ: tên, tên gọi cho agent (ví dụ `@bien-kich`), trạng thái, tài khoản đang gắn, việc đang mở và lần sao lưu gần nhất.\n\nNhân viên không phải là tài khoản. Đó là một hồ sơ — danh tính, bộ nhớ và skill — làm việc trên một tài khoản Muse tại một thời điểm và mang theo hồ sơ đó khi sang tài khoản khác. Trạng thái là một trong:\n- **Rảnh** — sẵn sàng nhận việc.\n- **Đang làm** — có ít nhất một việc đang ở Muse.\n- **Đang sao lưu** — app đang đọc hồ sơ từ tài khoản.\n- **Đang đổi tài khoản** — hồ sơ đang được chuyển sang tài khoản khác.\n- **Cần tài khoản** — chưa gắn tài khoản nào nên việc phải chờ.",
          zh: "点击侧边栏中的 **员工**。**团队** 标签页为每名员工显示一张卡片：其姓名、供智能体使用的标识名（例如 `@scriptwriter`）、状态、所工作的账号、未完成的任务和上次备份。\n\n员工不是账号。它是一份档案——身份、记忆和技能——一次在一个 Muse 账号上工作，转移到另一个账号时仍保留该档案。状态为以下之一：\n- **空闲** — 已准备好工作。\n- **工作中** — 至少有一个任务在 Muse 处处理。\n- **备份中** — 应用正在从账号读取档案。\n- **更换账号中** — 档案正在转移到另一个账号。\n- **需要账号** — 未绑定任何账号，因此任务等待。",
        },
        shot: "employees-team",
      },
      {
        title: { en: "Create an employee", vi: "Tạo nhân viên", zh: "创建员工" },
        body: {
          en: "Click **Create employee** and choose where the profile comes from:\n- **Loose account** — a signed-in account that is attached to no employee. The app only reads the profile now on that account to this computer; it writes nothing to Muse.\n- **ZIP file** — a package exported from New-muse, for example on another computer. The new employee has no account yet.\n- **No account** — the employee starts with an empty profile and you attach an account later.\n\nType a name and a short description. Agents read the description to pick the right employee. The app makes the handle from the name — “Scriptwriter” becomes `scriptwriter`; if that handle is taken it adds `-2`, `-3` and on. Two employees cannot share a name.",
          vi: "Bấm **Tạo nhân viên** rồi chọn hồ sơ lấy từ đâu:\n- **Tài khoản rời** — tài khoản đã đăng nhập và chưa gắn nhân viên nào. App chỉ đọc hồ sơ đang có trên tài khoản đó về máy, không ghi gì lên Muse.\n- **Tệp ZIP** — gói đã xuất từ New-muse, ví dụ trên máy khác. Nhân viên mới chưa gắn tài khoản.\n- **Chưa gắn** — nhân viên bắt đầu với hồ sơ trống, bạn gắn tài khoản sau.\n\nGõ tên và một dòng mô tả. Agent đọc dòng mô tả để chọn đúng người. App tự đặt tên gọi từ tên — “Biên kịch” thành `bien-kich`; nếu tên gọi đó đã có thì thêm `-2`, `-3`… Hai nhân viên không được trùng tên.",
          zh: "点击 **创建员工** 并选择档案来源：\n- **未绑定账号** — 一个已登录且未绑定任何员工的账号。应用仅将该账号上现有的档案读取到这台电脑；不会向 Muse 写入任何内容。\n- **ZIP 文件** — 从 New-muse 导出的软件包，例如在另一台电脑上导出的。新员工尚无账号。\n- **无账号** — 员工以空档案开始，稍后再绑定账号。\n\n输入姓名和简短描述。智能体会读取描述来挑选合适的员工。应用根据姓名生成标识名——“Scriptwriter”变为 `scriptwriter`；如果该标识名已被占用，会添加 `-2`、`-3` 等。两名员工不能同名。",
        },
        shot: "employee-create",
      },
      {
        title: { en: "Read the employee’s page", vi: "Xem trang của nhân viên", zh: "查看员工页面" },
        body: {
          en: "Click a card to open the employee. The top shows the status, the account and the last backup, with the buttons **Back up now**, **Assign a task**, **Switch account** and **Export ZIP**. Below are three cards — **Identity**, **Soul** and **Memory** — that open the matching file so you can read or edit it, then the employee’s skills, its recent tasks, the account change history, **All files** and **Backups**.\n\nWhen you save a file while an account is attached, the app writes it to Muse, reads it back and compares it before the change counts. The state before your edit is kept as a backup.",
          vi: "Bấm vào một thẻ để mở nhân viên. Phần đầu hiện trạng thái, tài khoản và lần sao lưu gần nhất, cùng các nút **Sao lưu ngay**, **Giao việc**, **Đổi tài khoản** và **Xuất ZIP**. Bên dưới là ba thẻ — **Identity**, **Soul** và **Memory** — mở đúng tệp tương ứng để bạn đọc hoặc sửa, rồi tới danh sách skill, việc gần đây, lịch sử đổi tài khoản, **Tất cả tệp** và **Bản sao lưu**.\n\nKhi bạn lưu một tệp lúc nhân viên đang gắn tài khoản, app ghi tệp lên Muse, đọc lại và so khớp rồi mới tính là xong. Trạng thái trước khi sửa được giữ lại thành một bản sao lưu.",
          zh: "点击卡片打开员工。顶部显示状态、账号和上次备份，并有 **立即备份**、**分配任务**、**切换账号** 和 **导出 ZIP** 按钮。下方是三张卡片——**身份**、**灵魂** 和 **记忆**——可打开相应文件供你阅读或编辑，其后是员工的技能、近期任务、账号变更历史、**全部文件** 和 **备份**。\n\n当你在绑定了账号时保存文件，应用会将其写入 Muse、读回并比对，之后更改才算完成。编辑前的状态会保留为一份备份。",
        },
        shot: "employee-page",
      },
      {
        title: { en: "Know what the profile holds", vi: "Hồ sơ gồm những gì", zh: "了解档案包含什么" },
        body: {
          en: `The profile is a fixed set of files in the account’s Muse home:\n- The home files \`AGENTS.md\`, \`HEARTBEAT.md\`, \`IDENTITY.md\`, \`MEMORY.md\`, \`PROACTIVE_PREFERENCES.md\`, \`SOUL.md\`, \`TOOLS.md\` and \`USER.md\`.\n- Everything under \`memory/\`.\n- Your own skills under \`workspace/custom-skills/\`.\n- \`config/skills.yaml\` and \`config/home.yaml\` — backed up only; the app neither edits them nor loads them onto another account.\n\nNot part of the profile, so never backed up or moved: Muse conversations, files under \`workspace/user/\`, the sign-in session, logins of connectors and Muse schedules.\n\nLimits: one file up to ${S.fileMaxMiB} MiB, and the whole profile up to ${S.profileMaxFiles.toLocaleString("en-US")} files and ${S.profileMaxMiB} MiB. A larger file is left out and listed as skipped (too large).`,
          vi: `Hồ sơ là một nhóm tệp cố định trong thư mục nhà của tài khoản trên Muse:\n- Các tệp nhà \`AGENTS.md\`, \`HEARTBEAT.md\`, \`IDENTITY.md\`, \`MEMORY.md\`, \`PROACTIVE_PREFERENCES.md\`, \`SOUL.md\`, \`TOOLS.md\` và \`USER.md\`.\n- Mọi tệp trong \`memory/\`.\n- Skill riêng của bạn trong \`workspace/custom-skills/\`.\n- \`config/skills.yaml\` và \`config/home.yaml\` — chỉ sao lưu; app không sửa và không nạp sang tài khoản khác.\n\nKhông thuộc hồ sơ nên không bao giờ được sao lưu hay chuyển đi: hội thoại Muse, tệp trong \`workspace/user/\`, phiên đăng nhập, đăng nhập của các connector và lịch hẹn của Muse.\n\nGiới hạn: mỗi tệp tối đa ${S.fileMaxMiB} MiB, cả hồ sơ tối đa ${S.profileMaxFiles.toLocaleString("vi-VN")} tệp và ${S.profileMaxMiB} MiB. Tệp lớn hơn bị bỏ qua và được liệt kê là bỏ qua (quá lớn).`,
          zh: `档案是账号 Muse 主目录中一组固定的文件：\n- 主目录文件 \`AGENTS.md\`、\`HEARTBEAT.md\`、\`IDENTITY.md\`、\`MEMORY.md\`、\`PROACTIVE_PREFERENCES.md\`、\`SOUL.md\`、\`TOOLS.md\` 和 \`USER.md\`。\n- \`memory/\` 下的所有内容。\n- 你自己在 \`workspace/custom-skills/\` 下的技能。\n- \`config/skills.yaml\` 和 \`config/home.yaml\` — 仅备份；应用既不编辑它们，也不将其加载到另一个账号。\n\n不属于档案，因此永不备份或转移：Muse 对话、\`workspace/user/\` 下的文件、登录会话、连接器的登录信息和 Muse 计划任务。\n\n限制：单个文件最高 ${S.fileMaxMiB} MiB，整个档案最高 ${S.profileMaxFiles.toLocaleString("en-US")} 个文件和 ${S.profileMaxMiB} MiB。更大的文件会被排除，并列为已跳过（过大）。`,
        },
      },
      {
        title: { en: "Keep backups", vi: "Sao lưu", zh: "保留备份" },
        body: {
          en: `While an account is attached, the files on Muse are the live copy and the copy on your computer is a checked backup. The app backs up:\n- within a minute after a task turn of the employee ends;\n- when you click **Back up now**;\n- when an account is attached;\n- before the account is switched or a ZIP is exported, if the account can be reached;\n- every 10 minutes, but only while the account’s connection is already open — the app does not wake Muse just for a routine backup.\n\nA backup that fails part-way changes nothing: the profile and the last backup stay as they were and the employee shows why. Under **Backups** the app keeps the ${S.snapshotsKept} latest backups and one per day for 30 days. Restoring one snapshots the current state first.`,
          vi: `Khi đang gắn tài khoản, tệp trên Muse là bản đang sống còn bản ở máy bạn là bản sao đã được kiểm. App sao lưu:\n- trong vòng một phút sau khi một lượt việc của nhân viên kết thúc;\n- khi bạn bấm **Sao lưu ngay**;\n- khi gắn tài khoản;\n- trước khi đổi tài khoản hoặc xuất ZIP, nếu còn nối được tới tài khoản;\n- mỗi 10 phút, nhưng chỉ khi kết nối của tài khoản đang mở sẵn — app không đánh thức Muse chỉ để sao lưu định kỳ.\n\nLần sao lưu hỏng giữa chừng không làm đổi gì: hồ sơ và bản sao lưu gần nhất giữ nguyên, nhân viên hiện lý do. Trong **Bản sao lưu**, app giữ ${S.snapshotsKept} bản mới nhất và mỗi ngày một bản trong 30 ngày. Khôi phục một bản thì hiện trạng được chụp lại trước.`,
          zh: `绑定账号期间，Muse 上的文件是实时副本，你电脑上的副本是经核查的备份。应用会在以下情况下备份：\n- 员工的一个任务轮次结束后一分钟内；\n- 你点击 **立即备份** 时；\n- 绑定账号时；\n- 切换账号或导出 ZIP 之前（如果能访问账号）；\n- 每 10 分钟一次，但仅当账号的连接已打开时——应用不会仅为执行例行备份而唤醒 Muse。\n\n中途失败的备份不会改变任何内容：档案和上次备份保持原样，员工处会显示原因。在 **备份** 下，应用保留最近 ${S.snapshotsKept} 份备份，以及 30 天内每天一份。恢复其中一份时，会先对当前状态做快照。`,
        },
      },
      {
        title: { en: "Export, import, detach and delete", vi: "Xuất, nhập, gỡ và xoá", zh: "导出、导入、解绑和删除" },
        body: {
          en: "**Export ZIP** saves the profile files and a manifest. The ZIP holds no account, no sign-in and no task history. **Import ZIP** on the Employees screen creates an employee from such a package, without an account.\n\n**Detach account** (in the employee’s settings) makes one last backup if the account can be reached; the account becomes a loose account, its files on Muse are left untouched and the employee shows **Needs an account**.\n\n**Delete employee** asks you to type the employee’s exact name and is refused while one of its tasks is running. The profile and every backup on this computer are deleted; nothing is deleted on Muse; its finished tasks stay in the history.",
          vi: "**Xuất ZIP** lưu các tệp hồ sơ kèm một bản kê. Gói ZIP không chứa tài khoản, phiên đăng nhập hay lịch sử việc. **Nhập ZIP** ở màn Nhân viên tạo một nhân viên từ gói như vậy, chưa gắn tài khoản.\n\n**Gỡ tài khoản** (trong phần thiết lập của nhân viên) sao lưu lần cuối nếu còn nối được; tài khoản thành tài khoản rời, tệp của nó trên Muse không bị đụng tới và nhân viên hiện **Cần tài khoản**.\n\n**Xoá nhân viên** yêu cầu gõ đúng tên nhân viên và bị từ chối khi nhân viên đang có việc chạy. Hồ sơ và mọi bản sao lưu ở máy này bị xoá; không xoá gì trên Muse; các việc đã xong vẫn còn trong lịch sử.",
          zh: "**导出 ZIP** 保存档案文件和一份清单。ZIP 中不含账号、登录信息和任务历史。员工界面上的 **导入 ZIP** 可从此类软件包创建员工，且不绑定账号。\n\n**解绑账号**（在员工设置中）会在能访问账号时做最后一次备份；该账号变为未绑定账号，其在 Muse 上的文件保持不变，员工显示 **需要账号**。\n\n**删除员工** 要求你输入员工的确切姓名，且在其有任务运行时会被拒绝。这台电脑上的档案和每份备份都会被删除；Muse 上不会删除任何内容；其已完成的任务仍保留在历史中。",
        },
      },
    ],
    success: {
      en: "The employee’s card shows Idle with an account and a recent backup, and its page shows the Identity, Soul and Memory cards.",
      vi: "Thẻ nhân viên hiện Rảnh, có tài khoản và một lần sao lưu gần đây; trang của nhân viên có đủ ba thẻ Identity, Soul và Memory.",
      zh: "员工卡片显示空闲，并带有账号和近期备份，其页面显示身份、灵魂和记忆卡片。",
    },
    troubleshoot: [
      {
        q: { en: "Why is no loose account offered?", vi: "Vì sao không có tài khoản rời nào để chọn?", zh: "为什么没有提供未绑定账号？" },
        a: {
          en: "A loose account is signed in, has usage left and is attached to no employee. Add or sign in an account under Accounts, or choose “No account” and attach one later.",
          vi: "Tài khoản rời là tài khoản đã đăng nhập, còn lượt và chưa gắn nhân viên nào. Thêm hoặc đăng nhập một tài khoản ở Tài khoản, hoặc chọn “Chưa gắn” rồi gắn sau.",
          zh: "未绑定账号是指已登录、仍有可用量且未绑定任何员工的账号。在“账号”下添加或登录一个账号，或选择“无账号”稍后再绑定。",
        },
      },
      {
        q: { en: "The backup did not finish. Is anything lost?", vi: "Sao lưu chưa xong. Có mất gì không?", zh: "备份未完成。有什么丢失吗？" },
        a: {
          en: "No. The profile and the last backup are unchanged and the reason is shown on the employee. Fix the account if it needs you, then click “Back up now”.",
          vi: "Không. Hồ sơ và bản sao lưu gần nhất giữ nguyên, lý do hiện ngay trên nhân viên. Xử lý tài khoản nếu nó cần bạn rồi bấm “Sao lưu ngay”.",
          zh: "没有。档案和上次备份未改变，原因会显示在员工处。如果账号需要你处理，先处理好，然后点击“立即备份”。",
        },
      },
      {
        q: { en: "Does deleting an employee erase its Muse account?", vi: "Xoá nhân viên có xoá sạch tài khoản Muse không?", zh: "删除员工会抹除其 Muse 账号吗？" },
        a: {
          en: "No. Deleting removes the profile and backups kept by New-muse on this computer. The files and conversations on Muse stay; the app has no way to delete Muse conversations.",
          vi: "Không. Xoá nhân viên chỉ gỡ hồ sơ và các bản sao lưu New-muse giữ ở máy này. Tệp và hội thoại trên Muse còn nguyên; app không có cách nào xoá hội thoại của Muse.",
          zh: "不会。删除会移除 New-muse 在这台电脑上保留的档案和备份。Muse 上的文件和对话仍保留；应用无法删除 Muse 对话。",
        },
      },
      {
        q: { en: "Can two employees share one account?", vi: "Hai nhân viên dùng chung một tài khoản được không?", zh: "两名员工可以共用一个账号吗？" },
        a: {
          en: "No. One account belongs to at most one employee, and one employee has at most one account at a time. The app names the employee that already holds the account.",
          vi: "Không. Một tài khoản chỉ thuộc về nhiều nhất một nhân viên, và một nhân viên chỉ gắn nhiều nhất một tài khoản tại một thời điểm. App sẽ nêu tên nhân viên đang giữ tài khoản đó.",
          zh: "不可以。一个账号至多属于一名员工，一名员工一次至多有一个账号。应用会指出已经持有该账号的员工。",
        },
      },
    ],
    related: ["tasks-and-codes", "switch-account", "accounts-and-limits", "employee-api"],
    appRoute: "/employees",
    updated: "2026-12-05",
  },
  {
    slug: "tasks-and-codes",
    chapter: "employees",
    order: 2,
    title: { en: "Assign tasks and task codes", vi: "Giao việc và mã việc", zh: "分配任务和任务代码" },
    summary: {
      en: "Give an employee work in plain words, follow it by its task code such as V-0012, read the answer and files, and send a follow-up.",
      vi: "Giao việc cho nhân viên bằng lời thường, theo dõi bằng mã việc như V-0012, đọc câu trả lời, tệp trả về và nhắn tiếp khi cần.",
      zh: "用通俗的语言给员工分配工作，通过其任务代码（例如 V-0012）跟踪它，阅读回答和文件，并发送后续消息。",
    },
    before: [
      RESEARCH,
      {
        en: "The employee needs an attached account that is ready. Without one the task waits; it is not lost.",
        vi: "Nhân viên cần đang gắn một tài khoản sẵn sàng. Chưa có thì việc sẽ chờ, không bị mất.",
        zh: "员工需要一个已绑定且就绪的账号。没有账号时任务会等待；不会丢失。",
      },
      {
        en: "Every turn of a task is one Muse answer on the employee’s account and counts against that account’s usage limit.",
        vi: "Mỗi lượt của một việc là một câu trả lời của Muse trên tài khoản của nhân viên và được tính vào hạn mức của tài khoản đó.",
        zh: "任务的每一轮都是员工账号上的一次 Muse 回答，并计入该账号的用量上限。",
      },
    ],
    steps: [
      {
        title: { en: "Assign a task", vi: "Giao việc", zh: "分配任务" },
        body: {
          en: `Click **Assign a task** on the Employees screen or on an employee’s page. Choose the employee and type the work in plain words — from 1 to ${S.promptMax.toLocaleString("en-US")} characters. A title is optional (up to ${S.titleMax} characters); without one the app uses the first line of the task.\n\nThe task runs as a Muse conversation of its own on the employee’s account, so Muse answers with that employee’s identity, memory and skills.`,
          vi: `Bấm **Giao việc** ở màn Nhân viên hoặc trên trang của một nhân viên. Chọn nhân viên rồi gõ nội dung việc bằng lời thường — từ 1 tới ${S.promptMax.toLocaleString("vi-VN")} ký tự. Tiêu đề là tuỳ chọn (tối đa ${S.titleMax} ký tự); không gõ thì app lấy dòng đầu của nội dung.\n\nViệc chạy thành một hội thoại Muse riêng trên tài khoản của nhân viên, nên Muse trả lời với đúng danh tính, bộ nhớ và skill của nhân viên đó.`,
          zh: `点击员工界面或员工页面上的 **分配任务**。选择员工并用通俗的语言输入工作内容——1 到 ${S.promptMax.toLocaleString("en-US")} 个字符。标题可选（最多 ${S.titleMax} 个字符）；没有标题时，应用使用任务的第一行。\n\n任务在员工账号上作为独立的 Muse 对话运行，因此 Muse 会以该员工的身份、记忆和技能作答。`,
        },
        shot: "task-assign",
      },
      {
        title: { en: "Keep the task code", vi: "Giữ mã việc", zh: "保留任务代码" },
        body: {
          en: `The app gives every task a code: \`V-0001\`, \`V-0002\` and so on. Codes only go up and are never used again, even after a task is deleted. You do not choose them.\n\nThe code is how everyone refers to the task: you in **All tasks**, an AI agent through the API, and the command line (\`new-muse task ${S.taskCodeExample}\`).`,
          vi: `App tự đặt cho mỗi việc một mã: \`V-0001\`, \`V-0002\`… Mã chỉ tăng dần và không bao giờ dùng lại, kể cả sau khi việc bị xoá. Bạn không phải tự đặt.\n\nMọi nơi đều gọi việc bằng mã này: bạn ở thẻ **Tất cả việc**, AI agent qua API, và dòng lệnh (\`new-muse task ${S.taskCodeExample}\`).`,
          zh: `应用为每个任务分配一个代码：\`V-0001\`、\`V-0002\` 等。代码只会递增，永不重复使用，即使任务被删除后也是如此。你无需选择代码。\n\n代码是所有人指代任务的方式：你在 **全部任务** 中、AI 智能体通过 API，以及命令行（\`new-muse task ${S.taskCodeExample}\`）。`,
        },
      },
      {
        title: { en: "Follow the status", vi: "Theo dõi trạng thái", zh: "跟踪状态" },
        body: {
          en: "Open **All tasks** to see every task with its code, status and who assigned it — “In the app”, or the name of the API key or connected app. A task moves through:\n- **Queued** — waiting for its turn.\n- **Working** — the message is with Muse.\n- **Done**, **Failed** or **Cancelled** — it has ended.\n- **Waiting for an account** — the account could not be used before the message was sent (it must sign in again, ran out of usage, its proxy failed, it was paused or removed). This is not a failure: nothing was sent, and the task runs by itself as soon as the employee has a usable account.\n\nTasks that were waiting stay through a restart of the app and carry on afterwards.",
          vi: "Mở **Tất cả việc** để xem mọi việc kèm mã, trạng thái và người giao — “Trong app”, hoặc tên khoá API hay ứng dụng đã kết nối. Một việc đi qua:\n- **Chờ lượt** — đang đợi tới lượt.\n- **Đang làm** — tin đã ở Muse.\n- **Xong**, **Lỗi** hoặc **Đã huỷ** — việc đã kết thúc.\n- **Chờ tài khoản** — tài khoản không dùng được trước khi tin được gửi (phải đăng nhập lại, hết lượt, proxy lỗi, bị tạm dừng hoặc bị gỡ). Đây không phải lỗi: chưa có gì được gửi, và việc tự chạy ngay khi nhân viên có tài khoản dùng được.\n\nViệc đang chờ vẫn còn nguyên sau khi tắt mở app và chạy tiếp sau đó.",
          zh: "打开 **全部任务** 可查看每个任务及其代码、状态和分配者——“在应用内”，或 API 密钥或已连接应用的名称。任务会经历：\n- **排队中** — 等待轮到它。\n- **工作中** — 消息已在 Muse 处。\n- **已完成**、**失败** 或 **已取消** — 已结束。\n- **等待账号** — 在发送消息之前账号无法使用（需要重新登录、用量已用完、代理失败、已被暂停或移除）。这不是失败：什么都未发送，一旦员工有了可用账号，任务就会自行运行。\n\n等待中的任务在应用重启后仍保留，之后继续。",
        },
        shot: "tasks-all",
      },
      {
        title: { en: "Run several tasks at once", vi: "Chạy nhiều việc cùng lúc", zh: "同时运行多个任务" },
        body: {
          en: `One employee works on several tasks at the same time — as many as its account’s parallel-jobs setting allows (1–${S.concurrentMax}, ${S.concurrentDefault} by default; it is the same setting you see on the account’s card under Accounts). Tasks start in the order they were given; the rest wait and take a free place as soon as a task ends. Each task has its own conversation, so answers never mix. Two different employees work side by side and do not share places.`,
          vi: `Một nhân viên làm nhiều việc cùng lúc — nhiều nhất bằng số việc song song của tài khoản đang gắn (1–${S.concurrentMax}, mặc định ${S.concurrentDefault}; chính là thiết lập bạn thấy trên thẻ tài khoản ở Tài khoản). Việc bắt đầu theo đúng thứ tự giao; việc còn lại chờ và vào chỗ ngay khi một việc kết thúc. Mỗi việc ở một hội thoại riêng nên câu trả lời không lẫn sang nhau. Hai nhân viên khác nhau chạy song song và không dùng chung chỗ.`,
          zh: `一名员工可同时处理多个任务——数量以其账号的并行任务设置允许的为准（1–${S.concurrentMax}，默认 ${S.concurrentDefault}；这与你在“账号”下账号卡片上看到的设置相同）。任务按分配顺序开始；其余任务等待，一旦有任务结束就占用空位。每个任务都有自己的对话，因此回答永不混淆。两名不同员工并行工作，不共享位置。`,
        },
      },
      {
        title: { en: "Read the result", vi: "Đọc kết quả", zh: "阅读结果" },
        body: {
          en: "Click a task to open it. You see its code, the request, the result with any files Muse returned, and the task log: assigned, started (on which account), sent, answered or failed (with the reason), waiting for an account, account changed, cancelled, backed up.\n\nThe answer is shown as Muse wrote it. New-muse does not check facts — verify anything that matters before you use it.",
          vi: "Bấm vào một việc để mở. Bạn thấy mã việc, yêu cầu, kết quả cùng các tệp Muse trả về, và dòng việc: giao, bắt đầu (trên tài khoản nào), đã gửi, có trả lời hoặc lỗi (kèm lý do), chờ tài khoản, đổi tài khoản, huỷ, đã sao lưu.\n\nCâu trả lời hiện đúng như Muse viết. New-muse không kiểm chứng nội dung — hãy tự kiểm những gì quan trọng trước khi dùng.",
          zh: "点击任务将其打开。你会看到其代码、请求、结果及 Muse 返回的任何文件，以及任务日志：已分配、已开始（在哪个账号上）、已发送、已回答或失败（附原因）、等待账号、账号已变更、已取消、已备份。\n\n回答按 Muse 所写原样显示。New-muse 不核查事实——在使用任何重要内容之前请先验证。",
        },
        shot: "task-detail",
      },
      {
        title: { en: "Follow up, cancel or run again", vi: "Nhắn tiếp, huỷ hoặc chạy lại", zh: "后续跟进、取消或重新运行" },
        body: {
          en: `**Follow up** on a finished task sends a further message. It continues the same Muse conversation while the employee is still on the account that ran the task. If the employee has moved to another account, the earlier conversation does not move with it: the app opens a new conversation, sends along a short summary it builds itself (the original request and the latest answer, up to ${S.summaryMax.toLocaleString("en-US")} characters) and notes “Continued in a new conversation because the account changed” in the task log.\n\n**Cancel task** ends a queued or waiting task at once. For a task that is working, the app stops waiting and tells Muse to stop that turn; whatever Muse had done so far cannot be recovered.\n\n**Run again** sends the last message of a failed or cancelled task once more. The app never does this by itself.`,
          vi: `**Nhắn tiếp** ở một việc đã xong gửi thêm một lời nhắn. Lời nhắn tiếp tục đúng hội thoại Muse cũ khi nhân viên vẫn ở tài khoản đã chạy việc đó. Nếu nhân viên đã sang tài khoản khác thì hội thoại cũ không đi theo: app mở hội thoại mới, gửi kèm một phần tóm lược do app tự dựng (yêu cầu gốc và câu trả lời gần nhất, tối đa ${S.summaryMax.toLocaleString("vi-VN")} ký tự) và ghi “Tiếp tục ở hội thoại mới vì đã đổi tài khoản” vào dòng việc.\n\n**Huỷ việc** kết thúc ngay một việc đang chờ lượt hoặc chờ tài khoản. Với việc đang làm, app ngừng chờ và báo Muse dừng lượt đó; phần Muse đã làm tới đâu thì không lấy lại được.\n\n**Chạy lại** gửi lại đúng tin cuối của một việc bị lỗi hoặc đã huỷ. App không bao giờ tự làm việc này.`,
          zh: `已完成任务上的 **后续跟进** 会发送一条后续消息。只要员工仍在运行该任务的账号上，它就会继续同一个 Muse 对话。如果员工已转移到另一个账号，之前的对话不会随之转移：应用会打开一个新对话，附带它自行构建的简短摘要（原始请求和最新回答，最多 ${S.summaryMax.toLocaleString("en-US")} 个字符），并在任务日志中注明“因账号变更而在新对话中继续”。\n\n**取消任务** 会立即结束排队中或等待中的任务。对于正在工作的任务，应用会停止等待并告诉 Muse 停止该轮；Muse 截至当时已完成的内容无法恢复。\n\n**重新运行** 会再次发送失败或已取消任务的最后一条消息。应用永不自行这样做。`,
        },
      },
    ],
    success: {
      en: "The task shows Done with its code, and opening it shows Muse’s answer and any returned files.",
      vi: "Việc hiện Xong kèm mã việc; mở ra thấy câu trả lời của Muse và các tệp trả về nếu có.",
      zh: "任务显示已完成及其代码，打开它会显示 Muse 的回答和返回的任何文件。",
    },
    troubleshoot: [
      {
        q: { en: "The task says “Sent, but the result could not be retrieved”.", vi: "Việc báo “Đã gửi nhưng chưa lấy được kết quả”.", zh: "任务显示“已发送，但无法取回结果”。" },
        a: {
          en: "The message reached Muse but the app did not get the answer, so Muse may already have answered. Open that turn in Queue to fetch the result first. “Run again” sends the message once more and uses usage again; the app never resends by itself, not even after the account is switched.",
          vi: "Tin đã tới Muse nhưng app chưa lấy được câu trả lời, nên có thể Muse đã trả lời rồi. Hãy mở lượt đó trong Hàng chờ để lấy kết quả trước. “Chạy lại” sẽ gửi tin thêm một lần và tốn thêm lượt; app không bao giờ tự gửi lại, kể cả sau khi đổi tài khoản.",
          zh: "消息已到达 Muse，但应用未收到回答，因此 Muse 可能已经回答。先在队列中打开该轮以取回结果。“重新运行”会再次发送消息并再次使用用量；应用永不自行重发，即使切换账号后也不会。",
        },
      },
      {
        q: { en: "The task stays on “Waiting for an account”.", vi: "Việc cứ ở “Chờ tài khoản”.", zh: "任务一直停留在“等待账号”。" },
        a: {
          en: "Open the employee’s page to see why its account cannot be used. Sign the account in again under Accounts, or switch the employee to a loose account. The task then runs by itself; do not assign it a second time.",
          vi: "Mở trang nhân viên để xem vì sao tài khoản không dùng được. Đăng nhập lại tài khoản ở Tài khoản, hoặc đổi nhân viên sang một tài khoản rời. Việc sẽ tự chạy; đừng giao lại lần hai.",
          zh: "打开员工页面查看其账号为何无法使用。在“账号”下重新登录该账号，或将员工切换到未绑定账号。任务随后会自行运行；不要第二次分配它。",
        },
      },
      {
        q: { en: "Why can I not retry a task’s turn from Queue?", vi: "Vì sao không thử lại được lượt của một việc từ Hàng chờ?", zh: "为什么我不能从队列重试任务的一轮？" },
        a: {
          en: "A turn of a task always runs on its employee’s account and is sent again only from the task, with “Run again”. Queue’s Retry and Switch account are refused for such turns so nothing is sent twice behind the task’s back.",
          vi: "Lượt của một việc luôn chạy trên tài khoản của nhân viên và chỉ được gửi lại từ chính việc đó bằng “Chạy lại”. “Thử lại” và “Đổi tài khoản” của Hàng chờ bị từ chối với các lượt này để không có gì bị gửi hai lần sau lưng việc.",
          zh: "任务的一轮始终在员工账号上运行，只能从任务本身通过“重新运行”再次发送。队列的重试和切换账号对这类轮次会被拒绝，以免在任务不知情的情况下发送两次。",
        },
      },
      {
        q: { en: "An agent cannot see a task I assigned in the app.", vi: "Agent không thấy việc tôi giao trong app.", zh: "智能体看不到我在应用中分配的任务。" },
        a: {
          en: "Each API key sees only the tasks it assigned; a code that belongs to someone else looks like a code that does not exist. A key with the “Manage employees” scope, and the app itself, see every task.",
          vi: "Mỗi khoá API chỉ thấy việc do chính nó giao; mã việc của người khác trông giống hệt mã không tồn tại. Khoá có quyền “Quản lý nhân viên” và chính app thì thấy mọi việc.",
          zh: "每个 API 密钥只能看到它分配的任务；属于他人的代码看起来就像不存在的代码。具有“管理员工”权限范围的密钥，以及应用本身，可以看到每个任务。",
        },
      },
    ],
    related: ["employees", "switch-account", "queue", "cli", "employee-api"],
    appRoute: "/employees",
    updated: "2026-12-05",
  },
  {
    slug: "switch-account",
    chapter: "employees",
    order: 3,
    title: { en: "Switch an employee’s account", vi: "Đổi tài khoản cho nhân viên", zh: "切换员工的账号" },
    summary: {
      en: "Move an employee’s identity, memory and skills to another Muse account in seven checked steps, with Load on top or Clean, then load.",
      vi: "Chuyển danh tính, bộ nhớ và skill của nhân viên sang tài khoản Muse khác qua bảy bước có kiểm, theo cách Nạp thêm hoặc Làm sạch rồi nạp.",
      zh: "通过七个经核查的步骤，将员工的身份、记忆和技能转移到另一个 Muse 账号，可选择叠加加载或清理后加载。",
    },
    before: [
      RESEARCH,
      {
        en: "Switching accounts adds no usage. The employee simply continues on another account of yours, within that account’s own limit and Muse’s terms. It is for keeping one profile when an account is signed out or you reorganise your accounts.",
        vi: "Đổi tài khoản không cho thêm lượt. Nhân viên chỉ tiếp tục trên một tài khoản khác của bạn, trong hạn mức của chính tài khoản đó và theo điều khoản của Muse. Tính năng này để giữ một hồ sơ khi tài khoản bị thoát đăng nhập hoặc khi bạn sắp xếp lại tài khoản.",
        zh: "切换账号不会增加用量。员工只是在你的另一个账号上继续，受该账号自身的上限和 Muse 条款约束。它用于在账号退出登录或你重新整理账号时保留一份档案。",
      },
      {
        en: "You need a loose account as the target: signed in, ready, and attached to no employee.",
        vi: "Bạn cần một tài khoản rời làm đích: đã đăng nhập, sẵn sàng và chưa gắn nhân viên nào.",
        zh: "你需要一个未绑定账号作为目标：已登录、就绪且未绑定任何员工。",
      },
    ],
    steps: [
      {
        title: { en: "Open Switch account", vi: "Mở Đổi tài khoản", zh: "打开切换账号" },
        body: {
          en: "On the employee’s page click **Switch account** (or **Attach account** when the employee has none). Choose the **Target account** and how to load the profile:\n- **Load on top** (the default) — the employee’s profile is written to the target account; files already there that the profile does not have are kept.\n- **Clean, then load** — memory files and custom skills on the target account that the profile does not have are deleted first, then the profile is written.\n\nThe app reads the target account and shows a preview: how many files it will write, delete, find already matching and keep.",
          vi: "Ở trang nhân viên, bấm **Đổi tài khoản** (hoặc **Gắn tài khoản** khi nhân viên chưa có). Chọn **Tài khoản đích** và cách nạp hồ sơ:\n- **Nạp thêm** (mặc định) — hồ sơ của nhân viên được ghi lên tài khoản đích; tệp sẵn có ở đó mà hồ sơ không có thì giữ nguyên.\n- **Làm sạch rồi nạp** — tệp bộ nhớ và skill riêng đang có trên tài khoản đích mà hồ sơ không có sẽ bị xoá trước, rồi hồ sơ được ghi lên.\n\nApp đọc tài khoản đích và cho xem trước: sẽ ghi, xoá, thấy đã khớp và giữ lại bao nhiêu tệp.",
          zh: "在员工页面点击 **切换账号**（或当员工没有账号时点击 **绑定账号**）。选择 **目标账号** 和加载档案的方式：\n- **叠加加载**（默认）— 员工的档案写入目标账号；那里已有而档案中没有的文件会保留。\n- **清理后加载** — 先删除目标账号上档案中没有的记忆文件和自定义技能，然后写入档案。\n\n应用会读取目标账号并显示预览：将写入、删除、发现已匹配和保留多少文件。",
        },
        shot: "employee-swap",
      },
      {
        title: { en: "Know what “Clean, then load” removes", vi: "“Làm sạch rồi nạp” xoá những gì", zh: "了解“清理后加载”会移除什么" },
        body: {
          en: "It removes only profile files on the target account that the employee’s profile does not have: files under `memory/` and your own skills under `workspace/custom-skills/`. It does not touch `workspace/user/`, the `config/` files, the sign-in or the account’s connectors.\n\nIt does not delete the target account’s old Muse conversations — the app cannot. The confirmation says so and names the account and the number of files. To clear everything on an account, use the Reset button under Settings › Data controls in Muse itself.\n\nThe target account is always backed up before anything is written, so **Undo** can put those files back.",
          vi: "Chỉ xoá các tệp hồ sơ trên tài khoản đích mà hồ sơ của nhân viên không có: tệp trong `memory/` và skill riêng trong `workspace/custom-skills/`. Không đụng tới `workspace/user/`, các tệp `config/`, phiên đăng nhập hay connector của tài khoản.\n\nKhông xoá hội thoại Muse cũ của tài khoản đích — app không làm được việc đó. Hộp xác nhận ghi rõ điều này, kèm tên tài khoản và số tệp. Muốn xoá hết trên một tài khoản, dùng nút Reset trong Settings › Data controls của chính Muse.\n\nTài khoản đích luôn được sao lưu trước khi ghi bất cứ gì, nên **Hoàn tác** đưa lại được các tệp đó.",
          zh: "它仅移除目标账号上员工档案中没有的档案文件：`memory/` 下的文件和你在 `workspace/custom-skills/` 下的技能。它不触及 `workspace/user/`、`config/` 文件、登录信息或账号的连接器。\n\n它不会删除目标账号旧的 Muse 对话——应用做不到。确认信息会说明这一点，并指出账号和文件数量。要清除账号上的一切，请使用 Muse 本身“设置 › 数据控制”下的重置按钮。\n\n在写入任何内容之前，目标账号始终会先备份，因此 **撤销** 可以恢复那些文件。",
        },
      },
      {
        title: { en: "Let the seven steps finish", vi: "Chờ đủ bảy bước", zh: "让七个步骤完成" },
        body: {
          en: `Click **Start the change**. The app runs ${S.swapSteps} steps in order and shows each one:\n- **Back up the old account** — one last read of the profile, if the old account can still be reached.\n- **Back up the destination account** — if this cannot be saved, the change stops with nothing written.\n- **Plan the changes** — which files to write and, when cleaning, which to delete.\n- **Write files** — onto the target account.\n- **Read back and compare hashes** — every file is read again from Muse and must match.\n- **Attach the employee** — only now does the employee move.\n- **Record the history**.\n\nDo not quit the app while it runs. During the change none of the employee’s tasks is sent; they carry on afterwards.`,
          vi: `Bấm **Bắt đầu đổi**. App chạy ${S.swapSteps} bước theo thứ tự và hiện từng bước:\n- **Sao lưu tài khoản cũ** — đọc hồ sơ lần cuối, nếu còn nối được tới tài khoản cũ.\n- **Sao lưu tài khoản đích** — không lưu được thì dừng, chưa ghi gì.\n- **Lập kế hoạch** — tệp nào sẽ ghi và, khi làm sạch, tệp nào sẽ xoá.\n- **Ghi tệp** — lên tài khoản đích.\n- **Đọc lại và so băm** — từng tệp được đọc lại từ Muse và phải khớp.\n- **Gắn nhân viên** — tới lúc này nhân viên mới chuyển sang.\n- **Ghi lịch sử**.\n\nĐừng tắt app khi đang chạy. Trong lúc đổi, không việc nào của nhân viên được gửi; xong thì các việc chạy tiếp.`,
          zh: `点击 **开始变更**。应用按顺序运行 ${S.swapSteps} 个步骤并显示每一步：\n- **备份旧账号** — 如果仍能访问旧账号，最后读取一次档案。\n- **备份目标账号** — 如果无法保存，变更会停止且不写入任何内容。\n- **规划变更** — 哪些文件要写入，清理时哪些要删除。\n- **写入文件** — 写入目标账号。\n- **读回并比对哈希** — 每个文件都从 Muse 再次读取且必须匹配。\n- **绑定员工** — 只有到此时员工才转移。\n- **记录历史**。\n\n运行期间不要退出应用。变更期间员工的任务都不会发送；之后它们会继续。`,
        },
      },
      {
        title: { en: "If it stops: Retry or Undo", vi: "Nếu dừng giữa chừng: Thử lại hoặc Hoàn tác", zh: "如果停止：重试或撤销" },
        body: {
          en: "When a step fails — for example a file does not match after it is read back — the employee stays on its old account and the app names the step and the file. **Retry** plans again, then writes and reads back in the same order. **Undo** returns the target account to how it was before loading and checks it; the employee stays where it was.",
          vi: "Khi một bước hỏng — ví dụ một tệp đọc lại không khớp — nhân viên vẫn ở tài khoản cũ và app nêu đúng bước, đúng tệp. **Thử lại** lập lại kế hoạch, rồi ghi và đọc lại theo đúng thứ tự. **Hoàn tác** đưa tài khoản đích về như trước khi nạp và kiểm lại; nhân viên ở nguyên chỗ cũ.",
          zh: "当某个步骤失败时——例如文件读回后不匹配——员工仍留在旧账号上，应用会指出步骤和文件。**重试** 会重新规划，然后按相同顺序写入并读回。**撤销** 会将目标账号恢复到加载前的状态并核查；员工留在原处。",
        },
      },
      {
        title: { en: "Check the history", vi: "Xem lịch sử", zh: "查看历史" },
        body: {
          en: "**Account change history** on the employee’s page lists every change: when, from which account to which, the way it was loaded, why (by hand, signed out, or out of usage), how many files were written, deleted and already matching, and the result.\n\nThe old account becomes a loose account and its files are left as they were.",
          vi: "**Lịch sử đổi tài khoản** ở trang nhân viên liệt kê mọi lần đổi: lúc nào, từ tài khoản nào sang tài khoản nào, cách nạp, lý do (tự tay, thoát đăng nhập hoặc hết lượt), số tệp đã ghi, đã xoá, đã khớp và kết quả.\n\nTài khoản cũ trở thành tài khoản rời, tệp trên đó giữ nguyên như cũ.",
          zh: "员工页面上的 **账号变更历史** 列出每次变更：何时、从哪个账号到哪个账号、加载方式、原因（手动、已退出登录或用量用完）、写入、删除和已匹配的文件数量，以及结果。\n\n旧账号变为未绑定账号，其文件保持原样。",
        },
        shot: "employee-swap-history",
      },
      {
        title: { en: "What happens to open tasks", vi: "Việc đang mở sẽ ra sao", zh: "未完成任务会怎样" },
        body: {
          en: "Tasks that are queued or waiting for an account run on the new account once the change is done. A follow-up on an older task opens a new conversation with a short summary, because the earlier conversation stays on the old account — see [Assign tasks and task codes](/docs/tasks-and-codes).\n\nA turn that had already been sent and has no result is never sent again by the app, on the old account or the new one. Only you decide that, with **Run again**.",
          vi: "Việc đang chờ lượt hoặc chờ tài khoản sẽ chạy trên tài khoản mới sau khi đổi xong. Lời nhắn tiếp ở một việc cũ sẽ mở hội thoại mới kèm phần tóm lược, vì hội thoại trước ở lại tài khoản cũ — xem [Giao việc và mã việc](/docs/tasks-and-codes).\n\nLượt đã gửi mà chưa có kết quả thì app không bao giờ tự gửi lại, dù ở tài khoản cũ hay mới. Chỉ bạn quyết định việc đó bằng **Chạy lại**.",
          zh: "排队中或等待账号的任务在变更完成后会在新账号上运行。旧任务的后续跟进会打开一个带简短摘要的新对话，因为之前的对话留在旧账号上——见 [分配任务和任务代码](/docs/tasks-and-codes)。\n\n已经发送且没有结果的一轮，应用永不再次发送，无论在旧账号还是新账号。只有你通过 **重新运行** 决定。",
        },
      },
      {
        title: { en: "Optional: replace the account automatically", vi: "Tuỳ chọn: tự thay tài khoản", zh: "可选：自动替换账号" },
        body: {
          en: "In the employee’s settings, **Replace the account automatically** is off by default. Turned on, it acts in two cases only: the account must sign in again, or it has run out of usage. The app then picks a loose account — ready, attached to no one, with usage left, the longest-rested first — and runs the same seven steps in the way set for that employee. With no loose account, the employee shows **Needs an account** and you are told.\n\nAn account that is locked or under a security check is never replaced automatically; it needs you. Left off, the employee’s page simply offers a **Switch to …** button in those two cases.",
          vi: "Trong phần thiết lập của nhân viên, **Tự thay tài khoản** mặc định tắt. Khi bật, nó chỉ chạy trong hai trường hợp: tài khoản phải đăng nhập lại, hoặc đã hết lượt. Khi đó app chọn một tài khoản rời — sẵn sàng, chưa gắn ai, còn lượt, tài khoản nghỉ lâu nhất trước — và chạy đúng bảy bước theo cách nạp đã đặt cho nhân viên đó. Không còn tài khoản rời thì nhân viên hiện **Cần tài khoản** và bạn được báo.\n\nTài khoản bị khoá hoặc bị kiểm tra bảo mật không bao giờ được tự thay; nó cần bạn xử lý. Để tắt thì trang nhân viên chỉ hiện nút **Đổi sang …** trong hai trường hợp trên.",
          zh: "在员工设置中，**自动替换账号** 默认关闭。开启后，它仅在两种情况下起作用：账号需要重新登录，或用量已用完。应用随后挑选一个未绑定账号——就绪、未绑定任何人、仍有可用量，休息时间最长的优先——并按为该员工设置的方式运行相同的七个步骤。没有未绑定账号时，员工显示 **需要账号**，你会收到通知。\n\n被锁定或处于安全检查下的账号永不自动替换；它需要你处理。保持关闭时，员工页面只会在这两种情况下提供 **切换到 …** 按钮。",
        },
      },
      {
        title: { en: "Accounts that work for an employee", vi: "Tài khoản đang làm cho nhân viên", zh: "为员工工作的账号" },
        body: {
          en: "Under **Accounts**, a card shows which employee an account works for. Such an account takes no automatic image or video work unless you tick **Still use for images/video**, and never takes an automatic Q&A question — a question landing there would be answered with the employee’s identity and could change its memory. Choosing the account by name still works. Loose accounts stay in the rotation as before.",
          vi: "Ở **Tài khoản**, thẻ tài khoản cho biết nó đang làm cho nhân viên nào. Tài khoản như vậy không nhận việc tạo ảnh/video tự động trừ khi bạn tích **Vẫn dùng để tạo ảnh/video**, và không bao giờ nhận câu Hỏi đáp tự động — câu hỏi rơi vào đó sẽ được trả lời bằng danh tính của nhân viên và có thể làm đổi bộ nhớ của nó. Chọn đích danh tài khoản thì vẫn chạy. Tài khoản rời vẫn ở trong vòng xoay như trước.",
          zh: "在 **账号** 下，卡片会显示账号为哪名员工工作。此类账号不会接受自动图片或视频工作，除非你勾选 **仍用于图片/视频**，且永不接受自动问答问题——落到那里的提问会以员工的身份回答，并可能改变其记忆。按名称选择账号仍然有效。未绑定账号仍如以前一样留在轮换中。",
        },
        shot: "accounts-employee",
      },
    ],
    success: {
      en: "The employee’s page shows the new account, and Account change history has a new line with the files written and a successful result.",
      vi: "Trang nhân viên hiện tài khoản mới, và Lịch sử đổi tài khoản có thêm một dòng ghi số tệp đã ghi cùng kết quả thành công.",
      zh: "员工页面显示新账号，账号变更历史中新增一行，记录写入的文件和成功结果。",
    },
    troubleshoot: [
      {
        q: { en: "Why is the change refused?", vi: "Vì sao bị từ chối đổi?", zh: "为什么变更被拒绝？" },
        a: {
          en: "The app refuses, with the reason, when the target already belongs to another employee, the target is not ready, the employee has a task that is working right now, or another change or backup of the same employee is running. Wait for the task to end, or cancel it, then try again.",
          vi: "App từ chối kèm lý do khi tài khoản đích đã thuộc nhân viên khác, đích chưa sẵn sàng, nhân viên đang có việc chạy ngay lúc đó, hoặc đang có một lần đổi hay sao lưu khác của chính nhân viên này. Chờ việc xong hoặc huỷ nó rồi thử lại.",
          zh: "当目标已属于另一名员工、目标未就绪、员工当前有正在工作的任务，或同一员工的另一次变更或备份正在运行时，应用会拒绝并说明原因。等待任务结束，或取消它，然后重试。",
        },
      },
      {
        q: { en: "Do the old conversations move to the new account?", vi: "Hội thoại cũ có sang tài khoản mới không?", zh: "旧对话会转移到新账号吗？" },
        a: {
          en: "No. Muse keeps conversations with the account that had them. What moves is the profile: identity, memory and skills. A follow-up after the change starts a new conversation with a short summary of the task.",
          vi: "Không. Muse giữ hội thoại ở đúng tài khoản đã tạo ra nó. Thứ được chuyển là hồ sơ: danh tính, bộ nhớ và skill. Lời nhắn tiếp sau khi đổi sẽ bắt đầu hội thoại mới kèm phần tóm lược của việc.",
          zh: "不会。Muse 将对话保留在拥有它们的账号上。转移的是档案：身份、记忆和技能。变更后的后续跟进会以任务的简短摘要开始新对话。",
        },
      },
      {
        q: { en: "The old account could not be read. What was loaded?", vi: "Không đọc được tài khoản cũ. App đã nạp gì?", zh: "无法读取旧账号。加载了什么？" },
        a: {
          en: "The latest backup on your computer. The app tells you how old that backup is, so you know whether recent memory changes on the old account are missing.",
          vi: "Bản sao lưu gần nhất ở máy bạn. App báo bản đó cách đây bao lâu để bạn biết có thiếu thay đổi bộ nhớ gần đây trên tài khoản cũ hay không.",
          zh: "你电脑上的最新备份。应用会告诉你该备份有多久，以便你知道旧账号上近期的记忆更改是否缺失。",
        },
      },
      {
        q: { en: "Does switching give the employee more usage?", vi: "Đổi tài khoản có cho nhân viên thêm lượt không?", zh: "切换会给员工更多用量吗？" },
        a: {
          en: "No. Each Muse account has its own limit set by Muse, and New-muse changes none of them. Use only accounts that are yours and follow Muse’s terms.",
          vi: "Không. Mỗi tài khoản Muse có hạn mức riêng do Muse đặt, và New-muse không thay đổi hạn mức nào. Chỉ dùng tài khoản của chính bạn và tuân theo điều khoản của Muse.",
          zh: "不会。每个 Muse 账号都有 Muse 设定的自身上限，New-muse 不改变其中任何一个。仅使用属于你自己的账号，并遵守 Muse 的条款。",
        },
      },
    ],
    related: ["employees", "tasks-and-codes", "accounts-and-limits", "employee-api"],
    appRoute: "/employees",
    updated: "2026-12-05",
  },
  {
    slug: "cli",
    chapter: "employees",
    order: 4,
    advanced: true,
    title: { en: "The new-muse command line", vi: "Dòng lệnh new-muse", zh: "new-muse 命令行" },
    summary: {
      en: "Use the new-muse command in a terminal to list employees, assign a task, wait for its answer and read files, from scripts or AI agents.",
      vi: "Dùng lệnh new-muse trong cửa sổ dòng lệnh để xem nhân viên, giao việc, chờ câu trả lời và đọc tệp, từ script hoặc AI agent.",
      zh: "在终端中使用 new-muse 命令列出员工、分配任务、等待其回答并读取文件，可从脚本或 AI 智能体使用。",
    },
    before: [
      RESEARCH,
      {
        en: `${FACTS.productName} must be open: the command talks to the app’s API on this computer (\`${S.cliDefaultUrl}\` by default). It works the same on Windows and Linux.`,
        vi: `${FACTS.productName} phải đang mở: lệnh nói chuyện với API của app trên chính máy này (mặc định \`${S.cliDefaultUrl}\`). Trên Windows và Linux dùng giống nhau.`,
        zh: `${FACTS.productName} 必须处于打开状态：该命令与这台电脑上应用的 API 通信（默认 \`${S.cliDefaultUrl}\`）。它在 Windows 和 Linux 上工作方式相同。`,
      },
      {
        en: "You need an API key. See [API keys](/docs/api-keys). A key that may create is enough to assign tasks; profile and account commands need a “Manage employees” key.",
        vi: "Bạn cần một khoá API. Xem [Khoá API](/docs/api-keys). Khoá có quyền tạo là đủ để giao việc; các lệnh về hồ sơ và tài khoản cần khoá “Quản lý nhân viên”.",
        zh: "你需要一个 API 密钥。见 [API 密钥](/docs/api-keys)。具有创建权限的密钥足以分配任务；档案和账号命令需要“管理员工”密钥。",
      },
    ],
    steps: [
      {
        title: { en: "Open a terminal", vi: "Mở cửa sổ dòng lệnh", zh: "打开终端" },
        body: {
          en: `The command comes with the app; you do not install Node.js or anything else.\n- **Windows** — the standard install adds \`new-muse\` to your PATH. Open a new PowerShell or Command Prompt window after installing.\n- **Linux** — \`./install.sh\` puts \`new-muse\` in \`${FACTS.linux.cliDir}\`. Without installing, run \`bin/new-muse\` inside the New-muse folder.\n\nType \`new-muse --help\` to see every command. Add \`--lang vi\` for Vietnamese.`,
          vi: `Lệnh đi kèm app; bạn không phải cài Node.js hay thứ gì khác.\n- **Windows** — bản cài chuẩn thêm \`new-muse\` vào PATH. Mở một cửa sổ PowerShell hoặc Command Prompt mới sau khi cài.\n- **Linux** — \`./install.sh\` đặt \`new-muse\` vào \`${FACTS.linux.cliDir}\`. Không cài thì chạy \`bin/new-muse\` trong thư mục New-muse.\n\nGõ \`new-muse --help\` để xem mọi lệnh. Thêm \`--lang vi\` để đọc bằng tiếng Việt.`,
          zh: `该命令随应用提供；你无需安装 Node.js 或其他任何东西。\n- **Windows** — 标准安装会将 \`new-muse\` 添加到你的 PATH。安装后打开一个新的 PowerShell 或命令提示符窗口。\n- **Linux** — \`./install.sh\` 将 \`new-muse\` 放入 \`${FACTS.linux.cliDir}\`。不安装时，在 New-muse 文件夹内运行 \`bin/new-muse\`。\n\n输入 \`new-muse --help\` 查看每个命令。添加 \`--lang vi\` 可使用越南语。`,
        },
        code: { lang: "bash", text: "new-muse --help" },
      },
      {
        title: { en: "Save your key once", vi: "Lưu khoá một lần", zh: "保存你的密钥一次" },
        body: {
          en: `Create the key in **Settings › API & agent** and choose its permission there; the picture shows the “Manage employees” choice. Then run \`new-muse login\` and paste the key when asked; it is not shown while you paste and is never printed afterwards. The address and key are saved for your user only.\n\nScripts and agents can instead set the environment variables \`${S.cliEnvKey}\` and, for another address, \`${S.cliEnvUrl}\`. \`new-muse logout\` forgets the saved key.`,
          vi: `Tạo khoá ở **Cài đặt › API & agent** và chọn quyền của khoá ngay tại đó; hình minh hoạ đang chọn quyền “Quản lý nhân viên”. Sau đó chạy \`new-muse login\` rồi dán khoá khi được hỏi; khoá không hiện lúc dán và không bao giờ được in ra sau đó. Địa chỉ và khoá chỉ lưu cho riêng người dùng của bạn.\n\nScript và agent có thể đặt biến môi trường \`${S.cliEnvKey}\` và, khi dùng địa chỉ khác, \`${S.cliEnvUrl}\`. \`new-muse logout\` xoá khoá đã lưu.`,
          zh: `在 **设置 › API & agent** 中创建密钥并在那里选择其权限；图片显示的是“管理员工”选项。然后运行 \`new-muse login\` 并在提示时粘贴密钥；粘贴时它不会显示，之后也永不打印。地址和密钥仅为你的用户保存。\n\n脚本和智能体可改为设置环境变量 \`${S.cliEnvKey}\`，以及用于其他地址的 \`${S.cliEnvUrl}\`。\`new-muse logout\` 会忘记已保存的密钥。`,
        },
        code: { lang: "bash", text: "new-muse login\nnew-muse status" },
        shot: "settings-api-staff",
      },
      {
        title: { en: "Look around", vi: "Xem tình hình", zh: "查看情况" },
        body: {
          en: "`status` shows the app, the key in use, the accounts and the employees at a glance. `employees` lists employees with their handle and status; `employee <name>` shows one. `tasks` lists tasks, newest first — filter with `--employee` or `--status`. `task <code>` shows one task with its messages, answers, files and log.\n\nWherever a command takes `<name>`, use the employee’s handle, its id or its exact name.",
          vi: "`status` cho thấy app, khoá đang dùng, tài khoản và nhân viên trong một màn. `employees` liệt kê nhân viên kèm tên gọi và trạng thái; `employee <tên>` xem một người. `tasks` liệt kê việc, mới nhất trước — lọc bằng `--employee` hoặc `--status`. `task <mã>` xem một việc cùng lời nhắn, câu trả lời, tệp và dòng việc.\n\nChỗ nào lệnh cần `<tên>`, dùng tên gọi của nhân viên, id hoặc đúng tên đầy đủ.",
          zh: "`status` 一览显示应用、正在使用的密钥、账号和员工。`employees` 列出员工及其标识名和状态；`employee <名称>` 显示一名员工。`tasks` 列出任务，最新在前——用 `--employee` 或 `--status` 筛选。`task <代码>` 显示一个任务及其消息、回答、文件和日志。\n\n命令接受 `<名称>` 的任何地方，使用员工的标识名、其 id 或确切姓名。",
        },
        code: { lang: "bash", text: `new-muse employees\nnew-muse tasks --employee ${S.sampleHandle} --status running\nnew-muse task ${S.taskCodeExample}` },
      },
      {
        title: { en: "Assign a task and wait", vi: "Giao việc và chờ", zh: "分配任务并等待" },
        body: {
          en: "`assign` gives the employee a task and prints its code. With `--wait` it stays until the task ends and prints the answer. `--request-id` makes a repeated assign safe: the same id returns the same task, never a second one — use it in any script that may run twice.\n\n`wait <code>` waits for a task you assigned earlier; `--timeout <seconds>` gives up waiting after that long while the task keeps running (exit code 4). Ctrl+C stops the waiting, not the task. Write `-` as the task to read it from standard input.",
          vi: "`assign` giao việc cho nhân viên và in mã việc. Thêm `--wait` thì lệnh ở lại tới khi việc kết thúc rồi in câu trả lời. `--request-id` giúp giao lại an toàn: cùng id thì nhận lại đúng việc đó, không tạo việc thứ hai — hãy dùng trong mọi script có thể chạy hai lần.\n\n`wait <mã>` chờ một việc đã giao trước đó; `--timeout <giây>` thôi chờ sau khoảng đó trong khi việc vẫn chạy (mã thoát 4). Ctrl+C thôi chờ, việc vẫn chạy. Viết `-` ở chỗ nội dung việc để đọc từ đầu vào chuẩn.",
          zh: "`assign` 给员工分配任务并打印其代码。带 `--wait` 时，它会停留到任务结束并打印回答。`--request-id` 使重复分配安全：相同的 id 返回相同的任务，永不产生第二个——在任何可能运行两次的脚本中使用它。\n\n`wait <代码>` 等待你先前分配的任务；`--timeout <秒>` 在该时长后放弃等待，而任务继续运行（退出代码 4）。Ctrl+C 停止等待，而不是任务。将 `-` 写为任务内容可从标准输入读取它。",
        },
        code: {
          lang: "bash",
          text: `new-muse assign ${S.sampleHandle} "Write three opening lines for the launch video" --request-id launch-01 --wait\nnew-muse wait ${S.taskCodeExample} --timeout 300`,
        },
      },
      {
        title: { en: "Follow up, cancel, run again", vi: "Nhắn tiếp, huỷ, chạy lại", zh: "后续跟进、取消、重新运行" },
        body: {
          en: "`reply <code> \"<message>\"` sends a follow-up, `cancel <code>` cancels, and `rerun <code>` sends the last message of a failed or cancelled task again. `reply` and `rerun` also take `--wait`.\n\nNothing is resent on its own. If a task failed after its message had already reached Muse, read `task <code>` first: `rerun` sends the message once more and uses the account’s usage again.",
          vi: "`reply <mã> \"<lời>\"` nhắn tiếp, `cancel <mã>` huỷ, còn `rerun <mã>` gửi lại lời nhắn cuối của một việc đã lỗi hoặc đã huỷ. `reply` và `rerun` cũng nhận `--wait`.\n\nKhông có gì tự gửi lại. Nếu một việc lỗi sau khi tin đã tới Muse, hãy đọc `task <mã>` trước: `rerun` gửi tin thêm một lần và tốn thêm lượt của tài khoản.",
          zh: "`reply <代码> \"<消息>\"` 发送后续消息，`cancel <代码>` 取消，`rerun <代码>` 再次发送失败或已取消任务的最后一条消息。`reply` 和 `rerun` 也接受 `--wait`。\n\n什么都不会自行重发。如果任务在消息已到达 Muse 后失败，先阅读 `task <代码>`：`rerun` 会再次发送消息并再次使用账号用量。",
        },
        code: { lang: "bash", text: `new-muse reply ${S.taskCodeExample} "Make the second line shorter" --wait\nnew-muse cancel ${S.taskCodeExample}` },
      },
      {
        title: { en: "Work with the profile", vi: "Làm việc với hồ sơ", zh: "使用档案" },
        body: {
          en: "These need a “Manage employees” key:\n- `sync <name>` backs up the employee’s files from its account now.\n- `files <name>` lists the profile files; `cat <name> <path>` prints one.\n- `export <name> -o <file>` saves the profile as a ZIP; `import <file>` creates an employee from one.\n- `accounts` lists the Muse accounts and who they work for.\n- `swap <name> --to <account>` moves the employee to another account. It loads on top unless you add `--clean`; see [Switch an employee’s account](/docs/switch-account). It exits with code 3 if the change did not finish.",
          vi: "Các lệnh này cần khoá “Quản lý nhân viên”:\n- `sync <tên>` sao lưu ngay các tệp của nhân viên từ tài khoản.\n- `files <tên>` liệt kê tệp hồ sơ; `cat <tên> <đường dẫn>` in một tệp.\n- `export <tên> -o <tệp>` lưu hồ sơ thành ZIP; `import <tệp>` tạo nhân viên từ một gói ZIP.\n- `accounts` liệt kê các tài khoản Muse và đang làm cho ai.\n- `swap <tên> --to <tài khoản>` chuyển nhân viên sang tài khoản khác. Mặc định là nạp thêm, trừ khi bạn thêm `--clean`; xem [Đổi tài khoản cho nhân viên](/docs/switch-account). Lệnh thoát với mã 3 nếu lần đổi chưa xong.",
          zh: "这些需要“管理员工”密钥：\n- `sync <名称>` 立即从员工账号备份其文件。\n- `files <名称>` 列出档案文件；`cat <名称> <路径>` 打印其中一个。\n- `export <名称> -o <文件>` 将档案保存为 ZIP；`import <文件>` 从 ZIP 创建员工。\n- `accounts` 列出 Muse 账号及它们为谁工作。\n- `swap <名称> --to <账号>` 将员工转移到另一个账号。它默认叠加加载，除非你添加 `--clean`；见 [切换员工的账号](/docs/switch-account)。如果变更未完成，它以代码 3 退出。",
        },
        code: { lang: "bash", text: `new-muse cat ${S.sampleHandle} IDENTITY.md\nnew-muse export ${S.sampleHandle} -o ${S.sampleHandle}.zip` },
      },
      {
        title: { en: "Use it from scripts and agents", vi: "Dùng từ script và agent", zh: "从脚本和智能体使用" },
        body: {
          en: "Add `--json` to print exactly what the app answered, as JSON on standard output. Check the exit code:\n- `0` — done.\n- `1` — wrong use, or the app refused the request.\n- `2` — the app could not be reached or failed.\n- `3` — the task (or the account change) ended unsuccessfully.\n- `4` — `--timeout` ran out; the task is still going.\n\nAn AI agent that can run commands can use this instead of MCP. For the same operations over HTTP or MCP, see [Employees over REST and MCP](/docs/employee-api).",
          vi: "Thêm `--json` để in đúng những gì app trả lời, dạng JSON ở đầu ra chuẩn. Kiểm mã thoát:\n- `0` — xong.\n- `1` — dùng sai, hoặc app từ chối yêu cầu.\n- `2` — không nối được tới app hoặc app gặp lỗi.\n- `3` — việc (hoặc lần đổi tài khoản) kết thúc không thành công.\n- `4` — hết `--timeout`; việc vẫn đang chạy.\n\nAI agent chạy được lệnh có thể dùng cách này thay cho MCP. Cùng các thao tác đó qua HTTP hoặc MCP, xem [Nhân viên qua REST và MCP](/docs/employee-api).",
          zh: "添加 `--json` 可在标准输出上以 JSON 形式准确打印应用的回答。检查退出代码：\n- `0` — 完成。\n- `1` — 使用错误，或应用拒绝了请求。\n- `2` — 无法访问应用或应用失败。\n- `3` — 任务（或账号变更）未成功结束。\n- `4` — `--timeout` 已用完；任务仍在进行。\n\n能运行命令的 AI 智能体可用此代替 MCP。有关通过 HTTP 或 MCP 的相同操作，见 [通过 REST 和 MCP 使用员工](/docs/employee-api)。",
        },
        code: { lang: "bash", text: `new-muse assign ${S.sampleHandle} "Summarise this week" --request-id weekly-49 --wait --timeout 600 --json` },
      },
    ],
    success: {
      en: "new-muse status prints the app version and your employees, and new-muse assign … --wait prints a task code followed by Muse’s answer.",
      vi: "new-muse status in ra phiên bản app và các nhân viên của bạn, còn new-muse assign … --wait in mã việc rồi tới câu trả lời của Muse.",
      zh: "new-muse status 打印应用版本和你的员工，new-muse assign … --wait 打印任务代码，随后是 Muse 的回答。",
    },
    troubleshoot: [
      {
        q: { en: "“new-muse” is not recognised as a command.", vi: "Máy báo không nhận ra lệnh “new-muse”.", zh: "“new-muse”未被识别为命令。" },
        a: {
          en: "On Windows, open a new terminal window: PATH is read when the window opens. A custom install folder does not change PATH; run bin\\new-muse.cmd from that folder. On Linux, make sure ~/.local/bin is on your PATH or run bin/new-muse from the New-muse folder.",
          vi: "Trên Windows, mở một cửa sổ dòng lệnh mới: PATH chỉ được đọc lúc mở cửa sổ. Thư mục cài tuỳ chọn không đổi PATH; hãy chạy bin\\new-muse.cmd trong thư mục đó. Trên Linux, kiểm ~/.local/bin đã có trong PATH hoặc chạy bin/new-muse trong thư mục New-muse.",
          zh: "在 Windows 上，打开一个新的终端窗口：PATH 在窗口打开时读取。自定义安装文件夹不会改变 PATH；从该文件夹运行 bin\\new-muse.cmd。在 Linux 上，确保 ~/.local/bin 在你的 PATH 中，或从 New-muse 文件夹运行 bin/new-muse。",
        },
      },
      {
        q: { en: "It exits with code 2 and says the app could not be reached.", vi: "Lệnh thoát với mã 2 và báo không nối được tới app.", zh: "它以代码 2 退出并表示无法访问应用。" },
        a: {
          en: "Open New-muse and check that the API is on under Settings › API & agent. If you changed the port, pass --url or run new-muse login --url with the address shown there.",
          vi: "Mở New-muse và kiểm API đang bật ở Cài đặt › API & agent. Nếu bạn đã đổi cổng, truyền --url hoặc chạy new-muse login --url với địa chỉ hiện ở đó.",
          zh: "打开 New-muse 并检查“设置 › API & agent”下的 API 是否开启。如果你更改了端口，传入 --url 或使用那里显示的地址运行 new-muse login --url。",
        },
      },
      {
        q: { en: "A profile command says the key may not manage employees.", vi: "Lệnh về hồ sơ báo khoá không có quyền quản lý nhân viên.", zh: "档案命令表示密钥无权管理员工。" },
        a: {
          en: "sync, files, cat, export, import, accounts and swap need a key with the “Manage employees” scope. Create one under Settings › API & agent and run new-muse login again. Give that scope only to tools you trust as yourself.",
          vi: "sync, files, cat, export, import, accounts và swap cần khoá có quyền “Quản lý nhân viên”. Tạo khoá ở Cài đặt › API & agent rồi chạy lại new-muse login. Chỉ cấp quyền đó cho công cụ bạn tin như chính mình.",
          zh: "sync、files、cat、export、import、accounts 和 swap 需要具有“管理员工”权限范围的密钥。在“设置 › API & agent”下创建一个，并再次运行 new-muse login。仅将该权限范围给予你像信任自己一样信任的工具。",
        },
      },
      {
        q: { en: "task says the code does not exist, but I see it in the app.", vi: "task báo mã việc không tồn tại, nhưng tôi thấy nó trong app.", zh: "task 表示代码不存在，但我在应用中能看到它。" },
        a: {
          en: "A key sees only the tasks it assigned. A task assigned in the app or by another key looks like a code that does not exist, unless your key has the “Manage employees” scope.",
          vi: "Mỗi khoá chỉ thấy việc do chính nó giao. Việc giao trong app hoặc bằng khoá khác trông như mã không tồn tại, trừ khi khoá của bạn có quyền “Quản lý nhân viên”.",
          zh: "密钥只能看到它分配的任务。在应用中或由另一个密钥分配的任务看起来就像不存在的代码，除非你的密钥具有“管理员工”权限范围。",
        },
      },
    ],
    related: ["tasks-and-codes", "employee-api", "api-keys", "install-linux"],
    appRoute: "/employees",
    updated: "2026-12-05",
  },
];
