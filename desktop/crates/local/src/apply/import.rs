//! Nhập hồ sơ trên máy, chuyển từ `routes/imports.ts`, `finding-support.ts`, `scope-predicate.ts`,
//! `sla-worker.ts` và `staged-import-commit.ts`. Web kiểm lại tất cả khi nhận; dòng trùng với hồ sơ
//! ngoài phạm vi trên máy thì chỉ web thấy.

use std::collections::HashSet;
use std::sync::Arc;

use remote::forward::{problem, AppResponse};
use serde_json::value::RawValue;
use serde_json::{json, Map, Value};

use super::{refused, Action, Applied};
use crate::import::{self, schema};
use crate::query::{reply, Entry, Snapshot};
use crate::queue::Op;
use crate::time;

const IMPORTERS: [&str; 3] = ["ADMIN", "SUPERVISOR", "INTERNAL_OFFICER"];
/// Chuyên đề web gán cho dòng không ghi chuyên đề.
const DEFAULT_CAMPAIGN: &str = "campaign-regular-2026";
/// Trường web chép nguyên sang hồ sơ khi dòng nhập có.
const COPIED: [&str; 12] = [
    "department", "decisionNo", "auditDate", "loanPurpose", "officerName", "deptHeadName",
    "sourceRecordCode", "businessLine", "riskLevel", "penaltyProposalCode", "referenceDocument", "exposureAmount",
];

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn listed(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn forbidden(code: &str, title: &str, detail: &str) -> Applied {
    refused(403, code, title, detail)
}

/// Lỗi của zod, kèm danh sách trường sai như web gửi.
fn rejected(issues: Vec<schema::Issue>) -> Applied {
    let mut response = problem(422, "VALIDATION_ERROR", "Dữ liệu không hợp lệ", "Yêu cầu chứa dữ liệu thiếu hoặc sai định dạng.");
    let params: Vec<Value> = issues
        .iter()
        .map(|issue| {
            let name = if issue.path.is_empty() { "body".to_string() } else { issue.path.join(".") };
            json!({ "name": name, "reason": issue.message })
        })
        .collect();
    if let Ok(mut body) = serde_json::from_slice::<Value>(&response.body) {
        body["invalidParams"] = Value::Array(params);
        response.body = body.to_string().into_bytes();
    }
    Applied::Refused(response)
}

/// Khóa nghiệp vụ của một hồ sơ, như `buildFindingBusinessKey`.
pub(crate) fn business_key([channel, campaign, branch, cif, code, decision]: [&str; 6]) -> String {
    let compact = |value: &str| value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut branch = compact(branch);
    let mut letters = branch.chars();
    if letters.next().is_some_and(|c| c.is_ascii_alphabetic()) && letters.next().is_some_and(|c| c.is_ascii_digit()) {
        branch.remove(0);
    }
    [compact(channel), compact(campaign), branch, compact(cif).replace(' ', ""), compact(code).to_uppercase(), compact(decision)].join("|")
}

pub(crate) fn key_of(row: &Value) -> String {
    business_key([text(&row["channelId"]), text(&row["campaignId"]), text(&row["branchCode"]), text(&row["cif"]), text(&row["errorCode"]), text(&row["decisionNo"])])
}

fn day_of(value: &str) -> i64 {
    let mut parts = value.split('-').map(|part| part.parse::<u64>().unwrap_or(0));
    let mut next = || parts.next().unwrap_or(0);
    time::days(next(), next(), next())
}

fn written(day: i64) -> String {
    let (year, month, day) = time::civil_signed(day);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Ngày hôm nay theo giờ Việt Nam, nơi web tính hạn: từ 17 giờ UTC là sang ngày sau.
fn business_today(at: &str) -> i64 {
    let hour: u32 = at.get(11..13).and_then(|hour| hour.parse().ok()).unwrap_or(0);
    day_of(at.get(..10).unwrap_or_default()) + i64::from(hour >= 17)
}

/// Lịch tính hạn của một loại báo cáo.
struct Calendar<'a> {
    business_only: bool,
    holidays: HashSet<&'a str>,
}

impl Calendar<'_> {
    fn works(&self, day: i64) -> bool {
        // 0 là Chủ nhật, 6 là thứ Bảy.
        let weekday = (day + 4).rem_euclid(7);
        weekday != 0 && weekday != 6 && !self.holidays.contains(written(day).as_str())
    }

    fn add(&self, mut day: i64, mut days: i64) -> i64 {
        if !self.business_only {
            return day + days;
        }
        while days > 0 {
            day += 1;
            days -= i64::from(self.works(day));
        }
        day
    }

    fn remaining(&self, mut deadline: i64, today: i64) -> i64 {
        if !self.business_only {
            return deadline - today;
        }
        while !self.works(deadline) {
            deadline += 1;
        }
        let step = if deadline > today { 1 } else { -1 };
        let (mut day, mut count) = (today, 0);
        while day != deadline {
            day += step;
            count += if self.works(day) { step } else { 0 };
        }
        count
    }
}

