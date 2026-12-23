//! Bóc thông tin chuyên đề từ DOCX hoặc XLSX, chuyển từ `campaign-document-import.ts`.

use serde_json::{json, Map, Value};

use super::docx::{self, clean, combining, unaccent};
use super::xlsx::{self, Cell};
use super::{open, space, trim, MAX_UPLOAD, TOO_LARGE};

const LABELS: [(&str, [&str; 3]); 6] = [
    ("code", ["mã chuyên đề", "mã kế hoạch", "mã ct"]),
    ("name", ["tên chuyên đề", "chuyên đề kiểm tra", "tên kế hoạch"]),
    ("description", ["mô tả", "nội dung kiểm tra", "phạm vi kiểm tra"]),
    ("decisionNo", ["số quyết định", "quyết định", "số qđ"]),
    ("startDate", ["từ ngày", "ngày bắt đầu", "thời gian bắt đầu"]),
    ("endDate", ["đến ngày", "ngày kết thúc", "thời gian kết thúc"]),
];
const REQUIRED: [(&str, &str); 5] = [("code", "mã chuyên đề"), ("name", "tên chuyên đề"), ("decisionNo", "số quyết định"), ("startDate", "ngày bắt đầu"), ("endDate", "ngày kết thúc")];

fn normalize_label(value: &str) -> String {
    let stripped: String = clean(value).chars().filter(|c| !combining(*c)).map(unaccent).collect();
    stripped.to_lowercase().replace('đ', "d")
}

fn labelled(text: &str, labels: &[&str]) -> bool {
    labels.iter().any(|label| text.contains(&normalize_label(label)))
}

fn is_date(field: &str) -> bool {
    field == "startDate" || field == "endDate"
}

/// `yyyy-mm-dd` hoặc `dd/mm/yyyy`, dấu ngăn là `-`, `/` hay `.`.
fn iso_date(value: &str) -> Option<String> {
    let text = clean(value);
    let parts: Vec<&str> = text.split(['-', '/', '.']).collect();
    let [first, month, last] = parts[..] else { return None };
    if parts.iter().any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit())) || month.len() > 2 {
        return None;
    }
    if first.len() == 4 && last.len() <= 2 {
        return Some(format!("{first}-{month:0>2}-{last:0>2}"));
    }
    (first.len() <= 2 && last.len() == 4).then(|| format!("{last}-{month:0>2}-{first:0>2}"))
}

/// Dòng tiêu đề kiểu "Chuyên đề kiểm tra: ...". Web dùng `\b`, chỉ tính chữ ASCII là chữ.
fn heading(line: &str) -> Option<String> {
    let lower = line.to_lowercase();
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let long = lower.strip_prefix("chuyên đề kiểm tra");
    let matched = long.is_some_and(|rest| !rest.starts_with(word)) || lower.strip_prefix("chuyên đề").is_some_and(|rest| rest.starts_with(word));
    if !matched {
        return None;
    }
    let prefix = if long.is_some() { "chuyên đề kiểm tra" } else { "chuyên đề" }.chars().count();
    let at = line.char_indices().nth(prefix).map_or(line.len(), |(at, _)| at);
    let mut rest = line[at..].trim_start_matches(space);
    rest = rest.strip_prefix([':', '-', '–']).unwrap_or(rest).trim_start_matches(space);
    let name = clean(rest);
    Some(if name.is_empty() { line.to_string() } else { name })
}

fn text_draft(lines: &[String]) -> Map<String, Value> {
    let mut draft = Map::new();
    for (field, labels) in LABELS {
        let found = lines.iter().find(|line| {
            let normalized = normalize_label(line);
            labels.iter().any(|label| normalized.starts_with(&normalize_label(label)))
        });
        let Some(found) = found else { continue };
        let value = clean(found.find([':', '–', '-']).map_or(found.as_str(), |at| &found[at + found[at..].chars().next().map_or(1, char::len_utf8)..]));
        if value.is_empty() || value == clean(found) {
            continue;
        }
        let value = if is_date(field) { iso_date(&value) } else { Some(value) };
        if let Some(value) = value {
            draft.insert(field.into(), Value::String(value));
        }
    }
    if !draft.contains_key("name") {
        if let Some(name) = lines.iter().find_map(|line| heading(line)) {
            draft.insert("name".into(), Value::String(name));
        }
    }
    draft
}

