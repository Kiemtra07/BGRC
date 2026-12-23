/**
 * So việc nhập tệp giữa web và ứng dụng chạy trên máy. Web đọc các tệp thử, kiểm dữ liệu và tạo hồ sơ,
 * rồi ghi cả tệp lẫn câu trả lời. `desktop/crates/local/src/apply/import_parity.rs` làm lại đúng các
 * việc đó trên bản chụp kèm theo và đòi cùng kết quả. Sinh lại tệp chuẩn bằng `UPDATE_FIXTURES=1`.
 */
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-06-15T03:00:00.000Z'));
const { app } = await import('../../server/src/app');
const { appState } = await import('../../server/src/runtime/state');

const FIXTURE = path.resolve('desktop/crates/local/tests/fixtures/so-sanh-nhap.json');
const SUPERVISOR = 'user-internal-supervisor';
const OFFICER = 'user-internal-officer';
const CAMPAIGN = 'campaign-regular-2026';
const CREDIT = 'chan-audit-bgs';
const AML = 'chan-aml';

const get = async (url: string, userId: string) => (await app.inject({ method: 'GET', url, headers: { 'x-user-id': userId } })).json();
let keys = 0;
const post = async (url: string, userId: string, payload: object) => {
  keys += 1;
  const response = await app.inject({ method: 'POST', url, payload, headers: { 'x-user-id': userId, 'idempotency-key': `nhap-${keys}` } });
  return { status: response.statusCode, body: response.json() };
};

