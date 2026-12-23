/**
 * Phần bản chụp cho ứng dụng làm việc khi mất mạng: kết quả tính sẵn của từng thao tác phải bằng đúng
 * kết quả khi chạy thao tác đó thật, và gửi lại một thao tác không được làm nó chạy hai lần.
 */
import { describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { appState } from '../../server/src/runtime/state';

const get = async (url: string, userId: string) => (await app.inject({ method: 'GET', url, headers: { 'x-user-id': userId } })).json();
const send = (method: 'POST' | 'PUT' | 'PATCH', url: string, userId: string, payload: object, key?: string) => app.inject({
  method, url, payload, headers: { 'x-user-id': userId, ...(key ? { 'idempotency-key': key } : {}) },
});

const BRANCH = 'user-branch-635';
const CONTROLLER = 'user-branch-controller-635';
const SUPERVISOR = 'user-internal-supervisor';
const ADMIN = 'user-admin';

async function item(userId: string, findingId: string): Promise<any> {
  const page = await get('/api/v1/sync/snapshot?limit=500', userId);
  return page.items.find((entry: any) => entry.detail.id === findingId);
}

/** Bỏ các mốc thời gian: kết quả tính sẵn và kết quả thật chạy ở hai thời điểm khác nhau. */
const timeless = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null, (key, entry) => (/At$/.test(key) ? undefined : entry)));

const decisive = (finding: any) => timeless({
  workflowStatus: finding.workflowStatus, allowedActions: finding.allowedActions, slaStatus: finding.slaStatus,
  routeWorkflowType: finding.routeWorkflowType, rejectedFromStage: finding.rejectedFromStage, rejectedByUserName: finding.rejectedByUserName,
  approvalRoute: finding.approvalRoute,
});

/** Chạy lệnh thật và đòi nó khớp kết quả đã tính sẵn trong bản chụp ngay trước đó. */
async function runsAsPromised(userId: string, findingId: string, command: string, body: object): Promise<void> {
  const before = await item(userId, findingId);
  const promised = before.offline.actions[command];
  expect(promised, `${command} phải có kết quả tính sẵn`).toBeDefined();
  const path = command.toLowerCase().replaceAll('_', '-');
  const response = await send('POST', `/api/v1/findings/${findingId}/actions/${path}`, userId, { expectedVersion: before.detail.version, ...body }, `offline-${findingId}-${command}`);
  expect(response.json()).toMatchObject({ id: findingId });
  expect(response.statusCode).toBe(200);
  const actual = await get(`/api/v1/findings/${findingId}`, userId);
  expect(decisive(promised.finding)).toEqual(decisive(actual));
  expect(actual.version).toBe(before.detail.version + 1);
  expect(timeless(promised.route)).toEqual(timeless(await get(`/api/v1/findings/${findingId}/approval-route`, userId)));
  expect(promised.can).toEqual((await item(userId, findingId)).offline?.can ?? { addSubItem: false, reviewSubItems: false, addEvidence: false, setSpecialCase: false });
}

async function acceptAll(userId: string, findingId: string): Promise<void> {
  const detail = await get(`/api/v1/findings/${findingId}`, userId);
  const decisions = detail.subItems.map((sub: any) => ({ subItemId: sub.id, decision: 'ACCEPT' }));
  expect((await send('POST', `/api/v1/findings/${findingId}/sub-items/review`, userId, { decisions, reviewNote: 'Đã đối chiếu đủ.' })).statusCode).toBe(200);
}

function addEvidence(findingId: string): void {
  appState.evidences.push({
    id: `ev-offline-${findingId}`, findingId, status: 'AVAILABLE', fileName: 'a.pdf', mimeType: 'application/pdf', fileSize: 10,
    driveFileId: `local-offline-${findingId}`, createdAt: '2026-06-01T00:00:00.000Z', uploadedByUserId: BRANCH,
  } as (typeof appState.evidences)[number]);
}

