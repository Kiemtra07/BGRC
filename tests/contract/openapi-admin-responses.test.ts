import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { oneTierChannelPayload, setupActors, userId, type Actor, type Reply } from '../golden/harness';
import { violations, type Json } from './schema-violations';

/**
 * Nhóm route ghi quản trị được đối chiếu với `docs/openapi.json`: loại báo cáo (tạo, sửa), tài
 * khoản (sửa, đặt lại mật khẩu, nhập lô), nhập lô đơn vị, danh mục báo cáo, xóa nhật ký thử và
 * lượt bảo trì SLA theo lịch. Chạy thật qua `app.inject`
 * bằng tài khoản admin. Ở chế độ test, cổng xác thực lại gần đây (`requireRecentStepUp`) nhận tiêu
 * đề `x-user-id` nên không cần phiên; lượt bảo trì dùng khóa cron đặt riêng cho bài này.
 *
 * Phản hồi đặt lại mật khẩu và nhập lô mang mật khẩu tạm. Bài chỉ so hình dạng và không in thân
 * phản hồi ra.
 */

type Method = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

const cronSecret = 'cron-secret-for-schema-tests';

describe('OpenAPI response schemas: quản trị loại báo cáo, tài khoản và bảo trì', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => {
    process.env.CRON_SECRET = cronSecret;
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    delete process.env.CRON_SECRET;
    await app.close();
  });

  const call = async (actor: Actor, method: Method, url: string, payload: unknown, extraHeaders: Record<string, string> = {}): Promise<Reply> => {
    const response = await app.inject({
      method, url, headers: { 'x-user-id': userId(actor), ...extraHeaders },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    let body: Reply['body'] = null;
    try { body = response.json(); } catch { body = response.body; }
    return { status: response.statusCode, body };
  };

  /** Như bài kiểm các nhóm khác, nhưng thông báo lỗi chỉ nêu mã trạng thái, không kèm thân (có thể chứa mật khẩu tạm). */
  const expectMatches = (method: string, route: string, status: number, reply: Reply): void => {
    expect(reply.status, `${method} ${route} trả ${reply.status}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, reply.body, components), `${method} ${route}`).toEqual([]);
  };

  it('tạo và sửa loại báo cáo', async () => {
    const created = await call('ADMIN', 'POST', '/api/v1/admin/channels', oneTierChannelPayload('SCHEMA_ONE_TIER'));
    expectMatches('POST', '/api/v1/admin/channels', 200, created);

    const patched = await call('ADMIN', 'PATCH', `/api/v1/admin/channels/${created.body.id}`, { name: 'Loại báo cáo kiểm schema (đổi tên)' });
    expectMatches('PATCH', '/api/v1/admin/channels/{id}', 200, patched);
  });

  it('sửa tài khoản và đặt lại mật khẩu', async () => {
    const patched = await call('ADMIN', 'PATCH', `/api/v1/admin/users/${userId('VIEWER')}`, { fullName: 'Người xem đã đổi tên kiểm schema' });
    expectMatches('PATCH', '/api/v1/admin/users/{id}', 200, patched);

    const reset = await call('ADMIN', 'POST', `/api/v1/admin/users/${userId('VIEWER')}/password`, {});
    expectMatches('POST', '/api/v1/admin/users/{id}/password', 200, reset);
  });

  it('nhập lô tài khoản trả danh sách tạo được và dòng lỗi', async () => {
    const imported = await call('ADMIN', 'POST', '/api/v1/admin/users/imports/commit', {
      rows: [{
        rowNumber: 2,
        user: {
          fullName: 'Cán bộ nhập lô kiểm schema', email: 'schema.batch.635@bank.com.vn', portal: 'BRANCH', roles: ['BRANCH_INPUT'], primaryRole: 'BRANCH_INPUT',
          branchCode: '635', department: 'Phòng QLKH 1', isActive: true,
        },
      }],
    }, { 'idempotency-key': 'schema-user-import-1' });
    expectMatches('POST', '/api/v1/admin/users/imports/commit', 201, imported);
    expect(imported.body.created, 'phải tạo được ít nhất một tài khoản để bài không chỉ kiểm phản hồi rỗng').toHaveLength(1);
  });

  it('nhập lô đơn vị, ghi danh mục báo cáo và xóa nhật ký thử', async () => {
    const imported = await call('ADMIN', 'POST', '/api/v1/admin/org-units/imports/commit', {
      rows: [{ rowNumber: 2, unit: { code: 'CUM-LO-SCHEMA', name: 'Cụm nhập lô kiểm schema', type: 'CLUSTER', parentId: 'org-ho', isActive: true } }],
    });
    expectMatches('POST', '/api/v1/admin/org-units/imports/commit', 201, imported);
    expect(imported.body.created, 'phải tạo được ít nhất một đơn vị').toHaveLength(1);

    // Ghi lại đúng danh mục đang có: kiểm dạng phản hồi mà không đổi nội dung.
    const current = (await app.inject({ method: 'GET', url: '/api/v1/admin/report-catalog', headers: { 'x-user-id': userId('ADMIN') } })).json() as Json;
    const saved = await call('ADMIN', 'PUT', '/api/v1/admin/report-catalog', {
      expectedVersion: current.version,
      fields: (current.fields as Json[]).map(field => ({
        key: field.key, label: field.label, isActive: field.isActive, filterable: field.filterable, groupable: field.groupable,
        exportable: field.exportable, defaultExport: field.defaultExport, sortOrder: field.sortOrder, hiddenForRoles: field.hiddenForRoles ?? [],
      })),
      metrics: (current.metrics as Json[]).map(metric => ({
        key: metric.key, label: metric.label, isActive: metric.isActive, sortOrder: metric.sortOrder, hiddenForRoles: metric.hiddenForRoles ?? [],
      })),
    });
    expectMatches('PUT', '/api/v1/admin/report-catalog', 200, saved);

    const cleared = await call('ADMIN', 'DELETE', '/api/v1/admin/audit-events', undefined);
    expectMatches('DELETE', '/api/v1/admin/audit-events', 200, cleared);
  });

  it('lượt bảo trì SLA theo lịch', async () => {
    const run = await app.inject({ method: 'POST', url: '/api/v1/internal/sla/run', headers: { authorization: `Bearer ${cronSecret}` } });
    let body: Reply['body'] = null;
    try { body = run.json(); } catch { body = run.body; }
    expectMatches('POST', '/api/v1/internal/sla/run', 200, { status: run.statusCode, body });
  });
});
