/**
 * Gộp thay đổi hồ sơ theo từng hàng khi hồ sơ nằm ở bảng `finding_records` (`FINDINGS_STORAGE=records`).
 *
 * Quy tắc xung đột giữ nguyên so với lúc hồ sơ nằm trong snapshot: hai bên sửa hai trường khác nhau của cùng
 * một hồ sơ thì cả hai được giữ, cùng sửa một trường thì ném `STATE_MERGE_CONFLICT` với đường dẫn
 * `findings[<mã>].<trường>`. Điểm khác là phép gộp chỉ chạy trên những hồ sơ có đổi (ở bộ nhớ này hoặc ở nơi
 * khác), không phải trên cả 20.000 hồ sơ mỗi lần ghi.
 *
 * Mốc gộp của từng hồ sơ là bản mà tiến trình này đã đọc hoặc đã ghi lần gần nhất (`FindingBaselineEntry`).
 * Hồ sơ nào không có dòng mới ở bảng kể từ revision đó thì bản dưới database vẫn bằng mốc, nên không cần đọc.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Finding } from '../../../shared/contracts';
import { threeWayMergeState } from './three-way-state-merge';

export interface FindingBaselineEntry {
  finding: Finding;
  /** Số minh chứng khả dụng mà dòng dưới database đang mang (cột `evidence_count`). */
  evidenceCount: number;
}

export interface RemoteFindingRow {
  finding: Finding;
  evidenceCount: number;
}

export interface FindingDiff {
  /** Hồ sơ đã có ở mốc mà nội dung khác, cộng hồ sơ mới chưa có ở mốc. */
  changed: Finding[];
  /** Mã hồ sơ có ở mốc mà không còn trong bộ nhớ. */
  removedIds: string[];
}

export interface FindingMergeOutcome {
  /** Hồ sơ sau gộp cần ghi xuống bảng, kèm số minh chứng sẽ ghi. */
  writes: { finding: Finding; evidenceCount: number }[];
  /** Hồ sơ cần xóa khỏi bảng. */
  deletedIds: string[];
  /** Hồ sơ sau gộp mà bộ nhớ phải nhận, kể cả hồ sơ chỉ đổi ở nơi khác. */
  adopted: { finding: Finding; evidenceCount: number }[];
  /** Hồ sơ phải gỡ khỏi bộ nhớ. */
  droppedIds: string[];
}

/**
 * So hai giá trị dạng JSON. Khóa mang `undefined` coi như không có, đúng như khi lưu vào JSONB. Đối tượng không
 * thuần (`Date`, `Map`...) giao cho `isDeepStrictEqual`, để không coi hai giá trị khác nhau là một.
 *
 * Dùng thay `isDeepStrictEqual` cho hồ sơ vì phép so chạy trên cả kho ở mỗi lượt ghi: đo trên 20.012 hồ sơ
 * không đổi là 35 ms so với 64 ms.
 */
export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (Object.getPrototypeOf(left) !== Object.prototype || Object.getPrototypeOf(right) !== Object.prototype) {
    return isDeepStrictEqual(left, right);
  }
  const first = left as Record<string, unknown>;
  const second = right as Record<string, unknown>;
  let unmatched = 0;
  for (const key in first) {
    if (first[key] === undefined) continue;
    if (!sameJsonValue(first[key], second[key])) return false;
    unmatched += 1;
  }
  // Khóa chỉ có ở bên phải làm số đếm âm.
  for (const key in second) {
    if (second[key] !== undefined) unmatched -= 1;
  }
  return unmatched === 0;
}

/** So bộ nhớ với mốc, một lượt duyệt. So sâu hai đối tượng cùng hình dạng nhanh hơn nhiều so với băm cả hai. */
export function diffAgainstBaseline(
  findings: readonly Finding[],
  baseline: ReadonlyMap<string, FindingBaselineEntry>,
): FindingDiff {
  const changed: Finding[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    seen.add(finding.id);
    const base = baseline.get(finding.id);
    if (!base || !sameJsonValue(finding, base.finding)) changed.push(finding);
  }
  const removedIds: string[] = [];
  for (const id of baseline.keys()) if (!seen.has(id)) removedIds.push(id);
  return { changed, removedIds };
}

