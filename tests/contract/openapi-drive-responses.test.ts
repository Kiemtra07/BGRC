import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appsScriptDriveGateway } from '../../server/src/adapters/apps-script-drive';
import { googleDriveService } from '../../server/src/adapters/google-drive';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { newFinding, setupActors, userId } from '../golden/harness';
import { violations, type Json } from './schema-violations';

/**
 * Ba route chỉ trả 200 khi Google Drive chạy được: tạo bảng tính báo cáo, tạo kho Drive cho chuyên
 * đề, và hoàn tất lượt tải trực tiếp của minh chứng. Cùng với đó là nhánh Drive của phiên tải lên,
 * mà lần kiểm trước chỉ chạy được nhánh cục bộ.
 *
 * Phần gọi ra Google và Apps Script được thay bằng dữ liệu giả có đúng hình dạng mà bộ chuyển đổi trả
 * về (`vi.spyOn` trên hai đối tượng dùng chung), nên bài này chứng minh phản hồi của ROUTE khớp
 * schema, không chứng minh Drive thật trả đúng. Đường đi tới Drive thật vẫn phải thử ở staging.
 */

const admin = { 'x-user-id': 'user-admin' };
const CAMPAIGN_ID = 'campaign-regular-2026';

describe('OpenAPI response schemas: các route cần Google Drive', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => {
    await app.ready();
    await setupActors();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  const expectMatches = (method: string, route: string, status: number, actual: number, body: unknown): void => {
    expect(actual, `${method} ${route} trả ${actual}: ${JSON.stringify(body)}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, body, components), `${method} ${route}`).toEqual([]);
  };

  it('tạo bảng tính báo cáo', async () => {
    vi.spyOn(googleDriveService, 'createReportSpreadsheet').mockResolvedValue({
      spreadsheetId: 'sheet-schema-001', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-schema-001', sheetName: 'Báo cáo kiểm schema',
    });
    const response = await app.inject({
      method: 'POST', url: '/api/v1/admin/report-spreadsheets', headers: admin,
      payload: { reportName: 'Báo cáo kiểm schema', sheetName: 'Báo cáo kiểm schema', columns: [{ key: 'cif', label: 'CIF' }, { key: 'customerName', label: 'Khách hàng' }] },
    });
    expectMatches('POST', '/api/v1/admin/report-spreadsheets', 200, response.statusCode, response.json());
  });

  it('tạo kho Drive cho chuyên đề', async () => {
    vi.spyOn(appsScriptDriveGateway, 'isConfigured').mockReturnValue(true);
    const execute = vi.spyOn(appsScriptDriveGateway, 'execute').mockImplementation((async (action: string) => ({
      ok: true,
      data: action === 'PROVISION_CAMPAIGN'
        ? { folderId: 'folder-schema-001', folderUrl: 'https://drive.google.com/drive/folders/folder-schema-001' }
        : {},
    })) as never);

    const response = await app.inject({ method: 'POST', url: `/api/v1/admin/campaigns/${CAMPAIGN_ID}/provision-drive`, headers: admin });

    expectMatches('POST', '/api/v1/admin/campaigns/{id}/provision-drive', 200, response.statusCode, response.json());
    expect(response.json()).toMatchObject({ driveProvisionStatus: 'READY', driveRootFolderId: 'folder-schema-001' });
    expect(execute.mock.calls.map(call => call[0])).toEqual(['PROVISION_CAMPAIGN', 'SYNC_CAMPAIGN_ACL']);
  });

  it('phiên tải lên nhánh Drive rồi hoàn tất lượt tải trực tiếp', async () => {
    const id = await newFinding({ withEvidence: false });
    const branchInput = { 'x-user-id': userId('BRANCH_INPUT') };
    const metadata = { fileName: 'chung-tu-drive.pdf', mimeType: 'application/pdf', fileSize: 2048, sha256Checksum: 'b'.repeat(64) };
    vi.spyOn(googleDriveService, 'getStorageStatus').mockResolvedValue({ mode: 'google-drive', durable: true, ready: true });
    vi.spyOn(googleDriveService, 'createResumableUploadSession').mockResolvedValue({
      uploadMode: 'google-drive', uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=schema-001',
      driveFileId: 'drive-file-schema-001', ...metadata,
    });

    const session = await app.inject({ method: 'POST', url: `/api/v1/findings/${id}/evidence/upload-session`, headers: branchInput, payload: metadata });
    expectMatches('POST', '/api/v1/findings/{id}/evidence/upload-session', 200, session.statusCode, session.json());
    expect(session.json().uploadMode).toBe('google-drive');

    vi.spyOn(googleDriveService, 'completeResumableUpload').mockResolvedValue({
      driveFileId: 'drive-file-schema-001', driveUrl: 'https://drive.google.com/file/d/drive-file-schema-001/view',
      sha256Checksum: metadata.sha256Checksum, fileSize: metadata.fileSize, mimeType: metadata.mimeType, folderPath: 'schema',
    });
    vi.spyOn(googleDriveService, 'verifyCompletedEvidenceContent').mockResolvedValue(undefined);

    const completed = await app.inject({
      method: 'POST', url: `/api/v1/findings/${id}/evidence/complete`, headers: branchInput,
      payload: { ...metadata, driveFileId: 'drive-file-schema-001' },
    });
    expectMatches('POST', '/api/v1/findings/{id}/evidence/complete', 200, completed.statusCode, completed.json());
    expect(completed.json()).toMatchObject({ findingId: id, driveFileId: 'drive-file-schema-001' });
  });
});
