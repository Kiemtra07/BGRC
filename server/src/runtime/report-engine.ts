/**
 * Giá trị trường báo cáo và các hàm tính báo cáo dùng chung.
 */
import {
  UserProfile,
  ReportDefinition,
  DashboardDefinition,
  ReportFieldKey,
  Finding,
  ReportFilterRule,
  ReportRunRequest,
  ReportMetricKey,
  businessLineLabels,
  riskLevelLabels,
  ReportRunResult,
  UserRole,
  isHiddenForRoles,
  ReportDrillRequest,
  ReportDrillResult,
  ReportCatalog,
  REPORT_OPERATOR_CATALOG,
  ReportFilterQuery,
} from '../../../shared/contracts';
import { appState } from './state';
import { formatDate } from '../../../shared/date-format';
import { HttpProblem } from '../http/problem';
import { normalizedReportCatalogConfiguration } from './report-channels';

/** Tunable per deployment: raise it where the runtime allows a bigger response than Vercel's. */
export const REPORT_EXPORT_MAX_ROWS = Math.max(1, Number(process.env.REPORT_EXPORT_MAX_ROWS) || 10_000);

export function canAccessReportDefinition(user: UserProfile, definition: ReportDefinition): boolean {
  return user.roles.includes('ADMIN')
    || definition.createdByUserId === user.id
    || (definition.visibility === 'ROLE_SHARED' && definition.sharedWithRoles.some(role => user.roles.includes(role)));
}

export function canAccessDashboardDefinition(user: UserProfile, definition: DashboardDefinition): boolean {
  return user.roles.includes('ADMIN')
    || definition.createdByUserId === user.id
    || (definition.visibility === 'ROLE_SHARED' && definition.sharedWithRoles.some(role => user.roles.includes(role)));
}

/** Bảng điều khiển người này được mở, chỉ giữ những báo cáo họ xem được. */
export function dashboardsFor(user: UserProfile): DashboardDefinition[] {
  return appState.dashboardDefinitions
    .filter(definition => canAccessDashboardDefinition(user, definition))
    .map(definition => ({
      ...definition,
      reportDefinitionIds: definition.reportDefinitionIds.filter(id => {
        const report = appState.reportDefinitions.find(item => item.id === id);
        return report ? canAccessReportDefinition(user, report) : false;
      }),
    }))
    .filter(definition => definition.reportDefinitionIds.length > 0);
}

export function csvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ');
  const normalized = typeof value === 'string' && /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return `"${normalized.replace(/"/g, '""')}"`;
}

export type ReportFieldValue = string | number | boolean;

export const reportFieldAccessors: Record<ReportFieldKey, (finding: Finding) => ReportFieldValue> = {
  'dimension.channel': finding => finding.channelCode,
  'dimension.campaign': finding => finding.campaignId ?? '',
  'dimension.campaign_decision': finding => appState.auditCampaigns.find(campaign => campaign.id === finding.campaignId)?.decisionNo ?? '',
  'dimension.cluster': finding => finding.clusterName,
  'dimension.branch': finding => finding.branchCode,
  'dimension.department': finding => finding.department || '',
  'dimension.cif': finding => finding.cif,
  'dimension.customer': finding => finding.customerName,
  'dimension.officer': finding => finding.officerName || '',
  'dimension.error_code': finding => finding.errorCode,
  'dimension.error_group': finding => finding.errorGroup ?? '',
  'dimension.workflow_status': finding => finding.workflowStatus,
  'dimension.sla_status': finding => finding.slaStatus,
  'dimension.inspection_team': finding => finding.inspectionTeamCode ?? '',
  'dimension.source_record': finding => finding.sourceRecordCode ?? '',
  'dimension.business_line': finding => finding.businessLine ?? '',
  'dimension.risk_level': finding => finding.riskLevel ?? '',
  'dimension.penalty_proposal': finding => finding.penaltyProposalCode ?? '',
  'date.audit': finding => finding.auditDate || finding.createdAt.slice(0, 10),
  'date.deadline': finding => finding.deadlineDate,
  'measure.credit_balance': finding => finding.creditBalance,
  'measure.collateral_value': finding => finding.collateralValue ?? 0,
  'measure.exposure': finding => finding.exposureAmount,
  'measure.quantity': finding => finding.quantity,
  'flag.overdue': finding => finding.isOverdue,
};

