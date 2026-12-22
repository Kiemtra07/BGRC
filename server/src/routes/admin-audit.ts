import { FastifyRequest, FastifyInstance } from 'fastify';
import { requireAdmin } from '../security/access-control';
import { getCurrentUser } from '../runtime/access';
import { PaginationQuerySchema } from '../../../shared/contracts';
import { formatDateTime, fileNameDate } from '../../../shared/date-format';
import { HttpProblem } from '../http/problem';
import { appState } from '../runtime/state';
import { stateRepository, postgresOutbox } from '../runtime/repositories';
import { auditCsvCell, canClearTestAuditEvents, filterAuditLogEntries, getAuditLogEntries, paginateAuditLogEntries } from '../runtime/audit-log';
import { percentile, requestMeasurements } from '../runtime/metrics';
import { persistLocalState } from '../runtime/persistence';

export function registerAdminAuditRoutes(app: FastifyInstance): void {

  app.get('/api/v1/admin/audit-events', async (req: FastifyRequest<{ Querystring: { page?: string; limit?: string; query?: string } }>) => {
    requireAdmin(getCurrentUser(req));
    const { page, limit } = PaginationQuerySchema.parse(req.query);
    return paginateAuditLogEntries(page, limit, req.query.query);
  });

  app.get('/api/v1/admin/audit-events/export', async (
    req: FastifyRequest<{ Querystring: { query?: string } }>,
    reply,
  ) => {
    requireAdmin(getCurrentUser(req));
    const rows = filterAuditLogEntries(getAuditLogEntries(), req.query.query).map(entry => [
      formatDateTime(entry.timestamp, { seconds: true }),
      entry.eventType,
      entry.actorName,
      entry.actorRole,
      entry.targetEntity,
      entry.details,
      entry.cif,
      entry.errorCode,
      entry.branchCode,
    ].map(auditCsvCell).join(','));
    const csv = [
      'Thời gian,Sự kiện,Người thao tác,Vai trò,Đối tượng,Chi tiết,CIF,Mã lỗi,Mã chi nhánh',
      ...rows,
    ].join('\n');
    const date = fileNameDate();
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="nhat-ky-xu-ly-${date}.csv"`)
      .send(`\uFEFF${csv}`);
  });

  app.delete('/api/v1/admin/audit-events', async (req) => {
    requireAdmin(getCurrentUser(req));
    if (!canClearTestAuditEvents()) {
      throw new HttpProblem(
        409,
        'AUDIT_LOG_CLEAR_FORBIDDEN',
        'Không thể xóa nhật ký vận hành',
        'Chỉ môi trường local/test có dữ liệu thử nghiệm mới cho phép xóa nhật ký.',
      );
    }
    const cleared = appState.workflowEvents.length + appState.securityEvents.length;
    appState.workflowEvents = [];
    appState.securityEvents = [];
    await persistLocalState();
    return { cleared };
  });

  app.get('/api/v1/admin/operational-metrics', async req => {
    requireAdmin(getCurrentUser(req));
    const durations = requestMeasurements.map(item => item.durationMs);
    const statusCount = (predicate: (statusCode: number) => boolean) => requestMeasurements.filter(item => predicate(item.statusCode)).length;
    let outbox: { durable: boolean; pendingCount?: number; processingCount?: number; deadLetterCount?: number; oldestPendingAgeMs?: number | null } = { durable: false };
    try {
      const dataStoreStatus = await stateRepository.getStatus();
      // Bản sao cục bộ: biến import không được TypeScript thu hẹp kiểu qua điều kiện trung gian.
      const outboxStore = postgresOutbox;
      const durablePostgresOutbox = outboxStore
        && dataStoreStatus.mode === 'postgres'
        && dataStoreStatus.durable
        && dataStoreStatus.ready;
      if (durablePostgresOutbox) outbox = { durable: true, ...(await outboxStore.metrics()) };
    } catch (error) {
      app.log.warn({ err: error }, 'Không lấy được chỉ số outbox; trả về metrics lõi.');
    }
    return {
      windowSize: requestMeasurements.length,
      latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
      statusCounts: {
        conflict409: statusCount(statusCode => statusCode === 409),
        throttled429: statusCount(statusCode => statusCode === 429),
        serverError5xx: statusCount(statusCode => statusCode >= 500),
      },
      outbox,
      sla: { lastSuccessfulRunAt: appState.lastSuccessfulSlaRunAt },
    };
  });
}
