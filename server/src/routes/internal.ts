import { FastifyRequest, FastifyInstance } from 'fastify';
import { CompleteEvidenceScanSchema } from '../../../shared/contracts';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { availableEvidencesForFinding } from '../runtime/finding-views';
import { requireEvidenceScannerCallback } from '../runtime/scanner-callback';
import { persistLocalState } from '../runtime/persistence';
import { internalOutboxPath, internalSlaPath, requireCronAuthorization } from '../runtime/request-security';
import { postgresOutbox, stateRepository } from '../runtime/repositories';
import { cleanupExpiredEvidenceUploads, sweepRevokedEvidenceQuarantine } from '../runtime/evidence-cleanup';
import { evaluateCurrentSlaState } from '../runtime/sla';
import { findingStore } from '../runtime/finding-store';

export function registerInternalRoutes(app: FastifyInstance): void {
  app.route({
    method: ['GET', 'POST'],
    url: internalSlaPath,
    handler: async (request) => {
      requireCronAuthorization(request);
      // The one daily Vercel Cron has two production duties: recompute SLA and perform a real
      // PostgreSQL probe plus snapshot transaction. This creates useful database activity without
      // manufacturing rows merely to keep a free Supabase project warm.
      const dataStore = await stateRepository.getStatus();
      if ('ready' in dataStore && !dataStore.ready) {
        throw new HttpProblem(503, 'CRON_DATABASE_UNAVAILABLE', 'Database chưa sẵn sàng', dataStore.warning ?? 'Cron không thể kết nối PostgreSQL.');
      }
      const orphanEvidenceUploads = await cleanupExpiredEvidenceUploads();
      const revokedEvidenceQuarantine = await sweepRevokedEvidenceQuarantine();
      return {
        success: true,
        maintenance: {
          databaseActivity: true,
          dataStore: { mode: dataStore.mode, durable: dataStore.durable },
          orphanEvidenceUploads,
          revokedEvidenceQuarantine,
        },
        ...(await evaluateCurrentSlaState()),
      };
    },
  });

  app.route({
    method: ['GET', 'POST'],
    url: internalOutboxPath,
    handler: async (request) => {
      requireCronAuthorization(request);
      if (!postgresOutbox) {
        throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Worker chỉ được chạy trên PostgreSQL outbox bền vững.');
      }
      const { runOutboxOnce } = await import('../worker/outbox-runner');
      return { success: true, outbox: await runOutboxOnce() };
    },
  });

  app.post('/api/v1/internal/evidence-scans/:id/complete', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    requireEvidenceScannerCallback(req);
    const dto = CompleteEvidenceScanSchema.parse(req.body);
    const evidence = appState.evidences.find(item => item.id === req.params.id);
    if (!evidence) throw new HttpProblem(404, 'EVIDENCE_NOT_FOUND', 'Không tìm thấy minh chứng', 'Scanner gửi kết quả cho minh chứng không tồn tại.');
    if (evidence.sha256Checksum !== dto.sha256Checksum) {
      throw new HttpProblem(409, 'EVIDENCE_SCAN_CHECKSUM_MISMATCH', 'Kết quả quét không khớp', 'Checksum scanner trả về không khớp phiên bản minh chứng đang chờ.');
    }
    const targetStatus = dto.verdict === 'CLEAN' ? 'AVAILABLE' : 'REJECTED';
    if (evidence.status !== 'QUARANTINED' && evidence.status !== 'SCANNING') {
      if (evidence.status === targetStatus) return { id: evidence.id, status: evidence.status };
      throw new HttpProblem(409, 'EVIDENCE_SCAN_STATE_CONFLICT', 'Minh chứng không còn chờ quét', 'Kết quả scanner trễ không được phép ghi đè trạng thái hiện tại.');
    }
    const completedAt = new Date().toISOString();
    evidence.status = targetStatus;
    evidence.notes = dto.detail ?? (targetStatus === 'AVAILABLE' ? 'Scanner đã xác nhận tệp an toàn.' : 'Scanner từ chối tệp minh chứng.');
    evidence.scanResult = {
      verdict: dto.verdict,
      scannedAt: completedAt,
      ...(dto.provider ? { provider: dto.provider } : {}),
      ...(dto.scanReference ? { scanReference: dto.scanReference } : {}),
      ...(dto.detail ? { detail: dto.detail } : {}),
    };
    evidence.updatedAt = completedAt;
    const finding = findingStore.get(evidence.findingId);
    if (finding) {
      finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
      finding.updatedAt = completedAt;
    }
    await persistLocalState();
    return { id: evidence.id, status: evidence.status };
  });
}
