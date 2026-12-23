# Chặng 4, phần báo cáo: chạy và xuất trên máy bằng Rust

> Người làm đọc cùng thiết kế `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md`.

**Mục tiêu:** mở trang Báo cáo, chạy, xem chi tiết, lưu mẫu và xuất Excel, CSV, HTML được khi mất mạng. Kết quả giống web từng ô.

**Cách làm:** web gửi kèm bản chụp phần `reports` (cấu hình trường, mẫu đã lưu, nhãn). Rust viết lại `report-engine.ts`, `reports.ts`, `report-export.ts` và `report-xlsx.ts`. Bộ đối chiếu so kết quả Rust với web trên cùng dữ liệu.

**Người dùng đã chọn** (2026-12-23): viết lại bằng Rust, không chạy mã TypeScript trong ứng dụng.

## Ràng buộc chung

- Lời trong giao diện và tài liệu bằng tiếng Việt, dấu câu ASCII. Ngày hiển thị `DD/MM/YYYY`.
- Chỉ dùng `cargo --offline`. Không tải thêm thư viện: sắp xếp dùng ICU của Windows (`icu.dll`), nén dùng `flate2` và `crc32fast` đã có trong `Cargo.lock`.
- `unsafe` chỉ nằm trong crate `winsys`.
- Không có ICU hoặc không có phần `reports` thì máy không tự làm báo cáo, hỏi web.
- Xuất báo cáo trên máy phải ghi vào nhật ký web. Người dùng không bỏ được dòng ghi này khỏi hàng đợi.
- Lời từ chối giữ đúng mã và câu chữ của web.

## Chỗ dễ sai cần bài kiểm

1. Trường bị ẩn theo vai trò: không có trong danh mục, không chạy được, không hiện khi xem chi tiết.
2. Giá trị nhóm là `0`, `false` hoặc rỗng thì web gom vào `UNASSIGNED`.
3. Làm tròn số ở giữa (`2,5` thành `3`) như `toLocaleString`, không làm tròn kiểu chẵn.
4. Chữ bắt đầu bằng `=` trong CSV có dấu nháy chặn công thức; ký tự điều khiển bị bỏ khỏi Excel.
5. Báo cáo tính cả thao tác còn chờ gửi trên máy.

## Việc 1: phần web

**Tệp:** `server/src/routes/{sync,reports}.ts`, thêm `server/src/routes/offline-reports.ts`, `server/src/report-export.ts`, `shared/contracts/dashboards.ts`, `tests/integration/sync-offline.test.ts`.

**Tạo ra:**
- Trang đầu bản chụp có `reports: { configuration, operators, labels: { workflowStatus, slaStatus, businessLine, riskLevel }, campaigns: [{ id, code, name, decisionNo }], definitions, dashboards, maxExportRows, generatedBy, scope }`.
- `POST /api/v1/reports/exports/log` nhận `{ format, section, rowCount, takenAt, exportedAt }`, ghi sự kiện `DATA_REPORT_EXPORTED`, nhận `idempotency-key`.
- `POST /api/v1/reports/definitions` nhận thêm `id` dạng `report-<uuid>`; gửi lại thì trả bản đã tạo (200).
- Tệp HTML ghi giờ Việt Nam bằng `formatDateTime(.., { seconds: true })`.

- [x] Viết bài kiểm trước, chạy để thấy đỏ.
- [x] Làm cho đạt, sinh lại `docs/openapi.json`.

## Việc 2: bộ đối chiếu

**Tệp:** `tests/contract/local-report-parity.test.ts`, `desktop/crates/local/tests/fixtures/so-sanh-bao-cao.json`, `desktop/crates/local/tests/so_sanh_bao_cao.rs`.

Với từng tài khoản: lưu trang bản chụp, rồi trả lời của web cho `catalog`, `definitions`, `dashboards`, nhiều kiểu `runs`, `drill` và `exports` (CSV, HTML, từng phần XML của Excel). Giờ cố định `2026-06-15T03:00:00.000Z`.

- [x] Sinh tệp chuẩn, bài Rust đỏ vì chưa có mô-đun báo cáo.

## Việc 3: chạy báo cáo bằng Rust

**Tệp:** `desktop/crates/winsys/src/collate.rs`, `desktop/crates/local/src/report/{mod,engine,text}.rs`, thêm trường cho `Facts` trong `query.rs`.

**Tạo ra:**
- `winsys::vietnamese() -> Option<impl Fn(&str, &str) -> Ordering + Send + Sync>`.
- `local::report::answer(data: &Snapshot, collate: &Collate, method: &str, path: &str, body: &[u8], now: u64) -> Option<Answer>`; `Answer { response: AppResponse, exported: Option<Exported> }`.

- [x] Phần `catalog`, `definitions`, `dashboards`, `runs`, `drill` của tệp chuẩn đạt.

## Việc 4: xuất CSV, HTML, Excel

**Tệp:** `desktop/crates/local/src/report/{export,xlsx,zip}.rs`.

- [x] CSV, HTML, tên tệp và từng phần XML của Excel giống web.
- [x] Bài kiểm mở lại được gói zip do máy tạo.

## Việc 5: nối vào ứng dụng


**Tệp:** `desktop/crates/local/src/{desktop,apply,queue}.rs`, `desktop/outbox.rs`, `desktop/src-tauri/src/shell.rs`, `src/components/common/UnsentDialog.tsx`, `src/services/{sync-status,connection-state}.ts`, `desktop/package.mjs`.

- Đọc và chạy báo cáo dùng dữ liệu trên máy theo đúng luật của các lời đọc khác.
- Mỗi lần xuất trên máy thêm một thao tác ghi nhật ký vào hàng đợi, gửi ngay khi có mạng. Phạm vi ghi trong tệp thêm "(dữ liệu trên máy tính đến DD/MM/YYYY HH:mm)".
- Lưu mẫu báo cáo khi mất mạng vào hàng đợi như chuyên đề. Sửa, xóa mẫu và tạo bảng điều khiển vẫn cần mạng.

- [x] Bài kiểm cho từng ý trên, đỏ trước rồi đạt.

## Việc 6: chạy thử và đóng gói

- [x] Đóng gói, ngắt mạng, chạy báo cáo, xuất Excel, CSV, HTML, nối mạng, kiểm nhật ký web thử. Tệp Excel được giải nén để đọc, chưa mở bằng Excel.
- [ ] `cargo test --offline -p local -p remote`, `cargo clippy`, `npm run ci`, `npm run openapi:check`.
- [ ] Không commit, không push, không deploy khi chưa được hỏi.

## Làm khác kế hoạch

- Dòng nhật ký xuất không bỏ được khi còn chờ gửi. Web đã từ chối thì bỏ được, để danh sách không kẹt mãi.
- Tệp CSV không có dòng "tính đến lúc nào", giống CSV của web. Tệp Excel và HTML có.
- Lưu mẫu khi mất mạng, máy chỉ kiểm độ dài tên. Web kiểm phần còn lại khi nhận, gồm quyền của vai trò được chia sẻ.
- `winsys` chỉ là thư viện kiểm thử của `local` trên Windows, vì CI chạy `local` bằng Linux.
