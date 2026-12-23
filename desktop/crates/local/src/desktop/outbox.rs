//! Hàng đợi thao tác: nhận việc người dùng làm trên máy, áp ngay vào dữ liệu đang xem, rồi gửi lên
//! web theo thứ tự. Web là nơi quyết định: nó từ chối thì thao tác nằm lại kèm lý do.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use remote::forward::{problem, AppRequest, AppResponse};
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};

use super::{code_of, Desktop, Session, Stopped};
use crate::apply::{classify, key_of, Action, Applied};
use crate::multipart;
use crate::password::hex;
use crate::query::{reply, Snapshot};
use crate::queue::{Failure, Op, PendingFile, Queue, State, EXPORT_LOG};
use crate::report::Exported;
use crate::time::{iso, DAY};
use crate::vault::Vault;

/// Chênh lệch đồng hồ cho phép khi tìm dấu vết thao tác của chính mình trên web.
const CLOCK_SLACK: u64 = 600;
const MAX_FILE: usize = 25 * 1024 * 1024;
/// Đuôi tệp và kiểu nội dung web nhận.
const FILE_TYPES: [(&str, &str); 6] = [
    (".pdf", "application/pdf"),
    (".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    (".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    (".jpg", "image/jpeg"),
    (".jpeg", "image/jpeg"),
    (".png", "image/png"),
];

/// Kết cục của một lần gửi.
enum Delivery {
    /// Web đã nhận; kèm mã thật ứng với các mã tạm.
    Sent(Vec<(String, String)>),
    Rejected(Failure),
    /// Để lại lượt sau.
    Later,
    Unreachable,
    SignIn,
    Disabled,
}

fn random_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    SystemRandom::new().fill(&mut bytes).ok()?;
    Some(hex(&bytes))
}

/// Mã chuyên đề hay mẫu báo cáo do máy đặt, đúng dạng web nhận.
fn own_id(kind: &str) -> Option<String> {
    let id = random_id()?;
    Some(format!("{kind}-{}-{}-{}-{}-{}", &id[..8], &id[8..12], &id[12..16], &id[16..20], &id[20..]))
}

/// Mã cho lô nhập và cho từng dòng, để hồ sơ tạo trên máy giữ nguyên mã khi lên web.
fn name_import(body: &mut Value) -> Option<()> {
    let count = body["rows"].as_array()?.len();
    let ids = (0..count).map(|_| own_id("find")).collect::<Option<Vec<_>>>()?;
    body["clientBatchId"] = json!(own_id("batch")?);
    body["clientIds"] = json!(ids);
    Some(())
}

/// Cùng ba điều kiện với web: kích thước, đuôi tệp đi với kiểu nội dung, không có đuôi chạy được giấu giữa tên.
fn file_problem(name: &str, mime: &str, size: usize) -> Option<AppResponse> {
    if size == 0 || size > MAX_FILE {
        return Some(problem(413, "EVIDENCE_SIZE_INVALID", "Kích thước tệp không hợp lệ", "Minh chứng phải lớn hơn 0 byte và không vượt quá 25 MB."));
    }
    let lower = name.to_lowercase();
    if name.contains(['/', '\\']) || !FILE_TYPES.iter().any(|(extension, kind)| lower.ends_with(extension) && mime.eq_ignore_ascii_case(kind)) {
        return Some(problem(415, "EVIDENCE_TYPE_NOT_ALLOWED", "Loại tệp không được hỗ trợ", "Chỉ chấp nhận PDF, DOCX, XLSX, JPG và PNG đúng MIME type."));
    }
    let parts: Vec<&str> = lower.split('.').collect();
    let hidden = ["exe", "com", "bat", "cmd", "ps1", "js", "mjs", "vbs", "scr", "msi", "jar"];
    parts[..parts.len() - 1].iter().any(|part| hidden.contains(part)).then(|| {
        problem(415, "DOUBLE_EXTENSION_REJECTED", "Tệp có phần mở rộng kép nguy hiểm", "Tên tệp chứa phần mở rộng thực thi ẩn.")
    })
}

fn answered(status: u16, answer: &Value) -> AppResponse {
    if status == 204 {
        return AppResponse { status, headers: vec![("cache-control".into(), "no-store".into())], body: Vec::new() };
    }
    AppResponse { status, ..reply(answer) }
}

