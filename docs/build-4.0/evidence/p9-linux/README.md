# P9 — Bản Linux: bằng chứng (05/12/2026 11:14 UTC)

Gói: `Muse4AI-2.0.0-beta.35-linux-x64.tar.gz` — SHA-256 `5f41769eb56cd27efd70d2c0c3a1b1b2ac12d2a301ba511db2faaa29f49c971a`
(dựng từ commit `4ba11d0e` bằng `npm run package:linux`). Phần mềm thật đã đóng gói, không phải bản dev.

## Môi trường
- **Ubuntu 24.04.5 LTS** (thư mục gốc dựng từ `ubuntu-base` chính thức, đã kiểm SHA-256) chỉ cài đúng các gói mà
  `README.txt` nêu: `xvfb xauth libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1`. **Không có Node.js, không có Python.**
- Nhân Linux là của máy thử (6.12, không phải nhân Ubuntu): phần thư viện và chương trình là Ubuntu thật, phần nhân thì
  không. Nhân này từ chối user namespace với người dùng thường — đúng tình huống của Ubuntu 24.04 và của container.
- Muse là **cổng giả** (`MUSE4AI_TEST=1`). Chưa đăng nhập Muse thật trên Linux.

## Kết quả
| Lượt | Chạy bằng | Kết quả | Tệp |
|---|---|---|---|
| root | `root`, `--no-sandbox` (trình khởi động bắt buộc phải nói rõ) | **63/63** | `root/output.txt`, `root/run.json` |
| user | người dùng thường `tester` (uid 1000), **hộp cát bật** (seccomp = 2) | **69/69** | `user/output.txt`, `user/run.json` |

Ảnh chụp app thật (lượt `user`): `img/l01_security_no_key_store.webp` (báo không có kho khoá),
`img/l02_about_linux.webp`, `img/l03_general_linux.webp`, `img/l04_employee_after_swap.webp` (nhân viên sau khi đổi tài khoản).

## Lỗi tìm ra nhờ chạy trên Ubuntu và đã sửa
1. **Người dùng thường trong container gặp “Trace/breakpoint trap”**: các tệp `/proc/sys` không báo gì nhưng nhân vẫn
   từ chối user namespace. Trình khởi động giờ tự hỏi nhân (`unshare -Ur true`) và nói rõ cách xử lý.
2. **Thư mục có dấu cách làm tệp trợ giúp hộp cát không chạy** (`failed to execvp: /home/me/My`): Chromium tách đường dẫn
   tệp trợ giúp tại dấu cách. `./muse4ai` và `./install.sh --sandbox` giờ báo “chuyển thư mục sang đường dẫn không có dấu
   cách” thay vì để app sập; `README.txt`/`HUONG-DAN.txt` ghi rõ.
3. `xvfb-run` cần `xauth` (gói đi kèm khi cài `xvfb` bình thường; chỉ thiếu khi cài kiểu tối giản).

## Chạy lại (một dòng mỗi lượt, từ `desktop/`)
```sh
npm ci && npm run package:linux && sudo sh e2e/ubuntu-rootfs.sh            # một lần: gói + thư mục gốc Ubuntu ở /tmp/ub/rootfs
RUN_IN="sh $PWD/e2e/in-rootfs.sh" python3 e2e/linux_package_e2e.py                                   # lượt root
UB_USER=1000:1000 APP_UID=1000 RUN_IN="sh $PWD/e2e/in-rootfs.sh" python3 e2e/linux_package_e2e.py    # lượt người dùng thường
```
Cần quyền root trên máy chạy (mount namespace + chroot), `python3` + Playwright ở máy ngoài. Dọn: `rm -rf /tmp/e2e-linux /tmp/ub`.

## Chưa kiểm
- Đăng nhập Muse thật trên Linux (cần màn hình thật + tài khoản thử).
- Máy Ubuntu thật có nhân Ubuntu và AppArmor (ở đây chỉ phần userland là Ubuntu).
- Kho khoá GNOME Keyring/KWallet (máy thử không có; đã kiểm nhánh “không có kho khoá”).
