import { useCallback, useRef, useState } from 'react';
import type { DashboardSummary, Finding } from '../../shared/contracts';
import { api } from '../services/api';
import { mergeFacetValues } from '../lib/case-queue';
import { QueueSearchCriteria, criteriaToQuery, emptySearchCriteria } from '../components/portal/QueueSearchPanel';

/** Số hồ sơ một lần gọi. Hàng đợi nối thêm từng trang để việc gom theo khách hàng không bị cắt đôi. */
export const FINDINGS_PAGE_SIZE = 100;

interface Options {
  /** Báo lỗi tải cho màn hình; `null` là xoá lỗi cũ khi bắt đầu một lần tìm mới. */
  onError: (message: string | null) => void;
  /** Người dùng chủ động tìm (không phải làm mới sau thao tác ghi): đưa màn hình sang tab kết quả. */
  onSearchFocused: () => void;
}

/**
 * Hàng đợi hồ sơ theo điều kiện tìm kiếm: điều kiện đang sửa và điều kiện đã gửi, trang đã tải, thẻ
 * số của lần tìm, và kho giá trị lọc.
 *
 * `criteria` là điều kiện đã thực sự gửi xuống máy chủ; `draftCriteria` là thứ khung tìm kiếm đang
 * sửa. Tách hai cái ra chính là điều làm cho nút "Tìm kiếm" có ý nghĩa: nếu không, mỗi lần chạm vào
 * một ô chọn là lại kéo dữ liệu một lần.
 */
