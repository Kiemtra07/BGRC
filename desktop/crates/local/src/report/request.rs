//! Đọc yêu cầu báo cáo và kiểm như các lược đồ zod của web. Sai điều kiện nào web cũng trả cùng một
//! lời "Dữ liệu không hợp lệ", nên ở đây chỉ cần biết đúng hay sai.

use serde_json::{json, Map, Value};

use super::engine::{Block, Datum};
use super::format::{date_parts, js_trim, utf16_len};

pub struct Invalid;

type Parsed<T> = Result<T, Invalid>;

pub struct Rule {
    pub key: String,
    pub operator: String,
    pub value: Option<Datum>,
    pub values: Option<Vec<Datum>>,
    pub from: Option<Datum>,
    pub to: Option<Datum>,
}

pub struct Query {
    pub rules: Vec<Rule>,
    pub any: bool,
    pub group_by: String,
    pub pivot_by: Option<String>,
    pub metrics: Vec<String>,
    /// Chỉ số sắp xếp và có xếp tăng dần không.
    pub sort: Option<(String, bool)>,
    pub limit: usize,
}

pub struct Drill {
    pub query: Query,
    pub row: Option<String>,
    pub column: Option<String>,
    pub page: usize,
    pub page_size: usize,
}

#[derive(Default)]
pub struct MetricFormat {
    pub label: Option<String>,
    pub decimals: Option<usize>,
    pub suffix: Option<String>,
    pub highlight: Option<(String, f64, String)>,
}

pub struct Export {
    pub query: Query,
    pub columns: Vec<String>,
    pub format: String,
    pub detail: bool,
    pub title: Option<String>,
    pub row_label: Option<String>,
    pub metrics: Vec<(String, MetricFormat)>,
    pub report_name: Option<String>,
}

impl Export {
    pub fn metric(&self, key: &str) -> Option<&MetricFormat> {
        self.metrics.iter().find(|(name, _)| name == key).map(|(_, format)| format)
    }
}

fn object(value: &Value) -> Parsed<&Map<String, Value>> {
    value.as_object().ok_or(Invalid)
}

fn text(value: &Value, max: usize) -> Parsed<String> {
    value.as_str().filter(|text| utf16_len(text) <= max).map(str::to_string).ok_or(Invalid)
}

/// Chuỗi mà web cắt khoảng trắng trước khi đếm độ dài.
fn trimmed(body: &Map<String, Value>, name: &str, max: usize) -> Parsed<Option<String>> {
    let Some(value) = body.get(name) else { return Ok(None) };
    let text = js_trim(value.as_str().ok_or(Invalid)?);
    (utf16_len(text) <= max).then(|| Some(text.to_string())).ok_or(Invalid)
}

fn one_of(value: &Value, allowed: &[&str]) -> Parsed<String> {
    value.as_str().filter(|text| allowed.contains(text)).map(str::to_string).ok_or(Invalid)
}

fn integer(body: &Map<String, Value>, name: &str, default: usize, min: usize, max: usize) -> Parsed<usize> {
    let Some(value) = body.get(name) else { return Ok(default) };
    let number = value.as_f64().filter(|number| number.fract() == 0.0).ok_or(Invalid)?;
    (number >= min as f64 && number <= max as f64).then_some(number as usize).ok_or(Invalid)
}

fn list(value: &Value, min: usize, max: usize) -> Parsed<&Vec<Value>> {
    value.as_array().filter(|list| (min..=max).contains(&list.len())).ok_or(Invalid)
}

/// Giá trị của một điều kiện: chuỗi, số, và khi được phép thì đúng/sai.
fn datum(value: &Value, max: usize, flags: bool) -> Parsed<Datum> {
    match value {
        Value::String(_) => text(value, max).map(Datum::Text),
        Value::Number(number) => number.as_f64().map(Datum::Number).ok_or(Invalid),
        Value::Bool(flag) if flags => Ok(Datum::Flag(*flag)),
        _ => Err(Invalid),
    }
}

fn field(block: &Block, value: &Value) -> Parsed<String> {
    value.as_str().filter(|key| block.field(key).is_some()).map(str::to_string).ok_or(Invalid)
}

fn metric(block: &Block, value: &Value) -> Parsed<String> {
    value.as_str().filter(|key| block.metric(key).is_some()).map(str::to_string).ok_or(Invalid)
}

