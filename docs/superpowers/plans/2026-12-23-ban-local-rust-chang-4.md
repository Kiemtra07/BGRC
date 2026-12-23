# Bản local chặng 4, phần chuyên đề: kế hoạch thực hiện

> **Cho người thực hiện:** làm theo superpowers:executing-plans, viết kiểm tra trước. Các bước dùng ô `- [x]`.

**Mục tiêu:** tạo, sửa, đổi trạng thái và xóa chuyên đề trên máy khi mất mạng, rồi tự gửi lên web.

**Cách làm:** dùng lại hàng đợi của chặng 3. Bản chụp mang thêm danh mục quản trị (người dùng, đơn vị, loại báo cáo) cho vai trò được cấu hình. Máy tự sinh mã `campaign-<uuid>`, web nhận mã đó.

**Spec:** `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md`, mục 5.7, 5.9 và chặng 4.

**Ngoài phạm vi:** báo cáo trên máy (tạo, chạy, xuất). Phần này chờ người dùng chọn cách làm.

## Ràng buộc chung

- Chữ tiếng Việt, dấu câu ASCII, ngày hiện dạng DD/MM/YYYY.
- Không thêm thư viện. `cargo` chạy với `--offline`.
- Web quyết định cuối cùng. Máy chỉ kiểm những gì tự kiểm được, cùng mã lỗi và lời với web.
- Chỉ làm trên máy khi bản chụp có phần danh mục quản trị. Bản web cũ thì gửi thẳng như trước.
- Nhập tệp DOCX, PDF, Excel và tạo kho Drive vẫn cần mạng.

## Trường hợp dễ sót

1. Mất câu trả lời sau khi web đã tạo: gửi lại không được tạo chuyên đề thứ hai.
2. Tạo bị web từ chối (trùng mã): các lần sửa đi sau phải dừng theo, không gửi.
3. Người khác đã sửa trên web: báo xung đột, màn hình trở về dữ liệu web.
4. Bản web cũ bỏ qua mã máy sinh: các lần sửa sau phải đi theo mã web cấp.
5. Tạo kho Drive cho chuyên đề chưa lên web: chặn kèm lời giải thích.

## Việc 1: web nhận mã và gửi danh mục

**Tệp:** sửa `shared/contracts/campaigns.ts`, `server/src/routes/{admin-campaigns,admin-catalog,sync}.ts`. Kiểm tra: `tests/integration/sync-offline.test.ts`.

**Giao ra:** `CreateAuditCampaignSchema` nhận thêm `id?: campaign-<uuid>`; trang đầu của bản chụp có `catalog: { users, orgUnits, channels }` cho người có quyền `CONFIGURE_CATALOG`.

- [x] Kiểm tra hỏng trước: POST kèm `id` trả đúng `id`; gửi lại cùng thân trả 200 cùng bản ghi, danh sách không tăng; `id` của người khác trả 409 `CAMPAIGN_ID_EXISTS`; `id` sai dạng trả 422.
- [x] PATCH gửi lại cùng `idempotency-key` trả cùng kết quả, `version` chỉ tăng một lần.
- [x] Bản chụp của quản trị viên có `catalog`; của người không có quyền thì không.
- [x] Viết mã, chạy `vitest run tests/integration/sync-offline.test.ts`, `npm run openapi:check`.

## Việc 2: máy áp chuyên đề lên bản chụp

**Tệp:** tạo `desktop/crates/local/src/apply/campaign.rs`; sửa `apply.rs`, `query.rs`, `queue.rs`, `desktop/outbox.rs`, `desktop.rs`. Kiểm tra: tạo `desktop/tests/campaign.rs`.

**Giao ra:** `Action::{CreateCampaign, UpdateCampaign{id}, DeleteCampaign{id}}`; `Op::campaign() -> Option<&str>`; `GET /api/v1/admin/bootstrap` trả lời từ `catalog`.

- [x] Mất mạng vẫn đọc được `admin/bootstrap`.
- [x] Mất mạng tạo chuyên đề: trả 201, `status` là `DRAFT`, `version` 1, hiện trong `bootstrap.campaigns`, nhãn `Tạo chuyên đề: <mã>`.
- [x] Trùng mã (không phân biệt hoa thường) trả 409 `CAMPAIGN_CODE_EXISTS`, không xếp hàng.
- [x] Sửa rồi kích hoạt lúc mất mạng: `version` tăng từng bước; có mạng lại web nhận đủ ba việc theo thứ tự.
- [x] Xóa chuyên đề không phải nháp bị chặn; xóa nháp do máy tạo mà chưa gửi thì web vẫn nhận tạo rồi xóa.
- [x] Web từ chối lệnh tạo: lệnh sửa đi sau ở trạng thái chờ việc phía trên và bỏ được cả cụm.
- [x] Web bỏ qua mã máy sinh: lệnh sửa sau dùng mã web trả về.
- [x] `provision-drive` cho chuyên đề còn chờ gửi trả 409 `QUEUE_PENDING_FOR_CAMPAIGN`.

## Việc 3: giao diện và tài liệu đi kèm

Sửa thêm ngoài kế hoạch: đường chạy và xuất báo cáo trong `desktop.rs` ghi sai tên nên bị tính là sửa dữ liệu (lỗi từ chặng 2); nút tạo kho Drive trong `CampaignManager.tsx` nuốt lỗi (lỗi có sẵn của web).

**Tệp:** sửa `src/services/connection-state.ts`, `desktop/package.mjs`. Kiểm tra: `tests/unit/connection-state.test.ts`.

- [x] Băng báo mất mạng nhắc cả chuyên đề.
- [x] `HUONG-DAN.txt` nói rõ việc nào về chuyên đề làm được khi mất mạng.

## Việc 4: chạy thử và đóng gói

- [x] Đóng gói, ngắt mạng, tạo rồi sửa một chuyên đề, mở lại ứng dụng, nối mạng, kiểm web thử có đúng một chuyên đề. Trang cấu hình không có nút kích hoạt, nên việc đổi trạng thái được kiểm bằng bài Rust.
- [x] `cargo test --offline -p local -p remote`, `cargo clippy`, `npm run ci`.
- [x] Không commit, không push, không deploy khi chưa được hỏi.