/// So chữ phạm vi như web: cắt khoảng trắng rồi hạ chữ.
fn folded(value: &Value) -> Option<String> {
    value.as_str().map(|value| value.trim().to_lowercase())
}

fn either<'a>(first: &'a Value, second: &'a Value) -> &'a Value {
    if first.is_null() {
        second
    } else {
        first
    }
}

/// Người này có được đọc hồ sơ đó không, như `hasFindingAccess`.
fn has_access(user: &Value, finding: &Value) -> bool {
    let scopes = listed(&user["scopes"]);
    if scopes.iter().any(|scope| scope["scopeType"] == "ALL") {
        return true;
    }
    let branch = |scope: &Value| match either(&scope["orgUnitCode"], &user["branchCode"]).as_str().filter(|code| !code.is_empty()) {
        Some(code) => finding["branchCode"] == code,
        None => folded(either(&scope["branchName"], &user["branchName"])) == folded(&finding["branchName"]),
    };
    scopes.iter().any(|scope| match text(&scope["scopeType"]) {
        "CLUSTER" => folded(either(&scope["clusterName"], &user["clusterName"])) == folded(&finding["clusterName"]),
        "BRANCH" => branch(scope),
        "DEPARTMENT" => {
            branch(scope)
                && (folded(&finding["department"]).is_none_or(|name| name.is_empty())
                    || folded(either(&scope["departmentName"], &user["department"])) == folded(&finding["department"]))
        }
        _ => false,
    })
}

/// Kiểm trường riêng của biểu mẫu loại báo cáo.
fn check_form(channel: &Value, row: &Value) -> Result<(), Applied> {
    let refuse = |detail: String| Err(refused(422, "DYNAMIC_FORM_INVALID", "Form báo cáo chưa hợp lệ", &detail));
    let dated = |value: &str| value.len() == 10 && value.bytes().enumerate().all(|(at, byte)| if at == 4 || at == 7 { byte == b'-' } else { byte.is_ascii_digit() });
    for field in listed(&channel["schemaConfig"]["fields"]) {
        if field["isSystemCoreField"] == true {
            continue;
        }
        let label = text(&field["label"]);
        let value = row["customPayload"].get(text(&field["fieldKey"])).filter(|value| !value.is_null() && *value != "");
        let Some(value) = value else {
            if field["isRequired"] == true {
                return refuse(format!("Trường \"{label}\" là bắt buộc."));
            }
            continue;
        };
        match text(&field["dataType"]) {
            "number" | "currency" if !value.is_number() => return refuse(format!("Trường \"{label}\" phải là số.")),
            "date" if !value.as_str().is_some_and(dated) => return refuse(format!("Trường \"{label}\" phải là ngày hợp lệ.")),
            "select" if !listed(&field["dropdownOptions"]).iter().any(|option| &option["value"] == value) => {
                return refuse(format!("Giá trị của \"{label}\" không nằm trong danh sách cấu hình."));
            }
            _ => {}
        }
    }
    Ok(())
}

/// Những thứ cần để dựng hồ sơ, lấy từ bản chụp.
struct Maker {
    user: Value,
    channels: Value,
    campaigns: Value,
    routes: Arc<Value>,
    at: String,
}

/// Một hồ sơ vừa dựng: bản web trả trong kết quả nhập, và mục thêm vào dữ liệu trên máy.
struct Made {
    finding: Value,
    entry: Entry,
}

impl Maker {
    fn channel(&self, id: &str) -> Option<&Value> {
        listed(&self.channels).iter().find(|item| item["id"] == id)
    }

