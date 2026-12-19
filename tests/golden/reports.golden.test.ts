import { afterAll, beforeAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { ACTORS, send, setupActors, userId, type Actor } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về báo cáo: ai thấy dữ liệu nào, cách gộp nhóm và sắp xếp, lỗi khi yêu cầu sai, tệp xuất ra
 * và dấu vết xuất. Chạy trên bộ dữ liệu mẫu cố định của chế độ test (4 hồ sơ ở ba chi nhánh), nên mọi con số
 * có thể so từng dòng. Bản Rust phải cho đúng các dòng này.
 */

const { expectGolden, finishGolden } = openGolden('reports.golden', '# Kịch bản vàng báo cáo. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

beforeAll(async () => { await setupActors(); });
afterAll(async () => { finishGolden(); await app.close(); });

interface Group { key: string; label: string; metricValues: Record<string, number> }
interface RunBody { matchedFindingCount: number; metricValues: Record<string, number>; groups?: Group[]; pivot?: { rowField: string; columnField: string; columns: Array<{ key: string }>; rows: Array<{ key: string; values: Record<string, number>; total: number }> }; code?: string }

const run = (actor: Actor, payload: unknown) => send(actor, 'POST', '/api/v1/reports/runs', payload);
const groupsText = (groups: Group[] | undefined, metric: string): string => (groups ?? []).map(group => `${group.key}=${group.metricValues[metric]}`).join(' ');

async function exportFile(actor: Actor, payload: unknown) {
  const response = await app.inject({ method: 'POST', url: '/api/v1/reports/exports', headers: { 'x-user-id': userId(actor) }, payload: payload as object });
  // Chỉ giữ phần tên tệp không dấu; phần filename*= mã hóa lại cùng tên nên không thêm thông tin.
  const disposition = (String(response.headers['content-disposition'] ?? '').match(/filename="([^"]*)"/)?.[1] ?? '-').replace(/\d{2}-\d{2}-\d{4}/g, '<ngày>');
  return { response, disposition, type: String(response.headers['content-type'] ?? '').split(';')[0] };
}

const csvLines = (body: string): string[] => body.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.length > 0);

describe('kịch bản vàng báo cáo', () => {
  it('R01 mỗi tác nhân chỉ thấy báo cáo trong phạm vi dữ liệu của mình', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) {
      const reply = await run(actor, { groupBy: 'dimension.branch', metrics: ['metric.finding_count'] });
      const body = reply.body as RunBody;
      lines.push(`${actor.padEnd(24)} ${reply.status} khớp=${body.matchedFindingCount ?? '-'} chi nhánh: ${groupsText(body.groups, 'metric.finding_count') || '-'}`);
    }
    expectGolden('R01 phạm vi báo cáo theo tác nhân', lines);
  });

  it('R02 gộp nhóm, bộ lọc và bảng chéo cho quản trị', async () => {
    const lines: string[] = [];
    const byError = (await run('ADMIN', { groupBy: 'dimension.error_code', metrics: ['metric.customer_count', 'metric.finding_count', 'metric.exposure_sum'] })).body as RunBody;
    lines.push(`theo mã lỗi: khớp=${byError.matchedFindingCount} tổng=${JSON.stringify(byError.metricValues)}`);
    for (const group of byError.groups ?? []) lines.push(`  ${group.key} | ${group.label} | ${JSON.stringify(group.metricValues)}`);

    const filtered = (await run('ADMIN', {
      rules: [{ key: 'dimension.branch', operator: 'op.eq', value: '635' }],
      groupBy: 'dimension.error_code', metrics: ['metric.finding_count', 'metric.exposure_sum'],
    })).body as RunBody;
    lines.push(`lọc chi nhánh 635: khớp=${filtered.matchedFindingCount} ${groupsText(filtered.groups, 'metric.finding_count')}`);

    const either = (await run('ADMIN', {
      rules: [{ key: 'dimension.branch', operator: 'op.eq', value: '635' }, { key: 'dimension.branch', operator: 'op.eq', value: '102' }],
      match: 'ANY', groupBy: 'dimension.branch', metrics: ['metric.finding_count'],
    })).body as RunBody;
    const both = (await run('ADMIN', {
      rules: [{ key: 'dimension.branch', operator: 'op.eq', value: '635' }, { key: 'dimension.branch', operator: 'op.eq', value: '102' }],
      match: 'ALL', groupBy: 'dimension.branch', metrics: ['metric.finding_count'],
    })).body as RunBody;
    lines.push(`hai chi nhánh ghép HOẶC: khớp=${either.matchedFindingCount}; ghép VÀ: khớp=${both.matchedFindingCount}`);

    const limited = (await run('ADMIN', { groupBy: 'dimension.branch', metrics: ['metric.finding_count'], limit: 2 })).body as RunBody;
    lines.push(`giới hạn 2 nhóm: ${groupsText(limited.groups, 'metric.finding_count')}`);

    const crosstab = (await run('ADMIN', { groupBy: 'dimension.branch', pivotBy: 'dimension.workflow_status', metrics: ['metric.finding_count'] })).body as RunBody;
    lines.push(`bảng chéo chi nhánh x trạng thái, cột: ${(crosstab.pivot?.columns ?? []).map(column => column.key).join(',')}`);
    for (const row of crosstab.pivot?.rows ?? []) lines.push(`  ${row.key}: ${JSON.stringify(row.values)} tổng=${row.total}`);
    expectGolden('R02 gộp nhóm, lọc, bảng chéo', lines);
  });

  it('R03 yêu cầu sai bị từ chối bằng mã lỗi rõ, không trả bảng rỗng', async () => {
    const cases: Array<[string, unknown]> = [
      ['trường nhóm không có thật', { groupBy: 'dimension.khong_co', metrics: ['metric.finding_count'] }],
      ['chỉ số không có thật', { groupBy: 'dimension.branch', metrics: ['metric.khong_co'] }],
      ['không có chỉ số nào', { groupBy: 'dimension.branch', metrics: [] }],
      ['toán tử không hợp với kiểu trường', { rules: [{ key: 'measure.exposure', operator: 'op.contains', value: '6000' }], metrics: ['metric.finding_count'] }],
      ['điều kiện thiếu giá trị', { rules: [{ key: 'dimension.branch', operator: 'op.eq' }], metrics: ['metric.finding_count'] }],
      ['khoảng ngày ngược', { rules: [{ key: 'date.audit', operator: 'op.between', from: '2026-08-01', to: '2026-07-01' }], metrics: ['metric.finding_count'] }],
      ['giới hạn nhóm quá lớn', { groupBy: 'dimension.branch', metrics: ['metric.finding_count'], limit: 100000 }],
      ['cột bảng chéo mà không có nhóm (được nhận)', { pivotBy: 'dimension.workflow_status', metrics: ['metric.finding_count'] }],
      ['thân yêu cầu rỗng (dùng mặc định)', {}],
    ];
    const lines: string[] = [];
    for (const [title, payload] of cases) {
      const reply = await run('ADMIN', payload);
      lines.push(`${title.padEnd(44)} ${reply.status} ${(reply.body as RunBody).code ?? ''}`.trimEnd());
    }
    lines.push(`khách chưa đăng nhập ${(await app.inject({ method: 'POST', url: '/api/v1/reports/runs', payload: { metrics: ['metric.finding_count'] } })).statusCode}`);
    expectGolden('R03 yêu cầu báo cáo sai', lines);
  });

  it('R04 tệp xuất: định dạng, tên tệp, nội dung theo phạm vi và giới hạn từng phần', async () => {
    const query = { groupBy: 'dimension.branch', metrics: ['metric.finding_count'] };
    const columns = ['dimension.cif', 'dimension.customer', 'dimension.error_code', 'measure.exposure'];
    const lines: string[] = [];
    for (const actor of ['ADMIN', 'BRANCH_INPUT', 'VIEWER'] as const) {
      for (const [format, section] of [['csv', 'design'], ['csv', 'detail'], ['html', 'detail'], ['xlsx', 'detail']] as const) {
        const { response, disposition, type } = await exportFile(actor, { query, columns, format, section, reportName: 'Tổng hợp theo chi nhánh' });
        const buffer = response.rawPayload;
        let detail = '';
        if (response.statusCode === 200 && format === 'csv') {
          const rows = csvLines(response.body);
          detail = `dòng=${rows.length} đầu="${rows[0]}"`;
        } else if (response.statusCode === 200 && format === 'xlsx') {
          detail = `bắt đầu bằng PK=${buffer.subarray(0, 2).toString() === 'PK'}`;
        } else if (response.statusCode === 200) {
          detail = `có thẻ title=${/<title>/.test(response.body)}`;
        } else {
          detail = String((response.json() as { code?: string }).code ?? '');
        }
        lines.push(`${actor.padEnd(13)} ${format}/${section.padEnd(6)} ${response.statusCode} ${type} ${disposition} ${detail}`);
      }
    }
    lines.push('--- yêu cầu xuất sai');
    const badFormat = await exportFile('ADMIN', { query, columns, format: 'pdf' });
    const noColumns = await exportFile('ADMIN', { query, columns: [], format: 'csv' });
    const notExportable = await exportFile('ADMIN', { query, columns: ['metric.finding_count'], format: 'csv' });
    lines.push(`định dạng pdf ${badFormat.response.statusCode}; không có cột ${noColumns.response.statusCode}; cột là chỉ số ${notExportable.response.statusCode}`);
    expectGolden('R04 tệp xuất báo cáo', lines);
  });

  it('R06 mỗi lần xuất để lại một dòng nhật ký nói rõ số dòng và định dạng', async () => {
    const events = await send('ADMIN', 'GET', '/api/v1/admin/audit-events?limit=100');
    const exported = (events.body.items as Array<{ eventType: string; actorRole: string; details: string }>).filter(item => item.eventType === 'DATA_REPORT_EXPORTED');
    const lines = exported.map(item => `${item.actorRole.padEnd(13)} ${item.details.replace(/ \(IP [^)]*\)/, '')}`).sort();
    lines.push(`tổng số dòng nhật ký xuất: ${exported.length}`);
    expectGolden('R06 dấu vết xuất báo cáo', lines);
  });

  it('R05 danh sách CSV và trang tóm tắt theo từng tác nhân', async () => {
    const lines: string[] = [];
    for (const actor of ACTORS) {
      const summary = await send(actor, 'GET', '/api/v1/reports/summary');
      const csv = await app.inject({ method: 'GET', url: '/api/v1/reports/findings.csv', headers: { 'x-user-id': userId(actor) } });
      const body = summary.body as { totalCustomers?: number; totalFindings?: number; totalExposure?: number };
      lines.push(`${actor.padEnd(24)} tóm tắt ${summary.status} khách=${body.totalCustomers ?? '-'} lỗi=${body.totalFindings ?? '-'} giá trị=${body.totalExposure ?? '-'}; csv ${csv.statusCode} dòng dữ liệu=${csv.statusCode === 200 ? csvLines(csv.body).length - 1 : '-'}`);
    }
    expectGolden('R05 tóm tắt và CSV theo tác nhân', lines);
  });
});
