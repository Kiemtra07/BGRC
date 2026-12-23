import { FastifyRequest, FastifyInstance } from 'fastify';
import { getCurrentUser } from '../runtime/access';
import { appState } from '../runtime/state';
import { canAccessCampaign } from '../modules/campaigns/campaign-service';
import { getScopedBranchesForUser } from '../runtime/projections';
import { getMyWorkForUser } from '../runtime/workspace';
import { getDashboardSummaryForUser } from '../runtime/dashboard-summary';
import type { UserProfile } from '../../../shared/contracts';

/** Dữ liệu khởi động của giao diện, dùng chung với bản chụp đồng bộ. */
export async function bootstrapFor(user: UserProfile) {
  return {
    channels: appState.reportChannels.filter(channel => channel.isActive),
    campaigns: appState.auditCampaigns.filter(campaign => canAccessCampaign(user, campaign)),
    branches: getScopedBranchesForUser(user),
    summary: await getDashboardSummaryForUser(user),
    work: getMyWorkForUser(user),
  };
}

export function registerDashboardRoutes(app: FastifyInstance): void {

  app.get('/api/v1/dashboards/summary', async (req: FastifyRequest<{ Querystring: any }>) => {
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    return getDashboardSummaryForUser(getCurrentUser(req), query);
  });

  /**
   * Initial workspace data is intentionally returned in one authenticated response. The client used
   * to make five parallel calls here; on serverless each one could independently pay the runtime
   * state hydration and cold-start cost even though all five values are needed for the same shell.
   */
  app.get('/api/v1/bootstrap', async (req) => bootstrapFor(getCurrentUser(req)));
}
