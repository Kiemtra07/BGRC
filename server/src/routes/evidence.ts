import { FastifyRequest, FastifyInstance } from 'fastify';
import { getCurrentUser } from '../runtime/access';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { googleDriveService } from '../adapters/google-drive';
import { availableEvidencesForFinding } from '../runtime/finding-views';
import { isInlineSafeMimeType, buildInlineContentDisposition, buildAttachmentContentDisposition } from '../http/content-disposition';
import { getScopedFindingOrThrow } from '../runtime/finding-support';
import { flushSecurityEvents, persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';
import { findingStore } from '../runtime/finding-store';

export function registerEvidenceRoutes(app: FastifyInstance): void {

  // Evidence: Proxy stream content
  app.get('/api/v1/evidence/:driveFileId/content', async (req: FastifyRequest<{ Params: { driveFileId: string } }>, reply) => {
    const user = getCurrentUser(req);
    const evidence = appState.evidences.find(item => item.driveFileId === req.params.driveFileId && item.status === 'AVAILABLE');
    if (!evidence) {
      throw new HttpProblem(404, 'EVIDENCE_NOT_FOUND', 'Không tìm thấy minh chứng', 'Minh chứng không tồn tại hoặc đã bị thu hồi.');
    }
    getScopedFindingOrThrow(evidence.findingId, user);
    if (googleDriveService.usesGoogleDriveStorage()) {
      try {
        await googleDriveService.verifyCompletedEvidenceContent({
          driveFileId: evidence.driveFileId,
          fileName: evidence.fileName,
          mimeType: evidence.mimeType,
          sha256Checksum: evidence.sha256Checksum,
        });
      } catch (error) {
        if (error instanceof HttpProblem && ['EVIDENCE_CHECKSUM_MISMATCH', 'EVIDENCE_SIGNATURE_INVALID'].includes(error.code ?? '')) {
          const rejectedAt = new Date().toISOString();
          evidence.status = 'REJECTED';
          evidence.notes = 'Nội dung nguồn không còn khớp bản minh chứng đã được xác minh.';
          evidence.updatedAt = rejectedAt;
          const finding = findingStore.get(evidence.findingId);
          if (finding) {
            finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
            finding.updatedAt = rejectedAt;
          }
          await persistLocalState();
        }
        throw error;
      }
    }
    const result = await googleDriveService.getFileContentStream(req.params.driveFileId);
    if (!result) {
      throw new HttpProblem(404, 'EVIDENCE_CONTENT_NOT_FOUND', 'Không tìm thấy nội dung minh chứng', 'Metadata tồn tại nhưng nội dung tệp hiện không khả dụng.');
    }

    /**
     * Kiểu nội dung lấy từ bản ghi minh chứng đã qua validateUploadMetadata, KHÔNG lấy từ metadata
     * mà kho trả về. Thư mục Drive được chia sẻ cho người thật qua SYNC_CAMPAIGN_ACL, nên ai có
     * quyền ghi trên Drive đều có thể thay tệp bằng HTML; phục vụ nguyên kiểu do kho khai báo sẽ
     * biến một tệp minh chứng thành script chạy trên chính origin của ứng dụng. nosniff chặn nốt
     * đường trình duyệt tự đoán kiểu, và chỉ PDF/ảnh mới được mở inline.
     */
    const mimeType = evidence.mimeType;
    const fileName = evidence.fileName || result.fileName;
    reply.header('Content-Disposition', isInlineSafeMimeType(mimeType)
      ? buildInlineContentDisposition(fileName)
      : buildAttachmentContentDisposition(fileName));
    reply.header('Content-Type', mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');

    recordUserSecurityEvent(req, user, {
      type: 'DATA_EVIDENCE_DOWNLOADED',
      outcome: 'SUCCESS',
      subject: evidence.findingId,
      detail: `Xem/tải minh chứng ${fileName} của hồ sơ ${evidence.findingId}.`,
    });
    // Endpoint này không đổi dữ liệu nghiệp vụ, chỉ để lại dấu vết. Ghi thẳng vào sổ an ninh thay vì
    // ghi đè cả snapshot: trước đây chỉ xem một tệp minh chứng cũng phải trả giá của một lượt ghi
    // toàn bộ state, và cái giá đó lớn dần theo số hồ sơ trong hệ thống.
    await flushSecurityEvents();

    return reply.send(result.stream);
  });
}
