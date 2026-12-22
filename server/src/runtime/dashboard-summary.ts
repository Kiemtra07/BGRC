/**
 * Đọc hồ sơ trong phạm vi người xem và tổng hợp số liệu bảng điều khiển.
 */
import { UserProfile, Finding, DashboardSummary } from '../../../shared/contracts';
import { findingsReadPath, findingRecords } from './ledgers';
import { applyFindingQueryFilters } from './finding-query';
import { findingStore } from './finding-store';

export async function readScopedFindingsForAnalytics(user: UserProfile, query: Record<string, string | undefined> = {}): Promise<Finding[]> {
  if (findingsReadPath === 'sql' && findingRecords) {
    return findingRecords.listAll({ user, query });
  }
  return applyFindingQueryFilters(findingStore.inScope(user), query);
}

// ----------------------------------------------------
// DASHBOARDS API
// ----------------------------------------------------

/**
 * Thẻ số tổng quan, ở hai chế độ.
 *
 * Không kèm tham số: toàn bộ phạm vi dữ liệu của người đang đăng nhập: cán bộ nội bộ thấy phần
 * mình phụ trách, đầu mối chi nhánh thấy chi nhánh mình, cán bộ QLKH thấy khách hàng mình quản lý.
 * Đây là con số "của tôi", không phụ thuộc màn hình đang mở.
 *
 * Có kèm tham số (chuyên đề, kênh, chi nhánh, khoảng ngày...): đúng tập hồ sơ mà lần tìm kiếm vừa
 * rồi trả về. Đây là con số "của chuyên đề này", và nó khớp với danh sách bên dưới vì cả hai chạy
 * qua cùng `applyFindingQueryFilters`.
 */
export async function getDashboardSummaryForUser(user: UserProfile, query: Record<string, string | undefined> = {}): Promise<DashboardSummary> {
  const scoped = await readScopedFindingsForAnalytics(user, query);

  const active = scoped.filter(f => f.workflowStatus !== 'WAIVED_RESOLVED');
  const resolved = scoped.filter(f => f.workflowStatus === 'WAIVED_RESOLVED');

  const totalExposure = scoped.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);
  const resolvedExposure = resolved.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);

  const summary: DashboardSummary = {
    totalFindings: scoped.length,
    activeFindings: active.length,
    pendingRemediation: scoped.filter(f => f.workflowStatus === 'PENDING').length,
    submittedBranch: scoped.filter(f => f.workflowStatus === 'SUBMITTED_BRANCH').length,
    submittedInternal: scoped.filter(f => f.workflowStatus === 'SUBMITTED_INTERNAL').length,
    rejected: scoped.filter(f => f.workflowStatus === 'REJECTED').length,
    waivedResolved: resolved.length,
    onTrackCount: scoped.filter(f => f.slaStatus === 'ON_TRACK').length,
    dueSoonCount: scoped.filter(f => f.slaStatus === 'DUE_SOON').length,
    // `isOverdue` là cờ suy ra lúc chạy và có thể bật trước khi `slaStatus` được ghi lại; giao diện
    // đọc cả hai, nên thẻ số cũng phải đọc cả hai, nếu không con số sẽ chỏi với danh sách bên dưới.
    overdueCount: scoped.filter(f => f.isOverdue || f.slaStatus === 'OVERDUE').length,
    totalExposureAmount: totalExposure,
    resolvedExposureAmount: resolvedExposure,
    remediationRatePercent: scoped.length ? Math.round((resolved.length / scoped.length) * 100) : 0,
  };

  return summary;
}

