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
