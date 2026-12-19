import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, ApiError } from '../../services/api';

interface Pending {
  purpose: string;
  resolve: (confirmed: boolean) => void;
}

/**
 * Hỏi lại mật khẩu của người đang đăng nhập trước một thao tác nhạy cảm của quản trị.
 * Thay cho `window.prompt`, vốn hiện mật khẩu thành chữ rõ và không cho thử lại khi gõ sai.
 * `stepUp("đặt lại mật khẩu")` mở hộp thoại, gọi máy chủ xác thực lại, và trả true khi xong, false khi người dùng hủy.
 * Gõ sai thì lỗi hiện ngay trong hộp để thử lại; máy chủ đòi mã Authenticator thì hộp hiện thêm ô nhập mã.
 */
export function useStepUp(): { stepUp: (purpose: string) => Promise<boolean>; dialog: React.ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const stepUp = useCallback((purpose: string) => new Promise<boolean>(resolve => {
    pendingRef.current?.resolve(false);
    setPending({ purpose, resolve });
  }), []);

  const settle = useCallback((confirmed: boolean) => {
    const current = pendingRef.current;
    if (!current) return;
    current.resolve(confirmed);
    setPending(null);
  }, []);

  return { stepUp, dialog: pending ? <StepUpDialogView key={pending.purpose} purpose={pending.purpose} onSettle={settle} /> : null };
}

const StepUpDialogView: React.FC<{ purpose: string; onSettle: (confirmed: boolean) => void }> = ({ purpose, onSettle }) => {
  const ref = useRef<HTMLDialogElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    passwordRef.current?.focus();
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    try {
      await api.stepUp({ password, ...(needsMfa && mfaCode ? { mfaCode } : {}) });
      onSettle(true);
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'MFA_REQUIRED') setNeedsMfa(true);
      setError(reason instanceof Error ? reason.message : 'Chưa xác nhận được. Thử lại sau ít phút.');
      setPassword('');
      passwordRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); if (!busy) onSettle(false); }}
      onClick={event => { if (event.target === ref.current && !busy) onSettle(false); }}
      className="w-[min(28rem,calc(100vw-1.5rem))] rounded-2xl border border-rule bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/50"
    >
      <form method="dialog" onSubmit={event => void submit(event)} className="space-y-4 p-5">
        <h2 id={titleId} className="text-base font-bold text-slate-900">Nhập lại mật khẩu</h2>
        <p className="text-sm leading-6 text-slate-600">Thao tác này cần xác nhận lại. Nhập mật khẩu hiện tại của bạn để {purpose}.</p>
        {error && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{error}</p>}
        <label className="block text-xs font-bold text-slate-700">Mật khẩu hiện tại
          <input
            ref={passwordRef}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-xl border border-rule px-3 text-sm font-medium outline-none focus:border-brand-500"
          />
        </label>
        {needsMfa && <label className="block text-xs font-bold text-slate-700">Mã Authenticator (6 chữ số)
          <input
            value={mfaCode}
            onChange={event => setMfaCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            className="mt-1.5 min-h-11 w-full rounded-xl border border-rule px-3 text-sm font-medium outline-none focus:border-brand-500"
          />
        </label>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" disabled={busy} onClick={() => onSettle(false)} className="min-h-11 rounded-xl px-4 text-sm font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50">Hủy</button>
          <button type="submit" disabled={busy || !password || (needsMfa && mfaCode.length !== 6)} className="min-h-11 rounded-xl bg-brand-500 px-4 text-sm font-bold text-white hover:bg-brand-600 disabled:opacity-40">{busy ? 'Đang xác nhận' : 'Xác nhận'}</button>
        </div>
      </form>
    </dialog>
  );
};
