import { appState } from '../runtime/state';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { CreateReportSpreadsheetSchema } from '../../../shared/contracts';
import { googleDriveService } from '../adapters/google-drive';
import { getCurrentUser, requireCatalogManager } from '../runtime/access';
import { adminUsersResponse, buildOrgUnitLookup, projectOrgUnit } from '../runtime/projections';

/** Người dùng, đơn vị và loại báo cáo mà trang cấu hình cần; bản chụp cho máy cũng gửi phần này. */
export function adminCatalog() {
  const lookup = buildOrgUnitLookup();
  return {
    users: adminUsersResponse(),
    orgUnits: appState.orgUnits.map(unit => projectOrgUnit(unit, lookup)),
    channels: appState.reportChannels,
  };
}

export function registerAdminCatalogRoutes(app: FastifyInstance): void {
  /** One request for the configuration shell; each separate admin GET hydrates the same state again. */
  app.get('/api/v1/admin/bootstrap', async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return adminCatalog();
  });

  app.post('/api/v1/admin/report-spreadsheets', async (req: FastifyRequest<{ Body: unknown }>) => {
    requireCatalogManager(getCurrentUser(req));
    const body = CreateReportSpreadsheetSchema.parse(req.body);
    return googleDriveService.createReportSpreadsheet(body);
  });
}
