//! Tệp Excel của báo cáo, chuyển từ `report-xlsx.ts` của web: một trang dữ liệu, một trang thông
//! tin, dựng thẳng từ OOXML. Thứ tự đăng ký kiểu ô giữ như web để `styles.xml` ra giống hệt.

use std::collections::HashSet;
use std::io;

use super::engine::Datum;
use super::export::{length, Column, Kind, Report, Tone};
use super::format::{days_from_civil, date_parts, js_number, js_trim, utf16_len};
use super::zip;
use crate::time::iso;

const BRAND: &str = "FF006B68";
const BRAND_SOFT: &str = "FFE8F4F3";
const ZEBRA: &str = "FFF7FAFA";
const GRID: &str = "FFD9E2E8";
const MUTED: &str = "FF5B6B7A";
const INK: &str = "FF1E293B";
const WHITE: &str = "FFFFFFFF";
const HEADER_ROW: usize = 5;
const FIRST_DATA_ROW: usize = 6;

const DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

fn colors(tone: Tone) -> (&'static str, &'static str) {
    match tone {
        Tone::Risk => ("FFFEE4E2", "FFB42318"),
        Tone::Warn => ("FFFEF0C7", "FFB54708"),
        Tone::Ok => ("FFD1FADF", "FF067647"),
    }
}

/// Ký tự điều khiển làm Excel báo tệp hỏng nên bị bỏ.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' => {}
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn column_name(index: usize) -> String {
    let mut value = index + 1;
    let mut name = Vec::new();
    while value > 0 {
        name.push(b'A' + ((value - 1) % 26) as u8);
        value = (value - 1) / 26;
    }
    name.iter().rev().map(|byte| *byte as char).collect()
}

fn reference(row: usize, column: usize) -> String {
    format!("{}{row}", column_name(column))
}

#[derive(Clone, Copy, PartialEq, Default)]
enum Border {
    #[default]
    None,
    Thin,
    Total,
}

#[derive(Clone, PartialEq, Default)]
struct Style {
    size: Option<u8>,
    bold: bool,
    italic: bool,
    color: Option<&'static str>,
    fill: Option<&'static str>,
    border: Border,
    num_fmt: Option<String>,
    horizontal: Option<&'static str>,
    vertical: Option<&'static str>,
    wrap: bool,
}

/// Kiểu ô đăng ký theo yêu cầu: chỉ phông, nền, viền và định dạng số thật sự dùng mới vào tệp.
struct Styles {
    fonts: Vec<String>,
    fills: Vec<String>,
    borders: Vec<String>,
    formats: Vec<String>,
    cells: Vec<String>,
    known: Vec<(Style, usize)>,
}

fn position(list: &mut Vec<String>, item: String) -> usize {
    list.iter().position(|known| *known == item).unwrap_or_else(|| {
        list.push(item);
        list.len() - 1
    })
}

impl Styles {
    fn new() -> Self {
        Self {
            fonts: vec![format!("<font><sz val=\"11\"/><color rgb=\"{INK}\"/><name val=\"Calibri\"/><family val=\"2\"/></font>")],
            fills: vec!["<fill><patternFill patternType=\"none\"/></fill>".to_string(), "<fill><patternFill patternType=\"gray125\"/></fill>".to_string()],
            borders: vec!["<border><left/><right/><top/><bottom/><diagonal/></border>".to_string()],
            formats: Vec::new(),
            cells: vec!["<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>".to_string()],
            known: Vec::new(),
        }
    }

