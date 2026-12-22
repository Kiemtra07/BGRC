# planup.md: Kế hoạch nâng cấp toàn diện AuditBGS

Ngày rà soát: 2026-12-19. Nhánh `main` tại `229dc7a`.
Thay thế bản `planup.md` ngày 2026-09-03 (còn trong lịch sử git). `planupp.md`, `RA_SOAT_BAO_MAT_VA_TOI_UU.md` và `LUU_DO_BAN_GIAO_HO_SO.md` vẫn là tài liệu nền; file này không lặp lại những gì chúng đã chốt.

## 0. Kết luận ngắn

| Câu hỏi | Trả lời |
|---|---|
| Logic nghiệp vụ ổn chưa? | Lõi ổn: vòng đời 6 trạng thái, tuyến 1/2/3 cấp, dấu sao, tách người nộp và người duyệt, `expectedVersion`, `Idempotency-Key`, CSRF, phiên đăng nhập trong bảng riêng. Typecheck sạch, 423/423 unit test đạt. Còn 3 chỗ yếu thật, nêu ở mục 2. |
| Luồng xử lý ổn chưa? | Đúng về nghiệp vụ, chưa ổn về kiến trúc ghi. Mọi lệnh ghi vẫn đi qua trạng thái toàn cục trong bộ nhớ rồi ghi cả snapshot. Đo trước đây: 5 ms ở 9 hồ sơ, 450 ms ở 5.000, 1,9 giây ở 20.000. |
| Giao diện dễ dùng hơn được không? | Được, và có việc rẻ mà hiệu quả cao. Phát hiện lớn nhất: hàng đợi "việc cần tôi xử lý" có sẵn từ API nhưng giao diện không hiển thị; màn hình đầu là trang rỗng bắt chọn chuyên đề rồi bấm Tìm kiếm; không có URL cho từng màn. |
| Nâng chất lượng mã lên web hiện đại được không? | Được: `server/src/app.ts` dài 7.918 dòng với 110 route; `src/App.tsx` có 37 `useState`; chưa có linter, chưa có CI trên máy chủ; 9 lỗ hổng phụ thuộc (1 critical, 4 high). |
| Chuyển sang Rust được không? | Được và đáng làm, nhưng theo thứ tự và không viết lại một lần. Giữ React cho giao diện. Rust làm lõi nghiệp vụ, kho dữ liệu, máy chủ và vỏ Tauri. Ngôn ngữ không sửa được lỗi ghi cả snapshot; phải sửa mô hình lưu trữ trước (Pha 2), nếu không Rust chỉ chép lại nút thắt cũ. |
| Làm bản local bằng Tauri v2 được không? | Được. Kiến trúc đề xuất: một lõi Rust, hai vỏ (máy chủ axum và ứng dụng Tauri), cùng một bộ hợp đồng API. Ứng dụng local dùng SQLite mã hóa, không mở cổng mạng. Mục 5 và 6. |

Chưa kiểm chứng trong phiên này, ghi rõ để khỏi hiểu nhầm:

- Bộ test integration và contract, E2E Playwright.
- Các màn hình sau đăng nhập. Không có mật khẩu nên mình chỉ đọc mã.
- PostgreSQL thật, Drive thật, backup và restore.
- Hiệu năng thật trên trình duyệt.

## 1. Hiện trạng đo được

| Hạng mục | Số liệu | Cách đo |
|---|---|---|
| Typecheck (`tsc -b` và server) | Sạch | Chạy lại hôm nay |
| Unit test | 73 file, 423 test, đạt hết, 37,8 giây | Chạy lại hôm nay |
| Mã nguồn TS/TSX | khoảng 14,3 nghìn dòng server, 13,2 nghìn dòng giao diện, 2,7 nghìn dòng hợp đồng chung, 13 nghìn dòng test | `wc -l` |
| `server/src/app.ts` | 7.918 dòng, 110 route, 83 lần gọi `persistLocalState`, 24 chỗ `appUsers.find`, khoảng 30 biến `let` cấp module giữ trạng thái | `grep` |
| `src/App.tsx` | 754 dòng, 37 `useState`, khoảng 20 callback quản trị viết thẳng trong JSX | đọc mã |
| Lỗi nghiệp vụ | Ném chuỗi dạng `403: CODE - thông điệp` (25 chỗ), `problem.ts` tách lại bằng regex theo dấu gạch dài | đọc mã |
| Phụ thuộc | 9 lỗ hổng: vite (critical, chỉ ảnh hưởng máy dev), fastify và fast-uri (high, chạy ở máy chủ), zod (high, cần nâng bản 4), source-map-js, vitest và vài gói phụ (moderate) | `npm audit` hôm nay |
| Công cụ chất lượng | Không có ESLint, Prettier hay Biome; không có thư mục `.github` (kho ở GitHub nhưng chưa có workflow) | đọc `package.json` |
| Test giao diện | 2 file render React; phần còn lại là test đọc chuỗi mã nguồn (`ui-architecture`, `ui-legibility`) và 6 kịch bản Playwright chạy tay | đọc `tests/` |
| Gói tải lần đầu | `index` 335 KB, `react-vendor` 334 KB, `vendor` 325 KB (chưa nén) | `dist/` dựng ngày 21/11, có thể đã cũ |
| Môi trường Rust trên máy này | `rustc 1.100.1`; toolchain mặc định là `windows-gnu`, Tauri cần `windows-msvc`; chưa tìm thấy Visual Studio Build Tools qua `vswhere` ở đường dẫn mặc định | `rustup show` |

## 2. Logic và luồng xử lý

### 2.1 Giữ nguyên (đã tốt, đừng đụng)

- Máy trạng thái hồ sơ và `nextStatusAfterForward` dùng chung cho các lệnh nộp, duyệt và màn chọn người nhận, nên hai nơi không thể lệch nhau.
- Chặn tự duyệt, tuyến duyệt fail-closed khi thiếu người, giao lại có lý do và lịch sử.
- Ghi sổ sự kiện nghiệp vụ và sự kiện an ninh; claim idempotency cùng giao dịch với snapshot; `finding_records` có `source_revision` chống ghi lùi.
- Cách ly minh chứng, quét bất đồng bộ, thu hồi chuyển vào `_quarantine`.
- Phiên đăng nhập là bảng riêng, hạn nhàn rỗi 30 phút, bộ đếm sai dùng chung nhiều instance.

### 2.2 Vấn đề cần xử lý

| Mã | Mức | Vấn đề | Bằng chứng | Hướng xử lý |
|---|---|---|---|---|
| N01 | Cao | Mọi lệnh ghi hồ sơ ghi lại cả snapshot (`structuredClone` và gộp ba chiều). Thời gian mỗi bước tăng tuyến tính theo số hồ sơ. Số đo 15/11 ở chế độ bộ nhớ: 450 ms ở 5.000 hồ sơ, 1,9 giây ở 20.000. | `durable-state-coordinator.ts`, `three-way-state-merge.ts`, ghi chú đo ngày 15/11 (cần đo lại, chưa phải số PostgreSQL) | Ghi theo từng hồ sơ trong một giao dịch (gói G6 của `planupp.md`). Đây là điều kiện tiên quyết của việc chuyển Rust. |
| N02 | Cao | Trạng thái nằm trong các biến `let` cấp module của `app.ts` (hồ sơ, người dùng, minh chứng, phiên, sổ sự kiện...). Trên serverless phải nạp lại và gộp ở mỗi yêu cầu. Khó suy luận, khó test cô lập, khó chạy nhiều instance. | `app.ts` dòng 533 đến 1431 | Tách thành lớp kho (repository) có giao diện rõ; mỗi use case nhận kho qua tham số, không đọc biến toàn cục. |
| N03 | Trung bình | Quy tắc "ai được làm gì với hồ sơ này" bị tính ở hai nơi: máy chủ (`validateTransition`) và giao diện (`FindingGridWorkspace` tự lọc theo vai trò và trạng thái). Đổi luật ở một nơi dễ làm nơi kia sai. | `FindingGridWorkspace.tsx:61` | Máy chủ trả `allowedActions` cho từng hồ sơ; giao diện chỉ hiển thị. |
| N04 | Trung bình | Lỗi nghiệp vụ là chuỗi `"403: CODE - ..."` được tách bằng regex. Đổi một ký tự trong thông điệp có thể làm mất mã lỗi. | `problem.ts:30` | Kiểu lỗi có cấu trúc (mã, trạng thái HTTP, tham số, thông điệp tiếng Việt tách khỏi mã). |
| N05 | Trung bình | `app.ts` 7.918 dòng gom xác thực, hồ sơ, workflow, minh chứng, báo cáo, quản trị, nhập liệu. Mỗi bản vá bảo mật phải đọc cả file. | đo ở mục 1 | Tách theo module (mục 4, Pha 2) kèm test hợp đồng trước khi tách. |
| N06 | Trung bình | Thông báo chỉ đi qua webhook; trong ứng dụng không có trung tâm thông báo. Cron Vercel gói Hobby chạy SLA và outbox mỗi ngày một lần, nên nhắc hạn không theo giờ. | `vercel.json`, `planupp.md` F07 | Thêm hộp thư trong ứng dụng đọc từ outbox; chốt nơi chạy worker theo SLO (Cloud Run job, hoặc máy chủ Rust ở Pha R4). |
| N07 | Trung bình | Bàn giao và vắng mặt mới xong Pha 0 (chặn khóa người còn việc, bàn giao hàng loạt). Chưa có ủy quyền theo thời hạn, gán người phụ trách, leo thang, biên nhận bàn giao. Theo ghi chú 15/11, đổi vai trò, phòng hoặc cụm của người đang giữ hồ sơ chưa bị chặn (cần kiểm lại). | `LUU_DO_BAN_GIAO_HO_SO.md` | Làm Pha 1 đến 3 của tài liệu đó sau khi có hộp thư việc (U01, U02). |
| N08 | Cao | Phụ thuộc có lỗ hổng: fastify và fast-uri (high) nằm trên đường chạy máy chủ. | `npm audit` | `npm audit fix` cho các bản không phá vỡ; nâng zod 3 lên 4 làm việc riêng với test hợp đồng. |
| N09 | Trung bình | Không có CI trên máy chủ, không có linter. `npm run ci` chỉ chạy khi nhớ chạy. | không có `.github` | Mục 4, Pha 0. |
| N10 | Cao (cổng phát hành) | Các cổng G1 đến G8 của `planupp.md` còn mở: PostgreSQL thật nhiều instance, RLS bằng role runtime, restore thử, scanner thật. Test xanh hiện chủ yếu dùng bộ nhớ và `FakePool`. | `planupp.md` mục 4 | Giữ là điều kiện phát hành; làm trong Pha 2. |

## 3. Giao diện và trải nghiệm

Đánh giá từ mã nguồn và màn hình đăng nhập (đã xem trên trình duyệt). Chưa xem các màn sau đăng nhập.

