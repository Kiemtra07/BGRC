//! Áp một thao tác lên bản chụp trên máy. Luật duyệt không viết lại ở đây: web đã tính sẵn hồ sơ và
//! tuyến sau từng lệnh trong phần `offline` của bản chụp. Máy chỉ kiểm phiên bản, vài điều kiện nội
//! dung mà web cũng kiểm, rồi áp kết quả đó.

use std::sync::Arc;

use remote::forward::{problem, AppResponse};
use serde_json::value::RawValue;
use serde_json::{json, Value};

use crate::query::{Entry, Snapshot};
use crate::queue::Op;

mod campaign;
mod import;
#[cfg(test)]
mod import_parity;
mod report;

pub(crate) use import::{business_key, key_of};

/// Những trường một lệnh chuyển bước đổi trên hồ sơ, theo đúng danh sách của web.
const OUTCOME_FIELDS: [&str; 9] = [
    "workflowStatus", "slaStatus", "allowedActions", "approvalRoute", "routeWorkflowType",
    "rejectedFromStage", "rejectionReason", "rejectedByUserName", "rejectedAt",
];
/// Trường của hồ sơ mà hai danh sách "chờ xử lý" và "đang theo dõi" cũng hiện.
const WORK_FIELDS: [&str; 8] = ["resolutionNotes", "isSpecialCase", "version", "updatedAt", "subItems", "quantity", "evidenceCount", "workflowStatus"];
/// Bước nhận hồ sơ theo trạng thái, và trường trong tuyến giữ người nhận của bước đó.
const STAGES: [(&str, &str, &str); 3] = [
    ("SUBMITTED_BRANCH", "BRANCH_CONTROLLER", "branchControllerUserId"),
    ("SUBMITTED_BRANCH_LEADER", "BRANCH_LEADER", "branchLeaderUserId"),
    ("SUBMITTED_INTERNAL", "INTERNAL_APPROVER", "internalApproverUserId"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum List {
    Watch,
    Accepted,
}

impl List {
    fn key(self) -> &'static str {
        match self {
            Self::Watch => "watchTargets",
            Self::Accepted => "accepted",
        }
    }
}

/// Lời ghi mà máy tự làm được khi chưa gửi lên web.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Command { finding: String, name: String },
    AddPoint { finding: String },
    ReviewPoints { finding: String },
    Star { finding: String },
    UploadSession { finding: String },
    Upload { finding: String },
    Revoke { finding: String, evidence: String },
    Watch { list: List },
    Unwatch { list: List, id: String },
    Priority { id: String },
    CreateCampaign,
    UpdateCampaign { id: String },
    DeleteCampaign { id: String },
    SaveReport,
    ImportFindings,
    StageImport,
    CommitImport { batch: String },
}

impl Action {
    pub fn finding(&self) -> Option<&str> {
        match self {
            Self::Command { finding, .. }
            | Self::AddPoint { finding }
            | Self::ReviewPoints { finding }
            | Self::Star { finding }
            | Self::UploadSession { finding }
            | Self::Upload { finding }
            | Self::Revoke { finding, .. } => Some(finding),
            Self::Watch { .. } | Self::Unwatch { .. } | Self::Priority { .. } => None,
            Self::CreateCampaign | Self::UpdateCampaign { .. } | Self::DeleteCampaign { .. } | Self::SaveReport => None,
            Self::ImportFindings | Self::StageImport | Self::CommitImport { .. } => None,
        }
    }

    /// Lô nhập tạm mà thao tác đụng tới.
    pub fn batch(&self) -> Option<&str> {
        match self {
            Self::CommitImport { batch } => Some(batch),
            _ => None,
        }
    }

    /// Chuyên đề đã có mà thao tác đụng tới.
    pub fn campaign(&self) -> Option<&str> {
        match self {
            Self::UpdateCampaign { id } | Self::DeleteCampaign { id } => Some(id),
            _ => None,
        }
    }
}

