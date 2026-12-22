import { expect } from 'vitest';
import { app } from '../../server/src/app';

/**
 * Bộ khung kịch bản vàng: chạy luồng hồ sơ trên API thật (app.inject, không mô phỏng) và ghi lại
 * kết quả dưới dạng dòng chữ ngắn đã bỏ mã ngẫu nhiên và thời gian. Bản Rust phải cho ra đúng các
 * dòng này. Đổi hành vi có chủ ý thì chạy lại với UPDATE_GOLDEN=1 và xem diff trong review.
 */

export const ACTORS = [
  'ADMIN',
  'SUPERVISOR',
  'INTERNAL_APPROVER',
  'INTERNAL_OFFICER',
  'BRANCH_INPUT',
  'BRANCH_CONTROLLER',
  'BRANCH_CONTROLLER_OTHER',
  'BRANCH_LEADER',
  'BRANCH_LEADER_OTHER',
  'VIEWER',
  /** Giữ cả vai trò nhập liệu lẫn kiểm soát trong cùng chi nhánh. */
  'BRANCH_DUAL',
  /** Kiểm soát chi nhánh của chi nhánh khác, ngoài phạm vi hồ sơ. */
  'OTHER_BRANCH_CONTROLLER',
] as const;
export type ActorKey = typeof ACTORS[number];

/** Tác nhân dùng chung, hoặc tác nhân riêng của một kịch bản, đặt tên dạng "E01:KIEM_SOAT_CU". */
export type Actor = ActorKey | `${string}:${string}`;

export const COMMANDS = [
  'SUBMIT_BRANCH',
  'BRANCH_CONTROL_APPROVE',
  'BRANCH_CONTROL_REJECT',
  'BRANCH_LEADER_APPROVE',
  'BRANCH_LEADER_REJECT',
  'INTERNAL_WAIVE',
  'INTERNAL_REJECT',
] as const;
export type Command = typeof COMMANDS[number];

export const STATUSES = ['PENDING', 'REJECTED', 'SUBMITTED_BRANCH', 'SUBMITTED_BRANCH_LEADER', 'SUBMITTED_INTERNAL', 'WAIVED_RESOLVED'] as const;
export type Status = typeof STATUSES[number];

const COMMAND_URL: Record<Command, string> = {
  SUBMIT_BRANCH: 'submit-branch',
  BRANCH_CONTROL_APPROVE: 'branch-control-approve',
  BRANCH_CONTROL_REJECT: 'branch-control-reject',
  BRANCH_LEADER_APPROVE: 'branch-leader-approve',
  BRANCH_LEADER_REJECT: 'branch-leader-reject',
  INTERNAL_WAIVE: 'internal-waive',
  INTERNAL_REJECT: 'internal-reject',
};

const ids = new Map<string, string>();
const labels = new Map<string, string>();
let counter = 0;
let setupDone = false;

export const userId = (actor: Actor): string => idOf(actor);

const idOf = (actor: Actor): string => {
  const id = ids.get(actor);
  if (!id) throw new Error(`Chưa dựng tác nhân ${actor}`);
  return id;
};

export const label = (userId: string | undefined | null): string => (userId ? labels.get(userId) ?? 'NGUOI_LA' : '-');

async function createUser(key: string, payload: Record<string, unknown>): Promise<void> {
  const response = await app.inject({
    method: 'POST', url: '/api/v1/admin/users', headers: { 'x-user-id': 'user-admin' },
    payload: { isActive: true, ...payload, email: `golden.${key.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@bank.com.vn`, fullName: `Golden ${key}` },
  });
  expect(response.statusCode, `${key}: ${response.body}`).toBe(200);
  ids.set(key, response.json().user.id);
}

