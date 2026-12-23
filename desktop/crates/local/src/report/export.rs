//! Dựng nội dung tệp xuất, chuyển từ `reports.ts` và `report-export.ts` của web: một mô hình chung
//! rồi viết ra CSV, HTML hoặc Excel.

use remote::forward::AppResponse;
use serde_json::Value;

use super::engine::{measure, Context, Datum, Row};
use super::format::{collapse, date_time, file_date, format_date, js_space, utf16_len, vi_number};
use super::request::{Export, MetricFormat, Rule};

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Text,
    Number,
    Date,
    Boolean,
}

#[derive(Clone)]
pub struct Column {
    pub label: String,
    pub kind: Kind,
    pub num_fmt: Option<String>,
}

impl Column {
    fn text(label: impl Into<String>) -> Self {
        Self { label: label.into(), kind: Kind::Text, num_fmt: None }
    }

    fn number(label: impl Into<String>, num_fmt: Option<String>) -> Self {
        Self { label: label.into(), kind: Kind::Number, num_fmt }
    }
}

#[derive(Clone, Copy)]
pub enum Tone {
    Risk,
    Warn,
    Ok,
}

pub struct PivotTable {
    pub row_label: String,
    pub column_label: String,
    pub metric_label: String,
    pub columns: Vec<String>,
    pub num_fmt: String,
    pub rows: Vec<(String, Vec<f64>, f64)>,
    /// Dòng tổng theo cột và tổng chung, chỉ có khi chỉ số cộng dồn được.
    pub totals: Option<(Vec<f64>, f64)>,
}

pub struct Report {
    pub title: String,
    /// Tệp chứa dòng chi tiết thay vì bảng đang xem.
    pub detail: bool,
    pub generated: u64,
    pub generated_by: String,
    pub scope: String,
    pub matched_count: usize,
    pub filters: Vec<String>,
    /// (nhãn, giá trị, mã định dạng Excel).
    pub summary: Vec<(String, f64, String)>,
    pub group_label: String,
    pub group_columns: Vec<Column>,
    /// Giá trị đã định dạng chữ, dùng cho CSV và HTML.
    pub group_rows: Vec<Vec<Datum>>,
    /// Số thật cùng thứ tự, để Excel còn tính được.
    pub group_values: Vec<Vec<Datum>>,
    pub group_tones: Vec<Vec<Option<Tone>>>,
    pub group_totals: Vec<Datum>,
    pub pivot: Option<PivotTable>,
    pub detail_columns: Vec<Column>,
    pub detail_rows: Vec<Vec<Datum>>,
}

/// Mã định dạng số của Excel theo số chữ số lẻ và hậu tố.
fn number_format(decimals: usize, suffix: Option<&str>) -> String {
    let base = if decimals > 0 { format!("#,##0.{}", "0".repeat(decimals)) } else { "#,##0".to_string() };
    match suffix {
        Some(suffix) => format!("{base}\" {}\"", suffix.replace('"', "")),
        None => base,
    }
}

fn metric_number_format(unit: &str, format: Option<&MetricFormat>) -> String {
    let suffix = format.and_then(|format| format.suffix.as_deref());
    let places = format.and_then(|format| format.decimals).unwrap_or(usize::from(unit != "COUNT"));
    if unit != "PERCENT" {
        return number_format(places, suffix);
    }
    let base = if places > 0 { format!("0.{}", "0".repeat(places)) } else { "0".to_string() };
    let tail = suffix.map(|suffix| format!(" \"{}\"", suffix.replace('"', ""))).unwrap_or_default();
    format!("{base}\"%\"{tail}")
}

fn tone(value: f64, format: Option<&MetricFormat>) -> Option<Tone> {
    let (operator, limit, name) = format?.highlight.as_ref()?;
    let hit = match operator.as_str() {
        "gt" => value > *limit,
        "gte" => value >= *limit,
        "lt" => value < *limit,
        _ => value <= *limit,
    };
    hit.then_some(match name.as_str() {
        "risk" => Tone::Risk,
        "warn" => Tone::Warn,
        _ => Tone::Ok,
    })
}

/// Cận của điều kiện khoảng ngày: ngày giả đầu và cuối hiển thị thành `...`.
fn bound(value: Option<&Datum>) -> String {
    match value.map(Datum::text) {
        None => "...".to_string(),
        Some(text) if text.is_empty() || text == "1900-01-01" || text == "2999-12-31" => "...".to_string(),
        Some(text) => format_date(&text),
    }
}

