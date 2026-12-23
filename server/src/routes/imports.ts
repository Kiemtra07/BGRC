import { FastifyRequest, FastifyInstance } from 'fastify';
import { getCurrentUser } from '../runtime/access';
import {
  StageFindingImportSchema,
  ImportBatch,
  ScheduleStagedFindingImportSchema,
  CommitStagedFindingImportSchema,
  BulkFindingImportSchema,
  Finding,
  buildFindingBusinessKey,
  StagingRow,
  WebFormFindingSchema,
} from '../../../shared/contracts';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { canAccessCampaign } from '../modules/campaigns/campaign-service';
import crypto from 'node:crypto';
import { postgresOutbox } from '../runtime/repositories';
import type { StagedFindingImportCheckpointResponse } from '../runtime/types';
import { createStagedImportCheckpointEvent } from '../modules/ingestion/staged-import-background';
import { requireRoles } from '../security/access-control';
import { parseFindingDocx, FindingDocumentImportError, parseFindingPdf } from '../modules/ingestion/finding-document-import';
import { requireAppCapability } from '../runtime/capabilities';
import { stagedImportBatchOrThrow, stagedImportRemainingRows } from '../runtime/staged-import';
import { createFindingFromDto, ensureFindingDriveFolders, ensureFindingSubItems, normalizeFindingSpecialCase, uniqueCustomerCount } from '../runtime/finding-support';
import { idempotencyContext } from '../runtime/idempotency';
import { persistLocalState } from '../runtime/persistence';
import { commitStagedFindingImport } from '../runtime/staged-import-commit';
import { findingStore } from '../runtime/finding-store';
import { commitFindings } from '../runtime/finding-commit';

function stagedRowForFindingImport(rawData: Record<string, unknown>, batchId: string, rowNumber: number): StagingRow {
  const parsed = WebFormFindingSchema.safeParse(rawData);
  if (parsed.success) {
    return {
      id: `stage-${crypto.randomUUID()}`,
      batchId,
      rowNumber,
      rawData,
      parsedData: parsed.data,
      isValid: true,
      errors: [],
      commitStatus: 'PENDING',
    };
  }
  return {
    id: `stage-${crypto.randomUUID()}`,
    batchId,
    rowNumber,
    rawData,
    parsedData: {},
    isValid: false,
    errors: parsed.error.issues.map(issue => ({
      rowNumber,
      fieldKey: issue.path.map(String).join('.') || 'row',
      fieldLabel: issue.path.map(String).join('.') || 'Dòng dữ liệu',
      rawValue: issue.path.length === 1 ? rawData[String(issue.path[0])] : rawData,
      errorCode: issue.code,
      errorMessage: issue.message,
      isBlocking: true,
    })),
  };
}

