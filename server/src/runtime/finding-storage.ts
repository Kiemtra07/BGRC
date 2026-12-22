/**
 * Hồ sơ nằm ở bảng `finding_records` thay vì snapshot (`FINDINGS_STORAGE=records`, bước B5 của
 * `docs/repository-layer-design.md`).
 *
 * Bộ nhớ vẫn giữ cả mảng `appState.findings` làm bản làm việc; điều đổi là nơi lưu bền. Snapshot thôi mang
 * `findings`, nên mỗi lượt ghi không còn sao chép, tuần tự hóa, gộp và ghi lại 20.000 hồ sơ. Thay vào đó:
 *
 *  1. so bộ nhớ với `baseline` (bản của từng hồ sơ ở lần đọc hoặc ghi gần nhất) để biết hồ sơ nào đổi;
 *  2. trong giao dịch giữ khóa ghi của snapshot, đọc những dòng nơi khác ghi sau `revision`, gộp ba chiều
 *     từng hồ sơ có đổi (cùng quy tắc xung đột như trước), rồi ghi đúng các dòng đó;
 *  3. sau COMMIT, nhận bản đã gộp vào bộ nhớ và cập nhật `baseline`, `revision`.
 *
 * Mọi hàm ở đây chỉ chạy khi `findingsStorage === 'records'`; nơi gọi tự kiểm.
 */
import type { Finding } from '../../../shared/contracts';
import type { FindingRecordRow } from '../repositories/finding-records';
import type { PostgresClientLike } from '../repositories/postgres-state';
import {
  diffAgainstBaseline,
  mergeFindingChanges,
  type FindingBaselineEntry,
  type FindingDiff,
  type FindingMergeOutcome,
} from '../state/finding-record-merge';
import { findingRecords } from './ledgers';
import { ensureFindingSubItems, normalizeFindingSpecialCase } from './finding-support';
import { appState } from './state';

let baseline = new Map<string, FindingBaselineEntry>();
/** Mọi dòng có `source_revision` không lớn hơn số này đã nằm trong bộ nhớ. */
let revision = '0';

function requireRecords() {
  if (!findingRecords) throw new Error('FINDINGS_STORAGE_REQUIRES_POSTGRES');
  return findingRecords;
}

const maxRevision = (...values: Array<string | undefined>): string => values
  .filter((value): value is string => value !== undefined)
  .reduce((best, value) => (BigInt(value) > BigInt(best) ? value : best), '0');

export function availableEvidenceCounts(evidences: readonly { findingId: string; status: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const evidence of evidences) {
    if (evidence.status !== 'AVAILABLE') continue;
    counts.set(evidence.findingId, (counts.get(evidence.findingId) ?? 0) + 1);
  }
  return counts;
}

function toWorkingCopy(finding: Finding): Finding {
  return ensureFindingSubItems(normalizeFindingSpecialCase(finding));
}

