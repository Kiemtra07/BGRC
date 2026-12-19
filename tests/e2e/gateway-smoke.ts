import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGateway } from '../../server/src/gateway/gateway';
import { ReadCache } from '../../server/src/gateway/read-cache';
import { accounts } from './auth-helpers.mjs';

/**
 * Chạy giao diện đã dựng qua cổng nội bộ, nối tới một API đang chạy (mặc định API dev ở cổng 3001),
 * rồi đăng nhập bằng ô đăng nhập thật. Kiểm: phiên giữ được sau khi tải lại, địa chỉ hồ sơ mở thẳng được,
 * cookie ở localhost không còn Secure, đăng xuất về màn đăng nhập. Sau đó ngắt đường nối tới API và kiểm:
 * tải lại trang vẫn mở được bằng bản đã lưu, có băng báo, và băng báo mất khi có mạng lại.
 * Chạy: npm run dev:api, npx vite build, rồi npx tsx tests/e2e/gateway-smoke.ts
 */
const apiUrl = new URL(process.env.E2E_REMOTE_URL ?? 'http://127.0.0.1:3001');
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const imported = await import(playwrightModule);
const chromium = imported.chromium ?? imported.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(candidate => fs.existsSync(candidate as string));

// Cầu nối giữa cổng và API thật. Đóng cầu nối là cách giả lập mất mạng, mở lại là có mạng lại.
const relayConnections = new Set<import('node:net').Socket>();
const relay = http.createServer((req, res) => {
  if (process.env.E2E_DEBUG) console.log(req.method, req.url);
  const upstream = http.request({ host: apiUrl.hostname, port: apiUrl.port, method: req.method, path: req.url, headers: { ...req.headers, host: apiUrl.host, ...(req.headers.origin ? { origin: apiUrl.origin } : {}) } }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => res.destroy());
  req.pipe(upstream);
});
relay.on('connection', socket => { relayConnections.add(socket); socket.on('close', () => relayConnections.delete(socket)); });
const listenRelay = (relayPort: number) => new Promise<number>(resolve => relay.listen(relayPort, '127.0.0.1', () => resolve((relay.address() as import('node:net').AddressInfo).port)));
const relayPort = await listenRelay(0);
const remoteUrl = `http://127.0.0.1:${relayPort}`;
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-smoke-cache-'));
const gateway = createGateway({ remoteUrl, staticDir: 'dist', cache: new ReadCache({ dir: cacheDir }) });
const { port } = await gateway.start(0);
const appUrl = `http://localhost:${port}`;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [];
page.on('pageerror', (error: Error) => errors.push(error.message));
page.on('console', (message: { type(): string; text(): string }) => {
  if (message.type() === 'error' && !/Failed to load resource|\/api\/v1\/evidence\//.test(message.text())) errors.push(message.text());
});

const fail = (message: string): never => { throw new Error(message); };
try {
  const status = await (await fetch(`${appUrl}/_gateway/status`)).json() as { remote: string };
  if (status.remote !== new URL(remoteUrl).origin) fail(`Trạng thái cổng sai: ${JSON.stringify(status)}`);

  await page.goto(appUrl, { waitUntil: 'networkidle' });
  const { credentials } = accounts.admin;
  await page.getByPlaceholder('Nhập email doanh nghiệp').fill(credentials.username);
  await page.getByPlaceholder('Nhập mật khẩu').fill(credentials.password);
  await page.locator('button[type="submit"]').click();
  const accountButton = page.getByRole('button', { name: /^Tài khoản/ });
  await accountButton.waitFor();

  // Phiên giữ được sau khi tải lại, và cookie không mang Secure.
  await page.reload({ waitUntil: 'networkidle' });
  await accountButton.waitFor();
  const cookies = await page.context().cookies(appUrl);
  const session = cookies.find((cookie: { name: string }) => cookie.name === 'audit_bgs_session');
  if (!session) fail('Không thấy cookie phiên ở localhost.');
  if ((session as { secure: boolean }).secure) fail('Cookie phiên vẫn mang Secure.');

  // Mở thẳng địa chỉ một hồ sơ (cổng phải trả index.html cho đường dẫn của ứng dụng).
  await page.goto(`${appUrl}/ho-so/find-001`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Các mã lỗi của khách hàng').waitFor();

  // Một thao tác ghi đi qua kiểm tra Origin và CSRF của máy chủ: đổi mật khẩu với mật khẩu hiện tại sai phải bị từ chối
  // bằng lỗi nghiệp vụ, không phải 403 CSRF.
  const write = await page.evaluate(async () => {
    const csrf = document.cookie.split('; ').find(item => item.startsWith('audit_bgs_csrf='))?.split('=')[1] ?? '';
    const response = await fetch('/api/v1/auth/password', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(csrf) },
      body: JSON.stringify({ currentPassword: 'mat-khau-sai-co-chu-dich', password: 'Mat-khau-moi-rat-dai-2026' }),
    });
    return { status: response.status, code: (await response.json().catch(() => ({}))).code as string | undefined };
  });
  if (write.status === 403 || write.code?.startsWith('CSRF')) fail(`Thao tác ghi bị chặn qua cổng: ${JSON.stringify(write)}`);
  if (write.status === 404) fail('Đường dẫn đổi mật khẩu không còn; sửa lại bài kiểm tra.');

  await accountButton.click();
  await page.getByRole('menuitem', { name: 'Đăng xuất' }).click();
  await page.getByPlaceholder('Nhập email doanh nghiệp').waitFor();

  // Xem ngoại tuyến: đăng nhập bằng cán bộ chi nhánh, đợi bản đã lưu được ghi, ngắt mạng rồi tải lại trang.
  const officer = accounts.branchInput.credentials;
  await page.getByPlaceholder('Nhập email doanh nghiệp').fill(officer.username);
  await page.getByPlaceholder('Nhập mật khẩu').fill(officer.password);
  await page.locator('button[type="submit"]').click();
  await accountButton.waitFor();
  await page.waitForLoadState('networkidle');
  await page.getByText('Chờ bạn xử lý').first().waitFor();
  const countCacheFiles = () => (fs.readdirSync(cacheDir, { recursive: true }) as string[]).filter(name => String(name).endsWith('.bin')).length;
  for (let attempt = 0; attempt < 40 && countCacheFiles() < 2; attempt += 1) await new Promise(resolve => setTimeout(resolve, 100));
  if (countCacheFiles() < 2) fail(`Bộ nhớ đệm mới có ${countCacheFiles()} bản sau khi mở màn hình.`);
  if (await page.getByTestId('offline-banner').count() > 0) fail('Băng báo ngoại tuyến hiện khi đang có mạng.');

  await new Promise<void>(resolve => { relay.close(() => resolve()); for (const socket of relayConnections) socket.destroy(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('offline-banner').waitFor({ timeout: 15_000 }).catch(() => fail('Mất mạng mà trang không mở được bằng bản đã lưu, hoặc không có băng báo.'));
  await accountButton.waitFor();
  await page.getByText('Chờ bạn xử lý').first().waitFor();
  await page.screenshot({ path: 'tests/e2e/artifacts/gateway-offline.png' });
  const banner = await page.getByTestId('offline-banner').innerText();
  if (!/đã lưu lúc/.test(banner)) fail(`Câu báo ngoại tuyến không đúng: "${banner}"`);

  // Có mạng lại: lần tải kế tiếp hiện dữ liệu thật và băng báo mất.
  await listenRelay(relayPort);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText('Chờ bạn xử lý').first().waitFor();
  if (await page.getByTestId('offline-banner').count() > 0) fail('Băng báo ngoại tuyến vẫn hiện khi đã có mạng lại.');
  await accountButton.click();
  await page.getByRole('menuitem', { name: 'Đăng xuất' }).click();
  await page.getByPlaceholder('Nhập email doanh nghiệp').waitFor();
  for (let attempt = 0; attempt < 40 && countCacheFiles() > 0; attempt += 1) await new Promise(resolve => setTimeout(resolve, 100));
  if (countCacheFiles() > 0) fail('Đăng xuất xong mà bản đã lưu vẫn còn trên đĩa.');

  if (errors.length) fail(`Lỗi console: ${errors.join(' | ')}`);
  console.log(JSON.stringify({ status: 'PASS', remote: status.remote, offlineBanner: true, writeStatus: write.status, writeCode: write.code ?? null }));
} finally {
  await browser.close();
  await gateway.stop();
  relay.close();
  for (const socket of relayConnections) socket.destroy();
  fs.rmSync(cacheDir, { recursive: true, force: true });
}