/** Dựng đủ vai trò trong một chi nhánh. Gọi một lần cho mỗi tệp test. */
export async function setupActors(): Promise<void> {
  if (setupDone) return;
  ids.set('ADMIN', 'user-admin');
  ids.set('SUPERVISOR', 'user-internal-supervisor');
  ids.set('INTERNAL_OFFICER', 'user-internal-officer');
  ids.set('OTHER_BRANCH_CONTROLLER', 'user-branch-controller-635');
  const branch = { portal: 'BRANCH', branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn' };
  await createUser('INTERNAL_APPROVER', { portal: 'INTERNAL', roles: ['INTERNAL_APPROVER'], primaryRole: 'INTERNAL_APPROVER', internalTeamId: 'org-team-compliance', teamRole: 'LEAD' });
  await createUser('BRANCH_INPUT', { ...branch, roles: ['BRANCH_INPUT'], primaryRole: 'BRANCH_INPUT', department: 'Phòng QLKH 2' });
  await createUser('BRANCH_CONTROLLER', { ...branch, roles: ['BRANCH_CONTROLLER'], primaryRole: 'BRANCH_CONTROLLER', department: 'Phòng Kiểm soát chi nhánh' });
  await createUser('BRANCH_CONTROLLER_OTHER', { ...branch, roles: ['BRANCH_CONTROLLER'], primaryRole: 'BRANCH_CONTROLLER', department: 'Phòng Kiểm soát chi nhánh' });
  await createUser('BRANCH_LEADER', { ...branch, roles: ['BRANCH_LEADER'], primaryRole: 'BRANCH_LEADER', department: 'Phòng Kiểm soát chi nhánh' });
  await createUser('BRANCH_LEADER_OTHER', { ...branch, roles: ['BRANCH_LEADER'], primaryRole: 'BRANCH_LEADER', department: 'Phòng Kiểm soát chi nhánh' });
  await createUser('BRANCH_DUAL', { ...branch, roles: ['BRANCH_INPUT', 'BRANCH_CONTROLLER'], primaryRole: 'BRANCH_INPUT', department: 'Phòng QLKH 2' });
  await createUser('VIEWER', { ...branch, roles: ['VIEWER'], primaryRole: 'VIEWER', department: 'Phòng Kiểm soát chi nhánh' });
  for (const [key, id] of ids) labels.set(id, key);
  setupDone = true;
}

type ScenarioRole = 'BRANCH_CONTROLLER' | 'BRANCH_LEADER' | 'INTERNAL_APPROVER';

/**
 * Người dùng riêng cho một kịch bản, để số hồ sơ đang giữ không lẫn với kịch bản khác.
 * Kịch bản bàn giao đếm việc theo người nên cần cặp người cũ và người nhận chưa từng nhận hồ sơ.
 */
export async function scenarioActor(name: `${string}:${string}`, role: ScenarioRole): Promise<Actor> {
  const branch = { portal: 'BRANCH', branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', department: 'Phòng Kiểm soát chi nhánh' };
  let profile: Record<string, unknown> = branch;
  if (role === 'INTERNAL_APPROVER') {
    // Mỗi nhóm chỉ có một trưởng nhóm duyệt, nên mỗi người duyệt riêng cần một nhóm riêng.
    const team = await app.inject({
      method: 'POST', url: '/api/v1/admin/org-units', headers: { 'x-user-id': 'user-admin' },
      payload: { code: `GOLD_TEAM_${name.replace(/[^A-Za-z0-9]+/g, '_')}`, name: `Nhóm kịch bản ${name}`, type: 'INTERNAL_TEAM', parentId: 'org-ho', isActive: true },
    });
    expect(team.statusCode, team.body).toBe(200);
    profile = { portal: 'INTERNAL', internalTeamId: team.json().id, teamRole: 'LEAD' };
  }
  await createUser(name, { ...profile, roles: [role], primaryRole: role });
  labels.set(idOf(name), name);
  return name;
}

// slop-ignore-next-line: JSON của nhiều endpoint, mỗi cái một hình dạng; test chỉ đọc vài trường
export interface Reply { status: number; body: any }

async function call(actor: Actor, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, idempotencyKey?: string): Promise<Reply> {
  const response = await app.inject({
    method, url,
    headers: { 'x-user-id': idOf(actor), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
  let body: Reply['body'] = null;
  try { body = response.json(); } catch { body = response.body; }
  return { status: response.statusCode, body };
}

/** Gọi bất kỳ đường dẫn nào với tư cách một tác nhân, cho các màn không có lệnh riêng trong harness. */
export const send = (actor: Actor, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown): Promise<Reply> => call(actor, method, url, payload);

/** GET bất kỳ đường dẫn nào với tư cách một tác nhân; dùng cho các màn đọc dữ liệu. */
export const get = (actor: Actor, url: string): Promise<Reply> => call(actor, 'GET', url);

export const nextKey = (prefix = 'golden') => `${prefix}-${++counter}`;

export interface FindingOptions {
  /** Bật dấu sao: tuyến ba cấp có bước Lãnh đạo chi nhánh. */
  star?: boolean;
  channelId?: string;
  withEvidence?: boolean;
  /** Đơn vị của hồ sơ; mặc định là chi nhánh 428, Phòng QLKH 2. */
  unit?: { branchCode: string; branchName: string; clusterName: string; department: string };
}

export async function newFinding(options: FindingOptions = {}): Promise<string> {
  const n = ++counter;
  const created = await call('INTERNAL_OFFICER', 'POST', '/api/v1/findings', {
    channelId: options.channelId ?? 'chan-audit-bgs', campaignId: 'campaign-regular-2026',
    cif: `GOLD-${String(n).padStart(5, '0')}`, customerName: `Khách hàng kịch bản ${n}`,
    ...(options.unit ?? { clusterName: 'Cụm TP. Hồ Chí Minh', branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', department: 'Phòng QLKH 2' }),
    errorGroup: 'TD01', exposureAmount: 0,
    errorCode: 'GOLD.01', errorTitle: 'Mã lỗi kịch bản vàng', description: 'Nội dung sai sót dùng cho kịch bản vàng.',
  });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const id = created.body.id as string;
  if (options.star) {
    const flagged = await call('INTERNAL_OFFICER', 'PUT', `/api/v1/findings/${id}/special-case`, { isSpecialCase: true, expectedVersion: created.body.version });
    expect(flagged.status, JSON.stringify(flagged.body)).toBe(200);
  }
  if (options.withEvidence !== false) await uploadEvidence(id);
  return id;
}

export async function uploadEvidence(findingId: string): Promise<Reply> {
  const boundary = 'golden-boundary';
  const response = await app.inject({
    method: 'POST', url: `/api/v1/findings/${findingId}/evidence`,
    headers: { 'x-user-id': idOf('BRANCH_INPUT'), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.from([`--${boundary}`, 'Content-Disposition: form-data; name="file"; filename="chung-tu.pdf"', 'Content-Type: application/pdf', '', '%PDF-1.7 chung tu', `--${boundary}--`, ''].join('\r\n')),
  });
  return { status: response.statusCode, body: response.json() };
}

export async function read(findingId: string, actor: Actor = 'ADMIN'): Promise<Reply> {
  return call(actor, 'GET', `/api/v1/findings/${findingId}`);
}

export type Action = Command | 'ACCEPT_SUBITEMS' | 'REASSIGN' | 'SET_STAR';

export interface Step {
  actor: Actor;
  action: Action;
  /** Ghi đè phần thân yêu cầu; mặc định là thân hợp lệ nhỏ nhất của lệnh. */
  body?: Record<string, unknown>;
  /** Dùng lại một khóa idempotency đã có. */
  key?: string;
}

/** Người được chọn ở từng bước của tuyến duyệt, đủ để submit không phải chờ lựa chọn mặc định. */
export function selections(star: boolean): Record<string, string> {
  return {
    BRANCH_CONTROLLER: idOf('BRANCH_CONTROLLER'),
    ...(star ? { BRANCH_LEADER: idOf('BRANCH_LEADER') } : {}),
    INTERNAL_APPROVER: idOf('INTERNAL_APPROVER'),
  };
}

function defaultBody(action: Command, currentVersion: number, star: boolean): Record<string, unknown> {
  switch (action) {
    case 'SUBMIT_BRANCH': return { expectedVersion: currentVersion, resolutionNotes: 'Đã khắc phục đủ chứng từ.', approverSelections: selections(star) };
    case 'BRANCH_CONTROL_APPROVE':
    case 'BRANCH_LEADER_APPROVE': return { expectedVersion: currentVersion };
    case 'BRANCH_CONTROL_REJECT':
    case 'BRANCH_LEADER_REJECT':
    case 'INTERNAL_REJECT': return { expectedVersion: currentVersion, reason: 'Thiếu chứng từ chứng minh.' };
    case 'INTERNAL_WAIVE': return { expectedVersion: currentVersion, decisionNumber: 'QD-2026/01' };
  }
}

/** Thực hiện một bước và trả về phản hồi thô cùng dòng mô tả đã chuẩn hóa. */
export async function perform(findingId: string, step: Step): Promise<{ reply: Reply; line: string }> {
  const current = await read(findingId);
  const currentVersion = current.body.version as number;
  const star = Boolean(current.body.isSpecialCase);
  let reply: Reply;
  if (step.action === 'ACCEPT_SUBITEMS') {
    const detail = await read(findingId, step.actor);
    const subItems = (detail.body.subItems ?? []) as Array<{ id: string }>;
    reply = await call(step.actor, 'POST', `/api/v1/findings/${findingId}/sub-items/review`, step.body ?? {
      decisions: subItems.map(item => ({ subItemId: item.id, decision: 'ACCEPT' })), reviewNote: 'Các ý sai sót đã đủ căn cứ.',
    });
  } else if (step.action === 'SET_STAR') {
    reply = await call(step.actor, 'PUT', `/api/v1/findings/${findingId}/special-case`, { isSpecialCase: true, expectedVersion: currentVersion, ...step.body });
  } else if (step.action === 'REASSIGN') {
    reply = await call(step.actor, 'POST', `/api/v1/findings/${findingId}/approval-route/reassign`, step.body);
  } else {
    const body = { ...defaultBody(step.action, currentVersion, star), ...step.body };
    reply = await call(step.actor, 'POST', `/api/v1/findings/${findingId}/actions/${COMMAND_URL[step.action]}`, body, step.key ?? nextKey());
  }
  return { reply, line: `${step.actor} ${step.action} -> ${describe(reply, step)}` };
}

/** "200 SUBMITTED_BRANCH v3" khi thành công, "403 FORBIDDEN" khi bị từ chối. */
function describe(reply: Reply, step: Step): string {
  if (reply.status >= 200 && reply.status < 300) {
    const status = reply.body?.workflowStatus;
    const ver = reply.body?.version;
    if (step.action === 'ACCEPT_SUBITEMS' || step.action === 'REASSIGN' || step.action === 'SET_STAR') return `${reply.status} v${ver ?? '?'}`;
    return `${reply.status} ${status} v${ver}`;
  }
  return `${reply.status} ${reply.body?.code ?? 'KHONG_MA'}`;
}

/** Trạng thái hiện tại của hồ sơ dưới dạng một dòng: trạng thái, phiên bản, tuyến, lịch sử lệnh. */
export async function stateLine(findingId: string): Promise<string> {
  const reply = await read(findingId);
  const f = reply.body;
  const route = f.approvalRoute
    ? ['branchControllerUserId', 'branchLeaderUserId', 'internalApproverUserId']
      .filter(field => f.approvalRoute[field])
      .map(field => `${field.replace('UserId', '').replace('branch', 'b').replace('internal', 'i')}=${label(f.approvalRoute[field])}`)
      .join(',')
    : 'chưa có tuyến';
  const history = ((f.history ?? []) as Array<{ command: string; fromStatus: string; toStatus: string; actorUserId: string }>)
    .map(event => `${event.command}(${label(event.actorUserId)}:${event.fromStatus}>${event.toStatus})`);
  return `  trạng thái ${f.workflowStatus} v${f.version} | tuyến ${route}${f.routeWorkflowType ? ` ${f.routeWorkflowType}` : ''} | ${history.length} sự kiện: ${history.join(' ')}`;
}


/** Đưa hồ sơ mới tạo tới trạng thái mong muốn bằng các bước hợp lệ, không ghi vào kết quả. */
export async function driveTo(findingId: string, target: Status): Promise<void> {
  const ok = async (step: Step) => {
    const { reply, line } = await perform(findingId, step);
    expect(reply.status, `thiết lập ${line}: ${JSON.stringify(reply.body)}`).toBeLessThan(300);
  };
  if (target === 'PENDING') return;
  await ok({ actor: 'BRANCH_INPUT', action: 'SUBMIT_BRANCH' });
  if (target === 'SUBMITTED_BRANCH') return;
  if (target === 'REJECTED') return ok({ actor: 'BRANCH_CONTROLLER', action: 'BRANCH_CONTROL_REJECT' });
  await ok({ actor: 'BRANCH_CONTROLLER', action: 'ACCEPT_SUBITEMS' });
  await ok({ actor: 'BRANCH_CONTROLLER', action: 'BRANCH_CONTROL_APPROVE' });
  const afterController = (await read(findingId)).body.workflowStatus as string;
  if (afterController === 'SUBMITTED_BRANCH_LEADER') {
    if (target === 'SUBMITTED_BRANCH_LEADER') return;
    await ok({ actor: 'BRANCH_LEADER', action: 'ACCEPT_SUBITEMS' });
    await ok({ actor: 'BRANCH_LEADER', action: 'BRANCH_LEADER_APPROVE' });
  }
  if (target === 'SUBMITTED_INTERNAL') return;
  await ok({ actor: 'INTERNAL_APPROVER', action: 'ACCEPT_SUBITEMS' });
  await ok({ actor: 'INTERNAL_APPROVER', action: 'INTERNAL_WAIVE' });
}

/** Thân yêu cầu tạo loại báo cáo một cấp; tách ra để bài kiểm schema dùng lại đúng dữ liệu này. */
export const oneTierChannelPayload = (code = 'GOLDEN_ONE_TIER') => ({
  code, name: 'Loại báo cáo một cấp cho kịch bản vàng', description: 'Kịch bản vàng.', category: 'THEMATIC_AUDIT',
  icon: 'FileSpreadsheet', badgeColor: 'teal', inputMethods: ['WEB_FORM'], issuingDepartment: 'Ban Kiểm toán Nội bộ', isActive: true,
  schemaConfig: {
    tableName: 'golden_one_tier', excelHeaderRowIndex: 1, dataStartRowIndex: 2,
    fields: [{ fieldKey: 'noi_dung_rieng', label: 'Nội dung riêng', dataType: 'string', isRequired: false, excelHeaderAliases: [], displayOrder: 1, showInTableGrid: true }],
    formTemplate: { name: 'Mẫu một cấp', source: 'MANUAL', blocks: [{ id: 'section-1', type: 'SECTION', title: 'Thông tin', width: 'FULL' }, { id: 'field-1', type: 'FIELD', fieldKey: 'noi_dung_rieng', width: 'HALF' }] },
  },
  workflowConfig: {
    id: 'wf-golden-one-tier', channelId: '', workflowType: 'ONE_TIER',
    stages: [
      { stageId: 'branch', stageName: 'Chi nhánh khắc phục', statusCode: 'PENDING', allowedRoles: ['BRANCH_INPUT'], availableButtons: [] },
      { stageId: 'head-office', stageName: 'Phê duyệt HT', statusCode: 'SUBMITTED_INTERNAL', allowedRoles: ['INTERNAL_APPROVER'], availableButtons: [] },
    ],
  },
  slaConfig: { defaultDays: 12, highRiskDays: 5, mediumRiskDays: 12, lowRiskDays: 20, escalationAfterDaysOverdue: 2, reminderDaysBefore: [3, 1], businessDaysOnly: true, holidayDates: [] },
  integrationConfig: {
    googleSheets: { enabled: false, spreadsheetId: '', sheetName: 'AuditBGS', syncMode: 'UPSERT' },
    email: { enabled: false, sendOnSubmission: false, sendBeforeDeadline: false, sendWhenOverdue: false, sendTime: '08:30', recipientRoles: ['INTERNAL_APPROVER'], additionalRecipients: [], subjectTemplate: '[Audit BGS] {{reportName}}' },
  },
});

/** Loại báo cáo một cấp: chi nhánh nộp là lên thẳng Hội sở. Tạo một lần cho mỗi tệp test. */
export async function createOneTierChannel(): Promise<string> {
  const response = await app.inject({
    method: 'POST', url: '/api/v1/admin/channels', headers: { 'x-user-id': 'user-admin' },
    payload: oneTierChannelPayload(),
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().id as string;
}

/** Thêm loại báo cáo mới vào chuyên đề dùng cho kịch bản, nếu không hồ sơ tạo ra bị từ chối vì sai phạm vi. */
export async function addChannelToCampaign(channelId: string): Promise<void> {
  const list = await app.inject({ method: 'GET', url: '/api/v1/campaigns', headers: { 'x-user-id': 'user-admin' } });
  expect(list.statusCode, list.body).toBe(200);
  const campaign = (list.json() as Array<{ id: string; version: number; reportChannelIds: string[] }>).find(item => item.id === 'campaign-regular-2026');
  expect(campaign, 'thiếu chuyên đề campaign-regular-2026').toBeTruthy();
  const patched = await app.inject({
    method: 'PATCH', url: '/api/v1/admin/campaigns/campaign-regular-2026', headers: { 'x-user-id': 'user-admin' },
    payload: { reportChannelIds: [...campaign!.reportChannelIds, channelId], expectedVersion: campaign!.version },
  });
  expect(patched.statusCode, patched.body).toBe(200);
}
