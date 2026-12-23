//! Cùng bản chụp, cùng lệnh: kết quả áp trên máy phải giống kết quả web. Tệp chuẩn do
//! `tests/contract/local-write-parity.test.ts` sinh từ máy chủ TypeScript.

use ring::digest::{digest, SHA256};
use serde_json::{json, Value};

use super::{classify, Applied};
use crate::password::hex;
use crate::query::Snapshot;
use crate::queue::{Op, PendingFile};

/// Trường của hồ sơ mà người dùng thấy và một lệnh có thể đổi.
const DETAIL: [&str; 14] = [
    "workflowStatus", "slaStatus", "allowedActions", "approvalRoute", "routeWorkflowType", "rejectedFromStage", "rejectionReason",
    "rejectedByUserName", "resolutionNotes", "isSpecialCase", "isOverdue", "version", "quantity", "evidenceCount",
];
const POINT: [&str; 6] = ["content", "order", "status", "reviewerNote", "reviewedByUserId", "reviewedByName"];
const EVIDENCE: [&str; 9] = ["fileName", "fileSize", "mimeType", "sha256Checksum", "uploadedByUserId", "uploadedByName", "uploadedByRole", "versionNumber", "status"];
const EVENT: [&str; 9] = ["command", "fromStatus", "toStatus", "actorUserId", "actorName", "actorRole", "notes", "rejectionReason", "rejectedFromStage"];
const TARGET: [&str; 11] = ["targetType", "targetKey", "label", "clusterName", "branchCode", "branchName", "cif", "customerName", "matchedFindingCount", "representativeFindingId", "isPriority"];

fn pick(value: &Value, names: &[&str]) -> Value {
    Value::Object(names.iter().filter_map(|name| value.get(*name).filter(|field| !field.is_null()).map(|field| ((*name).to_string(), field.clone()))).collect())
}

fn each(value: &Value, names: &[&str]) -> Vec<Value> {
    value.as_array().into_iter().flatten().map(|item| pick(item, names)).collect()
}

/// Mốc thời gian chạy ở hai lúc khác nhau nên không so.
fn timeless(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(fields.iter().filter(|(name, field)| !name.ends_with("At") && !field.is_null()).map(|(name, field)| (name.clone(), timeless(field))).collect()),
        Value::Array(items) => Value::Array(items.iter().map(timeless).collect()),
        other => other.clone(),
    }
}

fn finding(detail: &Value, route: &Value) -> Value {
    let mut history = each(&detail["history"], &EVENT);
    history.sort_by_key(Value::to_string);
    let mut evidences = each(&detail["evidences"], &EVIDENCE);
    evidences.sort_by_key(Value::to_string);
    json!({
        "detail": timeless(&pick(detail, &DETAIL)), "points": each(&detail["subItems"], &POINT),
        "evidences": evidences, "history": history, "route": timeless(route),
    })
}

fn work(value: &Value) -> Value {
    let ids = |name: &str| {
        let mut ids: Vec<String> = value[name].as_array().into_iter().flatten().filter_map(|item| item["id"].as_str().map(str::to_string)).collect();
        ids.sort();
        ids
    };
    json!({
        "actionable": ids("actionable"), "following": ids("following"),
        "watchTargets": each(&value["watchTargets"], &TARGET), "accepted": each(&value["accepted"], &TARGET),
    })
}

fn read(data: &Snapshot, path: &str) -> Value {
    serde_json::from_slice(&data.answer(path).unwrap_or_else(|| panic!("không trả lời được {path}")).body).unwrap()
}

