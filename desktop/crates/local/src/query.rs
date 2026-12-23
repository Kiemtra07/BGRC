//! Đường đọc chạy trên máy, chuyển từ `finding-query.ts`, `dashboard-summary.ts` và `customers.ts`.
//! Quyền và phạm vi đã được web áp khi tạo bản chụp, nên ở đây chỉ còn lọc, phân trang và cộng số.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use percent_encoding::percent_decode_str;
use remote::forward::{problem, AppResponse};
use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::{json, Map, Value};

use crate::apply::business_key;

/// Phiên bản cấu trúc bản chụp mà ứng dụng này đọc được.
const SCHEMA: u32 = 1;

#[derive(Deserialize)]
struct Page {
    schema: u32,
    #[serde(rename = "takenAt")]
    taken_at: String,
    items: Vec<Item>,
    me: Option<Box<RawValue>>,
    bootstrap: Option<Value>,
    /// Người dùng, đơn vị, loại báo cáo cho trang cấu hình. Chỉ người được cấu hình mới có.
    catalog: Option<Value>,
    /// Cấu hình trường, nhãn và mẫu đã lưu để chạy báo cáo trên máy.
    reports: Option<Value>,
    /// Tuyến duyệt của hồ sơ mới theo loại báo cáo, cho hồ sơ nhập trên máy.
    #[serde(rename = "blankRoutes")]
    blank_routes: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    rank: u64,
    detail: Box<RawValue>,
    approval_route: Box<RawValue>,
    /// Kết quả tính sẵn cho thao tác làm trên máy. Bản web cũ không gửi phần này.
    offline: Option<Box<RawValue>>,
}

/// Các trường của hồ sơ mà bộ lọc và thẻ số cần tới. Phần còn lại giữ nguyên chữ như web đã gửi.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Facts {
    pub(crate) id: String,
    pub(crate) cif: Option<String>,
    customer_name: Option<String>,
    pub(crate) cluster_name: Option<String>,
    pub(crate) branch_code: Option<String>,
    branch_name: Option<String>,
    department: Option<String>,
    channel_id: Option<String>,
    channel_code: Option<String>,
    pub(crate) campaign_id: Option<String>,
    workflow_status: Option<String>,
    sla_status: Option<String>,
    is_overdue: Option<bool>,
    is_special_case: Option<bool>,
    error_code: Option<String>,
    error_group: Option<String>,
    officer_name: Option<String>,
    risk_level: Option<String>,
    business_line: Option<String>,
    decision_no: Option<String>,
    evidence_count: Option<f64>,
    exposure_amount: Option<f64>,
    audit_date: Option<String>,
    created_at: Option<String>,
    #[serde(default)]
    evidences: Vec<EvidenceFacts>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EvidenceFacts {
    drive_file_id: Option<String>,
    status: Option<String>,
}

pub(crate) struct Entry {
    pub(crate) facts: Facts,
    pub(crate) detail: Box<RawValue>,
    pub(crate) approval_route: Box<RawValue>,
    pub(crate) offline: Option<Box<RawValue>>,
}

impl Facts {
    pub(crate) fn business_key(&self) -> String {
        business_key([&self.channel_id, &self.campaign_id, &self.branch_code, &self.cif, &self.error_code, &self.decision_no].map(text))
    }

    fn amount(&self) -> f64 {
        self.exposure_amount.unwrap_or(0.0)
    }

    fn resolved(&self) -> bool {
        is(&self.workflow_status, "WAIVED_RESOLVED")
    }

    fn overdue(&self) -> bool {
        self.is_overdue.unwrap_or(false)
    }

    /// Ngày kiểm toán, chưa có thì lấy ngày tạo.
    fn date(&self) -> &str {
        self.audit_date.as_deref().filter(|date| !date.is_empty()).unwrap_or_else(|| {
            let created = text(&self.created_at);
            created.get(..10).unwrap_or(created)
        })
    }

