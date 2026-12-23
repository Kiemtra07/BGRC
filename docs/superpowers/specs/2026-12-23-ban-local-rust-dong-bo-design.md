# Thiết kế: bản local Rust và Tauri v2 có đồng bộ với bản web

Ngày viết: 23/12/2026. Trạng thái: đã duyệt, chặng 1 và 2 đã làm xong. Tài liệu nền: `planup.md` (mục 5, 6 và 7).

## 1. Mục đích

Người dùng làm việc ngay trên máy của họ. Lần đăng nhập đầu hoặc nút Đồng bộ tải dữ liệu từ web về. Tạo chuyên đề, tạo báo cáo và xử lý hồ sơ chạy trên máy, rồi tự gửi lên web.

Cách hiểu của người viết, cần bạn xác nhận: lý do là làm nhanh và không phụ thuộc mạng.

## 2. Mục tiêu và giới hạn

Mục tiêu:

- Bấm đúp là chạy. Máy người dùng không cần Node hay Rust.
- Thao tác trên máy phản hồi dưới 100 ms ở 20.000 hồ sơ. Đây là mục tiêu, chưa đo.
- Tắt máy giữa chừng không mất thao tác đang chờ gửi.
- Không bao giờ ghi đè việc người khác đã làm trên web.
- Giữ nguyên giao diện React.

Không làm trong đợt này:

- Không thay máy chủ web bằng Rust (R4 trong `planup.md`).
- Không đồng bộ giữa hai máy local với nhau.
- Không tự gộp khi xung đột.
- Chưa làm bộ cài ký số và tự cập nhật. Bản đầu chép tệp về là chạy.

Coi là thất bại, kể cả khi chạy được:

- Cùng một thao tác mà bản local cho kết quả khác web.
- Người dùng tưởng đã gửi lên web nhưng thực ra chưa.
- Dữ liệu ngoài phạm vi của tài khoản nằm trên máy.

## 3. Ràng buộc

- Web tiếp tục chạy TypeScript trên Vercel và là nguồn dữ liệu đúng.
- Máy build là Windows với toolchain `windows-gnu`, chưa có MSVC. Tauri khuyến nghị MSVC, nên chặng 1 phải chứng minh build được bằng GNU.
- Phần lớn thư viện Rust cần dùng đã có trong cache. Còn thiếu `rust_xlsxwriter`, chỉ cần từ chặng 4. Tải thư viện mới phải được bạn duyệt và quét trước.
- Quyền và phạm vi dữ liệu giống web, đủ tám vai trò.
- Đi ra mạng qua proxy như bản Portable hiện có.

## 4. Các cách đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| A. Tauri bọc máy chủ TypeScript chạy kèm Node | Ít việc nhất, chỉ một bộ luật | Nặng khoảng 100 MB, lõi không phải Rust |
| B. Viết lõi nghiệp vụ bằng Rust | Nhẹ, nhanh, không cần Node | Khối lượng lớn, hai bộ luật phải giữ khớp |
| C. Rust chỉ đệm và xếp hàng, không có luật trên máy | Ít việc hơn B | Bấm hoàn thành xong máy không biết trạng thái mới |

Bạn chọn B ngày 23/12/2026. C bị loại vì không làm việc được khi mất mạng.

## 5. Thiết kế

### 5.1 Hình dạng

Một ứng dụng Tauri v2. Giao diện React nạp từ trong ứng dụng. Lời gọi `/api` đi qua giao thức riêng của Tauri vào một `axum::Router` trong cùng tiến trình, nên không mở cổng mạng.

Mỗi route thuộc một trong hai loại:

- **Trên máy:** Rust xử lý bằng dữ liệu trong SQLite.
- **Chuyển tiếp:** gửi lên web, cần có mạng.

Bản đầu chuyển tiếp mọi route. Sau đó từng nhóm route được chuyển về xử lý trên máy. Cách này cho ra bản dùng được sớm và kiểm được từng phần.

Các phần mã, đặt trong thư mục `desktop/`:

| Phần | Việc |
|---|---|
| `contracts` | Kiểu dữ liệu vào ra và mã lỗi, khớp `docs/openapi.json` |
| `core` | Trạng thái hồ sơ, tuyến duyệt, phạm vi, SLA. Không đọc ghi gì |
| `store` | SQLite mã hóa |
| `sync` | Tải xuống, hàng đợi gửi lên |
| `remote` | Gọi web và proxy |
| `src-tauri` | Cửa sổ, giao thức, nối các phần |

