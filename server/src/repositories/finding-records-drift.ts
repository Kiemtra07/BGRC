import type { Finding } from '../../../shared/contracts';
import { findingContentHash } from './finding-records';

/** Những cột của một dòng `finding_records` đủ để biết nó còn khớp snapshot hay không. */
export interface FindingRecordFingerprint {
  findingId: string;
  contentHash: string;
  version: number;
  evidenceCount: number;
  /** `BIGINT` về dạng chuỗi, vì `pg` không trả số nguyên lớn dưới dạng number. */
  sourceRevision: string;
}

export type FindingRecordDriftReason = 'content_hash' | 'version' | 'evidence_count';

export interface FindingRecordsDriftReport {
  /** Số hồ sơ trong snapshot đã được đối chiếu. */
  checked: number;
  /** Có trong snapshot, bảng chiếu không có dòng nào. */
  missing: string[];
  /** Bảng chiếu có dòng, snapshot không còn hồ sơ đó. */
  unexpected: string[];
  /** Có cả hai nhưng khác nhau; mỗi mục kèm các lý do. */
  changed: Array<{ findingId: string; reasons: FindingRecordDriftReason[] }>;
  /** Dòng mang `source_revision` mới hơn snapshot đang đọc: không thể đến từ snapshot này. */
  ahead: string[];
  /** Mã hồ sơ xuất hiện nhiều lần trong snapshot. */
  duplicates: string[];
  clean: boolean;
}

/** So hai số nguyên dương dạng chuỗi mà không ép sang number, vì BIGINT có thể vượt 2^53. */
function isGreaterRevision(left: string, right: string): boolean {
  if (left.length !== right.length) return left.length > right.length;
  return left > right;
}

/**
 * Đối chiếu bản chiếu với snapshot. Hàm thuần: không đọc database, không sửa đầu vào.
 *
 * Dòng có `source_revision` cũ hơn snapshot là bình thường, vì hồ sơ không đổi không bị ghi lại. Chỉ dòng
 * mới hơn mới là dấu hiệu sai: hoặc snapshot đọc về đã cũ, hoặc dòng đến từ một lần ghi đã bị hủy.
 */
export function compareFindingRecords(
  findings: readonly Finding[],
  evidenceCountById: ReadonlyMap<string, number>,
  rows: readonly FindingRecordFingerprint[],
  snapshotRevision: string,
): FindingRecordsDriftReport {
  const rowById = new Map(rows.map(row => [row.findingId, row]));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const missing: string[] = [];
  const changed: FindingRecordsDriftReport['changed'] = [];
  const ahead: string[] = [];

  for (const finding of findings) {
    if (seen.has(finding.id)) {
      duplicates.add(finding.id);
      continue;
    }
    seen.add(finding.id);
    const row = rowById.get(finding.id);
    if (!row) {
      missing.push(finding.id);
      continue;
    }
    const evidenceCount = evidenceCountById.get(finding.id) ?? 0;
    const reasons: FindingRecordDriftReason[] = [];
    if (row.contentHash !== findingContentHash(finding, evidenceCount)) reasons.push('content_hash');
    if (row.version !== Number(finding.version ?? 1)) reasons.push('version');
    if (row.evidenceCount !== evidenceCount) reasons.push('evidence_count');
    if (reasons.length > 0) changed.push({ findingId: finding.id, reasons });
    if (isGreaterRevision(row.sourceRevision, snapshotRevision)) ahead.push(finding.id);
  }

  const unexpected = rows.filter(row => !seen.has(row.findingId)).map(row => row.findingId);
  const report = { checked: seen.size, missing, unexpected, changed, ahead, duplicates: [...duplicates] };
  return {
    ...report,
    clean: missing.length + unexpected.length + changed.length + ahead.length + report.duplicates.length === 0,
  };
}