/** Một hồ sơ mới của chi nhánh 635, thuộc khách hàng riêng để dấu sao không đụng hồ sơ khác. */
function freshFinding(id: string, cif: string, workflowStatus: 'PENDING' | 'SUBMITTED_BRANCH' | 'SUBMITTED_INTERNAL' = 'PENDING'): void {
  const base = appState.findings.find(finding => finding.id === 'find-001')!;
  appState.findings.push({
    ...structuredClone(base), id, cif, workflowStatus, version: 1, approvalRoute: undefined, isSpecialCase: false,
    subItems: [{ id: `sub-${id}`, findingId: id, content: 'Thiếu chữ ký trên biên bản.', order: 1, status: 'OPEN', createdAt: base.createdAt, updatedAt: base.createdAt }],
  });
}

describe('bản chụp kèm kết quả tính sẵn', () => {
  it('đi trọn đường duyệt: nộp, kiểm soát đồng ý, hội sở đóng lỗi', async () => {
    addEvidence('find-001');
    const pending = await item(BRANCH, 'find-001');
    expect(pending.offline.can).toMatchObject({ addEvidence: true, reviewSubItems: false });
    expect(Object.keys(pending.offline.actions)).toEqual(['SUBMIT_BRANCH']);
    expect(pending.offline.submitOptions).toEqual(await get('/api/v1/findings/find-001/submit-route-options', BRANCH));
    expect(pending.offline.nextApprovers).toEqual(await get('/api/v1/findings/find-001/next-approvers', BRANCH));

    await runsAsPromised(BRANCH, 'find-001', 'SUBMIT_BRANCH', { resolutionNotes: 'Đã bổ sung đủ chứng từ.' });
    expect((await item(CONTROLLER, 'find-001')).offline.can.reviewSubItems).toBe(true);
    await acceptAll(CONTROLLER, 'find-001');
    await runsAsPromised(CONTROLLER, 'find-001', 'BRANCH_CONTROL_APPROVE', {});
    await acceptAll(SUPERVISOR, 'find-001');
    await runsAsPromised(SUPERVISOR, 'find-001', 'INTERNAL_WAIVE', { decisionNumber: 'CV-01/2026' });
  });

  it('chuyển trả ở chi nhánh và ở hội sở', async () => {
    freshFinding('find-return-branch', '90000006', 'SUBMITTED_BRANCH');
    freshFinding('find-return-internal', '90000007', 'SUBMITTED_INTERNAL');
    await runsAsPromised(CONTROLLER, 'find-return-branch', 'BRANCH_CONTROL_REJECT', { reason: 'Thiếu biên bản kiểm tra.' });
    await runsAsPromised(SUPERVISOR, 'find-return-internal', 'INTERNAL_REJECT', { reason: 'Chưa đủ căn cứ bỏ lỗi.' });
  });

  it('luồng một cấp có thêm kết quả cho trường hợp người nộp chọn thêm bước kiểm soát', async () => {
    freshFinding('find-one-tier', '90000001');
    const finding = appState.findings.find(entry => entry.id === 'find-one-tier')!;
    finding.channelVersionId = undefined;
    finding.channelId = 'channel-one-tier';
    appState.reportChannels.push({ ...structuredClone(appState.reportChannels[0]!), id: 'channel-one-tier', workflowConfig: { ...appState.reportChannels[0]!.workflowConfig!, workflowType: 'ONE_TIER' } });
    const actions = (await item(BRANCH, 'find-one-tier')).offline.actions;
    expect(actions.SUBMIT_BRANCH.finding.workflowStatus).toBe('SUBMITTED_INTERNAL');
    expect(actions['SUBMIT_BRANCH+TWO_TIER'].finding.workflowStatus).toBe('SUBMITTED_BRANCH');
  });

  it('đảo dấu sao thì dùng đúng khối đã tính cho trường hợp đảo', async () => {
    freshFinding('find-star-route', '90000005');
    const toggled = (await item(BRANCH, 'find-star-route')).offline.toggled;
    expect((await send('PUT', '/api/v1/findings/find-star-route/special-case', BRANCH, { isSpecialCase: true, expectedVersion: 1 })).statusCode).toBe(200);
    const after = await item(BRANCH, 'find-star-route');
    expect(timeless(toggled.route)).toEqual(timeless(after.approvalRoute));
    expect(toggled.submitOptions).toEqual(after.offline.submitOptions);
    expect(timeless(toggled.actions.SUBMIT_BRANCH)).toEqual(timeless(after.offline.actions.SUBMIT_BRANCH));
  });

  it('chỉ kèm kết quả cho người được làm, và không đổi dữ liệu web', async () => {
    freshFinding('find-untouched', '90000002');
    const before = JSON.stringify([appState.findings, appState.workflowEvents]);
    const officer = await item('user-internal-officer', 'find-untouched');
    expect(officer.offline.actions).toEqual({});
    expect(officer.offline.can).toMatchObject({ addSubItem: true, addEvidence: false, reviewSubItems: false });
    await item(BRANCH, 'find-untouched');
    expect(JSON.stringify([appState.findings, appState.workflowEvents])).toBe(before);
  });
});

