import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findingStore } from '../../server/src/runtime/finding-store';
import { appState } from '../../server/src/runtime/state';
import { branchScopeTypeForRole } from '../../server/src/security/access-control';
import type { Finding, UserProfile } from '../../shared/contracts';

/**
 * `findingStore` là đường vào đọc hồ sơ ở bước B1 của lớp kho. Hôm nay nó chỉ duyệt mảng
 * `appState.findings`, nên các test này khóa đúng hành vi cũ: cùng kết quả, cùng thứ tự, và trả
 * về chính đối tượng trong mảng (nhiều route sửa tại chỗ rồi gọi `persistLocalState`).
 */

const make = (over: Partial<Finding>): Finding => ({
  id: 'find-x', cif: '1', customerName: 'KH', clusterName: 'Cụm Tây Nguyên',
  branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1',
  errorCode: 'TD01.01', errorTitle: 'Lỗi', description: '', workflowStatus: 'PENDING',
  slaStatus: 'ON_TRACK', isOverdue: false, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', version: 1, evidences: [], subItems: [],
  ...over,
} as Finding);

const branchController = (branchCode: string): UserProfile => ({
  id: `u-${branchCode}`, username: `u-${branchCode}`, email: `u${branchCode}@example.test`, fullName: 'Kiểm soát',
  portal: 'BRANCH', roles: ['BRANCH_CONTROLLER'], primaryRole: 'BRANCH_CONTROLLER', isActive: true,
  clusterName: 'Cụm Tây Nguyên', branchCode, branchName: `Chi nhánh ${branchCode}`, department: 'Phòng QLKH 1',
  scopes: [{ scopeType: branchScopeTypeForRole('BRANCH_CONTROLLER'), orgUnitCode: branchCode, clusterName: 'Cụm Tây Nguyên', branchName: `Chi nhánh ${branchCode}`, departmentName: 'Phòng QLKH 1' }],
} as UserProfile);

describe('findingStore (B1, đọc qua một đường vào)', () => {
  const saved = appState.findings;
  const a = make({ id: 'a', branchCode: '635', cif: '100', campaignId: 'camp-1', channelId: 'chan-1', importBatchId: 'batch-1' });
  const b = make({ id: 'b', branchCode: '635', cif: '200', importBatchId: 'batch-1' });
  const c = make({ id: 'c', branchCode: '102', cif: '100', campaignId: 'camp-2' });

  beforeEach(() => { appState.findings = [a, b, c]; });
  afterEach(() => { appState.findings = saved; });

  it('get trả về chính đối tượng đang lưu, không phải bản sao', () => {
    expect(findingStore.get('b')).toBe(b);
    expect(findingStore.get('khong-co')).toBeUndefined();
  });

  it('kiểm tra hồ sơ còn tham chiếu tới đợt, kênh, chi nhánh', () => {
    expect(findingStore.anyForCampaign('camp-1')).toBe(true);
    expect(findingStore.anyForCampaign('camp-9')).toBe(false);
    expect(findingStore.anyForChannel('chan-1')).toBe(true);
    expect(findingStore.anyForChannel('chan-2')).toBe(false);
    expect(findingStore.anyForBranch('102')).toBe(true);
    expect(findingStore.anyForBranch('999')).toBe(false);
  });

  it('inScope giữ thứ tự lưu và chỉ trả hồ sơ trong phạm vi người xem', () => {
    expect(findingStore.inScope(branchController('635'))).toEqual([a, b]);
    expect(findingStore.inScope(branchController('102'))).toEqual([c]);
    expect(findingStore.inScope(branchController('999'))).toEqual([]);
  });

  it('byImportBatch và byCustomer lọc đúng, không xét phạm vi người xem', () => {
    expect(findingStore.byImportBatch('batch-1')).toEqual([a, b]);
    expect(findingStore.byImportBatch('batch-9')).toEqual([]);
    expect(findingStore.byCustomer('635', '100')).toEqual([a]);
    expect(findingStore.byCustomer('102', '100')).toEqual([c]);
    expect(findingStore.byCustomer('635', '999')).toEqual([]);
  });

  it('scanAll trả về chính mảng đang lưu để các hàm sửa tại chỗ vẫn thấy thay đổi', () => {
    const all = findingStore.scanAll();
    expect(all).toBe(appState.findings);
    all[0].customerName = 'Đổi tên';
    expect(findingStore.get('a')?.customerName).toBe('Đổi tên');
  });

  it('addNewest đặt hồ sơ mới lên đầu theo đúng thứ tự của unshift', () => {
    const x = make({ id: 'x' });
    const y = make({ id: 'y' });
    findingStore.addNewest(x, y);
    expect(appState.findings.map(item => item.id)).toEqual(['x', 'y', 'a', 'b', 'c']);
  });
});
