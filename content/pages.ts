import type { JsonLdKind, L } from "./types";

export interface StaticPage {
  id: string;
  path: string;
  title: L;
  description: L;
  jsonLd: JsonLdKind[];
  ogImage: boolean;
  /** Shown in the footer "Product"/"Project" columns and breadcrumbs. */
  label: L;
}

/** Fixed pages of the website (screens §3). Titles ≤ 60, descriptions 70–160 characters (AC-WEB-SEO-01). */
export const STATIC_PAGES: StaticPage[] = [
  {
    id: "home",
    path: "/",
    label: { en: "Home", vi: "Trang chủ" },
    title: { en: "New-muse — Holiday Edition AI Workforce for Muse", vi: "New-muse — Phiên bản Giáng Sinh đội ngũ AI Muse" },
    description: {
      en: "Free, open-source holiday desktop app that turns each of your Muse accounts into a named AI employee with memory and skills, managed by agents.",
      vi: "App máy tính miễn phí, mã nguồn mở phiên bản Giáng Sinh biến mỗi tài khoản Muse thành nhân viên AI có trí nhớ, kỹ năng, do AI agent quản lý.",
    },
    jsonLd: ["WebSite", "SoftwareApplication"],
    ogImage: true,
  },
  {
    id: "workforce",
    path: "/workforce",
    label: { en: "AI workforce", vi: "Đội ngũ AI" },
    title: { en: "AI Workforce — Build a Team of AI Employees | New-muse", vi: "Đội ngũ AI — Tự xây đội nhân viên AI | New-muse" },
    description: {
      en: "What a New-muse employee is, how tasks and task codes work, what moves when you switch accounts, and how Claude, ChatGPT or Cursor manage the team.",
      vi: "Nhân viên New-muse là gì, giao việc và mã việc ra sao, đổi tài khoản thì giữ được gì, và cách Claude, ChatGPT hay Cursor quản lý cả đội.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "features",
    path: "/features",
    label: { en: "Features", vi: "Tính năng" },
    title: { en: "Features — AI Employees, Tasks, Studio | New-muse", vi: "Tính năng — Nhân viên AI, việc, Studio | New-muse" },
    description: {
      en: "Everything New-muse does: AI employees with memory, tasks with codes, account switching, backups, Studio, a visual Queue, Batches, and MCP, REST and CLI.",
      vi: "Mọi thứ New-muse làm: nhân viên AI có trí nhớ, việc có mã, đổi tài khoản, sao lưu, Studio, Hàng chờ có hình, Hàng loạt, cùng MCP, REST và dòng lệnh.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "how-it-works",
    path: "/how-it-works",
    label: { en: "How it works", vi: "Cách hoạt động" },
    title: { en: "How New-muse Works — Agent, Your PC, Your Muse", vi: "New-muse hoạt động thế nào — Agent, máy bạn, Muse" },
    description: {
      en: "A plain-language picture: your AI agent sends a task or a request, New-muse on your computer runs it in your own Muse account, and the result comes back.",
      vi: "Giải thích dễ hiểu: AI agent gửi một việc hay một yêu cầu, New-muse trên máy bạn chạy bằng tài khoản Muse của chính bạn, rồi trả kết quả về.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "agents",
    path: "/agents",
    label: { en: "AI agents", vi: "AI agent" },
    title: { en: "Connect Your AI Agent to Muse — MCP Guides | New-muse", vi: "Kết nối AI agent với Muse — Hướng dẫn MCP | New-muse" },
    description: {
      en: "Step-by-step MCP setup for Claude Code, Claude, Cursor, Codex, VS Code, Antigravity, Lovable and more, with what was tested and what still needs work.",
      vi: "Hướng dẫn kết nối MCP từng bước cho Claude Code, Claude, Cursor, Codex, VS Code, Antigravity, Lovable và nhiều agent khác, ghi rõ phần đã kiểm.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "use-cases",
    path: "/use-cases",
    label: { en: "Use cases", vi: "Tình huống" },
    title: { en: "Use Cases — Videos and Images with Muse via AI Agents", vi: "Tình huống — Tạo video, ảnh bằng Muse qua AI agent" },
    description: {
      en: "Affiliate and sales videos, lesson clips for teachers, short ads, storyboards, Remotion B-roll and data-report videos — workflows with honest limits.",
      vi: "Video affiliate và bán hàng, clip bài giảng cho giáo viên, quảng cáo ngắn, storyboard, B-roll cho Remotion, video báo cáo số liệu — kèm giới hạn rõ ràng.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "docs",
    path: "/docs",
    label: { en: "Docs", vi: "Tài liệu" },
    title: { en: "New-muse Guide — From Install to Connecting Agents", vi: "Hướng dẫn New-muse — Từ cài đặt tới kết nối agent" },
    description: {
      en: "The complete New-muse guide in plain language, with real screenshots: install, add a Muse account, create in Studio, Queue, Batches, Library and AI agents.",
      vi: "Hướng dẫn New-muse đầy đủ, dễ hiểu, có ảnh chụp thật: cài đặt, thêm tài khoản Muse, tạo trong Studio, Hàng chờ, Hàng loạt, Thư viện và AI agent.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "download",
    path: "/download",
    label: { en: "Download", vi: "Tải về" },
    title: { en: "Download New-muse for Windows", vi: "Tải New-muse cho Windows" },
    description: {
      en: "Current New-muse version, Windows requirements, file checksum, and how to install, update and remove the app while keeping your data safe.",
      vi: "Phiên bản New-muse hiện tại, yêu cầu Windows, mã kiểm tra tệp, cách cài, cập nhật và gỡ ứng dụng mà vẫn giữ an toàn dữ liệu của bạn.",
    },
    jsonLd: ["SoftwareApplication", "BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "open-source",
    path: "/open-source",
    label: { en: "Open source", vi: "Mã mở" },
    title: { en: "Open Source & Credits — Projects Behind New-muse", vi: "Mã mở & ghi nguồn — Các dự án phía sau New-muse" },
    description: {
      en: "New-muse's source code is public on GitHub under MIT, derived from Muse4AI and crediting every library, font and tool behind it.",
      vi: "Mã nguồn New-muse công khai trên GitHub theo giấy phép MIT, phát triển từ Muse4AI và ghi nguồn mọi thư viện, font, công cụ phía sau.",
    },

    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "about",
    path: "/about",
    label: { en: "About New-muse", vi: "Về New-muse" },
    title: { en: "About New-muse — Holiday Edition Open Source", vi: "Về New-muse — Dự án mã nguồn mở Giáng Sinh" },
    description: {
      en: "New-muse is a free, open-source holiday-edition desktop app built for private local Muse automation. Why it exists and how it is built.",
      vi: "New-muse là app máy tính miễn phí, mã nguồn mở phiên bản Giáng Sinh cho Muse chạy cục bộ. Vì sao có dự án này và cách xây dựng.",
    },
    jsonLd: ["Person", "BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "disclaimer",
    path: "/legal/disclaimer",
    label: { en: "Disclaimer & trademarks", vi: "Miễn trừ & nhãn hiệu" },
    title: { en: "Disclaimer & Trademarks | New-muse", vi: "Miễn trừ trách nhiệm & nhãn hiệu | New-muse" },
    description: {
      en: "New-muse is an independent app, not affiliated with or endorsed by Meta or any AI agent maker. What that means for you and your Muse account.",
      vi: "New-muse là ứng dụng độc lập, không liên kết và không được Meta hay hãng AI agent nào chứng thực. Điều đó có nghĩa gì với bạn và tài khoản Muse.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "privacy",
    path: "/legal/privacy",
    label: { en: "Privacy", vi: "Quyền riêng tư" },
    title: { en: "Privacy — Your Data Stays on Your PC | New-muse", vi: "Quyền riêng tư — Dữ liệu ở trên máy bạn | New-muse" },
    description: {
      en: "This website sets no cookies and loads no trackers. The New-muse app keeps your jobs, files and keys on your own Windows PC.",
      vi: "Website này không đặt cookie, không tải công cụ theo dõi. Ứng dụng New-muse giữ việc, tệp và khoá của bạn ngay trên máy Windows của bạn.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
  {
    id: "changelog",
    path: "/changelog",
    label: { en: "What's new", vi: "Có gì mới" },
    title: { en: "What's New in New-muse — Release Notes", vi: "Có gì mới trong New-muse — Ghi chú phát hành" },
    description: {
      en: "Release notes for every New-muse version in plain words: holiday redesign, privacy hardening and anything to know before you update.",
      vi: "Ghi chú từng phiên bản New-muse bằng lời dễ hiểu: giao diện Giáng Sinh, tăng cường riêng tư và những điều nên biết trước khi cập nhật.",
    },
    jsonLd: ["BreadcrumbList"],
    ogImage: true,
  },
];

export function staticPage(id: string): StaticPage {
  const page = STATIC_PAGES.find((p) => p.id === id);
  if (!page) throw new Error(`Unknown static page ${id}`);
  return page;
}
