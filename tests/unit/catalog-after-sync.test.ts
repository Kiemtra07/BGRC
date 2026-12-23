import { describe, expect, it } from 'vitest';
import { catalogAfterSync } from '../../src/hooks/useCatalog';

/** Lượt khởi động chỉ mang chi nhánh trong phạm vi và loại báo cáo đang dùng; trang cấu hình cần đủ. */
const bootstrap = { campaigns: [{ id: 'c1' }], branches: [{ id: 'chi-nhanh' }], channels: [{ id: 'dang-dung' }] } as never;
const full = async () => ({ users: [{ id: 'u1' }], orgUnits: [{ id: 'cum' }, { id: 'chi-nhanh' }], channels: [{ id: 'dang-dung' }, { id: 'ngung' }] }) as never;

describe('danh mục sau một lượt đồng bộ', () => {
  it('chưa mở trang cấu hình thì dùng danh mục của lượt khởi động', async () => {
    expect(await catalogAfterSync(bootstrap, false, full)).toEqual({ campaigns: [{ id: 'c1' }], orgUnits: [{ id: 'chi-nhanh' }], channels: [{ id: 'dang-dung' }] });
  });

  it('đã mở trang cấu hình thì giữ bản đầy đủ', async () => {
    expect(await catalogAfterSync(bootstrap, true, full)).toEqual({
      campaigns: [{ id: 'c1' }], users: [{ id: 'u1' }], orgUnits: [{ id: 'cum' }, { id: 'chi-nhanh' }], channels: [{ id: 'dang-dung' }, { id: 'ngung' }],
    });
  });

  it('không lấy được bản đầy đủ thì để nguyên đơn vị và loại báo cáo đang có', async () => {
    expect(await catalogAfterSync(bootstrap, true, async () => { throw new Error('mất mạng'); })).toEqual({ campaigns: [{ id: 'c1' }] });
  });
});
