//! Thao tác đã làm trên máy và còn chờ gửi lên web. Cả hàng đợi nằm trong kho mã hóa, nên tắt máy
//! giữa chừng không mất và trên đĩa không có chữ nào đọc được.

use std::collections::BTreeMap;
use std::io;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::vault::Vault;

/// Tên mục trong kho giữ hàng đợi.
pub const NAME: &str = "hang-doi";
/// Đầu đường dẫn của các thao tác nhập hồ sơ.
const IMPORTS: &str = "/api/v1/imports/findings";
/// Đường ghi nhật ký của một lần xuất báo cáo trên máy.
pub const EXPORT_LOG: &str = "/api/v1/reports/exports/log";

/// Lý do web không nhận một thao tác.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Failure {
    pub code: String,
    pub detail: String,
}

/// Tệp minh chứng đang chờ gửi. Nội dung nằm ở mục riêng trong kho.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingFile {
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Op {
    /// Cũng là khóa chống gửi trùng.
    pub id: String,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub body: Value,
    pub finding: Option<String>,
    /// Phiên bản hồ sơ lúc bấm, trước khi thao tác này đổi nó.
    pub base_version: Option<u64>,
    /// Dòng mô tả để người dùng nhận ra việc của mình.
    pub label: String,
    pub created_at: String,
    #[serde(default)]
    pub file: Option<PendingFile>,
    #[serde(default)]
    pub attempts: u32,
    /// Web đã nhận; giữ lại tới khi bản chụp mới gồm nó.
    #[serde(default)]
    pub sent: bool,
    #[serde(default)]
    pub failure: Option<Failure>,
}

impl Op {
    /// Tên mục trong kho giữ nội dung tệp của thao tác này.
    pub fn blob(id: &str) -> String {
        format!("tep-cho:{id}")
    }

    /// Dòng nhật ký bắt buộc: không đổi dữ liệu, và không bỏ được khi web chưa trả lời.
    pub fn is_record(&self) -> bool {
        self.path == EXPORT_LOG
    }

    /// Chữ người dùng đã gõ, để chép lại khi phải làm lại.
    pub fn note(&self) -> String {
        ["resolutionNotes", "reason", "reviewNote", "content", "decisionNumber", "notes"]
            .iter()
            .find_map(|name| self.body[*name].as_str())
            .unwrap_or_default()
            .to_string()
    }

    /// Thao tác này đặt mã đó cho một lô hay hồ sơ nhập trên máy.
    fn made(&self, id: &str) -> bool {
        self.body["clientBatchId"] == id || self.body["clientIds"].as_array().is_some_and(|ids| ids.iter().any(|item| item == id))
    }

    /// Thao tác đụng tới thứ mang mã này, kể cả thứ do chính nó tạo ra mà web chưa biết.
    fn covers(&self, id: &str) -> bool {
        self.subject() == Some(id) || self.made(id)
    }

    /// Đường dẫn hay thân dùng thứ do thao tác kia tạo: mã tạm như `wt-cho-<mã>`, lô nhập tạm, hồ sơ
    /// vừa nhập, hoặc chuyên đề mà lô nhập đưa hồ sơ vào.
    fn uses(&self, earlier: &Op) -> bool {
        ["cho-", "sao-"].iter().any(|mark| self.path.contains(&format!("{mark}{}", earlier.id)))
            || earlier.body["clientBatchId"].as_str().is_some_and(|batch| self.path.contains(batch))
            || self.finding.as_deref().is_some_and(|finding| earlier.made(finding))
            || (self.path.starts_with(IMPORTS) && self.body["rows"][0]["campaignId"].as_str().is_some_and(|id| earlier.campaign() == Some(id)))
    }

    /// Chuyên đề mà thao tác đụng tới. Lệnh tạo mang mã trong thân, các lệnh sau mang mã trên đường dẫn.
    fn campaign(&self) -> Option<&str> {
        match self.path.strip_prefix("/api/v1/admin/campaigns")?.strip_prefix('/') {
            Some(rest) => rest.split('/').next(),
            None => self.body["id"].as_str(),
        }
    }

    /// Mã mẫu báo cáo máy đặt cho lệnh lưu mẫu.
    fn report(&self) -> Option<&str> {
        (self.path == "/api/v1/reports/definitions").then(|| self.body["id"].as_str()).flatten()
    }

