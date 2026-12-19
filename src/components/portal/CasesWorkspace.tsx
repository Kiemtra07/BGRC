import React, { useState } from 'react';
import { Menu, Plus } from 'lucide-react';
import type { AuditCampaign, DashboardSummary, Finding, MyWorkQueue, OrgUnit, ReportChannel, UserProfile, WorkspaceTarget } from '../../../shared/contracts';
import { api } from '../../services/api';
import { FINDINGS_PAGE_SIZE, type useFindingQueue } from '../../hooks/useFindingQueue';
import { useCaseListView } from '../../hooks/useCaseListView';
import { visibleStatusFilters, type StatusFilter } from '../../lib/status-filter';
import { FindingGridWorkspace } from '../reports/FindingGridWorkspace';
import { CustomerCaseList } from './CustomerCaseList';
import { MyWorkList } from './MyWorkList';
import { QueueSearchPanel } from './QueueSearchPanel';
import { ScopeSummaryTabs, type SummaryScope } from './ScopeSummaryTabs';
import { WorkspaceSidebar } from './WorkspaceSidebar';

/**
 * Màn "Hồ sơ khách hàng": thanh bên kênh và công việc, hai phạm vi số liệu, khung tìm kiếm, rồi hoặc
 * danh sách việc của tôi hoặc bảng kết quả. Dữ liệu và hành động do App cấp; màn này chỉ giữ ngăn kéo
 * thanh bên trên điện thoại, thứ không cần sống lâu hơn màn.
 */
