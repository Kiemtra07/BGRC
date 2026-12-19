import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, Loader2, Paperclip, Send, Undo2 } from 'lucide-react';
import { Finding, RiskLevel, UserProfile, riskLevelLabels } from '../../../shared/contracts';
import { api } from '../../services/api';
import { canDo } from '../../lib/finding-actions';
import { workflowStatusLabels } from '../../content/ui-copy';
import { useSyncedDrafts } from '../../hooks/useSyncedDrafts';
import type { DraftSyncStatus } from '../../services/draft-sync';
import { discardLegacyGridDrafts } from '../../services/grid-drafts';
import { formatDate } from '../../../shared/date-format';

interface Props {
  findings: Finding[];
  currentUser: UserProfile;
  onOpenCase: (finding: Finding) => void;
  onChanged: () => void | Promise<void>;
}

type BulkAction = 'SUBMIT' | 'BRANCH_APPROVE' | 'BRANCH_REJECT' | 'INTERNAL_WAIVE' | 'INTERNAL_REJECT';

interface BulkOutcome {
  succeeded: number;
  failures: Array<{ label: string; reason: string }>;
}

const riskTone: Record<RiskLevel, string> = {
  CAO: 'bg-red-50 text-red-800 ring-red-200',
  TRUNG_BINH: 'bg-amber-50 text-amber-800 ring-amber-200',
  THAP: 'bg-slate-100 text-slate-600 ring-slate-200',
};

/**
 * Tabular capture screen for report types configured as "Dạng bảng Excel". A branch officer types
 * the giải trình straight into the row and pushes selected rows through the approval chain without
 * opening each hồ sơ — the case-review screen stays for report types that require evidence.
 */
/** Một câu cho biết nháp đã lên máy chủ chưa; chỉ hiện khi có nháp. */
export function draftStatusText(status: DraftSyncStatus, pending: number): string {
  if (status === 'unavailable') return 'Máy chủ chưa lưu được nháp. Nháp giữ trên máy này, tải lại trang vẫn còn.';
  if (status === 'offline') return pending > 0 ? `Chưa gửi được ${pending} nháp lên máy chủ vì mất kết nối. Nháp giữ trên máy này và sẽ gửi khi có mạng.` : 'Mất kết nối tới máy chủ.';
  if (status === 'saving') return 'Đang lưu nháp lên máy chủ.';
  if (status === 'idle' && pending === 0) return 'Đang đối chiếu nháp với máy chủ.';
  return pending > 0 ? 'Nháp sắp được lưu lên máy chủ.' : 'Nháp đã lưu trên máy chủ, mở lại ở máy khác vẫn thấy.';
}

