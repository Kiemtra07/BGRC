import { describe, expect, it } from 'vitest';
import type { Finding } from '../../shared/contracts';
import {
  diffAgainstBaseline,
  mergeFindingChanges,
  type FindingBaselineEntry,
  type RemoteFindingRow,
  sameJsonValue,
} from '../../server/src/state/finding-record-merge';
import { StateMergeConflictError } from '../../server/src/state/three-way-state-merge';

/**
 * Phép gộp theo hàng của `FINDINGS_STORAGE=records`. Điều cần giữ: cùng quy tắc xung đột như khi hồ sơ nằm
 * trong snapshot (hai trường khác nhau thì giữ cả hai, cùng một trường thì ném `STATE_MERGE_CONFLICT`), nhưng
 * chỉ tính trên hồ sơ có đổi.
 */

const finding = (id: string, patch: Record<string, unknown> = {}): Finding => ({
  id, cif: `cif-${id}`, customerName: `Khách ${id}`, branchCode: '428', workflowStatus: 'PENDING_BRANCH_INPUT',
  version: 1, exposureAmount: 100, description: 'mô tả', subItems: [{ id: `${id}-1`, content: 'mục 1' }],
  createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z', ...patch,
} as unknown as Finding);

const baselineOf = (...items: Array<[Finding, number?]>): Map<string, FindingBaselineEntry> => new Map(
  items.map(([item, count]) => [item.id, { finding: structuredClone(item), evidenceCount: count ?? 0 }]),
);

const remoteOf = (...items: Array<[Finding, number?]>): Map<string, RemoteFindingRow> => new Map(
  items.map(([item, count]) => [item.id, { finding: item, evidenceCount: count ?? 0 }]),
);

const none = new Map<string, number>();

describe('diffAgainstBaseline', () => {
  it('không báo gì khi bộ nhớ bằng mốc, kể cả khi khóa nằm khác thứ tự', () => {
    const reordered = Object.fromEntries(Object.entries(finding('a')).reverse()) as unknown as Finding;
    const diff = diffAgainstBaseline([reordered, finding('b')], baselineOf([finding('a')], [finding('b')]));
    expect(diff).toEqual({ changed: [], removedIds: [] });
  });

  it('nhận ra hồ sơ sửa, hồ sơ mới và hồ sơ bị gỡ', () => {
    const edited = finding('a', { workflowStatus: 'SUBMITTED' });
    const added = finding('c');
    const diff = diffAgainstBaseline([added, edited], baselineOf([finding('a')], [finding('b')]));
    expect(diff.changed.map(item => item.id)).toEqual(['c', 'a']);
    expect(diff.removedIds).toEqual(['b']);
  });

  it('thấy cả sửa lồng sâu trong mảng con', () => {
    const edited = finding('a');
    (edited as unknown as { subItems: Array<{ content: string }> }).subItems[0].content = 'đã sửa';
    expect(diffAgainstBaseline([edited], baselineOf([finding('a')])).changed).toHaveLength(1);
  });
});

