//! Thân `multipart/form-data` chứa một tệp: đọc cái giao diện gửi và dựng lại khi gửi lên web.

pub struct Part<'a> {
    pub file_name: String,
    pub mime: String,
    pub content: &'a [u8],
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

/// Phần đầu tiên có tên tệp. `None` khi thân không đúng dạng.
pub fn parse<'a>(content_type: &str, body: &'a [u8]) -> Option<Part<'a>> {
    let boundary = content_type.split("boundary=").nth(1)?.split(';').next()?.trim().trim_matches('"');
    let delimiter = format!("\r\n--{boundary}");
    // Dấu phân cách đầu tiên không có dòng trống đứng trước.
    let mut rest = body.strip_prefix(&delimiter.as_bytes()[2..])?;
    loop {
        let head_end = find(rest, b"\r\n\r\n")?;
        let head = String::from_utf8_lossy(&rest[..head_end]);
        let content_end = head_end + 4 + find(&rest[head_end + 4..], delimiter.as_bytes())?;
        if let Some(name) = head.split("filename=\"").nth(1).and_then(|name| name.split('"').next()) {
            let mime = head
                .lines()
                .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-type:").map(|value| value.trim().to_string()))
                .unwrap_or_default();
            // Trình duyệt mã hóa đúng ba ký tự này trong tên tệp.
            let file_name = name.replace("%22", "\"").replace("%0D", "\r").replace("%0A", "\n");
            return Some(Part { file_name, mime, content: &rest[head_end + 4..content_end] });
        }
        rest = &rest[content_end + delimiter.len()..];
    }
}

pub fn build(boundary: &str, name: &str, mime: &str, content: &[u8]) -> Vec<u8> {
    let name = name.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A");
    let mut body = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
    body.extend_from_slice(content);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_built_reads_back_byte_for_byte() {
        let content = b"%PDF\r\n\r\n--gan-giong-ranh\x00\xff";
        let body = build("ranh-1", "Biên bản \"số 2\".pdf", "application/pdf", content);
        let part = parse("multipart/form-data; boundary=ranh-1", &body).unwrap();
        assert_eq!((part.file_name.as_str(), part.mime.as_str(), part.content), ("Biên bản \"số 2\".pdf", "application/pdf", &content[..]));
    }

    #[test]
    fn a_field_before_the_file_is_skipped_and_a_broken_body_is_refused() {
        let body = b"--r\r\nContent-Disposition: form-data; name=\"ghi-chu\"\r\n\r\nabc\r\n--r\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.png\"\r\nContent-Type: image/png\r\n\r\nPNG\r\n--r--\r\n";
        assert_eq!(parse("multipart/form-data; boundary=\"r\"", body).unwrap().content, b"PNG");
        for broken in [&body[..40], b"khong phai multipart" as &[u8]] {
            assert!(parse("multipart/form-data; boundary=r", broken).is_none());
        }
        assert!(parse("application/json", body).is_none());
    }
}
