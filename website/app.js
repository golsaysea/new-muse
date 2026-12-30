(() => {
  const SNIPPETS = {
    antigravity: JSON.stringify(
      {
        mcpServers: {
          "new-muse": {
            url: "http://127.0.0.1:47821/mcp",
            headers: { Authorization: "Bearer msk_YOUR_KEY" },
          },
        },
      },
      null,
      2,
    ),
    claude: 'claude mcp add --transport http new-muse http://127.0.0.1:47821/mcp --header "Authorization: Bearer msk_YOUR_KEY"',
    cursor: JSON.stringify(
      {
        mcpServers: {
          "new-muse": {
            url: "http://127.0.0.1:47821/mcp",
            headers: { Authorization: "Bearer msk_YOUR_KEY" },
          },
        },
      },
      null,
      2,
    ),
    cli: "new-muse login --url http://127.0.0.1:47821\nnew-muse status\nnew-muse employees",
  };

  const I18N = {
    zh: {
      pill: "× 火狐 -Y 联动版",
      nav_features: "核心亮点",
      nav_synergy: "双端联动",
      nav_download: "下载中心",
      nav_help: "帮助文档",
      nav_privacy: "安全承诺",
      snow_on: "雪花: 开",
      snow_off: "雪花: 关",
      eyebrow: "New-muse v1.0.25 × 火狐配套插件 v1.15.0-y · 开源零遥测",
      hero_title: "用思维导图搭建 AI 团队，联动火狐多容器低成本批量出片",
      hero_lead:
        "把免费 Muse AI 员工编排成可视化部门与自循环产线，通过本机安全桥接直连配套「火狐多账户管理-Y」插件：一键互导账号、单容器 Cookie 免密登录、KeePass 纯内存填表、Flow 首尾帧专业批量生成，全程零遥测、零云端锁死。",
      cta_desktop: "下载 New-muse 桌面端",
      cta_firefox: "下载火狐配套插件 (-Y)",
      cta_help: "查看使用帮助",
      trust_1: "免费 Muse 写词 + 火狐多容器出片省钱",
      trust_2: "Cookie 阅后即焚 & KeePass 纯内存填表",
      trust_3: "双端权限管理 · 高危操作硬锁死人工确认",
      board_badge: "本机回环直连",
      slot1_t: "大脑中枢 · New-muse 思维导图",
      slot1_s: "免费 Muse 员工群聊 · 合并专业创作参数 · 自动审批防火墙",
      slot2_t: "安全桥接 · 127.0.0.1:19774",
      slot2_s: "Bearer Token + 双向账号互导 + 可选单域名 Cookie 同步",
      slot2_tag: "零外网泄露",
      slot3_t: "轻量执行 · 火狐多账户管理-Y",
      slot3_s: "低内存多容器 · Cookie 免密登录 · Flow / Colab H3 / ChatGPT",
      sec_feat_title: "一套打通“选题 → 脚本 → 生图 → 出视频 → 安全托管”的完整工作站",
      sec_feat_sub: "专为高频短视频与多账号创作团队打造，同时面向英语语系创作流深度优化。",
      f1_t: "思维导图工作室：灵感包 (.nmpack) + 表格节点 + AI 群聊",
      f1_b: "自由创建想法节点、类 PureRef 视觉灵感图板包与可编辑结构化表格（支持 Excel/谷歌表格粘贴与 CSV 导出），右键任意 AI 头像即可当前页直聊或原地弹出控制窗，不切页。",
      f2_t: "对话与专业创作模式无缝合并",
      f2_b: "无需来回切界面：选 Google Flow 自动出现 Omni 1.2 / Veo 3.1、首尾帧互换、多图素材与画幅时长；切 Colab H3 自动支持 9 参考图。",
      f3_t: "免费 Muse 驱动火狐低成本出片",
      f3_b: "在导图单聊/群聊里让免费 Muse 员工写好英文脚本与分镜词，回复底部一键派发到火狐 -Y 多容器批量跑 Flow / Colab / ChatGPT。",
      f4_t: "双端单容器 Cookie 免密登录",
      f4_b: "New-muse 与火狐 -Y 均支持 Cookie JSON / cookies.txt 直接导入登录；剪贴板导入完自动乱码覆写清空，支持在线与 PBKDF2 加密包双向互导账号。",
      f5_t: "KeePass 纯内存填表 & 闲置休眠",
      f5_b: "零联网离线解锁 .kdbx（3.1/4.x），主密码永不落盘，仅按精确 HTTPS 域名点选填表；闲置账号窗口自动休眠释放内存，保留登录态秒唤醒。",
      f6_t: "双端权限管理 & 主号保护锁",
      f6_b: "自动审批默认关闭，付款、删除、公开发布等高危动作永远硬锁死人工确认；火狐 -Y 支持主号容器加锁、域名黑白名单与本机接口细粒度开关。",
      sec_syn_title: "New-muse × 火狐插件 -Y 四步协同流程",
      sec_syn_sub: "既享受 New-muse 思维导图 AI 团队的大脑编排，又叠加火狐多容器的超低内存执行优势。",
      s1_t: "双端安装 & 一键配对",
      s1_b: "安装 New-muse 桌面端与配套火狐插件 -Y（v1.15.0-y），在 New-muse「设置 → 火狐桥接」连通 127.0.0.1:19774。",
      s2_t: "Cookie 免密登录 & 账号互导",
      s2_b: "任意一端导入 Cookie JSON 免密登录，勾选授权后一键同步账号配置到另一端，或导出 PBKDF2 加密包跨电脑迁移。",
      s3_t: "免费 Muse 策划并一键派单",
      s3_b: "在导图群聊里用免费 Muse 拆解爆款、写英文脚本与分镜词，直接点回复底部派单条推送到火狐 -Y 队列。",
      s4_t: "权限把关 & 闲置休眠省内存",
      s4_b: "双端防火墙拦截危险域名与未授权操作，任务结束后闲置账号窗口自动休眠瘦身，长时间稳定批量产片。",
      cta_read_help: "打开完整图文帮助手册 →",
      sec_conn_title: "同样开放标准 MCP / REST 与 CLI 接口",
      sec_conn_sub: "在 New-muse「设置 → API & agent」生成密钥，即可让 Antigravity / Claude Code / Cursor / Codex 直接操控整支 AI 团队。",
      copy_btn: "复制",
      copied_btn: "已复制",
      sec_dl_title: "下载 New-muse 与配套火狐插件 (-Y)",
      sec_dl_sub: "两个组件全部由 GitHub Actions 自动测试、构建并附带 SHA-256 校验值公开发布。",
      dl_desk_t: "New-muse 桌面端 (v1.0.25)",
      dl_rel_loading: "正在读取版本清单 ./releases/latest.json…",
      btn_win_exe: "Windows 安装版 (.exe)",
      btn_win_zip: "Windows 绿色版 (.zip)",
      btn_all_releases: "macOS / Linux & 全部版本",
      dl_ff_t: "配套火狐多账户管理-Y 插件 (v1.15.0-y)",
      dl_ff_b: "独立维护的 -Y 联动版本（默认英语创作流）：新增单容器 Cookie 免密登录、权限管理与主号保护锁、以及 New-muse 双向账号与任务互通。",
      btn_ff_zip: "下载完整安装包 (.zip 含说明)",
      btn_ff_xpi: "直接下载扩展 (.xpi)",
      btn_ff_guide: "查看火狐安装步骤",
      sec_priv_title: "完全开源、零后台、本地隐私铁律",
      sec_priv_body:
        "New-muse 桌面端与配套火狐 -Y 插件均已彻底剥离无关第三方默认后台地址，更新检查默认关闭；软件绝不上传你的账号、Cookie、KeePass 主密码、提示词或素材。所有双端交互严格限定在你的本机 127.0.0.1 回环接口内完成。",
      footer_help: "帮助中心",
      rel_ready: "当前最新正式版：New-muse v{v} · 配套火狐插件 v{ff}（发布日期 {d}）。",
      // Help page
      help_pill: "帮助中心",
      help_back_home: "← 返回推广主页",
      help_nav_install: "安装与配对",
      help_nav_cookie: "Cookie 免密",
      help_nav_sync: "账号互导",
      help_nav_perm: "权限与安全",
      help_nav_faq: "排障 FAQ",
      toc_title: "快速导航",
      toc_1: "1. 安装 New-muse 桌面端",
      toc_2: "2. 安装火狐配套插件 (-Y)",
      toc_3: "3. 连通本机桥接 (19774)",
      toc_4: "4. 单容器 Cookie 免密登录",
      toc_5: "5. 双端账号互导 & 加密包",
      toc_6: "6. 免费 Muse 派单火狐出片",
      toc_7: "7. KeePass、休眠与权限管理",
      toc_8: "8. 常见问题排障",
      toc_dl_desk: "⬇ 下载 New-muse",
      toc_dl_ff: "⬇ 下载火狐插件 -Y",
      help_eyebrow: "零基础全流程操作指南",
      help_h1: "New-muse × 火狐多账户管理-Y 双端联动帮助中心",
      help_lead: "从零安装到双端互通、Cookie 免密登录、免费 Muse 员工驱动火狐批量出片，以及 KeePass 与双端权限防火墙配置，照着做 5 分钟即可跑通整套流程。",
      h_s1_t: "1. 安装 New-muse 桌面端 (v1.0.25)",
      h_s1_1: "在官网下载页或 GitHub Releases 下载 Windows 安装版 New-muse-1.0.25-Setup-win-x64.exe（或绿色版 .zip / macOS .dmg）。",
      h_s1_2: "双击安装即可，升级安装会自动保留你原来的账号数据、思维导图与本地密钥，不会覆盖丢失。",
      h_s1_3: "打开软件后，左侧首位为「自动化工作台」，下方为「思维导图工作室」（支持表格节点、PureRef 风格灵感包与 3 种精简账号视图），右键任意 AI 头像即可在当前页直接对话或原地打开控制窗。",
      h_s2_t: "2. 下载并安装配套火狐插件 -Y 专版 (v1.15.0-y)",
      h_s2_intro: "「-Y 专版」是随 New-muse 独立维护的版本，默认针对英语创作流优化，清除了无关第三方默认更新源，并原生加入 Cookie 免密导入、权限管理中心与 New-muse 互导接口。",
      h_s2_1: "在 New-muse 内进入「设置 → 火狐桥接」或点击左侧按钮下载 New-muse-Firefox-Companion-1.15.0-y.zip（内含 .xpi 与零基础安装说明）或直接下载 .xpi。",
      h_s2_2: "永久安装（推荐 Firefox Developer Edition / Nightly / ESR）：地址栏打开 about:config，将 xpinstall.signatures.required 改为 false；再打开 about:addons → 右上角齿轮 → 从文件安装附加组件选择 .xpi。",
      h_s2_3: "标准版 Firefox 临时加载：地址栏打开 about:debugging#/runtime/this-firefox → 点击「临时载入附加组件」选择 .xpi 即可体验。",
      h_s3_t: "3. 连通 New-muse ↔ 火狐 -Y 本机桥接",
      h_s3_1: "启动已装好「火狐多账户管理-Y」的 Firefox 浏览器（确保本机桥接监听在 http://127.0.0.1:19774）。",
      h_s3_2: "打开 New-muse → 「设置 → 火狐桥接」：确认地址为 http://127.0.0.1:19774（仅允许本机回环地址），如火狐端开启了鉴权则粘贴 Bearer Token。",
      h_s3_3: "点击「保存并检查连接」，出现绿色已连接与「互通接口已就绪」徽章即配对成功！",
      h_s4_t: "4. 单容器 Cookie 免密登录（阅后即焚保护）",
      h_s4_ff_t: "在火狐 -Y 插件中导入 Cookie 登录",
      h_s4_ff_1: "在火狐侧边栏右键任意账号容器 → 点击「🍪 导入 Cookies 免密登录…」。",
      h_s4_ff_2: "选择目标平台域名过滤，粘贴标准 Cookie JSON（兼容 Cookie-Editor / EditThisCookie / New-muse 导出）或 Netscape cookies.txt。",
      h_s4_ff_3: "选择导入后自动打开网页，点确定即写入独立容器并免密登录，同时自动覆写清空系统剪贴板。",
      h_s4_nm_t: "在 New-muse 中阅后即焚同步 Cookie",
      h_s4_nm_1: "在「工作室 → 账号配置」顶部点击「🍪 Cookie 阅后即焚同步」。",
      h_s4_nm_2: "选定目标 Muse 或外接平台账号分区与域名过滤，点「从剪贴板阅后即焚导入」：后台盲读写入后立刻乱码覆写并清空剪贴板。",
      h_s4_nm_3: "也可点击「导出此账号 Cookies (JSON)」一键复制，直接粘贴进火狐 -Y 侧边栏容器完成登录同步。",
      h_s5_t: "5. 双端账号配置互导（在线直连 + 离线加密包）",
      h_s5_1: "方式 A · 本机在线直连互导：在 New-muse「账号配置 → 火狐 -Y 互导」或「设置 → 火狐桥接」一键从火狐导入或推送账号到火狐，默认仅同步名称、分组、平台标签与邮箱提示。",
      h_s5_2: "可选同步登录态 Cookie：只有明确勾选「同时同步目标平台登录态 Cookie」且火狐 -Y 权限管理已开启该开关时，才在本机回环传输目标域名 Cookie（绝不传明文密码）。",
      h_s5_3: "方式 B · 离线加密包跨机互导：使用 PBKDF2-SHA256 (31 万次) + AES-256-GCM 端到端加密，与火狐原生 account-backup v1 格式 100% 互通。",
      h_s6_t: "6. 免费 Muse AI 员工驱动火狐批量出片（省钱实战）",
      h_s6_1: "在 New-muse「思维导图」给免费 Muse 员工布置选题、脚本或分镜拆解任务（支持多人协同群聊与语音输入）。",
      h_s6_2: "免费 Muse 回复后，卡片底部会自动出现「发送到火狐出图/出视频」快捷派单栏，一键把提示词派发到火狐 -Y 多容器执行。",
      h_s6_3: "也可在「自动化工作台 → 生成与问答」底部选火狐通道，直接在对话输入框下方配置 Flow 首尾帧互换、多图素材、画幅与时长并批量排队。",
      h_s7_t: "7. KeePass 纯内存填表、闲置休眠与双端权限管理",
      h_s7_1: "KeePass (.kdbx) 离线填表：在「账号配置 → KeePass 填表库」纯内存解锁本地 .kdbx，主密码永不落盘；按 HTTPS 精确域名手动点选填表，永不自动提交。",
      h_s7_2: "闲置账号窗口休眠瘦身：账号页右上角实时显示活跃窗口数，可设 5/10/20/30 分钟自动休眠或一键立即休眠，保留登录态同时大幅降低内存占用。",
      h_s7_3: "双端权限管理 & 主号保护锁：火狐 -Y 提供独立权限管理中心与右键「🔒 主号保护锁」；连通桥接后在 New-muse 设置页也能直接远程管控火狐 -Y 权限开关。",
      h_s8_t: "8. 常见问题排障 FAQ",
      faq1_q: "Q：New-muse 提示无法连接到 127.0.0.1:19774？",
      faq1_a: "A：请先确认已启动装有「火狐多账户管理-Y」的 Firefox 浏览器且本地宿主网关正在运行；若开启了鉴权令牌，请把 Token 填入 New-muse「设置 → 火狐桥接」后重试。",
      faq2_q: "Q：同步账号时提示“本机接口 Cookie 同步默认关闭”？",
      faq2_a: "A：这是刻意设计的安全保护。请在火狐 -Y「控制台 → 设置 → 🛡️ 权限管理」手动开启「允许本机接口同步单容器 Cookies」，同步完成后可随时关闭。",
      faq3_q: "Q：导入 Cookie 后刷新网页还是未登录？",
      faq3_a: "A：请检查域名筛选是否选错（如 Flow 需选 Google Flow/Labs 或全部合法域名），以及导出的 Cookie 是否已过期或已在原浏览器退出登录。",
    },
    en: {
      pill: "× Firefox -Y Synergy",
      nav_features: "Features",
      nav_synergy: "Dual Workflow",
      nav_download: "Downloads",
      nav_help: "Help Center",
      nav_privacy: "Privacy",
      snow_on: "Snow: On",
      snow_off: "Snow: Off",
      eyebrow: "New-muse v1.0.25 × Firefox Companion v1.15.0-y · Open Source & Zero Telemetry",
      hero_title: "Build an AI Team in a Mind-Map & Dispatch to Low-RAM Firefox Containers",
      hero_lead:
        "Orchestrate free Muse AI employees into visual departments and self-running loops, then pair over localhost with Firefox Multi-Account Manager -Y: bidirectional account sync, single-container Cookie login, KeePass in-memory autofill, and Flow first/last-frame Pro batching.",
      cta_desktop: "Download New-muse Desktop",
      cta_firefox: "Download Firefox Companion (-Y)",
      cta_help: "Read Help Center",
      trust_1: "Free Muse scripting + low-RAM Firefox rendering",
      trust_2: "Cookie Burn-Sync & KeePass RAM-only autofill",
      trust_3: "Dual Permission Firewalls · Hard-danger always manual",
      board_badge: "Loopback Bridge",
      slot1_t: "Control Center · New-muse Mind-Map",
      slot1_s: "Free Muse group chat · Merged Pro params · Auto-Approver firewall",
      slot2_t: "Local Bridge · 127.0.0.1:19774",
      slot2_s: "Bearer Token + Account Sync + Opt-in Domain Cookie Sync",
      slot2_tag: "Localhost Only",
      slot3_t: "Lightweight Runner · Firefox Companion -Y",
      slot3_s: "Low-RAM containers · Cookie login · Flow / Colab H3 / ChatGPT",
      sec_feat_title: "One complete workstation from Ideation → Scripting → Rendering → Safe Custody",
      sec_feat_sub: "Purpose-built for high-volume short-form creators and multi-account English-market workflows.",
      f1_t: "Mind-Map Studio: .nmpack Boards, Tables & AI Chat",
      f1_b: "Build visual moodboards & standalone .nmpack inspiration packs alongside editable spreadsheet Table nodes (Excel/Sheets paste + CSV export), plus right-click any AI avatar for instant in-place chat or control.",
      f2_t: "Chat & Pro Creation Seamlessly Merged",
      f2_b: "No switching modes: select Google Flow for Omni 1.2 / Veo 3.1, First/Last Frame swap & multi-ref slots; select Colab H3 for up to 9 references.",
      f3_t: "Free Muse Driving Firefox Batch Renders",
      f3_b: "Let free Muse employees draft hooks and English video prompts, then 1-click dispatch directly to Firefox -Y containers to save API spend.",
      f4_t: "Single-Container Cookie Login & Burn-Sync",
      f4_b: "Import standard Cookie JSON or cookies.txt on both apps. Clipboard burn-import overwrites and clears your clipboard; export PBKDF2 encrypted cross-machine bundles.",
      f5_t: "KeePass RAM Autofill & Idle Hibernation",
      f5_b: "Unlock .kdbx (3.1/4.x) offline in RAM only (zero disk writes) with exact HTTPS domain click-to-fill. Idle windows auto-hibernate to cut RAM while keeping logins.",
      f6_t: "Dual Permission Manager & Account Lock",
      f6_b: "Auto-Approver defaults OFF with payments/deletions hard-locked for human review. Firefox -Y adds write-protect locks for main accounts and granular interop toggles.",
      sec_syn_title: "New-muse × Firefox Companion -Y in 4 Simple Steps",
      sec_syn_sub: "Combine New-muse's visual AI team orchestration with Firefox multi-container memory efficiency.",
      s1_t: "Install Both & Pair Locally",
      s1_b: "Install New-muse Desktop and Firefox Companion -Y (v1.15.0-y), then connect to 127.0.0.1:19774 in New-muse Settings → Firefox Bridge.",
      s2_t: "Cookie Login & Bidirectional Sync",
      s2_b: "Import Cookie JSON on either side to sign in instantly, sync accounts across both apps, or transfer encrypted PBKDF2 backups between PCs.",
      s3_t: "Plan with Free Muse & 1-Click Dispatch",
      s3_b: "Collaborate with free Muse employees in the Mind-Map, then click the dispatch bar under any reply to queue Flow/Colab/ChatGPT jobs in Firefox -Y.",
      s4_t: "Guard Permissions & Hibernate Idle RAM",
      s4_b: "Domain firewalls and account locks prevent mistakes while automatic idle hibernation keeps multi-account sessions lean all day.",
      cta_read_help: "Open Full Step-by-Step Help Guide →",
      sec_conn_title: "Standard MCP / REST & CLI Ready",
      sec_conn_sub: "Create a key under Settings → API & agent in New-muse to connect Antigravity, Claude Code, Cursor, or Codex.",
      copy_btn: "Copy",
      copied_btn: "Copied",
      sec_dl_title: "Download New-muse & Firefox Companion (-Y)",
      sec_dl_sub: "Every release is tested, packaged, and checksummed automatically by GitHub Actions.",
      dl_desk_t: "New-muse Desktop (v1.0.25)",
      dl_rel_loading: "Loading ./releases/latest.json…",
      btn_win_exe: "Windows Installer (.exe)",
      btn_win_zip: "Windows Portable (.zip)",
      btn_all_releases: "macOS / Linux & All Releases",
      dl_ff_t: "Firefox Companion -Y Extension (v1.15.0-y)",
      dl_ff_b: "Independently maintained -Y edition (English workflow default): adds single-container Cookie login, Permission Manager & account locks, and live New-muse sync.",
      btn_ff_zip: "Download Bundle (.zip + Guide)",
      btn_ff_xpi: "Direct Extension (.xpi)",
      btn_ff_guide: "Firefox Install Steps",
      sec_priv_title: "Open Source, Zero Hidden Backend, Local-First Privacy",
      sec_priv_body:
        "Both New-muse and Firefox Companion -Y have zero third-party telemetry or hidden update servers. Accounts, cookies, KeePass master passwords, and prompts never leave your machine; dual-app communication stays strictly on 127.0.0.1.",
      footer_help: "Help Center",
      rel_ready: "Latest release: New-muse v{v} · Firefox Companion v{ff} ({d}).",
      // Help page
      help_pill: "Help Center",
      help_back_home: "← Back to Home",
      help_nav_install: "Install & Pair",
      help_nav_cookie: "Cookie Login",
      help_nav_sync: "Account Sync",
      help_nav_perm: "Permissions",
      help_nav_faq: "FAQ",
      toc_title: "Contents",
      toc_1: "1. Install New-muse Desktop",
      toc_2: "2. Install Firefox Companion (-Y)",
      toc_3: "3. Connect Local Bridge (19774)",
      toc_4: "4. Single-Container Cookie Login",
      toc_5: "5. Bidirectional Sync & Backups",
      toc_6: "6. Free Muse → Firefox Dispatch",
      toc_7: "7. KeePass, Sleep & Permissions",
      toc_8: "8. Troubleshooting FAQ",
      toc_dl_desk: "⬇ Download New-muse",
      toc_dl_ff: "⬇ Download Firefox -Y",
      help_eyebrow: "Complete Step-by-Step Guide",
      help_h1: "New-muse × Firefox Companion -Y Help Center",
      help_lead: "Everything you need to install both apps, sign in with Cookies, sync accounts safely, dispatch free Muse prompts to Firefox, and lock down permissions.",
      h_s1_t: "1. Install New-muse Desktop (v1.0.25)",
      h_s1_1: "Download New-muse-1.0.25-Setup-win-x64.exe (or portable .zip / macOS .dmg) from the home page or GitHub Releases.",
      h_s1_2: "Run the installer — upgrading preserves all local accounts, mind-maps, and encrypted keys automatically.",
      h_s1_3: "Automation Workbench sits first on the sidebar, followed by Mind-Map Studio (with Table nodes, PureRef-style .nmpack bundles, and 3 compact Account view modes). Right-click any AI avatar to chat or open its control window in place.",
      h_s2_t: "2. Download & Install Firefox Companion -Y (v1.15.0-y)",
      h_s2_intro: "The -Y edition is maintained alongside New-muse for English-market workflows, with third-party update feeds removed and native Cookie login, Permission Manager, and New-muse interop added.",
      h_s2_1: "Download New-muse-Firefox-Companion-1.15.0-y.zip (includes .xpi + setup guide) or the .xpi directly from New-muse Settings → Firefox Bridge or the sidebar link.",
      h_s2_2: "Permanent install (Firefox Developer Edition / Nightly / ESR): open about:config, set xpinstall.signatures.required to false, then open about:addons → gear icon → Install Add-on From File and select the .xpi.",
      h_s2_3: "Quick trial on standard Firefox: open about:debugging#/runtime/this-firefox → Load Temporary Add-on → choose the .xpi.",
      h_s3_t: "3. Connect New-muse ↔ Firefox -Y Local Bridge",
      h_s3_1: "Open Firefox with Firefox Multi-Account Manager -Y running (local host bridge on http://127.0.0.1:19774).",
      h_s3_2: "In New-muse, go to Settings → Firefox Bridge, keep http://127.0.0.1:19774 (loopback-only), and paste your Bearer Token if enabled.",
      h_s3_3: "Click Save & Test Connection. A green Connected · Interop Ready badge confirms both apps are paired.",
      h_s4_t: "4. Single-Container Cookie Login (Burn-After-Reading)",
      h_s4_ff_t: "Import Cookies in Firefox -Y",
      h_s4_ff_1: "Right-click any container in the Firefox -Y sidebar → click Import Cookies to Sign In.",
      h_s4_ff_2: "Choose a platform domain filter and paste standard Cookie JSON (Cookie-Editor / EditThisCookie / New-muse) or Netscape cookies.txt.",
      h_s4_ff_3: "Optionally pick a platform URL to open right after import; clipboard is automatically overwritten and cleared.",
      h_s4_nm_t: "Burn-After-Reading Sync in New-muse",
      h_s4_nm_1: "Open Studio → Accounts and click Cookie Burn-Sync in the top bar.",
      h_s4_nm_2: "Pick the target Muse or External account partition and domain filter, then click Burn-Import from Clipboard to write cookies and immediately wipe the clipboard.",
      h_s4_nm_3: "Or click Export Account Cookies (JSON) to copy cookies for pasting straight into a Firefox -Y container.",
      h_s5_t: "5. Bidirectional Account Sync (Live Bridge + Encrypted File)",
      h_s5_1: "Mode A (Live Local Sync): Import or push accounts in Accounts → Firefox -Y Sync or Settings → Firefox Bridge. Defaults to names, groups, platforms, and email hints only.",
      h_s5_2: "Opt-In Cookie Sync: Target-domain login cookies transfer over 127.0.0.1 ONLY when you explicitly check 'Also sync login cookies' AND enable Cookie Sync in Firefox -Y Permissions.",
      h_s5_3: "Mode B (Offline Encrypted Bundle): Encrypted with PBKDF2-SHA256 (310,000 iters) + AES-256-GCM, 100% wire-compatible with Firefox's native account-backup v1 format.",
      h_s6_t: "6. Free Muse AI Employees → Firefox Batch Renders",
      h_s6_1: "Assign hooks, scripts, or storyboard breakdowns to free Muse employees in the Mind-Map (supports group chat and voice input).",
      h_s6_2: "Each Muse reply displays a 1-click Dispatch to Firefox bar so you can queue prompts straight into Flow / Colab H3 / ChatGPT containers.",
      h_s6_3: "You can also pick Firefox channels directly inside Automation Workbench → Create with Flow First/Last Frame swap and multi-ref controls.",
      h_s7_t: "7. KeePass RAM Autofill, Idle Hibernation & Permissions",
      h_s7_1: "KeePass (.kdbx) Offline Autofill: Unlock .kdbx in RAM under Accounts → KeePass Autofill (never written to disk). Manual click-to-fill enforces exact HTTPS domain match and never auto-submits.",
      h_s7_2: "Idle Window Hibernation: Monitor open windows in the Accounts bar, configure 5/10/20/30m auto-sleep, or click Sleep Idle to reclaim RAM while keeping persistent logins.",
      h_s7_3: "Dual Permission Manager & Account Lock: Configure domain firewalls and interop toggles in Firefox -Y Settings (or remotely from New-muse), and right-click main containers to lock them against external changes.",
      h_s8_t: "8. Troubleshooting FAQ",
      faq1_q: "Q: New-muse cannot reach 127.0.0.1:19774?",
      faq1_a: "A: Make sure Firefox with Firefox Companion -Y and its local host bridge are running. If Token auth is enabled, paste the Bearer Token under New-muse Settings → Firefox Bridge.",
      faq2_q: "Q: Sync says 'Local Cookie Sync is disabled by default'?",
      faq2_a: "A: This is an intentional safety lock. Enable 'Allow local Cookie sync' inside Firefox -Y Console → Settings → Permission Manager, then turn it back off anytime.",
      faq3_q: "Q: Imported cookies did not sign me in?",
      faq3_a: "A: Verify the domain filter matches the target platform (e.g., Google Flow/Labs or All valid HTTPS domains) and that the cookies have not expired or been logged out in the source browser.",
    },
  };

  function resolveRepoUrl() {
    const host = window.location.hostname;
    if (host.endsWith(".github.io")) {
      const owner = host.slice(0, -".github.io".length);
      const seg = window.location.pathname.split("/").filter(Boolean)[0] || "new-muse";
      return `https://github.com/${owner}/${seg}`;
    }
    return "https://github.com/golsaysea/new-muse";
  }

  const repoUrl = resolveRepoUrl();
  for (const id of ["repo-link", "footer-repo"]) {
    const el = document.getElementById(id);
    if (el) el.setAttribute("href", repoUrl);
  }
  const relEl = document.getElementById("releases-link");
  if (relEl) relEl.setAttribute("href", `${repoUrl}/releases`);

  let lang = "zh";
  try {
    const saved = localStorage.getItem("new-muse-lang");
    if (saved && I18N[saved]) lang = saved;
    else if (navigator.language && !navigator.language.toLowerCase().startsWith("zh")) lang = "en";
  } catch {
    /* ignore */
  }

  let latestManifest = null;
  let snowOn = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function hydrateDownloadLinks() {
    if (!latestManifest) return;
    const v = latestManifest.version || "1.0.25";
    const ffTag = latestManifest.companionFirefox?.version || "1.15.0-y";
    const winExe = `${repoUrl}/releases/download/v${v}/New-muse-${v}-Setup-win-x64.exe`;
    const winZip = `${repoUrl}/releases/download/v${v}/New-muse-${v}-win-x64.zip`;
    const ffZip = `${repoUrl}/releases/download/v${v}/New-muse-Firefox-Companion-${ffTag}.zip`;
    const ffXpi = `${repoUrl}/releases/download/v${v}/New-muse-Firefox-Companion-${ffTag}.xpi`;
    const map = [
      ["dl-win-exe", winExe],
      ["help-dl-desktop", winExe],
      ["dl-win-zip", winZip],
      ["dl-ff-zip", ffZip],
      ["help-dl-firefox", ffZip],
      ["dl-ff-xpi", ffXpi],
    ];
    for (const [id, href] of map) {
      const a = document.getElementById(id);
      if (a) a.setAttribute("href", href);
    }
  }

  function renderReleaseText() {
    const el = document.getElementById("release-status");
    if (!el || !latestManifest) return;
    const dict = I18N[lang];
    const ffTag = latestManifest.companionFirefox?.version || "1.15.0-y";
    el.textContent = dict.rel_ready
      .replace("{v}", latestManifest.version)
      .replace("{ff}", ffTag)
      .replace("{d}", latestManifest.date);
  }

  function applyLang(next) {
    lang = I18N[next] ? next : "zh";
    try {
      localStorage.setItem("new-muse-lang", lang);
    } catch {
      /* ignore */
    }
    document.documentElement.lang = lang === "zh" ? "zh-Hans" : "en";
    const sel = document.getElementById("lang-select");
    if (sel) sel.value = lang;
    const dict = I18N[lang];
    for (const node of document.querySelectorAll("[data-i18n]")) {
      const key = node.getAttribute("data-i18n");
      if (key === "snow_on" || key === "snow_off") {
        node.textContent = snowOn ? dict.snow_on : dict.snow_off;
      } else if (dict[key]) {
        node.textContent = dict[key];
      }
    }
    renderReleaseText();
  }

  const langSel = document.getElementById("lang-select");
  if (langSel) {
    langSel.addEventListener("change", (e) => applyLang(e.target.value));
  }

  let activeTab = "antigravity";
  const codeEl = document.getElementById("snippet-code");
  function renderSnippet() {
    if (codeEl) codeEl.textContent = SNIPPETS[activeTab] || SNIPPETS.antigravity;
  }
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.addEventListener("click", () => {
      activeTab = btn.getAttribute("data-tab") || "antigravity";
      for (const b of document.querySelectorAll(".tab-btn")) b.classList.toggle("active", b === btn);
      renderSnippet();
    });
  }
  const copyBtn = document.getElementById("copy-snippet");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(SNIPPETS[activeTab] || "");
        copyBtn.textContent = I18N[lang].copied_btn;
        setTimeout(() => {
          copyBtn.textContent = I18N[lang].copy_btn;
        }, 1400);
      } catch {
        /* ignore */
      }
    });
  }

  fetch("./releases/latest.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.version) {
        latestManifest = data;
        hydrateDownloadLinks();
        renderReleaseText();
      }
    })
    .catch(() => {
      const el = document.getElementById("release-status");
      if (el) el.textContent = "New-muse v1.0.25 · Firefox Companion v1.15.0-y";
    });

  // Gentle falling snow effect
  const canvas = document.getElementById("snow-canvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  let flakes = [];
  let rafId = 0;

  function resize() {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = Math.min(48, Math.max(18, Math.floor(window.innerWidth / 32)));
    flakes = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: 1 + Math.random() * 2,
      vy: 0.35 + Math.random() * 0.85,
      vx: (Math.random() - 0.5) * 0.4,
      a: 0.2 + Math.random() * 0.45,
    }));
  }

  function step() {
    if (!ctx || !canvas || !snowOn) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const f of flakes) {
      f.y += f.vy;
      f.x += f.vx;
      if (f.y > canvas.height + 4) {
        f.y = -4;
        f.x = Math.random() * canvas.width;
      }
      if (f.x > canvas.width) f.x = 0;
      if (f.x < 0) f.x = canvas.width;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 253, 249, ${f.a})`;
      ctx.fill();
    }
    rafId = requestAnimationFrame(step);
  }

  const toggleBtn = document.getElementById("snow-toggle");
  function syncSnow() {
    if (toggleBtn) toggleBtn.setAttribute("aria-pressed", String(snowOn));
    const labelSpan = toggleBtn?.querySelector("[data-i18n]");
    if (labelSpan) labelSpan.textContent = snowOn ? I18N[lang].snow_on : I18N[lang].snow_off;
    cancelAnimationFrame(rafId);
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (snowOn) rafId = requestAnimationFrame(step);
  }
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      snowOn = !snowOn;
      syncSnow();
    });
  }

  window.addEventListener("resize", resize);
  resize();
  renderSnippet();
  applyLang(lang);
  syncSnow();
})();