pub fn classify(method: &str, path: &str) -> Option<Action> {
    let parts: Vec<&str> = path.strip_prefix("/api/v1/")?.split('/').collect();
    let owned = |text: &str| text.to_string();
    Some(match (method, parts.as_slice()) {
        ("POST", ["findings", id, "actions", name]) => Action::Command { finding: owned(id), name: name.to_ascii_uppercase().replace('-', "_") },
        ("POST", ["findings", id, "sub-items"]) => Action::AddPoint { finding: owned(id) },
        ("POST", ["findings", id, "sub-items", "review"]) => Action::ReviewPoints { finding: owned(id) },
        ("PUT", ["findings", id, "special-case"]) => Action::Star { finding: owned(id) },
        ("POST", ["findings", id, "evidence", "upload-session"]) => Action::UploadSession { finding: owned(id) },
        ("POST", ["findings", id, "evidence"]) => Action::Upload { finding: owned(id) },
        ("DELETE", ["findings", id, "evidence", evidence]) => Action::Revoke { finding: owned(id), evidence: owned(evidence) },
        ("PUT", ["workspace", "watch-targets"]) => Action::Watch { list: List::Watch },
        ("PUT", ["workspace", "accepted"]) => Action::Watch { list: List::Accepted },
        ("DELETE", ["workspace", "watch-targets", id]) => Action::Unwatch { list: List::Watch, id: owned(id) },
        ("DELETE", ["workspace", "accepted", id]) => Action::Unwatch { list: List::Accepted, id: owned(id) },
        ("PATCH", ["workspace", "watch-targets", id, "priority"]) => Action::Priority { id: owned(id) },
        ("POST", ["admin", "campaigns"]) => Action::CreateCampaign,
        ("PATCH", ["admin", "campaigns", id]) => Action::UpdateCampaign { id: owned(id) },
        ("DELETE", ["admin", "campaigns", id]) => Action::DeleteCampaign { id: owned(id) },
        ("POST", ["reports", "definitions"]) => Action::SaveReport,
        ("POST", ["imports", "findings"]) => Action::ImportFindings,
        ("POST", ["imports", "findings", "stage"]) => Action::StageImport,
        ("POST", ["imports", "findings", batch, "commit"]) => Action::CommitImport { batch: owned(batch) },
        _ => return None,
    })
}

pub enum Applied {
    /// Đã áp. `data` là bản chụp mới, `answer` là câu trả lời cho giao diện.
    Done { data: Box<Snapshot>, status: u16, answer: Value },
    /// Máy không làm được việc này, hỏi web.
    NotHere,
    /// Từ chối như web sẽ từ chối.
    Refused(AppResponse),
}

fn refused(status: u16, code: &str, title: &str, detail: &str) -> Applied {
    Applied::Refused(problem(status, code, title, detail))
}

fn invalid(detail: &str) -> Applied {
    refused(422, "VALIDATION_ERROR", "Dữ liệu chưa hợp lệ", detail)
}

fn conflict(version: u64) -> Applied {
    let detail = format!("Hồ sơ đã được cập nhật (phiên bản hiện tại {version}). Hãy tải lại rồi thử lại.");
    refused(409, "VERSION_CONFLICT", "Xung đột phiên bản", &detail)
}

/// Độ dài như web đếm (theo đơn vị UTF-16 của JavaScript), sau khi bỏ khoảng trắng hai đầu.
fn length(value: &Value) -> usize {
    value.as_str().map_or(0, |text| text.trim().encode_utf16().count())
}

/// Hai điều kiện nội dung mà máy tự kiểm được, cùng mã và lời với web.
fn lacks_evidence(detail: &Value) -> Option<Applied> {
    let ready = detail["evidences"].as_array().is_some_and(|list| list.iter().any(|item| item["status"] == "AVAILABLE"));
    (detail["evidenceRequired"] != false && !ready).then(|| {
        refused(422, "EVIDENCE_REQUIRED_FOR_WORKFLOW", "Chưa có bằng chứng khả dụng", "Phải tải lên ít nhất một bằng chứng hợp lệ trước khi gửi hoặc phê duyệt hồ sơ.")
    })
}

fn open_points(detail: &Value) -> Option<Applied> {
    let open = detail["subItems"].as_array().is_some_and(|list| list.iter().any(|item| item["status"] != "ACCEPTED"));
    open.then(|| {
        refused(409, "SUB_ITEMS_NOT_ACCEPTED", "Chưa chấp nhận đủ các ý sai sót", "Mọi ý sai sót phải được người duyệt chấp nhận trước khi chuyển tiếp hoặc đóng lỗi. Hãy đánh giá từng ý rồi thử lại.")
    })
}

struct Actor {
    id: Value,
    name: Value,
    role: Value,
}

/// Một hồ sơ mở ra để sửa.
struct Card {
    detail: Value,
    route: Value,
    offline: Value,
}

impl Card {
    fn status(&self) -> String {
        self.detail["workflowStatus"].as_str().unwrap_or_default().to_string()
    }

    fn version(&self) -> u64 {
        self.detail["version"].as_u64().unwrap_or_default()
    }

    fn may(&self, flag: &str) -> bool {
        self.offline["can"][flag] == true
    }

    fn set(&mut self, name: &str, value: Value) {
        if let Some(fields) = self.detail.as_object_mut() {
            if value.is_null() {
                fields.remove(name);
            } else {
                fields.insert(name.to_string(), value);
            }
        }
    }

