//! Tính báo cáo trên máy, chuyển từ `report-engine.ts` của web. Thứ tự hồ sơ giữ như web, nên tổng
//! số thực, khách hàng đại diện và thứ tự dòng ra giống nhau.

use std::cmp::Ordering;
use std::collections::HashMap;

use remote::forward::{problem, AppResponse};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::format::{format_date, js_number, js_trim};
use super::request::{Drill, Query, Rule};
use super::Collate;
use crate::query::number;
use crate::time::iso;

/// Phần báo cáo web gửi kèm bản chụp.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub configuration: Configuration,
    pub operators: Vec<Value>,
    pub labels: Labels,
    pub campaigns: Vec<Value>,
    pub definitions: Vec<Value>,
    pub dashboards: Vec<Value>,
    pub max_export_rows: usize,
    pub generated_by: String,
    pub scope: String,
}

#[derive(Deserialize)]
pub struct Configuration {
    pub fields: Vec<Value>,
    pub metrics: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Labels {
    workflow_status: HashMap<String, String>,
    sla_status: HashMap<String, String>,
    business_line: HashMap<String, String>,
    risk_level: HashMap<String, String>,
}

fn keyed<'a>(list: &'a [Value], key: &str) -> Option<&'a Value> {
    list.iter().find(|item| item["key"] == key)
}

impl Block {
    pub fn field(&self, key: &str) -> Option<&Value> {
        keyed(&self.configuration.fields, key)
    }

    pub fn metric(&self, key: &str) -> Option<&Value> {
        keyed(&self.configuration.metrics, key)
    }

    pub fn operator(&self, key: &str) -> Option<&Value> {
        keyed(&self.operators, key)
    }

    /// Chữ trên màn hình của một trường hay chỉ số.
    pub fn label(&self, key: &str) -> &str {
        self.field(key).or_else(|| self.metric(key)).and_then(|item| item["label"].as_str()).unwrap_or_default()
    }
}

/// Các trường của hồ sơ mà báo cáo cần.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub channel_code: Option<String>,
    pub channel_name: Option<String>,
    pub campaign_id: Option<String>,
    pub cluster_name: Option<String>,
    pub branch_code: Option<String>,
    pub branch_name: Option<String>,
    pub department: Option<String>,
    pub cif: Option<String>,
    pub customer_name: Option<String>,
    pub officer_name: Option<String>,
    pub error_code: Option<String>,
    pub error_title: Option<String>,
    pub error_group: Option<String>,
    pub workflow_status: Option<String>,
    pub sla_status: Option<String>,
    pub inspection_team_code: Option<String>,
    pub source_record_code: Option<String>,
    pub business_line: Option<String>,
    pub risk_level: Option<String>,
    pub penalty_proposal_code: Option<String>,
    pub audit_date: Option<String>,
    pub created_at: Option<String>,
    pub deadline_date: Option<String>,
    pub credit_balance: Option<f64>,
    pub collateral_value: Option<f64>,
    pub exposure_amount: Option<f64>,
    pub quantity: Option<f64>,
    pub is_overdue: Option<bool>,
}

fn text(value: &Option<String>) -> &str {
    value.as_deref().unwrap_or_default()
}

/// Giá trị một trường, với đúng ba kiểu JavaScript phân biệt.
#[derive(Debug, Clone, PartialEq)]
pub enum Datum {
    Text(String),
    Number(f64),
    Flag(bool),
}