export const workflowStatusLabels: Record<Finding['workflowStatus'], string> = {
  PENDING: 'Chờ chi nhánh khắc phục',
  SUBMITTED_BRANCH: 'Chờ Kiểm soát chi nhánh',
  SUBMITTED_BRANCH_LEADER: 'Chờ Lãnh đạo chi nhánh',
  SUBMITTED_INTERNAL: 'Chờ Khối Nội Bộ',
  REJECTED: 'Đã chuyển trả',
  WAIVED_RESOLVED: 'Đã đóng lỗi',
};

export const slaStatusLabels: Record<Finding['slaStatus'], string> = {
  ON_TRACK: 'Trong hạn',
  DUE_SOON: 'Sắp đến hạn',
  OVERDUE: 'Quá hạn',
  // Was missing: a closed finding grouped or exported by SLA status rendered an empty label.
  CLOSED: 'Đã đóng',
};

export function normalizedReportValue(value: ReportFieldValue): ReportFieldValue {
  return typeof value === 'string' ? value.trim().toLocaleLowerCase('vi-VN') : value;
}

export function valuesEqual(left: ReportFieldValue, right: ReportFieldValue): boolean {
  return normalizedReportValue(left) === normalizedReportValue(right);
}

export function matchesReportRule(finding: Finding, rule: ReportFilterRule): boolean {
  const actual = reportFieldAccessors[rule.key](finding);
  switch (rule.operator) {
    case 'op.eq': return rule.value !== undefined && valuesEqual(actual, rule.value);
    case 'op.neq': return rule.value !== undefined && !valuesEqual(actual, rule.value);
    case 'op.contains': return String(actual).toLocaleLowerCase('vi-VN').includes(String(rule.value).toLocaleLowerCase('vi-VN'));
    case 'op.in': return Boolean(rule.values?.some(value => valuesEqual(actual, value)));
    case 'op.gte': return rule.value !== undefined && actual >= rule.value;
    case 'op.lte': return rule.value !== undefined && actual <= rule.value;
    case 'op.between': return rule.from !== undefined && rule.to !== undefined && actual >= rule.from && actual <= rule.to;
    case 'op.is_true': return actual === true;
    case 'op.is_false': return actual === false;
  }
}

export function applyCanonicalReportRules(items: Finding[], rules: ReportFilterRule[], match: ReportRunRequest['match']): Finding[] {
  if (rules.length === 0) return items;
  return items.filter(finding => match === 'ANY'
    ? rules.some(rule => matchesReportRule(finding, rule))
    : rules.every(rule => matchesReportRule(finding, rule)));
}

export function customerRepresentatives(items: Finding[]): Finding[] {
  return [...new Map(items.map(item => [`${item.branchCode}:${item.cif}`, item])).values()];
}

export function calculateReportMetric(items: Finding[], key: ReportMetricKey): number {
  const customers = customerRepresentatives(items);
  switch (key) {
    case 'metric.customer_count': return customers.length;
    case 'metric.finding_count': return items.length;
    case 'metric.exposure_sum': return items.reduce((sum, item) => sum + item.exposureAmount, 0);
    case 'metric.credit_balance_sum': return customers.reduce((sum, item) => sum + item.creditBalance, 0);
    case 'metric.collateral_value_sum': return customers.reduce((sum, item) => sum + (item.collateralValue ?? 0), 0);
    case 'metric.quantity_sum': return items.reduce((sum, item) => sum + item.quantity, 0);
    case 'metric.overdue_count': return items.filter(item => item.isOverdue).length;
    case 'metric.resolved_count': return items.filter(item => item.workflowStatus === 'WAIVED_RESOLVED').length;
    case 'metric.remediation_rate': return items.length
      ? Math.round((items.filter(item => item.workflowStatus === 'WAIVED_RESOLVED').length / items.length) * 1000) / 10
      : 0;
  }
}

