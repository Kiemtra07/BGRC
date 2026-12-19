import React from 'react';
import { ChevronRight, Search } from 'lucide-react';
import type { Finding } from '../../../shared/contracts';
import { CodeChip, EmptyHint, SlaPill, WorkflowPill } from '../common/StatusPill';
import { slaStatusLabels, workflowStatusLabels } from '../../content/ui-copy';
import { highestSlaStatus, highestWorkflowStatus, isOverdue } from '../../lib/case-queue';

/**
 * Danh sách hồ sơ theo khách hàng: bảng ở màn rộng, thẻ ở màn hẹp, và lời nhắn khi rỗng. Chỉ vẽ;
 * việc gom nhóm, lọc và chọn dòng do nơi gọi quyết định.
 */
export const CustomerCaseList: React.FC<{
  /** Mỗi phần tử là mọi mã lỗi của một khách hàng, đã lọc và sắp xếp. */
  cases: Finding[][];
  /** Dòng đang chọn bằng phím tắt, -1 là chưa chọn. */
  activeIndex: number;
  /** Đã có hồ sơ tải về (dù chip tình trạng đang giấu hết) hay danh sách rỗng ngay từ điều kiện tìm. */
  hasLoadedFindings: boolean;
  onOpen: (items: Finding[]) => void;
}> = ({ cases, activeIndex, hasLoadedFindings, onOpen }) => (
  <>
    <div className="hidden overflow-x-auto xl:block">
      <table className="w-full min-w-[820px] text-left text-xs">
        <thead className="border-b border-rule bg-slate-50/80 text-xs font-semibold text-slate-500">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-semibold">Khách hàng / CIF</th>
            <th scope="col" className="px-4 py-2.5 font-semibold">Chi nhánh / phòng</th>
            <th scope="col" className="px-4 py-2.5 font-semibold">Mã lỗi</th>
            <th scope="col" className="px-4 py-2.5 font-semibold">Hạn xử lý &amp; tuyến duyệt</th>
            <th scope="col" className="w-12 px-4 py-2.5"><span className="sr-only">Mở hồ sơ</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">{cases.map((items, index) => <CustomerRow key={`${items[0].branchCode}:${items[0].cif}`} findings={items} active={index === activeIndex} onOpen={() => onOpen(items)} />)}</tbody>
      </table>
    </div>

    <div className="divide-y divide-rule xl:hidden">
      {cases.map(items => {
        const customer = items[0];
        const late = items.some(isOverdue);
        return <button data-testid="customer-card" key={`${customer.branchCode}:${customer.cif}`} onClick={() => onOpen(items)} className={`relative w-full p-3.5 text-left transition-colors active:bg-brand-50 ${late ? 'bg-risk-surface/40' : 'bg-white'}`}>
          {late && <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-risk-solid" />}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-mono text-xs font-bold text-brand-600">CIF {customer.cif}</div>
              <h3 className="mt-0.5 truncate text-sm font-bold text-slate-900">{customer.customerName}</h3>
            </div>
            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-300" aria-hidden />
          </div>
          <p className="mt-1 truncate text-xs text-slate-500">CN {customer.branchCode} · {customer.department || 'Chưa phân phòng'}</p>
          <ErrorCodeBadges findings={items} className="mt-2.5" />
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2.5">
            <span data-numeric className="text-xs font-semibold text-slate-500">{items.length} mã lỗi</span>
            <CaseStatusBadge findings={items} compact />
          </div>
        </button>;
      })}
    </div>
    {/* Danh sách rỗng vì chip trạng thái là chuyện khác với danh sách rỗng vì điều kiện tìm
        kiếm, nên lời nhắn chỉ đúng chỗ đang giấu hàng đi. */}
    {!cases.length && <EmptyHint
      icon={Search}
      title={hasLoadedFindings ? 'Không có hồ sơ ở tình trạng này' : 'Không có hồ sơ nào khớp điều kiện tìm kiếm'}
      hint={hasLoadedFindings
        ? 'Bấm "Tất cả" để xem lại mọi hồ sơ đã tải.'
        : 'Bỏ bớt điều kiện ở khung tìm kiếm phía trên.'}
    />}
  </>
);

const errorCodeTitle = (findings: Finding[]) => `Tất cả mã lỗi: ${findings.map(item => item.errorCode).join(', ')}`;

const ErrorCodeBadges: React.FC<{ findings: Finding[]; className?: string }> = ({ findings, className = '' }) => {
  const shown = findings.slice(0, 3);
  return <div className={`flex max-w-[220px] flex-wrap gap-1 ${className}`} title={errorCodeTitle(findings)}>
    {shown.map(item => <CodeChip key={item.id}>{item.errorCode}</CodeChip>)}
    {findings.length > shown.length && <span className="inline-flex items-center rounded border border-rule bg-slate-50 px-1.5 py-[2px] text-xs font-bold leading-4 text-slate-600">+{findings.length - shown.length}</span>}
  </div>;
};

const CaseStatusBadge: React.FC<{ findings: Finding[]; compact?: boolean }> = ({ findings, compact = false }) => {
  const highestSla = highestSlaStatus(findings);
  const highestWorkflow = highestWorkflowStatus(findings);
  // One shared vocabulary for both, so deadline and route position no longer compete on weight.
  return <div className={`flex min-w-0 items-center gap-2 ${compact ? 'justify-end' : 'flex-wrap'}`} aria-label={`Tình trạng: ${workflowStatusLabels[highestWorkflow]}. Hạn xử lý: ${slaStatusLabels[highestSla]}.`}>
    <SlaPill status={highestSla} />
    <WorkflowPill status={highestWorkflow} showRoute={!compact} className="max-w-[170px]" />
  </div>;
};

const CustomerRow: React.FC<{ findings: Finding[]; active?: boolean; onOpen: () => void }> = ({ findings, active = false, onOpen }) => {
  const customer = findings[0];
  const late = findings.some(isOverdue);
  // The whole row is the target — the chevron button stays for keyboard and screen readers,
  // but nobody should have to aim at a 36px control to open a hồ sơ.
  return <tr onClick={onOpen} data-list-row-active={active ? 'true' : undefined} aria-selected={active || undefined} className={`group cursor-pointer transition-colors ${active ? 'bg-brand-50 outline outline-2 -outline-offset-2 outline-brand-500' : late ? 'bg-risk-surface/40 hover:bg-risk-surface' : 'hover:bg-brand-50/60'}`}>
    <td className="relative px-4 py-3">
      {late && <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-risk-solid" />}
      <div className="font-bold text-slate-900">{customer.customerName}</div>
      <div className="mt-0.5 font-mono text-xs font-bold text-brand-600">CIF {customer.cif}</div>
    </td>
    <td className="px-4 py-3">
      <div className="font-semibold text-slate-700">{customer.branchCode} · {customer.branchName}</div>
      <div className="mt-0.5 truncate text-xs text-slate-500">{customer.department || 'Chưa phân phòng'} · {customer.officerName || 'Chưa phân công'}</div>
    </td>
    <td className="px-4 py-3"><ErrorCodeBadges findings={findings} /></td>
    <td className="px-4 py-3"><CaseStatusBadge findings={findings} /></td>
    <td className="px-4 py-3 text-right">
      <button type="button" onClick={onOpen} aria-label={`Mở hồ sơ ${customer.customerName}`} className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-transparent text-slate-500 transition-colors group-hover:border-brand-200 group-hover:bg-white group-hover:text-brand-600"><ChevronRight className="h-4 w-4" /></button>
    </td>
  </tr>;
};
