import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Kiểm tra trang "Chờ bạn xử lý" và đường dẫn của từng màn hình trên bản chạy local:
 * mở hồ sơ từ danh sách, tải lại trang, nút Quay lại, liên kết trực tiếp và liên kết hỏng.
 * Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/navigation-routes-smoke.mjs
 * Đặt SHOT_DIR để lưu ảnh chụp màn hình.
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
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
page.on('pageerror', error => consoleErrors.push(error.message));

const shotDir = process.env.SHOT_DIR;
const shot = async name => { if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: path.join(shotDir, `${name}.png`) }); } };
const pathname = () => new URL(page.url()).pathname;
const expectPath = async (expected, label) => {
  await page.waitForFunction(value => window.location.pathname === value, expected, { timeout: 8000 })
    .catch(() => { throw new Error(`${label}: cần đường dẫn ${expected}, đang ở ${pathname()}`); });
};

try {
  await loginAs(page, process.env.E2E_ACCOUNT ?? 'branchController');
  await expectPath('/', 'Sau đăng nhập');

  const inboxTitle = page.getByRole('heading', { name: /Chờ bạn xử lý/ });
  const emptyInbox = page.getByText('Chưa có hồ sơ nào chờ bạn xử lý');
  await Promise.race([inboxTitle.waitFor(), emptyInbox.waitFor()]);
  await shot('01-viec-cua-toi');

  if (await inboxTitle.isVisible()) {
    const firstItem = page.locator('section[aria-labelledby="my-work-title"] ul button').first();
    await firstItem.click();
    await page.waitForFunction(() => window.location.pathname.startsWith('/ho-so/'), null, { timeout: 8000 });
    const caseUrl = pathname();
    await shot('02-ho-so');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
    await expectPath(caseUrl, 'Sau khi tải lại trang');
    if (await page.getByRole('heading', { name: /Chờ bạn xử lý/ }).isVisible()) throw new Error('Tải lại ở /ho-so/... phải mở hồ sơ, không về danh sách.');

    await page.goBack();
    await expectPath('/', 'Nút Quay lại');
    await page.getByRole('heading', { name: /Chờ bạn xử lý/ }).waitFor();
  }

  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('button', { name: 'Báo cáo' }).click();
  await expectPath('/bao-cao', 'Mở Báo cáo');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
  await expectPath('/bao-cao', 'Tải lại ở Báo cáo');
  await page.goBack();
  await expectPath('/', 'Quay lại từ Báo cáo');

  if ((process.env.E2E_ACCOUNT ?? 'branchController') === 'admin') {
    const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
    await nav.getByRole('button', { name: 'Cấu hình' }).click();
    await expectPath('/cau-hinh/chuyen-de', 'Mở Cấu hình');
    await page.getByRole('button', { name: 'Nhật ký', exact: true }).click();
    await expectPath('/cau-hinh/nhat-ky', 'Mở tab Nhật ký');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
    await expectPath('/cau-hinh/nhat-ky', 'Tải lại ở tab Nhật ký');
    await page.getByRole('heading', { name: 'Nhật ký xử lý' }).waitFor();
    await page.goBack();
    await expectPath('/cau-hinh/chuyen-de', 'Quay lại từ tab Nhật ký');
    await page.goto(`${APP_URL}/cau-hinh/bao-mat`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Google Authenticator', { exact: true }).first().waitFor();
    await expectPath('/cau-hinh/bao-mat', 'Liên kết thẳng tới tab Bảo mật');
  }

  await page.goto(`${APP_URL}/ho-so/khong-ton-tai`, { waitUntil: 'domcontentloaded' });
  await expectPath('/', 'Liên kết hồ sơ không tồn tại');
  await page.getByRole('alert').first().waitFor();
  await shot('03-lien-ket-hong');

  const relevantErrors = consoleErrors.filter(text => !/404|403|Failed to load resource/.test(text));
  if (relevantErrors.length) throw new Error(`Lỗi console: ${relevantErrors.join(' | ')}`);
  console.log('navigation-routes-smoke: OK');
} finally {
  await browser.close();
}