describe('mergeFindingChanges', () => {
  it('chỉ có thay đổi cục bộ: ghi hồ sơ đó và để bộ nhớ nhận lại bản đã gộp', () => {
    const edited = finding('a', { exposureAmount: 999 });
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')], [finding('b')]),
      diff: { changed: [edited], removedIds: [] }, remote: new Map(), evidenceCounts: none,
    });
    expect(out.writes.map(item => item.finding.id)).toEqual(['a']);
    expect(out.writes[0].finding).toMatchObject({ exposureAmount: 999 });
    expect(out.adopted.map(item => item.finding.id)).toEqual(['a']);
    expect(out.deletedIds).toEqual([]);
  });

  it('chỉ đổi ở nơi khác: bộ nhớ nhận bản mới, không ghi lại gì', () => {
    const theirs = finding('a', { exposureAmount: 555 });
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')]), diff: { changed: [], removedIds: [] },
      remote: remoteOf([theirs]), evidenceCounts: none,
    });
    expect(out.writes).toEqual([]);
    expect(out.adopted).toHaveLength(1);
    expect(out.adopted[0].finding).toMatchObject({ exposureAmount: 555 });
  });

  it('hai bên sửa hai trường khác nhau của cùng một hồ sơ: giữ cả hai', () => {
    const mine = finding('a', { exposureAmount: 111 });
    const theirs = finding('a', { description: 'nơi khác sửa' });
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')]), diff: { changed: [mine], removedIds: [] },
      remote: remoteOf([theirs]), evidenceCounts: none,
    });
    expect(out.writes).toHaveLength(1);
    expect(out.writes[0].finding).toMatchObject({ exposureAmount: 111, description: 'nơi khác sửa' });
    expect(out.adopted[0].finding).toMatchObject({ exposureAmount: 111, description: 'nơi khác sửa' });
  });

  it('hai bên cùng sửa một trường với giá trị khác nhau: ném STATE_MERGE_CONFLICT với đường dẫn tới trường', () => {
    const mine = finding('a', { version: 2 });
    const theirs = finding('a', { version: 3 });
    let caught: unknown;
    try {
      mergeFindingChanges({
        baseline: baselineOf([finding('a')]), diff: { changed: [mine], removedIds: [] },
        remote: remoteOf([theirs]), evidenceCounts: none,
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(StateMergeConflictError);
    expect((caught as StateMergeConflictError).conflictPath).toBe('findings[a].version');
  });

  it('hai bên cùng đổi ra đúng một giá trị thì không xung đột và không ghi lại', () => {
    const same = finding('a', { exposureAmount: 777 });
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')]), diff: { changed: [structuredClone(same)], removedIds: [] },
      remote: remoteOf([structuredClone(same)]), evidenceCounts: none,
    });
    expect(out.writes).toEqual([]);
    expect(out.adopted).toHaveLength(1);
  });

  it('hồ sơ mới cục bộ được ghi, hồ sơ mới ở nơi khác được nhận vào bộ nhớ', () => {
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')]), diff: { changed: [finding('mine')], removedIds: [] },
      remote: remoteOf([finding('theirs')]), evidenceCounts: none,
    });
    expect(out.writes.map(item => item.finding.id)).toEqual(['mine']);
    expect(out.adopted.map(item => item.finding.id).sort()).toEqual(['mine', 'theirs']);
  });

  it('cùng một mã được tạo ở hai nơi với nội dung khác nhau là xung đột', () => {
    expect(() => mergeFindingChanges({
      baseline: new Map(), diff: { changed: [finding('x', { customerName: 'A' })], removedIds: [] },
      remote: remoteOf([finding('x', { customerName: 'B' })]), evidenceCounts: none,
    })).toThrow(StateMergeConflictError);
  });

  it('gỡ cục bộ khi nơi khác không đụng tới: xóa dòng và gỡ khỏi bộ nhớ', () => {
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a')], [finding('b')]),
      diff: { changed: [], removedIds: ['b'] }, remote: new Map(), evidenceCounts: none,
    });
    expect(out.deletedIds).toEqual(['b']);
    expect(out.droppedIds).toEqual(['b']);
    expect(out.writes).toEqual([]);
  });

  it('gỡ cục bộ trong khi nơi khác vừa sửa hồ sơ đó là xung đột', () => {
    expect(() => mergeFindingChanges({
      baseline: baselineOf([finding('b')]), diff: { changed: [], removedIds: ['b'] },
      remote: remoteOf([finding('b', { exposureAmount: 5 })]), evidenceCounts: none,
    })).toThrow(StateMergeConflictError);
  });

  it('chỉ lệch số minh chứng: ghi lại dòng nhưng không đổi đối tượng trong bộ nhớ', () => {
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a'), 1]), diff: { changed: [], removedIds: [] },
      remote: new Map(), evidenceCounts: new Map([['a', 2]]),
    });
    expect(out.writes).toEqual([{ finding: finding('a'), evidenceCount: 2 }]);
    expect(out.adopted).toEqual([]);
  });

  it('số minh chứng khớp dòng dưới database thì không ghi gì', () => {
    const out = mergeFindingChanges({
      baseline: baselineOf([finding('a'), 2]), diff: { changed: [], removedIds: [] },
      remote: new Map(), evidenceCounts: new Map([['a', 2]]),
    });
    expect(out).toEqual({ writes: [], deletedIds: [], adopted: [], droppedIds: [] });
  });

  it('ghi và nhận bản đã chuẩn hóa, để trường được tự thêm không thành một lần sửa ở lượt ghi sau', () => {
    const normalize = (item: Finding): Finding => (
      (item as unknown as { isSpecialCase?: boolean }).isSpecialCase === undefined
        ? { ...item, isSpecialCase: false } as Finding
        : item
    );
    const out = mergeFindingChanges({
      baseline: new Map(), diff: { changed: [finding('new')], removedIds: [] }, remote: new Map(), evidenceCounts: none, normalize,
    });
    expect(out.writes[0].finding).toMatchObject({ isSpecialCase: false });
    expect(out.adopted[0].finding).toMatchObject({ isSpecialCase: false });

    // Instance cũ giữ mốc đã chuẩn hóa sửa đúng trường đó: dòng dưới database bằng mốc nên không xung đột.
    const stored = out.writes[0].finding;
    const edited = { ...stored, isSpecialCase: true } as Finding;
    const second = mergeFindingChanges({
      baseline: baselineOf([stored]), diff: { changed: [edited], removedIds: [] }, remote: remoteOf([structuredClone(stored)]),
      evidenceCounts: none, normalize,
    });
    expect(second.writes[0].finding).toMatchObject({ isSpecialCase: true });
  });

  it('kết quả không dùng chung đối tượng với mốc, bản cục bộ hay bản từ nơi khác', () => {
    const baselineEntry = baselineOf([finding('a')]);
    const mine = finding('a', { exposureAmount: 1 });
    const theirs = finding('a', { description: 'khác' });
    const out = mergeFindingChanges({
      baseline: baselineEntry, diff: { changed: [mine], removedIds: [] }, remote: remoteOf([theirs]), evidenceCounts: none,
    });
    const merged = out.writes[0].finding as unknown as { subItems: Array<{ content: string }> };
    merged.subItems[0].content = 'sửa sau khi gộp';
    expect((baselineEntry.get('a')!.finding as unknown as { subItems: Array<{ content: string }> }).subItems[0].content).toBe('mục 1');
    expect((mine as unknown as { subItems: Array<{ content: string }> }).subItems[0].content).toBe('mục 1');
    expect((theirs as unknown as { subItems: Array<{ content: string }> }).subItems[0].content).toBe('mục 1');
  });
});

