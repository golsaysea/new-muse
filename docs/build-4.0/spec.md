# Build 4.0 — Spec: Nhân viên Muse (Muse4AI v2)

> Revision R6 · 05/12/2026 · **Nguồn chuẩn duy nhất** của luật và AC-ID cho Build 4.0. `rules.md`, `screens.md`,
> `plan.md`, `qa-human.md` và bằng chứng chỉ tham chiếu AC-ID. Mức: Full. Cơ sở: `research.md` R1.
> Baseline: desktop `2.0.0-beta.35`, kho dữ liệu v7. Bản phát hành của build này: `2.1.0-beta.1`.

## 0. Mục đích và phạm vi

**Ai dùng:** người có vài tài khoản Muse muốn giao việc cho “nhân viên” có danh tính + trí nhớ riêng, và các AI agent
(Claude, Cursor, Lovable, ChatGPT…) gọi nhân viên đó như một subagent qua MCP, REST hoặc dòng lệnh.

**Ý chính anh đã chốt (03–04/12):**
1. Nhân viên ≠ tài khoản. Một nhân viên gắn với nhiều nhất một tài khoản Muse tại một thời điểm; đổi tài khoản thì
   danh tính, bộ nhớ, skill đi theo.
2. Hồ sơ nhân viên luôn được sao lưu về máy và xuất được ZIP.
3. Đổi tài khoản có hai chế độ: **Nạp thêm** (mặc định) và **Làm sạch rồi nạp**.
4. Tài khoản đã gắn nhân viên mặc định không vào vòng xoay tạo ảnh/video; có ô chọn cho phép.
5. Việc có **mã do app tự sinh**; agent chỉ cần tên nhân viên + nội dung việc.
6. Tự lấy tài khoản rời thay vào khi tài khoản của nhân viên bị thoát đăng nhập hoặc hết lượt — là tuỳ chọn.
7. Thuần phần mềm máy bàn Windows + Linux, mở mã nguồn, không Cloud, không cơ sở dữ liệu web.
8. Có hướng dẫn Việt/Anh cho phần mới; thử A–Z qua API và MCP; sửa lỗi OAuth 403.

**Ngoài phạm vi build này (ghi rõ để không hứa nhầm):**
- Chuyển **lịch sử hội thoại** sang tài khoản khác; xoá hội thoại bằng lời gọi (Muse không có lời gọi đó — research O-4).
- Chuyển tệp `workspace/user/**`, phiên đăng nhập, cookie, OAuth của connector, lịch hẹn của Muse.
- Nạp lại `config/*.yaml` sang tài khoản khác (chỉ sao lưu).
- Chạy hàng trăm nhân viên **đồng thời**: quản lý được nhiều hồ sơ, nhưng số việc cùng lúc của một nhân viên theo
  “số việc cùng lúc” của tài khoản đang gắn (AC-TSK-02) và số tài khoản chạy cùng lúc theo giới hạn sẵn có của app.
- Ký số, bản macOS, đăng nhập Muse tự động.

## 1. Khái niệm và dữ liệu

| Thực thể | Nguồn có thẩm quyền | Ghi chú |
|---|---|---|
| **Nhân viên** (`employees`) | Kho SQLite ở máy, chỉ tiến trình chính ghi | `id` `em_…`, tên (duy nhất, không phân biệt hoa thường), **tên gọi** cho agent (`handle`: chữ thường không dấu, số, gạch nối, 2–40 ký tự, duy nhất), mô tả ≤ 280 ký tự, hình đại diện, tài khoản đang gắn (0..1, một tài khoản chỉ thuộc một nhân viên), chế độ đổi tài khoản mặc định, tự thay tài khoản (tắt sẵn) |
| **Hồ sơ** (tệp của nhân viên) | Khi có tài khoản: **tệp trên Muse** là bản đang sống, bản ở máy là bản sao đã kiểm băm. Khi không có tài khoản: bản ở máy là bản gốc | Kho theo mã băm `employees/<id>/blobs/<sha256>`; bảng `employee_files` = bản sao hiện tại |
| **Bản chụp** (`employee_snapshots`) | Kho ở máy | Danh sách `đường dẫn → sha256, kích thước` tại một thời điểm + lý do |
| **Lần đổi tài khoản** (`employee_swaps`) | Kho ở máy | Từ/đến tài khoản, chế độ, lý do, từng bước, bản sao lưu của tài khoản đích |
| **Việc** (`employee_tasks`) + **lượt** + **dòng việc** (`employee_task_events`) | Kho ở máy | Mỗi lượt là một việc “Hỏi đáp” sẵn có (bảng `jobs`) gắn tài khoản của nhân viên |

### 1.1 Phạm vi hồ sơ (đường dẫn tương đối từ thư mục nhà của Muse)
| Nhóm | Mẫu đường dẫn | Sao lưu | Nạp sang tài khoản khác |
|---|---|---|---|
| Tệp nhà | `AGENTS.md` `HEARTBEAT.md` `IDENTITY.md` `MEMORY.md` `PROACTIVE_PREFERENCES.md` `SOUL.md` `TOOLS.md` `USER.md` | có | có |
| Bộ nhớ | `memory/**` | có | có |
| Skill riêng | `workspace/custom-skills/**` | có | có |
| Thiết lập | `config/skills.yaml` `config/home.yaml` | có | **không** |
| Mọi thứ khác | — | không | không |

