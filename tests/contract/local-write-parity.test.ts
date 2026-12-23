/**
 * So các lệnh ghi giữa web và ứng dụng chạy trên máy. Mỗi kịch bản lấy bản chụp, chạy lệnh thật trên
 * máy chủ TypeScript rồi ghi lại kết quả. `desktop/crates/local/src/apply/parity.rs` áp đúng các lệnh
 * đó lên bản chụp ấy và đòi cùng kết quả. Sinh lại tệp chuẩn bằng `UPDATE_FIXTURES=1`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-06-15T03:00:00.000Z'));
const { app } = await import('../../server/src/app');
const { appState } = await import('../../server/src/runtime/state');

const FIXTURE = path.resolve('desktop/crates/local/tests/fixtures/so-sanh-ghi.json');
const BRANCH = 'user-branch-635';
const CONTROLLER = 'user-branch-controller-635';
const SUPERVISOR = 'user-internal-supervisor';

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** `{N}` trong đường dẫn là mã do bước thứ N trả về: web cấp mã thật, máy cấp mã tạm. */
interface Step { method: Method; path: string; at?: string; body?: Record<string, unknown>; file?: { name: string; mime: string; content: string } }
interface Scenario { name: string; user: string | (() => string); findings: string[]; steps: () => Promise<Step[]> | Step[] }

const call = (method: string, url: string, userId: string, payload?: object | Buffer, headers: Record<string, string> = {}) =>
  app.inject({ method: method as Method, url, headers: { 'x-user-id': userId, ...headers }, ...(payload ? { payload } : {}) });
const get = async (url: string, userId: string) => (await call('GET', url, userId)).json();

type Start = 'PENDING' | 'SUBMITTED_BRANCH' | 'SUBMITTED_BRANCH_LEADER' | 'SUBMITTED_INTERNAL';

/** Hồ sơ thật luôn có ít nhất một ý sai sót (máy chủ tự tạo khi nhập), nên mẫu cũng vậy. */
function finding(id: string, cif: string, workflowStatus: Start, point: 'OPEN' | 'ACCEPTED' = 'OPEN'): void {
  const base = appState.findings.find(item => item.id === 'find-001')!;
  appState.findings.push({
    ...structuredClone(base), id, cif, customerName: `Công ty ${id}`, workflowStatus, version: 1, approvalRoute: undefined, isSpecialCase: false,
    subItems: [{ id: `sub-${id}`, findingId: id, content: 'Thiếu chữ ký trên biên bản.', order: 1, status: point, createdAt: base.createdAt, updatedAt: base.createdAt }],
  });
}

function evidence(findingId: string): void {
  appState.evidences.push({
    id: `ev-${findingId}`, findingId, status: 'AVAILABLE', fileName: 'a.pdf', mimeType: 'application/pdf', fileSize: 10,
    driveFileId: `local-${findingId}`, createdAt: '2026-06-01T00:00:00.000Z', uploadedByUserId: BRANCH,
  } as (typeof appState.evidences)[number]);
}

const version = '$version';
let leader = '';

/** Dữ liệu mẫu chưa có lãnh đạo chi nhánh, nên hồ sơ đặc biệt không nộp được nếu không tạo thêm. */
async function addBranchLeader(): Promise<void> {
  const response = await call('POST', '/api/v1/admin/users', 'user-admin', {
    fullName: 'Lãnh đạo chi nhánh 635', email: 'lanh.dao.635@bank.com.vn', portal: 'BRANCH', roles: ['BRANCH_LEADER'],
    primaryRole: 'BRANCH_LEADER', branchCode: '635', department: 'Phòng Kiểm soát chi nhánh', isActive: true,
  });
  expect(response.statusCode, response.body).toBeLessThan(300);
  leader = response.json().user.id;
}