    fn campaign(&self, id: &str) -> Option<&Value> {
        listed(&self.campaigns).iter().find(|item| item["id"] == id)
    }

    /// Như `canAccessCampaign`.
    fn may_see(&self, campaign: &Value) -> bool {
        let user = &self.user;
        user["isActive"] != false
            && campaign["status"] != "ARCHIVED"
            && (listed(&user["roles"]).iter().any(|role| role == "ADMIN")
                || listed(&campaign["members"]).iter().any(|member| member["userId"] == user["id"])
                || user["branchCode"].as_str().is_some_and(|code| !code.is_empty() && listed(&campaign["branchCodes"]).iter().any(|item| item == code)))
    }

    fn may_create(&self, finding: &Value) -> Result<(), Applied> {
        let user = &self.user;
        if listed(&user["roles"]).iter().any(|role| role == "ADMIN") {
            return Ok(());
        }
        if listed(&user["scopes"]).is_empty() {
            return Err(forbidden("USER_ASSIGNMENT_REQUIRED", "Tài khoản chưa được phân luồng", "Tài khoản đã tạo nhưng chưa được phân vào nhóm, cụm, chi nhánh hoặc phòng ban nên chưa thể tạo hồ sơ."));
        }
        if user["isActive"] == false || !has_access(user, finding) {
            return Err(forbidden("FINDING_SCOPE_FORBIDDEN", "Ngoài phạm vi dữ liệu", "Hồ sơ thuộc cụm, chi nhánh hoặc phòng ban ngoài phạm vi được phân công."));
        }
        if self.campaign(text(&finding["campaignId"])).is_some_and(|campaign| !self.may_see(campaign)) {
            return Err(forbidden("CAMPAIGN_NOT_AVAILABLE", "Chuyên đề chưa được phân công", "Tài khoản chưa được cấp quyền trên chuyên đề này."));
        }
        Ok(())
    }