export function calculateMetricValues(items: Finding[], metrics: ReportMetricKey[]): Partial<Record<ReportMetricKey, number>> {
  return Object.fromEntries(metrics.map(key => [key, calculateReportMetric(items, key)]));
}

export function reportValueLabel(key: ReportFieldKey, value: ReportFieldValue, finding: Finding): string {
  if (key === 'dimension.branch') return `${finding.branchCode} · ${finding.branchName}`;
  if (key === 'dimension.channel') return `${finding.channelCode} · ${finding.channelName}`;
  if (key === 'dimension.campaign') {
    const campaign = appState.auditCampaigns.find(item => item.id === finding.campaignId);
    return campaign ? `${campaign.code} · ${campaign.name}` : 'Chưa gắn chuyên đề';
  }
  if (key === 'dimension.workflow_status') return workflowStatusLabels[finding.workflowStatus];
  if (key === 'dimension.sla_status') return slaStatusLabels[finding.slaStatus];
  if (key === 'dimension.business_line') return finding.businessLine ? businessLineLabels[finding.businessLine] : 'Chưa phân loại';
  if (key === 'dimension.risk_level') return finding.riskLevel ? riskLevelLabels[finding.riskLevel] : 'Chưa chấm';
  if (key === 'dimension.inspection_team') return finding.inspectionTeamCode || 'Chưa gắn đoàn';
  if (key === 'flag.overdue') return value ? 'Quá hạn' : 'Chưa quá hạn';
  if (key === 'date.audit' || key === 'date.deadline') return value ? formatDate(String(value)) : 'Chưa xác định';
  return String(value || 'Chưa xác định');
}

