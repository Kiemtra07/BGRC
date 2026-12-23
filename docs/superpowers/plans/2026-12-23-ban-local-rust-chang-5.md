# Chặng 5: nhập dữ liệu Excel và DOCX trên máy

> Người làm đọc cùng thiết kế `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md`.

**Mục tiêu:** mất mạng vẫn nhập được dữ liệu từ Excel, ZIP, dán bảng, DOCX và biểu mẫu tạo hồ sơ. Cùng tệp cho cùng lỗi và cùng hồ sơ như web.

**Cách làm:** trình duyệt trong ứng dụng đã đọc Excel và ZIP, nên phần đó giữ nguyên. Rust làm phần web làm ở máy chủ: đọc DOCX, đọc tệp chuyên đề XLSX, kiểm dữ liệu, tạo hồ sơ và lô tạm. Lệnh tạo vào hàng đợi, web kiểm lại khi nhận.

## Ràng buộc chung

- Lời trong giao diện và tài liệu bằng tiếng Việt, dấu câu ASCII. Ngày hiển thị `DD/MM/YYYY`.
- Chỉ dùng `cargo --offline`. Không thêm thư viện: đọc ZIP bằng `flate2` và `crc32fast` đã có.
- Câu chữ và mã lỗi chép đúng từ web, kể cả câu tiếng Anh của bộ kiểm dữ liệu.

## Ngoài phạm vi

- Tệp PDF: vẫn đọc trên web.
- Chạy nền lô lớn: cần PostgreSQL trên web.
- Hồ sơ mới nhập trên máy chưa làm lệnh duyệt, thêm minh chứng hay dấu sao cho tới khi web nhận.
- Lô tạm đã gửi lên web thì muốn lưu tiếp phải có mạng.

## Giới hạn đã biết

- Máy chỉ so trùng với hồ sơ trong phạm vi của người dùng. Web so trên toàn bộ, nên có thể từ chối lô nguyên tử hoặc bỏ thêm dòng trùng.
- Lô web từ chối nằm trong danh sách chưa đồng bộ, kèm lý do. Việc đi sau nó cũng dừng lại.
- Bản web cũ chưa có phần này bỏ qua mã máy đặt. Lô nhập thẳng được máy ghép lại theo khóa nghiệp vụ, lô lưu tạm thì không.

## Chỗ dễ sai cần bài kiểm

1. Một mã hồ sơ trong tệp ghi nhiều mã lỗi (`TD01.01; TD02.01`) phải tách thành nhiều dòng.
2. Dòng trùng khóa nghiệp vụ: lô nguyên tử không ghi gì, báo số dòng trùng.
3. Ô ngày trong Excel là số có định dạng ngày, không phải chữ.
4. Bản web cũ bỏ qua mã máy đặt: máy đổi sang mã web trả về.
5. Tệp nén bom hoặc hỏng bị từ chối với đúng câu của web.

## Việc 1: phần web nhận mã hồ sơ do máy đặt và gửi tuyến duyệt trống

**Tệp:** `shared/contracts/ingestion.ts`, `server/src/routes/imports.ts`, `server/src/routes/sync.ts`, `server/src/runtime/staged-import-commit.ts`, `tests/integration/sync-offline.test.ts`.

**Tạo ra:**
- `clientIds?: string[]` trên cả lô nhập thẳng và lô lưu tạm, mỗi mã dạng `find-<uuid>`, số mã bằng số dòng. Mã đã có hồ sơ thì web tự đặt mã khác.
- `StagingRow.clientId?: string`, dùng khi chốt lô.
- `blankRoutes` trong bản chụp: tuyến duyệt của một hồ sơ mới theo từng loại báo cáo.

- [x] Bài kiểm: mã được giữ; gửi lại cùng khóa không tạo thêm; mã sai dạng hoặc lệch số dòng bị 422; mã đã dùng thì web đặt mã mới.

## Việc 2: bộ đối chiếu nhập tệp

**Tệp:** `tests/contract/local-import-parity.test.ts`, `desktop/crates/local/tests/fixtures/so-sanh-nhap.json`, `desktop/crates/local/src/apply/import_parity.rs`.

Web sinh tệp DOCX và XLSX thử, gọi các đường đọc tệp và đường nhập, rồi ghi cả tệp (dạng hex) lẫn câu trả lời.

- [x] Bài kiểm Rust đọc tệp chuẩn và so từng câu trả lời.

## Việc 3: đọc tệp bằng Rust

**Tệp:** `desktop/crates/local/src/import/{mod,zip,docx,xlsx,campaign}.rs`.

**Tạo ra:** `local::import::preview(path, content_type, body, roles, may_configure) -> Option<AppResponse>`. Trả `None` thì hỏi web.

- [x] Bài kiểm: tệp đúng, tệp hỏng và tệp nén bom cho cùng kết quả như web.

## Việc 4: kiểm dữ liệu và tạo hồ sơ

**Tệp:** `desktop/crates/local/src/import/schema.rs`, `desktop/crates/local/src/apply/import.rs`, `queue.rs`, `apply.rs`, `desktop.rs`, `desktop/outbox.rs`.

**Tạo ra:**
- `schema::{finding_row, bulk, staged, commit}`, lỗi dạng `Issue { path, code, message }` theo đúng zod của web.
- Hành động `ImportFindings`, `StageImport`, `CommitImport { batch }` trong hàng đợi.
- `GET /api/v1/imports/findings/{batch}/staging` trả từ máy khi lô nằm trên máy.
- Ba đường đọc tệp trả lời trên máy khi có bản chụp.

- [x] Bài kiểm với web giả: nhập khi mất mạng, nối mạng, web nhận đúng một lần với đúng mã. Bỏ lô lưu tạm thì các lần lưu đi theo cũng bỏ.

## Việc 5: đóng gói và chạy thử

- [x] Build bản chạy. Khi mất mạng: dán 2 dòng từ Excel, đọc một tiểu biên bản DOCX, lưu lô 260 dòng hai lượt. Nối mạng thì web nhận đủ 262 hồ sơ.
