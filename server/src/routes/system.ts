import { FastifyRequest, FastifyInstance } from 'fastify';
import { requireAdmin } from '../security/access-control';
import { HttpProblem } from '../http/problem';
import { getCurrentUser } from '../runtime/access';
import { postgresOutbox, stateRepository } from '../runtime/repositories';
import { googleDriveService } from '../adapters/google-drive';
import { buildReadinessPayload, evidenceScannerConfigurationStatus } from '../runtime/runtime-checks';
import { optionalAdminViewer } from '../runtime/request-security';

export function registerSystemRoutes(app: FastifyInstance): void {
  // ----------------------------------------------------
  // REST API ENDPOINTS (/api/v1/)
  // ----------------------------------------------------

  // Healthcheck
  app.get('/api/v1/health', async () => ({ status: 'UP', timestamp: new Date().toISOString() }));

  app.get('/api/v1/ready', async (req) => buildReadinessPayload(
    await stateRepository.getStatus(),
    await googleDriveService.getStorageStatus(),
    {
      includeDiagnostics: Boolean(await optionalAdminViewer(req)),
      authMode: process.env.AUTH_MODE,
      runtimeEnvironment: process.env.NODE_ENV,
      scannerConfigured: evidenceScannerConfigurationStatus(process.env) === 'configured',
    },
  ));

  app.get('/api/v1/admin/outbox', async (req: FastifyRequest<{ Querystring: { limit?: string } }>) => {
    requireAdmin(getCurrentUser(req));
    if (!postgresOutbox) throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Chức năng này yêu cầu kho PostgreSQL bền vững.');
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)) || 50);
    return { items: await postgresOutbox.list(limit) };
  });

  app.post('/api/v1/admin/outbox/:id/retry', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    requireAdmin(getCurrentUser(req));
    if (!postgresOutbox) throw new HttpProblem(503, 'OUTBOX_NOT_DURABLE', 'Outbox chưa sẵn sàng', 'Chức năng này yêu cầu kho PostgreSQL bền vững.');
    if (!await postgresOutbox.retryDeadLetter(req.params.id)) {
      throw new HttpProblem(404, 'OUTBOX_DEAD_LETTER_NOT_FOUND', 'Không tìm thấy delivery cần gửi lại', 'Chỉ có thể gửi lại delivery đang ở dead-letter.');
    }
    return { id: req.params.id, status: 'PENDING' };
  });
}
