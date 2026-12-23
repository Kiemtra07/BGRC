import { describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';

const get = (url: string, userId?: string) => app.inject({ method: 'GET', url, headers: userId ? { 'x-user-id': userId } : {} });

async function snapshot(userId: string, limit?: number) {
  const pages: any[] = [];
  let after: string | null = null;
  do {
    const query = new URLSearchParams({ ...(after ? { after } : {}), ...(limit ? { limit: String(limit) } : {}) });
    const response = await get(`/api/v1/sync/snapshot?${query}`, userId);
    expect(response.statusCode).toBe(200);
    pages.push(response.json());
    after = pages.at(-1).next;
  } while (after);
  const items = pages.flatMap(page => page.items).sort((left, right) => left.rank - right.rank);
  return { pages, items };
}

const listIds = async (userId: string): Promise<string[]> =>
  (await get('/api/v1/findings?limit=100', userId)).json().items.map((item: { id: string }) => item.id);

const users = ['user-admin', 'user-branch-635', 'user-branch-controller-635', 'user-internal-officer', 'user-internal-supervisor'];

describe('GET /api/v1/sync/snapshot', () => {
  it.each(users)('trả đúng phạm vi và đúng dữ liệu các đường đọc cho %s', async userId => {
    const { pages, items } = await snapshot(userId);
    expect(items.map(item => item.detail.id)).toEqual(await listIds(userId));
    expect(pages[0]).toMatchObject({ schema: 1, total: items.length });
    expect(pages[0].me).toEqual((await get('/api/v1/me', userId)).json());
    expect(pages[0].bootstrap).toEqual((await get('/api/v1/bootstrap', userId)).json());
    for (const item of items) {
      expect(item.detail).toEqual((await get(`/api/v1/findings/${item.detail.id}`, userId)).json());
      expect(item.approvalRoute).toEqual((await get(`/api/v1/findings/${item.detail.id}/approval-route`, userId)).json());
    }
  });

  it('chia trang: ghép đủ, không trùng, thông tin chung chỉ ở trang đầu', async () => {
    const whole = await snapshot('user-admin');
    const paged = await snapshot('user-admin', 1);
    expect(paged.pages.length).toBe(whole.items.length);
    expect(paged.items.map(item => item.detail.id)).toEqual(whole.items.map(item => item.detail.id));
    expect(paged.pages.slice(1).every(page => page.me === undefined && page.bootstrap === undefined)).toBe(true);
  });

  it('không có phiên thì từ chối', async () => {
    expect((await get('/api/v1/sync/snapshot')).statusCode).toBe(401);
  });
});
