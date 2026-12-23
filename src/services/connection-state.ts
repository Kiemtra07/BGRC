/**
 * Màn hình đang hiện dữ liệu thật hay bản đã lưu của cổng nội bộ. Cổng gắn dấu `X-Gateway-Cached-At` lên
 * phản hồi lấy từ bộ nhớ đệm khi bản web không với tới được; mọi phản hồi trực tiếp xóa dấu đó.
 */
import { formatClock, formatDate } from '../../shared/date-format';
export interface ConnectionSnapshot {
  /** Giờ của bản đã lưu đang hiện, hoặc null khi đang xem dữ liệu trực tiếp. */
  cachedAt: string | null;
}

let snapshot: ConnectionSnapshot = { cachedAt: null };
const listeners = new Set<() => void>();

function publish(next: ConnectionSnapshot): void {
  if (next.cachedAt === snapshot.cachedAt) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export function markCachedResponse(cachedAt: string): void {
  publish({ cachedAt });
}

export function markLiveResponse(): void {
  publish({ cachedAt: null });
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getConnectionSnapshot(): ConnectionSnapshot {
  return snapshot;
}

/** Dòng báo cho người dùng; chỉ có khi đang xem bản đã lưu. `keepsWork`: ứng dụng giữ thao tác để gửi sau. */
export function offlineNotice(cachedAt: string | null, keepsWork = false): string | null {
  if (!cachedAt) return null;
  const time = new Date(cachedAt);
  if (Number.isNaN(time.getTime())) return null;
  const clock = formatClock(time);
  const day = formatDate(time);
  const writes = keepsWork ? 'Thao tác trên hồ sơ và chuyên đề được giữ trên máy và tự gửi khi có mạng. Báo cáo vẫn chạy và xuất được. Nhập tệp Excel và Word làm được. Việc khác cần có mạng.' : 'Thao tác ghi cần có mạng.';
  return `Đang xem dữ liệu đã lưu lúc ${clock} ngày ${day} vì không kết nối được bản web. ${writes}`;
}
