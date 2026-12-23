//! Báo cáo chạy trên máy: trả lời đúng các đường `/api/v1/reports/*` mà trang Báo cáo gọi, bằng dữ
//! liệu trong bản chụp cộng các thao tác còn chờ gửi.

mod engine;
mod export;
mod format;
mod request;
mod xlsx;
mod zip;

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::Arc;

use remote::forward::{problem, AppResponse};
use serde::Deserialize;
use serde_json::Value;

pub(crate) use engine::Block;
pub use format::moment;
use engine::{Context, Row};
use export::Report;

use crate::query::{reply, Snapshot};

/// So hai chuỗi theo thứ tự tiếng Việt. Ứng dụng đưa vào ICU của Windows.
pub type Collate = Arc<dyn Fn(&str, &str) -> Ordering + Send + Sync>;

pub struct Answer {
    pub response: AppResponse,
    /// Có khi câu trả lời là một tệp xuất: việc này phải vào nhật ký của web.
    pub exported: Option<Exported>,
}

pub struct Exported {
    pub format: String,
    pub section: &'static str,
    pub rows: usize,
}

fn invalid() -> AppResponse {
    problem(422, "VALIDATION_ERROR", "Dữ liệu không hợp lệ", "Yêu cầu chứa dữ liệu thiếu hoặc sai định dạng.")
}

impl Snapshot {
    /// Ghép dữ liệu cho một lần tính. `None` khi bản web không gửi phần báo cáo.
    fn report_context<'a>(&self, collate: &'a Collate) -> Option<Context<'a>> {
        let block = Block::deserialize(self.reports.as_deref()?).ok()?;
        let rows = self.entries.iter().map(|entry| serde_json::from_str::<Row>(entry.detail.get())).collect::<Result<Vec<_>, _>>().ok()?;
        let me: Value = serde_json::from_str(self.me.get()).ok()?;
        let roles = me["user"]["roles"].as_array()?.iter().filter_map(|role| role.as_str().map(str::to_string)).collect();
        let mut campaigns = HashMap::new();
        // Chuyên đề sửa trên máy nằm trong `bootstrap`, mới hơn bản web gửi kèm.
        let edited = self.bootstrap["campaigns"].as_array().into_iter().flatten();
        for campaign in block.campaigns.iter().chain(edited) {
            if let (Some(id), Some(_)) = (campaign["id"].as_str(), campaign["code"].as_str()) {
                campaigns.insert(id.to_string(), campaign.clone());
            }
        }
        Some(Context { block, rows, roles, campaigns, collate })
    }
}

/// Trả lời một lời gọi của trang Báo cáo. `None` khi máy không làm được, để hỏi web.
/// `now` tính bằng giây Unix; `note` là câu ghi thêm vào phạm vi dữ liệu trong tệp xuất.
pub fn answer(data: &Snapshot, collate: &Collate, method: &str, path: &str, body: &[u8], now: u64, note: Option<&str>) -> Option<Answer> {
    let name = path.strip_prefix("/api/v1/reports/")?;
    if !matches!((method, name), ("GET", "catalog" | "definitions" | "dashboards") | ("POST", "runs" | "drill" | "exports")) {
        return None;
    }
    let context = data.report_context(collate)?;
    let body: Value = serde_json::from_slice(body).unwrap_or_default();
    let mut exported = None;
    let response = match name {
        "exports" => match export_file(&context, &body, now, note) {
            Ok((response, done)) => {
                exported = Some(done);
                response
            }
            Err(refused) => refused,
        },
        "catalog" => reply(&context.catalog_answer()),
        "definitions" => reply(&Value::Array(context.block.definitions.clone())),
        "dashboards" => reply(&Value::Array(context.block.dashboards.clone())),
        "runs" => match request::query(&context.block, &body) {
            Ok(query) => match context.available(&query, &[]).and_then(|()| context.run_answer(&query, now)) {
                Ok(answer) => reply(&answer),
                Err(refused) => refused,
            },
            Err(_) => invalid(),
        },
        _ => match request::drill(&context.block, &body) {
            Ok(drill) => match context.available(&drill.query, &[]) {
                Ok(()) => reply(&context.drill_answer(&drill)),
                Err(refused) => refused,
            },
            Err(_) => invalid(),
        },
    };
    Some(Answer { response, exported })
}

fn export_file(context: &Context, body: &Value, now: u64, note: Option<&str>) -> Result<(AppResponse, Exported), AppResponse> {
    let request = request::export(&context.block, body).map_err(|_| invalid())?;
    context.available(&request.query, &request.columns)?;
    let matched = context.matched(&request.query);
    let max = context.block.max_export_rows;
    if matched.len() > max {
        let detail = export::too_large(matched.len(), max);
        return Err(problem(422, "REPORT_EXPORT_TOO_LARGE", "Báo cáo quá lớn để xuất", detail.as_str().unwrap_or_default()));
    }
    let report = Report::build(context, &request, &matched, now, note)?;
    let (kind, content) = match request.format.as_str() {
        "csv" => ("text/csv; charset=utf-8", report.csv().into_bytes()),
        "html" => ("text/html; charset=utf-8", report.html().into_bytes()),
        _ => {
            let content = xlsx::render(&report).map_err(|_| problem(500, "INTERNAL_ERROR", "Lỗi xuất tệp", "Không dựng được tệp Excel."))?;
            ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", content)
        }
    };
    let response = AppResponse {
        status: 200,
        headers: vec![
            ("content-type".into(), kind.into()),
            ("content-disposition".into(), attachment(&report.file_name(&request.format))),
            ("cache-control".into(), "no-store".into()),
        ],
        body: content,
    };
    let section = if request.detail { "detail" } else { "design" };
    Ok((response, Exported { format: request.format, section, rows: matched.len() }))
}

/// Tên tệp cho trình duyệt: bản ASCII dự phòng và bản đầy đủ dạng RFC 5987.
fn attachment(name: &str) -> String {
    let plain: String = name.chars().map(|c| if c == '"' || c == '\\' || !(' '..='~').contains(&c) { '_' } else { c }).collect();
    let encoded = percent_encoding::utf8_percent_encode(name, KEPT);
    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

/// Ký tự giữ nguyên trong `filename*`: như `encodeURIComponent` bỏ đi `'()*`.
const KEPT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~');
