import type { Finding } from '../../shared/contracts';

export type StatusFilter = 'ALL' | 'OVERDUE' | Finding['workflowStatus'];

/** Thứ tự chip theo đường đi của hồ sơ: từ chi nhánh lên Hội sở rồi đóng. */
export const STATUS_FILTERS: ReadonlyArray<readonly [StatusFilter, string]> = [
  ['ALL', 'Tất cả'],
  ['OVERDUE', 'Quá hạn'],
  ['PENDING', 'Chờ chi nhánh'],
  ['SUBMITTED_BRANCH', 'Chờ kiểm soát'],
  ['SUBMITTED_BRANCH_LEADER', 'Chờ lãnh đạo CN'],
  ['SUBMITTED_INTERNAL', 'Chờ phê duyệt HT'],
  ['REJECTED', 'Cần bổ sung'],
  ['WAIVED_RESOLVED', 'Đã đóng'],
];

/**
 * Chip nào đáng hiện cho người đang xem. Một cán bộ chi nhánh thường chỉ có hồ sơ ở hai ba trạng thái;
 * tám chip với năm chip đứng ở số 0 chỉ bắt họ đọc thêm. "Tất cả" và "Quá hạn" luôn hiện vì là hai
 * lối tắt người dùng tìm đầu tiên. Chip đang chọn luôn hiện, để bỏ chọn được kể cả khi số đã về 0.
 */
export function visibleStatusFilters(
  counts: Record<StatusFilter, number>,
  active: StatusFilter,
): Array<readonly [StatusFilter, string]> {
  return STATUS_FILTERS.filter(([key]) => key === 'ALL' || key === 'OVERDUE' || key === active || counts[key] > 0);
}
