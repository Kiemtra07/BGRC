import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accounts } from './auth-helpers.mjs';

/**
 * Kho giá trị lọc (tên phòng, cụm, cán bộ, mã lỗi) gom từ hồ sơ người dùng đã xem. Đăng xuất phải
 * xoá nó: người đăng nhập sau trong cùng một tab không được thấy tên phòng của người trước.
 * Kịch bản dùng hai tài khoản liên tiếp mà không tải lại trang, vì tải lại cũng xoá kho và che mất lỗi.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/facet-signout-smoke.mjs
 */
const APP_URL = 'http://localhost:3000';
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(candidate => fs.existsSync(candidate));
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const fail = message => { throw new Error(message); };
const signIn = async accountName => {
  const { username, password } = accounts[accountName].credentials;
  await page.getByPlaceholder('Nhập email doanh nghiệp').fill(username);
  await page.locator('input[type="password"]').first().fill(password);
  await page.locator('button[type="submit"]').click();
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
};
const departmentOptions = async () => {
  await page.getByRole('button', { name: /Bộ lọc/ }).click();
  await page.getByRole('combobox', { name: 'Phòng' }).click();
  const options = await page.getByRole('listbox', { name: 'Phòng' }).getByRole('option').allInnerTexts();
  await page.keyboard.press('Escape');
  // Bỏ lựa chọn rỗng "Tất cả phòng": nó luôn có, không phải dữ liệu của ai.
  return options.map(text => text.trim()).filter(text => text && text !== 'Tất cả phòng');
};

try {
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await signIn('admin');
  await page.getByRole('button', { name: 'Tìm kiếm' }).click();
  await page.getByRole('tab', { name: /Kết quả tìm kiếm/ }).waitFor({ timeout: 8000 });
  const seenByFirst = await departmentOptions();
  if (seenByFirst.length === 0) fail('Người thứ nhất không có phòng nào trong bộ lọc: dữ liệu thử đã đổi, bài này không còn kiểm được gì.');

  await page.getByRole('button', { name: /^Tài khoản/ }).click();
  await page.getByRole('menuitem', { name: 'Đăng xuất' }).click();
  await page.getByPlaceholder('Nhập email doanh nghiệp').waitFor();
  await signIn('branchInput');

  const leftForSecond = await departmentOptions();
  if (leftForSecond.length > 0) fail(`Người đăng nhập sau còn thấy phòng của người trước: ${leftForSecond.join(' | ')}`);
  console.log('facet-signout-smoke: OK');
} finally {
  await browser.close();
}
