//! Sắp xếp chữ tiếng Việt bằng ICU của Windows, cùng bộ luật mà bản web dùng qua `localeCompare`.

use std::cmp::Ordering;
use std::sync::Arc;

use windows_sys::Win32::Globalization::{ucol_close, ucol_open, ucol_strcoll, UCollator};

struct Collator(*mut UCollator);

// SAFETY: ICU cho nhiều luồng so sánh cùng lúc trên một bộ sắp xếp không bị đổi cấu hình.
unsafe impl Send for Collator {}
// SAFETY: như trên; sau khi mở không lời gọi nào đổi bộ sắp xếp.
unsafe impl Sync for Collator {}

impl Collator {
    fn compare(&self, left: &str, right: &str) -> Ordering {
        let wide = |text: &str| text.encode_utf16().collect::<Vec<u16>>();
        let (left, right) = (wide(left), wide(right));
        // SAFETY: hai con trỏ đi kèm đúng độ dài của vùng nhớ còn sống suốt lời gọi.
        let result = unsafe { ucol_strcoll(self.0, left.as_ptr(), left.len() as i32, right.as_ptr(), right.len() as i32) };
        result.cmp(&0)
    }
}

impl Drop for Collator {
    fn drop(&mut self) {
        // SAFETY: con trỏ do ucol_open trả về, khác null, và chỉ đóng ở đây một lần.
        unsafe { ucol_close(self.0) };
    }
}

/// So hai chuỗi.
pub type Compare = Arc<dyn Fn(&str, &str) -> Ordering + Send + Sync>;

/// Hàm so hai chuỗi theo thứ tự tiếng Việt. `None` khi ICU không mở được.
pub fn vietnamese() -> Option<Compare> {
    let mut status = 0;
    // SAFETY: tên vùng kết thúc bằng 0 và `status` trỏ tới biến còn sống.
    let collator = unsafe { ucol_open(c"vi_VN".as_ptr().cast(), &mut status) };
    if collator.is_null() || status > 0 {
        return None;
    }
    let collator = Collator(collator);
    Some(Arc::new(move |left, right| collator.compare(left, right)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Thứ tự dấu của tiếng Việt khác thứ tự mã ký tự: a, ă, â là ba chữ riêng và thanh điệu xếp sau cùng.
    #[test]
    fn sorts_the_vietnamese_way() {
        let collate = vietnamese().expect("Windows phải có ICU");
        let mut words = vec!["Zed", "âm", "Ân", "ăn", "an", "Đỗ", "Dũng", "hạ", "hà", "há", "hả", "hã"];
        words.sort_by(|left, right| collate(left, right));
        assert_eq!(words, ["an", "ăn", "âm", "Ân", "Dũng", "Đỗ", "hà", "hả", "hã", "há", "hạ", "Zed"]);
    }
}