| Mã | Mức | Vấn đề | Bằng chứng | Đề xuất |
|---|---|---|---|---|
| U01 | Cao | API trả `workQueue.actionable` (việc cần tôi xử lý) nhưng giao diện chỉ lưu vào state, không bao giờ vẽ ra. Người duyệt không có nơi nào liệt kê việc đang chờ mình. | `grep actionable src`: chỉ `App.tsx:63` và `:342` | Trang chủ theo vai trò: "Việc cần tôi xử lý" với số đếm, sắp theo hạn, một chạm mở hồ sơ. |
| U02 | Cao | Màn hình đầu là trạng thái rỗng "Chưa tải danh sách khách hàng, chọn chuyên đề rồi bấm Tìm kiếm". Mỗi lần vào đều phải chọn lại. | `App.tsx:602` | Vào là thấy hộp thư việc (U01); tìm kiếm là chế độ phụ. Lưu bộ lọc yêu thích theo tài khoản. |
| U03 | Cao | Không có URL cho từng màn (không có `pushState` hay router). F5 mất vị trí, nút Back thoát khỏi ứng dụng, không gửi được liên kết một hồ sơ, thông báo không dẫn thẳng tới hồ sơ. | `grep pushState\|location src`: rỗng | Router có URL cho: danh sách, hồ sơ, báo cáo, từng trang quản trị. Liên kết sâu trong thông báo. |
| U04 | Trung bình | Hộp thoại gốc của trình duyệt (`window.confirm`, `alert`) ở ít nhất 10 chỗ, gồm xóa tài khoản, xóa đơn vị, xóa tệp Drive. Có một `alert("Đang tải xuống...")` giả ở `GoogleDriveViewerModal` không tải gì. | `grep` | Một thành phần xác nhận thống nhất (nêu rõ hậu quả, gõ lại tên khi xóa vĩnh viễn, hoàn tác khi có thể). Kiểm tra `GoogleDriveViewerModal` còn dùng không; nếu không thì xóa. |
| U05 | Trung bình | Lọc trạng thái là 8 chip cuộn ngang, ai cũng thấy đủ 8 dù vai trò chỉ liên quan 1 đến 2. | `App.tsx:610` | Tab theo vai trò: "Cần tôi xử lý", "Tôi đã gửi", "Quá hạn", "Tất cả"; chip chi tiết chuyển vào menu lọc. |
| U06 | Trung bình | Phản hồi sau thao tác dựa vào băng thông báo và `alert`. Không có toast, không có hoàn tác, không có trạng thái "đã lưu". | đọc mã | Toast có hoàn tác 10 giây cho thao tác không nguy hiểm; trạng thái lưu rõ ở biểu mẫu dài. |
| U07 | Trung bình | Hồ sơ lớn: danh sách gộp theo khách hàng, tải thêm theo trang. Chưa có ảo hóa dòng; 20.000 hồ sơ sẽ nặng. | `FINDINGS_PAGE_SIZE = 100`, nối trang | TanStack Table cộng Virtual, phím tắt (j/k, Enter, /), chọn nhiều dòng để thao tác hàng loạt. |
| U08 | Thấp | Ô đổi mật khẩu viết thẳng trong `App.tsx`; thanh trên cùng có hai nút biểu tượng, không có menu người dùng, không có trung tâm thông báo. | `App.tsx:521` | Menu người dùng (hồ sơ, đổi mật khẩu, thiết bị đăng nhập, đăng xuất) và chuông thông báo. |
| U09 | Thấp | Trang quản trị 402 KB trong một gói; 20 callback truyền từng lớp qua `App.tsx`. | `dist/`, `App.tsx:546` | Mỗi trang quản trị tự gọi dữ liệu qua TanStack Query, `App.tsx` chỉ còn khung. |
| U10 | Thấp | Chưa có kiểm tra tự động về khả năng truy cập (axe) và không có ngân sách kích thước gói. | không có trong CI | Thêm vào Pha 0. |

Điểm đã tốt: chữ nhỏ nhất 13 px, vùng bấm cao tối thiểu 44 px, `aria-*` khá đầy đủ (300 thuộc tính), danh sách chuyển sang thẻ dưới 1280 px, đăng nhập vừa một màn hình điện thoại.

Nguyên tắc cho đợt UX: không đổi bộ nhận diện (teal `#006b68`) và không thêm trang trí; mọi thay đổi phải rút ngắn một thao tác có thật. Chấp nhận khi: người duyệt đi từ đăng nhập đến duyệt hồ sơ đầu tiên không quá 2 lần bấm; F5 giữ nguyên vị trí; không còn `window.confirm`.

### Công nghệ giao diện đề xuất (giữ React, bỏ nợ)

| Việc | Chọn | Lý do |
|---|---|---|
| Định tuyến | TanStack Router (hoặc React Router 7) | URL có kiểu, tải dữ liệu theo tuyến, giữ được trạng thái lọc trong URL. |
| Dữ liệu từ máy chủ | TanStack Query | Thay 37 `useState` và các hàm `refresh...` tay; có bộ nhớ đệm, thử lại, cập nhật lạc quan, hủy yêu cầu. |
| Biểu mẫu | React Hook Form với zod | Dùng lại schema trong `shared/contracts`. |
| Thành phần nền | Radix primitives (Dialog, Popover, Tabs, Toast) trên Tailwind hiện có | Hộp thoại, focus trap, bàn phím đúng chuẩn mà không tự viết lại. |
| Bảng lớn | TanStack Table và TanStack Virtual | Mục U07. |
| Công cụ | Biome (hoặc ESLint cộng Prettier), Playwright cộng axe, React Testing Library | Mục N09, U10. |
| Nâng cấp | React 18 lên 19, Vite lên bản vá an toàn, Tailwind 3 giữ nguyên đến khi cần | Tailwind 4 không mang lại gì cho mục tiêu này, để sau. |

## 4. Lộ trình tổng thể

```mermaid
flowchart LR
    P0[Pha 0 Nền: CI, lint, lỗ hổng] --> P1[Pha 1 UX nhanh]
    P0 --> P2[Pha 2 Lõi dữ liệu và hợp đồng]
    P2 --> P3[Pha 3 Đặc tả và bộ kiểm chứng tương đương]
    P3 --> R0[R0 Môi trường và spike Rust]
    R0 --> R1[R1 Lõi miền Rust]
    R1 --> R2[R2 Kho SQLite và use case]
    R2 --> R3[R3 Vỏ Tauri v2: bản local]
    R3 --> G{Cổng quyết định}
    G --> R4[R4 Máy chủ Rust thay Node]
    G --> R5[R5 Đồng bộ, tùy chọn]
```

Pha 1 và Pha 2 chạy song song được nếu do hai người làm và không đụng cùng file. Các pha R chỉ bắt đầu sau Pha 3.

Ước lượng dưới đây cho một lập trình viên toàn thời gian. Chỉ dùng để lập lịch, chưa phải cam kết.

| Pha | Thời gian |
|---|---|
| Pha 0 | 1 tuần |
| Pha 1 | 2 đến 3 tuần |
| Pha 2 | 4 đến 6 tuần |
| Pha 3 | 2 tuần |
| R0 | 1 tuần |
| R1 | 4 tuần |
| R2 | 4 tuần |
| R3 | 3 đến 4 tuần |
| R4 | 6 đến 8 tuần, nếu qua cổng quyết định |

### Pha 0: Nền (1 tuần)

1. Thêm `.github/workflows/ci.yml` chạy `npm run ci`, `security:audit`, kiểm `api/index.mjs` trùng bản dựng lại, ngân sách kích thước gói.
2. Thêm Biome hoặc ESLint cộng Prettier; bật dần theo thư mục, không sửa hàng loạt trong một commit.
3. `npm audit fix` cho các bản không phá vỡ (fastify, fast-uri, vite, vitest); chạy lại `npm run ci`. Nâng zod 4 để riêng một nhánh.
4. Đo lại baseline: `npm run perf:baseline` cộng đo từng bước workflow ở 0, 5.000, 20.000 hồ sơ, lưu kết quả vào `docs/`.
5. Thêm Playwright cộng axe cho đăng nhập, danh sách, hồ sơ. Dùng tài khoản thử nghiệm từ `npm run users:seed-test`, không dùng tài khoản thật.

Chấp nhận: PR nào cũng chạy CI; 0 lỗ hổng high trở lên ở phần chạy máy chủ.

### Pha 1: UX nhanh trên nền hiện tại (2 đến 3 tuần)

Làm theo thứ tự (mã U01 đến U10 ở mục 3):

1. Máy chủ trả `allowedActions` cho hồ sơ (N03), kèm test hợp đồng; giao diện bỏ phần tự tính quyền.
2. Trang chủ "Việc của tôi" (U01, U02) dùng `workQueue.actionable`.
3. Router có URL và liên kết sâu (U03); đưa bộ lọc vào query string.
4. Thành phần xác nhận và toast thay `window.confirm`/`alert` (U04, U06).
5. Tab theo vai trò (U05), menu người dùng và chuông thông báo (U08; chuông đọc từ outbox, làm cùng N06).
6. Bảng ảo hóa và thao tác hàng loạt (U07).
7. Tách `App.tsx`: TanStack Query cho dữ liệu, mỗi trang quản trị tự tải (U09).

### Pha 2: Lõi dữ liệu và hợp đồng (4 đến 6 tuần)

Đây là pha quyết định chất lượng của mọi thứ phía sau, kể cả Rust.

1. Test đặc trưng trước khi đụng mã: bộ kịch bản workflow (nộp, duyệt, trả, dấu sao, 1/2/3 cấp, đa vai trò) chạy trên API thật, ghi lại đầu ra làm "vàng". Mục tiêu tối thiểu 150 kịch bản.
2. Tách `app.ts` thành module: `auth`, `findings`, `workflow`, `evidence`, `reports`, `admin`, `import`, `internal`. Mỗi module có route mỏng, use case, kho. Không còn biến `let` toàn cục (N02, N05).
3. Kiểu lỗi có cấu trúc (N04); giữ nguyên mã lỗi bên ngoài để giao diện và test cũ không vỡ.
4. Ghi theo từng hồ sơ: `finding_records` thành nguồn ghi cho lệnh workflow (expand, backfill, đối chiếu, cutover như G6). Đo mục tiêu: một bước workflow p95 không quá 100 ms ở 20.000 hồ sơ trên PostgreSQL thật (đề xuất, chốt lại theo baseline Pha 0).
5. Xuất OpenAPI 3.1 từ schema zod (`zod-to-openapi` hoặc tương đương) làm hợp đồng chính thức; sinh client TS từ đó. Hợp đồng này là thứ Rust phải khớp.
6. Hoàn tất các cổng G1 đến G3 và G8 của `planupp.md` trên PostgreSQL thật (role runtime, hai instance, restore thử).

Chấp nhận: 0 biến trạng thái toàn cục cấp module; OpenAPI có đủ mọi route (116 ở bản xuất đầu tiên); test kịch bản đạt trên PostgreSQL thật; số đo hiệu năng mới được lưu.

### Pha 3: Đặc tả cho việc chuyển Rust (2 tuần)

