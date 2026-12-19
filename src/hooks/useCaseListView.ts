import { useMemo } from 'react';
import type { Finding, ReportChannel } from '../../shared/contracts';
import { countByStatus, groupCustomerCases, matchesFilter } from '../lib/case-queue';
import type { StatusFilter } from '../lib/status-filter';
import { useListShortcuts } from './useListShortcuts';

/**
 * Những gì danh sách hồ sơ suy ra từ dữ liệu đã tải: kênh đang xem, các dòng theo khách hàng, số trên
 * từng chip, và dòng đang chọn bằng phím tắt.
 *
 * Dòng đang chọn bằng phím tắt tự về "chưa chọn" mỗi khi danh sách đổi hoặc phím tắt bị tắt (mở một
 * hồ sơ, mở hộp thoại), nên hook này sống cùng màn hồ sơ và không cần giữ lại qua các lần gỡ ra dựng lại.
 */
export function useCaseListView({ findings, filter, channels, channelId, shortcutsEnabled, onOpen }: {
  findings: Finding[];
  filter: StatusFilter;
  channels: ReportChannel[];
  channelId: string | undefined;
  /** Đang hiện bảng kết quả và không có hộp thoại che. Bảng Excel tự xử lý bàn phím nên bị loại ở đây. */
  shortcutsEnabled: boolean;
  onOpen: (items: Finding[]) => void;
}) {
  // Kênh đang xem đọc từ điều kiện đã áp dụng, không phải từ một state riêng: một nguồn sự thật thì
  // tiêu đề, thanh bên và tập dữ liệu không thể nói ba điều khác nhau.
  const activeChannel = channels.find(channel => channel.id === channelId);
  const gridMode = activeChannel?.schemaConfig?.formTemplate?.presentationMode === 'EXCEL_GRID';

  /**
   * Điều kiện lọc nay chỉ còn một tầng duy nhất là khung tìm kiếm phía trên, chạy dưới máy chủ.
   * Dải chip trạng thái bên dưới là thứ duy nhất còn lọc trên trình duyệt, và nó chỉ đọc
   * `workflowStatus`: một phép chọn nhanh trên đúng tập vừa tải về, không phải một bộ lọc thứ hai.
   */
  const visibleFindings = useMemo(() => findings.filter(finding => matchesFilter(finding, filter)), [findings, filter]);
  const customerCases = useMemo(() => groupCustomerCases(findings, filter), [findings, filter]);
  /** Mỗi chip mang theo số của chính nó, nên dải chip vừa là bộ chọn vừa là bảng phân rã. */
  const filterCounts = useMemo(() => countByStatus(findings), [findings]);

  /** J và K đổi dòng, Enter mở hồ sơ, dấu / về ô tìm kiếm. */
  const shortcuts = useListShortcuts({
    enabled: shortcutsEnabled && !gridMode,
    count: customerCases.length,
    onOpen: index => { const items = customerCases[index]; if (items) onOpen(items); },
    searchSelector: '[data-queue-search]',
  });

  return { activeChannel, gridMode, visibleFindings, customerCases, filterCounts, activeIndex: shortcuts.activeIndex };
}