    fn register(&mut self, style: Style) -> usize {
        if let Some((_, at)) = self.known.iter().find(|(known, _)| *known == style) {
            return *at;
        }
        let font = position(
            &mut self.fonts,
            format!(
                "<font>{}{}<sz val=\"{}\"/><color rgb=\"{}\"/><name val=\"Calibri\"/><family val=\"2\"/></font>",
                if style.bold { "<b/>" } else { "" },
                if style.italic { "<i/>" } else { "" },
                style.size.unwrap_or(11),
                style.color.unwrap_or(INK)
            ),
        );
        let fill = style.fill.map_or(0, |fill| {
            position(&mut self.fills, format!("<fill><patternFill patternType=\"solid\"><fgColor rgb=\"{fill}\"/><bgColor indexed=\"64\"/></patternFill></fill>"))
        });
        let side = |tag: &str| format!("<{tag} style=\"thin\"><color rgb=\"{GRID}\"/></{tag}>");
        let border = match style.border {
            Border::None => 0,
            Border::Thin => {
                let xml = format!("<border>{}{}{}{}<diagonal/></border>", side("left"), side("right"), side("top"), side("bottom"));
                position(&mut self.borders, xml)
            }
            Border::Total => {
                let xml = format!(
                    "<border>{}{}<top style=\"medium\"><color rgb=\"{BRAND}\"/></top><bottom style=\"medium\"><color rgb=\"{BRAND}\"/></bottom><diagonal/></border>",
                    side("left"),
                    side("right")
                );
                position(&mut self.borders, xml)
            }
        };
        let format = style.num_fmt.clone().map_or(0, |code| 164 + position(&mut self.formats, code));
        let aligned = style.horizontal.is_some() || style.vertical.is_some() || style.wrap;
        let alignment = if aligned {
            format!(
                "<alignment{} vertical=\"{}\"{}/>",
                style.horizontal.map(|side| format!(" horizontal=\"{side}\"")).unwrap_or_default(),
                style.vertical.unwrap_or("center"),
                if style.wrap { " wrapText=\"1\"" } else { "" }
            )
        } else {
            String::new()
        };
        let flag = |used: bool| u8::from(used);
        self.cells.push(format!(
            "<xf numFmtId=\"{format}\" fontId=\"{font}\" fillId=\"{fill}\" borderId=\"{border}\" xfId=\"0\" applyNumberFormat=\"{}\" applyFont=\"1\" applyFill=\"{}\" applyBorder=\"{}\" applyAlignment=\"{}\">{alignment}</xf>",
            flag(format > 0),
            flag(fill > 0),
            flag(border > 0),
            flag(aligned)
        ));
        let at = self.cells.len() - 1;
        self.known.push((style, at));
        at
    }

    fn xml(&self) -> String {
        let formats: String = self
            .formats
            .iter()
            .enumerate()
            .map(|(at, code)| format!("<numFmt numFmtId=\"{}\" formatCode=\"{}\"/>", 164 + at, escape(code)))
            .collect();
        let formats = if formats.is_empty() { formats } else { format!("<numFmts count=\"{}\">{formats}</numFmts>", self.formats.len()) };
        format!(
            "{DECLARATION}<styleSheet xmlns=\"{MAIN}\">{formats}<fonts count=\"{}\">{}</fonts><fills count=\"{}\">{}</fills><borders count=\"{}\">{}</borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"{}\">{}</cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles><dxfs count=\"0\"/><tableStyles count=\"0\" defaultTableStyle=\"TableStyleMedium2\" defaultPivotStyle=\"PivotStyleLight16\"/></styleSheet>",
            self.fonts.len(),
            self.fonts.concat(),
            self.fills.len(),
            self.fills.concat(),
            self.borders.len(),
            self.borders.concat(),
            self.cells.len(),
            self.cells.concat()
        )
    }
}

fn text(value: impl Into<String>) -> Datum {
    Datum::Text(value.into())
}

fn cell(at: &str, value: &Datum, style: usize) -> String {
    let words = match value {
        Datum::Number(number) if number.is_finite() => return format!("<c r=\"{at}\" s=\"{style}\" t=\"n\"><v>{}</v></c>", js_number(*number)),
        Datum::Text(words) if words.is_empty() => return format!("<c r=\"{at}\" s=\"{style}\"/>"),
        Datum::Flag(flag) => if *flag { "Có" } else { "Không" }.to_string(),
        other => other.text(),
    };
    format!("<c r=\"{at}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", escape(&words))
}

fn blank(row: usize, column: usize, style: usize) -> String {
    format!("<c r=\"{}\" s=\"{style}\"/>", reference(row, column))
}

/// Ngày dạng YYYY-MM-DD thành số ngày của Excel.
fn serial(value: &Datum) -> Option<f64> {
    let Datum::Text(words) = value else { return None };
    let (year, month, day) = date_parts(words.get(..10)?)?;
    Some((days_from_civil(year, month, day) + 25_569) as f64)
}

struct Table<'a> {
    sheet: &'static str,
    name: &'static str,
    columns: Vec<Column>,
    rows: Vec<Vec<Datum>>,
    tones: Option<&'a [Vec<Option<Tone>>]>,
    totals: Option<Vec<Datum>>,
}

struct Sheet {
    name: &'static str,
    xml: String,
    /// Tên bảng, vùng và tên cột của bảng trong trang.
    table: Option<Part>,
}

