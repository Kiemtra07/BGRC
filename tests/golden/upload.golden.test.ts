import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { ACTORS, STATUSES, driveTo, newFinding, read, setupActors, userId, type Actor, type Status } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về tải minh chứng lên: ai được tải ở trạng thái nào, tệp nào được nhận, tên tệp được làm sạch
 * ra sao, và thu hồi tài liệu. Đường tải lên là cửa vào của mọi tệp do người dùng gửi, nên mã lỗi và thứ tự kiểm
 * (tên, kích thước, loại, nội dung) là một phần của hợp đồng mà bản Rust phải giữ.
 */

const { expectGolden, finishGolden } = openGolden('upload.golden', '# Kịch bản vàng tải minh chứng. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

beforeAll(async () => { await setupActors(); });
afterAll(async () => { finishGolden(); await app.close(); });

const PDF = Buffer.from('%PDF-1.7 chung tu');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('anh')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('anh')]);

/** Gói ZIP không nén, đủ để qua kiểm tra gói DOCX/XLSX của máy chủ. */
function zipOf(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const DOCX = zipOf({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document/>' });
const XLSX = zipOf({ '[Content_Types].xml': '<Types/>', 'xl/workbook.xml': '<workbook/>' });

const MIME = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

interface Upload { status: number; code: string; body: { fileName?: string; status?: string; id?: string } }
async function upload(actor: Actor, findingId: string, file: { name: string; mime: string; content: Buffer } | null): Promise<Upload> {
  const boundary = 'golden-upload-boundary';
  const payload = file
    ? Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`),
      file.content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    : Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="ghichu"\r\n\r\nkhông có tệp\r\n--${boundary}--\r\n`);
  const response = await app.inject({
    method: 'POST', url: `/api/v1/findings/${findingId}/evidence`,
    headers: { 'x-user-id': userId(actor), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  let body: Upload['body'] & { code?: string } = {};
  try { body = response.json(); } catch { body = {}; }
  return { status: response.statusCode, code: response.statusCode >= 400 ? (body.code ?? '?') : '', body };
}
const show = (result: Upload): string => (result.code ? `${result.status} ${result.code}` : String(result.status));

describe('kịch bản vàng tải minh chứng', () => {
  it('U01 ai tải được ở trạng thái nào: 12 tác nhân x 6 trạng thái', async () => {
    const findings = new Map<Status, string>();
    for (const status of STATUSES) {
      // Gửi hồ sơ đi cần có sẵn một minh chứng, nên hồ sơ nào cũng bắt đầu với đúng một tệp.
      const id = await newFinding({ star: status === 'SUBMITTED_BRANCH_LEADER' });
      await driveTo(id, status);
      findings.set(status, id);
    }
    const lines: string[] = [`${''.padEnd(24)} ${STATUSES.map(status => status.padEnd(26)).join(' ')}`];
    for (const actor of ACTORS) {
      const cells: string[] = [];
      for (const status of STATUSES) cells.push(show(await upload(actor, findings.get(status)!, { name: 'chung-tu.pdf', mime: MIME.pdf, content: PDF })).padEnd(26));
      lines.push(`${actor.padEnd(24)} ${cells.join(' ')}`);
    }
    // Mỗi hồ sơ bắt đầu với 1 tệp; chênh lệch so với 1 là số lần tải được nhận.
    const evidenceCounts = [];
    for (const status of STATUSES) evidenceCounts.push(`${status}=${Number((await read(findings.get(status)!)).body.evidenceCount) - 1}`);
    lines.push(`số tệp được nhận thêm sau 12 lần tải: ${evidenceCounts.join(' ')}`);
    expectGolden('U01 ai được tải theo trạng thái', lines);
  });

  it('U02 tệp nào được nhận và theo thứ tự kiểm nào', async () => {
    const id = await newFinding({ withEvidence: false });
    const cases: Array<[string, { name: string; mime: string; content: Buffer } | null]> = [
      ['PDF hợp lệ', { name: 'chung-tu.pdf', mime: MIME.pdf, content: PDF }],
      ['PNG hợp lệ', { name: 'anh.png', mime: MIME.png, content: PNG }],
      ['JPG hợp lệ', { name: 'anh.jpg', mime: MIME.jpg, content: JPG }],
      ['JPEG hợp lệ', { name: 'anh.jpeg', mime: MIME.jpg, content: JPG }],
      ['DOCX hợp lệ', { name: 'bien-ban.docx', mime: MIME.docx, content: DOCX }],
      ['XLSX hợp lệ', { name: 'bang-ke.xlsx', mime: MIME.xlsx, content: XLSX }],
      ['đuôi viết hoa .PDF', { name: 'CHUNG-TU.PDF', mime: MIME.pdf, content: PDF }],
      ['PDF nhưng nội dung là chữ thường', { name: 'gia.pdf', mime: MIME.pdf, content: Buffer.from('khong phai pdf') }],
      ['PNG khai báo mà nội dung là PDF', { name: 'nham.png', mime: MIME.png, content: PDF }],
      ['DOCX thiếu word/document.xml', { name: 'rong.docx', mime: MIME.docx, content: zipOf({ '[Content_Types].xml': '<Types/>' }) }],
      ['XLSX thiếu xl/workbook.xml', { name: 'rong.xlsx', mime: MIME.xlsx, content: zipOf({ '[Content_Types].xml': '<Types/>' }) }],
      ['loại khai báo không khớp đuôi', { name: 'chung-tu.pdf', mime: MIME.png, content: PDF }],
      ['đuôi .exe', { name: 'cai-dat.exe', mime: 'application/octet-stream', content: Buffer.from('MZ') }],
      ['đuôi .txt', { name: 'ghi-chu.txt', mime: 'text/plain', content: Buffer.from('chu') }],
      ['không có đuôi', { name: 'chungtu', mime: MIME.pdf, content: PDF }],
      ['đuôi kép .exe.pdf', { name: 'bao-cao.exe.pdf', mime: MIME.pdf, content: PDF }],
      ['đuôi kép .js.png', { name: 'anh.js.png', mime: MIME.png, content: PNG }],
      ['tệp rỗng', { name: 'rong.pdf', mime: MIME.pdf, content: Buffer.alloc(0) }],
      ['không có phần tệp', null],
    ];
    const lines: string[] = [];
    for (const [title, file] of cases) lines.push(`${title.padEnd(36)} ${show(await upload('BRANCH_INPUT', id, file))}`);
    const big = await upload('BRANCH_INPUT', id, { name: 'lon.pdf', mime: MIME.pdf, content: Buffer.concat([PDF, Buffer.alloc(25 * 1024 * 1024)]) });
    lines.push(`${'lớn hơn 25 MB'.padEnd(36)} ${show(big)}`);
    lines.push(`số minh chứng của hồ sơ: ${(await read(id)).body.evidenceCount}`);
    expectGolden('U02 loại tệp và nội dung', lines);
  });

  it('U03 tên tệp được làm sạch trước khi lưu', async () => {
    const id = await newFinding({ withEvidence: false });
    const names = ['Báo cáo (bản 1)#2.pdf', 'chứng   từ   ngày.pdf', 'a;b,c.pdf', 'tên-có-dấu_và.số 12.pdf', '..pdf', 'x%20y.pdf'];
    const lines: string[] = [];
    for (const name of names) {
      const result = await upload('BRANCH_INPUT', id, { name, mime: MIME.pdf, content: PDF });
      lines.push(`${JSON.stringify(name).padEnd(34)} ${show(result)} lưu thành ${JSON.stringify(result.body.fileName ?? null)}`);
    }
    expectGolden('U03 làm sạch tên tệp', lines);
  });

  it('U04 phiên tải trực tiếp: ở chế độ lưu trữ cục bộ máy chủ báo tải qua máy chủ, và vẫn kiểm siêu dữ liệu', async () => {
    const id = await newFinding({ withEvidence: false });
    const session = (actor: Actor, body: unknown) => app.inject({ method: 'POST', url: `/api/v1/findings/${id}/evidence/upload-session`, headers: { 'x-user-id': userId(actor) }, payload: body as object });
    const checksum = 'a'.repeat(64);
    const valid = { fileName: 'chung-tu.pdf', mimeType: MIME.pdf, fileSize: 1024, sha256Checksum: checksum };
    const cases: Array<[Actor, string, unknown]> = [
      ['BRANCH_INPUT', 'hợp lệ', valid],
      ['BRANCH_CONTROLLER', 'người không có quyền tải', valid],
      ['BRANCH_INPUT', 'đuôi .exe', { ...valid, fileName: 'cai-dat.exe', mimeType: 'application/octet-stream' }],
      ['BRANCH_INPUT', 'lớn hơn 25 MB', { ...valid, fileSize: 25 * 1024 * 1024 + 1 }],
      ['BRANCH_INPUT', 'kích thước 0', { ...valid, fileSize: 0 }],
      ['BRANCH_INPUT', 'tên có đường dẫn', { ...valid, fileName: '../chung-tu.pdf' }],
      ['BRANCH_INPUT', 'thiếu mã băm', { fileName: 'chung-tu.pdf', mimeType: MIME.pdf, fileSize: 1024 }],
    ];
    const lines: string[] = [];
    for (const [actor, title, body] of cases) {
      const response = await session(actor, body);
      const json = response.json() as { code?: string; uploadMode?: string };
      lines.push(`${actor.padEnd(18)} ${title.padEnd(26)} ${response.statusCode} ${response.statusCode >= 400 ? json.code : `uploadMode=${json.uploadMode}`}`);
    }
    const complete = await app.inject({
      method: 'POST', url: `/api/v1/findings/${id}/evidence/complete`, headers: { 'x-user-id': userId('BRANCH_INPUT') },
      payload: { driveFileId: 'drive-khong-co', ...valid },
    });
    lines.push(`hoàn tất khi chưa có phiên tải: ${complete.statusCode} ${(complete.json() as { code?: string }).code ?? ''}`);
    expectGolden('U04 phiên tải trực tiếp', lines);
  });

  it('U05 thu hồi tài liệu: ai, khi nào, và lý do bắt buộc', async () => {
    const lines: string[] = [];
    const revoke = (actor: Actor, findingId: string, evidenceId: string, body: unknown) => app.inject({
      method: 'DELETE', url: `/api/v1/findings/${findingId}/evidence/${evidenceId}`, headers: { 'x-user-id': userId(actor) }, payload: body as object,
    });
    const code = (response: { statusCode: number; json(): unknown }) => `${response.statusCode}${response.statusCode >= 400 ? ` ${(response.json() as { code?: string }).code}` : ''}`;

    const pending = await newFinding({ withEvidence: false });
    const evidence = (await upload('BRANCH_INPUT', pending, { name: 'chung-tu.pdf', mime: MIME.pdf, content: PDF })).body.id as string;
    lines.push(`thiếu lý do: ${code(await revoke('BRANCH_INPUT', pending, evidence, {}))}`);
    lines.push(`lý do quá ngắn (1 ký tự): ${code(await revoke('BRANCH_INPUT', pending, evidence, { reason: 'x' }))}`);
    lines.push(`người kiểm soát chi nhánh thu hồi: ${code(await revoke('BRANCH_CONTROLLER', pending, evidence, { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`chi nhánh khác thu hồi: ${code(await revoke('OTHER_BRANCH_CONTROLLER', pending, evidence, { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`mã tài liệu không có: ${code(await revoke('BRANCH_INPUT', pending, 'evi-khong-co', { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`thu hồi đúng: ${code(await revoke('BRANCH_INPUT', pending, evidence, { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`thu hồi lần hai: ${code(await revoke('BRANCH_INPUT', pending, evidence, { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`số minh chứng sau khi thu hồi: ${(await read(pending)).body.evidenceCount}`);

    const submitted = await newFinding({ withEvidence: false });
    const keptId = (await upload('BRANCH_INPUT', submitted, { name: 'chung-tu.pdf', mime: MIME.pdf, content: PDF })).body.id as string;
    await driveTo(submitted, 'SUBMITTED_BRANCH');
    lines.push(`hồ sơ đã gửi kiểm soát, thu hồi: ${code(await revoke('BRANCH_INPUT', submitted, keptId, { reason: 'Tải nhầm tệp của khách khác.' }))}`);
    lines.push(`hồ sơ đã gửi kiểm soát, tải thêm: ${show(await upload('BRANCH_INPUT', submitted, { name: 'them.pdf', mime: MIME.pdf, content: PDF }))}`);
    expectGolden('U05 thu hồi tài liệu', lines);
  });
});
