/**
 * So báo cáo giữa web và ứng dụng chạy trên máy. Web trả lời một loạt yêu cầu trên dữ liệu có đủ
 * trường hợp khó; `desktop/crates/local/tests/so_sanh_bao_cao.rs` cho máy trả lời đúng các yêu cầu đó
 * trên bản chụp và đòi cùng kết quả, đến từng ô của tệp Excel. Sinh lại tệp chuẩn bằng `UPDATE_FIXTURES=1`.
 */
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { REPORT_PRESETS } from '../../shared/contracts';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-06-15T03:00:00.000Z'));
const { app } = await import('../../server/src/app');
const { appState } = await import('../../server/src/runtime/state');

const FIXTURE = path.resolve('desktop/crates/local/tests/fixtures/so-sanh-bao-cao.json');
const USERS = ['user-admin', 'user-branch-635', 'user-internal-officer'];
const BRANCHES = [
  { branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', clusterName: 'Cụm Tây Nguyên' },
  { branchCode: '428', branchName: 'Chi nhánh Bình Tây Sài Gòn', clusterName: 'Cụm TP. Hồ Chí Minh' },
  { branchCode: '102', branchName: 'Chi nhánh Hà Nội', clusterName: 'Cụm Miền Bắc' },
];
/** Tên dùng để bắt sai thứ tự chữ Việt, công thức trong CSV và ký tự phải thoát trong XML. */
const NAMES = [
  'An', 'Ánh', 'Ân', 'Ăn', 'Bảo', 'Dũng', 'Đạt', 'Đỗ "Kim" <&> \'Vy\'', 'Ê Ban', 'Ông', 'Ơn', 'Ưu', 'Uyên', 'Yên',
  '=1+1', '+84 912', '-Trừ', '@ký hiệu', '  Khoảng   trắng  ', 'Zed', 'Điều\u0001khiển', 'an', 'Hà', 'Hạ', 'Hả', 'Hã', 'Há',
];

const get = (url: string, userId: string) => app.inject({ method: 'GET', url, headers: { 'x-user-id': userId } });

function seed(): void {
  const base = appState.findings.find(item => item.id === 'find-001')!;
  appState.auditCampaigns.push(
    { ...structuredClone(appState.auditCampaigns[0]!), id: 'campaign-d', code: 'CD-Đ01', name: 'Đợt tín dụng', decisionNo: '45/QĐ-KTNB' },
    { ...structuredClone(appState.auditCampaigns[0]!), id: 'campaign-a', code: 'CD-A01', name: 'Ánh sáng', decisionNo: '=46' },
  );
  const statuses = ['PENDING', 'SUBMITTED_BRANCH', 'SUBMITTED_BRANCH_LEADER', 'SUBMITTED_INTERNAL', 'REJECTED', 'WAIVED_RESOLVED'] as const;
  const sla = ['ON_TRACK', 'DUE_SOON', 'OVERDUE', 'CLOSED'] as const;
  const campaigns = [undefined, appState.auditCampaigns[0]!.id, 'campaign-d', 'campaign-a'];
  const amounts = [0, 0.5, 2.5, 1.005, 1234567.125, 15, 999999.95, 0.1, 0.2];
  NAMES.forEach((name, index) => {
    const id = `find-r${String(index).padStart(2, '0')}`;
    appState.findings.push({
      ...structuredClone(base), ...BRANCHES[index % 3], id,
      // Hai hồ sơ chung một khách hàng: đếm khách một lần, lấy dư nợ của hồ sơ đứng sau.
      cif: index % 9 === 4 ? '91000001' : `9100${String(index).padStart(4, '0')}`,
      customerName: name, officerName: index % 7 === 0 ? undefined : NAMES[(index * 5 + 3) % NAMES.length],
      department: index % 5 === 0 ? undefined : `Phòng QLKH ${index % 3}`,
      campaignId: campaigns[index % 4],
      errorCode: ['TD01.01', 'TD05.05', 'td05.05', 'PT02', 'TD10.01'][index % 5], errorTitle: index === 3 ? 'Thiếu chữ ký,\nthiếu "dấu"' : 'Thiếu chữ ký',
      errorGroup: index % 4 === 0 ? undefined : `TD0${index % 4}`,
      workflowStatus: statuses[index % 6], slaStatus: sla[index % 4], isOverdue: index % 4 === 2,
      riskLevel: (['CAO', 'TRUNG_BINH', 'THAP', undefined] as const)[index % 4],
      businessLine: (['TIN_DUNG', 'PHI_TIN_DUNG', undefined] as const)[index % 3],
      inspectionTeamCode: index % 3 === 0 ? undefined : '117.2026.1', sourceRecordCode: index % 2 === 0 ? undefined : `117.TBB.${index}`,
      penaltyProposalCode: index % 2 === 0 ? '1.1.2' : undefined,
      auditDate: index % 6 === 0 ? undefined : `2026-0${1 + (index % 6)}-1${index % 9}`, deadlineDate: `2026-0${1 + (index % 8)}-2${index % 8}`,
      createdAt: '2026-05-02T00:00:00.000Z',
      quantity: index % 6, creditBalance: amounts[index % amounts.length]! * 3, collateralValue: index % 4 === 0 ? undefined : amounts[(index + 2) % amounts.length],
      exposureAmount: amounts[index % amounts.length]!, subItems: [],
    });
  });

  appState.reportCatalogConfiguration = {
    // Cần có người sửa: web coi cấu hình chưa ai lưu là mặc định và dựng lại sau mỗi lượt ghi.
    version: 2, updatedAt: '2026-06-01T00:00:00.000Z', updatedByUserId: 'user-admin',
    fields: [
      { key: 'dimension.department', label: 'Phòng, ban "X"', isActive: true, filterable: true, groupable: true, exportable: true, defaultExport: true, sortOrder: 0, hiddenForRoles: [] },
      { key: 'dimension.customer', isActive: true, filterable: true, groupable: true, exportable: true, sortOrder: 1, hiddenForRoles: ['BRANCH_INPUT'] },
      { key: 'measure.exposure', isActive: true, filterable: true, exportable: true, sortOrder: 2, hiddenForRoles: ['BRANCH_INPUT'] },
      { key: 'dimension.penalty_proposal', isActive: false, filterable: false, sortOrder: 3 },
      { key: 'dimension.source_record', isActive: true, filterable: true, groupable: true, exportable: false, sortOrder: 4 },
    ],
    metrics: ['metric.customer_count', 'metric.finding_count', 'metric.exposure_sum', 'metric.credit_balance_sum', 'metric.collateral_value_sum', 'metric.quantity_sum', 'metric.overdue_count', 'metric.resolved_count', 'metric.remediation_rate']
      .map((key, index) => ({ key, isActive: true, sortOrder: index, hiddenForRoles: key === 'metric.exposure_sum' ? ['BRANCH_INPUT'] : [] })),
  } as unknown as typeof appState.reportCatalogConfiguration;

  const definition = (id: string, createdByUserId: string, extra: object) => ({
    id, name: `Mẫu ${id}`, filters: {}, columns: [], exportColumns: ['dimension.cif'], visibility: 'PRIVATE', sharedWithRoles: [],
    query: { rules: [], match: 'ALL', groupBy: 'dimension.branch', metrics: ['metric.finding_count'], limit: 25 },
    createdByUserId, createdByName: 'Người tạo', createdAt: '2026-06-02T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z', ...extra,
  }) as unknown as (typeof appState.reportDefinitions)[number];
  appState.reportDefinitions.push(
    definition('report-rieng', 'user-admin', {}),
    definition('report-chung', 'user-admin', { visibility: 'ROLE_SHARED', sharedWithRoles: ['BRANCH_INPUT'], isStandard: true }),
  );
  appState.dashboardDefinitions.push({
    id: 'dashboard-1', name: 'Bảng tổng hợp', reportDefinitionIds: ['report-rieng', 'report-chung'], visibility: 'ROLE_SHARED', sharedWithRoles: ['BRANCH_INPUT'],
    createdByUserId: 'user-admin', createdByName: 'Quản trị', createdAt: '2026-06-02T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z',
  });
}

const ALL_METRICS = ['metric.customer_count', 'metric.finding_count', 'metric.exposure_sum', 'metric.credit_balance_sum', 'metric.collateral_value_sum', 'metric.quantity_sum', 'metric.overdue_count', 'metric.resolved_count', 'metric.remediation_rate'];
const run = (extra: object) => ({ rules: [], match: 'ALL', groupBy: 'dimension.branch', metrics: ['metric.finding_count'], limit: 100, ...extra });

const RULES = [
  { key: 'dimension.customer', operator: 'op.contains', value: 'ĐẠT' },
  { key: 'dimension.business_line', operator: 'op.eq', value: 'TIN_DUNG' },
  { key: 'dimension.risk_level', operator: 'op.in', values: ['CAO', 'THAP'] },
  { key: 'measure.exposure', operator: 'op.gte', value: 2 },
  { key: 'measure.quantity', operator: 'op.lte', value: 1 },
  { key: 'date.audit', operator: 'op.between', from: '2026-02-01', to: '2026-04-30' },
  { key: 'date.deadline', operator: 'op.between', from: '1900-01-01', to: '2026-04-30' },
  { key: 'date.audit', operator: 'op.eq', value: '2026-05-02' },
  { key: 'dimension.branch', operator: 'op.neq', value: '635' },
  { key: 'dimension.branch', operator: 'op.eq', value: '428' },
  { key: 'dimension.cif', operator: 'op.eq', value: ' 91000001 ' },
  { key: 'measure.credit_balance', operator: 'op.between', from: 1, to: 100 },
  { key: 'flag.overdue', operator: 'op.is_false' },
  { key: 'flag.overdue', operator: 'op.is_true' },
  { key: 'dimension.campaign', operator: 'op.eq', value: 'campaign-d' },
  { key: 'dimension.officer', operator: 'op.neq', value: 'ánh' },
];

const runs = [
  {},
  ...REPORT_PRESETS.map(preset => preset.query),
  run({ groupBy: 'dimension.officer', metrics: ALL_METRICS }),
  run({ groupBy: 'dimension.customer', metrics: ['metric.finding_count'] }),
  run({ groupBy: 'dimension.campaign', metrics: ALL_METRICS, sort: { key: 'metric.remediation_rate', direction: 'asc' } }),
  run({ groupBy: 'dimension.campaign_decision' }),
  run({ groupBy: 'flag.overdue' }),
  run({ groupBy: 'date.audit', sort: { key: 'metric.finding_count', direction: 'asc' } }),
  run({ groupBy: 'date.deadline', limit: 3 }),
  run({ groupBy: 'dimension.department', metrics: ['metric.collateral_value_sum', 'metric.credit_balance_sum'] }),
  run({ groupBy: 'dimension.channel' }),
  run({ groupBy: 'dimension.inspection_team' }),
  run({ groupBy: 'dimension.source_record' }),
  run({ groupBy: 'dimension.error_group' }),
  run({ groupBy: 'dimension.risk_level' }),
  run({ groupBy: 'dimension.business_line' }),
  run({ groupBy: 'dimension.cluster', metrics: ['metric.remediation_rate'] }),
  ...RULES.map(rule => run({ rules: [rule] })),
  run({ rules: [RULES[0], RULES[2], RULES[12]], match: 'ANY' }),
  run({ rules: [RULES[1], RULES[12]], match: 'ALL' }),
  run({ groupBy: 'dimension.officer', pivotBy: 'dimension.risk_level' }),
  run({ pivotBy: 'dimension.workflow_status', metrics: ['metric.exposure_sum'] }),
  run({ pivotBy: 'dimension.sla_status', metrics: ['metric.remediation_rate'] }),
  run({ groupBy: 'dimension.cluster', pivotBy: 'flag.overdue', limit: 2 }),
  run({ pivotBy: 'dimension.cif' }),
  run({ groupBy: 'dimension.penalty_proposal' }),
  run({ pivotBy: 'dimension.penalty_proposal' }),
  run({ rules: [{ key: 'dimension.penalty_proposal', operator: 'op.eq', value: '1.1.2' }] }),
];

const pivotStatus = run({ pivotBy: 'dimension.workflow_status' });
const drills = [
  { query: pivotStatus, rowKey: '635', columnKey: 'PENDING', page: 1, pageSize: 5 },
  { query: run({}), rowKey: '428', page: 2, pageSize: 5 },
  { query: run({}), page: 1, pageSize: 100 },
  { query: run({ groupBy: 'flag.overdue' }), rowKey: 'UNASSIGNED', page: 1, pageSize: 5 },
  { query: run({}), rowKey: 'khong-co', page: 1, pageSize: 5 },
  { query: run({ groupBy: 'dimension.penalty_proposal' }), page: 1, pageSize: 5 },
];

const presentation = {
  title: '', rowLabel: 'Nhóm "A"',
  metrics: {
    'metric.exposure_sum': { label: 'Giá trị, triệu', decimals: 2, suffix: 'tr', highlight: { operator: 'gt', value: 2, tone: 'risk' } },
    'metric.remediation_rate': { decimals: 1, highlight: { operator: 'lte', value: 50, tone: 'warn' } },
    'metric.finding_count': { suffix: 'hồ sơ', highlight: { operator: 'gte', value: 3, tone: 'ok' } },
    'metric.customer_count': { highlight: { operator: 'lt', value: 2, tone: 'ok' } },
  },
};
const COLUMNS = ['dimension.cif', 'dimension.customer', 'dimension.branch', 'dimension.department', 'dimension.campaign', 'dimension.workflow_status', 'dimension.sla_status', 'dimension.business_line', 'dimension.risk_level', 'dimension.officer', 'date.audit', 'date.deadline', 'measure.credit_balance', 'measure.exposure', 'measure.quantity', 'flag.overdue'];
const OPEN_COLUMNS = ['dimension.cif', 'dimension.branch', 'date.deadline', 'measure.quantity', 'flag.overdue'];

const exportsFor = (columns: string[], metrics: string[]) => {
  const design = { query: run({ groupBy: 'dimension.branch', metrics }), columns, section: 'design' };
  return [
    { ...design, presentation: { ...presentation, metrics: Object.fromEntries(Object.entries(presentation.metrics).filter(([key]) => metrics.includes(key))) }, reportName: 'Báo cáo: "thử" / 1' },
    { ...design, query: run({ groupBy: 'dimension.officer', pivotBy: 'dimension.risk_level' }) },
    { ...design, query: run({ groupBy: 'dimension.customer', pivotBy: 'dimension.workflow_status', metrics: ['metric.remediation_rate'] }) },
    { ...design, section: 'detail' },
    { ...design, query: run({ rules: [{ key: 'dimension.cif', operator: 'op.eq', value: 'khong-co' }] }) },
    { ...design, query: run({ rules: RULES.filter(rule => columns.length > 6 || rule.key !== 'dimension.customer' && rule.key !== 'measure.exposure'), match: 'ANY' }), presentation: { title: '  Tổng hợp <quý> & "năm"  ', metrics: {} } },
  ];
};

interface Case { method: 'GET' | 'POST'; path: string; body?: unknown; status: number; answer: unknown }

async function record(userId: string, method: 'GET' | 'POST', url: string, body?: object): Promise<Case> {
  const response = await app.inject({ method, url, headers: { 'x-user-id': userId }, ...(body ? { payload: body } : {}) });
  const entry = { method, path: url, ...(body ? { body } : {}), status: response.statusCode };
  if (response.statusCode >= 400) {
    const { code, title, detail } = response.json();
    return { ...entry, answer: { code, title, detail } };
  }
  const type = String(response.headers['content-type']);
  if (type.startsWith('application/json')) return { ...entry, answer: response.json() };
  const fileName = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(String(response.headers['content-disposition']))![1]!);
  if (!type.includes('spreadsheetml')) return { ...entry, answer: { type, fileName, text: response.body } };
  const zip = await JSZip.loadAsync(response.rawPayload);
  const parts: Record<string, string> = {};
  for (const [name, file] of Object.entries(zip.files)) if (!file.dir) parts[name] = await file.async('string');
  return { ...entry, answer: { type, fileName, parts } };
}