/// Tên cột duy nhất và không rỗng, nếu không Excel coi là tệp hỏng.
fn unique_names(columns: &[Column]) -> Vec<String> {
    let mut used = HashSet::new();
    columns
        .iter()
        .enumerate()
        .map(|(at, column)| {
            let trimmed = js_trim(&column.label);
            let base = if trimmed.is_empty() { format!("Cột {}", at + 1) } else { trimmed.to_string() };
            let mut name = base.clone();
            let mut suffix = 2;
            while used.contains(&name.to_lowercase()) {
                name = format!("{base} ({suffix})");
                suffix += 1;
            }
            used.insert(name.to_lowercase());
            name
        })
        .collect()
}

fn widths(columns: &[Column], rows: &[Vec<Datum>]) -> Vec<usize> {
    columns
        .iter()
        .enumerate()
        .map(|(at, column)| {
            let widest = rows
                .iter()
                .take(300)
                .map(|row| row.get(at).map_or(0, length) as f64)
                .fold(utf16_len(&column.label) as f64 * 0.95, f64::max);
            ((widest * 1.1).ceil() as usize + 3).max(if at == 0 { 20 } else { 11 }).min(46)
        })
        .collect()
}

fn footer() -> &'static str {
    "<headerFooter><oddFooter>&amp;L&amp;9Audit BGS&amp;C&amp;9Trang &amp;P / &amp;N&amp;R&amp;9&amp;D</oddFooter></headerFooter>"
}

