import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Hộp đổi mật khẩu của người đang đăng nhập (ChangePasswordDialog). Request đổi mật khẩu được chặn
 * và trả lời giả, nên mật khẩu thật của tài khoản thử không bao giờ đổi. Kiểm ba điều:
 *   1. đóng hộp thì ô nhập sạch, mở lại không còn chữ đã gõ;
 *   2. máy chủ từ chối thì lỗi hiện trong hộp, hộp còn mở và người dùng vẫn đăng nhập;
 *   3. thành công thì hiện thông báo, xoá ô nhập, rồi tự đăng xuất về màn đăng nhập.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/change-password-dialog-smoke.mjs
 */
const APP_URL = 'http://localhost:3000';
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(candidate => fs.existsSync(candidate));
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('pageerror', error => consoleErrors.push(error.message));

const fail = message => { throw new Error(message); };
// Giá trị giả dựng cho bài này, không phải mật khẩu của ai.
const typedCurrent = 'gia-tri-thu-hien-tai';
const typedNew = 'gia-tri-thu-moi-du-dai';

const heading = () => page.getByRole('heading', { name: 'Đổi mật khẩu' });
const currentField = () => page.getByPlaceholder('Mật khẩu hiện tại');
const newField = () => page.getByPlaceholder('Mật khẩu mới');

const openDialog = async () => {
  await page.getByRole('button', { name: /^Tài khoản/ }).click();
  await page.getByRole('menu', { name: 'Tài khoản' }).getByRole('menuitem', { name: 'Đổi mật khẩu' }).click();
  await heading().waitFor();
};

try {
  await loginAs(page, 'admin');
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();

  // 1. Đóng hộp thì ô nhập sạch.
  await openDialog();
  await currentField().fill(typedCurrent);
  await newField().fill(typedNew);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await heading().waitFor({ state: 'detached' });
  await openDialog();
  if ((await currentField().inputValue()) !== '' || (await newField().inputValue()) !== '') fail('Mở lại hộp còn chữ đã gõ ở lần trước.');

  // 2. Máy chủ từ chối: lỗi hiện trong hộp, hộp còn mở, vẫn đăng nhập.
  let rejectNext = true;
  let requests = 0;
  await page.route('**/api/v1/auth/password', async route => {
    requests += 1;
    if (rejectNext) {
      await route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({ type: 'about:blank', title: 'Mật khẩu hiện tại không đúng', status: 422, detail: 'Mật khẩu hiện tại không đúng.', code: 'INVALID_CURRENT_PASSWORD' }),
      });
    } else {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: { id: 'user-admin' } }) });
    }
  });
  await currentField().fill(typedCurrent);
  await newField().fill(typedNew);
  await page.getByRole('button', { name: 'Lưu mật khẩu' }).click();
  await page.getByRole('alert').filter({ hasText: 'Mật khẩu hiện tại không đúng' }).waitFor();
  if (!(await heading().isVisible())) fail('Hộp bị đóng sau khi máy chủ từ chối.');
  if (await page.getByPlaceholder('Nhập email doanh nghiệp').isVisible()) fail('Bị đăng xuất sau khi máy chủ từ chối.');
  if ((await currentField().inputValue()) !== typedCurrent) fail('Ô nhập bị xoá khi đổi mật khẩu thất bại, người dùng phải gõ lại từ đầu.');

  // 3. Thành công: thông báo, xoá ô nhập, tự đăng xuất.
  rejectNext = false;
  await page.getByRole('button', { name: 'Lưu mật khẩu' }).click();
  await page.getByRole('alert').filter({ hasText: 'Đã đổi mật khẩu' }).waitFor();
  if ((await currentField().inputValue()) !== '' || (await newField().inputValue()) !== '') fail('Đổi thành công mà ô nhập vẫn còn chữ.');
  await page.getByPlaceholder('Nhập email doanh nghiệp').waitFor({ timeout: 6000 });
  if (requests !== 2) fail(`Cần đúng 2 request đổi mật khẩu, có ${requests}.`);

  const relevantErrors = consoleErrors.filter(text => !/401|404|403|422|Failed to load resource/.test(text));
  if (relevantErrors.length) fail(`Lỗi console: ${relevantErrors.join(' | ')}`);
  console.log('change-password-dialog-smoke: OK');
} finally {
  await browser.close();
}
