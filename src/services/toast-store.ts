/**
 * Thông báo ngắn ở góc màn hình, có thể kèm nút hoàn tác. Thông báo thường tự tắt sau 6 giây;
 * thông báo có nút hoàn tác giữ 10 giây, vì người dùng cần thời gian đọc rồi mới quyết định.
 * Rê chuột hoặc đưa tiêu điểm vào thì tạm dừng đồng hồ, rời ra thì đếm lại từ đầu.
 */
export interface ToastAction {
  label: string;
  run: () => Promise<void> | void;
}

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: ToastAction;
  durationMs: number;
}

export interface ToastInput {
  message: string;
  tone?: Toast['tone'];
  action?: ToastAction;
  durationMs?: number;
}

export const PLAIN_TOAST_MS = 6_000;
export const UNDO_TOAST_MS = 10_000;
/** Quá số này thì bỏ thông báo cũ nhất, để màn hình không bị che bởi một chồng thông báo. */
export const MAX_VISIBLE_TOASTS = 3;

let nextId = 1;
let toasts: readonly Toast[] = [];
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

const publish = (next: readonly Toast[]): void => {
  toasts = next;
  for (const listener of listeners) listener();
};

const startTimer = (toast: Toast): void => {
  clearTimeout(timers.get(toast.id));
  timers.set(toast.id, setTimeout(() => dismissToast(toast.id), toast.durationMs));
};

export function showToast(input: ToastInput): number {
  const toast: Toast = {
    id: nextId++,
    message: input.message,
    tone: input.tone ?? 'info',
    action: input.action,
    durationMs: input.durationMs ?? (input.action ? UNDO_TOAST_MS : PLAIN_TOAST_MS),
  };
  const kept = [...toasts, toast];
  const dropped = kept.slice(0, Math.max(0, kept.length - MAX_VISIBLE_TOASTS));
  for (const old of dropped) { clearTimeout(timers.get(old.id)); timers.delete(old.id); }
  publish(kept.slice(dropped.length));
  startTimer(toast);
  return toast.id;
}

export function dismissToast(id: number): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (toasts.some(toast => toast.id === id)) publish(toasts.filter(toast => toast.id !== id));
}

export function pauseToast(id: number): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
}

export function resumeToast(id: number): void {
  const toast = toasts.find(item => item.id === id);
  if (toast) startTimer(toast);
}

/**
 * Chạy hành động hoàn tác của một thông báo. Thành công thì thông báo biến mất; thất bại thì
 * thay bằng một thông báo lỗi nói rõ lý do, vì người dùng đã tin rằng việc vừa rồi còn đảo lại được.
 */
export async function runToastAction(id: number): Promise<void> {
  const toast = toasts.find(item => item.id === id);
  if (!toast?.action) return;
  pauseToast(id);
  try {
    await toast.action.run();
    dismissToast(id);
  } catch (error) {
    dismissToast(id);
    showToast({ tone: 'error', message: `Chưa hoàn tác được: ${error instanceof Error ? error.message : 'có lỗi không rõ.'}` });
  }
}

export function getToasts(): readonly Toast[] {
  return toasts;
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Chỉ dùng trong test: xóa mọi thông báo và đồng hồ còn treo. */
export function resetToasts(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  toasts = [];
  for (const listener of listeners) listener();
}
