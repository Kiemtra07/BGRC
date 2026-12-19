import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Kiểm tra giao diện chỉ hiện khung thao tác khi máy chủ cho phép (allowedActions).
 * Chạy trên bản local: npm run dev:api, npm run dev:web, rồi node tests/e2e/allowed-actions-smoke.mjs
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

const expectVisible = async (locator, expected, label) => {
  const visible = await locator.first().isVisible().catch(() => false);
  if (visible !== expected) throw new Error(`${label}: ${expected ? 'phải hiện' : 'không được hiện'}`);
};

const open = async findingId => {
  await page.goto(`${APP_URL}/ho-so/${findingId}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^Tài khoản/ }).waitFor();
  await page.getByText(/Các mã lỗi của khách hàng/).waitFor();
  await page.waitForTimeout(400);
};

/**
 * Không phụ thuộc dữ liệu dev đang có: lấy danh sách hồ sơ người này thấy, chọn vài hồ sơ làm được
 * lệnh và vài hồ sơ không làm được, rồi so khung thao tác trên màn hình với allowedActions.
 */
const checkAccount = async (account, { expectAnyAllowed = false } = {}) => {
  await loginAs(page, account);
  const findings = await page.evaluate(async () => {
    const response = await fetch('/api/v1/findings?limit=100');
    return (await response.json()).items.map(item => ({ id: item.id, status: item.workflowStatus, allowed: item.allowedActions }));
  });
  if (findings.some(item => !Array.isArray(item.allowed))) throw new Error(`${account}: có hồ sơ thiếu allowedActions`);
  const yes = findings.filter(item => item.allowed.length > 0).slice(0, 3);
  const no = findings.filter(item => item.allowed.length === 0).slice(0, 3);
  if (expectAnyAllowed && yes.length === 0) throw new Error(`${account}: dữ liệu dev không có hồ sơ nào làm được lệnh, không kiểm được`);
  for (const item of [...yes, ...no]) {
    await open(item.id);
    const wantsSubmit = item.allowed.includes('SUBMIT_BRANCH');
    const wantsReview = item.allowed.some(command => command !== 'SUBMIT_BRANCH');
    await expectVisible(page.getByPlaceholder(/Nêu rõ nội dung đã khắc phục/), wantsSubmit, `${account} / ${item.id} (${item.status}): khung nộp duyệt`);
    await expectVisible(page.getByRole('button', { name: /Trả chi nhánh bổ sung/ }), wantsReview, `${account} / ${item.id} (${item.status}): nút trả chi nhánh bổ sung`);
  }
  return { allowed: yes.length, denied: no.length };
};

try {
  const summary = {};
  summary.branchInput = await checkAccount('branchInput', { expectAnyAllowed: true });
  summary.branchController = await checkAccount('branchController');
  summary.internalOfficer = await checkAccount('internalOfficer');
  summary.admin = await checkAccount('admin');
  console.log(JSON.stringify(summary));

  const relevantErrors = consoleErrors.filter(text => !/404|403|Failed to load resource/.test(text));
  if (relevantErrors.length) throw new Error(`Lỗi console: ${relevantErrors.join(' | ')}`);
  console.log('allowed-actions-smoke: OK');
} finally {
  await browser.close();
}
