/**
 * Múi giờ nghiệp vụ của hệ thống là giờ Việt Nam (UTC+7, không có giờ mùa hè).
 *
 * Mã SLA, ngày kiểm tra và hạn mặc định tính "hôm nay" theo múi giờ của tiến trình. Vercel và các máy
 * chạy kiểm thử mặc định UTC, nên từ 0 giờ đến 7 giờ sáng ở Việt Nam, "hôm nay" vẫn là ngày hôm trước: hồ sơ
 * hết hạn trễ một ngày và thư nhắc hạn gửi trễ. Nạp tệp này trước mọi mã dùng `Date` để cả máy chủ lẫn
 * worker đều tính theo giờ Việt Nam, bất kể máy chủ chạy ở đâu. Node nhận đổi `process.env.TZ` ngay khi chạy.
 */
export const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';

process.env.TZ = BUSINESS_TIME_ZONE;