async function build() {
  seed();
  const accounts = [];
  for (const user of USERS) {
    const pages = [(await get('/api/v1/sync/snapshot?limit=500', user)).json()];
    const cases: Case[] = [];
    for (const url of ['/api/v1/reports/catalog', '/api/v1/reports/definitions', '/api/v1/reports/dashboards']) cases.push(await record(user, 'GET', url));
    for (const query of runs) cases.push(await record(user, 'POST', '/api/v1/reports/runs', query));
    for (const drill of drills) cases.push(await record(user, 'POST', '/api/v1/reports/drill', drill));
    const limited = user === 'user-branch-635';
    const requests = limited ? exportsFor(OPEN_COLUMNS, ['metric.customer_count', 'metric.finding_count']) : exportsFor(COLUMNS, ALL_METRICS);
    // Tệp Excel dài nên chỉ quản trị đi đủ mọi định dạng; hai vai trò kia đủ để so phạm vi và quyền.
    for (const [index, request] of requests.entries()) {
      for (const format of ['csv', 'html', 'xlsx']) {
        if (user === 'user-admin' || (index === 0 && format !== 'html') || (index === 3 && format === 'csv')) {
          cases.push(await record(user, 'POST', '/api/v1/reports/exports', { ...request, format }));
        }
      }
    }
    cases.push(await record(user, 'POST', '/api/v1/reports/exports', { query: run({}), columns: ['dimension.source_record'], format: 'csv' }));
    accounts.push({ user, pages, cases });
  }
  return JSON.parse(JSON.stringify({ now: '2026-06-15T03:00:00.000Z', accounts }));
}

