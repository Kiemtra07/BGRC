# Kế hoạch chặng 3: thao tác trên máy rồi tự gửi lên web

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Người dùng bấm thao tác, màn hình đổi ngay. Ứng dụng tự gửi lên web, kể cả sau khi mất mạng hoặc tắt máy.

**Architecture:** Bản chụp mang sẵn kết quả của từng thao tác được phép, do web tính bằng đúng luật của nó. Máy áp kết quả đó, ghi thao tác vào hàng đợi mã hóa, rồi gửi theo thứ tự.

**Tech Stack:** Fastify (bản chụp, chống gửi trùng), Rust crate `local`, React (nút Đồng bộ).

**Spec:** `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md` (mục 5.3, 5.5, 5.7, 5.8)

## Global Constraints

- Build bằng `cargo build --offline`. Thư viện chưa có trong cache phải hỏi người dùng trước.
- Không bao giờ ghi đè việc người khác đã làm trên web.
- Người dùng không được tưởng đã gửi lên web khi thực ra chưa.
- Tắt máy giữa chừng không mất thao tác đang chờ gửi.
- Trên đĩa không có dữ liệu khách hàng ở dạng đọc được, kể cả hàng đợi và tệp chờ gửi.
- Không push, không deploy khi chưa được yêu cầu. Chữ viết tiếng Việt, dấu câu ASCII.

## Quyết định khác với bản thiết kế

Bản thiết kế để Rust kiểm luật duyệt. Chặng này để web tính sẵn: với mỗi hồ sơ và mỗi lệnh người dùng được phép, bản chụp ghi hồ sơ và tuyến duyệt sau lệnh đó. Máy chỉ áp vào.

Lý do: tuyến duyệt phụ thuộc danh sách người dùng, đơn vị và cấu hình loại báo cáo. Viết lại bằng Rust tạo ra bộ luật thứ hai, dễ lệch khi web đổi. Đổi lại, một hồ sơ sau lệnh đổi trạng thái phải đồng bộ xong mới làm lệnh tiếp.

Rust chỉ tự kiểm hai điều kiện đơn giản: cần minh chứng dùng được, và mọi ý sai sót đã được chấp nhận.

Chưa làm trong chặng này: lưu giờ bấm trên máy vào sổ sự kiện của web (mục 5.9, ý 4). Thu hồi tệp đã có trên web vẫn cần mạng.

Hồ sơ còn một thao tác web không nhận thì không làm tiếp được trên hồ sơ đó, cho tới khi người dùng bỏ thao tác đó.

Lệnh máy không tính sẵn được thì vẫn cần mạng. Ví dụ: đánh dấu sao ở chi nhánh chưa có lãnh đạo, nên web cũng không cho nộp.

Ứng dụng mới chạy được với bản web cũ. Khi web chưa có phần tính sẵn thì bảy lệnh duyệt vẫn cần mạng.

Hạn chế đã thấy khi chạy thử: tệp minh chứng chưa từng mở thì mất mạng không xem được, và khung xem trước ghi "Máy chủ đang gặp lỗi". Đây là hành vi có từ chặng 2.

## Thao tác làm được trên máy

Bảy lệnh duyệt, thêm ý sai sót, đánh giá ý, thêm minh chứng, dấu sao, theo dõi và tiếp nhận công việc.

## Review Focus

- Gửi đi nhưng mất câu trả lời: gửi lại không được nhân đôi và không được báo xung đột giả.
- Người khác đã sửa hồ sơ: thao tác sau bị từ chối, các thao tác tiếp theo trên hồ sơ đó dừng theo, hồ sơ khác vẫn gửi.
- Đăng xuất khi còn thao tác chờ: dữ liệu được giữ, mở lại vẫn còn.
- Người khác đăng nhập trên cùng máy: không gửi hàng đợi của tài khoản trước.
- Tệp minh chứng còn đang quét: lệnh nộp chờ, không tính là lỗi.

## Cấu trúc tệp

```
server/src/routes/offline-preview.ts    kết quả tính sẵn cho bản chụp
server/src/routes/findings.ts           hàm dùng chung, chống gửi trùng
desktop/crates/local/src/queue.rs       thao tác chờ gửi
desktop/crates/local/src/apply.rs       áp thao tác lên bản chụp
desktop/crates/local/src/multipart.rs   đọc và tạo thân tải tệp
desktop/crates/local/src/desktop/outbox.rs  xếp hàng và gửi lên web
src/components/common/SyncButton.tsx    số đang chờ
src/components/common/UnsentDialog.tsx  danh sách việc chưa đồng bộ
tests/contract/local-write-parity.test.ts, desktop/crates/local/src/apply/parity.rs
```

## Task 1: Web

**Interfaces:** mỗi phần tử bản chụp thêm `offline: { actions, can, submitOptions?, nextApprovers? }`. `actions[CMD] = { finding, route, can }`. Ba đường ghi ý sai sót và dấu sao nhận `Idempotency-Key` nếu có.

- [x] Test tích hợp: kết quả tính sẵn bằng đúng kết quả chạy lệnh thật; chỉ có lệnh được phép; bản chụp không đổi dữ liệu web.
- [x] Test tích hợp: gửi lại cùng khóa trả cùng phản hồi, không thêm ý sai sót lần hai.

## Task 2: Hàng đợi và áp thao tác trên máy

**Interfaces:** `Snapshot::apply(action, op)`, `Snapshot::replay(action, op)`, `queue::Queue`.

- [x] Bộ so sánh ghi: chạy lệnh thật trên web và áp trên máy, so trạng thái, phiên bản, ý sai sót, lịch sử và tuyến duyệt.
- [x] Test: bấm lệnh khi mất mạng thì màn hình đổi ngay; thiếu minh chứng thì bị chặn như web.

## Task 3: Gửi lên web

- [x] Test với web giả: mất mạng làm 10 thao tác, tắt, mở, nối mạng: đủ 10, đúng thứ tự, không trùng.
- [x] Test: xung đột phiên bản, hết phiên, 503, đăng xuất còn hàng đợi, đổi tài khoản, tệp đang quét.

## Task 4: Giao diện

- [x] Test cho dòng chữ trạng thái và danh sách Chưa đồng bộ. Có nút Bỏ. Đăng xuất khi còn thao tác chờ thì hỏi lại.

## Task 5: Chạy thử và đóng gói

- [x] Tệp đóng gói với máy chủ thử: ngắt mạng, thao tác, đóng mở lại, nối mạng, kiểm trên web.
- [ ] Chạy đủ bộ kiểm tra web và Rust.
