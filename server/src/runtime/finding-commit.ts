/**
 * Cửa ghi duy nhất cho thay đổi hồ sơ (bước B2 trong `docs/repository-layer-design.md`).
 *
 * Một bước workflow hôm nay gồm bốn việc rời nhau: sửa hồ sơ tại chỗ, ghi sự kiện vào sổ, hoàn tất
 * khóa chống lặp (cùng danh sách gán duyệt và hàng đợi outbox), rồi `persistLocalState()`. Hàm này
 * gom ba việc sau vào một lời gọi để mỗi route khai báo trọn một lần ghi ở một chỗ, thay vì tự ghép
 * `recordWorkflowEvent` với `persistLocalState`.
 *
 * Thứ tự và hiệu ứng giữ nguyên so với lúc route gọi từng hàm: sự kiện vào sổ theo đúng thứ tự
 * trong mảng, rồi mới ghi. Việc sửa hồ sơ vẫn xảy ra tại chỗ ở route; B3 trở đi mới thêm khai báo
 * hồ sơ nào đã đổi cùng phiên bản đã đọc, khi đã có nơi lưu từng dòng cần chúng.
 *
 * Nằm riêng khỏi `finding-store.ts` vì `persistence.ts` nạp `finding-support.ts`, nơi đọc hồ sơ qua
 * `findingStore`; gộp hai tệp sẽ tạo vòng nhập tệp.
 */
import type { WorkflowEvent } from '../../../shared/contracts';
import { persistLocalState, recordWorkflowEvent } from './persistence';
import type { PersistLocalStateOptions } from './types';

export interface FindingCommit extends PersistLocalStateOptions {
  /** Sự kiện workflow ghi vào sổ ngay trước khi ghi trạng thái, theo thứ tự trong mảng. */
  events?: readonly WorkflowEvent[];
}

export async function commitFindings(change: FindingCommit = {}): Promise<void> {
  const { events, ...options } = change;
  for (const event of events ?? []) recordWorkflowEvent(event);
  await persistLocalState(options);
}
