/**
 * Phím tắt cho danh sách hồ sơ: J xuống dòng kế, K lên dòng trước, Enter mở dòng đang chọn,
 * dấu / nhảy tới ô tìm kiếm. Hàm ở đây thuần túy để kiểm được mà không cần trình duyệt;
 * phần gắn vào trang nằm ở `useListShortcuts`.
 */
export type ListShortcut = 'next' | 'previous' | 'open' | 'search';

export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
}

const TEXT_TARGETS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
/** Enter trên các phần tử này đã có việc của nó (bấm nút, theo liên kết). */
const ACTIVATABLE_TARGETS = new Set(['BUTTON', 'A', 'SUMMARY']);

export function shortcutForKey(event: ShortcutKeyEvent): ListShortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const tag = event.target?.tagName?.toUpperCase() ?? '';
  // Đang gõ thì phím là chữ, không phải lệnh.
  if (TEXT_TARGETS.has(tag) || event.target?.isContentEditable) return null;
  switch (event.key) {
    case 'j': return 'next';
    case 'k': return 'previous';
    case '/': return 'search';
    case 'Enter': return ACTIVATABLE_TARGETS.has(tag) ? null : 'open';
    default: return null;
  }
}

/** Dòng đang chọn sau một lần bấm; -1 là chưa chọn dòng nào. Dừng ở hai đầu, không quay vòng. */
export function moveIndex(current: number, shortcut: 'next' | 'previous', count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return 0;
  return shortcut === 'next' ? Math.min(current + 1, count - 1) : Math.max(current - 1, 0);
}
