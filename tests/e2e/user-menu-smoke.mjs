import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accounts } from './auth-helpers.mjs';

/**
 * Đăng nhập bằng chính ô đăng nhập (tên đăng nhập không có dấu @), rồi thử menu tài khoản:
 * mở, phím mũi tên, Esc, bấm ra ngoài, đổi mật khẩu, đăng xuất, và vừa khung điện thoại.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/user-menu-smoke.mjs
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
const trigger = () => page.getByRole('button', { name: /^Tài khoản/ });
const menu = () => page.getByRole('menu', { name: 'Tài khoản' });
const focusedText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
const expectFocus = async (expected, label) => {
  const actual = await focusedText();
  if (actual !== expected) fail(`${label}: tiêu điểm đang ở "${actual}", cần "${expected}"`);
};

try {
  const { credentials } = accounts.admin;
  if (credentials.username.includes('@')) fail('Tài khoản thử phải là tên đăng nhập không có @ để kiểm ô đăng nhập.');

  await page.context().clearCookies();
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  const userField = page.getByPlaceholder('Nhập email doanh nghiệp');
  await userField.fill(credentials.username);
  const rejected = await userField.evaluate(input => !input.validity.valid);
  if (rejected) fail('Ô đăng nhập vẫn chặn tên đăng nhập không có @.');
  await page.getByPlaceholder('Nhập mật khẩu').fill(credentials.password);
  await page.locator('button[type="submit"]').click();
  await trigger().waitFor();

  // Mở bằng chuột: có đúng hai mục, tiêu điểm vào mục đầu.
  if ((await trigger().getAttribute('aria-expanded')) !== 'false') fail('Menu phải đóng khi vừa vào.');
  await trigger().click();
  await menu().waitFor();
  const items = await menu().getByRole('menuitem').allInnerTexts();
  if (items.join('|') !== 'Đổi mật khẩu|Đăng xuất') fail(`Các mục menu: ${items.join('|')}`);
  await expectFocus('Đổi mật khẩu', 'Vừa mở');

  // Phím mũi tên đi vòng, Home và End nhảy về hai đầu.
  await page.keyboard.press('ArrowDown');
  await expectFocus('Đăng xuất', 'ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expectFocus('Đổi mật khẩu', 'ArrowDown vòng lại');
  await page.keyboard.press('ArrowUp');
  await expectFocus('Đăng xuất', 'ArrowUp vòng lại');
  await page.keyboard.press('Home');
  await expectFocus('Đổi mật khẩu', 'Home');
  await page.keyboard.press('End');
  await expectFocus('Đăng xuất', 'End');

  // Esc đóng menu và trả tiêu điểm về nút mở.
  await page.keyboard.press('Escape');
  if (await menu().isVisible()) fail('Esc không đóng menu.');
  const returned = await trigger().evaluate(button => button === document.activeElement);
  if (!returned) fail('Sau Esc tiêu điểm không về nút mở menu.');

  // Mở bằng phím mũi tên xuống khi tiêu điểm đang ở nút.
  await page.keyboard.press('ArrowDown');
  await menu().waitFor();
  await expectFocus('Đổi mật khẩu', 'Mở bằng ArrowDown');

  // Bấm ra ngoài thì đóng.
  await page.mouse.click(700, 600);
  await menu().waitFor({ state: 'hidden' });

  // Vừa khung điện thoại: menu không tràn ra ngoài màn hình.
  await page.setViewportSize({ width: 375, height: 812 });
  await trigger().click();
  await menu().waitFor();
  const box = await menu().boundingBox();
  if (!box || box.x < 0 || box.x + box.width > 375) fail(`Menu tràn khung điện thoại: ${JSON.stringify(box)}`);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });

  // Đổi mật khẩu: menu đóng, hộp thoại mở.
  await trigger().click();
  await menu().getByRole('menuitem', { name: 'Đổi mật khẩu' }).click();
  await page.getByRole('heading', { name: 'Đổi mật khẩu' }).waitFor();
  if (await menu().isVisible()) fail('Menu vẫn mở sau khi chọn Đổi mật khẩu.');
  await page.getByRole('button', { name: 'Đóng' }).click();

  // Đăng xuất: về màn đăng nhập.
  await trigger().click();
  await menu().getByRole('menuitem', { name: 'Đăng xuất' }).click();
  await page.getByPlaceholder('Nhập email doanh nghiệp').waitFor();

  const relevantErrors = consoleErrors.filter(text => !/401|404|403|Failed to load resource/.test(text));
  if (relevantErrors.length) fail(`Lỗi console: ${relevantErrors.join(' | ')}`);
  console.log('user-menu-smoke: OK');
} finally {
  await browser.close();
}