    /// Dựng một hồ sơ từ dòng đã kiểm, như `createFindingFromDto`. `extra` là các trường ghi nguồn nhập.
    fn create(&self, row: &Value, id: &str, extra: &Value) -> Result<Made, Applied> {
        let channel = self.channel(text(&row["channelId"]));
        let channel = channel.ok_or_else(|| refused(422, "CHANNEL_NOT_ACTIVE", "Kênh báo cáo không hợp lệ", "Kênh báo cáo không tồn tại hoặc đã ngừng hoạt động."))?;
        let campaign = match row["campaignId"].as_str() {
            Some(wanted) => Some(self.campaign(wanted).filter(|item| self.may_see(item)).ok_or_else(|| {
                refused(422, "CAMPAIGN_NOT_AVAILABLE", "Chuyên đề không hợp lệ", "Chuyên đề không tồn tại hoặc tài khoản không được phân công.")
            })?),
            None => None,
        };
        let holds = |list: &Value, wanted: &Value| listed(list).contains(wanted);
        if campaign.is_some_and(|item| !holds(&item["branchCodes"], &row["branchCode"]) || !holds(&item["reportChannelIds"], &row["channelId"])) {
            return Err(refused(422, "CAMPAIGN_SCOPE_MISMATCH", "Phạm vi chuyên đề không phù hợp", "Chi nhánh hoặc loại báo cáo không thuộc chuyên đề đã chọn."));
        }
        check_form(channel, row)?;

        let sla = &channel["slaConfig"];
        let calendar = Calendar { business_only: sla["businessDaysOnly"] == true, holidays: listed(&sla["holidayDates"]).iter().filter_map(Value::as_str).collect() };
        let today = business_today(&self.at);
        let deadline = match row["deadlineDate"].as_str() {
            Some(date) => day_of(date),
            None => calendar.add(row["auditDate"].as_str().map_or(today, day_of), sla["defaultDays"].as_f64().unwrap_or(0.0) as i64),
        };
        let soon = listed(&sla["reminderDaysBefore"]).iter().filter_map(Value::as_i64).fold(0, i64::max);
        let remaining = calendar.remaining(deadline, today);
        let status = match remaining {
            _ if remaining < 0 => "OVERDUE",
            _ if remaining <= soon => "DUE_SOON",
            _ => "ON_TRACK",
        };

        let version = text(&channel["currentVersionId"]);
        let or = |name: &str, fallback: Value| row.get(name).filter(|value| !value.is_null() && *value != "").cloned().unwrap_or(fallback);
        let code = text(&row["errorCode"]);
        let mut finding = json!({
            "id": id,
            "campaignId": campaign.map_or(json!(DEFAULT_CAMPAIGN), |item| item["id"].clone()),
            "channelId": channel["id"], "channelCode": channel["code"], "channelName": channel["name"],
            "channelVersionId": version,
            "workflowVersionId": format!("{version}-workflow"),
            "slaPolicyVersionId": format!("{version}-sla"),
            "cif": row["cif"], "customerName": row["customerName"], "clusterName": row["clusterName"],
            "branchCode": row["branchCode"], "branchName": row["branchName"],
            "inspectorName": or("inspectorName", self.user["fullName"].clone()),
            "creditBalance": or("creditBalance", json!(0)),
            "loanGroup": or("loanGroup", json!("Chưa xác định")),
            "collateralValue": or("collateralValue", json!(0)),
            "errorCode": code,
            "errorGroup": or("errorGroup", json!(code.split('.').next().unwrap_or_default())),
            "errorTitle": row["errorTitle"], "description": row["description"],
            "quantity": or("quantity", json!(1)),
            "workflowStatus": "PENDING", "slaStatus": status, "version": 1,
            "deadlineDate": written(deadline), "isOverdue": remaining < 0, "evidenceCount": 0,
            "subItems": [{ "id": format!("{id}-item-1"), "findingId": id, "content": row["description"], "order": 1, "status": "OPEN", "createdAt": self.at, "updatedAt": self.at }],
            "createdAt": self.at, "updatedAt": self.at, "isSpecialCase": false,
        });
        let fields = finding.as_object_mut().ok_or(Applied::NotHere)?;
        for name in COPIED {
            if let Some(value) = row.get(name) {
                fields.insert(name.into(), value.clone());
            }
        }
        let team = row.get("inspectionTeamCode").cloned().or_else(|| campaign.map(|item| item["code"].clone()));
        for (name, value) in [("inspectionTeamCode", team), ("dynamicPayload", row.get("customPayload").cloned())] {
            if let Some(value) = value.filter(|value| !value.is_null()) {
                fields.insert(name.into(), value);
            }
        }
        self.may_create(&finding)?;
        if let (Some(fields), Some(extra)) = (finding.as_object_mut(), extra.as_object()) {
            fields.extend(extra.clone());
        }

        let template = &channel["schemaConfig"]["formTemplate"];
        let mut detail = finding.clone();
        detail["evidenceRequired"] = json!(template["allowEvidenceAttachments"] != false);
        detail["presentationMode"] = either(&template["presentationMode"], &json!("CASE_REVIEW")).clone();
        // Chưa có trên web thì chưa làm lệnh nào được.
        for name in ["allowedActions", "evidences", "history"] {
            detail[name] = json!([]);
        }
        let mut route = self.routes.get(text(&channel["id"])).cloned().ok_or(Applied::NotHere)?;
        route["findingId"] = json!(id);
        let raw = |value: &Value| RawValue::from_string(value.to_string()).map_err(|_| Applied::NotHere);
        let detail = raw(&detail)?;
        let facts = serde_json::from_str(detail.get()).map_err(|_| Applied::NotHere)?;
        Ok(Made { finding, entry: Entry { facts, approval_route: raw(&route)?, offline: None, detail } })
    }
}

/// Các trường ghi nguồn nhập của một hồ sơ.
fn imported_from(batch: &Value, user: &Value, at: &str, source_type: &str, file: &str) -> Value {
    json!({
        "importBatchId": batch, "importedByUserId": user["id"], "importedByName": user["fullName"], "importedAt": at,
        "importSourceType": source_type, "importSourceFileName": file,
    })
}

fn customers(findings: &[Value]) -> usize {
    findings.iter().map(|item| (text(&item["branchCode"]), text(&item["cif"]))).collect::<HashSet<_>>().len()
}

fn pending(items: &[Value]) -> usize {
    items.iter().filter(|row| row["isValid"] == true && row["commitStatus"] == "PENDING").count()
}

fn merged(base: &Value, extra: Value) -> Value {
    let mut fields: Map<String, Value> = base.as_object().cloned().unwrap_or_default();
    fields.extend(extra.as_object().cloned().unwrap_or_default());
    Value::Object(fields)
}

