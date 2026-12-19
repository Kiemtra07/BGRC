import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Nháp giải trình đồng bộ với máy chủ. Dữ liệu mẫu không có dòng nào đang chờ chi nhánh để gõ vào, nên
 * nháp được tạo bằng một lần gọi API có CSRF thật (như máy khác đã lưu), rồi kiểm tra lưới nạp nó về.
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/draft-sync-smoke.mjs
 */
const APP_URL = 'http://localhost:3000';
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].find(candidate => candidate && fs.existsSync(candidate));
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const fail = message => { throw new Error(message); };

const draftCalls = [];
page.on('response', response => {
  if (response.url().includes('/api/v1/me/drafts/')) draftCalls.push(`${response.request().method()} ${response.status()}`);
});

const putDrafts = body => page.evaluate(async payload => {
  const csrf = document.cookie.split('; ').find(part => part.startsWith('audit_bgs_csrf='))?.split('=')[1] ?? '';
  const response = await fetch('/api/v1/me/drafts/grid-explanations', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': decodeURIComponent(csrf) },
    body: JSON.stringify({ drafts: payload }),
  });
  return { status: response.status, body: await response.json() };
}, body);

const openGrid = async () => {
  await page.getByRole('button', { name: /Báo cáo Rủi ro Vận hành/ }).first().click();
  await page.getByRole('button', { name: 'Tìm kiếm' }).click();
  await page.getByTestId('finding-grid-workspace').waitFor();
};

try {
  await loginAs(page, 'branchInput');

  const created = await putDrafts({ 'smoke-draft-1': { text: 'Nháp lưu từ máy khác', updatedAt: new Date().toISOString() } });
  if (created.status !== 200 || created.body.drafts['smoke-draft-1']?.text !== 'Nháp lưu từ máy khác') fail(`Lưu nháp lên máy chủ không thành: ${JSON.stringify(created)}`);

  // Mở lưới: bộ đồng bộ phải hỏi máy chủ và nạp nháp về, dù tab này chưa từng có nó.
  await openGrid();
  await page.waitForFunction(() => {
    const raw = window.sessionStorage.getItem('audit-bgs:grid-draft-sync:user-branch-635');
    return raw ? Boolean(JSON.parse(raw).entries?.['smoke-draft-1']) : false;
  }, null, { timeout: 10_000 }).catch(() => fail('Lưới không nạp nháp từ máy chủ về tab này.'));
  if (!draftCalls.some(call => call === 'GET 200')) fail(`Không thấy lần đọc nháp thành công: ${draftCalls.join(', ')}`);
  const statusText = await page.getByTestId('draft-sync-status').innerText();
  if (!/đã lưu trên máy chủ/.test(statusText)) fail(`Câu báo trạng thái nháp không đúng: "${statusText}"`);

  // Nháp ở máy chủ là bản gốc: đóng tab mất sessionStorage thì mở lại vẫn thấy.
  await page.evaluate(() => window.sessionStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  await openGrid();
  await page.waitForFunction(() => Boolean(window.sessionStorage.getItem('audit-bgs:grid-draft-sync:user-branch-635')), null, { timeout: 10_000 })
    .catch(() => fail('Sau khi xóa bộ nhớ tab, nháp không được nạp lại từ máy chủ.'));

  // Đăng xuất bỏ bản trên máy này nhưng không xóa bản ở máy chủ.
  await page.getByRole('button', { name: /^Tài khoản/ }).click();
  await page.getByRole('menuitem', { name: /Đăng xuất/ }).click();
  await page.getByRole('button', { name: /Đăng nhập/ }).first().waitFor();
  const leftover = await page.evaluate(() => window.sessionStorage.getItem('audit-bgs:grid-draft-sync:user-branch-635'));
  if (leftover) fail('Đăng xuất xong mà nháp vẫn nằm lại trong bộ nhớ của tab.');

  await loginAs(page, 'branchInput');
  const kept = await putDrafts({});
  if (!kept.body.drafts['smoke-draft-1']) fail('Nháp ở máy chủ mất sau khi đăng xuất và đăng nhập lại.');
  await putDrafts({ 'smoke-draft-1': null });

  if (errors.length) fail(`Lỗi trang: ${errors.join(' | ')}`);
  console.log('draft-sync-smoke: OK');
} finally {
  await browser.close();
}
