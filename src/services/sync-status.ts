/**
 * Trạng thái dữ liệu trên máy của ứng dụng. Ứng dụng trả lời `/_app/sync`; bản web và bản Portable
 * không có địa chỉ đó nên nút Đồng bộ không hiện.
 */
import { formatClock, formatDate } from '../../shared/date-format';

export interface SyncStatus {
  open: boolean;
  total: number | null;
  takenAt: string | null;
  syncing: boolean;
  offline: boolean;
  needsLogin: boolean;
  stale: boolean;
  error: string | null;
}

/** `GET` xem trạng thái, `POST` đồng bộ ngay. `null` khi không có dữ liệu trên máy để nói tới. */
export async function readSyncStatus(method: 'GET' | 'POST' = 'GET'): Promise<SyncStatus | null> {
  try {
    const response = await fetch('/_app/sync', { method, credentials: 'same-origin' });
    if (!response.ok) return null;
    const body = await response.json() as { sync?: SyncStatus };
    return body.sync?.open ? body.sync : null;
  } catch {
    return null;
  }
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