export function mergeFindingChanges(input: {
  baseline: ReadonlyMap<string, FindingBaselineEntry>;
  diff: FindingDiff;
  /** Các dòng ghi sau revision mà bộ nhớ này đã thấy, theo mã hồ sơ. */
  remote: ReadonlyMap<string, RemoteFindingRow>;
  /** Số minh chứng khả dụng theo hồ sơ, tính từ minh chứng SAU khi gộp phần còn lại của snapshot. */
  evidenceCounts: ReadonlyMap<string, number>;
  /**
   * Chuẩn hóa hồ sơ trước khi ghi và trước khi đưa vào bộ nhớ, để dòng dưới database, mốc và bộ nhớ là một
   * bản. Thiếu bước này, trường mà bộ nhớ tự thêm (ví dụ `isSpecialCase`) bị coi là sửa cục bộ ở lượt ghi sau,
   * và một instance cũ sửa đúng trường đó sẽ xung đột với một lượt ghi không hề đổi nghiệp vụ.
   */
  normalize?: (finding: Finding) => Finding;
}): FindingMergeOutcome {
  const { baseline, diff, remote, evidenceCounts, normalize = (finding: Finding) => finding } = input;
  const changedById = new Map(diff.changed.map(finding => [finding.id, finding]));
  const removed = new Set(diff.removedIds);

  // Hồ sơ chỉ lệch số minh chứng so với dòng dưới database: nội dung không đổi nhưng cột phẳng phải ghi lại.
  const touched = new Set<string>([...changedById.keys(), ...removed, ...remote.keys()]);
  for (const [id, entry] of baseline) {
    if ((evidenceCounts.get(id) ?? 0) !== entry.evidenceCount) touched.add(id);
  }

  const baseArray: Finding[] = [];
  const localArray: Finding[] = [];
  const remoteArray: Finding[] = [];
  for (const id of touched) {
    const base = baseline.get(id)?.finding;
    const remoteFinding = remote.get(id)?.finding ?? base;
    const local = removed.has(id) ? undefined : (changedById.get(id) ?? base);
    if (base) baseArray.push(base);
    if (local) localArray.push(local);
    if (remoteFinding) remoteArray.push(remoteFinding);
  }

  const merged = threeWayMergeState<{ findings: Finding[] }>(
    { findings: baseArray },
    { findings: localArray },
    { findings: remoteArray },
  ).findings;
  const mergedById = new Map(merged.map(finding => [finding.id, finding]));

  const outcome: FindingMergeOutcome = { writes: [], deletedIds: [], adopted: [], droppedIds: [] };
  for (const id of touched) {
    const mergedFinding = mergedById.get(id);
    const result = mergedFinding && normalize(mergedFinding);
    const remoteRow = remote.get(id);
    const underDatabase = remoteRow?.finding ?? baseline.get(id)?.finding;
    if (!result) {
      outcome.droppedIds.push(id);
      if (underDatabase) outcome.deletedIds.push(id);
      continue;
    }
    const evidenceCount = evidenceCounts.get(id) ?? 0;
    const databaseCount = remoteRow ? remoteRow.evidenceCount : baseline.get(id)?.evidenceCount;
    if (!underDatabase || !sameJsonValue(result, underDatabase) || evidenceCount !== databaseCount) {
      outcome.writes.push({ finding: result, evidenceCount });
    }
    // Bộ nhớ chỉ cần nhận lại hồ sơ có đổi nội dung: ở đây hoặc ở nơi khác. Hồ sơ chỉ lệch số minh chứng
    // thì đối tượng trong bộ nhớ đã đúng.
    if (changedById.has(id) || remoteRow) outcome.adopted.push({ finding: result, evidenceCount });
  }
  return outcome;
}
