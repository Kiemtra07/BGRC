# Runbook kích hoạt scale AuditBGS

Tài liệu này là đường chạy chuẩn cho hai commit scale `9a4a85c` và `298954a`. Mục tiêu là đưa
`finding_records` từ bảng chiếu tùy chọn thành đường đọc có kiểm soát, không để bảng thiếu dữ liệu
mà API vẫn trả danh sách thành công.

## Trạng thái hiện tại

- Code và test đã nằm trên `main` tại `298954a`.
- `GET /api/v1/findings` có phân trang, lọc theo scope ở SQL và trả `total`/`hasMore`.
- `FINDINGS_READ_PATH=sql` chỉ được bật sau khi startup xác nhận ID và content hash của bảng chiếu
  khớp toàn bộ snapshot.
- Lệnh backfill mới là `db:backfill:finding-records:dry-run` và `db:backfill:finding-records`.
- Database production, backup/restore, RLS theo token thật, Google Drive, MFA và cron vẫn phải có
  bằng chứng vận hành riêng; CI hoặc HTTP 200 không thay thế các bằng chứng đó.

## Trình tự bắt buộc

Chạy từ một checkout đã được review, có backup khôi phục được và không in secret ra log.

```text
npm run ci
npm run db:migrate:dry-run
npm run db:migrate
npm run db:backfill:finding-records:dry-run
npm run db:backfill:finding-records
npm run db:verify:finding-records
```

Lệnh ghi backfill đọc `app_state_snapshots/primary`, chỉ lấy minh chứng có trạng thái `AVAILABLE`,
upsert theo `finding_id` và xóa các dòng không còn trong snapshot. Không chạy lệnh ghi nếu chưa có
snapshot nguồn hoặc chưa hoàn tất backup. Dry-run có đọc database để đếm/đối chiếu nhưng không ghi
dữ liệu.

Sau backfill, đối chiếu tối thiểu:

```sql
SELECT COUNT(*) FROM app_state_snapshots WHERE id = 'primary';
SELECT COUNT(*) FROM finding_records;
SELECT COUNT(*) FROM idempotency_keys;
```

`db:verify:finding-records` chỉ đọc. Nó đọc snapshot và bảng chiếu trong cùng một câu SQL, nên một lần ghi chen giữa không tạo lệch giả. Lệnh thoát với mã 1 và liệt kê hồ sơ thiếu, thừa, lệch nội dung, lệch phiên bản hoặc số minh chứng, và dòng mang phiên bản mới hơn snapshot. Chạy nó sau backfill, trước khi bật `FINDINGS_READ_PATH=sql`, và sau khi bật `FINDINGS_WRITE_PATH=dual`. `STATE_SNAPSHOT_ID` chọn snapshot khác `primary`.

Số lượng snapshot ở câu đầu không phải số hồ sơ; số hồ sơ và content hash được lệnh backfill kiểm
tra trong ứng dụng. Nếu có cảnh báo `FINDING_RECORDS_NOT_BACKFILLED`, giữ cờ đọc ở `memory`, sửa
nguồn/bảng chiếu rồi chạy lại dry-run.

## Nâng cấp cách băm nội dung (một lần)

Content hash trước đây băm `JSON.stringify` thẳng, phụ thuộc thứ tự khóa. JSONB sắp khóa theo độ dài rồi theo chữ cái, còn hồ sơ vừa tạo hoặc vừa sửa trong bộ nhớ giữ thứ tự lúc dựng, nên hồ sơ nào vừa được ghi cũng bị coi là lệch khi đọc lại. Với `FINDINGS_READ_PATH=sql`, `assertCoverage` so cùng loại vân tay nên có thể từ chối khởi động sau lần khởi động lại đầu tiên có hồ sơ mới ghi. Cách băm mới dùng JSON chuẩn tắc (khóa được sắp ở mọi cấp), nên mọi vân tay đã lưu đều khác đi.

Sau khi triển khai bản có cách băm mới:

1. Chạy `npm run db:backfill:finding-records` rồi `npm run db:verify:finding-records` trước khi bật hoặc giữ `FINDINGS_READ_PATH=sql`. Nếu quên, startup dừng với `FINDING_RECORDS_NOT_BACKFILLED` và `changed` bằng gần như toàn bộ số hồ sơ.
2. Nếu `FINDINGS_READ_PATH` đang là `memory` thì không có gì dừng lại. Lần ghi snapshot đầu tiên sau triển khai tự ghi lại toàn bộ bảng chiếu, một lần, nên lệnh đó chậm hơn bình thường (khoảng 7 giây ở 20.000 hồ sơ trên PostgreSQL cục bộ).

## Ghi bản chiếu cùng giao dịch (`FINDINGS_WRITE_PATH`)

Mặc định (`async`) bản chiếu được ghi sau khi snapshot đã COMMIT, lỗi chỉ ghi log. Đặt `FINDINGS_WRITE_PATH=dual` để ghi bản chiếu trong cùng giao dịch với snapshot: hai nơi cùng COMMIT hoặc cùng ROLLBACK. Đổi lại, một lỗi ở bảng chiếu làm hỏng cả lệnh (người dùng thấy lỗi 5xx và lệnh không được ghi), và khóa ghi của snapshot giữ lâu hơn một lượt so vân tay. Cờ chỉ có tác dụng khi dùng PostgreSQL, và không đổi cách gộp khi hai người sửa cùng lúc.