/// Bản chụp web cộng các thao tác chưa có trong đó. Thao tác hỏng và những cái dựa trên nó không áp.
pub(super) fn overlay(base: &Arc<Snapshot>, queue: &Queue) -> Arc<Snapshot> {
    let mut data = base.clone();
    let stopped: HashSet<&str> = queue.unsent().into_iter().filter(|(_, state)| *state != State::Waiting).map(|(op, _)| op.id.as_str()).collect();
    for op in &queue.ops {
        if stopped.contains(op.id.as_str()) {
            continue;
        }
        let Some(action) = classify(&op.method, &op.path) else { continue };
        if let Applied::Done { data: next, .. } = data.replay(&action, op) {
            data = Arc::new(*next);
        }
    }
    data
}

/// Trạng thái hàng đợi cho giao diện.
pub(super) fn listing(queue: &Queue) -> (usize, Vec<Value>) {
    let unsent = queue.unsent();
    let waiting = unsent.iter().filter(|(_, state)| *state == State::Waiting).count();
    let list = unsent
        .into_iter()
        .map(|(op, state)| {
            json!({
                "id": op.id, "label": op.label, "note": op.note(), "createdAt": op.created_at, "state": state.name(),
                "detail": op.failure.as_ref().map(|failure| failure.detail.as_str()),
                "fixed": op.is_record() && op.failure.is_none(),
            })
        })
        .collect();
    (waiting, list)
}

impl Session {
    /// Dựng lại dữ liệu đang xem sau khi bản chụp hoặc hàng đợi đổi.
    pub(super) fn rebuild(&mut self) {
        self.data = self.base.as_ref().map(|base| overlay(base, &self.queue));
    }

    /// Ghi hàng đợi xuống kho. Không ghi được thì báo ra trạng thái đồng bộ.
    fn keep_queue(&mut self) -> bool {
        let saved = self.queue.save(&self.vault);
        if let Err(error) = &saved {
            self.error = Some(format!("Không ghi được thao tác chờ gửi xuống máy: {error}"));
        }
        saved.is_ok()
    }

    /// Bỏ các thao tác web đã nhận, sau khi bản chụp mới đã gồm chúng.
    pub(super) fn settle_queue(&mut self) {
        for op in self.queue.settle() {
            let _ = self.vault.delete(&Op::blob(&op.id));
        }
        self.keep_queue();
    }

    fn drop_ops(&mut self, id: &str) -> bool {
        let removed = self.queue.discard(id);
        for op in &removed {
            let _ = self.vault.delete(&Op::blob(&op.id));
        }
        self.keep_queue();
        self.rebuild();
        !removed.is_empty()
    }
}

impl Desktop {
    fn send_later(&self) {
        self.sync_later(self.write_delay());
    }

    /// Màn hình có thể còn giữ mã tạm sau khi web đã cấp mã thật, nên đổi trước khi dùng.
    pub(super) fn with_real_ids(&self, mut request: AppRequest) -> AppRequest {
        if let Some(session) = self.session().as_ref() {
            request.path_and_query = session.queue.real(&request.path_and_query);
            // Thân nhị phân (tệp) không đọc thành chữ được nên để nguyên.
            if let Ok(text) = std::str::from_utf8(&request.body) {
                let real = session.queue.real(text);
                if real != text {
                    request.body = real.into_bytes();
                }
            }
        }
        request
    }

    /// Xử lý một lời ghi mà máy làm được. `None` để gửi thẳng lên web như thường.
    pub(super) fn enqueue(&self, path: &str, request: &AppRequest) -> Option<AppResponse> {
        let now = self.now();
        let mut guard = self.session();
        let session = guard.as_mut()?;
        let action = classify(&request.method, path)?;
        // Chỉ làm trên máy khi dữ liệu đang xem là mới nhất có được. Tệp tải lên không kèm phiên bản
        // hồ sơ, và giao diện đã được trả lời là gửi cả tệp một lần, nên tệp thì luôn nhận.
        if !(session.fresh() || matches!(action, Action::Upload { .. })) {
            return None;
        }
        let data = session.data.clone()?;
        let finding = action.finding().map(str::to_string);
        let header = |name: &str| request.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str());
        let mut body: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        let kind = match action {
            Action::CreateCampaign => Some("campaign"),
            Action::SaveReport => Some("report"),
            _ => None,
        };
        if let Some(kind) = kind.filter(|_| body.is_object()) {
            body["id"] = json!(own_id(kind)?);
        }
        let importing = matches!(action, Action::ImportFindings | Action::StageImport);
        // Thân sai dạng thì để nguyên, bước kiểm sẽ từ chối.
        if importing && body.is_object() {
            let _ = name_import(&mut body);
        }

