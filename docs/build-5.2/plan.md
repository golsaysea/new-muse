# Kế hoạch Build 5.2

1. Hoàn thiện bản dịch/SSOT, kiểm catalog và nội dung (L52-01/02/03/05).
2. Hoàn thiện bộ cài và hướng dẫn cài bốn ngôn ngữ (L52-04).
3. Chạy regression web/app, kiểm browser và Electron, xử lý lỗi (L52-06).
4. Ghi công PR #25, đồng bộ public repo; CI Windows/Linux, phát hành beta mới (L52-07).
5. Website/updater và kiểm bản thật, trả lời issue/PR với giới hạn review bản ngữ (L52-07).

Bằng chứng nằm trong evidence/, sổ trạng thái ledger.md. Không cổng duyệt lại, quyền chạy liền mạch của anh vẫn giữ; cổng CI phải đạt trước phát hành.

## Tiến độ cuối
7/7 AC required đạt (100%). P1 dịch/SSOT, P2 bộ cài, P3 kiểm thực, P4 phát hành GitHub và P5 web/updater + cộng đồng đều DONE. Không có task required chưa kiểm. Chi tiết và giới hạn trong ledger.md.

## Chốt theo yêu cầu 15:37 UTC
README hiện hành + 3 gói GitHub được kiểm lại; thêm 4 opt-in thật; giữ tag/binary beta.4. Commit private và mirror public với overlay README; chỉ báo xong sau Audit public kết thúc success. Không merge PR #15 vì chỉ dẫn giữ mở trước đó.
