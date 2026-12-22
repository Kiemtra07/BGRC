import { appState } from '../runtime/state';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { CreateReportSpreadsheetSchema } from '../../../shared/contracts';
import { googleDriveService } from '../adapters/google-drive';
import { getCurrentUser, requireCatalogManager } from '../runtime/access';
import { adminUsersResponse, buildOrgUnitLookup, projectOrgUnit } from '../runtime/projections';

export function registerAdminCatalogRoutes(app: FastifyInstance): void {
  /** One request for the configuration shell; each separate admin GET hydrates the same state again. */
  app.get('/api/v1/admin/bootstrap', async (req) => {
    requireCatalogManager(getCurrentUser(req));
    const lookup = buildOrgUnitLookup();
    return {
      users: adminUsersResponse(),
      orgUnits: appState.orgUnits.map(unit => projectOrgUnit(unit, lookup)),
      channels: appState.reportChannels,
    };
  });

  app.post('/api/v1/admin/report-spreadsheets', async (req: FastifyRequest<{ Body: unknown }>) => {
    requireCatalogManager(getCurrentUser(req));
    const body = CreateReportSpreadsheetSchema.parse(req.body);
    return googleDriveService.createReportSpreadsheet(body);
  });
}
