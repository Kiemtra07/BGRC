/**
 * Đăng nhập bằng mật khẩu trên một PostgreSQL thật, với phiên nằm ở bảng `auth_sessions`.
 *
 * Migration 0070 và 0132 từng cùng tạo một bảng tên này với cấu trúc khác nhau, nên trên mọi database mới đăng nhập
 * trả 500 mà không bài nào trong `npm test` thấy được (chúng chạy local). Chạy bằng `npm run test:postgres` với
 * `PG_TEST_URL` trỏ vào một database dùng một lần đã chạy `npm run db:migrate`.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.PG_TEST_URL;
const snapshotId = `login-${randomUUID()}`;

describe.skipIf(!databaseUrl)('đăng nhập với phiên trong bảng riêng trên PostgreSQL thật', () => {
  let pool: pg.Pool;
  let app: { inject: (options: Record<string, unknown>) => Promise<any>; close: () => Promise<void>; ready: () => Promise<unknown> };
  let accounts: Record<string, { credentials: { username: string; password: string } }>;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATA_STORE_MODE = 'postgres';
    process.env.SEED_DEMO_DATA = 'true';
    process.env.STATE_SNAPSHOT_ID = snapshotId;
    delete process.env.FINDINGS_STORAGE;
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    ({ app } = await import('../../server/src/app') as unknown as { app: typeof app });
    ({ accounts } = await import('../e2e/auth-helpers.mjs') as unknown as { accounts: typeof accounts });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await pool.query('DELETE FROM app_state_snapshots WHERE id = $1', [snapshotId]);
    await app.close();
    await pool.end();
  });

  it('đăng nhập trả 200, ghi một phiên vào bảng và đọc lại được tài khoản bằng cookie', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: accounts.internalOfficer.credentials });
    expect(login.statusCode, login.body.slice(0, 200)).toBe(200);

    const session = login.cookies.find((cookie: { name: string }) => cookie.name === 'audit_bgs_session')!.value;
    const me = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: `audit_bgs_session=${session}` } });
    expect(me.statusCode, me.body.slice(0, 200)).toBe(200);

    const stored = await pool.query("SELECT count(*)::int AS total FROM auth_sessions WHERE user_id = $1", [me.json().user.id]);
    expect(stored.rows[0].total).toBeGreaterThan(0);
  }, 60_000);
});
