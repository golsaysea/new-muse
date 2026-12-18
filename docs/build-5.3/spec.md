# Build 5.3 — Video từ ảnh, đăng nhập nhớ tài khoản và Muse hỏi lại

## Phạm vi và quyền
Anh giao 17/12 tiếp tục liền mạch, xử lý #27, đón nhận #29, thêm phản hồi lựa chọn Muse và tự đăng nhập lại. Giữ local-first, proxy riêng, dữ liệu và quyền API/MCP. GitHub dùng GITHUB_TOKEN đã lưu. Không tự mua credit hoặc thay đổi workspace khi công cụ không cấp quyền đó.

## Tiêu chí nghiệm thu
| ID | Yêu cầu |
|---|---|
| H53-01 | PNG/JPEG lớn hơn 2 MiB được thu cho vừa đường HTTP, giữ ảnh gốc, không gửi quá giới hạn; kiểm thu ảnh Electron và ảnh lớn → video trên Muse thật. |
| H53-02 | Video chỉ có ảnh bìa ở đường UI được chờ/tải lại một lần và hết giờ chuyển cần xem, không kết luận là ảnh. Kiểm hồi quy driver. |
| H53-03 | Phát hiện hết phiên tự thử Log in đúng một lần trên thẻ tài khoản Muse nhớ; không đụng mật khẩu/xác minh/đổi tài khoản; xác minh phiên trước ready; không ghi đè takeover/xoá/thay proxy; kiểm riêng và Muse thật. |
| H53-04 | Lựa chọn và câu hỏi Muse được đọc từ dữ liệu thật, trả cho đúng chủ qua API/MCP và tiếp tục đúng hội thoại; không lộ mã Muse nội bộ. |
| H53-05 | Việc giao trong app có tự quyết theo từng việc, tắt chờ người dùng; bật chỉ quyết trong phạm vi đề bài, có giới hạn lượt và huỷ được; kiểm lưu/khởi động lại và luồng thật. |
| H53-06 | Hồi quy desktop/web và CI Windows/Linux đạt trên mã phát hành; EXE/ZIP/Linux cùng phiên bản và checksum; cập nhật web/updater và kiểm tệp thật trước đóng #27. |

## Cổng và giới hạn
Không xem mock là Muse thật. H53-04/05 phải có bằng chứng cấu trúc Muse trước triển khai; không giả lập lựa chọn bằng suy luận từ văn bản. Không vượt CAPTCHA/MFA hoặc tự vào tài khoản khác. Ảnh nhiễu cũ bị Muse trả không có tệp cần đọc lời trả lời trước kết luận nguyên nhân. #29 chờ cộng đồng gửi PR, không tự công bố Mac chưa kiểm.

## Delta R2 — hợp đồng đã đo 17/12 06:21 UTC
H53-04: `payload.widgets` kind option có `data.options`; chỉ trả nhãn đã kiểm, không thực thi widget code. Muse nút thật gọi send-message với chính nhãn + metadata; app dùng nhắn tiếp cùng hội thoại (không hứa ghi selected-state trên Muse). API bỏ marker nội bộ; app giữ bản gốc.
H53-05: opt-in theo việc, mặc định tắt; không chọn bừa nút đầu. Gửi Muse đề bài gốc + danh sách lựa chọn để Muse tự quyết trong phạm vi; chỉ kích hoạt khi có option metadata đã đọc, không đoán từ dấu hỏi. Tối đa sáu lượt mới tổng cộng, origin/counter lưu nguyên tử, không reset khi khởi động lại hoặc nhắn tay. Không tự mở hội thoại khác sau đổi tài khoản; huỷ và reply trùng không tạo lượt thêm. Không bypass vùng/quota/login; không tự publish/pay/delete dữ liệu ngoài đề bài. Câu hỏi thuần văn bản không có metadata vẫn trả cho người/agent nhắn tiếp.
