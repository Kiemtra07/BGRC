//! Kiểm dữ liệu nhập như `shared/contracts/ingestion.ts`, cùng mã lỗi và cùng câu chữ của zod,
//! vì lô nhập tạm hiện nguyên câu đó cho từng dòng.

use serde_json::{Map, Value};

use super::{space, trim};

const SOURCE_TYPES: [&str; 7] = ["XLSX", "ZIP_XLSX", "CLIPBOARD", "DOCX", "PDF", "API_BULK", "WEB_FORM"];
const MAX_ROWS: usize = 5000;

#[derive(Debug, Clone)]
pub(crate) struct Issue {
    pub(crate) path: Vec<String>,
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

enum Kind {
    Text { min: usize, max: usize, trim: bool },
    Date,
    /// `above`: phải lớn hơn hẳn mức, còn không thì từ mức trở lên.
    Number { above: bool, whole: bool },
    Choice(&'static [&'static str]),
    Record,
}

const fn text(min: usize, max: usize) -> Kind {
    Kind::Text { min, max, trim: false }
}

const fn trimmed(max: usize) -> Kind {
    Kind::Text { min: 1, max, trim: true }
}

const ANY: usize = usize::MAX;
const AMOUNT: Kind = Kind::Number { above: false, whole: false };

/// Đúng thứ tự của web, vì thứ tự này cũng là thứ tự các câu lỗi.
const FINDING: [(&str, bool, Kind); 31] = [
    ("campaignId", false, text(1, ANY)),
    ("channelId", true, text(1, ANY)),
    ("cif", true, text(3, 20)),
    ("customerName", true, text(2, 255)),
    ("clusterName", true, text(2, ANY)),
    ("branchCode", true, text(1, ANY)),
    ("branchName", true, text(2, ANY)),
    ("department", false, text(0, ANY)),
    ("decisionNo", false, text(0, ANY)),
    ("auditDate", false, Kind::Date),
    ("deadlineDate", false, Kind::Date),
    ("loanGroup", false, trimmed(ANY)),
    ("collateralValue", false, AMOUNT),
    ("loanPurpose", false, trimmed(2000)),
    ("errorCode", true, text(2, ANY)),
    ("errorGroup", false, text(0, ANY)),
    ("errorTitle", true, text(3, ANY)),
    ("description", true, text(5, ANY)),
    ("quantity", false, Kind::Number { above: true, whole: true }),
    ("exposureAmount", false, AMOUNT),
    ("inspectionTeamCode", false, trimmed(50)),
    ("sourceRecordCode", false, trimmed(60)),
    ("businessLine", false, Kind::Choice(&["TIN_DUNG", "PHI_TIN_DUNG"])),
    ("riskLevel", false, Kind::Choice(&["CAO", "TRUNG_BINH", "THAP"])),
    ("penaltyProposalCode", false, trimmed(30)),
    ("referenceDocument", false, trimmed(500)),
    ("creditBalance", false, AMOUNT),
    ("officerName", false, text(0, ANY)),
    ("deptHeadName", false, text(0, ANY)),
    ("inspectorName", false, text(0, ANY)),
    ("customPayload", false, Kind::Record),
];

fn received(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

struct Issues(Vec<Issue>);

impl Issues {
    fn add(&mut self, path: &[&str], code: &'static str, message: impl Into<String>) {
        self.0.push(Issue { path: path.iter().map(|part| part.to_string()).collect(), code, message: message.into() });
    }

    fn wrong_type(&mut self, path: &[&str], expected: &str, value: Option<&Value>) {
        self.add(path, "invalid_type", format!("Invalid input: expected {expected}, received {}", received(value)));
    }

    fn choice(&mut self, path: &[&str], options: &[&str]) {
        let listed = options.iter().map(|option| format!("\"{option}\"")).collect::<Vec<_>>().join("|");
        self.add(path, "invalid_value", format!("Invalid option: expected one of {listed}"));
    }

    /// Chữ đã đạt kiểu, sau khi cắt khoảng trắng nếu trường đó cắt.
    fn text(&mut self, path: &[&str], value: Option<&Value>, min: usize, max: usize, cut: bool) -> Option<String> {
        let Some(typed) = value.and_then(Value::as_str) else {
            self.wrong_type(path, "string", value);
            return None;
        };
        let typed = if cut { trim(typed) } else { typed };
        let length = typed.encode_utf16().count();
        if length < min {
            self.add(path, "too_small", format!("Too small: expected string to have >={min} characters"));
        }
        if length > max {
            self.add(path, "too_big", format!("Too big: expected string to have <={max} characters"));
        }
        Some(typed.to_string())
    }
}

/// Ngày lịch có thật, viết `YYYY-MM-DD`.
fn calendar(value: &str) -> bool {
    let number = |part: Option<&str>| part.and_then(|part| if trim(part).is_empty() { Some(0) } else { trim(part).parse::<u32>().ok() });
    let mut parts = value.split('-');
    let (Some(year), Some(month), Some(day)) = (number(parts.next()), number(parts.next()), number(parts.next())) else { return false };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (100..=9999).contains(&year) && (1..=days).contains(&day)
}

fn shaped_like_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10 && bytes.iter().enumerate().all(|(at, byte)| if at == 4 || at == 7 { *byte == b'-' } else { byte.is_ascii_digit() })
}

