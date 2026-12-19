import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, FileSpreadsheet, Loader2 } from 'lucide-react';
import { DynamicFieldDefinition, DynamicSlaConfig, ReportChannelIntegrationConfig, ReportChannelIntegrationReadiness, UserRole } from '../../../../shared/contracts';
import { api } from '../../../services/api';
import { formatDate, parseDateList } from '../../../../shared/date-format';

interface Props {
  sla: DynamicSlaConfig;
  integration: ReportChannelIntegrationConfig;
  readiness?: ReportChannelIntegrationReadiness;
  reportName: string;
  fields: DynamicFieldDefinition[];
  onSlaChange: (value: DynamicSlaConfig) => void;
  onIntegrationChange: (value: ReportChannelIntegrationConfig) => void;
}

const roleOptions: Array<{ value: UserRole; label: string }> = [
  { value: 'BRANCH_CONTROLLER', label: 'Kiểm soát chi nhánh' },
  { value: 'INTERNAL_APPROVER', label: 'Người phê duyệt HT' },
  { value: 'SUPERVISOR', label: 'Lãnh đạo' },
];

/** Ô nhập ngày nghỉ: người dùng gõ DD/MM/YYYY cách nhau dấu phẩy, hệ thống lưu YYYY-MM-DD đã sắp theo ngày. */
const HolidayDatesField: React.FC<{ dates: string[]; onChange: (dates: string[]) => void }> = ({ dates, onChange }) => {
  const shown = (list: string[]) => list.map(item => formatDate(item)).join(', ');
  const [text, setText] = useState(() => shown(dates));
  const stored = dates.join(',');
  // Danh sách đổi từ bên ngoài (nạp lại cấu hình) thì ô hiện theo; đang gõ dở không bị ghi đè.
  useEffect(() => {
    if (parseDateList(text).valid.sort().join(',') !== stored) setText(shown(dates));
  }, [stored]);
  const { invalid } = parseDateList(text);
  return <label className="col-span-full text-xs font-bold text-slate-700">Ngày nghỉ bổ sung
    <input value={text} onChange={event => { setText(event.target.value); onChange(parseDateList(event.target.value).valid.sort()); }} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" placeholder="01/01/2026, 30/04/2026" />
    <span className={`mt-1 block font-normal ${invalid.length ? 'text-red-700' : 'text-slate-500'}`}>{invalid.length ? `Chưa nhận được: ${invalid.join(', ')}. Nhập theo DD/MM/YYYY.` : 'Nhập theo DD/MM/YYYY, cách nhau dấu phẩy. Ngày không hợp lệ không được lưu.'}</span>
  </label>;
};