export function useFindingQueue({ onError, onSearchFocused }: Options) {
  const [criteria, setCriteria] = useState<QueueSearchCriteria>(() => emptySearchCriteria());
  const [draftCriteria, setDraftCriteria] = useState<QueueSearchCriteria>(() => emptySearchCriteria());
  const [hasSearched, setHasSearched] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [findingsTotal, setFindingsTotal] = useState(0);
  const [findingsPage, setFindingsPage] = useState(1);
  const [findingsNextCursor, setFindingsNextCursor] = useState<string | undefined>();
  const [hasMoreFindings, setHasMoreFindings] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Thẻ số của riêng lần tìm kiếm hiện tại; `null` cho tới khi có lần tìm đầu tiên. */
  const [campaignDashboard, setCampaignDashboard] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(false);
  /** Kho giá trị đã từng thấy cho các trường phụ thuộc dữ liệu; chỉ nở ra, không bao giờ co lại. */
  const [facetValues, setFacetValues] = useState<Record<string, string[]>>({});

  /** Số thứ tự lần tìm gần nhất; kết quả đến muộn của lần cũ hơn sẽ bị bỏ qua. */
  const searchToken = useRef(0);
  const callbacks = useRef({ onError, onSearchFocused });
  callbacks.current = { onError, onSearchFocused };

  const rememberFacetValues = useCallback((items: Finding[]) => setFacetValues(previous => mergeFacetValues(previous, items)), []);

  /**
   * Chạy đúng một lần tìm kiếm: danh sách hồ sơ và thẻ số của chuyên đề đi cùng một bộ điều kiện nên
   * hai con số không bao giờ lệch nhau. Điều kiện được lọc ngay dưới máy chủ, nên chỉ hồ sơ khớp mới
   * đi qua đường truyền.
   */
  const runSearch = useCallback(async (next: QueueSearchCriteria, options: { focusCampaignTab?: boolean } = {}) => {
    // Đánh số từng lần tìm. Tìm kiếm chạy được từ nhiều chỗ (nút Tìm kiếm, chọn kênh ở thanh bên,
    // mở một mục công việc, làm mới sau khi ghi) nên hai lần tìm hoàn toàn có thể chồng nhau. Không
    // có số thứ tự thì lần trả về sau cùng thắng, kể cả khi nó là lần tìm cũ hơn: màn hình hiện kết
    // quả của điều kiện này trong khi khung điều kiện lại ghi điều kiện khác.
    const token = ++searchToken.current;
    const query = criteriaToQuery(next);
    setLoading(true);
    setSummaryLoading(true);
    // Một yêu cầu trang 2 có thể còn đang bay khi người dùng bắt đầu lần tìm mới. Kết quả của nó
    // không được nối vào tập mới, và vòng quay của nó không được sống lâu hơn lần tìm đã thay nó.
    setLoadingMore(false);
    callbacks.current.onError(null);
    try {
      const [findingsResult, campaignSummary] = await Promise.all([
        api.getFindings({ ...query, page: '1', limit: String(FINDINGS_PAGE_SIZE) }),
        api.getDashboardSummary(query),
      ]);
      if (token !== searchToken.current) return;
      setFindings(findingsResult.items);
      setFindingsTotal(findingsResult.total);
      setFindingsPage(1);
      setFindingsNextCursor(findingsResult.nextCursor);
      setHasMoreFindings(findingsResult.hasMore);
      setCampaignDashboard(campaignSummary);
      setCriteria(next);
      setHasSearched(true);
      rememberFacetValues(findingsResult.items);
      // Chỉ lần tìm do người dùng chủ động mới kéo tab sang chuyên đề. Làm mới sau một thao tác ghi
      // thì giữ nguyên tab đang đọc: nhảy tab dưới chân người dùng là cách đánh mất ngữ cảnh.
      if (options.focusCampaignTab) callbacks.current.onSearchFocused();
    } catch (reason) {
      if (token !== searchToken.current) return;
      callbacks.current.onError(reason instanceof Error ? reason.message : 'Không thể tải danh sách hồ sơ.');
    } finally {
      if (token === searchToken.current) {
        setLoading(false);
        setSummaryLoading(false);
      }
    }
  }, [rememberFacetValues]);

  /**
   * Tải trang kế. Máy chủ luôn phân trang; trước đây máy khách lấy trang đầu rồi im lặng, nên hồ sơ
   * quá một trang biến mất. Trang được nối thêm chứ không thay, vì hàng đợi gom theo khách hàng và
   * chia chính nhóm đó ra các trang sẽ tách mã lỗi của một khách sang hai trang.
   */
  const loadMore = async () => {
    const token = searchToken.current;
    try {
      setLoadingMore(true);
      const next = findingsPage + 1;
      const result = await api.getFindings({
        ...criteriaToQuery(criteria),
        page: String(next),
        limit: String(FINDINGS_PAGE_SIZE),
        ...(findingsNextCursor ? { cursor: findingsNextCursor } : {}),
      });
      if (token !== searchToken.current) return;
      setFindings(previous => {
        const seen = new Set(previous.map(item => item.id));
        return [...previous, ...result.items.filter(item => !seen.has(item.id))];
      });
      setFindingsTotal(result.total);
      setFindingsPage(next);
      setFindingsNextCursor(result.nextCursor);
      setHasMoreFindings(result.hasMore);
      rememberFacetValues(result.items);
    } catch (reason) {
      if (token !== searchToken.current) return;
      callbacks.current.onError(reason instanceof Error ? reason.message : 'Không thể tải thêm hồ sơ.');
    } finally {
      if (token === searchToken.current) setLoadingMore(false);
    }
  };

  /** Xoá kết quả và điều kiện, về lại danh sách việc của tôi. Lần tìm còn đang bay bị bỏ. */
  const reset = useCallback(() => {
    searchToken.current += 1;
    const cleared = emptySearchCriteria();
    setDraftCriteria(cleared);
    setCriteria(cleared);
    setFindings([]);
    setFindingsTotal(0);
    setFindingsPage(1);
    setFindingsNextCursor(undefined);
    setHasMoreFindings(false);
    setCampaignDashboard(null);
    setHasSearched(false);
    setLoading(false);
    setSummaryLoading(false);
    setLoadingMore(false);
  }, []);

  /**
   * Đăng xuất: như `reset` nhưng quên cả kho giá trị lọc. Kho này gom tên cụm, phòng và cán bộ từ dữ
   * liệu người trước được xem, nên người đăng nhập sau không được thừa hưởng nó.
   */
  const clearForSignOut = useCallback(() => {
    reset();
    setFacetValues({});
  }, [reset]);

  /** Bỏ điều kiện đang áp dụng mà không động tới danh sách đang hiện (quay về địa chỉ gốc). */
  const clearCriteria = useCallback(() => {
    const cleared = emptySearchCriteria();
    setCriteria(cleared);
    setDraftCriteria(cleared);
    setHasSearched(false);
  }, []);

  /** Thay một hồ sơ vừa được cập nhật trong danh sách đã tải. */
  const replaceFinding = useCallback((updated: Finding) => {
    setFindings(previous => previous.map(item => item.id === updated.id ? updated : item));
  }, []);

  return {
    criteria, draftCriteria, setDraftCriteria, hasSearched,
    findings, findingsTotal, hasMoreFindings, loadingMore,
    campaignDashboard, setCampaignDashboard, loading, summaryLoading, facetValues,
    runSearch, loadMore, reset, clearForSignOut, clearCriteria, replaceFinding,
  };
}