/// Giá trị điều kiện viết cho người đọc.
fn rule_value(context: &Context, rule: &Rule) -> String {
    let text = |value: &Option<Datum>| value.as_ref().map(Datum::text).unwrap_or_default();
    if rule.operator == "op.is_true" || rule.operator == "op.is_false" {
        return String::new();
    }
    let date = context.block.field(&rule.key).is_some_and(|field| field["valueType"] == "DATE");
    match rule.operator.as_str() {
        "op.between" if date => format!("{} đến {}", bound(rule.from.as_ref()), bound(rule.to.as_ref())),
        "op.between" => format!("{} đến {}", text(&rule.from), text(&rule.to)),
        "op.in" => rule.values.iter().flatten().map(Datum::text).collect::<Vec<_>>().join(", "),
        _ if date => rule.value.as_ref().map(|value| format_date(&value.text())).unwrap_or_default(),
        _ => {
            let wanted = text(&rule.value);
            let sample = context.rows.iter().find(|row| context.value(row, &rule.key).text() == wanted);
            sample.map_or(wanted, |row| context.value_label(&rule.key, &context.value(row, &rule.key), row))
        }
    }
}

const ADDITIVE: [&str; 7] = [
    "metric.finding_count", "metric.exposure_sum", "metric.credit_balance_sum", "metric.collateral_value_sum",
    "metric.quantity_sum", "metric.overdue_count", "metric.resolved_count",
];

impl Report {
    /// `matched` là các hồ sơ khớp bộ lọc. Lỗi khi bảng chéo quá nhiều cột.
    pub fn build(context: &Context, request: &Export, matched: &[&Row], now: u64, note: Option<&str>) -> Result<Self, AppResponse> {
        let query = &request.query;
        let run = context.run(query)?;
        let block = &context.block;
        let format = |key: &str| request.metric(key);
        let unit = |key: &str| block.metric(key).and_then(|metric| metric["unit"].as_str()).unwrap_or_default();
        let metric_label = |key: &str| {
            if let Some(custom) = format(key).and_then(|format| format.label.clone()) {
                return custom;
            }
            let label = block.label(key);
            match unit(key) {
                "MILLION_VND" => format!("{label} (triệu đồng)"),
                "PERCENT" => format!("{label} (%)"),
                _ => label.to_string(),
            }
        };
        let code = |key: &str| metric_number_format(unit(key), format(key));
        let group_label = request.row_label.clone().filter(|label| !label.is_empty()).unwrap_or_else(|| block.label(&query.group_by).to_string());
        let title = [&request.title, &request.report_name]
            .into_iter()
            .flatten()
            .find(|title| !title.is_empty())
            .cloned()
            .unwrap_or_else(|| {
                if request.detail {
                    "Danh sách hồ sơ chi tiết".to_string()
                } else {
                    format!("Báo cáo theo {group_label}")
                }
            });
        let filters = query
            .rules
            .iter()
            .map(|rule| {
                let operator = block.operator(&rule.operator).and_then(|operator| operator["label"].as_str()).unwrap_or_default();
                let value = rule_value(context, rule);
                let value = if value.is_empty() { value } else { format!(" {value}") };
                format!("{}: {operator}{value}", block.label(&rule.key))
            })
            .collect();

        let mut summary = vec![("Dòng dữ liệu phù hợp".to_string(), run.matched.len() as f64, "#,##0".to_string())];
        summary.extend(query.metrics.iter().zip(&run.totals).map(|(key, value)| (metric_label(key), *value, code(key))));

        let mut group_columns = vec![Column::text(group_label.clone())];
        group_columns.extend(query.metrics.iter().map(|key| Column::number(metric_label(key), Some(code(key)))));
        let (mut group_rows, mut group_values, mut group_tones) = (Vec::new(), Vec::new(), Vec::new());
        for group in &run.groups {
            let mut shown = vec![Datum::Text(group.label.clone())];
            let mut exact = shown.clone();
            let mut tones = vec![None];
            for (key, value) in query.metrics.iter().zip(&group.values) {
                let format = format(key);
                // Người dùng đặt số lẻ hay hậu tố thì CSV và HTML nhận chữ đã định dạng.
                shown.push(match format {
                    Some(format) if format.decimals.is_some() || format.suffix.is_some() => {
                        let places = format.decimals.unwrap_or(0);
                        let text = vi_number(*value, places, places);
                        Datum::Text(match &format.suffix {
                            Some(suffix) => format!("{text} {suffix}"),
                            None => text,
                        })
                    }
                    _ => Datum::Number(*value),
                });
                exact.push(Datum::Number(*value));
                tones.push(tone(*value, format));
            }
            group_rows.push(shown);
            group_values.push(exact);
            group_tones.push(tones);
        }
        let mut group_totals = vec![Datum::Text("Tổng cộng".to_string())];
        group_totals.extend(run.totals.iter().map(|value| Datum::Number(*value)));

        let pivot = run.pivot.as_ref().map(|pivot| {
            let pivot_by = query.pivot_by.as_deref().unwrap_or_default();
            let totals = ADDITIVE.contains(&pivot.metric.as_str()).then(|| {
                let columns = pivot
                    .columns
                    .iter()
                    .map(|(column, _)| {
                        let rows: Vec<&Row> = matched.iter().copied().filter(|row| context.value(row, pivot_by).group_key() == *column).collect();
                        measure(&rows, &pivot.metric)
                    })
                    .collect();
                (columns, measure(matched, &pivot.metric))
            });
            PivotTable {
                row_label: group_label.clone(),
                column_label: block.label(pivot_by).to_string(),
                metric_label: metric_label(&pivot.metric),
                columns: pivot.columns.iter().map(|(_, label)| label.clone()).collect(),
                num_fmt: code(&pivot.metric),
                rows: pivot.rows.iter().map(|row| (row.label.clone(), row.values.clone(), row.total)).collect(),
                totals,
            }
        });

        let value_type = |key: &str| block.field(key).and_then(|field| field["valueType"].as_str()).unwrap_or_default();
        let detail_columns = request
            .columns
            .iter()
            .map(|key| {
                let label = block.label(key).to_string();
                match value_type(key) {
                    "NUMBER" => Column::number(label, Some(if key == "measure.quantity" { "#,##0" } else { "#,##0.0" }.to_string())),
                    "DATE" => Column { label, kind: Kind::Date, num_fmt: None },
                    "BOOLEAN" => Column { label, kind: Kind::Boolean, num_fmt: None },
                    _ => Column::text(label),
                }
            })
            .collect();
        // Mã của trường danh mục và cờ được thay bằng chữ người đọc hiểu.
        let cell = |row: &Row, key: &str| {
            let value = context.value(row, key);
            match value_type(key) {
                "ENUM" | "BOOLEAN" => Datum::Text(context.value_label(key, &value, row)),
                _ => value,
            }
        };
        let detail_rows = matched.iter().map(|row| request.columns.iter().map(|key| cell(row, key)).collect()).collect();

        let scope = match note {
            Some(note) => format!("{} ({note})", block.scope),
            None => block.scope.clone(),
        };
        Ok(Self {
            title,
            detail: request.detail,
            generated: now,
            generated_by: block.generated_by.clone(),
            scope,
            matched_count: run.matched.len(),
            filters,
            summary,
            group_label,
            group_columns,
            group_rows,
            group_values,
            group_tones,
            group_totals,
            pivot,
            detail_columns,
            detail_rows,
        })
    }

