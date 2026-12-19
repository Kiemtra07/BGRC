import { describe, expect, it } from 'vitest';
import {
  clearGridDrafts,
  discardLegacyGridDrafts,
  loadDraftState,
  saveDraftState,
} from '../../src/services/grid-drafts';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
};

const entry = (text: string) => ({ text, updatedAt: '2026-12-19T08:00:00.000Z' });

describe('nháp giải trình ở lưới hồ sơ', () => {
  it('lưu riêng theo tài khoản nên người đăng nhập sau không thấy nháp của người trước', () => {
    const storage = memoryStorage();
    saveDraftState(storage, 'user-a', { entries: { 'find-1': entry('Đã bổ sung chứng từ giải ngân.') }, pending: {} });

    expect(loadDraftState(storage, 'user-a').entries['find-1'].text).toBe('Đã bổ sung chứng từ giải ngân.');
    expect(loadDraftState(storage, 'user-b')).toEqual({ entries: {}, pending: {} });
  });

  it('giữ cả hàng chờ gửi, kể cả nháp đã xóa mà máy chủ chưa biết', () => {
    const storage = memoryStorage();
    saveDraftState(storage, 'user-a', { entries: { a: entry('x') }, pending: { a: entry('x'), b: null } });
    expect(loadDraftState(storage, 'user-a').pending).toEqual({ a: entry('x'), b: null });
  });

  it('xóa đúng nháp của tài khoản đăng xuất', () => {
    const storage = memoryStorage();
    saveDraftState(storage, 'user-a', { entries: { 'find-1': entry('Nháp của A.') }, pending: {} });
    saveDraftState(storage, 'user-b', { entries: { 'find-1': entry('Nháp của B.') }, pending: {} });

    clearGridDrafts(storage, 'user-a');

    expect(loadDraftState(storage, 'user-a').entries).toEqual({});
    expect(loadDraftState(storage, 'user-b').entries['find-1'].text).toBe('Nháp của B.');
  });

  it('không giữ khóa rỗng và chịu được dữ liệu hỏng', () => {
    const storage = memoryStorage();
    saveDraftState(storage, 'user-a', { entries: { 'find-1': entry('Nháp.') }, pending: {} });
    saveDraftState(storage, 'user-a', { entries: {}, pending: {} });
    expect(storage.length).toBe(0);

    storage.setItem('audit-bgs:grid-draft-sync:user-a', '{không phải json');
    expect(loadDraftState(storage, 'user-a')).toEqual({ entries: {}, pending: {} });
  });

  it('bỏ qua mục sai hình dạng thay vì làm hỏng cả nháp', () => {
    const storage = memoryStorage();
    storage.setItem('audit-bgs:grid-draft-sync:user-a', JSON.stringify({ entries: { ok: entry('tốt'), hong: { text: 5 } }, pending: { ok: entry('tốt'), hong: 'sai' } }));
    const state = loadDraftState(storage, 'user-a');
    expect(Object.keys(state.entries)).toEqual(['ok']);
    expect(Object.keys(state.pending)).toEqual(['ok']);
  });

  it('nháp ở định dạng cũ (chỉ có chữ) được đọc và coi là chưa gửi lên máy chủ', () => {
    const storage = memoryStorage();
    storage.setItem('audit-bgs:grid-drafts:user-a', JSON.stringify({ 'find-1': 'Nháp từ bản cũ.', 'find-2': '' }));
    const state = loadDraftState(storage, 'user-a', () => new Date('2026-12-19T09:00:00.000Z'));
    expect(state.entries).toEqual({ 'find-1': { text: 'Nháp từ bản cũ.', updatedAt: '2026-12-19T09:00:00.000Z' } });
    expect(state.pending).toEqual(state.entries);
    saveDraftState(storage, 'user-a', state);
    expect(storage.getItem('audit-bgs:grid-drafts:user-a')).toBeNull();
  });

  it('xóa khóa cũ dùng chung mọi tài khoản trong localStorage', () => {
    const local = memoryStorage();
    local.setItem('auditbgs.grid-drafts.v1', JSON.stringify({ 'find-1': 'Nháp cũ của người khác.' }));

    discardLegacyGridDrafts(local);

    expect(local.getItem('auditbgs.grid-drafts.v1')).toBeNull();
  });
});
