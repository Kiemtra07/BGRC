/**
 * Dọn tệp chứng cứ: cách ly tệp của chứng cứ bị thu hồi, quét thư mục cách ly, xoá lượt tải lên quá hạn.
 */
import { EvidenceObject } from '../../../shared/contracts';
import { googleDriveService } from '../adapters/google-drive';
import { app } from './app-instance';
import { appState } from './state';
import { persistLocalState } from './persistence';

/**
 * Đưa tệp của minh chứng đã thu hồi vào vùng cách ly. Không ném lỗi: bản ghi đã thu hồi là sự thật
 * nghiệp vụ, còn việc dời tệp có thể thử lại bằng `sweepRevokedEvidenceQuarantine`.
 */
export async function quarantineRevokedEvidenceFile(evidence: EvidenceObject): Promise<boolean> {
  try {
    await googleDriveService.quarantineEvidenceFile(evidence.driveFileId);
    evidence.storageQuarantinedAt = new Date().toISOString();
    return true;
  } catch (error) {
    app.log.warn({ err: error, evidenceId: evidence.id }, 'Chưa cách ly được tệp của minh chứng đã thu hồi; sẽ thử lại ở lượt bảo trì sau.');
    return false;
  }
}

export async function sweepRevokedEvidenceQuarantine(): Promise<{ pendingCount: number; quarantinedCount: number; failedCount: number }> {
  const pending = appState.evidences.filter(evidence => evidence.status === 'REVOKED' && !evidence.storageQuarantinedAt);
  let quarantinedCount = 0;
  for (const evidence of pending) {
    if (await quarantineRevokedEvidenceFile(evidence)) quarantinedCount += 1;
  }
  if (quarantinedCount > 0) await persistLocalState();
  return { pendingCount: pending.length, quarantinedCount, failedCount: pending.length - quarantinedCount };
}

export async function cleanupExpiredEvidenceUploads(asOf = new Date()): Promise<{ expiredCount: number; deletedCount: number; alreadyRegisteredCount: number; failedCount: number }> {
  const expired = appState.pendingEvidenceUploads.filter(upload => {
    const expiresAt = Date.parse(upload.expiresAt);
    return !Number.isFinite(expiresAt) || expiresAt <= asOf.getTime();
  });
  let deletedCount = 0;
  let alreadyRegisteredCount = 0;
  let failedCount = 0;

  for (const upload of expired) {
    if (appState.evidences.some(evidence => evidence.driveFileId === upload.driveFileId)) {
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter(candidate => candidate.id !== upload.id);
      alreadyRegisteredCount += 1;
      continue;
    }
    try {
      await googleDriveService.deleteEvidenceFile(upload.driveFileId);
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter(candidate => candidate.id !== upload.id);
      deletedCount += 1;
    } catch (error) {
      failedCount += 1;
      app.log.warn({ error, uploadId: upload.id, findingId: upload.findingId }, 'Không thể dọn tệp Drive tải dở; sẽ thử lại ở lượt cron sau.');
    }
  }
  if (deletedCount > 0 || alreadyRegisteredCount > 0) await persistLocalState();
  return { expiredCount: expired.length, deletedCount, alreadyRegisteredCount, failedCount };
}

