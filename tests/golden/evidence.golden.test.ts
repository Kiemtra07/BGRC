import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { ACTORS, newFinding, setupActors, userId, uploadEvidence, type Actor } from './harness';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về mở bằng chứng: ai mở được tệp, tệp nào mở thẳng trong trình duyệt và tệp nào
 * chỉ tải về, và điều gì xảy ra sau khi tệp bị thu hồi. Đây là đường mà khung xem tệp gọi, nên
 * mã trạng thái và mã lỗi ở đây phải khớp với `describeEvidenceFailure` ở giao diện.
 */

const { expectGolden, finishGolden } = openGolden('evidence.golden', '# Kịch bản vàng mở bằng chứng. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');

beforeAll(async () => { await setupActors(); });
afterAll(async () => { finishGolden(); await app.close(); });

const pad = (text: string, width = 24) => text.padEnd(width);

async function open(actor: Actor, driveFileId: string) {
  const response = await app.inject({ method: 'GET', url: `/api/v1/evidence/${driveFileId}/content`, headers: { 'x-user-id': userId(actor) } });
  let code = '';
  if (response.statusCode >= 400) code = (response.json() as { code?: string }).code ?? '';
  return { response, code };
}

/** Tệp nhị phân đủ chữ ký đầu tệp để vượt kiểm tra loại tệp lúc tải lên. */
async function uploadFile(findingId: string, fileName: string, mimeType: string, content: Buffer): Promise<{ status: number; driveFileId: string; id: string }> {
  const boundary = 'golden-evidence-boundary';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const response = await app.inject({
    method: 'POST', url: `/api/v1/findings/${findingId}/evidence`,
    headers: { 'x-user-id': userId('BRANCH_INPUT'), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([head, content, tail]),
  });
  const body = response.json() as { driveFileId?: string; id?: string };
  return { status: response.statusCode, driveFileId: body.driveFileId ?? '', id: body.id ?? '' };
}

/** Gói ZIP không nén, đủ cấu trúc để qua kiểm tra gói DOCX/XLSX của máy chủ. */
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

describe('kịch bản vàng mở bằng chứng', () => {
  it('H01 ai mở được bằng chứng của hồ sơ chi nhánh 428', async () => {
    const findingId = await newFinding({ withEvidence: false });
    const upload = await uploadEvidence(findingId);
    expect(upload.status, JSON.stringify(upload.body)).toBe(200);
    const lines = ['Hồ sơ chi nhánh 428, Phòng QLKH 2; tệp PDF do BRANCH_INPUT tải lên.'];
    for (const actor of ACTORS) {
      const { response, code } = await open(actor, upload.body.driveFileId as string);
      lines.push(`${pad(actor)} -> ${response.statusCode}${code ? ` ${code}` : ''}`);
    }
    expectGolden('H01 ai mở được bằng chứng', lines);
  });

  it('H02 kiểu mở theo loại tệp', async () => {
    const findingId = await newFinding({ withEvidence: false });
    const xlsx = zipOf({ '[Content_Types].xml': '<Types/>', 'xl/workbook.xml': '<workbook/>' });
    const docx = zipOf({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<document/>' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('anh')]);
    const files: Array<[string, string, Buffer]> = [
      ['chung-tu.pdf', 'application/pdf', Buffer.from('%PDF-1.7 noi dung')],
      ['anh-chup.png', 'image/png', png],
      ['bang-ke.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx],
      ['giai-trinh.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx],
    ];
    const lines = ['Mỗi loại tệp: mã tải lên, rồi cách trình duyệt nhận tệp khi mở.'];
    for (const [fileName, mimeType, content] of files) {
      const uploaded = await uploadFile(findingId, fileName, mimeType, content);
      if (uploaded.status !== 200) { lines.push(`${pad(fileName)} tải lên ${uploaded.status}`); continue; }
      const { response } = await open('ADMIN', uploaded.driveFileId);
      const disposition = String(response.headers['content-disposition'] ?? '').split(';')[0];
      const same = response.rawPayload.equals(content) ? 'nguyên vẹn' : 'khác bản tải lên';
      lines.push(`${pad(fileName)} ${response.statusCode} ${String(response.headers['content-type'])} ${disposition} nosniff=${response.headers['x-content-type-options'] === 'nosniff'} ${same}`);
    }
    expectGolden('H02 kiểu mở theo loại tệp', lines);
  });

  it('H03 sau khi thu hồi và với mã không có thật', async () => {
    const findingId = await newFinding({ withEvidence: false });
    const upload = await uploadEvidence(findingId);
    const driveFileId = upload.body.driveFileId as string;
    const lines: string[] = [];
    lines.push(`trước khi thu hồi, ADMIN -> ${(await open('ADMIN', driveFileId)).response.statusCode}`);
    const revoked = await app.inject({
      method: 'DELETE', url: `/api/v1/findings/${findingId}/evidence/${upload.body.id as string}`,
      headers: { 'x-user-id': userId('BRANCH_INPUT') }, payload: { reason: 'Tải nhầm tệp, thay bằng bản đúng.' },
    });
    lines.push(`BRANCH_INPUT thu hồi -> ${revoked.statusCode}`);
    for (const actor of ['ADMIN', 'BRANCH_INPUT', 'INTERNAL_OFFICER'] as const) {
      const { response, code } = await open(actor, driveFileId);
      lines.push(`sau khi thu hồi, ${pad(actor, 17)} -> ${response.statusCode} ${code}`);
    }
    const missing = await open('ADMIN', 'drive_khong-co-that');
    lines.push(`mã không có thật,  ${pad('ADMIN', 17)} -> ${missing.response.statusCode} ${missing.code}`);
    expectGolden('H03 sau khi thu hồi và mã không có thật', lines);
  });
});
