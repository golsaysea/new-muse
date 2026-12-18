# Build 4.0 — Master Plan — revision P1 (04/12/2026)

## 1. Mục tiêu, baseline, quyền
- Nguồn: `research.md` R1, `spec.md` R1 (77 AC), `rules.md` R1, `screens.md` R1. Mức Full.
- Baseline: desktop `2.0.0-beta.35` (kho v7, Vitest 848 đạt), website 60 test. Bản đích: `2.1.0-beta.1`, kho v8.
- Quyền (lời anh 03/12 16:01 + memory 29–30/10): chạy liền mạch Research → Spec → Rules → Screens → Plan → Execution,
  không hỏi lại; được sửa Spec/Rules/Plan; được cài VPS, xuất bản web, đẩy GitHub. Không gửi tin thật, không xoá dữ
  liệu thật; chỉ dùng tài khoản **thử** trên Muse; mọi tệp thử trên Muse phải dọn và kiểm 404.
- Giữ nguyên: mọi luồng v1 (tạo ảnh/video, hàng chờ, thư viện, cập nhật trong app, tunnel/tên miền), thư mục dữ liệu
  `MuseStudio`, một trình cài cho EXE/ZIP.

## 2. KEEP / REUSE / REFACTOR / REPLACE
Bảng đầy đủ ở `research.md` §4–5. Tóm tắt phạm vi sửa:
| Khu vực | Quyết định | Tệp chính |
|---|---|---|
| Luật thuần của nhân viên | MỚI | `desktop/src/shared/employee/*` |
| Kho v8 + truy vấn | REFACTOR (chỉ thêm) | `main/db.ts`, `main/employee/store.ts` |
| Cầu tệp khoá phạm vi + lời gọi Muse | REFACTOR | `main/page/gatewayPage.ts`, `main/adapter/muse/httpChannel.ts`, `main/employee/museFiles.ts` |
| Dịch vụ nhân viên (sao lưu, đổi tài khoản, ZIP) | MỚI | `main/employee/service.ts`, `sync.ts`, `swap.ts`, `archive.ts` |
| Việc | MỚI trên nền Hỏi đáp | `main/employee/tasks.ts`; `coordinator.ts` (móc sự kiện + dừng thật) |
| Vòng xoay | REFACTOR nhỏ | `shared/scheduler.ts`, `coordinator.ts` |
| REST/MCP/quyền `staff`/OAuth | REFACTOR | `main/api/*`, `shared/api/*` |
| Dòng lệnh | MỚI | `desktop/cli/muse4ai.mjs`, trình cài |
| Giao diện | MỚI + sửa Tài khoản | `renderer/screens/Employees*.tsx`, `Accounts.tsx`, catalog i18n |
| Linux | MỚI | `scripts/package-linux.mjs`, CI |
| Tài liệu | MỚI | `content/guide*`, `agent-kit/`, `content/site.ts` |

## 3. Phase (theo phụ thuộc)
| # | Phase | Việc | AC chính | Kiểm |
|---|---|---|---|---|
| P0 | Sửa OAuth | Tiêu đề trang đồng ý `same-origin`; test + Chromium thật | OAU-01, 02 | U, E |
| P1 | Luật thuần | Phạm vi đường dẫn, `handle`, kế hoạch đồng bộ/đổi tài khoản/khôi phục, giữ bản chụp, định dạng ZIP, mã việc + máy trạng thái việc, luật chọn tài khoản rời, đọc `SKILL.md`, tóm lược nhắn tiếp | EMP-01; PRF-05, 08, 09, 10, 13; SWP-01, 02, 05, 10; TSK-01, 08 (phần thuần) | U |
| P2 | Kho v8 | Bảng `employees`, `employee_files`, `employee_snapshots`, `employee_swaps`, `employee_tasks`, `employee_task_events`, cột `accounts.media_when_staffed`; kho khối theo băm trên đĩa | MIG-01, 02, 03; EMP-03 | U |
| P3 | Lời gọi tệp Muse | Cầu khoá phạm vi ở trang kênh (list/stat/raw/write/delete/mkdir), lớp `MuseFiles` trong tiến trình chính, cổng Muse giả có hệ tệp (chèn ghi chú ở đường đọc cũ, 409, 404, 502 theo kịch bản) | PRF-02, 05; SWP-05 | U |
| P4 | Dịch vụ nhân viên | Tạo/nhận từ tài khoản, đồng bộ, bản chụp, sửa tệp, khôi phục, ZIP, gắn/gỡ, đổi tài khoản (Nạp thêm / Làm sạch), thử lại, hoàn tác, tự thay | EMP-02…07; PRF-01, 03, 04, 06, 07, 11, 12; SWP-03, 04, 06, 07, 09, 11 | U |
| P5 | Việc + vòng xoay | Hàng đợi theo nhân viên trên nền Hỏi đáp, dòng việc, chờ tài khoản, nhắn tiếp, huỷ + dừng thật, khôi phục sau tắt app; luật vòng xoay | TSK-02…06, 09, 10; ROT-01…04 | U |
| P6 | REST + MCP | Tuyến, công cụ, quyền `staff`, OAuth scope, OpenAPI, `Idempotency-Key`, chờ kết quả, lọc theo khoá | API-01…05; TSK-07, 11, 12 | U |
| P7 | Dòng lệnh | `muse4ai` một tệp + trình bao Windows/Linux + cấu hình | API-06, 07 | U |
| P8 | Giao diện | S1–S8, i18n, bàn phím, ảo hoá | UI-01…07; SWP-08; ROT-03 | U, E |
| P9 | Linux | `package:linux`, chạy dưới màn hình ảo, thông báo kho khoá | LNX-01…03 | E |
| P10 | Tài liệu | Bài hướng dẫn Việt/Anh, mục agent, skill, `facts.ts` | DOC-01…03 | U |
| P11 | E2E A–Z | REST rồi MCP (SDK chính thức) trên app thật + cổng giả; giao diện; ảnh màn hình; đo cuộn | API-08; mọi AC có chữ E | E |
| P12 | Audit cuối build | technical + functional (+ performance cho UI-07 và §3 spec) trên revision đã gộp | — | — |
| P13 | Phát hành | Bản `2.1.0-beta.1`, `RELEASES`, `CHANGELOG`, EXE + tar.gz, phòng thử Windows (Muse thật), xuất bản web | REL-01…03; mọi AC có chữ L | U, L, E |

