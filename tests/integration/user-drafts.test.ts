import { afterAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';

const as = (userId: string) => ({ 'x-user-id': userId });
const url = '/api/v1/me/drafts/grid-explanations';
const stamp = (minutes = 0) => new Date(Date.now() + minutes * 60_000).toISOString();

describe('nháp giải trình theo người dùng', () => {
  afterAll(async () => {
    await app.close();
  });

  it('chưa đăng nhập thì không đọc hay ghi được', async () => {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url, payload: { drafts: {} } })).statusCode).toBe(401);
  });

  it('lưu, đọc lại và xóa nháp của chính mình', async () => {
    const saved = await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-001': { text: 'Đã bổ sung quy trình', updatedAt: stamp() } } } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ scope: 'grid-explanations', drafts: { 'find-001': { text: 'Đã bổ sung quy trình' } } });
    const read = await app.inject({ method: 'GET', url, headers: as('user-branch-635') });
    expect(read.json().drafts['find-001'].text).toBe('Đã bổ sung quy trình');
    const removed = await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-001': null } } });
    expect(removed.json().drafts).toEqual({});
  });

  it('người khác không thấy nháp của tôi, kể cả quản trị viên', async () => {
    await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-002': { text: 'Riêng tư', updatedAt: stamp() } } } });
    for (const other of ['user-admin', 'user-branch-controller-635', 'user-internal-supervisor']) {
      expect((await app.inject({ method: 'GET', url, headers: as(other) })).json().drafts).toEqual({});
    }
    await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-002': null } } });
  });

  it('giờ máy khách ở tương lai bị kéo về hiện tại, không chặn được bản sau', async () => {
    const future = stamp(60 * 24 * 365);
    const first = await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-003': { text: 'giờ sai', updatedAt: future } } } });
    expect(Date.parse(first.json().drafts['find-003'].updatedAt)).toBeLessThan(Date.now() + 60_000);
    const second = await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-003': { text: 'giờ đúng', updatedAt: stamp(1) } } } });
    expect(second.json().drafts['find-003'].text).toBe('giờ đúng');
    await app.inject({ method: 'PUT', url, headers: as('user-branch-635'), payload: { drafts: { 'find-003': null } } });
  });

  it('từ chối nhóm lạ, nội dung quá dài, khóa nguy hiểm và quá nhiều nháp một lần', async () => {
    const headers = as('user-branch-635');
    expect((await app.inject({ method: 'GET', url: '/api/v1/me/drafts/khac', headers })).statusCode).toBeGreaterThanOrEqual(400);
    const tooLong = await app.inject({ method: 'PUT', url, headers, payload: { drafts: { a: { text: 'x'.repeat(8_001), updatedAt: stamp() } } } });
    expect(tooLong.statusCode).toBe(422);
    const proto = await app.inject({ method: 'PUT', url, headers, payload: JSON.parse('{"drafts":{"__proto__":{"text":"x","updatedAt":"2026-12-19T08:00:00.000Z"}}}') });
    expect([400, 422]).toContain(proto.statusCode);
    const many = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`k${index}`, null]));
    expect((await app.inject({ method: 'PUT', url, headers, payload: { drafts: many } })).statusCode).toBe(422);
    const noTime = await app.inject({ method: 'PUT', url, headers, payload: { drafts: { a: { text: 'x' } } } });
    expect(noTime.statusCode).toBe(422);
  });
});