export const SlaIntegrationEditor: React.FC<Props> = ({ sla, integration, readiness, reportName, fields, onSlaChange, onIntegrationChange }) => {
  const [creatingSheet, setCreatingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string>();
  const [sheetNotice, setSheetNotice] = useState<string>();

  const createGoogleSheet = async () => {
    try {
      setCreatingSheet(true);
      setSheetError(undefined);
      setSheetNotice(undefined);
      const baseColumns = [
        { key: 'record_id', label: 'Mã hồ sơ' }, { key: 'cif', label: 'CIF' },
        { key: 'customer_name', label: 'Tên khách hàng' }, { key: 'branch', label: 'Chi nhánh' },
        { key: 'error_code', label: 'Mã lỗi' }, { key: 'workflow_status', label: 'Trạng thái' },
      ];
      const columns = [...baseColumns, ...fields.map(field => ({ key: field.fieldKey, label: field.label }))]
        .filter((column, index, all) => all.findIndex(item => item.key === column.key) === index);
      const result = await api.createReportSpreadsheet({
        reportName: reportName.trim() || 'Báo cáo Audit Monitoring',
        sheetName: integration.googleSheets.sheetName,
        columns,
      });
      onIntegrationChange({ ...integration, googleSheets: { ...integration.googleSheets, enabled: true, spreadsheetId: result.spreadsheetId, sheetName: result.sheetName } });
      setSheetNotice('Đã tạo Google Sheet. Lưu phiên bản mới để áp dụng cấu hình cho loại báo cáo này.');
    } catch (reason) {
      setSheetError(reason instanceof Error ? reason.message : 'Không thể tạo Google Sheet.');
    } finally {
      setCreatingSheet(false);
    }
  };

  const spreadsheetUrl = integration.googleSheets.spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(integration.googleSheets.spreadsheetId)}/edit`
    : undefined;

  return <div className="space-y-6">
    <section>
      <h4 className="text-sm font-bold text-slate-900">SLA của loại báo cáo</h4>
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
        {([
          ['defaultDays', 'Mặc định (ngày)'], ['highRiskDays', 'Rủi ro cao'], ['mediumRiskDays', 'Rủi ro trung bình'],
          ['lowRiskDays', 'Rủi ro thấp'], ['escalationAfterDaysOverdue', 'Nâng cảnh báo sau'],
        ] as const).map(([key, label]) => <label key={key} className="text-xs font-bold text-slate-700">{label}
          <input type="number" min={key === 'escalationAfterDaysOverdue' ? 0 : 1} value={sla[key]} onChange={event => onSlaChange({ ...sla, [key]: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" />
        </label>)}
        <label className="text-xs font-bold text-slate-700">Nhắc trước hạn
          <input value={sla.reminderDaysBefore.join(', ')} onChange={event => onSlaChange({ ...sla, reminderDaysBefore: event.target.value.split(',').map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value >= 0) })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" placeholder="3, 1" />
        </label>
        <label className="col-span-full flex items-center gap-2 text-xs font-bold text-slate-700">
          <input type="checkbox" checked={sla.businessDaysOnly} onChange={event => onSlaChange({ ...sla, businessDaysOnly: event.target.checked })} />
          Chỉ tính ngày làm việc (bỏ Thứ Bảy, Chủ nhật và ngày nghỉ bên dưới)
        </label>
        <HolidayDatesField dates={sla.holidayDates} onChange={holidayDates => onSlaChange({ ...sla, holidayDates })} />
      </div>
    </section>

    <section className="rounded-xl border border-rule p-4">
      <div className="flex items-center justify-between gap-3">
        <div><h4 className="text-sm font-bold text-slate-900">Google Sheets</h4><p className="text-xs text-slate-500">Đẩy dữ liệu hồ sơ sang bảng đã chọn.</p></div>
        <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700"><input type="checkbox" checked={integration.googleSheets.enabled} onChange={event => onIntegrationChange({ ...integration, googleSheets: { ...integration.googleSheets, enabled: event.target.checked } })} /> Bật</label>
      </div>
      {integration.googleSheets.enabled && <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="md:col-span-2">
          <span className="text-xs font-bold text-slate-700">Google Sheet của loại báo cáo</span>
          <div className="mt-1 flex flex-col gap-2 sm:flex-row">
            <input aria-label="Mã Google Sheet" readOnly value={integration.googleSheets.spreadsheetId ?? ''} className="min-h-10 min-w-0 flex-1 rounded-lg border border-rule bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600" placeholder="Mã sẽ được điền sau khi tạo" />
            <button type="button" disabled={creatingSheet} onClick={() => void createGoogleSheet()} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-brand-500 px-3 text-xs font-bold text-white hover:bg-brand-600 disabled:opacity-60">
              {creatingSheet ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}Tạo Google Sheet
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-500">Hệ thống tạo cột theo mẫu nhập và tự lưu mã Google Sheet.</p>
        </div>
        <label className="text-xs font-bold text-slate-700">Tên sheet
          <input value={integration.googleSheets.sheetName} onChange={event => onIntegrationChange({ ...integration, googleSheets: { ...integration.googleSheets, sheetName: event.target.value } })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" />
        </label>
        <label className="text-xs font-bold text-slate-700">Cách đồng bộ
          <select value={integration.googleSheets.syncMode} onChange={event => onIntegrationChange({ ...integration, googleSheets: { ...integration.googleSheets, syncMode: event.target.value as 'APPEND' | 'UPSERT' } })} className="mt-1 w-full rounded-lg border border-rule bg-white px-3 py-2 text-xs"><option value="APPEND">Thêm dòng mới</option><option value="UPSERT">Cập nhật theo mã hồ sơ</option></select>
        </label>
        {spreadsheetUrl && <a href={spreadsheetUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-rule px-3 text-xs font-bold text-brand-600 hover:bg-brand-50"><ExternalLink className="h-4 w-4" />Mở Google Sheet</a>}
      </div>}
      {sheetError && <div role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{sheetError}</div>}
      {sheetNotice && <div role="status" className="mt-3 rounded-lg bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-600">{sheetNotice}</div>}
      {readiness && integration.googleSheets.enabled && <Readiness item={readiness.googleSheets} />}
    </section>

    <section className="rounded-xl border border-rule p-4">
      <div className="flex items-center justify-between gap-3">
        <div><h4 className="text-sm font-bold text-slate-900">Email tự động</h4><p className="text-xs text-slate-500">Gửi theo mốc luồng và SLA.</p></div>
        <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700"><input type="checkbox" checked={integration.email.enabled} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, enabled: event.target.checked } })} /> Bật</label>
      </div>
      {integration.email.enabled && <div className="mt-3 space-y-3">
        <div className="flex flex-wrap gap-4 text-xs font-semibold text-slate-700">
          {([['sendOnSubmission', 'Khi chuyển duyệt'], ['sendBeforeDeadline', 'Trước hạn'], ['sendWhenOverdue', 'Khi quá hạn']] as const).map(([key, label]) => <label key={key} className="inline-flex items-center gap-2"><input type="checkbox" checked={integration.email[key]} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, [key]: event.target.checked } })} /> {label}</label>)}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="text-xs font-bold text-slate-700">Giờ gửi<input type="time" value={integration.email.sendTime} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, sendTime: event.target.value } })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" /></label>
          <label className="text-xs font-bold text-slate-700 md:col-span-2">Tiêu đề<input value={integration.email.subjectTemplate} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, subjectTemplate: event.target.value } })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" /></label>
        </div>
        <div className="flex flex-wrap gap-3">{roleOptions.map(role => <label key={role.value} className="inline-flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold"><input type="checkbox" checked={integration.email.recipientRoles.includes(role.value)} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, recipientRoles: event.target.checked ? [...integration.email.recipientRoles, role.value] : integration.email.recipientRoles.filter(item => item !== role.value) } })} />{role.label}</label>)}</div>
        <label className="block text-xs font-bold text-slate-700">Email nhận thêm, phân cách bằng dấu phẩy<input value={integration.email.additionalRecipients.join(', ')} onChange={event => onIntegrationChange({ ...integration, email: { ...integration.email, additionalRecipients: event.target.value.split(',').map(value => value.trim()).filter(Boolean) } })} className="mt-1 w-full rounded-lg border border-rule px-3 py-2 text-xs" /></label>
      </div>}
      {readiness && integration.email.enabled && <Readiness item={readiness.email} />}
    </section>
  </div>;
};

const Readiness: React.FC<{ item: { configured: boolean; message: string } }> = ({ item }) => <div className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${item.configured ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{item.configured ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}{item.message}</div>;
