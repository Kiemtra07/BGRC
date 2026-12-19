import { chromium } from 'playwright';
import { loginAs } from './auth-helpers.mjs';
import { collectA11yViolations } from './a11y-checks.mjs';

/**
 * Kiểm truy cập trên các màn chính theo từng vai trò (bộ luật ở a11y-checks.mjs).
 * Chạy: npm run dev:api, npm run dev:web, rồi node tests/e2e/a11y-smoke.mjs
 * Thất bại khi còn lỗi mức critical hoặc serious; đổi bằng A11Y_FAIL_ON=critical,serious,moderate.
 * Đặt A11Y_VERBOSE=1 để in từng phần tử vi phạm.
 */
const APP_URL = 'http://localhost:3000';
const failOn = new Set((process.env.A11Y_FAIL_ON ?? 'critical,serious').split(',').map(item => item.trim()).filter(Boolean));
const verbose = process.env.A11Y_VERBOSE === '1';

const adminTabs = ['chuyen-de', 'loai-bao-cao', 'truong-bao-cao', 'bao-cao-da-luu', 'don-vi', 'nguoi-dung', 'quyen-thao-tac', 'bao-mat', 'nhat-ky'];
const scenarios = [
  { account: null, name: 'Đăng nhập', path: '/' },
  { account: 'branchInput', name: 'Việc của tôi (nhập liệu)', path: '/' },
  { account: 'branchInput', name: 'Hồ sơ find-001', path: '/ho-so/find-001' },
  { account: 'branchController', name: 'Việc của tôi (kiểm soát)', path: '/' },
  { account: 'internalOfficer', name: 'Nhập dữ liệu', path: '/nhap-du-lieu' },
  { account: 'internalOfficer', name: 'Báo cáo', path: '/bao-cao' },
  ...adminTabs.map(tab => ({ account: 'admin', name: `Cấu hình: ${tab}`, path: `/cau-hinh/${tab}` })),
  // Trạng thái sau khi mở: hộp thoại và menu hay thiếu tên hoặc nhãn hơn trang tĩnh.
  { account: null, name: 'Đăng nhập: quên mật khẩu', path: '/', act: async page => { await page.getByRole('button', { name: /Quên mật khẩu/ }).click(); await page.getByRole('dialog').waitFor(); } },
  { account: 'branchInput', name: 'Menu tài khoản', path: '/', act: async page => { await page.getByRole('button', { name: /^Tài khoản/ }).click(); await page.getByRole('menu').waitFor(); } },
  { account: 'branchInput', name: 'Bộ lọc nâng cao', path: '/', act: async page => { await page.getByRole('tab', { name: /Kết quả tìm kiếm/ }).click().catch(() => {}); await page.getByRole('button', { name: /Bộ lọc/ }).first().click(); await page.locator('#queue-search-advanced').waitFor(); } },
  { account: 'admin', name: 'Thêm người dùng', path: '/cau-hinh/nguoi-dung', act: async page => { await page.getByRole('button', { name: 'Thêm người dùng', exact: true }).first().click(); await page.getByRole('dialog').waitFor(); } },
  { account: 'admin', name: 'Tạo loại báo cáo', path: '/cau-hinh/loai-bao-cao', act: async page => { await page.getByRole('button', { name: 'Tạo loại báo cáo', exact: true }).click(); await page.getByRole('button', { name: /Biểu mẫu/ }).waitFor(); } },
  { account: 'admin', name: 'Báo cáo: kết quả', path: '/bao-cao', act: runBranchReport },
  { account: 'admin', name: 'Báo cáo: hồ sơ chi tiết', path: '/bao-cao', act: async page => { await runBranchReport(page); await page.locator('[data-testid="reports-workspace"] button.rounded-2xl').first().click(); await page.getByTestId('report-drill-panel').waitFor(); } },
  // Hộp thoại gửi duyệt chỉ mở được khi hồ sơ còn sửa được và có bằng chứng dùng được: giả lập trạng thái và nội dung tệp.
  { account: 'branchInput', name: 'Hồ sơ: hộp thoại gửi duyệt', path: '/ho-so/find-001', act: openSubmitDialog, after: closeRoutes },
  // Thanh quyết định của người duyệt: chỉ hiện khi máy chủ cho phép lệnh duyệt tương ứng.
  { account: 'branchController', name: 'Hồ sơ: thanh quyết định (kiểm soát chi nhánh)', path: '/ho-so/find-001', act: page => mockedCase(page, ['BRANCH_CONTROL_APPROVE', 'BRANCH_CONTROL_REJECT']), after: closeRoutes },
  { account: 'internalOfficer', name: 'Hồ sơ: thanh quyết định (kiểm toán nội bộ)', path: '/ho-so/find-001', act: page => mockedCase(page, ['INTERNAL_WAIVE', 'INTERNAL_APPROVE', 'INTERNAL_REJECT']), after: closeRoutes },
];

