//! Ngày giờ theo lịch dương từ số giây Unix, không cần thư viện ngoài.

pub(crate) const DAY: u64 = 86_400;

/// Đổi số ngày kể từ 1970 sang (năm, tháng, ngày), theo thuật toán của Howard Hinnant.
pub(crate) fn civil(days: u64) -> (u64, u64, u64) {
    let shifted = days + 719_468;
    let era = shifted / 146_097;
    let day_of_era = shifted % 146_097;
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year_of_era + era * 400 + u64::from(month <= 2), month, day)
}

/// Như `civil` nhưng nhận cả ngày trước 1970, cho ô ngày của Excel.
pub(crate) fn civil_signed(days: i64) -> (i64, u64, u64) {
    // Lịch dương lặp lại sau đúng 400 năm, nên dịch ngày âm lên đủ số chu kỳ rồi trừ lại số năm.
    let cycles = (-days).max(0) / 146_097 + 1;
    let (year, month, day) = civil((days + cycles * 146_097) as u64);
    (year as i64 - cycles * 400, month, day)
}

/// Số ngày từ 1970 tới một ngày lịch. Tháng và ngày vượt quá thì dồn sang sau, như `Date.UTC`.
pub(crate) fn days(year: u64, month: u64, day: u64) -> i64 {
    let months = year as i64 * 12 + month as i64 - 1;
    let (mut year, month) = (months.div_euclid(12), months.rem_euclid(12) + 1);
    year -= i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * if month > 2 { month - 3 } else { month + 9 } + 2) / 5;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468 + day as i64 - 1
}

/// Giờ UTC dạng ISO 8601 như JavaScript viết, để so được với mốc thời gian của web.
pub(crate) fn iso(seconds: u64) -> String {
    let (year, month, day) = civil(seconds / DAY);
    let rest = seconds % DAY;
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z", rest / 3600, rest / 60 % 60, rest % 60)
}
