<div align="center">

# New-muse · Phiên bản Giáng Sinh

### Đội ngũ nhân viên AI cho Muse — chạy cô lập hoàn toàn trên máy bạn.

New-muse là ứng dụng máy tính mã nguồn mở, tăng cường bảo mật (Phiên bản Giáng Sinh, MIT), biến mỗi tài khoản Muse thành một nhân viên AI có danh tính, trí nhớ và kỹ năng riêng — giúp Claude, ChatGPT, Cursor hoặc bất kỳ agent MCP/REST nào giao việc và quản lý gọn gàng.

[**Website Giáng Sinh**](https://golsaysea.github.io/new-muse) ·
[**Tải về**](https://golsaysea.github.io/new-muse/#download) ·
[**Hướng dẫn**](https://golsaysea.github.io/new-muse/#guide) ·
[**Cho agent**](https://golsaysea.github.io/new-muse/#agents) ·
[Nhật ký thay đổi](../CHANGELOG.md) ·
[English](../README.md)

![giấy phép MIT](https://img.shields.io/badge/gi%E1%BA%A5y%20ph%C3%A9p-MIT-1B6B4B?style=flat-square)
![phiên bản 1.0.21 · Giáng Sinh](https://img.shields.io/badge/phi%C3%AAn%20b%E1%BA%A3n-1.0.21%20%C2%B7%20Holiday%20Edition-B4232C?style=flat-square)
![Windows 10 / 11](https://img.shields.io/badge/Windows-10%20%2F%2011-1B6B4B?style=flat-square)
![Linux x64 thử nghiệm](https://img.shields.io/badge/Linux%20x64-th%E1%BB%AD%20nghi%E1%BB%87m-5F5A52?style=flat-square)

</div>

> New-muse phát triển độc lập từ dự án mã nguồn mở [Muse4AI](https://github.com/andrew-babo/muse4ai) (MIT), không liên kết với Meta hay Muse. Không có telemetry hay máy chủ trung gian; tự động kiểm tra bản phát hành mới từ GitHub Releases kèm xác thực SHA-256. Bạn tự chịu trách nhiệm tuân thủ điều khoản của Muse.

**1.0.21 + Firefox Companion -Y (`v1.15.0-y`):** Bảng ảnh cảm hứng kiểu PureRef có thể mở toàn màn hình (+ Board) trong Studio Sơ đồ tư duy (thả/dán ảnh tham khảo, ghi chú ý tưởng, tự động xếp lưới, thảo luận AI ngay trong bảng, quay về sơ đồ AI bằng 1 bấm), nút Bảng tính chỉnh sửa trực tiếp, menu chuột phải ảnh đại diện AI, danh sách tài khoản rút gọn 3 chế độ, cùng KeePass RAM, Cookie tự huỷ và đồng bộ Firefox -Y. Tự build trong `desktop/` hoặc tải bản cài tại [GitHub Releases](https://github.com/golsaysea/new-muse/releases).

## Bắt đầu nhanh

1. **Cài đặt.** Windows 10 / 11 hoặc Linux x64 (thử nghiệm): xem tại [golsaysea.github.io/new-muse](https://golsaysea.github.io/new-muse/#download).
2. **Thêm tài khoản Muse.** Mở **Tài khoản → Thêm tài khoản** và đăng nhập trong hồ sơ trình duyệt cô lập riêng.
3. **Tạo nhân viên.** Mở **Nhân viên → Tạo nhân viên**, gắn vào tài khoản vừa thêm và đặt tên gọi như `@scriptwriter`.
4. **Kết nối agent.** Mở **Cài đặt → API & agent**. Dùng địa chỉ MCP dưới đây kèm mã ghép nối 6 chữ số hoặc tạo API key (`msk_…`).

```json
{
  "mcpServers": {
    "new-muse": {
      "url": "http://127.0.0.1:47821/mcp"
    }
  }
}
```

5. **Giao việc qua dòng lệnh:**

```bash
new-muse login
new-muse assign scriptwriter "Write three opening lines for the launch video" --request-id launch-01 --wait
```

Dữ liệu cục bộ được lưu tại `%APPDATA%\New-muse` (Windows) hoặc `~/.config/New-muse` (Linux).

## Cộng đồng & Giấy phép

Góp ý / báo lỗi: [mở issue](https://github.com/golsaysea/new-muse/issues/new/choose). Lỗi bảo mật, báo riêng: [SECURITY.md](../SECURITY.md).

[MIT](../LICENSE) © 2026 New-muse Contributors. Phát triển từ [Muse4AI](https://github.com/andrew-babo/muse4ai) (MIT © 2026 Andrew Babo). Ghi công bên thứ ba: `desktop/LICENSES/`.
