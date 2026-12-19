import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAFT_LIMITS, FileUserDraftStore, PostgresUserDrafts, UnavailableUserDraftStore, type DraftChange } from '../../server/src/repositories/user-drafts';

const now = new Date('2026-12-19T08:00:00.000Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
const note = (text: string, minutes = 0): DraftChange => ({ text, updatedAt: at(minutes) });

describe('kho nháp trong bộ nhớ và tệp', () => {
  it('lưu theo từng người dùng, người này không thấy nháp của người kia', async () => {
    const store = new FileUserDraftStore();
    await store.apply('an', 'grid-explanations', { 'find-1': note('Đã sửa quy trình') }, now);
    expect(await store.list('an', 'grid-explanations')).toEqual({ 'find-1': { text: 'Đã sửa quy trình', updatedAt: at(0) } });
    expect(await store.list('binh', 'grid-explanations')).toEqual({});
  });

  it('bản mới hơn thắng, bản cũ hơn bị bỏ qua', async () => {
    const store = new FileUserDraftStore();
    await store.apply('an', 'grid-explanations', { 'find-1': note('bản mới', 10) }, now);
    const after = await store.apply('an', 'grid-explanations', { 'find-1': note('bản cũ từ máy khác', 5) }, now);
    expect(after['find-1'].text).toBe('bản mới');
    const later = await store.apply('an', 'grid-explanations', { 'find-1': note('bản mới hơn nữa', 20) }, now);
    expect(later['find-1'].text).toBe('bản mới hơn nữa');
  });

  it('null là xóa nháp, nhóm trống thì không để lại gì', async () => {
    const store = new FileUserDraftStore();
    await store.apply('an', 'grid-explanations', { a: note('x'), b: note('y') }, now);
    expect(Object.keys(await store.apply('an', 'grid-explanations', { a: null }, now))).toEqual(['b']);
    expect(await store.apply('an', 'grid-explanations', { b: null }, now)).toEqual({});
  });

  it('dọn nháp quá hạn khi có lần lưu mới', async () => {
    const store = new FileUserDraftStore();
    const old = new Date(now.getTime() - (DRAFT_LIMITS.retentionDays + 1) * 24 * 60 * 60 * 1_000).toISOString();
    await store.apply('an', 'grid-explanations', { cu: { text: 'đã lâu', updatedAt: old } }, new Date(old));
    expect(Object.keys(await store.apply('an', 'grid-explanations', { moi: note('mới') }, now))).toEqual(['moi']);
  });

  it('giữ tối đa số nháp cho phép, bỏ các nháp cũ nhất', async () => {
    const store = new FileUserDraftStore();
    const changes: Record<string, DraftChange> = {};
    for (let index = 0; index < DRAFT_LIMITS.maxPerScope + 5; index += 1) changes[`k${index}`] = note('x', index);
    const kept = await store.apply('an', 'grid-explanations', changes, now);
    expect(Object.keys(kept)).toHaveLength(DRAFT_LIMITS.maxPerScope);
    expect(kept.k0).toBeUndefined();
    expect(kept[`k${DRAFT_LIMITS.maxPerScope + 4}`]).toBeDefined();
  });

  it('ghi ra tệp và đọc lại được sau khi khởi động lại; tệp hỏng thì bắt đầu trống', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drafts-')), 'sub', 'user-drafts.json');
    await new FileUserDraftStore(file).apply('an', 'grid-explanations', { a: note('còn đây') }, now);
    expect((await new FileUserDraftStore(file).list('an', 'grid-explanations')).a.text).toBe('còn đây');
    fs.writeFileSync(file, '{không phải json');
    expect(await new FileUserDraftStore(file).list('an', 'grid-explanations')).toEqual({});
  });

  it('nhiều lần lưu chồng nhau vẫn không mất bản nào', async () => {
    const store = new FileUserDraftStore();
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.apply('an', 'grid-explanations', { [`k${index}`]: note('x', index) }, now)));
    expect(Object.keys(await store.list('an', 'grid-explanations'))).toHaveLength(20);
  });

  it('kho báo chưa sẵn sàng thì ném lỗi riêng để máy chủ trả 503', async () => {
    await expect(new UnavailableUserDraftStore('thiếu bảng').list()).rejects.toThrow('thiếu bảng');
  });
});

type Row = { user_id: string; scope: string; draft_key: string; body: string; updated_at: string };