export const FindingGridWorkspace: React.FC<Props> = ({ findings, currentUser, onOpenCase, onChanged }) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Giải trình đã gõ nhưng chưa gửi: giữ ở tab, đồng bộ lên máy chủ, nên F5 hay đóng trình duyệt cũng không mất.
  const { drafts, status: draftStatus, pending: draftsPending, setDraft, clearDraft } = useSyncedDrafts(currentUser.id);
  useEffect(() => { discardLegacyGridDrafts(window.localStorage); }, []);
  const [running, setRunning] = useState<BulkAction | null>(null);
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null);
  const [reason, setReason] = useState('');
  const [decisionNumber, setDecisionNumber] = useState('');

  const isBranchInput = currentUser.roles.includes('BRANCH_INPUT');
  const isBranchController = currentUser.roles.includes('BRANCH_CONTROLLER');
  const isInternalApprover = currentUser.roles.some(role => ['INTERNAL_APPROVER', 'SUPERVISOR'].includes(role));

  const noteFor = (finding: Finding) => drafts[finding.id] ?? finding.resolutionNotes ?? '';

  /**
   * A finding whose report type requires evidence cannot be completed from the grid: the file has
   * to be attached against the hồ sơ first. Those rows stay read-only here by design.
   */
  const needsCaseScreen = (finding: Finding) => finding.evidenceRequired !== false;

  // Dòng nào làm được lệnh nào do máy chủ quyết định; bảng chỉ lọc theo kết quả đó.
  const submittable = findings.filter(finding => canDo(finding, 'SUBMIT_BRANCH') && !needsCaseScreen(finding));
  const branchReviewable = findings.filter(finding => canDo(finding, 'BRANCH_CONTROL_APPROVE'));
  const internalReviewable = findings.filter(finding => canDo(finding, 'INTERNAL_WAIVE'));

  const eligibleFor = (action: BulkAction): Finding[] => {
    const pool = action === 'SUBMIT' ? submittable
      : action === 'BRANCH_APPROVE' || action === 'BRANCH_REJECT' ? branchReviewable
        : internalReviewable;
    return pool.filter(finding => selected.has(finding.id));
  };

  const toggle = (id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const selectableIds = useMemo(
    () => new Set([...submittable, ...branchReviewable, ...internalReviewable].map(finding => finding.id)),
    [findings, currentUser],
  );
  const allSelected = selectableIds.size > 0 && [...selectableIds].every(id => selected.has(id));

  const runBulk = async (action: BulkAction) => {
    const targets = eligibleFor(action);
    if (!targets.length) return;
    setRunning(action);
    setOutcome(null);
    const failures: BulkOutcome['failures'] = [];
    let succeeded = 0;

    // Each row goes through the same versioned, idempotent single-finding command the case screen
    // uses, so a partial failure leaves every other row correctly applied and individually reported.
    for (const finding of targets) {
      const label = `${finding.cif} · ${finding.errorCode}`;
      try {
        if (action === 'SUBMIT') {
          await api.submitBranch(finding.id, { expectedVersion: finding.version, resolutionNotes: noteFor(finding).trim() });
        } else if (action === 'BRANCH_APPROVE') {
          await api.branchControlApprove(finding.id, { expectedVersion: finding.version });
        } else if (action === 'BRANCH_REJECT') {
          await api.branchControlReject(finding.id, { expectedVersion: finding.version, reason: reason.trim() });
        } else if (action === 'INTERNAL_WAIVE') {
          await api.internalWaive(finding.id, { expectedVersion: finding.version, decisionNumber: decisionNumber.trim() });
        } else {
          await api.internalReject(finding.id, { expectedVersion: finding.version, reason: reason.trim() });
        }
        succeeded += 1;
        if (action === 'SUBMIT') clearDraft(finding.id);
      } catch (error) {
        failures.push({ label, reason: error instanceof Error ? error.message : 'Không rõ nguyên nhân.' });
      }
    }

    setSelected(new Set());
    setRunning(null);
    setOutcome({ succeeded, failures });
    await onChanged();
  };

  const submitBlocked = eligibleFor('SUBMIT').some(finding => noteFor(finding).trim().length < 5);
  const evidenceBoundCount = findings.filter(finding => needsCaseScreen(finding) && ['PENDING', 'REJECTED'].includes(finding.workflowStatus)).length;

  return <section className="space-y-3" data-testid="finding-grid-workspace">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rule bg-white p-3 shadow-panel">
      <div>
        <h3 className="text-sm font-black text-slate-900">Nhập liệu dạng bảng</h3>
        <p className="mt-0.5 text-xs text-slate-500">Nhập giải trình thẳng vào ô, chọn dòng rồi đẩy duyệt theo cấp. {selected.size > 0 && <strong className="text-brand-600">Đang chọn {selected.size} dòng.</strong>}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {isBranchInput && <button type="button" disabled={!eligibleFor('SUBMIT').length || submitBlocked || running !== null} onClick={() => void runBulk('SUBMIT')} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-brand-500 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-40">{running === 'SUBMIT' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Đẩy duyệt ({eligibleFor('SUBMIT').length})</button>}
        {isBranchController && <>
          <button type="button" disabled={!eligibleFor('BRANCH_APPROVE').length || running !== null} onClick={() => void runBulk('BRANCH_APPROVE')} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-brand-500 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-40">{running === 'BRANCH_APPROVE' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}Duyệt ({eligibleFor('BRANCH_APPROVE').length})</button>
          <button type="button" disabled={!eligibleFor('BRANCH_REJECT').length || reason.trim().length < 5 || running !== null} onClick={() => void runBulk('BRANCH_REJECT')} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 disabled:opacity-40"><Undo2 className="h-4 w-4" />Chuyển trả</button>
        </>}
        {isInternalApprover && <>
          <button type="button" disabled={!eligibleFor('INTERNAL_WAIVE').length || decisionNumber.trim().length < 2 || running !== null} onClick={() => void runBulk('INTERNAL_WAIVE')} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-brand-500 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-40">{running === 'INTERNAL_WAIVE' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}Đóng lỗi ({eligibleFor('INTERNAL_WAIVE').length})</button>
          <button type="button" disabled={!eligibleFor('INTERNAL_REJECT').length || reason.trim().length < 5 || running !== null} onClick={() => void runBulk('INTERNAL_REJECT')} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 disabled:opacity-40"><Undo2 className="h-4 w-4" />Từ chối</button>
        </>}
      </div>
    </div>

    {(isBranchController || isInternalApprover) && <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-xs font-bold text-slate-600">Lý do chuyển trả / từ chối<input value={reason} onChange={event => setReason(event.target.value)} placeholder="Tối thiểu 5 ký tự" className="mt-1 min-h-10 w-full rounded-lg border border-rule px-3 text-xs" /></label>
      {isInternalApprover && <label className="text-xs font-bold text-slate-600">Số quyết định bỏ lỗi<input value={decisionNumber} onChange={event => setDecisionNumber(event.target.value)} placeholder="Ví dụ: 1234/QĐ-BIDV" className="mt-1 min-h-10 w-full rounded-lg border border-rule px-3 font-mono text-xs" /></label>}
    </div>}

    {Object.keys(drafts).length > 0 && <p role="status" data-testid="draft-sync-status" className="text-xs text-slate-500">{draftStatusText(draftStatus, draftsPending)}</p>}

    {evidenceBoundCount > 0 && <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
      <Paperclip className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{evidenceBoundCount} hồ sơ yêu cầu tài liệu đính kèm nên không đẩy duyệt được từ bảng. Mở từng hồ sơ để tải minh chứng rồi mới duyệt.</span>
    </p>}

    {outcome && <div role="status" className={`rounded-xl border px-3 py-2 text-xs font-semibold ${outcome.failures.length ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-brand-200 bg-brand-50 text-brand-600'}`}>
      <p className="flex items-center gap-2">{outcome.failures.length ? <AlertTriangle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}Đã xử lý {outcome.succeeded} dòng{outcome.failures.length ? `, ${outcome.failures.length} dòng lỗi:` : '.'}</p>
      {outcome.failures.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 font-normal">{outcome.failures.map(item => <li key={item.label}><strong>{item.label}</strong>: {item.reason}</li>)}</ul>}
    </div>}

    <div className="min-w-0 overflow-x-auto rounded-2xl border border-rule bg-white shadow-panel">
      <table className="w-full min-w-[1100px] text-left text-xs">
        <thead className="bg-slate-50 text-xs font-bold text-slate-500">
          <tr>
            <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Chọn tất cả dòng thao tác được" className="h-4 w-4 accent-[#006b68]" checked={allSelected} disabled={selectableIds.size === 0} onChange={event => setSelected(event.target.checked ? new Set(selectableIds) : new Set())} /></th>
            <th className="px-3 py-2">CIF / Khách hàng</th>
            <th className="px-3 py-2">Mã lỗi</th>
            <th className="px-3 py-2">Tên tồn tại, sai sót</th>
            <th className="px-3 py-2">Rủi ro</th>
            <th className="px-3 py-2">Trạng thái</th>
            <th className="px-3 py-2">Hạn</th>
            <th className="min-w-[280px] px-3 py-2">Giải trình khắc phục</th>
            <th className="w-10 px-3 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {findings.map(finding => {
            const locked = needsCaseScreen(finding);
            const editable = canDo(finding, 'SUBMIT_BRANCH') && !locked;
            const note = noteFor(finding);
            const unsent = editable && note.trim() !== (finding.resolutionNotes ?? '').trim();
            return <tr key={finding.id} className={selected.has(finding.id) ? 'bg-brand-50/50' : undefined}>
              <td className="px-3 py-2 align-top"><input type="checkbox" aria-label={`Chọn ${finding.cif} ${finding.errorCode}`} className="mt-1 h-4 w-4 accent-[#006b68]" checked={selected.has(finding.id)} disabled={!selectableIds.has(finding.id)} onChange={() => toggle(finding.id)} /></td>
              <td className="px-3 py-2 align-top"><div className="font-bold text-slate-900">{finding.customerName}</div><div className="mt-0.5 font-mono text-xs font-bold text-brand-600">CIF {finding.cif}</div></td>
              <td className="px-3 py-2 align-top font-mono text-xs font-black text-brand-600">{finding.errorCode}</td>
              <td className="max-w-[260px] px-3 py-2 align-top text-slate-700">{finding.errorTitle}</td>
              <td className="px-3 py-2 align-top">{finding.riskLevel ? <span className={`rounded-md px-2 py-1 text-xs font-bold ring-1 ${riskTone[finding.riskLevel]}`}>{riskLevelLabels[finding.riskLevel]}</span> : <span className="text-xs text-slate-500">Chưa chấm</span>}</td>
              <td className="px-3 py-2 align-top text-xs font-semibold text-slate-600">{workflowStatusLabels[finding.workflowStatus]}</td>
              <td className="px-3 py-2 align-top text-xs text-slate-600">{formatDate(finding.deadlineDate)}</td>
              <td className="px-3 py-2 align-top">
                {editable
                  ? <><textarea rows={2} value={note} onChange={event => setDraft(finding.id, event.target.value)} placeholder="Nhập giải trình, tối thiểu 5 ký tự..." className="w-full rounded-lg border border-rule px-2 py-1.5 text-xs" aria-label={`Giải trình ${finding.cif} ${finding.errorCode}`} />{unsent && <span className="mt-0.5 block text-xs font-bold text-amber-700">Chưa gửi</span>}</>
                  : <span className="block text-xs text-slate-500">{locked ? 'Cần đính kèm tài liệu tại hồ sơ' : note || '—'}</span>}
              </td>
              <td className="px-3 py-2 align-top"><button type="button" aria-label={`Mở hồ sơ ${finding.cif}`} onClick={() => onOpenCase(finding)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-brand-600"><ChevronRight className="h-4 w-4" /></button></td>
            </tr>;
          })}
        </tbody>
      </table>
      {findings.length === 0 && <p className="p-10 text-center text-xs text-slate-500">Không có hồ sơ phù hợp bộ lọc.</p>}
    </div>
  </section>;
};
