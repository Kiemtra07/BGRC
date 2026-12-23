# Kế hoạch chặng 1: ứng dụng Tauri v2 nối bản web

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một ứng dụng Windows chạy giao diện AuditBGS, chuyển mọi lời gọi `/api` sang bản web, không cần Node.

**Architecture:** Cửa sổ Tauri nạp `http://bgs.localhost/` qua giao thức riêng, không mở cổng mạng. Rust giữ cookie phiên và mã CSRF, rồi gọi bản web bằng `reqwest` qua proxy đã chọn.

**Tech Stack:** Tauri 2.13, reqwest 0.12 (rustls, chứng chỉ gốc của Windows), tokio, serde, windows-sys cho WinHTTP.

**Spec:** `docs/superpowers/specs/2026-12-23-ban-local-rust-dong-bo-design.md`

## Global Constraints

- Build bằng `cargo build --offline` với toolchain `windows-gnu`. Thư viện chưa có trong cache phải hỏi người dùng trước.
- Chữ giao diện, chú thích và tài liệu viết tiếng Việt, dấu câu ASCII.
- `#![forbid(unsafe_code)]` ở mọi crate trừ `winsys`.
- Không mở cổng mạng.
- Khóa cấu hình giống bản Portable: `REMOTE_URL`, `GATEWAY_PROXY_*`, `GATEWAY_NO_PROXY`, đọc từ `cau-hinh.env` cạnh tệp chạy.
- Bản web phải chạy https. Chỉ `localhost` được dùng http.
- Lỗi trả theo dạng `problem+json` với cùng mã như cổng nội bộ TypeScript.
- Không commit khi chưa được yêu cầu.

## Review Focus

- Web đặt nhiều cookie, có `Secure`, `Domain` hoặc cookie hết hạn lúc đăng xuất. Sau đăng xuất, `/me` phải trả 401.
- Tải minh chứng lớn: đường tải thẳng lên Drive phải đi qua ứng dụng và qua proxy.
- Proxy đòi đăng nhập mà sai mật khẩu: báo lỗi rõ, không tự đi thẳng.
- Bản web không tới được: trả lỗi trong 60 giây, màn hình không treo.
- Xuất CSV, Excel và tải minh chứng phải lưu được tệp xuống máy.

## Cấu trúc tệp

```
desktop/
  Cargo.toml                 workspace
  build-ui.mjs               dựng giao diện và chép trang cài đặt proxy
  package.mjs                gói tệp chạy vào dist-desktop/
  crates/remote/src/         lib.rs, rules.rs, config.rs, jar.rs, forward.rs, app.rs
  crates/winsys/src/lib.rs   WinHTTP (PAC, tự dò) và proxy của Windows
  src-tauri/src/             main.rs, shell.rs, upload-shim.js
```

## Task 1: Chứng minh Tauri build được bằng GNU

- [x] `cargo build --offline` trong `desktop/` cho ra `target/debug/auditbgs.exe`.

## Task 2: Quy tắc chọn proxy (`crates/remote/src/rules.rs`)

- [x] Test chuyển từ `tests/unit/gateway-proxy-settings.test.ts`, đỏ trước rồi xanh.

## Task 3: Cấu hình (`config.rs`)

- [x] Đọc `cau-hinh.env`, kiểm `REMOTE_URL`, lưu cài đặt proxy, không trả mật khẩu cho trang.

## Task 4: Chuyển tiếp và định tuyến (`jar.rs`, `forward.rs`, `app.rs`)

- [x] Cookie, CSRF, Origin, proxy, mã lỗi, đường tải tệp Drive: test với bản web và proxy giả.
- [x] `app.rs` định tuyến giao diện, trang cài đặt và `/api`, test không cần Tauri.

## Task 5: Hệ thống Windows (`crates/winsys`)

- [x] Proxy trong registry, biến môi trường, PAC và tự dò bằng WinHTTP. Test PAC chạy WinHTTP thật.

## Task 6: Vỏ ứng dụng (`src-tauri`)

- [x] Giao thức `bgs`, giữ điều hướng trong ứng dụng, liên kết ngoài mở bằng trình duyệt.
- [x] Chạy thử với máy chủ TypeScript cục bộ: đăng nhập, tải lại còn phiên, đính tệp 3 MB và 24 MB qua proxy có mật khẩu, tải tệp mẫu, đăng xuất. HTTPS tới bản web thật: chỉ gọi `GET /health`.
- [x] Duyệt trên giao diện qua proxy bằng tệp đóng gói: kiểm soát chi nhánh chấp nhận ý sai sót rồi chuyển phê duyệt. Trình xem PDF vẽ được trang.
- [ ] Chưa thử: mở liên kết ra ngoài, tải thẳng lên Google Drive thật, máy không có MinGW và Node.

## Task 7: Đóng gói

- [x] `package.mjs` dựng giao diện, build bản phát hành, chép vào `dist-desktop/AuditBGS/`.
- [x] Tệp chạy không cần DLL của MinGW. Đã chạy với `PATH` chỉ còn thư mục hệ thống.
- [x] Cả thư mục 7,5 MB. Màn đăng nhập hiện sau 0,85 giây ở lần mở đầu, 0,65 giây ở lần sau.

## Ghi nhận khi làm

- WebView2 không đưa nội dung tệp chọn từ đĩa vào yêu cầu gửi tới giao thức riêng: tệp đến nơi còn 0 byte. `upload-shim.js` đọc tệp vào bộ nhớ trước khi gửi.
- WinHTTP bỏ qua dòng `SOCKS` trong tệp PAC, khác bản Portable. Mạng cần SOCKS thì chọn chế độ tự điền.
- Proxy đòi NTLM hoặc Kerberos chưa dùng được, giống bản Portable.
- Phiên đăng nhập chỉ nằm trong bộ nhớ: đóng ứng dụng rồi mở lại phải đăng nhập lại.