    /// Hồ sơ, chuyên đề hoặc mẫu báo cáo mà thao tác đụng tới.
    pub fn subject(&self) -> Option<&str> {
        self.finding.as_deref().or_else(|| self.campaign()).or_else(|| self.report())
    }

    /// Dựa trên thao tác kia: cùng hồ sơ hay chuyên đề, hoặc dùng mã tạm của nó. Cái kia hỏng thì cái này dừng theo.
    pub fn rests_on(&self, earlier: &Op) -> bool {
        (self.subject().is_some() && self.subject() == earlier.subject()) || self.uses(earlier)
    }

    /// Phải gửi sau thao tác kia. Các việc không gắn hồ sơ (danh sách cá nhân, chuyên đề) cũng giữ đúng thứ tự với nhau.
    pub fn goes_after(&self, earlier: &Op) -> bool {
        self.finding == earlier.finding || self.uses(earlier)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Waiting,
    Failed,
    /// Đứng sau một thao tác hỏng mà nó dựa vào.
    Blocked,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Failed => "failed",
            Self::Blocked => "blocked",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Queue {
    pub ops: Vec<Op>,
    /// Mã tạm máy đặt, ứng với mã thật web trả về.
    #[serde(default)]
    pub ids: BTreeMap<String, String>,
}

impl Queue {
    pub fn load(vault: &Vault) -> io::Result<Self> {
        match vault.read(NAME)? {
            Some(bytes) => Ok(serde_json::from_slice(&bytes)?),
            None => Ok(Self::default()),
        }
    }

    pub fn save(&self, vault: &Vault) -> io::Result<()> {
        vault.write(NAME, &serde_json::to_vec(self)?)
    }

    /// Các thao tác web chưa nhận, kèm việc nó đang chờ gửi, đã hỏng hay đứng sau cái hỏng.
    pub fn unsent(&self) -> Vec<(&Op, State)> {
        let mut lost: Vec<&Op> = Vec::new();
        self.ops
            .iter()
            .filter(|op| !op.sent)
            .map(|op| {
                let state = if lost.iter().any(|earlier| op.rests_on(earlier)) {
                    State::Blocked
                } else if op.failure.is_some() {
                    State::Failed
                } else {
                    State::Waiting
                };
                if state != State::Waiting {
                    lost.push(op);
                }
                (op, state)
            })
            .collect()
    }

    pub fn pending(&self) -> usize {
        self.unsent().iter().filter(|(_, state)| *state == State::Waiting).count()
    }

    /// Còn thao tác đổi dữ liệu đang chờ gửi, nên bản trên máy đi trước web. Dòng nhật ký không tính.
    pub fn changes_waiting(&self) -> bool {
        self.unsent().iter().any(|(op, state)| *state == State::Waiting && !op.is_record())
    }

    /// Hồ sơ, chuyên đề, mẫu báo cáo hoặc lô nhập còn thao tác chưa lên web.
    pub fn holds(&self, subject: &str) -> bool {
        self.ops.iter().any(|op| !op.sent && op.covers(subject))
    }

    /// Thứ mang mã này có thao tác web không nhận.
    pub fn broken(&self, subject: &str) -> bool {
        self.ops.iter().any(|op| !op.sent && op.failure.is_some() && op.covers(subject))
    }

    /// Bỏ một thao tác chưa gửi và mọi thao tác sau dựa trên nó.
    pub fn discard(&mut self, id: &str) -> Vec<Op> {
        let droppable = |op: &Op| !op.sent && (!op.is_record() || op.failure.is_some());
        let Some(at) = self.ops.iter().position(|op| op.id == id && droppable(op)) else { return Vec::new() };
        let mut removed: Vec<Op> = Vec::new();
        let mut index = 0;
        self.ops.retain(|op| {
            let goes = index == at || (index > at && !op.sent && removed.iter().any(|gone| op.rests_on(gone)));
            index += 1;
            if goes {
                removed.push(op.clone());
            }
            !goes
        });
        removed
    }

    /// Bỏ các thao tác web đã nhận và trả chúng ra để dọn tệp đi kèm.
    pub fn settle(&mut self) -> Vec<Op> {
        let (sent, kept) = std::mem::take(&mut self.ops).into_iter().partition(|op| op.sent);
        self.ops = kept;
        sent
    }

    /// Thay mã tạm trong đường dẫn bằng mã web đã cấp.
    pub fn real(&self, text: &str) -> String {
        let mut pairs: Vec<(&String, &String)> = self.ids.iter().collect();
        // Mã dài thay trước, vì mã ngắn có thể nằm trong mã dài.
        pairs.sort_by_key(|(temporary, _)| std::cmp::Reverse(temporary.len()));
        pairs.into_iter().fold(text.to_string(), |text, (temporary, real)| text.replace(temporary.as_str(), real))
    }

    pub fn real_value(&self, value: &Value) -> Value {
        if self.ids.is_empty() {
            return value.clone();
        }
        serde_json::from_str(&self.real(&value.to_string())).unwrap_or_else(|_| value.clone())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn op(id: &str, finding: &str, sent: bool, failed: bool) -> Op {
        Op {
            id: id.into(),
            method: "POST".into(),
            path: format!("/api/v1/findings/{finding}/sub-items"),
            body: json!({ "content": id }),
            finding: Some(finding.into()),
            base_version: Some(1),
            label: id.into(),
            created_at: "2026-12-23T00:00:00.000Z".into(),
            file: None,
            attempts: 0,
            sent,
            failure: failed.then(|| Failure { code: "X".into(), detail: "y".into() }),
        }
    }

    #[test]
    fn a_failure_blocks_only_later_work_on_the_same_finding_and_discarding_takes_it_along() {
        let mut queue = Queue { ops: vec![op("a", "f1", true, false), op("b", "f1", false, true), op("c", "f2", false, false), op("d", "f1", false, false)], ..Queue::default() };
        let states: Vec<(&str, &str)> = queue.unsent().iter().map(|(op, state)| (op.id.as_str(), state.name())).collect();
        assert_eq!(states, [("b", "failed"), ("c", "waiting"), ("d", "blocked")]);
        assert_eq!(queue.pending(), 1);
        assert_eq!(queue.discard("b").iter().map(|op| op.id.as_str()).collect::<Vec<_>>(), ["b", "d"]);
        assert_eq!(queue.ops.iter().map(|op| op.id.as_str()).collect::<Vec<_>>(), ["a", "c"]);
        assert!(queue.discard("a").is_empty(), "cái đã gửi không bỏ được");
    }

    #[test]
    fn list_work_using_the_temporary_id_of_a_failed_entry_stops_with_it() {
        let personal = |id: &str, path: &str, failed: bool| Op { finding: None, path: path.into(), ..op(id, "", false, failed) };
        let list = "/api/v1/workspace/watch-targets";
        let mut queue = Queue { ops: vec![personal("theo-1", list, true), personal("theo-2", list, false), personal("theo-3", &format!("{list}/wt-cho-theo-1/priority"), false)], ..Queue::default() };
        let states: Vec<&str> = queue.unsent().iter().map(|(_, state)| state.name()).collect();
        assert_eq!(states, ["failed", "waiting", "blocked"]);
        assert_eq!(queue.discard("theo-1").iter().map(|op| op.id.as_str()).collect::<Vec<_>>(), ["theo-1", "theo-3"]);
    }

    #[test]
    fn an_export_record_can_only_be_dropped_after_the_web_refused_it() {
        let record = |id: &str, failed: bool| Op { finding: None, path: EXPORT_LOG.into(), ..op(id, "", false, failed) };
        let mut queue = Queue { ops: vec![record("a", false), record("b", true)], ..Queue::default() };
        assert!(queue.discard("a").is_empty());
        assert_eq!(queue.discard("b").len(), 1);
        assert_eq!((queue.pending(), queue.changes_waiting()), (1, false));
    }

    #[test]
    fn a_longer_temporary_id_is_replaced_before_a_shorter_one_inside_it() {
        let queue = Queue { ids: [("cho-1".to_string(), "d-9".to_string()), ("evi-cho-1".to_string(), "evi-9".to_string())].into(), ..Queue::default() };
        assert_eq!(queue.real("/evidence/evi-cho-1/cho-1"), "/evidence/evi-9/d-9");
    }
}
