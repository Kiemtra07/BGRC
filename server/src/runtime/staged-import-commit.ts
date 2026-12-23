/**
 * Chốt lô nhập hồ sơ đã kiểm: ghi từng đoạn kèm điểm dừng, và chạy tiếp ở nền khi cần.
 */
import {
  UserProfile,
  buildFindingBusinessKey,
  Finding,
  WebFormFindingDTO,
} from '../../../shared/contracts';
import type { IdempotencyContext, StagedFindingImportCheckpointResponse } from './types';
import { stagedImportBatchOrThrow, stagedImportRemainingRows } from './staged-import';
import { HttpProblem } from '../http/problem';
import { appState } from './state';
import {
  ensureFindingSubItems,
  normalizeFindingSpecialCase,
  createFindingFromDto,
  ensureFindingDriveFolders,
} from './finding-support';
import { type EnqueueOutboxEvent } from '../repositories/outbox';
import { createStagedImportCheckpointEvent } from '../modules/ingestion/staged-import-background';
import { z } from 'zod';
import { requireAppCapability } from './capabilities';
import { findingStore } from './finding-store';
import { commitFindings } from './finding-commit';

export interface BackgroundImportCheckpointPayload {
  batchId: string;
  userId: string;
  maxRows: number;
  checkpointRowNumber: number;
}