/** Mới nhất trước, cùng thứ tự `ORDER BY created_at DESC, finding_id DESC` của đường đọc SQL. */
function newestFirst(left: Finding, right: Finding): number {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

/**
 * Thay các hồ sơ có mặt trong `replacements`, gỡ `droppedIds`, và đặt hồ sơ chưa có trong bộ nhớ lên đầu
 * danh sách. Trả về một mảng mới: nơi khác có thể đang giữ mảng cũ qua `findingStore.scanAll()`.
 */
function applyToMemory(replacements: readonly Finding[], droppedIds: readonly string[]): void {
  const byId = new Map(replacements.map(finding => [finding.id, toWorkingCopy(finding)]));
  const dropped = new Set(droppedIds);
  const placed = new Set<string>();
  const next: Finding[] = [];
  for (const existing of appState.findings) {
    if (dropped.has(existing.id)) continue;
    const replacement = byId.get(existing.id);
    if (replacement) placed.add(existing.id);
    next.push(replacement ?? existing);
  }
  const fresh = [...byId.values()].filter(finding => !placed.has(finding.id) && !dropped.has(finding.id)).sort(newestFirst);
  appState.findings = [...fresh, ...next];
}

function setBaseline(entries: readonly { finding: Finding; evidenceCount: number }[]): void {
  for (const entry of entries) baseline.set(entry.finding.id, { finding: structuredClone(entry.finding), evidenceCount: entry.evidenceCount });
}

/** Đặt lại toàn bộ từ các dòng vừa đọc. `floor` là phiên bản snapshot đã đọc cùng lúc. */
function resetFrom(rows: readonly FindingRecordRow[], floor?: string): void {
  baseline = new Map(rows.map(row => [row.finding.id, { finding: structuredClone(row.finding), evidenceCount: row.evidenceCount }]));
  revision = maxRevision(floor, ...rows.map(row => row.sourceRevision));
  appState.findings = rows.map(row => toWorkingCopy(row.finding));
}

/** Nạp cả bảng vào bộ nhớ, dùng lúc khởi động và khi số dòng lệch bộ nhớ. */
export async function loadFindingsFromRecords(snapshotVersion?: string): Promise<void> {
  resetFrom(await requireRecords().loadAll(), snapshotVersion);
}

/**
 * Hồ sơ lúc khởi động ở chế độ `records`. Bảng là nguồn; snapshot cũ có thể còn mang `findings` ở lần chạy đầu tiên
 * sau khi bật cờ, và khi đó nó phải khớp bảng (đã backfill), nếu không thì từ chối khởi động thay vì phục vụ một
 * bảng thiếu. Database mới tinh (chưa có snapshot, bảng trống) thì giữ hồ sơ dựng sẵn trong mã để lượt ghi đầu ghi chúng.
 */
export async function bootstrapFindingsFromRecords(
  state: { findings?: Finding[]; evidences: readonly { findingId: string; status: string }[] },
  snapshotExists: boolean,
  snapshotVersion?: string,
): Promise<Finding[]> {
  const records = requireRecords();
  const rows = await records.loadAll();
  if (!snapshotExists && rows.length === 0) {
    resetFindingBaselineFrom([], new Map(), snapshotVersion);
    return state.findings ?? [];
  }
  if (snapshotExists && Array.isArray(state.findings) && state.findings.length > 0) {
    await records.assertCoverage(state.findings, availableEvidenceCounts(state.evidences));
  }
  // Trả bản đúng như dưới database: bootstrap chuẩn hóa và backfill như ở chế độ `snapshot`, nên dòng cũ thiếu
  // trường được ghi lại một lần lúc khởi động thay vì thành "sửa cục bộ" ở lượt ghi nghiệp vụ đầu tiên.
  resetFrom(rows, snapshotVersion);
  return rows.map(row => row.finding);
}

/** Đặt mốc từ danh sách hồ sơ đã có trong bộ nhớ, như lúc DB chưa có dòng nào và hồ sơ đến từ bản dựng sẵn. */
export function resetFindingBaselineFrom(findings: readonly Finding[], evidenceCounts: ReadonlyMap<string, number>, snapshotVersion?: string): void {
  baseline = new Map();
  revision = maxRevision(snapshotVersion);
  setBaseline(findings.map(finding => ({ finding, evidenceCount: evidenceCounts.get(finding.id) ?? 0 })));
}

/** Làm tươi từ bảng: chỉ lấy dòng đổi sau `revision`; nếu tổng số dòng vẫn lệch thì nạp lại cả bảng. */
export async function refreshFindingsFromRecords(snapshotVersion?: string): Promise<void> {
  const { rows, total } = await requireRecords().pullChangesSince(revision);
  if (rows.length > 0) {
    applyToMemory(rows.map(row => row.finding), []);
    setBaseline(rows);
  }
  revision = maxRevision(revision, snapshotVersion, ...rows.map(row => row.sourceRevision));
  if (total !== appState.findings.length) await loadFindingsFromRecords(snapshotVersion);
}

export function localFindingDiff(): FindingDiff {
  return diffAgainstBaseline(appState.findings, baseline);
}

/**
 * Bước gộp, chạy trong giao dịch giữ khóa ghi (trước khi snapshot được ghi). Không ghi gì xuống database:
 * xung đột ném lỗi ở đây thì cả giao dịch bị hủy mà bảng chưa bị đụng tới.
 */
export async function mergeFindingsWithin(
  client: PostgresClientLike,
  diff: FindingDiff,
  mergedEvidences: readonly { findingId: string; status: string }[],
): Promise<FindingMergeOutcome> {
  const remoteRows = await requireRecords().loadChangedSinceWithin(client, revision);
  return mergeFindingChanges({
    baseline,
    diff,
    remote: new Map(remoteRows.map(row => [row.finding.id, { finding: row.finding, evidenceCount: row.evidenceCount }])),
    evidenceCounts: availableEvidenceCounts(mergedEvidences),
    normalize: toWorkingCopy,
  });
}

/** Bước ghi, chạy sau khi snapshot đã ghi nên `version` là revision mới. */
export async function writeFindingsWithin(client: PostgresClientLike, outcome: FindingMergeOutcome, version: string): Promise<void> {
  await requireRecords().writeWithin(client, outcome.writes, outcome.deletedIds, version);
}

/** Sau COMMIT: bộ nhớ nhận bản đã gộp, mốc và revision theo kịp. */
export function adoptFindingOutcome(outcome: FindingMergeOutcome, version: string): void {
  if (outcome.adopted.length > 0 || outcome.droppedIds.length > 0) {
    applyToMemory(outcome.adopted.map(item => item.finding), outcome.droppedIds);
  }
  for (const id of outcome.droppedIds) baseline.delete(id);
  setBaseline(outcome.adopted);
  // Hồ sơ chỉ đổi số minh chứng cũng đã được ghi lại, nên mốc phải nhớ số mới để lượt sau không ghi lại nữa.
  for (const write of outcome.writes) {
    const entry = baseline.get(write.finding.id);
    if (entry) entry.evidenceCount = write.evidenceCount;
    else baseline.set(write.finding.id, { finding: structuredClone(write.finding), evidenceCount: write.evidenceCount });
  }
  revision = maxRevision(revision, version);
}

/**
 * Lượt ghi hỏng: đưa bộ nhớ về đúng bản đã lưu. Các route sửa hồ sơ tại chỗ trước khi ghi, nên không hoàn
 * lại thì bản sửa chưa được lưu vẫn nằm trong bộ nhớ và bị ghi theo ở lượt sau.
 */
export function revertLocalFindings(diff: FindingDiff): void {
  const restored: Finding[] = [];
  const dropped: string[] = [];
  for (const finding of diff.changed) {
    const base = baseline.get(finding.id);
    if (base) restored.push(structuredClone(base.finding));
    else dropped.push(finding.id);
  }
  for (const id of diff.removedIds) {
    const base = baseline.get(id);
    if (base) restored.push(structuredClone(base.finding));
  }
  applyToMemory(restored, dropped);
}

/** Dùng cho lượt SLA: thay cả bộ nhớ và mốc bằng danh sách vừa đánh giá và ghi. */
export function replaceFindingsAfterWrite(rows: readonly { finding: Finding; evidenceCount: number }[], version: string): void {
  baseline = new Map();
  setBaseline(rows);
  revision = maxRevision(version);
  appState.findings = rows.map(row => toWorkingCopy(structuredClone(row.finding)));
}
