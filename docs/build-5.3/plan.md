# Kế hoạch Build 5.3

1. Kiểm an toàn đăng nhập một lần, sửa race/lifecycle và thêm tests; H53-03.
2. Kiểm nguyên nhân video và cấu trúc câu trả lời/nút lựa chọn Muse thật; H53-01/02/04.
3. Làm nối tiếp lựa chọn có ownership và công tắc tự quyết, giới hạn lượt, kiểm thực; H53-04/05.
4. Hồi quy, mirror GitHub, CI Windows/Linux, phát hành bản mới và nâng máy thử; H53-06.
5. Kiểm Muse thật trên bản mới, web/updater, trả lời #27; H53-01/03/06.

Tiến độ 17/12: 3/6 AC PASS (H53-01/02/03). H53-03: no_offer trong app thật và Gió driver thật tự click1 + verified đã đạt. H53-04: text continuation và ownership đạt; widget metadata bị chặn. H53-05 chờ contract, không tạo công tắc hình thức. H53-06: CI tag và ba gói checksum đạt; beta.1 đã public, web/updater đã kiểm; reply/MCP code sau tag cần bộ cài riêng.
Bằng chứng và giới hạn ghi trong ledger.md. Không dựng lại beta.4 hay đổi tag cũ.

Phát hành theo hai phần: 2.1.1-beta.1 là bản vá video và đăng nhập, chỉ công bố sau kiểm thật, không quảng cáo nút/tự quyết chưa làm. Các tag 2.1.0-beta.5/6 chưa phát hành: lần đầu thiếu phụ thuộc ở bốn fixture driver; lần sau quy tắc changelog từ chối bỏ qua hai số beta. Không di chuyển tag cũ hoặc nới bài kiểm; dùng bản vá kế tiếp theo đúng quy tắc phiên bản hiện có. Nối tiếp lựa chọn làm sau khi có bằng chứng upstream, không đoán action payload. Website giữ beta.4 tới khi bộ cài mới được kiểm đủ; một test đồng bộ phiên bản sẽ tạm không đạt trong khoảng này, không đổi kỳ vọng để che lỗi.

Beta.2 chứa giữ lời media review + MCP conversation text đã kiểm; beta.1 không thay tag. Dựng CI/tag riêng, chờ contract widget không chặn bản vá không quảng cáo tự quyết.

R2 17/12 06:41: Hợp đồng widgets đã đo; triển khai normalize + persisted labels + UI/REST/MCP, công tắc tự quyết theo việc. 3/6 vẫn PASS; H53-04/05 chờ UI và Muse thật; H53-06 chờ hồi quy trên lock an toàn và CI/tag beta.2. Reviewer độc lập: completion atomic đã sửa và có test crash/recover. Không kích hoạt auto từ câu hỏi thuần văn bản; đây là giới hạn công bố rõ.

06:59: UI Electron thật đã đạt; còn Muse thật tự quyết và CI/tag phát hành. 1307 tests PASS qua ba shard trên cùng mã, 7 opt-in skip. Chạy giới hạn worker trên CI, giữ đủ soak 50×30.

07:16: H53-04/05 PASS trên Muse thật (mã hiện tại qua Coordinator/HttpRunner/TaskService lab riêng): Muse trả Soft lighting/Bright lighting, tự quyết chọn Soft lighting it is, 2 lượt cùng hội thoại/tài khoản. Sáu lượt và reload đã kiểm riêng Electron renderer thật với fake Muse. Tiến độ 5/6; chỉ H53-06 chờ tagged CI 49998321784 và bộ cài beta.2 + web/updater. #27 giữ mở để người báo xác nhận, không khẳng định mọi lỗi provider đã hết.

Final: 6/6 required AC PASS. Tagged beta.2, Windows upgrade, public downloads/CDN full hashes, live four-language website/updater and Audit all verified. See ledger for evidence and retained limits; #27 remains open for reporter confirmation, #29 awaits external contribution.
