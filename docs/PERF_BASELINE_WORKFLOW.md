# Mốc thời gian từng bước của luồng hồ sơ

Đo ngày 19/12/2026 bằng `npm run perf:workflow` (`scripts/performance-workflow-steps.ts`).

## Cách đo

- Chế độ bộ nhớ, không PostgreSQL, không mạng. Chỉ đo phần việc của ứng dụng: kiểm quyền, ghép trạng thái, ghi sổ sự kiện và dựng bản lưu.
- Ba mốc kích thước kho: 0, 5.000 và 20.000 hồ sơ nhập thêm (kho còn vài hồ sơ mẫu có sẵn).
- Mỗi mốc cho 8 hồ sơ đi hết đường: tạo, tải minh chứng, nộp, duyệt ý sai sót, kiểm soát chi nhánh duyệt, duyệt ý sai sót ở Hội sở, bỏ lỗi. Bảng dưới là trung vị theo bước, tính bằng mili giây.
- Máy: Windows 11, Node 22.17, một lần chạy duy nhất cho mỗi mốc.

## Kết quả

| Bước | 0 hồ sơ | 5.000 hồ sơ | 20.000 hồ sơ |
|---|---|---|---|
| Tạo hồ sơ | 5,1 | 404 | 1.722 |
| Tải minh chứng | 7,1 | 424 | 1.730 |
| Nộp | 5,3 | 410 | 1.712 |
| Duyệt ý sai sót, chi nhánh | 4,6 | 406 | 1.722 |
| Kiểm soát chi nhánh duyệt | 4,7 | 425 | 1.718 |
| Duyệt ý sai sót, Hội sở | 5,4 | 409 | 1.741 |
| Hội sở bỏ lỗi | 4,9 | 402 | 1.723 |

## Đọc kết quả

- Mọi lệnh ghi tốn gần bằng nhau, bất kể lệnh nhẹ hay nặng. Thời gian tăng đúng tỉ lệ với số hồ sơ trong kho: khoảng 0,085 ms cho mỗi hồ sơ.
- Điều này khớp với nghi ngờ N01: mỗi lệnh dựng và gộp lại cả bản lưu thay vì ghi riêng hồ sơ vừa đổi. Chi phí không nằm ở luật nghiệp vụ.
- Mục tiêu của Pha 2.4 là một bước không quá 100 ms ở 20.000 hồ sơ trên PostgreSQL thật. Từ mốc này, ở chế độ bộ nhớ cần giảm khoảng 17 lần.
- Con số trên một PostgreSQL thật chạy cục bộ nằm ở mục sau. Số ở staging, có mạng và ổ đĩa thật, vẫn phải đo theo `docs/SCALE_ROLLOUT_RUNBOOK.md`.

## Trên PostgreSQL thật

Đo ngày 20/12/2026 trên PostgreSQL 16 trong Docker, cùng máy với ứng dụng, sau khi chạy `npm run db:migrate` lên database trống. Dữ liệu nằm trên bộ nhớ tạm và kết nối đi qua cổng loopback, nên đây là cận dưới của chi phí cơ sở dữ liệu: ổ đĩa và mạng thật chỉ làm chậm thêm.

| Bước | 0 hồ sơ | 5.000 hồ sơ | 20.000 hồ sơ |
|---|---|---|---|
| Tạo hồ sơ | 15,3 | 934 | 4.677 |
| Tải minh chứng | 18,7 | 951 | 4.268 |
| Nộp | 20,6 | 952 | 3.924 |
| Duyệt ý sai sót, chi nhánh | 15,0 | 975 | 3.884 |
| Kiểm soát chi nhánh duyệt | 19,4 | 963 | 4.352 |
| Duyệt ý sai sót, Hội sở | 15,3 | 938 | 4.412 |
| Hội sở bỏ lỗi | 19,5 | 959 | 3.865 |

Một lần chạy cho mỗi mốc. Chạy lại ở 20.000 hồ sơ (kèm `--cpu-prof`) cho 4.079 đến 4.448 ms mỗi bước, nên độ lệch giữa hai lần cỡ 10%.

- Trên PostgreSQL mỗi bước tốn khoảng 0,2 ms cho mỗi hồ sơ trong kho, gấp 2,4 lần chế độ bộ nhớ (0,085 ms). Ở 20.000 hồ sơ, một lệnh ghi mất 4 giây, so với mục tiêu 100 ms.
- Thời gian vẫn tăng tuyến tính theo số hồ sơ và mọi lệnh tốn như nhau, nên N01 đúng cả trên PostgreSQL: chi phí tính theo cả kho, không theo hồ sơ vừa đổi.
- Cơ sở dữ liệu không phải chỗ nghẽn. Ghi lại bản lưu 20.028 hồ sơ (1,6 MB sau nén) mất 26 ms, đọc 20.036 vân tay của `finding_records` mất 3 ms.

