//! Lưu mẫu báo cáo trên máy. Sửa, xóa mẫu và tạo bảng điều khiển vẫn cần mạng. Web kiểm lại đủ
//! điều kiện khi nhận, kể cả người được chia sẻ có chạy được báo cáo hay không.

use std::sync::Arc;

use serde_json::{json, Value};

use super::{invalid, length, Applied};
use crate::query::Snapshot;
use crate::queue::Op;

impl Snapshot {
    pub(super) fn save_report(&mut self, op: &Op, check: bool) -> Result<(u16, Value), Applied> {
        let me: Value = serde_json::from_str(self.me.get()).map_err(|_| Applied::NotHere)?;
        let block = self.reports.as_mut().ok_or(Applied::NotHere)?;
        let list = Arc::make_mut(block)["definitions"].as_array_mut().ok_or(Applied::NotHere)?;
        // Bản chụp mới hơn có thể đã gồm mẫu này.
        if let Some(existing) = list.iter().find(|item| item["id"] == op.body["id"]) {
            return Ok((201, existing.clone()));
        }
        if check && !(3..=150).contains(&length(&op.body["name"])) {
            return Err(invalid("Tên mẫu cần từ 3 đến 150 ký tự."));
        }
        let text = |name: &str| op.body[name].as_str().map(str::trim);
        let or = |name: &str, default: Value| op.body.get(name).cloned().unwrap_or(default);
        let mut definition = json!({
            "id": op.body["id"],
            "name": text("name"),
            "description": text("description"),
            "filters": or("filters", json!({})),
            "columns": or("columns", json!([])),
            "query": or("query", Value::Null),
            "exportColumns": or("exportColumns", json!([])),
            "presentation": or("presentation", Value::Null),
            "visibility": or("visibility", json!("PRIVATE")),
            "sharedWithRoles": or("sharedWithRoles", json!([])),
            "sourceReportDefinitionId": text("sourceReportDefinitionId"),
            "createdByUserId": me["user"]["id"],
            "createdByName": me["user"]["fullName"],
            "createdAt": op.created_at,
            "updatedAt": op.created_at,
        });
        // Web không gửi trường bỏ trống.
        if let Some(fields) = definition.as_object_mut() {
            fields.retain(|_, value| !value.is_null());
        }
        list.insert(0, definition.clone());
        Ok((201, definition))
    }
}
