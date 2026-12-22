/**
 * Kiểm `FINDINGS_WRITE_PATH=dual` trên một PostgreSQL thật: bản chiếu `finding_records` được ghi cùng
 * giao dịch với snapshot, nên hai nơi cùng COMMIT hoặc cùng ROLLBACK.
 *
 * Không nằm trong `npm test` hay `npm run ci` vì CI chưa có dịch vụ PostgreSQL. Chạy bằng
 * `npm run test:postgres` với `PG_TEST_URL` trỏ vào một database dùng một lần đã chạy `npm run db:migrate`.
 * Không có `PG_TEST_URL` thì cả tệp được bỏ qua, và vitest báo "skipped" chứ không báo đã qua.
 *
 * `PG_TEST_WRITE_PATH=async` chạy lại cùng các ca ở chế độ cũ để thấy ca nguyên tử đỏ ở đó.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databaseUrl = process.env.PG_TEST_URL;
const writePath = process.env.PG_TEST_WRITE_PATH ?? 'dual';
const OFFICER = 'user-internal-officer';
const unit = { clusterName: 'Cụm Tây Nguyên', branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1' };
const snapshotId = `dual-write-${randomUUID()}`;

const importRows = (cifs: string[]) => cifs.map((cif, index) => ({
  channelId: 'chan-audit-bgs', cif, customerName: `Khách hàng ${cif}`, ...unit,
  decisionNo: `QĐ-${cif}`, auditDate: '2026-09-05', errorCode: 'TD99.99', errorTitle: 'Sai sót kiểm thử',
  description: 'Dòng kiểm thử bản chiếu.', exposureAmount: index + 1,
}));

describe.skipIf(!databaseUrl)(`ghi bản chiếu hồ sơ trên PostgreSQL thật (FINDINGS_WRITE_PATH=${writePath})`, () => {
  let pool: pg.Pool;
  // Nhập sau khi đặt DATABASE_URL: `adapters/postgres` đọc biến này một lần lúc nạp mô-đun.
  let verify: typeof import('../../db/verify-finding-records');
  const extraApps: TestApp[] = [];
  // Một instance mới là một bản nạp riêng của toàn bộ mô-đun: state riêng trong bộ nhớ, pool riêng, cùng một snapshot.
  // Nó nạp state lúc khởi động. Request ghi (POST, PUT) không nạp lại state; chỉ request đọc mới nạp, và sau một lần ghi
  // thành công instance dùng bản đã gộp. Nên một instance chưa ghi gì từ lúc khởi động giữ nguyên bản cũ của nó.
  const newInstance = async (): Promise<TestApp> => {
    vi.resetModules();
    const { app: instance } = await import('../../server/src/app') as unknown as { app: TestApp };
    extraApps.push(instance);
    return instance;
  };
  let app: { inject: (options: Record<string, unknown>) => Promise<{ statusCode: number; body: string }>; close: () => Promise<void> };

  type TestApp = typeof app;
  const importVia = (target: TestApp, cifs: string[]) => target.inject({
    method: 'POST', url: '/api/v1/imports/findings', headers: { 'x-user-id': OFFICER },
    payload: { sourceFileName: `dual-${cifs[0]}.xlsx`, sourceType: 'API_BULK', rows: importRows(cifs) },
  });
  const importFindings = (cifs: string[]) => importVia(app, cifs);
  const snapshotVersion = async (): Promise<string> =>
    String((await pool.query('SELECT version FROM app_state_snapshots WHERE id = $1', [snapshotId])).rows[0].version);
  const projected = async (cifs: string[]) =>
    (await pool.query('SELECT cif, source_revision::text AS revision FROM finding_records WHERE cif = ANY($1::text[]) ORDER BY cif', [cifs])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATA_STORE_MODE = 'postgres';
    process.env.SEED_DEMO_DATA = 'true';
    process.env.STATE_SNAPSHOT_ID = snapshotId;
    process.env.FINDINGS_WRITE_PATH = writePath;
    pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    // Bảng chiếu không có khóa theo snapshot, nên một database đã có dữ liệu khác làm phép đối chiếu cuối báo lệch giả.
    const existing = (await pool.query('SELECT count(*)::int AS total FROM finding_records')).rows[0].total;
    if (existing > 0) throw new Error(`finding_records đã có ${existing} dòng; dùng một database dùng một lần vừa chạy db:migrate.`);
    ({ app } = await import('../../server/src/app') as unknown as { app: typeof app });
    verify = await import('../../db/verify-finding-records');
  }, 60_000);

  afterAll(async () => {
    await pool.query('DROP TRIGGER IF EXISTS dual_write_poison ON finding_records');
    await pool.query('DROP FUNCTION IF EXISTS dual_write_poison()');
    // Bắt đầu chỉ khi bảng rỗng, nên mọi dòng còn lại lúc này đều do tệp này ghi (gồm cả hồ sơ mẫu).
    await pool.query('DELETE FROM finding_records');
    await pool.query('DELETE FROM app_state_snapshots WHERE id = $1', [snapshotId]);
    for (const instance of extraApps) await instance.close();
    await app.close();
    await pool.end();
  });

  it('mỗi hồ sơ mới mang đúng phiên bản của lần ghi đã tạo ra nó, hồ sơ cũ giữ phiên bản cũ', async () => {
    const first = await importFindings(['DUAL-A1', 'DUAL-A2', 'DUAL-A3']);
    expect(first.statusCode).toBe(201);
    const afterFirst = await snapshotVersion();
    expect((await projected(['DUAL-A1', 'DUAL-A2', 'DUAL-A3'])).map(row => row.revision)).toEqual([afterFirst, afterFirst, afterFirst]);

    const second = await importFindings(['DUAL-B1', 'DUAL-B2']);
    expect(second.statusCode).toBe(201);
    const afterSecond = await snapshotVersion();

    expect(afterSecond).not.toBe(afterFirst);
    expect((await projected(['DUAL-B1', 'DUAL-B2'])).map(row => row.revision)).toEqual([afterSecond, afterSecond]);
    // Hồ sơ không đổi thì không bị ghi lại, nên vẫn mang phiên bản của lần ghi đầu.
    expect((await projected(['DUAL-A1', 'DUAL-A2', 'DUAL-A3'])).map(row => row.revision)).toEqual([afterFirst, afterFirst, afterFirst]);
  }, 60_000);

  it('ngay sau lệnh ghi, vân tay trong bản chiếu khớp vân tay tính lại từ snapshot đọc về từ database', async () => {
    // JSONB lưu khóa theo độ dài rồi theo chữ cái, còn đối tượng trong bộ nhớ giữ thứ tự lúc được dựng.
    // Vân tay phụ thuộc thứ tự khóa thì hồ sơ vừa ghi luôn lệch khi đọc lại, và `assertCoverage` từ chối khởi động.
    const view = await verify.loadFindingRecordsView(pool as never, snapshotId);
    const report = verify.verifyFindingRecords(view!);

    expect(report.changed).toEqual([]);
    expect(report.clean).toBe(true);
  }, 60_000);

  it('bản chiếu hỏng thì cả lệnh bị hủy: snapshot không ghi và bộ nhớ trở về điểm kiểm tra', async () => {
    await pool.query(`
      CREATE OR REPLACE FUNCTION dual_write_poison() RETURNS trigger AS $$
      BEGIN
        IF NEW.cif = 'DUAL-POISON' THEN RAISE EXCEPTION 'bản chiếu bị từ chối cho kiểm thử'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await pool.query('DROP TRIGGER IF EXISTS dual_write_poison ON finding_records');
    await pool.query('CREATE TRIGGER dual_write_poison BEFORE INSERT OR UPDATE ON finding_records FOR EACH ROW EXECUTE FUNCTION dual_write_poison()');
    const before = await snapshotVersion();

    const rejected = await importFindings(['DUAL-POISON']);

    expect(rejected.statusCode).toBeGreaterThanOrEqual(500);
    expect(await snapshotVersion()).toBe(before);
    const stored = (await pool.query(
      "SELECT jsonb_path_exists(payload, '$.findings[*] ? (@.cif == \"DUAL-POISON\")') AS present FROM app_state_snapshots WHERE id = $1",
      [snapshotId],
    )).rows[0];
    expect(stored.present).toBe(false);

    // Lệnh hỏng không được để lại dấu vết trong bộ nhớ: lệnh kế tiếp ghi được và không mang hồ sơ hỏng theo.
    await pool.query('DROP TRIGGER dual_write_poison ON finding_records');
    const next = await importFindings(['DUAL-C1']);
    expect(next.statusCode).toBe(201);
    expect(await projected(['DUAL-POISON'])).toEqual([]);
    expect((await projected(['DUAL-C1'])).length).toBe(1);
  }, 60_000);

  it('đánh giá SLA vẫn chạy được và không làm bản chiếu lệch khỏi snapshot', async () => {
    const { evaluateCurrentSlaState } = await import('../../server/src/runtime/sla');
    const before = Number(await snapshotVersion());

    const result = await evaluateCurrentSlaState();

    expect(result.evaluatedCount).toBeGreaterThan(0);
    expect(Number(await snapshotVersion())).toBe(before + 1);
    const inSnapshot = (await pool.query(
      "SELECT count(*)::int AS total FROM app_state_snapshots, jsonb_array_elements(payload->'findings') AS item WHERE id = $1 AND item->>'cif' LIKE 'DUAL-%'",
      [snapshotId],
    )).rows[0].total;
    expect((await projected(['DUAL-A1', 'DUAL-A2', 'DUAL-A3', 'DUAL-B1', 'DUAL-B2', 'DUAL-C1'])).length).toBe(inSnapshot);
  }, 60_000);

  it('đối chiếu sau chuỗi lệnh thấy bản chiếu khớp snapshot, và thấy ngay khi một dòng bị sửa hoặc xóa tay', async () => {
    const view = await verify.loadFindingRecordsView(pool as never, snapshotId);
    expect(view).toBeDefined();
    expect(view!.revision).toBe(await snapshotVersion());
    const clean = verify.verifyFindingRecords(view!);
    expect(clean).toMatchObject({ clean: true, missing: [], unexpected: [], changed: [], ahead: [] });
    expect(clean.checked).toBe(view!.findings.length);

    await pool.query("UPDATE finding_records SET content_hash = 'sua-tay' WHERE cif = 'DUAL-A1'");
    await pool.query("DELETE FROM finding_records WHERE cif = 'DUAL-A2'");
    const drifted = verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!);

    expect(drifted.clean).toBe(false);
    expect(drifted.changed.map(entry => entry.reasons)).toEqual([['content_hash']]);
    expect(drifted.missing).toHaveLength(1);
  }, 60_000);

  it('hai instance cùng ghi đồng thời: không mất hồ sơ nào, không lệnh nào lỗi, bản chiếu vẫn khớp snapshot', async () => {
    const secondApp = await newInstance();

    const rounds = 4;
    const expected: string[] = [];
    for (let round = 1; round <= rounds; round += 1) {
      const fromFirst = [`DUAL-P${round}-A1`, `DUAL-P${round}-A2`];
      const fromSecond = [`DUAL-P${round}-B1`, `DUAL-P${round}-B2`];
      expected.push(...fromFirst, ...fromSecond);
      const [first, second] = await Promise.all([importVia(app, fromFirst), importVia(secondApp, fromSecond)]);
      const outcome = (response: { statusCode: number; body: string }) =>
        response.statusCode === 201 ? '201' : `${response.statusCode} ${JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(response.body) as Record<string, unknown>).filter(([key]) => !['type', 'title', 'status', 'detail'].includes(key))))}`;
      expect([first.statusCode, second.statusCode], `vòng ${round}: ${outcome(first)} | ${outcome(second)}`).toEqual([201, 201]);
    }

    const stored = (await pool.query(
      "SELECT item->>'cif' AS cif FROM app_state_snapshots, jsonb_array_elements(payload->'findings') AS item WHERE id = $1 AND item->>'cif' LIKE 'DUAL-P%'",
      [snapshotId],
    )).rows.map(row => String(row.cif));
    expect(stored.sort()).toEqual([...expected].sort());
    expect((await projected(expected)).map(row => row.cif).sort()).toEqual([...expected].sort());

    const report = verify.verifyFindingRecords((await verify.loadFindingRecordsView(pool as never, snapshotId))!);
    expect(report.changed).toEqual([]);
    expect(report.missing).toEqual([]);
    expect(report.ahead).toEqual([]);
  }, 120_000);

  it('xung đột hôm nay: sửa hai hồ sơ khác nhau thì cả hai qua, sửa cùng một hồ sơ từ bản đã cũ thì bên sau bị từ chối', async () => {
    const officer = { 'x-user-id': OFFICER };
    const create = async (cif: string) => {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/findings', headers: officer,
        payload: {
          channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', cif, customerName: `Khách hàng ${cif}`, ...unit,
          errorGroup: 'TD01', exposureAmount: 0, errorCode: 'DUAL.01', errorTitle: 'Mã lỗi kiểm tra xung đột', description: 'Dùng để đo hành vi xung đột.',
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as { id: string; version: number };
    };
    const first = await create('DUAL-X1');
    const second = await create('DUAL-X2');
    // Hai instance cùng nạp state lúc hai hồ sơ vừa được tạo. Mỗi instance chỉ được dùng cho một lệnh ghi, vì lệnh ghi thành công làm nó theo kịp.
    const forOtherFinding = await newInstance();
    const forSameFinding = await newInstance();
    const markSpecial = (target: TestApp, finding: { id: string; version: number }) => target.inject({
      method: 'PUT', url: `/api/v1/findings/${finding.id}/special-case`, headers: officer,
      payload: { isSpecialCase: true, expectedVersion: finding.version },
    });
    const storedVersion = async (id: string) => Number((await pool.query(
      "SELECT item->>'version' AS version FROM app_state_snapshots, jsonb_array_elements(payload->'findings') AS item WHERE id = $1 AND item->>'id' = $2",
      [snapshotId, id],
    )).rows[0].version);

    // Hai hồ sơ khác nhau: bên cũ không biết bên mới đã ghi, và phép gộp ba chiều ghép hai thay đổi.
    const byFirstInstance = await markSpecial(app, first);
    const bySecondInstance = await markSpecial(forOtherFinding, second);
    expect([byFirstInstance.statusCode, bySecondInstance.statusCode], `${byFirstInstance.body.slice(0, 160)} | ${bySecondInstance.body.slice(0, 160)}`).toEqual([200, 200]);
    expect(await storedVersion(first.id)).toBe(first.version + 1);
    expect(await storedVersion(second.id)).toBe(second.version + 1);

    // Cùng một hồ sơ: bản đã cũ còn giữ phiên bản cũ nên qua được kiểm tra expectedVersion của chính nó,
    // rồi bị phép gộp từ chối vì cả hai bên đều đổi version và updatedAt khác nhau.
    const sameFinding = await markSpecial(forSameFinding, first);
    expect(sameFinding.statusCode, sameFinding.body.slice(0, 300)).toBe(409);
    expect(sameFinding.json()).toMatchObject({ code: 'STATE_MERGE_CONFLICT' });
    expect(await storedVersion(first.id)).toBe(first.version + 1);
  }, 120_000);
});