fn report_sheet(report: &Report, table: Table, styles: &mut Styles) -> Sheet {
    let columns = &table.columns;
    let last = columns.len().saturating_sub(1);
    let has_data = !table.rows.is_empty();
    let rows = if has_data {
        table.rows.clone()
    } else {
        let mut row = vec![text("Không có dữ liệu phù hợp")];
        row.extend(columns.iter().skip(1).map(|_| text("")));
        vec![row]
    };
    let widths = widths(columns, &rows);
    let total_width: usize = widths.iter().sum();

    let title = styles.register(Style { size: Some(18), bold: true, color: Some(WHITE), fill: Some(BRAND), vertical: Some("center"), horizontal: Some("left"), ..Style::default() });
    let subtitle = styles.register(Style { size: Some(10), italic: true, color: Some(MUTED), vertical: Some("center"), ..Style::default() });
    let filter = styles.register(Style { size: Some(10), color: Some("FF334155"), vertical: Some("top"), wrap: true, ..Style::default() });
    let header = styles.register(Style {
        bold: true, color: Some(WHITE), fill: Some(BRAND), border: Border::Thin,
        horizontal: Some("center"), vertical: Some("center"), wrap: true, ..Style::default()
    });
    let empty = styles.register(Style { italic: true, color: Some(MUTED), border: Border::Thin, vertical: Some("center"), ..Style::default() });

    let filter_text = if report.filters.is_empty() {
        "Điều kiện áp dụng: không có điều kiện lọc".to_string()
    } else {
        format!("Điều kiện áp dụng: {}", report.filters.join("  |  "))
    };
    let lines = ((utf16_len(&filter_text) as f64 / (total_width as f64 * 1.05).max(30.0)).ceil() as usize).max(1);
    let mut about = vec![format!("Xuất lúc {}", report.exported_at())];
    if !report.generated_by.is_empty() {
        about.push(format!("Người xuất: {}", report.generated_by));
    }
    if !report.scope.is_empty() {
        about.push(format!("Phạm vi: {}", report.scope));
    }

    let mut xml_rows = String::new();
    let span: String = (1..columns.len()).map(|column| blank(1, column, title)).collect();
    xml_rows.push_str(&format!("<row r=\"1\" ht=\"34\" customHeight=\"1\">{}{span}</row>", cell("A1", &text(report.title.clone()), title)));
    xml_rows.push_str(&format!("<row r=\"2\" ht=\"20\" customHeight=\"1\">{}</row>", cell("A2", &text(about.join("   |   ")), subtitle)));
    xml_rows.push_str(&format!("<row r=\"3\" ht=\"{}\" customHeight=\"1\">{}</row>", (lines * 15 + 6).max(20), cell("A3", &text(filter_text), filter)));
    xml_rows.push_str("<row r=\"4\" ht=\"8\" customHeight=\"1\"/>");
    let names = unique_names(columns);
    let head: String = names.iter().enumerate().map(|(column, label)| cell(&reference(HEADER_ROW, column), &text(label.clone()), header)).collect();
    xml_rows.push_str(&format!("<row r=\"{HEADER_ROW}\" ht=\"34\" customHeight=\"1\">{head}</row>"));

    for (row_at, row) in rows.iter().enumerate() {
        let number = FIRST_DATA_ROW + row_at;
        if !has_data {
            let rest: String = (1..columns.len()).map(|column| blank(number, column, empty)).collect();
            xml_rows.push_str(&format!("<row r=\"{number}\">{}{rest}</row>", cell(&reference(number, 0), &row[0], empty)));
            continue;
        }
        let zebra = (row_at % 2 == 1).then_some(ZEBRA);
        let mut cells = String::new();
        for (column_at, column) in columns.iter().enumerate() {
            let tone = table.tones.and_then(|tones| tones.get(row_at)?.get(column_at).copied().flatten());
            let fill = tone.map(|tone| colors(tone).0).or(zebra);
            let color = tone.map(|tone| colors(tone).1);
            let raw = &row[column_at];
            let at = reference(number, column_at);
            let boxed = Style { border: Border::Thin, fill, vertical: Some("center"), ..Style::default() };
            let centered = Style { horizontal: Some("center"), ..boxed.clone() };
            cells.push_str(&match column.kind {
                Kind::Number => {
                    let num_fmt = Some(column.num_fmt.clone().unwrap_or_else(|| "#,##0.00".to_string()));
                    cell(&at, raw, styles.register(Style { color, bold: tone.is_some(), num_fmt, horizontal: Some("right"), ..boxed }))
                }
                Kind::Date => match serial(raw) {
                    Some(serial) => cell(&at, &Datum::Number(serial), styles.register(Style { num_fmt: Some("dd/mm/yyyy".to_string()), ..centered })),
                    None => cell(&at, raw, styles.register(centered)),
                },
                Kind::Boolean => cell(&at, raw, styles.register(centered)),
                Kind::Text => cell(&at, raw, styles.register(Style { wrap: true, ..boxed })),
            });
        }
        xml_rows.push_str(&format!("<row r=\"{number}\">{cells}</row>"));
    }

    let data_end = FIRST_DATA_ROW + rows.len() - 1;
    let mut last_row = data_end;
    if let Some(totals) = table.totals.as_ref().filter(|_| has_data) {
        last_row = data_end + 1;
        let mut cells = String::new();
        for (column_at, column) in columns.iter().enumerate() {
            let numeric = column.kind == Kind::Number;
            let value = if column_at == 0 { text("Tổng cộng") } else { totals.get(column_at).cloned().unwrap_or_else(|| text("")) };
            let style = styles.register(Style {
                bold: true, color: Some("FF00504E"), fill: Some(BRAND_SOFT), border: Border::Total,
                num_fmt: numeric.then(|| column.num_fmt.clone().unwrap_or_else(|| "#,##0.00".to_string())),
                horizontal: Some(if numeric { "right" } else { "left" }), vertical: Some("center"), ..Style::default()
            });
            cells.push_str(&cell(&reference(last_row, column_at), &value, style));
        }
        xml_rows.push_str(&format!("<row r=\"{last_row}\" ht=\"24\" customHeight=\"1\">{cells}</row>"));
    }

    let cols: String = widths
        .iter()
        .enumerate()
        .map(|(at, width)| format!("<col min=\"{}\" max=\"{}\" width=\"{width}\" customWidth=\"1\"/>", at + 1, at + 1))
        .collect();
    let end = column_name(last);
    let merges = if last > 0 {
        let cells: String = (1..=3).map(|row| format!("<mergeCell ref=\"A{row}:{end}{row}\"/>")).collect();
        format!("<mergeCells count=\"3\">{cells}</mergeCells>")
    } else {
        String::new()
    };
    let xml = format!(
        "{DECLARATION}\n<worksheet xmlns=\"{MAIN}\" xmlns:r=\"{RELATIONS}\"><sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr><dimension ref=\"A1:{end}{last_row}\"/><sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\"><pane ySplit=\"{HEADER_ROW}\" topLeftCell=\"A{FIRST_DATA_ROW}\" activePane=\"bottomLeft\" state=\"frozen\"/><selection pane=\"bottomLeft\" activeCell=\"A{FIRST_DATA_ROW}\" sqref=\"A{FIRST_DATA_ROW}\"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight=\"20\"/><cols>{cols}</cols><sheetData>{xml_rows}</sheetData>{merges}<pageMargins left=\"0.4\" right=\"0.4\" top=\"0.6\" bottom=\"0.7\" header=\"0.3\" footer=\"0.3\"/><pageSetup paperSize=\"9\" orientation=\"landscape\" fitToWidth=\"1\" fitToHeight=\"0\"/>{}<tableParts count=\"1\"><tablePart r:id=\"rId1\"/></tableParts></worksheet>",
        footer()
    );
    Sheet { name: table.sheet, xml, table: Some((table.name, format!("A{HEADER_ROW}:{end}{data_end}"), names)) }
}

