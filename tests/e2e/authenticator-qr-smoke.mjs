import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { accounts } from './auth-helpers.mjs';

/**
 * Màn cấp mã Authenticator có mã QR quét được. Quản trị cấp mã cho một tài khoản, mã QR hiện ra, ảnh chụp mã
 * được giải mã bằng OpenCV (nếu máy có Python và cv2) và phải trùng đúng đường dẫn thiết lập hiện cạnh đó.
 * Xong thì thu hồi mã vừa cấp để dữ liệu local về như cũ.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/authenticator-qr-smoke.mjs
 */
const APP_URL = 'http://localhost:3000';
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(candidate => fs.existsSync(candidate));
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
// Lần gõ sai mật khẩu có chủ ý làm /auth/step-up trả 401, nên lỗi tải đó không tính.
page.on('console', message => { if (message.type() === 'error' && !/\/api\/v1\/(evidence\/|auth\/step-up)/.test(message.location().url)) consoleErrors.push(message.text()); });
page.on('pageerror', error => consoleErrors.push(error.message));

const fail = message => { throw new Error(message); };
let issuedUserId = null;
try {
  const { credentials } = accounts.admin;
  await page.context().clearCookies();
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await page.getByPlaceholder('Nhập email doanh nghiệp').fill(credentials.username);
  await page.getByPlaceholder('Nhập mật khẩu').fill(credentials.password);
  await page.locator('button[type="submit"]').click();
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
  consoleErrors.length = 0;

  await page.getByRole('button', { name: 'Cấu hình', exact: true }).click();
  await page.getByRole('button', { name: 'Bảo mật', exact: true }).click();
  const issued = page.waitForResponse(response => /\/admin\/users\/[^/]+\/authenticator$/.test(response.url()) && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Cấp mã', exact: true }).first().click();

  // Thao tác nhạy cảm đòi nhập lại mật khẩu trong hộp thoại của ứng dụng, không phải hộp prompt gốc của trình duyệt.
  const nativeDialogs = [];
  page.on('dialog', dialog => { nativeDialogs.push(dialog.type()); void dialog.dismiss(); });
  const stepUp = page.getByRole('dialog', { name: 'Nhập lại mật khẩu' });
  await stepUp.waitFor();
  const field = stepUp.getByLabel('Mật khẩu hiện tại');
  if (await field.getAttribute('type') !== 'password') fail('Ô nhập lại mật khẩu không ẩn ký tự.');
  await field.fill(`${credentials.password}-sai`);
  await stepUp.getByRole('button', { name: 'Xác nhận' }).click();
  await stepUp.getByRole('alert').waitFor();
  if (await field.inputValue() !== '') fail('Gõ sai mật khẩu mà ô vẫn giữ chữ cũ.');
  await field.fill(credentials.password);
  await stepUp.getByRole('button', { name: 'Xác nhận' }).click();
  const response = await issued;
  if (nativeDialogs.length) fail(`Còn hộp thoại gốc của trình duyệt: ${nativeDialogs.join(', ')}`);
  issuedUserId = response.url().match(/\/admin\/users\/([^/]+)\/authenticator$/)?.[1] ?? null;
  if (response.status() !== 200) fail(`Cấp mã trả ${response.status()}.`);

  const qr = page.getByTestId('qr-code');
  await qr.waitFor();
  const label = await qr.getAttribute('aria-label');
  if (!label?.startsWith('Mã QR thiết lập Authenticator cho ')) fail(`Nhãn mã QR sai: "${label}"`);
  const uri = (await page.locator('dd', { hasText: /^otpauth:\/\// }).first().innerText()).trim();
  if (!uri.startsWith('otpauth://totp/')) fail(`Không thấy đường dẫn thiết lập: "${uri}"`);

  const box = await qr.boundingBox();
  if (!box || box.width < 140 || Math.abs(box.width - box.height) > 1) fail(`Mã QR có kích thước lạ: ${JSON.stringify(box)}`);
  const shot = path.resolve('tests/e2e/artifacts/authenticator-qr.png');
  await qr.screenshot({ path: shot });

  const probe = spawnSync('py', ['-c', 'import cv2'], { encoding: 'utf8' });
  let decoded = 'bỏ qua (máy không có Python với cv2)';
  if (probe.status === 0) {
    const script = [
      'import sys, cv2',
      'img = cv2.imread(sys.argv[1], cv2.IMREAD_GRAYSCALE)',
      'img = cv2.copyMakeBorder(img, 20, 20, 20, 20, cv2.BORDER_CONSTANT, value=255)',
      'text, _, _ = cv2.QRCodeDetector().detectAndDecode(img)',
      'sys.stdout.buffer.write(text.encode("utf-8"))',
    ].join('\n');
    const run = spawnSync('py', ['-c', script, shot], { encoding: 'utf8' });
    decoded = run.stdout;
    if (decoded !== uri) fail(`Mã QR giải ra "${decoded}" khác đường dẫn hiển thị "${uri}".`);
    decoded = 'khớp đường dẫn hiển thị';
  }

  const mobile = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) fail('Màn cấp mã tràn ngang ở 375 px.');
  await page.setViewportSize(mobile ?? { width: 1440, height: 1000 });

  if (consoleErrors.length) fail(`Lỗi console: ${consoleErrors.join(' | ')}`);
  console.log(`authenticator-qr-smoke: OK, giải mã: ${decoded}`);
} finally {
  if (issuedUserId) {
    // Thu hồi mã vừa cấp để dữ liệu local về như cũ.
    await page.evaluate(async id => {
      const csrf = decodeURIComponent(document.cookie.split('; ').find(item => item.startsWith('audit_bgs_csrf='))?.split('=')[1] ?? '');
      await fetch(`/api/v1/admin/users/${id}/authenticator`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ enabled: false }) });
    }, issuedUserId).catch(() => undefined);
  }
  await browser.close();
}