    fn touch(&mut self, at: &str) {
        let next = self.version() + 1;
        self.set("version", json!(next));
        self.set("updatedAt", json!(at));
    }

    /// Thêm một dòng lịch sử tạm; web ghi dòng thật khi nhận thao tác.
    fn record(&mut self, actor: &Actor, op: &Op, command: &str, from: &str, extra: Value) {
        let mut event = json!({
            "id": format!("evt-cho-{}-{}", op.id, self.detail["id"].as_str().unwrap_or_default()), "findingId": self.detail["id"],
            "command": command, "fromStatus": from, "toStatus": self.detail["workflowStatus"], "actorUserId": actor.id,
            "actorName": actor.name, "actorRole": actor.role, "createdAt": op.created_at,
        });
        if let (Some(event), Some(extra)) = (event.as_object_mut(), extra.as_object()) {
            event.extend(extra.clone());
        }
        if let Some(history) = self.detail["history"].as_array_mut() {
            history.push(event);
        }
    }

    /// Đổi sang khối tính sẵn cho dấu sao ngược lại, và giữ khối cũ để đổi về được.
    fn flip(&mut self) {
        let Some(mut toggled) = self.offline.as_object_mut().and_then(|block| block.remove("toggled")) else { return };
        let mut previous = std::mem::take(&mut self.offline);
        previous["route"] = std::mem::take(&mut self.route);
        if let Some(block) = toggled.as_object_mut() {
            self.route = block.remove("route").unwrap_or_default();
            block.insert("toggled".into(), previous);
        }
        self.offline = toggled;
    }

    /// Tên người nhận, tìm trong các danh sách web đã gửi kèm hồ sơ.
    fn name_of(&self, user: &str) -> Option<String> {
        let steps = ["steps", "addableSteps"].iter().filter_map(|list| self.offline["submitOptions"][*list].as_array()).flatten();
        steps
            .map(|step| &step["options"])
            .chain([&self.offline["nextApprovers"]["options"]])
            .filter_map(Value::as_array)
            .flatten()
            .find(|option| option["id"] == user)
            .and_then(|option| option["fullName"].as_str().map(str::to_string))
    }

    /// Ghi người nhận đã chọn lên tuyến. Trả tên người nhận của bước vừa mở, nếu biết.
    fn choose_recipients(&mut self, body: &Value) -> Option<String> {
        let current = self.status();
        let mut opened = None;
        for (status, stage, field) in STAGES {
            let typed = body["approverSelections"][stage].as_str().or_else(|| body["nextApproverUserId"].as_str().filter(|_| status == current));
            if let Some(user) = typed {
                if !self.detail["approvalRoute"].is_object() {
                    self.set("approvalRoute", json!({ "requiresBranchLeaderApproval": false }));
                }
                self.detail["approvalRoute"][field] = json!(user);
                let name = self.name_of(user);
                for step in self.route["steps"].as_array_mut().into_iter().flatten().filter(|step| step["statusCode"] == status) {
                    step["assigneeName"] = json!(name);
                }
            }
            if status == current {
                opened = self.detail["approvalRoute"][field].as_str().and_then(|user| self.name_of(user));
            }
        }
        opened
    }
}

impl Snapshot {
    fn actor(&self) -> Actor {
        let me: Value = serde_json::from_str(self.me.get()).unwrap_or_default();
        Actor { id: me["user"]["id"].clone(), name: me["user"]["fullName"].clone(), role: me["user"]["primaryRole"].clone() }
    }

    fn card(&self, id: &str) -> Option<Card> {
        let entry = self.entry(id)?;
        Some(Card {
            detail: serde_json::from_str(entry.detail.get()).ok()?,
            route: serde_json::from_str(entry.approval_route.get()).ok()?,
            offline: entry.offline.as_ref().and_then(|block| serde_json::from_str(block.get()).ok()).unwrap_or_default(),
        })
    }

    fn put(&mut self, card: Card) -> Option<()> {
        let at = self.position(card.detail["id"].as_str()?)?;
        let raw = |value: &Value| RawValue::from_string(value.to_string()).ok();
        let detail = raw(&card.detail)?;
        let entry = Entry {
            facts: serde_json::from_str(detail.get()).ok()?,
            approval_route: raw(&card.route)?,
            offline: if card.offline.is_null() { None } else { raw(&card.offline) },
            detail,
        };
        self.entries[at] = Arc::new(entry);
        self.refresh_work(&card.detail);
        Some(())
    }