fn finding_into(issues: &mut Issues, at: &[&str], input: &Value) -> Value {
    let mut out = Map::new();
    for (name, required, kind) in FINDING.iter() {
        let path: Vec<&str> = at.iter().copied().chain([*name]).collect();
        let value = input.get(*name);
        if value.is_none() {
            if *required {
                issues.wrong_type(&path, "string", None);
            } else if *name == "exposureAmount" {
                out.insert((*name).into(), Value::from(0));
            }
            continue;
        }
        let kept = match kind {
            Kind::Text { min, max, trim } => issues.text(&path, value, *min, *max, *trim).map(Value::String),
            Kind::Date => match value.and_then(Value::as_str) {
                Some(typed) => {
                    if !shaped_like_date(typed) {
                        issues.add(&path, "invalid_format", "Ngày phải nhập theo dạng DD/MM/YYYY");
                    }
                    if !calendar(typed) {
                        issues.add(&path, "custom", "Ngày lịch không hợp lệ");
                    }
                    value.cloned()
                }
                None => {
                    issues.wrong_type(&path, "string", value);
                    None
                }
            },
            Kind::Number { above, whole } => match value.and_then(Value::as_f64) {
                Some(number) if *whole && number.fract() != 0.0 => {
                    issues.add(&path, "invalid_type", "Invalid input: expected int, received number");
                    None
                }
                Some(number) => {
                    if *above && number <= 0.0 {
                        issues.add(&path, "too_small", "Too small: expected number to be >0");
                    } else if !*above && number < 0.0 {
                        issues.add(&path, "too_small", "Too small: expected number to be >=0");
                    }
                    value.cloned()
                }
                None => {
                    issues.wrong_type(&path, "number", value);
                    None
                }
            },
            Kind::Choice(options) => {
                if !value.and_then(Value::as_str).is_some_and(|typed| options.contains(&typed)) {
                    issues.choice(&path, options);
                }
                value.cloned()
            }
            Kind::Record => {
                if !value.is_some_and(Value::is_object) {
                    issues.wrong_type(&path, "record", value);
                }
                value.cloned()
            }
        };
        if let Some(kept) = kept {
            out.insert((*name).into(), kept);
        }
    }
    Value::Object(out)
}

/// Một dòng hồ sơ: dữ liệu đã chuẩn hóa, hoặc mọi chỗ sai của nó.
pub(crate) fn finding_row(input: &Value) -> Result<Value, Vec<Issue>> {
    let mut issues = Issues(Vec::new());
    let row = finding_into(&mut issues, &[], input);
    if issues.0.is_empty() {
        Ok(row)
    } else {
        Err(issues.0)
    }
}

pub(crate) struct Batch {
    pub(crate) file_name: String,
    pub(crate) source_type: String,
    pub(crate) atomic: bool,
    pub(crate) rows: Vec<Value>,
}

/// Tên tệp, nguồn và danh sách dòng, phần chung của lô nhập thẳng và lô tạm.
fn head(issues: &mut Issues, input: &Value) -> (String, String) {
    let file_name = issues.text(&["sourceFileName"], input.get("sourceFileName"), 1, 255, true).unwrap_or_default();
    let source_type = match input.get("sourceType") {
        None => "API_BULK".to_string(),
        Some(value) => {
            let typed = value.as_str().unwrap_or_default();
            if !SOURCE_TYPES.contains(&typed) {
                issues.choice(&["sourceType"], &SOURCE_TYPES);
            }
            typed.to_string()
        }
    };
    (file_name, source_type)
}