impl Datum {
    /// `String(value)`.
    pub fn text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Number(value) => js_number(*value),
            Self::Flag(flag) => flag.to_string(),
        }
    }

    fn truthy(&self) -> bool {
        match self {
            Self::Text(text) => !text.is_empty(),
            Self::Number(value) => *value != 0.0,
            Self::Flag(flag) => *flag,
        }
    }

    /// Khóa nhóm: giá trị rỗng, 0 hay `false` gom chung vào `UNASSIGNED`.
    pub fn group_key(&self) -> String {
        if self.truthy() {
            self.text()
        } else {
            "UNASSIGNED".to_string()
        }
    }

    pub fn json(&self) -> Value {
        match self {
            Self::Text(text) => json!(text),
            Self::Number(value) => number(*value),
            Self::Flag(flag) => json!(flag),
        }
    }

    /// So lớn bé như `<`, `>` của JavaScript: chuỗi theo mã UTF-16, số theo trị.
    pub fn compare(&self, other: &Self) -> Option<Ordering> {
        match (self, other) {
            (Self::Text(left), Self::Text(right)) => Some(left.encode_utf16().cmp(right.encode_utf16())),
            (Self::Number(left), Self::Number(right)) => left.partial_cmp(right),
            _ => None,
        }
    }

    fn normalized(&self) -> Self {
        match self {
            Self::Text(text) => Self::Text(js_trim(text).to_lowercase()),
            other => other.clone(),
        }
    }

    fn equals(&self, other: &Self) -> bool {
        self.normalized() == other.normalized()
    }
}

/// Mọi thứ một lần tính cần.
pub struct Context<'a> {
    pub block: Block,
    pub rows: Vec<Row>,
    pub roles: Vec<String>,
    /// Chuyên đề theo mã, để đặt nhãn.
    pub campaigns: HashMap<String, Value>,
    pub collate: &'a Collate,
}

pub struct Group {
    pub key: String,
    pub label: String,
    /// Cùng thứ tự với `Query::metrics`.
    pub values: Vec<f64>,
}

pub struct PivotRow {
    pub key: String,
    pub label: String,
    /// Cùng thứ tự với `Pivot::columns`.
    pub values: Vec<f64>,
    pub total: f64,
}

pub struct Pivot {
    pub metric: String,
    /// (khóa, nhãn) đã xếp theo nhãn.
    pub columns: Vec<(String, String)>,
    pub rows: Vec<PivotRow>,
}

pub struct Run<'a> {
    pub matched: Vec<&'a Row>,
    pub totals: Vec<f64>,
    pub groups: Vec<Group>,
    pub pivot: Option<Pivot>,
}

/// Gom theo khóa, giữ thứ tự gặp lần đầu như `Map` của JavaScript.
struct Ordered<T> {
    items: Vec<(String, T)>,
    at: HashMap<String, usize>,
}

impl<T> Ordered<T> {
    fn new() -> Self {
        Self { items: Vec::new(), at: HashMap::new() }
    }

    fn entry(&mut self, key: String, fresh: impl FnOnce() -> T) -> &mut T {
        let next = self.items.len();
        let at = *self.at.entry(key.clone()).or_insert(next);
        if at == next {
            self.items.push((key, fresh()));
        }
        &mut self.items[at].1
    }
}

/// Mỗi khách hàng của một chi nhánh lấy hồ sơ đứng sau cùng.
fn customers<'r>(rows: &[&'r Row]) -> Vec<&'r Row> {
    let mut found = Ordered::new();
    for row in rows {
        *found.entry(format!("{}:{}", text(&row.branch_code), text(&row.cif)), || *row) = *row;
    }
    found.items.into_iter().map(|(_, row)| row).collect()
}

/// Cộng lần lượt từ 0, để số thực ra giống `reduce` của web.
fn sum<'r>(rows: impl IntoIterator<Item = &'r &'r Row>, value: impl Fn(&Row) -> f64) -> f64 {
    rows.into_iter().fold(0.0, |total, row| total + value(row))
}

