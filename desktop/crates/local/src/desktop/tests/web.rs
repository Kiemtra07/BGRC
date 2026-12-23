//! Bản web giả: đăng nhập hai tài khoản, bản chụp kèm kết quả tính sẵn và các đường ghi có phiên bản.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Json;
use ring::digest::{digest, SHA256};
use serde_json::{json, Value};

use super::{CUSTOMER, EMAIL, OTHER_EMAIL, PASSWORD};
use crate::password::hex;

/// Phần của một hồ sơ mà lệnh ghi đổi được.
#[derive(Clone)]
pub struct Stored {
    pub status: String,
    pub version: u64,
    pub starred: bool,
    pub sub_items: Vec<Value>,
    pub evidences: Vec<Value>,
}

impl Default for Stored {
    fn default() -> Self {
        Self { status: "PENDING".into(), version: 1, starred: false, sub_items: Vec::new(), evidences: Vec::new() }
    }
}

#[derive(Default)]
pub struct Web {
    pub version: AtomicUsize,
    pub snapshots: AtomicUsize,
    pub reads: AtomicUsize,
    pub files: AtomicUsize,
    pub session_revoked: AtomicBool,
    pub evidence_revoked: AtomicBool,
    pub unavailable: AtomicBool,
    pub old_web: AtomicBool,
    pub disabled: AtomicBool,
    /// Bản chụp kèm kết quả tính sẵn.
    pub previews: AtomicBool,
    /// Hồ sơ không sẵn minh chứng nào.
    pub no_evidence: AtomicBool,
    /// Lệnh ghi vẫn chạy nhưng câu trả lời mất dọc đường.
    pub lose_answers: AtomicBool,
    /// Tệp tải lên còn chờ quét.
    pub quarantine: AtomicBool,
    /// Đường thêm mục theo dõi trả 429.
    pub busy_watch: AtomicBool,
    /// Đường tạo chuyên đề bỏ qua mã máy sinh, như bản web cũ.
    pub own_ids: AtomicBool,
    /// Chuyên đề tạo thêm trên web, ngoài `c1`.
    made: Mutex<Vec<Value>>,
    /// Mã chuyên đề người khác đã dùng.
    used_codes: Mutex<Vec<String>>,
    pub snapshot_delay_ms: AtomicU64,
    pub findings: Mutex<HashMap<String, Stored>>,
    /// Lệnh ghi đã thật sự chạy, theo thứ tự.
    pub applied: Mutex<Vec<String>>,
    /// Thân các lời ghi về báo cáo đã nhận: nhật ký xuất và mẫu mới.
    pub received: Mutex<Vec<Value>>,
    /// Bản chụp kèm loại báo cáo, phạm vi và tuyến của hồ sơ mới, để nhập hồ sơ trên máy được.
    pub imports: AtomicBool,
    /// Lệnh ghi và giờ bấm trên máy đi kèm nó.
    pub clicks: Mutex<Vec<(String, String)>>,
    answers: Mutex<HashMap<String, (StatusCode, Value)>>,
}

impl Web {
    pub fn stored(&self, id: &str) -> Stored {
        self.findings.lock().unwrap().get(id).cloned().unwrap_or_default()
    }

    pub fn change(&self, id: &str, change: impl FnOnce(&mut Stored)) {
        change(self.findings.lock().unwrap().entry(id.to_string()).or_default());
    }

    pub fn campaigns(&self) -> Vec<Value> {
        self.made.lock().unwrap().clone()
    }

    pub fn taken(&self, code: &str) {
        self.used_codes.lock().unwrap().push(code.to_lowercase());
    }

