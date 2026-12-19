import React, { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface ConfirmOptions {
  title: string;
  /** Nói rõ việc gì sẽ xảy ra và có hoàn tác được không. */
  message: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** `danger` đưa tiêu điểm vào nút Hủy để Enter không xóa nhầm. */
  tone?: 'default' | 'danger';
  /** Với thao tác xóa vĩnh viễn: người dùng phải gõ lại đúng chuỗi này mới bấm được nút xác nhận. */
  typeToConfirm?: string;
}

interface Pending extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

/**
 * Thay cho `window.confirm`. Dùng phần tử `<dialog>` gốc nên trình duyệt lo bẫy tiêu điểm, phím Esc
 * và lớp phủ. Gọi `confirm(...)` và `await` kết quả; nhớ đặt `dialog` vào cây giao diện.
 */
export function useConfirm(): { confirm: (options: ConfirmOptions) => Promise<boolean>; dialog: React.ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>(resolve => {
    // Một hộp thoại đang mở bị thay bằng hộp mới thì coi như đã hủy.
    pendingRef.current?.resolve(false);
    setPending({ ...options, resolve });
  }), []);

  const settle = useCallback((confirmed: boolean) => {
    const current = pendingRef.current;
    if (!current) return;
    current.resolve(confirmed);
    setPending(null);
  }, []);

  const dialog = pending ? <ConfirmDialogView key={pending.title + String(pending.typeToConfirm)} options={pending} onSettle={settle} /> : null;
  return { confirm, dialog };
}

const ConfirmDialogView: React.FC<{ options: ConfirmOptions; onSettle: (confirmed: boolean) => void }> = ({ options, onSettle }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [typed, setTyped] = useState('');
  const danger = options.tone === 'danger';
  const unlocked = !options.typeToConfirm || typed.trim() === options.typeToConfirm;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (danger) cancelRef.current?.focus();
  }, [danger]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onSettle(false); }}
      onClick={event => { if (event.target === ref.current) onSettle(false); }}
      className="w-[min(28rem,calc(100vw-1.5rem))] rounded-2xl border border-rule bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/50"
    >
      <form
        method="dialog"
        onSubmit={event => { event.preventDefault(); if (unlocked) onSettle(true); }}
        className="space-y-4 p-5"
      >
        <h2 id={titleId} className="text-base font-bold text-slate-900">{options.title}</h2>
        <div className="text-sm leading-6 text-slate-600">{options.message}</div>
        {options.typeToConfirm && <label className="block text-xs font-bold text-slate-700">
          Gõ <span className="font-mono">{options.typeToConfirm}</span> để xác nhận
          <input
            value={typed}
            onChange={event => setTyped(event.target.value)}
            autoComplete="off"
            className="mt-1.5 min-h-11 w-full rounded-xl border border-rule px-3 text-sm font-medium outline-none focus:border-brand-500"
          />
        </label>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancelRef} type="button" onClick={() => onSettle(false)} className="min-h-11 rounded-xl px-4 text-sm font-bold text-slate-700 hover:bg-slate-100">
            {options.cancelLabel ?? 'Hủy'}
          </button>
          <button
            type="submit"
            disabled={!unlocked}
            className={`min-h-11 rounded-xl px-4 text-sm font-bold text-white disabled:opacity-40 ${danger ? 'bg-risk-solid hover:bg-risk' : 'bg-brand-500 hover:bg-brand-600'}`}
          >
            {options.confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
};