fn rows<'a>(issues: &mut Issues, input: &'a Value) -> &'a [Value] {
    let Some(rows) = input.get("rows").and_then(Value::as_array) else {
        issues.wrong_type(&["rows"], "array", input.get("rows"));
        return &[];
    };
    if rows.is_empty() {
        issues.add(&["rows"], "too_small", "Too small: expected array to have >=1 items");
    }
    if rows.len() > MAX_ROWS {
        issues.add(&["rows"], "too_big", format!("Too big: expected array to have <={MAX_ROWS} items"));
    }
    rows
}

/// Lô nhập thẳng: mọi dòng phải đạt.
pub(crate) fn bulk(input: &Value) -> Result<Batch, Vec<Issue>> {
    let mut issues = Issues(Vec::new());
    let (file_name, source_type) = head(&mut issues, input);
    let atomic = match input.get("atomic") {
        None => false,
        Some(value) => value.as_bool().unwrap_or_else(|| {
            issues.wrong_type(&["atomic"], "boolean", Some(value));
            false
        }),
    };
    let mut parsed = Vec::new();
    for (index, row) in rows(&mut issues, input).iter().enumerate() {
        let index = index.to_string();
        if row.is_object() {
            parsed.push(finding_into(&mut issues, &["rows", &index], row));
        } else {
            issues.wrong_type(&["rows", &index], "object", Some(row));
        }
    }
    if issues.0.is_empty() && source_type != "API_BULK" {
        let campaign = |row: &Value| row["campaignId"].as_str().map(str::to_string);
        if parsed.iter().any(|row| campaign(row).is_none_or(|id| id.trim_matches(space).is_empty())) {
            issues.add(&["rows"], "custom", "Chuyên đề là bắt buộc đối với dữ liệu nhập từ giao diện.");
        }
        if parsed.iter().any(|row| row["channelId"] != parsed[0]["channelId"] || campaign(row) != campaign(&parsed[0])) {
            issues.add(&["rows"], "custom", "Một lần nhập chỉ được dùng một loại báo cáo và một chuyên đề.");
        }
    }
    if issues.0.is_empty() {
        Ok(Batch { file_name, source_type, atomic, rows: parsed })
    } else {
        Err(issues.0)
    }
}

/// Lô tạm: chỉ cần mỗi dòng là một đối tượng, lỗi từng dòng kiểm sau.
pub(crate) fn staged(input: &Value) -> Result<Batch, Vec<Issue>> {
    let mut issues = Issues(Vec::new());
    let (file_name, source_type) = head(&mut issues, input);
    let listed = rows(&mut issues, input);
    for (index, row) in listed.iter().enumerate() {
        if !row.is_object() {
            issues.wrong_type(&["rows", &index.to_string()], "record", Some(row));
        }
    }
    if issues.0.is_empty() {
        Ok(Batch { file_name, source_type, atomic: false, rows: listed.to_vec() })
    } else {
        Err(issues.0)
    }
}

/// Số dòng mỗi đợt và có cho bỏ dòng lỗi không.
pub(crate) fn commit(input: &Value) -> Result<(usize, bool), Vec<Issue>> {
    let mut issues = Issues(Vec::new());
    let max = match input.get("maxRows") {
        None => 250.0,
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(typed)) if trim(typed).is_empty() => 0.0,
        Some(Value::String(typed)) => trim(typed).parse().unwrap_or(f64::NAN),
        Some(Value::Null) => 0.0,
        Some(_) => f64::NAN,
    };
    if max.is_nan() {
        issues.add(&["maxRows"], "invalid_type", "Invalid input: expected number, received NaN");
    } else if max.fract() != 0.0 {
        issues.add(&["maxRows"], "invalid_type", "Invalid input: expected int, received number");
    } else if max < 1.0 {
        issues.add(&["maxRows"], "too_small", "Too small: expected number to be >=1");
    } else if max > 1000.0 {
        issues.add(&["maxRows"], "too_big", "Too big: expected number to be <=1000");
    }
    let partial = match input.get("allowPartial") {
        None => false,
        Some(value) => value.as_bool().unwrap_or_else(|| {
            issues.wrong_type(&["allowPartial"], "boolean", Some(value));
            false
        }),
    };
    if issues.0.is_empty() {
        Ok((max as usize, partial))
    } else {
        Err(issues.0)
    }
}