export function registerImportRoutes(app: FastifyInstance): void {

  app.post('/api/v1/imports/findings/stage', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'IMPORT_FINDINGS');
    const dto = StageFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext<ImportBatch>(req, user, dto);
    if (idempotency.replay) return reply.code(201).send(idempotency.replay);
    const candidateChannelId = dto.rows.map(row => String(row.channelId ?? '')).find(Boolean);
    const channel = appState.reportChannels.find(item => item.id === candidateChannelId);
    if (!channel) throw new HttpProblem(422, 'IMPORT_CHANNEL_INVALID', 'Loại báo cáo không hợp lệ', 'Mỗi lô staging phải chứa mã loại báo cáo hợp lệ.');
    const candidateCampaignId = dto.rows.map(row => String(row.campaignId ?? '')).find(Boolean) || undefined;
    const campaign = candidateCampaignId ? appState.auditCampaigns.find(item => item.id === candidateCampaignId) : undefined;
    if (candidateCampaignId && !campaign) throw new HttpProblem(422, 'IMPORT_CAMPAIGN_INVALID', 'Chuyên đề không hợp lệ', 'Chuyên đề của lô staging không tồn tại.');
    if (campaign && !canAccessCampaign(user, campaign)) throw new HttpProblem(403, 'SCOPE_FORBIDDEN', 'Không thuộc phạm vi dữ liệu', 'Bạn không có quyền nhập dữ liệu cho chuyên đề này.');

    const now = new Date().toISOString();
    const batchId = `batch-${crypto.randomUUID()}`;
    const rows: StagingRow[] = dto.rows.map((row, index) => ({
      ...stagedRowForFindingImport(row, batchId, index + 1),
      ...(dto.clientIds ? { clientId: dto.clientIds[index] } : {}),
    }));
    const invalidRows = rows.filter(row => !row.isValid);
    const batch: ImportBatch = {
      id: batchId,
      channelId: channel.id,
      channelName: channel.name,
      campaignId: candidateCampaignId,
      channelVersionId: channel.currentVersionId || 'v1',
      fileName: dto.sourceFileName,
      sourceType: dto.sourceType,
      totalRows: rows.length,
      validRowsCount: rows.length - invalidRows.length,
      errorRowsCount: invalidRows.length,
      status: invalidRows.length > 0 ? 'VALIDATED_WITH_ERRORS' : 'READY_TO_COMMIT',
      uploadedByUserId: user.id,
      uploadedByName: user.fullName,
      createdAt: now,
      checkpointRowNumber: 0,
      committedFindingsCount: 0,
      committedDuplicateCount: 0,
    };
    appState.stagingRows.push(...rows);
    appState.importBatches.unshift(batch);
    await persistLocalState({
      completeIdempotency: { context: idempotency, response: batch, status: 201 },
    });
    return reply.code(201).send(batch);
  });

  app.get('/api/v1/imports/findings/:batchId/staging', async (req: FastifyRequest<{ Params: { batchId: string } }>) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'IMPORT_FINDINGS');
    const batch = stagedImportBatchOrThrow(req.params.batchId, user);
    const items = appState.stagingRows.filter(row => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
    return { batch, items, total: items.length };
  });

  app.post('/api/v1/imports/findings/:batchId/background', async (req: FastifyRequest<{ Params: { batchId: string; }; Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'IMPORT_FINDINGS');
    if (!postgresOutbox) {
      throw new HttpProblem(503, 'BACKGROUND_IMPORT_REQUIRES_POSTGRES', 'Nhập nền chưa sẵn sàng', 'Chức năng này chỉ chạy khi PostgreSQL outbox bền vững đã được cấu hình.');
    }
    const dto = ScheduleStagedFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext<StagedFindingImportCheckpointResponse>(req, user, dto);
    if (idempotency.replay) return reply.code(202).send(idempotency.replay);
    const batch = stagedImportBatchOrThrow(req.params.batchId, user);
    if (batch.status === 'COMMITTED') {
      const response = { ...batch, remainingRows: 0, idempotentReplay: true };
      await persistLocalState({ completeIdempotency: { context: idempotency, response, status: 202 } });
      return reply.code(202).send(response);
    }
    if (batch.backgroundProcessing) {
      throw new HttpProblem(409, 'IMPORT_BACKGROUND_IN_PROGRESS', 'Lô nhập đang chạy nền', 'Lô nhập này đã có worker nền đang xử lý.');
    }
    if (batch.errorRowsCount > 0) {
      throw new HttpProblem(409, 'IMPORT_STAGING_HAS_ERRORS', 'Lô staging còn lỗi', 'Sửa các dòng lỗi trước khi chuyển lô sang chạy nền.');
    }
    const remainingRows = stagedImportRemainingRows(batch.id);
    const event = createStagedImportCheckpointEvent({
      batchId: batch.id,
      userId: batch.uploadedByUserId,
      checkpointRowNumber: batch.checkpointRowNumber ?? 0,
      maxRows: dto.maxRows,
      remainingRows,
    });
    batch.backgroundProcessing = remainingRows > 0;
    batch.backgroundCheckpointSize = dto.maxRows;
    batch.status = remainingRows === 0 ? 'COMMITTED' : 'COMMITTING';
    const response = { ...batch, remainingRows };
    await persistLocalState({
      completeIdempotency: { context: idempotency, response, status: 202 },
      ...(event ? { outboxEvents: [event] } : {}),
    });
    return reply.code(202).send(response);
  });

  app.post('/api/v1/imports/findings/:batchId/commit', async (req: FastifyRequest<{ Params: { batchId: string; }; Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'IMPORT_FINDINGS');
    const dto = CommitStagedFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext<StagedFindingImportCheckpointResponse>(req, user, dto);
    if (idempotency.replay) return reply.send(idempotency.replay);
    return commitStagedFindingImport(req.params.batchId, user, dto, { idempotency });
  });

  app.get('/api/v1/imports/batches', async (req: FastifyRequest<{ Querystring: { campaignId?: string; channelId?: string } }>) => {
    const user = getCurrentUser(req);
    requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
    const { campaignId, channelId } = req.query;
    const items = appState.importBatches.filter(batch => {
      if (campaignId && batch.campaignId !== campaignId) return false;
      if (channelId && batch.channelId !== channelId) return false;
      const campaign = batch.campaignId ? appState.auditCampaigns.find(item => item.id === batch.campaignId) : undefined;
      return !campaign || canAccessCampaign(user, campaign);
    });
    return { items, total: items.length };
  });

  app.post('/api/v1/imports/findings', async (req: FastifyRequest<{ Body: any }>, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, 'IMPORT_FINDINGS');
    const batch = BulkFindingImportSchema.parse(req.body);
    const idempotency = batch.sourceType === 'API_BULK'
      ? undefined
      : await idempotencyContext<{
        batchId: string;
        sourceFileName: string;
        customerCount: number;
        findingCount: number;
        duplicateCount: number;
        findings: Finding[];
      }>(req, user, batch);
    const replay = idempotency?.replay;
    if (replay) {
      // Bản lưu chỉ giữ phần tóm tắt; danh sách hồ sơ dựng lại từ chính state theo batchId, nên nó
      // luôn phản ánh đúng dữ liệu đang có thay vì một ảnh chụp đông cứng từ lần gọi đầu.
      return reply.code(201).send({
        ...replay,
        findings: findingStore.byImportBatch(replay.batchId),
      });
    }
    const imported: Finding[] = [];
    let duplicateCount = 0;
    const batchId = `batch-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const seenKeys = new Set(findingStore.scanAll().map(item => buildFindingBusinessKey(item)));
    for (const [index, row] of batch.rows.entries()) {
      const key = buildFindingBusinessKey(row);
      if (seenKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(key);
      // Mã máy đặt chỉ được dùng khi chưa thuộc về hồ sơ nào; bỏ trống thì web tự đặt.
      const asked = batch.clientIds?.[index];
      const id = asked && !findingStore.get(asked) ? asked : undefined;
      // Chiếu đúng như restoreDurableLocalState chiếu khi nạp lại state. Thiếu bước này thì hồ sơ nằm
      // trong state có `isSpecialCase` còn hồ sơ vừa trả về thì không, nên hai lần gọi cùng một
      // Idempotency-Key trả về hai thân khác nhau: mà idempotent thì đúng nghĩa là không được khác.
      imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
        ...createFindingFromDto(row, user, id),
        importBatchId: batchId,
        importedByUserId: user.id,
        importedByName: user.fullName,
        importedAt: now,
        importSourceType: batch.sourceType,
        importSourceFileName: batch.sourceFileName,
      })));
    }
    if (batch.atomic && duplicateCount > 0) {
      throw new HttpProblem(409, 'IMPORT_BATCH_DUPLICATE', 'Lô nhập có dữ liệu trùng', `Phát hiện ${duplicateCount} dòng trùng với dữ liệu hiện có. Lô nguyên tử chưa ghi dữ liệu nào.`);
    }
    const channel = appState.reportChannels.find(item => item.id === batch.rows[0].channelId)!;
    await ensureFindingDriveFolders(imported);
    findingStore.addNewest(...imported);
    appState.importBatches.unshift({
      id: batchId,
      channelId: channel.id,
      channelName: channel.name,
      campaignId: batch.rows[0].campaignId,
      channelVersionId: channel.currentVersionId || 'v1',
      fileName: batch.sourceFileName,
      sourceType: batch.sourceType,
      totalRows: batch.rows.length,
      validRowsCount: imported.length,
      errorRowsCount: duplicateCount,
      status: 'COMMITTED',
      uploadedByUserId: user.id,
      uploadedByName: user.fullName,
      createdAt: now,
      committedAt: now,
      committedFindingsCount: imported.length,
    });
    const response = {
      batchId,
      sourceFileName: batch.sourceFileName,
      customerCount: uniqueCustomerCount(imported),
      findingCount: imported.length,
      duplicateCount,
      findings: imported,
    };
    // Không lưu mảng hồ sơ vào bộ nhớ chống lặp. Một lần nhập 5.000 dòng để lại khoảng 8,5 MB nằm
    // vĩnh viễn trong snapshot mà mọi request sau đó đều phải đọc và ghi; phần tóm tắt cộng batchId
    // là đủ để dựng lại nguyên phản hồi khi có lần gọi lặp.
    // Một lần ghi là đủ. Bản trước gọi persistLocalState() hai lần liền nhau trong cùng handler, tức
    // nhân đôi đúng thao tác đắt nhất của hệ thống mà không đổi lấy gì.
    await commitFindings(idempotency
      ? { completeIdempotency: { context: idempotency, response: { ...response, findings: [] }, status: 201 } }
      : undefined);
    return reply.code(201).send(response);
  });

  app.post('/api/v1/imports/findings/docx-preview', async (req, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
    const data = await req.file();
    if (!data) throw new HttpProblem(422, 'FINDING_DOCX_REQUIRED', 'Thiếu tệp DOCX', 'Hãy chọn tệp DOCX có bảng sai sót được hỗ trợ.');
    if (!data.filename.toLowerCase().endsWith('.docx')) throw new HttpProblem(422, 'FINDING_DOCX_INVALID', 'Sai định dạng', 'Chỉ hỗ trợ tệp .docx ở nguồn này.');
    try {
      return reply.send({ fileName: data.filename, rows: await parseFindingDocx(await data.toBuffer()) });
    } catch (error) {
      if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, 'FINDING_DOCX_UNSUPPORTED', 'Không thể bóc tách DOCX', error.message);
      throw error;
    }
  });

  app.post('/api/v1/imports/findings/document-preview', async (req, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, ['ADMIN', 'INTERNAL_OFFICER', 'SUPERVISOR']);
    const data = await req.file();
    if (!data) throw new HttpProblem(422, 'FINDING_DOCUMENT_REQUIRED', 'Thiếu tệp tiểu biên bản', 'Hãy chọn tệp DOCX hoặc PDF có dữ liệu sai sót.');
    const fileName = data.filename.toLowerCase();
    if (!fileName.endsWith('.docx') && !fileName.endsWith('.pdf')) {
      throw new HttpProblem(422, 'FINDING_DOCUMENT_INVALID', 'Sai định dạng', 'Chỉ hỗ trợ tệp .docx hoặc .pdf ở nguồn này.');
    }
    try {
      const buffer = await data.toBuffer();
      const rows = fileName.endsWith('.docx') ? await parseFindingDocx(buffer) : await parseFindingPdf(buffer);
      return reply.send({ fileName: data.filename, rows });
    } catch (error) {
      if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, 'FINDING_DOCUMENT_UNSUPPORTED', 'Không thể bóc tách tiểu biên bản', error.message);
      throw error;
    }
  });
}
