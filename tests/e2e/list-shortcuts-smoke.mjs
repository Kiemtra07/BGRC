import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Phím tắt ở bảng kết quả: J và K đổi dòng, Enter mở hồ sơ, dấu / về ô tìm kiếm, và gõ chữ vào ô tìm kiếm
 * không làm đổi dòng. Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/list-shortcuts-smoke.mjs
 */
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(file => { try { return Boolean(process.getBuiltinModule('node:fs').statSync(file)); } catch { return false; } });
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
page.on('pageerror', error => consoleErrors.push(error.message));

const activeRows = () => page.locator('tbody tr[data-list-row-active="true"]');
const activeIndex = async () => page.locator('tbody tr').evaluateAll(rows => rows.findIndex(row => row.getAttribute('data-list-row-active') === 'true'));
const expectIndex = async (expected, label) => {
  const actual = await activeIndex();
  if (actual !== expected) throw new Error(`${label}: dòng đang chọn là ${actual}, cần ${expected}`);
};

try {
  await loginAs(page, process.env.E2E_ACCOUNT ?? 'admin');
  consoleErrors.length = 0;
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page.getByRole('tab', { name: /^Kết quả tìm kiếm/ }).click();
  await page.locator('tbody tr').first().waitFor();
  const rowCount = await page.locator('tbody tr').count();
  if (rowCount < 3) throw new Error(`Cần ít nhất 3 dòng để thử, có ${rowCount}.`);
  await expectIndex(-1, 'Lúc mới vào');

  await page.keyboard.press('j');
  await expectIndex(0, 'Bấm j lần đầu');
  await page.keyboard.press('j');
  await expectIndex(1, 'Bấm j lần hai');
  await page.keyboard.press('k');
  await expectIndex(0, 'Bấm k');
  await page.keyboard.press('k');
  await expectIndex(0, 'k ở dòng đầu phải đứng yên');
  for (let step = 0; step < rowCount + 3; step += 1) await page.keyboard.press('j');
  await expectIndex(rowCount - 1, 'j quá cuối phải dừng ở dòng cuối');
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  const chosen = rowCount - 3;
  await expectIndex(chosen, 'Lùi hai dòng');
  const chosenName = (await page.locator('tbody tr').nth(chosen).locator('td').first().innerText()).split('\n')[0].trim();

  // Dấu / về ô tìm kiếm; gõ "j" vào đó là chữ, không phải lệnh.
  await page.keyboard.press('/');
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('name'));
  if (focused !== 'queue-keyword') throw new Error(`Dấu / phải đưa con trỏ vào ô tìm kiếm, đang ở "${focused}".`);
  await page.keyboard.type('jk');
  const typed = await page.locator('input[name="queue-keyword"]').inputValue();
  if (typed !== 'jk') throw new Error(`Ô tìm kiếm phải nhận đúng chữ gõ vào, đang là "${typed}".`);
  await expectIndex(chosen, 'Gõ chữ vào ô tìm kiếm không được đổi dòng');
  await page.locator('input[name="queue-keyword"]').fill('');
  await page.locator('body').click({ position: { x: 5, y: 400 } });

  // Enter mở đúng hồ sơ đang chọn.
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: /Quay lại/ }).first().waitFor({ timeout: 8000 });
  const pageText = await page.locator('main').innerText();
  if (!pageText.includes(chosenName)) throw new Error(`Enter phải mở hồ sơ "${chosenName}".`);
  if (consoleErrors.length > 0) throw new Error(`Lỗi trình duyệt: ${consoleErrors.join('; ')}`);
  console.log(`list-shortcuts-smoke OK (mở "${chosenName}")`);
} finally {
  await browser.close();
}
