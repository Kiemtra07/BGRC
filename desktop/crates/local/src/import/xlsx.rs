//! Trang tính đầu tiên của một tệp XLSX, đọc ra cùng giá trị ô như thư viện `read-excel-file` web dùng.

use std::collections::HashMap;

use super::{open, trim};
use crate::time;

#[derive(Debug, Clone)]
pub(super) enum Cell {
    Text(String),
    Number(f64),
    Flag(bool),
    /// Mili giây từ 1970, giờ UTC như máy chủ web.
    Date(i64),
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS: i64 = 86_400_000;

impl Cell {
    /// Chữ như `String(value)` của JavaScript.
    pub(super) fn text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Number(number) => format!("{number}"),
            Self::Flag(flag) => flag.to_string(),
            Self::Date(at) => {
                let days = at.div_euclid(DAY_MS);
                let seconds = at.rem_euclid(DAY_MS) / 1000;
                let (year, month, day) = time::civil_signed(days);
                format!(
                    "{} {} {day:02} {year:04} {:02}:{:02}:{:02} GMT+0000 (Coordinated Universal Time)",
                    WEEKDAYS[(days + 4).rem_euclid(7) as usize], MONTHS[month as usize - 1], seconds / 3600, seconds / 60 % 60, seconds % 60,
                )
            }
        }
    }

    pub(super) fn day(&self) -> Option<String> {
        let Self::Date(at) = self else { return None };
        let (year, month, day) = time::civil_signed(at.div_euclid(DAY_MS));
        Some(format!("{year}-{month:02}-{day:02}"))
    }
}

pub(super) type Rows = Vec<Vec<Option<Cell>>>;

enum Part<'a> {
    /// Tên thẻ và thuộc tính, đã bỏ tiền tố không gian tên.
    Open(&'a str, HashMap<&'a str, String>),
    Close(&'a str),
    Text(String),
}