const upload = async (url: string, userId: string, name: string, content: Buffer) => {
  const payload = Buffer.concat([
    Buffer.from(`--ranh\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    content,
    Buffer.from('\r\n--ranh--\r\n'),
  ]);
  const response = await app.inject({ method: 'POST', url, payload, headers: { 'x-user-id': userId, 'content-type': 'multipart/form-data; boundary=ranh' } });
  return { status: response.statusCode, body: response.json() };
};

/* Tệp thử. Ngày của mục nén cố định để tệp chuẩn không đổi giữa hai lần sinh. */
async function zipped(entries: Record<string, string>, compression: 'DEFLATE' | 'STORE' = 'DEFLATE'): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content, { date: new Date('2026-01-01T00:00:00Z'), createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression });
}
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const run = (text: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
const paragraph = (...parts: string[]) => `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${parts.map(run).join('')}</w:p>`;
const table = (rows: string[][]) => `<w:tbl><w:tblPr/>${rows.map(row => `<w:tr><w:trPr/>${row.map(cell => `<w:tc><w:tcPr/>${cell.split('\n').map(line => paragraph(line)).join('')}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
const documentXml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const docx = (body: string, compression?: 'STORE') => zipped({ '[Content_Types].xml': '<Types/>', 'word/document.xml': documentXml(body) }, compression);

const HEADER = ['STT', 'Mã KH (CIF)', 'Tên KH', 'Mã CN', 'Chi nhánh', 'Phòng/PGD', 'Số QĐ', 'Mã sai sót', 'Nội dung sai sót', 'Mô tả chi tiết'];

async function sampleFiles(): Promise<Array<[string, Buffer]>> {
  const minutes = [
    paragraph('TIỂU BIÊN BẢN KIỂM TRA'),
    paragraph('Mã chuyên đề: CD-TD-2026'),
    paragraph('Tên chuyên đề - Kiểm tra tín dụng bán lẻ'),
    paragraph('Số quyết định: ', '121/QĐ-KTGS'),
    paragraph('Từ ngày: 01/07/2026'),
    paragraph('Đến ngày : 2026-7-31'),
    paragraph('Mô tả – rà soát hồ sơ vay'),
    table([['Thành phần', 'Ghi chú'], ['Trưởng đoàn', 'Phạm Văn A']]),
    table([
      HEADER,
      ['1', '10 482 910', 'Công ty A & B <Tây Nguyên>', 'B635', 'Chi nhánh Nam Buôn Hồ', 'PGD 1', '121/QĐ', 'TD01.01; td02.01', 'Thiếu chữ ký', 'Thiếu chữ ký trên hợp đồng.'],
      ['2', '10482911', 'Hộ\u00a0kinh doanh C', '428', '', '', '', 'TD03.01\nTD03.02, TD03.03', '', ''],
      ['3', '', 'Dòng thiếu CIF', '635', '', '', '', 'TD01.01', '', ''],
      ['4', '10482912', 'Thiếu mã lỗi', '635'],
      ['5', '10482913', 'Công ty D', '102', 'CN 102', '', '', 'TD04.01', 'Sai lãi suất', ''],
    ]),
  ].join('');
  const lines = [
    paragraph('CHUYÊN ĐỀ KIỂM TRA CHO VAY TIÊU DÙNG'),
    paragraph('Kế hoạch năm 2026'),
    paragraph('Ngày bắt đầu: 5.8.2026'),
    `<w:p>${run('Mã kế hoạch:')}<w:r><w:tab/></w:r>${run('KH-05')}</w:p>`,
  ].join('');
  const heading = [paragraph('Chuyên đề kiểm tra: Kho quỹ'), paragraph('Quyết định 77 ngày 01/01/2026'), paragraph('Số QĐ:')].join('');
  const sheet = (rows: string) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:H9"/><sheetData>${rows}</sheetData></worksheet>`;
  const shared = (values: string[]) => `<sst>${values.map((value, at) => (at === 2 ? `<si><r><t>${escape(value.slice(0, 3))}</t></r><r><t>${escape(value.slice(3))}</t></r></si>` : `<si><t>${escape(value)}</t></si>`)).join('')}</sst>`;
  const workbook = (sheetXml: string, strings: string[], date1904 = '0') => zipped({
    'xl/workbook.xml': `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${date1904}"/><sheets><sheet name="Chuyên đề" sheetId="1" r:id="rId7"/><sheet name="Khác" sheetId="2" r:id="rId8"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="/xl/sharedStrings.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/sharedStrings.xml': shared(strings),
    'xl/styles.xml': '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="165" formatCode="#,##0"/></numFmts><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0"/><xf numFmtId="164" xfId="0"/><xf numFmtId="165" xfId="0"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': sheetXml,
  });
  const names = ['Tên chuyên đề', 'Mã chuyên đề', 'Số quyết định', 'Từ ngày', 'Đến ngày', 'Mô tả', '  Kiểm tra kho quỹ  '];
  const cell = (ref: string, value: string, type = '', style = '') => `<c r="${ref}"${type && ` t="${type}"`}${style && ` s="${style}"`}><v>${value}</v></c>`;
  const header = (row: number) => `<row r="${row}">${['A', 'B', 'C', 'D', 'E', 'F'].map((column, at) => cell(`${column}${row}`, String(at), 's')).join('')}</row>`;
  const dated = sheet([
    `<row r="1"><c r="A1" t="inlineStr"><is><t>BẢNG CHUYÊN ĐỀ</t></is></c></row>`,
    header(3),
    `<row r="5">${cell('A5', '6', 's')}<c r="B5" t="str"><f>A1</f><v>CD-09</v></c>${cell('C5', '1250', '', '3')}${cell('D5', '46204', '', '1')}${cell('E5', '46234.5', '', '2')}<c r="F5" s="0"/></row>`,
    '<row r="6"/>',
  ].join(''));
  const epoch = sheet([header(1), `<row r="2">${cell('A2', '6', 's')}${cell('B2', '1')}${cell('C2', '7.5')}${cell('D2', '44742', '', '1')}${cell('E2', '31/12/2026', 'str')}${cell('F2', '1', 'b')}</row>`].join(''));
  return [
    ['tieu-bien-ban.docx', await docx(minutes)],
    ['khong-nen.docx', await docx(lines, 'STORE')],
    ['tieu-de.docx', await docx(heading)],
    ['chi-co-chu.docx', await docx(paragraph('Không có gì để lấy'))],
    ['thieu-noi-dung.docx', await zipped({ '[Content_Types].xml': '<Types/>' })],
    ['bom.docx', await docx(paragraph('a'.repeat(400_000)))],
    ['hong.docx', Buffer.from('day khong phai tep nen')],
    ['chuyen-de.xlsx', await workbook(dated, names)],
    ['lich-1904.XLSX', await workbook(epoch, names, '1')],
    ['khong-tieu-de.xlsx', await workbook(sheet(`<row r="1">${cell('A1', '1')}</row>`), names)],
    ['chi-co-tieu-de.xlsx', await workbook(sheet(header(1)), names)],
    ['sai-thu-tu.xlsx', await workbook(sheet(`${header(2)}${header(1)}`), names)],
    ['hong.xlsx', Buffer.from('day khong phai tep nen')],
    ['cu.xls', Buffer.from('\u00d0\u00cf tep Excel doi cu')],
    ['ghi-chu.txt', Buffer.from('chu thuong')],
    ['rong.docx', Buffer.alloc(0)],
  ];
}

const clientId = (n: number) => `find-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (cif: string, extra: object = {}) => ({
  campaignId: CAMPAIGN, channelId: CREDIT, cif, customerName: `Công ty ${cif}`, clusterName: 'Cụm Tây Nguyên',
  branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', errorCode: 'TD01.01', errorTitle: 'Thiếu chữ ký',
  description: 'Thiếu chữ ký trên biên bản.', ...extra,
});
const aml = (cif: string, payload: object, extra: object = {}) => row(cif, { channelId: AML, customPayload: { ghiChu: 'đủ', soTien: 5, ngayKy: '2026-06-01', loai: 'A', ...payload }, ...extra });
const bulk = (rows: object[], extra: object = {}) => ({ sourceFileName: 'nhap.xlsx', sourceType: 'XLSX', atomic: true, rows, clientIds: rows.map((_, at) => clientId(at + 1)), ...extra });

/** Dữ liệu mẫu không có loại báo cáo nào có trường riêng hay tính hạn theo ngày làm việc. */
function prepare(): void {
  const channel = appState.reportChannels.find(item => item.id === AML)!;
  channel.schemaConfig = {
    ...channel.schemaConfig!,
    fields: [
      { fieldKey: 'ghiChu', label: 'Ghi chú', dataType: 'text', isRequired: true },
      { fieldKey: 'soTien', label: 'Số tiền', dataType: 'currency', isRequired: false },
      { fieldKey: 'ngayKy', label: 'Ngày ký', dataType: 'date', isRequired: false },
      { fieldKey: 'loai', label: 'Loại', dataType: 'select', isRequired: false, dropdownOptions: [{ value: 'A', label: 'Loại A' }] },
    ],
  } as typeof channel.schemaConfig;
  channel.slaConfig = { ...channel.slaConfig!, businessDaysOnly: true, defaultDays: 5, holidayDates: ['2026-06-17', '2026-06-18'] };
  appState.auditCampaigns.find(item => item.id === CAMPAIGN)!.reportChannelIds.push(AML);
  appState.appUsers.find(item => item.id === OFFICER)!.scopes = [{ scopeType: 'CLUSTER', clusterName: 'Cụm Tây Nguyên' }];
}

const importCases: Array<[string, () => object]> = [
  ['ba hồ sơ, hạn theo cấu hình', () => bulk([row('90000001'), row('90000001', { errorCode: 'TD02.01', auditDate: '2026-05-01', exposureAmount: 12.5, quantity: 3 }), row('90000002', { deadlineDate: '2026-06-16', errorGroup: 'NHOM', inspectorName: 'Người Khác', department: 'PGD 1', decisionNo: '1/QĐ' })])],
  ['hạn theo ngày làm việc', () => bulk([aml('90000003', {}), aml('90000004', {}, { auditDate: '2026-06-01' })])],
  ['biểu mẫu tạo tay', () => bulk([row('90000005', { businessLine: 'TIN_DUNG', loanGroup: '  Nhóm 2  ', customPayload: {} })], { sourceType: 'WEB_FORM', sourceFileName: 'web-form-batch' })],
  ['trùng hồ sơ đã có, lô nguyên tử', () => bulk([row('90000006'), row('90000006', { customerName: 'Tên khác' })])],
  ['trùng được bỏ qua', () => bulk([row('90000007'), row('90000007')], { atomic: false })],
  ['loại báo cáo lạ', () => bulk([row('90000008', { channelId: 'chan-la' })])],
  ['chuyên đề lạ', () => bulk([row('90000009', { campaignId: 'campaign-la' })])],
  ['ngoài phạm vi chuyên đề', () => bulk([row('90000010', { branchCode: '999' })])],
  ['ngoài phạm vi loại báo cáo', () => bulk([row('90000011', { channelId: 'chan-op-risk' })])],
  ['ngoài cụm được phân công', () => bulk([row('90000012', { clusterName: 'Cụm Khác' })])],
  ['thiếu trường bắt buộc', () => bulk([aml('90000013', { ghiChu: '' })])],
  ['trường số sai', () => bulk([aml('90000014', { soTien: '5' })])],
  ['trường ngày sai', () => bulk([aml('90000015', { ngayKy: '01/06/2026' })])],
  ['lựa chọn lạ', () => bulk([aml('90000016', { loai: 'B' })])],
  ['dòng sai định dạng', () => bulk([row('90000017'), row('9', { quantity: 0 })])],
  ['thiếu chuyên đề', () => bulk([row('90000018', { campaignId: undefined })])],
  ['hai loại báo cáo trong một lần', () => bulk([row('90000019'), aml('90000020', {})])],
  ['không có dòng nào', () => ({ sourceFileName: ' ', sourceType: 'XLSX', rows: [] })],
];

/** Mỗi dòng sai một kiểu, để câu lỗi từng dòng khớp web. */
const stagedRows = (): Array<Record<string, unknown>> => [
  row('91000001', { loanGroup: ' Nhóm 1 ', extra: 'bỏ' }),
  {},
  row('12'),
  row('x'.repeat(21)),
  { ...row('91000002'), cif: 5, customerName: 'y'.repeat(256), branchCode: '', description: 'abcd' },
  row('91000003', { quantity: 1.5, exposureAmount: null, collateralValue: -2, creditBalance: '7' }),
  row('91000004', { quantity: -1, auditDate: '30/09/2025', deadlineDate: '2026-02-30' }),
  row('91000005', { businessLine: 'X', riskLevel: 3, loanGroup: '  ', loanPurpose: 'z'.repeat(2001) }),
  row('91000006', { customPayload: [1], errorGroup: true, inspectionTeamCode: 'y'.repeat(51), campaignId: '' }),
  row('91000007', { channelId: '', sourceRecordCode: '  ', penaltyProposalCode: 1, referenceDocument: null, officerName: false, auditDate: 20260101 }),
  row('91000001'),
  row('91000008'),
  row('91000009', { campaignId: CAMPAIGN, branchCode: '635' }),
];

/** Bỏ mã ngẫu nhiên của lô: mỗi nơi tự đặt. */
const anonymous = (value: unknown): any => JSON.parse(JSON.stringify(value ?? null, (key, entry) => {
  if (key === 'batchId' || key === 'importBatchId') return '<lô>';
  // Đường dẫn trong thân lỗi mang mã lô ngẫu nhiên.
  if (key === 'instance' && typeof entry === 'string') return entry.replace(/batch-[0-9a-f-]{36}/, '<lô>');
  if (key === 'id' && typeof entry === 'string' && /^(batch|stage)-/.test(entry)) return '<mã>';
  return entry;
}));

async function record(user: string) {
  const pages = [await get('/api/v1/sync/snapshot?limit=500', user)];
  const original = appState.findings.slice();
  const restore = () => { appState.findings.splice(0, appState.findings.length, ...original); };

  const imports = [];
  for (const [label, body] of importCases) {
    const sent = body();
    const answer = await post('/api/v1/imports/findings', user, sent);
    const details = [];
    for (const finding of answer.body.findings ?? []) {
      details.push({ finding: await get(`/api/v1/findings/${finding.id}`, user), route: await get(`/api/v1/findings/${finding.id}/approval-route`, user) });
    }
    const listed = (await get('/api/v1/findings?limit=100', user)).items.map((item: any) => item.id);
    const summary = (await get('/api/v1/bootstrap', user)).summary;
    imports.push(anonymous({ label, body: sent, status: answer.status, response: answer.body, details, listed, summary }));
    restore();
  }

  const stages = [];
  const started = await post('/api/v1/imports/findings/stage', user, { sourceFileName: 'lon.xlsx', sourceType: 'XLSX', rows: stagedRows() });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const view = () => get(`/api/v1/imports/findings/${started.body.id}/staging`, user);
  const commits = [];
  const staged = await view();
  for (const dto of [{}, { maxRows: 2, allowPartial: true }, { maxRows: 250, allowPartial: true }, { maxRows: 1 }]) {
    const answer = await post(`/api/v1/imports/findings/${started.body.id}/commit`, user, dto);
    commits.push({ dto, status: answer.status, response: answer.body, view: await view() });
  }
  stages.push(anonymous({ rows: stagedRows(), status: started.status, batch: started.body, view: staged, commits }));
  restore();

  const refused = [];
  for (const rows of [[row('92000001', { channelId: 'chan-la' })], [row('92000002', { campaignId: 'campaign-la' })], []]) {
    const body = { sourceFileName: 'lon.xlsx', sourceType: 'XLSX', rows };
    const answer = await post('/api/v1/imports/findings/stage', user, body);
    refused.push({ body, status: answer.status, code: answer.body.code });
  }

  return { user, me: await get('/api/v1/me', user), pages, imports, stages, refused };
}

describe('tệp chuẩn cho việc nhập tệp trên máy', () => {
  it('khớp máy chủ hiện tại', async () => {
    prepare();
    const files = [];
    for (const [name, content] of await sampleFiles()) {
      files.push({
        name,
        hex: content.toString('hex'),
        docx: await upload('/api/v1/imports/findings/docx-preview', SUPERVISOR, name, content),
        document: name.endsWith('.pdf') ? null : await upload('/api/v1/imports/findings/document-preview', SUPERVISOR, name, content),
        campaign: await upload('/api/v1/admin/campaigns/import-draft', SUPERVISOR, name, content),
      });
    }
    const accounts = [await record(SUPERVISOR), await record(OFFICER)];
    const fixture = { now: Date.now() / 1000, files, accounts };

    expect(files[0].docx.body.rows?.length).toBe(5);
    expect(accounts[0].imports[0].response.findingCount).toBe(3);
    const text = `${JSON.stringify(fixture, null, 1).replaceAll('\ufeff', '\\ufeff')}\n`;
    if (process.env.UPDATE_FIXTURES) fs.writeFileSync(FIXTURE, text);
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(JSON.parse(text));
  });
});
