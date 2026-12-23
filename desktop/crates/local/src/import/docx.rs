//! Tiểu biên bản và tệp chuyên đề dạng DOCX, chuyển từ `finding-document-import.ts` và
//! `campaign-document-import.ts`. Web tìm thẻ bằng biểu thức chính quy, nên ở đây quét chữ y như vậy.

use serde_json::{Map, Value};

use super::{open, space, trim, MAX_TEXT, MAX_UPLOAD, TOO_LARGE};

const BROKEN: &str = "Tệp DOCX không hợp lệ hoặc không thể mở.";

/// Nội dung `word/document.xml`.
fn document(bytes: &[u8], empty: &str, long: &str) -> Result<String, String> {
    let archive = open(bytes, BROKEN)?;
    let content = archive.read("word/document.xml").ok_or(empty)?.ok_or(BROKEN)?;
    let xml = String::from_utf8_lossy(&content).into_owned();
    if xml.len() > MAX_TEXT {
        return Err(long.into());
    }
    Ok(xml)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Các đoạn `<w:tên ...>...</w:tên>`, đóng ở thẻ đóng đầu tiên.
fn blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let (open, close) = (format!("<w:{tag}"), format!("</w:{tag}>"));
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = xml[from..].find(&open).map(|at| from + at) {
        let after = at + open.len();
        if xml[after..].chars().next().is_some_and(word) {
            from = after;
            continue;
        }
        let Some(end) = xml[after..].find(&close).map(|end| after + end + close.len()) else { break };
        found.push(&xml[at..end]);
        from = end;
    }
    found
}

fn decode(text: &str) -> String {
    text.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'")
}

/// Chữ trong các thẻ `<w:t>` của một ô, gộp khoảng trắng.
fn cell_text(cell: &str) -> String {
    let mut parts = Vec::new();
    let mut from = 0;
    while let Some(at) = cell[from..].find("<w:t").map(|at| from + at) {
        let after = at + 4;
        let start = match cell[after..].chars().next() {
            Some('>') => after + 1,
            Some(c) if space(c) => match cell[after..].find('>') {
                Some(close) => after + close + 1,
                None => break,
            },
            _ => {
                from = after;
                continue;
            }
        };
        let Some(end) = cell[start..].find("</w:t>").map(|end| start + end) else { break };
        parts.push(&cell[start..end]);
        from = end + 6;
    }
    let text = decode(&parts.join(" "));
    text.split(space).filter(|piece| !piece.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Chữ thường không dấu của một ký tự đã ghép sẵn, như khi web tách dấu bằng NFD.
pub(super) fn unaccent(c: char) -> char {
    const MARKED: [(char, &str); 8] = [
        ('a', "àáảãạăằắẳẵặâầấẩẫậäå"),
        ('e', "èéẻẽẹêềếểễệë"),
        ('i', "ìíỉĩịîï"),
        ('o', "òóỏõọôồốổỗộơờớởỡợö"),
        ('u', "ùúủũụưừứửữựûü"),
        ('y', "ỳýỷỹỵÿ"),
        ('c', "ç"),
        ('n', "ñ"),
    ];
    let lower = c.to_lowercase().next().unwrap_or(c);
    match MARKED.iter().find(|(_, marked)| marked.contains(lower)) {
        Some((base, _)) if lower == c => *base,
        Some((base, _)) => base.to_ascii_uppercase(),
        None => c,
    }
}

pub(super) fn combining(c: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&c)
}

/// Chuẩn hóa tiêu đề cột. Web đổi `đ` thành `d` trước khi hạ chữ, nên `Đ` hoa thành khoảng trắng.
fn normalize(value: &str) -> String {
    let stripped: String = value.chars().filter(|c| !combining(*c)).map(unaccent).map(|c| if c == 'đ' { 'd' } else { c }).collect();
    stripped.to_lowercase().split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|piece| !piece.is_empty()).collect::<Vec<_>>().join(" ")
}

const COLUMNS: [(&str, &[&str]); 9] = [
    ("cif", &["cif", "ma kh", "ma khach hang"]),
    ("customerName", &["ten khach hang", "ten kh"]),
    ("branchCode", &["ma chi nhanh", "ma cn"]),
    ("branchName", &["ten chi nhanh", "chi nhanh"]),
    ("department", &["phong pgd", "phong", "pgd"]),
    ("decisionNo", &["so quyet dinh", "quyet dinh", "so qd"]),
    ("errorCode", &["ma sai sot", "ma loi", "ma ss"]),
    ("errorTitle", &["ten sai sot", "noi dung sai sot", "tieu de"]),
    ("description", &["mo ta chi tiet", "chi tiet sai sot", "mo ta"]),
];