impl Snapshot {
    /// `NotHere` khi tài khoản không nhập được hoặc bản web cũ không gửi đủ phần cần để dựng hồ sơ.
    fn maker(&self, at: &str) -> Result<Maker, Applied> {
        let mut me: Value = serde_json::from_str(self.me.get()).map_err(|_| Applied::NotHere)?;
        let user = me["user"].take();
        if !listed(&user["roles"]).iter().any(|role| IMPORTERS.iter().any(|allowed| role == allowed)) {
            return Err(Applied::NotHere);
        }
        Ok(Maker {
            user,
            channels: self.bootstrap["channels"].clone(),
            campaigns: self.bootstrap["campaigns"].clone(),
            routes: self.blank_routes.clone().ok_or(Applied::NotHere)?,
            at: at.to_string(),
        })
    }

    fn keys(&self) -> HashSet<String> {
        self.entries.iter().map(|entry| entry.facts.business_key()).collect()
    }

    /// Lô nhập thẳng. Cả lô qua hoặc không dòng nào được thêm.
    pub(super) fn import_findings(&mut self, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let batch = schema::bulk(&op.body).map_err(rejected)?;
        let maker = self.maker(&op.created_at)?;
        let mut seen = self.keys();
        let extra = imported_from(&op.body["clientBatchId"], &maker.user, &op.created_at, &batch.source_type, &batch.file_name);
        let (mut findings, mut entries, mut duplicates) = (Vec::new(), Vec::new(), 0);
        for (index, row) in batch.rows.iter().enumerate() {
            if !seen.insert(key_of(row)) {
                duplicates += 1;
                continue;
            }
            let id = op.body["clientIds"][index].as_str().ok_or(Applied::NotHere)?;
            let made = maker.create(row, id, &extra)?;
            findings.push(made.finding);
            entries.push(Arc::new(made.entry));
        }
        if check && batch.atomic && duplicates > 0 {
            let detail = format!("Phát hiện {duplicates} dòng trùng với dữ liệu hiện có. Lô nguyên tử chưa ghi dữ liệu nào.");
            return Err(refused(409, "IMPORT_BATCH_DUPLICATE", "Lô nhập có dữ liệu trùng", &detail));
        }
        self.prepend(entries);
        let answer = json!({
            "batchId": op.body["clientBatchId"], "sourceFileName": batch.file_name, "customerCount": customers(&findings),
            "findingCount": findings.len(), "duplicateCount": duplicates, "findings": findings,
        });
        Ok((201, answer))
    }

    fn staged(&self, batch: &str) -> Option<&Value> {
        self.imports.iter().find(|item| item["batch"]["id"] == batch)
    }