export function executeReportRun(items: Finding[], query: ReportRunRequest): ReportRunResult {
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const groups = new Map<string, { label: string; items: Finding[] }>();
  for (const finding of matched) {
    const value = reportFieldAccessors[query.groupBy](finding);
    const key = String(value || 'UNASSIGNED');
    const current = groups.get(key) || { label: reportValueLabel(query.groupBy, value, finding), items: [] };
    current.items.push(finding);
    groups.set(key, current);
  }
  const sortKey = query.sort?.key || query.metrics[0];
  const direction = query.sort?.direction === 'asc' ? 1 : -1;
  const rows = [...groups.entries()].map(([key, group]) => ({
    key,
    label: group.label,
    metricValues: calculateMetricValues(group.items, query.metrics),
  })).sort((left, right) => {
    const delta = ((left.metricValues[sortKey] || 0) - (right.metricValues[sortKey] || 0)) * direction;
    return delta || left.label.localeCompare(right.label, 'vi-VN');
  }).slice(0, query.limit);

  let pivot: ReportRunResult['pivot'];
  if (query.pivotBy) {
    const columnGroups = new Map<string, { label: string; items: Finding[] }>();
    const rowGroups = new Map<string, { label: string; cells: Map<string, Finding[]> }>();
    for (const finding of matched) {
      const rowValue = reportFieldAccessors[query.groupBy](finding);
      const columnValue = reportFieldAccessors[query.pivotBy](finding);
      const rowKey = String(rowValue || 'UNASSIGNED');
      const columnKey = String(columnValue || 'UNASSIGNED');
      const column = columnGroups.get(columnKey) || { label: reportValueLabel(query.pivotBy, columnValue, finding), items: [] };
      column.items.push(finding);
      columnGroups.set(columnKey, column);
      const row = rowGroups.get(rowKey) || { label: reportValueLabel(query.groupBy, rowValue, finding), cells: new Map<string, Finding[]>() };
      const cell = row.cells.get(columnKey);
      if (cell) cell.push(finding);
      else row.cells.set(columnKey, [finding]);
      rowGroups.set(rowKey, row);
    }
    if (columnGroups.size > 25) {
      throw new HttpProblem(422, 'REPORT_PIVOT_TOO_WIDE', 'Bảng chéo có quá nhiều cột', `Điều kiện hiện tại tạo ${columnGroups.size} cột. Hãy lọc thêm dữ liệu hoặc chọn trường cột khác để giới hạn tối đa 25 cột.`);
    }
    const metric = query.metrics[0];
    const columns = [...columnGroups.entries()]
      .map(([key, column]) => ({ key, label: column.label }))
      .sort((left, right) => left.label.localeCompare(right.label, 'vi-VN'));
    pivot = {
      rowField: query.groupBy,
      columnField: query.pivotBy,
      metric,
      columns,
      rows: [...rowGroups.entries()].map(([key, row]) => {
        const values = Object.fromEntries(columns.map(column => [column.key, calculateReportMetric(row.cells.get(column.key) || [], metric)]));
        return { key, label: row.label, values, total: Object.values(values).reduce((sum, value) => sum + value, 0) };
      }).sort((left, right) => right.total - left.total || left.label.localeCompare(right.label, 'vi-VN')).slice(0, query.limit),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    query,
    matchedFindingCount: matched.length,
    metricValues: calculateMetricValues(matched, query.metrics),
    groups: rows,
    pivot,
  };
}

/**
 * Detail rows behind one aggregated cell. The cell is addressed by the *values* of the group and
 * pivot fields rather than by a client-supplied list of ids, so the rows can only ever come from the
 * caller's own data scope re-applied here.
 */
/**
 * Trường báo cáo mà người có các vai trò này được thấy (và, khi cần, được xuất). Mọi đường trả dữ
 * liệu theo hồ sơ ngoài màn chạy báo cáo, như drill và CSV danh sách, phải qua đây để cấu hình
 * "ẩn theo vai trò" và "cho phép xuất" của quản trị viên có hiệu lực ở mọi nơi chứ không chỉ ở danh mục.
 */
export function reportFieldKeysOfferedTo(roles: readonly UserRole[], purpose: 'view' | 'export'): Set<ReportFieldKey> {
  return new Set(normalizedReportCatalogConfiguration().fields
    .filter(field => field.isActive && !isHiddenForRoles(field, roles) && (purpose === 'view' || field.exportable))
    .map(field => field.key));
}

export function executeReportDrill(items: Finding[], request: ReportDrillRequest, roles: readonly UserRole[]): ReportDrillResult {
  const offered = reportFieldKeysOfferedTo(roles, 'view');
  const { query, rowKey, columnKey } = request;
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const inCell = matched.filter(finding => {
    if (rowKey !== undefined && String(reportFieldAccessors[query.groupBy](finding) || 'UNASSIGNED') !== rowKey) return false;
    if (columnKey !== undefined && query.pivotBy && String(reportFieldAccessors[query.pivotBy](finding) || 'UNASSIGNED') !== columnKey) return false;
    return true;
  });
  const sample = inCell[0];
  const start = (request.page - 1) * request.pageSize;
  return {
    total: inCell.length,
    page: request.page,
    pageSize: request.pageSize,
    rowLabel: sample && rowKey !== undefined ? reportValueLabel(query.groupBy, reportFieldAccessors[query.groupBy](sample), sample) : undefined,
    columnLabel: sample && columnKey !== undefined && query.pivotBy ? reportValueLabel(query.pivotBy, reportFieldAccessors[query.pivotBy](sample), sample) : undefined,
    rows: [...inCell]
      .sort((left, right) => right.exposureAmount - left.exposureAmount || left.cif.localeCompare(right.cif, 'vi-VN'))
      .slice(start, start + request.pageSize)
      .map(finding => ({
        findingId: finding.id,
        ...(offered.has('dimension.cif') ? { cif: finding.cif } : {}),
        ...(offered.has('dimension.customer') ? { customerName: finding.customerName } : {}),
        branchCode: finding.branchCode,
        branchName: finding.branchName,
        department: finding.department,
        ...(offered.has('dimension.officer') ? { officerName: finding.officerName } : {}),
        errorCode: finding.errorCode,
        errorTitle: finding.errorTitle,
        workflowStatusLabel: workflowStatusLabels[finding.workflowStatus],
        slaStatusLabel: slaStatusLabels[finding.slaStatus],
        deadlineDate: finding.deadlineDate,
        ...(offered.has('measure.exposure') ? { exposureAmount: finding.exposureAmount } : {}),
        ...(offered.has('measure.credit_balance') ? { creditBalance: finding.creditBalance } : {}),
      })),
  };
}

/**
 * `roles` undefined means the full catalog (labels for an export the caller already passed the
 * availability check for); a role list narrows it to what those roles may see.
 */
export function buildReportCatalog(items: Finding[], roles?: readonly UserRole[]): ReportCatalog {
  const configuration = normalizedReportCatalogConfiguration();
  const visible = (item: { hiddenForRoles?: readonly UserRole[] }) => !roles || !isHiddenForRoles(item, roles);
  const fields = configuration.fields.filter(field => field.isActive && visible(field)).map(field => {
    if (field.valueType !== 'ENUM') return { ...field };
    const options = new Map<string, string>();
    for (const finding of items) {
      const value = reportFieldAccessors[field.key](finding);
      const key = String(value);
      options.set(key, reportValueLabel(field.key, value, finding));
    }
    return {
      ...field,
      options: [...options.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'vi-VN')),
    };
  });
  return {
    version: 'report-keys.v1',
    fields,
    operators: REPORT_OPERATOR_CATALOG,
    metrics: configuration.metrics.filter(metric => metric.isActive && visible(metric)),
  };
}

