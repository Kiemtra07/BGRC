//! Cùng tệp, cùng lô nhập: máy phải trả cùng lỗi và cùng hồ sơ như web. Tệp chuẩn do
//! `tests/contract/local-import-parity.test.ts` sinh từ máy chủ TypeScript.

use serde_json::{json, Value};

use super::{classify, Applied};
use crate::import::{self, schema};
use crate::query::Snapshot;
use crate::queue::Op;
use crate::time::iso;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../tests/fixtures/so-sanh-nhap.json")).unwrap()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len() / 2).map(|at| u8::from_str_radix(&text[at * 2..at * 2 + 2], 16).unwrap()).collect()
}

fn short(value: &Value) -> String {
    value.to_string().chars().take(700).collect()
}

fn snapshot(account: &Value) -> Snapshot {
    let pages: Vec<Vec<u8>> = account["pages"].as_array().unwrap().iter().map(|page| serde_json::to_vec(page).unwrap()).collect();
    Snapshot::from_pages(&pages).unwrap()
}

/// Mã lô và mã dòng tạm mỗi nơi tự đặt, nên bỏ đi như tệp chuẩn đã bỏ.
fn anonymous(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(name, field)| {
                    let random = name == "id" && field.as_str().is_some_and(|id| id.starts_with("batch-") || id.starts_with("stage-"));
                    let value = match name.as_str() {
                        "batchId" | "importBatchId" => json!("<lô>"),
                        _ if random => json!("<mã>"),
                        _ => anonymous(field),
                    };
                    (name.clone(), value)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(anonymous).collect()),
        other => other.clone(),
    }
}

fn read(data: &Snapshot, path: &str) -> Value {
    serde_json::from_slice(&data.answer(path).unwrap_or_else(|| panic!("không trả lời được {path}")).body).unwrap()
}

/// Một thao tác như hàng đợi sẽ xếp: thân của giao diện cộng mã do máy đặt.
fn operation(path: &str, body: &Value, now: u64) -> Op {
    Op {
        id: "op".into(),
        method: "POST".into(),
        path: path.into(),
        body: body.clone(),
        finding: None,
        base_version: None,
        label: String::new(),
        created_at: iso(now),
        file: None,
        attempts: 0,
        sent: false,
        failure: None,
    }
}

/// Áp trên máy. Trả dữ liệu mới, mã trạng thái và thân câu trả lời.
fn run(data: &Snapshot, op: &Op) -> (Option<Snapshot>, u16, Value) {
    let action = classify(&op.method, &op.path).unwrap_or_else(|| panic!("máy không nhận {}", op.path));
    match data.apply(&action, op) {
        Applied::Done { data, status, answer } => (Some(*data), status, answer),
        Applied::Refused(refused) => (None, refused.status, serde_json::from_slice(&refused.body).unwrap()),
        Applied::NotHere => panic!("máy trả lại cho web: {}", op.path),
    }
}

fn same_answer(status: u16, got: &Value, web_status: &Value, web: &Value, label: &str) {
    assert_eq!(u64::from(status), web_status.as_u64().unwrap(), "{label}: {}", short(got));
    if status >= 400 {
        for field in ["code", "title", "detail", "invalidParams"] {
            assert_eq!(got[field], web[field], "{label}: {field}");
        }
    } else {
        assert_eq!(anonymous(got), *web, "{label}");
    }
}

#[test]
fn imported_findings_match_the_web() {
    let fixture = fixture();
    let now = fixture["now"].as_u64().unwrap();
    for account in fixture["accounts"].as_array().unwrap() {
        let cases = account["imports"].as_array().unwrap();
        assert!(cases.len() >= 18);
        for case in cases {
            let label = format!("{} / {}", account["user"].as_str().unwrap(), case["label"].as_str().unwrap());
            let mut body = case["body"].clone();
            body["clientBatchId"] = json!("batch-may");
            let data = snapshot(account);
            let (next, status, answer) = run(&data, &operation("/api/v1/imports/findings", &body, now));
            same_answer(status, &answer, &case["status"], &case["response"], &label);
            let shown = next.as_ref().unwrap_or(&data);
            for detail in case["details"].as_array().unwrap() {
                let id = detail["finding"]["id"].as_str().unwrap();
                assert_eq!(anonymous(&read(shown, &format!("/api/v1/findings/{id}"))), detail["finding"], "{label}");
                assert_eq!(read(shown, &format!("/api/v1/findings/{id}/approval-route")), detail["route"], "{label}");
            }
            let listed: Vec<Value> = read(shown, "/api/v1/findings?limit=100")["items"].as_array().unwrap().iter().map(|item| item["id"].clone()).collect();
            assert_eq!(json!(listed), case["listed"], "{label}");
            assert_eq!(read(shown, "/api/v1/bootstrap")["summary"], case["summary"], "{label}");
        }
    }
}