    fn refresh_work(&mut self, detail: &Value) {
        for name in ["actionable", "following"] {
            let Some(list) = self.bootstrap["work"][name].as_array_mut() else { continue };
            for item in list.iter_mut().filter(|item| item["id"] == detail["id"]) {
                let Some(fields) = item.as_object_mut() else { continue };
                for field in OUTCOME_FIELDS.iter().chain(WORK_FIELDS.iter()) {
                    match detail.get(*field) {
                        Some(value) => fields.insert((*field).to_string(), value.clone()),
                        None => fields.remove(*field),
                    };
                }
            }
            // Không còn lệnh nào để làm thì ra khỏi danh sách chờ xử lý.
            if name == "actionable" {
                list.retain(|item| item["id"] != detail["id"] || item["allowedActions"].as_array().is_some_and(|actions| !actions.is_empty()));
            }
        }
    }

    /// Dòng mô tả một thao tác, để người dùng nhận ra việc của mình trong danh sách chưa gửi.
    pub fn label(&self, action: &Action, body: &Value) -> String {
        let what = match action {
            Action::Command { name, .. } => match name.as_str() {
                "SUBMIT_BRANCH" => "Nộp duyệt",
                "BRANCH_CONTROL_APPROVE" => "Kiểm soát đồng ý",
                "BRANCH_CONTROL_REJECT" => "Kiểm soát chuyển trả",
                "BRANCH_LEADER_APPROVE" => "Lãnh đạo chi nhánh đồng ý",
                "BRANCH_LEADER_REJECT" => "Lãnh đạo chi nhánh chuyển trả",
                "INTERNAL_WAIVE" => "Đóng lỗi",
                "INTERNAL_REJECT" => "Hội sở chuyển trả",
                _ => "Chuyển bước",
            },
            Action::AddPoint { .. } => "Thêm ý sai sót",
            Action::ReviewPoints { .. } => "Đánh giá ý sai sót",
            Action::Star { .. } if body["isSpecialCase"] == true => "Đánh dấu sao",
            Action::Star { .. } => "Bỏ dấu sao",
            Action::Upload { .. } | Action::UploadSession { .. } => "Thêm minh chứng",
            Action::Revoke { .. } => "Thu hồi minh chứng",
            Action::Watch { list: List::Watch } => "Theo dõi",
            Action::Watch { list: List::Accepted } => "Tiếp nhận công việc",
            Action::Unwatch { list: List::Watch, .. } => "Bỏ theo dõi",
            Action::Unwatch { list: List::Accepted, .. } => "Trả công việc",
            Action::Priority { .. } if body["isPriority"] == true => "Đặt ưu tiên theo dõi",
            Action::Priority { .. } => "Bỏ ưu tiên theo dõi",
            Action::CreateCampaign => "Tạo chuyên đề",
            Action::UpdateCampaign { .. } => match body["status"].as_str() {
                Some("ACTIVE") => "Kích hoạt chuyên đề",
                Some("CLOSED") => "Đóng chuyên đề",
                Some("ARCHIVED") => "Lưu trữ chuyên đề",
                _ => "Sửa chuyên đề",
            },
            Action::DeleteCampaign { .. } => "Xóa chuyên đề",
            Action::SaveReport => "Lưu mẫu báo cáo",
            Action::ImportFindings if body["sourceType"] == "WEB_FORM" => "Tạo hồ sơ",
            Action::ImportFindings => "Nhập hồ sơ",
            Action::StageImport => "Nhận lô nhập",
            Action::CommitImport { .. } => "Lưu một đợt của lô nhập",
        };
        let rows = || body["rows"].as_array().map_or(0, Vec::len);
        let file = || body["sourceFileName"].as_str().map(|name| format!("{name}, {} dòng", rows()));
        let named = |item: &Value| item["label"].as_str().map(str::to_string);
        let listed = |list: List, id: &str| self.bootstrap["work"][list.key()].as_array()?.iter().find(|item| item["id"] == id).and_then(named);
        let whom = match action {
            Action::Watch { .. } => self.target(body, "", "").as_ref().and_then(named),
            Action::Unwatch { list, id } => listed(*list, id),
            Action::Priority { id } => listed(List::Watch, id),
            Action::CreateCampaign => body["code"].as_str().map(|code| code.trim().to_string()),
            Action::SaveReport => body["name"].as_str().map(|name| name.trim().to_string()),
            // Tạo tay một hồ sơ thì tên khách hàng dễ nhận ra hơn tên lô.
            Action::ImportFindings if body["sourceType"] == "WEB_FORM" && rows() == 1 => {
                Some([&body["rows"][0]["customerName"], &body["rows"][0]["errorCode"]].iter().filter_map(|value| value.as_str()).collect::<Vec<_>>().join(", "))
            }
            Action::ImportFindings | Action::StageImport => file(),
            Action::CommitImport { batch } => self.imports.iter().find(|item| item["batch"]["id"] == batch.as_str()).and_then(|item| item["batch"]["fileName"].as_str()).map(str::to_string),
            Action::UpdateCampaign { id } | Action::DeleteCampaign { id } => self.campaign_code(id),
            _ => action.finding().and_then(|id| self.card(id)).map(|card| {
                [&card.detail["customerName"], &card.detail["errorCode"]].iter().filter_map(|value| value.as_str()).collect::<Vec<_>>().join(", ")
            }),
        };
        match whom.filter(|whom| !whom.is_empty()) {
            Some(whom) => format!("{what}: {whom}"),
            None => what.to_string(),
        }
    }

