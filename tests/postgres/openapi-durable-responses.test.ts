/**
 * Ba route chỉ trả 200 hoặc 202 khi có outbox PostgreSQL bền vững: nhập nền một lô staging, chạy
 * worker outbox theo cron, và gửi lại một delivery đã vào dead-letter. Thân phản hồi được so với
 * `docs/openapi.json`, cùng cách với các bài trong `tests/contract`.
 *
 * Không nằm trong `npm test` hay `npm run ci` vì CI chưa có PostgreSQL. Chạy bằng
 * `npm run test:postgres` với `PG_TEST_URL` trỏ vào một database dùng một lần đã chạy `npm run db:migrate`.
 * Không có `PG_TEST_URL` thì cả tệp được bỏ qua.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.PG_TEST_URL;
const OFFICER = { 'x-user-id': 'user-internal-officer' };
const ADMIN = { 'x-user-id': 'user-admin' };

type Json = Record<string, any>;
type Reply = { statusCode: number; body: string; json: () => Json };

describe.skipIf(!databaseUrl)('OpenAPI response schemas: các route cần outbox PostgreSQL', () => {
  const cronSecret = randomBytes(18).toString('base64url');
  let pool: pg.Pool;
  let app: { inject: (options: Record<string, unknown>) => Promise<Reply>; close: () => Promise<void>; ready: () => Promise<unknown> };
  let violations: (schema: Json, value: unknown, components: Json) => string[];
  let document: Json;
  let components: Json;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATA_STORE_MODE = 'postgres';
    process.env.SEED_DEMO_DATA = 'true';
    process.env.STATE_SNAPSHOT_ID = `durable-${randomUUID()}`;
    process.env.CRON_SECRET = cronSecret;
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    ({ app } = await import('../../server/src/app') as unknown as { app: typeof app });
    ({ violations } = await import('../contract/schema-violations') as unknown as { violations: typeof violations });
    const { buildOpenApi } = await import('../../server/src/openapi/build-openapi');
    document = buildOpenApi().document as Json;
    components = document.components.schemas as Json;
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await pool.query("DELETE FROM outbox_events WHERE aggregate_id LIKE 'durable-schema-%'");
    // Bản chiếu hồ sơ được ghi sau mỗi lệnh; xóa để bài findings-write-path (đòi bảng này rỗng) chạy được sau bài này.
    await pool.query('DELETE FROM finding_records');
    await pool.query('DELETE FROM app_state_snapshots WHERE id = $1', [process.env.STATE_SNAPSHOT_ID]);
    await app.close();
    await pool.end();
  });

  const expectMatches = (method: string, route: string, status: number, reply: Reply): void => {
    expect(reply.statusCode, `${method} ${route} trả ${reply.statusCode}: ${reply.body.slice(0, 300)}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, reply.json(), components), `${method} ${route}`).toEqual([]);
  };

  const stagedRow = (n: number) => ({
    channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', clusterName: 'Cụm Tây Nguyên', branchCode: '635',
    branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1', auditDate: '2024-10-31', errorTitle: 'Hồ sơ nhập nền kiểm schema',
    description: 'Dữ liệu hợp lệ để kiểm schema phản hồi nhập nền.', exposureAmount: 1,
    cif: `DUR-${String(n).padStart(4, '0')}`, customerName: `Khách nhập nền ${n}`, errorCode: `TD95.${String(n).padStart(2, '0')}`,
  });

  it('nhập nền một lô staging, rồi chạy worker outbox theo cron', async () => {
    const staged = await app.inject({
      method: 'POST', url: '/api/v1/imports/findings/stage', headers: { ...OFFICER, 'idempotency-key': `durable-${randomUUID()}` },
      payload: { sourceFileName: 'nhap-nen.xlsx', sourceType: 'XLSX', rows: [stagedRow(1), stagedRow(2)] },
    });
    expectMatches('POST', '/api/v1/imports/findings/stage', 201, staged);
    const batchId = staged.json().id ?? staged.json().batchId;

    const background = await app.inject({
      method: 'POST', url: `/api/v1/imports/findings/${batchId}/background`, headers: { ...OFFICER, 'idempotency-key': `durable-${randomUUID()}` },
      payload: { maxRows: 10 },
    });
    expectMatches('POST', '/api/v1/imports/findings/{batchId}/background', 202, background);

    const run = await app.inject({ method: 'POST', url: '/api/v1/internal/outbox/run', headers: { authorization: `Bearer ${cronSecret}` } });
    expectMatches('POST', '/api/v1/internal/outbox/run', 200, run);
  }, 90_000);

  it('gửi lại một delivery đang ở dead-letter', async () => {
    const inserted = await pool.query(
      `INSERT INTO outbox_events(event_type, aggregate_type, aggregate_id, payload, status, retry_count, error_message)
       VALUES ('SLA_REMINDER', 'FINDING', $1, '{}'::jsonb, 'DEAD_LETTER', 5, 'lỗi giả lập') RETURNING id`,
      [`durable-schema-${randomUUID()}`],
    );
    const id = String(inserted.rows[0].id);

    const retry = await app.inject({ method: 'POST', url: `/api/v1/admin/outbox/${id}/retry`, headers: ADMIN });

    expectMatches('POST', '/api/v1/admin/outbox/{id}/retry', 200, retry);
    expect(retry.json()).toEqual({ id, status: 'PENDING' });
    expect((await pool.query('SELECT status FROM outbox_events WHERE id = $1', [id])).rows[0].status).toBe('PENDING');
  }, 60_000);
});
