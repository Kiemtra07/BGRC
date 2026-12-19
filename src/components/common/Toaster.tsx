import React, { useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { dismissToast, getToasts, pauseToast, resumeToast, runToastAction, subscribeToasts, type Toast } from '../../services/toast-store';

const ToastItem: React.FC<{ toast: Toast }> = ({ toast }) => {
  const [running, setRunning] = useState(false);
  const undo = async () => {
    setRunning(true);
    try { await runToastAction(toast.id); } finally { setRunning(false); }
  };
  const tone = toast.tone === 'error' ? 'border-red-300 bg-red-50 text-red-900' : 'border-rule bg-white text-slate-800';
  return <li
    data-testid="toast"
    onMouseEnter={() => pauseToast(toast.id)}
    onMouseLeave={() => resumeToast(toast.id)}
    onFocus={() => pauseToast(toast.id)}
    onBlur={() => resumeToast(toast.id)}
    className={`pointer-events-auto flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-semibold shadow-raised ${tone}`}
  >
    <span className="min-w-0 flex-1">{toast.message}</span>
    {toast.action && <button type="button" disabled={running} onClick={() => void undo()} className="min-h-9 shrink-0 rounded-lg px-2 text-sm font-black text-brand-600 hover:bg-brand-50 disabled:opacity-50">{toast.action.label}</button>}
    <button type="button" onClick={() => dismissToast(toast.id)} aria-label="Đóng thông báo" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" aria-hidden="true" /></button>
  </li>;
};

/** Gắn một lần ở gốc ứng dụng. Vùng này là live region nên trình đọc màn hình đọc từng thông báo mới. */
export const Toaster: React.FC = () => {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  return <ul role="status" aria-live="polite" aria-label="Thông báo" className="pointer-events-none fixed inset-x-3 bottom-4 z-[60] mx-auto flex max-w-md flex-col gap-2 sm:inset-x-auto sm:bottom-6 sm:left-6 sm:mx-0">
    {toasts.map(toast => <ToastItem key={toast.id} toast={toast} />)}
  </ul>;
};