const scenarios: Scenario[] = [
  {
    name: 'đánh dấu sao, tải tệp, nộp cho người đã chọn',
    user: BRANCH,
    findings: ['find-w-submit', 'find-w-submit-khac'],
    steps: async () => {
      await addBranchLeader();
      finding('find-w-submit', '91000001', 'PENDING');
      finding('find-w-submit-khac', '91000001', 'PENDING');
      return [
        { method: 'PUT', path: '/api/v1/findings/find-w-submit/special-case', body: { isSpecialCase: true, expectedVersion: version } },
        { method: 'POST', path: '/api/v1/findings/find-w-submit/evidence', file: { name: 'giai-trinh.pdf', mime: 'application/pdf', content: '%PDF-1.7\nso sanh ghi' } },
        { method: 'POST', path: '/api/v1/findings/find-w-submit/actions/submit-branch', body: { expectedVersion: version, resolutionNotes: 'Đã bổ sung đủ chứng từ.', approverSelections: 'last' } },
      ];
    },
  },
  {
    name: 'kiểm soát đánh giá ý sai sót rồi đồng ý',
    user: CONTROLLER,
    findings: ['find-w-approve'],
    steps: () => {
      finding('find-w-approve', '91000002', 'SUBMITTED_BRANCH', 'OPEN');
      evidence('find-w-approve');
      return [
        { method: 'POST', path: '/api/v1/findings/find-w-approve/sub-items/review', body: { decisions: [{ subItemId: 'sub-find-w-approve', decision: 'ACCEPT' }], reviewNote: 'Đã đối chiếu đủ.' } },
        { method: 'POST', path: '/api/v1/findings/find-w-approve/actions/branch-control-approve', body: { expectedVersion: version } },
      ];
    },
  },
  {
    name: 'lãnh đạo chi nhánh đồng ý hồ sơ đặc biệt',
    user: () => leader,
    findings: ['find-w-leader'],
    steps: () => {
      finding('find-w-leader', '91000008', 'SUBMITTED_BRANCH_LEADER', 'ACCEPTED');
      appState.findings.find(item => item.id === 'find-w-leader')!.isSpecialCase = true;
      evidence('find-w-leader');
      return [{ method: 'POST', path: '/api/v1/findings/find-w-leader/actions/branch-leader-approve', body: { expectedVersion: version } }];
    },
  },
  {
    name: 'kiểm soát chuyển trả',
    user: CONTROLLER,
    findings: ['find-w-return'],
    steps: () => {
      finding('find-w-return', '91000003', 'SUBMITTED_BRANCH', 'OPEN');
      return [{ method: 'POST', path: '/api/v1/findings/find-w-return/actions/branch-control-reject', body: { expectedVersion: version, reason: 'Thiếu biên bản kiểm tra.' } }];
    },
  },
  {
    name: 'hội sở đóng lỗi, chuyển trả và thêm ý sai sót',
    user: SUPERVISOR,
    findings: ['find-w-waive', 'find-w-back', 'find-w-point'],
    steps: () => {
      finding('find-w-waive', '91000004', 'SUBMITTED_INTERNAL', 'ACCEPTED');
      evidence('find-w-waive');
      finding('find-w-back', '91000005', 'SUBMITTED_INTERNAL');
      finding('find-w-point', '91000006', 'PENDING');
      return [
        { method: 'POST', path: '/api/v1/findings/find-w-waive/actions/internal-waive', body: { expectedVersion: version, decisionNumber: 'CV-01/2026', notes: 'Đủ căn cứ.' } },
        { method: 'POST', path: '/api/v1/findings/find-w-back/actions/internal-reject', body: { expectedVersion: version, reason: 'Chưa đủ căn cứ bỏ lỗi.' } },
        { method: 'POST', path: '/api/v1/findings/find-w-point/sub-items', body: { content: 'Hợp đồng thiếu phụ lục.', expectedVersion: version } },
      ];
    },
  },
  {
    name: 'theo dõi, tiếp nhận, ưu tiên và trả việc',
    user: BRANCH,
    findings: [],
    steps: () => {
      finding('find-w-watch', '91000007', 'PENDING');
      const customer = { targetType: 'CUSTOMER', branchCode: '635', cif: '91000007' };
      return [
        { method: 'PUT', path: '/api/v1/workspace/watch-targets', body: customer },
        { method: 'PUT', path: '/api/v1/workspace/watch-targets', body: { targetType: 'BRANCH', branchCode: '635' } },
        { method: 'PUT', path: '/api/v1/workspace/accepted', body: customer },
        { method: 'PATCH', path: '/api/v1/workspace/watch-targets/{0}/priority', body: { isPriority: true } },
        { method: 'DELETE', path: '/api/v1/workspace/accepted/{2}' },
      ];
    },
  },
];