1. Viết đặc tả máy trạng thái, tuyến duyệt, phạm vi dữ liệu (scope), tính SLA và ngày làm việc thành tài liệu ngắn kèm bảng quyết định; mỗi dòng trỏ tới kịch bản vàng.
2. Định nghĩa `trait Store` (giao diện kho) theo đúng các use case của Pha 2, nêu rõ ranh giới giao dịch.
3. Chốt phạm vi "bản local" (mục 7, quyết định D1 đến D3).
4. Khóa dữ liệu mẫu: bộ cơ sở dữ liệu mẫu ẩn danh 1.000 và 20.000 hồ sơ để test hiệu năng và so sánh kết quả.

## 5. Kiến trúc đích: một lõi, hai vỏ

```mermaid
flowchart TB
    subgraph web[web: React, giữ nguyên]
        UI[Giao diện] --> TR{ApiTransport}
        TR --> HT[HttpTransport: cookie và CSRF]
        TR --> IT[TauriTransport: invoke]
    end
    HT --> SRV[crate server: axum, tower]
    IT --> DSK[crate desktop: Tauri v2]
    SRV --> APP[crate app: use case, giao dịch, idempotency, sổ sự kiện, outbox]
    DSK --> APP
    APP --> CORE[crate core: miền thuần, không IO]
    APP --> STORE[crate store: trait Store]
    STORE --> PG[(PostgreSQL qua sqlx)]
    STORE --> SQ[(SQLite mã hóa)]
    APP --> IO[crate files: xlsx, docx, csv, zip, minh chứng]
```

### Bố cục workspace Rust

| Crate | Vai trò | Quy tắc |
|---|---|---|
| `contracts` | Kiểu dữ liệu vào ra (DTO), mã lỗi, nhãn tiếng Việt | Sinh kiểu TypeScript từ đây hoặc từ OpenAPI; không viết tay hai nơi. |
| `core` | Máy trạng thái hồ sơ, giải tuyến duyệt, vị từ phạm vi, tính SLA, kiểm hợp lệ | Thuần, đồng bộ, không IO, không đồng hồ ẩn (nhận giờ qua tham số). `#![forbid(unsafe_code)]`. |
| `store` | `trait Store` và hai bản cài: SQLite (máy local), PostgreSQL (máy chủ) | Không ORM. SQL viết tay, kiểm tra lúc biên dịch với sqlx cho PostgreSQL; hai bộ migration riêng, kiểm chéo bằng test. |
| `app` | Các use case: mỗi lệnh là một giao dịch gồm kiểm phiên bản, ghi hồ sơ, ghi sổ sự kiện, ghi kết quả idempotency, ghi outbox | Không biết HTTP hay Tauri. |
| `files` | Đọc và ghi Excel, DOCX, CSV, ZIP; kho minh chứng | Đọc không giải nén toàn bộ (chặn zip bomb); fuzz bằng `cargo-fuzz`. |
| `server` | axum, tower, OpenAPI bằng `utoipa`, xác thực, CSRF, giới hạn tốc độ | Vỏ mỏng. |
| `desktop` (`src-tauri`) | Tauri v2, cửa sổ, hộp thoại tệp, cập nhật, sao lưu | Vỏ mỏng, quyền tối thiểu. |

### Điểm thiết kế quan trọng

- Kiểu dữ liệu làm cho trạng thái sai không biểu diễn được: `enum Status`, ID bọc kiểu riêng (`FindingId`, `UserId`), `Result<_, DomainError>` với `thiserror`. Chuyển trạng thái viết dưới dạng hàm trả trạng thái mới, thử bằng `proptest` (ví dụ: không có chuỗi lệnh nào đưa hồ sơ đã đóng về trạng thái mở).
- Giao thức giữa giao diện và lõi trong bản Tauri: không mở cổng mạng. Lệnh `api_request(method, path, body)` đưa yêu cầu vào chính `axum::Router` bằng `tower::ServiceExt::oneshot` trong tiến trình. Một lớp định tuyến, một hợp đồng, cùng middleware xác thực và kiểm tra dữ liệu; không phải viết lại 110 route thành 110 lệnh IPC. Tệp lớn (minh chứng) đi bằng `tauri::ipc::Response` dạng byte thô hoặc giao thức URI tùy biến, không đi qua JSON. Đây là giả thuyết cần spike S1 trước khi chốt.
- Giao diện chỉ khác nhau ở một lớp `ApiTransport`. Pha 1 nên tách sẵn lớp này khỏi `src/services/api.ts` ngay từ bây giờ.
- Bảo mật bản local gồm các lớp sau.
  - SQLite mã hóa bằng SQLCipher. Khóa lưu trong kho thông tin xác thực của hệ điều hành (DPAPI qua crate `keyring`).
  - Mật khẩu băm argon2id. Hash scrypt cũ vẫn xác minh được và được băm lại khi đăng nhập.
  - TOTP bằng `totp-rs`.
  - Sổ sự kiện nối chuỗi băm để phát hiện sửa tay.
  - CSP chặt trong webview. Bảng quyền (capabilities) của Tauri chỉ cấp đúng những lệnh cần dùng.
  - Ký số bộ cài và bộ cập nhật.
- Bản local không chạy được trên máy không có WebView2 (Windows 10 cũ): bộ cài nhúng bộ tải WebView2.

### Mức "xịn" của Rust phải đạt (cổng chất lượng, kiểm tự động trong CI)

| Hạng mục | Công cụ | Ngưỡng |
|---|---|---|
| Biên dịch sạch | `cargo clippy --all-targets -- -D warnings` (nhóm `pedantic` chọn lọc), `cargo fmt --check` | 0 cảnh báo |
| Không `unsafe` | `#![forbid(unsafe_code)]` trong `core`, `app`, `files` | bắt buộc |
| Phụ thuộc | `cargo deny` (giấy phép, nguồn, lỗ hổng) cộng `cargo audit` | 0 lỗ hổng high |
| Test | `cargo nextest`, `proptest` cho máy trạng thái và phạm vi, `insta` cho đầu ra báo cáo | độ phủ dòng `core` từ 90% (đo bằng `cargo llvm-cov`) |
| Tương đương với bản TS | Chạy cùng bộ kịch bản vàng (Pha 2) trên cả hai, so sánh JSON đầu ra | 100% kịch bản khớp, khác biệt cố ý phải ghi vào danh sách có duyệt |
| Fuzz | `cargo-fuzz` cho đọc xlsx, docx, zip, csv | 1 giờ không lỗi mỗi lần phát hành |
| Hiệu năng | `criterion` cho bước workflow, xuất 10.000 dòng, nhập 5.000 dòng | không chậm hơn 80% bản TS trên cùng dữ liệu; mục tiêu bước workflow ở 20.000 hồ sơ dưới 50 ms (mục tiêu, chưa đo) |
| Quan sát | `tracing` cộng `X-Request-Id`, cùng tên chỉ số với bản hiện tại | giữ nguyên bảng điều khiển |

## 6. Các pha Rust và bản local Tauri v2

### R0: Môi trường và spike (1 tuần)

Môi trường: cài Visual Studio Build Tools (workload C++ Desktop), đặt toolchain mặc định thành `stable-x86_64-pc-windows-msvc`, cài `tauri-cli`, kiểm WebView2. Hiện máy mặc định `windows-gnu`, Tauri cần MSVC.

Bốn spike, mỗi spike có kết luận bằng văn bản trước khi viết mã thật:

| Spike | Câu hỏi | Chấp nhận |
|---|---|---|
| S1 | `oneshot` vào axum Router qua lệnh Tauri: độ trễ, tải lên và tải xuống tệp 50 MB, hủy yêu cầu | p95 dưới 20 ms cho yêu cầu nhỏ; tệp lớn không giữ cả tệp trong RAM hai lần |
| S2 | Sinh kiểu TS: `specta` hoặc `ts-rs` hoặc OpenAPI. Bản `tauri-specta` mới thấy là bản rc, cần xác nhận trên crates.io | một con đường duy nhất, sinh tự động, không lệch với zod hiện tại |
| S3 | SQLCipher với `rusqlite` (hoặc `sqlx-sqlite`) trên Windows MSVC; khóa qua DPAPI | mở, ghi, đọc 20.000 hồ sơ; dựng bộ cài không cần công cụ ngoài |
| S4 | Đọc xlsx bằng `calamine`, ghi xlsx bằng `rust_xlsxwriter`: so với bố cục báo cáo đã chốt ngày 21/11 (đầu trang cố định, định dạng số, in A4 ngang) | tệp mở đúng trong Excel; bảng chéo và dòng tổng giống bản TS |

Phiên bản crate chốt tại R0 từ crates.io. Tại thời điểm rà soát, tìm thấy Tauri 2.13.0 (28/11/2026) và sqlx 0.9.x; các số này chưa được kiểm trực tiếp trên crates.io.

### R1: Lõi miền (4 tuần)

Cài `core` và `contracts`. Gồm máy trạng thái. Giải tuyến duyệt, kể cả luật không dồn hai bước cho một người và chặn tự duyệt. Vị từ phạm vi: ALL, cụm, chi nhánh, phòng. Tính SLA theo ngày lịch và ngày làm việc có ngày nghỉ. Quy tắc ẩn trường theo vai trò. Chạy bộ kịch bản vàng ở chế độ không IO. Chấp nhận: toàn bộ kịch bản khớp; `proptest` không tìm được vi phạm bất biến; độ phủ `core` từ 90%.

### R2: Kho và use case (4 tuần)

`store` SQLite trước (đơn giản, kiểm chứng nhanh), PostgreSQL ở R4. `app`: các lệnh workflow dưới dạng giao dịch đơn (kiểm `expectedVersion`, `Idempotency-Key`, ghi sổ, outbox). `files`: nhập và xuất Excel, DOCX, ZIP, lưu minh chứng cục bộ (đã cách ly, băm SHA-256). Xác thực: argon2id, TOTP, phiên, giới hạn thử. Chấp nhận: kịch bản vàng khớp qua `app` trên SQLite; nhập 5.000 dòng và xuất 10.000 dòng đạt ngưỡng hiệu năng.

### R3: Vỏ Tauri v2, bản local (3 đến 4 tuần)

- Khởi động: tạo cơ sở dữ liệu mã hóa ở lần chạy đầu, chạy migration, tạo quản trị viên đầu tiên (không có mật khẩu mặc định).
- Cửa sổ, menu, hộp thoại chọn tệp, kéo thả Excel vào màn nhập liệu, nhớ vị trí cửa sổ.
- Sao lưu và khôi phục một tệp `.bgsbak` (cơ sở dữ liệu cộng minh chứng cộng băm kiểm tra); nhắc sao lưu định kỳ.
- Bộ cài MSI hoặc NSIS, ký số, cập nhật tự động có chữ ký (plugin updater), nhật ký chẩn đoán xuất được mà không chứa dữ liệu khách hàng.
- Worker SLA chạy trong tiến trình khi ứng dụng mở, và bù lại các mốc đã lỡ khi mở lại.
- Chấp nhận: cài sạch trên Windows 11 và Windows 10 có WebView2. Chạy trọn vòng đời hồ sơ qua các vai trò. Kịch bản vàng khớp qua đường IPC. Mất điện giữa chừng không hỏng dữ liệu, kiểm bằng cách kết thúc tiến trình khi đang ghi. Bộ cài dưới 40 MB (mục tiêu).

