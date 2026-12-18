# Build 4.1 — Bỏ tệp kết quả vào Thùng rác qua API/MCP (thay đổi gọn)

Bản R3 · 07/12/2026 (R1, R2 cùng ngày; thay đổi ở §7–§8) · nền: app 2.1.0-beta.1 (Build 4.0, kho `24a8aa77`) · mức **Compact** (không đổi kho dữ liệu, không thêm quyền mới).
Tệp này là nguồn duy nhất của luật và mã AC của Build 4.1; trạng thái kiểm ở `ledger.md`.

## 0. Vì sao, cho ai
- Lượt thử thật 07/12 (7 ảnh + 9 video qua API trên bản đã cài) không dọn được: API không có đường nào bỏ tệp đã tạo, nên máy còn 16 tệp thử trong Thư viện (`docs/build-4.0/evidence/p13-release/README.md`).
- Agent tạo nhiều phương án rồi chỉ giữ vài cái cũng không tự bỏ được phần thừa — người dùng phải vào Thư viện chọn tay.
- Người dùng app: không đổi gì trên màn hình. Thư viện đã có “Chuyển vào Thùng rác” (chọn nhiều, phím Delete).

## 1. Hiện trạng đã đọc (07/12, kho `24a8aa77`)
| Phần | Bằng chứng | Quyết định |
|---|---|---|
| Thư viện bỏ tệp vào Thùng rác của máy, đánh dấu `trashedAt`, phát sự kiện `asset` | `desktop/src/main/services.ts` `trash()` | REUSE nguyên — API gọi đúng hàm này, không có đường ghi thứ hai |
| API đã biết tệp bị bỏ: `outputs[].available=false`, không có link; tải → 410 `asset_gone`; kéo dài → 410 | `shared/api/jobView.ts`, `main/api/service.ts` `available()` | KEEP |
| Mỗi khoá chỉ thấy việc của chính nó (`jobs.api_key_id`); tệp của việc nhân viên không thuộc khoá nào | `service.ts` `own()`, `mayRead()`, `store.assetOwner()` | REUSE làm ranh giới: chỉ bỏ được tệp của **việc do chính khoá/ứng dụng đó tạo** |
| Quyền `read ⊂ generate ⊂ staff`; `generate` = “Tạo và huỷ” | `shared/api/scope.ts` | KEEP — không thêm quyền; bỏ tệp của chính mình nằm trong `generate` |
| Xoá hẳn **dòng việc** khỏi Hàng chờ | chưa có ở đâu (app lẫn API) | Ngoài phạm vi — xem §5 |

## 2. Luật
1. **Một đường**: `DELETE /v1/assets/{id}` và công cụ MCP `muse_delete_output` gọi cùng một hàm của `ApiService`; hàm đó tự kiểm quyền, chủ sở hữu và trạng thái.
2. **Chỉ của mình**: tệp phải là kết quả của một việc do chính khoá (hoặc ứng dụng đã kết nối) đó tạo. Tệp của khoá khác, tệp của việc nhân viên, mã không tồn tại → cùng một câu trả lời 404, không lộ là có hay không.
3. **Không phá việc đang chạy**: việc sinh ra tệp phải đã kết thúc (xong / lỗi / đã huỷ). Tệp thuộc một chuỗi kéo dài còn đang chạy, đang chờ hoặc đang chờ người xem thì chưa bỏ được. “Thuộc chuỗi” gồm cả **video gốc** mà chuỗi mọc ra lẫn **từng bước** của chuỗi: bước kế tiếp luôn kéo dài từ một trong số đó, và app từ chối kéo dài một video đang nằm trong Thùng rác.
4. **Lấy lại được**: tệp vào Thùng rác của hệ điều hành (như nút trong Thư viện), không xoá vĩnh viễn. Dòng việc trong Hàng chờ giữ nguyên.
5. **Gọi lại an toàn**: gọi lần hai trả 200 `already_trashed: true`; hai lời gọi cùng lúc chỉ một lần đưa tệp vào Thùng rác.
6. **Không đổi kho dữ liệu** (vẫn schema 8): bản cũ đọc được kho của bản mới, quyền quay lại bản trước không mất.
7. Tính vào giới hạn tần suất nhóm “đọc” như lời gọi huỷ; ghi vào nhật ký lời gọi API như mọi lời gọi khác (tên khoá, đường, mã trả về) — đó là dấu vết để người dùng biết ai đã bỏ tệp.

## 3. Hợp đồng
`DELETE /v1/assets/{id}` — `Authorization: Bearer <khoá hoặc token ứng dụng>`, không thân.
- 200 `{ "asset_id", "job_id", "trashed": true, "already_trashed": false|true }`
- 401 `invalid_api_key` · 403 `insufficient_scope` (khoá chỉ xem) · 404 `not_found`
- 409 `job_not_finished` (việc chưa kết thúc) · 409 `asset_in_use` (chuỗi kéo dài còn dùng, hoặc hệ điều hành không cho chuyển tệp — đang mở ở chương trình khác)
- 429 `rate_limited`

