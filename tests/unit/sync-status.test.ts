import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  discardUnsent, lockLocalData, logoutWarning, readSyncStatus, screenIsOutdated, syncLabel, syncSucceeded, type SyncStatus, type UnsentItem,
} from '../../src/services/sync-status';

const fresh: SyncStatus = { open: true, total: 12, takenAt: '2026-12-23T02:05:00.000Z', syncing: false, offline: false, needsLogin: false, stale: false, error: null, pending: 0, unsent: [] };
const now = new Date('2026-12-23T03:00:00.000Z');
const item = (state: UnsentItem['state']): UnsentItem => ({ id: state, label: 'Nộp duyệt: A', note: 'ghi chú', createdAt: '2026-12-23T02:00:00.000Z', state, detail: null });
const queued = (pending: number, ...states: UnsentItem['state'][]): SyncStatus => ({ ...fresh, pending, unsent: states.map(item) });

afterEach(() => { vi.unstubAllGlobals(); });

describe('dòng chữ trạng thái đồng bộ', () => {
  it('ghi giờ của dữ liệu trong ngày, khác ngày thì ghi cả ngày', () => {
    expect(syncLabel(fresh, now)).toBe('Dữ liệu lúc 09:05');
    expect(syncLabel(fresh, new Date('2026-12-24T03:00:00.000Z'))).toBe('Dữ liệu lúc 09:05 23/12/2026');
  });

  it('nói rõ đang tải, mất mạng, hết phiên, lỗi hoặc chưa có gì', () => {
    expect(syncLabel({ ...fresh, syncing: true }, now)).toBe('Đang tải dữ liệu...');
    expect(syncLabel({ ...fresh, needsLogin: true }, now)).toBe('Phiên web đã hết, cần đăng nhập lại');
    expect(syncLabel({ ...fresh, offline: true }, now)).toBe('Mất mạng, dữ liệu lúc 09:05');
    expect(syncLabel({ ...fresh, error: 'Bản web trả lỗi 500 khi tải dữ liệu.' }, now)).toBe('Bản web trả lỗi 500 khi tải dữ liệu.');
    expect(syncLabel({ ...fresh, takenAt: null }, now)).toBe('Chưa có dữ liệu trên máy');
  });

  it('chỉ coi là xong khi thật sự tải được', () => {
    expect(syncSucceeded(fresh)).toBe(true);
    for (const problem of [{ offline: true }, { needsLogin: true }, { stale: true }, { error: 'x' }, { takenAt: null }]) {
      expect(syncSucceeded({ ...fresh, ...problem })).toBe(false);
    }
  });
});

describe('việc chưa gửi lên web', () => {
  it('dòng chữ nói số việc chờ gửi, hoặc số việc không gửi được', () => {
    expect(syncLabel(queued(2, 'waiting', 'waiting'), now)).toBe('2 việc chờ gửi');
    expect(syncLabel({ ...queued(1, 'waiting'), offline: true }, now)).toBe('Mất mạng, 1 việc chờ gửi');
    expect(syncLabel(queued(1, 'failed', 'blocked', 'waiting'), now)).toBe('2 việc không gửi được');
    expect(syncLabel({ ...queued(1, 'waiting'), needsLogin: true }, now)).toBe('Phiên web đã hết, cần đăng nhập lại');
  });

  it('tải lại màn hình khi gửi xong hết hoặc có thêm việc bị từ chối', () => {
    expect(screenIsOutdated(queued(2, 'waiting', 'waiting'), queued(0))).toBe(true);
    expect(screenIsOutdated(queued(2, 'waiting', 'waiting'), queued(1, 'failed', 'waiting'))).toBe(true);
    expect(screenIsOutdated(queued(2, 'waiting', 'waiting'), queued(1, 'waiting'))).toBe(false);
    expect(screenIsOutdated(queued(0, 'failed'), queued(0, 'failed'))).toBe(false);
    expect(screenIsOutdated(null, queued(0))).toBe(false);
  });

  it('nhắc trước khi đăng xuất nếu còn việc chưa gửi', () => {
    expect(logoutWarning(null)).toBeNull();
    expect(logoutWarning(fresh)).toBeNull();
    expect(logoutWarning(queued(1, 'waiting', 'failed'))).toContain('2 việc');
  });

  it('bỏ một việc qua ứng dụng và nhận trạng thái mới', async () => {
    const call = vi.fn(async () => new Response(JSON.stringify({ sync: fresh }), { status: 200 }));
    vi.stubGlobal('fetch', call);
    expect(await discardUnsent('abc')).toEqual(fresh);
    expect(call).toHaveBeenCalledWith('/_app/queue/discard', { method: 'POST', credentials: 'same-origin', body: '{"id":"abc"}' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    expect(await discardUnsent('abc')).toBeNull();
  });
});

describe('hỏi trạng thái của ứng dụng', () => {
  const answer = (status: number, body: string, type = 'application/json') => vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } }));

  it('trả trạng thái khi ứng dụng đang giữ dữ liệu', async () => {
    const call = answer(200, JSON.stringify({ sync: fresh }));
    vi.stubGlobal('fetch', call);
    expect(await readSyncStatus('POST')).toEqual(fresh);
    expect(call).toHaveBeenCalledWith('/_app/sync', { method: 'POST', credentials: 'same-origin' });
  });

  it('khóa dữ liệu trên máy để đăng nhập lại, và báo khi không khóa được', async () => {
    const call = answer(200, '{"sync":{"open":false}}');
    vi.stubGlobal('fetch', call);
    expect(await lockLocalData()).toBe(true);
    expect(call).toHaveBeenCalledWith('/_app/lock', { method: 'POST', credentials: 'same-origin' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('mất'); }));
    expect(await lockLocalData()).toBe(false);
  });

  it('im lặng khi không có lớp dữ liệu: bản Portable, chưa đăng nhập, lỗi mạng', async () => {
    for (const fake of [answer(404, '{}'), answer(200, '<html></html>', 'text/html'), answer(200, '{"sync":{"open":false}}'), vi.fn(async () => { throw new Error('mất'); })]) {
      vi.stubGlobal('fetch', fake);
      expect(await readSyncStatus()).toBeNull();
    }
  });
});