### Cổng quyết định sau R3

Đánh giá bằng số đo thật: tốc độ, số lỗi, chi phí bảo trì hai codebase. Nếu `app` và `core` Rust đã đạt tương đương, R4 mới đáng làm. Nếu lợi ích chủ yếu là bản local thì dừng ở R3, giữ máy chủ Node.

### R4: Máy chủ Rust thay Node (6 đến 8 tuần, nếu qua cổng)

Làm theo kiểu "cây đa bóp nghẹt": `server` Rust đứng trước, route nào chưa chuyển thì chuyển tiếp sang Node. Thứ tự: đọc và báo cáo (an toàn, dễ so sánh), xuất tệp, rồi lệnh workflow, cuối cùng xác thực. Mỗi nhóm route chạy bóng (nhận bản sao lưu lượng, so kết quả, không trả về người dùng) tối thiểu một tuần trước khi chuyển thật. `store` PostgreSQL dùng đúng bảng hiện có; không đổi schema trong cùng release với chuyển ngôn ngữ. Triển khai: Cloud Run theo ADR-001 hoặc máy chủ nội bộ; Vercel không phù hợp cho tiến trình Rust dài hạn.

### R5: Đồng bộ giữa bản local và bản web

Đã có nhu cầu thật (xem "Đã chốt" ngày 19/12/2026). Thứ tự: S1 cổng nội bộ (xong), S2 bộ nhớ đệm đọc ngoại tuyến có mã hóa và xóa khi đăng xuất (xong), S3 nháp lưu lên máy chủ và gửi khi tắt (xong), S4 vỏ Tauri khóa dữ liệu bằng khóa hệ điều hành (chờ R3). Phần dưới là hướng kỹ thuật chung. Nền sẵn có: hồ sơ có `version`, lệnh có `expectedVersion` và `Idempotency-Key`, sổ sự kiện có mã sự kiện. Hướng: bản local đẩy sự kiện lên máy chủ, máy chủ áp theo `expectedVersion`, xung đột hiện cho người dùng quyết định; không gộp tự động. Không làm đồng bộ hai chiều trong MVP.

## 7. Quyết định cần chủ hệ thống chốt

| Mã | Câu hỏi | Mặc định đề xuất | Hệ quả nếu đổi |
|---|---|---|---|
| D1 | "Bản local" dùng để làm gì: (a) đào tạo và demo, (b) kiểm toán viên làm việc ngoại tuyến rồi nộp lại, (c) một đơn vị nhỏ chạy độc lập? | (a) và (c) ở MVP; (b) cần R5 | Nếu (b): bắt buộc làm R5 và chốt cách xử lý xung đột. |
| D2 | Nhiều người dùng chung một bản local? | Một máy một cơ sở dữ liệu, nhiều tài khoản cục bộ. Không chia sẻ tệp SQLite qua thư mục mạng (dễ hỏng dữ liệu) | Nhiều người trên LAN: đóng gói `server` Rust thành dịch vụ Windows, Tauri làm máy khách. |
| D3 | Dữ liệu thật có được đặt trên máy cá nhân không? | Có, nhưng mã hóa, có sao lưu và có nhật ký chuỗi băm | Nếu chính sách cấm: bản local chỉ chạy dữ liệu mẫu. |
| D4 | Có cần ký số bộ cài không (cần chứng chỉ mua)? | Có; không ký thì SmartScreen cảnh báo người dùng | Ảnh hưởng ngân sách và thời điểm phát hành. |
| D5 | Có đi tiếp R4 (thay Node bằng Rust) không? | Quyết định ở cổng sau R3 bằng số đo | Nếu không: giữ lõi Rust cho bản local và máy chủ Node cho đám mây, chấp nhận hai codebase miền. |
| D6 | Nâng zod 3 lên 4 cùng Pha 2 hay riêng? | Riêng, trước Pha 2 (đã làm) | Hợp đồng OpenAPI nên sinh sau khi nâng. |

### Đã chốt

- 19/12/2026, về luồng local (trả lời một phần D1 và D2): mọi nhóm quyền và mọi tài khoản đều dùng được bản local.
- Bản local chạy luồng đầy đủ như bản đám mây, với cả tám vai trò: quản trị, giám sát, duyệt nội bộ, cán bộ kiểm tra, kiểm soát chi nhánh, lãnh đạo chi nhánh, cán bộ chi nhánh, chỉ xem. Không có chế độ rút gọn cho riêng một nhóm.
- Hệ quả cho thiết kế:
  - `core` Rust chỉ có một bộ luật vai trò, phạm vi và tuyến duyệt, dùng chung cho máy chủ và bản local.
  - Lần chạy đầu tạo quản trị viên; sau đó quản trị viên tạo tài khoản cục bộ cho mọi nhóm.
  - Màn quản trị người dùng, phạm vi và tuyến duyệt chạy trọn khi không có mạng.
  - Bộ kịch bản vàng phủ đủ tám vai trò.
- Chỗ cần xác nhận: "ai cũng dùng được" được hiểu là mọi nhóm đều vào dùng được bản local, không phải một người làm được mọi bước.
- Các luật tách quyền giữ nguyên trong bản local: người nộp khác người duyệt, chặn tự duyệt, hồ sơ giao đúng người duyệt. Nếu ý định là nới các luật này thì cần nói rõ, vì nó đổi `core`.
- D1 vẫn còn mở ở mục đích dùng (đào tạo và demo, làm ngoại tuyến rồi nộp lại, hay đơn vị nhỏ chạy độc lập), và D3 chưa trả lời.
- 19/12/2026, về bản local và bản web (trả lời D1 và D3): bản local dùng tài khoản và dữ liệu thật của bản Vercel, không dùng tài khoản mẫu. Dữ liệu thật được nằm trên máy cá nhân (D3 là "có").
- Điều chủ hệ thống muốn: đăng nhập ở local thì lấy dữ liệu của bản web về. Sửa xong ở local, khi tắt thì tự đồng bộ lên web. Bản local đi ra mạng qua hệ thống proxy đầy đủ như Firefox.
- Cách làm, khác chữ ở một chỗ và đã được chủ hệ thống đồng ý cùng ngày: bản web là nguồn dữ liệu duy nhất. Bản local không giữ một bản sao dữ liệu thật để sửa riêng rồi đẩy cả khối lên.
  - Máy chủ hiện ghi theo cả bản chụp (N01). Đẩy nguyên khối từ máy khác sẽ ghi đè việc người khác vừa làm.
  - Lệnh nộp và duyệt phụ thuộc người nhận ở từng bước và luật tách quyền. Chỉ máy chủ có đủ dữ liệu để kiểm.
  - Vì vậy "đồng bộ khi tắt" áp dụng cho phần nháp (giải trình đang soạn, ghi chú, tệp chờ tải lên). Lệnh đổi trạng thái hồ sơ cần mạng và đi thẳng lên máy chủ.
- Đã làm (S1): cổng nội bộ `npm run local:online`. Nó phục vụ giao diện, chuyển `/api` sang bản web, đổi Origin và cookie cho đúng, chỉ nghe trên 127.0.0.1, và đi ra mạng theo bố cục cấu hình mạng của Firefox: không dùng proxy, tự dò WPAD, proxy của hệ thống, tự điền riêng từng giao thức (HTTP, HTTPS, SOCKS4, SOCKS4a, SOCKS5, có tùy chọn DNS ở proxy), hoặc tệp PAC. Có danh sách ngoại lệ (tên miền, mẫu có dấu sao, CIDR, `<local>`, `host:port`), đăng nhập Basic, tuyến dự phòng của PAC.
- Giới hạn của S1: đăng nhập Google (`AUTH_MODE=oidc`) chưa đi qua cổng được, vì Google gọi lại thẳng tên miền Vercel chứ không về localhost. Proxy đòi đăng nhập NTLM hoặc Kerberos chưa hỗ trợ, và tự dò WPAD mới thử hai địa chỉ `wpad`, chưa đọc tùy chọn 252 của DHCP. Máy cơ quan chèn chứng chỉ riêng cần đặt `NODE_EXTRA_CA_CERTS`.

## 8. Không làm

- Không viết lại giao diện bằng Rust (Leptos, Yew, Dioxus). Webview của Tauri chạy React tốt; bỏ React là bỏ khoảng 13 nghìn dòng giao diện đã chỉnh cho tiếng Việt và khả năng truy cập, mà không đổi được gì cho người dùng.
- Không chuyển Rust một lần. Mỗi pha có số đo và cổng riêng; qua được R3 là đã có bản local.
- Không đổi schema PostgreSQL trong cùng release với đổi ngôn ngữ.
- Không dùng ORM. Không tách vi dịch vụ: quy mô hiện tại không cần.
- Không chia sẻ một tệp SQLite giữa nhiều máy.
- Không bỏ PostgreSQL và Drive ở bản đám mây.

## 9. Việc nên làm trong tuần này

1. `npm audit fix` cho phần không phá vỡ, chạy `npm run ci` (N08).
2. Thêm workflow CI trên GitHub (N09) và Biome.
3. Vẽ `workQueue.actionable` ra trang chủ (U01), việc nhỏ nhất mà hiệu quả nhất với người duyệt.
4. Kiểm `GoogleDriveViewerModal` còn được dùng không; bỏ `alert` giả (U04).
5. Đo lại thời gian từng bước workflow ở 0, 5.000, 20.000 hồ sơ để có baseline cho Pha 2.
6. Cài Visual Studio Build Tools và đổi sang toolchain MSVC để R0 không bị chặn.
7. Trả lời D1 đến D3 (mục 7), vì chúng quyết định kích thước của R2 và R3. Đã trả lời một phần: mọi nhóm quyền và tài khoản dùng được bản local; còn lại mục đích dùng (D1) và D3.

## 10. Rủi ro chính

| Rủi ro | Mức | Giảm thiểu |
|---|---|---|
| Hai nơi cài cùng một luật miền (TS và Rust) trong lúc chuyển, lệch nhau | Cao | Bộ kịch bản vàng chạy trên cả hai trong CI; mỗi khác biệt phải có người duyệt. |
| Chuyển Rust trước khi sửa mô hình ghi, sao chép nút thắt | Cao | Pha 2 là điều kiện của R2. |
| Đồng bộ gặp xung đột dữ liệu | Cao | Để R5 tùy chọn; không gộp tự động. |
| Tauri v2 thay đổi nhanh (nhiều bản 2.x trong năm) | Trung bình | Chốt phiên bản ở R0, cập nhật theo lịch, đọc ghi chú phát hành trước khi nâng. |
| Bộ cài chưa ký bị chặn bởi SmartScreen hoặc phần mềm diệt vi-rút | Trung bình | D4; thử trên máy sạch ở R3. |
| Mất khóa mã hóa cơ sở dữ liệu local là mất dữ liệu | Trung bình | Sao lưu `.bgsbak` bắt buộc ở lần chạy đầu; cho phép xuất khóa khôi phục có mật khẩu. |
| Phụ thuộc vào ít người hiểu Rust trong tổ chức | Trung bình | Giữ `core` nhỏ, có đặc tả tiếng Việt (Pha 3) và test đọc như tài liệu. |

