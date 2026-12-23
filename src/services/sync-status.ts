/**
 * Trạng thái dữ liệu trên máy của ứng dụng. Ứng dụng trả lời `/_app/sync`; bản web và bản Portable
 * không có địa chỉ đó nên nút Đồng bộ không hiện.
 */
import { formatClock, formatDate } from '../../shared/date-format';

/** Một thao tác đã làm trên máy mà web chưa nhận. */
export interface UnsentItem {
  id: string;
  label: string;
  /** Chữ người dùng đã gõ, để chép lại khi phải làm lại. */
  note: string;
  createdAt: string;
  /** `blocked`: đứng sau một việc không gửi được của cùng hồ sơ. */
  state: 'waiting' | 'failed' | 'blocked';
  detail: string | null;
  /** Dòng bắt buộc phải tới web (nhật ký xuất báo cáo): không có nút Bỏ. */
  fixed?: boolean;
}

export interface SyncStatus {
  open: boolean;
  total: number | null;
  takenAt: string | null;
  syncing: boolean;
  offline: boolean;
  needsLogin: boolean;
  stale: boolean;
  error: string | null;
  pending: number;
  unsent: UnsentItem[];
}

async function askApp(path: string, init: RequestInit): Promise<SyncStatus | null> {
  try {
    const response = await fetch(path, { ...init, credentials: 'same-origin' });
    if (!response.ok) return null;
    const body = await response.json() as { sync?: SyncStatus };
    return body.sync?.open ? body.sync : null;
  } catch {
    return null;
  }
}

/** `GET` xem trạng thái, `POST` đồng bộ ngay. `null` khi không có dữ liệu trên máy để nói tới. */
export const readSyncStatus = (method: 'GET' | 'POST' = 'GET'): Promise<SyncStatus | null> => askApp('/_app/sync', { method });

/** Bỏ một việc chưa gửi, kèm các việc sau nó trên cùng hồ sơ. */
export const discardUnsent = (id: string): Promise<SyncStatus | null> => askApp('/_app/queue/discard', { method: 'POST', body: JSON.stringify({ id }) });

const rejected = (status: SyncStatus): number => status.unsent.filter(item => item.state !== 'waiting').length;

/** Dữ liệu trên màn hình đã khác web: vừa gửi xong hết, hoặc vừa có việc bị từ chối. */
export function screenIsOutdated(previous: SyncStatus | null, next: SyncStatus): boolean {
  if (!previous) return false;
  return (previous.pending > 0 && next.pending === 0) || rejected(next) > rejected(previous);
}

export function logoutWarning(status: SyncStatus | null): string | null {
  const count = status?.unsent.length ?? 0;
  if (!count) return null;
  return `Còn ${count} việc chưa gửi lên web. Đăng xuất bây giờ thì dữ liệu vẫn nằm trên máy (đã mã hóa), đăng nhập lại mới gửi tiếp được.`;
}

/** Khóa dữ liệu trên máy (không xóa) để màn đăng nhập hiện lại và lấy phiên web mới. */
export async function lockLocalData(): Promise<boolean> {
  try {
    return (await fetch('/_app/lock', { method: 'POST', credentials: 'same-origin' })).ok;
  } catch {
    return false;
  }
}

export function syncLabel(status: SyncStatus, now: Date = new Date()): string {
  if (status.syncing) return 'Đang tải dữ liệu...';
  if (status.needsLogin) return 'Phiên web đã hết, cần đăng nhập lại';
  if (rejected(status)) return `${rejected(status)} việc không gửi được`;
  if (status.pending) return status.offline ? `Mất mạng, ${status.pending} việc chờ gửi` : `${status.pending} việc chờ gửi`;
  if (!status.takenAt) return status.error ?? 'Chưa có dữ liệu trên máy';
  const day = formatDate(status.takenAt);
  const time = day === formatDate(now) ? formatClock(status.takenAt) : `${formatClock(status.takenAt)} ${day}`;
  if (status.offline) return `Mất mạng, dữ liệu lúc ${time}`;
  return status.error ?? `Dữ liệu lúc ${time}`;
}

/** Đã có dữ liệu mới: không mất mạng, không cần đăng nhập, không còn lệnh ghi chưa tải lại. */
export function syncSucceeded(status: SyncStatus): boolean {
  return Boolean(status.takenAt) && !status.offline && !status.needsLogin && !status.stale && !status.error;
}