#[test]
fn a_staged_batch_is_checked_and_saved_like_the_web() {
    let fixture = fixture();
    let now = fixture["now"].as_u64().unwrap();
    for account in fixture["accounts"].as_array().unwrap() {
        let user = account["user"].as_str().unwrap();
        let stage = &account["stages"][0];
        let count = stage["rows"].as_array().unwrap().len();
        let ids: Vec<String> = (1..=count).map(|n| format!("find-00000000-0000-4000-9000-{n:012}")).collect();
        let body = json!({ "sourceFileName": "lon.xlsx", "sourceType": "XLSX", "rows": stage["rows"], "clientBatchId": "batch-may", "clientIds": ids });
        let (next, status, answer) = run(&snapshot(account), &operation("/api/v1/imports/findings/stage", &body, now));
        same_answer(status, &answer, &stage["status"], &stage["batch"], user);
        let mut data = next.unwrap();
        let view = "/api/v1/imports/findings/batch-may/staging";
        let got = anonymous(&read(&data, view));
        for (mine, web) in got["items"].as_array().unwrap().iter().zip(stage["view"]["items"].as_array().unwrap()) {
            assert_eq!(mine, web, "{user}");
        }
        assert_eq!(got, stage["view"], "{user}");
        for commit in stage["commits"].as_array().unwrap() {
            let label = format!("{user} / {}", commit["dto"]);
            let (next, status, answer) = run(&data, &operation("/api/v1/imports/findings/batch-may/commit", &commit["dto"], now));
            same_answer(status, &answer, &commit["status"], &commit["response"], &label);
            data = next.unwrap_or(data);
            assert_eq!(anonymous(&read(&data, view)), commit["view"], "{label}");
        }
        for refused in account["refused"].as_array().unwrap() {
            let mut body = refused["body"].clone();
            body["clientBatchId"] = json!("batch-may");
            let (_, status, answer) = run(&snapshot(account), &operation("/api/v1/imports/findings/stage", &body, now));
            assert_eq!((u64::from(status), &answer["code"]), (refused["status"].as_u64().unwrap(), &refused["code"]), "{user}");
        }
    }
}

#[test]
fn files_are_read_like_the_web() {
    let fixture = fixture();
    let files = fixture["files"].as_array().unwrap();
    assert_eq!(files.len(), 16);
    let mut differences = Vec::new();
    for file in files {
        let name = file["name"].as_str().unwrap();
        let body = crate::multipart::build("ranh", name, "application/octet-stream", &unhex(file["hex"].as_str().unwrap()));
        for (key, path) in [("docx", import::PREVIEWS[0]), ("document", import::PREVIEWS[1]), ("campaign", import::PREVIEWS[2])] {
            let web = &file[key];
            if web.is_null() {
                continue;
            }
            let Some(answer) = import::preview(path, "multipart/form-data; boundary=ranh", &body, &["SUPERVISOR"], true) else {
                differences.push(format!("{name} {key}: máy không nhận"));
                continue;
            };
            let got: Value = serde_json::from_slice(&answer.body).unwrap();
            let status = web["status"].as_u64().unwrap() as u16;
            let same = if status >= 400 {
                ["code", "title", "detail"].iter().all(|field| got[*field] == web["body"][*field])
            } else {
                got == web["body"]
            };
            if answer.status != status || !same {
                differences.push(format!("{name} {key}: máy {} {}\n    web {status} {}", answer.status, short(&got), short(&web["body"])));
            }
        }
    }
    assert!(differences.is_empty(), "{} chỗ lệch\n{}", differences.len(), differences.join("\n"));
}

#[test]
fn pdf_and_accounts_without_the_right_are_left_to_the_web() {
    let body = crate::multipart::build("ranh", "bien-ban.pdf", "application/pdf", b"%PDF-1.7");
    let asked = |path: &str, roles: &[&str], configure: bool| import::preview(path, "multipart/form-data; boundary=ranh", &body, roles, configure).map(|answer| answer.status);
    assert_eq!(asked(import::PREVIEWS[1], &["ADMIN"], true), None);
    assert_eq!(asked(import::PREVIEWS[2], &["ADMIN"], true), None);
    assert_eq!(asked(import::PREVIEWS[0], &["BRANCH_INPUT"], false), None);
    assert_eq!(asked(import::PREVIEWS[2], &["ADMIN"], false), None);
    assert_eq!(asked(import::PREVIEWS[0], &["ADMIN"], true), Some(422));
}

#[test]
fn each_row_is_checked_like_the_web() {
    let fixture = fixture();
    let stage = &fixture["accounts"][0]["stages"][0];
    let rows = stage["rows"].as_array().unwrap();
    assert!(rows.len() > 12);
    for (index, row) in rows.iter().enumerate() {
        let web = &stage["view"]["items"][index];
        let (parsed, errors) = match schema::finding_row(row) {
            Ok(parsed) => (parsed, Vec::new()),
            Err(issues) => (json!({}), issues.iter().map(|issue| json!([issue.path.join("."), issue.code, issue.message])).collect()),
        };
        let expected: Vec<Value> = web["errors"].as_array().unwrap().iter().map(|error| json!([error["fieldKey"], error["errorCode"], error["errorMessage"]])).collect();
        assert_eq!(errors, expected, "dòng {}", index + 1);
        assert_eq!(parsed.to_string(), web["parsedData"].to_string(), "dòng {}", index + 1);
    }
}

#[test]
fn a_refused_batch_names_the_same_fields() {
    let fixture = fixture();
    let cases = fixture["accounts"][0]["imports"].as_array().unwrap();
    let mut seen = 0;
    for case in cases.iter().filter(|case| case["response"]["code"] == "VALIDATION_ERROR") {
        let Err(issues) = schema::bulk(&case["body"]) else { panic!("{}: máy không từ chối", case["label"]) };
        let got: Vec<Value> = issues.iter().map(|issue| json!({ "name": issue.path.join("."), "reason": issue.message })).collect();
        assert_eq!(json!(got), case["response"]["invalidParams"], "{}", case["label"]);
        seen += 1;
    }
    assert!(seen >= 4);
}
