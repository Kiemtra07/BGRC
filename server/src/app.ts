import './business-timezone';
import { FastifyInstance } from 'fastify';
import { shouldStartEmbeddedSlaRuntime, startDailySlaRuntime } from './worker/sla-scheduler';
import { registerMeRoutes } from './routes/me';
import { registerSystemRoutes } from './routes/system';
import { registerDirectoryRoutes } from './routes/directory';
import { registerAdminCatalogRoutes } from './routes/admin-catalog';
import { registerCustomerRoutes } from './routes/customers';
import { registerAdminCampaignRoutes } from './routes/admin-campaigns';
import { registerAdminChannelRoutes } from './routes/admin-channels';
import { registerAdminAuditRoutes } from './routes/admin-audit';
import { registerInternalRoutes } from './routes/internal';
import { registerWorkspaceRoutes } from './routes/workspace';
import { registerAdminSecurityRoutes } from './routes/admin-security';
import { registerIntegrationRoutes } from './routes/integrations';
import { registerAdminOrgUnitRoutes } from './routes/admin-org-units';
import { registerEvidenceRoutes } from './routes/evidence';
import { registerAdminHandoverRoutes } from './routes/admin-handovers';
import { registerDashboardRoutes } from './routes/dashboards';
import { registerImportRoutes } from './routes/imports';
import { registerReportRoutes } from './routes/reports';
import { registerAdminUserRoutes } from './routes/admin-users';
import { registerFindingRoutes } from './routes/findings';
import { registerAuthRoutes } from './routes/auth';
import { registerSyncRoutes } from './routes/sync';
import { app } from './runtime/app-instance';
import { findingRecords, findingsReadPath } from './runtime/ledgers';
import { internalOutboxPath, internalSlaPath } from './runtime/request-security';
import { evaluateCurrentSlaState } from './runtime/sla';
import { assertSafeRuntimeConfiguration } from './runtime/runtime-checks';
import { registerIdempotencyReleaseHook, registerRequestPipeline, registerRuntimeStateHooks } from './runtime/hooks';
import { registerOfflineActionLog } from './runtime/offline-action-log';
import { hydrateRuntimeState, prepareRuntimeState, runStartupBackfills } from './runtime/bootstrap';

// Tên mà test và nơi khác vẫn nhập từ app.ts: xuất lại từ mô-đun đang giữ chúng.
export { DEMO_SEED_IDS, ensureHeadOfficeOrgUnit } from './runtime/startup-backfill';
export { assertSafeRuntimeConfiguration, buildReadinessPayload } from './runtime/runtime-checks';
export { runStagedImportBackgroundCheckpoint } from './runtime/staged-import-commit';
export { app } from './runtime/app-instance';

// Đường dẫn công khai (không cần phiên). Bộ sinh OpenAPI đọc đúng khai báo này, nên giữ ở tệp này.
const publicPaths = new Set([
  '/api/v1/health',
  '/api/v1/ready',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
  '/api/v1/auth/refresh',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/google',
  '/api/v1/auth/google/callback',
  internalSlaPath,
  internalOutboxPath,
]);

registerRequestPipeline(app, publicPaths);
registerOfflineActionLog(app);

prepareRuntimeState();
if (findingsReadPath === 'sql' && findingRecords) await findingRecords.assertReady();

registerIdempotencyReleaseHook(app);

const { channelSlaBackfilled } = await hydrateRuntimeState();

registerRuntimeStateHooks(app, publicPaths);

await runStartupBackfills(channelSlaBackfilled);

if (shouldStartEmbeddedSlaRuntime()) {
  const stopSlaRuntime = startDailySlaRuntime(async () => { await evaluateCurrentSlaState(); });
  app.addHook('onClose', async () => {
    stopSlaRuntime();
  });
}
registerSystemRoutes(app);

registerIntegrationRoutes(app);
registerAuthRoutes(app);
registerMeRoutes(app);
registerDirectoryRoutes(app);
registerAdminCampaignRoutes(app);
registerAdminOrgUnitRoutes(app);
registerAdminUserRoutes(app);
registerAdminCatalogRoutes(app);
registerAdminHandoverRoutes(app);
registerAdminSecurityRoutes(app);
registerAdminChannelRoutes(app);
registerAdminAuditRoutes(app);
registerWorkspaceRoutes(app);
registerFindingRoutes(app);
registerCustomerRoutes(app);
registerImportRoutes(app);
registerInternalRoutes(app);
registerEvidenceRoutes(app);
registerDashboardRoutes(app);
registerSyncRoutes(app);
registerReportRoutes(app);

// Start listening if run directly
const PORT = Number(process.env.PORT) || 3001;

export async function buildApp(): Promise<FastifyInstance> {
  // Chạy cả trên đường serverless, không chỉ khi listen(): production thật đi qua buildApp() nên
  // trước đây guard cấu hình không bao giờ chạy đúng ở nơi nó cần chạy nhất.
  assertSafeRuntimeConfiguration();
  await app.ready();
  return app;
}

export async function startServer() {
  try {
    assertSafeRuntimeConfiguration();
    const instance = await buildApp();
    await instance.listen({ port: PORT, host: '0.0.0.0' });
    console.log(`🚀 Audit BGS Backend API Server running at http://localhost:${PORT}/api/v1/`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

if (process.argv[1] && process.argv[1].includes('app.ts')) {
  startServer();
}
