import { getCurrentUser } from '../runtime/access';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { requireRoles } from '../security/access-control';
import { WorkspaceTargetCommandSchema, SetWorkspacePrioritySchema } from '../../../shared/contracts';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { getMyWorkForUser, projectWorkspaceTarget } from '../runtime/workspace';
import { persistLocalState } from '../runtime/persistence';
import { addWorkspaceTarget } from '../runtime/workspace-targets';

export function registerWorkspaceRoutes(app: FastifyInstance): void {

  app.get('/api/v1/workspace/my-work', async (req) => getMyWorkForUser(getCurrentUser(req)));

  app.put('/api/v1/workspace/accepted', async (req: FastifyRequest<{ Body: unknown }>) => {
    const user = getCurrentUser(req);
    requireRoles(user, ['INTERNAL_OFFICER', 'SUPERVISOR', 'INTERNAL_APPROVER', 'BRANCH_INPUT', 'BRANCH_CONTROLLER']);
    const dto = WorkspaceTargetCommandSchema.parse(req.body);
    return addWorkspaceTarget(appState.workspaceAccepted, dto, user);
  });

  app.delete('/api/v1/workspace/accepted/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const user = getCurrentUser(req);
    const exists = appState.workspaceAccepted.some(target => target.id === req.params.id && target.userId === user.id);
    if (!exists) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy công việc', 'Công việc không tồn tại hoặc không thuộc người dùng hiện tại.');
    appState.workspaceAccepted = appState.workspaceAccepted.filter(target => target.id !== req.params.id || target.userId !== user.id);
    await persistLocalState();
    return reply.code(204).send();
  });

  app.put('/api/v1/workspace/watch-targets', async (req: FastifyRequest<{ Body: unknown }>) => {
    const user = getCurrentUser(req);
    requireRoles(user, ['INTERNAL_OFFICER', 'SUPERVISOR', 'INTERNAL_APPROVER', 'BRANCH_INPUT', 'BRANCH_CONTROLLER']);
    const dto = WorkspaceTargetCommandSchema.parse(req.body);
    return addWorkspaceTarget(appState.workspaceWatchTargets, dto, user);
  });

  app.patch('/api/v1/workspace/watch-targets/:id/priority', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    const body = SetWorkspacePrioritySchema.parse(req.body);
    const target = appState.workspaceWatchTargets.find(item => item.id === req.params.id && item.userId === user.id);
    if (!target) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy theo dõi', 'Mục theo dõi không tồn tại hoặc không thuộc người dùng hiện tại.');
    target.isPriority = body.isPriority;
    target.prioritizedAt = body.isPriority ? new Date().toISOString() : undefined;
    await persistLocalState();
    return projectWorkspaceTarget(target, user)!;
  });

  app.delete('/api/v1/workspace/watch-targets/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const user = getCurrentUser(req);
    const exists = appState.workspaceWatchTargets.some(target => target.id === req.params.id && target.userId === user.id);
    if (!exists) throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy theo dõi', 'Mục theo dõi không tồn tại hoặc không thuộc người dùng hiện tại.');
    appState.workspaceWatchTargets = appState.workspaceWatchTargets.filter(target => target.id !== req.params.id || target.userId !== user.id);
    await persistLocalState();
    return reply.code(204).send();
  });
}
