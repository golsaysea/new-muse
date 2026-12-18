import type { DocArticle } from "../types";
import { FACTS } from "../facts";

export const DOCS_START: DocArticle[] = [
  {
    slug: "what-is-new-muse",
    chapter: "start",
    order: 1,
    title: {
      en: `What is ${FACTS.productName}?`,
      vi: `${FACTS.productName} là gì?`,
      zh: `${FACTS.productName} 是什么？`,
    },
    summary: {
      en: "What New-muse is: AI employees on your own Muse accounts, plus images, videos and answers for you and your AI agents, and what that means for usage limits.",
      vi: "New-muse là gì: nhân viên AI trên chính tài khoản Muse của bạn, cùng ảnh, video và câu trả lời cho bạn và AI agent, kèm điều cần biết về hạn mức.",
      zh: "New-muse 是什么：在你自己的 Muse 账号上运行的 AI 员工，以及为你和你的 AI 智能体生成的图片、视频和答复，还有这对使用额度意味着什么。",
    },
    before: [
      {
        en: "Have access to a Windows PC. A Linux build also exists and is experimental.",
        vi: "Bạn có máy tính Windows để sử dụng app. Có thêm bản Linux, hiện là bản thử nghiệm.",
        zh: "你有一台可用的 Windows 电脑。另有 Linux 版本，目前为实验版。",
      },
      {
        en: "Have your own Muse account if you want to create results.",
        vi: "Bạn có tài khoản Muse riêng nếu muốn tạo kết quả.",
        zh: "如果你想生成内容，需要有自己的 Muse 账号。",
      },
    ],
    steps: [
      {
        title: {
          en: "1. Understand what the app does",
          vi: "1. Hiểu app làm gì",
          zh: "1. 了解这个应用做什么",
        },
        body: {
          en: `${FACTS.productName} is a free, open-source desktop app that runs on your computer and works with your own Muse accounts. It does two jobs. It turns each account into a named AI employee with its own identity, memory and skills, which you brief with tasks. And it lets you or your AI agents make images, short videos and answers with Muse, through Studio, MCP or REST.\n\nIt is not a new AI model and is not affiliated with Meta: Muse does the thinking under your account. The app itself is free; images, videos and every answer an employee gives use your Muse account's usage limit.`,
          vi: `${FACTS.productName} là app máy tính miễn phí, mã nguồn mở, chạy trên máy của bạn và dùng các tài khoản Muse của chính bạn. App làm hai việc. Một là biến mỗi tài khoản thành một nhân viên AI có tên, có danh tính, trí nhớ và kỹ năng riêng để bạn giao việc. Hai là để bạn hoặc AI agent tạo ảnh, video ngắn và câu trả lời bằng Muse, qua Studio, MCP hay REST.\n\nĐây không phải mô hình AI mới và không có liên kết với Meta: phần suy nghĩ do Muse đảm nhận bằng tài khoản của bạn. App miễn phí; ảnh, video và mỗi câu trả lời của nhân viên đều dùng hạn mức của tài khoản Muse.`,
          zh: `${FACTS.productName} 是一个免费、开源的桌面应用，运行在你的电脑上，使用你自己的 Muse 账号。它做两件事。一是把每个账号变成一名有名字的 AI 员工，拥有自己的身份、记忆和技能，你可以给它派任务。二是让你或你的 AI 智能体通过工作室、MCP 或 REST 用 Muse 生成图片、短视频和答复。\n\n它不是一个新的 AI 模型，也与 Meta 无关联：思考由 Muse 在你的账号下完成。应用本身免费；图片、视频以及员工给出的每条答复都会消耗你的 Muse 账号使用额度。`,
        },
      },
      {
        title: {
          en: "2. Meet the AI employees",
          vi: "2. Làm quen với nhân viên AI",
          zh: "2. 认识 AI 员工",
        },
        body: {
          en: "An employee is a lasting profile — Identity, Soul, Memory and skills — that works on one of your Muse accounts at a time. You give it work in plain words; each piece of work gets a task code, and the answer and any returned files are saved with it. When an account is signed out, you can move the employee to another of your Muse accounts and keep its profile; old conversations and the usage limit stay with the old account.\n\nRead [Muse employees](/docs/employees), then [tasks and task codes](/docs/tasks-and-codes) and [switching the account](/docs/switch-account).",
          vi: "Nhân viên là một hồ sơ bền — Danh tính, Linh hồn, Trí nhớ và kỹ năng — làm việc trên một tài khoản Muse của bạn tại một thời điểm. Bạn giao việc bằng lời thường; mỗi việc có một mã việc, câu trả lời và các tệp trả về được lưu cùng việc đó. Khi một tài khoản bị đăng xuất, bạn chuyển nhân viên sang một tài khoản Muse khác của mình và giữ nguyên hồ sơ; hội thoại cũ và hạn mức ở lại tài khoản cũ.\n\nHãy đọc [nhân viên Muse](/docs/employees), rồi [việc và mã việc](/docs/tasks-and-codes) và [đổi tài khoản](/docs/switch-account).",
          zh: "员工是一份持久档案——身份、灵魂、记忆和技能——同一时间在一个 Muse 账号上工作。你用日常语言给它派活；每件工作都有一个任务代码，答复和返回的文件都会随之保存。当某个账号退出登录时，你可以把员工移到你的另一个 Muse 账号并保留其档案；旧对话和使用额度仍留在旧账号上。\n\n请阅读 [Muse 员工](/docs/employees)，然后看 [任务与任务代码](/docs/tasks-and-codes) 和 [切换账号](/docs/switch-account)。",
        },
        shot: "employees-team",
      },
      {
        title: {
          en: "3. See where work is tracked",
          vi: "3. Xem nơi theo dõi công việc",
          zh: "3. 查看工作在哪里跟踪",
        },
        body: {
          en: "Queue brings jobs together so you can follow their status and open their results. Finished files appear in Library and are saved on your PC.",
          vi: "Hàng chờ tập hợp các lượt để bạn theo dõi trạng thái và mở kết quả. Tệp hoàn chỉnh xuất hiện trong Thư viện và được lưu trên máy.",
          zh: "队列把所有任务汇集在一起，你可以跟踪它们的状态并打开结果。完成的文件会出现在素材库中，并保存在你的电脑上。",
        },
        shot: "queue-list",
      },
      {
        title: {
          en: "4. Choose your starting point",
          vi: "4. Chọn cách bắt đầu",
          zh: "4. 选择你的起点",
        },
        body: {
          en: "Start with [installation](/docs/install), then [add a Muse account](/docs/add-muse-account). You can try Studio before following [Connect an agent](/docs/connect-overview). Agent access needs an API key. To build a team, continue with [Muse employees](/docs/employees).",
          vi: "Bắt đầu bằng [cài đặt](/docs/install), rồi [thêm tài khoản Muse](/docs/add-muse-account). Bạn có thể thử Studio trước khi xem [kết nối agent](/docs/connect-overview). Agent cần khoá API để truy cập. Muốn dựng đội ngũ, hãy xem tiếp [nhân viên Muse](/docs/employees).",
          zh: "先看 [安装](/docs/install)，然后 [添加 Muse 账号](/docs/add-muse-account)。在阅读 [连接智能体](/docs/connect-overview) 之前，你可以先试用工作室。智能体访问需要 API 密钥。要组建团队，请继续看 [Muse 员工](/docs/employees)。",
        },
      },
    ],
    success: {
      en: "You know which account supplies the results, what an AI employee is, where the files are saved, and whether to start in Studio, create an employee or connect an agent.",
      vi: "Bạn biết kết quả được tạo bằng tài khoản nào, nhân viên AI là gì, tệp lưu ở đâu và nên bắt đầu trong Studio, tạo nhân viên hay kết nối agent.",
      zh: "你已知道结果由哪个账号提供、AI 员工是什么、文件保存在哪里，以及应该从工作室开始、创建员工还是连接智能体。",
    },
    troubleshoot: [
      {
        q: {
          en: "Do I need a separate New-muse account?",
          vi: "Tôi có cần tài khoản New-muse riêng không?",
          zh: "我需要单独的 New-muse 账号吗？",
        },
        a: {
          en: "No. There is no separate New-muse account. You sign in to your own Muse account inside the app.",
          vi: "Không. App không có tài khoản New-muse riêng. Bạn đăng nhập tài khoản Muse của mình trong app.",
          zh: "不需要。没有单独的 New-muse 账号。你在应用内登录自己的 Muse 账号即可。",
        },
      },
      {
        q: {
          en: "Why did creation stop if the app is free?",
          vi: "Vì sao app miễn phí nhưng không tạo tiếp được?",
          zh: "应用是免费的，为什么生成会停止？",
        },
        a: {
          en: "Muse controls your account's usage limit and availability. The app pauses when Muse reports a limit, verification request, or unsupported region; it does not bypass these checks.",
          vi: "Muse quyết định hạn mức và khả năng sử dụng của tài khoản. App dừng khi Muse báo hết hạn mức, yêu cầu xác minh hoặc vùng không hỗ trợ; app không vượt các kiểm tra này.",
          zh: "Muse 决定你账号的使用额度和可用性。当 Muse 报告达到额度、要求验证或地区不受支持时，应用会暂停；它不会绕过这些检查。",
        },
      },
    ],
    related: ["install", "add-muse-account", "connect-overview"],
    appRoute: "/queue",
    updated: "2026-11-02",
  },
  {
    slug: "install",
    chapter: "start",
    order: 2,
    title: {
      en: `Install ${FACTS.productName}`,
      vi: `Cài đặt ${FACTS.productName}`,
      zh: `安装 ${FACTS.productName}`,
    },
    summary: {
      en: "Install New-muse with the Windows EXE or ZIP package, handle SmartScreen safely, and keep your data when updating.",
      vi: "Cài New-muse bằng bộ cài EXE hoặc gói ZIP, xử lý cảnh báo SmartScreen và giữ dữ liệu khi cập nhật phiên bản mới.",
      zh: "用 Windows EXE 或 ZIP 安装包安装 New-muse，安全处理 SmartScreen 提示，并在更新时保留你的数据。",
    },
    before: [
      {
        en: `Use ${FACTS.windows.en}.`,
        vi: `Dùng ${FACTS.windows.vi}.`,
        zh: `使用 ${FACTS.windows.en}。`,
      },
      {
        en: "Have the New-muse EXE installer or ZIP package from a source you trust.",
        vi: "Chuẩn bị bộ cài EXE hoặc gói ZIP New-muse từ nguồn bạn tin cậy.",
        zh: "准备好来自可信来源的 New-muse EXE 安装程序或 ZIP 安装包。",
      },
      {
        en: "If updating with the EXE, you can leave the app open: setup closes it the normal way, like choosing Quit. With the ZIP, right-click the tray icon and choose Quit first; the window's X only minimizes it to the tray.",
        vi: "Nếu cập nhật bằng EXE, bạn cứ để app mở: bộ cài tự đóng app theo cách bình thường, như khi chọn Thoát. Nếu dùng ZIP, hãy nhấp phải biểu tượng ở khay hệ thống và chọn Thoát trước; nút X chỉ thu nhỏ app xuống khay.",
        zh: "如果用 EXE 更新，可以让应用保持打开：安装程序会以正常方式关闭它，就像选择“退出”一样。如果用 ZIP，请先右键单击系统托盘图标并选择“退出”；窗口的 X 按钮只是把它最小化到托盘。",
      },
    ],
    steps: [
      {
        title: {
          en: "1. Choose EXE or ZIP",
          vi: "1. Chọn bộ cài EXE hoặc ZIP",
          zh: "1. 选择 EXE 或 ZIP",
        },
        body: {
          en: "For the simplest route, open the EXE installer, choose English, Tiếng Việt, 简体中文 or 日本語, and follow its instructions. For ZIP installation, extract the whole package into a folder first.",
          vi: "Cách đơn giản nhất là mở bộ cài EXE, chọn English, Tiếng Việt, 简体中文 hoặc 日本語 rồi làm theo hướng dẫn. Nếu dùng ZIP, hãy giải nén toàn bộ gói vào một thư mục trước.",
          zh: "最简单的方法是打开 EXE 安装程序，选择 English、Tiếng Việt、简体中文或日本語，然后按其说明操作。如果用 ZIP 安装，请先把整个安装包解压到一个文件夹中。",
        },
      },
      {
        title: {
          en: "2. Check any Windows warning",
          vi: "2. Kiểm tra cảnh báo của Windows",
          zh: "2. 检查 Windows 警告",
        },
        body: {
          en: "The app is not code-signed, so SmartScreen may warn you. Only if you trust the package, choose **More info → Run anyway**. Do not continue with a package whose checksum check fails.",
          vi: "App chưa được ký số nên SmartScreen có thể cảnh báo. Chỉ khi tin cậy gói cài, bạn mới chọn **More info → Run anyway**. Không tiếp tục nếu bộ cài báo kiểm tra mã băm thất bại.",
          zh: "该应用未经代码签名，因此 SmartScreen 可能会发出警告。只有在你信任该安装包时，才选择 **More info → Run anyway**。如果安装包的校验和检查失败，不要继续。",
        },
      },
      {
        title: {
          en: "3. Run PowerShell if using ZIP",
          vi: "3. Chạy PowerShell nếu dùng ZIP",
          zh: "3. 使用 ZIP 时运行 PowerShell",
        },
        body: {
          en: "Skip this step if you used the EXE. In the extracted folder, type `powershell` in File Explorer's address bar and press Enter. Run the command below. It does not change the machine's saved execution policy.",
          vi: "Bỏ qua bước này nếu bạn dùng EXE. Trong thư mục đã giải nén, gõ `powershell` vào thanh địa chỉ File Explorer rồi nhấn Enter. Chạy lệnh dưới đây. Lệnh không đổi chính sách thực thi đã lưu của máy.",
          zh: "如果你使用的是 EXE，请跳过此步。在解压后的文件夹中，在文件资源管理器的地址栏输入 `powershell` 并按 Enter。运行下面的命令。它不会改变电脑上保存的执行策略。",
        },
        code: {
          lang: "powershell",
          text: "powershell -ExecutionPolicy Bypass -File .\\install.ps1",
        },
      },
      {
        title: {
          en: "4. Check the install and data locations",
          vi: "4. Kiểm tra nơi cài và nơi lưu dữ liệu",
          zh: "4. 检查安装和数据位置",
        },
        body: {
          en: `The app installs to \`${FACTS.installDir}\`. Its data stays in \`${FACTS.dataDir}\` when you install an update, including accounts, settings, queue, and library records. Downloaded results use the library folder you choose.`,
          vi: `App được cài tại \`${FACTS.installDir}\`. Khi cài bản mới, dữ liệu trong \`${FACTS.dataDir}\` được giữ lại, gồm tài khoản, cài đặt, hàng chờ và thông tin thư viện. Tệp kết quả dùng thư mục thư viện bạn chọn.`,
          zh: `应用安装到 \`${FACTS.installDir}\`。安装更新时，\`${FACTS.dataDir}\` 中的数据会保留，包括账号、设置、队列和素材库记录。下载的结果使用你选择的素材库文件夹。`,
        },
      },
      {
        title: {
          en: "5. Continue with first-run setup",
          vi: "5. Tiếp tục thiết lập lần đầu",
          zh: "5. 继续首次运行设置",
        },
        body: {
          en: "The installer opens the app. If this is your first installation, follow the welcome setup in [First open](/docs/first-open).",
          vi: "Bộ cài sẽ mở app. Nếu đây là lần cài đầu tiên, hãy làm theo màn chào trong bài [Lần đầu mở app](/docs/first-open).",
          zh: "安装程序会打开应用。如果这是你第一次安装，请按 [首次打开](/docs/first-open) 中的欢迎设置操作。",
        },
        shot: "onboarding-welcome",
      },
    ],
    success: {
      en: "New-muse opens from its shortcut. A first installation shows the welcome setup; an update keeps your existing data.",
      vi: "Bạn mở được New-muse bằng lối tắt. Lần cài đầu hiện phần thiết lập; bản cập nhật giữ dữ liệu đang có.",
      zh: "New-muse 能通过其快捷方式打开。首次安装会显示欢迎设置；更新会保留你现有的数据。",
    },
    troubleshoot: [
      {
        q: {
          en: "The installer says the app is still running. What now?",
          vi: "Bộ cài báo app vẫn chạy thì làm sao?",
          zh: "安装程序说应用仍在运行。怎么办？",
        },
        a: {
          en: "The EXE asks the app to quit and waits about 45 seconds. If jobs are still running, New-muse first asks whether to quit. Answer it or let the jobs finish, quit from the tray icon (not the window's X button), then run the installer again.",
          vi: "Bộ cài EXE nhờ app tự thoát và chờ khoảng 45 giây. Nếu còn việc đang chạy, New-muse sẽ hỏi lại trước khi thoát. Hãy trả lời câu hỏi đó hoặc chờ việc xong, thoát từ biểu tượng ở khay hệ thống (không chỉ bấm X trên cửa sổ), rồi chạy lại bộ cài.",
          zh: "EXE 会请应用退出并等待约 45 秒。如果仍有任务在运行，New-muse 会先询问是否退出。请回答该询问或让任务完成，从托盘图标退出（不要只点窗口的 X 按钮），然后重新运行安装程序。",
        },
      },
      {
        q: {
          en: "The package does not match its checksums. Should I continue?",
          vi: "Gói cài không khớp mã băm. Tôi có nên tiếp tục?",
          zh: "安装包与校验和不匹配。我应该继续吗？",
        },
        a: {
          en: "No. The package may be damaged or modified. Download a fresh copy from a trusted source.",
          vi: "Không. Gói có thể bị hỏng hoặc đã bị sửa. Hãy tải bản mới từ nguồn tin cậy.",
          zh: "不应该。该安装包可能已损坏或被篡改。请从可信来源下载一份新的。",
        },
      },
      {
        q: {
          en: "The new version will not open. What can I do?",
          vi: "Bản mới không mở được thì xử lý thế nào?",
          zh: "新版本打不开。我能做什么？",
        },
        a: {
          en: "See [Updates and backups](/docs/updates-and-backups) before rolling back. Older versions may not read data upgraded by a newer version.",
          vi: "Xem [Cập nhật và sao lưu](/docs/updates-and-backups) trước khi quay về bản cũ. Bản cũ có thể không đọc được dữ liệu đã được bản mới nâng cấp.",
          zh: "回退之前请先看 [更新与备份](/docs/updates-and-backups)。旧版本可能无法读取已被新版本升级的数据。",
        },
      },
    ],
    related: ["first-open", "updates-and-backups", "troubleshooting"],
    updated: "2026-11-02",
  },
  {
    slug: "first-open",
    chapter: "start",
    order: 3,
    title: {
      en: "First open",
      vi: "Lần đầu mở app",
      zh: "首次打开",
    },
    summary: {
      en: "Complete first-run setup, choose where results are saved, and prepare a Muse account before sending your first request.",
      vi: "Hoàn tất thiết lập lần đầu, chọn thư mục lưu kết quả và chuẩn bị tài khoản Muse trước khi gửi yêu cầu đầu tiên.",
      zh: "完成首次运行设置，选择结果保存位置，并在发送第一个请求之前准备好 Muse 账号。",
    },
    before: [
      {
        en: `Install ${FACTS.productName} and open it.`,
        vi: `Cài ${FACTS.productName} rồi mở app.`,
        zh: `安装 ${FACTS.productName} 并打开它。`,
      },
      {
        en: "Choose a local folder with space for downloaded results.",
        vi: "Chuẩn bị thư mục trên máy còn đủ chỗ lưu kết quả.",
        zh: "选择一个有空间存放下载结果的本地文件夹。",
      },
      {
        en: "Have your Muse sign-in details and a working proxy ready if you want to finish account setup now.",
        vi: "Chuẩn bị thông tin đăng nhập Muse và proxy hoạt động nếu muốn thiết lập tài khoản ngay.",
        zh: "如果你想现在就完成账号设置，请准备好 Muse 登录信息和一个可用的代理。",
      },
    ],
    steps: [
      {
        title: {
          en: "1. Read the notice",
          vi: "1. Đọc lưu ý trước khi dùng",
          zh: "1. 阅读须知",
        },
        body: {
          en: "Read the account-risk notice, then acknowledge it and choose Continue if you agree. Muse can limit or suspend accounts; the app stops for verification, usage limits, or unsupported regions.",
          vi: "Đọc lưu ý về rủi ro tài khoản, xác nhận rồi chọn Tiếp tục nếu đồng ý. Muse có thể giới hạn hoặc khoá tài khoản; app dừng khi gặp xác minh, hạn mức hoặc vùng không hỗ trợ.",
          zh: "阅读账号风险须知，如果同意，就确认并选择“继续”。Muse 可能限制或暂停账号；遇到验证、使用额度或地区不受支持时，应用会停止。",
        },
        shot: "onboarding-welcome",
      },
      {
        title: {
          en: "2. Choose the results folder",
          vi: "2. Chọn thư mục lưu kết quả",
          zh: "2. 选择结果文件夹",
        },
        body: {
          en: "Keep the suggested folder or choose another folder, then confirm it. Images and videos are organized by month and batch.",
          vi: "Giữ thư mục được đề xuất hoặc bấm Chọn thư mục khác, rồi chọn Dùng thư mục này. Ảnh và video được chia theo tháng và theo lô.",
          zh: "保留建议的文件夹或选择另一个文件夹，然后确认。图片和视频按月份和批次整理。",
        },
      },
      {
        title: {
          en: "3. Prepare a proxy and account",
          vi: "3. Chuẩn bị proxy và tài khoản",
          zh: "3. 准备代理和账号",
        },
        body: {
          en: "Add a working proxy, then add your Muse account and sign in in its separate window. You can skip setup, but jobs cannot run until an account is ready. See [Add a Muse account](/docs/add-muse-account).",
          vi: "Thêm proxy hoạt động, rồi thêm tài khoản Muse và đăng nhập trong cửa sổ riêng. Bạn có thể chọn Bỏ qua, nhưng cần tài khoản sẵn sàng thì lượt mới chạy được. Xem [Thêm tài khoản Muse](/docs/add-muse-account).",
          zh: "添加一个可用的代理，然后添加你的 Muse 账号并在其单独的窗口中登录。你可以跳过设置，但在账号就绪之前任务无法运行。见 [添加 Muse 账号](/docs/add-muse-account)。",
        },
      },
      {
        title: {
          en: "4. Enter Studio and check your preferences",
          vi: "4. Vào Studio và kiểm tra tuỳ chọn",
          zh: "4. 进入工作室并检查偏好设置",
        },
        body: {
          en: `Enter Studio when setup is complete. In Settings › General, choose your language and check the library folder. Changing the folder affects new files only; old files remain where they are. App data is separate, in \`${FACTS.dataDir}\`.`,
          vi: `Chọn Vào Studio khi hoàn tất. Trong Cài đặt › Chung, chọn ngôn ngữ và kiểm tra thư mục ở mục Thư viện. Đổi thư mục chỉ áp dụng cho tệp mới; tệp cũ giữ nguyên chỗ. Dữ liệu app nằm riêng tại \`${FACTS.dataDir}\`.`,
          zh: `设置完成后进入工作室。在“设置 › 通用”中选择你的语言并检查素材库文件夹。更改文件夹只影响新文件；旧文件仍留在原处。应用数据单独存放在 \`${FACTS.dataDir}\`。`,
        },
        shot: "settings-general",
      },
    ],
    success: {
      en: "Studio opens, your language is correct, and your chosen library folder is shown in General settings.",
      vi: "Studio mở được, ngôn ngữ đúng ý bạn và mục Chung hiển thị thư mục thư viện bạn đã chọn.",
      zh: "工作室已打开，语言正确，你选择的素材库文件夹显示在通用设置中。",
    },
    troubleshoot: [
      {
        q: {
          en: "I skipped account setup. Can I return to it?",
          vi: "Tôi đã bỏ qua bước tài khoản. Có làm lại được không?",
          zh: "我跳过了账号设置。还能回去设置吗？",
        },
        a: {
          en: "Yes. Open Accounts and add an account when your proxy and Muse sign-in details are ready.",
          vi: "Có. Mở Tài khoản và thêm tài khoản khi bạn đã chuẩn bị proxy cùng thông tin đăng nhập Muse.",
          zh: "可以。当你的代理和 Muse 登录信息准备好后，打开“账号”并添加账号。",
        },
      },
      {
        q: {
          en: "Why did changing the folder not move my old files?",
          vi: "Vì sao đổi thư mục mà tệp cũ không chuyển theo?",
          zh: "为什么更改文件夹没有移动我的旧文件？",
        },
        a: {
          en: "The setting changes where new results are saved. It does not move existing files.",
          vi: "Cài đặt này đổi nơi lưu kết quả mới, không di chuyển tệp đang có.",
          zh: "该设置改变新结果的保存位置，不会移动现有文件。",
        },
      },
    ],
    related: ["add-muse-account", "create-image", "settings-overview"],
    appRoute: "/settings/general",
    updated: "2026-11-02",
  },
];