    pub fn version(&self, finding: &str) -> Option<u64> {
        self.card(finding).map(|card| card.version())
    }

    pub fn user_id(&self) -> Value {
        self.actor().id
    }

    pub fn may_upload(&self, finding: &str) -> bool {
        self.card(finding).is_some_and(|card| card.may("addEvidence"))
    }

    /// Áp thao tác lên một bản sao. Bản đang giữ không đổi.
    pub fn apply(&self, action: &Action, op: &Op) -> Applied {
        self.run(action, op, true)
    }

    /// Áp lại một thao tác đã nhận lên bản chụp mới. Không kiểm lại điều kiện, web sẽ quyết khi nhận.
    pub fn replay(&self, action: &Action, op: &Op) -> Applied {
        self.run(action, op, false)
    }

    fn run(&self, action: &Action, op: &Op, check: bool) -> Applied {
        let mut next = self.clone();
        let done = match action {
            Action::Command { finding, name } => next.command(finding, name, op, check),
            Action::AddPoint { finding } => next.add_point(finding, op, check),
            Action::ReviewPoints { finding } => next.review_points(finding, op, check),
            Action::Star { finding } => next.star(finding, op, check),
            Action::Upload { finding } => next.add_evidence(finding, op),
            Action::Watch { list } => next.watch(*list, op),
            Action::Unwatch { list, id } => next.unwatch(*list, id),
            Action::Priority { id } => next.prioritize(id, op),
            Action::CreateCampaign => next.create_campaign(op, check),
            Action::UpdateCampaign { id } => next.update_campaign(id, op, check),
            Action::DeleteCampaign { id } => next.delete_campaign(id, check),
            Action::SaveReport => next.save_report(op, check),
            Action::ImportFindings => next.import_findings(op, check),
            Action::StageImport => next.stage_import(op),
            Action::CommitImport { batch } => next.commit_import(batch, op, check),
            Action::UploadSession { .. } | Action::Revoke { .. } => Err(Applied::NotHere),
        };
        match done {
            Ok((status, answer)) => {
                if next.bootstrap["summary"].is_object() {
                    next.bootstrap["summary"] = next.totals();
                }
                Applied::Done { data: Box::new(next), status, answer }
            }
            Err(stopped) => stopped,
        }
    }

