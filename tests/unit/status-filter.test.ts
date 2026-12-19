import { describe, expect, it } from 'vitest';
import { STATUS_FILTERS, visibleStatusFilters, type StatusFilter } from '../../src/lib/status-filter';

const counts = (overrides: Partial<Record<StatusFilter, number>> = {}): Record<StatusFilter, number> => ({
  ALL: 0, OVERDUE: 0, PENDING: 0, SUBMITTED_BRANCH: 0, SUBMITTED_BRANCH_LEADER: 0, SUBMITTED_INTERNAL: 0, REJECTED: 0, WAIVED_RESOLVED: 0,
  ...overrides,
});
const keys = (list: ReadonlyArray<readonly [StatusFilter, string]>) => list.map(([key]) => key);

describe('chip lọc theo tình trạng', () => {
  it('chỉ hiện tình trạng đang có hồ sơ, giữ nguyên thứ tự theo đường đi', () => {
    const shown = visibleStatusFilters(counts({ ALL: 5, PENDING: 3, SUBMITTED_INTERNAL: 2 }), 'ALL');
    expect(keys(shown)).toEqual(['ALL', 'OVERDUE', 'PENDING', 'SUBMITTED_INTERNAL']);
  });

  it('"Tất cả" và "Quá hạn" luôn hiện, kể cả khi danh sách trống', () => {
    expect(keys(visibleStatusFilters(counts(), 'ALL'))).toEqual(['ALL', 'OVERDUE']);
  });

  it('chip đang chọn vẫn hiện khi số của nó về 0, để người dùng bỏ chọn được', () => {
    expect(keys(visibleStatusFilters(counts({ ALL: 4, PENDING: 4 }), 'REJECTED'))).toEqual(['ALL', 'OVERDUE', 'PENDING', 'REJECTED']);
  });

  it('có đủ tám tình trạng khi hồ sơ nằm ở mọi bước', () => {
    const full = counts({ ALL: 8, OVERDUE: 1, PENDING: 1, SUBMITTED_BRANCH: 1, SUBMITTED_BRANCH_LEADER: 1, SUBMITTED_INTERNAL: 1, REJECTED: 1, WAIVED_RESOLVED: 1 });
    expect(keys(visibleStatusFilters(full, 'ALL'))).toEqual(STATUS_FILTERS.map(([key]) => key));
    expect(STATUS_FILTERS).toHaveLength(8);
  });
});