MCP `muse_delete_output { asset_id }` → cùng kết quả; `destructiveHint: true`, `idempotentHint: true`; chỉ hiện với quyền `generate` trở lên.

## 4. Tiêu chí nghiệm thu
Cách kiểm: **U** = bài kiểm đơn vị/tích hợp chạy dịch vụ thật trên kho SQLite thật (Vitest); **E** = app đã build chạy thật (Electron + Muse giả) gọi qua HTTP thật. **L** = bản cài thật trên máy Windows thử, Muse thật.
Máy dựng (Linux, không có màn hình nền) không có Thùng rác: ở chế độ thử, thư mục `MUSE4AI_TEST_TRASH_DIR` đứng thay — tệp được **dời** vào đó (lấy lại được), thư mục chưa có nghĩa là hệ điều hành từ chối. Vì vậy bước E chứng minh mọi thứ trừ chính lời gọi Thùng rác của Windows; lời gọi đó kiểm ở AC-CLN-11.

| AC | Điều kiện | Hành động | Kết quả cụ thể | Bắt buộc | Kiểm |
|---|---|---|---|---|---|
| AC-CLN-01 | Khoá “Tạo và huỷ”, một việc ảnh đã xong có 1 tệp | `DELETE /v1/assets/{id}` | 200 `trashed:true, already_trashed:false`; hàm Thùng rác của máy được gọi đúng 1 lần với đường dẫn tệp; `trashedAt` có giá trị; có sự kiện `asset`; `GET /v1/jobs/{id}` → `outputs[0].available=false`, `download_url=null`; `GET /v1/assets/{id}/content` → 410 `asset_gone` | có | U, E |
| AC-CLN-02 | như 01, đã bỏ | gọi lại; và ở một tệp khác gọi 2 lời cùng lúc | lần hai 200 `already_trashed:true`, không gọi Thùng rác thêm; hai lời cùng lúc → đúng 1 lần gọi Thùng rác, cả hai 200 | có | U |
| AC-CLN-03 | Khoá B; tệp của khoá A; tệp của một việc nhân viên mà B đọc được; mã bịa | B gọi DELETE cho từng cái | cả ba 404 `not_found` cùng một `detail`; không tệp nào đổi `trashedAt`, không gọi Thùng rác | có | U |
| AC-CLN-04 | Khoá “Chỉ xem tình trạng” sở hữu… không thể có việc → dùng tệp của khoá khác | gọi DELETE; gọi `tools/list` | 403 `insufficient_scope`; `muse_delete_output` không có trong danh sách của khoá chỉ xem, có trong danh sách của `generate` và `staff` | có | U |
| AC-CLN-05 | Tệp của việc đang `downloading`; tệp của việc `needs_review`; tệp thuộc chuỗi kéo dài `running` / `waiting` / `needs_review` — thử cả video gốc của chuỗi lẫn một bước của chuỗi, với việc sinh ra tệp ở cả ba trạng thái kết thúc | gọi DELETE | 409 `job_not_finished` (hai ca đầu), 409 `asset_in_use` (chuỗi); không đổi gì | có | U |
| AC-CLN-06 | Hệ điều hành từ chối chuyển tệp (ném lỗi) | gọi DELETE, rồi cho phép và gọi lại | lần đầu 409 `asset_in_use`, `trashedAt` vẫn rỗng, tệp vẫn tải được; lần sau 200 | có | U |
| AC-CLN-07 | Tệp đã bị dời khỏi đĩa ngoài app | gọi DELETE | 200; đánh dấu đã bỏ; không gọi Thùng rác | có | U |
| AC-CLN-08 | Khoá “Tạo và huỷ” | MCP `tools/call muse_delete_output {asset_id}` | như AC-CLN-01; `structuredContent` có `asset_id`, `job_id`, `trashed`, `already_trashed`; chú thích công cụ `destructiveHint:true`, `idempotentHint:true`, `readOnlyHint:false` | có | U |
| AC-CLN-09 | — | đọc `/v1/openapi.json`, `content/facts.ts`, bài hướng dẫn agent, `agent-kit`, trang đồng ý kết nối | OpenAPI có `DELETE /v1/assets/{id}`; danh sách đường của máy chủ = danh sách trong OpenAPI; danh sách công cụ trong tài liệu = danh sách app trả; lời mô tả quyền `generate` trên trang đồng ý có nhắc việc bỏ tệp của chính nó; đủ hai ngôn ngữ, mọi câu lỗi mới có bản tiếng Anh | có | U |
| AC-CLN-10 | App đã build + Muse giả, khoá “Tạo và huỷ” | tạo 1 việc ảnh → chờ xong → DELETE → đọc lại | 200; tải tệp → 410; việc còn đó với `available=false`; DELETE lần hai 200 `already_trashed:true`; khoá thứ hai gọi DELETE cùng mã → 404 | có | E |
| AC-CLN-11 | Bản cài 2.1.0-beta.2 trên máy Windows thử, ứng dụng đã kết nối có quyền “Tạo và huỷ”, một ảnh do chính nó tạo trên Muse thật | DELETE qua địa chỉ công khai của máy → đọc lại → nhìn Thùng rác của Windows | 200 `trashed:true`; tệp không còn trong thư mục Thư viện và **có trong Thùng rác (Recycle Bin)** của Windows với đúng tên; tải → 410; việc còn đó `available=false`; nhật ký lời gọi có dòng DELETE 200 mang tên ứng dụng | có | L |