struct Line {
    cells: [(Datum, usize); 2],
    height: Option<u8>,
    merged: bool,
}

fn info_sheet(report: &Report, styles: &mut Styles) -> Sheet {
    let title = styles.register(Style { size: Some(16), bold: true, color: Some(WHITE), fill: Some(BRAND), vertical: Some("center"), ..Style::default() });
    let section = styles.register(Style { bold: true, color: Some(WHITE), fill: Some(BRAND), vertical: Some("center"), ..Style::default() });
    let label = styles.register(Style {
        bold: true, color: Some("FF334155"), fill: Some(BRAND_SOFT), border: Border::Thin, vertical: Some("top"), wrap: true, ..Style::default()
    });
    let value = styles.register(Style { border: Border::Thin, vertical: Some("top"), wrap: true, ..Style::default() });
    let note = styles.register(Style { size: Some(10), italic: true, color: Some(MUTED), vertical: Some("top"), wrap: true, ..Style::default() });
    let number = |styles: &mut Styles, code: &str| {
        styles.register(Style {
            border: Border::Thin, vertical: Some("top"), horizontal: Some("left"), num_fmt: Some(code.to_string()), ..Style::default()
        })
    };

    let pair = |name: String, content: Datum, style: usize| Line { cells: [(text(name), label), (content, style)], height: None, merged: false };
    let heading = |words: &str, style: usize, height: u8| Line { cells: [(text(words), style), (text(""), style)], height: Some(height), merged: true };
    let gap = || Line { cells: [(text(""), 0), (text(""), 0)], height: Some(10), merged: false };

    let content = if report.detail {
        "Dòng chi tiết từng hồ sơ".to_string()
    } else if let Some(pivot) = &report.pivot {
        format!("Bảng chéo {} theo {}", pivot.row_label, pivot.column_label)
    } else {
        format!("Bảng phân tích theo {}", report.group_label)
    };
    let mut lines = vec![
        heading("Thông tin báo cáo", title, 32),
        pair("Tên báo cáo".to_string(), text(report.title.clone()), value),
        pair("Nội dung tệp".to_string(), text(content), value),
        pair("Thời điểm xuất".to_string(), text(report.exported_at()), value),
    ];
    if !report.generated_by.is_empty() {
        lines.push(pair("Người xuất".to_string(), text(report.generated_by.clone()), value));
    }
    if !report.scope.is_empty() {
        lines.push(pair("Phạm vi dữ liệu".to_string(), text(report.scope.clone()), value));
    }
    let style = number(styles, "#,##0");
    lines.push(pair("Số hồ sơ phù hợp".to_string(), Datum::Number(report.matched_count as f64), style));
    lines.push(gap());
    lines.push(heading("Điều kiện áp dụng", section, 24));
    if report.filters.is_empty() {
        lines.push(pair("-".to_string(), text("Không có điều kiện lọc"), value));
    }
    for (at, filter) in report.filters.iter().enumerate() {
        lines.push(pair((at + 1).to_string(), text(filter.clone()), value));
    }
    if !report.summary.is_empty() {
        lines.push(gap());
        lines.push(heading("Chỉ số tổng hợp", section, 24));
        for (name, amount, code) in &report.summary {
            let style = number(styles, code);
            lines.push(pair(name.clone(), Datum::Number(*amount), style));
        }
    }
    lines.push(gap());
    let mut notes = vec!["Số liệu tính trên dữ liệu thuộc phạm vi được cấp cho người xuất, tại thời điểm xuất."];
    if !report.detail {
        notes.push("Dòng \"Tổng cộng\" tính trên toàn bộ hồ sơ phù hợp, không phải tổng cộng dồn các dòng đang hiển thị.");
    }
    notes.push("Chỉ số có ghi chú \"(triệu đồng)\" tính theo đơn vị triệu đồng.");
    lines.extend(notes.into_iter().map(|words| heading(words, note, 18)));

    let mut merges = Vec::new();
    let rows: String = lines
        .iter()
        .enumerate()
        .map(|(at, line)| {
            let number = at + 1;
            if line.merged {
                merges.push(format!("<mergeCell ref=\"A{number}:B{number}\"/>"));
            }
            let height = line.height.map(|height| format!(" ht=\"{height}\" customHeight=\"1\"")).unwrap_or_default();
            let cells: String = line.cells.iter().enumerate().map(|(column, (content, style))| cell(&reference(number, column), content, *style)).collect();
            format!("<row r=\"{number}\"{height}>{cells}</row>")
        })
        .collect();
    let xml = format!(
        "{DECLARATION}\n<worksheet xmlns=\"{MAIN}\"><sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr><dimension ref=\"A1:B{}\"/><sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\"/></sheetViews><sheetFormatPr defaultRowHeight=\"20\"/><cols><col min=\"1\" max=\"1\" width=\"28\" customWidth=\"1\"/><col min=\"2\" max=\"2\" width=\"72\" customWidth=\"1\"/></cols><sheetData>{rows}</sheetData><mergeCells count=\"{}\">{}</mergeCells><pageMargins left=\"0.5\" right=\"0.5\" top=\"0.6\" bottom=\"0.7\" header=\"0.3\" footer=\"0.3\"/><pageSetup paperSize=\"9\" orientation=\"portrait\" fitToWidth=\"1\" fitToHeight=\"0\"/>{}</worksheet>",
        lines.len(),
        merges.len(),
        merges.concat(),
        footer()
    );
    Sheet { name: "Thông tin", xml, table: None }
}