pub fn measure(rows: &[&Row], key: &str) -> f64 {
    let count = |wanted: fn(&Row) -> bool| rows.iter().filter(|row| wanted(row)).count() as f64;
    let resolved = |row: &Row| row.workflow_status.as_deref() == Some("WAIVED_RESOLVED");
    match key {
        "metric.customer_count" => customers(rows).len() as f64,
        "metric.finding_count" => rows.len() as f64,
        "metric.exposure_sum" => sum(rows, |row| row.exposure_amount.unwrap_or(0.0)),
        "metric.credit_balance_sum" => sum(&customers(rows), |row| row.credit_balance.unwrap_or(0.0)),
        "metric.collateral_value_sum" => sum(&customers(rows), |row| row.collateral_value.unwrap_or(0.0)),
        "metric.quantity_sum" => sum(rows, |row| row.quantity.unwrap_or(0.0)),
        "metric.overdue_count" => count(|row| row.is_overdue == Some(true)),
        "metric.resolved_count" => count(resolved),
        // Làm tròn một chữ số lẻ như `Math.round`.
        "metric.remediation_rate" if !rows.is_empty() => ((count(resolved) / rows.len() as f64) * 1000.0 + 0.5).floor() / 10.0,
        _ => 0.0,
    }
}

/// Thứ tự khóa của một đối tượng JavaScript: khóa là số nguyên đi trước theo trị, còn lại giữ thứ tự thêm.
fn object_order(keys: &[(String, String)]) -> Vec<usize> {
    let index = |key: &str| key.parse::<u32>().ok().filter(|number| *number < u32::MAX && number.to_string() == key);
    let mut numbered: Vec<(u32, usize)> = keys.iter().enumerate().filter_map(|(at, (key, _))| index(key).map(|number| (number, at))).collect();
    numbered.sort_unstable();
    let others = keys.iter().enumerate().filter(|(_, (key, _))| index(key).is_none()).map(|(at, _)| at);
    numbered.into_iter().map(|(_, at)| at).chain(others).collect()
}

fn refuse(code: &str, title: &str, detail: &str) -> AppResponse {
    problem(422, code, title, detail)
}