describe('tệp chuẩn cho bộ so sánh báo cáo', () => {
  it('khớp với những gì web đang trả', async () => {
    const current = await build();
    const admin = current.accounts[0].cases as Case[];
    // Dữ liệu phải thật sự chạm tới các trường hợp cần so.
    expect(admin.some(entry => entry.status === 422)).toBe(true);
    expect(admin.filter(entry => entry.status === 200).length).toBeGreaterThan(60);
    // Cấu hình còn nguyên tới tài khoản cuối, và cán bộ chi nhánh thật sự bị ẩn trường.
    for (const account of current.accounts) expect(account.pages[0].reports.configuration.version).toBe(2);
    const branch = current.accounts[1].cases as Case[];
    expect((branch[0]!.answer as { fields: Array<{ key: string }> }).fields.map(field => field.key)).not.toContain('dimension.customer');
    expect(branch.some(entry => (entry.answer as { code?: string }).code === 'REPORT_FIELD_DISABLED')).toBe(true);
    if (process.env.UPDATE_FIXTURES) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      // Tệp CSV mở đầu bằng BOM. Ghi nó ở dạng escape để tệp chuẩn không có ký tự ẩn.
      fs.writeFileSync(FIXTURE, `${JSON.stringify(current).replaceAll('\uFEFF', '\\ufeff')}\n`);
    }
    expect(current).toEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  }, 180_000);
});
