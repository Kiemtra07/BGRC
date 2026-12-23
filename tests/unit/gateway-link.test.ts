import { describe, expect, it } from 'vitest';
import { GATEWAY_SETTINGS_PATH, behindGateway, keepsWorkOffline } from '../../src/services/gateway';

/** Chỉ bản local chạy qua cổng nội bộ mới có trang cài đặt kết nối; bản web không được hiện liên kết. */
const page = (tagged: boolean) => ({
  querySelector: (selector: string) => (tagged && selector === 'meta[name="audit-bgs-gateway"]' ? {} : null),
}) as unknown as Document;

describe('liên kết cài đặt kết nối của bản local', () => {
  it('chỉ nhận ra bản local khi cổng đã gắn thẻ vào trang', () => {
    expect(behindGateway(page(true))).toBe(true);
    expect(behindGateway(page(false))).toBe(false);
    expect(behindGateway(undefined)).toBe(false);
  });

  it('bản Portable chỉ có thẻ cổng nên không được coi là giữ thao tác khi mất mạng', () => {
    expect(keepsWorkOffline(page(true))).toBe(false);
  });

  it('trỏ tới trang cài đặt do cổng phục vụ', () => {
    expect(GATEWAY_SETTINGS_PATH).toBe('/_gateway/settings');
  });
});