## 11. Cách đánh dấu hoàn tất

Một mục chỉ được đánh dấu xong khi có: diff, test chạy được, và số đo hoặc ảnh chụp màn hình tương ứng. Các cổng G1 đến G8 trong `planupp.md` vẫn là điều kiện phát hành bản đám mây và không bị thay thế bởi file này. Mọi nội dung mới trong file này (văn bản, mã, chú thích) viết tiếng Việt, dấu câu ASCII, chạy slop-guard trước khi nhập vào kho.

## 12. Tiến độ thực thi (cập nhật 19/12/2026)

Đã chạy sau các thay đổi này và đều qua: `npm run typecheck`, unit 624 test, integration 259 test, contract 17 test, golden 80 test, `vite build`, và nguyên chuỗi `npm run ci` (exit 0, khoảng 2 phút khi chạy từ PowerShell). Trên bản local, lần chạy cuối: `local-smoke.mjs`, `gateway-smoke.ts`, `navigation-routes-smoke.mjs`, `allowed-actions-smoke.mjs`, `search-url-smoke.mjs`, `user-menu-smoke.mjs`, `draft-sync-smoke.mjs`, `toast-undo-smoke.mjs`, `authenticator-qr-smoke.mjs`, `status-chips-smoke.mjs`, `list-shortcuts-smoke.mjs`. Chưa chạy: `ci.yml` trên GitHub cho các lát tách `app.ts`, test trên PostgreSQL thật. `tests/e2e/local-smoke.mjs` từng hỏng từ trước các thay đổi này, nay đã sửa và chạy qua trọn bài. Nguyên nhân: bài mở danh sách ngay sau đăng nhập trong khi danh sách chỉ hiện sau khi bấm Tìm kiếm, và phần Báo cáo viết cho giao diện cũ. Đã sửa danh sách, phạm vi chi nhánh, trang khách hàng, người xem PDF, màn Báo cáo (chọn mẫu, tab Tự thiết kế, menu Xuất báo cáo, nút Chạy báo cáo), danh sách người dùng và nhật ký. Các con số cứng phụ thuộc dữ liệu local đã bỏ, nhật ký kiểm bằng dòng đăng nhập của chính bài. Lỗi 503 của tệp minh chứng khi kho Google Drive chưa kết nối không làm hỏng bài, vì khung xem tệp đã báo đúng nguyên nhân.

