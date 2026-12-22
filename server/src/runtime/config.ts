/**
 * Cờ cấu hình đọc từ môi trường lúc nạp mô-đun.
 */

/**
 * Gieo dữ liệu mẫu.
 *
 * Dữ liệu mẫu gồm năm nhân vật có mật khẩu công bố, khách hàng bịa và một đoàn kiểm tra bịa. Nó có
 * để chạy thử cục bộ và làm dữ liệu cho bộ test. Nó không bao giờ được lọt vào môi trường chứa hồ sơ
 * kiểm toán thật: tắt hẳn khi chạy production (assertSafeRuntimeConfiguration cũng từ chối cấu hình
 * bật nó ở đó), ngoài production thì bật mặc định và tắt bằng SEED_DEMO_DATA=false.
 *
 * Cấu hình kênh báo cáo không tính là dữ liệu mẫu: đó là các loại báo cáo mặc định của sản phẩm.
 */
export const DEMO_SEED_ENABLED = process.env.NODE_ENV === 'production'
  ? false
  : process.env.SEED_DEMO_DATA !== 'false';

