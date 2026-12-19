import 'dotenv/config';
import path from 'node:path';
import { createGateway } from './gateway';
import { ReadCache } from './read-cache';
import { ProxySetupError, type ProxySettings } from './proxy-settings';

/**
 * Chạy bản local nối thẳng vào bản web: `npm run local:online`.
 * Cần REMOTE_URL (địa chỉ bản web). Giao diện lấy từ thư mục dist, nên dựng trước bằng `npx vite build`.
 * Cấu hình proxy theo bố cục của Firefox, xem docs/BAN_LOCAL_NOI_BAN_WEB.md.
 */
function fail(message: string): never {
  console.error(`Không khởi động được cổng nội bộ: ${message}`);
  process.exit(1);
}

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

function flag(name: string): boolean | undefined {
  const value = env(name)?.toLowerCase();
  if (value === undefined) return undefined;
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fail(`${name} chỉ nhận true hoặc false.`);
}

const remoteUrl = env('REMOTE_URL');
if (!remoteUrl) fail('thiếu REMOTE_URL. Đặt địa chỉ bản web, ví dụ REMOTE_URL=https://ten-mien.vercel.app trong .env.');

const modes = ['none', 'auto', 'system', 'manual', 'pac'] as const;
const modeText = (env('GATEWAY_PROXY_MODE') ?? 'system').toLowerCase();
const mode = modes.find(item => item === modeText);
if (!mode) fail(`GATEWAY_PROXY_MODE chỉ nhận ${modes.join(', ')}.`);

const socksVersionText = env('GATEWAY_PROXY_SOCKS_VERSION') ?? '5';
if (socksVersionText !== '4' && socksVersionText !== '5') fail('GATEWAY_PROXY_SOCKS_VERSION chỉ nhận 4 hoặc 5.');

const proxy: ProxySettings = {
  mode,
  http: env('GATEWAY_PROXY_HTTP'),
  https: env('GATEWAY_PROXY_HTTPS'),
  socks: env('GATEWAY_PROXY_SOCKS'),
  socksVersion: socksVersionText === '4' ? 4 : 5,
  socksRemoteDns: flag('GATEWAY_PROXY_SOCKS_REMOTE_DNS'),
  useHttpForHttps: flag('GATEWAY_PROXY_USE_HTTP_FOR_HTTPS'),
  pacUrl: env('GATEWAY_PROXY_PAC_URL'),
  noProxy: env('GATEWAY_NO_PROXY'),
  username: env('GATEWAY_PROXY_USER'),
  password: process.env.GATEWAY_PROXY_PASSWORD || undefined,
};

const port = Number(process.env.GATEWAY_PORT ?? 3100);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('GATEWAY_PORT phải là số cổng từ 1 đến 65535.');

let gateway;
try {
  const cacheOff = ['off', '0', 'false'].includes((env('GATEWAY_CACHE') ?? 'on').toLowerCase());
  const cache = cacheOff ? undefined : new ReadCache({ dir: env('GATEWAY_CACHE_DIR') ?? path.join(process.cwd(), 'data', 'gateway-cache') });
  void cache?.sweep().catch(() => undefined);
  gateway = createGateway({ remoteUrl, staticDir: process.env.GATEWAY_STATIC_DIR ?? 'dist', proxy, cache });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

// Địa chỉ proxy sai thì dừng ngay. Tệp PAC chưa tải được thì chỉ cảnh báo, vì mạng có thể chưa sẵn sàng như Firefox vẫn mở.
let network: string;
try {
  network = await gateway.network();
} catch (error) {
  if (!(error instanceof ProxySetupError)) throw error;
  if (error.code !== 'PROXY_PAC_FAILED') fail(error.message);
  console.warn(`Cảnh báo: ${error.message}`);
  network = 'chưa xác định được proxy';
}

const address = await gateway.start(port).catch((error: NodeJS.ErrnoException) => {
  fail(error.code === 'EADDRINUSE' ? `cổng ${port} đang có chương trình khác dùng. Đặt GATEWAY_PORT khác.` : error.message);
});
console.log(`Bản local chạy tại http://localhost:${address.port}`);
console.log(`Nối tới ${gateway.remote.origin}, ${network}.`);
console.log('Đăng nhập bằng tài khoản của bản web. Nhấn Ctrl+C để tắt.');

const shutdown = () => { void gateway.stop().then(() => process.exit(0)); };
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
