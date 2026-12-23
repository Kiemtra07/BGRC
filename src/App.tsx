import React, { lazy, Suspense, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { DashboardSummary, Finding, MyWorkQueue, WebFormFindingDTO, WorkspaceTarget, hasAppCapability } from '../shared/contracts';
import { api } from './services/api';
import { FindingDetailPage } from './components/portal/FindingDetailPage';
import type { StatusFilter } from './lib/status-filter';
import { useCatalog } from './hooks/useCatalog';
import { useFindingQueue } from './hooks/useFindingQueue';
import { useAppRoute } from './hooks/useAppRoute';
import { useSession } from './hooks/useSession';
import { WebFormFindingModal } from './components/ingestion/WebFormFindingModal';
import { OfflineBanner } from './components/common/OfflineBanner';
import { Toaster } from './components/common/Toaster';
import { UserProfile as LegacyUserProfile } from './types';
import { AppHeader } from './components/common/AppHeader';
import { useConfirm } from './components/common/ConfirmDialog';
import { behindGateway } from './services/gateway';
import { logoutWarning, readSyncStatus } from './services/sync-status';
import { ChangePasswordDialog } from './components/auth/ChangePasswordDialog';
import { CasesWorkspace } from './components/portal/CasesWorkspace';
import { LoginPage } from './components/auth/LoginPage';
import { QueueSearchCriteria, criteriaToQuery } from './components/portal/QueueSearchPanel';
import type { SummaryScope } from './components/portal/ScopeSummaryTabs';
import type { AdminTab } from './lib/app-route';

const AdminPortal = lazy(() => import('./components/admin/AdminPortal').then(module => ({ default: module.AdminPortal })));
const FastDataIngestion = lazy(() => import('./components/internal/FastDataIngestion').then(module => ({ default: module.FastDataIngestion })));
const ReportsWorkspace = lazy(() => import('./components/reports/ReportsWorkspace').then(module => ({ default: module.ReportsWorkspace })));

type Surface = 'CASES' | 'IMPORT' | 'REPORTS' | 'ADMIN';
/** `OVERDUE` cuts across the workflow states: a hồ sơ can be late at any step. */
type Filter = StatusFilter;

export const App: React.FC = () => {
  const [surface, setSurface] = useState<Surface>('CASES');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [summaryScope, setSummaryScope] = useState<SummaryScope>('SCOPE');
  /** Mặc định mở thẳng việc đang chờ mình; kết quả tìm kiếm chỉ hiện khi người dùng chủ động tìm. */
  const [listView, setListView] = useState<'WORK' | 'RESULTS'>('WORK');
  const [adminTab, setAdminTab] = useState<AdminTab>('CAMPAIGNS');
  /** Thẻ số toàn phạm vi của người dùng, không phụ thuộc điều kiện tìm kiếm. */
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [selectedCase, setSelectedCase] = useState<Finding[] | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | undefined>();
  const [workQueue, setWorkQueue] = useState<MyWorkQueue>({ actionable: [], following: [], accepted: [], watchTargets: [] });
  /** Đang mở một hồ sơ hay một mục công việc (khác với đang chạy tìm kiếm, việc của `queue`). */
  const [opening, setOpening] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const { currentUser, authChecked, bootstrapping, loadError, setLoadError, login, logout } = useSession({
    onBootstrapped: bootstrap => {
      catalog.applyBootstrap(bootstrap);
      setDashboard(bootstrap.summary);
      setWorkQueue(bootstrap.work);
      // Chuyên đề mới nhất được điền sẵn vào form để lần tìm đầu tiên chỉ còn một cú bấm.
      if (bootstrap.campaigns.length) {
        // Điều kiện đã khôi phục từ địa chỉ được giữ nguyên, kể cả khi nó cố ý không có chuyên đề.
        setDraftCriteria(previous => previous.campaignId || route.criteriaFromUrl.current ? previous : { ...previous, campaignId: bootstrap.campaigns[0].id });
      }
    },
    onSignedOut: () => {
      route.resetForSignOut();
      catalog.resetAdmin();
      queue.clearForSignOut();
      setDashboard(null);
      setListView('WORK');
      setSummaryScope('SCOPE');
      setWorkQueue({ actionable: [], following: [], accepted: [], watchTargets: [] });
      setSurface('CASES');
      setSelectedCase(null);
      setSelectedFindingId(undefined);
    },
  });

  const isAdmin = currentUser?.roles.includes('ADMIN') || false;
  const canConfigureCatalog = currentUser ? hasAppCapability(currentUser.roles, 'CONFIGURE_CATALOG') : false;
  const canImport = currentUser ? hasAppCapability(currentUser.roles, 'IMPORT_FINDINGS') : false;
  const canCreateFinding = currentUser ? hasAppCapability(currentUser.roles, 'CREATE_FINDING') : false;

  const catalog = useCatalog({ adminActive: surface === 'ADMIN' && canConfigureCatalog, onError: setLoadError });
  const queue = useFindingQueue({
    onError: setLoadError,
    onSearchFocused: () => { setSummaryScope('CAMPAIGN'); setListView('RESULTS'); },
  });
  const { channels, campaigns, orgUnits, users, adminCatalogLoaded } = catalog;
  const { criteria, draftCriteria, setDraftCriteria, hasSearched, runSearch } = queue;
  const queueLoading = queue.loading || opening;

  /**
   * Sau một thao tác ghi (tạo hồ sơ, nhập liệu, duyệt), làm mới đúng những gì đang hiển thị. Danh
   * sách chỉ được tải lại nếu người dùng đã thực sự tìm kiếm — nếu chưa, không có gì trên màn hình
   * để mà làm mới, và một request findings ở đây chỉ là lãng phí.
   */
  const refreshScopedData = async () => {
    const [dashboardResult, workResult] = await Promise.all([
      api.getDashboardSummary(),
      api.getMyWork(),
    ]);
    setDashboard(dashboardResult);
    setWorkQueue(workResult);
    // Không truyền `focusCampaignTab`: người dùng vừa ghi dữ liệu, không phải vừa bấm tìm kiếm, nên
    // tab họ đang đọc phải giữ nguyên.
    if (hasSearched) await runSearch(criteria);
  };

  const updateFinding = (updated: Finding) => {
    queue.replaceFinding(updated);
    setSelectedCase(previous => previous?.map(item => item.id === updated.id ? updated : item) || null);
    api.getDashboardSummary().then(setDashboard).catch(() => undefined);
    api.getMyWork().then(setWorkQueue).catch(() => undefined);
    // Duyệt một hồ sơ làm đổi cả hai thẻ số. Thiếu dòng này thì tab "Chuyên đề đang tìm" đứng im ở
    // con số trước khi duyệt cho tới lần tìm kiếm kế tiếp — và nó nằm ngay cạnh danh sách vừa đổi.
    if (hasSearched) {
      api.getDashboardSummary(criteriaToQuery(criteria)).then(queue.setCampaignDashboard).catch(() => undefined);
    }
  };

  const openCase = (items: Finding[], findingId?: string) => {
    setSelectedCase(items);
    setSelectedFindingId(findingId || items[0]?.id);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  /** Mở một hồ sơ theo mã: lấy hồ sơ đó rồi lấy cả các mã lỗi cùng khách hàng để trang chi tiết gộp chung. */
  const openFindingById = async (findingId: string) => {
    try {
      setOpening(true);
      setLoadError(null);
      const finding = await api.getFindingById(findingId);
      const customerCase = await api.getCustomerCase(finding.cif, finding.branchCode);
      openCase(customerCase.findings.length ? customerCase.findings : [finding], findingId);
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : 'Không thể mở hồ sơ.');
    } finally {
      setOpening(false);
    }
  };

  const openWorkspaceTarget = async (target: WorkspaceTarget) => {
    if (target.targetType === 'CUSTOMER' && target.cif && target.branchCode) {
      try {
        // Mở một khách hàng cụ thể không cần cả danh sách: một request lấy đúng hồ sơ của khách đó.
        setOpening(true);
        const customerCase = await api.getCustomerCase(target.cif, target.branchCode);
        openCase(customerCase.findings, target.representativeFindingId);
      } catch (reason) {
        setLoadError(reason instanceof Error ? reason.message : 'Không thể mở hồ sơ công việc.');
      } finally {
        setOpening(false);
      }
    } else {
      setSelectedCase(null);
      setFilter('ALL');
      // Cả hai loại mục tiêu đều đi xuống máy chủ: chi nhánh khớp bằng mã, cụm khớp qua từ khoá
      // (máy chủ đối chiếu cả `clusterName`). Điều kiện hiện lên ngay trong khung tìm kiếm phía
      // trên, nên người dùng thấy được vì sao danh sách đang bị thu hẹp và sửa lại được.
      const next: QueueSearchCriteria = target.targetType === 'BRANCH' && target.branchCode
        ? { ...draftCriteria, branchCode: target.branchCode, search: '' }
        : { ...draftCriteria, search: target.clusterName ?? '' };
      setDraftCriteria(next);
      await runSearch(next, { focusCampaignTab: true });
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const refreshWorkQueue = async () => setWorkQueue(await api.getMyWork());

  /** Ứng dụng trên máy vừa tải dữ liệu mới về: chuyên đề, thẻ số, việc và danh sách đều có thể đã đổi. */
  const reloadAfterSync = async () => {
    const bootstrap = await api.getBootstrap();
    await catalog.refreshAfterSync(bootstrap);
    setDashboard(bootstrap.summary);
    setWorkQueue(bootstrap.work);
    if (hasSearched) await runSearch(criteria);
    // Hồ sơ đang mở cũng có thể vừa đổi, ví dụ người dùng bỏ một việc chưa gửi.
    const open = selectedCase?.[0];
    if (!open) return;
    const { findings } = await api.getCustomerCase(open.cif, open.branchCode);
    if (findings.length) setSelectedCase(previous => previous?.[0]?.cif === open.cif && previous[0].branchCode === open.branchCode ? findings : previous);
  };

  /** Ứng dụng trên máy còn việc chưa gửi thì hỏi lại trước khi đăng xuất. */
  const requestLogout = async () => {
    const warning = behindGateway() ? logoutWarning(await readSyncStatus()) : null;
    if (warning && !(await confirm({ title: 'Còn việc chưa gửi lên web', message: warning, confirmLabel: 'Đăng xuất' }))) return;
    await logout();
  };

  const navigateTo = (nextSurface: Surface) => {
    setSurface(nextSurface);
    setSelectedCase(null);
    setSelectedFindingId(undefined);
  };

  const route = useAppRoute({
    currentUser,
    surface,
    adminTab,
    caseOpen: selectedCase !== null,
    selectedFindingId,
    hasSearched,
    criteria,
    canImport,
    canConfigureCatalog,
    setSurface,
    setAdminTab,
    clearSelection: () => { setSelectedCase(null); setSelectedFindingId(undefined); },
    showWorkList: () => setListView('WORK'),
    openFindingById,
    runSearch,
    setDraftCriteria,
    clearCriteria: queue.clearCriteria,
  });

  const legacyUser: LegacyUserProfile | null = currentUser ? {
    id: currentUser.id,
    name: currentUser.fullName,
    email: currentUser.email,
    portal: currentUser.portal,
    role: currentUser.primaryRole as LegacyUserProfile['role'],
    clusterName: currentUser.clusterName,
    branchName: currentUser.branchName,
    branchCode: currentUser.branchCode,
    department: currentUser.department,
  } : null;

  if (!authChecked) {
    return <div role="status" className="grid min-h-screen place-items-center bg-canvas text-sm font-bold text-brand-600">Đang kiểm tra phiên đăng nhập...</div>;
  }

  if (!currentUser) return <LoginPage onLogin={login} onForgotPassword={email => api.forgotPassword(email, `${window.location.origin}/reset-password`)} />;

  return (
    <div className="min-h-screen overflow-x-hidden bg-canvas text-slate-900">
      <AppHeader
        surface={surface}
        currentUser={currentUser}
        canImport={canImport}
        canConfigureCatalog={canConfigureCatalog}
        onNavigate={navigateTo}
        onChangePassword={() => setPasswordModalOpen(true)}
        onLogout={requestLogout}
        onSynced={() => reloadAfterSync().catch(reason => setLoadError(reason instanceof Error ? reason.message : 'Không thể tải lại dữ liệu.'))}
      />

      <OfflineBanner />

      {passwordModalOpen && <ChangePasswordDialog onClose={() => setPasswordModalOpen(false)} onChanged={logout} />}
      {confirmDialog}

      <main className={surface === 'CASES' ? 'w-full' : 'mx-auto max-w-[1480px] space-y-5 px-3 py-4 sm:px-6 sm:py-6'}>
        {/* The case surface renders edge-to-edge, so these two banners carry their own gutter
            instead of sitting flush against the viewport. */}
        {/* Chỉ lần khởi động mới được chiếm chỗ bằng một băng thông báo. Những lần tải sau diễn ra
            ngay tại chỗ dữ liệu sắp thay đổi, nên màn hình không còn nhấp nháy sau mỗi thao tác. */}
        {bootstrapping && <div role="status" aria-live="polite" className={`flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-4 py-2.5 text-xs font-bold text-brand-600 ${surface === 'CASES' ? 'mx-3 mt-3 sm:mx-6' : ''}`}>
          <span aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-brand-200 border-t-brand-500" />
          Đang tải dữ liệu...
        </div>}
        {loadError && <div role="alert" className={`flex items-start gap-2 rounded-xl border border-risk-border bg-risk-surface px-4 py-3 text-xs font-semibold text-risk ${surface === 'CASES' ? 'mx-3 mt-3 sm:mx-6' : ''}`}>
          <TriangleAlert className="mt-px h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0">{loadError}</span>
        </div>}

        {surface === 'CASES' && selectedCase && currentUser && <FindingDetailPage findings={selectedCase} currentUser={currentUser} initialFindingId={selectedFindingId} workQueue={workQueue} onBack={() => { setSelectedCase(null); setSelectedFindingId(undefined); }} onFindingUpdated={updateFinding} onWorkspaceChanged={refreshWorkQueue} />}

        <Suspense fallback={<WorkspaceLoading />}>
        {surface === 'ADMIN' && canConfigureCatalog && <AdminPortal activeTab={adminTab} onTabChange={setAdminTab} isSystemAdmin={isAdmin} adminCatalogLoading={!adminCatalogLoaded} orgUnits={orgUnits} users={users} channels={channels} campaigns={campaigns} {...catalog.adminHandlers} onBackToPortal={() => setSurface('CASES')} />}
          {surface === 'IMPORT' && canImport && legacyUser && <FastDataIngestion currentUser={legacyUser} channels={channels} campaigns={campaigns} onCampaignCreated={catalog.createActiveCampaign} onCommitNewCustomers={refreshScopedData} />}
          {surface === 'REPORTS' && <ReportsWorkspace />}
        </Suspense>

        {surface === 'CASES' && !selectedCase && <CasesWorkspace
          currentUser={currentUser}
          channels={channels}
          campaigns={campaigns}
          orgUnits={orgUnits}
          queue={queue}
          workQueue={workQueue}
          dashboard={dashboard}
          summaryScope={summaryScope}
          onSummaryScopeChange={setSummaryScope}
          listView={listView}
          onListViewChange={setListView}
          filter={filter}
          onFilterChange={setFilter}
          bootstrapping={bootstrapping}
          busy={queueLoading}
          canCreateFinding={canCreateFinding}
          onCreate={() => setCreateOpen(true)}
          createOpen={createOpen}
          sidebarCollapsed={sidebarCollapsed}
          onSidebarCollapsedChange={setSidebarCollapsed}
          onOpenCase={openCase}
          onOpenFindingById={openFindingById}
          onOpenTarget={openWorkspaceTarget}
          onRefreshWorkQueue={refreshWorkQueue}
          onRefreshScopedData={refreshScopedData}
        />}
      </main>

      <Toaster />

      <WebFormFindingModal isOpen={createOpen} currentUser={currentUser ?? undefined} channels={channels.filter(channel => channel.isActive)} campaigns={campaigns} initialCampaignId={criteria.campaignId} orgUnits={orgUnits} onClose={() => setCreateOpen(false)} onConflict={refreshScopedData} onSubmit={async (dto: WebFormFindingDTO | WebFormFindingDTO[]) => { const rows = Array.isArray(dto) ? dto : [dto]; await api.createFindings(rows); await refreshScopedData(); setCreateOpen(false); }} />
    </div>
  );
};

const WorkspaceLoading: React.FC = () => <div role="status" className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-xs font-bold text-brand-600">Đang mở chức năng...</div>;
