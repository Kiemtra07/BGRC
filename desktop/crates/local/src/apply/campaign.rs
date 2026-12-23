//! Chuyên đề làm trên máy. Web không tính sẵn được cho thứ chưa có, nên vài điều kiện web kiểm được
//! chép lại ở đây, cùng mã lỗi và lời. Web vẫn là nơi quyết định khi nhận thao tác.

use serde_json::{json, Value};

use super::{invalid, length, refused, Applied};
use crate::query::Snapshot;
use crate::queue::Op;

/// Trường web cắt khoảng trắng hai đầu trước khi lưu.
const TRIMMED: [&str; 4] = ["code", "name", "description", "decisionNo"];

fn trimmed(body: &Value) -> Value {
    let mut body = body.clone();
    for name in TRIMMED {
        if let Some(text) = body[name].as_str().map(str::trim).map(str::to_string) {
            body[name] = json!(text);
        }
    }
    body
}

/// Điều kiện của biểu mẫu mà web cũng kiểm khi tạo.
fn incomplete(body: &Value) -> Option<&'static str> {
    let empty = |name: &str| body[name].as_array().is_none_or(Vec::is_empty);
    if length(&body["code"]) < 2 {
        return Some("Mã chuyên đề cần ít nhất 2 ký tự.");
    }
    if length(&body["name"]) < 3 {
        return Some("Tên chuyên đề cần ít nhất 3 ký tự.");
    }
    if length(&body["decisionNo"]) < 2 {
        return Some("Số quyết định cần ít nhất 2 ký tự.");
    }
    if body["endDate"].as_str() < body["startDate"].as_str() {
        return Some("Ngày kết thúc phải từ ngày bắt đầu trở đi.");
    }
    if empty("branchCodes") {
        return Some("Chọn ít nhất một chi nhánh kiểm tra.");
    }
    empty("reportChannelIds").then_some("Chọn ít nhất một loại báo cáo áp dụng.")
}

/// Bước chuyển trạng thái web cho phép.
fn may_move(from: &str, to: &str) -> bool {
    from == to || matches!((from, to), ("DRAFT", "ACTIVE") | ("ACTIVE", "CLOSED") | ("CLOSED", "ARCHIVED" | "ACTIVE"))
}

impl Snapshot {
    /// Danh sách chuyên đề. `NotHere` khi bản web không gửi danh mục quản trị, tức là không làm trên máy được.
    fn campaigns(&mut self) -> Result<&mut Vec<Value>, Applied> {
        if self.catalog.is_none() {
            return Err(Applied::NotHere);
        }
        self.bootstrap["campaigns"].as_array_mut().ok_or(Applied::NotHere)
    }

    pub fn campaign_code(&self, id: &str) -> Option<String> {
        let list = self.bootstrap["campaigns"].as_array()?;
        list.iter().find(|item| item["id"] == id)?["code"].as_str().map(str::to_string)
    }

    pub(super) fn create_campaign(&mut self, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let me = self.user_id();
        let list = self.campaigns()?;
        let mut campaign = trimmed(&op.body);
        let code = campaign["code"].as_str().unwrap_or_default().to_lowercase();
        let same_code = |item: &Value| item["code"].as_str().is_some_and(|other| other.to_lowercase() == code);
        if check {
            if list.iter().any(same_code) {
                return Err(refused(409, "CAMPAIGN_CODE_EXISTS", "Mã chuyên đề đã tồn tại", "Hãy sử dụng mã chuyên đề khác."));
            }
            if let Some(missing) = incomplete(&campaign) {
                return Err(invalid(missing));
            }
        }
        // Bản chụp mới hơn có thể đã gồm chuyên đề này.
        if let Some(existing) = list.iter().find(|item| item["id"] == campaign["id"] || same_code(item)) {
            return Ok((201, existing.clone()));
        }
        campaign["status"] = json!("DRAFT");
        campaign["driveProvisionStatus"] = json!("NOT_CONFIGURED");
        campaign["version"] = json!(1);
        campaign["createdByUserId"] = me;
        campaign["createdAt"] = json!(op.created_at);
        campaign["updatedAt"] = json!(op.created_at);
        list.push(campaign.clone());
        Ok((201, campaign))
    }

    pub(super) fn update_campaign(&mut self, id: &str, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let list = self.campaigns()?;
        let at = list.iter().position(|item| item["id"] == id).ok_or(Applied::NotHere)?;
        let mut next = list[at].clone();
        if check {
            if op.body["expectedVersion"] != next["version"] {
                return Err(refused(409, "CAMPAIGN_VERSION_CONFLICT", "Chuyên đề đã thay đổi", "Hãy tải lại dữ liệu trước khi lưu."));
            }
            let from = next["status"].as_str().unwrap_or_default();
            if op.body["status"].as_str().is_some_and(|to| !may_move(from, to)) {
                return Err(refused(409, "CAMPAIGN_TRANSITION_INVALID", "Không thể đổi trạng thái", "Chuyên đề phải đóng trước khi lưu trữ."));
            }
        }
        let version = next["version"].as_u64().unwrap_or_default();
        for (name, value) in trimmed(&op.body).as_object().into_iter().flatten() {
            if name != "expectedVersion" && !value.is_null() {
                next[name.as_str()] = value.clone();
            }
        }
        next["version"] = json!(version + 1);
        next["updatedAt"] = json!(op.created_at);
        // Web không liệt kê chuyên đề đã lưu trữ.
        if next["status"] == "ARCHIVED" {
            list.remove(at);
        } else {
            list[at] = next.clone();
        }
        Ok((200, next))
    }

    pub(super) fn delete_campaign(&mut self, id: &str, check: bool) -> Result<(u16, Value), Applied> {
        let in_use = self.entries.iter().any(|entry| entry.facts.campaign_id.as_deref() == Some(id));
        let list = self.campaigns()?;
        let at = list.iter().position(|item| item["id"] == id).ok_or(Applied::NotHere)?;
        if check && list[at]["status"] != "DRAFT" {
            return Err(refused(409, "CAMPAIGN_DELETE_REQUIRES_DRAFT", "Chưa thể xóa chuyên đề", "Chỉ có thể xóa chuyên đề ở trạng thái nháp. Hãy đóng và lưu trữ chuyên đề đã vận hành."));
        }
        if check && in_use {
            return Err(refused(409, "CAMPAIGN_HAS_FINDINGS", "Chưa thể xóa chuyên đề", "Chuyên đề đã có hồ sơ liên quan nên không được xóa để bảo toàn lịch sử."));
        }
        list.remove(at);
        Ok((204, Value::Null))
    }
}
