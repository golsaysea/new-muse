# Build 5.2 — Tiếng Trung giản thể và tiếng Nhật

## Phạm vi và quyền
Anh giao 15/12/2026: hoàn thiện nhanh, giữ chất lượng để phục vụ cộng đồng. Giao diện web, toàn bộ hướng dẫn, bộ cài và app thêm Trung giản thể / Nhật, giữ Anh / Việt. Không đổi nghiệp vụ, tài khoản, dữ liệu và không chụp lại hình; dùng hình/video tiếng Anh cho hai ngôn ngữ mới. Mã dựa trên đóng góp PR #25 của BlindTechLab, ghi công thật. Dịch tự động có kiểm cấu trúc và ngữ cảnh; chưa có người bản ngữ duyệt.

## Tiêu chí nghiệm thu
| ID | Yêu cầu |
|---|---|
| L52-01 | App nhận, lưu, đổi bốn ngôn ngữ; mọi catalog có bản dịch đầy đủ và giữ tham số. Native UI và account browser theo ngôn ngữ app; không dịch lời người dùng hoặc lời Muse. |
| L52-02 | Website mọi trang và bài hướng dẫn có Trung/Nhật; switch giữ trang, HTML lang và liên kết nội bộ đúng; bản dịch được tải trước SSR và hydration. |
| L52-03 | Hướng dẫn trong app dùng cùng nội dung với web, có tìm kiếm CJK; ảnh hướng dẫn giữ tiếng Anh, không tải web khi đọc trong app. |
| L52-04 | Bộ cài cho chọn bốn ngôn ngữ; install/uninstall và lỗi do app tạo hiển thị đúng ngôn ngữ, lần cài mới chọn ngôn ngữ đầu tiên; nâng cấp giữ lựa chọn đã lưu và dữ liệu. |
| L52-05 | Sitemap, hreflang, metadata và Markdown có hai ngôn ngữ mới; EN/VI không cần tải từ điển CJK, ảnh/clip mới dùng Anh và nhãn clip được dịch. |
| L52-06 | Kiểm web desktop/phone và app Electron thật; typecheck/tests đạt; không tràn trang, đổi ngôn ngữ/khởi động lại hoạt động. |
| L52-07 | Phát hành bộ cài qua Windows/Linux CI, ghi công cộng đồng, website + updater cùng phiên bản và checksum; kiểm đường dẫn thật trước trả lời issue. |

## Giới hạn
Không đổi ngôn ngữ của Windows/SmartScreen, CLI machine-readable hoặc câu do Muse trả về; trình duyệt Muse nhận Accept-Language nhưng trang ngoài có thể ưu tiên thiết lập của tài khoản. Bộ cài vẫn chưa ký số. Không coi dịch tự động là đã có người bản ngữ duyệt.
