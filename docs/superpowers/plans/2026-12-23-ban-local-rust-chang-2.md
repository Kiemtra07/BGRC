# Kế hoạch chặng 2: tải dữ liệu về, xem và tìm khi mất mạng

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sau khi đăng nhập hoặc bấm Đồng bộ, ứng dụng giữ dữ liệu trong phạm vi của tài khoản trên máy. Xem và tìm hồ sơ chạy từ dữ liệu đó, kể cả khi mất mạng.

**Architecture:** Web trả bản chụp đã tính sẵn theo quyền của người đăng nhập. Rust lưu bản chụp có mã hóa rồi tự lọc, phân trang và cộng số. Luật quyền và lệnh duyệt vẫn do web tính.

**Tech Stack:** Fastify (đường mới), Rust crate `local`, AES-256-GCM và PBKDF2 của `ring`, DPAPI của Windows.

**Spec:** `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md` (mục 5.2, 5.5, 5.7, 5.8)

## Global Constraints

- Build bằng `cargo build --offline`. Thư viện chưa có trong cache phải hỏi người dùng trước.
- Trên đĩa không có dữ liệu khách hàng, email hay mật khẩu ở dạng đọc được.
- Quá 7 ngày không đồng bộ được thì không cho đăng nhập khi mất mạng.
- Đăng xuất xóa dữ liệu trên máy của tài khoản đó.
- Đường đọc chạy trên máy phải trả JSON khớp web. Bộ so sánh giữ điều này.
- Bản chụp không chứa mật khẩu, mã xác thực, phiên hay khóa.
- Không push, không deploy khi chưa được yêu cầu. Chữ viết tiếng Việt, dấu câu ASCII.

## Quyết định khác với bản thiết kế

Bản chặng 2 không dùng SQLite. SQLCipher cần OpenSSL để build, máy này không có và gói kèm không có trong cache. Máy chỉ cần giữ một bản chụp và lọc trong bộ nhớ, nên dùng tệp mã hóa, ghi kiểu đổi tên để không hỏng giữa chừng.

Bản thiết kế ghi băm mật khẩu bằng argon2id. install-guard xếp `argon2` và bốn gói đi kèm vào mức cần xem lại, nên bản này dùng PBKDF2-HMAC-SHA256 600.000 vòng. Muốn argon2id thì bạn duyệt các gói đó trước.

## Review Focus

- Cán bộ chi nhánh đồng bộ: bản chụp không được có hồ sơ chi nhánh khác.
- Dữ liệu lớn hơn một trang: ghép đủ, không trùng, đúng thứ tự của web.
- Vừa ghi xong: màn hình không được hiện số liệu cũ từ máy.
- Phiên web hết hạn lúc đồng bộ: giữ dữ liệu cũ, báo cần đăng nhập lại.
- Mở lại ứng dụng khi mất mạng rồi gõ sai mật khẩu: không mở được dữ liệu.

## Cấu trúc tệp

```
server/src/routes/sync.ts            GET /api/v1/sync/snapshot
desktop/crates/local/src/            lib.rs, vault.rs, password.rs, query.rs, desktop.rs
desktop/crates/remote/src/app.rs     nhận trait Api thay cho Forwarder
desktop/crates/winsys/src/lib.rs     protect, unprotect (DPAPI)
src/components/common/SyncButton.tsx nút Đồng bộ và giờ đồng bộ cuối
tests/contract/local-read-parity.test.ts, desktop/crates/local/tests/so_sanh.rs
```

## Task 1: Đường bản chụp ở web

**Interfaces:** `GET /api/v1/sync/snapshot?after=<id>&limit=<1..500>` trả `{ schema: 1, takenAt, total, items: [{ rank, detail, approvalRoute }], next }`. Trang đầu kèm `me` và `bootstrap`. Một trang dừng khi đủ `limit` hoặc `items` vượt 3.000.000 byte.

- [x] Test `tests/integration/sync-snapshot.test.ts`: `detail` bằng đúng `GET /findings/:id`; tài khoản chi nhánh không thấy hồ sơ ngoài phạm vi; `limit=1` đi hết các trang không trùng; không có phiên thì 401.
- [x] Viết `sync.ts`, sinh lại `docs/openapi.json` và `api/index.mjs`.

## Task 2: Kho mã hóa trên máy

**Interfaces:** `trait KeyGuard { protect, unprotect }`; `Vault::open(root, account, guard)`, `write(name, bytes)`, `read(name) -> Option<Vec<u8>>`, `destroy()`. `password::hash(&str) -> String`, `password::verify(&str, &str) -> bool`.

- [x] Test: đọc lại đúng nội dung; tệp trên đĩa không chứa chuỗi đã ghi và không chứa tên tài khoản; khóa khác thì không đọc được; `destroy` xóa sạch.

## Task 3: Đọc từ dữ liệu trên máy

**Interfaces:** `query::list(details, params)`, `query::summary(details, params)`, `query::customer_case(details, cif, branch)`.

- [x] Test `so_sanh.rs` với dữ liệu sinh từ TypeScript: danh sách với từng bộ lọc, phân trang, thẻ số, hồ sơ, hồ sơ khách hàng, tuyến duyệt, việc của tôi, cho từng tài khoản thử.

## Task 4: Đồng bộ và chuyển đường đọc

**Interfaces:** `Desktop` thực hiện `Api::call(AppRequest) -> AppResponse`, `Api::status()`, `Api::sync()`.

- [x] Test với web giả: đăng nhập thì tải bản chụp; đường đọc không gọi web; ghi xong thì đọc từ web cho tới khi đồng bộ lại; web tắt thì vẫn đọc được, kèm `X-Gateway-Cached-At`; đăng nhập khi tắt web đúng và sai mật khẩu; quá 7 ngày; đăng xuất xóa kho; tệp minh chứng đã mở xem lại được.

## Task 5: Nút Đồng bộ

- [x] Test `tests/unit/sync-status.test.ts` cho dòng chữ trạng thái.
- [x] Nút trên thanh đầu trang, chỉ hiện trong ứng dụng. Đồng bộ xong thì màn hình tải lại số liệu.
- [x] Phiên web hết thì nút đổi thành Đăng nhập lại (`POST /_app/lock`). Dữ liệu trên máy giữ nguyên.

## Task 6: Chạy thử và đóng gói

- [x] Tệp đóng gói: đăng nhập, đợi đồng bộ, tắt máy chủ thử, tìm và mở hồ sơ, đóng mở lại và đăng nhập khi mất mạng.
- [ ] Đo thời gian đồng bộ và thời gian lọc ở 20.000 hồ sơ sinh giả.
- [x] CI chạy `cargo test` cho các crate không cần Windows.
