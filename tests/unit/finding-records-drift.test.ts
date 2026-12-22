import { describe, expect, it } from 'vitest';
import type { EvidenceObject, Finding } from '../../shared/contracts';
import { verifyFindingRecords } from '../../db/verify-finding-records';
import { findingContentHash } from '../../server/src/repositories/finding-records';
import { compareFindingRecords, type FindingRecordFingerprint } from '../../server/src/repositories/finding-records-drift';

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'find-1', campaignId: 'camp-1', channelId: 'chan-1', channelCode: 'TD',
  cif: '10482910', customerName: 'Công ty ABC', clusterName: 'Cụm Tây Nguyên',
  branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1',
  officerName: 'Nguyễn Văn A', errorCode: 'TD01.01', errorTitle: 'Lỗi', description: '',
  workflowStatus: 'PENDING', slaStatus: 'ON_TRACK', isOverdue: false,
  deadlineDate: '2026-10-01', auditDate: '2026-09-01',
  exposureAmount: 100, creditBalance: 200, version: 1,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  evidences: [], subItems: [],
  ...over,
} as Finding);

const rowFor = (item: Finding, evidenceCount = 0, over: Partial<FindingRecordFingerprint> = {}): FindingRecordFingerprint => ({
  findingId: item.id, contentHash: findingContentHash(item, evidenceCount),
  version: Number(item.version), evidenceCount, sourceRevision: '5', ...over,
});

const noEvidence = new Map<string, number>();

describe('đối chiếu bản chiếu hồ sơ với snapshot', () => {
  it('sạch khi mọi hồ sơ có đúng một dòng khớp vân tay, phiên bản và số minh chứng', () => {
    const items = [finding({ id: 'a' }), finding({ id: 'b', version: 4 })];
    const report = compareFindingRecords(items, noEvidence, items.map(item => rowFor(item)), '5');

    expect(report.clean).toBe(true);
    expect(report.checked).toBe(2);
    expect(report.missing).toEqual([]);
    expect(report.unexpected).toEqual([]);
    expect(report.changed).toEqual([]);
    expect(report.ahead).toEqual([]);
  });

  it('báo hồ sơ có trong snapshot mà bảng chiếu thiếu, và dòng thừa không còn hồ sơ nào', () => {
    const a = finding({ id: 'a' });
    const report = compareFindingRecords([a, finding({ id: 'b' })], noEvidence, [rowFor(a), rowFor(finding({ id: 'ghost' }))], '5');

    expect(report.clean).toBe(false);
    expect(report.missing).toEqual(['b']);
    expect(report.unexpected).toEqual(['ghost']);
  });

  it('báo từng lý do lệch: nội dung, phiên bản, số minh chứng', () => {
    const edited = finding({ id: 'a', workflowStatus: 'SUBMITTED_BRANCH' });
    const stale = finding({ id: 'a' });
    const byContent = compareFindingRecords([edited], noEvidence, [rowFor(stale)], '5');
    expect(byContent.changed).toEqual([{ findingId: 'a', reasons: ['content_hash'] }]);

    const item = finding({ id: 'b', version: 3 });
    const byVersion = compareFindingRecords([item], noEvidence, [rowFor(item, 0, { version: 2 })], '5');
    expect(byVersion.changed).toEqual([{ findingId: 'b', reasons: ['version'] }]);

    const withEvidence = new Map([['c', 2]]);
    const c = finding({ id: 'c' });
    const byEvidence = compareFindingRecords([c], withEvidence, [rowFor(c, 0)], '5');
    expect(byEvidence.changed.map(entry => entry.findingId)).toEqual(['c']);
    expect(byEvidence.changed[0].reasons).toContain('evidence_count');
  });

  it('báo dòng mang phiên bản mới hơn snapshot đang đọc, vì dòng ấy không thể đến từ snapshot này', () => {
    const a = finding({ id: 'a' });
    const report = compareFindingRecords([a], noEvidence, [rowFor(a, 0, { sourceRevision: '9' })], '5');

    expect(report.clean).toBe(false);
    expect(report.ahead).toEqual(['a']);
  });

  it('dòng cũ hơn snapshot là bình thường: hồ sơ không đổi không bị ghi lại', () => {
    const a = finding({ id: 'a' });
    const report = compareFindingRecords([a], noEvidence, [rowFor(a, 0, { sourceRevision: '2' })], '5');

    expect(report.clean).toBe(true);
  });

  it('so phiên bản dạng chuỗi bigint đúng cả khi vượt 2^53 và khi độ dài chuỗi khác nhau', () => {
    const a = finding({ id: 'a' });
    const huge = compareFindingRecords([a], noEvidence, [rowFor(a, 0, { sourceRevision: '9007199254740993' })], '9007199254740992');
    expect(huge.ahead).toEqual(['a']);

    const shorter = compareFindingRecords([a], noEvidence, [rowFor(a, 0, { sourceRevision: '9' })], '10');
    expect(shorter.ahead).toEqual([]);
  });

  it('báo trùng mã hồ sơ trong snapshot thay vì để một dòng che dòng kia', () => {
    const a = finding({ id: 'a' });
    const report = compareFindingRecords([a, finding({ id: 'a', version: 2 })], noEvidence, [rowFor(a)], '5');

    expect(report.clean).toBe(false);
    expect(report.duplicates).toEqual(['a']);
  });

  it('đếm số minh chứng chỉ khi trạng thái là AVAILABLE, giống cách ghi bản chiếu', () => {
    const a = finding({ id: 'a' });
    const evidences = [
      { findingId: 'a', status: 'AVAILABLE' },
      { findingId: 'a', status: 'AVAILABLE' },
      { findingId: 'a', status: 'REVOKED' },
    ] as EvidenceObject[];

    const clean = verifyFindingRecords({ revision: '5', findings: [a], evidences, rows: [rowFor(a, 2)] });
    expect(clean.clean).toBe(true);

    const countedAll = verifyFindingRecords({ revision: '5', findings: [a], evidences, rows: [rowFor(a, 3)] });
    expect(countedAll.changed[0]?.reasons).toContain('evidence_count');
  });
});
