/**
 * Đóng gói bản local thành một thư mục chạy được trên máy Windows không cài Node:
 *   npm run build:portable -- --remote https://ten-mien.vercel.app
 *
 * Thư mục gồm `node.exe` của máy đang đóng gói, cổng nội bộ gộp thành một tệp, giao diện đã dựng và tệp cấu hình.
 * Đóng gói lại thì giữ nguyên `cau-hinh.env` và `du-lieu` đang có, vì đó là của người dùng.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

function fail(message) {
  console.error(`Không đóng gói được: ${message}`);
  process.exit(1);
}

if (process.platform !== 'win32') fail('gói này chép node.exe của máy đang chạy nên phải đóng gói trên Windows.');
if (!existsSync('dist/index.html')) fail('chưa có giao diện. Chạy npx vite build trước.');

const remoteIndex = process.argv.indexOf('--remote');
let remote = '';
if (remoteIndex >= 0) {
  const value = process.argv[remoteIndex + 1] ?? '';
  if (!URL.canParse(value)) fail('sau --remote cần địa chỉ bản web, ví dụ https://ten-mien.vercel.app.');
  remote = new URL(value).origin;
}

const out = path.resolve('dist-portable', 'AuditBGS-local');
mkdirSync(out, { recursive: true });

await build({
  entryPoints: ['server/src/gateway/cli.ts'],
  outfile: path.join(out, 'gateway.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  // `dotenv` là CommonJS và gọi `require`, thứ mà tệp ESM không tự có.
  banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
  logLevel: 'warning',
});

copyFileSync(process.execPath, path.join(out, 'node.exe'));
rmSync(path.join(out, 'giao-dien'), { recursive: true, force: true });
cpSync('dist', path.join(out, 'giao-dien'), { recursive: true });

/** Tệp cho Windows cần xuống dòng kiểu CRLF. */
const write = (name, lines) => writeFileSync(path.join(out, name), `${lines.join('\r\n')}\r\n`, 'utf8');

write('Chay-AuditBGS.cmd', [
  '@echo off',
  'chcp 65001 >nul',
  'title AuditBGS local',
  'set "DOTENV_CONFIG_PATH=%~dp0cau-hinh.env"',
  'set "GATEWAY_STATIC_DIR=%~dp0giao-dien"',
  'set "GATEWAY_CACHE_DIR=%~dp0du-lieu\\bo-dem"',
  'set "GATEWAY_SETTINGS_FILE=%~dp0du-lieu\\proxy.json"',
  '"%~dp0node.exe" "%~dp0gateway.mjs"',
  'pause',
]);

const configPath = path.join(out, 'cau-hinh.env');
const keptConfig = existsSync(configPath);
if (!keptConfig) {
  write('cau-hinh.env', [
    '# Cấu hình bản local AuditBGS. Sửa xong thì đóng cửa sổ đang chạy rồi mở lại.',
    '# Địa chỉ bản web, chỉ tên miền.',
    `REMOTE_URL=${remote}`,
    '# Cổng trên máy này, và có tự mở trình duyệt hay không.',
    'GATEWAY_PORT=3100',
    'GATEWAY_OPEN=true',
    '',
    '# Proxy nên đặt trên trang http://localhost:3100/_gateway/settings. Cài đặt lưu ở đó',
    '# được ưu tiên hơn các dòng dưới đây.',
    '# Proxy, theo mục Network Settings của Firefox:',
    '#   none   = No proxy',
    '#   auto   = Auto-detect proxy settings',
    '#   system = Use system proxy settings (mặc định)',
    '#   manual = Manual proxy configuration',
    '#   pac    = Automatic proxy configuration URL',
    'GATEWAY_PROXY_MODE=system',
    '',
    '# Các ô dưới đây dùng khi GATEWAY_PROXY_MODE=manual. Bỏ dấu # ở đầu dòng cần điền.',
    '# HTTP Proxy',
    '# GATEWAY_PROXY_HTTP=proxy.congty.vn:8080',
    '# Also use this proxy for HTTPS',
    '# GATEWAY_PROXY_USE_HTTP_FOR_HTTPS=true',
    '# HTTPS Proxy',
    '# GATEWAY_PROXY_HTTPS=',
    '# SOCKS Host, phiên bản 4 hoặc 5, và Proxy DNS when using SOCKS',
    '# GATEWAY_PROXY_SOCKS=',
    '# GATEWAY_PROXY_SOCKS_VERSION=5',
    '# GATEWAY_PROXY_SOCKS_REMOTE_DNS=true',
    '# No proxy for',
    '# GATEWAY_NO_PROXY=localhost, <local>',
    '',
    '# Dùng khi GATEWAY_PROXY_MODE=pac',
    '# GATEWAY_PROXY_PAC_URL=http://wpad.congty.vn/wpad.dat',
    '',
    '# Proxy đòi đăng nhập kiểu Basic. Mật khẩu nằm nguyên văn trong tệp này, ai cầm thư mục đều đọc được.',
    '# Mật khẩu có dấu # thì đặt trong dấu nháy kép.',
    '# GATEWAY_PROXY_USER=',
    '# GATEWAY_PROXY_PASSWORD=',
    '',
    '# Bản lưu để xem khi mất mạng. Đặt off để không lưu gì trên máy.',
    '# GATEWAY_CACHE=on',
  ]);
}

write('HUONG-DAN.txt', [
  'AuditBGS bản local (portable)',
  '',
  'Bản này mở giao diện trên máy bạn và dùng tài khoản, hồ sơ của bản web. Không cần cài Node.',
  '',
  '1. Chép cả thư mục này vào máy hoặc USB.',
  '2. Nhấp đúp Chay-AuditBGS.cmd. Trình duyệt tự mở trang đăng nhập.',
  '3. Đăng nhập bằng tài khoản của bản web.',
  '4. Xong việc thì đăng xuất rồi đóng cửa sổ đen.',
  '',
  'Đặt proxy: mở http://localhost:3100/_gateway/settings, hoặc bấm Cài đặt kết nối ở màn đăng nhập.',
  'Trang đó có nút Thử kết nối, lưu là dùng ngay. Cài đặt nằm trong du-lieu\\proxy.json.',
  'Địa chỉ bản web sửa trong cau-hinh.env bằng Notepad.',
  'Địa chỉ http://localhost:3100/_gateway/status cho biết đang đi ra mạng bằng cách nào.',
  'Thư mục du-lieu giữ bản lưu đã mã hóa để xem khi mất mạng. Đăng xuất là xóa.',
  '',
  'node.exe là Node.js, giấy phép MIT: https://github.com/nodejs/node/blob/main/LICENSE',
]);

console.log(`Đã đóng gói vào ${out}`);
if (keptConfig) console.log('Giữ nguyên cau-hinh.env đang có.');
else if (!remote) console.log('Chưa có địa chỉ bản web: điền REMOTE_URL trong cau-hinh.env trước khi chạy.');
