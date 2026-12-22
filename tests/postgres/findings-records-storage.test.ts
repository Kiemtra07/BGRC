/**
 * Kiểm `FINDINGS_STORAGE=records` trên một PostgreSQL thật: hồ sơ nằm ở bảng `finding_records`, snapshot thôi
 * mang `findings`, và mỗi lượt ghi gộp theo từng hồ sơ với cùng quy tắc xung đột như khi hồ sơ nằm trong snapshot.
 *
 * Không nằm trong `npm test` hay `npm run ci` vì CI chưa có dịch vụ PostgreSQL. Chạy bằng
 * `npm run test:postgres` với `PG_TEST_URL` trỏ vào một database dùng một lần đã chạy `npm run db:migrate`.
 * Không có `PG_TEST_URL` thì cả tệp được bỏ qua.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databaseUrl = process.env.PG_TEST_URL;
const OFFICER = 'user-internal-officer';
const officer = { 'x-user-id': OFFICER };
const unit = { clusterName: 'Cụm Tây Nguyên', branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1' };
const snapshotId = `records-${randomUUID()}`;

const importRows = (cifs: string[]) => cifs.map((cif, index) => ({
  channelId: 'chan-audit-bgs', cif, customerName: `Khách hàng ${cif}`, ...unit,
  decisionNo: `QĐ-${cif}`, auditDate: '2026-09-05', errorCode: 'TD99.99', errorTitle: 'Sai sót kiểm thử',
  description: 'Dòng kiểm thử lưu hồ sơ ở bảng.', exposureAmount: index + 1,
}));

type Reply = { statusCode: number; body: string; json: () => Record<string, any> };
type TestApp = { inject: (options: Record<string, unknown>) => Promise<Reply>; close: () => Promise<void> };

describe.skipIf(!databaseUrl)('hồ sơ lưu ở bảng riêng trên PostgreSQL thật (FINDINGS_STORAGE=records)', () => {
  let pool: pg.Pool;
  let verify: typeof import('../../db/verify-finding-records');
  let app: TestApp;
  const extraApps: TestApp[] = [];

  /** Một instance mới là một bản nạp riêng của toàn bộ mô-đun: state riêng trong bộ nhớ, cùng một snapshot. */
  const newInstance = async (): Promise<TestApp> => {
    vi.resetModules();
    const { app: instance } = await import('../../server/src/app') as unknown as { app: TestApp };
    extraApps.push(instance);
    return instance;
  };
  const importVia = (target: TestApp, cifs: string[]) => target.inject({
    method: 'POST', url: '/api/v1/imports/findings', headers: officer,
    payload: { sourceFileName: `records-${cifs[0]}.xlsx`, sourceType: 'API_BULK', rows: importRows(cifs) },
  });
  const createVia = async (target: TestApp, cif: string) => {
    const response = await target.inject({
      method: 'POST', url: '/api/v1/findings', headers: officer,
      payload: {
        channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', cif, customerName: `Khách hàng ${cif}`, ...unit,
        errorGroup: 'TD01', exposureAmount: 0, errorCode: 'REC.01', errorTitle: 'Mã lỗi kiểm tra xung đột', description: 'Dùng để đo hành vi xung đột.',
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { id: string; version: number };
  };
  const markSpecial = (target: TestApp, finding: { id: string; version: number }) => target.inject({
    method: 'PUT', url: `/api/v1/findings/${finding.id}/special-case`, headers: officer,
    payload: { isSpecialCase: true, expectedVersion: finding.version },
  });
  const getFinding = (target: TestApp, id: string) => target.inject({ method: 'GET', url: `/api/v1/findings/${id}`, headers: officer });
  const snapshotVersion = async (): Promise<string> =>
    String((await pool.query('SELECT version FROM app_state_snapshots WHERE id = $1', [snapshotId])).rows[0].version);
  const snapshotCarriesFindings = async (): Promise<boolean> =>
    Boolean((await pool.query("SELECT payload ? 'findings' AS present FROM app_state_snapshots WHERE id = $1", [snapshotId])).rows[0].present);
  const rows = async (cifs: string[]) =>
    (await pool.query('SELECT finding_id, cif, version, source_revision::text AS revision FROM finding_records WHERE cif = ANY($1::text[]) ORDER BY cif', [cifs])).rows;
  /** Câu SQL quay lại của runbook: đưa các dòng về mảng `findings` trong snapshot, giữ thứ tự mới nhất trước. */
  const putFindingsBackIntoSnapshot = () => pool.query(
    `UPDATE app_state_snapshots
        SET payload = jsonb_set(payload, '{findings}',
              (SELECT jsonb_agg(payload ORDER BY created_at DESC, finding_id DESC) FROM finding_records)),
            version = version + 1
      WHERE id = $1 AND EXISTS (SELECT 1 FROM finding_records)`,
    [snapshotId],
  );
  const storedVersion = async (id: string) =>
    Number((await pool.query('SELECT version FROM finding_records WHERE finding_id = $1', [id])).rows[0].version);

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATA_STORE_MODE = 'postgres';
    process.env.SEED_DEMO_DATA = 'true';
    process.env.STATE_SNAPSHOT_ID = snapshotId;
    process.env.FINDINGS_STORAGE = 'records';
    delete process.env.FINDINGS_WRITE_PATH;
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const existing = (await pool.query('SELECT count(*)::int AS total FROM finding_records')).rows[0].total;
    if (existing > 0) throw new Error(`finding_records đã có ${existing} dòng; dùng một database dùng một lần vừa chạy db:migrate.`);
    ({ app } = await import('../../server/src/app') as unknown as { app: TestApp });
    verify = await import('../../db/verify-finding-records');
  }, 60_000);

  afterAll(async () => {
    await pool.query('DROP TRIGGER IF EXISTS records_poison ON finding_records');
    await pool.query('DROP FUNCTION IF EXISTS records_poison()');
    await pool.query('DELETE FROM finding_records');
    await pool.query('DELETE FROM app_state_snapshots WHERE id = $1', [snapshotId]);
    // Các tệp chạy nối nhau trên cùng worker: không để cờ này lọt sang bộ kiểm ở chế độ `snapshot`.
    delete process.env.FINDINGS_STORAGE;
    for (const instance of extraApps) await instance.close();
    await app.close();
    await pool.end();
  });

  it('sau lệnh ghi đầu tiên, snapshot không còn mảng hồ sơ và các dòng mang đúng phiên bản của lần ghi', async () => {
    const response = await importVia(app, ['REC-A1', 'REC-A2', 'REC-A3']);
    expect(response.statusCode, response.body).toBe(201);

    expect(await snapshotCarriesFindings()).toBe(false);
    const stored = await rows(['REC-A1', 'REC-A2', 'REC-A3']);
    const version = await snapshotVersion();
    expect(stored.map(row => row.revision)).toEqual([version, version, version]);
    // Hồ sơ dựng sẵn (SEED_DEMO_DATA) cũng đã được ghi vào bảng ở lượt này, vì bảng là nơi lưu.
    expect(Number((await pool.query('SELECT count(*)::int AS total FROM finding_records')).rows[0].total)).toBeGreaterThan(3);
  }, 60_000);

  it('instance mới khởi động thì đọc đúng hồ sơ từ bảng, kể cả hồ sơ do instance khác vừa ghi', async () => {
    const stored = await rows(['REC-A1', 'REC-A2', 'REC-A3']);
    const fresh = await newInstance();

    for (const row of stored) {
      const reply = await getFinding(fresh, String(row.finding_id));
      expect(reply.statusCode, reply.body.slice(0, 200)).toBe(200);
      expect(reply.json().cif).toBe(row.cif);
    }
  }, 60_000);

  it('instance chế độ snapshot từ chối khởi động trên bản lưu đã bỏ hồ sơ', async () => {
    process.env.FINDINGS_STORAGE = 'snapshot';
    try {
      await expect(newInstance()).rejects.toThrow(/FINDINGS_STORAGE_MISMATCH/);
    } finally {
      process.env.FINDINGS_STORAGE = 'records';
    }
  }, 60_000);

  it('đối chiếu ở chế độ bảng: các dòng nhất quán, và thấy ngay khi một dòng bị sửa tay', async () => {
    const view = await verify.loadFindingRecordsView(pool as never, snapshotId);
    expect(view?.source).toBe('records');
    expect(verify.verifyFindingRecords(view!)).toMatchObject({ clean: true, changed: [], missing: [], ahead: [] });

    const target = await createVia(app, 'REC-T1');
    await pool.query("UPDATE finding_records SET content_hash = 'sua-tay' WHERE cif = 'REC-T1'");
    const drifted = verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!);
    expect(drifted.clean).toBe(false);
    expect(drifted.changed.map(entry => entry.reasons)).toEqual([['content_hash']]);
    // Hoàn lại để các ca sau bắt đầu từ trạng thái sạch: một lượt ghi hồ sơ này tính lại vân tay của nó.
    const reset = await markSpecial(app, target);
    expect(reset.statusCode, reset.body.slice(0, 200)).toBe(200);
    expect(verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!).clean).toBe(true);
  }, 60_000);

  it('lệnh hỏng ở bảng thì cả lệnh bị hủy và bộ nhớ trở về bản đã lưu, cả hồ sơ thêm mới lẫn hồ sơ sửa tại chỗ', async () => {
    const existing = await createVia(app, 'REC-R1');
    await pool.query(`
      CREATE OR REPLACE FUNCTION records_poison() RETURNS trigger AS $$
      BEGIN
        IF NEW.cif = 'REC-POISON' OR (NEW.cif = 'REC-R1' AND NEW.is_special_case) THEN RAISE EXCEPTION 'dòng bị từ chối cho kiểm thử'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await pool.query('DROP TRIGGER IF EXISTS records_poison ON finding_records');
    await pool.query('CREATE TRIGGER records_poison BEFORE INSERT OR UPDATE ON finding_records FOR EACH ROW EXECUTE FUNCTION records_poison()');
    const before = await snapshotVersion();

    const rejectedAdd = await importVia(app, ['REC-POISON']);
    const rejectedEdit = await markSpecial(app, existing);

    expect(rejectedAdd.statusCode).toBeGreaterThanOrEqual(500);
    expect(rejectedEdit.statusCode).toBeGreaterThanOrEqual(500);
    expect(await snapshotVersion()).toBe(before);
    expect(await rows(['REC-POISON'])).toEqual([]);
    expect(await storedVersion(existing.id)).toBe(existing.version);
    // Bản sửa tại chỗ chưa được lưu không được nằm lại trong bộ nhớ.
    const afterEdit = await getFinding(app, existing.id);
    expect(afterEdit.json()).toMatchObject({ version: existing.version, isSpecialCase: false });

    await pool.query('DROP TRIGGER records_poison ON finding_records');
    const next = await importVia(app, ['REC-R2']);
    expect(next.statusCode, next.body.slice(0, 200)).toBe(201);
    expect(await rows(['REC-POISON'])).toEqual([]);
    expect((await rows(['REC-R2'])).length).toBe(1);
  }, 60_000);

  it('hai instance cùng ghi đồng thời: không mất hồ sơ nào, không lệnh nào lỗi, các dòng vẫn nhất quán', async () => {
    const secondApp = await newInstance();
    const expected: string[] = [];
    for (let round = 1; round <= 4; round += 1) {
      const fromFirst = [`REC-P${round}-A1`, `REC-P${round}-A2`];
      const fromSecond = [`REC-P${round}-B1`, `REC-P${round}-B2`];
      expected.push(...fromFirst, ...fromSecond);
      const [first, second] = await Promise.all([importVia(app, fromFirst), importVia(secondApp, fromSecond)]);
      expect([first.statusCode, second.statusCode], `vòng ${round}: ${first.body.slice(0, 160)} | ${second.body.slice(0, 160)}`).toEqual([201, 201]);
    }

    expect((await rows(expected)).map(row => row.cif).sort()).toEqual([...expected].sort());
    const report = verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!);
    expect(report).toMatchObject({ clean: true, changed: [], missing: [], ahead: [] });
  }, 120_000);

  it('hồ sơ do nơi khác ghi nằm trong bộ nhớ của instance cũ ngay sau lệnh ghi của chính nó', async () => {
    const writer = await newInstance();
    const stale = await newInstance();
    const theirs = await createVia(writer, 'REC-W1');

    const mine = await createVia(stale, 'REC-W2');

    // Lệnh ghi trên `stale` đọc những dòng nơi khác ghi sau revision của nó, nên không cần một request đọc nào để thấy `theirs`.
    const seen = await getFinding(stale, theirs.id);
    expect(seen.statusCode, seen.body.slice(0, 200)).toBe(200);
    expect((await getFinding(stale, mine.id)).statusCode).toBe(200);
  }, 60_000);

  it('xung đột giữ nguyên hành vi: hai hồ sơ khác nhau thì cả hai qua, cùng một hồ sơ từ bản đã cũ thì bên sau bị từ chối', async () => {
    const first = await createVia(app, 'REC-X1');
    const second = await createVia(app, 'REC-X2');
    // Mỗi instance chỉ dùng cho một lệnh ghi, vì lệnh ghi thành công làm nó theo kịp.
    const forOtherFinding = await newInstance();
    const forSameFinding = await newInstance();

    const byFirstInstance = await markSpecial(app, first);
    const bySecondInstance = await markSpecial(forOtherFinding, second);
    expect([byFirstInstance.statusCode, bySecondInstance.statusCode], `${byFirstInstance.body.slice(0, 160)} | ${bySecondInstance.body.slice(-500)}`).toEqual([200, 200]);
    expect(await storedVersion(first.id)).toBe(first.version + 1);
    expect(await storedVersion(second.id)).toBe(second.version + 1);

    const sameFinding = await markSpecial(forSameFinding, first);
    expect(sameFinding.statusCode, sameFinding.body.slice(0, 300)).toBe(409);
    expect(sameFinding.json()).toMatchObject({ code: 'STATE_MERGE_CONFLICT' });
    expect(await storedVersion(first.id)).toBe(first.version + 1);
  }, 120_000);

  it('đánh giá SLA đọc từ bảng và ghi lại đúng các dòng đổi', async () => {
    const cronSecret = randomUUID();
    process.env.CRON_SECRET = cronSecret;
    const before = Number(await snapshotVersion());
    const total = Number((await pool.query('SELECT count(*)::int AS total FROM finding_records')).rows[0].total);

    const run = await app.inject({ method: 'POST', url: '/api/v1/internal/sla/run', headers: { authorization: `Bearer ${cronSecret}` } });
    delete process.env.CRON_SECRET;

    expect(run.statusCode, run.body.slice(0, 300)).toBe(200);
    const result = run.json() as { evaluatedCount: number };
    expect(result.evaluatedCount).toBe(total);
    expect(Number(await snapshotVersion())).toBe(before + 1);
    expect(await snapshotCarriesFindings()).toBe(false);
    expect(verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!).clean).toBe(true);
  }, 60_000);

  it('khôi phục về snapshot bằng một câu SQL, rồi chế độ snapshot đọc lại đúng các hồ sơ đó', async () => {
    const total = Number((await pool.query('SELECT count(*)::int AS total FROM finding_records')).rows[0].total);

    await putFindingsBackIntoSnapshot();
    expect(Number((await pool.query("SELECT jsonb_array_length(payload->'findings') AS total FROM app_state_snapshots WHERE id = $1", [snapshotId])).rows[0].total)).toBe(total);

    process.env.FINDINGS_STORAGE = 'snapshot';
    const asSnapshotMode = await newInstance();
    const stored = await rows(['REC-A1', 'REC-A2', 'REC-W1']);
    for (const row of stored) {
      const reply = await getFinding(asSnapshotMode, String(row.finding_id));
      expect(reply.statusCode, reply.body.slice(0, 200)).toBe(200);
    }
    process.env.FINDINGS_STORAGE = 'records';

    // Cờ được bật lại trong khi instance chế độ `snapshot` còn sống: nó không được ghi đè bản lưu đã bỏ hồ sơ.
    expect((await importVia(app, ['REC-S0'])).statusCode).toBe(201);
    const version = await snapshotVersion();
    const staleWrite = await importVia(asSnapshotMode, ['REC-S1']);
    expect(staleWrite.statusCode, staleWrite.body.slice(0, 200)).toBeGreaterThanOrEqual(500);
    expect(await snapshotVersion()).toBe(version);
    expect(await snapshotCarriesFindings()).toBe(false);
    expect(await rows(['REC-S1'])).toEqual([]);
    expect((await rows(['REC-S0'])).length).toBe(1);
    await putFindingsBackIntoSnapshot();
  }, 60_000);

  it('lần chạy đầu sau khi bật cờ: snapshot còn mang hồ sơ và khớp bảng thì khởi động, lượt ghi đầu bỏ mảng khỏi snapshot', async () => {
    expect(await snapshotCarriesFindings()).toBe(true);
    const booted = await newInstance();

    const response = await importVia(booted, ['REC-L1']);

    expect(response.statusCode, response.body.slice(0, 200)).toBe(201);
    expect(await snapshotCarriesFindings()).toBe(false);
    expect((await rows(['REC-L1'])).length).toBe(1);
  }, 60_000);

  it('snapshot còn mang hồ sơ mà bảng lệch thì từ chối khởi động thay vì phục vụ một bảng thiếu', async () => {
    await pool.query(
      `UPDATE app_state_snapshots
          SET payload = jsonb_set(payload, '{findings}',
                COALESCE((SELECT jsonb_agg(payload ORDER BY created_at DESC, finding_id DESC) FROM finding_records), '[]'::jsonb))
        WHERE id = $1`,
      [snapshotId],
    );
    await pool.query("DELETE FROM finding_records WHERE cif = 'REC-L1'");

    await expect(newInstance()).rejects.toThrow(/FINDING_RECORDS_NOT_BACKFILLED/);
  }, 60_000);
});
