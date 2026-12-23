/**
 * Bản local chạy qua cổng nội bộ thì cổng gắn thẻ `audit-bgs-gateway` vào index.html. Nhờ vậy giao
 * diện biết có trang cài đặt kết nối để trỏ tới, còn bản web trên máy chủ thì không hiện gì thêm.
 */
export const GATEWAY_SETTINGS_PATH = '/_gateway/settings';

export function behindGateway(page: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  return Boolean(page?.querySelector('meta[name="audit-bgs-gateway"]'));
}

/** Ứng dụng trên máy giữ thao tác lại khi mất mạng, bản Portable thì không. Thẻ do desktop/build-ui.mjs gắn. */
export function keepsWorkOffline(page: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  return Boolean(page?.querySelector('meta[name="audit-bgs-app"]'));
}
