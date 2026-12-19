import { useCallback, useEffect, useRef, useState } from 'react';
import type { UserProfile } from '../../shared/contracts';
import { AdminTab, AppRoute, RouteSurface, parseRoute, routeToPath, surfaceTitles } from '../lib/app-route';
import { QueueSearchCriteria, criteriaToQuery, emptySearchCriteria, sameCriteria } from '../components/portal/QueueSearchPanel';

interface Bindings {
  currentUser: UserProfile | null;
  surface: RouteSurface;
  adminTab: AdminTab;
  /** Có một hồ sơ đang mở trong trang chi tiết. */
  caseOpen: boolean;
  selectedFindingId: string | undefined;
  hasSearched: boolean;
  /** Điều kiện tìm kiếm đã áp dụng. */
  criteria: QueueSearchCriteria;
  canImport: boolean;
  canConfigureCatalog: boolean;
  setSurface: (surface: RouteSurface) => void;
  setAdminTab: (tab: AdminTab) => void;
  /** Bỏ hồ sơ đang mở. */
  clearSelection: () => void;
  /** Về tab "Chờ bạn xử lý". */
  showWorkList: () => void;
  openFindingById: (findingId: string) => Promise<void>;
  runSearch: (criteria: QueueSearchCriteria, options?: { focusCampaignTab?: boolean }) => Promise<void>;
  setDraftCriteria: (criteria: QueueSearchCriteria) => void;
  clearCriteria: () => void;
}

/**
 * Mỗi màn hình có một đường dẫn riêng (/ho-so/<mã>, /bao-cao, ...), nên F5 giữ nguyên vị trí, nút
 * Quay lại của trình duyệt đi đúng chỗ và gửi được liên kết một hồ sơ cho đồng nghiệp.
 *
 * Hai chiều: lúc vào và khi bấm Quay lại, địa chỉ quyết định màn hình (`applyRoute`); sau đó, mỗi
 * thay đổi của màn hình được ghi ngược lên địa chỉ. Lần ghi đầu chỉ chuẩn hoá địa chỉ đang mở.
 */
export function useAppRoute(bindings: Bindings) {
  const {
    currentUser, surface, adminTab, caseOpen, selectedFindingId, hasSearched, criteria, canImport, canConfigureCatalog,
    setSurface, setAdminTab, clearSelection, showWorkList, openFindingById, runSearch, setDraftCriteria, clearCriteria,
  } = bindings;

  const urlSyncStarted = useRef(false);
  /** Điều kiện tìm kiếm được khôi phục từ địa chỉ: khởi động không được ghi đè nó bằng chuyên đề mặc định. */
  const criteriaFromUrl = useRef(false);
  const firstUrlSync = useRef(true);
  const baseTitle = useRef(document.title);
  const [urlSyncReady, setUrlSyncReady] = useState(false);

  const applyRoute = useCallback(async (route: AppRoute | null) => {
    const target: AppRoute = route ?? { surface: 'CASES' };
    if (target.findingId) {
      setSurface('CASES');
      await openFindingById(target.findingId);
      return;
    }
    const allowed = target.surface === 'IMPORT' ? canImport : target.surface === 'ADMIN' ? canConfigureCatalog : true;
    setSurface(allowed ? target.surface : 'CASES');
    if (allowed && target.adminTab) setAdminTab(target.adminTab);
    if (target.surface === 'CASES') {
      if (target.search) {
        // Mở lại một liên kết có điều kiện tìm kiếm, hoặc bấm Quay lại về một lần tìm trước đó.
        const wanted = { ...emptySearchCriteria(), ...target.search };
        if (!hasSearched || !sameCriteria(wanted, criteria)) {
          criteriaFromUrl.current = true;
          setDraftCriteria(wanted);
          void runSearch(wanted, { focusCampaignTab: true });
        }
      } else if (hasSearched) {
        // Quay lại địa chỉ gốc không kèm điều kiện: trở về danh sách việc của tôi.
        clearCriteria();
        showWorkList();
      }
    }
    clearSelection();
  }, [canImport, canConfigureCatalog, hasSearched, criteria]);

  useEffect(() => {
    if (!currentUser || urlSyncStarted.current) return;
    urlSyncStarted.current = true;
    void applyRoute(parseRoute(window.location.pathname + window.location.search)).finally(() => setUrlSyncReady(true));
  }, [currentUser, applyRoute]);

  useEffect(() => {
    if (!currentUser || !urlSyncReady) return;
    const path = routeToPath({
      surface,
      findingId: surface === 'CASES' && caseOpen ? selectedFindingId : undefined,
      adminTab: surface === 'ADMIN' ? adminTab : undefined,
      search: surface === 'CASES' && !caseOpen && hasSearched ? criteriaToQuery(criteria) : undefined,
    });
    if (window.location.pathname + window.location.search !== path) {
      // Lần đồng bộ đầu chỉ chuẩn hóa địa chỉ đang mở, không thêm một bước vào lịch sử.
      if (firstUrlSync.current) window.history.replaceState(null, '', path);
      else window.history.pushState(null, '', path);
    }
    firstUrlSync.current = false;
  }, [currentUser, urlSyncReady, surface, caseOpen, selectedFindingId, adminTab, hasSearched, criteria]);

  useEffect(() => {
    if (!currentUser) return;
    const onPopState = () => { void applyRoute(parseRoute(window.location.pathname + window.location.search)); };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [currentUser, applyRoute]);

  useEffect(() => {
    document.title = currentUser ? `${surfaceTitles[surface]} | Audit Monitoring` : baseTitle.current;
  }, [currentUser, surface]);

  /** Đăng xuất: quên mọi thứ về địa chỉ của người trước và về trang gốc. */
  const resetForSignOut = useCallback(() => {
    urlSyncStarted.current = false;
    criteriaFromUrl.current = false;
    firstUrlSync.current = true;
    setUrlSyncReady(false);
    window.history.replaceState(null, '', '/');
  }, []);

  return { criteriaFromUrl, resetForSignOut };
}