### 5.2 Đồng bộ xuống

- Web thêm đường `GET /api/v1/sync/snapshot`. Nó trả dữ liệu trong phạm vi của tài khoản, kèm danh sách người có thể nhận việc (tên, vai trò, đơn vị).
- Snapshot không có mật khẩu, mã xác thực, phiên đăng nhập hay khóa.
- Máy thay dữ liệu cũ bằng bản mới, rồi áp lại các thao tác chưa gửi để người dùng vẫn thấy việc mình vừa làm.
- Đồng bộ sau đăng nhập, khi bấm nút, sau khi gửi xong hàng đợi, và mỗi 5 phút khi có mạng.
- Đợt đầu tải toàn bộ. Chỉ làm tải phần thay đổi khi số đo cho thấy cần.
- Snapshot ghi phiên bản luật của web. Ứng dụng cũ hơn thì chỉ cho xem và yêu cầu cập nhật.

### 5.3 Đồng bộ lên

1. Người dùng bấm. `core` kiểm luật, rồi ghi dữ liệu và một dòng hàng đợi trong cùng một giao dịch.
2. Màn hình cập nhật ngay.
3. Tiến trình nền gửi hàng đợi theo đúng thứ tự, kèm `Idempotency-Key` và `expectedVersion`.
4. Web trả về bản ghi và phiên bản mới. Phiên bản khác số máy đã tính thì coi là xung đột.

Mã của bản ghi mới do máy sinh, dạng `find-<uuid>`, `campaign-<uuid>`. Web nhận mã đó nếu đúng dạng và chưa tồn tại. Gửi lại không tạo bản ghi trùng.

Khi web từ chối (403, 409, 422):

- Thao tác chuyển vào mục "Chưa đồng bộ" kèm lý do.
- Các thao tác sau trên cùng hồ sơ dừng theo. Hồ sơ khác vẫn gửi tiếp.
- Người dùng làm lại trên bản mới hoặc bỏ thao tác.

Mất mạng hoặc lỗi 5xx thì thử lại, giãn dần. Phiên web hết hạn thì hỏi đăng nhập lại, hàng đợi giữ nguyên. Lệnh cần tệp minh chứng chờ đến khi web nhận và quét xong tệp.

Góc màn hình luôn ghi số thao tác đang chờ và giờ đồng bộ cuối. Báo cáo trên máy ghi rõ số liệu tính đến lúc nào.

### 5.4 Thời điểm và hạn xử lý

Hạn xử lý tính theo lúc web nhận được thao tác. Giờ bấm trên máy được gửi kèm để tham chiếu. Lý do: đồng hồ máy người dùng chỉnh được.

Hệ quả: hoàn thành lúc mất mạng trước hạn, nhưng gửi lên sau hạn, thì web ghi là quá hạn.

### 5.5 Đăng nhập và bảo mật

- Lần đầu đăng nhập thật lên web, kể cả mã 6 số nếu bật.
- Đóng ứng dụng rồi mở lại khi mất mạng thì kiểm mật khẩu bằng dấu băm argon2id lưu trên máy.
- Quá 7 ngày không đồng bộ được thì phải đăng nhập có mạng. Nhờ vậy tài khoản đã khóa trên web không dùng mãi được.
- Mỗi tài khoản một cơ sở dữ liệu riêng. Khóa do Windows giữ (DPAPI).
- Trên đĩa không có dữ liệu khách hàng ở dạng đọc được. Cách mã hóa chốt ở chặng 2, sau khi thử SQLCipher với GNU.
- Đăng xuất xóa dữ liệu trên máy. Nếu còn thao tác chưa gửi thì cảnh báo và giữ lại.
- Đăng nhập Google chưa hỗ trợ, giống bản Portable.

### 5.6 Proxy

Đủ như bản Portable: proxy hệ thống, tự dò, tệp PAC, tự điền HTTP, HTTPS và SOCKS. PAC và tự dò dùng WinHTTP của Windows.

### 5.7 Làm trên máy và làm khi có mạng