/// Trường đo đếm không dùng làm nhóm được. Cờ "cho phân nhóm" của quản trị viên xét ở bước sau.
fn groupable(block: &Block, key: &str) -> bool {
    block.field(key).is_some_and(|field| field["category"] != "MEASURE")
}

fn rule(block: &Block, value: &Value) -> Parsed<Rule> {
    let body = object(value)?;
    let key = field(block, body.get("key").ok_or(Invalid)?)?;
    let operator = body.get("operator").and_then(Value::as_str).ok_or(Invalid)?.to_string();
    let requires = block.operator(&operator).ok_or(Invalid)?["requires"].as_str().ok_or(Invalid)?.to_string();
    let one = |name: &str, max: usize, flags: bool| body.get(name).map(|value| datum(value, max, flags)).transpose();
    let value = one("value", 500, true)?;
    let values = body
        .get("values")
        .map(|values| list(values, 1, 100)?.iter().map(|value| datum(value, 500, true)).collect::<Parsed<Vec<_>>>())
        .transpose()?;
    let (from, to) = (one("from", 50, false)?, one("to", 50, false)?);

    let definition = block.field(&key).ok_or(Invalid)?;
    if !definition["operators"].as_array().is_some_and(|allowed| allowed.iter().any(|item| item == operator.as_str())) {
        return Err(Invalid);
    }
    let missing = match requires.as_str() {
        "VALUE" => value.as_ref().is_none_or(|value| *value == Datum::Text(String::new())),
        "VALUES" => values.is_none(),
        "RANGE" => from.is_none() || to.is_none(),
        _ => false,
    };
    let mut supplied = value.iter().chain(values.iter().flatten()).chain(from.iter()).chain(to.iter());
    let wrong = match definition["valueType"].as_str() {
        Some("NUMBER") => supplied.any(|item| !matches!(item, Datum::Number(_))),
        Some("DATE") => supplied.any(|item| !matches!(item, Datum::Text(text) if day_shaped(text))),
        _ => false,
    };
    let backwards = operator == "op.between"
        && from.as_ref().zip(to.as_ref()).is_some_and(|(from, to)| from.compare(to).is_some_and(|order| order.is_gt()));
    if missing || wrong || backwards {
        return Err(Invalid);
    }
    Ok(Rule { key, operator, value, values, from, to })
}

/// Đúng dạng `YYYY-MM-DD`. Web chỉ xét hình thức, không xét ngày có thật.
fn day_shaped(text: &str) -> bool {
    date_parts(text).is_some()
        || (text.len() == 10 && text.bytes().enumerate().all(|(at, byte)| if at == 4 || at == 7 { byte == b'-' } else { byte.is_ascii_digit() }))
}

pub fn query(block: &Block, value: &Value) -> Parsed<Query> {
    let body = object(value)?;
    let rules = match body.get("rules") {
        Some(rules) => list(rules, 0, 20)?.iter().map(|item| rule(block, item)).collect::<Parsed<Vec<_>>>()?,
        None => Vec::new(),
    };
    let any = body.get("match").map(|value| one_of(value, &["ALL", "ANY"])).transpose()?.as_deref() == Some("ANY");
    let group_by = body.get("groupBy").map(|value| field(block, value)).transpose()?.unwrap_or_else(|| "dimension.branch".to_string());
    let pivot_by = body.get("pivotBy").map(|value| field(block, value)).transpose()?;
    let metrics = match body.get("metrics") {
        Some(metrics) => list(metrics, 1, block.configuration.metrics.len())?.iter().map(|item| metric(block, item)).collect::<Parsed<Vec<_>>>()?,
        None => ["metric.customer_count", "metric.finding_count", "metric.exposure_sum"].map(str::to_string).to_vec(),
    };
    let sort = body
        .get("sort")
        .map(|value| {
            let sort = object(value)?;
            let direction = sort.get("direction").map(|value| one_of(value, &["asc", "desc"])).transpose()?;
            Ok::<_, Invalid>((metric(block, sort.get("key").ok_or(Invalid)?)?, direction.as_deref() == Some("asc")))
        })
        .transpose()?;
    let limit = integer(body, "limit", 25, 1, 100)?;

    let repeated = metrics.iter().enumerate().any(|(at, key)| metrics[..at].contains(key));
    let bad_pivot = pivot_by.as_ref().is_some_and(|pivot| *pivot == group_by || !groupable(block, pivot));
    if !groupable(block, &group_by) || bad_pivot || repeated {
        return Err(Invalid);
    }
    Ok(Query { rules, any, group_by, pivot_by, metrics, sort, limit })
}