fn operation(data: &Snapshot, index: usize, step: &Value, made: &[String]) -> (super::Action, Op) {
    let mut path = step["path"].as_str().unwrap().to_string();
    for (at, id) in made.iter().enumerate() {
        path = path.replace(&format!("{{{at}}}"), id);
    }
    let method = step["method"].as_str().unwrap().to_string();
    let action = classify(&method, &path).unwrap_or_else(|| panic!("máy không nhận {method} {path}"));
    let file = step["file"].as_object().map(|file| {
        let content = file["content"].as_str().unwrap().as_bytes();
        PendingFile { name: file["name"].as_str().unwrap().into(), mime: file["mime"].as_str().unwrap().into(), size: content.len(), sha256: hex(digest(&SHA256, content).as_ref()) }
    });
    let finding = action.finding().map(str::to_string);
    let op = Op {
        id: format!("op{index}"),
        method,
        path,
        body: step["body"].clone(),
        base_version: finding.as_deref().and_then(|id| data.version(id)),
        finding,
        label: String::new(),
        created_at: step["at"].as_str().unwrap().into(),
        file,
        attempts: 0,
        sent: false,
        failure: None,
    };
    (action, op)
}

/// Ghi ra đúng trường nào lệch, để khỏi dò cả khối JSON.
fn gaps(at: &str, mine: &Value, web: &Value, found: &mut Vec<String>) {
    if mine == web {
        return;
    }
    match (mine, web) {
        (Value::Object(left), Value::Object(right)) => {
            for name in left.keys().chain(right.keys().filter(|name| !left.contains_key(*name))) {
                gaps(&format!("{at}.{name}"), &mine[name], &web[name], found);
            }
        }
        (Value::Array(left), Value::Array(right)) if left.len() == right.len() => {
            for (index, (one, other)) in left.iter().zip(right).enumerate() {
                gaps(&format!("{at}[{index}]"), one, other, found);
            }
        }
        _ => found.push(format!("{at}: máy {mine}, web {web}")),
    }
}

#[test]
fn what_the_machine_does_matches_what_the_web_does() {
    let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/so-sanh-ghi.json")).unwrap();
    let scenarios = fixture["scenarios"].as_array().unwrap();
    assert!(scenarios.len() >= 6);
    let mut differences = Vec::new();
    for scenario in scenarios {
        let name = scenario["name"].as_str().unwrap();
        let pages: Vec<Vec<u8>> = scenario["pages"].as_array().unwrap().iter().map(|page| serde_json::to_vec(page).unwrap()).collect();
        let mut data = Snapshot::from_pages(&pages).unwrap();
        let mut made: Vec<String> = Vec::new();
        for (index, step) in scenario["steps"].as_array().unwrap().iter().enumerate() {
            let (action, op) = operation(&data, index, step, &made);
            match data.apply(&action, &op) {
                Applied::Done { data: next, answer, .. } => {
                    made.push(answer["id"].as_str().unwrap_or_default().to_string());
                    data = *next;
                }
                Applied::NotHere => panic!("{name}: máy không làm được {} {}", op.method, op.path),
                Applied::Refused(refused) => panic!("{name}: {} {} bị từ chối {}", op.method, op.path, String::from_utf8_lossy(&refused.body)),
            }
        }
        let mut compare = |what: &str, mine: Value, web: Value| gaps(&format!("{name}, {what}"), &mine, &web, &mut differences);
        for expected in scenario["after"]["findings"].as_array().unwrap() {
            let id = expected["id"].as_str().unwrap();
            let mine = finding(&read(&data, &format!("/api/v1/findings/{id}")), &read(&data, &format!("/api/v1/findings/{id}/approval-route")));
            let web = finding(&expected["detail"], &expected["route"]);
            for part in ["detail", "points", "evidences", "history", "route"] {
                compare(&format!("{id} {part}"), mine[part].clone(), web[part].clone());
            }
        }
        let (mine, web) = (work(&read(&data, "/api/v1/workspace/my-work")), work(&scenario["after"]["work"]));
        for part in ["actionable", "following", "watchTargets", "accepted"] {
            compare(part, mine[part].clone(), web[part].clone());
        }
        compare("thẻ số", read(&data, "/api/v1/dashboards/summary"), scenario["after"]["summary"].clone());
    }
    let shown: Vec<String> = differences.iter().take(20).map(|line| line.chars().take(400).collect()).collect();
    assert!(differences.is_empty(), "{} chỗ lệch\n{}", differences.len(), shown.join("\n"));
}