/**
 * Publishing a report to a role that cannot see one of its fields would hand that role a report
 * that fails on open, so refuse it at the moment of sharing.
 */
export function assertSharedRolesCanRun(query: ReportRunRequest | undefined, columns: ReportFieldKey[] | undefined, roles: readonly UserRole[]): void {
  if (!query) return;
  for (const role of roles) {
    try {
      assertReportConfigurationAvailable(query, columns, [role]);
    } catch (reason) {
      if (reason instanceof HttpProblem && reason.status === 422) {
        throw new HttpProblem(422, 'REPORT_NOT_AVAILABLE_FOR_ROLE', 'Báo cáo dùng trường vai trò này không được xem', `Vai trò ${role} không được xem một trường hoặc chỉ số của báo cáo này. Hãy bỏ vai trò đó hoặc bật lại trường trong cấu hình trường báo cáo.`);
      }
      throw reason;
    }
  }
}

export function assertReportConfigurationAvailable(query: ReportRunRequest, columns?: ReportFieldKey[], roles?: readonly UserRole[]): void {
  const configuration = normalizedReportCatalogConfiguration();
  // A field hidden from the caller's roles is treated exactly like a switched-off one, so the
  // server never runs or exports what the catalog would not have offered.
  const offered = <T extends { isActive: boolean; hiddenForRoles?: readonly UserRole[] }>(item: T): T => (
    roles && isHiddenForRoles(item, roles) ? { ...item, isActive: false } : item
  );
  const fields = new Map(configuration.fields.map(field => [field.key, offered(field)]));
  const metrics = new Map(configuration.metrics.map(metric => [metric.key, offered(metric)]));
  const unavailableRule = query.rules.find(rule => !fields.get(rule.key)?.isActive || !fields.get(rule.key)?.filterable);
  if (unavailableRule) {
    throw new HttpProblem(422, 'REPORT_FIELD_DISABLED', 'Trường báo cáo đã tắt', 'Bộ lọc đang dùng một trường không còn được quản trị viên cho phép.');
  }
  const groupField = fields.get(query.groupBy);
  if (!groupField?.isActive || !groupField.groupable) {
    throw new HttpProblem(422, 'REPORT_GROUP_DISABLED', 'Cách xem không còn áp dụng', 'Trường phân nhóm không còn được quản trị viên cho phép.');
  }
  if (query.pivotBy) {
    const pivotField = fields.get(query.pivotBy);
    if (!pivotField?.isActive || !pivotField.groupable) {
      throw new HttpProblem(422, 'REPORT_PIVOT_DISABLED', 'Cách xem bảng chéo không còn áp dụng', 'Trường cột của bảng chéo không còn được quản trị viên cho phép.');
    }
  }
  if (query.metrics.some(key => !metrics.get(key)?.isActive)) {
    throw new HttpProblem(422, 'REPORT_METRIC_DISABLED', 'Chỉ số báo cáo đã tắt', 'Báo cáo đang dùng một chỉ số không còn được quản trị viên cho phép.');
  }
  if (columns?.some(key => {
    const field = fields.get(key);
    return !field?.isActive || !field.exportable;
  })) {
    throw new HttpProblem(422, 'REPORT_EXPORT_FIELD_DISABLED', 'Cột xuất đã tắt', 'Báo cáo đang dùng một cột không còn được quản trị viên cho phép xuất.');
  }
}

