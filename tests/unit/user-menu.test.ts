import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { initialsOf } from '../../src/components/common/UserMenu';

describe('chữ cái đầu của tên người dùng', () => {
  it('lấy chữ đầu của tên đầu và tên cuối', () => {
    expect(initialsOf('Trần Đức Bách')).toBe('TB');
    expect(initialsOf('Lê Bá Khánh Linh')).toBe('LL');
  });

  it('một từ thì chỉ một chữ, tên rỗng thì dấu hỏi', () => {
    expect(initialsOf('Admin')).toBe('A');
    expect(initialsOf('   ')).toBe('?');
  });

  it('viết hoa đúng với chữ có dấu', () => {
    expect(initialsOf('đặng văn ân')).toBe('ĐÂ');
  });

  it('bỏ khoảng trắng thừa giữa các từ', () => {
    expect(initialsOf('  Nguyễn   Thị  Hoa ')).toBe('NH');
  });
});

describe('menu tài khoản trên thanh đầu trang', () => {
  const source = readFileSync('src/components/common/UserMenu.tsx', 'utf8');

  it('khai báo đúng vai trò cho trình đọc màn hình', () => {
    expect(source).toContain('aria-haspopup="menu"');
    expect(source).toContain('aria-expanded={open}');
    expect(source).toContain('role="menu"');
    // Đổi mật khẩu, đăng xuất, và cài đặt kết nối chỉ hiện ở bản local chạy qua cổng.
    expect(source.match(/role="menuitem"/g)).toHaveLength(3);
  });

  it('đóng bằng Esc và trả tiêu điểm về nút mở', () => {
    expect(source).toContain("case 'Escape'");
    expect(source).toContain('triggerRef.current?.focus()');
  });

  it('đóng khi bấm ra ngoài', () => {
    expect(source).toContain("document.addEventListener('pointerdown'");
  });

  it('có phím mũi tên, Home và End để di chuyển giữa các mục', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) expect(source).toContain(`case '${key}'`);
  });
});
