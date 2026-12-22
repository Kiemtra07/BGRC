import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import {
  driveTo, newFinding, perform, read, send, setupActors, uploadEvidence, userId,
  type Action, type Actor, type Reply,
} from '../golden/harness';
import { violations, type Json } from './schema-violations';

/**
 * Phần còn thiếu của `openapi-responses.test.ts`: các route ghi trên hồ sơ. Mỗi lời gọi chạy thật
 * qua `app.inject` rồi so thân phản hồi với schema mà `docs/openapi.json` khai báo cho đúng mã
 * trạng thái đó. Những route này đều ghi qua `commitFindings`, nên bài còn giữ cho cửa ghi đó trả
 * về đúng dạng đã hứa khi bước B3 trở đi đổi nơi lưu.
 *
 * Dùng khung của kịch bản vàng (`tests/golden/harness.ts`) để dựng tác nhân và đưa hồ sơ tới đúng
 * trạng thái; chỉ bước cần kiểm mới được so schema.
 */

describe('OpenAPI response schemas: route ghi trên hồ sơ', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => {
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    await app.close();
  });

  /** So thân phản hồi với schema của (phương thức, route, mã trạng thái), sau khi kiểm mã trạng thái. */
  const expectMatches = (method: string, route: string, status: number, reply: Reply): void => {
    expect(reply.status, `${method} ${route}: ${JSON.stringify(reply.body)}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, reply.body, components), `${method} ${route}`).toEqual([]);
  };

  const step = async (id: string, actor: Actor, action: Action, body?: Record<string, unknown>): Promise<Reply> => (await perform(id, { actor, action, body })).reply;

  const accept = (id: string, actor: Actor): Promise<Reply> => step(id, actor, 'ACCEPT_SUBITEMS');

  const withFollow = (method: 'PUT' | 'DELETE', id: string): Promise<Reply> => app.inject({
    method, url: `/api/v1/findings/${id}/follow`, headers: { 'x-user-id': userId('INTERNAL_OFFICER') },
  }).then(response => ({ status: response.statusCode, body: response.json() }));

  it('tạo hồ sơ, dấu sao, thêm và duyệt mục con, theo dõi, tải minh chứng', async () => {
    const created = await send('INTERNAL_OFFICER', 'POST', '/api/v1/findings', {
      channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', cif: 'SCHEMA-00001', customerName: 'Khách hàng kiểm schema',
      clusterName: 'Cụm TP. Hồ Chí Minh', branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', department: 'Phòng QLKH 2',
      errorGroup: 'TD01', exposureAmount: 0, errorCode: 'SCHEMA.01', errorTitle: 'Mã lỗi kiểm schema', description: 'Nội dung sai sót dùng để kiểm schema.',
    });
    expectMatches('POST', '/api/v1/findings', 200, created);
    const id = created.body.id as string;

    const starred = await send('INTERNAL_OFFICER', 'PUT', `/api/v1/findings/${id}/special-case`, { isSpecialCase: true, expectedVersion: created.body.version });
    expectMatches('PUT', '/api/v1/findings/{id}/special-case', 200, starred);

    const added = await send('INTERNAL_OFFICER', 'POST', `/api/v1/findings/${id}/sub-items`, { content: 'Ý sai sót bổ sung để kiểm schema.', expectedVersion: starred.body.version });
    expectMatches('POST', '/api/v1/findings/{id}/sub-items', 201, added);

    expectMatches('PUT', '/api/v1/findings/{id}/follow', 200, await withFollow('PUT', id));
    expectMatches('DELETE', '/api/v1/findings/{id}/follow', 200, await withFollow('DELETE', id));

    expectMatches('POST', '/api/v1/findings/{id}/evidence', 200, await uploadEvidence(id));

    // Duyệt mục con cần hồ sơ đã nộp và người kiểm soát đúng chi nhánh.
    expect((await step(id, 'BRANCH_INPUT', 'SUBMIT_BRANCH')).status).toBe(200);
    expectMatches('POST', '/api/v1/findings/{id}/sub-items/review', 200, await accept(id, 'BRANCH_CONTROLLER'));
  });

  it('kiểm soát chi nhánh đồng ý, giao lại bước duyệt', async () => {
    const id = await newFinding();
    expect((await step(id, 'BRANCH_INPUT', 'SUBMIT_BRANCH')).status).toBe(200);
    const version = (await read(id)).body.version as number;
    const reassigned = await step(id, 'ADMIN', 'REASSIGN', {
      expectedVersion: version, stage: 'BRANCH_CONTROLLER', assigneeUserId: userId('BRANCH_CONTROLLER_OTHER'), reason: 'Kiểm schema phản hồi giao lại.',
    });
    expectMatches('POST', '/api/v1/findings/{id}/approval-route/reassign', 200, reassigned);

    expect((await accept(id, 'BRANCH_CONTROLLER_OTHER')).status).toBe(200);
    const approved = await step(id, 'BRANCH_CONTROLLER_OTHER', 'BRANCH_CONTROL_APPROVE');
    expectMatches('POST', '/api/v1/findings/{id}/actions/branch-control-approve', 200, approved);
  });

  it('lãnh đạo chi nhánh đồng ý và chuyển trả', async () => {
    const rejected = await newFinding({ star: true });
    await driveTo(rejected, 'SUBMITTED_BRANCH_LEADER');
    expectMatches('POST', '/api/v1/findings/{id}/actions/branch-leader-reject', 200, await step(rejected, 'BRANCH_LEADER', 'BRANCH_LEADER_REJECT'));

    const approved = await newFinding({ star: true });
    await driveTo(approved, 'SUBMITTED_BRANCH_LEADER');
    expect((await accept(approved, 'BRANCH_LEADER')).status).toBe(200);
    expectMatches('POST', '/api/v1/findings/{id}/actions/branch-leader-approve', 200, await step(approved, 'BRANCH_LEADER', 'BRANCH_LEADER_APPROVE'));
  });

  it('Hội sở bỏ lỗi và chuyển trả', async () => {
    const waived = await newFinding();
    await driveTo(waived, 'SUBMITTED_INTERNAL');
    expect((await accept(waived, 'INTERNAL_APPROVER')).status).toBe(200);
    expectMatches('POST', '/api/v1/findings/{id}/actions/internal-waive', 200, await step(waived, 'INTERNAL_APPROVER', 'INTERNAL_WAIVE'));

    const rejected = await newFinding();
    await driveTo(rejected, 'SUBMITTED_INTERNAL');
    expect((await accept(rejected, 'INTERNAL_APPROVER')).status).toBe(200);
    expectMatches('POST', '/api/v1/findings/{id}/actions/internal-reject', 200, await step(rejected, 'INTERNAL_APPROVER', 'INTERNAL_REJECT'));
  });
});