export function applyReportFilters(items: Finding[], filters: ReportFilterQuery): Finding[] {
  return items.filter(finding => {
    if (filters.branchCode && finding.branchCode !== filters.branchCode) return false;
    if (filters.department && finding.department !== filters.department) return false;
    if (filters.workflowStatus && finding.workflowStatus !== filters.workflowStatus) return false;
    if (filters.errorCode && !finding.errorCode.toLocaleLowerCase('vi-VN').includes(filters.errorCode.toLocaleLowerCase('vi-VN'))) return false;
    const findingDate = finding.auditDate || finding.createdAt.slice(0, 10);
    if (filters.dateFrom && findingDate < filters.dateFrom) return false;
    if (filters.dateTo && findingDate > filters.dateTo) return false;
    return true;
  });
}

/** Chỉ người tạo hoặc quản trị viên được đổi hay xóa một báo cáo đã lưu. */
export function reportDefinitionOwnedBy(user: UserProfile, definition: ReportDefinition): boolean {
  return user.roles.includes('ADMIN') || definition.createdByUserId === user.id;
}

export function requireManagedReportDefinition(id: string, user: UserProfile): ReportDefinition {
  const definition = appState.reportDefinitions.find(item => item.id === id);
  if (!definition || !canAccessReportDefinition(user, definition)) {
    throw new HttpProblem(404, 'REPORT_DEFINITION_NOT_FOUND', 'Không tìm thấy báo cáo', 'Báo cáo không tồn tại hoặc bạn không có quyền xem.');
  }
  if (definition.isStandard && !user.roles.includes('ADMIN')) {
    throw new HttpProblem(403, 'REPORT_DEFINITION_STANDARD_LOCKED', 'Báo cáo chuẩn do quản trị viên quản lý', 'Báo cáo chuẩn chỉ quản trị viên được sửa hay xóa. Hãy lưu một bản sao của riêng bạn nếu cần chỉnh.');
  }
  if (!reportDefinitionOwnedBy(user, definition)) {
    throw new HttpProblem(403, 'REPORT_DEFINITION_NOT_OWNER', 'Không có quyền sửa báo cáo', 'Chỉ người tạo hoặc quản trị viên được sửa hay xóa báo cáo này.');
  }
  return definition;
}

/** Phạm vi dữ liệu của người dùng, viết cho người đọc tệp báo cáo. */
export function describeUserScope(user: UserProfile): string {
  const parts = user.scopes.map(scope => scope.scopeType === 'ALL'
    ? 'Toàn bộ dữ liệu'
    : [scope.clusterName, scope.branchName ? `Chi nhánh ${scope.orgUnitCode ?? ''} ${scope.branchName}`.replace(/\s+/g, ' ').trim() : undefined, scope.departmentName]
      .filter(Boolean).join(' / ') || scope.scopeType);
  return [...new Set(parts)].join('; ') || 'Chưa xác định';
}

/** Tên tệp theo tên báo cáo: bỏ ký tự Windows không cho phép trong tên tệp, giữ nguyên tiếng Việt có dấu. */
export function reportFileName(title: string, dateStamp: string, extension: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Báo cáo';
  return `${cleaned} - ${dateStamp}.${extension}`;
}

