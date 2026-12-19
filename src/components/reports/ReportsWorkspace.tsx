import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Bookmark, ChevronDown, Columns3, FileBarChart, FileDown, FileSpreadsheet, FileText, Filter, Play, Plus, RefreshCw, Rows3, Save, Sigma, Sliders, Trash2, X } from 'lucide-react';
import {
  ReportCatalog, ReportDefinition, ReportDrillResult, ReportFieldDefinition, ReportFieldKey, ReportFilterRule,
  ReportMetricDefinition, ReportMetricKey, ReportPreset, ReportRunRequest, ReportRunRequestSchema, ReportRunResult,
  DashboardDefinition, REPORT_PRESETS, UserRole,
  ReportPresentationOptions, emptyPresentationOptions, formatReportMetricValue, reportHighlightTone,
} from '../../../shared/contracts';
import { ReportPropertiesPanel } from './ReportPropertiesPanel';
import { ReportFieldChips } from './ReportFieldChips';
import { api } from '../../services/api';
import { DateInput } from '../common/DateInput';
import { formatDate, formatFilterBound } from '../../../shared/date-format';

const ReportCrosstab = lazy(async () => {
  const module = await import('./ReportVisualizations');
  return { default: module.ReportCrosstab };
});

const ReportChart = lazy(async () => {
  const module = await import('./ReportVisualizations');
  return { default: module.ReportChart };
});

const CONTROL_CLASS = 'min-h-11 w-full rounded-xl border border-rule bg-white px-3 py-2.5 text-sm font-medium text-slate-800 outline-none transition placeholder:text-slate-500 focus:border-brand-500 focus:ring-2 focus:ring-teal-100';
const ZONE_SELECT_CLASS = 'min-h-9 w-full rounded-lg border border-rule bg-white px-2 text-xs font-bold text-slate-700 outline-none focus:border-brand-500';
/** The builder re-runs itself; this is the quiet window after the last edit before it does. */
const DRILL_PAGE_SIZE = 25;
const FALLBACK_QUERY: ReportRunRequest = {
  rules: [], match: 'ALL', groupBy: 'dimension.branch',
  metrics: ['metric.customer_count', 'metric.finding_count', 'metric.exposure_sum'], limit: 25,
};
const SHAREABLE_ROLES: Array<{ key: UserRole; label: string }> = [
  { key: 'SUPERVISOR', label: 'Giám sát' }, { key: 'INTERNAL_APPROVER', label: 'Phê duyệt Hội sở' },
  { key: 'INTERNAL_OFFICER', label: 'Cán bộ Hội sở' }, { key: 'BRANCH_CONTROLLER', label: 'Kiểm soát CN' },
  { key: 'BRANCH_LEADER', label: 'Lãnh đạo CN' }, { key: 'BRANCH_INPUT', label: 'Cán bộ CN' }, { key: 'VIEWER', label: 'Người xem' },
];

const LAST_REPORT_KEY = 'audit-bgs.reports.last';
const readLastReport = (): string | null => {
  try { return window.localStorage.getItem(LAST_REPORT_KEY); } catch { return null; }
};
const rememberLastReport = (id: string): void => {
  try { window.localStorage.setItem(LAST_REPORT_KEY, id); } catch { /* trình duyệt chặn lưu trữ: lần sau mở báo cáo mặc định */ }
};

type Presentation = 'table' | 'pivot' | 'chart';
type ChartType = 'bar' | 'line' | 'pie';
type ZoneName = 'rows' | 'columns' | 'values' | 'filters';
type DragPayload = { kind: 'field'; key: ReportFieldKey } | { kind: 'metric'; key: ReportMetricKey };
type DrillTarget = { rowKey?: string; columnKey?: string; page: number };