export async function commitStagedFindingImport(
  batchId: string,
  user: UserProfile,
  dto: { maxRows: number; allowPartial: boolean },
  options: { idempotency?: IdempotencyContext<StagedFindingImportCheckpointResponse>; expectedCheckpointRowNumber?: number } = {},
): Promise<StagedFindingImportCheckpointResponse> {
  const batch = stagedImportBatchOrThrow(batchId, user);
  if (batch.status === 'COMMITTED') {
    return { ...batch, remainingRows: 0, idempotentReplay: true };
  }
  const isBackgroundCheckpoint = options.expectedCheckpointRowNumber !== undefined;
  if (isBackgroundCheckpoint) {
    if (!batch.backgroundProcessing) {
      throw new HttpProblem(409, 'IMPORT_BACKGROUND_NOT_ACTIVE', 'Lô nhập nền không còn hoạt động', 'Sự kiện nền không còn phù hợp với trạng thái hiện tại của lô nhập.');
    }
    const currentCheckpoint = batch.checkpointRowNumber ?? 0;
    if (currentCheckpoint > options.expectedCheckpointRowNumber!) {
      return { ...batch, remainingRows: stagedImportRemainingRows(batch.id), idempotentReplay: true };
    }
    if (currentCheckpoint < options.expectedCheckpointRowNumber!) {
      throw new HttpProblem(409, 'IMPORT_BACKGROUND_CHECKPOINT_STALE', 'Checkpoint nền không hợp lệ', 'Sự kiện nền không được bỏ qua checkpoint chưa hoàn tất.');
    }
  } else if (batch.backgroundProcessing) {
    throw new HttpProblem(409, 'IMPORT_BACKGROUND_IN_PROGRESS', 'Lô nhập đang chạy nền', 'Không thể chạy đồng thời checkpoint thủ công và worker nền.');
  }
  const rows = appState.stagingRows.filter(row => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
  if (batch.errorRowsCount > 0 && !dto.allowPartial) {
    throw new HttpProblem(409, 'IMPORT_STAGING_HAS_ERRORS', 'Lô staging còn lỗi', 'Sửa các dòng lỗi hoặc xác nhận chỉ commit các dòng hợp lệ.');
  }
  const candidates = rows.filter(row => row.isValid && row.commitStatus === 'PENDING').slice(0, dto.maxRows);
  const now = new Date().toISOString();
  const seenKeys = new Set(findingStore.scanAll().map(item => buildFindingBusinessKey(item)));
  const imported: Finding[] = [];
  let duplicates = 0;
  for (const row of candidates) {
    const parsed = row.parsedData as WebFormFindingDTO;
    const key = buildFindingBusinessKey(parsed);
    if (seenKeys.has(key)) {
      row.commitStatus = 'DUPLICATE';
      row.errors.push({ rowNumber: row.rowNumber, fieldKey: 'row', fieldLabel: 'Dòng dữ liệu', rawValue: row.rawData, errorCode: 'IMPORT_DUPLICATE', errorMessage: 'Dòng trùng với hồ sơ đã tồn tại tại thời điểm commit.', isBlocking: false });
      duplicates += 1;
      continue;
    }
    seenKeys.add(key);
    // Mã máy đặt chỉ được dùng khi chưa thuộc về hồ sơ nào; bỏ trống thì web tự đặt.
    const id = row.clientId && !findingStore.get(row.clientId) ? row.clientId : undefined;
    imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
      ...createFindingFromDto(parsed, user, id),
      importBatchId: batch.id,
      importedByUserId: user.id,
      importedByName: user.fullName,
      importedAt: now,
      importSourceType: batch.sourceType,
      importSourceFileName: batch.fileName,
    })));
  }
  await ensureFindingDriveFolders(imported);
  findingStore.addNewest(...imported);
  for (const row of candidates) {
    if (row.commitStatus === 'PENDING') {
      row.commitStatus = 'COMMITTED';
      row.committedAt = now;
    }
  }
  const remainingRows = stagedImportRemainingRows(batch.id);
  batch.committedFindingsCount = (batch.committedFindingsCount ?? 0) + imported.length;
  batch.committedDuplicateCount = (batch.committedDuplicateCount ?? 0) + duplicates;
  batch.checkpointRowNumber = candidates.at(-1)?.rowNumber ?? batch.checkpointRowNumber;
  batch.status = remainingRows === 0 ? 'COMMITTED' : 'COMMITTING';
  if (batch.status === 'COMMITTED') batch.committedAt = now;
  let nextBackgroundEvent: EnqueueOutboxEvent | null = null;
  if (isBackgroundCheckpoint) {
    if (remainingRows === 0) {
      delete batch.backgroundProcessing;
      delete batch.backgroundCheckpointSize;
    } else {
      nextBackgroundEvent = createStagedImportCheckpointEvent({
        batchId: batch.id,
        userId: batch.uploadedByUserId,
        checkpointRowNumber: batch.checkpointRowNumber ?? 0,
        maxRows: batch.backgroundCheckpointSize ?? dto.maxRows,
        remainingRows,
      });
    }
  }
  const response = { ...batch, remainingRows, committedThisCheckpoint: imported.length, duplicateThisCheckpoint: duplicates };
  await commitFindings({
    ...(options.idempotency ? { completeIdempotency: { context: options.idempotency, response } } : {}),
    ...(nextBackgroundEvent ? { outboxEvents: [nextBackgroundEvent] } : {}),
  });
  return response;
}

export async function runStagedImportBackgroundCheckpoint(payload: Record<string, unknown>): Promise<StagedFindingImportCheckpointResponse> {
  const parsed = z.object({
    batchId: z.string().min(1),
    userId: z.string().min(1),
    maxRows: z.number().int().min(1).max(1_000),
    checkpointRowNumber: z.number().int().nonnegative(),
  }).parse(payload) as BackgroundImportCheckpointPayload;
  const user = appState.appUsers.find(item => item.id === parsed.userId);
  if (!user) throw new HttpProblem(409, 'IMPORT_BACKGROUND_USER_NOT_FOUND', 'Không tìm thấy người nhập', 'Worker không thể xử lý lô khi tài khoản người nhập không còn tồn tại.');
  requireAppCapability(user, 'IMPORT_FINDINGS');
  return commitStagedFindingImport(parsed.batchId, user, { maxRows: parsed.maxRows, allowPartial: false }, {
    expectedCheckpointRowNumber: parsed.checkpointRowNumber,
  });
}