## 5. Ngoài phạm vi (ghi lại để làm sau, chưa hứa)
**Xoá dòng việc đã kết thúc khỏi Hàng chờ** (app: chọn nhiều → xoá; API: `DELETE /v1/jobs/{id}`) và **dọn danh sách khoá đã thu hồi** trong Cài đặt. Chưa làm vì dòng việc đang được nhiều chỗ dựa vào — đã đọc 07/12:
- nhịp gửi theo tài khoản đếm việc đã gửi trong khoảng thời gian gần (`repo.museSentSince`) — xoá dòng làm app tưởng tài khoản gửi ít hơn thật;
- chuỗi kéo dài (`jobsForChain`), lượt hỏi đáp của một hội thoại (`jobsForConversation`), số đếm của lô (`batchCounts`), lượt của việc nhân viên (`employee_task_turns.job_id`), gọi lại cùng `Idempotency-Key` (`jobsByClientRequest`).
Hướng đề xuất khi làm: giữ “bộ khung” của dòng (mã, tài khoản, mốc giờ, trạng thái), xoá chữ (lời nhắc, câu trả lời, lỗi) và ẩn khỏi mọi danh sách — cần thêm một cột, tức đổi kho dữ liệu, nên đi cùng một bản có đổi kho khác.

## 6. Kế hoạch nhỏ
1. `shared/api`: mã lỗi mới, công cụ MCP, lược đồ, OpenAPI, lời mô tả quyền. 2. `main/api`: hàm dịch vụ, đường REST, nhánh MCP. 3. Câu chữ hai ngôn ngữ. 4. `content/` + `agent-kit/`: danh sách công cụ, bảng đường, bài hướng dẫn (ghi “từ bản 2.1.0-beta.2”). 5. Bài kiểm U cho AC-CLN-01…09; bước E cho AC-CLN-10 trong `e2e/staff_api_e2e.py`. 6. Chạy lại toàn bộ (`run-all.sh`), ghi `ledger.md`.
Phát hành: đi cùng bản 2.1.0-beta.2; trang web chỉ xuất bản lại khi bản đó có trên trang Tải về, để tài liệu không nói trước bộ cài.

## 7. Thay đổi so với R1 (07/12, lúc viết bài kiểm)
- Luật 3 nói rõ “thuộc chuỗi” gồm cả video gốc của chuỗi. R1 chỉ viết “thuộc một chuỗi”, mã đầu tiên chỉ chặn các bước của chuỗi; bài kiểm AC-CLN-05 dựng đúng tình huống video gốc và lộ ra chỗ hở → sửa mã (một câu hỏi kho: chuỗi còn mở nào mọc từ tệp này hoặc chứa nó), AC-CLN-05 thử cả hai.
- Nhật ký lời gọi ghi **đường mẫu** `/v1/assets/{id}`, không ghi mã tệp (đúng cách mọi đường khác đang ghi) — AC-CLN-01 và AC-CLN-10 kiểm đúng điều đó.
- Thêm AC-CLN-11 (L): bước E dùng thư mục đứng thay Thùng rác, nên lời gọi Thùng rác thật của Windows phải có một lần kiểm riêng trên bản cài.


## 8. Thay đổi so với R2 (07/12, trước khi cài bản thử)
- Nhật ký lời gọi ghi **tên ứng dụng đã kết nối** (kết nối không cần khoá) y như ghi tên khoá. Trước đó dòng của một ứng dụng đã kết nối hiện “—”, nên AC-CLN-11 (“dòng DELETE 200 mang tên ứng dụng”) không thể đạt với đúng loại ứng dụng đã tạo ra các tệp thử. Sửa ở một câu hỏi kho (tên lấy từ khoá hoặc từ ứng dụng); bài kiểm: `desktop/test/oauth.test.ts` “the request log names the connected app…”. Không đổi AC nào.