        // Việc mới đặt sau một thao tác hỏng sẽ kẹt theo nó, nên báo ngay.
        let into = body["rows"][0]["campaignId"].as_str().filter(|_| importing);
        let subject = finding.as_deref().or_else(|| action.campaign()).or_else(|| action.batch()).or(into);
        if !matches!(action, Action::Revoke { .. }) && subject.is_some_and(|id| session.queue.broken(id)) {
            return Some(problem(409, "QUEUE_HAS_FAILURE", "Còn thao tác không gửi được", "Mục này có thao tác web không nhận. Xem mục Chưa đồng bộ, bỏ thao tác đó rồi làm lại."));
        }

        match &action {
            // Giao diện xin phiên trước khi gửi tệp; trên máy thì luôn nhận cả tệp một lần.
            Action::UploadSession { finding } => {
                if !data.may_upload(finding) {
                    return None;
                }
                let (name, mime) = (body["fileName"].as_str().unwrap_or_default(), body["mimeType"].as_str().unwrap_or_default());
                let size = body["fileSize"].as_u64().and_then(|size| usize::try_from(size).ok()).unwrap_or(0);
                return Some(file_problem(name, mime, size).unwrap_or_else(|| reply(&json!({ "uploadMode": "local" }))));
            }
            // Chỉ tự bỏ được tệp còn chờ gửi; tệp đã lên web thì web thu hồi.
            Action::Revoke { finding, evidence } => {
                let id = evidence.strip_prefix("evi-cho-")?;
                let at = session.queue.ops.iter().position(|op| op.id == id && !op.sent)?;
                if session.queue.ops[at + 1..].iter().any(|op| op.finding.as_deref() == Some(finding)) {
                    return Some(problem(409, "QUEUE_PENDING_FOR_FINDING", "Còn thao tác đi sau", "Tệp này đi kèm thao tác đã xếp hàng phía sau. Bỏ thao tác đó trước."));
                }
                session.drop_ops(id);
                return Some(answered(204, &Value::Null));
            }
            // Bỏ một mục vừa thêm mà web chưa biết thì chỉ cần không gửi nữa.
            Action::Unwatch { id, .. } => {
                if let Some(op) = id.strip_prefix("wt-cho-").filter(|op| session.queue.ops.iter().any(|item| item.id == *op && !item.sent)) {
                    session.drop_ops(op);
                    return Some(answered(204, &Value::Null));
                }
            }
            _ => {}
        }

