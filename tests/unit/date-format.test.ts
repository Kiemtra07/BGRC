import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileNameDate, formatClock, formatDate, formatDateRange, formatDateTime, formatFilterBound, parseDateList, parseDateText, todayIsoDate } from '../../shared/date-format';
import { maskDateText } from '../../src/components/common/DateInput';

describe('định dạng ngày DD/MM/YYYY', () => {
  it('đổi chuỗi chỉ có ngày thẳng sang DD/MM/YYYY, không lệch theo múi giờ', () => {
    expect(formatDate('2026-11-26')).toBe('26/11/2026');
    expect(formatDate('2026-03-05')).toBe('05/03/2026');
    expect(formatDate('5/3/2026')).toBe('05/03/2026');
  });

  it('thời điểm có múi giờ hiển thị theo giờ Việt Nam, ngày đứng trước giờ', () => {
    // 17:00 UTC ngày 25 là 00:00 ngày 26 ở Việt Nam
    expect(formatDate('2026-11-25T17:00:00.000Z')).toBe('26/11/2026');
    expect(formatDateTime('2026-11-25T17:05:09.000Z')).toBe('26/11/2026 00:05');
    expect(formatDateTime('2026-11-25T17:05:09.000Z', { seconds: true })).toBe('26/11/2026 00:05:09');
    expect(formatDateTime(new Date(Date.UTC(2026, 2, 5, 2, 7, 3)), { seconds: true })).toBe('05/03/2026 09:07:03');
    expect(formatClock(new Date(Date.UTC(2026, 2, 5, 2, 7, 3)))).toBe('09:07');
  });

  it('giờ ghi không kèm múi giờ giữ nguyên, chuỗi chỉ có ngày thì không thêm giờ', () => {
    expect(formatDateTime('2026-08-24 10:00')).toBe('24/08/2026 10:00');
    expect(formatDateTime('2026-08-24')).toBe('24/08/2026');
  });

  it('giá trị rỗng dùng giá trị thay thế, giá trị không đọc được trả nguyên văn', () => {
    expect(formatDate(undefined, 'Chưa có')).toBe('Chưa có');
    expect(formatDate('', 'Chưa có')).toBe('Chưa có');
    expect(formatDate('2026-02-30')).toBe('2026-02-30');
    expect(formatDate('không rõ')).toBe('không rõ');
    expect(formatDate(new Date('x'), 'Chưa có')).toBe('Chưa có');
  });

  it('khoảng ngày và cận bộ lọc bỏ ngày giả', () => {
    expect(formatDateRange('2026-01-01', '2026-03-31')).toBe('01/01/2026 - 31/03/2026');
    expect(formatDateRange('2026-01-01', undefined)).toBe('01/01/2026 - ...');
    expect(formatFilterBound('1900-01-01')).toBe('...');
    expect(formatFilterBound('2999-12-31')).toBe('...');
    expect(formatFilterBound('2026-04-30')).toBe('30/04/2026');
  });

  it('ngày hôm nay và tên tệp theo giờ Việt Nam', () => {
    const lateEveningUtc = new Date(Date.UTC(2026, 11, 18, 20, 30));
    expect(todayIsoDate(lateEveningUtc)).toBe('2026-12-19');
    expect(todayIsoDate(lateEveningUtc, 30)).toBe('2027-01-18');
    expect(fileNameDate(lateEveningUtc)).toBe('19-12-2026');
  });
});

describe('đọc ngày người dùng gõ', () => {
  it('nhận D/M/YYYY, DD/MM/YYYY, dấu gạch ngang, dấu chấm, dạng liền và ISO', () => {
    expect(parseDateText('26/11/2026')).toBe('2026-11-26');
    expect(parseDateText('5/3/2026')).toBe('2026-03-05');
    expect(parseDateText('05-03-2026')).toBe('2026-03-05');
    expect(parseDateText('05.03.2026')).toBe('2026-03-05');
    expect(parseDateText('05032026')).toBe('2026-03-05');
    expect(parseDateText('2026-03-05')).toBe('2026-03-05');
  });

  it('ngày đứng trước tháng: 03/05/2026 là ngày 3 tháng 5', () => {
    expect(parseDateText('03/05/2026')).toBe('2026-05-03');
    expect(parseDateText('13/01/2026')).toBe('2026-01-13');
    expect(parseDateText('01/13/2026')).toBeNull();
  });

  it('từ chối ngày không có thật, năm hai chữ số và chữ dở dang', () => {
    for (const text of ['31/02/2026', '29/02/2027', '00/01/2026', '26/11/26', '26/11', '', 'abc', '26/11/20266']) {
      expect(parseDateText(text), text).toBeNull();
    }
    expect(parseDateText('29/02/2028')).toBe('2028-02-29');
  });

  it('danh sách ngày tách ngày hợp lệ, bỏ trùng và báo phần không nhận được', () => {
    expect(parseDateList('30/04/2026, 01/05/2026; 30/04/2026\n31/04/2026, tết')).toEqual({
      valid: ['2026-04-30', '2026-05-01'],
      invalid: ['31/04/2026', 'tết'],
    });
  });
});

describe('ô nhập ngày tự chèn dấu gạch chéo', () => {
  it('chèn sau ngày và sau tháng khi gõ tiến', () => {
    expect(maskDateText('2', '')).toBe('2');
    expect(maskDateText('26', '2')).toBe('26/');
    expect(maskDateText('26/1', '26/')).toBe('26/1');
    expect(maskDateText('26/11', '26/1')).toBe('26/11/');
    expect(maskDateText('26/11/2026', '26/11/')).toBe('26/11/2026');
  });

  it('xóa lùi không chèn lại dấu, ký tự lạ bị bỏ, dấu ngăn khác đổi thành gạch chéo', () => {
    expect(maskDateText('26/11', '26/11/')).toBe('26/11');
    expect(maskDateText('26', '26/')).toBe('26');
    expect(maskDateText('26-11-2026', '')).toBe('26/11/2026');
    expect(maskDateText('26a/11', '26/1')).toBe('26/11/');
    expect(maskDateText('26/11/2026999', '26/11/2026')).toBe('26/11/2026');
  });

  it('cho gõ ngày một chữ số: 5/3/2026', () => {
    expect(maskDateText('5/', '5')).toBe('5/');
    expect(maskDateText('5/3', '5/')).toBe('5/3');
    expect(maskDateText('5/3/', '5/3')).toBe('5/3/');
    expect(maskDateText('5/3/2026', '5/3/')).toBe('5/3/2026');
  });
});

describe('mã giao diện không tự định dạng ngày', () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
  const sources = walk(path.resolve(process.cwd(), 'src')).map(file => ({ file: path.relative(process.cwd(), file).replaceAll('\\', '/'), text: fs.readFileSync(file, 'utf8') }));

  it('không dùng toLocaleDateString, toLocaleTimeString hay Intl.DateTimeFormat: kết quả đổi theo ngôn ngữ máy', () => {
    const offenders = sources.filter(({ text }) => /toLocaleDateString|toLocaleTimeString|Intl\.DateTimeFormat|new Date\([^)]*\)\.toLocaleString/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('chỉ DateInput được dùng ô type="date" gốc, các màn hình khác dùng DateInput', () => {
    const offenders = sources.filter(({ file, text }) => !file.endsWith('common/DateInput.tsx') && /type=(?:"date"|'date')/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('tên tệp tải về lấy ngày từ fileNameDate, không cắt chuỗi ISO', () => {
    const offenders = sources.filter(({ text }) => /toISOString\(\)\.slice\(0, ?10\)/.test(text)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
