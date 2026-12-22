import { requireCatalogManager, getCurrentUser } from '../runtime/access';
import { appState, defaultSlaConfig } from '../runtime/state';
import { FastifyRequest, FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import {
  CreateReportChannelSchema,
  ReportChannel,
  UpdateReportChannelSchema,
  UpdateReportCatalogConfigurationSchema,
  REPORT_FIELD_CATALOG,
  REPORT_METRIC_CATALOG,
} from '../../../shared/contracts';
import { HttpProblem } from '../http/problem';
import { googleDriveService } from '../adapters/google-drive';
import { requireAdmin } from '../security/access-control';
import { defaultIntegrationConfig, defaultSchemaConfig, defaultWorkflowConfig, normalizedReportCatalogConfiguration, normalizedReportChannel } from '../runtime/report-channels';
import { persistLocalState } from '../runtime/persistence';
import { findingStore } from '../runtime/finding-store';

export function registerAdminChannelRoutes(app: FastifyInstance): void {

  // Admin: Channels
  app.get('/api/v1/admin/channels', async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return appState.reportChannels;
  });

  app.post('/api/v1/admin/channels', async (req: FastifyRequest<{ Body: any }>) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const id = `chan-${crypto.randomUUID()}`;
    // Untrusted request body: defaults are applied to a plain record, then zod validates the result.
    const payload = (req.body ?? {}) as Record<string, unknown>;
    const body = CreateReportChannelSchema.parse({
      ...payload,
      description: payload.description ?? '',
      category: payload.category ?? 'REGULAR_AUDIT',
      icon: payload.icon ?? 'FileSpreadsheet',
      badgeColor: payload.badgeColor ?? 'teal',
      inputMethods: payload.inputMethods ?? ['EXCEL_IMPORT', 'WEB_FORM'],
      issuingDepartment: payload.issuingDepartment ?? 'Ban Kiểm toán Nội bộ',
      isActive: payload.isActive ?? true,
      schemaConfig: payload.schemaConfig ?? defaultSchemaConfig(typeof payload.code === 'string' ? payload.code : undefined),
      workflowConfig: payload.workflowConfig ?? defaultWorkflowConfig(id),
      slaConfig: payload.slaConfig ?? defaultSlaConfig(),
      integrationConfig: payload.integrationConfig ?? defaultIntegrationConfig(),
    });
    if (appState.reportChannels.some(channel => channel.code.toUpperCase() === body.code.toUpperCase())) {
      throw new HttpProblem(409, 'REPORT_TYPE_CODE_EXISTS', 'Mã loại báo cáo đã tồn tại', 'Hãy chọn mã loại báo cáo khác.');
    }
    const now = new Date().toISOString();
    const currentVersionId = `${id}-v1`;
    const newChan: ReportChannel = {
      ...body,
      id,
      code: body.code.toUpperCase(),
      configVersion: 1,
      currentVersionId,
      workflowConfig: { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: id },
      createdAt: now,
      updatedAt: now,
    };
    appState.reportChannels.push(newChan);
    appState.reportChannelVersions.push({
      id: currentVersionId,
      channelId: id,
      versionNumber: 1,
      snapshot: structuredClone(newChan),
      createdByUserId: user.id,
      createdAt: now,
    });
    await persistLocalState();
    return newChan;
  });

  app.patch('/api/v1/admin/channels/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: any }>) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const index = appState.reportChannels.findIndex(channel => channel.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
    const body = UpdateReportChannelSchema.parse(req.body);
    if (body.code && appState.reportChannels.some(channel => channel.id !== req.params.id && channel.code.toUpperCase() === body.code!.toUpperCase())) {
      throw new HttpProblem(409, 'REPORT_TYPE_CODE_EXISTS', 'Mã loại báo cáo đã tồn tại', 'Hãy chọn mã loại báo cáo khác.');
    }
    const current = appState.reportChannels[index];
    const configVersion = current.configVersion + 1;
    const currentVersionId = `${current.id}-v${configVersion}`;
    const updated = normalizedReportChannel({
      ...current,
      ...body,
      code: (body.code ?? current.code).toUpperCase(),
      configVersion,
      currentVersionId,
      workflowConfig: body.workflowConfig
        ? { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: current.id }
        : { ...current.workflowConfig!, id: `${currentVersionId}-workflow`, channelId: current.id },
      updatedAt: new Date().toISOString(),
    });
    appState.reportChannels[index] = updated;
    appState.reportChannelVersions.push({
      id: currentVersionId,
      channelId: current.id,
      versionNumber: configVersion,
      snapshot: structuredClone(updated),
      createdByUserId: user.id,
      createdAt: updated.updatedAt,
    });
    await persistLocalState();
    return updated;
  });

  app.get('/api/v1/admin/channels/:id/versions', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    requireCatalogManager(getCurrentUser(req));
    if (!appState.reportChannels.some(channel => channel.id === req.params.id)) {
      throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
    }
    return appState.reportChannelVersions
      .filter(version => version.channelId === req.params.id)
      .sort((left, right) => right.versionNumber - left.versionNumber);
  });

  app.get('/api/v1/admin/channels/:id/integration-readiness', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    requireCatalogManager(getCurrentUser(req));
    const channel = appState.reportChannels.find(item => item.id === req.params.id);
    if (!channel) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
    const googleStatus = channel.integrationConfig?.googleSheets.enabled
      ? await googleDriveService.getReportSpreadsheetStatus()
      : { ready: true, message: 'Đang tắt.' };
    const smtpReady = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.EMAIL_FROM);
    return {
      googleSheets: {
        configured: googleStatus.ready,
        message: googleStatus.message,
      },
      email: {
        configured: !channel.integrationConfig?.email.enabled || smtpReady,
        message: channel.integrationConfig?.email.enabled && !smtpReady
          ? 'Thiếu SMTP_HOST, SMTP_USER, SMTP_PASSWORD hoặc EMAIL_FROM trên máy chủ.'
          : channel.integrationConfig?.email.enabled ? 'Máy chủ đã có cấu hình SMTP.' : 'Đang tắt.',
      },
    };
  });

  app.delete('/api/v1/admin/channels/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const index = appState.reportChannels.findIndex(channel => channel.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'REPORT_TYPE_NOT_FOUND', 'Không tìm thấy loại báo cáo', 'Loại báo cáo không tồn tại.');
    if (findingStore.anyForChannel(req.params.id)) {
      throw new HttpProblem(409, 'REPORT_TYPE_IN_USE', 'Không thể xóa loại báo cáo đang có dữ liệu', 'Hãy chuyển loại báo cáo sang trạng thái tạm ngừng để giữ nguyên lịch sử hồ sơ.');
    }
    appState.reportChannels.splice(index, 1);
    appState.reportChannelVersions = appState.reportChannelVersions.filter(version => version.channelId !== req.params.id);
    await persistLocalState();
    return reply.code(204).send();
  });

  app.get('/api/v1/admin/report-catalog', async (req) => {
    requireAdmin(getCurrentUser(req));
    return normalizedReportCatalogConfiguration();
  });

  app.put('/api/v1/admin/report-catalog', async (req: FastifyRequest<{ Body: any }>) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const body = UpdateReportCatalogConfigurationSchema.parse(req.body);
    if (body.expectedVersion !== appState.reportCatalogConfiguration.version) {
      throw new HttpProblem(409, 'REPORT_CATALOG_VERSION_CONFLICT', 'Cấu hình đã thay đổi', 'Hãy tải lại cấu hình mới nhất trước khi lưu.');
    }
    const baseFields = new Map(REPORT_FIELD_CATALOG.map(field => [field.key, field]));
    const baseMetrics = new Map(REPORT_METRIC_CATALOG.map(metric => [metric.key, metric]));
    appState.reportCatalogConfiguration = {
      version: appState.reportCatalogConfiguration.version + 1,
      updatedAt: new Date().toISOString(),
      updatedByUserId: user.id,
      fields: body.fields.map(field => ({ ...baseFields.get(field.key)!, ...field })),
      metrics: body.metrics.map(metric => ({ ...baseMetrics.get(metric.key)!, ...metric })),
    };
    await persistLocalState();
    return normalizedReportCatalogConfiguration();
  });
}
