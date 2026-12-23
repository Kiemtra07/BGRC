import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../src/services/api';
import { getConnectionSnapshot, markCachedResponse, markLiveResponse, offlineNotice, subscribeConnection } from '../../src/services/connection-state';

describe('trạng thái kết nối', () => {
  afterEach(() => {
    markLiveResponse();
    vi.unstubAllGlobals();
  });

  it('báo cho giao diện khi chuyển sang bản đã lưu và khi trở lại dữ liệu trực tiếp', () => {
    let calls = 0;
    const stop = subscribeConnection(() => { calls += 1; });
    markCachedResponse('2026-12-19T07:30:00.000Z');
    markCachedResponse('2026-12-19T07:30:00.000Z');
    expect(getConnectionSnapshot().cachedAt).toBe('2026-12-19T07:30:00.000Z');
    expect(calls).toBe(1);
    markLiveResponse();
    expect(getConnectionSnapshot().cachedAt).toBeNull();
    expect(calls).toBe(2);
    stop();
    markCachedResponse('2026-12-19T07:31:00.000Z');
    expect(calls).toBe(2);
  });

  it('câu báo nêu giờ lưu và nói thao tác ghi cần mạng; không có bản đã lưu thì không báo gì', () => {
    const notice = offlineNotice('2026-12-19T07:30:00.000Z');
    expect(notice).toContain('Đang xem dữ liệu đã lưu lúc');
    expect(notice).toContain('Thao tác ghi cần có mạng');
    expect(offlineNotice(null)).toBeNull();
    expect(offlineNotice('không phải giờ')).toBeNull();
  });

  it('trong ứng dụng trên máy thì nói thao tác hồ sơ và chuyên đề được giữ lại để gửi sau', () => {
    const notice = offlineNotice('2026-12-19T07:30:00.000Z', true);
    expect(notice).toContain('hồ sơ và chuyên đề');
    expect(notice).toContain('được giữ trên máy và tự gửi khi có mạng');
    expect(notice).not.toContain('Thao tác ghi cần có mạng');
    expect(notice).toContain('Báo cáo vẫn chạy và xuất được.');
    expect(notice).toContain('Nhập tệp Excel và Word làm được.');
  });

  it('API đọc dấu của cổng: phản hồi đã lưu bật băng báo, phản hồi trực tiếp tắt nó', async () => {
    const stale = new Response('{"user":{}}', { status: 200, headers: { 'content-type': 'application/json', 'x-gateway-cached-at': '2026-12-19T07:30:00.000Z' } });
    const live = new Response('{"user":{}}', { status: 200, headers: { 'content-type': 'application/json' } });
    const fetchMock = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(live);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: '' });
    const api = new ApiService();
    await api.getMyWork();
    expect(getConnectionSnapshot().cachedAt).toBe('2026-12-19T07:30:00.000Z');
    await api.getMyWork();
    expect(getConnectionSnapshot().cachedAt).toBeNull();
  });

  it('phản hồi lỗi không làm mất băng báo đang hiện', async () => {
    markCachedResponse('2026-12-19T07:30:00.000Z');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"detail":"hỏng"}', { status: 503, headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('document', { cookie: '' });
    await expect(new ApiService().getMyWork()).rejects.toThrow();
    expect(getConnectionSnapshot().cachedAt).toBe('2026-12-19T07:30:00.000Z');
  });
});
