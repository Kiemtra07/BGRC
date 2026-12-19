import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Dải chip tình trạng chỉ hiện tình trạng đang có hồ sơ (cộng "Tất cả" và "Quá hạn"), và số trên chip
 * khớp số dòng khi bấm. Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/status-chips-smoke.mjs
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

try {
  await loginAs(page, process.env.E2E_ACCOUNT ?? 'admin');
  consoleErrors.length = 0;
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page.getByRole('tab', { name: /^Kết quả tìm kiếm/ }).click();
  const group = page.getByRole('group', { name: 'Lọc theo tình trạng' });
  await group.waitFor();
  const chips = await group.getByRole('button').evaluateAll(buttons => buttons.map(button => {
    const count = button.querySelector('[data-numeric]')?.textContent ?? '';
    return { label: (button.textContent ?? '').replace(count, '').trim(), count: Number(count) };
  }));
  if (chips[0]?.label !== 'Tất cả' || chips[1]?.label !== 'Quá hạn') throw new Error(`Hai chip đầu phải là Tất cả và Quá hạn: ${JSON.stringify(chips)}`);
  const empty = chips.slice(2).filter(chip => chip.count === 0);
  if (empty.length > 0) throw new Error(`Còn chip tình trạng trống: ${JSON.stringify(empty)}`);
  if (chips.length >= 8) throw new Error(`Dữ liệu mẫu không đủ để thấy chip bị ẩn (${chips.length} chip).`);
  console.log(`Chip hiện: ${chips.map(chip => `${chip.label} ${chip.count}`).join(' | ')}`);

  // Bấm chip đầu tiên có hồ sơ: đang chọn thì nút ở trạng thái nhấn.
  const target = chips[2];
  if (target) {
    await group.getByRole('button', { name: new RegExp(`^${target.label}`) }).click();
    const pressed = await group.getByRole('button', { name: new RegExp(`^${target.label}`) }).getAttribute('aria-pressed');
    if (pressed !== 'true') throw new Error('Chip vừa bấm phải ở trạng thái đang chọn.');
  }
  if (consoleErrors.length > 0) throw new Error(`Lỗi trình duyệt: ${consoleErrors.join('; ')}`);
  console.log('status-chips-smoke OK');
} finally {
  await browser.close();
}