describe('sameJsonValue: phép so quyết định hồ sơ nào được ghi', () => {
  const base = { id: 'a', note: 'x', tags: ['1', '2'], route: { steps: [{ userId: 'u1', done: false }] }, cleared: null as string | null };
  const copy = () => structuredClone(base);

  it('hai bản giống nhau là bằng, kể cả khi thứ tự khóa khác', () => {
    expect(sameJsonValue(base, copy())).toBe(true);
    expect(sameJsonValue(base, Object.fromEntries(Object.entries(copy()).reverse()))).toBe(true);
  });

  it.each<[string, (value: ReturnType<typeof copy>) => unknown]>([
    ['sửa trường lồng sâu', value => { value.route.steps[0].done = true; return value; }],
    ['thêm khóa', value => ({ ...value, extra: 1 })],
    ['bớt khóa', value => { const { note: _note, ...rest } = value; return rest; }],
    ['xóa giá trị bằng undefined', value => ({ ...value, note: undefined })],
    ['đổi null thành thiếu khóa', value => { const { cleared: _cleared, ...rest } = value; return rest; }],
    ['đổi thứ tự phần tử mảng', value => ({ ...value, tags: ['2', '1'] })],
    ['bớt phần tử mảng', value => ({ ...value, tags: ['1'] })],
    ['đổi chuỗi thành số', value => ({ ...value, tags: [1, '2'] })],
    ['đổi mảng thành đối tượng cùng khóa', value => ({ ...value, tags: { 0: '1', 1: '2' } })],
  ])('phát hiện khác biệt: %s', (_name, change) => {
    expect(sameJsonValue(base, change(copy()))).toBe(false);
    expect(sameJsonValue(change(copy()), base)).toBe(false);
  });

  it('khóa mang undefined bằng khóa không có, như khi lưu vào JSONB', () => {
    expect(sameJsonValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameJsonValue({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  });

  it('đối tượng không thuần không bị coi là bằng nhau chỉ vì không có khóa', () => {
    expect(sameJsonValue({ at: new Date('2026-12-01') }, { at: new Date('2026-12-02') })).toBe(false);
    expect(sameJsonValue({ at: new Date('2026-12-01') }, { at: new Date('2026-12-01') })).toBe(true);
    expect(sameJsonValue({ value: Number.NaN }, { value: Number.NaN })).toBe(true);
  });
});
