import { describe, expect, it } from 'vitest';
import { hydrateReportCatalogConfiguration } from '../../server/src/runtime/persistence';
import { createDefaultReportCatalogConfiguration } from '../../server/src/runtime/state';

/**
 * `restoreDurableLocalState` dựng lại danh mục báo cáo từ `hydrateReportCatalogConfiguration` sau MỌI lần
 * ghi và nạp. Với danh mục chưa ai lưu, nếu hàm này đóng dấu `updatedAt = bây giờ` mỗi lần, thì bản trong
 * bộ nhớ khác bản vừa ghi ở đúng một trường đó, và phép gộp ba chiều báo xung đột thật khi hai instance
 * ghi chen nhau dù họ không hề sửa cùng dữ liệu.
 */
describe('nạp danh mục báo cáo chưa ai lưu', () => {
  const storedDefault = () => ({ ...createDefaultReportCatalogConfiguration(), updatedAt: '2026-01-01T00:00:00.000Z', fields: [] });

  it('giữ nguyên mốc thời gian đã lưu, để hai lần nạp liền nhau cho cùng một kết quả', () => {
    const first = hydrateReportCatalogConfiguration(storedDefault());
    const second = hydrateReportCatalogConfiguration(first);

    expect(first.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(second).toEqual(first);
  });

  it('vẫn dựng lại các trường mặc định của ngày hôm nay thay vì đóng băng bản đã lưu', () => {
    const hydrated = hydrateReportCatalogConfiguration(storedDefault());

    expect(hydrated.fields.length).toBeGreaterThan(0);
    expect(hydrated.fields.map(field => field.key)).toEqual(createDefaultReportCatalogConfiguration().fields.map(field => field.key));
  });

  it('giữ nguyên danh mục mà một quản trị viên đã lưu', () => {
    const saved = { ...storedDefault(), updatedByUserId: 'user-admin', fields: [] };

    expect(hydrateReportCatalogConfiguration(saved)).toBe(saved);
  });

  it('đóng dấu thời gian hiện tại chỉ khi chưa có bản nào được lưu', () => {
    const before = Date.now();
    const created = hydrateReportCatalogConfiguration(undefined);

    expect(Date.parse(created.updatedAt)).toBeGreaterThanOrEqual(before);
  });
});
