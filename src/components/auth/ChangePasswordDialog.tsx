import React, { useState } from 'react';
import { api } from '../../services/api';

/**
 * Hộp đổi mật khẩu của chính người đang đăng nhập. Giữ ô nhập trong chính hộp này: đóng hộp thì mật
 * khẩu đã gõ cũng mất theo, không nằm lại ở màn hình chính.
 */
export const ChangePasswordDialog: React.FC<{
  onClose: () => void;
  /** Gọi sau khi đổi thành công. Mật khẩu mới làm phiên cũ hết dùng được nên nơi gọi phải đăng xuất. */
  onChanged: () => void;
}> = ({ onClose, onChanged }) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await api.changePassword({ currentPassword: currentPassword || undefined, password: newPassword });
      setMessage('Đã đổi mật khẩu. Đăng nhập lại bằng mật khẩu mới.');
      setCurrentPassword(''); setNewPassword('');
      // Chờ một nhịp để người dùng đọc thông báo. Đăng xuất vẫn chạy kể cả khi hộp bị đóng trong lúc chờ.
      window.setTimeout(() => { onClose(); onChanged(); }, 1200);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Không thể đổi mật khẩu.'); }
  };

  return <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/70 p-4"><form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl"><div className="flex items-center justify-between"><h2 className="text-base font-bold">Đổi mật khẩu</h2><button type="button" onClick={onClose} aria-label="Đóng" className="text-slate-500">×</button></div><p className="text-xs text-slate-500">Mật khẩu mới dài ít nhất 12 ký tự. Đổi xong bạn sẽ phải đăng nhập lại.</p>{message && <div role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">{message}</div>}<input type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} required placeholder="Mật khẩu hiện tại" className="min-h-11 w-full rounded-xl border border-rule px-3 text-sm" /><input type="password" autoComplete="new-password" minLength={12} required value={newPassword} onChange={event => setNewPassword(event.target.value)} placeholder="Mật khẩu mới" className="min-h-11 w-full rounded-xl border border-rule px-3 text-sm" /><button type="submit" className="min-h-11 w-full rounded-xl bg-brand-500 text-sm font-bold text-white">Lưu mật khẩu</button></form></div>;
};
