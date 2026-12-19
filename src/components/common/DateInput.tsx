import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { formatDate, parseDateText } from '../../../shared/date-format';

interface DateInputProps {
  /** Giá trị dạng YYYY-MM-DD, hoặc chuỗi rỗng khi chưa chọn ngày. */
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  id?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  /** Ngày nhỏ nhất và lớn nhất cho phép, dạng YYYY-MM-DD. */
  min?: string;
  max?: string;
}

/**
 * Ô nhập ngày luôn hiện và nhận DD/MM/YYYY, không phụ thuộc ngôn ngữ của trình duyệt (ô `type="date"` gốc hiện theo
 * ngôn ngữ máy nên máy tiếng Anh sẽ thấy MM/DD/YYYY). Giá trị đi ra là YYYY-MM-DD hoặc chuỗi rỗng, nên nơi dùng
 * không phải đổi gì ngoài thay thẻ `input`.
 *
 * Gõ ngày hợp lệ thì giá trị cập nhật ngay; còn gõ dở hoặc sai ngày thì giá trị là rỗng và ô báo lỗi,
 * để một bộ lọc không âm thầm chạy với ngày cũ. Nút lịch mở bảng chọn ngày của trình duyệt.
 */
export const DateInput: React.FC<DateInputProps> = ({ value, onChange, ariaLabel, id, className = '', required, disabled, min, max }) => {
  const [draft, setDraft] = useState(() => formatDate(value));
  const [touched, setTouched] = useState(false);
  const textRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);

  // Giá trị đổi từ bên ngoài (xóa bộ lọc, nạp từ địa chỉ trang) thì ô hiện theo; gõ dở không bị ghi đè.
  useEffect(() => {
    if ((parseDateText(draft) ?? '') !== value) setDraft(formatDate(value));
    // `draft` cố ý không nằm trong danh sách phụ thuộc: chỉ đồng bộ khi `value` đổi.
  }, [value]);

  const parsed = parseDateText(draft);
  const incomplete = draft.trim() !== '' && parsed === null;
  const outOfRange = parsed !== null && ((min && parsed < min) || (max && parsed > max));
  const problem = incomplete
    ? 'Nhập ngày theo dạng DD/MM/YYYY, ví dụ 26/11/2026.'
    : outOfRange
      ? min && parsed! < min ? `Ngày phải từ ${formatDate(min)} trở đi.` : `Ngày phải đến ${formatDate(max)} trở về trước.`
      : required && draft.trim() === '' ? 'Chọn ngày.' : '';

  // Để biểu mẫu có `required` hoặc kiểm tra gốc của trình duyệt chặn gửi khi ngày sai.
  useEffect(() => { textRef.current?.setCustomValidity(problem); }, [problem]);

  const commit = (iso: string) => { if (iso !== value) onChange(iso); };

  const handleText = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = maskDateText(event.target.value, draft);
    setDraft(next);
    commit(parseDateText(next) ?? '');
  };

  const handlePicker = (event: React.ChangeEvent<HTMLInputElement>) => {
    setDraft(formatDate(event.target.value));
    commit(event.target.value);
    setTouched(false);
  };

  const openPicker = () => {
    const picker = pickerRef.current;
    if (!picker || disabled) return;
    if (typeof picker.showPicker === 'function') picker.showPicker();
    else picker.click();
  };

  const showProblem = touched && problem !== '';
  return (
    <span className="block">
      <span className="relative block">
        <input
          ref={textRef}
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={10}
          placeholder="DD/MM/YYYY"
          aria-label={ariaLabel}
          aria-invalid={showProblem || undefined}
          value={draft}
          required={required}
          disabled={disabled}
          onChange={handleText}
          onBlur={() => { setTouched(true); if (parsed) setDraft(formatDate(parsed)); }}
          className={`${className} pr-9 ${showProblem ? '!border-red-400' : ''}`}
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          onClick={openPicker}
          aria-label={ariaLabel ? `Chọn ${ariaLabel.toLowerCase()} trên lịch` : 'Chọn ngày trên lịch'}
          className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-brand-600 disabled:opacity-40"
        >
          <CalendarDays className="h-4 w-4" aria-hidden="true" />
        </button>
        <input ref={pickerRef} type="date" tabIndex={-1} aria-hidden="true" value={value} min={min} max={max} disabled={disabled} onChange={handlePicker} className="pointer-events-none absolute bottom-0 right-0 h-0 w-0 opacity-0" />
      </span>
      {showProblem && <span role="alert" className="mt-1 block text-[11px] font-semibold text-red-700">{problem}</span>}
    </span>
  );
};

/**
 * Tự chèn dấu gạch chéo khi gõ tiến: sau hai số của ngày và sau hai số của tháng. Chấp nhận người dùng
 * tự gõ `5/3/2026`, và đổi `-`, `.`, khoảng trắng thành `/`. Xóa lùi thì không chèn lại dấu.
 */
export function maskDateText(raw: string, previous: string): string {
  const cleaned = raw.replace(/[-.\s]/g, '/').replace(/[^\d/]/g, '').replace(/\/{2,}/g, '/').replace(/^\//, '');
  const typingForward = cleaned.length > previous.length;
  if (typingForward && (/^\d{2}$/.test(cleaned) || /^\d{1,2}\/\d{2}$/.test(cleaned))) return `${cleaned}/`;
  return cleaned.slice(0, 10);
}
