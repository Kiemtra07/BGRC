/**
 * Phần báo cáo của bản chụp: cấu hình trường, nhãn và mẫu đã lưu mà người này được thấy, để ứng dụng
 * trên máy chạy và xuất báo cáo khi mất mạng mà ra đúng kết quả của web.
 */
import { businessLineLabels, Finding, REPORT_OPERATOR_CATALOG, riskLevelLabels, UserProfile } from '../../../shared/contracts';
import { normalizedReportCatalogConfiguration } from '../runtime/report-channels';
import { canAccessReportDefinition, dashboardsFor, describeUserScope, REPORT_EXPORT_MAX_ROWS, slaStatusLabels, workflowStatusLabels } from '../runtime/report-engine';
import { appState } from '../runtime/state';

export function offlineReportsBlock(user: UserProfile, scoped: Finding[]) {
  const used = new Set(scoped.map(finding => finding.campaignId));
  return {
    configuration: normalizedReportCatalogConfiguration(),
    operators: REPORT_OPERATOR_CATALOG,
    labels: { workflowStatus: workflowStatusLabels, slaStatus: slaStatusLabels, businessLine: businessLineLabels, riskLevel: riskLevelLabels },
    // Chỉ chuyên đề có hồ sơ trong phạm vi: đủ để đặt nhãn, không lộ thêm chuyên đề khác.
    campaigns: appState.auditCampaigns.filter(campaign => used.has(campaign.id)).map(({ id, code, name, decisionNo }) => ({ id, code, name, decisionNo })),
    definitions: appState.reportDefinitions.filter(definition => canAccessReportDefinition(user, definition)),
    dashboards: dashboardsFor(user),
    maxExportRows: REPORT_EXPORT_MAX_ROWS,
    generatedBy: user.fullName,
    scope: describeUserScope(user),
  };
}