    /// Tạo, sửa hoặc xóa chuyên đề. `c1` coi như đã bị người khác sửa trước.
    fn campaign(&self, method: &str, id: Option<&str>, input: &Value) -> Result<(StatusCode, Value), Response> {
        let mut made = self.made.lock().unwrap();
        let Some(id) = id else {
            let code = input["code"].as_str().unwrap_or_default().to_lowercase();
            let used = self.used_codes.lock().unwrap().contains(&code) || made.iter().any(|item| item["code"].as_str().unwrap_or_default().to_lowercase() == code);
            if used {
                return Err(failed(StatusCode::CONFLICT, "CAMPAIGN_CODE_EXISTS"));
            }
            let mut campaign = input.clone();
            if self.own_ids.load(Ordering::SeqCst) || campaign["id"].is_null() {
                campaign["id"] = json!(format!("campaign-web-{}", made.len() + 1));
            }
            (campaign["status"], campaign["version"]) = (json!("DRAFT"), json!(1));
            made.push(campaign.clone());
            return Ok((StatusCode::CREATED, campaign));
        };
        if id == "c1" {
            return Err(failed(StatusCode::CONFLICT, "CAMPAIGN_VERSION_CONFLICT"));
        }
        let at = made.iter().position(|item| item["id"] == id).ok_or_else(|| failed(StatusCode::NOT_FOUND, "CAMPAIGN_NOT_FOUND"))?;
        if method == "DELETE" {
            made.remove(at);
            return Ok((StatusCode::NO_CONTENT, Value::Null));
        }
        if input["expectedVersion"] != made[at]["version"] {
            return Err(failed(StatusCode::CONFLICT, "CAMPAIGN_VERSION_CONFLICT"));
        }
        for (name, value) in input.as_object().into_iter().flatten().filter(|(name, _)| *name != "expectedVersion") {
            made[at][name.as_str()] = value.clone();
        }
        made[at]["version"] = json!(made[at]["version"].as_u64().unwrap_or_default() + 1);
        Ok((StatusCode::OK, made[at].clone()))
    }

    pub fn applied(&self) -> Vec<String> {
        self.applied.lock().unwrap().clone()
    }
}

/// Phần báo cáo của bản chụp, lấy từ tệp chuẩn mà web thật sinh ra.
fn reports() -> Value {
    static BLOCK: OnceLock<Value> = OnceLock::new();
    BLOCK
        .get_or_init(|| {
            let fixture: Value = serde_json::from_str(include_str!("../../../tests/fixtures/so-sanh-bao-cao.json")).unwrap();
            fixture["accounts"][0]["pages"][0]["reports"].clone()
        })
        .clone()
}

fn account(headers: &HeaderMap) -> Option<&'static str> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    if cookie.contains("audit_bgs_session=s1") {
        Some("u1")
    } else {
        cookie.contains("audit_bgs_session=s2").then_some("u2")
    }
}

pub fn failed(status: StatusCode, code: &str) -> Response {
    (status, Json(json!({ "code": code, "detail": "lỗi từ bản web giả" }))).into_response()
}

pub async fn login(Json(form): Json<Value>) -> Response {
    if form["password"] != PASSWORD {
        return failed(StatusCode::UNAUTHORIZED, "INVALID_CREDENTIALS");
    }
    let (token, id, email) = if form["username"] == OTHER_EMAIL { ("s2", "u2", OTHER_EMAIL) } else { ("s1", "u1", EMAIL) };
    let cookie = [(header::SET_COOKIE, format!("audit_bgs_session={token}; Path=/; HttpOnly"))];
    (cookie, Json(json!({ "user": { "id": id, "email": email }, "expiresAt": "2030-01-01T00:00:00Z" }))).into_response()
}

fn detail(web: &Web, user: &str, id: &str) -> Value {
    let stored = web.stored(id);
    let mut evidences = stored.evidences.clone();
    if !web.no_evidence.load(Ordering::SeqCst) {
        let status = if web.evidence_revoked.load(Ordering::SeqCst) { "REVOKED" } else { "AVAILABLE" };
        evidences.insert(0, json!({ "driveFileId": "d1", "status": status }));
    }
    let mark = if user == "u2" { " của người khác" } else { "" };
    json!({
        "id": id, "cif": "10482910", "branchCode": "635", "errorCode": "TD01.01", "workflowStatus": stored.status,
        "customerName": format!("{CUSTOMER} v{}{mark}", web.version.load(Ordering::SeqCst)), "exposureAmount": 10,
        "createdAt": "2026-06-01T00:00:00Z", "version": stored.version, "isSpecialCase": stored.starred, "evidenceRequired": true,
        "evidenceCount": evidences.iter().filter(|item| item["status"] == "AVAILABLE").count(),
        "allowedActions": if stored.status == "PENDING" { json!(["SUBMIT_BRANCH"]) } else { json!([]) },
        "subItems": stored.sub_items, "evidences": evidences, "history": [],
    })
}