Song song được: P0 ∥ P1; P7 ∥ P8 ∥ P10 sau P6; P9 sau P8. Một người ghi cho `db.ts`, `coordinator.ts`, catalog i18n.

## 4. Kế hoạch kiểm chứng
- **U (Vitest, Node):** cổng Muse giả mô phỏng đúng các lời gọi đã đo (research §3). Mỗi luật ở spec có test dùng đúng
  giá trị trong AC; tên test mang AC-ID để truy vết (`rg "AC-SWP-01" desktop/test`).
- **E (app thật trên Linux, màn hình ảo):** khởi động bản build với `MUSE4AI_TEST=1` + cổng giả; gọi REST bằng `curl`,
  MCP bằng `@modelcontextprotocol/sdk`, giao diện bằng Playwright; 3 lượt liên tiếp cho chuỗi AC-API-08.
- **L (Muse thật, VPS):** tài khoản thử, tệp thử có tiền tố `m4`-run-ID, dọn và kiểm 404; cần SSH + ≥ 2 tài khoản thử.
- Cổng: G1 (UI-05, UI-07: 200 nhân viên/2 000 việc, cuộn không rớt khung thấy được; mở trang chi tiết ≤ 300 ms ở máy thử);
  G2 (ma trận quyền API-02/03, TSK-11, PRF-05, bí mật không vào ZIP/nhật ký); G3 (API-08 ×3, lỗi: mất kết nối giữa đồng bộ,
  ghi hỏng giữa đổi tài khoản, tài khoản hỏng trước/sau khi gửi); G4 (MIG-01/02, cài đè trên VPS, quay bản bị chặn đúng);
  G5 (đồng bộ 20 tệp ≤ 90 s trên Muse thật — L; nhật ký có mã lần chạy, không có nội dung tệp).

## 5. Phát hành, phục hồi
- Thứ tự: test đạt → audit → bump bản → build EXE (GitHub Actions hoặc VPS) + tar.gz Linux → phòng thử Windows cài đè
  (kho v7 thật → v8, có bản sao lưu tự động) → chuỗi L → `RELEASES` trỏ tệp thật → xuất bản web → smoke `/releases/latest.json`.
- Phục hồi: kho v8 chỉ thêm bảng/cột; quay về beta.35 = cài lại beta.35 + chép bản sao lưu kho v7 do app tự tạo trước khi
  nâng (đường dẫn hiện trong nhật ký nâng cấp). Thư mục `employees/` để nguyên.
- Trước mọi lần cài lên VPS: trả `app.asar` gốc (`poc_deploy.py down`, kiểm băm).
- Quan sát sau phát hành: 30 phút trên VPS (nhật ký app, `/v1/health`, một việc thử); không hứa theo dõi sau phiên.

## 6. Rủi ro
| Rủi ro | Ảnh hưởng | Giảm thiểu | Ai |
|---|---|---|---|
| SSH sandbox → VPS rớt kéo dài | Mọi AC “L”, phát hành EXE qua VPS | Làm hết U/E trước; EXE qua GitHub Actions; thử lại SSH mỗi phase | Em |
| Muse đổi lời gọi tệp | Sao lưu/đổi tài khoản hỏng | Một mô-đun, kiểm hình dạng, dừng an toàn, test hợp đồng | Em |
| Ghi thư mục sâu trên Muse thật khác cổng giả (O-1) | Đổi tài khoản hỏng ở tệp lồng sâu | Tạo từng tầng; lượt thử 3 khi có SSH; hỏng thì báo đúng tệp + Hoàn tác | Em |
| `coordinator.ts` 2 888 dòng, nhiều luật gửi | Lỗi hồi quy v1 | Chỉ thêm móc sự kiện; chạy toàn bộ 848 test sau mỗi phase | Em |
| Chỉ còn một tài khoản thử đăng nhập được | AC-SWP-12, REL-02 | Anh đăng nhập lại Thử B | Anh |

## 7. Tiến độ
Sổ trạng thái từng AC: `ledger.md` (Execution cập nhật mỗi lượt). Bảng tóm tắt theo phase nằm cuối `ledger.md`.