    fn matches(&self, params: &Params) -> bool {
        let equals = |name: &str, value: &Option<String>| params.get(name).is_none_or(|wanted| text(value) == wanted);
        let channel = params.get("channelId").is_none_or(|wanted| is(&self.channel_id, wanted) || is(&self.channel_code, wanted));
        let sla = params.get("slaStatus").is_none_or(|wanted| {
            if wanted == "OVERDUE" {
                self.overdue() || is(&self.sla_status, "OVERDUE")
            } else {
                !self.overdue() && is(&self.sla_status, wanted)
            }
        });
        let evidence = match params.get("hasEvidence") {
            Some("YES") => self.evidence_count.unwrap_or(0.0) > 0.0,
            Some("NO") => self.evidence_count.unwrap_or(0.0) <= 0.0,
            _ => true,
        };
        let search = params.get("search").is_none_or(|wanted| {
            let wanted = wanted.to_lowercase();
            // Giống web: CIF so đúng chữ, các trường còn lại không phân biệt hoa thường.
            text(&self.cif).contains(&wanted)
                || [&self.customer_name, &self.error_code, &self.branch_name, &self.cluster_name]
                    .iter()
                    .any(|value| text(value).to_lowercase().contains(&wanted))
        });
        channel
            && sla
            && evidence
            && search
            && equals("campaignId", &self.campaign_id)
            && equals("workflowStatus", &self.workflow_status)
            && equals("branchCode", &self.branch_code)
            && equals("department", &self.department)
            && equals("clusterName", &self.cluster_name)
            && equals("errorCode", &self.error_code)
            && equals("errorGroup", &self.error_group)
            && equals("officerName", &self.officer_name)
            && equals("riskLevel", &self.risk_level)
            && equals("businessLine", &self.business_line)
            && (params.get("unresolvedOnly") != Some("true") || !self.resolved())
            && (params.get("specialOnly") != Some("true") || self.is_special_case.unwrap_or(false))
            && params.get("dateFrom").is_none_or(|from| self.date() >= from)
            && params.get("dateTo").is_none_or(|to| self.date() <= to)
    }
}

fn text(value: &Option<String>) -> &str {
    value.as_deref().unwrap_or_default()
}

fn is(value: &Option<String>, wanted: &str) -> bool {
    value.as_deref() == Some(wanted)
}

/// Tham số trên địa chỉ. Tham số rỗng coi như không có, giống web.
struct Params(HashMap<String, String>);

impl Params {
    fn parse(query: &str) -> Self {
        Self(url::form_urlencoded::parse(query.as_bytes()).into_owned().collect())
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(String::as_str).filter(|value| !value.is_empty())
    }

    /// Số trang hoặc cỡ trang. `None` khi giá trị không hợp lệ, để web trả lời lỗi của nó.
    fn number(&self, name: &str, default: usize, max: usize) -> Option<usize> {
        match self.0.get(name) {
            None => Some(default),
            Some(value) => value.parse().ok().filter(|number| (1..=max).contains(number)),
        }
    }
}

/// Thao tác trên máy tạo bản mới của bản chụp; hồ sơ không đổi thì dùng chung.
#[derive(Clone)]
pub struct Snapshot {
    taken_at: String,
    pub(crate) me: Box<RawValue>,
    pub(crate) bootstrap: Value,
    pub(crate) catalog: Option<Arc<Value>>,
    pub(crate) reports: Option<Arc<Value>>,
    pub(crate) blank_routes: Option<Arc<Value>>,
    /// Lô nhập tạm làm trên máy. Bản chụp web không có phần này.
    pub(crate) imports: Arc<Vec<Value>>,
    pub(crate) entries: Vec<Arc<Entry>>,
    by_id: Arc<HashMap<String, usize>>,
}

impl Snapshot {
    /// Ghép các trang bản chụp, xếp lại theo thứ tự danh sách của web.
    pub fn from_pages(pages: &[Vec<u8>]) -> Result<Self, String> {
        let damaged = |_| "Bản chụp dữ liệu không đọc được.".to_string();
        let mut head = None;
        let mut catalog = None;
        let mut reports = None;
        let mut blank_routes = None;
        let mut taken_at = String::new();
        let mut items = Vec::new();
        for (index, bytes) in pages.iter().enumerate() {
            let page: Page = serde_json::from_slice(bytes).map_err(damaged)?;
            if page.schema != SCHEMA {
                return Err("Bản web đã đổi cấu trúc dữ liệu. Cần cập nhật ứng dụng.".to_string());
            }
            if index == 0 {
                taken_at = page.taken_at;
                head = page.me.zip(page.bootstrap);
                catalog = page.catalog.map(Arc::new);
                reports = page.reports.map(Arc::new);
                blank_routes = page.blank_routes.map(Arc::new);
            }
            items.extend(page.items);
        }
        let (me, bootstrap) = head.ok_or_else(|| "Bản chụp thiếu phần đầu.".to_string())?;
        items.sort_by_key(|item| item.rank);
        let entries = items
            .into_iter()
            .map(|item| Ok(Arc::new(Entry { facts: serde_json::from_str(item.detail.get())?, detail: item.detail, approval_route: item.approval_route, offline: item.offline })))
            .collect::<Result<Vec<_>, serde_json::Error>>()
            .map_err(damaged)?;
        let by_id = Arc::new(entries.iter().enumerate().map(|(at, entry)| (entry.facts.id.clone(), at)).collect());
        Ok(Self { taken_at, me, bootstrap, catalog, reports, blank_routes, imports: Arc::default(), entries, by_id })
    }

