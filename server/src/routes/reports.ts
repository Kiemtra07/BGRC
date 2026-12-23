import { getCurrentUser } from '../runtime/access';
import { appState } from '../runtime/state';
import { FastifyRequest, FastifyInstance } from 'fastify';
import {
  CreateReportDefinitionSchema,
  ReportDefinition,
  UpdateReportDefinitionSchema,
  CreateDashboardDefinitionSchema,
  DashboardDefinition,
  ReportRunRequestSchema,
  ReportDrillRequestSchema,
  ReportExportRequestSchema,
  ReportExportLogSchema,
  ReportFieldKey,
  Finding,
  ReportMetricKey,
  ReportFilterRule,
  REPORT_OPERATOR_CATALOG,
  formatReportMetricValue,
  reportHighlightTone,
  ReportFilterSchema,
  ReportSummary,
} from '../../../shared/contracts';
import crypto from 'node:crypto';
import { HttpProblem } from '../http/problem';
import { normalizedReportCatalogConfiguration } from '../runtime/report-channels';
import { fileNameDate, formatFilterBound, formatDate, formatDateTime } from '../../../shared/date-format';
import { metricNumberFormat } from '../report-xlsx';
import {
  FullReportExport,
  ReportExportTone,
  renderReportHtml,
  renderReportXlsx,
} from '../report-export';
import { buildAttachmentContentDisposition } from '../http/content-disposition';
import { REPORT_EXPORT_MAX_ROWS, applyCanonicalReportRules, applyReportFilters, assertReportConfigurationAvailable, assertSharedRolesCanRun, buildReportCatalog, calculateReportMetric, canAccessReportDefinition, csvCell, dashboardsFor, describeUserScope, executeReportDrill, executeReportRun, reportFieldAccessors, reportFieldKeysOfferedTo, reportFileName, reportValueLabel, requireManagedReportDefinition, workflowStatusLabels } from '../runtime/report-engine';
import { uniqueCustomerCount } from '../runtime/finding-support';
import type { ReportFieldValue } from '../runtime/report-engine';
import { flushSecurityEvents, persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';
import { readScopedFindingsForAnalytics } from '../runtime/dashboard-summary';
import { idempotencyContext, rememberIdempotentResponse } from '../runtime/idempotency';

export function registerReportRoutes(app: FastifyInstance): void {

  app.get('/api/v1/reports/definitions', async (req) => {
    const user = getCurrentUser(req);
    return appState.reportDefinitions.filter(definition => canAccessReportDefinition(user, definition));
  });

  app.post('/api/v1/reports/definitions', async (req: FastifyRequest<{ Body: any }>, reply) => {
    const user = getCurrentUser(req);
    const body = CreateReportDefinitionSchema.parse(req.body);
    // Gửi lại sau khi mất câu trả lời thì trả mẫu đã tạo, không sinh bản thứ hai.
    const made = body.id ? appState.reportDefinitions.find(item => item.id === body.id) : undefined;
    if (made) {
      if (made.createdByUserId !== user.id) throw new HttpProblem(409, 'REPORT_DEFINITION_ID_EXISTS', 'Mẫu báo cáo này đã có', 'Lưu lại mẫu để lấy mã mới.');
      return reply.code(200).send(made);
    }
    if (body.query) assertReportConfigurationAvailable(body.query, body.exportColumns);
    assertSharedRolesCanRun(body.query, body.exportColumns, body.visibility === 'ROLE_SHARED' ? body.sharedWithRoles : []);
    const now = new Date().toISOString();
    const definition: ReportDefinition = {
      id: body.id ?? `report-${crypto.randomUUID()}`,
      name: body.name,
      description: body.description,
      filters: body.filters,
      columns: body.columns,
      query: body.query,
      exportColumns: body.exportColumns,
      presentation: body.presentation,
      visibility: body.visibility,
      sharedWithRoles: body.sharedWithRoles,
      sourceReportDefinitionId: body.sourceReportDefinitionId,
      createdByUserId: user.id,
      createdByName: user.fullName,
      createdAt: now,
      updatedAt: now,
    };
    appState.reportDefinitions.unshift(definition);
    await persistLocalState();
    return reply.code(201).send(definition);
  });

  app.patch('/api/v1/reports/definitions/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const user = getCurrentUser(req);
    const definition = requireManagedReportDefinition(req.params.id, user);
    const body = UpdateReportDefinitionSchema.parse(req.body);
    if (body.isStandard !== undefined && !user.roles.includes('ADMIN')) {
      throw new HttpProblem(403, 'REPORT_STANDARD_ADMIN_ONLY', 'Chỉ quản trị viên đặt báo cáo chuẩn', 'Chỉ quản trị viên được xuất bản hoặc thu hồi báo cáo chuẩn.');
    }
    // Build the next state on a copy and validate it whole; the stored report only changes once
    // every rule has passed, so a refused edit can never leave a half-applied report behind.
    const next: ReportDefinition = { ...definition };
    if (body.name !== undefined) next.name = body.name;
    if (body.description !== undefined) next.description = body.description;
    if (body.visibility !== undefined) {
      next.visibility = body.visibility;
      next.sharedWithRoles = body.visibility === 'PRIVATE' ? [] : body.sharedWithRoles ?? definition.sharedWithRoles;
    } else if (body.sharedWithRoles !== undefined && definition.visibility === 'ROLE_SHARED') {
      next.sharedWithRoles = body.sharedWithRoles;
    }
    if (next.visibility === 'ROLE_SHARED' && next.sharedWithRoles.length === 0) {
      throw new HttpProblem(422, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', 'Chọn ít nhất một vai trò được xem báo cáo chia sẻ.');
    }
    if (body.isStandard === true && next.visibility !== 'ROLE_SHARED') {
      throw new HttpProblem(422, 'REPORT_STANDARD_NEEDS_ROLES', 'Chọn vai trò được xem', 'Báo cáo chuẩn phải được chia sẻ cho ít nhất một vai trò.');
    }
    if (body.isStandard !== undefined) next.isStandard = body.isStandard || undefined;
    // A standard report is published to roles by definition, so making it private withdraws it.
    if (next.visibility !== 'ROLE_SHARED') next.isStandard = undefined;
    if (next.visibility === 'ROLE_SHARED') assertSharedRolesCanRun(next.query, next.exportColumns, next.sharedWithRoles);
    next.updatedAt = new Date().toISOString();
    Object.assign(definition, next);
    if (!next.isStandard) delete definition.isStandard;
    await persistLocalState();
    return definition;
  });

  app.delete('/api/v1/reports/definitions/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const user = getCurrentUser(req);
    const definition = requireManagedReportDefinition(req.params.id, user);
    appState.reportDefinitions = appState.reportDefinitions.filter(item => item.id !== definition.id);
    await persistLocalState();
    return reply.code(204).send();
  });

  app.get('/api/v1/reports/dashboards', async (req) => {
    return dashboardsFor(getCurrentUser(req));
  });

  app.post('/api/v1/reports/dashboards', async (req: FastifyRequest<{ Body: any }>, reply) => {
    const user = getCurrentUser(req);
    const body = CreateDashboardDefinitionSchema.parse(req.body);
    const reports = body.reportDefinitionIds.map(id => appState.reportDefinitions.find(definition => definition.id === id));
    if (reports.some(report => !report || !canAccessReportDefinition(user, report))) {
      throw new HttpProblem(403, 'DASHBOARD_REPORT_ACCESS_DENIED', 'Không có quyền tạo dashboard', 'Chỉ có thể thêm các báo cáo bạn được phép xem vào dashboard.');
    }
    const now = new Date().toISOString();
    const definition: DashboardDefinition = {
      id: `dashboard-${crypto.randomUUID()}`,
      name: body.name,
      reportDefinitionIds: body.reportDefinitionIds,
      visibility: body.visibility,
      sharedWithRoles: body.sharedWithRoles,
      createdByUserId: user.id,
      createdByName: user.fullName,
      createdAt: now,
      updatedAt: now,
    };
    appState.dashboardDefinitions.unshift(definition);
    await persistLocalState();
    return reply.code(201).send(definition);
  });

  app.get('/api/v1/reports/catalog', async (req) => {
    const scoped = await readScopedFindingsForAnalytics(getCurrentUser(req));
    return buildReportCatalog(scoped, getCurrentUser(req).roles);
  });

  app.post('/api/v1/reports/runs', async (req: FastifyRequest<{ Body: any }>) => {
    const query = ReportRunRequestSchema.parse(req.body);
    const runningUser = getCurrentUser(req);
    assertReportConfigurationAvailable(query, undefined, runningUser.roles);
    const scoped = await readScopedFindingsForAnalytics(runningUser);
    return executeReportRun(scoped, query);
  });

  app.post('/api/v1/reports/drill', async (req: FastifyRequest<{ Body: any }>) => {
    const request = ReportDrillRequestSchema.parse(req.body);
    const drillingUser = getCurrentUser(req);
    assertReportConfigurationAvailable(request.query, undefined, drillingUser.roles);
    const scoped = await readScopedFindingsForAnalytics(drillingUser);
    return executeReportDrill(scoped, request, drillingUser.roles);
  });

  app.post('/api/v1/reports/exports', async (req: FastifyRequest<{ Body: any }>, reply) => {
    const exportingUser = getCurrentUser(req);
    const request = ReportExportRequestSchema.parse(req.body);
    assertReportConfigurationAvailable(request.query, request.columns, exportingUser.roles);
    const scoped = await readScopedFindingsForAnalytics(exportingUser);
    const rows = applyCanonicalReportRules(scoped, request.query.rules, request.query.match);
    // A serverless response body is capped (~4.5MB on Vercel) and the function has a wall clock, so
    // an unbounded export fails opaquely in production. Refuse with a count the user can act on
    // rather than truncating: a silently short audit export is worse than no export.
    if (rows.length > REPORT_EXPORT_MAX_ROWS) {
      throw new HttpProblem(
        422,
        'REPORT_EXPORT_TOO_LARGE',
        'Báo cáo quá lớn để xuất',
        `Bộ lọc đang khớp ${rows.length.toLocaleString('vi-VN')} dòng, vượt mức ${REPORT_EXPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng cho một lần xuất. Hãy thu hẹp điều kiện lọc (theo chi nhánh, đoàn kiểm tra hoặc khoảng thời gian) rồi xuất lại.`,
      );
    }
    // Xuất dữ liệu là đường mang hồ sơ ra khỏi hệ thống nhiều nhất trong một thao tác, nên nó phải
    // để lại dấu vết với đúng số dòng và định dạng đã lấy.
    recordUserSecurityEvent(req, exportingUser, {
      type: 'DATA_REPORT_EXPORTED',
      outcome: 'SUCCESS',
      detail: `Xuất báo cáo ${request.format.toUpperCase()} gồm ${rows.length} dòng trong phạm vi dữ liệu được cấp.`,
    });
    // Chỉ để lại dấu vết, không đổi dữ liệu nghiệp vụ nên không ghi lại cả snapshot.
    await flushSecurityEvents();

    const configuration = normalizedReportCatalogConfiguration();
    const configuredFields = configuration.fields;
    const configuredMetrics = configuration.metrics;
    const columns = request.columns.map(key => configuredFields.find(field => field.key === key)!);
    const dateStamp = fileNameDate();
    // ENUM/BOOLEAN keys hold raw codes; every export format shows the human label for them.
    const exportValue = (key: ReportFieldKey, finding: Finding): ReportFieldValue => {
      const field = configuredFields.find(item => item.key === key)!;
      const value = reportFieldAccessors[key](finding);
      return field.valueType === 'ENUM' || field.valueType === 'BOOLEAN' ? reportValueLabel(key, value, finding) : value;
    };

    const run = executeReportRun(scoped, request.query);
    /**
     * Thuộc tính trình bày người dùng đặt trên màn hình đi thẳng vào tệp: đổi tên một cột rồi tải về
     * mà tệp vẫn mang tên cũ thì đúng lại cái lỗi "tệp không giống màn hình" vừa sửa ở phần thiết kế.
     */
    const presentation = request.presentation;
    const metricFormat = (key: ReportMetricKey) => presentation?.metrics?.[key];
    const metricLabel = (key: ReportMetricKey): string => {
      const custom = metricFormat(key)?.label;
      if (custom) return custom;
      const metric = configuredMetrics.find(item => item.key === key)!;
      if (metric.unit === 'MILLION_VND') return `${metric.label} (triệu đồng)`;
      if (metric.unit === 'PERCENT') return `${metric.label} (%)`;
      return metric.label;
    };
    const groupFieldLabel = presentation?.rowLabel
      || configuredFields.find(item => item.key === request.query.groupBy)!.label;
    const ruleValue = (rule: ReportFilterRule): string => {
      if (rule.operator === 'op.is_true' || rule.operator === 'op.is_false') return '';
      const isDateRule = configuredFields.find(item => item.key === rule.key)?.valueType === 'DATE';
      if (rule.operator === 'op.between') return isDateRule ? `${formatFilterBound(rule.from as string | undefined)} đến ${formatFilterBound(rule.to as string | undefined)}` : `${String(rule.from ?? '')} đến ${String(rule.to ?? '')}`;
      if (rule.operator === 'op.in') return (rule.values || []).join(', ');
      // Nhãn của giá trị lọc: lấy từ đúng một hồ sơ có giá trị đó, không quét danh mục của mọi trường.
      if (isDateRule) return rule.value === undefined ? '' : formatDate(String(rule.value));
      const sample = scoped.find(finding => String(reportFieldAccessors[rule.key](finding)) === String(rule.value));
      return sample ? reportValueLabel(rule.key, reportFieldAccessors[rule.key](sample), sample) : String(rule.value ?? '');
    };
    const additiveMetrics = new Set<ReportMetricKey>([
      'metric.finding_count', 'metric.exposure_sum', 'metric.credit_balance_sum', 'metric.collateral_value_sum',
      'metric.quantity_sum', 'metric.overdue_count', 'metric.resolved_count',
    ]);
    const metricUnit = (key: ReportMetricKey) => configuredMetrics.find(item => item.key === key)!.unit;
    const metricCode = (key: ReportMetricKey) => metricNumberFormat(metricUnit(key), metricFormat(key)?.decimals, metricFormat(key)?.suffix);
    const title = presentation?.title?.trim()
      || request.reportName?.trim()
      || (request.section === 'detail' ? 'Danh sách hồ sơ chi tiết' : `Báo cáo theo ${groupFieldLabel}`);

    const pivotAccessor = request.query.pivotBy ? reportFieldAccessors[request.query.pivotBy] : undefined;
    const pivotMetric = run.pivot?.metric;
    const pivotColumnTotals = run.pivot && pivotMetric && pivotAccessor && additiveMetrics.has(pivotMetric)
      ? run.pivot.columns.map(column => calculateReportMetric(rows.filter(finding => String(pivotAccessor(finding) || 'UNASSIGNED') === column.key), pivotMetric))
      : undefined;

    const report: FullReportExport = {
      generatedAt: run.generatedAt,
      generatedBy: exportingUser.fullName,
      scope: describeUserScope(exportingUser),
      matchedCount: run.matchedFindingCount,
      section: request.section,
      filters: request.query.rules.map(rule => {
        const field = configuredFields.find(item => item.key === rule.key)!;
        const operator = REPORT_OPERATOR_CATALOG.find(item => item.key === rule.operator)!;
        const value = ruleValue(rule);
        return `${field.label}: ${operator.label}${value ? ` ${value}` : ''}`;
      }),
      summary: [
        { label: 'Dòng dữ liệu phù hợp', value: run.matchedFindingCount, numFmt: '#,##0' },
        ...request.query.metrics.map(key => ({ label: metricLabel(key), value: run.metricValues[key] || 0, numFmt: metricCode(key) })),
      ],
      title,
      groupLabel: groupFieldLabel,
      groupColumns: [
        { label: groupFieldLabel, kind: 'text' },
        ...request.query.metrics.map(key => ({ label: metricLabel(key), kind: 'number' as const, numFmt: metricCode(key) })),
      ],
      // Số đi ra dưới dạng chuỗi đã định dạng khi người dùng có đặt số lẻ hoặc hậu tố; nếu không thì
      // giữ nguyên kiểu số để Excel còn tính toán được trên đó.
      groupRows: run.groups.map(row => [row.label, ...request.query.metrics.map(key => {
        const value = row.metricValues[key] || 0;
        const format = metricFormat(key);
        return format?.decimals !== undefined || format?.suffix
          ? formatReportMetricValue(value, format)
          : value;
      })]),
      // Excel luôn nhận số thật; số lẻ và hậu tố đi vào mã định dạng ô chứ không vào chuỗi.
      groupValues: run.groups.map(row => [row.label, ...request.query.metrics.map(key => row.metricValues[key] || 0)]),
      groupTones: run.groups.map(row => [
        undefined,
        ...request.query.metrics.map(key => reportHighlightTone(row.metricValues[key] || 0, metricFormat(key)) as ReportExportTone | undefined),
      ]),
      groupTotals: ['Tổng cộng', ...request.query.metrics.map(key => run.metricValues[key] || 0)],
      // Trường ở vùng "Cột" đi vào tệp thay vì bị bỏ rơi. Không có phần này thì mọi thiết kế bảng chéo
      // đều xuất ra đúng một bảng một chiều, và người dùng không có dấu hiệu nào để nhận ra.
      pivot: run.pivot && {
        rowLabel: groupFieldLabel,
        columnLabel: configuredFields.find(item => item.key === run.pivot!.columnField)!.label,
        metricLabel: metricLabel(run.pivot.metric),
        columns: run.pivot.columns.map(column => column.label),
        numFmt: metricCode(run.pivot.metric),
        rows: run.pivot.rows.map(row => ({
          label: row.label,
          values: run.pivot!.columns.map(column => row.values[column.key] || 0),
          total: row.total,
        })),
        ...(pivotColumnTotals && pivotMetric ? { totals: pivotColumnTotals, grandTotal: calculateReportMetric(rows, pivotMetric) } : {}),
      },
      detailColumns: columns.map(column => ({
        label: column.label,
        kind: column.valueType === 'NUMBER' ? 'number' : column.valueType === 'DATE' ? 'date' : column.valueType === 'BOOLEAN' ? 'boolean' : 'text',
        ...(column.valueType === 'NUMBER' ? { numFmt: column.key === 'measure.quantity' ? '#,##0' : '#,##0.0' } : {}),
      })),
      detailRows: rows.map(finding => request.columns.map(key => exportValue(key, finding))),
    };

    const sendFile = (extension: 'csv' | 'html' | 'xlsx', contentType: string) => reply
      .header('content-type', contentType)
      .header('content-disposition', buildAttachmentContentDisposition(reportFileName(title, dateStamp, extension)));

    if (request.format === 'csv') {
      /**
       * CSV chỉ chứa được một bảng, nên nó phải chứa đúng bảng người dùng đang nhìn.
       *
       * Bản cũ luôn đổ dòng thô theo danh sách `columns` cấu hình sẵn: kéo thả thiết kế thế nào thì
       * tệp CSV vẫn y hệt nhau. Nay `section=design` (mặc định) xuất bảng chéo nếu có trường Cột, nếu
       * không thì xuất bảng phân nhóm kèm đúng những chỉ số đã chọn; `section=detail` giữ lại đường
       * xuất dòng chi tiết cho việc đối chiếu hồ sơ.
       */
      const grid = request.section === 'detail'
        ? { columns: report.detailColumns, rows: report.detailRows.map(row => row.map((value, index) => report.detailColumns[index]?.kind === 'date' ? formatDate(value as string | null | undefined) : value)) }
        : report.pivot
          ? {
            columns: [
              { label: report.pivot.rowLabel },
              ...report.pivot.columns.map(label => ({ label })),
              { label: 'Tổng' },
            ],
            rows: report.pivot.rows.map(row => [row.label, ...row.values, row.total]),
          }
          : { columns: report.groupColumns, rows: report.groupRows };
      const header = grid.columns.map(column => csvCell(column.label)).join(',');
      const csvRows = grid.rows.map(row => row.map(csvCell).join(','));
      const csv = `\uFEFF${[header, ...csvRows].join('\r\n')}`;
      return sendFile('csv', 'text/csv; charset=utf-8').send(csv);
    }

    if (request.format === 'html') {
      return sendFile('html', 'text/html; charset=utf-8').send(renderReportHtml(report));
    }

    return sendFile('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await renderReportXlsx(report));
  });

  /** Ứng dụng trên máy đã xuất tệp từ dữ liệu trên máy; web chỉ ghi nhật ký, nhận sau khi có mạng. */
  app.post('/api/v1/reports/exports/log', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const user = getCurrentUser(req);
    const body = ReportExportLogSchema.parse(req.body);
    const idempotency = req.headers['idempotency-key'] ? await idempotencyContext<{ logged: true }>(req, user, body) : undefined;
    if (idempotency?.replay) return reply.code(204).send();
    recordUserSecurityEvent(req, user, {
      type: 'DATA_REPORT_EXPORTED',
      outcome: 'SUCCESS',
      detail: `Xuất báo cáo ${body.format.toUpperCase()} trên máy gồm ${body.rowCount} dòng (dữ liệu tính đến ${formatDateTime(body.takenAt)}, xuất lúc ${formatDateTime(body.exportedAt)}).`,
    });
    await flushSecurityEvents();
    // Ghi nhật ký trước rồi mới nhớ khóa: hỏng giữa chừng thì thừa một dòng, không mất dòng nào.
    if (idempotency) await rememberIdempotentResponse(idempotency, { logged: true }, 204);
    return reply.code(204).send();
  });

  app.get('/api/v1/reports/summary', async (req: FastifyRequest<{ Querystring: any }>) => {
    const filters = ReportFilterSchema.parse(req.query);
    const scoped = applyReportFilters(await readScopedFindingsForAnalytics(getCurrentUser(req)), filters);
    const breakdown = (keyOf: (finding: Finding) => string, labelOf: (finding: Finding) => string) => {
      const groups = new Map<string, Finding[]>();
      for (const finding of scoped) {
        const key = keyOf(finding);
        const group = groups.get(key);
        if (group) group.push(finding);
        else groups.set(key, [finding]);
      }
      return [...groups.entries()].map(([key, items]) => ({
        key,
        label: labelOf(items[0]),
        customerCount: uniqueCustomerCount(items),
        findingCount: items.length,
        exposureAmount: items.reduce((sum, item) => sum + item.exposureAmount, 0),
      })).sort((a, b) => b.findingCount - a.findingCount || a.label.localeCompare(b.label));
    };
    const summary: ReportSummary = {
      generatedAt: new Date().toISOString(),
      totalCustomers: uniqueCustomerCount(scoped),
      totalFindings: scoped.length,
      totalExposure: scoped.reduce((sum, finding) => sum + finding.exposureAmount, 0),
      byBranch: breakdown(finding => finding.branchCode, finding => `${finding.branchCode} · ${finding.branchName}`)
        .map(row => ({ ...row, branchCode: row.key })),
      byDepartment: breakdown(finding => `${finding.branchCode}:${finding.department || 'UNASSIGNED'}`, finding => finding.department || 'Chưa phân phòng')
        .map(row => ({ ...row, department: row.label })),
      byStatus: breakdown(finding => finding.workflowStatus, finding => workflowStatusLabels[finding.workflowStatus])
        .map(row => ({ ...row, workflowStatus: row.key })),
    };
    return summary;
  });

  app.get('/api/v1/reports/findings.csv', async (req: FastifyRequest<{ Querystring: any }>, reply) => {
    const exportingUser = getCurrentUser(req);
    const filters = ReportFilterSchema.parse(req.query);
    const scoped = applyReportFilters(await readScopedFindingsForAnalytics(exportingUser), filters);
    // Cùng trần với POST /reports/exports, và cùng lý do: thân phản hồi của hàm serverless bị cắt ở
    // khoảng 4,5 MB, nên một lần xuất không giới hạn sẽ hỏng mà không có thông báo nào cho người dùng
    //: họ bấm nút, chờ, rồi không có gì xảy ra. Từ chối kèm con số vẫn hơn im lặng hỏng.
    if (scoped.length > REPORT_EXPORT_MAX_ROWS) {
      throw new HttpProblem(
        422,
        'REPORT_EXPORT_TOO_LARGE',
        'Báo cáo quá lớn để xuất',
        `Bộ lọc đang khớp ${scoped.length.toLocaleString('vi-VN')} dòng, vượt mức ${REPORT_EXPORT_MAX_ROWS.toLocaleString('vi-VN')} dòng cho một lần xuất. Hãy thu hẹp điều kiện lọc (theo chi nhánh, phòng hoặc khoảng thời gian) rồi xuất lại.`,
      );
    }
    recordUserSecurityEvent(req, exportingUser, {
      type: 'DATA_REPORT_EXPORTED',
      outcome: 'SUCCESS',
      detail: `Xuất CSV danh sách hồ sơ gồm ${scoped.length} dòng trong phạm vi dữ liệu được cấp.`,
    });
    await flushSecurityEvents();
    // Mỗi cột gắn với trường báo cáo tương ứng; cột nào trường đó bị ẩn với vai trò này hoặc bị tắt xuất thì bỏ.
    const exportable = reportFieldKeysOfferedTo(exportingUser.roles, 'export');
    const allLegacyColumns: Array<{ label: string; field: ReportFieldKey; value: (item: Finding) => unknown }> = [
      { label: 'CIF', field: 'dimension.cif', value: item => item.cif },
      { label: 'Tên khách hàng', field: 'dimension.customer', value: item => item.customerName },
      { label: 'Cụm', field: 'dimension.cluster', value: item => item.clusterName },
      { label: 'Chi nhánh', field: 'dimension.branch', value: item => item.branchName },
      { label: 'Phòng', field: 'dimension.department', value: item => item.department },
      { label: 'Mã chi nhánh', field: 'dimension.branch', value: item => item.branchCode },
      { label: 'Cán bộ', field: 'dimension.officer', value: item => item.officerName },
      { label: 'Mã lỗi', field: 'dimension.error_code', value: item => item.errorCode },
      { label: 'Tiêu đề lỗi', field: 'dimension.error_code', value: item => item.errorTitle },
      { label: 'Chi tiết lỗi', field: 'dimension.error_code', value: item => item.description },
      { label: 'Trạng thái', field: 'dimension.workflow_status', value: item => item.workflowStatus },
      { label: 'Dư nợ', field: 'measure.credit_balance', value: item => item.creditBalance },
      { label: 'Giá trị ảnh hưởng', field: 'measure.exposure', value: item => item.exposureAmount },
    ];
    const legacyColumns = allLegacyColumns.filter(column => exportable.has(column.field));
    const header = legacyColumns.map(column => column.label).join(',');
    const rows = scoped.map(item => legacyColumns.map(column => column.value(item)));
    const csv = `\uFEFF${header}\r\n${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}`;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-bgs-findings-${fileNameDate()}.csv"`)
      .send(csv);
  });
}