Giới hạn: mỗi tệp ≤ 4 MiB; cả hồ sơ ≤ 2 000 tệp và ≤ 64 MiB; đường dẫn ≤ 512 ký tự, không có `..`, `.`, `\`, ký tự điều
khiển, không bắt đầu bằng `/`. Tệp vượt 4 MiB bị bỏ qua và **được liệt kê là “bỏ qua (quá lớn)”**; vượt số tệp/tổng dung
lượng thì lần đồng bộ dừng với lỗi rõ, bản sao cũ giữ nguyên.

### 1.2 Trạng thái
- Nhân viên: `idle` (rảnh) · `working` (đang làm) · `syncing` (đang sao lưu) · `swapping` (đang đổi tài khoản) ·
  `needs_account` (cần tài khoản) — suy ra từ dữ liệu, không lưu hai nơi.
- Việc: `queued` (chờ lượt) → `running` (đang làm) → `done` | `failed` | `cancelled`; `waiting_account` (chờ tài khoản)
  khi tài khoản hỏng **trước khi gửi**. Việc đã xong nhận lời nhắn tiếp thì quay lại `queued`.
- Lần đổi tài khoản: `running` → `done` | `failed` → (tuỳ chọn) `undone`.

## 2. Luật và tiêu chí nghiệm thu — nguồn chuẩn

Cột “Kiểm”: **U** = test tự động trong Node (Vitest, cổng Muse giả mô phỏng đúng các lời gọi đã đo ở research §3) ·
**E** = chạy app thật trên Linux với cổng Muse giả, qua giao diện/REST/MCP · **L** = Muse thật trên VPS, tài khoản thử.
Mọi AC đều *required* trừ khi ghi “tuỳ chọn”.

### 2.1 Nhân viên (EMP)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-EMP-01 | Tạo nhân viên với tên “Biên kịch” → có `id`, `handle` tự sinh `bien-kich`; tạo tiếp tên “biên KỊCH” → từ chối “Tên đã có”; `handle` trùng thì thêm `-2`, `-3`… | U |
| AC-EMP-02 | Tạo nhân viên **từ một tài khoản rời đang sẵn sàng** → app chỉ **đọc** hồ sơ của tài khoản đó về máy (không ghi gì lên Muse), gắn tài khoản, tạo bản chụp đầu “Nhận từ tài khoản” | U, L |
| AC-EMP-03 | Gắn một tài khoản đã thuộc nhân viên khác → từ chối, nêu tên nhân viên đang giữ; ràng buộc ở kho dữ liệu (chỉ mục duy nhất) chứ không chỉ ở giao diện | U |
| AC-EMP-04 | Gỡ tài khoản khỏi nhân viên → sao lưu lần cuối nếu còn nối được, tài khoản thành “rời”, tệp trên Muse không bị đụng, nhân viên sang `needs_account`, hồ sơ ở máy còn nguyên | U |
| AC-EMP-05 | Xoá nhân viên: phải gõ đúng tên; bị từ chối khi đang có việc `running`; xoá hồ sơ + bản chụp ở máy, **không** xoá gì trên Muse, tài khoản thành rời; việc cũ còn trong lịch sử với tên nhân viên đã lưu | U |
| AC-EMP-06 | Xoá một **tài khoản** đang gắn nhân viên → app hỏi rõ; sau khi xoá, nhân viên còn nguyên hồ sơ ở máy và sang `needs_account` | U |
| AC-EMP-07 | Đổi tên/mô tả/`handle` → lưu, `handle` cũ không còn trỏ tới ai; việc đang chờ vẫn chạy | U |

### 2.2 Hồ sơ, sao lưu, ZIP (PRF)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-PRF-01 | Đồng bộ một tài khoản có 8 tệp nhà, 5 tệp `memory/`, 2 skill riêng → bản sao ở máy có đúng các đường dẫn đó; **SHA-256 từng tệp ở máy = SHA-256 byte gốc** (kể cả tệp có chữ Việt, emoji, CRLF, tệp rỗng, đủ 256 giá trị byte) | U, L |
| AC-PRF-02 | Tệp nhà được đọc bằng đường đọc đúng byte (`/fs/raw`), không bao giờ bằng đường có chèn ghi chú; test dùng cổng giả **có chèn ghi chú ở đường đọc cũ** và vẫn phải khớp băm | U |
| AC-PRF-03 | Lần đồng bộ sau khi chỉ `memory/2026-12-04.md` đổi → chỉ tải lại tệp đó (đếm lời gọi đọc = số tệp nhà + 1), tạo đúng một bản chụp mới; không có gì đổi → không tạo bản chụp | U |
| AC-PRF-04 | Tệp bị xoá trên Muse → biến mất khỏi bản sao hiện tại nhưng còn trong các bản chụp trước đó | U |
| AC-PRF-05 | Đường dẫn ngoài phạm vi §1.1 (`workspace/user/a.txt`, `../x`, `/etc/passwd`, `memory/../../x`, `config/workspace-state.json`) → không bao giờ được đọc/ghi/xoá qua mô-đun hồ sơ; cầu ở trang kênh từ chối trước khi gọi Muse | U |
| AC-PRF-06 | Thời điểm đồng bộ: (a) trong 60 giây sau khi một lượt việc của nhân viên kết thúc; (b) khi bấm “Sao lưu ngay”/gọi API; (c) khi gắn tài khoản; (d) trước khi đổi tài khoản/xuất ZIP nếu còn nối được; (e) mỗi 10 phút **chỉ khi kênh của tài khoản đang mở sẵn** — app không đánh thức máy Muse chỉ để sao lưu định kỳ | U |
| AC-PRF-07 | Đồng bộ hỏng giữa chừng (mất kết nối ở tệp thứ 3/10) → bản sao hiện tại và bản chụp gần nhất **không đổi**, trạng thái ghi “Sao lưu chưa xong” + lý do; lần sau chạy lại từ đầu | U |
| AC-PRF-08 | Giữ bản chụp: 30 bản mới nhất + mỗi ngày một bản trong 30 ngày; bản chụp gắn với một lần đổi tài khoản không bị dọn; khối dữ liệu không còn bản nào trỏ tới thì bị xoá | U |
| AC-PRF-09 | Xuất ZIP → tệp `<handle>-<yyyymmdd-hhmm>.zip` gồm `employee.json` (tên, mô tả, phiên bản định dạng `1`, danh sách tệp + sha256 + kích thước) và `files/<đường dẫn>`; **không chứa** tên tài khoản, cookie, khoá, proxy; giải nén rồi băm lại khớp danh sách | U |
| AC-PRF-10 | Nhập ZIP hợp lệ → nhân viên mới (chưa có tài khoản) có đúng các tệp; ZIP có đường dẫn thoát (`../`), tệp ngoài phạm vi, băm sai, vượt giới hạn, hoặc không có `employee.json` → từ chối toàn bộ, không tạo gì | U |
| AC-PRF-11 | Sửa một tệp nạp-lại-được từ app/API khi tài khoản nối được → ghi lên Muse, **đọc lại đúng byte**, cập nhật bản sao + bản chụp “Sửa tệp”; đọc lại không khớp → báo lỗi, bản sao không đổi. Nhân viên không có tài khoản → sửa thẳng bản ở máy. Tệp nhóm Thiết lập → từ chối | U |
| AC-PRF-12 | Khôi phục một bản chụp lên tài khoản đang gắn → app sao lưu hiện trạng trước, rồi làm cho phạm vi nạp-lại-được trên Muse **đúng bằng** bản chụp (ghi tệp khác, xoá tệp thừa trong `memory/**` và `workspace/custom-skills/**`), đọc lại so băm | U |
| AC-PRF-13 | Danh sách skill của nhân viên = các thư mục con của `workspace/custom-skills/` có `SKILL.md`; tên + mô tả lấy từ phần đầu `SKILL.md` (`name:`/`description:`), thiếu thì dùng tên thư mục | U |

### 2.3 Đổi tài khoản (SWP)
Các bước chung, theo đúng thứ tự: ① sao lưu lần cuối tài khoản cũ nếu còn nối được (không được thì dùng bản sao gần nhất
và **nêu tuổi của nó**) → ② **sao lưu hồ sơ của tài khoản đích** về máy → ③ lập kế hoạch từng tệp → ④ ghi/xoá theo kế
hoạch → ⑤ **đọc lại từng tệp, so SHA-256** → ⑥ gắn nhân viên sang tài khoản đích, tài khoản cũ thành rời → ⑦ ghi lịch sử.

App **không bao giờ xoá thư mục** trên Muse — chỉ xoá từng tệp. “Làm sạch rồi nạp” vì vậy có thể để lại thư mục rỗng
trong `memory/` và `workspace/custom-skills/`; thư mục rỗng không phải là tệp của hồ sơ và không được tính khi so khớp.
Một thư mục trùng tên với tệp cần ghi làm lần đổi dừng ở bước ③ với lý do rõ, chưa ghi gì.

| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-SWP-01 | **Nạp thêm**: đích đang có `SOUL.md` (khác), `memory/cu.md`, skill `x` → sau khi đổi: `SOUL.md` = bản của nhân viên; `memory/cu.md` và skill `x` **còn nguyên**; mọi tệp nạp-lại-được của nhân viên có trên đích và khớp băm | U, L |
| AC-SWP-02 | **Làm sạch rồi nạp**: cùng điều kiện → `memory/cu.md` và skill `x` **bị xoá**; phạm vi nạp-lại-được trên đích đúng bằng hồ sơ nhân viên; tệp ngoài phạm vi (`workspace/user/**`, `config/**`) không bị đụng | U, L |
| AC-SWP-03 | Trước bước ④ luôn có bản sao lưu của đích (bước ②) đã lưu xong; không lưu được → dừng, **chưa ghi gì** lên đích | U |
| AC-SWP-04 | Bước ⑤ thấy một tệp không khớp → lần đổi `failed`, nhân viên **vẫn gắn tài khoản cũ** (hoặc `needs_account` nếu tài khoản cũ đã mất), báo đúng tệp; có hai nút: “Thử lại” (chạy lại ③–⑤) và “Hoàn tác” (đưa đích về bản sao lưu ②, kiểm băm) | U |
| AC-SWP-05 | Thư mục mới được tạo **từng tầng một**; tệp > 256 KiB ghi theo miếng ≤ 256 KiB (miếng đầu ghi đè, miếng sau nối) và kiểm kích thước + băm sau cùng | U |
| AC-SWP-06 | Không được đổi khi: đích đã thuộc nhân viên khác, đích không ở trạng thái sẵn sàng, nhân viên đang có lượt `running`, đang có lần đổi/đồng bộ khác của chính nhân viên đó → từ chối với lý do rõ | U |
| AC-SWP-07 | Trong lúc đổi, không lượt việc nào của nhân viên được gửi; tài khoản đích không được xếp việc tạo ảnh/video tự động | U |
| AC-SWP-08 | Hộp xác nhận “Làm sạch rồi nạp” nêu: tên tài khoản đích, số tệp sẽ bị xoá, và câu “**Hội thoại cũ của tài khoản này không xoá được từ app**; muốn xoá hết, dùng nút Reset trong Settings › Data controls của Muse”. Không có chỗ nào trong app nói đã xoá hội thoại | U, E |
| AC-SWP-09 | Khi tài khoản của nhân viên chuyển sang **cần đăng nhập lại** hoặc **hết lượt**: nhân viên hiện đề xuất “Đổi sang <tài khoản rời>” (một nút). Tài khoản bị **kiểm tra bảo mật/khoá/tạm dừng do bất thường** không bao giờ kích hoạt đề xuất tự động | U |
| AC-SWP-10 | “Tự thay tài khoản” bật: với hai nguyên nhân ở AC-SWP-09, app tự chọn tài khoản rời theo luật: sẵn sàng + chưa gắn ai + không bị chặn hạn mức → nghỉ lâu nhất trước → tên; rồi chạy đủ ①–⑦ theo chế độ đã đặt cho nhân viên; không có tài khoản rời → `needs_account` + thông báo. Mặc định **tắt** | U |
| AC-SWP-11 | Lịch sử đổi tài khoản ghi: lúc nào, từ → đến, chế độ, lý do (tự tay / thoát đăng nhập / hết lượt), số tệp ghi/xoá/khớp, kết quả; hiện trong trang nhân viên và API | U, E |
| AC-SWP-12 | Chuyển thật một nhân viên từ tài khoản thử A sang tài khoản thử B trên Muse, cả hai chế độ, đọc lại khớp băm; sau đó hỏi nhân viên một câu về danh tính và nhận câu trả lời đúng với `IDENTITY.md` đã nạp | L |

### 2.4 Việc (TSK)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-TSK-01 | Giao việc (nhân viên + nội dung 1–32 000 ký tự, tiêu đề tuỳ chọn ≤ 120) → nhận **mã việc** `V-0001`, `V-0002`… do app sinh, tăng dần, không dùng lại kể cả sau khi xoá; không gửi tiêu đề thì lấy dòng đầu của nội dung (≤ 80 ký tự) | U |
| AC-TSK-02 | Một nhân viên làm **nhiều việc cùng lúc**: số việc đang chạy của một nhân viên không vượt “số việc cùng lúc” của tài khoản đang gắn (1–20, mặc định 10 — chính là thiết lập sẵn có ở thẻ Tài khoản, không có số thứ hai); việc được **bắt đầu theo đúng thứ tự giao**, việc còn lại chờ và vào chỗ ngay khi một việc kết thúc; mỗi việc ở hội thoại riêng, trả lời không lẫn sang việc khác; lượt “đã gửi nhưng chưa lấy được kết quả” còn đang được đối soát vẫn chiếm một chỗ; hai nhân viên khác nhau chạy song song, không dùng chung chỗ | U, L |
| AC-TSK-03 | Lượt chạy là một việc Hỏi đáp gắn **đúng tài khoản của nhân viên** (không qua vòng xoay, không bao giờ bị chuyển sang “tự động” hay sang tài khoản khác — kể cả khi tài khoản đó bị xoá khỏi app); kết quả (chữ ≤ 1 MiB + tệp Muse trả về) xem được ở việc | U, E |
| AC-TSK-04 | Dòng việc ghi theo thứ tự: giao (ai giao: tên khoá API/ứng dụng OAuth hoặc “Trong app”), bắt đầu (tài khoản nào), đã gửi, có trả lời / lỗi (lý do), chờ tài khoản (lý do lúc bắt đầu chờ), đổi tài khoản (từ → đến; nhân viên bị gỡ tài khoản hoặc tài khoản bị xoá khỏi app ghi “tên → —”, khoá không có quyền “Quản lý nhân viên” đọc “Nhân viên không còn tài khoản”), chạy tiếp, huỷ, đã sao lưu (số tệp đổi) | U, E |
| AC-TSK-05 | Tài khoản hỏng **trước khi lượt được gửi** (cần đăng nhập, hết lượt, proxy lỗi, tạm dừng, bị xoá khỏi app) → lượt chưa gửi bị thu lại, việc sang `waiting_account`, **không tính là lỗi**; khi nhân viên có tài khoản dùng được trở lại → tự quay về `queued` và chạy | U |
| AC-TSK-06 | Lượt **đã gửi** mà không lấy được kết quả (sau đối soát sẵn có) → việc `failed` “Đã gửi nhưng chưa lấy được kết quả”; **không bao giờ tự gửi lại**, kể cả sau khi đổi tài khoản; người dùng/agent phải chủ động “Chạy lại” **ở việc** — “Thử lại” và “Đổi tài khoản” của Hàng chờ trên lượt của một việc bị từ chối | U |
| AC-TSK-07 | Gửi lại cùng một yêu cầu giao việc với cùng `Idempotency-Key` → trả về **cùng mã việc**, không tạo việc thứ hai; cùng khoá nhưng nội dung khác → 409 | U, E |
| AC-TSK-08 | Nhắn tiếp cho một việc đã xong → lượt mới trong **cùng hội thoại** nếu việc còn ở tài khoản đã chạy nó; nếu nhân viên đã sang tài khoản khác → mở hội thoại mới, app gửi kèm phần tóm lược do app dựng (yêu cầu gốc + trả lời gần nhất, tối đa 6 000 ký tự) và ghi vào dòng việc “Tiếp tục ở hội thoại mới vì đã đổi tài khoản” | U |
| AC-TSK-09 | Huỷ: việc `queued`/`waiting_account` → `cancelled` ngay; việc `running` → dừng chờ ở máy **và** gửi lệnh dừng thật sang Muse; việc đã xong → 409 | U |
| AC-TSK-10 | Tắt/mở lại app khi có việc `queued`/`waiting_account` → còn nguyên và chạy tiếp; việc `running` lúc tắt → theo luật đối soát sẵn có của Hỏi đáp, không gửi lần hai | U |
| AC-TSK-11 | Mỗi khoá API chỉ thấy việc do chính nó giao; khoá có quyền `staff` và trong app thấy tất cả; mã việc của khoá khác → 404 giống mã không tồn tại | U, E |
| AC-TSK-12 | Chờ kết quả: `GET /v1/tasks/{mã}/wait?timeout=1..120` trả về ngay khi việc tới trạng thái kết thúc, hết giờ thì trả trạng thái hiện tại (200, không lỗi) | U, E |

### 2.5 Vòng xoay tạo ảnh/video (ROT)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-ROT-01 | Tài khoản đang gắn nhân viên và **không** tích “Vẫn dùng để tạo ảnh/video” → việc tạo ảnh/video chọn “tự động” không bao giờ được xếp vào nó; chọn đích danh tài khoản đó vẫn chạy; việc Hỏi đáp gắn tài khoản vẫn chạy. Hỏi đáp chọn “tự động” **không bao giờ** vào tài khoản của nhân viên, dù có tích hay không | U |
| AC-ROT-02 | Có tích → tài khoản vào vòng xoay tạo ảnh/video như cũ, nhưng không nhận việc tự động mới khi nhân viên của nó đang có việc chưa kết thúc (`queued`/`running`/`waiting_account`) | U |
| AC-ROT-03 | Ô chọn có trong hộp thoại thêm tài khoản và trên thẻ tài khoản; mặc định **không tích**; tài khoản rời (không gắn ai) luôn ở trong vòng xoay bất kể ô này | U, E |
| AC-ROT-04 | Mọi tài khoản đều gắn nhân viên và không tích → việc tự động chờ với ghi chú “Không còn tài khoản nào dành cho tạo ảnh/video”, không báo lỗi giả | U |

### 2.6 REST, MCP, quyền, dòng lệnh (API)
Quyền của khoá/ứng dụng: `read` (xem) ⊂ `generate` (tạo và huỷ) ⊂ **`staff` (quản lý nhân viên — mới)**.

| Thao tác | REST | Công cụ MCP | Quyền |
|---|---|---|---|
| Danh sách / chi tiết nhân viên (không có nội dung tệp) | `GET /v1/employees`, `GET /v1/employees/{id\|handle}` | `employee_list`, `employee_get` | read |
| Giao việc / nhắn tiếp / huỷ | `POST /v1/tasks`, `POST /v1/tasks/{mã}/messages`, `POST /v1/tasks/{mã}/cancel` | `task_create`, `task_reply`, `task_cancel` | generate |
| Xem / chờ / liệt kê việc | `GET /v1/tasks/{mã}`, `…/wait`, `GET /v1/tasks` | `task_get`, `task_wait`, `task_list` | read (chỉ việc của mình) |
| Tạo / sửa / xoá nhân viên | `POST /v1/employees`, `PATCH`, `DELETE /v1/employees/{id}` | `employee_create`, `employee_update`, `employee_delete` | staff |
| Sao lưu ngay, liệt kê/đọc/ghi tệp, bản chụp, khôi phục | `POST …/sync`, `GET …/files`, `GET\|PUT …/files/{đường dẫn}`, `GET …/snapshots`, `POST …/snapshots/{id}/restore` | `employee_sync`, `employee_files`, `employee_file_read`, `employee_file_write`, `employee_snapshots`, `employee_restore` | staff |
| Gắn/đổi/gỡ tài khoản, lịch sử, thử lại, hoàn tác | `POST …/account`, `DELETE …/account`, `GET …/swaps`, `POST …/swaps/{id}/retry\|undo` | `employee_set_account`, `employee_swaps`, `employee_swap_retry`, `employee_swap_undo` | staff |
| Danh sách tài khoản (tên, trạng thái, đang gắn ai, có trong vòng xoay) | `GET /v1/accounts` | `account_list` | staff |
| Xuất / nhập ZIP | `GET …/export`, `POST /v1/employees/import` | `employee_export` (trả đường tải có chữ ký, hết hạn 10 phút) | staff |

| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-API-01 | Mọi dòng trong bảng trên có tuyến REST + công cụ MCP hoạt động, cùng gọi một dịch vụ với giao diện (không có đường ghi thứ hai); OpenAPI và `tools/list` liệt kê đủ | U, E |
| AC-API-02 | Khoá `read` gọi thao tác `generate`/`staff`, khoá `generate` gọi thao tác `staff` → 403 `insufficient_scope`; `tools/list` chỉ hiện công cụ khoá đó dùng được | U, E |
| AC-API-03 | Nội dung tệp hồ sơ, ZIP, danh sách tài khoản chỉ trả cho quyền `staff`; tên tài khoản không xuất hiện trong câu trả lời cho `read`/`generate` (nhân viên chỉ hiện “có tài khoản / cần tài khoản”) | U, E |
| AC-API-04 | Trang đồng ý OAuth cho phép chọn/hiện quyền `staff` bằng lời rõ ràng (“Quản lý nhân viên: đọc và sửa bộ nhớ, đổi tài khoản”); ứng dụng không xin thì không có | U, E |
| AC-API-05 | Lỗi theo `application/problem+json` sẵn có; chữ do app sinh theo `Accept-Language` của lời gọi (Việt/Anh) | U |
| AC-API-06 | Dòng lệnh `muse4ai` (một tệp, không cần cài thêm gì, chạy trên Windows và Linux): `status`, `employees`, `employee <tên>`, `assign <tên> "<việc>" [--wait] [--title]`, `task <mã>`, `wait <mã>`, `reply <mã> "<lời>"`, `cancel <mã>`, `tasks`, `sync <tên>`, `files <tên>`, `cat <tên> <đường dẫn>`, `export <tên> -o <tệp>`, `import <tệp>`, `accounts`, `swap <tên> --to <tài khoản> [--clean]`, `login --url --key`; `rerun <mã>`, `logout`; `--json` cho mọi lệnh; `--timeout <giây>` cho mọi chỗ chờ; `--request-id` cho `assign` (cùng mã → cùng một việc); `-` thay cho lời để đọc từ đầu vào chuẩn; mã thoát 0 khi thành công, 1 lỗi dùng sai hoặc app từ chối, 2 không tới được app hoặc app lỗi, 3 việc (hoặc lần đổi tài khoản) kết thúc không thành công, 4 hết `--timeout` trong khi việc vẫn đang chạy | U, E |
| AC-API-07 | Khoá API của dòng lệnh đọc từ biến môi trường `MUSE4AI_KEY`/`MUSE4AI_URL` hoặc tệp cấu hình của người dùng (quyền chỉ chủ đọc trên Linux; tệp ai cũng đọc được thì bị đóng lại trước khi dùng); `login` nhận khoá từ đầu vào chuẩn (không hiện khi gõ), kiểm khoá với app rồi mới lưu; không bao giờ in khoá ra màn hình, kể cả khi phía bên kia gửi trả lại; không đi theo chuyển hướng (khoá không bị gửi sang địa chỉ khác) | U |
| AC-API-08 | Chuỗi A–Z qua **REST** và lặp lại qua **MCP** (SDK MCP chính thức): tạo nhân viên từ tài khoản → sao lưu → đọc `IDENTITY.md` → giao việc → chờ → nhận kết quả → nhắn tiếp → xuất ZIP → đổi sang tài khoản rời (Nạp thêm) → giao việc mới → xem lịch sử → xoá nhân viên; mọi bước 2xx và đọc lại đúng | E |

### 2.7 Giao diện (UI) — chi tiết ở `screens.md`
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-UI-01 | Thanh bên có mục **Nhân viên**; trang danh sách hiện thẻ từng nhân viên: tên, trạng thái, tài khoản, việc đang làm, lần sao lưu gần nhất; trạng thái rỗng có nút “Tạo nhân viên đầu tiên” | E |
| AC-UI-02 | Trang chi tiết gồm: phần đầu (tên, trạng thái, tài khoản, lần sao lưu, nút Sao lưu ngay / Giao việc / Đổi tài khoản / Xuất ZIP), ba thẻ Identity – Soul – Memory, danh sách skill, việc gần đây (10), lịch sử đổi tài khoản, mục “Tất cả tệp”, mục “Bản sao lưu” | E |
| AC-UI-03 | Mở một việc → thấy mã việc, yêu cầu gốc, dòng việc, kết quả (hiển thị Markdown an toàn), tệp trả về, nút Nhắn tiếp / Huỷ / Chạy lại theo trạng thái | E |
| AC-UI-04 | Mọi chữ mới có bản Việt + Anh (test độ phủ sẵn có đạt); đổi ngôn ngữ thì dòng việc, trạng thái, lý do đổi theo | U, E |
| AC-UI-05 | Dùng được bằng bàn phím: mọi nút có nhãn, hộp thoại giữ tiêu điểm, Esc đóng; màn hẹp 900 px không vỡ | E |
| AC-UI-06 | Trang Tài khoản: thẻ tài khoản hiện nhãn tên nhân viên đang gắn và công tắc “Vẫn dùng để tạo ảnh/video” | E |
| AC-UI-07 | Danh sách 200 nhân viên và 2 000 việc cuộn mượt (danh sách ảo hoá, chỉ dòng đang chạy mới cập nhật đồng hồ) | E |

### 2.8 Sửa lỗi OAuth (OAU)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-OAU-01 | Trình duyệt Chromium thật mở trang đồng ý, nhập đúng 6 số, bấm Đồng ý → **tab kết thúc ở `redirect_uri` kèm `code` và `state`** (trước đây 403 `origin_forbidden`). App trả trang “Đã kết nối” (200, không phải 302) tự chuyển về ứng dụng và có nút Tiếp tục; trang đó không lưu đệm, không gửi địa chỉ nguồn, và tên ứng dụng/`state`/địa chỉ có ký tự HTML không phá được trang | U, E |
| AC-OAU-02 | Lời gọi `POST /oauth/authorize` có `Origin` của một trang khác → vẫn 403; trang đồng ý không gửi địa chỉ của mình sang trang ngoài (chính sách `same-origin`) | U |

### 2.9 Kho dữ liệu, tương thích (MIG)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-MIG-01 | Mở kho v7 thật (có tài khoản, việc, khoá API) bằng bản mới → tự sao lưu rồi lên v8; mọi dữ liệu cũ còn nguyên; chỉ **thêm** bảng/cột | U |
| AC-MIG-02 | Bản cũ (beta.35) gặp kho v8 → từ chối mở như luật sẵn có; mục “Quay lại bản trước” không được đề xuất | U |
| AC-MIG-03 | Thư mục hồ sơ nằm trong thư mục dữ liệu của app (`employees/`), không nằm trong thư viện ảnh/video; gỡ app giữ lại như dữ liệu khác | U |

### 2.10 Linux (LNX)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-LNX-01 | `npm run package:linux` tạo `Muse4AI-<bản>-linux-x64.tar.gz` + tệp `.sha256`; giải nén, chạy `./muse4ai` trên Ubuntu có màn hình ảo → cửa sổ lên, `GET /v1/health` 200 | E |
| AC-LNX-02 | Trên Linux: tạo nhân viên, sao lưu, giao việc, đổi tài khoản chạy được với cổng Muse giả; dòng lệnh `muse4ai` chạy được bằng chính tệp chạy của app (không cần cài Node) | E |
| AC-LNX-03 | Hướng dẫn nêu rõ bản Linux là **thử nghiệm**: đăng nhập Muse cần màn hình (máy bàn hoặc VNC), bí mật được mã hoá theo khả năng của máy và app báo rõ khi máy không có kho khoá | U, E |

### 2.11 Tài liệu (DOC)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-DOC-01 | Hướng dẫn trong app và trên web có bài mới, đủ Việt + Anh: “Nhân viên Muse”, “Giao việc và mã việc”, “Đổi tài khoản”, “Dòng lệnh muse4ai”; mục cho agent có bảng tuyến REST + công cụ MCP mới | U, E |
| AC-DOC-02 | Skill cho agent (`agent-kit`) dạy: gọi nhân viên bằng `handle`, giao việc, chờ bằng mã việc, dùng `Idempotency-Key`, không tự gửi lại việc đã gửi; ví dụ chạy được với API thật của app | U, E |
| AC-DOC-03 | Mọi câu trong tài liệu khớp spec này: không hứa chuyển hội thoại, không hứa xoá sạch tuyệt đối, ghi rõ dự án nghiên cứu phi thương mại và không dùng đổi tài khoản để vượt hạn mức/điều khoản của Muse | U |

### 2.12 Phát hành (REL)
| AC | Điều kiện → hành động → kết quả | Kiểm |
|---|---|---|
| AC-REL-01 | Toàn bộ test desktop + website đạt; bản `2.1.0-beta.1` có mục trong `RELEASES`, `CHANGELOG.md` sinh lại khớp | U |
| AC-REL-02 | Cài bản mới lên VPS Windows trong phòng thử, kho v7 thật được nâng cấp, chuỗi AC-API-08 chạy với **Muse thật** trên tài khoản thử | L |
| AC-REL-03 | Website xuất bản có bài hướng dẫn mới ở cả hai ngôn ngữ; `/releases/latest.json` chỉ trỏ bản có tệp tải thật | E |

## 3. Luật kỹ thuật ràng buộc cách làm
- Mọi lời gọi tệp tới Muse đi qua **một** mô-đun (`shared/employee/*` thuần + cầu khoá phạm vi ở trang kênh); kiểm hình
  dạng trả lời, lạ thì dừng an toàn và báo “Muse trả lời khác dự kiến”.
- Sao lưu/đổi tài khoản giữ kênh của tài khoản từ đầu tới cuối như một lượt chạy; hai thao tác trên cùng một tài khoản
  không chạy chồng (khoá theo tài khoản).
- Bí mật: gói ZIP, nhật ký và câu trả lời API không chứa cookie, khoá, mật khẩu proxy, mã máy Muse. Nội dung tệp hồ sơ
  không ghi vào nhật ký.
- Thời gian: đồng bộ 20 tệp/200 KiB phải xong ≤ 90 giây trên Muse thật (đo ở L; số tham khảo research §3: ~3 s/lời gọi).
- Không thêm phụ thuộc có mã gốc (native); không thêm thư viện mới cho ZIP, băm, dòng lệnh.

## 3b. Thay đổi so với R1
| Bản | AC | Đổi gì | Vì sao |
|---|---|---|---|
| R2 | AC-OAU-01 | Kết quả là “tab kết thúc ở `redirect_uri`”, qua trang “Đã kết nối” (200) thay cho 302 | Phép thử Chromium thật cho thấy lỗi thứ hai nằm sau lỗi 403: Chromium áp `form-action 'self'` của trang đồng ý lên mọi chuyển hướng sau khi gửi biểu mẫu nên chặn bước 302 sang ứng dụng (mã đã cấp, người dùng kẹt ở biểu mẫu). Giữ nguyên chính sách chặt của biểu mẫu; bước quay về là một lần điều hướng thường |
| R3 | AC-SWP-02, AC-SWP-05 | App không xoá thư mục trên Muse; thư mục mới chưa có tệp trực tiếp được giữ chỗ bằng tệp `.muse4ai-keep` rồi gỡ ngay sau khi nạp xong | Lời gọi xoá của Muse trên một thư mục xoá luôn mọi thứ bên trong, và phép thử chưa chốt được cờ nào ngăn việc đó (research §3, O-2); để lại thư mục rỗng an toàn hơn là liều mất tệp ngoài kế hoạch |
| R4 | AC-TSK-03, AC-TSK-05 | Lượt của việc gắn chặt vào tài khoản của nhân viên; khi tài khoản đó bị xoá khỏi app, lượt chưa gửi bị huỷ (không chuyển sang “tự động” như lượt ghim thường) và việc chờ tài khoản | Bộ điều phối vốn trả lượt ghim chưa gửi về “tự động” khi tài khoản bị xoá; với nhân viên, lượt đó sẽ được một tài khoản không mang hồ sơ trả lời thay |
| R4 | AC-TSK-06 | “Thử lại”/“Đổi tài khoản” của Hàng chờ bị từ chối trên lượt của một việc | Gửi lại từ Hàng chờ đi vòng qua việc: mất thứ tự trong hàng của nhân viên, mất hội thoại, và có thể gửi hai lần một lượt đã bị thu lại |
| R4 | AC-ROT-01, AC-ROT-02 | Hỏi đáp “tự động” không bao giờ vào tài khoản của nhân viên; “bận” tính cả việc đang chờ tài khoản | Một câu hỏi tự động rơi vào tài khoản của nhân viên sẽ được trả lời bằng danh tính và bộ nhớ của nhân viên đó, và có thể làm đổi bộ nhớ |
| R5 | AC-TSK-02 | Một nhân viên chạy nhiều việc cùng lúc (trước là một lượt một lúc); trần là “số việc cùng lúc” của tài khoản đang gắn; thứ tự giao là thứ tự bắt đầu; thêm cách kiểm L (đo mức tối đa trên Muse thật) | Anh sửa luật 05/12 03:53 UTC: một tài khoản Muse chạy song song được rất nhiều hội thoại, bắt nhân viên làm tuần tự là bỏ phí. Dùng lại thiết lập của tài khoản để chỉ có một con số quyết định tải lên một tài khoản. Việc sao lưu sau lượt không còn chờ nhân viên rảnh |
| R6 | AC-API-06, AC-API-07 | Thêm mã thoát 4 (hết `--timeout`, việc vẫn chạy), lệnh `rerun`/`logout`, `--request-id`, đọc lời từ đầu vào chuẩn; `login` nhận khoá từ đầu vào chuẩn và kiểm trước khi lưu; không đi theo chuyển hướng | Agent gọi dòng lệnh cần phân biệt “việc hỏng” với “chưa xong, hỏi lại sau”; lời giao dài hoặc có dấu ngoặc không đi qua dòng lệnh Windows an toàn; khoá gõ trên dòng lệnh nằm lại trong lịch sử shell; một máy chủ trả 30x có thể kéo khoá sang nơi khác |

## 4. Câu hỏi còn mở (không chặn việc viết mã)
| # | Việc | Ai gỡ | Ảnh hưởng |
|---|---|---|---|
| Q1 | Đường SSH từ sandbox tới VPS đang rớt → chưa trả lại `app.asar` gốc, chưa chạy lượt thử 3, chưa thử L | Tự hết khi đường nối lại; em thử lại mỗi phase | Mọi AC có chữ **L** |
| Q2 | Chỉ còn Thử A đăng nhập được; chuyển A→B thật cần thêm một tài khoản thử đăng nhập lại | Anh đăng nhập lại Thử B (hoặc tài khoản thử khác) trong app trên VPS | AC-SWP-12, AC-REL-02 |