export const ReportsWorkspace: React.FC = () => {
  const [catalog, setCatalog] = useState<ReportCatalog | null>(null);
  const [result, setResult] = useState<ReportRunResult | null>(null);
  const [definitions, setDefinitions] = useState<ReportDefinition[]>([]);
  const [dashboards, setDashboards] = useState<DashboardDefinition[]>([]);
  // One query drives the whole screen: every control writes here and the run is issued automatically,
  // so there is no hidden "edited but not applied" state for the user to reason about.
  const [query, setQuery] = useState<ReportRunRequest>(FALLBACK_QUERY);
  const [selectedColumns, setSelectedColumns] = useState<ReportFieldKey[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [openRuleIndex, setOpenRuleIndex] = useState<number | null>(null);
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [reportName, setReportName] = useState('');
  const [reportSharedRoles, setReportSharedRoles] = useState<UserRole[]>([]);
  const [copySourceId, setCopySourceId] = useState<string | undefined>();
  const [selectedDashboardId, setSelectedDashboardId] = useState('');
  /** Click vào một chiều sẽ đưa nó vào Cột theo mặc định; người dùng có thể đổi đích ngay tại palette. */
  // "Nâng cao" giữ bảng chéo và cột xuất; mở sẵn khi báo cáo đang dùng bảng chéo để không giấu thứ đang áp dụng.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [clickZone, setClickZone] = useState<'rows' | 'columns' | 'filters'>('rows');
  const [showDashboardForm, setShowDashboardForm] = useState(false);
  const [dashboardName, setDashboardName] = useState('');
  const [dashboardReportIds, setDashboardReportIds] = useState<string[]>([]);
  const [dashboardSharedRoles, setDashboardSharedRoles] = useState<UserRole[]>([]);
  const [dashboardMode, setDashboardMode] = useState<'design' | 'preview'>('design');
  const [error, setError] = useState<string | null>(null);
  const [invalidQueryHint, setInvalidQueryHint] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<'csv' | 'html' | 'xlsx' | null>(null);
  const [viewPresentation, setViewPresentation] = useState<Presentation>('table');
  const [chartType, setChartType] = useState<ChartType>('bar');
  /**
   * Màn hình có hai chế độ, không phải một trang cuộn dài.
   *
   * Trước đây khung thiết kế luôn nằm nguyên trên đầu, nên bấm "Xem báo cáo" xong vẫn phải cuộn qua
   * danh mục dữ liệu, bốn vùng kéo thả, bộ lọc và cột xuất mới thấy kết quả — thứ vừa yêu cầu lại
   * là thứ khuất nhất. Chạy xong thì chuyển hẳn sang `result`; nút "Thiết kế" đưa quay lại.
   */
  const [viewMode, setViewMode] = useState<'design' | 'result'>('result');
  const [definitionsLoaded, setDefinitionsLoaded] = useState(false);
  const exportMenuRef = useRef<HTMLDetailsElement>(null);
  const autoRan = useRef(false);
  /** Panel Thuộc tính bên phải; mặc định đóng để canvas rộng khi mới vào. */
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  /** Tên cột, số lẻ, hậu tố và ngưỡng tô màu — áp cho cả màn hình lẫn tệp xuất. */
  const [presentation, setPresentation] = useState<ReportPresentationOptions>(emptyPresentationOptions);
  /** Xuất bảng đang nhìn thấy, hay xuất dòng chi tiết đứng sau nó. */
  const [exportSection, setExportSection] = useState<'design' | 'detail'>('design');
  const [drillTarget, setDrillTarget] = useState<DrillTarget | null>(null);
  const [drillResult, setDrillResult] = useState<ReportDrillResult | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const mountedRef = useRef(true);
  const queryRef = useRef(query);
  const selectedColumnsRef = useRef(selectedColumns);
  queryRef.current = query;
  selectedColumnsRef.current = selectedColumns;

  const fieldsByKey = useMemo(() => new Map(catalog?.fields.map(field => [field.key, field]) || []), [catalog]);
  const metricsByKey = useMemo(() => new Map(catalog?.metrics.map(metric => [metric.key, metric]) || []), [catalog]);
  const operatorsByKey = useMemo(() => new Map(catalog?.operators.map(operator => [operator.key, operator]) || []), [catalog]);
  const groupFields = useMemo(() => catalog?.fields.filter(field => field.groupable) || [], [catalog]);
  const activeMetrics = useMemo(() => catalog?.metrics || [], [catalog]);
  const filterFields = useMemo(() => catalog?.fields.filter(field => field.filterable !== false) || [], [catalog]);
  const exportableFields = useMemo(() => catalog?.fields.filter(field => field.exportable) || [], [catalog]);
  const filterableCatalog = useMemo(() => catalog ? { ...catalog, fields: filterFields } : null, [catalog, filterFields]);
  const availablePresets = useMemo(() => catalog ? REPORT_PRESETS.filter(item => presetIsUsable(item, catalog)) : [], [catalog]);
  useEffect(() => { if (query.pivotBy) setAdvancedOpen(true); }, [query.pivotBy]);
  useEffect(() => { if (!advancedOpen) setClickZone(zone => zone === 'columns' ? 'rows' : zone); }, [advancedOpen]);
  const standardDefinitions = useMemo(() => definitions.filter(item => item.isStandard), [definitions]);
  const personalDefinitions = useMemo(() => definitions.filter(item => !item.isStandard), [definitions]);
  const selectedDashboard = useMemo(() => dashboards.find(item => item.id === selectedDashboardId), [dashboards, selectedDashboardId]);

  const loadCatalog = async () => {
    try {
      const loaded = await api.getReportCatalog();
      if (!mountedRef.current) return;
      setCatalog(loaded);
      setQuery(normalizeQueryForCatalog(FALLBACK_QUERY, loaded));
      setSelectedColumns(defaultExportColumns(loaded));
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : 'Không thể tải dữ liệu báo cáo.');
    }
  };

  const loadDefinitions = async () => {
    try {
      const loaded = await api.getReportDefinitions();
      if (mountedRef.current) setDefinitions(loaded);
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : 'Không thể tải mẫu báo cáo.');
    } finally {
      if (mountedRef.current) setDefinitionsLoaded(true);
    }
  };
  const loadDashboards = async () => {
    try {
      const loaded = await api.getDashboardDefinitions();
      if (mountedRef.current) setDashboards(loaded);
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : 'Không thể tải bảng điều khiển.');
    }
  };

  // Report runs are not cancellable server-side, so a slower earlier response must not overwrite a
  // newer one; only the most recently issued run is allowed to publish its result.
  const runSequence = useRef(0);
  const runReport = async (candidate: ReportRunRequest = queryRef.current) => {
    const parsed = ReportRunRequestSchema.safeParse(candidate);
    if (!parsed.success) {
      setInvalidQueryHint(parsed.error.issues[0]?.message || 'Điều kiện lọc chưa hợp lệ.');
      setViewMode('design');
      return;
    }
    setInvalidQueryHint(null);
    const sequence = runSequence.current + 1;
    runSequence.current = sequence;
    setBusy(true);
    setError(null);
    try {
      const outcome = await api.runReport(parsed.data);
      if (sequence !== runSequence.current) return;
      setResult(outcome);
      // Chạy xong thì đưa kết quả ra trước mặt, đó là thứ vừa được yêu cầu.
      setViewMode('result');
    } catch (reason) {
      if (sequence !== runSequence.current) return;
      setError(reason instanceof Error ? reason.message : 'Không thể tạo báo cáo.');
      setResult(null);
      setViewMode('design');
    } finally {
      if (sequence === runSequence.current) setBusy(false);
    }
  };

  useEffect(() => () => { mountedRef.current = false; }, []);
  useEffect(() => { void loadCatalog(); void loadDefinitions(); void loadDashboards(); }, []);

  /** Vào màn hình là thấy số liệu: chạy báo cáo xem lần cuối, hoặc mẫu đầu tiên nếu chưa có. */
  useEffect(() => {
    if (!catalog || !definitionsLoaded || autoRan.current) return;
    autoRan.current = true;
    const remembered = readLastReport();
    const known = remembered !== null && (availablePresets.some(item => item.id === remembered) || definitions.some(item => item.id === remembered));
    const first = known ? remembered : availablePresets[0]?.id;
    if (first) applyTemplate(first);
  }, [catalog, definitionsLoaded]);

  /**
   * Báo cáo chỉ chạy khi được yêu cầu, không tự chạy sau mỗi lần chạm vào thiết kế.
   *
   * Bản cũ đặt hẹn giờ chạy lại mỗi khi `query` đổi: kéo một trường, đổi một chỉ số, gõ dở một điều
   * kiện lọc — mỗi thao tác là một truy vấn nữa gửi đi, trong khi người dùng còn đang dựng dở. Đó
   * cũng không phải cách một công cụ báo cáo làm việc: dựng xong rồi mới bấm chạy.
   *
   * Chỉ giữ lại phần báo điều kiện chưa hợp lệ, để nút chạy nói được lý do nó đang bị chặn.
   */
  useEffect(() => {
    if (!catalog) return;
    const parsed = ReportRunRequestSchema.safeParse(query);
    setInvalidQueryHint(parsed.success ? null : parsed.error.issues[0]?.message || 'Điều kiện lọc chưa hợp lệ.');
  }, [query, catalog]);

  // A crosstab needs a column field; dropping that field must not strand the user on an empty tab.
  useEffect(() => { if (viewPresentation === 'pivot' && !query.pivotBy) setViewPresentation('table'); }, [viewPresentation, query.pivotBy]);

  useEffect(() => {
    if (!drillTarget) { setDrillResult(null); return; }
    const parsed = ReportRunRequestSchema.safeParse(queryRef.current);
    if (!parsed.success) return;
    let active = true;
    setDrillLoading(true);
    void api.drillReport({ query: parsed.data, rowKey: drillTarget.rowKey, columnKey: drillTarget.columnKey, page: drillTarget.page, pageSize: DRILL_PAGE_SIZE })
      .then(outcome => { if (active) setDrillResult(outcome); })
      .catch(reason => { if (active) { setDrillResult(null); setError(reason instanceof Error ? reason.message : 'Không thể xem chi tiết hồ sơ.'); } })
      .finally(() => { if (active) setDrillLoading(false); });
    return () => { active = false; };
  }, [drillTarget]);

  useEffect(() => {
    if (!drillTarget) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setDrillTarget(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drillTarget]);

  const setGroupBy = (key: ReportFieldKey) => setQuery(current => ({ ...current, groupBy: key, pivotBy: current.pivotBy === key ? undefined : current.pivotBy }));
  const setPivotBy = (key?: ReportFieldKey) => setQuery(current => key === current.groupBy
    ? current
    : { ...current, pivotBy: key });
  const addMetric = (key: ReportMetricKey) => setQuery(current => current.metrics.includes(key) ? current : ({ ...current, metrics: [...current.metrics, key] }));
  const removeMetric = (key: ReportMetricKey) => setQuery(current => current.metrics.length > 1
    ? { ...current, metrics: current.metrics.filter(item => item !== key), sort: current.sort?.key === key ? undefined : current.sort }
    : current);

  const assignField = (key: ReportFieldKey, zone: 'rows' | 'columns' | 'filters') => {
    if (zone === 'rows') setGroupBy(key);
    else if (zone === 'columns') setPivotBy(key);
    else addRule(key);
  };

  const addRule = (key?: ReportFieldKey) => {
    const field = filterFields.find(item => item.key === key) || filterFields.find(item => item.key === 'dimension.branch') || filterFields[0];
    if (!field) return;
    setOpenRuleIndex(queryRef.current.rules.length);
    setQuery(current => ({ ...current, rules: [...current.rules, { key: field.key, operator: field.operators[0] }] }));
  };
  const replaceRule = (index: number, rule: ReportFilterRule) => setQuery(current => ({ ...current, rules: current.rules.map((item, itemIndex) => itemIndex === index ? rule : item) }));
  const removeRule = (index: number) => {
    setOpenRuleIndex(null);
    setQuery(current => ({ ...current, rules: current.rules.filter((_, itemIndex) => itemIndex !== index) }));
  };

  const toggleSort = (key: ReportMetricKey) => setQuery(current => ({
    ...current,
    sort: current.sort?.key === key && current.sort.direction === 'desc' ? { key, direction: 'asc' } : { key, direction: 'desc' },
  }));

  /** The zone a field lands in decides what it means; the catalogue on the left never holds state. */
  const dropInto = (zone: ZoneName, payload: DragPayload) => {
    if (payload.kind === 'metric') { if (zone === 'values') addMetric(payload.key); return; }
    if (zone === 'rows') setGroupBy(payload.key);
    else if (zone === 'columns') setPivotBy(payload.key);
    else if (zone === 'filters') addRule(payload.key);
  };

  const resetBuilder = () => {
    if (!catalog) return;
    setSelectedTemplateId('');
    setQuery(normalizeQueryForCatalog(FALLBACK_QUERY, catalog));
    setSelectedColumns(defaultExportColumns(catalog));
    setPresentation(emptyPresentationOptions());
    setViewPresentation('table');
    setOpenRuleIndex(null);
    setNotice(null);
  };

  /**
   * Mở một mẫu là chạy nó luôn, giống bấm vào một báo cáo có sẵn trong danh mục: người dùng chọn
   * mẫu để xem kết quả, không phải để ngắm lại cấu hình của mẫu.
   */
  const applyTemplate = (id: string) => {
    setSelectedTemplateId(id);
    setOpenRuleIndex(null);
    if (!id || !catalog) { resetBuilder(); return; }
    rememberLastReport(id);
    const preset = REPORT_PRESETS.find(item => item.id === id);
    if (preset) {
      const nextQuery = normalizeQueryForCatalog(preset.query, catalog);
      setQuery(nextQuery);
      setSelectedColumns(defaultExportColumns(catalog));
      setViewPresentation(preset.presentation);
      setPresentation(emptyPresentationOptions());
      if (preset.chartType) setChartType(preset.chartType);
      setNotice(`Đang xem mẫu dựng sẵn "${preset.name}".`);
      void runReport(nextQuery);
      return;
    }
    const definition = definitions.find(item => item.id === id);
    if (!definition) return;
    const allowedColumns = new Set(catalog.fields.filter(field => field.exportable).map(field => field.key));
    const definitionColumns = (definition.exportColumns || []).filter(key => allowedColumns.has(key));
    const nextQuery = normalizeQueryForCatalog(definition.query || legacyDefinitionToQuery(definition), catalog);
    setQuery(nextQuery);
    setSelectedColumns(definitionColumns.length ? definitionColumns : defaultExportColumns(catalog));
    setPresentation(definition.presentation || emptyPresentationOptions());
    setNotice(`Đang xem mẫu "${definition.name}".`);
    void runReport(nextQuery);
  };

  const saveDefinition = async () => {
    const parsed = ReportRunRequestSchema.safeParse(query);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message || 'Điều kiện lọc chưa hợp lệ.'); return; }
    if (reportName.trim().length < 3) { setError('Tên mẫu cần ít nhất 3 ký tự.'); return; }
    if (!selectedColumns.length) { setError('Chọn ít nhất một cột trong "Cột xuất" trước khi lưu mẫu.'); return; }
    try {
      setSaving(true); setError(null);
      const definition = await api.createReportDefinition({ name: reportName.trim(), filters: {}, columns: [], query: parsed.data, exportColumns: selectedColumns, presentation, visibility: reportSharedRoles.length ? 'ROLE_SHARED' : 'PRIVATE', sharedWithRoles: reportSharedRoles, sourceReportDefinitionId: copySourceId });
      setDefinitions(current => [definition, ...current.filter(item => item.id !== definition.id)]);
      setSelectedTemplateId(definition.id); setReportName(''); setReportSharedRoles([]); setCopySourceId(undefined); setShowSaveForm(false);
      setNotice(`Đã lưu mẫu "${definition.name}".`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Không thể lưu mẫu báo cáo.'); }
    finally { setSaving(false); }
  };

  const prepareCopy = () => {
    const preset = REPORT_PRESETS.find(item => item.id === selectedTemplateId);
    const definition = definitions.find(item => item.id === selectedTemplateId);
    const sourceName = preset?.name || definition?.name;
    if (!sourceName) return;
    setReportName(`Bản sao ${sourceName}`); setReportSharedRoles([]); setCopySourceId(definition?.id); setShowSaveForm(true);
    setNotice(`Đang tạo bản sao từ "${sourceName}".`);
  };

  const createDashboard = async () => {
    if (dashboardName.trim().length < 3) { setError('Tên bảng điều khiển cần ít nhất 3 ký tự.'); return; }
    if (!dashboardReportIds.length) { setError('Chọn ít nhất một báo cáo cho bảng điều khiển.'); return; }
    try {
      setSaving(true); setError(null);
      const dashboard = await api.createDashboardDefinition({ name: dashboardName.trim(), reportDefinitionIds: dashboardReportIds, visibility: dashboardSharedRoles.length ? 'ROLE_SHARED' : 'PRIVATE', sharedWithRoles: dashboardSharedRoles });
      setDashboards(current => [dashboard, ...current.filter(item => item.id !== dashboard.id)]);
       setSelectedDashboardId(dashboard.id); setDashboardMode('preview'); setDashboardName(''); setDashboardReportIds([]); setDashboardSharedRoles([]); setShowDashboardForm(false);
      setNotice(`Đã lưu bảng điều khiển "${dashboard.name}".`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Không thể lưu bảng điều khiển.'); }
    finally { setSaving(false); }
  };

  const exportReport = async (format: 'csv' | 'html' | 'xlsx') => {
    const columns = selectedColumnsRef.current;
    if (!columns.length) { setError('Chọn ít nhất một cột trong "Cột xuất" trước khi tải báo cáo.'); return; }
    exportMenuRef.current?.removeAttribute('open');
    try {
      setExporting(format); setError(null);
      // `section` đi cùng yêu cầu: máy chủ dựng tệp theo đúng thiết kế đang hiển thị, hoặc theo dòng
      // chi tiết khi người dùng chọn vậy. Thiếu nó thì mọi thiết kế đều cho ra cùng một tệp.
      // Tên mẫu đang xem đi cùng yêu cầu để tệp mang đúng tên báo cáo; tiêu đề người dùng tự đặt vẫn được ưu tiên.
      const openedName = REPORT_PRESETS.find(item => item.id === selectedTemplateId)?.name
        ?? definitions.find(item => item.id === selectedTemplateId)?.name;
      const request = { query: queryRef.current, columns, section: exportSection, presentation, ...(openedName ? { reportName: openedName } : {}) };
      setNotice(`Đang gửi yêu cầu xuất ${format.toUpperCase()}...`);
      if (format === 'html') await api.downloadReportHtml(request);
      else if (format === 'xlsx') await api.downloadReportXlsx(request);
      else await api.downloadReportCsv(request);
      setNotice(`Đã tạo báo cáo ${format.toUpperCase()}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Không thể xuất báo cáo.'); }
    finally { setExporting(null); }
  };

  const groupLabel = fieldsByKey.get(query.groupBy)?.label || 'Nhóm';
  /**
   * Một class lưới duy nhất cho bốn tổ hợp đóng/mở của hai panel. Ghép hai class `grid-cols` rồi
   * trông chờ cái sau đè cái trước là đặt cược vào thứ tự khai báo trong stylesheet — Tailwind sinh
   * theo thứ tự nào là chuyện của nó, không phải theo thứ tự chuỗi mình viết.
   */
  const authoringColumns = propertiesOpen ? 'lg:grid-cols-[minmax(0,1fr)_16rem]' : 'lg:grid-cols-[minmax(0,1fr)_3rem]';
  /** Tên mẫu đang mở, hiện cạnh tiêu đề để biết mình đang đứng ở báo cáo nào. */
  const activeTemplateName = selectedTemplateId
    ? REPORT_PRESETS.find(item => item.id === selectedTemplateId)?.name
      ?? definitions.find(item => item.id === selectedTemplateId)?.name
      ?? 'Báo cáo tuỳ chỉnh'
    : 'Báo cáo tổng hợp';

  return <section className="space-y-5" data-testid="reports-workspace">
    {/* Page header on the canvas rather than a coloured slab: the three export buttons carried
        equal weight before, so nothing said which one people actually reach for. */}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule pb-3">
      <h2 className="flex shrink-0 items-center gap-2 text-base font-black tracking-tight text-slate-900"><FileBarChart className="h-4.5 w-4.5 text-brand-500" />Báo cáo</h2>
      <span className="min-w-0 truncate text-xs font-semibold text-slate-500">{activeTemplateName}</span>

      <div role="tablist" aria-label="Chế độ màn hình báo cáo" className="ml-auto flex shrink-0 gap-1 rounded-xl bg-slate-100 p-1">
        <button type="button" role="tab" aria-selected={viewMode === 'result'} onClick={() => setViewMode('result')} className={`min-h-8 rounded-lg px-3 text-xs font-bold transition-colors ${viewMode === 'result' ? 'bg-white text-brand-700 shadow-panel' : 'text-slate-500 hover:text-slate-800'}`}>Kết quả</button>
        <button type="button" role="tab" aria-selected={viewMode === 'design'} onClick={() => setViewMode('design')} className={`min-h-8 rounded-lg px-3 text-xs font-bold transition-colors ${viewMode === 'design' ? 'bg-white text-brand-700 shadow-panel' : 'text-slate-500 hover:text-slate-800'}`}>Tự thiết kế</button>
      </div>

      <button type="button" onClick={() => void runReport()} disabled={!catalog || busy || Boolean(invalidQueryHint)} title={invalidQueryHint || 'Chạy báo cáo'} className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-brand-500 px-3.5 text-xs font-bold text-white shadow-raised transition-colors hover:bg-brand-600 disabled:opacity-50">
        {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}Chạy báo cáo
      </button>

      <details ref={exportMenuRef} className="relative shrink-0">
        <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-xl border border-rule bg-white px-3 text-xs font-bold text-slate-700 shadow-panel hover:border-brand-300 hover:text-brand-600">Xuất báo cáo<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /></summary>
        <div className="z-20 mt-1 rounded-xl border border-rule bg-white p-3 shadow-raised max-xl:fixed max-xl:inset-x-4 max-xl:mx-auto max-xl:max-w-sm xl:absolute xl:right-0 xl:w-64">
          <fieldset className="mb-2 space-y-1">
            <legend className="mb-1 text-xs font-black text-slate-500">Nội dung tệp</legend>
            <label className="flex min-h-9 items-center gap-2 text-xs font-semibold text-slate-700"><input type="radio" name="export-section" checked={exportSection === 'design'} onChange={() => setExportSection('design')} />Theo bảng đang xem</label>
            <label className="flex min-h-9 items-center gap-2 text-xs font-semibold text-slate-700"><input type="radio" name="export-section" checked={exportSection === 'detail'} onChange={() => setExportSection('detail')} />Dòng chi tiết từng hồ sơ</label>
          </fieldset>
          <button type="button" disabled={exporting === 'xlsx'} onClick={() => { void exportReport('xlsx'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">{exporting === 'xlsx' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}Xuất Excel</button>
          <button type="button" disabled={exporting === 'csv'} onClick={() => { void exportReport('csv'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">{exporting === 'csv' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}Xuất CSV</button>
          <button type="button" disabled={exporting === 'html'} onClick={() => { void exportReport('html'); }} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">{exporting === 'html' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}Xuất HTML</button>
        </div>
      </details>
    </div>

    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800">
      <span className="min-w-0 flex-1">{error}</span>
      <button type="button" onClick={() => void runReport()} disabled={!catalog || busy || Boolean(invalidQueryHint)} className="min-h-9 shrink-0 rounded-lg border border-red-300 bg-white px-3 text-xs font-black text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50">Thử lại báo cáo</button>
    </div>}
    {notice && <div role="status" className="rounded-xl border border-brand-200 bg-brand-50 p-3 text-xs font-semibold text-brand-600">{notice}</div>}

    <section aria-labelledby="report-picker-title" data-testid="report-picker" className="space-y-2">
      <h3 id="report-picker-title" className="text-sm font-black text-slate-800">Mẫu báo cáo</h3>
      <div data-testid="report-preset-list" className="flex snap-x gap-2 overflow-x-auto pb-1 sm:grid sm:grid-cols-2 sm:overflow-visible xl:grid-cols-4">
        {availablePresets.map(preset => <button
          key={preset.id}
          type="button"
          aria-pressed={selectedTemplateId === preset.id}
          onClick={() => applyTemplate(preset.id)}
          className={`min-h-11 w-64 shrink-0 snap-start rounded-xl border p-3 text-left transition-colors sm:w-auto ${selectedTemplateId === preset.id ? 'border-brand-500 bg-brand-50' : 'border-rule bg-white hover:border-brand-300'}`}
        ><span className="block text-xs font-bold text-slate-900">{preset.name}</span><span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{preset.description}</span></button>)}
      </div>
      {standardDefinitions.length > 0 && <div className="space-y-1.5" data-testid="report-standard-list">
        <h4 className="text-xs font-black text-slate-500">Báo cáo chuẩn</h4>
        <div className="flex flex-wrap gap-2">{standardDefinitions.map(definition => <button
          key={definition.id}
          type="button"
          aria-pressed={selectedTemplateId === definition.id}
          onClick={() => applyTemplate(definition.id)}
          title={definition.description}
          className={`min-h-10 rounded-xl border px-3 text-xs font-bold ${selectedTemplateId === definition.id ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-rule bg-white text-slate-700 hover:border-brand-300'}`}
        >{definition.name}</button>)}</div>
      </div>}
      {personalDefinitions.length > 0 && <div className="space-y-1.5" data-testid="report-saved-list">
        <h4 className="text-xs font-black text-slate-500">Báo cáo đã lưu</h4>
        <div className="flex flex-wrap gap-2">{personalDefinitions.map(definition => <button
          key={definition.id}
          type="button"
          aria-pressed={selectedTemplateId === definition.id}
          onClick={() => applyTemplate(definition.id)}
          className={`min-h-10 rounded-xl border px-3 text-xs font-bold ${selectedTemplateId === definition.id ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-rule bg-white text-slate-700 hover:border-brand-300'}`}
        >{definition.name}{definition.visibility === 'ROLE_SHARED' && <span className="ml-1.5 rounded bg-slate-100 px-1.5 text-xs font-semibold text-slate-600">chia sẻ</span>}</button>)}</div>
      </div>}
    </section>

    {viewMode === 'design' && <div data-testid="cognos-authoring-workspace" className={`overflow-hidden rounded-2xl border border-rule bg-white shadow-panel lg:grid ${authoringColumns}`}>
      <div data-testid="report-canvas" className="min-w-0 p-4 sm:p-5">
        <div className="grid gap-3 lg:grid-cols-[minmax(220px,1fr)_auto] lg:items-end">
          <p className="text-xs font-semibold text-slate-600">Đang chỉnh: <strong className="text-slate-900">{activeTemplateName}</strong>. Chọn trường bên dưới rồi bấm "Chạy báo cáo".</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setCopySourceId(undefined); setShowSaveForm(current => !current); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-rule px-3 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50"><Bookmark className="h-4 w-4" />Lưu cách xem</button>
            {selectedTemplateId && <button type="button" onClick={prepareCopy} className="min-h-11 rounded-xl border border-rule px-3 text-xs font-bold text-slate-600 hover:bg-slate-50">Sao chép</button>}
            <button type="button" onClick={resetBuilder} className="min-h-11 rounded-xl border border-rule px-3 text-xs font-bold text-slate-600 hover:bg-slate-50">Làm lại</button>
          </div>
        </div>

        {/* Chọn chiều ngay tại đây, ngay trên bốn vùng: thao tác chọn và nơi nó rơi vào nằm cùng
            một tầm mắt. Trước đây chọn ở thanh trái rồi phải nhìn sang chỗ khác mới biết đã xảy ra gì. */}
        <div className="mt-4">
          <ReportFieldChips
            fields={groupFields}
            metrics={activeMetrics}
            groupBy={query.groupBy}
            pivotBy={query.pivotBy}
            filterKeys={query.rules.map(rule => rule.key)}
            activeMetricKeys={query.metrics}
            clickZone={clickZone}
            showColumnsZone={advancedOpen}
            onClickZoneChange={setClickZone}
            onAssignField={assignField}
            onToggleMetric={key => (query.metrics.includes(key) ? removeMetric(key) : addMetric(key))}
            onDragStartField={(event, key) => startDrag(event, { kind: 'field', key })}
            onDragStartMetric={(event, key) => startDrag(event, { kind: 'metric', key })}
          />
        </div>

        <div className="mt-4 grid gap-px overflow-hidden rounded-xl border border-rule bg-slate-200 sm:grid-cols-3" aria-label="Vùng thiết kế báo cáo">
          <DropZone zone="rows" icon={<Rows3 className="h-3.5 w-3.5" />} title="Nhóm theo" onDrop={dropInto}>
            <select aria-label="Xem theo" value={query.groupBy} onChange={event => setGroupBy(event.target.value as ReportFieldKey)} className={ZONE_SELECT_CLASS}>{groupFields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}</select>
          </DropZone>
          <DropZone zone="values" icon={<Sigma className="h-3.5 w-3.5" />} title="Đo bằng" onDrop={dropInto}>
            <div className="flex flex-wrap gap-1">{query.metrics.map(key => <span key={key} className="inline-flex items-center gap-1 rounded-lg bg-brand-50 py-1 pl-2 pr-1 text-xs font-bold text-brand-600">
              {metricsByKey.get(key)?.label || 'Chỉ số'}
              <button type="button" onClick={() => removeMetric(key)} disabled={query.metrics.length < 2} className="rounded p-0.5 hover:bg-brand-100 disabled:opacity-30" aria-label={`Bỏ chỉ số ${metricsByKey.get(key)?.label || ''}`}><X className="h-3 w-3" /></button>
            </span>)}</div>
          </DropZone>
          <DropZone zone="filters" icon={<Filter className="h-3.5 w-3.5" />} title="Bộ lọc" onDrop={dropInto}>
            <div className="flex flex-wrap gap-1">
              {query.rules.map((rule, index) => <button key={`${rule.key}-${index}`} type="button" onClick={() => setOpenRuleIndex(current => current === index ? null : index)} className={`rounded-lg px-2 py-1 text-xs font-bold ${openRuleIndex === index ? 'bg-brand-500 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>{describeRule(rule, fieldsByKey.get(rule.key), operatorsByKey.get(rule.operator)?.label)}</button>)}
              <button type="button" onClick={() => addRule()} disabled={!filterFields.length} className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-2 py-1 text-xs font-bold text-brand-600 hover:bg-brand-50 disabled:opacity-50"><Plus className="h-3 w-3" />Thêm điều kiện</button>
            </div>
          </DropZone>
        </div>

        {query.rules.length > 0 && <div className="mt-3 space-y-3" data-testid="report-filter-editor">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-xs font-bold text-slate-700"><Filter className="h-3.5 w-3.5 text-brand-600" />Lọc dữ liệu<span className="font-medium text-slate-500">{query.rules.length}</span></span>
            {query.rules.length > 1 && <label className="flex items-center gap-2 text-xs font-semibold text-slate-600"><span>Điều kiện:</span><select aria-label="Cách ghép điều kiện" value={query.match} onChange={event => setQuery(current => ({ ...current, match: event.target.value as ReportRunRequest['match'] }))} className="min-h-9 rounded-lg border border-rule bg-white px-2 text-xs font-bold text-slate-700"><option value="ALL">Đồng thời thỏa tất cả</option><option value="ANY">Thỏa ít nhất một điều kiện</option></select></label>}
          </div>
          {query.rules.map((rule, index) => openRuleIndex === index && <FilterRuleEditor key={`${index}-${rule.key}`} index={index} rule={rule} field={fieldsByKey.get(rule.key)} catalog={filterableCatalog} onChange={next => replaceRule(index, next)} onRemove={() => removeRule(index)} />)}
        </div>}

        <details data-testid="designer-advanced" open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)} className="mt-4 rounded-xl border border-rule">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 text-xs font-bold text-slate-700"><span>Nâng cao: bảng chéo và cột xuất</span><span className="text-xs font-semibold text-slate-500">{advancedOpen ? 'Thu gọn' : 'Mở'}</span></summary>
          <div className="space-y-4 border-t border-rule p-3">
            <div className="grid gap-px overflow-hidden rounded-xl border border-rule bg-slate-200 sm:max-w-sm" aria-label="Vùng bảng chéo">
              <DropZone zone="columns" icon={<Columns3 className="h-3.5 w-3.5" />} title="Chia cột theo" onDrop={dropInto}>
                <select aria-label="Cột bảng chéo" value={query.pivotBy || ''} onChange={event => setPivotBy(event.target.value ? event.target.value as ReportFieldKey : undefined)} className={ZONE_SELECT_CLASS}><option value="">Không dùng</option>{groupFields.filter(field => field.key !== query.groupBy).map(field => <option key={field.key} value={field.key}>{field.label}</option>)}</select>
              </DropZone>
            </div>
            <div className="sm:max-w-xs">
              <ExportColumnPicker fields={exportableFields} selected={selectedColumns} onChange={setSelectedColumns} />
            </div>
          </div>
        </details>

        {invalidQueryHint && <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{invalidQueryHint}; sửa xong rồi bấm "Chạy báo cáo".</p>}

        {showSaveForm && <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3"><div className="flex flex-col gap-2 sm:flex-row"><label className="sr-only" htmlFor="report-name">Tên mẫu báo cáo</label><input id="report-name" value={reportName} onChange={event => setReportName(event.target.value)} className={`${CONTROL_CLASS} flex-1`} placeholder="Tên mẫu, ví dụ: Tồn đọng Chi nhánh 635" /><button type="button" disabled={saving} onClick={() => void saveDefinition()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-xs font-bold text-white hover:bg-brand-600 disabled:opacity-50"><Save className="h-4 w-4" />{saving ? 'Đang lưu' : 'Lưu mẫu'}</button></div><RoleSharePicker selectedRoles={reportSharedRoles} onChange={setReportSharedRoles} /></div>}
      </div>

      {propertiesOpen
        ? <ReportPropertiesPanel
          presentation={presentation}
          metrics={query.metrics}
          metricsByKey={metricsByKey}
          defaultRowLabel={groupLabel}
          onChange={setPresentation}
          onClose={() => setPropertiesOpen(false)}
        />
        : <aside className="hidden border-l border-rule bg-slate-50 p-2 lg:block">
          <button type="button" onClick={() => setPropertiesOpen(true)} aria-label="Mở thuộc tính" title="Mở thuộc tính" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-white hover:text-brand-600"><Sliders className="h-4 w-4" /></button>
        </aside>}
    </div>}

    {viewMode === 'result' && result && <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-black text-slate-800">Kết quả truy vấn</h3>
        <span className="rounded-full bg-brand-500 px-2.5 py-1 text-xs font-bold text-white">{result.matchedFindingCount.toLocaleString('vi-VN')} dòng</span>
        {busy && <span role="status" className="text-xs font-semibold text-slate-500">Đang cập nhật...</span>}
      </div>
      {/* CoPlus warns when the on-screen result is a truncated preview of the exportable data. */}
      {result.groups.length >= query.limit && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
        Màn hình chỉ hiển thị {query.limit} nhóm đầu tiên. Bấm "Xuất Excel" để tải toàn bộ dữ liệu chi tiết.
      </p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{query.metrics.map(metricKey => <MetricCard key={metricKey} metric={metricsByKey.get(metricKey)} value={result.metricValues[metricKey] || 0} onDrill={() => setDrillTarget({ page: 1 })} />)}</div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule bg-white p-2"><div className="flex gap-1" role="tablist" aria-label="Kiểu hiển thị báo cáo"><button type="button" role="tab" aria-selected={viewPresentation === 'table'} onClick={() => setViewPresentation('table')} className={`min-h-9 rounded-lg px-3 text-xs font-bold ${viewPresentation === 'table' ? 'bg-brand-500 text-white' : 'text-slate-600'}`}>Bảng</button><button type="button" role="tab" aria-selected={viewPresentation === 'pivot'} disabled={!result.pivot} onClick={() => setViewPresentation('pivot')} className={`min-h-9 rounded-lg px-3 text-xs font-bold disabled:opacity-40 ${viewPresentation === 'pivot' ? 'bg-brand-500 text-white' : 'text-slate-600'}`}>Bảng chéo</button><button type="button" role="tab" aria-selected={viewPresentation === 'chart'} onClick={() => setViewPresentation('chart')} className={`min-h-9 rounded-lg px-3 text-xs font-bold ${viewPresentation === 'chart' ? 'bg-brand-500 text-white' : 'text-slate-600'}`}>Biểu đồ</button></div>{viewPresentation === 'chart' && <label className="flex items-center gap-2 px-2 text-xs font-bold text-slate-600"><span>Loại biểu đồ</span><select aria-label="Loại biểu đồ" value={chartType} onChange={event => setChartType(event.target.value as ChartType)} className="min-h-9 rounded-lg border border-rule bg-white px-2 text-xs"><option value="bar">Cột</option><option value="line">Đường</option><option value="pie">Tròn</option></select></label>}</div>
      {viewPresentation === 'pivot' && result.pivot
        ? <Suspense fallback={<ReportPresentationLoading />}><ReportCrosstab pivot={result.pivot} metric={metricsByKey.get(result.pivot.metric)} onDrill={(rowKey, columnKey) => setDrillTarget({ rowKey, columnKey, page: 1 })} /></Suspense>
        : viewPresentation === 'chart'
          ? <Suspense fallback={<ReportPresentationLoading />}><ReportChart result={result} metricKey={query.metrics[0]} metric={metricsByKey.get(query.metrics[0])} type={chartType} /></Suspense>
          : <ReportBreakdown result={result} metrics={query.metrics} metricsByKey={metricsByKey} groupLabel={groupLabel} presentation={presentation} sort={query.sort} onSort={toggleSort} onDrill={rowKey => setDrillTarget({ rowKey, page: 1 })} />}
    </>}

    {selectedDashboard && <DashboardWorkspace
      dashboard={selectedDashboard}
      definitions={definitions}
      metricsByKey={metricsByKey}
      mode={dashboardMode}
      onModeChange={setDashboardMode}
    />}

    <details data-testid="dashboard-section" open={Boolean(selectedDashboard) || showDashboardForm} className="rounded-2xl border border-rule bg-white p-4 shadow-panel">
      <summary className="min-h-10 cursor-pointer text-sm font-black text-slate-800">Bảng điều khiển</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <label className="space-y-1.5 text-xs font-bold text-slate-600"><span>Chọn bảng điều khiển</span><select aria-label="Bảng điều khiển" value={selectedDashboardId} onChange={event => { setSelectedDashboardId(event.target.value); if (event.target.value) setDashboardMode('preview'); }} className={CONTROL_CLASS}><option value="">Chưa chọn</option>{dashboards.map(dashboard => <option key={dashboard.id} value={dashboard.id}>{dashboard.name}</option>)}</select></label>
        <button type="button" onClick={() => setShowDashboardForm(current => !current)} className="min-h-11 rounded-xl border border-rule px-3 text-xs font-bold text-slate-600 hover:bg-slate-50">Tạo bảng điều khiển</button>
      </div>
      {showDashboardForm && <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3"><div className="flex flex-col gap-2 sm:flex-row"><label className="sr-only" htmlFor="dashboard-name">Tên bảng điều khiển</label><input id="dashboard-name" value={dashboardName} onChange={event => setDashboardName(event.target.value)} className={`${CONTROL_CLASS} flex-1`} placeholder="Tên bảng điều khiển" /><button type="button" disabled={saving} onClick={() => void createDashboard()} className="min-h-11 rounded-xl bg-brand-500 px-4 text-xs font-bold text-white disabled:opacity-50">{saving ? 'Đang lưu' : 'Lưu bảng điều khiển'}</button></div><fieldset><legend className="text-xs font-bold text-slate-600">Báo cáo hiển thị</legend><div className="mt-2 grid gap-2 sm:grid-cols-2">{definitions.map(definition => <label key={definition.id} className="flex items-center gap-2 rounded-lg border border-rule bg-white p-2 text-xs font-semibold text-slate-700"><input type="checkbox" checked={dashboardReportIds.includes(definition.id)} onChange={() => setDashboardReportIds(current => current.includes(definition.id) ? current.filter(id => id !== definition.id) : [...current, definition.id])} />{definition.name}</label>)}</div></fieldset><RoleSharePicker selectedRoles={dashboardSharedRoles} onChange={setDashboardSharedRoles} /></div>}
    </details>

    {drillTarget && <DrillPanel
      groupLabel={groupLabel}
      loading={drillLoading}
      result={drillResult}
      onClose={() => setDrillTarget(null)}
      onPage={page => setDrillTarget(current => current && { ...current, page })}
    />}
  </section>;
};

const startDrag = (event: React.DragEvent, payload: DragPayload) => {
  event.dataTransfer.setData('application/x-report-item', JSON.stringify(payload));
  event.dataTransfer.effectAllowed = 'copy';
};

const readDrag = (event: React.DragEvent): DragPayload | null => {
  try {
    const raw = event.dataTransfer.getData('application/x-report-item');
    return raw ? JSON.parse(raw) as DragPayload : null;
  } catch { return null; }
};

const DropZone: React.FC<{
  zone: ZoneName;
  title: string;
  icon: React.ReactNode;
  onDrop: (zone: ZoneName, payload: DragPayload) => void;
  children: React.ReactNode;
}> = ({ zone, title, icon, onDrop, children }) => {
  const [over, setOver] = useState(false);
  return <div
    data-testid={`report-zone-${zone}`}
    onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setOver(true); }}
    onDragLeave={() => setOver(false)}
    onDrop={event => { event.preventDefault(); setOver(false); const payload = readDrag(event); if (payload) onDrop(zone, payload); }}
    className={`flex min-h-[116px] min-w-0 flex-col p-3 transition ${over ? 'bg-brand-50 ring-2 ring-inset ring-brand-500' : 'bg-white'}`}
  >
    <span className="mb-2 flex items-center gap-2 text-xs font-black text-slate-500">{icon}{title}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>;
};

const ExportColumnPicker: React.FC<{ fields: ReportFieldDefinition[]; selected: ReportFieldKey[]; onChange: (keys: ReportFieldKey[]) => void }> = ({ fields, selected, onChange }) => {
  // Keeping the picked set in catalogue order means the exported workbook column order matches what
  // the user sees here, whatever order they tick the boxes in.
  const toggle = (key: ReportFieldKey) => onChange(
    selected.includes(key)
      ? selected.filter(item => item !== key)
      : fields.filter(field => selected.includes(field.key) || field.key === key).map(field => field.key),
  );
  return <details className="relative text-xs font-bold text-slate-600">
    <summary className={`${CONTROL_CLASS} flex cursor-pointer list-none items-center justify-between`}><span>Cột xuất</span><span className="text-xs font-bold text-brand-600">{selected.length} cột</span></summary>
    <div className="absolute z-20 mt-1 max-h-64 w-full min-w-[14rem] overflow-y-auto rounded-xl border border-rule bg-white p-2 shadow-lg">
      {fields.map(field => <label key={field.key} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
        <input type="checkbox" checked={selected.includes(field.key)} onChange={() => toggle(field.key)} />
        {field.label}
      </label>)}
      {fields.length === 0 && <p className="p-2 text-xs font-medium text-slate-500">Quản trị viên chưa bật cột nào cho việc xuất dữ liệu.</p>}
    </div>
  </details>;
};

const ReportPresentationLoading = () => <div className="rounded-xl border border-rule bg-white p-6 text-sm font-medium text-slate-500">Đang tải phần trình bày báo cáo...</div>;

const RoleSharePicker: React.FC<{ selectedRoles: UserRole[]; onChange: (roles: UserRole[]) => void }> = ({ selectedRoles, onChange }) => <fieldset>
  <legend className="text-xs font-bold text-slate-600">Chia sẻ theo vai trò</legend>
  <div className="mt-2 flex flex-wrap gap-2">{SHAREABLE_ROLES.map(role => <label key={role.key} className="flex min-h-9 items-center gap-1.5 rounded-lg border border-rule bg-white px-2 text-xs font-semibold text-slate-700"><input type="checkbox" checked={selectedRoles.includes(role.key)} onChange={() => onChange(selectedRoles.includes(role.key) ? selectedRoles.filter(key => key !== role.key) : [...selectedRoles, role.key])} />{role.label}</label>)}</div>
</fieldset>;

const DrillPanel: React.FC<{ groupLabel: string; loading: boolean; result: ReportDrillResult | null; onClose: () => void; onPage: (page: number) => void }> = ({ groupLabel, loading, result, onClose, onPage }) => {
  const lastPage = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  return <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40" role="dialog" aria-modal="true" aria-label="Hồ sơ chi tiết" data-testid="report-drill-panel" onClick={onClose}>
    <div className="flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl" onClick={event => event.stopPropagation()}>
      <div className="flex items-start justify-between gap-3 border-b border-rule px-4 py-3">
        <div>
          <h3 className="text-sm font-black text-slate-900">Hồ sơ chi tiết</h3>
          <p className="mt-0.5 text-xs font-medium text-slate-500">
            {result?.rowLabel ? `${groupLabel}: ${result.rowLabel}` : 'Toàn bộ kết quả đang lọc'}
            {result?.columnLabel ? ` · ${result.columnLabel}` : ''}
            {result ? ` · ${result.total.toLocaleString('vi-VN')} dòng` : ''}
          </p>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg border border-rule p-2 text-slate-500 hover:bg-slate-50" aria-label="Đóng hồ sơ chi tiết"><X className="h-4 w-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500" role="region" aria-label="Danh sách hồ sơ chi tiết" tabIndex={0}>
        {loading && <p className="p-5 text-xs font-semibold text-slate-500">Đang tải hồ sơ...</p>}
        {!loading && result && result.rows.length === 0 && <p className="p-5 text-xs text-slate-500">Không có hồ sơ nào trong ô này.</p>}
        {!loading && result && result.rows.length > 0 && <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="sticky top-0 bg-slate-50 text-xs font-bold text-slate-500"><tr>
            <th className="px-3 py-2">Khách hàng</th><th className="px-3 py-2">Chi nhánh</th><th className="px-3 py-2">Mã lỗi</th>
            <th className="px-3 py-2">Trạng thái</th><th className="px-3 py-2">Hạn xử lý</th><th className="px-3 py-2 text-right">Giá trị ảnh hưởng</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{result.rows.map(row => <tr key={row.findingId}>
            <td className="px-3 py-2"><span className="block font-semibold text-slate-800">{row.customerName ?? '-'}</span><span className="block text-xs text-slate-500">{[row.cif ? `CIF ${row.cif}` : '', row.officerName ?? ''].filter(Boolean).join(' · ')}</span></td>
            <td className="px-3 py-2 text-slate-700">{row.branchCode} · {row.branchName}{row.department ? <span className="block text-xs text-slate-500">{row.department}</span> : null}</td>
            <td className="px-3 py-2"><span className="block font-semibold text-slate-800">{row.errorCode}</span><span className="block max-w-[16rem] truncate text-xs text-slate-500">{row.errorTitle}</span></td>
            <td className="px-3 py-2 text-slate-700">{row.workflowStatusLabel}<span className="block text-xs text-slate-500">{row.slaStatusLabel}</span></td>
            <td className="px-3 py-2 text-slate-700">{formatDate(row.deadlineDate)}</td>
            <td className="px-3 py-2 text-right font-bold text-brand-600">{row.exposureAmount === undefined ? '-' : `${row.exposureAmount.toLocaleString('vi-VN')} triệu`}</td>
          </tr>)}</tbody>
        </table>}
      </div>
      {result && result.total > result.pageSize && <div className="flex items-center justify-between gap-2 border-t border-rule px-4 py-3 text-xs font-bold text-slate-600">
        <button type="button" disabled={result.page <= 1} onClick={() => onPage(result.page - 1)} className="min-h-9 rounded-lg border border-rule px-3 disabled:opacity-40">Trước</button>
        <span>Trang {result.page}/{lastPage}</span>
        <button type="button" disabled={result.page >= lastPage} onClick={() => onPage(result.page + 1)} className="min-h-9 rounded-lg border border-rule px-3 disabled:opacity-40">Sau</button>
      </div>}
    </div>
  </div>;
};

const DashboardWorkspace: React.FC<{
  dashboard: DashboardDefinition;
  definitions: ReportDefinition[];
  metricsByKey: Map<ReportMetricKey, ReportMetricDefinition>;
  mode: 'design' | 'preview';
  onModeChange: (mode: 'design' | 'preview') => void;
}> = ({ dashboard, definitions, metricsByKey, mode, onModeChange }) => {
  const widgets = useMemo(() => dashboard.reportDefinitionIds
    .map(id => definitions.find(definition => definition.id === id))
    .filter((definition): definition is ReportDefinition => Boolean(definition)), [dashboard, definitions]);

  return <section data-testid="report-dashboard-workspace" className="space-y-3 rounded-2xl border border-rule bg-white p-4 shadow-panel sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-xs font-black uppercase tracking-wide text-slate-500">Bảng điều khiển</p>
        <h3 className="mt-1 text-base font-black text-slate-900">{dashboard.name}</h3>
      </div>
      <div role="tablist" aria-label="Chế độ bảng điều khiển" className="flex gap-1 rounded-xl bg-slate-100 p-1">
        <button type="button" role="tab" aria-selected={mode === 'design'} onClick={() => onModeChange('design')} className={`min-h-9 rounded-lg px-3 text-xs font-black transition-colors ${mode === 'design' ? 'bg-white text-brand-700 shadow-panel' : 'text-slate-500 hover:text-slate-800'}`}>Thiết kế bảng điều khiển</button>
        <button type="button" role="tab" aria-selected={mode === 'preview'} onClick={() => onModeChange('preview')} className={`min-h-9 rounded-lg px-3 text-xs font-black transition-colors ${mode === 'preview' ? 'bg-brand-500 text-white' : 'text-slate-500 hover:text-slate-800'}`}>Xem trước bảng điều khiển</button>
      </div>
    </div>
    {mode === 'design'
      ? <DashboardDesignView widgets={widgets} />
      : <div data-testid="dashboard-preview-view"><ReportDashboard dashboard={dashboard} definitions={definitions} metricsByKey={metricsByKey} /></div>}
  </section>;
};

const DashboardDesignView: React.FC<{ widgets: ReportDefinition[] }> = ({ widgets }) => <div data-testid="dashboard-design-view" className="rounded-xl border border-dashed border-brand-300 bg-brand-50/50 p-3">
  <div className="flex flex-wrap items-center justify-between gap-2">
    <div>
      <h4 className="text-sm font-black text-slate-900">Thiết kế bảng điều khiển</h4>
      <p className="mt-1 text-xs font-medium text-slate-600">Bố cục dưới đây là các báo cáo đã chọn. Chuyển sang "Xem trước bảng điều khiển" để đọc số liệu thực tế.</p>
    </div>
    <span className="rounded-full bg-white px-2.5 py-1 text-xs font-black text-brand-700">{widgets.length} khối báo cáo</span>
  </div>
  {widgets.length > 0
    ? <div className="mt-3 grid gap-3 md:grid-cols-2">{widgets.map((definition, index) => <article key={definition.id} className="rounded-xl border border-rule bg-white p-3">
      <div className="flex items-center justify-between gap-2"><span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-black text-slate-500">Vị trí {index + 1}</span><span className="text-xs font-bold text-slate-500">Báo cáo</span></div>
      <h5 className="mt-3 text-sm font-black text-slate-900">{definition.name}</h5>
      <p className="mt-1 text-xs font-medium text-slate-500">{definition.query ? `${definition.query.metrics.length} chỉ số · nhóm theo ${definition.query.groupBy}` : 'Chưa có truy vấn mới'}</p>
    </article>)}</div>
    : <p className="mt-3 rounded-lg bg-white p-3 text-xs font-semibold text-slate-500">Chưa có báo cáo hợp lệ trong bảng điều khiển này.</p>}
</div>;

const ReportDashboard: React.FC<{ dashboard: DashboardDefinition; definitions: ReportDefinition[]; metricsByKey: Map<ReportMetricKey, ReportMetricDefinition> }> = ({ dashboard, definitions, metricsByKey }) => {
  const widgets = useMemo(() => dashboard.reportDefinitionIds.map(id => definitions.find(definition => definition.id === id)).filter((definition): definition is ReportDefinition => Boolean(definition?.query)), [dashboard, definitions]);
  const [results, setResults] = useState<Record<string, ReportRunResult>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    void Promise.all(widgets.map(async definition => [definition.id, await api.runReport(definition.query!)] as const))
      .then(entries => { if (active) setResults(Object.fromEntries(entries)); })
      .catch(reason => { if (active) { setResults({}); setLoadError(reason instanceof Error ? reason.message : 'Không thể tải dữ liệu bảng điều khiển.'); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [widgets]);

  return <section data-testid="report-dashboard" className="rounded-2xl border border-rule bg-slate-50 p-4 shadow-panel sm:p-5">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-black text-slate-900">{dashboard.name}</h3><span className="text-xs font-semibold text-slate-500">{widgets.length} báo cáo</span></div>
    {loadError && <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">{loadError}</p>}
    {loading ? <p className="text-sm text-slate-500">Đang cập nhật bảng điều khiển...</p> : <div className="grid gap-3 lg:grid-cols-2">{widgets.map(definition => {
      const outcome = results[definition.id];
      const metricKey = definition.query?.metrics[0];
      const metric = metricKey ? metricsByKey.get(metricKey) : undefined;
      const value = metricKey && outcome ? outcome.metricValues[metricKey] || 0 : 0;
      return <article key={definition.id} className="rounded-xl border border-rule bg-white p-4">
        <h4 className="text-sm font-bold text-slate-900">{definition.name}</h4>
        <p className="mt-3 text-2xl font-black text-brand-600">{outcome ? formatMetric(value, metric) : '—'}</p>
        <p className="mt-1 text-xs font-medium text-slate-500">{metric?.label || 'Chưa có chỉ số'}</p>
        {/* A single number hides which groups drive it, so each widget also lists its leading rows. */}
        {outcome && outcome.groups.length > 0 && <ul className="mt-3 space-y-1 border-t border-slate-100 pt-2">{outcome.groups.slice(0, 4).map(row => <li key={row.key} className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate font-semibold text-slate-600">{row.label}</span>
          <span className="shrink-0 font-bold text-slate-800">{formatMetric(metricKey ? row.metricValues[metricKey] || 0 : 0, metric)}</span>
        </li>)}</ul>}
      </article>;
    })}</div>}
  </section>;
};

const FilterRuleEditor: React.FC<{ index: number; rule: ReportFilterRule; field?: ReportFieldDefinition; catalog: ReportCatalog | null; onChange: (rule: ReportFilterRule) => void; onRemove: () => void }> = ({ index, rule, field, catalog, onChange, onRemove }) => {
  const changeField = (key: ReportFieldKey) => { const nextField = catalog?.fields.find(item => item.key === key); onChange({ key, operator: nextField?.operators[0] || 'op.eq' }); };
  const changeOperator = (operator: ReportFilterRule['operator']) => onChange({ key: rule.key, operator });
  return <div data-testid="report-filter-rule" className="rounded-xl border border-rule bg-slate-50 p-3"><div className="grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,.8fr)_minmax(0,1.2fr)_44px] lg:items-end">
    <label className="space-y-1 text-xs font-bold text-slate-600"><span>Nội dung cần lọc</span><select aria-label={`Nội dung lọc ${index + 1}`} value={rule.key} onChange={event => changeField(event.target.value as ReportFieldKey)} className={CONTROL_CLASS}>{catalog?.fields.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
    <label className="space-y-1 text-xs font-bold text-slate-600"><span>Điều kiện</span><select aria-label={`Điều kiện lọc ${index + 1}`} value={rule.operator} onChange={event => changeOperator(event.target.value as ReportFilterRule['operator'])} className={CONTROL_CLASS}>{field?.operators.map(key => <option key={key} value={key}>{catalog?.operators.find(item => item.key === key)?.label || key}</option>)}</select></label>
    <div className="space-y-1 text-xs font-bold text-slate-600"><span>Giá trị</span><RuleValueEditor rule={rule} field={field} onChange={onChange} /></div>
    <button type="button" onClick={onRemove} className="flex h-11 w-full items-center justify-center rounded-xl border border-red-200 bg-white text-red-600 hover:bg-red-50" aria-label={`Xóa điều kiện ${index + 1}`}><Trash2 className="h-4 w-4" /></button>
  </div></div>;
};

const RuleValueEditor: React.FC<{ rule: ReportFilterRule; field?: ReportFieldDefinition; onChange: (rule: ReportFilterRule) => void }> = ({ rule, field, onChange }) => {
  if (rule.operator === 'op.is_true' || rule.operator === 'op.is_false') return <div className={`${CONTROL_CLASS} flex items-center text-xs text-slate-500`}>Không cần nhập giá trị</div>;
  const isDate = field?.valueType === 'DATE';
  const inputType = field?.valueType === 'NUMBER' ? 'number' : 'text';
  const coerce = (value: string): string | number | undefined => value === '' ? undefined : field?.valueType === 'NUMBER' ? Number(value) : value;
  if (rule.operator === 'op.between') return <div className="grid grid-cols-2 gap-2">{isDate
    ? <><DateInput ariaLabel="Giá trị từ" value={String(rule.from ?? '')} max={rule.to ? String(rule.to) : undefined} onChange={value => onChange({ ...rule, from: value || undefined })} className={CONTROL_CLASS} /><DateInput ariaLabel="Giá trị đến" value={String(rule.to ?? '')} min={rule.from ? String(rule.from) : undefined} onChange={value => onChange({ ...rule, to: value || undefined })} className={CONTROL_CLASS} /></>
    : <><input aria-label="Giá trị từ" type={inputType} value={String(rule.from ?? '')} onChange={event => onChange({ ...rule, from: coerce(event.target.value) as string | number | undefined })} className={CONTROL_CLASS} placeholder="Từ" /><input aria-label="Giá trị đến" type={inputType} value={String(rule.to ?? '')} onChange={event => onChange({ ...rule, to: coerce(event.target.value) as string | number | undefined })} className={CONTROL_CLASS} placeholder="Đến" /></>}</div>;
  if (rule.operator === 'op.in') return <input aria-label="Danh sách giá trị" value={(rule.values || []).join(', ')} onChange={event => onChange({ ...rule, values: event.target.value.split(',').map(value => value.trim()).filter(Boolean).map(value => field?.valueType === 'NUMBER' ? Number(value) : value) })} className={CONTROL_CLASS} placeholder="Các giá trị, cách nhau bằng dấu phẩy" />;
  if (field?.valueType === 'ENUM' && field.options?.length) return <select aria-label="Giá trị lọc" value={String(rule.value ?? '')} onChange={event => onChange({ ...rule, value: event.target.value || undefined })} className={CONTROL_CLASS}><option value="">Chọn giá trị</option>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>;
  if (isDate) return <DateInput ariaLabel="Giá trị lọc" value={String(rule.value ?? '')} onChange={value => onChange({ ...rule, value: value || undefined })} className={CONTROL_CLASS} />;
  return <input aria-label="Giá trị lọc" type={inputType} value={String(rule.value ?? '')} onChange={event => onChange({ ...rule, value: coerce(event.target.value) })} className={CONTROL_CLASS} placeholder="Nhập giá trị" />;
};

const MetricCard: React.FC<{ metric?: ReportMetricDefinition; value: number; onDrill: () => void }> = ({ metric, value, onDrill }) => <button type="button" onClick={onDrill} className="rounded-2xl border border-rule bg-white p-4 text-left shadow-panel transition hover:border-brand-500 hover:shadow-md">
  <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><BarChart3 className="h-4 w-4" /></div>
  <div className="text-xs font-bold text-slate-500">{metric?.label || 'Chỉ số'}</div>
  <div className="mt-1 text-2xl font-black text-slate-900">{formatMetric(value, metric)}</div>
  <div className="mt-1 text-xs font-semibold text-brand-600">Bấm để xem hồ sơ</div>
</button>;

const ReportBreakdown: React.FC<{
  result: ReportRunResult;
  metrics: ReportMetricKey[];
  metricsByKey: Map<ReportMetricKey, ReportMetricDefinition>;
  groupLabel: string;
  presentation: ReportPresentationOptions;
  sort?: ReportRunRequest['sort'];
  onSort: (key: ReportMetricKey) => void;
  onDrill: (rowKey: string) => void;
}> = ({ result, metrics, metricsByKey, groupLabel, presentation, sort, onSort, onDrill }) => <div className="min-w-0 overflow-hidden rounded-2xl border border-rule bg-white shadow-panel">
  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-3"><h3 className="text-sm font-bold text-slate-900">Kết quả theo {groupLabel}</h3><span className="text-xs font-bold text-slate-500">{result.matchedFindingCount} mã lỗi phù hợp</span></div>
  <div className="divide-y divide-slate-100 md:hidden">{result.groups.map(row => <button key={row.key} type="button" onClick={() => onDrill(row.key)} className="w-full p-4 text-left"><div className="mb-3 text-xs font-bold text-slate-900">{row.label}</div><div className="grid grid-cols-2 gap-2">{metrics.map(key => <div key={key} className="rounded-lg bg-slate-50 p-2"><div className="text-xs font-bold text-slate-500">{columnLabel(key, presentation, metricsByKey)}</div><div className={`mt-1 inline-block rounded px-1 text-xs font-black ${reportHighlightTone(row.metricValues[key] || 0, presentation.metrics?.[key]) ? HIGHLIGHT_CELL_CLASS[reportHighlightTone(row.metricValues[key] || 0, presentation.metrics?.[key])!] : 'text-brand-600'}`}>{metricText(row.metricValues[key] || 0, key, presentation, metricsByKey)}</div></div>)}</div></button>)}</div>
  <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[680px] text-left text-xs">
    <thead className="bg-slate-50 text-xs font-bold text-slate-500"><tr>
      <th className="px-4 py-3">{presentation.rowLabel || groupLabel}</th>
      {metrics.map(key => <th key={key} className="px-4 py-3 text-right"><button type="button" onClick={() => onSort(key)} className="inline-flex items-center gap-1 font-bold hover:text-brand-600" aria-label={`Sắp xếp theo ${columnLabel(key, presentation, metricsByKey)}`}>{columnLabel(key, presentation, metricsByKey)}<span aria-hidden className="text-xs text-brand-600">{sort?.key === key ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}</span></button></th>)}
    </tr></thead>
    <tbody className="divide-y divide-slate-100">{result.groups.map(row => <tr key={row.key} className="hover:bg-slate-50">
      <td className="px-4 py-3 font-semibold text-slate-800">{row.label}</td>
      {metrics.map(key => {
        const value = row.metricValues[key] || 0;
        const format = presentation.metrics?.[key];
        const tone = reportHighlightTone(value, format);
        return <td key={key} className={`px-4 py-3 text-right ${tone ? HIGHLIGHT_CELL_CLASS[tone] : ''}`}><button type="button" onClick={() => onDrill(row.key)} className={`font-bold underline-offset-2 hover:underline ${tone ? '' : 'text-brand-600'}`}>{metricText(value, key, presentation, metricsByKey)}</button></td>;
      })}
    </tr>)}</tbody>
  </table></div>
  {result.groups.length === 0 && <p className="p-5 text-xs text-slate-500">Không có dữ liệu phù hợp với bộ lọc.</p>}
</div>;

const fieldCategoryLabel = (field: ReportFieldDefinition): string => field.category === 'DATE' ? 'Ngày tháng' : field.category === 'FLAG' ? 'Đánh dấu' : field.category === 'MEASURE' ? 'Số liệu' : 'Phân loại';
const metricUnitLabel = (metric: ReportMetricDefinition): string => metric.unit === 'MILLION_VND' ? 'Triệu đồng' : metric.unit === 'PERCENT' ? 'Phần trăm' : 'Số lượng';
/** Lớp nền cho ô vượt ngưỡng; giữ ở một chỗ để bảng và thẻ không lệch màu nhau. */
const HIGHLIGHT_CELL_CLASS: Record<'risk' | 'warn' | 'ok', string> = {
  risk: 'bg-risk-surface text-risk',
  warn: 'bg-amber-50 text-amber-800',
  ok: 'bg-ok-surface text-ok',
};

/** Tên cột: tên người dùng đặt ở panel Thuộc tính thắng tên mặc định trong danh mục. */
const columnLabel = (key: ReportMetricKey, presentation: ReportPresentationOptions, metricsByKey: Map<ReportMetricKey, ReportMetricDefinition>): string =>
  presentation.metrics?.[key]?.label || metricsByKey.get(key)?.label || key;

/**
 * Con số hiện ra. Khi người dùng đặt số lẻ hoặc hậu tố thì dùng đúng hàm mà máy chủ dùng lúc xuất
 * tệp, nên màn hình và tệp không thể hiện ra hai chuỗi khác nhau cho cùng một ô.
 */
const metricText = (value: number, key: ReportMetricKey, presentation: ReportPresentationOptions, metricsByKey: Map<ReportMetricKey, ReportMetricDefinition>): string => {
  const format = presentation.metrics?.[key];
  if (format?.decimals !== undefined || format?.suffix) return formatReportMetricValue(value, format);
  return formatMetric(value, metricsByKey.get(key));
};

const formatMetric = (value: number, metric?: ReportMetricDefinition): string => metric?.unit === 'PERCENT' ? `${value.toLocaleString('vi-VN')}%` : metric?.unit === 'MILLION_VND' ? `${value.toLocaleString('vi-VN')} triệu` : value.toLocaleString('vi-VN');
const describeRule = (rule: ReportFilterRule, field?: ReportFieldDefinition, operatorLabel?: string): string => {
  const isDate = field?.valueType === 'DATE';
  const value = rule.operator === 'op.between' ? (isDate ? `${formatFilterBound(rule.from as string | undefined)} đến ${formatFilterBound(rule.to as string | undefined)}` : `${String(rule.from ?? '...')} đến ${String(rule.to ?? '...')}`) : rule.operator === 'op.in' ? (rule.values || []).join(', ') : rule.operator === 'op.is_true' || rule.operator === 'op.is_false' ? '' : isDate && rule.value !== undefined ? formatDate(String(rule.value)) : String(rule.value ?? '');
  return `${field?.label || 'Nội dung'} ${operatorLabel || 'phù hợp'}${value ? ` ${value}` : ''}`;
};
const defaultExportColumns = (catalog: ReportCatalog): ReportFieldKey[] => {
  const configured = catalog.fields.filter(field => field.exportable && field.defaultExport).map(field => field.key);
  return configured.length ? configured : catalog.fields.filter(field => field.exportable).slice(0, 10).map(field => field.key);
};
/** A preset is only offered when every field and metric it needs is still switched on by the admin. */
const presetIsUsable = (preset: ReportPreset, catalog: ReportCatalog): boolean => {
  const groupable = new Set(catalog.fields.filter(field => field.groupable).map(field => field.key));
  const filterable = new Set(catalog.fields.filter(field => field.filterable !== false).map(field => field.key));
  const metrics = new Set(catalog.metrics.map(metric => metric.key));
  if (!groupable.has(preset.query.groupBy)) return false;
  if (preset.query.pivotBy && !groupable.has(preset.query.pivotBy)) return false;
  if (!preset.query.metrics.every(key => metrics.has(key))) return false;
  return preset.query.rules.every(rule => filterable.has(rule.key));
};
const normalizeQueryForCatalog = (query: ReportRunRequest, catalog: ReportCatalog): ReportRunRequest => {
  const fields = new Map(catalog.fields.map(field => [field.key, field]));
  const allowedMetrics = new Set(catalog.metrics.map(metric => metric.key));
  const metrics = query.metrics.filter(key => allowedMetrics.has(key));
  const fallbackGroup = catalog.fields.find(field => field.key === 'dimension.branch' && field.groupable) || catalog.fields.find(field => field.groupable);
  const requestedGroup = fields.get(query.groupBy);
  const groupBy = requestedGroup?.groupable ? requestedGroup.key : fallbackGroup?.key || 'dimension.branch';
  const nextMetrics = metrics.length ? metrics : catalog.metrics.map(metric => metric.key);
  const requestedPivot = query.pivotBy && fields.get(query.pivotBy)?.groupable && query.pivotBy !== groupBy ? query.pivotBy : undefined;
  return { ...query, rules: query.rules.filter(rule => fields.get(rule.key)?.filterable !== false), groupBy, pivotBy: requestedPivot, metrics: nextMetrics, sort: query.sort && nextMetrics.includes(query.sort.key) ? query.sort : undefined };
};
const legacyDefinitionToQuery = (definition: ReportDefinition): ReportRunRequest => {
  const rules: ReportFilterRule[] = []; const filters = definition.filters || {};
  if (filters.branchCode) rules.push({ key: 'dimension.branch', operator: 'op.eq', value: filters.branchCode });
  if (filters.department) rules.push({ key: 'dimension.department', operator: 'op.eq', value: filters.department });
  if (filters.workflowStatus) rules.push({ key: 'dimension.workflow_status', operator: 'op.eq', value: filters.workflowStatus });
  if (filters.errorCode) rules.push({ key: 'dimension.error_code', operator: 'op.eq', value: filters.errorCode });
  if (filters.dateFrom || filters.dateTo) rules.push({ key: 'date.audit', operator: 'op.between', from: filters.dateFrom || '1900-01-01', to: filters.dateTo || '2999-12-31' });
  return { ...FALLBACK_QUERY, rules };
};