export const CasesWorkspace: React.FC<{
  currentUser: UserProfile;
  channels: ReportChannel[];
  campaigns: AuditCampaign[];
  orgUnits: OrgUnit[];
  queue: ReturnType<typeof useFindingQueue>;
  workQueue: MyWorkQueue;
  dashboard: DashboardSummary | null;
  summaryScope: SummaryScope;
  onSummaryScopeChange: (scope: SummaryScope) => void;
  listView: 'WORK' | 'RESULTS';
  onListViewChange: (view: 'WORK' | 'RESULTS') => void;
  filter: StatusFilter;
  onFilterChange: (filter: StatusFilter) => void;
  /** Đang khởi động: thẻ số và danh sách việc hiện trạng thái chờ. */
  bootstrapping: boolean;
  /** Có việc đang chạy làm mờ bảng và khoá nút Tìm kiếm: tìm kiếm hoặc mở một hồ sơ. */
  busy: boolean;
  canCreateFinding: boolean;
  onCreate: () => void;
  /** Hộp thoại tạo hồ sơ đang mở: phím tắt của danh sách nhường cho nó. */
  createOpen: boolean;
  /** Thu gọn thanh bên là lựa chọn của người dùng, nên App giữ để nó không mất mỗi lần mở rồi đóng một hồ sơ. */
  sidebarCollapsed: boolean;
  onSidebarCollapsedChange: (collapsed: boolean) => void;
  onOpenCase: (items: Finding[], findingId?: string) => void;
  onOpenFindingById: (findingId: string) => void | Promise<void>;
  onOpenTarget: (target: WorkspaceTarget) => void | Promise<void>;
  onRefreshWorkQueue: () => Promise<void>;
  onRefreshScopedData: () => Promise<void>;
}> = ({
  currentUser, channels, campaigns, orgUnits, queue, workQueue, dashboard,
  summaryScope, onSummaryScopeChange, listView, onListViewChange, filter, onFilterChange,
  bootstrapping, busy, canCreateFinding, onCreate, createOpen, sidebarCollapsed, onSidebarCollapsedChange,
  onOpenCase, onOpenFindingById, onOpenTarget, onRefreshWorkQueue, onRefreshScopedData,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { criteria, draftCriteria, setDraftCriteria, hasSearched, findings, findingsTotal, hasMoreFindings, loadingMore, campaignDashboard, summaryLoading, facetValues, runSearch, loadMore } = queue;
  const view = useCaseListView({
    findings,
    filter,
    channels,
    channelId: criteria.channelId,
    shortcutsEnabled: hasSearched && listView === 'RESULTS' && !createOpen,
    onOpen: items => onOpenCase(items),
  });
  const { activeChannel, gridMode, visibleFindings, customerCases, filterCounts } = view;
  const activeChannels = channels.filter(channel => channel.isActive);

  /** Chạy tìm kiếm với điều kiện vừa sửa trong khung tìm kiếm. */
  const submitSearch = () => { void runSearch(draftCriteria, { focusCampaignTab: true }); };
  const resetSearch = () => {
    queue.reset();
    onSummaryScopeChange('SCOPE');
  };
  /** Chọn kênh ở thanh bên là một thao tác có chủ đích, nên nó chạy lại tìm kiếm ngay. */
  const selectChannel = (channelId: string) => {
    const next = { ...draftCriteria, channelId };
    setDraftCriteria(next);
    setSidebarOpen(false);
    if (hasSearched) void runSearch(next, { focusCampaignTab: true });
  };
  const openTarget = async (target: WorkspaceTarget) => {
    await onOpenTarget(target);
    setSidebarOpen(false);
  };

  return (
        <div className={`grid min-h-[calc(100dvh-116px)] items-start transition-[grid-template-columns] duration-200 lg:min-h-[calc(100dvh-64px)] ${sidebarCollapsed ? 'lg:grid-cols-[76px_minmax(0,1fr)]' : 'lg:grid-cols-[300px_minmax(0,1fr)]'}`}>
          {sidebarOpen && <button type="button" aria-label="Đóng thanh bên" onClick={() => setSidebarOpen(false)} className="fixed inset-x-0 bottom-0 top-[116px] z-20 bg-slate-950/35 lg:hidden" />}
          <div className={`fixed bottom-0 left-0 top-[116px] z-30 w-[min(300px,calc(100vw-32px))] overflow-y-auto transition-[transform,visibility] duration-200 lg:sticky lg:top-[64px] lg:z-10 lg:w-auto lg:translate-x-0 lg:overflow-visible ${sidebarOpen ? 'translate-x-0' : '-translate-x-full max-lg:invisible'}`}>
            <WorkspaceSidebar channels={activeChannels} selectedChannelId={criteria.channelId} workQueue={workQueue} collapsed={sidebarCollapsed} onToggle={() => { if (window.innerWidth < 1024) setSidebarOpen(false); else onSidebarCollapsedChange(!sidebarCollapsed); }} onSelectChannel={selectChannel} onOpenTarget={openTarget} onTogglePriority={async target => { await api.setWatchPriority(target.id, !target.isPriority); await onRefreshWorkQueue(); }} />
          </div>
          <div className="min-w-0 space-y-5 px-3 py-4 sm:px-6 sm:py-6">
            {/* The queue had no heading: which kênh dữ liệu you were reading lived only in the
                sidebar highlight, which is gone the moment the sidebar collapses. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
              {/* Title first, controls after: on a phone the heading answering "which kênh am I
                  in" must not sit below three buttons. */}
              <div className="flex min-w-0 flex-1 basis-full items-center gap-2.5 lg:basis-auto">
                <button type="button" onClick={() => { onSidebarCollapsedChange(false); setSidebarOpen(true); }} aria-label="Mở thanh bên" title="Mở thanh bên" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-rule bg-white text-brand-600 shadow-panel lg:hidden"><Menu className="h-4 w-4" /></button>
                <div className="min-w-0">
                  <h1 className="truncate text-base font-black tracking-tight text-slate-900">{activeChannel?.name || 'Hồ sơ khách hàng'}</h1>
                  <p data-numeric className="mt-0.5 truncate text-xs text-slate-500">
                    {hasSearched && listView === 'RESULTS'
                      ? `${customerCases.length} khách hàng · ${visibleFindings.length} mã lỗi đang hiển thị${hasMoreFindings ? ` · đã tải ${findings.length}/${findingsTotal}` : ''}`
                      : `${workQueue.actionable.length} hồ sơ chờ bạn xử lý`}
                  </p>
                </div>
              </div>
              {canCreateFinding && <button onClick={onCreate} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-xs font-bold text-white shadow-raised transition-colors hover:bg-brand-600"><Plus className="h-4 w-4" />Tạo hồ sơ</button>}
            </div>

            {/* Hai phạm vi số liệu thay cho một dãy thẻ: "của tôi" và "của chuyên đề vừa tìm" là hai
                câu hỏi khác nhau, trước đây bị trộn vào cùng một hàng nên hàng đó có hai hệ quy chiếu. */}
            <ScopeSummaryTabs
              scope={summaryScope}
              onScopeChange={onSummaryScopeChange}
              currentUser={currentUser}
              scopeSummary={dashboard}
              campaignSummary={campaignDashboard}
              loading={summaryLoading || bootstrapping}
            />

            <QueueSearchPanel
              criteria={draftCriteria}
              campaigns={campaigns}
              channels={activeChannels}
              orgUnits={orgUnits}
              facetValues={facetValues}
              busy={busy}
              onChange={setDraftCriteria}
              onSearch={submitSearch}
              onReset={resetSearch}
            />

            {/* Danh sách chỉ tồn tại sau lần tìm kiếm đầu tiên. Trước khi đó không có bảng rỗng, không
                có spinner, và quan trọng nhất là không có request nào được gửi đi. */}
            {hasSearched && <div role="tablist" aria-label="Danh sách hồ sơ" className="flex gap-1 border-b border-rule">
              {([['WORK', `Chờ bạn xử lý (${workQueue.actionable.length})`], ['RESULTS', `Kết quả tìm kiếm (${findingsTotal})`]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={listView === key} onClick={() => onListViewChange(key)} className={`-mb-px min-h-11 border-b-2 px-4 text-sm font-bold ${listView === key ? 'border-brand-500 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>)}
            </div>}
            {(!hasSearched || listView === 'WORK') ? <MyWorkList items={workQueue.actionable} loading={bootstrapping} onOpen={finding => void onOpenFindingById(finding.id)} /> : <section className={`overflow-hidden rounded-2xl border border-rule bg-white shadow-panel transition-opacity ${busy ? 'opacity-60' : ''}`}>
              {/* Chỉ còn dải chip trạng thái. Ô tìm và phễu lọc từng nằm ở đây đã bị gỡ: điều kiện lọc
                  nay do khung tìm kiếm phía trên đảm nhiệm, và hai lớp lọc chồng nhau chỉ khiến người
                  dùng phải nhớ mình đã thu hẹp danh sách ở chỗ nào. */}
              <div className="-mx-1 flex gap-0.5 overflow-x-auto border-b border-rule bg-white px-3 py-2" role="group" aria-label="Lọc theo tình trạng">
                {visibleStatusFilters(filterCounts, filter).map(([key, label]) => {
                  const active = filter === key;
                  const risky = key === 'OVERDUE' && filterCounts.OVERDUE > 0;
                  return <button key={key} type="button" onClick={() => onFilterChange(key)} aria-pressed={active} className={`inline-flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs font-bold transition-colors ${active ? 'bg-brand-500 text-white' : risky ? 'bg-risk-surface text-risk hover:bg-risk-surface/70' : 'text-slate-600 hover:bg-slate-100'}`}>
                    {label}
                    <span data-numeric className={`text-xs font-black tabular-nums ${active ? 'text-white/80' : risky ? 'text-risk' : 'text-slate-500'}`}>{filterCounts[key]}</span>
                  </button>;
                })}
                <span className="ml-auto hidden shrink-0 self-center whitespace-nowrap pl-3 text-xs text-slate-500 xl:block">Phím tắt: J, K đổi dòng; Enter mở; / tìm kiếm</span>
              </div>

              {/* A report type configured as "Dạng bảng Excel" is captured row by row instead of one
                  hồ sơ at a time; every other type keeps the customer-grouped case list. */}
              {gridMode ? <div className="p-3 sm:p-4">
                <FindingGridWorkspace
                  findings={visibleFindings}
                  currentUser={currentUser}
                  onOpenCase={finding => onOpenCase(findings.filter(item => item.branchCode === finding.branchCode && item.cif === finding.cif), finding.id)}
                  onChanged={onRefreshScopedData}
                />
              </div> : <>
              <CustomerCaseList cases={customerCases} activeIndex={view.activeIndex} hasLoadedFindings={findings.length > 0} onOpen={items => onOpenCase(items)} />
              </>}

              {/* Says plainly that more exist rather than stopping at one page in silence. */}
              {hasMoreFindings && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule bg-slate-50/60 px-4 py-3">
                {/* Chip trạng thái chỉ chạy trên phần đã tải, nên khi mới tải một phần thì con số trên
                    chip là câu trả lời một phần. Nói thẳng ra thay vì để nó trông như kết quả đầy đủ. */}
                <span data-numeric className="text-xs font-semibold text-slate-600">
                  Đã tải {findings.length} / {findingsTotal} mã lỗi
                  {filter !== 'ALL' && <span className="text-warn"> · bộ lọc tình trạng chỉ áp dụng cho phần đã tải</span>}
                </span>
                <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-brand-200 bg-white px-3.5 text-xs font-bold text-brand-600 shadow-panel transition-colors hover:border-brand-500 disabled:opacity-50">
                  {loadingMore && <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-200 border-t-brand-500" />}
                  {loadingMore ? 'Đang tải...' : `Tải thêm ${Math.min(FINDINGS_PAGE_SIZE, findingsTotal - findings.length)} mã lỗi`}
                </button>
              </div>}
            </section>}
          </div>
        </div>
  );
};