async function runBranchReport(page) {
  await page.getByTestId('report-preset-list').getByRole('button').filter({ hasText: 'Tổng hợp theo chi nhánh' }).click();
  await page.getByText('Kết quả truy vấn', { exact: true }).waitFor();
}

const blankPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R >>\n%%EOF\n', 'latin1');
// Máy chủ quyết định nút nào hiện (allowedActions): đặt hồ sơ find-001 về trạng thái còn sửa được ở mọi phản hồi JSON.
async function mockFindingRoutes(page, allowedActions) {
  const patch = node => {
    if (Array.isArray(node)) node.forEach(patch);
    else if (node && typeof node === 'object') {
      if (node.id === 'find-001') { node.workflowStatus = 'PENDING'; node.allowedActions = allowedActions; }
      Object.values(node).forEach(patch);
    }
  };
  await page.route('**/api/v1/**', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!(response.headers()['content-type'] ?? '').includes('json')) return route.fulfill({ response });
    const body = await response.json();
    patch(body);
    return route.fulfill({ response, json: body });
  });
  await page.route('**/api/v1/evidence/*/content', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: blankPdf }));
}

async function mockedCase(page, allowedActions) {
  await mockFindingRoutes(page, allowedActions);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('region', { name: 'Quyết định ở bước này' }).waitFor();
}

async function openSubmitDialog(page) {
  await mockFindingRoutes(page, ['SUBMIT_BRANCH']);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByPlaceholder(/Nêu rõ nội dung đã khắc phục/).fill('Đã bổ sung hóa đơn và hợp đồng tín dụng.');
  await page.getByRole('button', { name: /Gửi kiểm soát chi nhánh/ }).first().click();
  await page.getByRole('dialog', { name: 'Chọn người duyệt rồi gửi' }).waitFor();
}
function closeRoutes(page) {
  return Promise.all([page.unroute('**/api/v1/evidence/*/content'), page.unroute('**/api/v1/**')]);
}

// Cho hiệu ứng hữu hạn chạy xong: hiệu ứng hiện dần đổi độ trong suốt giữa chừng và làm sai phép đo tương phản.
async function settle(page) {
  await page.evaluate(() => document.getAnimations().forEach(animation => {
    if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
  }));
  await page.waitForTimeout(300);
}

