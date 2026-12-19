import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '../../src/components/common/Toaster';
import {
  MAX_VISIBLE_TOASTS, PLAIN_TOAST_MS, UNDO_TOAST_MS, dismissToast, getToasts, pauseToast, resetToasts, resumeToast, runToastAction, showToast,
} from '../../src/services/toast-store';

describe('thông báo ngắn có hoàn tác', () => {
  beforeEach(() => { vi.useFakeTimers(); resetToasts(); });
  afterEach(() => { resetToasts(); vi.useRealTimers(); });

  it('thông báo thường tự tắt sau 6 giây, thông báo có hoàn tác giữ 10 giây', () => {
    showToast({ message: 'Đã lưu.' });
    showToast({ message: 'Đã bỏ theo dõi.', action: { label: 'Hoàn tác', run: () => undefined } });
    expect(getToasts()).toHaveLength(2);
    vi.advanceTimersByTime(PLAIN_TOAST_MS);
    expect(getToasts().map(toast => toast.message)).toEqual(['Đã bỏ theo dõi.']);
    vi.advanceTimersByTime(UNDO_TOAST_MS - PLAIN_TOAST_MS);
    expect(getToasts()).toHaveLength(0);
  });

  it('rê chuột vào thì đồng hồ dừng, rời ra thì đếm lại đủ thời gian', () => {
    const id = showToast({ message: 'Đã lưu.' });
    vi.advanceTimersByTime(PLAIN_TOAST_MS - 1_000);
    pauseToast(id);
    vi.advanceTimersByTime(60_000);
    expect(getToasts()).toHaveLength(1);
    resumeToast(id);
    vi.advanceTimersByTime(PLAIN_TOAST_MS - 1);
    expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(getToasts()).toHaveLength(0);
  });

  it('chỉ giữ tối đa ba thông báo, bỏ cái cũ nhất trước', () => {
    for (let index = 1; index <= MAX_VISIBLE_TOASTS + 2; index += 1) showToast({ message: `Thông báo ${index}` });
    expect(getToasts().map(toast => toast.message)).toEqual(['Thông báo 3', 'Thông báo 4', 'Thông báo 5']);
  });

  it('bấm hoàn tác chạy đúng hành động một lần và tắt thông báo', async () => {
    const run = vi.fn(async () => undefined);
    const id = showToast({ message: 'Đã bỏ tiếp nhận.', action: { label: 'Hoàn tác', run } });
    await runToastAction(id);
    expect(run).toHaveBeenCalledTimes(1);
    expect(getToasts()).toHaveLength(0);
    await runToastAction(id);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('hoàn tác thất bại thì báo lỗi nói rõ lý do, không im lặng', async () => {
    const id = showToast({ message: 'Đã bỏ theo dõi.', action: { label: 'Hoàn tác', run: async () => { throw new Error('Phiên bản hồ sơ đã đổi.'); } } });
    await runToastAction(id);
    const [failure] = getToasts();
    expect(failure.tone).toBe('error');
    expect(failure.message).toBe('Chưa hoàn tác được: Phiên bản hồ sơ đã đổi.');
    expect(failure.action).toBeUndefined();
  });

  it('thông báo không có hành động thì runToastAction không làm gì', async () => {
    const id = showToast({ message: 'Đã lưu.' });
    await runToastAction(id);
    expect(getToasts()).toHaveLength(1);
    dismissToast(id);
    expect(getToasts()).toHaveLength(0);
  });

  it('vùng thông báo là live region, có nút hoàn tác và nút đóng đặt tên rõ', () => {
    showToast({ message: 'Đã bỏ theo dõi chi nhánh Nam Buôn Hồ.', action: { label: 'Hoàn tác', run: () => undefined } });
    const html = renderToStaticMarkup(React.createElement(Toaster));
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Đã bỏ theo dõi chi nhánh Nam Buôn Hồ.');
    expect(html).toContain('>Hoàn tác</button>');
    expect(html).toContain('aria-label="Đóng thông báo"');
  });
});
