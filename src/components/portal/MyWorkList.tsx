import React from 'react';
import { ChevronRight, Inbox } from 'lucide-react';
import type { WorkspaceFinding } from '../../../shared/contracts';
import { CodeChip, EmptyHint, SlaPill, WorkflowPill } from '../common/StatusPill';
import { formatDate } from '../../../shared/date-format';

/** Số hồ sơ vẽ ra một lần. Máy chủ đã sắp theo hạn, nên 50 dòng đầu là những việc gấp nhất. */
const MAX_SHOWN = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Còn 3 ngày", "Hạn hôm nay", "Quá 5 ngày". Tính theo ngày lịch, không theo giờ. */
export function describeDeadline(deadlineDate: string, now: Date = new Date()): { text: string; late: boolean } {
  const deadline = new Date(deadlineDate);
  if (Number.isNaN(deadline.getTime())) return { text: 'Chưa có hạn', late: false };
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOfDay(deadline) - startOfDay(now)) / DAY_MS);
  const formatted = formatDate(deadlineDate);
  if (days < 0) return { text: `Quá ${-days} ngày (hạn ${formatted})`, late: true };
  if (days === 0) return { text: `Hạn hôm nay (${formatted})`, late: false };
  return { text: `Còn ${days} ngày (hạn ${formatted})`, late: false };
}

interface Props {
  items: WorkspaceFinding[];
  loading?: boolean;
  onOpen: (finding: WorkspaceFinding) => void;
}

/**
 * Việc đang chờ chính người dùng này xử lý: máy chủ đã lọc theo vai trò, phạm vi và người được giao
 * ở bước hiện tại, nên danh sách này không cần chọn chuyên đề hay bấm Tìm kiếm.
 */
export const MyWorkList: React.FC<Props> = ({ items, loading = false, onOpen }) => {
  if (!items.length) {
    return <EmptyHint
      icon={Inbox}
      title={loading ? 'Đang tải việc của bạn' : 'Chưa có hồ sơ nào chờ bạn xử lý'}
      hint="Muốn xem hồ sơ khác, chọn chuyên đề ở khung tìm kiếm phía trên rồi bấm Tìm kiếm."
    />;
  }
  const shown = items.slice(0, MAX_SHOWN);
  return (
    <section aria-labelledby="my-work-title" className="overflow-hidden rounded-2xl border border-rule bg-white shadow-panel">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-rule px-4 py-3">
        <h2 id="my-work-title" className="text-sm font-black text-slate-900">Chờ bạn xử lý <span data-numeric className="text-brand-600">({items.length})</span></h2>
        <p className="text-xs text-slate-500">
          {items.length > shown.length ? `Hiện ${shown.length} hồ sơ đầu. ` : ''}Sắp theo hạn xử lý, hồ sơ trễ nhất ở trên cùng.
        </p>
      </header>
      <ul className="divide-y divide-rule">
        {shown.map(finding => {
          const deadline = describeDeadline(finding.deadlineDate);
          const late = deadline.late || finding.isOverdue || finding.slaStatus === 'OVERDUE';
          return (
            <li key={finding.id}>
              <button
                type="button"
                onClick={() => onOpen(finding)}
                className={`group relative flex w-full min-w-0 flex-col gap-2 px-4 py-3 text-left transition-colors hover:bg-brand-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:flex-row sm:items-center sm:gap-4 ${late ? 'bg-risk-surface/40' : ''}`}
              >
                {late && <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-risk-solid" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-slate-900">{finding.customerName}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                    <span className="font-mono font-bold text-brand-600">CIF {finding.cif}</span>
                    <CodeChip>{finding.errorCode}</CodeChip>
                    <span className="truncate">{finding.branchName}{finding.department ? ` · ${finding.department}` : ''}</span>
                  </span>
                </span>
                <span className="flex min-w-0 flex-col items-start gap-1.5 sm:items-end">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <SlaPill status={late ? 'OVERDUE' : finding.slaStatus} />
                    <WorkflowPill status={finding.workflowStatus} className="max-w-[240px]" />
                  </span>
                  <span data-numeric className={`text-xs font-semibold ${late ? 'text-risk' : 'text-slate-600'}`}>{deadline.text}</span>
                </span>
                <ChevronRight aria-hidden className="hidden h-4 w-4 shrink-0 text-slate-400 group-hover:text-brand-600 sm:block" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