// Trang cố tình sai: mỗi luật dưới đây phải được báo, nếu không thì bộ kiểm đã hỏng và kết quả "0 lỗi" không đáng tin.
const knownBadPage = `<html><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body>
<h2>a</h2><h4>b</h4><h5 style="display:block;min-height:10px"></h5>
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10"><svg role="img" width="10" height="10"></svg>
<button></button><a href="#" style="display:inline-block;width:10px;height:10px"></a><input type="text">
<div role="foo"></div><div aria-labelledby="missing">x</div>
<div id="dup"></div><div id="dup"></div><label for="dup">L</label>
<div aria-hidden="true"><button>an</button></div><div tabindex="3">t</div>
<ul><div>sai</div></ul><li>mồ côi</li>
<p style="color:#aaa;background:#fff">nhạt</p><dialog open>d</dialog>
<div style="overflow:auto;height:20px"><p style="margin:0;height:80px">cao</p></div>
<button><a href="#">lồng</a></button></body></html>`;
const expectedRules = ['html-lang', 'document-title', 'meta-viewport', 'landmark-one-main', 'page-has-heading-one', 'heading-order', 'empty-heading', 'image-alt', 'svg-img-alt', 'button-name', 'link-name', 'label', 'aria-roles', 'aria-valid-attr-value', 'duplicate-id-aria', 'aria-hidden-focus', 'tabindex', 'list', 'listitem', 'color-contrast', 'aria-dialog-name', 'scrollable-region-focusable', 'nested-interactive'];

const browser = await chromium.launch({ headless: true });
const found = new Map();
const pagesScanned = [];

try {
  const selfTestPage = await browser.newPage();
  await selfTestPage.setContent(knownBadPage);
  const reported = new Set((await selfTestPage.evaluate(collectA11yViolations)).map(item => item.rule));
  await selfTestPage.close();
  const silent = expectedRules.filter(rule => !reported.has(rule));
  if (silent.length > 0) throw new Error(`Bộ kiểm không bắt được lỗi đã biết: ${silent.join(', ')}`);


  for (const account of [...new Set(scenarios.map(item => item.account))]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    if (account) await loginAs(page, account);
    for (const scenario of scenarios.filter(item => item.account === account)) {
      await page.goto(new URL(scenario.path, APP_URL).href, { waitUntil: 'networkidle' });
      await page.locator('body').waitFor();
      if (scenario.act) await scenario.act(page).catch(error => { throw new Error(`${scenario.name}: không mở được trạng thái cần kiểm (${error.message.split('\n')[0]})`); });
      await settle(page);
      const violations = await page.evaluate(collectA11yViolations);
      pagesScanned.push(scenario.name);
      await scenario.after?.(page);
      for (const violation of violations) {
        const key = `${violation.rule}|${violation.target}|${violation.detail}`;
        const entry = found.get(key) ?? { ...violation, pages: new Set() };
        entry.pages.add(scenario.name);
        found.set(key, entry);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
}

const byRule = new Map();
for (const entry of found.values()) {
  const rule = byRule.get(entry.rule) ?? { impact: entry.impact, items: [] };
  rule.items.push(entry);
  byRule.set(entry.rule, rule);
}
const impactOrder = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const rules = [...byRule.entries()].sort((a, b) => impactOrder[a[1].impact] - impactOrder[b[1].impact] || b[1].items.length - a[1].items.length);

console.log(`Đã quét ${pagesScanned.length} màn: ${pagesScanned.join('; ')}`);
for (const [rule, { impact, items }] of rules) {
  console.log(`\n[${impact}] ${rule}: ${items.length} phần tử`);
  for (const item of items.slice(0, verbose ? items.length : 3)) {
    console.log(`  - ${item.target} | ${item.detail} | ${[...item.pages].slice(0, 3).join(', ')}${item.pages.size > 3 ? ` (+${item.pages.size - 3})` : ''}`);
  }
}

const blocking = rules.filter(([, { impact }]) => failOn.has(impact)).reduce((total, [, { items }]) => total + items.length, 0);
const totals = Object.fromEntries(['critical', 'serious', 'moderate', 'minor'].map(level => [level, rules.filter(([, { impact }]) => impact === level).reduce((sum, [, { items }]) => sum + items.length, 0)]));
console.log(`\nTổng: ${JSON.stringify(totals)}`);
if (blocking > 0) {
  console.error(`a11y-smoke: còn ${blocking} lỗi mức ${[...failOn].join('/')}`);
  process.exit(1);
}
console.log('a11y-smoke: OK');
