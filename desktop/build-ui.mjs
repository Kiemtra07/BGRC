/**
 * Dựng giao diện cho ứng dụng trên máy vào desktop/ui: giao diện của bản web cộng trang cài đặt proxy
 * của bản Portable. Chạy từ thư mục gốc:
 *   node node_modules/tsx/dist/cli.mjs desktop/build-ui.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS_PAGE, SETTINGS_SCRIPT } from '../server/src/gateway/settings-page.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'desktop', 'ui');

// Ứng dụng luôn gọi /api cùng địa chỉ, nên bỏ địa chỉ API riêng có thể đặt trong .env.
execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', out, '--emptyOutDir'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_API_BASE_URL: '' },
});

const gatewayHint = 'Không gọi được cổng nội bộ. Cửa sổ chạy AuditBGS còn mở không?';
if (!SETTINGS_SCRIPT.includes(gatewayHint)) throw new Error('Câu báo lỗi của trang cài đặt đã đổi, sửa lại build-ui.mjs.');

mkdirSync(path.join(out, '_gateway'), { recursive: true });
writeFileSync(path.join(out, '_gateway', 'settings.html'), SETTINGS_PAGE);
writeFileSync(
  path.join(out, '_gateway', 'settings.js'),
  SETTINGS_SCRIPT.replace(gatewayHint, 'Không gọi được phần nối mạng của ứng dụng. Đóng ứng dụng rồi mở lại.'),
);
console.log(`Đã dựng giao diện vào ${out}`);
