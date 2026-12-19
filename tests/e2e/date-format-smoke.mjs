import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Ngày luôn hiện và nhận DD/MM/YYYY, kể cả khi trình duyệt đặt ngôn ngữ tiếng Anh Mỹ (ô ngày gốc của trình
 * duyệt khi đó hiện MM/DD/YYYY). Kiểm tra: ô lọc ngày tự chèn dấu và báo lỗi khi gõ sai, điều kiện đi lên địa chỉ
 * dạng YYYY-MM-DD nhưng ô hiện lại DD/MM/YYYY sau khi tải lại, và trang danh sách, trang hồ sơ không còn
 * ngày dạng YYYY-MM-DD hay D/M/YYYY thiếu số 0.
 * Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/date-format-smoke.mjs
 */
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean)
  .find(file => { try { return Boolean(process.getBuiltinModule('node:fs').statSync(file)); } catch { return false; } });
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const context = await browser.newContext({ locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const problems = [];
page.on('pageerror', error => problems.push(error.message));
page.on('console', message => { if (message.type() === 'error' && !message.text().includes('Failed to load resource')) problems.push(message.text()); });

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
const UNPADDED_DATE = /(^|[^\d/])(\d\/\d{1,2}\/\d{4}|\d{1,2}\/\d\/\d{4})\b/;
const expectEqual = (actual, expected, label) => { if (actual !== expected) throw new Error(`${label}: cần "${expected}", đang là "${actual}"`); };
const openFilters = async () => {
  if (await page.getByLabel('Ngày kiểm tra từ', { exact: true }).count() === 0) await page.getByRole('button', { name: /Bộ lọc/ }).click();
  await page.getByLabel('Ngày kiểm tra từ', { exact: true }).waitFor();
};
const checkVisibleDates = async label => {
  const text = await page.evaluate(() => document.body.innerText);
  const iso = text.match(ISO_DATE)?.[0];
  if (iso) throw new Error(`${label}: còn ngày dạng YYYY-MM-DD ("${iso}")`);
  const loose = text.match(UNPADDED_DATE)?.[0];
  if (loose) throw new Error(`${label}: còn ngày thiếu số 0 ("${loose.trim()}")`);
};

try {
  await loginAs(page, process.env.E2E_ACCOUNT ?? 'admin');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page.getByRole('tab', { name: /^Kết quả tìm kiếm/ }).click();
  await page.locator('tbody tr').first().waitFor();
  await checkVisibleDates('Danh sách kết quả');

  // Mở bộ lọc, ô ngày là ô chữ, không phải ô ngày gốc của trình duyệt.
  await page.getByRole('button', { name: /Bộ lọc/ }).click();
  const from = page.getByLabel('Ngày kiểm tra từ', { exact: true });
  const to = page.getByLabel('Ngày kiểm tra đến', { exact: true });
  await from.waitFor();
  expectEqual(await from.getAttribute('type'), 'text', 'Kiểu ô ngày');
  expectEqual(await from.getAttribute('placeholder'), 'DD/MM/YYYY', 'Gợi ý trong ô ngày');

  // Gõ liền các chữ số: dấu gạch chéo tự chèn, điều kiện đi lên địa chỉ dạng ISO.
  await from.click();
  await from.pressSequentially('01092025');
  expectEqual(await from.inputValue(), '01/09/2025', 'Ô ngày sau khi gõ liền');
  await to.click();
  await to.pressSequentially('3/12/2025');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page.waitForFunction(() => location.search.includes('dateFrom=2025-09-01') && location.search.includes('dateTo=2025-12-03'), null, { timeout: 8000 })
    .catch(() => { throw new Error(`Địa chỉ thiếu điều kiện ngày: ${page.url()}`); });
  await openFilters();
  expectEqual(await page.getByLabel('Ngày kiểm tra đến', { exact: true }).inputValue(), '03/12/2025', 'Ô ngày "Đến" sau khi tìm');

  // Tải lại: ô hiện lại DD/MM/YYYY từ địa chỉ ISO.
  await page.reload({ waitUntil: 'networkidle' });
  await openFilters();
  expectEqual(await page.getByLabel('Ngày kiểm tra từ', { exact: true }).inputValue(), '01/09/2025', 'Ô ngày sau khi tải lại');
  expectEqual(await page.getByLabel('Ngày kiểm tra đến', { exact: true }).inputValue(), '03/12/2025', 'Ô ngày "Đến" sau khi tải lại');

  // Ngày không có thật: báo lỗi bằng chữ và không đưa lên điều kiện.
  const fromAgain = page.getByLabel('Ngày kiểm tra từ', { exact: true });
  await fromAgain.fill('');
  await fromAgain.pressSequentially('31/02/2026');
  await fromAgain.blur();
  await page.getByText('Nhập ngày theo dạng DD/MM/YYYY').waitFor({ timeout: 3000 });
  expectEqual(await fromAgain.getAttribute('aria-invalid'), 'true', 'Ô ngày sai phải đánh dấu lỗi');

  // Xóa điều kiện, mở một hồ sơ: trang hồ sơ cũng chỉ có DD/MM/YYYY.
  await fromAgain.fill('');
  await page.getByLabel('Ngày kiểm tra đến', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await page.locator('tbody tr').first().waitFor();
  await page.locator('tbody tr').first().click();
  await page.getByText('Nội dung cần giải trình').waitFor();
  await page.waitForTimeout(600);
  await checkVisibleDates('Trang hồ sơ');
  const deadline = (await page.getByText(/^Hạn xử lý \d/).first().innerText().catch(() => ''));
  if (deadline && !/^Hạn xử lý \d{2}\/\d{2}\/\d{4}/.test(deadline)) throw new Error(`Hạn xử lý trên trang hồ sơ sai dạng: "${deadline}"`);

  // Báo cáo tự thiết kế: điều kiện "Trong khoảng" nhận DD/MM/YYYY, gửi đi YYYY-MM-DD và lọc đúng.
  const reportRun = async (fromText, toText) => {
    let run = null;
    const capture = async response => {
      if (response.request().method() !== 'POST' || !/\/reports\/run/.test(response.url())) return;
      run = { rules: JSON.parse(response.request().postData() || '{}').rules, matched: (await response.json()).matchedFindingCount };
    };
    page.on('response', capture);
    await page.goto(new URL('/bao-cao', page.url()).href, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Tự thiết kế' }).click();
    await page.locator('details', { has: page.locator('[aria-label^="Ngày kiểm tra: thêm vào"]') }).first().locator('summary').first().click();
    await page.getByRole('button', { name: 'Bộ lọc', exact: true }).first().click();
    await page.locator('[aria-label^="Ngày kiểm tra: thêm vào"]').first().click();
    await page.getByLabel('Điều kiện lọc 1').selectOption({ label: 'Trong khoảng' });
    await page.getByLabel('Giá trị từ', { exact: true }).pressSequentially(fromText);
    await page.getByLabel('Giá trị đến', { exact: true }).pressSequentially(toText);
    await page.getByRole('button', { name: /Chạy báo cáo/ }).first().click();
    await page.waitForFunction(() => /\d+ mã lỗi phù hợp/.test(document.body.innerText), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    page.off('response', capture);
    return run;
  };
  const wide = await reportRun('01012000', '31122099');
  expectEqual(JSON.stringify(wide?.rules), JSON.stringify([{ key: 'date.audit', operator: 'op.between', from: '2000-01-01', to: '2099-12-31' }]), 'Điều kiện ngày gửi lên máy chủ');
  const empty = await reportRun('01012099', '31122099');
  expectEqual(String(empty?.matched), '0', 'Khoảng ngày không có hồ sơ');
  if (!wide || wide.matched <= 0) throw new Error('Khoảng ngày rộng phải có hồ sơ');

  if (problems.length) throw new Error(`Lỗi trình duyệt: ${problems.join(' | ')}`);
  console.log('date-format-smoke: OK');
} finally {
  await browser.close();
}