/** Bảng user_drafts trong bộ nhớ, đủ để chạy các câu lệnh mà repository phát ra. */
class FakeClient {
  public readonly rows: Row[] = [];
  public readonly statements: string[] = [];

  public async query(sql: string, params: unknown[] = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    this.statements.push(text);
    if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(text)) return { rows: [] };
    if (/^DELETE FROM user_drafts WHERE user_id = \$1 AND updated_at < \$2/i.test(text)) {
      for (let index = this.rows.length - 1; index >= 0; index -= 1) if (this.rows[index].user_id === params[0] && this.rows[index].updated_at < String(params[1])) this.rows.splice(index, 1);
      return { rows: [] };
    }
    if (/^DELETE FROM user_drafts WHERE user_id = \$1 AND scope = \$2 AND draft_key = \$3/i.test(text)) {
      const index = this.rows.findIndex(row => row.user_id === params[0] && row.scope === params[1] && row.draft_key === params[2]);
      if (index >= 0) this.rows.splice(index, 1);
      return { rows: [] };
    }
    if (/^INSERT INTO user_drafts/i.test(text)) {
      const existing = this.rows.find(row => row.user_id === params[0] && row.scope === params[1] && row.draft_key === params[2]);
      if (!existing) this.rows.push({ user_id: String(params[0]), scope: String(params[1]), draft_key: String(params[2]), body: String(params[3]), updated_at: String(params[4]) });
      else if (existing.updated_at <= String(params[4])) Object.assign(existing, { body: String(params[3]), updated_at: String(params[4]) });
      return { rows: [] };
    }
    if (/^DELETE FROM user_drafts WHERE user_id = \$1 AND scope = \$2 AND draft_key IN/i.test(text)) {
      const mine = this.rows.filter(row => row.user_id === params[0] && row.scope === params[1]).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(Number(params[2]));
      for (const row of mine) this.rows.splice(this.rows.indexOf(row), 1);
      return { rows: [] };
    }
    if (/^SELECT draft_key, body, updated_at FROM user_drafts/i.test(text)) {
      return { rows: this.rows.filter(row => row.user_id === params[0] && row.scope === params[1]).sort((a, b) => a.draft_key.localeCompare(b.draft_key)).map(row => ({ ...row, updated_at: new Date(row.updated_at) })) };
    }
    throw new Error(`Câu lệnh chưa được giả lập: ${text}`);
  }

  public release(): void { /* không có kết nối thật */ }
}

describe('kho nháp trong bảng user_drafts', () => {
  const setup = () => {
    const client = new FakeClient();
    return { client, store: new PostgresUserDrafts({ connect: async () => client }) };
  };

  it('chạy trong transaction với vai trò backend và chỉ chạm hàng của đúng người dùng', async () => {
    const { client, store } = setup();
    await store.apply('an', 'grid-explanations', { a: note('x') }, now);
    await store.apply('binh', 'grid-explanations', { a: note('y') }, now);
    expect((await store.list('an', 'grid-explanations')).a.text).toBe('x');
    expect((await store.list('binh', 'grid-explanations')).a.text).toBe('y');
    expect(client.statements[0]).toMatch(/^BEGIN; SET LOCAL app\.runtime_role = 'backend'/);
  });

  it('bản mới hơn thắng và xóa bằng null, như kho trong bộ nhớ', async () => {
    const { store } = setup();
    await store.apply('an', 'grid-explanations', { a: note('mới', 10) }, now);
    expect((await store.apply('an', 'grid-explanations', { a: note('cũ', 5) }, now)).a.text).toBe('mới');
    expect(await store.apply('an', 'grid-explanations', { a: null }, now)).toEqual({});
  });

  it('dọn nháp quá hạn và cắt theo số nháp tối đa', async () => {
    const { client, store } = setup();
    const old = new Date(now.getTime() - (DRAFT_LIMITS.retentionDays + 1) * 24 * 60 * 60 * 1_000).toISOString();
    client.rows.push({ user_id: 'an', scope: 'grid-explanations', draft_key: 'cu', body: 'đã lâu', updated_at: old });
    const changes: Record<string, DraftChange> = {};
    for (let index = 0; index < DRAFT_LIMITS.maxPerScope + 3; index += 1) changes[`k${index}`] = note('x', index);
    const kept = await store.apply('an', 'grid-explanations', changes, now);
    expect(kept.cu).toBeUndefined();
    expect(Object.keys(kept)).toHaveLength(DRAFT_LIMITS.maxPerScope);
  });
});
