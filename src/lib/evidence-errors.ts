export interface EvidenceFailure {
  /** Dòng đậm: chuyện gì đã xảy ra. */
  message: string;
  /** Dòng nhạt bên dưới: người đang xem nên làm gì. */
  hint: string;
}

/** Lỗi khi tải nội dung bằng chứng, mang theo dòng gợi ý để khung xem tệp hiện thành hai dòng. */
export class EvidenceLoadError extends Error {
  constructor(public readonly failure: EvidenceFailure) {
    super(failure.message);
    this.name = 'EvidenceLoadError';
  }
}

const GENERIC_TITLE = 'Không thể tải bản xem trước của bằng chứng.';

/**
 * Đổi mã trạng thái và mã lỗi máy chủ thành câu người dùng đọc được. Trước đây mọi lỗi đều ra
 * cùng một câu "Kiểm tra quyền truy cập", kể cả khi nguyên nhân là kho tệp chưa kết nối.
 */
export function describeEvidenceFailure(status: number, code?: string): EvidenceFailure {
  if (code === 'EVIDENCE_CHECKSUM_MISMATCH' || code === 'EVIDENCE_SIGNATURE_INVALID') {
    return {
      message: 'Nội dung tệp không còn khớp với bản đã được xác minh.',
      hint: 'Hệ thống không mở tệp để tránh xem nhầm bản bị thay. Báo quản trị viên.',
    };
  }
  if (status === 401) {
    return { message: 'Phiên đăng nhập đã hết hạn.', hint: 'Đăng nhập lại rồi mở lại tệp.' };
  }
  if (status === 403) {
    return { message: 'Bạn không có quyền xem tệp này.', hint: 'Hồ sơ nằm ngoài phạm vi của tài khoản bạn.' };
  }
  if (code === 'EVIDENCE_NOT_FOUND') {
    return { message: 'Tệp đã bị thu hồi hoặc không còn trong hồ sơ.', hint: 'Tải lại trang để thấy danh sách mới nhất.' };
  }
  if (code === 'EVIDENCE_CONTENT_NOT_FOUND' || status === 404) {
    return {
      message: 'Hồ sơ còn ghi tệp này nhưng kho lưu trữ không có nội dung.',
      hint: 'Báo quản trị viên kiểm tra kho tệp, hoặc tải tệp lên lại.',
    };
  }
  if (status === 503 && code && /^(GOOGLE_|EVIDENCE_STORAGE)/.test(code)) {
    return {
      message: 'Kho lưu tệp chưa kết nối nên chưa mở được tệp.',
      hint: 'Báo quản trị viên kiểm tra kết nối Google Drive.',
    };
  }
  if (status >= 500) {
    return { message: GENERIC_TITLE, hint: 'Máy chủ đang gặp lỗi. Thử lại sau ít phút, nếu vẫn lỗi thì báo quản trị viên.' };
  }
  return { message: GENERIC_TITLE, hint: 'Tải lại trang rồi mở lại tệp.' };
}

/** Không nhận được phản hồi nào từ máy chủ (mất mạng, máy chủ tắt). */
export const evidenceNetworkFailure: EvidenceFailure = {
  message: 'Không kết nối được máy chủ.',
  hint: 'Kiểm tra mạng rồi mở lại tệp.',
};
