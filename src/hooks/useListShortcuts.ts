import { useEffect, useRef, useState } from 'react';
import { moveIndex, shortcutForKey } from '../lib/list-shortcuts';

interface Options {
  /** Chỉ lắng nghe khi danh sách đang hiện và không có hộp thoại nào che. */
  enabled: boolean;
  /** Số dòng đang hiển thị. */
  count: number;
  onOpen(index: number): void;
  /** Bộ chọn CSS của ô tìm kiếm để phím / nhảy tới. */
  searchSelector: string;
}

/** Trả về vị trí dòng đang chọn (-1 là chưa chọn) cùng hàm đặt lại khi người dùng bấm chuột vào dòng khác. */
export function useListShortcuts({ enabled, count, onOpen, searchSelector }: Options): { activeIndex: number; setActiveIndex(index: number): void } {
  const [activeIndex, setActiveIndex] = useState(-1);
  const latest = useRef({ activeIndex, count, onOpen, searchSelector });
  latest.current = { activeIndex, count, onOpen, searchSelector };

  // Danh sách đổi (lọc, tải thêm, tìm lại) thì vị trí cũ không còn nghĩa.
  useEffect(() => { setActiveIndex(-1); }, [count, enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.repeat && event.key === 'Enter')) return;
      // Hộp thoại đang mở thì phím thuộc về hộp thoại.
      if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) return;
      const shortcut = shortcutForKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, target: event.target instanceof HTMLElement ? event.target : null });
      if (!shortcut) return;
      const { activeIndex: current, count: total, onOpen: open, searchSelector: selector } = latest.current;
      if (shortcut === 'search') {
        const input = document.querySelector<HTMLElement>(selector);
        if (!input) return;
        event.preventDefault();
        input.focus();
        return;
      }
      if (shortcut === 'open') {
        if (current < 0 || current >= total) return;
        event.preventDefault();
        open(current);
        return;
      }
      if (total === 0) return;
      event.preventDefault();
      setActiveIndex(moveIndex(current, shortcut, total));
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  // Giữ dòng đang chọn trong tầm nhìn khi đi qua một danh sách dài.
  useEffect(() => {
    if (activeIndex < 0) return;
    document.querySelector('[data-list-row-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  return { activeIndex, setActiveIndex };
}