    fn command(&mut self, finding: &str, name: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let mut card = self.card(finding).ok_or(Applied::NotHere)?;
        if card.offline.is_null() {
            return Err(Applied::NotHere);
        }
        if check && op.body["expectedVersion"].as_u64() != Some(card.version()) {
            return Err(conflict(card.version()));
        }
        let added = match name {
            "SUBMIT_BRANCH" if op.body["approverSelections"]["BRANCH_LEADER"].is_string() => Some("SUBMIT_BRANCH+THREE_TIER"),
            "SUBMIT_BRANCH" if op.body["approverSelections"]["BRANCH_CONTROLLER"].is_string() => Some("SUBMIT_BRANCH+TWO_TIER"),
            _ => None,
        };
        let actions = &card.offline["actions"];
        let outcome = added.map(|key| &actions[key]).filter(|outcome| outcome.is_object()).unwrap_or(&actions[name]).clone();
        if !outcome.is_object() {
            return Err(Applied::NotHere);
        }
        let (field, least) = match name {
            "SUBMIT_BRANCH" => ("resolutionNotes", 5),
            "BRANCH_CONTROL_REJECT" | "BRANCH_LEADER_REJECT" | "INTERNAL_REJECT" => ("reason", 5),
            "INTERNAL_WAIVE" => ("decisionNumber", 2),
            _ => ("", 0),
        };
        if least > 0 && length(&op.body[field]) < least {
            return Err(invalid(&format!("Nội dung bắt buộc tối thiểu {least} ký tự.")));
        }
        let approves = ["BRANCH_CONTROL_APPROVE", "BRANCH_LEADER_APPROVE", "INTERNAL_WAIVE"].contains(&name);
        if check && (approves || name == "SUBMIT_BRANCH") {
            if let Some(stopped) = lacks_evidence(&card.detail) {
                return Err(stopped);
            }
        }
        if check && approves {
            if let Some(stopped) = open_points(&card.detail) {
                return Err(stopped);
            }
        }

        let actor = self.actor();
        let from = card.status();
        for field in OUTCOME_FIELDS {
            card.set(field, outcome["finding"][field].clone());
        }
        card.touch(&op.created_at);
        card.route = outcome["route"].clone();
        for step in card.route["steps"].as_array_mut().into_iter().flatten().filter(|step| step["statusCode"] == from.as_str() && step["state"] == "DONE") {
            step["completedAt"] = json!(op.created_at);
        }
        let recipient = card.choose_recipients(&op.body).map(|name| format!(" Người nhận: {name}.")).unwrap_or_default();
        let typed = |field: &str, fallback: &str| op.body[field].as_str().filter(|text| !text.is_empty()).unwrap_or(fallback).to_string();
        let event = match name {
            "SUBMIT_BRANCH" => {
                card.set("resolutionNotes", op.body["resolutionNotes"].clone());
                json!({ "notes": format!("{}{recipient}", typed("resolutionNotes", "")) })
            }
            "BRANCH_CONTROL_APPROVE" => json!({ "notes": format!("{}{recipient}", typed("notes", "Kiểm soát chi nhánh đồng ý hồ sơ khắc phục.")) }),
            "BRANCH_LEADER_APPROVE" => json!({ "notes": format!("{}{recipient}", typed("notes", "Lãnh đạo chi nhánh đồng ý chuyển hồ sơ lên Khối Nội Bộ.")) }),
            "INTERNAL_WAIVE" => json!({ "notes": format!("Số công văn chấp thuận bỏ lỗi: {}. {}", typed("decisionNumber", ""), typed("notes", "")) }),
            _ => {
                card.set("rejectionReason", op.body["reason"].clone());
                card.set("rejectedAt", json!(op.created_at));
                json!({ "rejectionReason": op.body["reason"], "rejectedFromStage": card.detail["rejectedFromStage"] })
            }
        };
        card.record(&actor, op, name, &from, event);
        // Kết quả tính sẵn chỉ đúng cho một bước; bước sau chờ bản chụp mới.
        card.offline = json!({ "actions": {}, "can": outcome["can"] });
        let answer = card.detail.clone();
        self.put(card).ok_or(Applied::NotHere)?;
        Ok((200, answer))
    }

    fn add_point(&mut self, finding: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let mut card = self.card(finding).filter(|card| card.may("addSubItem")).ok_or(Applied::NotHere)?;
        if check && op.body["expectedVersion"].as_u64() != Some(card.version()) {
            return Err(conflict(card.version()));
        }
        if !(5..=1000).contains(&length(&op.body["content"])) {
            return Err(invalid("Nội dung ý sai sót phải từ 5 đến 1000 ký tự."));
        }
        let points = card.detail["subItems"].as_array().cloned().unwrap_or_default();
        let order = points.len() + 1;
        let point = json!({
            "id": format!("sub-cho-{}", op.id), "findingId": finding, "content": op.body["content"].as_str().map(str::trim),
            "order": order, "status": "OPEN", "createdAt": op.created_at, "updatedAt": op.created_at,
        });
        card.set("subItems", Value::Array(points.into_iter().chain([point]).collect()));
        card.set("quantity", json!(order));
        card.touch(&op.created_at);
        let answer = card.detail.clone();
        self.put(card).ok_or(Applied::NotHere)?;
        Ok((201, answer))
    }

    fn review_points(&mut self, finding: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let mut card = self.card(finding).filter(|card| card.may("reviewSubItems")).ok_or(Applied::NotHere)?;
        if !(5..=2000).contains(&length(&op.body["reviewNote"])) {
            return Err(invalid("Nhận xét phải từ 5 đến 2000 ký tự."));
        }
        let note = op.body["reviewNote"].as_str().unwrap_or_default().trim().to_string();
        let decisions = op.body["decisions"].as_array().cloned().unwrap_or_default();
        let actor = self.actor();
        let mut points = card.detail["subItems"].as_array().cloned().unwrap_or_default();
        let decided = |point: &Value| decisions.iter().find(|item| item["subItemId"] == point["id"]).map(|item| item["decision"] == "ACCEPT");
        if decisions.len() != points.len() || points.iter().any(|point| decided(point).is_none()) {
            return Err(refused(422, "SUB_ITEM_DECISIONS_INCOMPLETE", "Chưa đánh giá đủ các ý sai sót", "Phải chọn chấp nhận hoặc chuyển trả cho từng ý sai sót trong mã lỗi."));
        }
        if check && decisions.iter().all(|item| item["decision"] == "ACCEPT") {
            if let Some(stopped) = lacks_evidence(&card.detail) {
                return Err(stopped);
            }
        }
        for point in &mut points {
            let status = if decided(point) == Some(true) { "ACCEPTED" } else { "RETURNED" };
            point["status"] = json!(status);
            point["reviewerNote"] = json!(note);
            point["reviewedByUserId"] = actor.id.clone();
            point["reviewedByName"] = actor.name.clone();
            point["reviewedAt"] = json!(op.created_at);
            point["updatedAt"] = json!(op.created_at);
        }
        card.set("subItems", Value::Array(points));
        card.touch(&op.created_at);
        let status = card.status();
        card.record(&actor, op, "REVIEW_SUB_ITEMS", &status, json!({ "notes": note }));
        let answer = card.detail.clone();
        self.put(card).ok_or(Applied::NotHere)?;
        Ok((200, answer))
    }

