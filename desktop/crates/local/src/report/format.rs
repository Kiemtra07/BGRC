//! Số, ngày và chuỗi viết đúng như JavaScript của web viết.

use crate::time::{civil, DAY};

/// Việt Nam ở UTC+7, không có giờ mùa hè.
const VIETNAM: u64 = 7 * 3600;

/// `String(number)`: trong tầm số của báo cáo, Rust viết giống JavaScript trừ số âm không.
pub fn js_number(value: f64) -> String {
    if value == 0.0 {
        "0".to_string()
    } else {
        value.to_string()
    }
}

/// `toLocaleString('vi-VN')` với số chữ số lẻ từ `min` tới `max`. Làm tròn nửa lên trên chuỗi thập
/// phân ngắn nhất của số, giống ICU (1,005 thành 1,01).
pub fn vi_number(value: f64, min: usize, max: usize) -> String {
    let text = value.abs().to_string();
    let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let mut digits: Vec<u8> = whole.bytes().chain(fraction.bytes()).collect();
    let mut point = whole.len();
    if fraction.len() > max {
        let up = digits[point + max] >= b'5';
        digits.truncate(point + max);
        if up {
            let mut at = digits.len();
            loop {
                if at == 0 {
                    digits.insert(0, b'1');
                    point += 1;
                    break;
                }
                at -= 1;
                if digits[at] == b'9' {
                    digits[at] = b'0';
                } else {
                    digits[at] += 1;
                    break;
                }
            }
        }
    }
    let mut fraction: Vec<u8> = digits.split_off(point);
    while fraction.len() > min && fraction.last() == Some(&b'0') {
        fraction.pop();
    }
    fraction.resize(fraction.len().max(min), b'0');

    let mut out = String::new();
    if value.is_sign_negative() {
        out.push('-');
    }
    for (at, digit) in digits.iter().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push('.');
        }
        out.push(*digit as char);
    }
    if !fraction.is_empty() {
        out.push(',');
        out.extend(fraction.iter().map(|digit| *digit as char));
    }
    out
}

/// Độ dài như JavaScript đếm.
pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Ký tự mà `trim()` và `\s` của JavaScript coi là khoảng trắng.
pub fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

pub fn js_trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

