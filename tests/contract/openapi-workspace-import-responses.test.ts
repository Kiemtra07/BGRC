import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { newFinding, perform, read, setupActors, userId, type Actor, type Reply } from '../golden/harness';
import { violations, type Json } from './schema-violations';

/**
 * Nhóm route ghi thứ hai được đối chiếu với `docs/openapi.json`: vùng làm việc (nhận việc, theo dõi,
 * đánh dấu ưu tiên), bàn giao bước duyệt, nhập hàng loạt theo lô và bảng điều khiển báo cáo. Mỗi
 * lời gọi chạy thật qua `app.inject`; thân phản hồi được so với schema của đúng mã trạng thái.
 */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe('OpenAPI response schemas: vùng làm việc, bàn giao, nhập lô, bảng điều khiển', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;
  let keyCounter = 0;

  beforeAll(async () => {
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    await app.close();
  });

  const call = async (actor: Actor, method: Method, url: string, payload?: unknown, withKey = false): Promise<Reply> => {
    const response = await app.inject({
      method, url,
      headers: { 'x-user-id': userId(actor), ...(withKey ? { 'idempotency-key': `schema-${++keyCounter}` } : {}) },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    let body: Reply['body'] = null;
    try { body = response.json(); } catch { body = response.body; }
    return { status: response.statusCode, body };
  };

  /** So thân phản hồi với schema của (phương thức, route, mã trạng thái), sau khi kiểm mã trạng thái. */
  const expectMatches = (method: string, route: string, status: number, reply: Reply): void => {
    expect(reply.status, `${method} ${route}: ${JSON.stringify(reply.body)}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, reply.body, components), `${method} ${route}`).toEqual([]);
  };

  it('nhận việc, theo dõi và đánh dấu ưu tiên', async () => {
    const accepted = await call('SUPERVISOR', 'PUT', '/api/v1/workspace/accepted', { targetType: 'CUSTOMER', branchCode: '635', cif: '10482910' });
    expectMatches('PUT', '/api/v1/workspace/accepted', 200, accepted);

    const watched = await call('SUPERVISOR', 'PUT', '/api/v1/workspace/watch-targets', { targetType: 'BRANCH', branchCode: '635' });
    expectMatches('PUT', '/api/v1/workspace/watch-targets', 200, watched);

    const starred = await call('SUPERVISOR', 'PATCH', `/api/v1/workspace/watch-targets/${watched.body.id}/priority`, { isPriority: true });
    expectMatches('PATCH', '/api/v1/workspace/watch-targets/{id}/priority', 200, starred);
  });

  it('bàn giao bước kiểm soát sang người khác trong cùng chi nhánh', async () => {
    const id = await newFinding();
    expect((await perform(id, { actor: 'BRANCH_INPUT', action: 'SUBMIT_BRANCH' })).reply.status).toBe(200);
    const version = (await read(id)).body.version as number;
    const handover = await call('ADMIN', 'POST', '/api/v1/admin/handovers', {
      fromUserId: userId('BRANCH_CONTROLLER'), toUserId: userId('BRANCH_CONTROLLER_OTHER'), reason: 'Kiểm schema phản hồi bàn giao.',
      items: [{ findingId: id, stage: 'BRANCH_CONTROLLER', expectedVersion: version }],
    });
    expectMatches('POST', '/api/v1/admin/handovers', 200, handover);
    expect(handover.body.moved, 'bàn giao phải chuyển được một bước, nếu không bài chỉ kiểm phản hồi rỗng').toBe(1);
  });

  it('lập lô, nhập từng đợt và nhập thẳng', async () => {
    let n = 0;
    const row = () => {
      n += 1;
      return {
        channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', clusterName: 'Cụm Tây Nguyên', branchCode: '635',
        branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1', auditDate: '2024-10-31', errorTitle: 'Hồ sơ nhập kiểm schema',
        description: 'Dữ liệu hợp lệ để kiểm schema phản hồi nhập lô.', exposureAmount: 1,
        cif: `SCH-${String(n).padStart(4, '0')}`, customerName: `Khách kiểm schema ${n}`, errorCode: `TD96.${String(n).padStart(2, '0')}`,
      };
    };

    const staged = await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings/stage', { sourceFileName: 'kiem-schema.xlsx', sourceType: 'XLSX', rows: [row(), row()] }, true);
    expectMatches('POST', '/api/v1/imports/findings/stage', 201, staged);

    const committed = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${staged.body.id ?? staged.body.batchId}/commit`, { maxRows: 10, allowPartial: false }, true);
    expectMatches('POST', '/api/v1/imports/findings/{batchId}/commit', 200, committed);

    const direct = await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings', { sourceFileName: 'nhap-thang.xlsx', sourceType: 'XLSX', rows: [row()] }, true);
    expectMatches('POST', '/api/v1/imports/findings', 201, direct);
  });

  it('bảng điều khiển báo cáo và khoan xuống một nhóm', async () => {
    const definition = await call('ADMIN', 'POST', '/api/v1/reports/definitions', { name: 'Báo cáo cho bảng điều khiển kiểm schema', exportColumns: ['dimension.branch'], visibility: 'PRIVATE' });
    expect(definition.status, JSON.stringify(definition.body)).toBe(201);
    const dashboard = await call('ADMIN', 'POST', '/api/v1/reports/dashboards', {
      name: 'Bảng kiểm schema', reportDefinitionIds: [definition.body.id], visibility: 'ROLE_SHARED', sharedWithRoles: ['INTERNAL_OFFICER'],
    });
    expectMatches('POST', '/api/v1/reports/dashboards', 201, dashboard);

    const run = await call('ADMIN', 'POST', '/api/v1/reports/runs', { groupBy: 'dimension.branch', metrics: ['metric.finding_count'] });
    expect(run.status).toBe(200);
    const group = run.body.groups[0];
    expect(group, 'cần ít nhất một nhóm để khoan').toBeDefined();
    const drill = await call('ADMIN', 'POST', '/api/v1/reports/drill', { query: { groupBy: 'dimension.branch', metrics: ['metric.finding_count'] }, rowKey: group.key, pageSize: 5 });
    expectMatches('POST', '/api/v1/reports/drill', 200, drill);
  });
});
