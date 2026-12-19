import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { loginAs } from './auth-helpers.mjs';

/** PDF một trang trắng, hợp lệ, dựng tại chỗ để bài kiểm tra không phụ thuộc kho tệp của môi trường. */
const buildBlankPdf = () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
};
const blankPdf = buildBlankPdf();
// Nội dung tệp lấy từ kho lưu trữ ngoài (Google Drive), máy dev thường chưa nối nên trả 503; giả lập để chỉ kiểm hành vi xem trước.
const serveEvidenceContent = page => page.route('**/api/v1/evidence/*/content', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: blankPdf }));

const openCustomerCase = async page => {
  await loginAs(page, 'branchInput');
  // Mở thẳng hồ sơ theo địa chỉ: màn đầu của người dùng là danh sách việc của họ, không còn là bảng một dòng.
  await page.goto(new URL('/ho-so/find-001', page.url()).href);
  await page.getByTestId('customer-case-page').waitFor();
};

const browser = await chromium.launch({ headless: true });
const pageErrors = [];

try {
  const lockedPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  lockedPage.on('pageerror', error => pageErrors.push(error.message));
  await serveEvidenceContent(lockedPage);
  await openCustomerCase(lockedPage);
  await lockedPage.getByRole('button').filter({ hasText: 'bài thu hoạch 07.06.2026.pdf' }).click();
  await lockedPage.getByTestId('pdf-viewer').waitFor();
  assert.equal(await lockedPage.getByText('Không thể tải bản xem trước của bằng chứng.').count(), 0);
  assert.equal(await lockedPage.getByRole('button', { name: 'Xóa để thay thế' }).count(), 0, 'Hồ sơ đã chuyển duyệt không được xóa tài liệu');
  assert.equal(await lockedPage.getByText('Tải lên', { exact: true }).count(), 0, 'Hồ sơ đã chuyển duyệt không được tải thêm tài liệu');
  await lockedPage.close();

  const editablePage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  editablePage.on('pageerror', error => pageErrors.push(error.message));
  await serveEvidenceContent(editablePage);
  await editablePage.route('**/api/v1/findings/find-001', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, workflowStatus: 'PENDING' } });
  });
  await openCustomerCase(editablePage);
  await editablePage.getByRole('button', { name: 'Xóa để thay thế' }).waitFor();
  await editablePage.getByText('Tải lên', { exact: true }).waitFor();
  await editablePage.setViewportSize({ width: 375, height: 812 });
  assert.equal(await editablePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'Thanh tài liệu không được tràn ngang trên mobile');
  await editablePage.getByRole('button', { name: 'Xóa để thay thế' }).click();
  await editablePage.getByText(/Xóa ".*" khỏi hồ sơ\?/).waitFor();
  await editablePage.getByRole('button', { name: 'Giữ lại' }).click();
  assert.equal(pageErrors.length, 0, `Lỗi trình duyệt: ${pageErrors.join(' | ')}`);
  await editablePage.close();

  console.log(JSON.stringify({ status: 'PASS', unicodePdfPreview: true, lockedAfterSubmission: true, editableBeforeSubmission: true, mobileWidth: 375 }));
} finally {
  await browser.close();
}