/// Bảng chéo thành lưới phẳng: cột đầu là nhãn hàng, cột cuối là tổng dòng.
fn main_table(report: &Report) -> Table<'_> {
    if report.detail {
        return Table { sheet: "Dữ liệu chi tiết", name: "DuLieuChiTiet", columns: report.detail_columns.clone(), rows: report.detail_rows.clone(), tones: None, totals: None };
    }
    let Some(pivot) = &report.pivot else {
        return Table {
            sheet: "Báo cáo",
            name: "BaoCao",
            columns: report.group_columns.clone(),
            rows: report.group_values.clone(),
            tones: Some(&report.group_tones),
            totals: Some(report.group_totals.clone()),
        };
    };
    let number = |label: &str| Column { label: label.to_string(), kind: Kind::Number, num_fmt: Some(pivot.num_fmt.clone()) };
    let mut columns = vec![Column { label: pivot.row_label.clone(), kind: Kind::Text, num_fmt: None }];
    columns.extend(pivot.columns.iter().map(|label| number(label)));
    columns.push(number("Tổng"));
    let rows = pivot
        .rows
        .iter()
        .map(|(label, values, total)| {
            let mut row = vec![text(label.clone())];
            row.extend(values.iter().chain([total]).map(|value| Datum::Number(*value)));
            row
        })
        .collect();
    let totals = pivot.totals.as_ref().map(|(columns, grand)| {
        let mut row = vec![text("Tổng cộng")];
        row.extend(columns.iter().chain([grand]).map(|value| Datum::Number(*value)));
        row
    });
    Table { sheet: "Bảng chéo", name: "BangCheo", columns, rows, tones: None, totals }
}

