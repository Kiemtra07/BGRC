//! Cookie của bản web do Rust giữ. Giao diện trong cửa sổ không bao giờ thấy cookie phiên.

use std::collections::BTreeMap;

#[derive(Debug, Default)]
pub struct Jar {
    values: BTreeMap<String, String>,
}

impl Jar {
    /// Nhận một tiêu đề `Set-Cookie`. Cookie rỗng, `Max-Age=0` hoặc hết hạn từ trước thì bỏ.
    pub fn absorb(&mut self, set_cookie: &str) {
        let mut parts = set_cookie.split(';');
        let Some((name, value)) = parts.next().and_then(|pair| pair.split_once('=')) else { return };
        let (name, value) = (name.trim(), value.trim());
        let expired = value.is_empty()
            || parts.filter_map(|part| part.trim().split_once('=')).any(|(key, text)| {
                (key.eq_ignore_ascii_case("max-age") && text.trim().parse::<i64>().is_ok_and(|age| age <= 0))
                    || (key.eq_ignore_ascii_case("expires") && expired_year(text))
            });
        if expired {
            self.values.remove(name);
        } else {
            self.values.insert(name.to_string(), value.to_string());
        }
    }

    pub fn header(&self) -> Option<String> {
        let pairs: Vec<String> = self.values.iter().map(|(name, value)| format!("{name}={value}")).collect();
        (!pairs.is_empty()).then(|| pairs.join("; "))
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }

    pub fn clear(&mut self) {
        self.values.clear();
    }
}

/// Máy chủ xóa cookie bằng một ngày trong quá khứ xa (thường là 1970). Không cần đọc trọn ngày giờ.
fn expired_year(date: &str) -> bool {
    date.split(|c: char| !c.is_ascii_digit())
        .filter(|word| word.len() == 4)
        .any(|year| year.parse::<u32>().is_ok_and(|year| year <= 2000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_values_and_drops_attributes() {
        let mut jar = Jar::default();
        jar.absorb("audit_bgs_session=abc; Path=/; HttpOnly; Secure; Domain=a.vn; Max-Age=1800");
        jar.absorb("audit_bgs_csrf=x%3Dy; Path=/");
        assert_eq!(jar.header().unwrap(), "audit_bgs_csrf=x%3Dy; audit_bgs_session=abc");
    }

    #[test]
    fn removes_cleared_and_expired_cookies() {
        let mut jar = Jar::default();
        for line in ["a=1", "b=2", "c=3"] {
            jar.absorb(line);
        }
        jar.absorb("a=; Path=/");
        jar.absorb("b=2; Max-Age=0");
        jar.absorb("c=3; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
        assert_eq!(jar.header(), None);
        jar.absorb("d=4; Expires=Wed, 01 Jan 2031 00:00:00 GMT");
        assert_eq!(jar.get("d"), Some("4"));
    }
}
