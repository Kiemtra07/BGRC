import { appState } from '../runtime/state';
import { canAccessCampaign } from '../modules/campaigns/campaign-service';
import { FastifyInstance } from 'fastify';
import { getCurrentUser } from '../runtime/access';
import { getScopedBranchesForUser } from '../runtime/projections';

export function registerDirectoryRoutes(app: FastifyInstance): void {
  app.get('/api/v1/campaigns', async (req) => {
    const user = getCurrentUser(req);
    return appState.auditCampaigns.filter(campaign => canAccessCampaign(user, campaign));
  });

  app.get('/api/v1/org-units/branches', async (req) => getScopedBranchesForUser(getCurrentUser(req)));

  app.get('/api/v1/channels/active', async () => appState.reportChannels.filter(c => c.isActive));
}