describe('gửi lại cùng một thao tác', () => {
  it('không thêm ý sai sót lần hai', async () => {
    freshFinding('find-retry-sub', '90000003');
    const payload = { content: 'Hợp đồng thiếu phụ lục.', expectedVersion: 1 };
    const first = await send('POST', '/api/v1/findings/find-retry-sub/sub-items', SUPERVISOR, payload, 'retry-sub-1');
    const again = await send('POST', '/api/v1/findings/find-retry-sub/sub-items', SUPERVISOR, payload, 'retry-sub-1');
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.json()).toEqual(first.json());
    expect(appState.findings.find(finding => finding.id === 'find-retry-sub')!.subItems).toHaveLength(2);
  });

  it('không đánh dấu sao lần hai', async () => {
    freshFinding('find-retry-star', '90000004');
    const payload = { isSpecialCase: true, expectedVersion: 1 };
    const first = await send('PUT', '/api/v1/findings/find-retry-star/special-case', BRANCH, payload, 'retry-star-1');
    const again = await send('PUT', '/api/v1/findings/find-retry-star/special-case', BRANCH, payload, 'retry-star-1');
    expect([first.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(appState.findings.find(finding => finding.id === 'find-retry-star')!.version).toBe(2);
  });

  it('không đánh giá ý sai sót lần hai', async () => {
    addEvidence('find-004');
    const detail = await get('/api/v1/findings/find-004', CONTROLLER);
    const payload = { decisions: detail.subItems.map((sub: any) => ({ subItemId: sub.id, decision: 'ACCEPT' })), reviewNote: 'Đạt yêu cầu.' };
    await send('POST', '/api/v1/findings/find-004/sub-items/review', CONTROLLER, payload, 'retry-review-1');
    const again = await send('POST', '/api/v1/findings/find-004/sub-items/review', CONTROLLER, payload, 'retry-review-1');
    expect(again.statusCode).toBe(200);
    expect((await get('/api/v1/findings/find-004', CONTROLLER)).version).toBe(detail.version + 1);
  });
});

/** Chuyên đề do máy tạo: mã máy sinh trước, web nhận đúng mã đó. */
const campaign = (code: string, id?: string) => ({
  id, code, name: `Chuyên đề ${code}`, decisionNo: '12/QĐ-KTNB', startDate: '2026-08-01', endDate: '2026-09-30', leadUserId: SUPERVISOR,
  members: [{ userId: SUPERVISOR, memberRole: 'LEAD', assignedBranchCodes: ['635'] }], branchCodes: ['635'], reportChannelIds: ['chan-audit-bgs'],
});
const codes = () => appState.auditCampaigns.map(entry => entry.code);
const MACHINE_ID = 'campaign-0f4c2a9e-5b1d-4c7a-9e23-6a1b8d5f0c31';

describe('chuyên đề làm trên máy', () => {
  it('nhận mã do máy sinh và gửi lại không tạo bản thứ hai', async () => {
    const payload = campaign('CD-MAY-01', MACHINE_ID);
    const first = await send('POST', '/api/v1/admin/campaigns', ADMIN, payload, 'op-cd-01');
    const again = await send('POST', '/api/v1/admin/campaigns', ADMIN, payload, 'op-cd-01');
    expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
    expect(first.json().id).toBe(MACHINE_ID);
    expect(again.json()).toEqual(first.json());
    expect(codes().filter(code => code === 'CD-MAY-01')).toHaveLength(1);
  });

  it('không cho người khác dùng lại mã của chuyên đề đã có, và từ chối mã sai dạng', async () => {
    const taken = await send('POST', '/api/v1/admin/campaigns', SUPERVISOR, campaign('CD-MAY-02', MACHINE_ID));
    expect([taken.statusCode, taken.json().code]).toEqual([409, 'CAMPAIGN_ID_EXISTS']);
    const malformed = await send('POST', '/api/v1/admin/campaigns', ADMIN, campaign('CD-MAY-03', '../campaign-regular-2026'));
    expect(malformed.statusCode).toBe(422);
    expect(codes()).not.toContain('CD-MAY-03');
  });

  it('không sửa lần hai khi gửi lại cùng một khóa', async () => {
    const payload = { expectedVersion: 1, status: 'ACTIVE' };
    const first = await send('PATCH', `/api/v1/admin/campaigns/${MACHINE_ID}`, ADMIN, payload, 'op-cd-04');
    const again = await send('PATCH', `/api/v1/admin/campaigns/${MACHINE_ID}`, ADMIN, payload, 'op-cd-04');
    expect([first.statusCode, again.statusCode]).toEqual([200, 200]);
    expect(again.json()).toEqual(first.json());
    expect(appState.auditCampaigns.find(entry => entry.id === MACHINE_ID)!.version).toBe(2);
  });

  it('gửi danh mục quản trị cho đúng người được cấu hình, ở trang đầu', async () => {
    const mine = await get('/api/v1/sync/snapshot?limit=1', ADMIN);
    const admin = await get('/api/v1/admin/bootstrap', ADMIN);
    expect(mine.catalog).toEqual(admin);
    expect((await get(`/api/v1/sync/snapshot?limit=1&after=${mine.next}`, ADMIN)).catalog).toBeUndefined();
    expect((await get('/api/v1/sync/snapshot?limit=1', BRANCH)).catalog).toBeUndefined();
  });
});

describe('giờ bấm trên máy', () => {
  const clicks = () => appState.securityEvents.filter(event => event.type === 'OFFLINE_ACTION_SYNCED');
  const withClick = (payload: object, clickedAt: string, key: string) => app.inject({
    method: 'POST', url: '/api/v1/findings/find-click-time/sub-items', payload,
    headers: { 'x-user-id': SUPERVISOR, 'idempotency-key': key, 'x-client-action-at': clickedAt },
  });

  it('ghi vào nhật ký khi web nhận thao tác làm trên máy', async () => {
    freshFinding('find-click-time', '90000008');
    const before = clicks().length;
    expect((await withClick({ content: 'Thiếu phụ lục hợp đồng.', expectedVersion: 1 }, '2026-06-15T02:05:00.000Z', 'click-1')).statusCode).toBe(201);
    expect(clicks().length).toBe(before + 1);
    const event = clicks().at(-1)!;
    expect(event.actorUserId).toBe(SUPERVISOR);
    expect(event.subject).toBe('/api/v1/findings/find-click-time/sub-items');
    expect(event.detail).toMatch(/^Làm trên máy lúc 15\/06\/2026 09:05, web nhận lúc \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\.$/);
  });

  it('không ghi khi web từ chối, khi giờ sai dạng hoặc khi không kèm giờ', async () => {
    const before = clicks().length;
    expect((await withClick({ content: 'Trễ phiên bản.', expectedVersion: 1 }, '2026-06-15T02:06:00.000Z', 'click-2')).statusCode).toBe(409);
    expect((await withClick({ content: 'Giờ sai dạng.', expectedVersion: 2 }, 'hôm qua'.normalize('NFD').replace(/[^ -~]/g, ''), 'click-3')).statusCode).toBe(201);
    expect((await send('POST', '/api/v1/findings/find-click-time/sub-items', SUPERVISOR, { content: 'Làm trên web.', expectedVersion: 3 })).statusCode).toBe(201);
    expect(clicks().length).toBe(before);
  });
});

describe('nhập hồ sơ làm trên máy', () => {
  const row = (cif: string) => ({
    campaignId: 'campaign-regular-2026', channelId: appState.reportChannels[0].id, cif, customerName: 'Công ty Nhập Thử',
    clusterName: 'Cụm Tây Nguyên', branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', errorCode: 'TD01.01',
    errorTitle: 'Thiếu chữ ký', description: 'Thiếu chữ ký trên biên bản.', exposureAmount: 10,
  });
  const clientId = (last: string) => `find-00000000-0000-4000-8000-0000000000${last}`;
  const importRows = (rows: object[], clientIds: string[], key?: string) => send('POST', '/api/v1/imports/findings', SUPERVISOR, { sourceFileName: 'may.xlsx', sourceType: 'XLSX', atomic: true, rows, clientIds }, key);

  it('giữ mã máy đặt và không tạo thêm khi gửi lại', async () => {
    const first = await importRows([row('93000001'), row('93000002')], [clientId('a1'), clientId('a2')], 'nhap-may-1');
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().findings.map((finding: any) => finding.id)).toEqual([clientId('a1'), clientId('a2')]);
    expect(first.json().findings[0].subItems[0].id).toBe(`${clientId('a1')}-item-1`);
    const again = await importRows([row('93000001'), row('93000002')], [clientId('a1'), clientId('a2')], 'nhap-may-1');
    expect(again.statusCode).toBe(201);
    expect(appState.findings.filter(finding => finding.cif === '93000001')).toHaveLength(1);
  });

  it('đặt mã khác khi mã đã có hồ sơ', async () => {
    const response = await importRows([row('93000003')], [clientId('a1')], 'nhap-may-2');
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().findings[0].id).not.toBe(clientId('a1'));
    expect(appState.findings.filter(finding => finding.id === clientId('a1'))).toHaveLength(1);
  });

  it('giữ mã máy đặt cho lô lớn lưu tạm rồi mới chốt', async () => {
    const staging = (cifs: string[], clientIds: string[], key: string) => send('POST', '/api/v1/imports/findings/stage', SUPERVISOR, { sourceFileName: 'lon.xlsx', sourceType: 'XLSX', rows: cifs.map(row), clientIds }, key);
    const staged = await staging(['93000007', '93000008'], [clientId('c1'), clientId('c2')], 'lo-may-1');
    expect(staged.statusCode, staged.body).toBe(201);
    const commit = await send('POST', `/api/v1/imports/findings/${staged.json().id}/commit`, SUPERVISOR, { maxRows: 250 }, 'lo-may-1-chot');
    expect(commit.statusCode, commit.body).toBe(200);
    expect(appState.findings.filter(finding => ['93000007', '93000008'].includes(finding.cif)).map(finding => finding.id).sort()).toEqual([clientId('c1'), clientId('c2')]);
    expect((await staging(['93000009'], [clientId('c3'), clientId('c4')], 'lo-may-sai')).json().code).toBe('VALIDATION_ERROR');
  });

  it('từ chối mã sai dạng, mã lặp hoặc lệch số dòng', async () => {
    const cases: Array<[string[], string[]]> = [
      [['93000004'], ['find-001']], [['93000004'], []], [['93000004'], [clientId('b1'), clientId('b2')]],
      [['93000005', '93000006'], [clientId('b3'), clientId('b3')]],
    ];
    for (const [index, [cifs, ids]] of cases.entries()) {
      const response = await importRows(cifs.map(row), ids, `nhap-may-sai-${index}`);
      expect(response.json().code, ids.join()).toBe('VALIDATION_ERROR');
    }
  });
});

