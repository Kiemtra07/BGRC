/**
 * Bộ so sánh giữa web và ứng dụng chạy trên máy. Tệp này sinh dữ liệu và câu trả lời chuẩn từ máy
 * chủ TypeScript. `desktop/crates/local/tests/so_sanh.rs` đọc lại và đòi Rust trả y hệt.
 * Đổi luật đọc ở web làm test này đỏ; sinh lại bằng `UPDATE_FIXTURES=1` rồi sửa Rust cho khớp.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-06-15T03:00:00.000Z'));
const { app } = await import('../../server/src/app');
const { appState } = await import('../../server/src/runtime/state');

const FIXTURE = path.resolve('desktop/crates/local/tests/fixtures/so-sanh.json');
const USERS = ['user-admin', 'user-branch-635', 'user-internal-officer'];
const get = (url: string, userId: string) => app.inject({ method: 'GET', url, headers: { 'x-user-id': userId } });

/** Thêm hồ sơ đủ khác nhau để mỗi bộ lọc đều có cái được giữ và cái bị loại. */
function seedVariety(): void {
  const statuses = ['PENDING', 'SUBMITTED_BRANCH', 'SUBMITTED_BRANCH_LEADER', 'SUBMITTED_INTERNAL', 'REJECTED', 'WAIVED_RESOLVED'] as const;
  const slas = ['ON_TRACK', 'DUE_SOON', 'OVERDUE', 'CLOSED'] as const;
  const base = appState.findings[0]!;
  for (let i = 0; i < 12; i++) {
    const id = `find-p${String(i).padStart(2, '0')}`;
    appState.findings.push({
      ...base,
      id,
      cif: `1048291${i % 3}`,
      customerName: ['Công ty TNHH Đặng Gia', 'HỘ KINH DOANH ẤM NO', 'Công ty Cà Phê Tây Nguyên'][i % 3]!,
      branchCode: i % 4 === 3 ? '999' : base.branchCode,
      branchName: i % 4 === 3 ? 'Chi nhánh Khác' : base.branchName,
      department: i % 2 ? 'Phòng QLKH 2' : base.department,
      clusterName: i % 5 === 0 ? 'Cụm Tây Nguyên' : base.clusterName,
      errorCode: ['TD01.01', 'TD05.05', 'PTD02.03'][i % 3]!,
      errorGroup: i % 2 ? 'TD01' : undefined,
      officerName: i % 3 === 0 ? 'Nguyễn Văn Ổn' : base.officerName,
      riskLevel: (['CAO', 'TRUNG_BINH', 'THAP', undefined] as const)[i % 4],
      businessLine: i % 2 ? 'TIN_DUNG' : 'PHI_TIN_DUNG',
      workflowStatus: statuses[i % statuses.length]!,
      slaStatus: slas[i % slas.length]!,
      isOverdue: i % 5 === 1,
      isSpecialCase: i % 4 === 2,
      auditDate: i % 3 === 0 ? undefined : `2026-0${1 + (i % 9)}-15`,
      createdAt: `2026-0${1 + (i % 6)}-10T02:00:00.000Z`,
      updatedAt: `2026-06-${String(1 + i).padStart(2, '0')}T02:00:00.000Z`,
      deadlineDate: `2026-0${1 + (i % 9)}-28`,
      exposureAmount: i * 1234.5,
      campaignId: i % 2 ? base.campaignId : 'campaign-khac',
    });
    if (i % 3 === 1) {
      appState.evidences.push({
        id: `ev-p${i}`, findingId: id, status: 'AVAILABLE', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10,
        driveFileId: `local-p${i}`, uploadedAt: '2026-06-01T00:00:00.000Z', uploadedByUserId: 'user-branch-635',
      } as (typeof appState.evidences)[number]);
    }
  }
  for (const userId of USERS) {
    for (const findingId of ['find-p01', 'find-p04']) appState.findingFollows.push({ userId, findingId, createdAt: '2026-06-02T00:00:00.000Z' });
  }
}

