/**
 * Tra cứu lô nhập tạm và số dòng còn chờ.
 */
import { UserProfile, ImportBatch } from '../../../shared/contracts';
import { appState } from './state';
import { HttpProblem } from '../http/problem';
import { canAccessCampaign } from '../modules/campaigns/campaign-service';

export function stagedImportBatchOrThrow(batchId: string, user: UserProfile): ImportBatch {
  const batch = appState.importBatches.find(item => item.id === batchId);
  if (!batch) throw new HttpProblem(404, 'IMPORT_BATCH_NOT_FOUND', 'Không tìm thấy lô nhập', 'Lô nhập staging không tồn tại.');
  const campaign = batch.campaignId ? appState.auditCampaigns.find(item => item.id === batch.campaignId) : undefined;
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, 'SCOPE_FORBIDDEN', 'Không thuộc phạm vi dữ liệu', 'Bạn không có quyền xử lý lô nhập của chuyên đề này.');
  }
  return batch;
}

export function stagedImportRemainingRows(batchId: string): number {
  return appState.stagingRows.filter(row => row.batchId === batchId && row.isValid && row.commitStatus === 'PENDING').length;
}

