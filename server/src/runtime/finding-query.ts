/**
 * Bộ lọc truy vấn danh sách hồ sơ.
 */
import { Finding } from '../../../shared/contracts';
import { appState } from './state';

/**
 * Bộ lọc phía máy chủ dùng chung cho danh sách hồ sơ và cho thẻ số theo chuyên đề.
 *
 * Hai đầu ra bắt buộc phải đọc cùng một bộ lọc, nếu không thẻ số sẽ nói một đằng còn danh sách bên
 * dưới hiển thị một nẻo. Lọc ngay ở đây cũng có nghĩa là chỉ những hồ sơ thực sự được yêu cầu mới
 * đi qua đường truyền, thay vì tải cả phạm vi về rồi mới lọc trên trình duyệt.
 */
export function applyFindingQueryFilters(items: Finding[], query: Record<string, string | undefined>): Finding[] {
  const {
    channelId, campaignId, workflowStatus, slaStatus, branchCode, department, clusterName,
    errorCode, errorGroup, officerName, riskLevel, businessLine,
    unresolvedOnly, specialOnly, hasEvidence, dateFrom, dateTo, search,
  } = query;
  let result = items;
  if (channelId) result = result.filter(f => f.channelId === channelId || f.channelCode === channelId);
  if (campaignId) result = result.filter(f => f.campaignId === campaignId);
  if (workflowStatus) result = result.filter(f => f.workflowStatus === workflowStatus);
  if (slaStatus) {
    // Quá hạn cắt ngang mọi trạng thái SLA đã lưu, nên phải suy lại giống hệt phía giao diện.
    result = slaStatus === 'OVERDUE'
      ? result.filter(f => f.isOverdue || f.slaStatus === 'OVERDUE')
      : result.filter(f => !f.isOverdue && f.slaStatus === slaStatus);
  }
  if (branchCode) result = result.filter(f => f.branchCode === branchCode);
  if (department) result = result.filter(f => (f.department || '') === department);
  if (clusterName) result = result.filter(f => f.clusterName === clusterName);
  if (errorCode) result = result.filter(f => f.errorCode === errorCode);
  if (errorGroup) result = result.filter(f => (f.errorGroup || '') === errorGroup);
  if (officerName) result = result.filter(f => (f.officerName || '') === officerName);
  if (riskLevel) result = result.filter(f => f.riskLevel === riskLevel);
  if (businessLine) result = result.filter(f => f.businessLine === businessLine);
  // Một hồ sơ còn là "chưa xử lý" cho tới khi Hội sở đóng nó.
  if (unresolvedOnly === 'true') result = result.filter(f => f.workflowStatus !== 'WAIVED_RESOLVED');
  if (specialOnly === 'true') result = result.filter(f => Boolean(f.isSpecialCase));
  if (hasEvidence === 'YES' || hasEvidence === 'NO') {
    // Minh chứng nằm ở kho riêng chứ không gắn trên hồ sơ, nên phải hỏi đúng nguồn. Bộ lọc cũ chạy
    // trên trình duyệt đọc `finding.evidences`: trường mà endpoint danh sách không hề trả về, nên
    // nó luôn coi như mọi hồ sơ đều chưa có minh chứng.
    //
    // Dựng một tập id trong một lượt duy nhất. Gọi `availableEvidencesForFinding` cho từng hồ sơ sẽ
    // quét lại cả kho minh chứng mỗi lần: tích của hai số chỉ tăng, và cả hai đều nằm chung một
    // blob state được nạp lại theo request.
    const withEvidence = new Set(
      appState.evidences.filter(evidence => evidence.status === 'AVAILABLE').map(evidence => evidence.findingId),
    );
    const wanted = hasEvidence === 'YES';
    result = result.filter(f => withEvidence.has(f.id) === wanted);
  }
  if (dateFrom) result = result.filter(f => (f.auditDate || f.createdAt.slice(0, 10)) >= dateFrom);
  if (dateTo) result = result.filter(f => (f.auditDate || f.createdAt.slice(0, 10)) <= dateTo);
  if (search) {
    const s = search.toLowerCase();
    // `clusterName` nằm trong danh sách đối chiếu vì mục tiêu công việc dạng cụm ở thanh bên tìm
    // bằng chính từ khoá này; thiếu nó thì bấm vào một cụm sẽ ra danh sách rỗng.
    result = result.filter(f => f.cif.includes(s) || f.customerName.toLowerCase().includes(s) || f.errorCode.toLowerCase().includes(s) || f.branchName.toLowerCase().includes(s) || (f.clusterName ?? '').toLowerCase().includes(s));
  }
  return result;
}

