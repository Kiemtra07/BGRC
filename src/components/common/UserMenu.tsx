import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, KeyRound, LogOut, Network } from 'lucide-react';
import { GATEWAY_SETTINGS_PATH, behindGateway } from '../../services/gateway';

interface UserMenuProps {
  fullName: string;
  /** Đơn vị người dùng đang công tác: phòng, chi nhánh hoặc cụm. */
  unit: string;
  /** Vị trí công việc, hiện trong menu để người dùng biết mình đang vào với quyền nào. */
  roleText: string;
  onChangePassword: () => void;
  onLogout: () => void;
}

/** Chữ cái đầu của tên đầu và tên cuối: "Trần Đức Bách" thành "TB". */
export function initialsOf(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0][0];
  const last = words.length > 1 ? words[words.length - 1][0] : '';
  return `${first}${last}`.toLocaleUpperCase('vi-VN');
}

/**
 * Một nút duy nhất cho mọi việc của tài khoản. Trước đây thanh trên cùng có tên, nhãn quyền và hai
 * nút biểu tượng không chữ; ở đây tên người dùng là nút, còn đổi mật khẩu và đăng xuất nằm trong
 * menu với chữ rõ ràng.
 */
export const UserMenu: React.FC<UserMenuProps> = ({ fullName, unit, roleText, onChangePassword, onLogout }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  // Mở menu thì đưa tiêu điểm vào mục đầu tiên để dùng được bằng bàn phím.
  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const moveFocus = (step: number | 'first' | 'last') => {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => Boolean(item));
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = step === 'first' ? 0 : step === 'last' ? items.length - 1 : (current + step + items.length) % items.length;
    items[next].focus();
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    switch (event.key) {
      case 'Escape': event.preventDefault(); close(true); break;
      case 'ArrowDown': event.preventDefault(); moveFocus(1); break;
      case 'ArrowUp': event.preventDefault(); moveFocus(-1); break;
      case 'Home': event.preventDefault(); moveFocus('first'); break;
      case 'End': event.preventDefault(); moveFocus('last'); break;
      case 'Tab': setOpen(false); break;
      default:
    }
  };

  const choose = (action: () => void) => () => {
    close(false);
    action();
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Tài khoản: ${fullName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(current => !current)}
        onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); } }}
        className="flex min-h-11 items-center gap-2.5 rounded-xl border border-white/20 bg-white/10 py-1 pl-1.5 pr-2.5 text-left text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-xs font-black text-brand-600">{initialsOf(fullName)}</span>
        <span className="hidden min-w-0 md:block">
          <span className="block max-w-[200px] truncate text-xs font-bold">{fullName}</span>
          <span className="block max-w-[200px] truncate text-xs text-teal-100">{unit}</span>
        </span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-teal-100 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Tài khoản"
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-rule bg-white text-slate-900 shadow-panel"
        >
          <div className="border-b border-rule px-4 py-3">
            <p className="text-sm font-bold text-slate-900">{fullName}</p>
            {roleText !== fullName && <p className="mt-0.5 text-xs text-slate-600">{roleText}</p>}
            <p className="mt-0.5 text-xs text-slate-500">{unit}</p>
          </div>
          <div className="p-1.5">
            <button ref={element => { itemRefs.current[0] = element; }} type="button" role="menuitem" onClick={choose(onChangePassword)} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <KeyRound aria-hidden="true" className="h-4 w-4 text-slate-500" />Đổi mật khẩu
            </button>
            {behindGateway() && (
              <button ref={element => { itemRefs.current[1] = element; }} type="button" role="menuitem" onClick={choose(() => window.location.assign(GATEWAY_SETTINGS_PATH))} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <Network aria-hidden="true" className="h-4 w-4 text-slate-500" />Cài đặt kết nối
              </button>
            )}
            <button ref={element => { itemRefs.current[2] = element; }} type="button" role="menuitem" onClick={choose(onLogout)} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <LogOut aria-hidden="true" className="h-4 w-4 text-slate-500" />Đăng xuất
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
