import { requireCatalogManager, getCurrentUser } from '../runtime/access';
import { buildOrgUnitLookup, projectOrgUnit } from '../runtime/projections';
import { appState } from '../runtime/state';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { requireAdmin } from '../security/access-control';
import {
  CreateOrgUnitSchema,
  OrgUnit,
  BulkOrgUnitImportSchema,
  BulkOrgUnitImportResult,
  UpdateOrgUnitSchema,
} from '../../../shared/contracts';
import { HttpProblem, normalizeProblem } from '../http/problem';
import crypto from 'node:crypto';
import { cascadeOrgUnitChange } from '../modules/org-unit-cascade';
import { persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';
import { findingStore } from '../runtime/finding-store';
import { commitFindings } from '../runtime/finding-commit';

function assertOrgUnitParent(type: OrgUnit['type'], parentId: string | undefined, ownId?: string): void {
  const expectedParentType = {
    INTERNAL_TEAM: 'HEAD_OFFICE',
    CLUSTER: 'HEAD_OFFICE',
    BRANCH: 'CLUSTER',
    DEPARTMENT: 'BRANCH',
  } as const;
  if (type === 'HEAD_OFFICE') {
    if (parentId) throw new HttpProblem(422, 'ORG_PARENT_INVALID', 'Đơn vị cha không hợp lệ', 'Hội sở không được trực thuộc đơn vị khác.');
    return;
  }
  const parent = appState.orgUnits.find(unit => unit.id === parentId);
  const requiredType = expectedParentType[type];
  if (!parent || parent.id === ownId || parent.type !== requiredType) {
    throw new HttpProblem(422, 'ORG_PARENT_INVALID', 'Đơn vị cha không hợp lệ', `${type} phải trực thuộc ${requiredType}.`);
  }
}

function assertOrgUnitLeader(leaderUserId: string | undefined): void {
  if (leaderUserId && !appState.appUsers.some(user => user.id === leaderUserId && user.isActive)) {
    throw new HttpProblem(422, 'ORG_LEADER_INVALID', 'Người phụ trách không hợp lệ', 'Người phụ trách phải là tài khoản đang hoạt động.');
  }
}

function dependentOrgUnitReferences(unit: OrgUnit): string[] {
  const references: string[] = [];
  if (appState.orgUnits.some(candidate => candidate.parentId === unit.id)) references.push('đơn vị con');
  if (appState.appUsers.some(user => user.orgUnitId === unit.id || user.internalTeamId === unit.id || user.branchCode === unit.code)) references.push('người dùng đang phân công');
  if (findingStore.anyForBranch(unit.code)) references.push('hồ sơ lịch sử');
  if (appState.auditCampaigns.some(campaign => campaign.branchCodes.includes(unit.code))) references.push('chuyên đề đang tham chiếu');
  return references;
}

export function registerAdminOrgUnitRoutes(app: FastifyInstance): void {

  // Admin: Org Units
  app.get('/api/v1/admin/org-units', async (req) => {
    requireCatalogManager(getCurrentUser(req));
    // Chiếu cả cây một lượt thì dựng chỉ mục trước; để `projectOrgUnit` tự tra sẽ thành hai vòng lồng
    // nhau trên toàn bộ đơn vị và toàn bộ tài khoản.
    const index = buildOrgUnitLookup();
    return appState.orgUnits.map(unit => projectOrgUnit(unit, index));
  });

  app.post('/api/v1/admin/org-units', async (req: FastifyRequest<{ Body: any }>) => {
    requireAdmin(getCurrentUser(req));
    const body = CreateOrgUnitSchema.parse(req.body);
    if (appState.orgUnits.some(unit => unit.code.toLowerCase() === body.code.toLowerCase())) {
      throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng một mã đơn vị khác.');
    }
    assertOrgUnitParent(body.type, body.parentId);
    assertOrgUnitLeader(body.leaderUserId);
    const newUnit: OrgUnit = {
      id: `org-${crypto.randomUUID()}`,
      code: body.code,
      name: body.name,
      type: body.type,
      parentId: body.parentId,
      leaderUserId: body.leaderUserId,
      isActive: body.isActive,
      metadata: body.metadata,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    appState.orgUnits.push(newUnit);
    await persistLocalState();
    return projectOrgUnit(newUnit);
  });

  app.post('/api/v1/admin/org-units/imports/commit', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    const body = BulkOrgUnitImportSchema.parse(req.body);
    const batchId = `org-import-${crypto.randomUUID()}`;
    const result: BulkOrgUnitImportResult = { batchId, created: [], failed: [] };
    for (const row of body.rows) {
      try {
        const parentRef = row.unit.parentId;
        const parent = parentRef
          ? appState.orgUnits.find(unit => unit.id === parentRef || unit.code.toLocaleLowerCase('vi-VN') === parentRef.toLocaleLowerCase('vi-VN') || unit.name.toLocaleLowerCase('vi-VN') === parentRef.toLocaleLowerCase('vi-VN'))
          : undefined;
        const payload = { ...row.unit, parentId: parent?.id };
        const created = CreateOrgUnitSchema.parse(payload);
        const duplicate = appState.orgUnits.some(unit => unit.code.toLocaleLowerCase('vi-VN') === created.code.toLocaleLowerCase('vi-VN'));
        if (duplicate) throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng mã đơn vị khác.');
        if (created.type !== 'HEAD_OFFICE' && !parent) throw new HttpProblem(422, 'ORG_UNIT_PARENT_INVALID', 'Đơn vị cha không hợp lệ', 'Hãy dùng mã hoặc tên đơn vị cha đã có trong hệ thống hoặc ở dòng trước.');
        assertOrgUnitParent(created.type, created.parentId, undefined);
        const now = new Date().toISOString();
        const unit: OrgUnit = { id: `org-${crypto.randomUUID()}`, ...created, createdAt: now, updatedAt: now };
        appState.orgUnits.push(unit);
        result.created.push({ rowNumber: row.rowNumber, unit: projectOrgUnit(unit) });
      } catch (error) {
        const problem = normalizeProblem(error);
        if (problem.status >= 500) throw error;
        result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
      }
    }
    recordUserSecurityEvent(req, actor, { type: 'ADMIN_ORG_IMPORT_COMMITTED', outcome: 'SUCCESS', subject: batchId, detail: `Nhập đơn vị theo lô: tạo ${result.created.length}, lỗi ${result.failed.length}.` });
    await persistLocalState();
    return reply.code(201).send(result);
  });

  app.patch('/api/v1/admin/org-units/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    requireAdmin(getCurrentUser(req));
    const body = UpdateOrgUnitSchema.parse(req.body);
    const index = appState.orgUnits.findIndex(unit => unit.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'ORG_UNIT_NOT_FOUND', 'Không tìm thấy đơn vị', 'Đơn vị không tồn tại.');
    const current = appState.orgUnits[index];
    if (current.updatedAt !== body.expectedUpdatedAt) {
      throw new HttpProblem(409, 'ORG_UNIT_VERSION_CONFLICT', 'Đơn vị đã thay đổi', 'Hãy tải lại dữ liệu mới nhất trước khi lưu.');
    }
    const requestedCode = body.code;
    if (requestedCode !== undefined && appState.orgUnits.some(unit => unit.id !== current.id && unit.code.toLocaleLowerCase('vi-VN') === requestedCode.toLocaleLowerCase('vi-VN'))) {
      throw new HttpProblem(409, 'ORG_UNIT_CODE_EXISTS', 'Mã đơn vị đã tồn tại', 'Vui lòng sử dụng một mã đơn vị khác.');
    }
    const nextParentId = body.parentId === null ? undefined : body.parentId ?? current.parentId;
    assertOrgUnitParent(current.type, nextParentId, current.id);
    const nextLeaderUserId = body.leaderUserId === null ? undefined : body.leaderUserId ?? current.leaderUserId;
    assertOrgUnitLeader(nextLeaderUserId);
    if (body.isActive === false) {
      const references = dependentOrgUnitReferences(current);
      if (references.length) throw new HttpProblem(409, 'ORG_UNIT_HAS_DEPENDENCIES', 'Chưa thể ngừng hoạt động đơn vị', `Hãy xử lý ${references.join(', ')} trước khi ngừng hoạt động đơn vị.`);
    }
    const { expectedUpdatedAt: _expectedUpdatedAt, ...changes } = body;
    const updatedUnit: OrgUnit = {
      ...current,
      ...changes,
      parentId: nextParentId,
      leaderUserId: nextLeaderUserId,
      metadata: body.metadata === null ? undefined : body.metadata ?? current.metadata,
      updatedAt: new Date().toISOString(),
    };
    cascadeOrgUnitChange(current, updatedUnit, {
      orgUnits: appState.orgUnits,
      users: appState.appUsers,
      findings: findingStore.scanAll(),
      campaigns: appState.auditCampaigns,
      acceptedTargets: appState.workspaceAccepted,
      watchTargets: appState.workspaceWatchTargets,
      now: updatedUnit.updatedAt,
    });
    appState.orgUnits[index] = updatedUnit;
    await commitFindings();
    return projectOrgUnit(appState.orgUnits[index]);
  });

  app.delete('/api/v1/admin/org-units/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    requireAdmin(getCurrentUser(req));
    const index = appState.orgUnits.findIndex(unit => unit.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'ORG_UNIT_NOT_FOUND', 'Không tìm thấy đơn vị', 'Đơn vị không tồn tại.');
    const current = appState.orgUnits[index];
    if (current.type === 'HEAD_OFFICE') {
      throw new HttpProblem(409, 'ORG_UNIT_ROOT_PROTECTED', 'Không thể xóa Hội sở', 'Hội sở là đơn vị gốc của cơ cấu tổ chức.');
    }
    const references = dependentOrgUnitReferences(current);
    if (references.length) {
      throw new HttpProblem(409, 'ORG_UNIT_HAS_DEPENDENCIES', 'Chưa thể xóa đơn vị', `Hãy xử lý ${references.join(', ')} trước khi xóa đơn vị.`);
    }
    appState.orgUnits.splice(index, 1);
    await persistLocalState();
    return reply.code(204).send();
  });
}