### Thời gian đi đâu

Hồ sơ CPU của một lượt 20.000 hồ sơ (248 giây, gồm cả các lần đọc xen giữa), tính theo tổng số mẫu:

| Việc | Tỉ lệ |
|---|---|
| `structuredClone` sao chép sâu cả state | 31,7% |
| `jsonSnapshot` trong `threeWayMergeState` | 14,2% |
| Dọn rác (GC) | 12,1% |
| Điều khiển `pg`: dựng tham số, đọc dòng, cắt bộ đệm | khoảng 7% |
| `findingContentHash` và băm | 3,6% |
| Chờ cơ sở dữ liệu hoặc rảnh | 24,4% |

Đọc mã cho thấy một lần ghi thành công sao chép sâu cả state sáu lần. Đó là `DurableStateCoordinator.snapshot`, `persistedLocalState` (qua `withoutLedgerArrays`), `withoutLedgerArrays` trên bản `latest`, bản `latest` đọc từ hàng snapshot, bản `next` trả về, và lần lưu lại `lastDurableState`. Thêm vào đó là ba lần `jsonSnapshot` (nền, bản local, bản remote) trong phép gộp ba chiều. Bản `latest` vừa do `pg` dựng mới nên lần sao chép đọc từ hàng nhiều khả năng thừa, nhưng chưa thử bỏ. Bản chiếu `finding_records` chỉ chiếm vài phần trăm.

Hệ quả cho Pha 2.4: ghi từng dòng `finding_records` thôi chưa đủ. Nếu sao chép sâu, `jsonSnapshot` và việc nạp lại cả state vẫn chạy trên cả kho thì thời gian gần như không đổi. Đường ghi mới phải bỏ cả ba khỏi đường của hồ sơ, không chỉ thêm một câu `UPDATE ... WHERE version = $expected`.

### Sau khi bỏ các lần sao chép thừa

Cùng ngày, cùng container, cùng trạng thái 20.000 hồ sơ (`STATE_SNAPSHOT_ID` cố định), 3 hồ sơ mỗi mốc và bật `--cpu-prof` cho cả hai lần. Trung bình bảy trung vị theo bước:

| | Trước | Sau |
|---|---|---|
| Thời gian một bước ghi | 4.412 ms | 3.223 ms (giảm 27%) |
| CPU bận trong cả lượt (không tính chờ) | 75,6 giây | 47,3 giây (giảm 37%) |
| `structuredClone` | 42,2% CPU bận | 19,4% |
| `jsonSnapshot` | 18,6% | 28,8% |
| Dọn rác | 15,7% | 14,6% |

Các thay đổi không đổi hành vi, mỗi cái dựa vào một điều đã kiểm:

- `postgres-state.ts`: bỏ sao chép bản `latest` đọc từ hàng và bản `next` trả về. `pg` dựng đối tượng mới cho mỗi câu truy vấn và `next` chỉ nằm trong giao dịch. Chỉ `fallback` của người gọi vẫn được sao chép.
- `three-way-state-merge.ts`: bỏ `clone` ở các nhánh được chọn, vì ba đầu vào đã là bản chụp JSON riêng và mỗi nhánh con chỉ xuất hiện một chỗ trong kết quả.
- `persistence.ts`: bản `latest` dùng `omitLedgerArrays` (sao chép nông) thay vì sao chép sâu, và bản nền lấy bằng `DurableStateCoordinator.peek()` thay vì `snapshot()`.

Còn lại hai lần sao chép bắt buộc (bản chụp state sống, vì request khác vẫn sửa nó trong lúc chờ; và điểm kiểm tra mới, vì state sống dùng chung đối tượng với kết quả) và ba lần `jsonSnapshot`. Bỏ chụp JSON cho đầu vào đã là JSON thuần (nền và bản `remote`) nhắm tới khoảng 19% CPU bận nữa, nhưng cần kiểm tra thuần JSON nghiêm ngặt trong phép gộp nên chưa làm. Đây vẫn là chi phí theo cả kho: thời gian một bước ở 20.000 hồ sơ vẫn gấp khoảng 30 lần mục tiêu 100 ms.