/// Các dòng sai sót của bảng đầu tiên đủ cột. Một ô nhiều mã lỗi thành nhiều dòng.
pub(super) fn finding_rows(bytes: &[u8]) -> Result<Vec<Value>, String> {
    if bytes.len() > MAX_UPLOAD {
        return Err(TOO_LARGE.into());
    }
    let xml = document(bytes, "Tệp DOCX không có nội dung để bóc tách.", "Văn bản DOCX vượt quá giới hạn trích xuất.")?;
    for table in blocks(&xml, "tbl") {
        let rows: Vec<Vec<String>> = blocks(table, "tr").into_iter().map(|row| blocks(row, "tc").into_iter().map(cell_text).collect()).collect();
        if rows.len() < 2 {
            continue;
        }
        let headers: Vec<String> = rows[0].iter().map(|header| normalize(header)).collect();
        let columns: Vec<Option<usize>> = COLUMNS.iter().map(|(_, aliases)| headers.iter().position(|header| aliases.iter().any(|alias| header.contains(alias)))).collect();
        let column = |key: &str| COLUMNS.iter().position(|(name, _)| *name == key).and_then(|at| columns[at]);
        if ["cif", "customerName", "branchCode", "errorCode"].iter().any(|key| column(key).is_none()) {
            continue;
        }
        let mut parsed = Vec::new();
        for (index, row) in rows.iter().enumerate().skip(1) {
            let at = |key: &str| column(key).and_then(|at| row.get(at)).map_or("", |text| trim(text));
            let cif: String = at("cif").chars().filter(|c| !space(*c)).collect();
            let customer = at("customerName");
            let mut branch = at("branchCode");
            let mut letters = branch.chars();
            if letters.next().is_some_and(|c| c.is_ascii_alphabetic()) && letters.next().is_some_and(|c| c.is_ascii_digit()) {
                branch = &branch[1..];
            }
            let codes: Vec<String> = at("errorCode").split([',', ';', '\n']).map(|code| trim(code).to_uppercase()).filter(|code| !code.is_empty()).collect();
            if cif.is_empty() || customer.is_empty() || branch.is_empty() {
                continue;
            }
            for code in codes {
                let or = |key: &str, fallback: String| if at(key).is_empty() { fallback } else { at(key).to_string() };
                let title = or("errorTitle", format!("Sai sót {code}"));
                let described = or("description", or("errorTitle", format!("Sai sót {code} được trích xuất từ DOCX.")));
                let mut item = Map::new();
                item.insert("rowNumber".into(), Value::from(index + 1));
                for (name, value) in [("cif", cif.clone()), ("customerName", customer.to_string()), ("branchCode", branch.to_string()), ("branchName", or("branchName", format!("Chi nhánh {branch}")))] {
                    item.insert(name.into(), Value::String(value));
                }
                for name in ["department", "decisionNo"] {
                    if !at(name).is_empty() {
                        item.insert(name.into(), Value::String(at(name).into()));
                    }
                }
                for (name, value) in [("errorCode", code), ("errorTitle", title), ("description", described)] {
                    item.insert(name.into(), Value::String(value));
                }
                parsed.push(Value::Object(item));
            }
        }
        if !parsed.is_empty() {
            return Ok(parsed);
        }
    }
    Err("Không tìm thấy bảng DOCX có đủ cột Tên khách hàng, CIF, Mã chi nhánh và Mã sai sót.".into())
}

pub(super) fn clean(value: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in value.chars().filter(|c| *c != '\r') {
        if matches!(c, ' ' | '\t' | '\u{a0}') {
            gap = true;
            continue;
        }
        if gap {
            out.push(' ');
            gap = false;
        }
        out.push(c);
    }
    trim(&out).to_string()
}

/// Bỏ thẻ của một đoạn văn: tab thành dấu cách, thẻ chữ dán liền, thẻ khác thành dấu cách.
fn plain(paragraph: &str) -> String {
    let mut out = String::new();
    let mut rest = paragraph;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let Some(end) = rest[at..].find('>').map(|end| at + end) else {
            rest = &rest[at..];
            break;
        };
        let inner = &rest[at + 1..end];
        if inner.strip_prefix("w:tab").is_some_and(|tail| tail.trim_start_matches(space) == "/") {
            out.push(' ');
        } else if inner.starts_with("w:t") || inner == "/w:t" {
        } else if inner.is_empty() {
            out.push_str("<>");
        } else {
            out.push(' ');
        }
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Từng đoạn văn có chữ, cho tệp chuyên đề.
pub(super) fn lines(bytes: &[u8]) -> Result<Vec<String>, String> {
    let xml = document(bytes, "Tệp DOCX không có nội dung văn bản để trích xuất.", "Văn bản DOCX vượt quá giới hạn trích xuất.")?;
    Ok(blocks(&xml, "p").into_iter().map(|paragraph| clean(&decode(&plain(paragraph)))).filter(|line| !line.is_empty()).collect())
}
