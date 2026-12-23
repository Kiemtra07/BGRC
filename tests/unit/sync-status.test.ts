import { afterEach, describe, expect, it, vi } from 'vitest';
import { lockLocalData, readSyncStatus, syncLabel, syncSucceeded, type SyncStatus } from '../../src/services/sync-status';

const fresh: SyncStatus = { open: true, total: 12, takenAt: '2026-12-23T02:05:00.000Z', syncing: false, offline: false, needsLogin: false, stale: false, error: null };
const now = new Date('2026-12-23T03:00:00.000Z');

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