pub fn drill(block: &Block, value: &Value) -> Parsed<Drill> {
    let body = object(value)?;
    let cell = |name: &str| body.get(name).map(|value| text(value, 300)).transpose();
    Ok(Drill {
        query: query(block, body.get("query").ok_or(Invalid)?)?,
        row: cell("rowKey")?,
        column: cell("columnKey")?,
        page: integer(body, "page", 1, 1, 500)?,
        page_size: integer(body, "pageSize", 25, 5, 100)?,
    })
}

fn metric_format(value: &Value) -> Parsed<MetricFormat> {
    let body = object(value)?;
    let highlight = body
        .get("highlight")
        .map(|value| {
            let rule = object(value)?;
            let part = |name: &str, allowed: &[&str]| one_of(rule.get(name).ok_or(Invalid)?, allowed);
            let limit = rule.get("value").and_then(Value::as_f64).ok_or(Invalid)?;
            Ok::<_, Invalid>((part("operator", &["gt", "gte", "lt", "lte"])?, limit, part("tone", &["risk", "warn", "ok"])?))
        })
        .transpose()?;
    let decimals = body.contains_key("decimals").then(|| integer(body, "decimals", 0, 0, 4)).transpose()?;
    let filled = |value: Option<String>| value.filter(|text| !text.is_empty());
    Ok(MetricFormat { label: filled(trimmed(body, "label", 60)?), decimals, suffix: filled(trimmed(body, "suffix", 16)?), highlight })
}

pub fn export(block: &Block, value: &Value) -> Parsed<Export> {
    let body = object(value)?;
    let query = query(block, body.get("query").ok_or(Invalid)?)?;
    let columns = list(body.get("columns").ok_or(Invalid)?, 1, block.configuration.fields.len())?
        .iter()
        .map(|item| field(block, item))
        .collect::<Parsed<Vec<_>>>()?;
    let format = body.get("format").map(|value| one_of(value, &["csv", "html", "xlsx"])).transpose()?.unwrap_or_else(|| "csv".to_string());
    let section = body.get("section").map(|value| one_of(value, &["design", "detail"])).transpose()?;
    let report_name = trimmed(body, "reportName", 150)?;
    let presentation = body.get("presentation").map(object).transpose()?;
    let (mut title, mut row_label, mut metrics) = (None, None, Vec::new());
    if let Some(presentation) = presentation {
        title = trimmed(presentation, "title", 150)?;
        row_label = trimmed(presentation, "rowLabel", 60)?;
        if let Some(formats) = presentation.get("metrics") {
            for (key, value) in object(formats)? {
                if block.metric(key).is_none() {
                    return Err(Invalid);
                }
                metrics.push((key.clone(), metric_format(value)?));
            }
        }
    }
    if columns.iter().enumerate().any(|(at, key)| columns[..at].contains(key)) {
        return Err(Invalid);
    }
    Ok(Export { query, columns, format, detail: section.as_deref() == Some("detail"), title, row_label, metrics, report_name })
}

impl Query {
    /// Yêu cầu sau khi điền giá trị mặc định, gửi lại trong kết quả chạy như web.
    pub fn echo(&self) -> Value {
        let rules: Vec<Value> = self
            .rules
            .iter()
            .map(|rule| {
                let mut body = json!({ "key": rule.key, "operator": rule.operator });
                for (name, value) in [("value", &rule.value), ("from", &rule.from), ("to", &rule.to)] {
                    if let Some(value) = value {
                        body[name] = value.json();
                    }
                }
                if let Some(values) = &rule.values {
                    body["values"] = values.iter().map(Datum::json).collect();
                }
                body
            })
            .collect();
        let mut body = json!({
            "rules": rules, "match": if self.any { "ANY" } else { "ALL" },
            "groupBy": self.group_by, "metrics": self.metrics, "limit": self.limit,
        });
        if let Some(pivot) = &self.pivot_by {
            body["pivotBy"] = json!(pivot);
        }
        if let Some((key, ascending)) = &self.sort {
            body["sort"] = json!({ "key": key, "direction": if *ascending { "asc" } else { "desc" } });
        }
        body
    }
}