fn excel_draft(bytes: &[u8]) -> Result<Map<String, Value>, String> {
    let rows = xlsx::first_sheet(bytes).ok_or("Tệp Excel không hợp lệ hoặc không thể đọc.")?;
    let shown = |cell: &Option<Cell>| cell.as_ref().map(Cell::text).unwrap_or_default();
    let header = rows.iter().position(|row| row.iter().any(|cell| labelled(&normalize_label(&shown(cell)), &LABELS[1].1)));
    let header = header.ok_or("Không tìm thấy dòng tiêu đề Excel cho chuyên đề.")?;
    let headers: Vec<String> = rows[header].iter().map(|cell| normalize_label(&shown(cell))).collect();
    let values = rows[header + 1..].iter().find(|row| row.iter().any(|cell| !clean(&shown(cell)).is_empty()));
    let values = values.ok_or("Excel chưa có dòng dữ liệu chuyên đề để trích xuất.")?;
    let mut draft = Map::new();
    for (field, labels) in LABELS {
        let Some(column) = headers.iter().position(|header| labelled(header, &labels)) else { continue };
        let Some(Some(cell)) = values.get(column) else { continue };
        if clean(&cell.text()).is_empty() {
            continue;
        }
        let value = match cell {
            _ if !is_date(field) => Some(clean(&cell.text())),
            Cell::Date(_) => cell.day(),
            _ => iso_date(&cell.text()),
        };
        if let Some(value) = value {
            draft.insert(field.into(), Value::String(value));
        }
    }
    Ok(draft)
}

/// `None` khi là PDF: máy không đọc, hỏi web.
pub(super) fn draft(file_name: &str, bytes: &[u8]) -> Option<Result<Value, String>> {
    if bytes.is_empty() {
        return Some(Err("Tệp tải lên đang trống.".into()));
    }
    if bytes.len() > MAX_UPLOAD {
        return Some(Err(TOO_LARGE.into()));
    }
    let lower = trim(file_name).to_lowercase();
    let kind = match lower.rsplit_once('.').map(|(_, extension)| extension) {
        Some("docx") => "DOCX",
        Some("xlsx" | "xls") => "EXCEL",
        Some("pdf") => return None,
        _ => return Some(Err("Chỉ hỗ trợ tệp DOCX, PDF hoặc Excel (.xlsx, .xls).".into())),
    };
    Some(extract(file_name, &lower, kind, bytes))
}

fn extract(file_name: &str, lower: &str, kind: &str, bytes: &[u8]) -> Result<Value, String> {
    let draft = if kind == "EXCEL" {
        if lower.ends_with(".xlsx") {
            open(bytes, "Tệp XLSX không hợp lệ hoặc không thể mở.")?;
        }
        excel_draft(bytes)?
    } else {
        text_draft(&docx::lines(bytes)?)
    };
    let missing: Vec<&str> = REQUIRED.iter().filter(|(key, _)| !draft.contains_key(*key)).map(|(_, label)| *label).collect();
    let mut warnings = Vec::new();
    if !missing.is_empty() {
        warnings.push(format!("Chưa trích xuất được {}; hãy bổ sung trước khi lưu.", missing.join(", ")));
    }
    warnings.push("Trưởng đoàn, thành viên, chi nhánh và loại báo cáo không tự suy diễn từ tệp; quản trị viên phải chọn trước khi lưu.".into());
    Ok(json!({ "source": { "fileName": file_name, "kind": kind }, "draft": draft, "warnings": warnings }))
}
