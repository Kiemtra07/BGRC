import { pathToFileURL } from 'node:url';
import { loginAs } from './auth-helpers.mjs';

/**
 * Điều kiện tìm kiếm nằm trên địa chỉ: tìm xong địa chỉ có ?..., tải lại trang thì kết quả còn nguyên,
 * mở hồ sơ rồi Quay lại thì về đúng kết quả, Quay lại nữa thì về danh sách việc của tôi.
 * Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/search-url-smoke.mjs
 * Không phụ thuộc hồ sơ cụ thể: từ khóa lấy từ chính hồ sơ đầu tiên người dùng thấy.
 */
const playwrightModule = process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright';
const importedPlaywright = await import(playwrightModule);
const chromium = importedPlaywright.chromium ?? importedPlaywright.default?.chromium;
if (!chromium) throw new Error('Không tìm thấy Chromium trong Playwright runtime.');
const executablePath = [process.env.CHROME_EXECUTABLE, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find(candidate => candidate && !candidate.startsWith('undefined') && requireExists(candidate));
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
page.on('console', message => { if (message.type() === 'error' && !message.text().includes('Failed to load resource')) consoleErrors.push(message.text()); });
page.on('pageerror', error => consoleErrors.push(error.message));
// Bản xem trước minh chứng phụ thuộc tệp thật trong kho local nên không tính vào kiểm tra địa chỉ.
page.on('response', response => { if (response.status() >= 400 && !response.url().includes('/api/v1/evidence/')) consoleErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`); });

function requireExists(file) {
  try { return Boolean(file) && Boolean(process.getBuiltinModule('node:fs').statSync(file)); } catch { return false; }
}

const here = () => { const url = new URL(page.url()); return url.pathname + url.search; };
const waitForLocation = async (predicate, label) => {
  await page.waitForFunction(source => new Function('location', `return (${source})(location)`)(window.location), predicate.toString(), { timeout: 8000 })
    .catch(() => { throw new Error(`${label}: đang ở ${here()}`); });
};
const resultsTab = () => page.getByRole('tab', { name: /^Kết quả tìm kiếm/ });
const searchBox = () => page.getByPlaceholder('CIF, khách hàng, mã lỗi...');

try {
  await loginAs(page, process.env.E2E_ACCOUNT ?? 'admin');
  if (here() !== '/') throw new Error(`Sau đăng nhập cần ở "/", đang ở ${here()}`);

  // Lấy một từ khóa có thật: tên khách hàng của hồ sơ đầu tiên trong kết quả không điều kiện.
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await resultsTab().click();
  const firstRow = page.locator('tbody tr').first();
  await firstRow.waitFor();
  const cif = (await firstRow.innerText()).match(/CIF\s+(\S+)/)?.[1];
  if (!cif) throw new Error('Không đọc được CIF của dòng đầu tiên.');
  await waitForLocation(location => location.pathname === '/', 'Tìm không điều kiện');

  // Tìm theo CIF: địa chỉ phải mang điều kiện.
  await searchBox().fill(cif);
  await page.getByRole('button', { name: 'Tìm kiếm', exact: true }).click();
  await waitForLocation(location => location.search.includes('search='), 'Sau khi tìm');
  const searchedUrl = here();
  if (!searchedUrl.includes(`search=${cif}`)) throw new Error(`Địa chỉ thiếu điều kiện tìm: ${searchedUrl}`);
  await page.locator('tbody tr').first().waitFor();
  const rowsAfterSearch = await page.locator('tbody tr').count();

  // Tải lại trang: kết quả vẫn còn và ô tìm kiếm vẫn giữ từ khóa.
  await page.reload({ waitUntil: 'networkidle' });
  await resultsTab().waitFor();
  await page.locator('tbody tr').first().waitFor();
  if (await page.locator('tbody tr').count() !== rowsAfterSearch) throw new Error('Tải lại làm đổi số dòng kết quả.');
  if (await searchBox().inputValue() !== cif) throw new Error('Tải lại làm mất từ khóa trong ô tìm kiếm.');
  if (here() !== searchedUrl) throw new Error(`Tải lại làm đổi địa chỉ: ${searchedUrl} thành ${here()}`);

  // Mở hồ sơ rồi Quay lại: về đúng kết quả đang xem.
  await page.locator('tbody tr').first().getByRole('button', { name: /Mở hồ sơ/ }).click();
  await waitForLocation(location => location.pathname.startsWith('/ho-so/'), 'Mở hồ sơ');
  await page.goBack();
  await waitForLocation(location => location.search.includes('search='), 'Quay lại từ hồ sơ');
  await resultsTab().waitFor();
  if (await page.locator('tbody tr').count() !== rowsAfterSearch) throw new Error('Quay lại từ hồ sơ làm đổi kết quả.');

  // Quay lại tiếp: về trang gốc, hiện danh sách việc của tôi.
  await page.goBack();
  await waitForLocation(location => location.pathname === '/' && location.search === '', 'Quay lại trang gốc');
  await page.getByRole('heading', { name: /Chờ bạn xử lý/ }).or(page.getByText('Chưa có hồ sơ nào chờ bạn xử lý')).first().waitFor();
  if (await resultsTab().count()) throw new Error('Về trang gốc nhưng vẫn còn tab kết quả tìm kiếm.');

  // Liên kết gửi cho đồng nghiệp: mở thẳng địa chỉ có điều kiện, kể cả tham số lạ.
  await page.goto(`http://localhost:3000/?search=${encodeURIComponent(cif)}&utm_source=thu`, { waitUntil: 'networkidle' });
  await resultsTab().waitFor();
  await page.locator('tbody tr').first().waitFor();
  if (await page.locator('tbody tr').count() !== rowsAfterSearch) throw new Error('Mở thẳng liên kết có điều kiện cho số dòng khác.');

  // Xóa điều kiện: địa chỉ về "/" mà không thêm bước lịch sử thừa.
  await page.getByRole('button', { name: 'Xoá điều kiện' }).click();
  await waitForLocation(location => location.pathname === '/' && location.search === '', 'Sau khi xóa điều kiện');

  if (consoleErrors.length) throw new Error(`Lỗi console: ${consoleErrors.join(' | ')}`);
  console.log(JSON.stringify({ status: 'PASS', cif, rowsAfterSearch, searchedUrl }));
} finally {
  await browser.close();
}
