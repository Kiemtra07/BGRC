import { FastifyRequest, FastifyInstance } from 'fastify';
import { getCurrentUser, requireCatalogManager } from '../runtime/access';
import {
  CreateAuditCampaignSchema,
  AuditCampaign,
  UpdateAuditCampaignSchema,
  UserProfile,
} from '../../../shared/contracts';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import crypto from 'node:crypto';
import { validateCampaignTransition } from '../modules/campaigns/campaign-service';
import { extractCampaignImportDraft, CampaignDocumentImportError } from '../modules/campaigns/campaign-document-import';
import { requireAdmin } from '../security/access-control';
import { appsScriptDriveGateway } from '../adapters/apps-script-drive';
import { persistLocalState } from '../runtime/persistence';
import { idempotencyContext } from '../runtime/idempotency';
import { findingStore } from '../runtime/finding-store';

export function registerAdminCampaignRoutes(app: FastifyInstance): void {

  app.post('/api/v1/admin/campaigns', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const body = CreateAuditCampaignSchema.parse(req.body);
    // Gửi lại sau khi mất câu trả lời thì trả chuyên đề đã tạo, không báo trùng mã.
    const made = body.id ? appState.auditCampaigns.find(item => item.id === body.id) : undefined;
    if (made) {
      if (made.createdByUserId !== user.id) throw new HttpProblem(409, 'CAMPAIGN_ID_EXISTS', 'Chuyên đề này đã có', 'Tạo lại chuyên đề để lấy mã mới.');
      return reply.code(200).send(made);
    }
    if (appState.auditCampaigns.some(item => item.code.toLocaleLowerCase('vi-VN') === body.code.toLocaleLowerCase('vi-VN'))) {
      throw new HttpProblem(409, 'CAMPAIGN_CODE_EXISTS', 'Mã chuyên đề đã tồn tại', 'Hãy sử dụng mã chuyên đề khác.');
    }
    if (!appState.appUsers.some(item => item.id === body.leadUserId && item.isActive)) throw new HttpProblem(422, 'CAMPAIGN_LEAD_INVALID', 'Trưởng đoàn không hợp lệ', 'Tài khoản trưởng đoàn không tồn tại hoặc đã bị khóa.');
    if (body.members.some(member => !appState.appUsers.some(item => item.id === member.userId && item.isActive))) throw new HttpProblem(422, 'CAMPAIGN_MEMBER_INVALID', 'Thành viên không hợp lệ', 'Danh sách có tài khoản không tồn tại hoặc đã bị khóa.');
    if (body.reportChannelIds.some(id => !appState.reportChannels.some(channel => channel.id === id && channel.isActive))) throw new HttpProblem(422, 'CAMPAIGN_CHANNEL_INVALID', 'Loại báo cáo không hợp lệ', 'Danh sách có loại báo cáo không hoạt động.');
    const now = new Date().toISOString();
    const campaign: AuditCampaign = {
      ...body, id: body.id ?? `campaign-${crypto.randomUUID()}`, status: 'DRAFT', driveProvisionStatus: 'NOT_CONFIGURED',
      version: 1, createdByUserId: user.id, createdAt: now, updatedAt: now,
    };
    appState.auditCampaigns.push(campaign);
    await persistLocalState();
    return reply.code(201).send(campaign);
  });

  app.patch('/api/v1/admin/campaigns/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const body = UpdateAuditCampaignSchema.parse(req.body);
    const idempotency = req.headers['idempotency-key'] ? await idempotencyContext<AuditCampaign>(req, user, body) : undefined;
    if (idempotency?.replay) return idempotency.replay;
    const index = appState.auditCampaigns.findIndex(item => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
    const current = appState.auditCampaigns[index];
    if (current.version !== body.expectedVersion) throw new HttpProblem(409, 'CAMPAIGN_VERSION_CONFLICT', 'Chuyên đề đã thay đổi', 'Hãy tải lại dữ liệu trước khi lưu.');
    if (body.status) {
      try { validateCampaignTransition(current.status, body.status); }
      catch { throw new HttpProblem(409, 'CAMPAIGN_TRANSITION_INVALID', 'Không thể đổi trạng thái', 'Chuyên đề phải đóng trước khi lưu trữ.'); }
    }
    const { expectedVersion: _expectedVersion, ...changes } = body;
    const next: AuditCampaign = { ...current, ...changes, version: current.version + 1, updatedAt: new Date().toISOString() };
    appState.auditCampaigns[index] = next;
    await persistLocalState(idempotency ? { completeIdempotency: { context: idempotency, response: next } } : {});
    return next;
  });

  app.delete('/api/v1/admin/campaigns/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const index = appState.auditCampaigns.findIndex(item => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
    const campaign = appState.auditCampaigns[index];
    if (campaign.status !== 'DRAFT') {
      throw new HttpProblem(409, 'CAMPAIGN_DELETE_REQUIRES_DRAFT', 'Chưa thể xóa chuyên đề', 'Chỉ có thể xóa chuyên đề ở trạng thái nháp. Hãy đóng và lưu trữ chuyên đề đã vận hành.');
    }
    if (findingStore.anyForCampaign(campaign.id)) {
      throw new HttpProblem(409, 'CAMPAIGN_HAS_FINDINGS', 'Chưa thể xóa chuyên đề', 'Chuyên đề đã có hồ sơ liên quan nên không được xóa để bảo toàn lịch sử.');
    }
    appState.auditCampaigns.splice(index, 1);
    await persistLocalState();
    return reply.code(204).send();
  });

  app.post('/api/v1/admin/campaigns/import-draft', async (req, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const data = await req.file();
    if (!data) throw new HttpProblem(422, 'CAMPAIGN_IMPORT_FILE_REQUIRED', 'Thiếu tệp chuyên đề', 'Hãy tải lên một tệp DOCX, PDF hoặc Excel.');
    const buffer = await data.toBuffer();
    try {
      return reply.send(await extractCampaignImportDraft(data.filename, buffer));
    } catch (error) {
      if (error instanceof CampaignDocumentImportError) {
        throw new HttpProblem(422, 'CAMPAIGN_IMPORT_UNREADABLE', 'Không thể bóc tách tệp chuyên đề', error.message);
      }
      throw error;
    }
  });

  app.post('/api/v1/admin/campaigns/:id/provision-drive', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const index = appState.auditCampaigns.findIndex(item => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'CAMPAIGN_NOT_FOUND', 'Không tìm thấy chuyên đề', 'Chuyên đề không tồn tại.');
    if (!appsScriptDriveGateway.isConfigured()) {
      throw new HttpProblem(503, 'DRIVE_NOT_CONFIGURED', 'Google Drive chưa được cấu hình', 'Quản trị viên cần khai báo URL Apps Script và khóa bí mật trước khi tạo kho dữ liệu.');
    }

    const campaign = appState.auditCampaigns[index];
    const aclByEmail = new Map<string, 'READER' | 'WRITER'>();
    const grant = (candidate: UserProfile, access: 'READER' | 'WRITER') => {
      const email = (candidate.googleWorkspaceEmail ?? candidate.email).trim().toLowerCase();
      if (!email) return;
      const current = aclByEmail.get(email);
      if (current !== 'WRITER') aclByEmail.set(email, access);
    };
    for (const member of campaign.members) {
      const candidate = appState.appUsers.find(item => item.id === member.userId && item.isActive);
      if (candidate) grant(candidate, 'WRITER');
    }
    for (const candidate of appState.appUsers.filter(item => item.isActive && item.branchCode && campaign.branchCodes.includes(item.branchCode))) {
      grant(candidate, candidate.roles.includes('BRANCH_INPUT') ? 'WRITER' : 'READER');
    }
    for (const candidate of appState.appUsers.filter(item => item.isActive && item.roles.includes('ADMIN'))) grant(candidate, 'WRITER');

    appState.auditCampaigns[index] = {
      ...campaign,
      driveProvisionStatus: 'PROVISIONING',
      driveLastError: undefined,
      version: campaign.version + 1,
      updatedAt: new Date().toISOString(),
    };
    await persistLocalState();

    try {
      const provisioned = await appsScriptDriveGateway.execute<{ folderId: string; folderUrl: string }>('PROVISION_CAMPAIGN', {
        campaignId: campaign.id,
        campaignCode: campaign.code,
        campaignName: campaign.name,
        decisionNo: campaign.decisionNo,
      });
      if (!provisioned.data.folderId || !provisioned.data.folderUrl) {
        throw new HttpProblem(502, 'DRIVE_FOLDER_RESPONSE_INVALID', 'Không thể tạo kho Google Drive', 'Apps Script không trả về ID thư mục chuyên đề.');
      }
      await appsScriptDriveGateway.execute('SYNC_CAMPAIGN_ACL', {
        campaignId: campaign.id,
        campaignFolderId: provisioned.data.folderId,
        members: [...aclByEmail.entries()].map(([email, access]) => ({ email, access })),
      });
      appState.auditCampaigns[index] = {
        ...appState.auditCampaigns[index],
        driveRootFolderId: provisioned.data.folderId,
        driveRootUrl: provisioned.data.folderUrl,
        driveProvisionStatus: 'READY',
        driveLastError: undefined,
        version: appState.auditCampaigns[index].version + 1,
        updatedAt: new Date().toISOString(),
      };
      await persistLocalState();
      return appState.auditCampaigns[index];
    } catch (error) {
      appState.auditCampaigns[index] = {
        ...appState.auditCampaigns[index],
        driveProvisionStatus: 'FAILED',
        driveLastError: error instanceof Error ? error.message : 'Không thể tạo kho dữ liệu.',
        version: appState.auditCampaigns[index].version + 1,
        updatedAt: new Date().toISOString(),
      };
      await persistLocalState();
      throw error;
    }
  });
}