const filters: Array<Record<string, string>> = [
  {}, { limit: '3', page: '2' }, { limit: '100', page: '1' }, { campaignId: 'campaign-khac' },
  { channelId: 'CHANNEL' }, { channelId: 'CHANNEL_CODE' }, { workflowStatus: 'PENDING' }, { workflowStatus: 'WAIVED_RESOLVED' },
  { slaStatus: 'OVERDUE' }, { slaStatus: 'ON_TRACK' }, { branchCode: '999' }, { department: 'Phòng QLKH 2' },
  { clusterName: 'Cụm Tây Nguyên' }, { errorCode: 'TD05.05' }, { errorGroup: 'TD01' }, { officerName: 'Nguyễn Văn Ổn' },
  { riskLevel: 'CAO' }, { businessLine: 'TIN_DUNG' }, { unresolvedOnly: 'true' }, { specialOnly: 'true' },
  { hasEvidence: 'YES' }, { hasEvidence: 'NO' }, { dateFrom: '2026-03-01', dateTo: '2026-06-30' }, { search: 'đặng' },
  { search: 'ẤM' }, { search: 'td05' }, { search: '10482911' }, { search: 'tây nguyên' }, { search: 'không có gì' },
];

async function build() {
  seedVariety();
  const accounts = [];
  for (const user of USERS) {
    const pages = [];
    let after = '';
    do {
      const page = (await get(`/api/v1/sync/snapshot?limit=4${after ? `&after=${after}` : ''}`, user)).json();
      pages.push(page);
      after = page.next ?? '';
    } while (after);
    const details = pages.flatMap(page => page.items).map(item => item.detail);
    const base = appState.findings[0]!;
    const cases: Array<{ path: string; status: number; body: unknown }> = [];
    const record = async (url: string, onlyIds = false) => {
      const response = await get(url, user);
      let body = response.json();
      // Phần tử đầy đủ đã so ở lượt không lọc; các lượt lọc chỉ cần đúng mã và thứ tự để tệp chuẩn gọn.
      if (onlyIds && Array.isArray(body.items)) body = { ...body, items: body.items.map((item: { id: string }) => item.id) };
      cases.push({ path: url, status: response.statusCode, body: response.statusCode < 400 ? body : { code: body.code } });
    };
    await record('/api/v1/findings');
    for (const filter of filters) {
      const values = Object.fromEntries(Object.entries(filter).map(([key, value]) => [key, value === 'CHANNEL' ? base.channelId : value === 'CHANNEL_CODE' ? base.channelCode : value]));
      const query = new URLSearchParams(values).toString();
      await record(`/api/v1/findings?${query}`, true);
      await record(`/api/v1/dashboards/summary?${query}`);
    }
    for (const detail of details.slice(0, 4)) {
      await record(`/api/v1/findings/${detail.id}`);
      await record(`/api/v1/findings/${detail.id}/approval-route`);
    }
    for (const cif of new Set(details.map(detail => detail.cif as string))) {
      await record(`/api/v1/customers/${cif}/case`);
      await record(`/api/v1/customers/${cif}/case?branchCode=${base.branchCode}`);
    }
    for (const url of ['/api/v1/me', '/api/v1/bootstrap', '/api/v1/campaigns', '/api/v1/channels/active', '/api/v1/org-units/branches', '/api/v1/workspace/my-work']) await record(url);
    // Trang cấu hình: máy trả từ phần `catalog` của bản chụp, chỉ người có quyền mới có.
    if (user === 'user-admin') await record('/api/v1/admin/bootstrap');
    accounts.push({ user, pages, cases: cases.filter(entry => entry.status !== 404) });
  }
  return JSON.parse(JSON.stringify({ accounts }));
}

describe('tệp chuẩn cho bộ so sánh Rust', () => {
  it('khớp với những gì web đang trả', async () => {
    const current = await build();
    expect(current.accounts[0].pages[0].total).toBeGreaterThan(12);
    if (process.env.UPDATE_FIXTURES) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, `${JSON.stringify(current)}\n`);
    }
    expect(current).toEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  }, 120_000);
});