fn route_view(id: &str, leader: bool) -> Value {
    let mut steps = vec![json!({ "statusCode": "PENDING", "state": "CURRENT" }), json!({ "statusCode": "SUBMITTED_BRANCH", "state": "UPCOMING" })];
    if leader {
        steps.push(json!({ "statusCode": "SUBMITTED_BRANCH_LEADER", "state": "UPCOMING" }));
    }
    json!({ "findingId": id, "steps": steps })
}

fn preview(id: &str, leader: bool) -> Value {
    let none = json!({ "addSubItem": false, "reviewSubItems": false, "addEvidence": false, "setSpecialCase": false });
    let after = json!({ "findingId": id, "steps": [
        { "statusCode": "PENDING", "state": "DONE" }, { "statusCode": "SUBMITTED_BRANCH", "state": "CURRENT" },
    ] });
    let options = json!([{ "id": "ks1", "fullName": "Kiểm Soát Một" }, { "id": "ks2", "fullName": "Kiểm Soát Hai" }]);
    json!({
        "actions": { "SUBMIT_BRANCH": {
            "finding": { "workflowStatus": "SUBMITTED_BRANCH", "allowedActions": [], "approvalRoute": { "branchControllerUserId": "ks1", "requiresBranchLeaderApproval": leader } },
            "route": after, "can": none,
        } },
        "can": { "addSubItem": true, "reviewSubItems": false, "addEvidence": true, "setSpecialCase": true },
        "submitOptions": { "steps": [{ "stage": "BRANCH_CONTROLLER", "options": options, "suggestedUserId": "ks1" }], "addableSteps": [], "addedStages": [] },
        "nextApprovers": { "stage": "BRANCH_CONTROLLER", "options": options, "suggestedUserId": "ks1", "allowSharedQueue": false },
    })
}

