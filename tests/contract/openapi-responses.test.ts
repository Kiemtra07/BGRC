import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { violations, type Json } from './schema-violations';

/**
 * Schema phản hồi trong docs/openapi.json được suy ra từ kiểu TypeScript của hàm xử lý. Kiểu chỉ là
 * lời hứa lúc biên dịch: dữ liệu đọc từ kho có thể mang null hay thiếu trường mà kiểu không nói.
 * Bài này gọi thật các route đọc và kiểm phản hồi với schema, để tài liệu không hứa điều máy chủ
 * không giữ.
 */

const adminHeaders = { 'x-user-id': 'user-admin' };

describe('OpenAPI response schemas against real responses', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => {
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  const jsonSchemaOf = (route: string, method: string, status: number): Json | undefined =>
    document.paths[route]?.[method]?.responses?.[String(status)]?.content?.['application/json']?.schema;

  const check = async (route: string, url: string): Promise<{ status: number; problems: string[] } | undefined> => {
    const response = await app.inject({ method: 'GET', url, headers: adminHeaders });
    if (response.statusCode !== 200) return undefined;
    const schema = jsonSchemaOf(route, 'get', 200);
    if (!schema) return undefined;
    return { status: response.statusCode, problems: violations(schema, response.json(), components) };
  };

  it('mọi GET không cần tham số trả đúng dạng đã khai báo', async () => {
    const routes = Object.entries(document.paths as Json)
      .filter(([route, item]) => !route.includes('{') && (item as Json).get)
      .map(([route]) => route);
    const failures: string[] = [];
    let checked = 0;
    for (const route of routes) {
      const result = await check(route, route);
      if (!result) continue;
      checked += 1;
      failures.push(...result.problems.slice(0, 3).map(problem => `GET ${route} ${problem}`));
    }
    expect(failures).toEqual([]);
    // Nếu bài không kiểm được route nào thì nó không bảo vệ điều gì: giữ một ngưỡng tối thiểu.
    expect(checked).toBeGreaterThanOrEqual(20);
  });

  it('hồ sơ, danh sách hồ sơ và hồ sơ theo khách hàng trả đúng dạng đã khai báo', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/findings?limit=5', headers: adminHeaders });
    expect(list.statusCode).toBe(200);
    const first = (Array.isArray(list.json()) ? list.json() : list.json().items)[0] as { id: string };
    const targets: Array<[string, string]> = [
      ['/api/v1/findings', '/api/v1/findings?limit=5'],
      ['/api/v1/findings/{id}', `/api/v1/findings/${first.id}`],
      ['/api/v1/customers/{cif}/case', '/api/v1/customers/10482910/case'],
    ];
    const failures: string[] = [];
    for (const [route, url] of targets) {
      const result = await check(route, url);
      expect(result, `${url} không trả 200 có schema`).toBeDefined();
      failures.push(...result!.problems.slice(0, 3).map(problem => `GET ${route} ${problem}`));
    }
    expect(failures).toEqual([]);
  });

  describe('route ghi', () => {
    type Method = 'POST' | 'PATCH' | 'PUT';
    // Mỗi lời gọi kiểm mã trạng thái rồi kiểm thân với schema của đúng mã đó; trả thân để bước sau dùng id vừa tạo.
    const exercise = async (method: Method, route: string, url: string, status: number, payload: object, headers: Record<string, string> = adminHeaders): Promise<Json> => {
      const response = await app.inject({ method, url, headers, payload });
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
      const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
      expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
      expect(violations(schema!, response.json(), components), `${method} ${route}`).toEqual([]);
      return response.json();
    };

    it('chuyên đề, đơn vị và người dùng', async () => {
      const campaign = await exercise('POST', '/api/v1/admin/campaigns', '/api/v1/admin/campaigns', 201, {
        code: 'CD-OPENAPI', name: 'Chuyên đề kiểm schema', decisionNo: '01/QĐ-OPENAPI',
        startDate: '2026-08-01', endDate: '2026-09-30', leadUserId: 'user-internal-supervisor',
        members: [{ userId: 'user-internal-supervisor', memberRole: 'LEAD', assignedBranchCodes: ['635'] }],
        branchCodes: ['635'], reportChannelIds: ['chan-audit-bgs'],
      });
      await exercise('PATCH', '/api/v1/admin/campaigns/{id}', `/api/v1/admin/campaigns/${campaign.id}`, 200, { name: 'Chuyên đề kiểm schema (đổi tên)', expectedVersion: campaign.version });

      const units = (await app.inject({ method: 'GET', url: '/api/v1/admin/org-units', headers: adminHeaders })).json() as Array<{ id: string; type: string }>;
      const headOffice = units.find(unit => unit.type === 'HEAD_OFFICE')!;
      const cluster = await exercise('POST', '/api/v1/admin/org-units', '/api/v1/admin/org-units', 200, { code: 'CUM-OPENAPI', name: 'Cụm kiểm schema', type: 'CLUSTER', parentId: headOffice.id, isActive: true });
      await exercise('PATCH', '/api/v1/admin/org-units/{id}', `/api/v1/admin/org-units/${cluster.id}`, 200, { name: 'Cụm kiểm schema (đổi tên)', expectedUpdatedAt: cluster.updatedAt });

      await exercise('POST', '/api/v1/admin/users', '/api/v1/admin/users', 200, {
        fullName: 'Người dùng kiểm schema', email: 'openapi.schema@bank.com.vn', portal: 'BRANCH', roles: ['BRANCH_INPUT'], primaryRole: 'BRANCH_INPUT',
        branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', department: 'Phòng QLKH 2', isActive: true,
      });
    });

    it('báo cáo đã lưu, chạy báo cáo và nháp cá nhân', async () => {
      const definition = await exercise('POST', '/api/v1/reports/definitions', '/api/v1/reports/definitions', 201, { name: 'Tồn đọng theo chi nhánh', exportColumns: ['dimension.branch'], visibility: 'PRIVATE' });
      await exercise('PATCH', '/api/v1/reports/definitions/{id}', `/api/v1/reports/definitions/${definition.id}`, 200, { name: 'Tồn đọng theo chi nhánh (chuẩn)' });
      await exercise('POST', '/api/v1/reports/runs', '/api/v1/reports/runs', 200, { groupBy: 'dimension.branch', metrics: ['metric.finding_count'] });
      await exercise('PUT', '/api/v1/me/drafts/{scope}', '/api/v1/me/drafts/grid-explanations', 200,
        { drafts: { 'find-001': { text: 'Đã bổ sung quy trình', updatedAt: new Date().toISOString() } } }, { 'x-user-id': 'user-branch-635' });
    });

    it('thao tác quy trình trả hồ sơ đã cập nhật', async () => {
      const makeUser = async (role: 'BRANCH_INPUT' | 'BRANCH_CONTROLLER', email: string, department: string): Promise<string> => {
        const created = await exercise('POST', '/api/v1/admin/users', '/api/v1/admin/users', 200, {
          fullName: `Kiểm schema ${role}`, email, portal: 'BRANCH', roles: [role], primaryRole: role,
          branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', department, isActive: true,
        });
        return (created as { user: { id: string } }).user.id;
      };
      const input = await makeUser('BRANCH_INPUT', 'openapi.flow.input@bank.com.vn', 'Phòng QLKH 2');
      const controller = await makeUser('BRANCH_CONTROLLER', 'openapi.flow.controller@bank.com.vn', 'Phòng Kiểm soát chi nhánh');
      const version = ((await app.inject({ method: 'GET', url: '/api/v1/findings/find-002', headers: adminHeaders })).json() as { version: number }).version;

      const returned = await exercise('POST', '/api/v1/findings/{id}/actions/branch-control-reject', '/api/v1/findings/find-002/actions/branch-control-reject', 200,
        { expectedVersion: version, reason: 'Trả về để kiểm schema phản hồi.' }, { 'x-user-id': controller, 'idempotency-key': 'openapi-return' });
      await exercise('POST', '/api/v1/findings/{id}/actions/submit-branch', '/api/v1/findings/find-002/actions/submit-branch', 200,
        { expectedVersion: returned.version, resolutionNotes: 'Nộp lại để kiểm schema phản hồi.', nextApproverUserId: controller }, { 'x-user-id': input, 'idempotency-key': 'openapi-submit' });
    });
  });

  it('bộ kiểm thật sự bắt được sai lệch', () => {
    const schema = { type: 'object', required: ['a'], properties: { a: { type: 'number' }, b: { type: 'string', enum: ['x'] } } };
    expect(violations(schema, { a: 1, b: 'x' }, {})).toEqual([]);
    expect(violations(schema, { b: 'x' }, {})).toHaveLength(1);
    expect(violations(schema, { a: null }, {})).toHaveLength(1);
    expect(violations(schema, { a: 1, b: 'y' }, {})).toHaveLength(1);
    expect(violations({ $ref: '#/components/schemas/T' }, 5, { T: { type: 'string' } })).toHaveLength(1);
  });
});