    /// Nhận lô tạm: kiểm từng dòng, chưa tạo hồ sơ nào.
    pub(super) fn stage_import(&mut self, op: &Op) -> Result<(u16, Value), Applied> {
        let batch = schema::staged(&op.body).map_err(rejected)?;
        let maker = self.maker(&op.created_at)?;
        let id = op.body["clientBatchId"].as_str().ok_or(Applied::NotHere)?;
        if let Some(existing) = self.staged(id) {
            return Ok((201, existing["batch"].clone()));
        }
        let first = |name: &str| {
            batch.rows.iter().map(|row| match &row[name] {
                Value::Null => String::new(),
                Value::String(value) => value.clone(),
                other => other.to_string(),
            }).find(|value| !value.is_empty())
        };
        let channel = first("channelId").and_then(|wanted| maker.channel(&wanted).cloned());
        let channel = channel.ok_or_else(|| refused(422, "IMPORT_CHANNEL_INVALID", "Loại báo cáo không hợp lệ", "Mỗi lô staging phải chứa mã loại báo cáo hợp lệ."))?;
        let campaign = first("campaignId");
        if let Some(wanted) = &campaign {
            let found = maker.campaign(wanted).ok_or_else(|| refused(422, "IMPORT_CAMPAIGN_INVALID", "Chuyên đề không hợp lệ", "Chuyên đề của lô staging không tồn tại."))?;
            if !maker.may_see(found) {
                return Err(forbidden("SCOPE_FORBIDDEN", "Không thuộc phạm vi dữ liệu", "Bạn không có quyền nhập dữ liệu cho chuyên đề này."));
            }
        }
        let items: Vec<Value> = batch
            .rows
            .iter()
            .enumerate()
            .map(|(index, raw)| {
                let number = index + 1;
                let (parsed, errors) = match schema::finding_row(raw) {
                    Ok(parsed) => (parsed, Vec::new()),
                    Err(issues) => (json!({}), issues.iter().map(|issue| row_error(number, raw, issue)).collect()),
                };
                let mut row = json!({
                    "id": format!("stage-{}-{number}", op.id), "batchId": id, "rowNumber": number, "rawData": raw,
                    "parsedData": parsed, "isValid": errors.is_empty(), "errors": errors,
                });
                // Web chỉ ghi trạng thái lưu cho dòng hợp lệ.
                if row["isValid"] == true {
                    row["commitStatus"] = json!("PENDING");
                }
                row
            })
            .collect();
        let invalid = items.iter().filter(|row| row["isValid"] != true).count();
        let mut header = json!({
            "id": id, "channelId": channel["id"], "channelName": channel["name"],
            "channelVersionId": channel["currentVersionId"].as_str().filter(|version| !version.is_empty()).unwrap_or("v1"),
            "fileName": batch.file_name, "sourceType": batch.source_type, "totalRows": items.len(),
            "validRowsCount": items.len() - invalid, "errorRowsCount": invalid,
            "status": if invalid > 0 { "VALIDATED_WITH_ERRORS" } else { "READY_TO_COMMIT" },
            "uploadedByUserId": maker.user["id"], "uploadedByName": maker.user["fullName"], "createdAt": op.created_at,
            "checkpointRowNumber": 0, "committedFindingsCount": 0, "committedDuplicateCount": 0,
        });
        if let Some(campaign) = campaign {
            header["campaignId"] = json!(campaign);
        }
        Arc::make_mut(&mut self.imports).push(json!({ "batch": header, "items": items, "ids": op.body["clientIds"] }));
        Ok((201, header))
    }

    /// Lưu một đợt của lô tạm.
    pub(super) fn commit_import(&mut self, batch: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let (limit, partial) = schema::commit(&op.body).map_err(rejected)?;
        let at = self.imports.iter().position(|item| item["batch"]["id"] == batch).ok_or(Applied::NotHere)?;
        let maker = self.maker(&op.created_at)?;
        let mut staged = self.imports[at].clone();
        let header = staged["batch"].clone();
        if header["campaignId"].as_str().and_then(|id| maker.campaign(id)).is_some_and(|campaign| !maker.may_see(campaign)) {
            return Err(forbidden("SCOPE_FORBIDDEN", "Không thuộc phạm vi dữ liệu", "Bạn không có quyền xử lý lô nhập của chuyên đề này."));
        }
        if header["status"] == "COMMITTED" {
            return Ok((200, merged(&header, json!({ "remainingRows": 0, "idempotentReplay": true }))));
        }
        if check && !partial && header["errorRowsCount"].as_u64().is_some_and(|errors| errors > 0) {
            return Err(refused(409, "IMPORT_STAGING_HAS_ERRORS", "Lô staging còn lỗi", "Sửa các dòng lỗi hoặc xác nhận chỉ commit các dòng hợp lệ."));
        }
        let ids = staged["ids"].take();
        let mut seen = self.keys();
        let extra = imported_from(&header["id"], &maker.user, &op.created_at, text(&header["sourceType"]), text(&header["fileName"]));
        let (mut entries, mut duplicates, mut last) = (Vec::new(), 0, None);
        let rows = staged["items"].as_array_mut().ok_or(Applied::NotHere)?;
        for row in rows.iter_mut().filter(|row| row["isValid"] == true && row["commitStatus"] == "PENDING").take(limit) {
            let number = row["rowNumber"].as_u64().unwrap_or_default();
            last = Some(number);
            if !seen.insert(key_of(&row["parsedData"])) {
                let raw = row["rawData"].clone();
                row["commitStatus"] = json!("DUPLICATE");
                if let Some(errors) = row["errors"].as_array_mut() {
                    errors.push(json!({
                        "rowNumber": number, "fieldKey": "row", "fieldLabel": "Dòng dữ liệu", "rawValue": raw, "errorCode": "IMPORT_DUPLICATE",
                        "errorMessage": "Dòng trùng với hồ sơ đã tồn tại tại thời điểm commit.", "isBlocking": false,
                    }));
                }
                duplicates += 1;
                continue;
            }
            let id = ids[(number as usize).saturating_sub(1)].as_str().ok_or(Applied::NotHere)?;
            entries.push(Arc::new(maker.create(&row["parsedData"], id, &extra)?.entry));
            row["commitStatus"] = json!("COMMITTED");
            row["committedAt"] = json!(op.created_at);
        }
        let remaining = pending(rows);
        let made = entries.len();
        let count = |name: &str| header[name].as_u64().unwrap_or_default() as usize;
        let mut next = merged(&header, json!({
            "committedFindingsCount": count("committedFindingsCount") + made,
            "committedDuplicateCount": count("committedDuplicateCount") + duplicates,
            "checkpointRowNumber": last.map_or(header["checkpointRowNumber"].clone(), Value::from),
            "status": if remaining == 0 { "COMMITTED" } else { "COMMITTING" },
        }));
        if remaining == 0 {
            next["committedAt"] = json!(op.created_at);
        }
        staged["batch"] = next.clone();
        staged["ids"] = ids;
        self.prepend(entries);
        Arc::make_mut(&mut self.imports)[at] = staged;
        Ok((200, merged(&next, json!({ "remainingRows": remaining, "committedThisCheckpoint": made, "duplicateThisCheckpoint": duplicates }))))
    }

