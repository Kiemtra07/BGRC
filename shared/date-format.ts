/**
 * Ngày và giờ hiển thị trong toàn hệ thống: DD/MM/YYYY, giờ ghi sau ngày (DD/MM/YYYY HH:mm).
 *
 * Dữ liệu truyền qua API, lưu trong cơ sở dữ liệu và nằm trong địa chỉ trang vẫn là YYYY-MM-DD hoặc ISO 8601
 * để máy đọc và sắp xếp được. Chỉ chỗ người dùng nhìn thấy hoặc gõ vào mới đi qua các hàm ở đây.
 *
 * Quy ước:
 * - Chuỗi chỉ có ngày (`2026-11-26`) là ngày lịch, đổi chữ thẳng sang `26/11/2026`, không qua `Date` nên không lệch ngày theo múi giờ.
 * - Thời điểm (`2026-11-26T03:00:00Z`, số mili giây, đối tượng `Date`) hiển thị theo giờ Việt Nam (UTC+7, không có giờ mùa hè),
 *   cho kết quả giống nhau trên trình duyệt, máy chủ Vercel (UTC) và máy chạy kiểm thử.
 * - `toLocaleDateString('vi-VN')` không dùng được: nó cho `5/3/2026` (không đệm số 0), `09:07:03 5/3/2026` (giờ trước ngày)
 *   và dạng ngắn `5/3/26` (năm hai chữ số).
 */

export type DateLike = string | number | Date | null | undefined;

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const DISPLAY_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

const pad = (value: number): string => String(value).padStart(2, '0');

interface Parts { year: number; month: number; day: number; hour: number; minute: number; second: number }

const isCalendarDate = (year: number, month: number, day: number): boolean => {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

const partsOfInstant = (milliseconds: number): Parts | null => {
  if (!Number.isFinite(milliseconds)) return null;
  const shifted = new Date(milliseconds + VIETNAM_OFFSET_MS);
  if (Number.isNaN(shifted.getTime())) return null;
  return {
    year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes(), second: shifted.getUTCSeconds(),
  };
};

/** Tách một giá trị thành các phần ngày giờ. `timeKnown` là false khi giá trị chỉ có ngày. */
function partsOf(value: DateLike): (Parts & { timeKnown: boolean }) | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const parts = partsOfInstant(value.getTime());
    return parts && { ...parts, timeKnown: true };
  }
  if (typeof value === 'number') {
    const parts = partsOfInstant(value);
    return parts && { ...parts, timeKnown: true };
  }
  const text = value.trim();
  if (!text) return null;
  const dateOnly = DATE_ONLY.exec(text);
  if (dateOnly) {
    const [year, month, day] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    return isCalendarDate(year, month, day) ? { year, month, day, hour: 0, minute: 0, second: 0, timeKnown: false } : null;
  }
  const display = DISPLAY_DATE.exec(text);
  if (display) {
    const [day, month, year] = [Number(display[1]), Number(display[2]), Number(display[3])];
    return isCalendarDate(year, month, day) ? { year, month, day, hour: 0, minute: 0, second: 0, timeKnown: false } : null;
  }
  // Giờ ghi không kèm múi giờ là giờ treo tường đã theo Việt Nam: giữ nguyên, không quy đổi.
  const local = LOCAL_DATE_TIME.exec(text);
  if (local) {
    const parts = {
      year: Number(local[1]), month: Number(local[2]), day: Number(local[3]),
      hour: Number(local[4]), minute: Number(local[5]), second: Number(local[6] ?? 0),
    };
    return isCalendarDate(parts.year, parts.month, parts.day) ? { ...parts, timeKnown: true } : null;
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  const parts = partsOfInstant(parsed);
  return parts && { ...parts, timeKnown: true };
}

const dateText = (parts: Parts): string => `${pad(parts.day)}/${pad(parts.month)}/${parts.year}`;

/** `DD/MM/YYYY`. Giá trị không đọc được trả về nguyên văn (để người dùng còn thấy dữ liệu gốc); rỗng thì trả `fallback`. */
export function formatDate(value: DateLike, fallback = ''): string {
  const parts = partsOf(value);
  if (parts) return dateText(parts);
  if (typeof value === 'string' && value.trim()) return value.trim();
  return fallback;
}

/** `DD/MM/YYYY HH:mm`, thêm `:ss` khi cần. Giá trị chỉ có ngày thì chỉ trả phần ngày. */
export function formatDateTime(value: DateLike, options: { seconds?: boolean; fallback?: string } = {}): string {
  const parts = partsOf(value);
  if (!parts) return typeof value === 'string' && value.trim() ? value.trim() : (options.fallback ?? '');
  if (!parts.timeKnown) return dateText(parts);
  const clock = `${pad(parts.hour)}:${pad(parts.minute)}${options.seconds ? `:${pad(parts.second)}` : ''}`;
  return `${dateText(parts)} ${clock}`;
}

/** `HH:mm` theo giờ Việt Nam. */
export function formatClock(value: DateLike, fallback = ''): string {
  const parts = partsOf(value);
  return parts?.timeKnown ? `${pad(parts.hour)}:${pad(parts.minute)}` : fallback;
}

/** `DD/MM/YYYY - DD/MM/YYYY` cho một khoảng ngày; thiếu đầu nào thì ghi `...` ở đầu đó. */
export function formatDateRange(from: DateLike, to: DateLike, separator = ' - '): string {
  return `${formatDate(from, '...')}${separator}${formatDate(to, '...')}`;
}

/** Cận của bộ lọc khoảng ngày: bên không nhập được hệ thống điền ngày giả 1900-01-01 hoặc 2999-12-31, hiển thị thành `...`. */
export function formatFilterBound(value: DateLike): string {
  if (value === null || value === undefined || value === '' || value === '1900-01-01' || value === '2999-12-31') return '...';
  return formatDate(value);
}

/** Ngày hôm nay theo giờ Việt Nam, dạng `YYYY-MM-DD` (dùng làm giá trị mặc định). */
export function todayIsoDate(now: Date = new Date(), offsetDays = 0): string {
  const parts = partsOfInstant(now.getTime() + offsetDays * 86_400_000);
  return parts ? `${parts.year}-${pad(parts.month)}-${pad(parts.day)}` : '';
}

/** Ngày dùng trong tên tệp: `DD-MM-YYYY` (tên tệp không chứa được dấu gạch chéo). */
export function fileNameDate(now: Date = new Date()): string {
  const parts = partsOfInstant(now.getTime());
  return parts ? `${pad(parts.day)}-${pad(parts.month)}-${parts.year}` : '';
}

/** `YYYY-MM-DD` từ chữ người dùng gõ. Nhận `D/M/YYYY`, `DD/MM/YYYY`, `DD-MM-YYYY`, `DD.MM.YYYY`, `DDMMYYYY` và dạng ISO. */
export function parseDateText(text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  const iso = DATE_ONLY.exec(value);
  let year: number; let month: number; let day: number;
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else {
    const compact = /^(\d{2})(\d{2})(\d{4})$/.exec(value);
    const separated = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4})$/.exec(value);
    const match = compact ?? separated;
    if (!match) return null;
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  return isCalendarDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** Danh sách ngày cách nhau dấu phẩy hoặc xuống dòng, ví dụ `30/04/2026, 01/05/2026`. */
export function parseDateList(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const token of text.split(/[,;\n]/).map(item => item.trim()).filter(Boolean)) {
    const iso = parseDateText(token);
    if (iso) { if (!valid.includes(iso)) valid.push(iso); } else invalid.push(token);
  }
  return { valid, invalid };
}