| Làm được khi mất mạng | Cần có mạng |
|---|---|
| Danh sách, hồ sơ, việc chờ xử lý, tìm kiếm | Tạo và sửa tài khoản, phân quyền |
| Bảy lệnh duyệt, ý sai sót, thêm minh chứng, dấu sao, theo dõi | Đổi mật khẩu, cấu hình bảo mật, bàn giao |
| Tạo chuyên đề, tạo và xuất báo cáo | Kết nối Google Drive |
| Xem lại tệp minh chứng đã mở | Mở tệp minh chứng chưa tải về |

### 5.8 Giữ hai bộ luật khớp nhau

- Một bộ so sánh chạy cùng dữ liệu và cùng yêu cầu trên máy chủ TypeScript và trên Rust, rồi so JSON trả về.
- Một nhóm route chỉ được chuyển về xử lý trên máy khi khớp 100%.
- Kịch bản lấy từ 80 test vàng trong `tests/golden/`, bổ sung theo `docs/openapi.json`.
- Bộ so sánh chạy trong CI. Đổi luật ở web mà quên Rust thì CI đỏ.

### 5.9 Phần web phải sửa

1. Đường `GET /api/v1/sync/snapshot`.
2. Nhận mã do máy sinh khi tạo hồ sơ, ý sai sót, chuyên đề, báo cáo đã lưu và minh chứng.
3. Chống gửi trùng cho các lệnh tạo chưa có `Idempotency-Key`.
4. Lưu kèm giờ bấm trên máy trong sổ sự kiện.

Các sửa đổi này phải deploy lên Vercel. Hai commit sửa lỗi đang chờ phải lên trước.

## 6. Các chặng

Mỗi chặng ra một bản dùng được và chỉ làm sau khi chặng trước đạt.

| Chặng | Người dùng nhận được | Đạt khi |
|---|---|---|
| 1 | Ứng dụng Tauri nối web như Portable, không Node, không cửa sổ đen | Chạy trên máy không cài Node, đăng nhập và duyệt được qua proxy, tệp chạy dưới 20 MB (mục tiêu) |
| 2 | Tải dữ liệu về, xem và tìm khi mất mạng | Ngắt mạng vẫn mở đúng phạm vi, bộ so sánh khớp các route đọc |
| 3 | Xử lý hồ sơ trên máy, hàng đợi, mục Chưa đồng bộ | Ngắt mạng làm 10 thao tác, tắt, bật, nối mạng: đủ 10 lên web, không trùng. Hai máy sửa cùng hồ sơ thì máy gửi sau báo xung đột |
| 4 | Tạo chuyên đề, tạo và xuất báo cáo trên máy | Báo cáo trên máy giống web từng ô |
| 5 | Nhập dữ liệu Excel và DOCX trên máy | Cùng tệp cho cùng lỗi và cùng hồ sơ như web |

Chặng 1 và phần web của chặng 2 độc lập với nhau nên làm song song được.

## 7. Phần người viết mã tự quyết

Tên crate, cấu trúc bảng SQLite, hình thức mục "Chưa đồng bộ", nhịp thử lại, và cách đóng gói tệp chạy.

## 8. Rủi ro

| Rủi ro | Giảm thiểu |
|---|---|
| Hai bộ luật lệch nhau | Bộ so sánh trong CI, phiên bản luật trong snapshot |
| Tauri không build được bằng GNU | Thử ngay đầu chặng 1. Nếu không được thì cần cài Visual Studio Build Tools |
| Dữ liệu khách hàng nằm trên máy cá nhân | Mã hóa, giới hạn theo phạm vi, hạn 7 ngày, xóa khi đăng xuất |
| Mất máy khi còn thao tác chưa gửi | Đồng bộ ngay khi có mạng, luôn hiện số đang chờ |

## 9. Những điểm cần bạn xem khi duyệt

1. Quản trị tài khoản và phân quyền chỉ làm khi có mạng. Điều này thay ghi chép ngày 19/12/2026 trong `planup.md`, nơi ghi các màn này chạy trọn khi mất mạng.
2. Hạn xử lý tính theo lúc web nhận được, không theo lúc bấm trên máy (mục 5.4).
3. Quá 7 ngày không đồng bộ thì phải đăng nhập có mạng.
4. Nhập dữ liệu Excel và DOCX để ở chặng cuối.
5. Bản web vẫn chạy TypeScript.
