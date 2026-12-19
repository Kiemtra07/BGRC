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
- Con số trên PostgreSQL thật chưa có. Phải đo ở staging theo `docs/SCALE_ROLLOUT_RUNBOOK.md`.

## Chạy lại

```powershell
npm run perf:workflow
```

Chạy khoảng 3 phút. Kết quả đổi theo máy, nên so các mốc với nhau trên cùng một máy, không so tuyệt đối giữa hai máy.