    /// Lô tạm đang giữ trên máy, cho màn hình xem lỗi từng dòng.
    pub(crate) fn staging(&self, batch: &str) -> Option<AppResponse> {
        let staged = self.staged(batch)?;
        Some(reply(&json!({ "batch": staged["batch"], "items": staged["items"], "total": listed(&staged["items"]).len() })))
    }

    /// Giao diện gửi lại cùng một khóa: trả lại kết quả của lần đã xếp.
    pub(crate) fn answer_again(&self, action: &Action, op: &Op) -> Option<AppResponse> {
        let staged = |id: Option<&str>| id.and_then(|id| self.staged(id));
        let (status, answer) = match action {
            Action::ImportFindings => {
                let findings: Vec<Value> = listed(&op.body["clientIds"])
                    .iter()
                    .filter_map(|id| serde_json::from_str(self.entry(id.as_str()?)?.detail.get()).ok())
                    .collect();
                let rows = listed(&op.body["rows"]).len();
                (201, json!({
                    "batchId": op.body["clientBatchId"], "sourceFileName": op.body["sourceFileName"], "customerCount": customers(&findings),
                    "findingCount": findings.len(), "duplicateCount": rows.saturating_sub(findings.len()), "findings": findings,
                }))
            }
            Action::StageImport => (201, staged(op.body["clientBatchId"].as_str())?["batch"].clone()),
            Action::CommitImport { batch } => {
                let found = staged(Some(batch))?;
                (200, merged(&found["batch"], json!({ "remainingRows": pending(listed(&found["items"])), "idempotentReplay": true })))
            }
            _ => return None,
        };
        Some(AppResponse { status, ..reply(&answer) })
    }

    /// Đọc tệp nhập bằng quyền của tài khoản trong bản chụp. `None` để hỏi web.
    pub(crate) fn read_file(&self, path: &str, content_type: &str, body: &[u8]) -> Option<AppResponse> {
        let me: Value = serde_json::from_str(self.me.get()).ok()?;
        let roles: Vec<&str> = listed(&me["user"]["roles"]).iter().filter_map(Value::as_str).collect();
        import::preview(path, content_type, body, &roles, self.catalog.is_some())
    }
}

fn row_error(number: usize, raw: &Value, issue: &schema::Issue) -> Value {
    let field = issue.path.join(".");
    let mut error = json!({
        "rowNumber": number,
        "fieldKey": if field.is_empty() { "row" } else { &field },
        "fieldLabel": if field.is_empty() { "Dòng dữ liệu" } else { &field },
        "errorCode": issue.code, "errorMessage": issue.message, "isBlocking": true,
    });
    let value = match &issue.path[..] {
        [name] => raw.get(name),
        _ => Some(raw),
    };
    // Trường không có trong dòng thì web cũng không gửi giá trị gốc.
    if let Some(value) = value {
        error["rawValue"] = value.clone();
    }
    error
}