/// Gộp mọi chuỗi khoảng trắng thành một dấu cách rồi cắt hai đầu.
pub fn collapse(text: &str) -> String {
    text.split(js_space).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

fn number(text: &str, length: usize) -> Option<u64> {
    (text.len() == length && text.bytes().all(|byte| byte.is_ascii_digit())).then(|| text.parse().ok()).flatten()
}

fn calendar(year: u64, month: u64, day: u64) -> bool {
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    (1900..=2999).contains(&year) && day >= 1 && day <= days
}

/// `YYYY-MM-DD` thành (năm, tháng, ngày).
pub fn date_parts(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.split('-');
    let (year, month, day) = (number(parts.next()?, 4)?, number(parts.next()?, 2)?, number(parts.next()?, 2)?);
    (parts.next().is_none() && calendar(year, month, day)).then_some((year, month, day))
}

/// Số ngày kể từ 1970 của một ngày lịch (thuật toán của Howard Hinnant).
pub fn days_from_civil(year: u64, month: u64, day: u64) -> i64 {
    let year = year as i64 - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let month = month as i64;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day as i64 - 1;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

/// Giây Unix của một thời điểm ISO có múi giờ.
fn instant(text: &str) -> Option<i64> {
    let (date, time) = text.split_once('T')?;
    let (year, month, day) = date_parts(date)?;
    let (clock, offset) = match time.strip_suffix('Z') {
        Some(clock) => (clock, 0),
        None => {
            let at = time.rfind(['+', '-'])?;
            let (hours, minutes) = time[at + 1..].split_once(':')?;
            let offset = (number(hours, 2)? * 3600 + number(minutes, 2)? * 60) as i64;
            (&time[..at], if time.as_bytes()[at] == b'-' { -offset } else { offset })
        }
    };
    let mut parts = clock.split(':');
    let hour = number(parts.next()?, 2)? as i64;
    let minute = number(parts.next()?, 2)? as i64;
    Some(days_from_civil(year, month, day) * DAY as i64 + hour * 3600 + minute * 60 - offset)
}

/// Ngày của một thời điểm ISO có múi giờ, theo giờ Việt Nam.
fn instant_date(text: &str) -> Option<(u64, u64, u64)> {
    u64::try_from(instant(text)?).ok().map(|seconds| vietnam(seconds).0)
}

/// Thời điểm ISO thành `DD/MM/YYYY HH:mm` giờ Việt Nam.
pub fn moment(text: &str) -> Option<String> {
    u64::try_from(instant(text)?).ok().map(|seconds| date_time(seconds, false))
}

/// `formatDate` của web: `DD/MM/YYYY`, không đọc được thì giữ nguyên chữ.
pub fn format_date(value: &str) -> String {
    let text = js_trim(value);
    let shown = |(year, month, day): (u64, u64, u64)| format!("{day:02}/{month:02}/{year}");
    let displayed = || {
        let mut parts = text.split('/');
        let (day, month, year) = (parts.next()?, parts.next()?, parts.next()?);
        let short = |part: &str| number(part, 1).or_else(|| number(part, 2));
        let (day, month, year) = (short(day)?, short(month)?, number(year, 4)?);
        (parts.next().is_none() && calendar(year, month, day)).then_some((year, month, day))
    };
    let local = || {
        let (date, time) = text.split_once(['T', ' '])?;
        (time.len() >= 5 && !time.ends_with('Z') && !time.contains('+') && !time.contains('-')).then(|| date_parts(date)).flatten()
    };
    date_parts(text).or_else(displayed).or_else(local).or_else(|| instant_date(text)).map(shown).unwrap_or_else(|| text.to_string())
}

fn vietnam(seconds: u64) -> ((u64, u64, u64), u64) {
    let local = seconds + VIETNAM;
    (civil(local / DAY), local % DAY)
}

/// `DD/MM/YYYY HH:mm` theo giờ Việt Nam, thêm `:ss` khi cần.
pub fn date_time(seconds: u64, with_seconds: bool) -> String {
    let ((year, month, day), rest) = vietnam(seconds);
    let mut out = format!("{day:02}/{month:02}/{year} {:02}:{:02}", rest / 3600, rest / 60 % 60);
    if with_seconds {
        out.push_str(&format!(":{:02}", rest % 60));
    }
    out
}

/// Ngày dùng trong tên tệp, `DD-MM-YYYY`.
pub fn file_date(seconds: u64) -> String {
    let ((year, month, day), _) = vietnam(seconds);
    format!("{day:02}-{month:02}-{year}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_read_like_the_browser() {
        assert_eq!(vi_number(1_234_567.125, 0, 3), "1.234.567,125");
        assert_eq!(vi_number(1.005, 0, 2), "1,01");
        assert_eq!(vi_number(2.5, 0, 0), "3");
        assert_eq!(vi_number(999.9996, 0, 3), "1.000");
        assert_eq!(vi_number(1000.0, 2, 2), "1.000,00");
        assert_eq!(vi_number(0.1 + 0.2, 0, 3), "0,3");
        assert_eq!(js_number(15.0), "15");
        assert_eq!(js_number(1_234_567.125), "1234567.125");
    }

    #[test]
    fn dates_read_day_month_year() {
        assert_eq!(format_date("2026-06-05"), "05/06/2026");
        assert_eq!(format_date("2026-06-30T20:00:00.000Z"), "01/07/2026");
        assert_eq!(format_date("2026-02-30"), "2026-02-30");
        assert_eq!(date_time(1_781_492_400, true), "15/06/2026 10:00:00");
        assert_eq!(file_date(1_781_492_400), "15-06-2026");
    }
}
