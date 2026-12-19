import { describe, expect, it } from 'vitest';
import { AdminTab, adminTabSlugs, parseRoute, routeToPath, searchParamKeys } from '../../src/lib/app-route';
import { criteriaToQuery, emptySearchCriteria, sameCriteria } from '../../src/components/portal/QueueSearchPanel';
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

  describe('điều kiện tìm kiếm trên địa chỉ', () => {
    it('danh sách khóa cho phép khớp từng trường của điều kiện tìm kiếm', () => {
      expect([...searchParamKeys].sort()).toEqual(Object.keys(emptySearchCriteria()).sort());
    });

    it('đi qua lại giữa điều kiện và địa chỉ, kể cả chữ có dấu và ký tự đặc biệt', () => {
      const search = { search: 'Công ty & "Cà phê" 50%', slaStatus: 'OVERDUE', branchCode: '635' };
      const path = routeToPath({ surface: 'CASES', search });
      expect(path.startsWith('/?')).toBe(true);
      expect(parseRoute(path)).toEqual({ surface: 'CASES', search });
    });

    it('trang gốc không có điều kiện vẫn là "/" và không thêm dấu hỏi', () => {
      expect(routeToPath({ surface: 'CASES', search: {} })).toBe('/');
      expect(routeToPath({ surface: 'CASES', search: { search: '   ' } })).toBe('/');
      expect(parseRoute('/')).toEqual({ surface: 'CASES' });
      expect(parseRoute('/?')).toEqual({ surface: 'CASES' });
    });

    it('bỏ qua tham số lạ và giá trị rỗng, giữ lại phần hợp lệ', () => {
      expect(parseRoute('/?utm_source=mail&slaStatus=OVERDUE&errorCode=&token=bi-mat')).toEqual({ surface: 'CASES', search: { slaStatus: 'OVERDUE' } });
    });

    it('điều kiện chỉ nằm trên trang gốc, không lẫn vào màn khác hay đường dẫn lạ', () => {
      expect(routeToPath({ surface: 'REPORTS', search: { search: 'abc' } })).toBe('/bao-cao');
      expect(routeToPath({ surface: 'CASES', findingId: 'find-001', search: { search: 'abc' } })).toBe('/ho-so/find-001');
      expect(parseRoute('/bao-cao?search=abc')).toEqual({ surface: 'REPORTS' });
      expect(parseRoute('/reset-password?token=abc')).toBeNull();
    });

    it('điều kiện đã gửi đi và điều kiện đọc lại từ địa chỉ coi như một', () => {
      const sent = { ...emptySearchCriteria(), campaignId: 'campaign-regular-2026', search: 'Tây Nguyên', specialOnly: 'true' };
      const route = parseRoute(routeToPath({ surface: 'CASES', search: criteriaToQuery(sent) }));
      expect(sameCriteria({ ...emptySearchCriteria(), ...route?.search }, sent)).toBe(true);
      expect(sameCriteria({ ...sent, search: 'khác' }, sent)).toBe(false);
    });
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