/// Bảng Excel của một trang tính: tên, vùng ô và tên các cột.
type Part = (&'static str, String, Vec<String>);

pub fn render(report: &Report) -> io::Result<Vec<u8>> {
    let mut styles = Styles::new();
    let sheets = [report_sheet(report, main_table(report), &mut styles), info_sheet(report, &mut styles)];
    let tables: Vec<(usize, &Part)> =
        sheets.iter().enumerate().filter_map(|(at, sheet)| sheet.table.as_ref().map(|table| (at + 1, table))).collect();

    let kind = |part: &str, content: &str| format!("<Override PartName=\"{part}\" ContentType=\"application/vnd.openxmlformats-{content}+xml\"/>");
    let mut overrides = kind("/xl/workbook.xml", "officedocument.spreadsheetml.sheet.main");
    overrides.push_str(&kind("/xl/styles.xml", "officedocument.spreadsheetml.styles"));
    overrides.push_str(&kind("/docProps/core.xml", "package.core-properties"));
    for at in 1..=sheets.len() {
        overrides.push_str(&kind(&format!("/xl/worksheets/sheet{at}.xml"), "officedocument.spreadsheetml.worksheet"));
    }
    for at in 1..=tables.len() {
        overrides.push_str(&kind(&format!("/xl/tables/table{at}.xml"), "officedocument.spreadsheetml.table"));
    }
    let content_types = format!(
        "{DECLARATION}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>{overrides}</Types>"
    );
    let relation = |id: usize, kind: &str, target: &str| format!("<Relationship Id=\"rId{id}\" Type=\"{RELATIONS}/{kind}\" Target=\"{target}\"/>");
    let relations = |body: String| format!("{DECLARATION}<Relationships xmlns=\"{PACKAGE}\">{body}</Relationships>");
    let root = relations(format!(
        "{}<Relationship Id=\"rId2\" Type=\"{PACKAGE}/metadata/core-properties\" Target=\"docProps/core.xml\"/>",
        relation(1, "officeDocument", "xl/workbook.xml")
    ));
    let author = if report.generated_by.is_empty() { "Audit BGS" } else { &report.generated_by };
    let core = format!(
        "{DECLARATION}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:title>{}</dc:title><dc:creator>{}</dc:creator><dcterms:created xsi:type=\"dcterms:W3CDTF\">{}</dcterms:created></cp:coreProperties>",
        escape(&report.title),
        escape(author),
        iso(report.generated)
    );
    let titles: String = sheets
        .iter()
        .enumerate()
        .filter(|(_, sheet)| sheet.table.is_some())
        .map(|(at, sheet)| {
            format!("<definedName name=\"_xlnm.Print_Titles\" localSheetId=\"{at}\">'{}'!${HEADER_ROW}:${HEADER_ROW}</definedName>", sheet.name.replace('\'', "''"))
        })
        .collect();
    let list: String = sheets
        .iter()
        .enumerate()
        .map(|(at, sheet)| format!("<sheet name=\"{}\" sheetId=\"{}\" r:id=\"rId{}\"/>", escape(sheet.name), at + 1, at + 1))
        .collect();
    let workbook = format!(
        "{DECLARATION}<workbook xmlns=\"{MAIN}\" xmlns:r=\"{RELATIONS}\"><bookViews><workbookView activeTab=\"0\"/></bookViews><sheets>{list}</sheets><definedNames>{titles}</definedNames><calcPr calcId=\"191029\"/></workbook>"
    );
    let mut links: String = (1..=sheets.len()).map(|at| relation(at, "worksheet", &format!("worksheets/sheet{at}.xml"))).collect();
    links.push_str(&relation(sheets.len() + 1, "styles", "styles.xml"));

    let mut parts = vec![
        ("[Content_Types].xml".to_string(), content_types),
        ("_rels/.rels".to_string(), root),
        ("docProps/core.xml".to_string(), core),
        ("xl/workbook.xml".to_string(), workbook),
        ("xl/_rels/workbook.xml.rels".to_string(), relations(links)),
        ("xl/styles.xml".to_string(), styles.xml()),
    ];
    for (at, sheet) in sheets.iter().enumerate() {
        parts.push((format!("xl/worksheets/sheet{}.xml", at + 1), sheet.xml.clone()));
    }
    for (at, (sheet, (name, region, columns))) in tables.iter().enumerate() {
        let id = at + 1;
        parts.push((format!("xl/worksheets/_rels/sheet{sheet}.xml.rels"), relations(relation(1, "table", &format!("../tables/table{id}.xml")))));
        let list: String = columns.iter().enumerate().map(|(column, label)| format!("<tableColumn id=\"{}\" name=\"{}\"/>", column + 1, escape(label))).collect();
        parts.push((
            format!("xl/tables/table{id}.xml"),
            format!(
                "{DECLARATION}\n<table xmlns=\"{MAIN}\" id=\"{id}\" name=\"{name}\" displayName=\"{name}\" ref=\"{region}\" totalsRowShown=\"0\"><autoFilter ref=\"{region}\"/><tableColumns count=\"{}\">{list}</tableColumns><tableStyleInfo name=\"TableStyleLight1\" showFirstColumn=\"0\" showLastColumn=\"0\" showRowStripes=\"0\" showColumnStripes=\"0\"/></table>",
                columns.len()
            ),
        ));
    }
    zip::pack(&parts)
}
