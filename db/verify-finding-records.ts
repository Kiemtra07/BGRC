/**
 * Đối chiếu bảng chiếu `finding_records` với snapshot hồ sơ, chỉ đọc. Thoát với mã 1 nếu có chỗ lệch.
 *
 * Dùng trước khi bật `FINDINGS_READ_PATH=sql`, sau khi bật `FINDINGS_WRITE_PATH=dual`, và sau mỗi lần
 * chạy `npm run db:backfill:finding-records`. Snapshot và bảng chiếu được đọc trong một câu SQL duy nhất
 * nên cùng một ảnh chụp của database; một lần ghi chen giữa không tạo ra lệch giả.
 *
 * `STATE_SNAPSHOT_ID` chọn snapshot cần đối chiếu (mặc định `primary`, giống lệnh backfill).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvidenceObject, Finding } from '../shared/contracts';
import { assertDatabaseConfigured, pool } from '../server/src/adapters/postgres';
import type { PostgresPoolLike } from '../server/src/repositories/postgres-state';
import { withBackendTransaction } from '../server/src/repositories/postgres-transaction';
import {
  compareFindingRecords,
  type FindingRecordFingerprint,
  type FindingRecordsDriftReport,
} from '../server/src/repositories/finding-records-drift';
import { availableEvidenceCounts } from './backfill-finding-records';

export interface FindingRecordsView {
  /**
   * `snapshot`: hồ sơ nằm trong snapshot, bảng là bản chiếu cần khớp nó.
   * `records`: snapshot không mang `findings` (`FINDINGS_STORAGE=records`), bảng là nguồn; `findings` ở đây là
   * payload của chính các dòng, nên phép so kiểm tính nhất quán của dòng (vân tay, phiên bản, số minh chứng).
   */
  source: 'snapshot' | 'records';
  revision: string;
  findings: Finding[];
  evidences: EvidenceObject[];
  rows: FindingRecordFingerprint[];
}

const VIEW_SQL = `
  SELECT s.version::text AS revision,
         (s.payload ? 'findings') AS has_findings,
         COALESCE(s.payload->'findings', '[]'::jsonb) AS findings,
         CASE WHEN s.payload ? 'findings' THEN NULL
              ELSE (SELECT COALESCE(jsonb_agg(payload), '[]'::jsonb) FROM finding_records) END AS record_payloads,
         COALESCE(s.payload->'evidences', '[]'::jsonb) AS evidences,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'findingId', finding_id, 'contentHash', content_hash, 'version', version,
             'evidenceCount', evidence_count, 'sourceRevision', source_revision::text))
           FROM finding_records
         ), '[]'::jsonb) AS records
  FROM app_state_snapshots s
  WHERE s.id = $1`;

/** Đọc snapshot và bảng chiếu bằng một câu SQL. Trả `undefined` khi chưa có snapshot nào. */
export async function loadFindingRecordsView(
  sqlPool: PostgresPoolLike,
  snapshotId: string,
): Promise<FindingRecordsView | undefined> {
  const result = await withBackendTransaction(sqlPool, client => client.query(VIEW_SQL, [snapshotId]));
  const row = result.rows[0];
  if (!row) return undefined;
  const source = row.has_findings ? 'snapshot' : 'records';
  return {
    source,
    revision: String(row.revision),
    findings: (source === 'snapshot' ? row.findings : row.record_payloads) as Finding[],
    evidences: row.evidences as EvidenceObject[],
    rows: row.records as FindingRecordFingerprint[],
  };
}

export function verifyFindingRecords(view: FindingRecordsView): FindingRecordsDriftReport {
  return compareFindingRecords(view.findings, availableEvidenceCounts(view.evidences), view.rows, view.revision);
}

const PREVIEW_LIMIT = 10;
const preview = (ids: readonly string[]): string =>
  ids.length === 0 ? '' : ` (${ids.slice(0, PREVIEW_LIMIT).join(', ')}${ids.length > PREVIEW_LIMIT ? ', ...' : ''})`;

async function runCli(): Promise<void> {
  assertDatabaseConfigured();
  const snapshotId = process.env.STATE_SNAPSHOT_ID || 'primary';
  const view = await loadFindingRecordsView(pool as unknown as PostgresPoolLike, snapshotId);
  if (!view) {
    console.error(`Không có snapshot "${snapshotId}" để đối chiếu.`);
    process.exitCode = 2;
    return;
  }
  const report = verifyFindingRecords(view);
  const records = view.source === 'records';
  console.log(`Snapshot ${snapshotId}, phiên bản ${view.revision}: ${report.checked} hồ sơ, ${view.rows.length} dòng ${records ? '(bảng là nơi lưu hồ sơ)' : 'bản chiếu'}.`);
  if (report.clean) {
    console.log(records ? 'Các dòng nhất quán: vân tay, phiên bản và số minh chứng khớp nội dung.' : 'Bản chiếu khớp snapshot.');
    return;
  }
  console.log(`- thiếu dòng: ${report.missing.length}${preview(report.missing)}`);
  console.log(`- dòng thừa: ${report.unexpected.length}${preview(report.unexpected)}`);
  console.log(`- lệch nội dung, phiên bản hoặc số minh chứng: ${report.changed.length}${preview(report.changed.map(entry => entry.findingId))}`);
  console.log(`- dòng mới hơn snapshot: ${report.ahead.length}${preview(report.ahead)}`);
  console.log(`- mã hồ sơ trùng trong snapshot: ${report.duplicates.length}${preview(report.duplicates)}`);
  console.log(records
    ? 'Hồ sơ nằm ở bảng nên không có snapshot để backfill lại. Xem mục "Lưu hồ sơ ở bảng riêng" trong docs/SCALE_ROLLOUT_RUNBOOK.md.'
    : 'Chạy npm run db:backfill:finding-records để ghi lại bản chiếu từ snapshot, rồi đối chiếu lần nữa.');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli()
    .catch(error => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