describe('báo cáo làm trên máy', () => {
  const REPORT_QUERY = { rules: [], match: 'ALL', groupBy: 'dimension.branch', metrics: ['metric.finding_count'], limit: 25 };
  const exportEvents = () => appState.securityEvents.filter(event => event.type === 'DATA_REPORT_EXPORTED');

  it('gửi cấu hình báo cáo, nhãn và mẫu đã lưu theo quyền, ở trang đầu', async () => {
    const saved = await send('POST', '/api/v1/reports/definitions', ADMIN, { name: 'Mẫu riêng của quản trị', query: REPORT_QUERY, exportColumns: ['dimension.cif'] });
    expect(saved.statusCode).toBe(201);
    const head = await get('/api/v1/sync/snapshot?limit=1', ADMIN);
    expect(head.reports.configuration.fields.map((field: any) => field.key)).toContain('dimension.branch');
    expect(head.reports.definitions.map((definition: any) => definition.id)).toContain(saved.json().id);
    expect(head.reports.labels.workflowStatus.PENDING).toBe('Chờ chi nhánh khắc phục');
    expect(head.reports.labels.riskLevel.CAO).toBe('Cao');
    expect(head.reports.operators.map((operator: any) => operator.key)).toContain('op.between');
    expect(head.reports.generatedBy).toBe(appState.appUsers.find(user => user.id === ADMIN)!.fullName);
    expect(head.reports.scope).toContain('Toàn bộ dữ liệu');
    expect(head.reports.maxExportRows).toBeGreaterThan(0);

    const branch = await get('/api/v1/sync/snapshot?limit=1', BRANCH);
    expect(branch.reports.definitions.map((definition: any) => definition.id)).not.toContain(saved.json().id);
    expect((await get(`/api/v1/sync/snapshot?limit=1&after=${head.next}`, ADMIN)).reports).toBeUndefined();
  });

  it('ghi nhật ký cho lần xuất trên máy, gửi lại không ghi hai lần', async () => {
    const before = exportEvents().length;
    const body = { format: 'xlsx', section: 'design', rowCount: 12, takenAt: '2026-06-15T02:00:00.000Z', exportedAt: '2026-06-15T03:00:00.000Z' };
    expect((await send('POST', '/api/v1/reports/exports/log', BRANCH, body, 'xuat-tren-may-1')).statusCode).toBe(204);
    expect((await send('POST', '/api/v1/reports/exports/log', BRANCH, body, 'xuat-tren-may-1')).statusCode).toBe(204);
    expect(exportEvents().length).toBe(before + 1);
    const event = exportEvents().at(-1)!;
    expect(event.actorUserId).toBe(BRANCH);
    expect(event.detail).toBe('Xuất báo cáo XLSX trên máy gồm 12 dòng (dữ liệu tính đến 15/06/2026 09:00, xuất lúc 15/06/2026 10:00).');
    expect((await send('POST', '/api/v1/reports/exports/log', BRANCH, { ...body, format: 'pdf' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await send('POST', '/api/v1/reports/exports/log', BRANCH, { ...body, rowCount: -1 })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('nhận mã mẫu báo cáo do máy sinh và gửi lại không tạo bản thứ hai', async () => {
    const id = 'report-11111111-2222-3333-4444-555555555555';
    const body = { id, name: 'Mẫu lưu khi mất mạng', query: REPORT_QUERY, exportColumns: ['dimension.cif'] };
    const first = await send('POST', '/api/v1/reports/definitions', ADMIN, body);
    const again = await send('POST', '/api/v1/reports/definitions', ADMIN, body);
    expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
    expect(again.json().id).toBe(id);
    expect(appState.reportDefinitions.filter(definition => definition.id === id)).toHaveLength(1);
    expect((await send('POST', '/api/v1/reports/definitions', BRANCH, body)).statusCode).toBe(409);
    expect((await send('POST', '/api/v1/reports/definitions', ADMIN, { ...body, id: 'report-x' })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('ghi giờ Việt Nam trong tệp HTML xuất ra', async () => {
    const response = await send('POST', '/api/v1/reports/exports', ADMIN, { query: REPORT_QUERY, columns: ['dimension.cif'], format: 'html' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatch(/Thời điểm xuất: \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}</);
  });
});
