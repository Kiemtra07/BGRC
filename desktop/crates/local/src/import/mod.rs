//! Đọc tệp nhập và kiểm dữ liệu trên máy, cùng kết quả và cùng câu chữ với máy chủ web.

mod campaign;
mod docx;
pub(crate) mod schema;
mod xlsx;
mod zip;

use remote::forward::{problem, AppResponse};
use serde_json::{json, Value};

use crate::multipart;
use crate::query::reply;

const MAX_UPLOAD: usize = 25 * 1024 * 1024;
const MAX_ENTRIES: usize = 2_000;
const MAX_UNPACKED: u64 = 20 * 1024 * 1024;
const MAX_RATIO: u64 = 100;
const MAX_TEXT: usize = 5 * 1024 * 1024;

const TOO_LARGE: &str = "Tệp tải lên vượt quá giới hạn 25 MB.";
/// Vai trò được đọc tiểu biên bản, như web.
const READERS: [&str; 3] = ["ADMIN", "INTERNAL_OFFICER", "SUPERVISOR"];

pub const PREVIEWS: [&str; 3] = [
    "/api/v1/imports/findings/docx-preview",
    "/api/v1/imports/findings/document-preview",
    "/api/v1/admin/campaigns/import-draft",
];

/// Khoảng trắng theo `\s` của JavaScript.
fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn trim(text: &str) -> &str {
    text.trim_matches(space)
}

fn open<'a>(bytes: &'a [u8], broken: &str) -> Result<zip::Archive<'a>, String> {
    let archive = zip::Archive::open(bytes).ok_or_else(|| broken.to_string())?;
    if archive.entries.len() > MAX_ENTRIES {
        return Err("Tệp nén chứa quá nhiều mục dữ liệu.".into());
    }
    let mut total = 0u64;
    for entry in &archive.entries {
        total = total.saturating_add(entry.size);
        if !entry.is_folder() && entry.packed > 0 && entry.size > entry.packed.saturating_mul(MAX_RATIO) {
            return Err("Tệp nén có tỷ lệ giải nén bất thường.".into());
        }
    }
    if total > MAX_UNPACKED {
        return Err("Nội dung giải nén vượt quá giới hạn an toàn.".into());
    }
    Ok(archive)
}

/// Ba đường đọc tệp mà máy tự làm được. `None` để hỏi web: tệp PDF, hoặc người không có quyền.
pub fn preview(path: &str, content_type: &str, body: &[u8], roles: &[&str], may_configure: bool) -> Option<AppResponse> {
    let part = multipart::parse(content_type, body);
    let refused = |code: &str, title: &str, detail: &str| Some(problem(422, code, title, detail));
    if path == PREVIEWS[2] {
        if !may_configure {
            return None;
        }
        let Some(part) = part else {
            return refused("CAMPAIGN_IMPORT_FILE_REQUIRED", "Thiếu tệp chuyên đề", "Hãy tải lên một tệp DOCX, PDF hoặc Excel.");
        };
        return match campaign::draft(&part.file_name, part.content)? {
            Ok(draft) => Some(reply(&draft)),
            Err(detail) => refused("CAMPAIGN_IMPORT_UNREADABLE", "Không thể bóc tách tệp chuyên đề", &detail),
        };
    }
    if !roles.iter().any(|role| READERS.contains(role)) {
        return None;
    }
    let only_docx = path == PREVIEWS[0];
    let Some(part) = part else {
        return if only_docx {
            refused("FINDING_DOCX_REQUIRED", "Thiếu tệp DOCX", "Hãy chọn tệp DOCX có bảng sai sót được hỗ trợ.")
        } else {
            refused("FINDING_DOCUMENT_REQUIRED", "Thiếu tệp tiểu biên bản", "Hãy chọn tệp DOCX hoặc PDF có dữ liệu sai sót.")
        };
    };
    let name = part.file_name.to_lowercase();
    if !name.ends_with(".docx") {
        if only_docx {
            return refused("FINDING_DOCX_INVALID", "Sai định dạng", "Chỉ hỗ trợ tệp .docx ở nguồn này.");
        }
        if !name.ends_with(".pdf") {
            return refused("FINDING_DOCUMENT_INVALID", "Sai định dạng", "Chỉ hỗ trợ tệp .docx hoặc .pdf ở nguồn này.");
        }
        // Đọc PDF cần bộ đọc của máy chủ.
        return None;
    }
    match docx::finding_rows(part.content) {
        Ok(rows) => Some(reply(&json!({ "fileName": part.file_name, "rows": Value::Array(rows) }))),
        Err(detail) if only_docx => refused("FINDING_DOCX_UNSUPPORTED", "Không thể bóc tách DOCX", &detail),
        Err(detail) => refused("FINDING_DOCUMENT_UNSUPPORTED", "Không thể bóc tách tiểu biên bản", &detail),
    }
}