    /// Dấu sao thuộc về khách hàng trong một chi nhánh, nên đổi mọi hồ sơ của họ có trên máy.
    fn star(&mut self, finding: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let card = self.card(finding).filter(|card| card.may("setSpecialCase")).ok_or(Applied::NotHere)?;
        if check && op.body["expectedVersion"].as_u64() != Some(card.version()) {
            return Err(conflict(card.version()));
        }
        let wanted = op.body["isSpecialCase"].as_bool().ok_or(Applied::NotHere)?;
        let chosen = self.entry(finding).ok_or(Applied::NotHere)?;
        let (cif, branch) = (chosen.facts.cif.clone(), chosen.facts.branch_code.clone());
        let same: Vec<String> = self.entries.iter().filter(|entry| entry.facts.cif == cif && entry.facts.branch_code == branch).map(|entry| entry.facts.id.clone()).collect();
        let cards: Vec<Card> = same.iter().filter_map(|id| self.card(id)).collect();
        if cards.iter().any(|card| !["PENDING", "REJECTED"].contains(&card.status().as_str())) {
            return Err(refused(409, "SPECIAL_CASE_LOCKED_AFTER_SUBMISSION", "Dấu sao đã khóa", "Chỉ đánh dấu trường hợp đặc biệt khi hồ sơ đang chờ khắc phục hoặc đã bị trả về."));
        }
        let actor = self.actor();
        let notes = if wanted {
            "Đánh dấu khách hàng là trường hợp đặc biệt: bổ sung bước Lãnh đạo chi nhánh phê duyệt bắt buộc trước khi lên Hội sở."
        } else {
            "Bỏ đánh dấu khách hàng là trường hợp đặc biệt: Kiểm soát chi nhánh chuyển thẳng lên Hội sở."
        };
        for mut card in cards {
            if (card.detail["isSpecialCase"] == true) != wanted {
                card.flip();
            }
            card.set("isSpecialCase", json!(wanted));
            card.touch(&op.created_at);
            let status = card.status();
            card.record(&actor, op, "SET_SPECIAL_CASE", &status, json!({ "notes": notes }));
            self.put(card).ok_or(Applied::NotHere)?;
        }
        let answer = self.card(finding).ok_or(Applied::NotHere)?.detail;
        // Web tự thêm khách hàng vừa đánh dấu vào danh sách Theo dõi của người bấm.
        if wanted {
            let customer = json!({ "targetType": "CUSTOMER", "branchCode": answer["branchCode"], "cif": answer["cif"] });
            if let Some(target) = self.target(&customer, &format!("wt-sao-{}", op.id), &op.created_at) {
                let _ = self.add_target(List::Watch, target);
            }
        }
        Ok((200, answer))
    }

    fn add_evidence(&mut self, finding: &str, op: &Op) -> Result<(u16, Value), Applied> {
        let file = op.file.as_ref().ok_or(Applied::NotHere)?;
        let mut card = self.card(finding).filter(|card| card.may("addEvidence")).ok_or(Applied::NotHere)?;
        let actor = self.actor();
        let evidence = json!({
            "id": format!("evi-cho-{}", op.id), "findingId": finding, "fileName": file.name, "fileSize": file.size, "mimeType": file.mime,
            "driveFileId": format!("cho-{}", op.id), "driveUrl": format!("/api/v1/evidence/cho-{}/content", op.id), "sha256Checksum": file.sha256,
            "status": "AVAILABLE", "uploadedByUserId": actor.id, "uploadedByName": actor.name, "uploadedByRole": actor.role,
            "versionNumber": 1, "createdAt": op.created_at, "updatedAt": op.created_at, "notes": "Chưa gửi lên web.",
        });
        let mut list = card.detail["evidences"].as_array().cloned().unwrap_or_default();
        list.push(evidence.clone());
        let ready = list.iter().filter(|item| item["status"] == "AVAILABLE").count();
        card.set("evidences", Value::Array(list));
        card.set("evidenceCount", json!(ready));
        self.put(card).ok_or(Applied::NotHere)?;
        Ok((200, evidence))
    }