    pub fn exported_at(&self) -> String {
        date_time(self.generated, true)
    }

    /// Tên tệp theo tên báo cáo: bỏ ký tự Windows không cho phép, giữ tiếng Việt có dấu.
    pub fn file_name(&self, extension: &str) -> String {
        let cleaned: String = self.title.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c < ' ' { ' ' } else { c }).collect();
        let mut name = String::new();
        let mut length = 0;
        for c in collapse(&cleaned).chars() {
            length += c.len_utf16();
            if length > 80 {
                break;
            }
            name.push(c);
        }
        let name = if name.is_empty() { "Báo cáo".to_string() } else { name };
        format!("{name} - {}.{extension}", file_date(self.generated))
    }

    /// CSV chỉ chứa được một bảng, nên chứa đúng bảng đang xem.
    pub fn csv(&self) -> String {
        let (header, rows): (Vec<String>, Vec<Vec<Datum>>) = if self.detail {
            let rows = self
                .detail_rows
                .iter()
                .map(|row| {
                    row.iter()
                        .zip(&self.detail_columns)
                        .map(|(value, column)| match column.kind {
                            Kind::Date => Datum::Text(format_date(&value.text())),
                            _ => value.clone(),
                        })
                        .collect()
                })
                .collect();
            (self.detail_columns.iter().map(|column| column.label.clone()).collect(), rows)
        } else if let Some(pivot) = &self.pivot {
            let mut header = vec![pivot.row_label.clone()];
            header.extend(pivot.columns.iter().cloned());
            header.push("Tổng".to_string());
            let rows = pivot
                .rows
                .iter()
                .map(|(label, values, total)| {
                    let mut row = vec![Datum::Text(label.clone())];
                    row.extend(values.iter().chain([total]).map(|value| Datum::Number(*value)));
                    row
                })
                .collect();
            (header, rows)
        } else {
            (self.group_columns.iter().map(|column| column.label.clone()).collect(), self.group_rows.clone())
        };
        let mut lines = vec![header.into_iter().map(|label| csv_cell(&Datum::Text(label))).collect::<Vec<_>>().join(",")];
        lines.extend(rows.iter().map(|row| row.iter().map(csv_cell).collect::<Vec<_>>().join(",")));
        format!("\u{feff}{}", lines.join("\r\n"))
    }

    /// Tệp HTML đứng riêng, in thẳng được.
    pub fn html(&self) -> String {
        let title = escape(&self.title);
        let kind = if self.detail { "Dòng chi tiết từng hồ sơ" } else { "Bảng đang xem" };
        let scope = if self.scope.is_empty() { String::new() } else { format!(": {}", escape(&self.scope)) };
        let exported = escape(&self.exported_at());
        let count = self.matched_count;
        let by = if self.generated_by.is_empty() {
            String::new()
        } else {
            format!("<span class=\"tag\">Người xuất: {}</span>", escape(&self.generated_by))
        };
        let metrics: String = self
            .summary
            .iter()
            .map(|(label, value, _)| format!("<div class=\"metric\"><span>{}</span><strong>{}</strong></div>", escape(label), escape(&vi_number(*value, 0, 3))))
            .collect();
        let none = vec!["Không có điều kiện lọc".to_string()];
        let filters: String = if self.filters.is_empty() { &none } else { &self.filters }.iter().map(|item| format!("<li>{}</li>", escape(item))).collect();
        let group = if self.detail {
            String::new()
        } else {
            format!("<section><h2>Phân tích theo {}</h2>{}</section>", escape(&self.group_label), table(&self.group_columns, &self.group_rows))
        };
        let pivot = match &self.pivot {
            Some(pivot) if !self.detail => {
                let mut columns = vec![Column::text(pivot.row_label.clone())];
                columns.extend(pivot.columns.iter().map(|label| Column::number(label.clone(), None)));
                columns.push(Column::number("Tổng", None));
                let rows: Vec<Vec<Datum>> = pivot
                    .rows
                    .iter()
                    .map(|(label, values, total)| {
                        let mut row = vec![Datum::Text(label.clone())];
                        row.extend(values.iter().chain([total]).map(|value| Datum::Number(*value)));
                        row
                    })
                    .collect();
                format!(
                    "<section><h2>Bảng chéo: {} \u{d7} {}</h2>\n    <p style=\"margin:0 0 12px;color:var(--muted);font-size:12px\">Chỉ số: {}</p>\n    {}</section>",
                    escape(&pivot.row_label),
                    escape(&pivot.column_label),
                    escape(&pivot.metric_label),
                    table(&columns, &rows)
                )
            }
            _ => String::new(),
        };
        let details = if self.detail {
            format!("<section class=\"details\"><h2>Dữ liệu chi tiết</h2>{}</section>", table(&self.detail_columns, &self.detail_rows))
        } else {
            String::new()
        };
        format!(
            r#"<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <style>
    :root{{color-scheme:light;--brand:#006b68;--brand-dark:#00504e;--ink:#172033;--muted:#64748b;--line:#dbe3ea;--soft:#f3f8f7}}
    *{{box-sizing:border-box}}body{{margin:0;background:#eef3f3;color:var(--ink);font:14px/1.5 Arial,"Helvetica Neue",sans-serif}}
    main{{width:min(1180px,calc(100% - 32px));margin:28px auto;background:#fff;border-radius:18px;box-shadow:0 18px 50px rgba(0,80,78,.10);overflow:hidden}}
    header{{padding:30px 34px;background:var(--brand);color:#fff}}header p{{margin:6px 0 0;color:#d8f3f1}}h1{{margin:0;font-size:26px;letter-spacing:-.02em}}
    section{{padding:24px 34px;border-bottom:1px solid var(--line)}}h2{{margin:0 0 14px;font-size:17px}}h3{{margin:22px 0 10px;font-size:14px;color:var(--brand-dark)}}
    .meta{{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}}.tag{{border:1px solid rgba(255,255,255,.35);border-radius:8px;padding:5px 9px;font-size:12px}}
    .metrics{{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}}.metric{{padding:15px;border:1px solid var(--line);border-radius:12px;background:var(--soft)}}
    .metric span{{display:block;color:var(--muted);font-size:12px}}.metric strong{{display:block;margin-top:5px;color:var(--brand-dark);font-size:20px;font-variant-numeric:tabular-nums}}
    .filters{{margin:0;padding-left:20px;color:#475569}}.filters li+li{{margin-top:5px}}.table-wrap{{max-width:100%;overflow:auto;border:1px solid var(--line);border-radius:12px}}
    table{{width:100%;border-collapse:collapse;white-space:nowrap}}th{{position:sticky;top:0;background:var(--brand);color:#fff;text-align:left;font-size:12px}}th,td{{padding:10px 12px;border-bottom:1px solid var(--line)}}tbody tr:nth-child(even){{background:#f8fafc}}tbody tr:hover{{background:#ecf7f6}}.number{{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}}
    footer{{padding:16px 34px;color:var(--muted);font-size:11px;background:#f8fafc}}
    @media(max-width:640px){{main{{width:100%;margin:0;border-radius:0}}header,section,footer{{padding-left:18px;padding-right:18px}}.metrics{{grid-template-columns:1fr 1fr}}}}
    @media print{{body{{background:#fff}}main{{width:100%;margin:0;box-shadow:none;border-radius:0}}.table-wrap{{overflow:visible}}th{{position:static}}section{{break-inside:avoid}}.details{{break-inside:auto}}}}
  </style>
</head>
<body><main>
  <header><h1>{title}</h1><p>{kind} theo phạm vi dữ liệu được cấp{scope}.</p><div class="meta"><span class="tag">Thời điểm xuất: {exported}</span><span class="tag">{count} hồ sơ phù hợp</span>{by}</div></header>
  <section><h2>Tổng quan</h2><div class="metrics">{metrics}</div>
    <h3>Điều kiện áp dụng</h3><ul class="filters">{filters}</ul></section>
  {group}
  {pivot}
  {details}
  <footer>Audit BGS | Tệp độc lập, có thể lưu trữ hoặc in trực tiếp.</footer>
</main></body></html>"#
        )
    }
}

fn csv_cell(value: &Datum) -> String {
    let raw = value.text().replace("\r\n", " ").replace('\n', " ");
    // Chữ bắt đầu bằng dấu công thức được chặn để Excel không chạy nó.
    let formula = matches!(value, Datum::Text(_)) && raw.trim_start_matches(js_space).starts_with(['=', '+', '-', '@']);
    let shown = if formula { format!("'{raw}") } else { raw };
    format!("\"{}\"", shown.replace('"', "\"\""))
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn html_value(value: &Datum, kind: Kind) -> String {
    match value {
        Datum::Text(text) if kind == Kind::Date => format_date(text),
        Datum::Number(number) => vi_number(*number, 0, 3),
        Datum::Flag(flag) => if *flag { "Có" } else { "Không" }.to_string(),
        Datum::Text(text) => text.clone(),
    }
}

fn table(columns: &[Column], rows: &[Vec<Datum>]) -> String {
    let head: String = columns.iter().map(|column| format!("<th>{}</th>", escape(&column.label))).collect();
    let body: String = if rows.is_empty() {
        format!("<tr><td colspan=\"{}\">Không có dữ liệu phù hợp.</td></tr>", columns.len())
    } else {
        rows.iter()
            .map(|row| {
                let cells: String = row
                    .iter()
                    .zip(columns)
                    .map(|(value, column)| {
                        let class = if column.kind == Kind::Number { "number" } else { "" };
                        format!("<td class=\"{class}\">{}</td>", escape(&html_value(value, column.kind)))
                    })
                    .collect();
                format!("<tr>{cells}</tr>")
            })
            .collect()
    };
    format!("\n    <div class=\"table-wrap\">\n      <table>\n        <thead><tr>{head}</tr></thead>\n        <tbody>{body}</tbody>\n      </table>\n    </div>")
}

/// Số hàng web cho phép trong một lần xuất, viết vào lời từ chối.
pub fn too_large(matched: usize, max: usize) -> Value {
    let count = |value: usize| vi_number(value as f64, 0, 3);
    Value::String(format!(
        "Bộ lọc đang khớp {} dòng, vượt mức {} dòng cho một lần xuất. Hãy thu hẹp điều kiện lọc (theo chi nhánh, đoàn kiểm tra hoặc khoảng thời gian) rồi xuất lại.",
        count(matched),
        count(max)
    ))
}

/// Độ dài chuỗi như JavaScript, cho phần ước lượng bề rộng cột của Excel.
pub fn length(value: &Datum) -> usize {
    match value {
        Datum::Number(number) => vi_number(*number, 0, 3).len() + 2,
        other => utf16_len(&other.text()),
    }
}
