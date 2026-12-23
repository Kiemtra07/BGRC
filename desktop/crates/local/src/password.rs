//! Dấu băm mật khẩu để đăng nhập khi mất mạng: PBKDF2-HMAC-SHA256.

use std::num::NonZeroU32;

use ring::pbkdf2::{self, PBKDF2_HMAC_SHA256};
use ring::rand::{SecureRandom, SystemRandom};

const ITERATIONS: u32 = 600_000;
const PREFIX: &str = "pbkdf2-sha256";

/// Dạng lưu: `pbkdf2-sha256$<số vòng>$<muối>$<dấu băm>`.
pub fn hash(password: &str) -> String {
    let mut salt = [0u8; 16];
    // Hệ điều hành không cấp được số ngẫu nhiên thì không có gì an toàn để làm tiếp.
    SystemRandom::new().fill(&mut salt).expect("không lấy được số ngẫu nhiên");
    let mut digest = [0u8; 32];
    pbkdf2::derive(PBKDF2_HMAC_SHA256, NonZeroU32::new(ITERATIONS).unwrap(), &salt, password.as_bytes(), &mut digest);
    format!("{PREFIX}${ITERATIONS}${}${}", hex(&salt), hex(&digest))
}

pub fn verify(password: &str, stored: &str) -> bool {
    let mut parts = stored.split('$');
    let (Some(PREFIX), Some(rounds), Some(salt), Some(digest), None) = (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let (Some(rounds), Some(salt), Some(digest)) = (rounds.parse().ok().and_then(NonZeroU32::new), unhex(salt), unhex(digest)) else {
        return false;
    };
    pbkdf2::verify(PBKDF2_HMAC_SHA256, rounds, &salt, password.as_bytes(), &digest).is_ok()
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.is_empty() || text.len() % 2 == 1 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_same_password_matches() {
        let stored = hash("Mật khẩu thử 1");
        assert!(stored.starts_with("pbkdf2-sha256$600000$"));
        assert!(!stored.contains("thử"));
        assert!(verify("Mật khẩu thử 1", &stored));
        assert!(!verify("Mật khẩu thử 2", &stored));
        assert_ne!(stored, hash("Mật khẩu thử 1"), "mỗi lần băm dùng muối mới");
    }

    #[test]
    fn a_damaged_record_matches_nothing() {
        for stored in ["", "x", "pbkdf2-sha256$0$00$00", "pbkdf2-sha256$600000$zz$zz", "md5$1$00$00"] {
            assert!(!verify("", stored), "{stored}");
        }
    }
}