### Ghi bản chiếu cùng giao dịch và cách băm chuẩn tắc

Cùng container và trạng thái 20.000 hồ sơ, 3 hồ sơ mỗi lần, trung bình bảy trung vị theo bước:

| Cấu hình | Một bước ghi |
|---|---|
| `FINDINGS_WRITE_PATH=async`, băm cũ | 3.020 ms |
| `dual`, băm cũ | 3.121 ms |
| `dual`, băm chuẩn tắc | 3.388 ms |

Độ lệch giữa các lần chạy cùng cấu hình là 7 đến 10%, nên chênh lệch giữa `async` và `dual` nằm trong sai số. Băm chuẩn tắc chậm hơn băm `JSON.stringify` thẳng khoảng 2,7 lần (95 ms lên 260 ms cho 20.000 hồ sơ, đo riêng trong Node), và đó là phần tăng thật. Lần ghi đầu tiên sau khi đổi cách băm ghi lại toàn bộ bảng chiếu, nên bước đầu chậm khoảng 7 giây, một lần.

### Hồ sơ lưu ở bảng riêng (`FINDINGS_STORAGE=records`)

Đo ngày 22/12/2026 trên PostgreSQL 16 cục bộ (bộ nhớ tạm, qua loopback), mỗi lượt một database mới. Số là trung bình trung vị của bảy bước.

| Số hồ sơ | `snapshot` | `records` |
|---|---|---|
| 0 | 90 ms | 12 đến 16 ms |
| 5.000 | 1.386 ms | 29 đến 38 ms |
| 20.000 | 3.290 ms | 59 đến 79 ms |

Cột `records` gồm bốn lượt, cột `snapshot` một lượt. Ở 20.000 hồ sơ bản lưu nặng 34,4 MB trong chế độ `snapshot` và 0,1 MB trong chế độ `records`.

Một lượt 40 mẫu ở 20.000 hồ sơ, để p95 không chỉ là lần chậm nhất:

| Bước | Trung vị | p95 |
|---|---|---|
| Tạo hồ sơ | 60 ms | 84 ms |
| Tải minh chứng | 72 ms | 141 ms |
| Nộp | 67 ms | 109 ms |
| Duyệt ý sai sót, kiểm soát | 59 ms | 80 ms |
| Kiểm soát chi nhánh duyệt | 66 ms | 93 ms |
| Duyệt ý sai sót, Hội sở | 60 ms | 79 ms |
| Hội sở bỏ lỗi | 66 ms | 102 ms |

Mục tiêu p95 không quá 100 ms đạt ở bốn bước, chưa đạt ở ba bước. Đây là máy phát triển, chưa phải staging.

Phần còn lại vẫn tăng theo số hồ sơ. Hồ sơ CPU cho thấy việc tìm hồ sơ đã đổi (so cả kho với mốc) chiếm khoảng nửa thời gian CPU khi còn dùng `isDeepStrictEqual`. Thay bằng phép so riêng cho dữ liệu JSON (`sameJsonValue`) đưa trung vị ở 20.000 hồ sơ từ 91 đến 104 ms xuống 59 đến 79 ms. Bỏ hẳn việc quét cần cửa ghi khai rõ hồ sơ nào đổi.

Lượt đầu tiên trong ngày cho 295 ms ở 20.000 hồ sơ, chạy ngay sau khi Docker khởi động. Bốn lượt chạy lại cùng mã không lặp lại được con số đó, nên tôi coi là ngoại lệ.

## Chạy lại

```powershell
npm run perf:workflow
```

Đo trên PostgreSQL cần một database dùng một lần đã chạy migration, và chuỗi kết nối đặt trong biến môi trường của chính bạn (không ghi vào tệp trong dự án):

```powershell
$env:PERF_STORE_MODE = 'postgres'; npm run perf:workflow
```

Thêm `$env:FINDINGS_STORAGE = 'records'` để đo chế độ bảng riêng. `PERF_SIZES=0,5000` đổi các mốc kích thước và `PERF_SAMPLES` đổi số mẫu. Ở chế độ test mỗi tiến trình ghi vào một dòng snapshot riêng; đặt `STATE_SNAPSHOT_ID` để chạy tiếp trên dòng cũ.

Chế độ bộ nhớ chạy khoảng 3 phút, PostgreSQL ở ba mốc khoảng 6 phút. Kết quả đổi theo máy, nên so các mốc với nhau trên cùng một máy, không so tuyệt đối giữa hai máy.
