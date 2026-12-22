/**
 * Đường vào duy nhất để đọc và thêm hồ sơ (bước B1 trong `docs/repository-layer-design.md`).
 *
 * Hôm nay mọi hàm ở đây chỉ đọc mảng `appState.findings`, nên hành vi không đổi so với việc từng
 * route tự duyệt mảng. Giá trị của tệp này là gom các kiểu đọc rải ở nhiều tệp về một chỗ có tên:
 * khi hồ sơ chuyển sang bảng `finding_records` (B3 đến B5), mỗi hàm dưới đây là một truy vấn cần
 * cài lại bằng SQL, không phải đi tìm từng chỗ duyệt mảng.
 *
 * Hai điều giữ nguyên để không đổi hành vi:
 * - Các hàm đọc trả về chính đối tượng đang nằm trong mảng, không phải bản sao. Nhiều route sửa
 *   trực tiếp rồi gọi `persistLocalState()`; B2 mới thay phần đó bằng `commit`.
 * - Hàm đồng bộ. Khi cài đặt PostgreSQL đến, chúng chuyển thành `Promise` và mọi chỗ gọi (nay đã
 *   gom theo tên) thêm `await`.
 *
 * Việc thay cả mảng lúc nạp và sao lưu khởi động (`bootstrap.ts`, `persistence.ts`,
 * `startup-backfill.ts`) vẫn đi thẳng vào `appState`; `tests/unit/finding-store-boundary.test.ts`
 * khóa danh sách các tệp được phép đó.
 */
import type { Finding, UserProfile } from '../../../shared/contracts';
import { hasFindingAccess } from '../security/access-control';
import { appState } from './state';

export const findingStore = {
  /** Một hồ sơ theo mã, chưa kiểm phạm vi người xem. */
  get(id: string): Finding | undefined {
    return appState.findings.find(finding => finding.id === id);
  },

  /** Có hồ sơ nào thuộc đợt kiểm toán này không (chặn xóa đợt đang được tham chiếu). */
  anyForCampaign(campaignId: string): boolean {
    return appState.findings.some(finding => finding.campaignId === campaignId);
  },

  /** Có hồ sơ nào đi qua kênh báo cáo này không. */
  anyForChannel(channelId: string): boolean {
    return appState.findings.some(finding => finding.channelId === channelId);
  },

  /** Có hồ sơ nào mang mã chi nhánh này không. */
  anyForBranch(branchCode: string): boolean {
    return appState.findings.some(finding => finding.branchCode === branchCode);
  },

  /** Hồ sơ nằm trong phạm vi dữ liệu của người xem, theo thứ tự đang lưu (mới nhất trước). */
  inScope(user: UserProfile): Finding[] {
    return appState.findings.filter(finding => hasFindingAccess(user, finding));
  },

  /** Hồ sơ sinh ra từ một đợt nhập. */
  byImportBatch(batchId: string): Finding[] {
    return appState.findings.filter(finding => finding.importBatchId === batchId);
  },

  /** Mọi hồ sơ của một khách hàng trong một chi nhánh, không lọc theo phạm vi người xem. */
  byCustomer(branchCode: string, cif: string): Finding[] {
    return appState.findings.filter(finding => finding.branchCode === branchCode && finding.cif === cif);
  },

  /**
   * Quét toàn bộ hồ sơ. Trả về chính mảng đang lưu, không phải bản sao, vì `cascadeOrgUnitChange`
   * sửa các phần tử tại chỗ. Mỗi chỗ gọi là một việc phải thay bằng truy vấn riêng ở B5 (tập hợp
   * khóa nghiệp vụ khi nhập, hồ sơ đang giữ bước duyệt của một người, đổi mã đơn vị, nhật ký).
   */
  scanAll(): Finding[] {
    return appState.findings;
  },

  /** Thêm hồ sơ mới vào đầu danh sách, cùng thứ tự với `Array.prototype.unshift`. */
  addNewest(...findings: Finding[]): void {
    appState.findings.unshift(...findings);
  },
};
