import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { accounts } from './auth-helpers.mjs';

/**
 * Thông báo có hoàn tác ở trang hồ sơ khách hàng. Cán bộ chi nhánh mở một hồ sơ, bỏ theo dõi chi nhánh
 * (hoặc theo dõi nếu chưa theo dõi), thấy thông báo nêu đúng việc vừa làm, bấm Hoàn tác và trạng thái về như cũ.
 * Kiểm cả hai chiều, và rằng thông báo tự tắt. Trả về đúng trạng thái ban đầu khi chạy xong.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/toast-undo-smoke.mjs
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
page.on('console', message => { if (message.type() === 'error' && !/\/api\/v1\/evidence\//.test(message.location().url)) consoleErrors.push(message.text()); });
page.on('pageerror', error => consoleErrors.push(error.message));
const failed = [];
page.on('response', response => { if (response.status() >= 400) failed.push(`${response.status()} ${response.url().replace(APP_URL, '')}`); });

const fail = message => { throw new Error(message); };
try {
  const { credentials } = accounts.branchInput;
  await page.context().clearCookies();
  await page.goto(APP_URL, { waitUntil: 'networkidle' });
  await page.getByPlaceholder('Nhập email doanh nghiệp').fill(credentials.username);
  await page.getByPlaceholder('Nhập mật khẩu').fill(credentials.password);
  await page.locator('button[type="submit"]').click();
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
  // Trước khi đăng nhập, /me trả 401 và làm mới phiên trả 404 là chuyện bình thường của lần mở đầu.
  consoleErrors.length = 0;
  await page.goto(`${APP_URL}/ho-so/find-001`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Các mã lỗi của khách hàng').waitFor();

  const watchButton = page.getByRole('button', { name: /Theo dõi/ }).first();
  const branchItem = () => page.getByRole('menuitemcheckbox', { name: /chi nhánh/i });
  const openWatchMenu = async () => {
    if (!await branchItem().count()) await watchButton.click();
    await branchItem().waitFor();
  };
  const isWatching = async () => (await branchItem().getAttribute('aria-checked')) === 'true';
  const toast = () => page.getByTestId('toast');

  await openWatchMenu();
  const before = await isWatching();

  // Chiều 1: đổi trạng thái theo dõi, thông báo nêu đúng việc, Hoàn tác đưa về như cũ.
  await branchItem().click();
  await toast().waitFor();
  const first = await toast().innerText();
  if (!first.toLowerCase().includes(before ? 'đã bỏ theo dõi chi nhánh' : 'đang theo dõi chi nhánh')) fail(`Thông báo sai: "${first}"`);
  await toast().getByRole('button', { name: 'Hoàn tác' }).click();
  await toast().waitFor({ state: 'detached' });
  await openWatchMenu();
  if (await isWatching() !== before) fail('Hoàn tác không đưa trạng thái theo dõi về như cũ.');

  // Chiều 2: làm ngược lại một lần nữa rồi để thông báo tự tắt, trạng thái phải giữ nguyên bản đã đổi.
  await branchItem().click();
  await toast().waitFor();
  await page.mouse.move(5, 5);
  await toast().waitFor({ state: 'detached', timeout: 15_000 });
  await openWatchMenu();
  if (await isWatching() === before) fail('Thông báo tự tắt nhưng việc đổi theo dõi không được giữ.');

  // Trả về trạng thái ban đầu.
  await branchItem().click();
  await toast().waitFor();
  await page.getByTestId('toast').getByRole('button', { name: 'Đóng thông báo' }).click();
  await openWatchMenu();
  if (await isWatching() !== before) fail('Không trả được trạng thái theo dõi ban đầu.');

  if (consoleErrors.length) fail(`Lỗi console: ${consoleErrors.join(' | ')}; phản hồi lỗi: ${failed.join(', ')}`);
  console.log('toast-undo-smoke: OK');
} finally {
  await browser.close();
}
