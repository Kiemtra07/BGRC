import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { ACTORS, send, setupActors, userId, type Actor } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về nhập hồ sơ hàng loạt: ai được nhập, dòng nào bị chặn và vì sao, nhập từng đợt, nhập lại cùng
 * khóa chống lặp, và ai thấy hồ sơ vừa nhập. Dữ liệu nhập chạy qua cùng bộ kiểm tra như biểu mẫu nhập tay, nên
 * mã lỗi dòng là một phần của hợp đồng với tệp Excel người dùng.
 */

const { expectGolden, finishGolden } = openGolden('import.golden', '# Kịch bản vàng nhập hồ sơ hàng loạt. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

beforeAll(async () => { await setupActors(); });
afterAll(async () => { finishGolden(); await app.close(); });

const BASE_ROW = {
  channelId: 'chan-audit-bgs', campaignId: 'campaign-regular-2026', clusterName: 'Cụm Tây Nguyên',
  branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1', auditDate: '2024-10-31',
  errorTitle: 'Hồ sơ nhập kịch bản vàng', description: 'Dữ liệu hợp lệ để kiểm chứng nhập hàng loạt.', exposureAmount: 1,
};
let counter = 0;
const row = (overrides: Record<string, unknown> = {}) => {
  const n = ++counter;
  return { ...BASE_ROW, cif: `IMP-${String(n).padStart(4, '0')}`, customerName: `Khách nhập ${n}`, errorCode: `TD97.${String(n).padStart(2, '0')}`, ...overrides };
};

interface Reply { status: number; body: Record<string, any> }
const call = async (actor: Actor, method: 'GET' | 'POST', url: string, payload?: unknown, key?: string): Promise<Reply> => {
  const response = await app.inject({
    method, url, payload: payload as object | undefined,
    headers: { 'x-user-id': userId(actor), ...(key ? { 'idempotency-key': key } : {}) },
  });
  let body: Record<string, any> = {};
  try { body = response.json(); } catch { body = {}; }
  return { status: response.statusCode, body };
};
let keyCounter = 0;
/** Lập lô luôn cần khóa chống lặp; mặc định mỗi lần một khóa mới. `null` là cố ý không gửi khóa. */
const stage = (actor: Actor, rows: unknown[], key?: string | null, extra: Record<string, unknown> = {}) =>
  call(actor, 'POST', '/api/v1/imports/findings/stage', { sourceFileName: 'kich-ban.xlsx', sourceType: 'XLSX', rows, ...extra }, key === null ? undefined : (key ?? `golden-stage-auto-${++keyCounter}`));
const code = (reply: Reply) => `${reply.status}${reply.status >= 400 ? ` ${reply.body.code ?? '?'}` : ''}`;
const summary = (batch: Record<string, any>) => `${batch.status} tổng=${batch.totalRows} hợp lệ=${batch.validRowsCount} lỗi=${batch.errorRowsCount}`;

describe('kịch bản vàng nhập hồ sơ hàng loạt', () => {
  it('I01 ai được đưa dữ liệu vào lô nhập', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) {
      const reply = await stage(actor, [row()]);
      lines.push(`${actor.padEnd(24)} ${code(reply)}${reply.status === 201 ? ` ${summary(reply.body)}` : ''}`);
    }
    lines.push(`${'cán bộ nội bộ, thiếu khóa'.padEnd(24)} ${code(await stage('INTERNAL_OFFICER', [row()], null))}`);
    const anonymous = await app.inject({ method: 'POST', url: '/api/v1/imports/findings/stage', payload: { rows: [row()] } });
    lines.push(`${'khách chưa đăng nhập'.padEnd(24)} ${anonymous.statusCode}`);
    expectGolden('I01 ai được nhập', lines);
  });

  it('I02 từng dòng được kiểm như biểu mẫu nhập tay; dòng sai nói rõ trường nào', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['dòng hợp lệ', {}],
      ['thiếu mô tả', { description: '' }],
      ['mô tả quá ngắn', { description: 'ngắn' }],
      ['thiếu CIF', { cif: '' }],
      ['thiếu tên khách hàng', { customerName: '' }],
      ['thiếu mã lỗi', { errorCode: '' }],
      ['thiếu tiêu đề lỗi', { errorTitle: '' }],
      ['dư nợ âm', { exposureAmount: -5 }],
      ['dư nợ là chữ', { exposureAmount: 'nhiều' }],
      ['ngày kiểm toán sai định dạng', { auditDate: '31/10/2024' }],
      ['ngày kiểm toán không có thật', { auditDate: '2024-02-31' }],
      ['thiếu mã chi nhánh', { branchCode: '' }],
    ];
    const lines: string[] = [];
    for (const [title, overrides] of cases) {
      const reply = await stage('INTERNAL_OFFICER', [row(overrides)]);
      const batchId = reply.body.id as string;
      const detail = reply.status === 201 ? await call('INTERNAL_OFFICER', 'GET', `/api/v1/imports/findings/${batchId}/staging`) : undefined;
      const errors = ((detail?.body.items?.[0]?.errors ?? []) as Array<{ fieldKey: string; errorCode: string }>).map(item => `${item.fieldKey}:${item.errorCode}`).join(', ');
      lines.push(`${title.padEnd(32)} ${code(reply)} ${reply.status === 201 ? reply.body.status : ''} ${errors}`.trimEnd());
    }
    expectGolden('I02 kiểm từng dòng', lines);
  });

  it('I03 lô sai từ đầu: loại báo cáo, chuyên đề, thân yêu cầu', async () => {
    const lines: string[] = [];
    lines.push(`loại báo cáo không có: ${code(await stage('INTERNAL_OFFICER', [row({ channelId: 'chan-khong-co' })]))}`);
    lines.push(`không ghi loại báo cáo: ${code(await stage('INTERNAL_OFFICER', [row({ channelId: undefined })]))}`);
    lines.push(`chuyên đề không có: ${code(await stage('INTERNAL_OFFICER', [row({ campaignId: 'campaign-khong-co' })]))}`);
    lines.push(`không có dòng nào: ${code(await stage('INTERNAL_OFFICER', []))}`);
    lines.push(`thiếu tên tệp nguồn: ${code(await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings/stage', { rows: [row()] }))}`);
    lines.push(`kiểu nguồn lạ: ${code(await stage('INTERNAL_OFFICER', [row()], undefined, { sourceType: 'FAX' }))}`);
    const tooMany = await stage('INTERNAL_OFFICER', Array.from({ length: 5001 }, () => ({})));
    lines.push(`5001 dòng: ${code(tooMany)}`);
    expectGolden('I03 lô sai từ đầu', lines);
  });

  it('I04 nhập từng đợt: tiến độ, nhập lại cùng khóa, chặn khi còn dòng lỗi', async () => {
    const lines: string[] = [];
    const stagedRows = [row(), row(), row({ description: '' })];
    const staged = await stage('INTERNAL_OFFICER', stagedRows, 'golden-stage-1');
    lines.push(`lập lô: ${code(staged)} ${summary(staged.body)}`);
    const sameBody = await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings/stage', { sourceFileName: 'kich-ban.xlsx', sourceType: 'XLSX', rows: stagedRows }, 'golden-stage-1');
    lines.push(`lập lại cùng khóa, cùng thân: ${code(sameBody)} cùng lô=${sameBody.body.id === staged.body.id}`);
    const otherBody = await stage('INTERNAL_OFFICER', [row()], 'golden-stage-1');
    lines.push(`lập lại cùng khóa, thân khác: ${code(otherBody)}`);
    const batchId = staged.body.id as string;

    const strict = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 10, allowPartial: false }, 'golden-commit-strict');
    lines.push(`nhập hết, không cho nhập một phần, còn dòng lỗi: ${code(strict)}`);
    const first = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 1, allowPartial: true }, 'golden-commit-1');
    lines.push(`đợt 1 (1 dòng): ${code(first)} ${first.body.status} đã nhập=${first.body.committedFindingsCount} còn=${first.body.remainingRows}`);
    const firstReplay = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 1, allowPartial: true }, 'golden-commit-1');
    lines.push(`đợt 1 gửi lại cùng khóa: ${code(firstReplay)} đã nhập=${firstReplay.body.committedFindingsCount} còn=${firstReplay.body.remainingRows} giống bản đầu=${isDeepStrictEqual(firstReplay.body, first.body)}`);
    const second = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 1, allowPartial: true }, 'golden-commit-2');
    lines.push(`đợt 2 (1 dòng): ${code(second)} ${second.body.status} đã nhập=${second.body.committedFindingsCount} còn=${second.body.remainingRows}`);
    const third = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 1, allowPartial: true }, 'golden-commit-3');
    lines.push(`đợt 3 khi đã xong: ${code(third)} ${third.body.status ?? ''} đã nhập=${third.body.committedFindingsCount ?? '-'}`);
    const rows = await call('INTERNAL_OFFICER', 'GET', `/api/v1/imports/findings/${batchId}/staging`);
    lines.push(`trạng thái từng dòng: ${(rows.body.items as Array<{ rowNumber: number; isValid: boolean; commitStatus: string }>).map(item => `${item.rowNumber}${item.isValid ? '' : '(lỗi)'}=${item.commitStatus ?? 'không nhập'}`).join(' ')}`);
    lines.push(`maxRows = 0: ${code(await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchId}/commit`, { maxRows: 0 }, 'golden-commit-0'))}`);
    lines.push(`lô không có: ${code(await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings/batch-khong-co/commit', { maxRows: 1 }, 'golden-commit-none'))}`);
    expectGolden('I04 nhập từng đợt', lines);
  });

  it('I05 nhập hai lần cùng hồ sơ không nhân đôi; ai xem được hồ sơ vừa nhập', async () => {
    const lines: string[] = [];
    const one = row({ cif: 'IMP-TRUNG-01', errorCode: 'TD96.01' });
    const batchA = await stage('INTERNAL_OFFICER', [one]);
    const commitA = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchA.body.id}/commit`, { maxRows: 10 }, 'golden-dup-a');
    lines.push(`lần 1: ${code(commitA)} ${commitA.body.status} đã nhập=${commitA.body.committedFindingsCount} trùng=${commitA.body.committedDuplicateCount ?? 0}`);
    const batchB = await stage('INTERNAL_OFFICER', [one]);
    const commitB = await call('INTERNAL_OFFICER', 'POST', `/api/v1/imports/findings/${batchB.body.id}/commit`, { maxRows: 10 }, 'golden-dup-b');
    lines.push(`lần 2 cùng CIF và mã lỗi: ${code(commitB)} ${commitB.body.status} đã nhập=${commitB.body.committedFindingsCount} trùng=${commitB.body.committedDuplicateCount ?? 0}`);

    const visible: string[] = [];
    for (const actor of ACTORS) {
      const list = await call(actor, 'GET', '/api/v1/findings?errorCode=TD96.01&limit=50');
      const items = (list.body.items ?? list.body.data ?? []) as unknown[];
      visible.push(`${actor}=${list.status === 200 ? items.length : list.status}`);
    }
    lines.push(`số hồ sơ mã lỗi TD96.01 (chi nhánh 635) mỗi tác nhân thấy: ${visible.join(' ')}`);

    const batches = await call('INTERNAL_OFFICER', 'GET', '/api/v1/imports/batches');
    lines.push(`danh sách lô nhập của cán bộ: ${code(batches)}`);
    const viewerBatches = await call('BRANCH_INPUT', 'GET', '/api/v1/imports/batches');
    lines.push(`danh sách lô nhập của cán bộ chi nhánh: ${code(viewerBatches)}`);
    expectGolden('I05 trùng lặp và phạm vi xem', lines);
  });

  it('I06 nhập một lần không qua bước chờ duyệt dòng', async () => {
    const lines: string[] = [];
    const direct = await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings', { sourceFileName: 'mot-lan.xlsx', rows: [row(), row({ description: '' })] }, 'golden-direct-1');
    lines.push(`một lần có dòng lỗi: ${code(direct)} ${direct.status < 300 ? JSON.stringify(Object.keys(direct.body).sort()) : ''}`);
    const clean = await call('INTERNAL_OFFICER', 'POST', '/api/v1/imports/findings', { sourceFileName: 'mot-lan.xlsx', rows: [row(), row()] }, 'golden-direct-2');
    lines.push(`một lần toàn dòng đúng: ${code(clean)} ${clean.status < 300 ? JSON.stringify(Object.keys(clean.body).sort()) : ''}`);
    const branch = await call('BRANCH_INPUT', 'POST', '/api/v1/imports/findings', { sourceFileName: 'mot-lan.xlsx', rows: [row()] }, 'golden-direct-3');
    lines.push(`cán bộ chi nhánh nhập một lần: ${code(branch)}`);
    expectGolden('I06 nhập một lần', lines);
  });
});
