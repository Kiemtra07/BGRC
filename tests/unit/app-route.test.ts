import { describe, expect, it } from 'vitest';
import { AdminTab, adminTabSlugs, parseRoute, routeToPath } from '../../src/lib/app-route';
import { describeDeadline } from '../../src/components/portal/MyWorkList';

describe('đường dẫn từng màn hình', () => {
  it('đi qua lại giữa đường dẫn và màn hình mà không mất thông tin', () => {
    const routes = [
      { surface: 'CASES' as const },
      { surface: 'CASES' as const, findingId: 'find-003' },
      { surface: 'IMPORT' as const },
      { surface: 'REPORTS' as const },
      { surface: 'ADMIN' as const },
      { surface: 'ADMIN' as const, adminTab: 'SECURITY' as const },
      { surface: 'ADMIN' as const, adminTab: 'AUDIT_LOG' as const },
    ];
    for (const route of routes) expect(parseRoute(routeToPath(route))).toEqual(route);
  });

  it('mã hồ sơ có ký tự đặc biệt vẫn khôi phục đúng', () => {
    const route = { surface: 'CASES' as const, findingId: 'a/b c?d' };
    expect(routeToPath(route)).toBe('/ho-so/a%2Fb%20c%3Fd');
    expect(parseRoute(routeToPath(route))).toEqual(route);
  });

  it('mỗi tab của màn Cấu hình có một đường dẫn riêng và không trùng nhau', () => {
    const slugs = Object.values(adminTabSlugs);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const tab of Object.keys(adminTabSlugs) as AdminTab[]) {
      expect(parseRoute(routeToPath({ surface: 'ADMIN', adminTab: tab }))).toEqual({ surface: 'ADMIN', adminTab: tab });
    }
  });

  it('trả về null với đường dẫn lạ để nơi gọi tự xử lý', () => {
    expect(parseRoute('/reset-password')).toBeNull();
    expect(parseRoute('/ho-so')).toBeNull();
    expect(parseRoute('/ho-so/a/b')).toBeNull();
    expect(parseRoute('/bao-cao/them')).toBeNull();
    expect(parseRoute('/cau-hinh/khong-co')).toBeNull();
    expect(parseRoute('/cau-hinh/bao-mat/them')).toBeNull();
    expect(parseRoute('/ho-so/%E0%A4%A')).toBeNull();
  });
});

describe('mô tả hạn xử lý trong danh sách việc của tôi', () => {
  const now = new Date(2026, 11, 19, 15, 30);

  it('tính theo ngày lịch, không theo giờ', () => {
    expect(describeDeadline(new Date(2026, 11, 19, 0, 0).toISOString(), now).text).toMatch(/^Hạn hôm nay/);
    expect(describeDeadline(new Date(2026, 11, 22, 23, 0).toISOString(), now).text).toMatch(/^Còn 3 ngày/);
  });

  it('đánh dấu trễ hạn và đếm số ngày quá', () => {
    const late = describeDeadline(new Date(2026, 11, 14, 9, 0).toISOString(), now);
    expect(late.late).toBe(true);
    expect(late.text).toMatch(/^Quá 5 ngày/);
  });

  it('không vỡ khi thiếu hạn', () => {
    expect(describeDeadline('', now)).toEqual({ text: 'Chưa có hạn', late: false });
  });
});
