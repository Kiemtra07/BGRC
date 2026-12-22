/**
 * Cấu hình mặc định và cách chuẩn hoá kênh báo cáo cùng danh mục báo cáo.
 */
import {
  ReportChannel,
  ReportCatalogConfiguration,
  REPORT_FIELD_CATALOG,
  REPORT_METRIC_CATALOG,
} from '../../../shared/contracts';
import {
  defaultSlaConfig,
  appState,
  DEFAULT_REPORT_FILTER_FIELDS,
  DEFAULT_REPORT_EXPORT_FIELDS,
  DEFAULT_REPORT_METRICS,
} from './state';
import { calendarDate } from '../worker/sla-worker';

/** Accepts a stored value only when it is a whole number at or above `minimum`. */
export const wholeNumberAtLeast = (value: unknown, minimum: number): number | undefined =>
  Number.isInteger(value) && (value as number) >= minimum ? value as number : undefined;

export function normalizedSlaConfig(config?: ReportChannel['slaConfig']) {
  const fallback = defaultSlaConfig();
  return {
    defaultDays: wholeNumberAtLeast(config?.defaultDays, 1) ?? fallback.defaultDays,
    highRiskDays: wholeNumberAtLeast(config?.highRiskDays, 1) ?? fallback.highRiskDays,
    mediumRiskDays: wholeNumberAtLeast(config?.mediumRiskDays, 1) ?? fallback.mediumRiskDays,
    lowRiskDays: wholeNumberAtLeast(config?.lowRiskDays, 1) ?? fallback.lowRiskDays,
    escalationAfterDaysOverdue: wholeNumberAtLeast(config?.escalationAfterDaysOverdue, 0) ?? fallback.escalationAfterDaysOverdue,
    reminderDaysBefore: Array.isArray(config?.reminderDaysBefore) && config.reminderDaysBefore.every(day => Number.isInteger(day) && day >= 0)
      ? config.reminderDaysBefore : fallback.reminderDaysBefore,
    businessDaysOnly: config?.businessDaysOnly === true,
    holidayDates: Array.isArray(config?.holidayDates)
      ? [...new Set(config.holidayDates.filter(date => {
        try { calendarDate(date); return true; } catch { return false; }
      }))].sort()
      : fallback.holidayDates,
  };
}

export function defaultSchemaConfig(channelCode = 'report_type'): NonNullable<ReportChannel['schemaConfig']> {
  return {
    tableName: channelCode.toLowerCase(),
    fields: [],
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    formTemplate: {
      name: 'Mẫu nhập báo cáo',
      source: 'MANUAL',
      presentationMode: 'CASE_REVIEW',
      allowEvidenceAttachments: true,
      blocks: [{ id: 'section_default', type: 'SECTION', title: 'Thông tin báo cáo', width: 'FULL' }],
    },
  };
}

export function defaultWorkflowConfig(channelId = '', workflowType: 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' = 'TWO_TIER'): NonNullable<ReportChannel['workflowConfig']> {
  const branchStage = {
    stageId: 'branch-remediation',
    stageName: 'Chi nhánh khắc phục',
    statusCode: 'PENDING' as const,
    allowedRoles: ['BRANCH_INPUT' as const],
    availableButtons: [],
  };
  const branchControlStage = {
    stageId: 'branch-control',
    stageName: 'Kiểm soát chi nhánh',
    statusCode: 'SUBMITTED_BRANCH' as const,
    allowedRoles: ['BRANCH_CONTROLLER' as const],
    availableButtons: [],
  };
  const headOfficeStage = {
    stageId: 'head-office-approval',
    stageName: 'Phê duyệt HT',
    statusCode: 'SUBMITTED_INTERNAL' as const,
    allowedRoles: ['INTERNAL_APPROVER' as const, 'SUPERVISOR' as const],
    availableButtons: [],
  };
  const branchLeaderStage = {
    stageId: 'branch-leader',
    stageName: 'Lãnh đạo chi nhánh',
    statusCode: 'SUBMITTED_BRANCH_LEADER' as const,
    allowedRoles: ['BRANCH_LEADER' as const],
    availableButtons: [],
  };
  return {
    id: `workflow-${channelId || 'draft'}`,
    channelId,
    workflowType,
    stages: workflowType === 'ONE_TIER'
      ? [branchStage, headOfficeStage]
      : workflowType === 'THREE_TIER'
        ? [branchStage, branchControlStage, branchLeaderStage, headOfficeStage]
        : [branchStage, branchControlStage, headOfficeStage],
  };
}

export function defaultIntegrationConfig(): NonNullable<ReportChannel['integrationConfig']> {
  return {
    googleSheets: {
      enabled: false,
      sheetName: 'AuditBGS',
      syncMode: 'APPEND',
    },
    email: {
      enabled: false,
      sendOnSubmission: true,
      sendBeforeDeadline: true,
      sendWhenOverdue: true,
      sendTime: '08:00',
      recipientRoles: ['INTERNAL_APPROVER'],
      additionalRecipients: [],
      subjectTemplate: '[Audit BGS] {{reportName}} - {{status}}',
    },
  };
}

export function normalizedReportChannel(channel: ReportChannel): ReportChannel {
  const configVersion = Number.isInteger(channel.configVersion) && channel.configVersion > 0 ? channel.configVersion : 1;
  const currentVersionId = channel.currentVersionId || `${channel.id}-v${configVersion}`;
  const workflowType = channel.workflowConfig?.workflowType === 'ONE_TIER'
    ? 'ONE_TIER'
    : channel.workflowConfig?.workflowType === 'THREE_TIER' ? 'THREE_TIER' : 'TWO_TIER';
  return {
    ...channel,
    configVersion,
    currentVersionId,
    schemaConfig: channel.schemaConfig ?? defaultSchemaConfig(channel.code),
    workflowConfig: channel.workflowConfig
      ? { ...channel.workflowConfig, id: `${currentVersionId}-workflow`, channelId: channel.id, workflowType }
      : { ...defaultWorkflowConfig(channel.id, workflowType), id: `${currentVersionId}-workflow` },
    slaConfig: normalizedSlaConfig(channel.slaConfig),
    integrationConfig: channel.integrationConfig ?? defaultIntegrationConfig(),
  };
}

export function normalizedReportCatalogConfiguration(): ReportCatalogConfiguration {
  const configuredFields = new Map(appState.reportCatalogConfiguration.fields.map(field => [field.key, field]));
  const configuredMetrics = new Map(appState.reportCatalogConfiguration.metrics.map(metric => [metric.key, metric]));
  return {
    ...appState.reportCatalogConfiguration,
    fields: REPORT_FIELD_CATALOG.map((base, index) => {
      const configured = configuredFields.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? true,
        filterable: (configured?.isActive ?? true) && (configured?.filterable ?? DEFAULT_REPORT_FILTER_FIELDS.has(base.key)),
        groupable: base.groupable && (configured?.groupable ?? base.groupable),
        exportable: base.exportable && (configured?.exportable ?? base.exportable),
        defaultExport: configured?.defaultExport ?? DEFAULT_REPORT_EXPORT_FIELDS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? [],
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, 'vi-VN')),
    metrics: REPORT_METRIC_CATALOG.map((base, index) => {
      const configured = configuredMetrics.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? DEFAULT_REPORT_METRICS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? [],
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, 'vi-VN')),
  };
}