    /// Thêm hồ sơ mới lên đầu danh sách, đúng thứ tự web xếp.
    pub(crate) fn prepend(&mut self, mut added: Vec<Arc<Entry>>) {
        added.append(&mut self.entries);
        self.entries = added;
        self.by_id = Arc::new(self.entries.iter().enumerate().map(|(at, entry)| (entry.facts.id.clone(), at)).collect());
    }

    /// Giờ web lập bản chụp.
    pub fn taken_at(&self) -> &str {
        &self.taken_at
    }

    pub fn total(&self) -> usize {
        self.entries.len()
    }

    /// Tệp này có còn là minh chứng dùng được của một hồ sơ trong phạm vi không. Web chỉ cho xem tệp đã duyệt xong.
    pub fn has_evidence_file(&self, drive_file_id: &str) -> bool {
        self.entries.iter().any(|entry| {
            entry.facts.evidences.iter().any(|evidence| is(&evidence.drive_file_id, drive_file_id) && is(&evidence.status, "AVAILABLE"))
        })
    }

    /// Câu trả lời cho một lời gọi GET. `None` khi dữ liệu trên máy không trả lời được, để hỏi web.
    pub fn answer(&self, path_and_query: &str) -> Option<AppResponse> {
        let (path, query) = path_and_query.split_once('?').unwrap_or((path_and_query, ""));
        let parts: Vec<String> = path.strip_prefix("/api/v1/")?.split('/').map(|part| percent_decode_str(part).decode_utf8_lossy().into_owned()).collect();
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        let params = Params::parse(query);
        let from_bootstrap = |name: &str| self.bootstrap.get(name).map(reply);
        match parts.as_slice() {
            ["me"] => Some(raw_reply(&self.me)),
            ["bootstrap"] => Some(reply(&self.bootstrap)),
            ["campaigns"] => from_bootstrap("campaigns"),
            ["admin", "bootstrap"] => self.catalog.as_deref().map(reply),
            ["channels", "active"] => from_bootstrap("channels"),
            ["org-units", "branches"] => from_bootstrap("branches"),
            ["workspace", "my-work"] => from_bootstrap("work"),
            ["dashboards", "summary"] => Some(reply(&self.summary(&params))),
            ["findings"] => self.list(&params),
            ["findings", id] => Some(raw_reply(&self.entry(id)?.detail)),
            ["findings", id, "approval-route"] => Some(raw_reply(&self.entry(id)?.approval_route)),
            ["findings", id, "next-approvers"] => self.preview(id, "nextApprovers", json!({ "options": [], "allowSharedQueue": false })),
            ["findings", id, "submit-route-options"] => self.preview(id, "submitOptions", json!({ "steps": [], "addableSteps": [], "addedStages": [] })),
            ["customers", cif, "case"] => self.customer_case(cif, &params),
            ["imports", "findings", batch, "staging"] => self.staging(batch),
            _ => None,
        }
    }

    pub(crate) fn position(&self, id: &str) -> Option<usize> {
        self.by_id.get(id).copied()
    }

    pub(crate) fn entry(&self, id: &str) -> Option<&Entry> {
        self.position(id).map(|at| &*self.entries[at])
    }

    /// Một mục của phần tính sẵn. `None` khi bản web không gửi phần đó, để hỏi web.
    fn preview(&self, id: &str, name: &str, empty: Value) -> Option<AppResponse> {
        let offline: Value = serde_json::from_str(self.entry(id)?.offline.as_ref()?.get()).ok()?;
        Some(reply(offline.get(name).unwrap_or(&empty)))
    }

    /// Thẻ số khi không lọc gì, để phần khởi động khớp với dữ liệu đã đổi.
    pub(crate) fn totals(&self) -> Value {
        self.summary(&Params::parse(""))
    }

    fn filtered<'a>(&'a self, params: &'a Params) -> impl Iterator<Item = &'a Entry> {
        self.entries.iter().map(|entry| &**entry).filter(move |entry| entry.facts.matches(params))
    }

    fn list(&self, params: &Params) -> Option<AppResponse> {
        // Con trỏ chỉ có ở đường đọc SQL của web.
        if params.get("cursor").is_some() {
            return None;
        }
        let page = params.number("page", 1, usize::MAX)?;
        let limit = params.number("limit", 20, 100)?;
        let offset = (page - 1).saturating_mul(limit);
        let matched: Vec<&Entry> = self.filtered(params).collect();
        let items = matched
            .iter()
            .skip(offset)
            .take(limit)
            .map(|entry| {
                // Phần tử danh sách là hồ sơ bỏ minh chứng và lịch sử.
                let mut item: Value = serde_json::from_str(entry.detail.get()).ok()?;
                let fields = item.as_object_mut()?;
                fields.remove("evidences");
                fields.remove("history");
                Some(item)
            })
            .collect::<Option<Vec<_>>>()?;
        let has_more = offset.saturating_add(items.len()) < matched.len();
        Some(reply(&json!({ "items": items, "total": matched.len(), "page": page, "limit": limit, "hasMore": has_more })))
    }

