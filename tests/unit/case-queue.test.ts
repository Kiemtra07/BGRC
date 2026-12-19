import { describe, expect, it } from 'vitest';
import type { Finding } from '../../shared/contracts';
import {
  countByStatus, groupCustomerCases, highestSlaStatus, highestWorkflowStatus, isOverdue, matchesFilter, mergeFacetValues,
} from '../../src/lib/case-queue';

let counter = 0;
const finding = (overrides: Partial<Finding> = {}): Finding => {
  counter += 1;
  return {
    id: `f-${counter}`, branchCode: '001', cif: '1000', customerName: 'Khách A', errorCode: 'TD01',
    workflowStatus: 'PENDING', slaStatus: 'ON_TRACK', isOverdue: false,
    ...overrides,
  } as Finding;
};

describe('hồ sơ trễ và bộ lọc tình trạng', () => {
  it('hồ sơ trễ khi cờ isOverdue bật hoặc slaStatus là OVERDUE', () => {
    expect(isOverdue(finding())).toBe(false);
    expect(isOverdue(finding({ isOverdue: true }))).toBe(true);
    expect(isOverdue(finding({ slaStatus: 'OVERDUE' }))).toBe(true);
  });

  it('OVERDUE cắt ngang trạng thái workflow, còn lại so đúng trạng thái', () => {
    const late = finding({ workflowStatus: 'SUBMITTED_BRANCH', isOverdue: true });
    expect(matchesFilter(late, 'ALL')).toBe(true);
    expect(matchesFilter(late, 'OVERDUE')).toBe(true);
    expect(matchesFilter(late, 'SUBMITTED_BRANCH')).toBe(true);
    expect(matchesFilter(late, 'PENDING')).toBe(false);
  });
});

describe('gom hồ sơ theo khách hàng', () => {
  it('cùng chi nhánh và CIF thì chung một dòng, khác chi nhánh thì tách dù trùng CIF', () => {
    const rows = groupCustomerCases([
      finding({ cif: '1', branchCode: '001' }), finding({ cif: '1', branchCode: '001' }), finding({ cif: '1', branchCode: '002' }),
    ], 'ALL');
    expect(rows.map(group => group.length).sort()).toEqual([1, 2]);
  });

  it('khách có hồ sơ trễ lên đầu, rồi nhiều mã lỗi hơn, rồi theo tên tiếng Việt', () => {
    const rows = groupCustomerCases([
      finding({ cif: '1', customerName: 'Bình' }),
      finding({ cif: '2', customerName: 'An' }), finding({ cif: '2', customerName: 'An' }),
      finding({ cif: '3', customerName: 'Đức', slaStatus: 'OVERDUE' }),
      finding({ cif: '4', customerName: 'Anh' }),
    ], 'ALL');
    expect(rows.map(group => group[0].cif)).toEqual(['3', '2', '4', '1']);
  });

  it('chỉ giữ hồ sơ khớp chip đang chọn, và bỏ hẳn khách không còn hồ sơ nào', () => {
    const rows = groupCustomerCases([
      finding({ cif: '1', workflowStatus: 'PENDING' }), finding({ cif: '2', workflowStatus: 'REJECTED' }),
    ], 'REJECTED');
    expect(rows).toHaveLength(1);
    expect(rows[0][0].cif).toBe('2');
  });
});

describe('đếm theo chip', () => {
  it('mỗi hồ sơ tính vào Tất cả, vào trạng thái của nó, và vào Quá hạn nếu trễ', () => {
    const counts = countByStatus([
      finding({ workflowStatus: 'PENDING' }), finding({ workflowStatus: 'PENDING', slaStatus: 'OVERDUE' }), finding({ workflowStatus: 'REJECTED' }),
    ]);
    expect(counts).toMatchObject({ ALL: 3, PENDING: 2, REJECTED: 1, OVERDUE: 1, SUBMITTED_BRANCH: 0 });
  });

  it('danh sách rỗng cho tám số 0', () => {
    expect(Object.values(countByStatus([])).every(value => value === 0)).toBe(true);
    expect(Object.keys(countByStatus([]))).toHaveLength(8);
  });
});

describe('kho giá trị lọc chỉ nở ra', () => {
  it('giữ giá trị đã thấy khi lô mới hẹp hơn, và sắp theo tiếng Việt', () => {
    const first = mergeFacetValues({}, [finding({ errorCode: 'TD02' }), finding({ errorCode: 'TD01' })]);
    expect(first.errorCode).toEqual(['TD01', 'TD02']);
    const second = mergeFacetValues(first, [finding({ errorCode: 'TD01' })]);
    expect(second.errorCode).toEqual(['TD01', 'TD02']);
  });

  it('không có giá trị mới thì trả lại đúng đối tượng cũ', () => {
    const first = mergeFacetValues({}, [finding({ errorCode: 'TD01', department: 'P1' })]);
    expect(mergeFacetValues(first, [finding({ errorCode: 'TD01', department: 'P1' })])).toBe(first);
  });

  it('bỏ qua giá trị rỗng', () => {
    const merged = mergeFacetValues({}, [finding({ department: '' })]);
    expect(merged.department).toBeUndefined();
  });
});

describe('tình trạng nặng nhất của một khách hàng', () => {
  it('hạn: trễ nặng hơn sắp đến hạn, nặng hơn đúng hạn, nặng hơn đã đóng', () => {
    expect(highestSlaStatus([finding({ slaStatus: 'CLOSED' })])).toBe('CLOSED');
    expect(highestSlaStatus([finding({ slaStatus: 'ON_TRACK' }), finding({ slaStatus: 'DUE_SOON' })])).toBe('DUE_SOON');
    expect(highestSlaStatus([finding({ slaStatus: 'DUE_SOON' }), finding({ isOverdue: true })])).toBe('OVERDUE');
  });

  it('tuyến duyệt: lấy vị trí xa nhất, Cần bổ sung nặng nhất, rỗng thì coi như đã đóng', () => {
    expect(highestWorkflowStatus([])).toBe('WAIVED_RESOLVED');
    expect(highestWorkflowStatus([finding({ workflowStatus: 'PENDING' }), finding({ workflowStatus: 'SUBMITTED_INTERNAL' })])).toBe('SUBMITTED_INTERNAL');
    expect(highestWorkflowStatus([finding({ workflowStatus: 'SUBMITTED_BRANCH_LEADER' }), finding({ workflowStatus: 'REJECTED' })])).toBe('REJECTED');
  });
});
