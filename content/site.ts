import type { Author, Release } from "./types";

/**
 * Canonical public URL of New-muse's GitHub Pages website (zero third-party tracking).
 */
export const SITE_URL = "https://golsaysea.github.io/new-muse";

/** How the website and this guide link to the New-muse GitHub repository. */
export const REPO = {
  owner: "new-muse",
  name: "new-muse",
  url: "https://github.com/golsaysea/new-muse",
  cloneUrl: "https://github.com/golsaysea/new-muse.git",
  issuesUrl: "https://github.com/golsaysea/new-muse/issues",
  license: "MIT",
  language: "TypeScript",
  /** Top-level folders a reader can open straight away. */
  folders: ["desktop", "content", "agent-kit", "website", "docs"],
} as const;

export const AUTHOR: Author = {
  name: "New-muse Contributors",
  bio: null,
  sameAs: [],
};

/** Newest first. `url = null` indicates source build / local distribution until release binaries are attached. */
export const RELEASES: Release[] = [
  {
    version: "1.0.25",
    date: "2026-12-30",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Fix Day / Night / Follow-System theme switching by adding themeMode to the settings.set IPC schema allowlist (and fix live 1-second sidebar cat eye-care countdown push in the renderer event bus); redesign Mind-Map Studio to default to a 100% Full-Screen Node Canvas with a draggable mobile-style Floating Bubble on the right edge that pops open and collapses a Floating Workspace Overlay Panel (keeping the full-screen canvas intact underneath); remove the redundant Classic Tree and standalone List View layout modes while merging the Groups & Sessions directory directly inside the floating chat drawer; and add an interactive Game-Style Collapsible Minimap in the bottom-right canvas corner with color-coded node blocks, live camera viewport frame, click-and-drag instant navigation, 1-click Fit All, and Show/Hide persistence.",
        vi: "Sửa triệt để lỗi chuyển chế độ Ban ngày / Ban đêm / Theo hệ thống (bổ sung themeMode vào danh sách lệnh settings.set và bật đẩy đếm ngược mỗi giây cho trợ lý mèo bảo vệ mắt); chuyển Studio Sơ đồ tư duy mặc định sang khung vẽ toàn màn hình 100% kèm nút tròn nổi kiểu điện thoại ở cạnh phải (bấm để bật/thu gọn bảng làm việc nổi mà không thu hẹp sơ đồ); gỡ bỏ hai chế độ Cây nhánh và Danh sách dư thừa (gộp gọn danh sách Nhóm & Phiên chat ngay trong ngăn chat nổi); và thêm Bản đồ thu nhỏ kiểu trò chơi có thể ẩn/hiện ở góc dưới phải hỗ trợ bấm-kéo dịch chuyển tức thì trên sơ đồ lớn.",
        zh: "彻底修复「白天 / 夜间 / 跟随系统」黑白主题切换失效问题（补齐 `settings.set` IPC 白名单并修复侧边栏小猫护眼胶囊每秒实时倒计时推送）；重构思维导图工作室布局，默认 100% 全屏节点画布，右侧边缘新增手机风格可上下拖动的**悬浮小球图标**——点一下在全屏画布上方弹出**悬浮工作窗**（支持标准/加宽宽度切换与 `Esc` 收起），再点一下立刻收起还原全屏大画布；移除冗余的「经典树图」与独立「列表视图」，将群组管理与会话列表整合进悬浮窗群聊顶栏中；并在画布右下角新增游戏风格**可显示/隐藏导图小地图（Minimap）**，彩色缩略展示各类节点、连线与实时视野框，支持点击或拖拽视野框瞬间定位超大导图任意位置并一键居中总览。",
        ja: "ライト／ダーク／システム連動テーマ切替のIPC検証修正とサイドバー猫アイケアの毎秒リアルタイム更新を修復。マインドマップスタジオを既定100%フルスクリーンキャンバスへ刷新し、右端に縦ドラッグ可能なスマホ風フローティングアイコンを配置してフローティング作業パネルをワンクリックで展開・格納できるようにしました。重複していたクラシックツリーと単独リスト表示を整理統合し、右下に表示／非表示切替とクリック＆ドラッグ移動対応のゲーム風ミニマップを追加しました。",
      },
    ],
  },
  {
    version: "1.0.24",
    date: "2026-12-30",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add a cozy Life Helper hub (Ctrl+9) with cute cat & moon-star icons and a live sidebar mini-cat capsule: includes an Eye-Care Break Timer (20m/5m, 40m/5m, 20-20-20, and custom rhythms) with 30s gentle heads-up, multi-display Full-Screen Running Cat Eye-Care Screensaver (3 animated kitten themes: Meadow Orange Cat, Starry Night White Cat, and Cloudberry Tuxedo Cat, optional 2s hold-to-skip strict guard, 5m snooze, and 1-click safe preview), a 4-level Warm Low-Blue-Light desktop filter, and a Safe Scheduled Shutdown / Sleep / Lock Assistant (countdown or 24h clock time, optional Wait-for-Active-AI-Jobs guard, and an unmissable 60-second Sleepy Cat Warning Window with 1-click Cancel or +15m Delay backed by OS-native shutdown /a abort).",
        vi: "Ra mắt Trợ lý đời sống (Ctrl+9) với bộ biểu tượng mèo & trăng sao dễ thương cùng viên nang mèo đếm ngược trên thanh bên: bộ hẹn giờ bảo vệ mắt (20/5, 40/5, 20-20-20 và tuỳ chỉnh) kèm màn hình nghỉ toàn màn hình với chú mèo chạy bộ 3 chủ đề, bộ lọc ánh sáng ấm dịu mắt 4 mức, và Trợ lý hẹn giờ tắt máy / ngủ / khoá màn hình an toàn (chờ tác vụ AI xong, cửa sổ cảnh báo 60 giây kèm huỷ/hoãn tức thì).",
        zh: "全新上线「🐾 生活小助手」（快捷键 `Ctrl+9`）与侧边栏常驻迷你小猫胶囊，打造温暖生活化 AI 伴侣：内置**护眼定时休息提醒**（一键 20分/休5分、40分/休5分、20-20-20 护眼法则与自定义）及**多屏独立全屏「奔跑小猫」护眼屏保**（草地小橘猫 / 星空小白猫 / 云端小奶牛 3 款流畅奔跑动画，支持提前 30 秒柔和预告、推迟 5 分钟、防手滑长按 2 秒退出与一键安全预览）；新增 4 档**暖光防蓝光护眼滤镜**；并新增**安全定时关机 / 睡眠 / 锁屏小助手**（支持倒计时、24 小时指定时刻、智能等待当前 AI 任务队列全部保存完毕再执行，以及最后 60 秒置顶打哈欠小猫提醒窗一键取消或顺延 15 分钟）。",
        ja: "かわいい猫と月星のアイコン＆サイドバーミニカプセル付きの「ライフヘルパー」(Ctrl+9) を新設。目の休憩タイマー（20/5・40/5・20-20-20・カスタム）＆3種類の走る子猫アニメ付きフルスクリーン休憩画面、4段階の暖色ブルーライト軽減フィルター、AIジョブ完了待機と60秒前キャンセル警告付きタイマーシャットダウン／スリープ／ロックを搭載しました。",
      },
    ],
  },
  {
    version: "1.0.23",
    date: "2026-12-30",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Day / Night / Follow-System appearance switching (sidebar footer quick switcher + Settings → General) with an eye-friendly deep charcoal night palette and live Windows titlebar overlay & nativeTheme sync; replace all app, taskbar, tray, website, and Inno Setup installer welcome & progress icons with a cute Moon & Stars glass-jelly M icon backed by a Windows-standard multi-resolution hybrid icon.ico (32-bit DIB frames for 16–128px + 256px PNG, fixing taskbar fallback to the default Electron icon); add Mind-Map Voice Dictation (Voice Note), colorful sticky-note cards, automatic L1/L2/L3 hierarchy depth badges & 1-click Auto Tree layout; add Google Docs-style full document nodes (+ Google Doc) and upgraded Google Sheets-style full modal spreadsheet editors (+ Google Sheet) with cloud link launch & export; and add complete project rename, multi-format export (.nmpack.zip / .md / .json), and import-as-new-project controls.",
        vi: "Thêm chế độ Ban ngày / Ban đêm dịu mắt / Theo hệ thống đồng bộ thanh tiêu đề Windows; thay đồng bộ toàn bộ biểu tượng ứng dụng, thanh tác vụ và trình cài đặt bằng biểu tượng M trăng sao mới chuẩn Windows ICO đa phân giải (khắc phục lỗi hiện biểu tượng Electron); thêm ghi chú giọng nói, giấy nhớ màu, nhãn phân cấp & tự xếp cây Sơ đồ tư duy; bổ sung trình soạn thảo kiểu Google Docs và nâng cấp Google Sheets toàn màn hình; đồng thời bổ sung đổi tên, xuất nhiều định dạng và nhập thành dự án mới.",
        zh: "新增「白天 / 夜间护眼 / 跟随系统」主题一键切换（侧边栏底部与设置页均可秒切，自动联动 Windows 标题栏与全站深色画布）；全新设计可爱**星月蓝金 M 图标**并重构标准 Windows 多分辨率混合 `icon.ico`（彻底修复任务栏退回「E」图标的问题，同步替换安装首页大图、安装进度栏右上角图标与托盘/官网图标）；思维导图新增 **🎤 语音记灵感**（边说边生成彩色便签、自动拆出「中心主题 → 一级 → 二级」多级分支或 Google 风格文档）、便签样式切换、层级徽章与一键「整理脑图树」；新增 **Google 文档大窗编辑器**（标题/待办/语音听写/云端链接直达/导出 `.doc` 与 `.md`）并升级 **Google 表格大窗编辑器**（`A/B/C` 列标、行号、TSV 一键粘回 Google Sheets、导出 `.csv`）；项目栏补齐**重命名项目、多格式导出（`.nmpack.zip` / `.md` / `.json`）与导入为全新项目**。",
        ja: "ライト／目に優しいダーク／システム連動テーマ切替（Windowsタイトルバー自動同期）、月と星をあしらった新しいMアイコン＆Windows標準ハイブリッドICOによるタスクバー・インストーラー統一、マインドマップ音声入力・付箋カード・階層バッジ＆自動ツリー整列、Googleドキュメント風エディタ＆強化版スプレッドシートエディタ、プロジェクト名変更・複数形式エクスポート・新規プロジェクトインポートを追加しました。",
      },
    ],
  },
  {
    version: "1.0.22",
    date: "2026-12-30",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Upgrade Mind-Map Studio groups with drag-in auto-join & docking, 1-click Expand/Fold large full-size Employee cards neatly arranged beneath the group inside a soft department tray (with individual right-click control on every card), drag-out free positioning while preserving group membership badges, and 1-click Dock recall; add Canva as a dedicated persistent-session platform across Accounts, Cookie Burn-Sync, and Mind-Map browser components; and add a Local Unpacked Chrome Extension Manager under Settings → Browser Extensions supporting MV2/MV3 extensions across Muse, Canva, ChatGPT, and Flow windows with a native Extensions top menu bar to open Popup and Options UIs directly inside each session.",
        vi: "Nâng cấp nhóm trên Sơ đồ tư duy: kéo thả nhân viên vào thẻ nhóm để tự gia nhập & xếp gọn, bấm Mở rộng / Thu gọn để bung toàn bộ nhân viên thành thẻ lớn dễ đọc ngay bên dưới nhóm (chuột phải điều khiển từng người), kéo ra ngoài vẫn giữ nguyên tư cách thành viên kèm nút Về nhóm; bổ sung nền tảng Canva độc lập trong Kho tài khoản & Sơ đồ tư duy; và ra mắt Trình quản lý tiện ích Chrome cục bộ (Cài đặt → Tiện ích trình duyệt) hỗ trợ nạp tiện ích giải nén MV2/MV3 vào cửa sổ Muse / Canva / ChatGPT / Flow kèm thanh menu mở nhanh Popup và Options.",
        zh: "全面升级思维导图群组交互：支持将外部员工卡片直接拖进群组卡片自动入组并收纳归队；群组新增「展开 / 收起」按钮，点击后在群组正下方以完整大卡片整齐排布全组成员（配部门虚线区框与连线，每张大卡片均可单独右键控制/对话/换号），且把员工卡片拖到框外自由摆放时仍保留群组成员身份与徽章（支持一键归队）；账号池、Cookie 同步与思维导图组件正式新增 **Canva 专属平台**；并在「设置 → 浏览器插件」新增**本地解压版 Chrome 插件管理器**，支持把 MV2/MV3 插件（如 Canva 字幕断行助手）按范围挂载到 Muse / Canva / ChatGPT / Flow 内置浏览器窗口，窗口顶部自动提供「插件」菜单栏一键打开插件 Popup 弹窗与 Options 设置页。",
        ja: "マインドマップのグループ機能を強化：外部社員カードのドラッグ＆ドロップによる自動参加・格納、グループ直下への大判カード一括展開／折りたたみ（各カードの右クリック個別操作に対応）、枠外へ自由にドラッグしても所属を維持する仕様とワンクリック整列を追加。さらにCanva専用プラットフォーム（アカウント管理・Cookie同期・ブラウザノード）および「設定 → ブラウザ拡張機能」にローカル展開版Chrome拡張マネージャ（Muse/Canva/GPT/Flow窓へのスコープ別ロードとPopup/Options起動メニュー）を搭載しました。",
      },
    ],
  },
  {
    version: "1.0.21",
    date: "2026-12-29",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add PureRef-style drill-down Visual Moodboard nodes (+ Board) in Mind-Map Studio: the outer AI Mind Map displays a live collage preview card wired to AI employees and groups; double-clicking or clicking Open Board enters an infinite PureRef canvas (dark/charcoal/light backgrounds, drag-and-drop or Ctrl+V multi-image ingest, aspect-locked resize, high-res lightbox, sticky idea notes, grouping sections, 1-click Auto-Pack masonry layout, and .nmpack.zip export); includes a collapsible In-Board AI Discussion Drawer to share the entire board or marquee-selected images & notes directly with Muse employees or AI groups and pin AI replies back as sticky notes, with 1-click return to the main AI Mind Map; plus fixes right-click Muse avatar direct chat IPC routing.",
        vi: "Bổ sung nút Bảng ảnh cảm hứng kiểu PureRef có thể mở toàn màn hình (+ Board) trong Studio Sơ đồ tư duy: ngoài sơ đồ AI hiển thị thẻ ghép ảnh xem trước nối trực tiếp vào nhân viên/nhóm AI; nhấp đúp để bước vào không gian bảng ảnh PureRef vô hạn (nền tối/sáng, kéo thả & Ctrl+V dán nhiều ảnh, phóng to thu nhỏ giữ tỉ lệ, hộp xem ảnh lớn, ghi chú ý tưởng, khung phân nhóm, tự động xếp lưới và xuất gói .nmpack.zip), kèm ngăn thảo luận AI ngay trong bảng để chia sẻ toàn bộ hoặc vùng chọn cho nhân viên/nhóm AI cùng xem và ghim câu trả lời thành ghi chú mới, bấm 1 nút quay về sơ đồ chính.",
        zh: "在思维导图工作室新增可钻入式「类 PureRef 图片灵感板」节点（`+ 图片板`）：外层 AI 思维导图上展示实时多图拼贴预览卡片并可连线至 AI 员工或群组；双击或点击「进入图片板」即切入无限缩放的 PureRef 自由画板（深灰/炭黑/浅白背景、拖放/Ctrl+V 粘贴多张参考图、等比缩放、高清大图灯箱、彩色思路便签、主题分区框、一键瀑布流自动排版与 `.nmpack.zip` 独立打包）；内置侧边「板内 AI 讨论抽屉」，可将整块图片板或框选中的局部参考图+便签直接发给 Muse 员工或群组一起看，并支持把 AI 建议一键贴为新便签放进画板，点左上角随时退回外层 AI 主导图；同步修复右键 Muse 头像直聊的 IPC 通道调用。",
        ja: "マインドマップスタジオにPureRef風のドリルダウン型ビジュアルムードボードノード(+ ボード)を追加。外側のAIマインドマップ上ではリアルタイムのコラージュプレビューカードとして表示され、AI社員やグループへ配線可能。ダブルクリックで無限ズーム対応のPureRefキャンバスへ入り、ドラッグ＆ドロップやCtrl+Vでの複数画像貼付、比率維持リサイズ、拡大ライトボックス、付箋メモ、セクション枠、自動整列、.nmpack.zip出力に加え、ボード内の折りたたみ式AIディスカッションドロワーから全体または選択領域をAI社員・グループへ送信して返答を付箋として貼り付け、ワンクリックでメインマップへ戻れます。",
      },
    ],
  },
  {
    version: "1.0.20",
    date: "2026-12-29",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Reorder the main sidebar to place Automation Workbench first and rename the second hub to Mind-Map Studio; add global right-click AI avatar context menus (direct floating chat on the current screen + in-place browser control window with a bottom-right release bar, eliminating unwanted redirects to Accounts); overhaul Accounts with 2nd-level status sub-filters and 3 local view modes (compact collapsible cards by default showing name, active status, assignment, proxy and daily count with 1-click Expand Details, plus compact List and full Expanded preview); and add native editable Table nodes (with Excel/Google Sheets Ctrl+V paste, CSV export, and Markdown dispatch to Muse AI) plus PureRef-style standalone .nmpack.zip inspiration packs & image-folder import on the Mind-Map canvas.",
        vi: "Đưa Bàn làm việc tự động lên vị trí đầu tiên và đổi tên mục thứ hai thành Studio Sơ đồ tư duy; bổ sung menu chuột phải trên ảnh đại diện AI để chat trực tiếp và mở cửa sổ điều khiển ngay tại trang hiện tại (không còn bị chuyển sang trang Tài khoản); tinh gọn trang Tài khoản với bộ lọc cấp 2 và 3 chế độ hiển thị (thẻ rút gọn có nút Mở rộng chi tiết làm mặc định, danh sách gọn và thẻ đầy đủ); đồng thời bổ sung nút Bảng tính chỉnh sửa trực tiếp (dán từ Excel/Google Sheets, xuất CSV, gửi thẳng cho Muse AI) cùng gói cảm hứng độc lập .nmpack.zip kiểu PureRef trên sơ đồ tư duy.",
        zh: "将「自动化工作台」调整至左侧首位并将工作室更名为「思维导图工作室」；全局新增 AI 头像右键菜单（当前页浮窗直接对话 + 原地弹出控制窗与右下角收回浮条，彻底告别点控制时强制跳转账号设置）；账号配置新增二级状态分类筛选与 3 种视图模式（默认精简折叠卡片只露名称/状态/用途/代理/今日任务，点「展开详情」按需展开，另支持紧凑列表与大图预览）；并在思维导图工作室原生新增可编辑「表格节点」（支持 Excel/谷歌表格 Ctrl+V 一键粘贴建表、导出 CSV、连线转 Markdown 喂给 Muse AI）及类 PureRef 独立灵感包（`.nmpack.zip` 打包/展开与图片文件夹导入）。",
        ja: "自動化ワークベンチをサイドバー先頭に配置し、マインドマップスタジオへ改称。AIアバター右クリックによる現在画面での直接チャット＆画面遷移なしのコントロール窓操作、アカウント一覧の2段階フィルタ＆3表示モード（省スペース折りたたみカード既定・コンパクトリスト・詳細プレビュー）、さらにマインドマップ上での編集可能テーブルノード（Excel/Sheets貼付・CSV出力・Muse AI送信）およびPureRef風の独立インスピレーションパック(.nmpack.zip)を追加しました。",
      },
    ],
  },
  {
    version: "1.0.19",
    date: "2026-12-28",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add pure in-memory KeePass (.kdbx 3.1/4.x & XML) offline unlock with exact-HTTPS-domain manual click-to-fill and 2FA TOTP copy; add single-domain Cookie JSON / Netscape burn-after-reading import & export (overwriting and clearing the clipboard immediately) plus PBKDF2+AES-GCM encrypted backups compatible with Firefox; add idle account window auto-hibernation & 1-click RAM reclaim across Muse and external browser windows; bundle an independently maintained companion Firefox Multi-Account Extension -Y (v1.15.0-y, English workflow default) with per-container Cookie login, Permission Manager & account protection locks, and live bidirectional New-muse <-> Firefox account/cookie/permission interop; and launch an upgraded bilingual Promo landing page and dedicated Online Help Center (help.html).",
        vi: "Bổ sung mở khoá KeePass (.kdbx 3.1/4.x & XML) thuần trong bộ nhớ RAM kèm điền biểu mẫu thủ công theo đúng tên miền HTTPS và sao chép mã 2FA; bổ sung đồng bộ Cookie JSON / Netscape tự huỷ bảng tạm ngay sau khi nhập cùng tệp sao lưu mã hoá PBKDF2+AES-GCM tương thích Firefox; thêm chế độ tự ngủ đông cửa sổ tài khoản nhàn rỗi để tiết kiệm RAM; phát hành kèm tiện ích Firefox đa tài khoản bản độc lập -Y (v1.15.0-y) hỗ trợ nhập Cookie đăng nhập theo từng container, quản lý quyền & khoá bảo vệ tài khoản chính, đồng bộ hai chiều với New-muse và nâng cấp trang giới thiệu cùng Trung tâm trợ giúp trực tuyến.",
        zh: "新增 KeePass（.kdbx 3.1/4.x 与 XML）离线纯内存解锁、精确 HTTPS 域名手动点选填表及 2FA 动态码复制；新增单域名 Cookie JSON / cookies.txt 阅后即焚快速同步（剪贴板导入后自动乱码覆写清空）及兼容火狐的 PBKDF2+AES-GCM 加密互导包；新增 Muse 与外接账号窗口闲置自动休眠瘦身与一键休眠；随发版附带独立维护的「火狐多账户管理-Y」配套插件（v1.15.0-y，英语语系优化），新增单容器 Cookie 免密登录、权限管理与主号保护锁及 New-muse ↔ 火狐双向账号/Cookie/权限互导；并上线全新中英双语推广主页与独立在线帮助中心（help.html）。",
        ja: "メモリ内のみのKeePass (.kdbx 3.1/4.x) オフラインロック解除とHTTPS完全一致ドメイン手動入力、クリップボード自動消去付きCookie同期、アイドルウィンドウ自動休止を追加。さらに独自メンテナンスのFirefox連携拡張機能 -Y (v1.15.0-y：コンテナ別Cookieログイン・権限管理・双方向アカウント同期) および新しい紹介ページ・ヘルプセンターを同時公開しました。",
      },
    ],
  },
  {
    version: "1.0.18",
    date: "2026-12-28",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Merge Pro Creation Mode directly into the Studio Composer & Batch Editor (platform-adaptive model selector, Google Flow first/last frame vs 1–4 multi-reference slots with 1-click frame swap, aspect ratio, duration, resolution, and Colab H3 multi/mv modes); add a local loopback Firefox Multi-Account Manager Bridge (127.0.0.1:19774 with OS-Vault Bearer Token) enabling both Studio/Batches and free Muse AI employees (via 1-click dispatch buttons in direct & group chats) to drive low-RAM multi-container video generation; and add a hardened Native Auto-Approver & Domain Firewall (hard-locked manual confirmation on payments/deletes/publishing, editable domain whitelist/blacklist with consecutive-block alerts, compliant anti-loop smart follow-ups, and a 4-card daily audit log).",
        vi: "Tích hợp Chế độ sáng tạo chuyên nghiệp ngay trong khung nhập Studio & Hàng loạt (chọn mô hình theo nền tảng, chế độ khung đầu/cuối với nút đổi chỗ hoặc 1–4 ảnh tham chiếu cho Google Flow, tỉ lệ, thời lượng, độ phân giải và Colab H3); thêm Cầu nối cục bộ 127.0.0.1 tới trình duyệt Firefox đa tài khoản (Token lưu mã hoá trong Vault) để cả Studio, Hàng loạt và nhân viên AI Muse miễn phí đều có thể đẩy trực tiếp sang Firefox tạo video tiết kiệm RAM; đồng thời bổ sung Bộ tự động phê duyệt & Tường lửa tên miền tích hợp (khoá cứng thủ công cho thanh toán/xoá/đăng công khai, danh sách trắng/đen kèm cảnh báo chặn liên tiếp, quy tắc tiếp sức chống lặp vô hạn và nhật ký kiểm toán theo ngày).",
        zh: "将「专业创作模式」直接融合进工作台对话输入框与批量堆叠（切换 Google Flow / Nano Banana / Colab H3 / ChatGPT / 火狐引擎自动亮出对应模型、首尾帧含一键互换或 1~4 张多参考图槽位、画幅比例、时长与分辨率）；新增本机「火狐多账户管理」回环桥接（127.0.0.1:19774，Token 加密存系统保险箱），让工作台、批次及免费 Muse AI 员工单聊/群聊均可一键派单至火狐多容器低内存出片；并原生吸收加固版「智能自动审批与域名防火墙」（高危支付/删号/公开发布硬锁人工确认、黑白名单与连续拦截告警、合规防空转智能跟进规则表及今日汇总审计日志）。",
        ja: "プロ制作パラメータ（Google Flowの最初/最終フレーム・複数参照画像・モデル・アスペクト比・Colab H3など）をスタジオ入力欄とバッチへ直接統合し、ローカルのFirefoxマルチアカウント管理ブリッジ（127.0.0.1:19774）および無料Muse AIスタッフからのワンクリック動画生成ディスパッチ、さらに強化されたネイティブ自動承認＆ドメインファイアウォールを追加しました。",
      },
    ],
  },
  {
    version: "1.0.17",
    date: "2026-12-28",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Streamline navigation into 2 core hubs with sleek top secondary tab bars — Workspace (Mind Map | Account Setup) and Automation Workbench (Create & Ask | Queue | Batch | Library) — while keeping full backwards compatibility for all routes and Ctrl+1..8 shortcuts; and unify Multi-Platform accounts (ChatGPT, Google Flow, Arena AI, Hedra, Social/Web) across the entire Automation Workbench with rich Markdown + TTS chat replies, unified Queue counts/filtering, unified Library media gallery with 1-click open/reveal, and a combined multi-platform sidebar account roster.",
        vi: "Tinh gọn thanh điều hướng thành 2 trung tâm chính kèm thanh chuyển tab cấp 2 trên đầu — Không gian đội ngũ (Sơ đồ tư duy | Cấu hình tài khoản) và Bàn làm việc tự động (Tạo & Hỏi đáp | Hàng chờ | Hàng loạt | Thư viện) — vẫn giữ trọn mọi đường dẫn và phím tắt Ctrl+1..8; đồng thời hợp nhất toàn bộ tài khoản đa nền tảng (ChatGPT, Google Flow, Arena AI, Hedra, Web) vào Bàn làm việc tự động với câu trả lời Markdown kèm đọc to giọng nói, bộ đếm & lọc Hàng chờ thống nhất, bộ sưu tập tác phẩm đa nền tảng ngay trong Thư viện và danh sách tài khoản tổng hợp ở thanh bên.",
        zh: "侧边栏导航精简重构为「工作室（思维导图｜账号配置）」与「自动化工作台（生成与问答｜队列｜批次｜素材库）」两大核心中心 + 顶部二级切换栏（完整兼容所有旧路径与 Ctrl+1~8 快捷键）；同时把 ChatGPT、Google Flow、Arena AI、Hedra 等多平台账号全面融合进自动化工作台：支持富文本问答与离线语音朗读、多平台队列计数与统一筛选、素材库一键浏览与打开多平台图文/视频成品，以及侧边栏多平台账号总览。",
        ja: "サイドバーを「ワークスペース（マインドマップ｜アカウント設定）」と「自動化ワークベンチ（作成・質問｜キュー｜バッチ｜ライブラリ）」の2大ハブ＋上部サブタブに統合し、ChatGPT・Google Flow・Arena AI・Hedraなどのマルチプラットフォームアカウントを質問・キュー・バッチ・ライブラリ全体へシームレスに統合しました。",
      },
    ],
  },
  {
    version: "1.0.16",
    date: "2026-12-28",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add privacy-first voice input and local AI speech playback across all 4 in-app chat surfaces (Studio Composer & Answers, Mind-Map Direct Employee Chat, Group Multi-Employee Chat, and Task Detail Replies): click the Voice button for free OS native dictation (Win+H, supporting mixed Chinese & English) or optional in-app Whisper API transcription using your saved External Account API key — always asking explicit confirmation before enabling the microphone and revoking/releasing it immediately on stop; plus offline 1-click Speak buttons and an opt-in Auto-Speak toggle (off by default) on AI replies.",
        vi: "Bổ sung nhập giọng nói an toàn và đọc to câu trả lời AI trên toàn bộ 4 khung trò chuyện trong ứng dụng (Xưởng sáng tạo, Chat riêng trên Sơ đồ tư duy, Chat nhóm nhiều nhân viên và Nhắn tiếp trong chi tiết việc): bấm nút Giọng nói để bật đọc chính tả hệ thống miễn phí (Win+H, hỗ trợ Trung-Anh) hoặc ghi âm chuyển chữ qua Whisper API bằng API Key đã lưu — luôn hỏi xác nhận trước khi bật micro và thu hồi ngắt ngay khi dừng; kèm nút Đọc to ngoại tuyến trên từng câu trả lời và công tắc Tự đọc (mặc định tắt).",
        zh: "在软件内全部 4 处对话界面（工作台问答、思维导图单人对话、群组多人聊天、员工任务继续回复）全面上线语音输入与 AI 回复朗读：点击「语音」按钮可一键确认唤起免费 Windows 原生中英混说听写（Win+H），或切换软件内录音走已配置账号池的 Whisper 兼容接口转文字（每次开麦先弹窗确认、停录立即释放硬件并收回权限）；同时在每条 AI 回复新增本机离线「朗读 / 停止」按钮及默认关闭的「自动朗读」开关。",
        ja: "アプリ内すべてのチャット画面（スタジオ、マインドマップ個別チャット、グループチャット、タスク返信）に音声入力とAI返信の音声読み上げを追加しました。無料のOS標準音声入力（Win+H）および保存済みAPIキーによるWhisper録音文字起こしに対応し、マイク起動時は毎回確認・停止時に即座に解放されます。",
      },
    ],
  },
  {
    version: "1.0.15",
    date: "2026-12-27",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Enable privacy-first voice chat in interactive Muse takeover and external AI browser windows with mandatory per-opening confirmation: microphone access is OFF by default, pops an explicit confirmation dialog (defaulting to Deny) on every window session, shows a live active-mic title badge, immediately revokes access and reloads active streams to release OS mic hardware on close/hide/navigation, keeps background automation windows and camera/location/screen/USB strictly blocked, preserves disable_non_proxied_udp on dedicated proxies, and adds macOS NSMicrophoneUsageDescription.",
        vi: "Bật trò chuyện giọng nói an toàn trong cửa sổ điều khiển Muse và trình duyệt AI ngoài với cơ chế xác nhận bắt buộc mỗi lần mở: micro mặc định luôn tắt, luôn hiện hộp thoại xác nhận (mặc định Từ chối) cho từng phiên cửa sổ, hiện nhãn Micro đang bật trên thanh tiêu đề, tự thu hồi và ngắt micro ngay khi đóng/ẩn/chuyển trang, luôn chặn toàn bộ cửa sổ nền và camera/vị trí/quay màn hình/USB, giữ nguyên chống rò rỉ WebRTC cho proxy riêng và bổ sung NSMicrophoneUsageDescription trên macOS.",
        zh: "在交互式 Muse 接管窗口及外接 AI 浏览器窗口（ChatGPT 等）中安全开放语音对话并强制每次开启弹窗确认：麦克风权限默认始终关闭，每次打开窗口请求语音都会弹出原生确认框（默认高亮“拒绝”），允许后标题栏实时显示「🎙 麦克风已开启」提示，关闭/隐藏窗口或跳离域名后立即收回权限并主动断开音频流释放系统硬件；后台自动化窗口及摄像头/定位/录屏/USB 等高敏权限一律硬拒绝，独立代理账号严格保留 WebRTC 防泄漏策略，并补齐 macOS 麦克风权限声明。",
        ja: "Muse操作ウィンドウおよび外部AIブラウザでの音声チャットに対応しました。マイク権限はデフォルトで常にオフとし、ウィンドウを開くたびに確認ダイアログ（デフォルトは拒否）を表示し、ウィンドウを閉じる・隠すと即座に権限を取り消してマイクを解放します。バックグラウンド自動化ウィンドウやカメラ・位置情報・画面共有は引き続き完全にブロックされます。",
      },
    ],
  },
  {
    version: "1.0.14",
    date: "2026-12-27",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Turn the built-in Mind Map into a free visual canvas + multimodal Muse bridge: Ctrl+V paste or drag-and-drop screenshots, Google Sheets tables (with inline images), Pinterest image packs/folders, and public inspiration URLs straight onto visual Idea cards with thumbnail collages; import & export complete mind maps (.xmind with embedded images, FreeMind .mm, OPML, Markdown, JSON); and wire real multi-image attachments (referenceIds) through Employee Tasks, Group Sessions, and the 1-click Send-to-Muse dialog so Muse AI employees receive both your mind-map thoughts and all reference images together.",
        vi: "Nâng cấp Sơ đồ tư duy thành bảng trắng hình ảnh & cầu nối đa phương thức tới Muse: dán Ctrl+V hoặc kéo thả ảnh chụp màn hình, bảng Google Sheets (kèm ảnh), bộ ảnh/thư mục Pinterest và liên kết web công khai thành thẻ ý tưởng có ảnh thu nhỏ; nhập/xuất trọn bộ sơ đồ từ XMind (.xmind kèm ảnh bên trong), FreeMind (.mm), OPML, Markdown, JSON; đồng thời thông tuyến đính kèm nhiều ảnh thật vào Nhân viên & Nhóm Muse để gửi cả ý tưởng lẫn toàn bộ ảnh tham khảo chỉ bằng 1 chạm.",
        zh: "将内置思维导图升级为「免费图文白板导图 + 外部导图导入导出 + 图文直传 Muse 员工」：支持画布直接 Ctrl+V 粘贴或拖拽网页截图、Google 表格（自动解析表格文字与内嵌图片）、Pinterest 参考图包/文件夹及公开灵感链接，自动生成带缩略图拼图的视觉灵感卡；支持一键整张导入/导出主流免费导图（XMind .xmind 连同内置图片一并导入、FreeMind .mm、幕布/GitMind .opml、Markdown 与 JSON）；全面打通 Muse AI 员工单聊与群组的多图附件传输链路（referenceIds），实现一键打包整条分支或整张导图的文字与所有参考图直发 Muse 干活。",
        ja: "内蔵マインドマップを画像対応ビジュアルボードへ強化し、スクリーンショット・Googleスプレッドシート・Pinterest画像パックの貼り付け/ドロップ、XMind/FreeMind/OPML/Markdownの入出力、およびMuseスタッフ/グループへの画像付き一括送信に対応しました。",
      },
    ],
  },
  {
    version: "1.0.13",
    date: "2026-12-27",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Overhaul Mind-Map right-click menus with viewport clamping, scroll wheel support, and compact 2-level submenus (eliminating clipping and duplicate items); fix right-click Muse login & auto-bind with a global lease-safe retry queue that persists across navigation and filters unhealthy proxies; show 100% of Muse pool accounts (removing the 4-item limit and adding 1-click login-and-bind for pending accounts); add account binding controls across Mind-Map Inspector, Master Library, and Accounts cards, plus two-way sync between Mind-Map browser mounting and the Multi-Platform External Account Pool.",
        vi: "Thiết kế lại menu chuột phải Sơ đồ tư duy gọn gàng với phân cấp 2 tầng có thanh cuộn không tràn màn hình; sửa lỗi đăng nhập & tự gắn tài khoản Muse bằng hàng đợi toàn cục an toàn phiên có tự thử lại và lọc proxy chưa kiểm; hiển thị đầy đủ 100% tài khoản Muse trong kho (bỏ giới hạn 4 dòng); bổ sung nút gắn/đổi tài khoản ngay trong Thuộc tính nút, Tổng kho và thẻ Tài khoản cùng đồng bộ 2 chiều giữa trình duyệt trên Sơ đồ và Kho tài khoản đa nền tảng.",
        zh: "全面重构思维导图右键菜单为「带滚轮自适应高度 + 二级折叠分类」（彻底解决菜单过长被裁切和重复项问题）；修复右键登录新 Muse 账号无法自动绑定的问题（升级为跨路由持久化的全局租约安全自动绑定队列，等登录释放锁后再绑定并自动重试，同时过滤未检测异常代理）；解除绑定列表最多只显示 4 个账号的截断并展示全部 Muse 账号池状态；在导图右侧属性面板、全局总库卡片以及「账号」页 Muse 卡片上同步新增一键绑定/换绑/解绑入口，并实现导图挂载浏览器组件与多平台外部账号池的双向实时互通。",
        ja: "マインドマップの右クリックメニューをスクロール対応の2階層カテゴリに刷新し、グローバル自動紐付けキューの安定化、全Museアカウント池の完全表示、インスペクタ・ライブラリ・アカウント画面への紐付け操作追加および外部アカウント池との双方向同期を行いました。",
      },
    ],
  },
  {
    version: "1.0.12",
    date: "2026-12-26",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Multi-Platform Account Pool in Accounts (separate tabs for Muse, ChatGPT, Flow / Google, Arena AI, Hedra, and Social / Custom Web) with per-account isolated persistent cookie browsers, dedicated proxies, and OS-Vault API keys; share accounts across Mind-Map browser nodes, Studio Composer, and Batch Queue with both automatic API batch rotation and assisted browser queues (auto-fill prompt + one-click download capture + auto-advance).",
        vi: "Nâng cấp mục Tài khoản thành Kho tài khoản đa nền tảng (tách riêng Muse, ChatGPT, Flow / Google, Arena AI, Hedra, Web / MXH) với trình duyệt giữ Cookie cô lập, proxy riêng và khoá API Vault; dùng chung trên Sơ đồ tư duy, Bàn làm việc và Hàng loạt (chạy tự động qua API hoặc hàng chờ trình duyệt tự điền prompt + thu tệp vừa tải & chuyển lượt tiếp).",
        zh: "全面升级「账号」页为多平台统一账号池（分设 Muse 账号、ChatGPT、Flow / Google、Arena AI、Hedra、社媒/网页 6 大分类），支持独立持久化登录浏览器、独立代理与 Vault 加密 API 密钥；一次添加即可在思维导图、工作台与批量队列全局复用（API 账号支持全自动轮询批量生成，网页登录账号支持半自动轮询弹窗填词 + 一键抓取刚下载成片并自动推进下一条）。",
        ja: "アカウント画面をマルチプラットフォーム対応（Muse / ChatGPT / Flow・Google / Arena AI / Hedra / ソーシャル・Web）に拡張し、マインドマップ・スタジオ・バッチ生成で共通利用できるようにしました。",
      },
    ],
  },
  {
    version: "1.0.11",
    date: "2026-12-26",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add 1-click direct Muse account creation, login & auto-bind right from any employee node on the Mind Map (including an inline Sign In button on unbound employees and instant binding of existing ready accounts); add dedicated ChatGPT and Google Flow login-browser presets with 1-click employee mounting and optional per-component proxy binding.",
        vi: "Bổ sung đăng nhập tài khoản Muse mới & tự gắn ngay từ menu chuột phải nút nhân viên trên Sơ đồ tư duy (kèm nút Đăng nhập nhanh trên thẻ chưa gắn và gắn nhanh tài khoản rời sẵn sàng); thêm sẵn mẫu trình duyệt đăng nhập ChatGPT & Google Flow gắn 1 chạm cho nhân viên cùng tuỳ chọn proxy riêng từng trình duyệt.",
        zh: "支持在思维导图员工节点右键（及未绑定卡片快捷按钮）一键「新建并登录 Muse 账号且登录完成自动绑定」以及一键绑定已有闲置账号；新增「ChatGPT（独立登录浏览器）」与「Google Flow（独立登录浏览器）」右键一键挂载给员工并立即弹窗登录，同时支持为每个外部浏览器组件单独选择本机 VPN 或代理池独立代理。",
        ja: "マインドマップ上のスタッフノード右クリックからの新規Museアカウント作成・ログイン・自動紐付けと、ChatGPT / Google Flow専用ログインブラウザのワンクリック接続および個別プロキシ設定を追加しました。",
      },
    ],
  },
  {
    version: "1.0.10",
    date: "2026-12-26",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Native Mind-Map Browser Component Nodes (Custom Web Browser for any URL, Google Flow, Hedra, Facebook/Meta Business, YouTube Studio) with isolated per-slot persistent login sessions, bottom-to-top mounting onto Muse Employees & Groups, and a two-way local browser bridge: automatically shares desensitized URLs and visible page summaries with Muse (zero passwords/cookies ever leave your PC), renders approval cards for Muse-proposed browser actions with safe non-password prompt auto-fill, and lets users capture live page state & recent downloads right back into chat.",
        vi: "Bổ sung nút Thành phần trình duyệt web gốc trên Sơ đồ tư duy (mọi URL tuỳ chọn, Google Flow, Hedra, Facebook/Meta Business, YouTube Studio) có phân vùng đăng nhập giữ Cookie riêng biệt, cổng gắn trực tiếp vào Nhân viên/Nhóm Muse và cầu nối hai chiều an toàn: tự động chia sẻ URL & tóm tắt trang đã lọc nhạy cảm cho Muse (tuyệt đối không gửi mật khẩu/Cookie), hiển thị thẻ xác nhận thao tác tự điền nội dung an toàn và lấy nhanh trạng thái trang + tệp tải về trả lại cuộc trò chuyện.",
        zh: "新增导图原生「浏览器组件节点 + Muse 双向桥接」：支持任意网址通用网页组件及 Google Flow / Hedra / Facebook 发帖后台 / YouTube Studio 预设，支持多账号独立持久化登录槽位（凭据与 Cookie 永不出本机）；组件节点可通过底部挂载口直接连到 Muse 员工或群组，自动向 Muse 同步脱敏后的网址与当前页面摘要（绝不传密码/Cookie），并在单人/群组对话中提供人工确认执行卡（一键唤起组件浏览器并安全填入主输入框）以及一键采集页面状态与最新下载成片回传给 AI。",
        ja: "マインドマップ上にブラウザコンポーネントノード（任意URL・Google Flow・Hedra・Facebook・YouTube Studio）とMuse従業員との双方向ローカルブリッジを追加しました。",
      },
    ],
  },
  {
    version: "1.0.9",
    date: "2026-12-26",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Local Mind-Map Brainstorming (Idea cards with color tags, stages, double-click creation, Tab child / Enter sibling keyboard branching, subtree collapse) connected bidirectionally with live 1-on-1 AI Chat and Group Relay (send full branch context to AI and extract AI replies straight back onto the canvas); add one-click 8-Group US/CA/AU/NZ Christian Short-Form Studio blueprint (3 mid-office hubs + 5 specialized content teams + English Hook/SOP/Pinned-Prayer CTA assets + sequel loop); simplify desktop UI and Windows installer strictly to Simplified Chinese and English.",
        vi: "Bổ sung chế độ phát tán ý tưởng cục bộ trên Sơ đồ tư duy (thẻ Ý tưởng phân màu & giai đoạn, nhấp đúp tạo mới, phím Tab thêm nhánh con / Enter thêm nhánh ngang, gập mở nhánh) liên thông hai chiều với Chat AI trực tiếp & Phòng họp nhóm; thêm khung 8 nhóm sản xuất video ngắn Cơ Đốc (Mỹ/Canada/Úc/NZ) một chạm kèm SOP & vòng lặp tiếp phần 2; tinh gọn giao diện và trình cài đặt chỉ giữ Tiếng Trung giản thể và Tiếng Anh.",
        zh: "新增本地思维发散模式（彩色/阶段想法节点、双击画布新建、Tab 长子分支 / Enter 加同级分支、子分支折叠展开）并与单人 AI 实时对话及群组多轮接力双向打通（一键携整条分支找 AI 发散、AI 回复一键拆成思维分支回流画布）；内置「美加澳新基督教短视频 8 组团队框架」一键蓝图（3 中台 + 5 内容专项组 + 英文 Hook/置顶代祷 SOP 资产 + 续贴闭环）；软件界面与 Windows 安装向导精简为仅保留简体中文与 English。",
        ja: "ローカル発想マップ（Ideaノード・Tab/Enter分岐・折りたたみ）とライブAI双方向連携、8チーム動画スタジオ構成テンプレートを追加し、UIとインストーラーを中国語（簡体字）・英語の2言語に整理しました。",
      },
    ],
  },
  {
    version: "1.0.8",
    date: "2026-12-23",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add 12 Antigravity MCP workflow/browser tools with local Chrome/Edge/Brave detection & CDP bridge + persistent tool login windows; add Bulk Custom-Domain Email Import with a Safe-Batch Guided Login Queue (auto email prefill, cooldowns, zero password storage); add Multi-Project Mind-Map Switcher, Global Master Library with broken-account force-detach/force-delete & orphan node cleanup, canvas-node Muse browser takeover, 1-click individual & group-wide approvals, and Active Multi-Round Group Relay Chat.",
        vi: "Bổ sung 12 công cụ MCP Antigravity điều khiển sơ đồ & trình duyệt (nhận diện Chrome/Edge/Brave cục bộ, cầu nối CDP và cửa sổ đăng nhập lưu phiên riêng); thêm nhập hàng loạt email tên miền riêng kèm hàng chờ đăng nhập theo đợt an toàn (tự điền email, nghỉ chống khoá, không lưu mật khẩu); nâng cấp Đa dự án Sơ đồ tư duy, Tổng kho toàn cục với xoá cưỡng chế nhân viên/tài khoản hỏng & dọn nút mồ côi, điều khiển cửa sổ Muse trực tiếp từ nút, phê duyệt nhanh cá nhân/toàn nhóm và thảo luận nhóm tiếp sức nhiều vòng chủ động.",
        zh: "新增 12 个 Antigravity MCP 工作流与浏览器控制工具（自动识别本机 Chrome/Edge/Brave、支持 CDP 接管及内置持久登录窗口）；新增自有域名邮箱批量导入与安全分批登录队列（自动填邮箱、分批冷却防风控、绝不存密码）；新增多项目思维导图切换、全局统库（全员/全组/模板跨项目调用、故障员工强制解绑/强制删除与孤儿节点一键清理）、节点右键直接接管 Muse 窗口、单人/整组一键批准与多轮主动接力群聊。",
        ja: "ローカル Chrome/Edge/Brave 検出・CDPブリッジ・永続ログイン窓口を備えた12個の Antigravity MCP ツールを追加。独自ドメインメールの一括取り込み＆安全バッチログインキュー（メール自動入力・冷却待機・パスワード非保存）、マルチプロジェクト切替、全スタッフ・テンプレートを集約するマスターライブラリ（異常スタッフ強制削除・孤立ノード整理）、ノード右クリックからの Muse ブラウザ操作、個別・グループ一括承認、複数ラウンド自律リレー議論を搭載しました。",
      },
    ],
  },
  {
    version: "1.0.7",
    date: "2026-12-23",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Fusion-style Mind-Map Workflow Canvas (now the default Employees view), External AI Tool/Model Provider nodes (Arena AI, ChatGPT/OpenAI API, Google Flow, Google Colab GPU bridge with 35-line FastAPI snippet, FFmpeg compose) with OS-Vault encrypted API keys, one-click Team Asset sync (Skills, Docs, Prompts, Reference Folders), and a live Workflow Execution Engine with built-in MP4 QA Review & Rework Gate.",
        vi: "Nâng cấp Sơ đồ tư duy thành bảng luồng nút kiểu Fusion (mặc định khi mở mục Nhân viên), thêm nút Phụ kiện mô hình / công cụ ngoài (Arena AI, ChatGPT/OpenAI API, Google Flow, cầu nối Google Colab GPU, ghép video FFmpeg) với khoá API mã hoá trong Vault, đồng bộ một chạm kho Skill & tài liệu vào toàn nhóm, cùng bộ chạy luồng thực tế có cổng xem trước MP4 duyệt & trả về sửa lỗi.",
        zh: "升级思维导图为默认员工工作台与达芬奇 Fusion 式节点画布：新增外部模型/工具配件节点（Arena AI、ChatGPT/OpenAI API、Google Flow、内置 35 行桥接代码的 Google Colab GPU、FFmpeg 合成，密钥统一经系统 Vault 加密保存）、团队 Skill/文档/参考目录一键批量同步、全流程影视产线蓝图，以及支持 MP4 在线预览与精准返修分支的实时执行引擎。",
        ja: "Fusion式ノードワークフロー画布をスタッフ画面の既定ビューに刷新し、外部AIモデル・ツール連携（Arena AI / ChatGPT / Google Flow / Colab GPU / FFmpeg、APIキーはOSボルト暗号化保存）、チーム資産一括同期、およびMP4プレビューと修正分岐を備えた実行エンジンとAIスタジオ標準テンプレートを追加しました。",
      },
    ],
  },
  {
    version: "1.0.6",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Enable System / Local Proxy & VPN mode (allowSystemNetwork) by default in Settings > Proxy while keeping dedicated healthy proxies prioritized when available.",
        vi: "Bật sẵn chế độ Mạng hệ thống / Proxy cục bộ (VPN) trong Cài đặt > Proxy, đồng thời vẫn ưu tiên chọn proxy riêng khoẻ chưa dùng trước khi rơi về mạng máy.",
        zh: "设置 > 代理 默认开启“允许使用本地代理 / 系统网络（本机 VPN）”模式，无需手动开关即可直接使用本机代理或 Surfshark VPN；若导入了可用独立代理仍会优先分配。",
        ja: "設定 > プロキシ でローカルプロキシ / システムネットワーク（VPN）モードをデフォルト有効化。専用プロキシが登録済みの場合は引き続き優先割り当てされます。",
      },
    ],
  },
  {
    version: "1.0.5",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Cloudflare 24/7 Client Portal & Advanced Mind-Map Workflow: self-deploy a custom-domain client intake & renewal web portal on Cloudflare Workers + D1 with one-click Worker code export, collect client contacts and compressed reference images, auto/manually dispatch orders to AI groups on the Mind Map (including live member group-switching & message previews), and review before publishing back to clients.",
        vi: "Bổ sung Cổng khách hàng Cloudflare 24/7 & Sơ đồ tư duy nâng cao: tự triển khai trang tiếp nhận & nối bài trên tên miền Cloudflare + D1 với nút sao chép mã Worker, thu thập liên hệ & ảnh tham khảo, giao đơn về nhóm AI trên sơ đồ tư duy (hỗ trợ chuyển nhóm trực tiếp và xem nhanh tin nhắn), duyệt kết quả trước khi gửi lại trang khách.",
        zh: "新增「Cloudflare 永久在线客户网页门户 + 高级思维导图联动闭环」：提供 0 元免费版可用的单文件 Worker+D1 部署代码一键复制，绑上您自己的域名即可让客户 7×24 提交续贴/新需求并留联系方式；支持思维导图节点间直接调组和预览最新回复、客户单自动/手动派给 AI 小组处理，AI 组做好后待您一键审核发布给客户并生成话术卡片。",
        ja: "「Cloudflare 24時間クライアント窓口＆高度マインドマップ連携」を追加：独自ドメイン向け Worker＋D1 コードをアプリ内からワンクリック複製して自己配備でき、連絡先・参考画像付きの追加依頼を取り込み、AIグループへの自動／手動割り振りや確認後の納品公開まで一気通貫で行えます。",
      },
    ],
  },
  {
    version: "1.0.4",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Mind-Map Group Builder & Multi-Member Group Chat: organize groups, leaders, and unassigned staff visually on an interactive mind map with cross-group linking, open group chat rooms with @all broadcast, @mention autocomplete, non-blocking shared notes, and one-click chat-to-memory sync.",
        vi: "Bổ sung Sơ đồ tư duy chia nhóm & Phòng chat nhiều thành viên: trực quan hoá nhóm, trưởng nhóm và nhân viên tự do trên sơ đồ tư duy kèm nối liên nhóm, mở phòng chat hỗ trợ @all để cả nhóm cùng nắm bắt ngữ cảnh, gợi ý @tên, ghi chú không ngắt quãng và đồng bộ nhanh vào ký ức.",
        zh: "新增「思维导图式建组 + 多人协同群聊抓取」：在可视化思维导图画布上直接建组、调配成员、任命组长与跨组连线建群；支持随时创建群聊，@all 让全员依次抓取上下文并回复、@点名联想、群内随时粘贴共享资料不阻塞以及一键同步群聊重点进全员记忆档案。",
        ja: "「マインドマップ式グループ編成＋マルチメンバーグループチャット」を追加：組織マップ上でグループ作成・リーダー指定・グループ間連携を直感的に操作でき、@all による全員一巡返信・@メンション補完・共有メモ追記・ワンクリック記憶同期に対応しました。",
      },
    ],
  },
  {
    version: "1.0.3",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add Employee Groups, Team Leaders & Cross-Group Collaboration: organize AI employees into teams, assign a Team Leader to facilitate bounded learning or task sessions with @mentions and turn caps, host cross-group meetings, and sync takeaways directly into every member's memory profile.",
        vi: "Bổ sung Nhóm nhân viên, Trưởng nhóm & Giao tiếp liên nhóm: chia nhân viên AI thành các nhóm chuyên trách, chỉ định trưởng nhóm tổ chức học tập hoặc giao việc có kiểm soát số lượt, họp liên nhóm và đồng bộ kiến thức vào ký ức của toàn nhóm.",
        zh: "新增「员工分组、组长组织学习与跨组协作」功能：可将 AI 员工划分至不同职责小组，指定组长发起带上限控制的组长带学与小组任务、统筹成员 @点名协作、支持跨组沟通会议，并将团队共识一键同步至全组成员的记忆档案。",
        ja: "「社員グループ・リーダー進行・グループ間連携」機能を追加しました。AI社員を専門グループに編成し、ターン上限付きでリーダー主導の学習会やタスク分割・グループ間会議を実施し、まとめを全メンバーのメモリへ同期できます。",
      },
    ],
  },
  {
    version: "1.0.2",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Support Simplified Chinese Muse Usage panel labels and additional quota units (\"使用情况\", \"免费版\", \"周限额重置时间\", \"额外的使用额度\", \"从不过期\", \"剩余 X 万/亿个词元\"), keeping accounts active when weekly free quota hits 100% while additional credits remain.",
        vi: "Hỗ trợ nhận diện đầy đủ giao diện hạn mức tiếng Trung Giản thể của Muse (\"使用情况\", \"免费版\", \"额外的使用额度\", \"从不过期\", \"剩余 X 万/亿个词元\") để tài khoản tiếp tục chạy khi hết hạn mức tuần nhưng vẫn còn token bổ sung.",
        zh: "修复并完整适配新版简体中文 Muse「设置 → 通用 → 使用情况」及额外积分识别（免费版、周限额重置时间、额外的使用额度、从不过期、万/亿词元单位），免费周额度用满后有额外积分时不再误判停工。",
        ja: "簡体字中国語版 Muse の使用量パネル（「使用情况」「免费版」「额外的使用额度」「从不过期」「万/億」単位）の解析に対応し、週間無料枠の上限後も追加トークンが残っている場合は稼働を継続するようにしました。",
      },
    ],
  },
  {
    version: "1.0.1",
    date: "2026-12-19",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "Add opt-in System Network / VPN mode (allowSystemNetwork) for multi-account workflows behind system-wide VPNs like Surfshark, and enable automatic GitHub Releases update checks with SHA-256 verification.",
        vi: "Bổ sung Chế độ mạng hệ thống / VPN (allowSystemNetwork) cho người dùng dùng VPN toàn máy như Surfshark và bật tự động kiểm tra cập nhật qua GitHub Releases có xác thực SHA-256.",
        zh: "新增可选“系统网络 / VPN 模式”（allowSystemNetwork），支持在 Surfshark 等系统级 VPN 下多账号隔离运行；默认开启 GitHub Releases 自动更新检查与 SHA-256 校验。",
        ja: "Surfshark などのシステム VPN 環境で複数アカウントを利用できる「システムネットワーク / VPN モード」（allowSystemNetwork）を追加し、SHA-256 検証付きの GitHub Releases 自動更新確認を有効化しました。",
      },
    ],
  },
  {
    version: "1.0.0",
    date: "2026-12-18",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "New-muse Holiday Edition: standalone MIT-licensed derivative rebranded with a Christmas winter theme, zero telemetry, default-off update checks, and local security hardening.",
        vi: "New-muse Phiên bản Giáng Sinh: bản phát triển độc lập theo giấy phép MIT với giao diện Giáng Sinh, tắt kiểm tra cập nhật mặc định và tăng cường bảo mật.",
        zh: "New-muse 圣诞版：基于 MIT 协议独立构建并换装冬日圣诞主题，默认关闭自动更新检查与遥测，强化本地安全与隐私隔离。",
        ja: "New-muse ホリデーエディション：MITライセンスの独立派生版としてクリスマス仕様へ刷新し、自動更新確認を初期状態でオフにするなどセキュリティを強化しました。",
      },
    ],
  },
];

export const LATEST_RELEASE: Release = RELEASES[0] as Release;
