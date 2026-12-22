import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowEvent } from '../../shared/contracts';

/**
 * `commitFindings` là cửa ghi ở bước B2: ghi sự kiện vào sổ rồi mới ghi trạng thái, và chuyển
 * nguyên các tùy chọn (khóa chống lặp, gán duyệt, outbox) cho `persistLocalState`.
 */

const calls: string[] = [];
const persistLocalState = vi.fn(async (options: unknown) => { calls.push(`persist:${JSON.stringify(options)}`); });
const recordWorkflowEvent = vi.fn((event: WorkflowEvent) => { calls.push(`event:${event.id}`); });

vi.mock('../../server/src/runtime/persistence', () => ({
  persistLocalState: (options: unknown) => persistLocalState(options),
  recordWorkflowEvent: (event: WorkflowEvent) => recordWorkflowEvent(event),
}));

const event = (id: string): WorkflowEvent => ({
  id, findingId: 'f1', command: 'SUBMIT_BRANCH', fromStatus: 'PENDING', toStatus: 'BRANCH_REVIEW',
  actorUserId: 'u1', actorName: 'U1', actorRole: 'BRANCH_INPUT', notes: '', createdAt: '2026-01-01T00:00:00.000Z',
} as WorkflowEvent);

describe('commitFindings (B2, cửa ghi hồ sơ)', () => {
  beforeEach(() => { calls.length = 0; persistLocalState.mockClear(); recordWorkflowEvent.mockClear(); });

  it('ghi sự kiện theo thứ tự trong mảng rồi mới gọi persistLocalState', async () => {
    const { commitFindings } = await import('../../server/src/runtime/finding-commit');
    await commitFindings({ events: [event('e1'), event('e2')] });
    expect(calls).toEqual(['event:e1', 'event:e2', 'persist:{}']);
  });

  it('không có tham số vẫn ghi đúng một lần với tùy chọn rỗng', async () => {
    const { commitFindings } = await import('../../server/src/runtime/finding-commit');
    await commitFindings();
    await commitFindings(undefined);
    expect(persistLocalState).toHaveBeenCalledTimes(2);
    expect(persistLocalState).toHaveBeenNthCalledWith(1, {});
    expect(recordWorkflowEvent).not.toHaveBeenCalled();
  });

  it('chuyển nguyên khóa chống lặp, gán duyệt và outbox, không đưa events xuống', async () => {
    const { commitFindings } = await import('../../server/src/runtime/finding-commit');
    const completeIdempotency = { context: { method: 'POST', path: '/x' } as never, response: { ok: true }, status: 201 };
    const approvalAssignmentHistory = [{ eventId: 'e1', findingId: 'f1', assignment: {} as never }];
    const outboxEvents = [{ topic: 't' } as never];
    await commitFindings({ events: [event('e1')], completeIdempotency, approvalAssignmentHistory, outboxEvents });
    const passed = persistLocalState.mock.calls[0][0] as Record<string, unknown>;
    expect(passed.completeIdempotency).toBe(completeIdempotency);
    expect(passed.approvalAssignmentHistory).toBe(approvalAssignmentHistory);
    expect(passed.outboxEvents).toBe(outboxEvents);
    expect('events' in passed).toBe(false);
  });

  it('nếu ghi trạng thái hỏng, lỗi đi tiếp tới người gọi sau khi sự kiện đã vào sổ trong bộ nhớ', async () => {
    const { commitFindings } = await import('../../server/src/runtime/finding-commit');
    persistLocalState.mockRejectedValueOnce(new Error('STATE_MERGE_CONFLICT'));
    await expect(commitFindings({ events: [event('e1')] })).rejects.toThrow('STATE_MERGE_CONFLICT');
    expect(calls[0]).toBe('event:e1');
  });
});

describe('route hồ sơ đi qua cửa ghi', () => {
  const source = readFileSync(resolve(__dirname, '../../server/src/routes/findings.ts'), 'utf8');
  const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // Mỗi khối chạy từ một dòng đăng ký route tới dòng đăng ký kế tiếp.
  const blocks = withoutComments(source).split(/\n(?=\s*app\.(?:get|post|put|patch|delete)\()/).slice(1);
  const route = (block: string): string => block.match(/app\.\w+\(\s*'([^']+)'/)?.[1] ?? '?';

  it('mọi lệnh workflow /actions/ kết thúc bằng commitFindings và không tự gọi persistLocalState', () => {
    const actions = blocks.filter(block => route(block).includes('/actions/'));
    expect(actions.length).toBe(7);
    for (const block of actions) {
      expect(block, route(block)).toContain('commitFindings(');
      expect(block, route(block)).not.toContain('persistLocalState(');
      expect(block, route(block)).not.toContain('recordWorkflowEvent(');
    }
  });

  it('chỉ theo dõi và minh chứng còn gọi persistLocalState trực tiếp (kho riêng, chưa tách)', () => {
    const direct = blocks.filter(block => block.includes('persistLocalState(')).map(route).sort();
    expect(direct).toEqual([
      '/api/v1/findings/:findingId/evidence/:evidenceId',
      '/api/v1/findings/:id/evidence',
      '/api/v1/findings/:id/evidence/complete',
      '/api/v1/findings/:id/evidence/upload-session',
      '/api/v1/findings/:id/follow',
      '/api/v1/findings/:id/follow',
    ].sort());
  });
});