impl Context<'_> {
    /// Cách vai trò của người này thấy một trường hay chỉ số: bị ẩn thì coi như đã tắt.
    fn hidden(&self, item: &Value) -> bool {
        let hidden = |role: &String| item["hiddenForRoles"].as_array().is_some_and(|list| list.iter().any(|entry| entry == role.as_str()));
        !self.roles.is_empty() && !self.roles.iter().any(|role| role == "ADMIN") && self.roles.iter().all(hidden)
    }

    fn offered(&self, key: &str) -> Option<&Value> {
        self.block.field(key).filter(|field| field["isActive"] == true && !self.hidden(field))
    }

    fn campaign(&self, row: &Row) -> Option<&Value> {
        self.campaigns.get(text(&row.campaign_id))
    }

    pub fn value(&self, row: &Row, key: &str) -> Datum {
        let words = |value: &Option<String>| Datum::Text(text(value).to_string());
        let amount = |value: Option<f64>| Datum::Number(value.unwrap_or(0.0));
        match key {
            "dimension.channel" => words(&row.channel_code),
            "dimension.campaign" => words(&row.campaign_id),
            "dimension.campaign_decision" => {
                Datum::Text(self.campaign(row).and_then(|campaign| campaign["decisionNo"].as_str()).unwrap_or_default().to_string())
            }
            "dimension.cluster" => words(&row.cluster_name),
            "dimension.branch" => words(&row.branch_code),
            "dimension.department" => words(&row.department),
            "dimension.cif" => words(&row.cif),
            "dimension.customer" => words(&row.customer_name),
            "dimension.officer" => words(&row.officer_name),
            "dimension.error_code" => words(&row.error_code),
            "dimension.error_group" => words(&row.error_group),
            "dimension.workflow_status" => words(&row.workflow_status),
            "dimension.sla_status" => words(&row.sla_status),
            "dimension.inspection_team" => words(&row.inspection_team_code),
            "dimension.source_record" => words(&row.source_record_code),
            "dimension.business_line" => words(&row.business_line),
            "dimension.risk_level" => words(&row.risk_level),
            "dimension.penalty_proposal" => words(&row.penalty_proposal_code),
            "date.audit" => {
                let day = text(&row.audit_date);
                let created = text(&row.created_at);
                Datum::Text(if day.is_empty() { created.get(..10).unwrap_or(created) } else { day }.to_string())
            }
            "date.deadline" => words(&row.deadline_date),
            "measure.credit_balance" => amount(row.credit_balance),
            "measure.collateral_value" => amount(row.collateral_value),
            "measure.exposure" => amount(row.exposure_amount),
            "measure.quantity" => amount(row.quantity),
            "flag.overdue" => Datum::Flag(row.is_overdue.unwrap_or(false)),
            _ => Datum::Text(String::new()),
        }
    }

    pub fn status_label(&self, row: &Row) -> &str {
        self.block.labels.workflow_status.get(text(&row.workflow_status)).map_or("", String::as_str)
    }

    pub fn sla_label(&self, row: &Row) -> &str {
        self.block.labels.sla_status.get(text(&row.sla_status)).map_or("", String::as_str)
    }

    /// Chữ hiển thị của một giá trị nhóm, lấy theo hồ sơ mang giá trị đó.
    pub fn value_label(&self, key: &str, value: &Datum, row: &Row) -> String {
        let named = |labels: &HashMap<String, String>, code: &str, missing: &str| {
            if code.is_empty() {
                missing.to_string()
            } else {
                labels.get(code).cloned().unwrap_or_default()
            }
        };
        match key {
            "dimension.branch" => format!("{} \u{b7} {}", text(&row.branch_code), text(&row.branch_name)),
            "dimension.channel" => format!("{} \u{b7} {}", text(&row.channel_code), text(&row.channel_name)),
            "dimension.campaign" => match self.campaign(row) {
                Some(campaign) => format!("{} \u{b7} {}", campaign["code"].as_str().unwrap_or_default(), campaign["name"].as_str().unwrap_or_default()),
                None => "Chưa gắn chuyên đề".to_string(),
            },
            "dimension.workflow_status" => self.status_label(row).to_string(),
            "dimension.sla_status" => self.sla_label(row).to_string(),
            "dimension.business_line" => named(&self.block.labels.business_line, text(&row.business_line), "Chưa phân loại"),
            "dimension.risk_level" => named(&self.block.labels.risk_level, text(&row.risk_level), "Chưa chấm"),
            "dimension.inspection_team" => Some(text(&row.inspection_team_code)).filter(|code| !code.is_empty()).unwrap_or("Chưa gắn đoàn").to_string(),
            "flag.overdue" => if value.truthy() { "Quá hạn" } else { "Chưa quá hạn" }.to_string(),
            "date.audit" | "date.deadline" if value.truthy() => format_date(&value.text()),
            _ if value.truthy() => value.text(),
            _ => "Chưa xác định".to_string(),
        }
    }

    fn matches(&self, row: &Row, rule: &Rule) -> bool {
        let actual = self.value(row, &rule.key);
        let against = |limit: &Option<Datum>, wanted: fn(Ordering) -> bool| limit.as_ref().and_then(|limit| actual.compare(limit)).is_some_and(wanted);
        match rule.operator.as_str() {
            "op.eq" => rule.value.as_ref().is_some_and(|value| actual.equals(value)),
            "op.neq" => rule.value.as_ref().is_some_and(|value| !actual.equals(value)),
            "op.contains" => {
                let wanted = rule.value.as_ref().map(Datum::text).unwrap_or_default();
                actual.text().to_lowercase().contains(&wanted.to_lowercase())
            }
            "op.in" => rule.values.iter().flatten().any(|value| actual.equals(value)),
            "op.gte" => against(&rule.value, Ordering::is_ge),
            "op.lte" => against(&rule.value, Ordering::is_le),
            "op.between" => against(&rule.from, Ordering::is_ge) && against(&rule.to, Ordering::is_le),
            "op.is_true" => actual == Datum::Flag(true),
            "op.is_false" => actual == Datum::Flag(false),
            _ => false,
        }
    }

    pub fn matched(&self, query: &Query) -> Vec<&Row> {
        self.rows
            .iter()
            .filter(|row| {
                let mut rules = query.rules.iter();
                query.rules.is_empty()
                    || if query.any { rules.any(|rule| self.matches(row, rule)) } else { rules.all(|rule| self.matches(row, rule)) }
            })
            .collect()
    }

    /// Cấu hình trường và chỉ số có còn cho người này chạy yêu cầu không, cùng mã lỗi và lời với web.
    pub fn available(&self, query: &Query, columns: &[String]) -> Result<(), AppResponse> {
        let flagged = |key: &str, flag: &str| self.offered(key).is_some_and(|field| field[flag] == true);
        if query.rules.iter().any(|rule| !flagged(&rule.key, "filterable")) {
            return Err(refuse("REPORT_FIELD_DISABLED", "Trường báo cáo đã tắt", "Bộ lọc đang dùng một trường không còn được quản trị viên cho phép."));
        }
        if !flagged(&query.group_by, "groupable") {
            return Err(refuse("REPORT_GROUP_DISABLED", "Cách xem không còn áp dụng", "Trường phân nhóm không còn được quản trị viên cho phép."));
        }
        if query.pivot_by.as_ref().is_some_and(|key| !flagged(key, "groupable")) {
            return Err(refuse("REPORT_PIVOT_DISABLED", "Cách xem bảng chéo không còn áp dụng", "Trường cột của bảng chéo không còn được quản trị viên cho phép."));
        }
        let metric = |key: &String| self.block.metric(key).is_some_and(|item| item["isActive"] == true && !self.hidden(item));
        if !query.metrics.iter().all(metric) {
            return Err(refuse("REPORT_METRIC_DISABLED", "Chỉ số báo cáo đã tắt", "Báo cáo đang dùng một chỉ số không còn được quản trị viên cho phép."));
        }
        if !columns.iter().all(|key| flagged(key, "exportable")) {
            return Err(refuse("REPORT_EXPORT_FIELD_DISABLED", "Cột xuất đã tắt", "Báo cáo đang dùng một cột không còn được quản trị viên cho phép xuất."));
        }
        Ok(())
    }

    fn labelled<'r>(&self, map: &mut Ordered<(String, Vec<&'r Row>)>, key: &str, value: &Datum, row: &'r Row) {
        map.entry(value.group_key(), || (self.value_label(key, value, row), Vec::new())).1.push(row);
    }

    pub fn run(&self, query: &Query) -> Result<Run<'_>, AppResponse> {
        let matched = self.matched(query);
        let mut grouped = Ordered::new();
        for row in &matched {
            self.labelled(&mut grouped, &query.group_by, &self.value(row, &query.group_by), row);
        }
        let values = |rows: &[&Row]| query.metrics.iter().map(|key| measure(rows, key)).collect::<Vec<_>>();
        let (sort_key, ascending) = query.sort.clone().unwrap_or_else(|| (query.metrics[0].clone(), false));
        // Sắp theo chỉ số không được chọn thì web coi mọi dòng bằng 0.
        let sorted_by = query.metrics.iter().position(|key| *key == sort_key);
        let of = |group: &Group| sorted_by.map_or(0.0, |at| group.values[at]);
        let mut groups: Vec<Group> = grouped
            .items
            .into_iter()
            .map(|(key, (label, rows))| Group { key, label, values: values(&rows) })
            .collect();
        groups.sort_by(|left, right| {
            let order = of(left).partial_cmp(&of(right)).unwrap_or(Ordering::Equal);
            let order = if ascending { order } else { order.reverse() };
            order.then_with(|| (self.collate)(&left.label, &right.label))
        });
        groups.truncate(query.limit);

        let pivot = match &query.pivot_by {
            Some(pivot_by) => Some(self.pivot(query, pivot_by, &matched)?),
            None => None,
        };
        let totals = values(&matched);
        Ok(Run { matched, totals, groups, pivot })
    }

    fn pivot(&self, query: &Query, pivot_by: &str, matched: &[&Row]) -> Result<Pivot, AppResponse> {
        let mut columns = Ordered::new();
        let mut rows: Ordered<(String, HashMap<String, Vec<&Row>>)> = Ordered::new();
        for row in matched {
            let row_value = self.value(row, &query.group_by);
            let column_value = self.value(row, pivot_by);
            self.labelled(&mut columns, pivot_by, &column_value, row);
            let entry = rows.entry(row_value.group_key(), || (self.value_label(&query.group_by, &row_value, row), HashMap::new()));
            entry.1.entry(column_value.group_key()).or_default().push(row);
        }
        if columns.items.len() > 25 {
            let detail = format!(
                "Điều kiện hiện tại tạo {} cột. Hãy lọc thêm dữ liệu hoặc chọn trường cột khác để giới hạn tối đa 25 cột.",
                columns.items.len()
            );
            return Err(refuse("REPORT_PIVOT_TOO_WIDE", "Bảng chéo có quá nhiều cột", &detail));
        }
        let metric = query.metrics[0].clone();
        let mut columns: Vec<(String, String)> = columns.items.into_iter().map(|(key, (label, _))| (key, label)).collect();
        columns.sort_by(|left, right| (self.collate)(&left.1, &right.1));
        let order = object_order(&columns);
        let mut rows: Vec<PivotRow> = rows
            .items
            .into_iter()
            .map(|(key, (label, cells))| {
                let values: Vec<f64> = columns.iter().map(|(column, _)| measure(cells.get(column).map_or(&[][..], Vec::as_slice), &metric)).collect();
                let total = order.iter().fold(0.0, |total, at| total + values[*at]);
                PivotRow { key, label, values, total }
            })
            .collect();
        rows.sort_by(|left, right| {
            right.total.partial_cmp(&left.total).unwrap_or(Ordering::Equal).then_with(|| (self.collate)(&left.label, &right.label))
        });
        rows.truncate(query.limit);
        Ok(Pivot { metric, columns, rows })
    }

    pub fn run_answer(&self, query: &Query, now: u64) -> Result<Value, AppResponse> {
        let run = self.run(query)?;
        let values = |values: &[f64]| query.metrics.iter().zip(values).map(|(key, value)| (key.clone(), number(*value))).collect::<Map<_, _>>();
        let mut answer = json!({
            "generatedAt": iso(now), "query": query.echo(), "matchedFindingCount": run.matched.len(),
            "metricValues": values(&run.totals),
            "groups": run.groups.iter().map(|group| json!({ "key": group.key, "label": group.label, "metricValues": values(&group.values) })).collect::<Vec<_>>(),
        });
        if let Some(pivot) = &run.pivot {
            let rows: Vec<Value> = pivot
                .rows
                .iter()
                .map(|row| {
                    let cells: Map<_, _> = pivot.columns.iter().zip(&row.values).map(|((key, _), value)| (key.clone(), number(*value))).collect();
                    json!({ "key": row.key, "label": row.label, "values": cells, "total": number(row.total) })
                })
                .collect();
            answer["pivot"] = json!({
                "rowField": query.group_by, "columnField": query.pivot_by, "metric": pivot.metric,
                "columns": pivot.columns.iter().map(|(key, label)| json!({ "key": key, "label": label })).collect::<Vec<_>>(),
                "rows": rows,
            });
        }
        Ok(answer)
    }

    /// Các hồ sơ đứng sau một ô của bảng.
    pub fn drill_answer(&self, request: &Drill) -> Value {
        let query = &request.query;
        let in_cell: Vec<&Row> = self
            .matched(query)
            .into_iter()
            .filter(|row| {
                let holds = |key: &str, wanted: &Option<String>| wanted.as_ref().is_none_or(|wanted| self.value(row, key).group_key() == *wanted);
                holds(&query.group_by, &request.row) && query.pivot_by.as_ref().is_none_or(|key| holds(key, &request.column))
            })
            .collect();
        let exposure = |row: &Row| row.exposure_amount.unwrap_or(0.0);
        let mut sorted = in_cell.clone();
        sorted.sort_by(|left, right| {
            exposure(right).partial_cmp(&exposure(left)).unwrap_or(Ordering::Equal).then_with(|| (self.collate)(text(&left.cif), text(&right.cif)))
        });
        let rows: Vec<Value> = sorted
            .into_iter()
            .skip((request.page - 1) * request.page_size)
            .take(request.page_size)
            .map(|row| {
                let mut item = Map::new();
                let mut put = |name: &str, offered_by: Option<&str>, value: Option<Value>| {
                    if let Some(value) = value.filter(|_| offered_by.is_none_or(|key| self.offered(key).is_some())) {
                        item.insert(name.to_string(), value);
                    }
                };
                let words = |value: &Option<String>| value.as_ref().map(|value| json!(value));
                put("findingId", None, Some(json!(row.id)));
                put("cif", Some("dimension.cif"), words(&row.cif));
                put("customerName", Some("dimension.customer"), words(&row.customer_name));
                put("branchCode", None, words(&row.branch_code));
                put("branchName", None, words(&row.branch_name));
                put("department", None, words(&row.department));
                put("officerName", Some("dimension.officer"), words(&row.officer_name));
                put("errorCode", None, words(&row.error_code));
                put("errorTitle", None, words(&row.error_title));
                put("workflowStatusLabel", None, Some(json!(self.status_label(row))));
                put("slaStatusLabel", None, Some(json!(self.sla_label(row))));
                put("deadlineDate", None, words(&row.deadline_date));
                put("exposureAmount", Some("measure.exposure"), row.exposure_amount.map(number));
                put("creditBalance", Some("measure.credit_balance"), row.credit_balance.map(number));
                Value::Object(item)
            })
            .collect();
        let mut answer = json!({ "total": in_cell.len(), "page": request.page, "pageSize": request.page_size, "rows": rows });
        let sample = in_cell.first();
        let mut label = |name: &str, key: Option<&String>, wanted: &Option<String>| {
            if let (Some(row), Some(key), Some(_)) = (sample, key, wanted) {
                answer[name] = json!(self.value_label(key, &self.value(row, key), row));
            }
        };
        label("rowLabel", Some(&query.group_by), &request.row);
        label("columnLabel", query.pivot_by.as_ref(), &request.column);
        answer
    }

    /// Danh mục trường, toán tử và chỉ số người này được dùng.
    pub fn catalog_answer(&self) -> Value {
        let fields: Vec<Value> = self
            .block
            .configuration
            .fields
            .iter()
            .filter(|field| field["isActive"] == true && !self.hidden(field))
            .map(|field| {
                let mut field = field.clone();
                if field["valueType"] != "ENUM" {
                    return field;
                }
                let key = field["key"].as_str().unwrap_or_default().to_string();
                let mut options = Ordered::new();
                for row in &self.rows {
                    let value = self.value(row, &key);
                    *options.entry(value.text(), String::new) = self.value_label(&key, &value, row);
                }
                let mut options = options.items;
                options.sort_by(|left, right| (self.collate)(&left.1, &right.1));
                field["options"] = options.into_iter().map(|(value, label)| json!({ "value": value, "label": label })).collect();
                field
            })
            .collect();
        let metrics: Vec<&Value> = self.block.configuration.metrics.iter().filter(|item| item["isActive"] == true && !self.hidden(item)).collect();
        json!({ "version": "report-keys.v1", "fields": fields, "operators": self.block.operators, "metrics": metrics })
    }
}