1. Bật ở staging, chạy `npm run db:verify:finding-records` sau một chu kỳ dùng thật.
2. Theo dõi tỷ lệ 5xx của các lệnh ghi. Một hồ sơ đã nằm trong snapshot nhưng chưa bao giờ chiếu được (ở chế độ `async` lỗi đó chỉ ghi log) sẽ làm hỏng mọi lệnh ghi sau khi chuyển sang `dual`, vì lượt nào cũng thử ghi lại nó. `db:verify:finding-records` chạy trước khi bật cờ cho biết hồ sơ nào đang thiếu hoặc lệch.
3. Rollback: bỏ biến hoặc đặt `async`, rồi deploy hoặc restart.

## Lưu hồ sơ ở bảng riêng (`FINDINGS_STORAGE=records`)

Mặc định (`snapshot`) hồ sơ nằm trong `app_state_snapshots`. Với `records`, bảng `finding_records` là nơi lưu hồ sơ và bản lưu thôi mang mảng `findings`. Cờ chỉ dùng được với PostgreSQL. Cách báo xung đột không đổi: hai người sửa hai hồ sơ khác nhau thì cả hai được ghi.

Đây không phải cờ bật tắt tự do. Sau lượt ghi đầu tiên, muốn quay lại phải đưa hồ sơ về bản lưu trước, xem cuối mục.

Trước khi bật:

1. Sao lưu database và thử khôi phục.
2. Chạy `npm run db:migrate` (cần migration 0134).
3. Chạy `npm run db:backfill:finding-records` rồi `npm run db:verify:finding-records`. Lệnh đối chiếu phải thoát mã 0.

Bật ở staging trước: đặt `FINDINGS_STORAGE=records` rồi deploy hoặc restart để mọi instance cùng đổi. Nếu bảng lệch với bản lưu, startup dừng với `FINDING_RECORDS_NOT_BACKFILLED` và chưa ghi gì.

Sau khi bật:

- `db:verify:finding-records` chỉ còn kiểm mỗi dòng khớp với chính nó (vân tay, số minh chứng, phiên bản), vì không còn bản thứ hai để so.
- Không chạy `db:backfill:finding-records`. Lệnh tự từ chối với `FINDING_RECORDS_BACKFILL_RECORDS_MODE`.
- Instance còn ở chế độ `snapshot` mà gặp bản lưu mới sẽ báo `FINDINGS_STORAGE_MISMATCH` và không ghi.

Quay lại chế độ `snapshot`:

1. Tạm dừng ghi (bảo trì), để không instance nào ghi giữa chừng.
2. Đưa hồ sơ về bản lưu, rồi so hai con số ở câu cuối:

```sql
BEGIN;
SELECT set_config('app.runtime_role', 'backend', true);
UPDATE app_state_snapshots
   SET payload = jsonb_set(payload, '{findings}',
         (SELECT jsonb_agg(payload ORDER BY created_at DESC, finding_id DESC) FROM finding_records)),
       version = version + 1
 WHERE id = 'primary' AND EXISTS (SELECT 1 FROM finding_records);
SELECT jsonb_array_length(payload->'findings') AS trong_ban_luu,
       (SELECT count(*) FROM finding_records) AS trong_bang
  FROM app_state_snapshots WHERE id = 'primary';
COMMIT;
```

3. Bỏ biến `FINDINGS_STORAGE` (hoặc đặt `snapshot`) rồi deploy hoặc restart.
4. Chạy `npm run db:verify:finding-records`.

## Phiên đăng nhập trong bảng riêng (migration 0135)

Migration 0070 và 0132 cùng tạo bảng `auth_sessions` với cấu trúc khác nhau, nên 0132 không tạo gì trên database đã chạy 0070. Ở đó đăng nhập bằng mật khẩu trả lỗi 500. Migration 0135 đổi tên bảng cũ thành `auth_sessions_legacy_0070` và tạo bảng đúng. Chạy `npm run db:migrate` là đủ, sau đó đăng nhập thử một tài khoản.

## Bật đường đọc theo từng môi trường

1. Staging: chạy migration, backfill, đặt `FINDINGS_READ_PATH=sql`, restart một revision mới.
2. Smoke bằng tài khoản thật ở từng scope: `ALL`, `CLUSTER`, `BRANCH` và `DEPARTMENT`; kiểm tra
   cùng một bộ lọc ở đường `memory` và `sql`, so `items`, `total` và `hasMore`.
3. Theo dõi p95 danh sách, lỗi 5xx, số dòng trả về và log `FINDING_RECORDS_NOT_BACKFILLED` trong
   ít nhất một chu kỳ SLA.
4. Production: chỉ đặt `FINDINGS_READ_PATH=sql` sau khi staging đạt các cổng trên. Không đặt secret
   trong `VITE_*`, không kéo secret production về máy cá nhân.

Rollback của feature flag là đặt lại `FINDINGS_READ_PATH=memory` và deploy/restart revision mới.
Các migration là additive; không tự ý xóa bảng hoặc chạy migration hoàn tác khi chưa có kế hoạch
phục hồi dữ liệu.

## Cổng nghiệm thu production còn thiếu

- Backup và restore thật trên Supabase, ghi thời gian và số dòng trước/sau.
- Token thật cho từng vai trò: chứng minh không đọc được hồ sơ ngoài scope và không vượt RLS.
- MFA/leaked-password protection và tài khoản admin 2FA theo chính sách đã duyệt.
- Vercel Cron gọi được `/api/v1/internal/sla/run` với secret đúng, có log và cảnh báo lỗi.
- Load test vài chục nghìn hồ sơ, hàng trăm user đồng thời; ghi p50/p95/p99 và tỷ lệ lỗi.
- Google Drive evidence read/upload thật qua backend proxy; `/api/v1/ready` phải phản ánh đúng trạng
  thái thay vì suy ra từ việc deploy thành công.