async function pagesFor(user: string): Promise<unknown[]> {
  const pages = [];
  let after = '';
  do {
    const page = await get(`/api/v1/sync/snapshot?limit=500${after ? `&after=${after}` : ''}`, user);
    pages.push(page);
    after = page.next ?? '';
  } while (after);
  return pages;
}

/** Thay `$version` bằng phiên bản đang có, và `'last'` bằng người cuối của mỗi danh sách người nhận. */
async function filled(step: Step, user: string): Promise<Step> {
  if (!step.body) return step;
  const findingId = step.path.split('/')[4]!;
  const body = { ...step.body };
  if (body.expectedVersion === version) body.expectedVersion = (await get(`/api/v1/findings/${findingId}`, user)).version;
  if (body.approverSelections === 'last') {
    const options = await get(`/api/v1/findings/${findingId}/submit-route-options`, user);
    body.approverSelections = Object.fromEntries(options.steps.filter((entry: any) => entry.options.length).map((entry: any) => [entry.stage, entry.options.at(-1).id]));
  }
  return { ...step, body };
}

async function run(scenario: Scenario) {
  const steps: Step[] = [];
  const planned = await scenario.steps();
  const user = typeof scenario.user === 'string' ? scenario.user : scenario.user();
  const pages = await pagesFor(user);
  const made: string[] = [];
  for (const [index, template] of planned.entries()) {
    // Mỗi thao tác cách nhau một giây, như người thật bấm, để web xếp được cái nào mới hơn.
    vi.setSystemTime(new Date(Date.now() + 1000));
    const step = { ...await filled(template, user), at: new Date().toISOString() };
    steps.push(step);
    const url = step.path.replace(/\{(\d+)\}/g, (_, at) => made[Number(at)]!);
    const headers: Record<string, string> = { 'idempotency-key': `parity-${scenario.name.length}-${index}` };
    let payload: object | Buffer | undefined = step.body;
    if (step.file) {
      headers['content-type'] = 'multipart/form-data; boundary=ranh';
      payload = Buffer.from(`--ranh\r\nContent-Disposition: form-data; name="file"; filename="${step.file.name}"\r\nContent-Type: ${step.file.mime}\r\n\r\n${step.file.content}\r\n--ranh--\r\n`);
    }
    const response = await call(step.method, url, user, payload, headers);
    expect(response.statusCode, `${scenario.name}: ${step.method} ${url} ${response.body}`).toBeLessThan(300);
    made[index] = response.statusCode === 204 ? '' : response.json().id;
  }
  const findings = [];
  for (const id of scenario.findings) {
    findings.push({ id, detail: await get(`/api/v1/findings/${id}`, user), route: await get(`/api/v1/findings/${id}/approval-route`, user) });
  }
  return {
    name: scenario.name, pages, steps,
    after: { findings, work: await get('/api/v1/workspace/my-work', user), summary: await get('/api/v1/dashboards/summary', user) },
  };
}

/** Mã ngẫu nhiên đổi mỗi lần chạy, nên đánh số lại theo thứ tự gặp. */
function stable(value: unknown): unknown {
  const seen = new Map<string, string>();
  return JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => {
    if (!seen.has(id)) seen.set(id, `ma-${seen.size + 1}`);
    return seen.get(id)!;
  }));
}

describe('tệp chuẩn cho bộ so sánh lệnh ghi', () => {
  it('khớp với những gì web làm', async () => {
    const results = [];
    for (const scenario of scenarios) results.push(await run(scenario));
    const current = stable({ scenarios: results });
    if (process.env.UPDATE_FIXTURES) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, `${JSON.stringify(current)}\n`);
    }
    expect(current).toEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  }, 120_000);
});