fn local(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

fn entities(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => name.strip_prefix('#').and_then(|number| match number.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse().ok(),
                }).and_then(char::from_u32),
            };
            c.map(|c| (c, end + 1))
        });
        match decoded {
            Some((c, length)) => {
                out.push(c);
                rest = &rest[length..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn attributes(mut text: &str) -> HashMap<&str, String> {
    let mut found = HashMap::new();
    while let Some(equals) = text.find('=') {
        let name = trim(&text[..equals]);
        let value = text[equals + 1..].trim_start();
        let Some(quote) = value.chars().next().filter(|c| *c == '"' || *c == '\'') else { break };
        let Some(end) = value[1..].find(quote) else { break };
        if !name.starts_with("xmlns:") {
            found.insert(local(name), entities(&value[1..1 + end]));
        }
        text = &value[end + 2..];
    }
    found
}

fn walk(xml: &str, mut visit: impl FnMut(Part) -> Option<()>) -> Option<()> {
    let mut rest = xml;
    while let Some(at) = rest.find('<') {
        if at > 0 {
            visit(Part::Text(entities(&rest[..at])))?;
        }
        rest = &rest[at..];
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = &comment[comment.find("-->")? + 3..];
            continue;
        }
        if let Some(data) = rest.strip_prefix("<![CDATA[") {
            let end = data.find("]]>")?;
            visit(Part::Text(data[..end].to_string()))?;
            rest = &data[end + 3..];
            continue;
        }
        let end = rest.find('>')?;
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        if tag.starts_with(['?', '!']) {
            continue;
        }
        if let Some(name) = tag.strip_prefix('/') {
            visit(Part::Close(local(trim(name))))?;
            continue;
        }
        let (tag, closed) = match tag.strip_suffix('/') {
            Some(tag) => (tag, true),
            None => (tag, false),
        };
        let split = tag.find(char::is_whitespace).unwrap_or(tag.len());
        let name = local(&tag[..split]);
        visit(Part::Open(name, attributes(&tag[split..])))?;
        if closed {
            visit(Part::Close(name))?;
        }
    }
    Some(())
}

fn shared_strings(xml: &str) -> Option<Vec<String>> {
    let mut strings = Vec::new();
    let (mut item, mut text, mut run, mut phonetic) = (None::<String>, false, false, false);
    walk(xml, |part| {
        match part {
            Part::Open("si", _) => item = Some(String::new()),
            Part::Close("si") => strings.push(item.take()?),
            Part::Open(name, _) | Part::Close(name) if item.is_none() && name.is_empty() => {}
            Part::Open("t", _) => text = true,
            Part::Open("r", _) => run = true,
            Part::Open("rPh", _) => phonetic = true,
            Part::Close("t") => text = false,
            Part::Close("r") => run = false,
            Part::Close("rPh") => phonetic = false,
            Part::Text(value) if text && !phonetic => {
                if let Some(item) = item.as_mut() {
                    if !run {
                        item.clear();
                    }
                    item.push_str(&value);
                }
            }
            _ => {}
        }
        Some(())
    })?;
    Some(strings)
}

/// Mẫu định dạng số có phải là ngày giờ không.
fn date_template(template: &str) -> bool {
    let lower = template.to_lowercase();
    let lower = lower.strip_suffix(";@").unwrap_or(&lower);
    let mut plain = String::new();
    let mut letters = lower.chars();
    while let Some(c) = letters.next() {
        if c == '\\' {
            letters.next();
            plain.push(' ');
        } else {
            plain.push(c);
        }
    }
    plain.split(';').any(date_section)
}

fn date_section(section: &str) -> bool {
    const TOKENS: [&str; 24] = [
        "s", "ss", "m", "mm", "h", "hh", "am", "pm", "a", "p", "d", "dd", "ddd", "dddd", "aaa", "aaaa", "aaaaa", "mmm", "mmmm", "mmmmm", "y", "yy", "yyyy", "e",
    ];
    // Bỏ chữ trong ngoặc kép.
    let pieces: Vec<&str> = section.split('"').collect();
    let unquoted: String = pieces.iter().enumerate().map(|(at, piece)| if at % 2 == 1 && at + 1 < pieces.len() { " " } else { piece }).collect();
    // Bỏ phần lẻ của giây, rồi mở ngoặc vuông quanh đơn vị thời gian và bỏ các ngoặc vuông khác.
    let mut out = String::new();
    let mut letters = unquoted.chars().peekable();
    while let Some(c) = letters.next() {
        let after_time = out.trim_end_matches(']').ends_with(['s', 'm', 'h', 'd']);
        if (c == '.' || c == ',') && after_time && letters.peek() == Some(&'0') {
            for _ in 0..3 {
                if letters.peek() == Some(&'0') {
                    letters.next();
                }
            }
            continue;
        }
        out.push(c);
    }
    let mut cleaned = String::new();
    let mut rest = out.as_str();
    while let Some(at) = rest.find('[') {
        let Some(end) = rest[at..].find(']').map(|end| at + end) else { break };
        cleaned.push_str(&rest[..at]);
        let inner = &rest[at + 1..end];
        if (1..=2).contains(&inner.len()) && inner.chars().all(|c| "smhd".contains(c)) {
            cleaned.push_str(inner);
        }
        rest = &rest[end + 1..];
    }
    cleaned.push_str(rest);
    let mut tokens = cleaned.split(|c: char| !(c.is_ascii_lowercase() || "0#?%".contains(c))).filter(|token| !token.is_empty()).peekable();
    tokens.peek().is_some() && tokens.all(|token| TOKENS.contains(&token) || token == "ee" || token == "eeee")
}

#[derive(Clone, Default)]
struct Style {
    format: Option<(u32, Option<String>)>,
    base: usize,
}

impl Style {
    fn is_date(&self) -> bool {
        let Some((id, template)) = &self.format else { return false };
        matches!(id, 14..=22 | 27..=36 | 45..=47 | 50..=58 | 71..=81) || template.as_deref().is_some_and(date_template)
    }
}

fn styles(xml: &str) -> Option<Vec<Style>> {
    let mut formats: HashMap<u32, Option<String>> = HashMap::new();
    let (mut bases, mut styles) = (Vec::new(), Vec::new());
    let (mut in_bases, mut in_cells) = (false, false);
    walk(xml, |part| {
        match part {
            Part::Open("numFmt", attributes) => {
                if let Some(id) = attributes.get("numFmtId").and_then(|id| id.parse::<u32>().ok()) {
                    formats.insert(id, attributes.get("formatCode").filter(|_| id >= 100).cloned());
                }
            }
            Part::Open("cellStyleXfs", _) => in_bases = true,
            Part::Open("cellXfs", _) => in_cells = true,
            Part::Close("cellStyleXfs") => in_bases = false,
            Part::Close("cellXfs") => in_cells = false,
            Part::Open("xf", attributes) => {
                let id = attributes.get("numFmtId").and_then(|id| id.parse::<u32>().ok());
                if in_bases {
                    bases.push(Style { format: id.map(|id| (id, None)), base: 0 });
                } else if in_cells {
                    let base = attributes.get("xfId").and_then(|base| base.parse().ok()).unwrap_or(0);
                    styles.push(Style { format: id.map(|id| (id, formats.get(&id).cloned().flatten())), base });
                }
            }
            _ => {}
        }
        Some(())
    })?;
    for style in &mut styles {
        if style.base != 0 && style.format.is_none() {
            style.format = bases.get(style.base).and_then(|base| base.format.clone());
        }
    }
    Some(styles)
}

#[derive(Default)]
struct RawCell {
    place: String,
    kind: Option<String>,
    style: Option<String>,
    value: Option<String>,
    inline: Option<String>,
}

fn place(text: &str) -> Option<(usize, usize)> {
    let digits = text.find(|c: char| c.is_ascii_digit())?;
    let column = text[..digits].bytes().try_fold(0usize, |total, letter| total.checked_mul(26)?.checked_add(usize::from(letter.checked_sub(64)?)))?;
    let row = text[digits..].parse().ok()?;
    // Giới hạn của Excel, để một địa chỉ bịa không làm máy cấp phát quá lớn.
    ((1..=1_048_576).contains(&row) && (1..=16_384).contains(&column)).then_some((row, column))
}

fn filled(text: &str) -> Option<Cell> {
    let text = trim(text);
    (!text.is_empty()).then(|| Cell::Text(text.to_string()))
}

/// `None` là ô hỏng, `Some(None)` là ô trống.
fn value(cell: &RawCell, shared: &[String], styles: &[Style], from_1904: bool) -> Option<Option<Cell>> {
    let kind = cell.kind.as_deref().filter(|kind| !kind.is_empty()).unwrap_or("n");
    let raw = cell.value.as_deref().filter(|value| !value.is_empty());
    if kind == "inlineStr" {
        return Some(cell.inline.as_deref().and_then(filled));
    }
    if !["n", "s", "str", "b", "e", "d"].contains(&kind) {
        return None;
    }
    let Some(raw) = raw else { return Some(None) };
    let number = |text: &str| text.trim().parse::<f64>().ok().filter(|number| number.is_finite());
    Some(match kind {
        "str" => filled(raw),
        "s" => filled(shared.get(number(raw)? as usize)?),
        "b" => Some(Cell::Flag(match raw {
            "1" => true,
            "0" => false,
            _ => return None,
        })),
        "e" => None,
        "d" => {
            let day = raw.get(..10)?;
            let mut parts = day.split('-').map(|part| part.parse::<u64>().ok());
            let (year, month, date) = (parts.next()??, parts.next()??, parts.next()??);
            Some(Cell::Date(time::days(year, month, date) * DAY_MS))
        }
        _ => {
            if let Some(style) = cell.style.as_deref().filter(|style| !style.is_empty()) {
                if styles.get(number(style)? as usize)?.is_date() {
                    let serial = number(raw)? + if from_1904 { 1462.0 } else { 0.0 };
                    return Some(Some(Cell::Date(((serial - 25_569.0) * DAY_MS as f64).floor() as i64)));
                }
            }
            Some(Cell::Number(number(raw)?))
        }
    })
}

fn sheet_rows(xml: &str, shared: &[String], styles: &[Style], from_1904: bool) -> Option<Rows> {
    let mut rows: Rows = Vec::new();
    let mut inside = false;
    let (mut row, mut number) = (Vec::new(), None::<usize>);
    let (mut cell, mut cursor) = (None::<RawCell>, (0, 0));
    let (mut in_value, mut in_text, mut in_run, mut in_phonetic, mut in_inline) = (false, false, false, false, false);
    let (mut height, mut width) = (0, 0);
    walk(xml, |part| {
        match part {
            Part::Open("sheetData", _) => inside = true,
            _ if !inside => {}
            Part::Open("row", attributes) => {
                if let Some(given) = attributes.get("r").filter(|given| !given.is_empty()) {
                    number = Some(given.parse().ok().filter(|given| *given <= 1_048_576)?);
                }
                row = Vec::new();
            }
            Part::Close("row") => {
                if let Some(number) = number {
                    if number <= rows.len() {
                        return None;
                    }
                    rows.resize(number - 1, Vec::new());
                }
                if !row.is_empty() {
                    height = number.unwrap_or(height);
                }
                rows.push(std::mem::take(&mut row));
                number = None;
            }
            Part::Open("c", attributes) => {
                let mut taken = attributes;
                cell = Some(RawCell { place: taken.remove("r").unwrap_or_default(), kind: taken.remove("t"), style: taken.remove("s"), value: None, inline: None });
            }
            Part::Close("c") => {
                let done = cell.take()?;
                let (at_row, at_column) = place(&done.place)?;
                if at_row < cursor.0 || (at_row == cursor.0 && at_column <= cursor.1) {
                    return None;
                }
                cursor = (at_row, at_column);
                number.get_or_insert(at_row);
                if let Some(value) = value(&done, shared, styles, from_1904)? {
                    row.resize(at_column - 1, None);
                    row.push(Some(value));
                    width = width.max(at_column);
                }
            }
            _ if cell.is_none() => {}
            Part::Open("v", _) => in_value = true,
            Part::Open("is", _) => {
                in_inline = true;
                cell.as_mut()?.inline = Some(String::new());
            }
            Part::Open("t", _) => in_text = true,
            Part::Open("r", _) => in_run = true,
            Part::Open("rPh", _) => in_phonetic = true,
            Part::Close("v") => in_value = false,
            Part::Close("is") => in_inline = false,
            Part::Close("t") => in_text = false,
            Part::Close("r") => in_run = false,
            Part::Close("rPh") => in_phonetic = false,
            Part::Text(text) => {
                let cell = cell.as_mut()?;
                if in_value {
                    cell.value = Some(text);
                } else if in_inline && in_text && !in_phonetic {
                    let inline = cell.inline.get_or_insert_with(String::new);
                    if !in_run {
                        inline.clear();
                    }
                    inline.push_str(&text);
                }
            }
            _ => {}
        }
        Some(())
    })?;
    // Bỏ hàng trống ở cuối, rồi cho mọi hàng cùng độ rộng.
    rows.truncate(height);
    for row in &mut rows {
        row.resize(width, None);
    }
    Some(rows)
}

/// `None` khi web cũng không đọc được tệp.
pub(super) fn first_sheet(bytes: &[u8]) -> Option<Rows> {
    let archive = open(bytes, "").ok()?;
    let text = |name: &str| -> Option<Option<String>> {
        match archive.read(name) {
            Some(content) => Some(Some(String::from_utf8_lossy(&content?).into_owned())),
            None => Some(None),
        }
    };
    let path = |target: &str| target.strip_prefix('/').map_or_else(|| format!("xl/{target}"), str::to_string);

    let (mut sheets, mut shared_at, mut styles_at) = (HashMap::new(), "xl/sharedStrings.xml".to_string(), "xl/styles.xml".to_string());
    walk(&text("xl/_rels/workbook.xml.rels")??, |part| {
        if let Part::Open("Relationship", attributes) = part {
            let (kind, target) = (attributes.get("Type")?.rsplit('/').next()?.to_string(), attributes.get("Target")?.clone());
            match kind.as_str() {
                "worksheet" => {
                    sheets.insert(attributes.get("Id")?.clone(), path(&target));
                }
                "sharedStrings" => shared_at = path(&target),
                "styles" => styles_at = path(&target),
                _ => {}
            }
        }
        Some(())
    })?;
    let (mut first, mut from_1904) = (None, None);
    walk(&text("xl/workbook.xml")??, |part| {
        match part {
            Part::Open("workbookPr", attributes) => {
                from_1904.get_or_insert(attributes.get("date1904").is_some_and(|value| value == "1"));
            }
            Part::Open("sheet", attributes) if attributes.get("name").is_some_and(|name| !name.is_empty()) => {
                first.get_or_insert(attributes.get("id").cloned().unwrap_or_default());
            }
            _ => {}
        }
        Some(())
    })?;
    let shared = match text(&shared_at)? {
        Some(xml) => shared_strings(&xml)?,
        None => Vec::new(),
    };
    let styles = match text(&styles_at)? {
        Some(xml) => styles(&xml)?,
        None => Vec::new(),
    };
    let sheet = text(sheets.get(&first?)?)??;
    sheet_rows(&sheet, &shared, &styles, from_1904.unwrap_or(false))
}