pub async fn snapshot(State(web): State<Arc<Web>>, headers: HeaderMap, Query(query): Query<HashMap<String, String>>) -> Response {
    web.snapshots.fetch_add(1, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(web.snapshot_delay_ms.load(Ordering::SeqCst))).await;
    if web.old_web.load(Ordering::SeqCst) {
        return failed(StatusCode::NOT_FOUND, "NOT_FOUND");
    }
    if web.disabled.load(Ordering::SeqCst) {
        return failed(StatusCode::FORBIDDEN, "USER_DISABLED");
    }
    let Some(user) = account(&headers).filter(|_| !web.session_revoked.load(Ordering::SeqCst)) else {
        return failed(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED");
    };
    // Hai trang, mỗi trang một hồ sơ, để đường ghép trang được chạy thật.
    let second = query.get("after").map(String::as_str) == Some("f1");
    let (rank, id) = if second { (0, "f2") } else { (1, "f1") };
    let finding = detail(&web, user, id);
    let starred = web.stored(id).starred;
    let mut item = json!({ "rank": rank, "detail": finding, "approvalRoute": route_view(id, starred) });
    if web.previews.load(Ordering::SeqCst) && web.stored(id).status == "PENDING" {
        let mut block = preview(id, starred);
        let mut toggled = preview(id, !starred);
        toggled["route"] = route_view(id, !starred);
        block["toggled"] = toggled;
        item["offline"] = block;
    }
    let mut page = json!({
        "schema": 1, "takenAt": "2026-12-23T01:02:03.000Z", "total": 2, "next": if second { Value::Null } else { json!("f1") },
        "items": [item],
    });
    if !second {
        page["me"] = json!({ "user": { "id": user, "email": EMAIL, "fullName": "Cán Bộ Một", "primaryRole": "BRANCH_INPUT", "roles": ["INTERNAL_OFFICER"] } });
        let mut campaigns = vec![json!({ "id": "c1", "code": "CD-01", "name": "Chuyên đề một", "status": "ACTIVE", "version": 3, "branchCodes": ["635"], "reportChannelIds": ["k1"], "members": [{ "userId": "u1" }] })];
        campaigns.extend(web.campaigns());
        page["bootstrap"] = json!({ "channels": [], "campaigns": campaigns, "branches": [], "work": { "actionable": [], "following": [], "accepted": [], "watchTargets": [] } });
        if web.imports.load(Ordering::SeqCst) {
            page["me"]["user"]["isActive"] = json!(true);
            page["me"]["user"]["scopes"] = json!([{ "scopeType": "ALL" }]);
            page["bootstrap"]["channels"] = json!([{
                "id": "k1", "code": "AUDIT", "name": "Audit", "isActive": true, "currentVersionId": "k1-v1",
                "slaConfig": { "defaultDays": 15, "reminderDaysBefore": [3, 1] }, "schemaConfig": { "fields": [] },
            }]);
            page["blankRoutes"] = json!({ "k1": route_view("", false) });
        }
        // Bản web mới gửi kèm danh mục quản trị cho người được cấu hình.
        if web.previews.load(Ordering::SeqCst) {
            page["reports"] = reports();
            page["catalog"] = json!({
                "users": [{ "id": "u1", "fullName": "Cán Bộ Một", "roles": ["INTERNAL_OFFICER"], "isActive": true }],
                "orgUnits": [], "channels": [{ "id": "k1", "name": "Audit", "isActive": true }],
            });
        }
    }
    Json(page).into_response()
}

/// Mọi đường còn lại: đọc một hồ sơ và các lệnh ghi.
pub async fn write(State(web): State<Arc<Web>>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let Some(user) = account(&headers).filter(|_| !web.session_revoked.load(Ordering::SeqCst)) else {
        return failed(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED");
    };
    let parts: Vec<&str> = uri.path().trim_start_matches("/api/v1/").split('/').collect();
    if method == Method::GET {
        return match parts.as_slice() {
            ["findings", id] => Json(detail(&web, user, id)).into_response(),
            ["imports", "findings", batch, "staging"] => Json(json!({ "batch": { "id": batch }, "items": [], "total": 0 })).into_response(),
            // Như web thật: đánh dấu sao thì khách hàng vào Theo dõi, mỗi khách hàng một mục.
            ["workspace", "my-work"] => {
                let target = json!({ "id": "that-watch-targets", "targetKey": "CUSTOMER:635:10482910" });
                Json(json!({ "watchTargets": web.stored("f1").starred.then_some(target).into_iter().collect::<Vec<_>>() })).into_response()
            }
            _ => failed(StatusCode::NOT_FOUND, "NOT_FOUND"),
        };
    }
    let key = headers.get("idempotency-key").and_then(|value| value.to_str().ok()).map(str::to_string);
    if let Some((status, answer)) = key.as_ref().and_then(|key| web.answers.lock().unwrap().get(key).cloned()) {
        return (status, Json(answer)).into_response();
    }
    let input: Value = serde_json::from_slice(&body).unwrap_or_default();
    let stale = |id: &str| input["expectedVersion"].as_u64().is_some_and(|version| version != web.stored(id).version);
    let what = format!("{method} {}", parts.join("/"));
    let (status, answer) = match (method.as_str(), parts.as_slice()) {
        ("POST", ["findings", id, "actions", "submit-branch"]) => {
            if stale(id) || web.stored(id).status != "PENDING" {
                return failed(StatusCode::CONFLICT, "VERSION_CONFLICT");
            }
            if !detail(&web, user, id)["evidences"].as_array().unwrap().iter().any(|item| item["status"] == "AVAILABLE") {
                return failed(StatusCode::UNPROCESSABLE_ENTITY, "EVIDENCE_REQUIRED_FOR_WORKFLOW");
            }
            web.change(id, |stored| (stored.status, stored.version) = ("SUBMITTED_BRANCH".into(), stored.version + 1));
            (StatusCode::OK, detail(&web, user, id))
        }
        ("POST", ["findings", id, "sub-items"]) => {
            if stale(id) {
                return failed(StatusCode::CONFLICT, "VERSION_CONFLICT");
            }
            web.change(id, |stored| {
                let order = stored.sub_items.len() + 1;
                stored.sub_items.push(json!({ "id": format!("sub-that-{order}"), "content": input["content"], "order": order, "status": "OPEN" }));
                stored.version += 1;
            });
            (StatusCode::CREATED, detail(&web, user, id))
        }
        ("PUT", ["findings", id, "special-case"]) => {
            if stale(id) {
                return failed(StatusCode::CONFLICT, "VERSION_CONFLICT");
            }
            for each in ["f1", "f2"] {
                web.change(each, |stored| (stored.starred, stored.version) = (input["isSpecialCase"] == true, stored.version + 1));
            }
            (StatusCode::OK, detail(&web, user, id))
        }
        ("POST", ["findings", id, "evidence", "upload-session"]) => return Json(json!({ "uploadMode": "local", "finding": id })).into_response(),
        ("POST", ["findings", id, "evidence"]) => {
            let text = String::from_utf8_lossy(&body).into_owned();
            let name = text.split("filename=\"").nth(1).and_then(|rest| rest.split('"').next()).unwrap_or_default().to_string();
            let content = text.split("\r\n\r\n").nth(1).and_then(|rest| rest.rsplit_once("\r\n--")).map(|(content, _)| content.to_string()).unwrap_or_default();
            let status = if web.quarantine.load(Ordering::SeqCst) { "QUARANTINED" } else { "AVAILABLE" };
            let evidence = json!({ "driveFileId": "d-moi", "fileName": name, "status": status, "sha256Checksum": hex(digest(&SHA256, content.as_bytes()).as_ref()) });
            web.change(id, |stored| stored.evidences.push(evidence.clone()));
            (StatusCode::OK, evidence)
        }
        ("PUT", ["workspace", "watch-targets" | "accepted"]) if web.busy_watch.load(Ordering::SeqCst) => return failed(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"),
        ("PUT", ["workspace", list @ ("watch-targets" | "accepted")]) => (StatusCode::OK, json!({ "id": format!("that-{list}"), "targetType": input["targetType"] })),
        ("PATCH", ["workspace", "watch-targets", id, "priority"]) => (StatusCode::OK, json!({ "id": id })),
        ("DELETE", ["workspace", ..]) => (StatusCode::NO_CONTENT, Value::Null),
        ("POST", ["admin", "campaigns"]) => match web.campaign("POST", None, &input) {
            Ok(done) => done,
            Err(refused) => return refused,
        },
        ("PATCH" | "DELETE", ["admin", "campaigns", id]) => match web.campaign(method.as_str(), Some(id), &input) {
            Ok(done) => done,
            Err(refused) => return refused,
        },
        ("POST", ["imports", "findings"]) => {
            web.received.lock().unwrap().push(input.clone());
            let findings: Vec<Value> = input["rows"].as_array().into_iter().flatten().enumerate().map(|(at, row)| {
                let mut finding = row.clone();
                finding["id"] = if web.own_ids.load(Ordering::SeqCst) { json!(format!("find-web-{}", at + 1)) } else { input["clientIds"][at].clone() };
                finding
            }).collect();
            (StatusCode::CREATED, json!({ "batchId": "batch-web-1", "findings": findings }))
        }
        ("POST", ["imports", "findings", "stage"]) => (StatusCode::CREATED, json!({ "id": "batch-web-1" })),
        ("POST", ["imports", "findings", _, "commit"]) => (StatusCode::OK, json!({ "remainingRows": 0 })),
        ("POST", ["reports", "exports", "log"]) => {
            web.received.lock().unwrap().push(input.clone());
            (StatusCode::NO_CONTENT, Value::Null)
        }
        ("POST", ["reports", "definitions"]) => {
            web.received.lock().unwrap().push(input.clone());
            (StatusCode::CREATED, input.clone())
        }
        _ => return failed(StatusCode::NOT_FOUND, "NOT_FOUND"),
    };
    if let Some(at) = headers.get("x-client-action-at").and_then(|value| value.to_str().ok()) {
        web.clicks.lock().unwrap().push((what.clone(), at.to_string()));
    }
    web.applied.lock().unwrap().push(what);
    if let Some(key) = key {
        web.answers.lock().unwrap().insert(key, (status, answer.clone()));
    }
    if web.lose_answers.load(Ordering::SeqCst) {
        return failed(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE");
    }
    (status, Json(answer)).into_response()
}
