import { FastifyRequest, FastifyInstance } from 'fastify';
import { DraftScopeSchema, DraftChangesBodySchema, type DraftChange } from '../repositories/user-drafts';
import { getCurrentUser } from '../runtime/access';
import { draftStoreUnavailable, userDraftStore } from '../runtime/repositories';

export function registerMeRoutes(app: FastifyInstance): void {
  app.get('/api/v1/me', async (req) => {
    const user = getCurrentUser(req);
    return { user };
  });

  app.get('/api/v1/me/drafts/:scope', async (req: FastifyRequest<{ Params: { scope: string } }>) => {
    const user = getCurrentUser(req);
    const scope = DraftScopeSchema.parse(req.params.scope);
    return { scope, drafts: await userDraftStore.list(user.id, scope).catch(draftStoreUnavailable) };
  });

  app.put('/api/v1/me/drafts/:scope', async (req: FastifyRequest<{ Params: { scope: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    const scope = DraftScopeSchema.parse(req.params.scope);
    const body = DraftChangesBodySchema.parse(req.body);
    const now = new Date();
    // Giờ máy khách chỉ để phân thắng thua giữa hai máy; không cho đặt giờ ở tương lai để chặn mọi bản sau.
    const latest = new Date(now.getTime() + 5 * 60_000).toISOString();
    const changes: Record<string, DraftChange> = {};
    for (const [key, change] of Object.entries(body.drafts)) {
      changes[key] = change === null ? null : { text: change.text, updatedAt: change.updatedAt > latest ? now.toISOString() : change.updatedAt };
    }
    return { scope, drafts: await userDraftStore.apply(user.id, scope, changes, now).catch(draftStoreUnavailable) };
  });
}
