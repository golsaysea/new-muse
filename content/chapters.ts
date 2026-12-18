import type { Chapter } from "./types";

/** Guide chapters, same order in the app and on the website (screens §5). */
export const CHAPTERS: Chapter[] = [
  { id: "start", order: 1, title: { en: "Start here", zh: "从这里开始", vi: "Bắt đầu" }, summary: { en: "What New-muse is, how to install it and what you see the first time.", zh: "New-muse 是什么、如何安装、第一次打开会看到什么。", vi: "New-muse là gì, cách cài và những gì bạn thấy lần đầu." } },
  { id: "account", order: 2, title: { en: "Add your Muse account", zh: "添加你的 Muse 账号", vi: "Thêm tài khoản Muse" }, summary: { en: "Sign in to Muse inside New-muse so it can create for you.", zh: "在 New-muse 内登录 Muse，让它为你创作。", vi: "Đăng nhập Muse ngay trong New-muse để app tạo thay bạn." } },
  { id: "studio", order: 3, title: { en: "Create in Studio", zh: "在工作室创作", vi: "Tạo trong Studio" }, summary: { en: "Make images and short videos, ask questions and use reference pictures.", zh: "生成图片和短视频、提问、使用参考图。", vi: "Tạo ảnh, video ngắn, hỏi đáp và dùng ảnh tham chiếu." } },
  { id: "queue", order: 4, title: { en: "Queue", zh: "队列", vi: "Hàng chờ" }, summary: { en: "Follow every job and open the result.", zh: "跟踪每个任务并打开结果。", vi: "Theo dõi từng việc và mở kết quả." } },
  { id: "batch", order: 5, title: { en: "Batches", zh: "批次", vi: "Hàng loạt" }, summary: { en: "Create many items from one list.", zh: "从一份列表批量生成。", vi: "Tạo nhiều tác phẩm từ một danh sách." } },
  { id: "library", order: 6, title: { en: "Library", zh: "素材库", vi: "Thư viện" }, summary: { en: "Find, preview and reuse what you made.", zh: "查找、预览和复用你生成的内容。", vi: "Tìm, xem và dùng lại những gì đã tạo." } },
  { id: "accounts", order: 7, title: { en: "Accounts & usage limits", zh: "账号与用量限制", vi: "Tài khoản & hạn mức" }, summary: { en: "Several Muse accounts, how jobs are shared and how much each can still make.", zh: "多个 Muse 账号、任务如何分配、每个账号还能生成多少。", vi: "Nhiều tài khoản Muse, cách chia việc và lượng còn tạo được." } },
  { id: "employees", order: 8, title: { en: "Muse employees", zh: "Muse 员工", vi: "Nhân viên Muse" }, summary: { en: "Give a Muse account a lasting identity and memory, assign tasks by name and switch its account.", zh: "给 Muse 账号持久的身份和记忆，按名字指派任务，切换账号。", vi: "Cho tài khoản Muse một danh tính và bộ nhớ lâu dài, giao việc theo tên và đổi tài khoản." } },
  { id: "agents", order: 9, title: { en: "Connect AI agents", zh: "连接 AI 智能体", vi: "Kết nối AI agent" }, summary: { en: "Let Claude, Codex, Cursor and others use Muse through New-muse.", zh: "让 Claude、Codex、Cursor 等通过 New-muse 使用 Muse。", vi: "Cho Claude, Codex, Cursor và các agent khác dùng Muse qua New-muse." } },
  { id: "settings", order: 10, title: { en: "Settings & remote access", zh: "设置与远程访问", vi: "Cài đặt & truy cập từ xa" }, summary: { en: "Language, notifications, sharing a public link, updates and backups.", zh: "语言、通知、公开链接分享、更新和备份。", vi: "Ngôn ngữ, thông báo, chia sẻ link công khai, cập nhật và sao lưu." } },
  { id: "help", order: 11, title: { en: "Troubleshooting", zh: "故障排除", vi: "Khắc phục sự cố" }, summary: { en: "Fix common problems and look up words.", zh: "解决常见问题，查术语。", vi: "Sửa lỗi hay gặp và tra từ." } },
  { id: "credits", order: 12, title: { en: "Open source & credits", zh: "开源与致谢", vi: "Mã mở & ghi nguồn" }, summary: { en: "The projects New-muse learned from and is built with.", zh: "New-muse 借鉴和使用的项目。", vi: "Các dự án New-muse tham khảo và được xây dựng cùng." } },
];
