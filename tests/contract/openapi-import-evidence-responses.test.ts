import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { newFinding, setupActors, uploadEvidence, userId } from '../golden/harness';
import { violations, type Json } from './schema-violations';

/**
 * Route nhận tệp và route minh chứng được đối chiếu với `docs/openapi.json`: bóc tách DOCX (hai
 * route xem trước tiểu biên bản), bản nháp chuyên đề từ DOCX, phiên tải minh chứng và callback của
 * bộ quét. Mỗi tệp DOCX dựng tại chỗ bằng JSZip, chỉ đủ phần mà bộ bóc tách đọc.
 *
 * Bảy route còn lại cần dịch vụ ngoài hoặc PostgreSQL nên nằm ở bài khác: `openapi-drive-responses.test.ts`
 * (`evidence/complete`, `provision-drive`, `report-spreadsheets`, với Drive giả), `openapi-supabase-refresh.test.ts`
 * (`auth/refresh`, với Supabase giả) và `tests/postgres/openapi-durable-responses.test.ts` (nhập nền, `outbox/{id}/retry`,
 * `internal/outbox/run`, chạy trên PostgreSQL thật).
 */

const admin = { 'x-user-id': 'user-admin' };
const scannerHeader = 'x-evidence-scanner-token';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const cell = (value: string) => `<w:tc><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`;
const tableRow = (...values: string[]) => `<w:tr>${values.map(cell).join('')}</w:tr>`;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function docx(body: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

function multipart(fileName: string, mimeType: string, file: Buffer, headers: Record<string, string>): { body: Buffer; headers: Record<string, string> } {
  const boundary = '----audit-bgs-contract';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`, 'utf8');
  return {
    body: Buffer.concat([head, file, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')]),
    headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

describe('OpenAPI response schemas: nhận tệp và minh chứng', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;
  const scannerToken = randomBytes(18).toString('base64url');

  beforeAll(async () => {
    process.env.EVIDENCE_SCANNER_CALLBACK_TOKEN = scannerToken;
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    delete process.env.EVIDENCE_SCANNER_CALLBACK_TOKEN;
    delete process.env.EVIDENCE_SCAN_ENFORCE_QUARANTINE;
    await app.close();
  });

  const expectMatches = (method: string, route: string, status: number, actual: number, body: unknown): void => {
    expect(actual, `${method} ${route} trả ${actual}: ${JSON.stringify(body)}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, body, components), `${method} ${route}`).toEqual([]);
  };

  it('bóc tách DOCX ở hai route xem trước tiểu biên bản', async () => {
    const source = await docx(`<w:tbl>${tableRow('Tên khách hàng', 'CIF', 'Mã chi nhánh', 'Tên chi nhánh', 'Mã sai sót', 'Mô tả chi tiết')}${tableRow('Khách hàng kiểm schema', '12345678', 'B635', 'Chi nhánh Nam Buôn Hồ', 'TD01.01; TD03.07', 'Mô tả từ Word')}</w:tbl>`);
    for (const route of ['/api/v1/imports/findings/docx-preview', '/api/v1/imports/findings/document-preview']) {
      const upload = multipart('tieu-bien-ban.docx', DOCX_MIME, source, admin);
      const response = await app.inject({ method: 'POST', url: route, ...upload });
      const body = response.json();
      expectMatches('POST', route, 200, response.statusCode, body);
      expect(body.rows, 'hai mã sai sót trên một dòng phải tách thành hai dòng').toHaveLength(2);
    }
  });

  it('bản nháp chuyên đề từ DOCX', async () => {
    const source = await docx([
      paragraph('Mã chuyên đề: CD-SCHEMA-2026'), paragraph('Tên chuyên đề: Kiểm tra kiểm schema'), paragraph('Số quyết định: 31/QĐ-KTNB'),
      paragraph('Từ ngày: 01/09/2026'), paragraph('Đến ngày: 30/09/2026'),
    ].join(''));
    const upload = multipart('ke-hoach.docx', DOCX_MIME, source, admin);
    const response = await app.inject({ method: 'POST', url: '/api/v1/admin/campaigns/import-draft', ...upload });
    const body = response.json();
    expectMatches('POST', '/api/v1/admin/campaigns/import-draft', 200, response.statusCode, body);
    expect(body.draft.code, 'bản nháp phải đọc được mã chuyên đề').toBe('CD-SCHEMA-2026');
  });

  it('phiên tải minh chứng và callback của bộ quét', async () => {
    const id = await newFinding({ withEvidence: false });
    const session = await app.inject({
      method: 'POST', url: `/api/v1/findings/${id}/evidence/upload-session`, headers: { 'x-user-id': userId('BRANCH_INPUT') },
      payload: { fileName: 'chung-tu.pdf', mimeType: 'application/pdf', fileSize: 1024, sha256Checksum: 'a'.repeat(64) },
    });
    expectMatches('POST', '/api/v1/findings/{id}/evidence/upload-session', 200, session.statusCode, session.json());

    process.env.EVIDENCE_SCAN_ENFORCE_QUARANTINE = 'true';
    const uploaded = await uploadEvidence(id);
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(200);
    expect(uploaded.body.status, 'bật cách ly thì tệp phải chờ bộ quét').toBe('QUARANTINED');

    const scanned = await app.inject({
      method: 'POST', url: `/api/v1/internal/evidence-scans/${uploaded.body.id}/complete`, headers: { [scannerHeader]: scannerToken },
      payload: { verdict: 'CLEAN', sha256Checksum: uploaded.body.sha256Checksum, provider: 'Bộ quét kiểm schema', scanReference: 'scan-schema-001' },
    });
    expectMatches('POST', '/api/v1/internal/evidence-scans/{id}/complete', 200, scanned.statusCode, scanned.json());
    expect(scanned.json().status).toBe('AVAILABLE');
  });
});
