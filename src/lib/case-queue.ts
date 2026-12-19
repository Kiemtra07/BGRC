import type { Finding } from '../../shared/contracts';
import type { StatusFilter } from './status-filter';

/** Một hồ sơ trễ ở bất kỳ bước nào của luồng, nên `OVERDUE` cắt ngang các trạng thái workflow. */
export const isOverdue = (finding: Finding): boolean => finding.isOverdue || finding.slaStatus === 'OVERDUE';

export const matchesFilter = (finding: Finding, filter: StatusFilter): boolean =>
  filter === 'ALL' ? true : filter === 'OVERDUE' ? isOverdue(finding) : finding.workflowStatus === filter;

/**
 * Gom các mã lỗi cùng một khách hàng (chi nhánh và CIF) thành một dòng. Khách có hồ sơ trễ nổi lên
 * đầu, rồi đến khách nhiều mã lỗi hơn, rồi theo tên: hàng đợi được làm theo hạn chứ không theo
 * bảng chữ cái, nên màn hình đầu tiên là việc thật sự đến hạn.
 */
export function groupCustomerCases(findings: Finding[], filter: StatusFilter): Finding[][] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (!matchesFilter(finding, filter)) continue;
    const key = `${finding.branchCode}:${finding.cif}`;
    const group = groups.get(key);
    if (group) group.push(finding);
    else groups.set(key, [finding]);
  }
  return [...groups.values()].sort((a, b) =>
    Number(b.some(isOverdue)) - Number(a.some(isOverdue))
    || b.length - a.length
    || a[0].customerName.localeCompare(b[0].customerName, 'vi'));
}

/** Số hồ sơ của từng chip, tính trên đúng tập đã tải về. */
export function countByStatus(findings: Finding[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = {
    ALL: 0, OVERDUE: 0, PENDING: 0, SUBMITTED_BRANCH: 0,
    SUBMITTED_BRANCH_LEADER: 0, SUBMITTED_INTERNAL: 0, REJECTED: 0, WAIVED_RESOLVED: 0,
  };
  for (const finding of findings) {
    counts.ALL += 1;
    counts[finding.workflowStatus] += 1;
    if (isOverdue(finding)) counts.OVERDUE += 1;
  }
  return counts;
}

/** Các trường có lựa chọn phụ thuộc dữ liệu: mã lỗi, nhóm lỗi, phòng, cụm, cán bộ. */
export const FACET_FIELDS = ['clusterName', 'department', 'errorCode', 'errorGroup', 'officerName'] as const;

/**
 * Gộp giá trị của lô hồ sơ vừa nhận vào kho lựa chọn đã thấy. Lấy lựa chọn thẳng từ hồ sơ đang tải
 * thì bộ lọc tự bóp nghẹt chính nó: lọc theo mã lỗi TD01.01 xong, dropdown mã lỗi chỉ còn TD01.01 và
 * người dùng không đổi sang mã khác được nếu chưa xoá điều kiện. Gộp dồn thì lựa chọn chỉ nở ra.
 * Không có gì mới thì trả lại đúng đối tượng cũ, để React không vẽ lại vô ích.
 */
export function mergeFacetValues(previous: Record<string, string[]>, items: Finding[]): Record<string, string[]> {
  const merged: Record<string, string[]> = { ...previous };
  let changed = false;
  for (const field of FACET_FIELDS) {
    const seen = new Set(previous[field] ?? []);
    const before = seen.size;
    for (const item of items) {
      const value = item[field];
      if (value) seen.add(value);
    }
    if (seen.size !== before) {
      merged[field] = [...seen].sort((a, b) => a.localeCompare(b, 'vi'));
      changed = true;
    }
  }
  return changed ? merged : previous;
}

const slaPriority: Record<Finding['slaStatus'], number> = { CLOSED: 0, ON_TRACK: 1, DUE_SOON: 2, OVERDUE: 3 };
const workflowPriority: Record<Finding['workflowStatus'], number> = {
  WAIVED_RESOLVED: 0, PENDING: 1, SUBMITTED_BRANCH: 2, SUBMITTED_INTERNAL: 3, SUBMITTED_BRANCH_LEADER: 4, REJECTED: 5,
};

/** Tình trạng hạn nặng nhất trong các mã lỗi của một khách hàng. */
export function highestSlaStatus(findings: Finding[]): Finding['slaStatus'] {
  return findings.reduce<Finding['slaStatus']>((current, finding) => {
    const candidate = finding.isOverdue ? 'OVERDUE' : finding.slaStatus;
    return slaPriority[candidate] > slaPriority[current] ? candidate : current;
  }, 'CLOSED');
}

/** Vị trí xa nhất trên tuyến duyệt trong các mã lỗi của một khách hàng. */
export function highestWorkflowStatus(findings: Finding[]): Finding['workflowStatus'] {
  return findings.reduce<Finding['workflowStatus']>(
    (current, finding) => workflowPriority[finding.workflowStatus] > workflowPriority[current] ? finding.workflowStatus : current,
    'WAIVED_RESOLVED',
  );
}
