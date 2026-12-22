import { describe, expect, it } from 'vitest';
import { threeWayMergeState } from '../../server/src/state/three-way-state-merge';

/**
 * Hai tính chất của phép gộp ba chiều mà đường ghi dựa vào để bỏ bớt các lần sao chép sâu cả state:
 *
 * 1. Đầu vào chỉ được đọc. Nền gộp có thể là chính điểm kiểm tra của bộ điều phối bền vững mà không
 *    cần sao chép trước (`DurableStateCoordinator.peek`), nên phép gộp không được sửa nó.
 * 2. Kết quả không dùng chung đối tượng nào với đầu vào. Kết quả được gán thẳng vào `appState`; nếu
 *    nó giữ một đối tượng của người gọi thì một lần sửa tại chỗ về sau sẽ lan sang chỗ khác.
 *
 * Phép gộp tự chụp JSON cả ba đầu vào nên cả hai tính chất đúng ngay cả khi các hàm bên trong
 * không sao chép từng nhánh. Test này giữ cho điều đó còn đúng khi ai đó bỏ chụp JSON.
 */

type Node = Record<string, unknown> | unknown[];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as object)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function collectObjects(value: unknown, into = new Set<object>()): Set<object> {
  if (value && typeof value === 'object') {
    into.add(value as object);
    for (const child of Object.values(value as Node)) collectObjects(child, into);
  }
  return into;
}

const sample = () => ({
  findings: [
    { id: 'f-1', status: 'PENDING', history: [{ id: 'h-1', note: 'a' }], tags: { risk: 'HIGH' } },
    { id: 'f-2', status: 'PENDING', history: [], tags: { risk: 'LOW' } },
  ],
  settings: { mfa: { policy: 'DISABLED' }, labels: ['x', 'y'] },
});

describe('threeWayMergeState: cách dùng đầu vào', () => {
  it('không sửa đầu vào, kể cả khi bị đóng băng sâu', () => {
    const base = sample();
    const local = sample();
    const remote = sample();
    local.findings[0].status = 'SUBMITTED';
    local.findings.push({ id: 'f-3', status: 'PENDING', history: [], tags: { risk: 'LOW' } });
    remote.findings[1].tags.risk = 'MEDIUM';
    remote.settings.labels.push('z');

    const merged = threeWayMergeState(deepFreeze(base), deepFreeze(local), deepFreeze(remote));

    expect(merged.findings.map(item => [item.id, item.status, item.tags.risk])).toEqual([
      ['f-1', 'SUBMITTED', 'HIGH'],
      ['f-2', 'PENDING', 'MEDIUM'],
      ['f-3', 'PENDING', 'LOW'],
    ]);
    expect(merged.settings.labels).toEqual(['x', 'y', 'z']);
  });

  it('không trả về đối tượng nào của đầu vào, ở cả ba nhánh quyết định', () => {
    const cases: Array<[string, (b: ReturnType<typeof sample>, l: ReturnType<typeof sample>, r: ReturnType<typeof sample>) => void]> = [
      ['chỉ local đổi', (_b, l) => { l.findings[0].status = 'SUBMITTED'; }],
      ['chỉ remote đổi', (_b, _l, r) => { r.findings[0].status = 'SUBMITTED'; }],
      ['hai bên đổi cùng một giá trị', (_b, l, r) => { l.findings[0].status = 'SUBMITTED'; r.findings[0].status = 'SUBMITTED'; }],
      ['hai bên đổi hai nơi khác nhau', (_b, l, r) => { l.findings[0].status = 'SUBMITTED'; r.findings[1].status = 'REJECTED'; }],
      ['không ai đổi', () => undefined],
    ];
    for (const [label, change] of cases) {
      const base = sample();
      const local = sample();
      const remote = sample();
      change(base, local, remote);

      const inputObjects = new Set<object>([...collectObjects(base), ...collectObjects(local), ...collectObjects(remote)]);
      const shared = [...collectObjects(threeWayMergeState(base, local, remote))].filter(item => inputObjects.has(item));
      expect(shared.length, `${label}: kết quả đang giữ ${shared.length} đối tượng của đầu vào`).toBe(0);
    }
  });

  it('sửa kết quả không làm đổi đầu vào và ngược lại', () => {
    const base = sample();
    const local = sample();
    const remote = sample();
    local.findings[0].history.push({ id: 'h-2', note: 'b' });

    const merged = threeWayMergeState(base, local, remote);
    merged.findings[0].history.push({ id: 'h-3', note: 'c' });
    local.findings[1].status = 'CLOSED';

    expect(local.findings[0].history.map(item => item.id)).toEqual(['h-1', 'h-2']);
    expect(merged.findings[1].status).toBe('PENDING');
  });
});
