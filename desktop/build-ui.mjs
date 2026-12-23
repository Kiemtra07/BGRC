/**
 * Dựng giao diện cho ứng dụng trên máy vào desktop/ui: giao diện của bản web cộng trang cài đặt proxy
 * của bản Portable. Chạy từ thư mục gốc:
 *   node node_modules/tsx/dist/cli.mjs desktop/build-ui.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// Đánh dấu bản giao diện của ứng dụng: nó giữ thao tác khi mất mạng, nên chữ báo khác bản Portable.
const index = path.join(out, 'index.html');
const page = readFileSync(index, 'utf8');
if (!page.includes('</head>')) throw new Error('index.html không có thẻ đóng head.');
writeFileSync(index, page.replace('</head>', '<meta name="audit-bgs-app" content="queue"></head>'));

mkdirSync(path.join(out, '_gateway'), { recursive: true });
writeFileSync(path.join(out, '_gateway', 'settings.html'), SETTINGS_PAGE);
writeFileSync(
  path.join(out, '_gateway', 'settings.js'),
  SETTINGS_SCRIPT.replace(gatewayHint, 'Không gọi được phần nối mạng của ứng dụng. Đóng ứng dụng rồi mở lại.'),
);
console.log(`Đã dựng giao diện vào ${out}`);