        let key = header("idempotency-key").map(str::to_string);
        // Giao diện gửi lại cùng một khóa thì trả hồ sơ hiện tại, không xếp thêm lần nữa.
        if let Some(queued) = key.as_ref().and_then(|key| session.queue.ops.iter().find(|op| &op.id == key)) {
            return match &finding {
                Some(finding) => data.answer(&format!("/api/v1/findings/{finding}")),
                None => data.answer_again(&action, queued),
            };
        }
        let id = key.or_else(random_id)?;
        let mut file = None;
        if matches!(action, Action::Upload { .. }) {
            let Some(part) = header("content-type").and_then(|kind| multipart::parse(kind, &request.body)) else {
                return Some(problem(422, "EVIDENCE_REQUIRED", "Thiếu tệp minh chứng", "Yêu cầu phải chứa một tệp multipart."));
            };
            if let Some(refused) = file_problem(&part.file_name, &part.mime, part.content.len()) {
                return Some(refused);
            }
            if session.vault.write(&Op::blob(&id), part.content).is_err() {
                return Some(problem(500, "QUEUE_NOT_SAVED", "Chưa lưu được trên máy", "Không ghi được tệp xuống máy. Kiểm tra dung lượng đĩa rồi thử lại."));
            }
            file = Some(PendingFile { sha256: hex(digest(&SHA256, part.content).as_ref()), name: part.file_name, mime: part.mime, size: part.content.len() });
        }
        // Nhiều tệp trên cùng hồ sơ thì tên tệp là thứ phân biệt các dòng.
        let what = data.label(&action, &body);
        let op = Op {
            label: match &file {
                Some(file) => format!("{what} ({})", file.name),
                None => what,
            },
            base_version: finding.as_deref().and_then(|finding| data.version(finding)),
            id,
            method: request.method.clone(),
            path: path.to_string(),
            body,
            finding,
            created_at: iso(now),
            file,
            attempts: 0,
            sent: false,
            failure: None,
        };
        let applied = data.apply(&action, &op);
        if !matches!(applied, Applied::Done { .. }) {
            let _ = session.vault.delete(&Op::blob(&op.id));
        }
        match applied {
            Applied::Done { data, status, answer } => {
                session.queue.ops.push(op);
                if !session.keep_queue() {
                    session.queue.ops.pop();
                    return Some(problem(500, "QUEUE_NOT_SAVED", "Chưa lưu được trên máy", "Không ghi được thao tác xuống máy. Kiểm tra dung lượng đĩa rồi thử lại."));
                }
                session.data = Some(Arc::new(*data));
                drop(guard);
                self.send_later();
                Some(answered(status, &answer))
            }
            Applied::NotHere => None,
            // Đang có mạng và chưa xếp gì cho hồ sơ này thì để web trả lời, vì dữ liệu trên web có thể mới hơn.
            Applied::Refused(refused) => {
                let waiting = op.subject().or_else(|| action.batch()).is_some_and(|subject| session.queue.holds(subject));
                (session.offline || waiting).then_some(refused)
            }
        }
    }

    /// Xếp dòng nhật ký của một lần xuất báo cáo. `false` khi không ghi được xuống máy.
    pub(super) fn record_export(&self, number: u64, done: &Exported, taken_at: &str) -> bool {
        let Some(id) = random_id() else { return false };
        let at = iso(self.now());
        let op = Op {
            id,
            method: "POST".into(),
            path: EXPORT_LOG.into(),
            body: json!({ "format": done.format, "section": done.section, "rowCount": done.rows, "takenAt": taken_at, "exportedAt": at }),
            finding: None,
            base_version: None,
            label: format!("Nhật ký xuất báo cáo {}: {} dòng", done.format.to_ascii_uppercase(), done.rows),
            created_at: at,
            file: None,
            attempts: 0,
            sent: false,
            failure: None,
        };
        let mut guard = self.session();
        let Some(session) = guard.as_mut().filter(|session| session.number == number) else { return false };
        session.queue.ops.push(op);
        let saved = session.keep_queue();
        if !saved {
            session.queue.ops.pop();
        }
        drop(guard);
        if saved {
            self.send_later();
        }
        saved
    }

    /// `/_app/queue/discard`: bỏ một thao tác chưa gửi, kèm những cái dựa trên nó.
    pub(super) fn discard(&self, body: &[u8]) -> AppResponse {
        let id = serde_json::from_slice::<Value>(body).ok().and_then(|body| body["id"].as_str().map(str::to_string)).unwrap_or_default();
        let found = self.session().as_mut().is_some_and(|session| session.drop_ops(&id));
        if !found {
            return problem(404, "QUEUE_ITEM_NOT_FOUND", "Không tìm thấy thao tác", "Thao tác này đã được gửi hoặc đã bỏ.");
        }
        self.send_later();
        reply(&remote::app::Layer::status(self))
    }

    /// Tệp còn chờ gửi, mở xem từ kho.
    pub(super) fn pending_file(&self, id: &str) -> Option<AppResponse> {
        let guard = self.session();
        let session = guard.as_ref()?;
        let op = session.queue.ops.iter().find(|op| op.id == id)?;
        let file = op.file.as_ref()?;
        let body = session.vault.read(&Op::blob(&op.id)).ok()??;
        let headers = [("content-type", file.mime.as_str()), ("content-disposition", "inline"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
        Some(AppResponse { status: 200, headers: headers.map(|(name, value)| (name.to_string(), value.to_string())).to_vec(), body })
    }

    /// Gửi các thao tác đang chờ theo thứ tự. Chạy trong `sync`, trước khi tải bản chụp mới.
    pub(super) async fn flush(&self, number: u64) -> Result<(), Stopped> {
        let mut postponed: Vec<Op> = Vec::new();
        let mut refreshed = false;
        loop {
            // Giữ khóa danh tính suốt lần gửi, để phiên đăng nhập không đổi giữa chừng.
            let _identity = self.0.identity.read().await;
            let Some((op, vault, me)) = self.next_op(number, &postponed) else { return Ok(()) };
            match self.deliver(&op, &vault, &me).await {
                Delivery::Sent(ids) => self.update(number, |session| {
                    if let Some(sent) = session.queue.ops.iter_mut().find(|item| item.id == op.id) {
                        sent.sent = true;
                    }
                    session.queue.ids.extend(ids);
                    session.writes += 1;
                    session.offline = false;
                    session.keep_queue();
                }),
                Delivery::Rejected(failure) => self.update(number, |session| {
                    if let Some(rejected) = session.queue.ops.iter_mut().find(|item| item.id == op.id) {
                        rejected.failure = Some(failure);
                    }
                    session.writes += 1;
                    session.keep_queue();
                    session.rebuild();
                }),
                Delivery::Later => postponed.push(op),
                Delivery::Unreachable => return Err(Stopped::Unreachable),
                Delivery::SignIn if !refreshed => {
                    refreshed = true;
                    if self.ask("POST", "/api/v1/auth/refresh").await?.status >= 300 {
                        return Err(Stopped::NeedsLogin);
                    }
                }
                Delivery::SignIn => return Err(Stopped::NeedsLogin),
                Delivery::Disabled => return Err(Stopped::Disabled),
            }
        }
    }

    /// Thao tác kế tiếp được phép gửi, đã thay mã tạm bằng mã thật, và đã ghi là có thử.
    fn next_op(&self, number: u64, postponed: &[Op]) -> Option<(Op, Arc<Vault>, Value)> {
        let mut guard = self.session();
        let session = guard.as_mut().filter(|session| session.number == number)?;
        let id = session
            .queue
            .unsent()
            .into_iter()
            .find(|(op, state)| *state == State::Waiting && !postponed.iter().any(|earlier| op.goes_after(earlier)))?
            .0
            .id
            .clone();
        let op = session.queue.ops.iter_mut().find(|op| op.id == id)?;
        op.attempts += 1;
        let mut ready = op.clone();
        ready.path = session.queue.real(&ready.path);
        ready.body = session.queue.real_value(&ready.body);
        let me = session.data.as_ref().map(|data| data.user_id()).unwrap_or_default();
        session.keep_queue().then(|| (ready, session.vault.clone(), me))
    }

    async fn call_web(&self, method: &str, path: &str, headers: Vec<(&str, String)>, body: Vec<u8>) -> Result<AppResponse, Delivery> {
        let headers = headers.into_iter().map(|(name, value)| (name.to_string(), value)).collect();
        let request = AppRequest { method: method.into(), path_and_query: path.into(), headers, body };
        self.send(request).await.map_err(|_| Delivery::Unreachable)
    }

    /// Hồ sơ đang có trên web, để biết thao tác của mình đã tới chưa.
    async fn current_detail(&self, finding: &str) -> Result<Value, Delivery> {
        let response = self.call_web("GET", &format!("/api/v1/findings/{finding}"), Vec::new(), Vec::new()).await?;
        match response.status {
            200 => Ok(serde_json::from_slice(&response.body).unwrap_or_default()),
            401 => Err(Delivery::SignIn),
            404 => Err(Delivery::Rejected(Failure { code: "FINDING_NOT_FOUND".into(), detail: "Hồ sơ không còn trong phạm vi của bạn trên web.".into() })),
            _ => Err(Delivery::Later),
        }
    }

    async fn deliver(&self, op: &Op, vault: &Vault, me: &Value) -> Delivery {
        let outcome = match &op.file {
            Some(file) => self.deliver_file(op, file, vault).await,
            None => self.deliver_change(op, me).await,
        };
        outcome.unwrap_or_else(|stopped| stopped)
    }

    async fn deliver_change(&self, op: &Op, me: &Value) -> Result<Delivery, Delivery> {
        let finding = op.finding.as_deref().unwrap_or_default();
        // Đường đánh giá ý sai sót không kèm phiên bản, nên tự so để không ghi đè người khác.
        if op.path.ends_with("/sub-items/review") {
            let detail = self.current_detail(finding).await?;
            if detail["version"].as_u64() != op.base_version {
                if op.attempts > 1 && arrived(op, &detail, me) {
                    return Ok(Delivery::Sent(Vec::new()));
                }
                return Ok(Delivery::Rejected(Failure { code: "VERSION_CONFLICT".into(), detail: "Hồ sơ đã được người khác cập nhật. Xem lại rồi đánh giá.".into() }));
            }
        }
        let mut headers = vec![("idempotency-key", op.id.clone())];
        // Dòng nhật ký xuất đã mang giờ xuất trong thân.
        if !op.is_record() {
            headers.push(clicked(op));
        }
        let body = if op.body.is_null() {
            Vec::new()
        } else {
            headers.push(("content-type", "application/json".to_string()));
            op.body.to_string().into_bytes()
        };
        let response = self.call_web(&op.method, &op.path, headers, body).await?;
        if response.status < 300 {
            let mut ids = new_ids(op, &response);
            if op.path.ends_with("/special-case") && op.body["isSpecialCase"] == true {
                ids.extend(self.starred_target(op, &response).await);
            }
            return Ok(Delivery::Sent(ids));
        }
        // Việc xóa thứ không còn thì coi như đã xong.
        if response.status == 404 && op.method == "DELETE" {
            return Ok(Delivery::Sent(Vec::new()));
        }
        let code = code_of(&response);
        // Đã gửi một lần mà không nhận được câu trả lời: xem web đã làm chưa trước khi báo xung đột.
        if code == "VERSION_CONFLICT" && op.attempts > 1 && arrived(op, &self.current_detail(finding).await?, me) {
            return Ok(Delivery::Sent(Vec::new()));
        }
        // Tệp vừa gửi còn đang quét thì lệnh duyệt chờ quét xong.
        if code == "EVIDENCE_REQUIRED_FOR_WORKFLOW" {
            let detail = self.current_detail(finding).await?;
            if detail["evidences"].as_array().is_some_and(|list| list.iter().any(|item| item["status"] == "QUARANTINED")) {
                return Ok(Delivery::Later);
            }
        }
        Ok(refusal(&response))
    }

    /// Mã thật của mục theo dõi web tự thêm khi đánh dấu sao. Không lấy được thì thôi.
    async fn starred_target(&self, op: &Op, response: &AppResponse) -> Option<(String, String)> {
        let finding: Value = serde_json::from_slice(&response.body).ok()?;
        let key = format!("CUSTOMER:{}:{}", finding["branchCode"].as_str()?, finding["cif"].as_str()?);
        let work = self.call_web("GET", "/api/v1/workspace/my-work", Vec::new(), Vec::new()).await.ok()?;
        let work: Value = serde_json::from_slice(&work.body).ok()?;
        let target = work["watchTargets"].as_array()?.iter().find(|item| item["targetKey"] == key.as_str())?;
        Some((format!("wt-sao-{}", op.id), target["id"].as_str()?.to_string()))
    }

    async fn deliver_file(&self, op: &Op, file: &PendingFile, vault: &Vault) -> Result<Delivery, Delivery> {
        let finding = op.finding.as_deref().unwrap_or_default();
        let Ok(Some(content)) = vault.read(&Op::blob(&op.id)) else {
            return Ok(Delivery::Rejected(Failure { code: "FILE_LOST".into(), detail: "Không đọc được tệp đã lưu trên máy. Chọn lại tệp rồi tải lên.".into() }));
        };
        // Lần trước có thể đã tới web mà mất câu trả lời. Lần đầu thì tệp trùng nội dung là ý của người dùng.
        if op.attempts > 1 {
            let detail = self.current_detail(finding).await?;
            let there = detail["evidences"].as_array().and_then(|list| list.iter().find(|item| item["sha256Checksum"] == file.sha256.as_str() && item["status"] != "REVOKED"));
            if let Some(evidence) = there {
                return Ok(Delivery::Sent(file_ids(op, evidence)));
            }
        }
        let json_call = |path: String, body: Value, mut headers: Vec<(&'static str, String)>| async move {
            headers.push(("content-type", "application/json".to_string()));
            let response = self.call_web("POST", &path, headers, body.to_string().into_bytes()).await?;
            if response.status >= 300 {
                return Err(refusal(&response));
            }
            Ok::<Value, Delivery>(serde_json::from_slice(&response.body).unwrap_or_default())
        };
        let meta = json!({ "fileName": file.name, "mimeType": file.mime, "fileSize": file.size, "sha256Checksum": file.sha256 });
        let session = json_call(format!("/api/v1/findings/{finding}/evidence/upload-session"), meta, Vec::new()).await?;
        let evidence = if session["uploadMode"] == "google-drive" {
            let headers = vec![("content-type", file.mime.clone()), ("content-range", format!("bytes 0-{}/{}", file.size - 1, file.size))];
            let stored = self.call_web("PUT", session["uploadUrl"].as_str().unwrap_or_default(), headers, content).await?;
            if stored.status >= 300 {
                return Ok(Delivery::Later);
            }
            let done = json!({
                "driveFileId": session["driveFileId"], "fileName": session["fileName"], "mimeType": session["mimeType"],
                "fileSize": session["fileSize"], "sha256Checksum": session["sha256Checksum"],
            });
            json_call(format!("/api/v1/findings/{finding}/evidence/complete"), done, vec![clicked(op)]).await?
        } else {
            let boundary = format!("auditbgs-{}", random_id().ok_or(Delivery::Later)?);
            let headers = vec![("content-type", format!("multipart/form-data; boundary={boundary}")), clicked(op)];
            let body = multipart::build(&boundary, &file.name, &file.mime, &content);
            let response = self.call_web("POST", &format!("/api/v1/findings/{finding}/evidence"), headers, body).await?;
            if response.status >= 300 {
                return Ok(refusal(&response));
            }
            serde_json::from_slice(&response.body).unwrap_or_default()
        };
        Ok(Delivery::Sent(file_ids(op, &evidence)))
    }
}

/// Giờ người dùng bấm, để web ghi vào nhật ký.
fn clicked(op: &Op) -> (&'static str, String) {
    ("x-client-action-at", op.created_at.clone())
}

/// Lời từ chối của web: tạm thời thì để lại, còn lại thì ghi lý do cho người dùng.
fn refusal(response: &AppResponse) -> Delivery {
    let code = code_of(response);
    match response.status {
        401 => Delivery::SignIn,
        403 if code == "USER_DISABLED" => Delivery::Disabled,
        429 | 500..=599 => Delivery::Later,
        _ if code == "IDEMPOTENCY_IN_PROGRESS" => Delivery::Later,
        status => {
            let body: Value = serde_json::from_slice(&response.body).unwrap_or_default();
            let detail = body["detail"].as_str().or_else(|| body["title"].as_str()).map(str::to_string);
            Delivery::Rejected(Failure { detail: detail.unwrap_or_else(|| format!("Bản web trả lỗi {status}.")), code })
        }
    }
}

/// Web đã có dấu vết của thao tác này do chính người này làm.
fn arrived(op: &Op, detail: &Value, me: &Value) -> bool {
    if op.path.ends_with("/sub-items") {
        let typed = op.body["content"].as_str().map(str::trim);
        return detail["subItems"].as_array().is_some_and(|list| list.iter().any(|item| item["content"].as_str() == typed));
    }
    let command = if op.path.ends_with("/sub-items/review") {
        "REVIEW_SUB_ITEMS".to_string()
    } else if op.path.ends_with("/special-case") {
        "SET_SPECIAL_CASE".to_string()
    } else {
        op.path.rsplit('/').next().unwrap_or_default().to_ascii_uppercase().replace('-', "_")
    };
    let since = earlier(&op.created_at, CLOCK_SLACK);
    detail["history"].as_array().is_some_and(|list| {
        list.iter().any(|event| event["command"] == command.as_str() && &event["actorUserId"] == me && event["createdAt"].as_str().is_some_and(|at| at >= since.as_str()))
    })
}

/// Lùi một mốc ISO đi một số giây. Đủ chính xác để so với đồng hồ của web.
fn earlier(at: &str, seconds: u64) -> String {
    let number = |range: std::ops::Range<usize>| at.get(range).and_then(|text| text.parse::<u64>().ok()).unwrap_or(0);
    let (year, month, day) = (number(0..4), number(5..7), number(8..10));
    let year = if month <= 2 { year.saturating_sub(1) } else { year };
    let year_of_era = year % 400;
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + day.saturating_sub(1);
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = (year / 400 * 146_097 + day_of_era).saturating_sub(719_468);
    iso((days * DAY + number(11..13) * 3600 + number(14..16) * 60 + number(17..19)).saturating_sub(seconds))
}

/// Mã thật của thứ vừa tạo, để các thao tác sau trỏ đúng.
fn new_ids(op: &Op, response: &AppResponse) -> Vec<(String, String)> {
    let body: Value = serde_json::from_slice(&response.body).unwrap_or_default();
    // Bản web mới giữ mã máy đặt; bản cũ tự đặt mã khác.
    if op.method == "POST" && op.path == "/api/v1/admin/campaigns" {
        return match (op.body["id"].as_str(), body["id"].as_str()) {
            (Some(ours), Some(theirs)) if ours != theirs => vec![(ours.to_string(), theirs.to_string())],
            _ => Vec::new(),
        };
    }
    if op.path.ends_with("/sub-items") {
        let typed = op.body["content"].as_str().map(str::trim);
        let made = body["subItems"].as_array().and_then(|list| list.iter().rev().find(|item| item["content"].as_str() == typed));
        return made.and_then(|item| item["id"].as_str()).map(|id| (format!("sub-cho-{}", op.id), id.to_string())).into_iter().collect();
    }
    if op.path == "/api/v1/imports/findings/stage" {
        return op.body["clientBatchId"].as_str().zip(body["id"].as_str()).map(|(ours, theirs)| (ours.to_string(), theirs.to_string())).into_iter().collect();
    }
    if op.path == "/api/v1/imports/findings" {
        // Ghép theo khóa nghiệp vụ, vì web có thể bỏ dòng trùng mà máy không thấy.
        let ours: HashMap<String, &str> = op.body["rows"]
            .as_array()
            .into_iter()
            .flatten()
            .zip(op.body["clientIds"].as_array().into_iter().flatten())
            .filter_map(|(row, id)| Some((key_of(row), id.as_str()?)))
            .collect();
        return body["findings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|finding| {
                let (mine, theirs) = (*ours.get(&key_of(finding))?, finding["id"].as_str()?);
                (mine != theirs).then(|| (mine.to_string(), theirs.to_string()))
            })
            .collect();
    }
    if op.method == "PUT" && op.path.starts_with("/api/v1/workspace/") {
        return body["id"].as_str().map(|id| (format!("wt-cho-{}", op.id), id.to_string())).into_iter().collect();
    }
    Vec::new()
}

