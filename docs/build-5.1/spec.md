# Build 5.1 — Hotfix đăng nhập và kho proxy

Nguồn: ảnh và mô tả của anh lúc 08/12/2026 06:53 UTC. Phạm vi chỉ gồm lỗi thêm/đăng nhập tài khoản khi proxy không tải được Muse và thao tác hàng loạt trong kho proxy.

## Quy tắc và tiêu chí nghiệm thu

- **AC-HP-01 — Cửa sổ không còn trắng lặng lẽ.** Cửa sổ tài khoản phải hiện trước khi chờ trang Muse tải. Nếu tải lỗi, cửa sổ hiển thị nguyên nhân đã che thông tin nhạy cảm, hướng dẫn kiểm/đổi proxy và cách mở lại Muse.
- **AC-HP-02 — Không đổi đường mạng.** Mọi tải lại vẫn dùng phiên và proxy của tài khoản; không có DIRECT fallback, không đọc hay ghi mật khẩu đăng nhập.
- **AC-HP-03 — Lỗi có thể nhìn thấy trong app.** Lỗi proxy khi mở đăng nhập đưa tài khoản về `proxy_error`, đánh dấu proxy lỗi và có thông báo Việt/Anh; lỗi mạng khác giữ nguyên tài khoản nhưng hiện lời giải thích.
- **AC-HP-04 — Kiểm proxy đã chọn.** Người dùng chọn một/nhiều/tất cả proxy và kiểm chỉ nhóm đó, tối đa ba kiểm đồng thời như “Kiểm tất cả”; kết quả đếm trong nhóm được kiểm.
- **AC-HP-05 — Xoá proxy đã chọn an toàn.** Xoá nhóm có xác nhận, xoá cả mật khẩu đã lưu và tự gỡ khỏi tài khoản rảnh. Nếu bất kỳ tài khoản nào đang chạy/đăng nhập/điều khiển, toàn bộ thao tác bị từ chối trước khi thay đổi dữ liệu; proxy không chọn phải giữ nguyên.
- **AC-HP-06 — Không hồi quy.** Giữ nguyên proxy dùng chung, tự chọn proxy khoẻ chưa dùng, các luồng tạo ảnh/video/Hỏi đáp/nhân viên và bản web hiện có.
- **AC-HP-07 — Bản sửa đến được máy người dùng.** Phát hành 2.1.0-beta.3 sau khi GitHub Actions dựng, cài thử Windows và mở thử Linux thành công. GitHub pre-release có đủ bộ cài; website và bản cập nhật trong app dùng cùng tệp, kích thước và SHA-256 đã kiểm bằng tải thật. Cập nhật giữ dữ liệu theo luồng cài đè sẵn có.

## Bằng chứng cần có

Test đơn vị cho AC-HP-03/04/05; kiểm kiểu, i18n và build desktop. Chạy Windows thật là phần bổ sung, không được tuyên bố đã kiểm nếu chỉ chạy trong môi trường Linux.