    fn summary(&self, params: &Params) -> Value {
        let scoped: Vec<&Facts> = self.filtered(params).map(|entry| &entry.facts).collect();
        let count = |wanted: &dyn Fn(&Facts) -> bool| scoped.iter().filter(|facts| wanted(facts)).count();
        let resolved = count(&|facts| facts.resolved());
        let total_exposure: f64 = scoped.iter().map(|facts| facts.amount()).sum();
        let resolved_exposure: f64 = scoped.iter().filter(|facts| facts.resolved()).map(|facts| facts.amount()).sum();
        let rate = if scoped.is_empty() { 0.0 } else { (resolved as f64 / scoped.len() as f64 * 100.0).round() };
        json!({
            "totalFindings": scoped.len(),
            "activeFindings": scoped.len() - resolved,
            "pendingRemediation": count(&|facts| is(&facts.workflow_status, "PENDING")),
            "submittedBranch": count(&|facts| is(&facts.workflow_status, "SUBMITTED_BRANCH")),
            "submittedInternal": count(&|facts| is(&facts.workflow_status, "SUBMITTED_INTERNAL")),
            "rejected": count(&|facts| is(&facts.workflow_status, "REJECTED")),
            "waivedResolved": resolved,
            "onTrackCount": count(&|facts| is(&facts.sla_status, "ON_TRACK")),
            "dueSoonCount": count(&|facts| is(&facts.sla_status, "DUE_SOON")),
            "overdueCount": count(&|facts| facts.overdue() || is(&facts.sla_status, "OVERDUE")),
            "totalExposureAmount": number(total_exposure),
            "resolvedExposureAmount": number(resolved_exposure),
            "remediationRatePercent": number(rate),
        })
    }

    fn customer_case(&self, cif: &str, params: &Params) -> Option<AppResponse> {
        let accessible: Vec<&Entry> = self.entries.iter().map(|entry| &**entry).filter(|entry| is(&entry.facts.cif, cif)).collect();
        let branch = params.get("branchCode");
        if branch.is_none() && accessible.iter().map(|entry| text(&entry.facts.branch_code)).collect::<HashSet<_>>().len() > 1 {
            return Some(problem(409, "CUSTOMER_CASE_AMBIGUOUS", "CIF tồn tại tại nhiều chi nhánh", "Hãy truyền branchCode để xác định đúng hồ sơ khách hàng, tránh gộp sai dữ liệu giữa các chi nhánh."));
        }
        let mut chosen: Vec<&Entry> = accessible.into_iter().filter(|entry| branch.is_none_or(|code| is(&entry.facts.branch_code, code))).collect();
        // `localeCompare` trên mã lỗi: không tách hoa thường trước.
        chosen.sort_by_cached_key(|entry| text(&entry.facts.error_code).to_lowercase());
        let findings = chosen.iter().map(|entry| serde_json::from_str::<Value>(entry.detail.get()).ok()).collect::<Option<Vec<_>>>()?;
        let first = findings.first()?;
        let mut case = Map::new();
        for name in ["cif", "customerName", "clusterName", "branchCode", "branchName", "department", "officerName", "deptHeadName", "creditBalance"] {
            if let Some(value) = first.get(name) {
                case.insert(name.to_string(), value.clone());
            }
        }
        case.insert("totalExposureAmount".into(), number(chosen.iter().map(|entry| entry.facts.amount()).sum()));
        case.insert("totalFindings".into(), json!(chosen.len()));
        case.insert("openFindings".into(), json!(chosen.iter().filter(|entry| !entry.facts.resolved()).count()));
        case.insert("findings".into(), Value::Array(findings));
        Some(reply(&Value::Object(case)))
    }
}

/// Số viết như JavaScript: không có phần lẻ thì là số nguyên.
pub(crate) fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9e15 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

fn json_bytes(body: Vec<u8>) -> AppResponse {
    AppResponse {
        status: 200,
        headers: vec![("content-type".into(), "application/json; charset=utf-8".into()), ("cache-control".into(), "no-store".into())],
        body,
    }
}

pub(crate) fn reply(value: &Value) -> AppResponse {
    json_bytes(value.to_string().into_bytes())
}

fn raw_reply(value: &RawValue) -> AppResponse {
    json_bytes(value.get().as_bytes().to_vec())
}