    fn work(&mut self, list: List) -> Result<&mut Vec<Value>, Applied> {
        self.bootstrap["work"][list.key()].as_array_mut().ok_or(Applied::NotHere)
    }

    /// Một mục theo dõi hoặc tiếp nhận, dựng từ các hồ sơ có trên máy. `None` khi không có hồ sơ nào khớp.
    fn target(&self, wanted_fields: &Value, id: &str, at: &str) -> Option<Value> {
        let wanted = |name: &str| wanted_fields[name].as_str().unwrap_or_default();
        let kind = wanted("targetType");
        let matches: Vec<Value> = self
            .entries
            .iter()
            .filter(|entry| match kind {
                "CLUSTER" => entry.facts.cluster_name.as_deref() == Some(wanted("clusterName")),
                "BRANCH" => entry.facts.branch_code.as_deref() == Some(wanted("branchCode")),
                "CUSTOMER" => entry.facts.branch_code.as_deref() == Some(wanted("branchCode")) && entry.facts.cif.as_deref() == Some(wanted("cif")),
                _ => false,
            })
            .filter_map(|entry| serde_json::from_str(entry.detail.get()).ok())
            .collect();
        let first = matches.first()?;
        let key = match kind {
            "CLUSTER" => format!("CLUSTER:{}", wanted("clusterName")),
            "BRANCH" => format!("BRANCH:{}", wanted("branchCode")),
            _ => format!("CUSTOMER:{}:{}", wanted("branchCode"), wanted("cif")),
        };
        let text = |name: &str| first[name].as_str().unwrap_or_default();
        let mut target = json!({
            "id": id, "targetType": kind, "targetKey": key,
            "label": match kind { "CLUSTER" => text("clusterName").to_string(), "BRANCH" => format!("{} · {}", text("branchCode"), text("branchName")), _ => text("customerName").to_string() },
            "clusterName": first["clusterName"], "representativeFindingId": first["id"], "channelId": first["channelId"],
            "matchedFindingCount": matches.len(), "createdAt": at, "isPriority": false,
        });
        if kind != "CLUSTER" {
            (target["branchCode"], target["branchName"]) = (first["branchCode"].clone(), first["branchName"].clone());
        }
        if kind == "CUSTOMER" {
            (target["cif"], target["customerName"]) = (first["cif"].clone(), first["customerName"].clone());
        }
        Some(target)
    }

    /// Thêm vào danh sách; đã có cùng đối tượng thì trả mục đang có.
    fn add_target(&mut self, list: List, target: Value) -> Result<Value, Applied> {
        let items = self.work(list)?;
        if let Some(existing) = items.iter().find(|item| item["targetKey"] == target["targetKey"]) {
            return Ok(existing.clone());
        }
        let at = items.iter().take_while(|item| item["isPriority"] == true).count();
        items.insert(at, target.clone());
        Ok(target)
    }

    fn watch(&mut self, list: List, op: &Op) -> Result<(u16, Value), Applied> {
        let target = self.target(&op.body, &format!("wt-cho-{}", op.id), &op.created_at).ok_or(Applied::NotHere)?;
        Ok((200, self.add_target(list, target)?))
    }

    fn unwatch(&mut self, list: List, id: &str) -> Result<(u16, Value), Applied> {
        let items = self.work(list)?;
        let at = items.iter().position(|item| item["id"] == id).ok_or(Applied::NotHere)?;
        items.remove(at);
        Ok((204, Value::Null))
    }

    fn prioritize(&mut self, id: &str, op: &Op) -> Result<(u16, Value), Applied> {
        let items = self.work(List::Watch)?;
        let wanted = op.body["isPriority"] == true;
        let target = items.iter_mut().find(|item| item["id"] == id).ok_or(Applied::NotHere)?;
        target["isPriority"] = json!(wanted);
        target["prioritizedAt"] = if wanted { json!(op.created_at) } else { Value::Null };
        let answer = target.clone();
        // Ưu tiên đứng trước, mới đặt đứng đầu; phần còn lại giữ thứ tự web đã xếp.
        items.sort_by(|left, right| {
            let rank = |item: &Value| item["isPriority"] != true;
            let since = |item: &Value| if item["isPriority"] == true { item["prioritizedAt"].as_str().unwrap_or_default().to_string() } else { String::new() };
            rank(left).cmp(&rank(right)).then_with(|| since(right).cmp(&since(left)))
        });
        Ok((200, answer))
    }
}

#[cfg(test)]
mod parity;