fn file_ids(op: &Op, evidence: &Value) -> Vec<(String, String)> {
    let pairs = [("evi-cho-", &evidence["id"]), ("cho-", &evidence["driveFileId"])];
    pairs.iter().filter_map(|(prefix, real)| Some((format!("{prefix}{}", op.id), real.as_str()?.to_string()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_written_as_the_web_writes_them() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_798_000_000), "2026-12-23T04:26:40.000Z");
        assert_eq!(iso(951_782_400), "2000-02-29T00:00:00.000Z");
        assert_eq!(earlier("2027-01-01T00:05:00.000Z", 600), "2026-12-31T23:55:00.000Z");
        assert_eq!(earlier("2000-03-01T00:00:00.000Z", 1), "2000-02-29T23:59:59.000Z");
    }

    #[test]
    fn files_the_web_would_refuse_are_refused_here_too() {
        assert!(file_problem("a.PDF", "application/pdf", 10).is_none());
        for (name, mime, size) in [("a.pdf", "application/pdf", 0), ("a.pdf", "image/png", 10), ("a.exe", "application/pdf", 10), ("a.exe.pdf", "application/pdf", 10), ("../a.pdf", "application/pdf", 10)] {
            assert!(file_problem(name, mime, size).is_some(), "{name} {mime} {size}");
        }
    }
}