| Mục | Trạng thái | Ghi chú |
|---|---|---|
| Pha 0.1 CI | Đã chạy trên GitHub, lần đầu đỏ vì múi giờ | `.github/workflows/ci.yml`: job `verify` và job `dependency-audit` (không chặn). Lần chạy đầu (commit `3dd0c1d`) hỏng ở `tests/unit/sla.test.ts` vì máy GitHub chạy giờ UTC còn mã SLA tính "hôm nay" theo múi giờ của máy; đã ghim `TZ: Asia/Ho_Chi_Minh` cho job `verify`. Máy chủ Vercel cũng chạy UTC nên SLA ngoài thực tế lệch tối đa 7 giờ; đã ghim giờ Việt Nam trong mã (`server/src/business-timezone.ts`, nạp đầu tiên ở `app.ts` và `sla-worker.ts`), test bằng tiến trình con vì vitest chạy luồng phụ. Chờ deploy để có hiệu lực ở production. |
| Pha 0.2 Biome hoặc ESLint | Chưa làm | Cần cài gói; hook install-guard chặn cài thẳng từ registry |
| Pha 0.3 nâng gói có lỗ hổng | Làm một phần | Đã nâng zod 3.25 lên 4.6.7 (quét install-guard, cài từ tệp đã quét, chữ ký trùng registry). Đổi trong mã: `z.record` cần kiểu khóa (`z.string()`), `metrics` của báo cáo dùng `z.partialRecord`, mã lỗi nhập `invalid_string` thành `invalid_format` (golden I02 cập nhật). fastify 5.12.10 (vá 5 lỗ hổng high) bị install-guard chặn vì ký tự U+FE0F quanh dấu tích trong một tệp tài liệu, nhiều khả năng báo nhầm; cần người dùng duyệt trong terminal. Sau fastify còn fast-uri 4.2.4 hoặc 3.1.9 và semver 7.8.6 (đã quét, có biên nhận) |
| Pha 0.4 baseline hiệu năng | Xong ở chế độ bộ nhớ, còn PostgreSQL thật | `npm run perf:workflow` đo bảy bước ở 0, 5.000, 20.000 hồ sơ, kết quả ở `docs/PERF_BASELINE_WORKFLOW.md`. Mọi lệnh ghi tốn bằng nhau và tăng tuyến tính: khoảng 5 ms, 410 ms, 1.720 ms. Đây là bằng chứng đo được cho N01 (ghi cả bản lưu mỗi lệnh). Chưa có số trên PostgreSQL thật |
| Pha 0.5 Playwright cộng axe | Xong bằng bộ kiểm tự viết, chưa có axe-core | `npm run test:e2e:a11y` (`tests/e2e/a11y-smoke.mjs`, luật ở `a11y-checks.mjs`): 23 luật đặt tên theo axe (nhãn, tên nút, tên liên kết, tiêu đề, ARIA, danh sách, hộp thoại, vùng cuộn, tương phản chữ), quét 25 trạng thái của 4 vai trò, kể cả menu tài khoản, bộ lọc nâng cao, các hộp thoại (quên mật khẩu, thêm người dùng, gửi duyệt), thanh quyết định của người kiểm soát và kiểm toán nội bộ, kết quả báo cáo và khung hồ sơ chi tiết. Trước khi quét có bước tự thử: trang cố tình sai phải bị báo đủ 23 luật, nếu không smoke dừng (bước này đã bắt được lỗi của chính bộ kiểm). Lần quét đầu ra 68 lỗi tương phản thật: chữ `slate-400` trên nền sáng đạt 2,56:1, `slate-500` trên nền canvas và brand-50 đạt 4,2 đến 4,3, chip SLA bị hai lớp `bg-white/10` chồng nhau, nút tài khoản đổi nền sáng khi rê chuột, và bảng trong khung "Hồ sơ chi tiết" của báo cáo cuộn được nhưng không focus được bằng bàn phím. Đã sửa (đổi 66 chỗ `text-slate-400`, `slate-500` đậm lên `#5a6980`, chip và nút tài khoản), còn 0 lỗi ở cả bốn mức. axe-core 4.14.1 bị install-guard xếp `REVIEW` (hai cảnh báo là báo nhầm: devDependencies dạng URL và `.unref()`), chưa cài; bộ kiểm không đọc tên truy cập theo đủ thuật toán W3C và không xét ảnh nền, nên nên chạy thêm axe khi duyệt được gói |
| U10 ngân sách kích thước gói | Xong | `scripts/check-bundle-size.mjs` đọc `dist/` sau `vite build`, đo gzip và so với `scripts/bundle-budget.json` ở ba mức: phần nạp ngay khi mở trang (script và modulepreload trong `dist/index.html`), từng tệp, và tổng. Hiện nạp ngay 350 KB gzip (ngân sách 386 KB), tổng 645 KB (ngân sách 710 KB), 13 tệp; tệp lớn nhất là bộ xem PDF 139 KB, kế đó `vendor` 113 KB và `react-vendor` 99 KB. Mỗi mức đặt bằng số hiện tại cộng 10%; tệp không được kê tên bị giới hạn 40 KB để bắt một phụ thuộc nặng mới. Nằm trong `npm run ci` (`npm run bundle:check`) nên chạy trên GitHub. Đã thử bằng ngân sách cố ý quá chặt: cả ba loại vượt đều bị bắt và script thoát mã 1. Giới hạn: số gzip phụ thuộc phiên bản zlib nên đã chừa 10%; chưa chạy thử trên máy Linux của GitHub |
| Pha 1.1 `allowedActions` từ máy chủ (N03) | Xong | `WorkflowCommandService.allowedCommands` dùng chung luật với `validateTransition` (đã tách thành hàm không ném lỗi). Có trong danh sách, hồ sơ theo mã, hồ sơ khách hàng, việc chờ xử lý và phản hồi của 7 lệnh. Trang hồ sơ và bảng nhập liệu chỉ đọc danh sách này. Hệ quả: "Chờ bạn xử lý" không còn liệt kê hồ sơ mà người đó bấm vào cũng bị từ chối (cán bộ kiểm tra, hồ sơ đã giao người duyệt khác, lần giao tạm hết hạn) |
| Pha 1.2 "Chờ bạn xử lý" (U01, U02) | Xong | `MyWorkList.tsx`, mở thẳng vào danh sách việc, mở hồ sơ bằng một lần bấm |
| Pha 1.3 URL cho từng màn (U03) | Xong | `/ho-so/<mã>`, `/nhap-du-lieu`, `/bao-cao`, `/cau-hinh/<tab>`; F5, Quay lại và liên kết hỏng đã kiểm. Điều kiện tìm kiếm nằm trên địa chỉ danh sách, ví dụ `/?search=...&slaStatus=OVERDUE`. Tải lại giữ kết quả. Mở hồ sơ rồi Quay lại thì về đúng kết quả. Gửi liên kết cho đồng nghiệp là mở ra đúng danh sách. Chỉ các khóa đã biết được đọc từ địa chỉ, tham số lạ bị bỏ. Kiểm bằng `tests/e2e/search-url-smoke.mjs` |
| Pha 1.4 xác nhận và thông báo (U04, U06) | Một phần | `ConfirmDialog` thay mọi `window.confirm`; mọi `alert` thành banner trong màn nhập dữ liệu. Toast có hoàn tác: `toast-store.ts` và `Toaster.tsx` (live region, 6 giây, 10 giây khi có nút Hoàn tác, dừng khi rê chuột hoặc đưa tiêu điểm vào, tối đa 3 cái). Đã nối vào trang hồ sơ cho "Theo dõi" (cụm, chi nhánh, khách hàng, giữ cả cờ ưu tiên khi hoàn tác) và "Tiếp nhận công việc", hai chiều. Chưa nối vào các thao tác khác. Lệnh đổi trạng thái hồ sơ cố ý không có Hoàn tác vì không đảo lại được. Kiểm bằng `toast-undo-smoke.mjs`. Còn bảy chỗ `window.prompt` hỏi mật khẩu quản trị bằng ô chữ thường, không cho nhập lại khi sai; nay thay bằng `StepUpDialog.tsx` (ô mật khẩu ẩn, sai thì báo ngay trong hộp và cho nhập lại, hỏi thêm mã 6 số khi tài khoản có xác thực hai bước). `native-dialogs.test.ts` quét `src/` và báo nếu ai thêm lại `window.confirm`, `alert` hoặc `prompt` |
| Pha 1.5 menu người dùng (U08) | Một phần | `UserMenu.tsx`: một nút tên người dùng, trong menu có Đổi mật khẩu và Đăng xuất bằng chữ. Có phím mũi tên, Esc, bấm ra ngoài; `user-menu-smoke.mjs` kiểm cả khung điện thoại. Chưa có chuông thông báo (chờ outbox, N06) và danh sách thiết bị đăng nhập |
| Pha 1.6 tab theo vai trò (U05) | Một phần | Đã có tab "Chờ bạn xử lý" và "Kết quả tìm kiếm". Dải chip tình trạng nay chỉ hiện tình trạng đang có hồ sơ, cộng "Tất cả" và "Quá hạn" luôn hiện và chip đang chọn (`lib/status-filter.ts`, 4 test, `status-chips-smoke.mjs`). Với dữ liệu mẫu của admin, tám chip còn bảy. Tab "Tôi đã gửi" chưa làm vì máy chủ chưa có truy vấn "hồ sơ tôi đã chuyển đi"; chip chi tiết chưa chuyển vào menu lọc |
| Pha 1.7 phím tắt bảng (U07) | Một phần | J và K đổi dòng, Enter mở hồ sơ, dấu / về ô tìm kiếm, bỏ qua khi đang gõ chữ hoặc có hộp thoại mở (`lib/list-shortcuts.ts`, `hooks/useListShortcuts.ts`, 5 test, `list-shortcuts-smoke.mjs`). Chưa làm ảo hóa dòng và chọn nhiều dòng: máy chủ trả 100 hồ sơ mỗi trang nên bảng chỉ dài khi người dùng bấm Tải thêm nhiều lần, và ảo hóa dòng cao thay đổi cần thư viện đã được quét |
| Ngày DD/MM/YYYY toàn hệ thống | Xong | `shared/date-format.ts` (định dạng, đọc ngày gõ tay, giờ Việt Nam cố định), ô `DateInput` thay mọi ô `type="date"` (bộ lọc, chuyên đề, biểu mẫu động, điều kiện báo cáo, ngày nghỉ SLA), báo cáo CSV/HTML/Excel, nhật ký xuất, nhãn nhóm theo ngày, tên tệp DD-MM-YYYY. Địa chỉ trang và API vẫn dùng YYYY-MM-DD. Test giữ: `date-format.test.ts`, `date-format-smoke.mjs`, một bài trong `report-excel-standard.test.ts` |
| Pha 1.8 tách `App.tsx` | Xong phần chính | `App.tsx` từ 877 xuống 285 dòng, `useState` từ 39 xuống 13, không còn `useEffect` trực tiếp. Logic thuần ở `src/lib/case-queue.ts` (12 test). Component: `CasesWorkspace` (khung màn hồ sơ), `CustomerCaseList`, `AppHeader`, `ChangePasswordDialog`. Hook: `useSession` (kiểm tra phiên, đăng nhập, đăng xuất, tải khởi động), `useCatalog` (kênh, chuyên đề, đơn vị, người dùng, 18 callback quản trị), `useFindingQueue` (điều kiện tìm, trang đã tải, đánh số lần tìm để bỏ kết quả đến muộn), `useAppRoute` (đồng bộ địa chỉ hai chiều), `useCaseListView`. Hai thay đổi hành vi có chủ ý, đều có smoke riêng: đăng xuất xoá kho giá trị lọc (`facet-signout-smoke.mjs`; trước đây người đăng nhập sau thấy tên phòng của người trước) và hộp đổi mật khẩu mất chữ đã gõ khi đóng (`change-password-dialog-smoke.mjs`). Hai bài đọc mã nguồn (`ui-architecture.test.ts`, `auth-ui.test.ts`) được trỏ sang tệp mới, khẳng định giữ nguyên. Gói `index` tăng 4 kB (258,2 lên 262,2 kB, đo bằng hai bản build sạch cùng điều kiện; số đo ngay trong thư mục làm việc trên Windows khác vì quy tắc chia gói `manualChunks` so đường dẫn có dấu `/`). Còn lại của U09: TanStack Query cho dữ liệu từng trang quản trị, cần cài gói |
| Mã QR cho Authenticator | Xong | `lib/qr-code.ts` tự mã hóa QR (chế độ byte UTF-8, mức sửa lỗi M, phiên bản 1 đến 10, tối đa 213 byte), `QrCode.tsx` vẽ SVG, nối vào màn cấp mã của Cấu hình bảo mật và màn Authenticator trong quản lý người dùng. Đã giải mã 14 chuỗi (phiên bản 1 đến 10, nhiều khối) bằng OpenCV, đều khớp; test khóa vectơ Reed-Solomon, mã định dạng và mã phiên bản. `authenticator-qr-smoke.mjs` cấp mã trong trình duyệt, chụp màn hình, giải mã ảnh và so với đường dẫn hiển thị. Chưa thử quét bằng điện thoại thật |
| Viết lại chữ giao diện nghe như AI | Xong cho các màn đang dùng | Đăng nhập, đổi mật khẩu, quản trị người dùng, chuyên đề, nhập dữ liệu, lỗi mạng. Test `ui-copy` khóa các cụm đã bỏ |
| Xóa mã chết | Xong | Hai dashboard cũ, viewer Drive giả, `SlaEscalationConfig`, `KpiCard` |
| Pha 2.1 kịch bản vàng | Xong chín mảng | `tests/golden/`, chạy bằng `npm run test:golden` (nằm trong `npm test` và `npm run ci`), 80 test, chín tệp vàng bằng văn bản thuần để review diff. Workflow: 20 vòng đời, 504 ô ma trận (12 tác nhân x 7 lệnh x 6 trạng thái), 72 ô `allowedActions`. Phạm vi dữ liệu: 4 kịch bản, ai thấy hồ sơ nào qua danh sách, mở theo mã, "Chờ bạn xử lý" và hồ sơ theo khách hàng. Bàn giao: 10 kịch bản, người nhận không đủ điều kiện, lô lẫn hồ sơ đã đổi, chạy lại, yêu cầu sai. Mở bằng chứng: 3 kịch bản, 12 tác nhân mở cùng một tệp (chi nhánh khác nhận 404), PDF và ảnh mở thẳng còn XLSX và DOCX chỉ tải về, tệp đã thu hồi hoặc mã không có thật cùng trả 404. Đã thử đổi một luật ở từng mảng thì test báo đúng chỗ. SLA (`sla.golden`, 9 kịch bản): cộng ngày theo lịch thường và ngày làm việc, ngày nghỉ, ngày còn lại, ngưỡng sắp đến hạn, ngày không hợp lệ; chạy lại ở bốn múi giờ cho cùng kết quả. Xác thực (`auth.golden`, 5 kịch bản): đăng nhập, cờ cookie, CSRF, đổi mật khẩu thu hồi mọi phiên, khóa tạm sau 8 lần sai kể cả tên không tồn tại. Báo cáo (`reports.golden`, 6 kịch bản): phạm vi báo cáo của 12 tác nhân, gộp nhóm, lọc HOẶC và VÀ, bảng chéo, chín kiểu yêu cầu sai, tên tệp và nội dung CSV, HTML, XLSX theo phạm vi, dòng nhật ký mỗi lần xuất (12 dòng cho 12 lần xuất). Tải minh chứng (`upload.golden`, 5 kịch bản): 12 tác nhân x 6 trạng thái, 19 loại tệp và nội dung, làm sạch tên tệp, phiên tải trực tiếp, thu hồi. Nhập hàng loạt (`import.golden`, 6 kịch bản): ai được nhập, 12 kiểu dòng sai và trường nào báo lỗi, nhập từng đợt với khóa chống lặp, trùng lặp, ai thấy hồ sơ vừa nhập. Đã thử đổi ngưỡng sắp đến hạn, ngưỡng khóa, giới hạn kích thước tệp, kiểm chữ ký PDF và số dòng ghi trong nhật ký xuất thì test báo đúng chỗ. Ghi nhận khi viết: ô tìm của danh sách đổi từ khóa sang chữ thường nhưng so với CIF phân biệt hoa thường, nên CIF có chữ cái không tìm ra; CIF thật toàn chữ số nên chưa ảnh hưởng |
| Lỗi xem bằng chứng nói đúng nguyên nhân | Xong | Trước đây mọi lỗi tải tệp đều ra câu "kiểm tra quyền truy cập". Nay `describeEvidenceFailure` đọc mã trạng thái và mã lỗi máy chủ: kho tệp chưa kết nối, không có quyền, tệp đã thu hồi, kho thiếu nội dung, sai checksum, mất mạng. Test khóa cả các mã bên máy chủ |
| R5 S1 cổng nội bộ nối bản web | Xong | `server/src/gateway/`, chạy bằng `npm run local:online` (cần `REMOTE_URL`). Proxy đủ như Firefox (HTTP, HTTPS, SOCKS4/4a/5, PAC, WPAD, hệ thống). 35 test cấu hình proxy, 19 test PAC, 13 test SOCKS, 26 test cổng với bản web giả, `gateway-smoke.ts` đăng nhập thật qua cổng. Đã thử tay với TLS thật qua proxy HTTP, proxy HTTPS, SOCKS5 và SOCKS4a, kể cả chiều từ chối khi thiếu chứng chỉ. Chưa chạy với bản Vercel thật vì cần tài khoản thật |
| R5 S2 bộ nhớ đệm đọc ngoại tuyến | Xong | `server/src/gateway/read-cache.ts`. Chỉ đệm các lần đọc dữ liệu màn hình (danh sách cần xử lý, hồ sơ, hồ sơ khách hàng, báo cáo tóm tắt, thông tin tài khoản); không đệm bằng chứng, quản trị, lỗi nghiệp vụ hay lệnh ghi. Mã hóa AES-256-GCM, khóa suy ra từ mã phiên nên đăng xuất hay đăng nhập lại là mất khả năng đọc, kèm xóa tệp. Mất mạng hoặc 502, 503, 504 thì trả bản đã lưu kèm `X-Gateway-Cached-At`, giao diện hiện dòng vàng nêu giờ lưu. 12 test bộ đệm, 12 test cổng, 4 test trạng thái kết nối; `gateway-smoke.ts` ngắt đường nối tới API rồi tải lại trang, thấy dòng vàng, nối lại thì dòng vàng mất, đăng xuất thì tệp bị xóa |
| R5 S3 nháp giải trình theo người dùng | Xong, chưa chạy migration thật | Bảng `user_drafts` (migration `0133_user_drafts.sql`), `GET/PUT /api/v1/me/drafts/:scope`, bản mới nhất thắng, giữ 90 ngày, tối đa 200 mục. Phía giao diện: `DraftSyncEngine` đẩy sau 1,5 giây ngưng gõ và khi đóng thẻ (`fetch` keepalive), thử lại mỗi 30 giây, báo "đã lưu trên máy chủ" hay "chưa lưu được". 16 test máy chủ, 13 test engine, `draft-sync-smoke.mjs`. Migration 0133 chưa chạy trên cơ sở dữ liệu nào; bản Vercel cần chạy trước, nếu không máy chủ trả 503 `DRAFT_STORE_UNAVAILABLE`. Bảng nhập dữ liệu của bộ dữ liệu mẫu không có dòng nào sửa được nên chưa thử gõ thật trong trình duyệt |
| Pha 2.3 lỗi có cấu trúc (N04), phần workflow | Xong | `WorkflowError` mang mã, trạng thái HTTP và câu giải thích thành trường riêng; `workflowErrorToProblem` không còn tách chuỗi bằng regex. Mã lỗi bên ngoài giữ nguyên (bộ vàng kiểm 32 mã). Câu báo xung đột phiên bản đổi từ tiếng Anh sang tiếng Việt. Các lỗi còn lại của `app.ts` đã dùng `HttpProblem` |
| Pha 2.5 xuất OpenAPI 3.1 | Xong, có cả yêu cầu và phản hồi | `npm run openapi` ghi `docs/openapi.json` (116 thao tác, 98 đường dẫn, 151 schema). Không cài gói: danh sách route lấy bằng cách đọc cú pháp `server/src/app.ts` cùng mọi tệp trong `server/src/routes/` qua TypeScript compiler API, schema lấy từ `shared/contracts` bằng `z.toJSONSchema` của zod 4. Có đủ: đường dẫn và phương thức, tham số đường dẫn, điều kiện truy vấn, thân yêu cầu (kể cả thân được điền mặc định trước khi kiểm, ghi chú trong mô tả), tệp tải lên, mã thành công, lỗi `problem+json`, xác thực (phiên, khóa cron, mã callback bộ quét; kiểu xác thực lấy từ lời gọi `requireCronAuthorization` và `requireEvidenceScannerCallback` trong hàm xử lý), mã CSRF cho route ghi. `tests/contract/openapi.test.ts` giữ tệp khớp mã nguồn, số thao tác bằng số route Fastify đăng ký thật, mọi `$ref` có đích, và không còn route nào có thân yêu cầu mà bộ sinh chưa đọc được (schema nháp đã chuyển từ `app.ts` sang `server/src/repositories/user-drafts.ts` cho việc này). Thân phản hồi không có schema khai báo trong mã nên lấy từ kiểu TypeScript: `server/src/openapi/responses.ts` đọc các câu `return` của hàm xử lý và chuỗi `reply.code(..).type(..).send(..)` (nhận ra bằng kiểu `FastifyReply` của checker, mở cả hàm cục bộ như `sendFile`), `type-schema.ts` đổi kiểu sang JSON Schema (interface và type có tên thành `$ref`, Date thành chuỗi, thuộc tính tùy chọn không vào `required`). Cả 116 route đều có thân phản hồi, 204 hoặc chuyển hướng; `responseGaps` rỗng và có test giữ điều đó. Kiểu chỉ là lời hứa lúc biên dịch nên `tests/contract/openapi-responses.test.ts` gọi thật các route bằng tài khoản admin và kiểm phản hồi với schema: 26 route đọc (23 GET không tham số, 3 GET có tham số) và 12 lời gọi ghi (tạo và sửa chuyên đề, đơn vị, người dùng, báo cáo đã lưu, chạy báo cáo, lưu nháp, trả về và nộp lại một hồ sơ). Đã kiểm bằng cách cố ý làm sai bộ chuyển kiểu (`number` thành `string`, `string` thành `number`) thì mọi bài đỏ. `tests/contract/openapi-finding-responses.test.ts` bổ sung 13 lời gọi ghi trên hồ sơ (tạo hồ sơ, dấu sao, thêm và duyệt mục con, theo dõi và bỏ theo dõi, tải minh chứng, giao lại bước duyệt, và cả năm lệnh duyệt còn lại: kiểm soát đồng ý, lãnh đạo đồng ý và chuyển trả, Hội sở bỏ lỗi và chuyển trả) dựng bằng khung kịch bản vàng; bộ kiểm dùng chung nằm ở `tests/contract/schema-violations.ts`. Cả hai nhánh `anyOf` (phản hồi mới và phản hồi phát lại) của năm lệnh duyệt đều có 64 thuộc tính, không phải schema rỗng nên bài không qua một cách trống rỗng. Bốn tệp nữa (`openapi-workspace-import-responses.test.ts`, `openapi-admin-responses.test.ts`, `openapi-auth-responses.test.ts`, `openapi-import-evidence-responses.test.ts`) thêm 24 lời gọi. Hai tệp đầu có 13: nhận việc, theo dõi và đánh dấu ưu tiên ở vùng làm việc, bàn giao bước duyệt (kiểm `moved` bằng 1 để không chỉ kiểm phản hồi rỗng), lập lô, nhập từng đợt và nhập thẳng, bảng điều khiển báo cáo, khoan xuống nhóm, tạo và sửa loại báo cáo, sửa tài khoản, đặt lại mật khẩu, nhập lô tài khoản và lượt bảo trì SLA theo lịch. Hai tệp sau có 11: đăng nhập, đổi mật khẩu bằng phiên cookie, cấp và xác nhận Authenticator, cấp mã khôi phục, đổi chính sách MFA, bóc tách DOCX ở hai route xem trước, bản nháp chuyên đề từ DOCX, phiên tải minh chứng và callback của bộ quét (mật khẩu hiện tại lấy từ tài khoản mẫu của bộ e2e, mật khẩu mới và mã xác thực của bộ quét sinh ngẫu nhiên lúc chạy, thông báo lỗi không kèm thân phản hồi). Tính chung đã đối chiếu 60 trong 60 route ghi có thân JSON, không phát hiện chỗ nào lệch. 53 route đầu chạy thật qua `app.inject`. 7 route còn lại không trả 200 được khi chạy cục bộ nên đối chiếu theo hai cách khác, và hai cách này yếu hơn: ba route cần Google Drive (`evidence/complete`, `provision-drive`, `report-spreadsheets`) và `auth/refresh` (cần Supabase) chạy với đối tượng giả có đúng hình dạng mà bộ chuyển đổi trả về, nên chứng minh thân phản hồi của route khớp schema chứ không chứng minh Drive hay Supabase thật trả đúng; ba route cần outbox bền vững (nhập nền, `outbox/{id}/retry`, `internal/outbox/run`) chạy trên PostgreSQL thật trong `tests/postgres/openapi-durable-responses.test.ts`, bài này nằm ngoài `npm test` vì CI chưa có PostgreSQL. Đường đi tới Drive và Supabase thật vẫn phải thử ở staging. Ngoài ra, thân dạng `{ ...hồ_sơ, thêm }` bị TypeScript trải phẳng nên in đầy đủ từng trường thay vì `$ref` tới `Finding` (tệp lớn hơn, không sai). 22 chỗ `{}` còn lại đều là trường khai báo `Record<string, unknown>`. Bước kế tiếp của mục 5: sinh client TS từ tài liệu này và đối chiếu với bản Rust |
| Pha 2.2 tách `app.ts` | Làm một phần: `app.ts` chỉ còn phần ghép nối (120 dòng), trạng thái vẫn là đối tượng dùng chung chưa qua kho | Lát 1: 36 biến `let` cấp module (hơn 500 chỗ dùng) chuyển vào một đối tượng `appState` ở `server/src/runtime/state.ts`, cùng dữ liệu mẫu và các hàm tạo mặc định; 13 kiểu khai báo ngay trong `app.ts` sang `runtime/types.ts` (bốn kiểu nữa đến ở các lát sau: `PersistLocalStateOptions`, `IdempotencyContext`, `StagedFindingImportCheckpointResponse`, `CookieReply`). Lát 2 đến 5: 111 route của 28 nhóm sang 21 tệp `server/src/routes/*.ts`, mỗi tệp xuất một hàm `registerXRoutes(app, services?)` và `app.ts` gọi nó đúng chỗ route cũ nằm; hàm tiện ích mà route cần sang 24 tệp `runtime/` theo chủ đề. Ở các lát này, phần gắn với thứ tự khởi động không bị dời: `app.ts` dựng 24 dịch vụ rồi đưa vào route qua tham số có kiểu `services: Pick<RouteServices, ...>` (`runtime/services.ts`), nên không có import vòng và thứ tự thực thi giữ nguyên. Lát 6 dời bao đóng của `persistLocalState` ra năm tệp một chiều, không vòng: `app-instance.ts` (thể hiện Fastify, để mô-đun runtime ghi nhật ký qua `app.log` mà không nhập ngược `app.ts`), `ledgers.ts` (10 sổ và kho Postgres, chỉ là hàm dựng nên tính ngay lúc import là an toàn), `persistence.ts` (19 khai báo: chụp snapshot, ghi bền có gộp ba chiều, dấu vết an ninh đang chờ, sự kiện quy trình), `idempotency.ts` và `login-security.ts` (khoá tạm thời, giới hạn lần thử, chống phát lại TOTP), tổng 42 khai báo. `durableState` chụp trạng thái làm mốc gộp ba chiều nên không được dựng lúc import: nó thành biến gán muộn, `app.ts` gọi `initializeDurableState()` đúng chỗ cũ, sau khi nạp và vá trạng thái. Nhờ vậy 16 trong 24 dịch vụ bỏ đi và `RouteServices` còn 8 thành viên. Lát 7 dời nốt 8 hàm đó và những hàm đi kèm ra bảy tệp: `session-lifecycle.ts` (mở phiên, đặt cookie), `unknown-user.ts` (băm giả cho tên không tồn tại, tính một lần lúc nạp mô-đun, thuần tuý nên chuyển được), `dashboard-summary.ts`, `workspace-targets.ts`, `user-accounts.ts`, `staged-import-commit.ts`, `evidence-cleanup.ts` (13 khai báo và 1 kiểu); khi đó không route nào còn cần `services`, `runtime/services.ts` và kiểu `RouteServices` bị xoá, và mọi hàm `registerXRoutes` chỉ còn tham số `app`. Lát 8 dời 34 khai báo còn lại ra năm tệp: `request-security.ts` (nguồn gốc được phép, chặn ghi bằng cookie từ nguồn lạ, CSP của API, đo thời gian yêu cầu, xác thực cron), `sla.ts`, `startup-backfill.ts` (vá dữ liệu cũ, đồng bộ danh bạ người dùng, tạo quản trị viên đầu tiên), `startup-state.ts` (phục hồi khi xung đột gộp lúc khởi động), `runtime-checks.ts` (báo cáo sẵn sàng đã che thông tin nhạy cảm, nhận diện bộ quét chứng cứ, từ chối khởi động khi cấu hình production không an toàn). `publicPaths` và hai đường dẫn cron ở lại `app.ts` vì bộ sinh OpenAPI đọc `publicPaths` từ tệp chính. Lần này công cụ dời không báo phụ thuộc ngược nào và typecheck sạch ngay lượt đầu; `buildReadinessPayload`, `DEMO_SEED_IDS`, `ensureHeadOfficeOrgUnit`, `assertSafeRuntimeConfiguration` được `app.ts` xuất lại nên test nhập từ đó vẫn chạy. Lát 9 đưa nốt route `ready` vào `routes/system.ts` và hai route cron vào `routes/internal.ts`, nên `app.ts` không còn route nào (116 thao tác đều nằm trong `routes/`). Hai đường dẫn cron chuyển sang `request-security.ts` để `publicPaths` và route dùng chung; bộ sinh OpenAPI được dạy đi theo import bằng TypeChecker để đọc hằng chuỗi khai báo ở tệp khác, nên tài liệu vẫn 650.861 byte và hai route cron vẫn mang `cronBearer`. Lát này làm lộ một lỗi có sẵn: `adapters/postgres.ts` luôn nạp `.env` kể cả khi test, còn `adapters/google-drive.ts` đã chặn việc đó bằng chú thích ghi rõ ý định. Trước đây test chỉ đúng vì `google-drive` tình cờ nạp trước; khi thứ tự nạp đổi, 58 test đỏ (contract 1, golden 48, integration 9) vì chế độ lưu chứng cứ bị lấy từ `.env` cục bộ. Đã chặn nạp `.env` khi `NODE_ENV=test` trong `postgres.ts`, giống `google-drive.ts`; CI không có `.env` nên không bị ảnh hưởng, còn chạy test cục bộ nay khớp với CI. Lát 10 tách nốt khối cấp tệp của `app.ts`: `runtime/hooks.ts` (ba hàm `registerRequestPipeline`, `registerIdempotencyReleaseHook`, `registerRuntimeStateHooks`, gồm cả `RuntimeStateGate`) và `runtime/bootstrap.ts` (ba hàm `prepareRuntimeState`, `hydrateRuntimeState`, `runStartupBackfills`). Fastify chạy các móc cùng loại theo thứ tự đăng ký, và móc của plugin CORS chèn vào lúc plugin nạp nên phụ thuộc vào chỗ `await`; vì vậy ba hàm hook được gọi đúng tại ba chỗ cũ, xen giữa với `await` nạp kho, thay vì gom vào một hàm. Cách kiểm chứng: dựng cả bản trước và bản sau trong chế độ test, dò danh sách móc thực tế trên đối tượng Fastify (mỗi loại móc, theo thứ tự, kèm đầu mã nguồn của hàm) và so từng byte, kết quả giống hệt. `evidenceScanCallbackPrefix` là hằng không ai dùng nên bỏ. `publicPaths` vẫn nằm ở `app.ts` cho bộ sinh OpenAPI và được truyền vào hai hàm hook. Công cụ dời khai báo ở lát 6 (TypeChecker, có chạy thử trước khi ghi) báo cả phụ thuộc ngược và chu trình giữa các tệp nhà, và dò được thuộc tính viết tắt `{ name }` như tham chiếu thật; một lượt đầu thiếu việc này đã để lại 15 lỗi biên dịch nên bị hoàn lại từ bản sao lưu rồi chạy lại. Sau lát 6 `app.ts` bỏ 244 tên import không còn dùng (dò bằng TypeChecker, không dò chuỗi). Công cụ biến đổi mã dựa trên TypeChecker của TypeScript tự phân loại hàm tiện ích: hàm chỉ một nhóm route dùng và `app.ts` không còn gọi thì nằm riêng trong tệp route đó, hàm dùng chung mới cần một tệp `runtime/` có tên theo chủ đề; công cụ dừng nếu hàm tiện ích phụ thuộc dịch vụ khởi động hoặc nếu tệp nhà chung cần một hàm riêng. Bộ sinh OpenAPI đọc `app.ts` cùng mọi tệp trong `routes/`, tài liệu sinh ra không đổi một byte (116 thao tác, 650.861 byte) qua cả mười lát. Test đọc nguồn máy chủ dùng `readServerSource()` (`tests/unit/server-source.ts`, đọc `app.ts` cùng `routes/` và `runtime/`) nên tách thêm không làm chúng vỡ. `app.ts` từ 7.982 xuống 120 dòng (42 tệp trong `runtime/`); bộ test (unit 624, integration 259, contract 17, golden 80) và 19 smoke e2e qua cùng smoke `reports-role-standard` (cần API chạy `NODE_ENV=test` như tệp ghi ở đầu), gói Vercel nạp được và dựng lại giống hệt. Chưa xong: phần việc khó của Pha 2.2 nằm ở trạng thái chứ không ở bố cục tệp. Còn 119 chỗ gán lại các trường của `appState` (45 trong `bootstrap.ts` lúc nạp, phần còn lại rải ở các hàm ghi trong `runtime/`), mọi route vẫn đọc và sửa thẳng đối tượng dùng chung rồi gọi `persistLocalState()` ghi cả trạng thái, và chưa có lớp kho (repository) nào che đối tượng đó. Bước kế tiếp là đưa vào một lớp kho cho từng nhóm dữ liệu (bắt đầu từ hồ sơ và minh chứng) để Pha 2.4 ghi từng bản ghi thay vì cả snapshot; việc này đổi hành vi nên cần kế hoạch và test riêng chứ không phải thao tác dời tệp. Đã đo trên PostgreSQL 16 thật (cục bộ, ngày 20/12/2026): một bước ghi tốn 15 ms, 950 ms và 4.000 đến 4.700 ms ở 0, 5.000 và 20.000 hồ sơ, gấp 2,4 lần chế độ bộ nhớ; cơ sở dữ liệu chỉ chiếm vài chục ms, còn lại là `structuredClone` (31,7%), `jsonSnapshot` (14,2%) và GC (12,1%) trên cả state, nên B5 phải bỏ hồ sơ khỏi sao chép sâu và gộp ba chiều chứ không chỉ ghi từng dòng. Bỏ các lần sao chép sâu thừa ở đường ghi (bốn chỗ, không đổi hành vi, bảy smoke e2e và bốn nhóm test qua) đã hạ một bước ở 20.000 hồ sơ từ 4,4 giây xuống 3,2 giây. Cột `version` của `finding_records` đã có từ migration 0121, nên B3 viết lại thành việc ghi bản chiếu cùng giao dịch và so phiên bản sau một cờ. Bước B2 đã làm: `runtime/finding-commit.ts` (`commitFindings`) gom ghi sự kiện, khóa chống lặp, gán duyệt và outbox vào một cửa ghi, 16 chỗ ở 5 tệp, trong đó cả bảy route `/actions/` không còn tự gọi `persistLocalState`; hành vi không đổi (OpenAPI vẫn 650.861 byte, bốn nhóm test qua, bảy smoke e2e qua); chỉ theo dõi và minh chứng còn ghi trực tiếp vì thuộc kho riêng. Đọc lại lệnh nộp trong lúc làm B2 lộ ra một lỗi có từ trước và đã sửa: lệnh bị từ chối (409 hay 403) vẫn để lại tuyến duyệt mới trên hồ sơ, test hồi quy ở `tests/integration/submit-branch-failed-command.test.ts`. Bước B1 đã làm: `runtime/finding-store.ts` gom 24 chỗ đọc và thêm `appState.findings` ở 15 tệp về chín hàm có tên (`get`, `inScope`, `anyForCampaign`, `anyForChannel`, `anyForBranch`, `byImportBatch`, `byCustomer`, `scanAll`, `addNewest`), hành vi không đổi (OpenAPI vẫn 650.861 byte, bốn nhóm test qua, sáu smoke e2e qua); `finding-store-boundary.test.ts` khóa việc chỉ kho và ba tệp vòng đời được chạm thẳng vào mảng. Bảy chỗ `scanAll()` là phần việc thật còn lại cho B5. Thiết kế đã viết ở `docs/repository-layer-design.md` (đường ghi hiện tại và chi phí, 36 trường chia theo nơi lưu, giao diện `FindingStore`, ranh giới giao dịch, năm bước B1 đến B5 trong đó B1 và B2 không cần PostgreSQL và không đổi hành vi, ba điều cần chủ hệ thống quyết). Đo lại `perf:workflow` sau mười lát để xem việc tách tệp có làm chậm đường ghi không: lần chạy lúc máy đang bận cho trung bình bảy bước 9,0 ms, 462 ms và 1.809 ms ở 0, 5.000 và 20.000 hồ sơ; lần chạy lại lúc máy rảnh cho 5,6 ms, 436 ms và 1.797 ms, so với mốc 19/12 là 5,3, 411 và 1.724 ms (cao hơn 5%, 6%, 4%). Mỗi mốc chỉ một lần chạy 8 mẫu nên chưa phân biệt được chênh lệch nhỏ đó với nhiễu của máy; không thấy dấu hiệu chậm đi đáng kể, và mốc trong `docs/PERF_BASELINE_WORKFLOW.md` được giữ nguyên Bước B3 và B4 đã làm: cờ `FINDINGS_WRITE_PATH=dual` ghi bản chiếu cùng giao dịch với snapshot (kiểm trên PostgreSQL thật, ca nguyên tử đỏ ở `async` và xanh ở `dual`), và `npm run db:verify:finding-records` đối chiếu bản chiếu với snapshot. Lệnh đối chiếu tìm ra lỗi có từ trước: vân tay hồ sơ phụ thuộc thứ tự khóa JSON nên hồ sơ vừa ghi bị báo lệch khi đọc lại từ database; đã sửa bằng băm JSON chuẩn tắc, sau triển khai phải chạy lại backfill (runbook có mục riêng). B5 vẫn chờ quyết định xung đột. Thử hai instance ghi đồng thời trên PostgreSQL thật tìm ra xung đột giả ở `reportCatalogConfiguration.updatedAt` (một lệnh luôn 409, cả `async` lẫn `dual`); đã sửa, có test đỏ trước khi sửa. Đo hành vi xung đột hôm nay trên PostgreSQL thật (một loại lệnh): hai hồ sơ khác nhau từ hai instance đều qua, cùng một hồ sơ từ bản đã cũ bị 409; bảng số liệu cho quyết định B5 nằm trong `docs/repository-layer-design.md`. |
| Pha 2.4 ghi theo từng hồ sơ | Làm sau cờ `FINDINGS_STORAGE=records` (mặc định tắt), mục tiêu p95 100 ms đạt 4/7 bước | Hồ sơ nằm ở `finding_records`, giữ gộp theo trường (chốt 22/12/2026). Ở 20.000 hồ sơ trên PostgreSQL cục bộ, trung vị một bước từ 3.290 ms xuống 59 đến 79 ms, p95 79 đến 141 ms. Chưa đo ở staging. Số đo ở `docs/PERF_BASELINE_WORKFLOW.md`, cách bật ở `docs/SCALE_ROLLOUT_RUNBOOK.md` |
| Sửa lỗi đăng nhập trên PostgreSQL mới | Xong trong mã, cần `npm run db:migrate` | 0070 và 0132 cùng tạo bảng `auth_sessions` khác cấu trúc, đăng nhập bằng mật khẩu trả 500. Migration 0135 sửa; test `tests/postgres/auth-sessions.test.ts` giữ |
| Pha 2.6, Pha 3, R0 đến R5 | Chưa bắt đầu | Rust cần Pha 2 xong; D1 và D3 còn mở, D2 khớp mặc định (nhiều tài khoản cục bộ trên một máy) |

Thứ tự kiểm lỗi là một phần của hợp đồng và đã nằm trong bộ vàng. Ví dụ: lệnh nộp kiểm lựa chọn người duyệt trước khi kiểm trạng thái, nên người được chọn làm người duyệt mà bấm nộp ở trạng thái sai nhận 422 thay vì 409. Bản Rust phải giữ đúng thứ tự này, hoặc đổi có chủ ý và cập nhật bộ vàng.
