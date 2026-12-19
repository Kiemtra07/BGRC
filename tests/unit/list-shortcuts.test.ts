import { describe, expect, it } from 'vitest';
import { moveIndex, shortcutForKey, type ShortcutKeyEvent } from '../../src/lib/list-shortcuts';

const press = (key: string, overrides: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent => ({
  key, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: 'BODY' }, ...overrides,
});

describe('phím tắt danh sách hồ sơ', () => {
  it('đổi phím thành lệnh khi người dùng không gõ chữ', () => {
    expect(shortcutForKey(press('j'))).toBe('next');
    expect(shortcutForKey(press('k'))).toBe('previous');
    expect(shortcutForKey(press('/'))).toBe('search');
    expect(shortcutForKey(press('Enter'))).toBe('open');
    expect(shortcutForKey(press('x'))).toBeNull();
  });

  it('không cướp phím khi đang gõ vào ô nhập, vùng soạn thảo hay danh sách chọn', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'input']) expect(shortcutForKey(press('j', { target: { tagName } }))).toBeNull();
    expect(shortcutForKey(press('/', { target: { tagName: 'DIV', isContentEditable: true } }))).toBeNull();
  });

  it('không cướp Enter của nút và liên kết, nhưng vẫn nhận j và k khi đang đứng trên nút', () => {
    expect(shortcutForKey(press('Enter', { target: { tagName: 'BUTTON' } }))).toBeNull();
    expect(shortcutForKey(press('Enter', { target: { tagName: 'A' } }))).toBeNull();
    expect(shortcutForKey(press('j', { target: { tagName: 'BUTTON' } }))).toBe('next');
  });

  it('bỏ qua tổ hợp có Ctrl, Cmd hoặc Alt để không tranh phím của trình duyệt', () => {
    expect(shortcutForKey(press('j', { ctrlKey: true }))).toBeNull();
    expect(shortcutForKey(press('k', { metaKey: true }))).toBeNull();
    expect(shortcutForKey(press('/', { altKey: true }))).toBeNull();
  });

  it('di chuyển dòng đang chọn, dừng ở hai đầu và xử lý danh sách rỗng', () => {
    expect(moveIndex(-1, 'next', 5)).toBe(0);
    expect(moveIndex(-1, 'previous', 5)).toBe(0);
    expect(moveIndex(0, 'next', 5)).toBe(1);
    expect(moveIndex(4, 'next', 5)).toBe(4);
    expect(moveIndex(0, 'previous', 5)).toBe(0);
    expect(moveIndex(3, 'previous', 5)).toBe(2);
    expect(moveIndex(2, 'next', 0)).toBe(-1);
  });
});
