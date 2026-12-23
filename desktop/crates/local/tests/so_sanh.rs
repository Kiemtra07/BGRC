//! Cùng dữ liệu, cùng lời gọi: câu trả lời trên máy phải giống web. Tệp chuẩn do
//! `tests/contract/local-read-parity.test.ts` sinh từ máy chủ TypeScript.

use local::query::Snapshot;
use serde_json::Value;

#[test]
fn local_answers_match_the_web() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/so-sanh.json")).unwrap();
    let accounts = fixture["accounts"].as_array().unwrap();
    assert_eq!(accounts.len(), 3);
    for account in accounts {
        let user = account["user"].as_str().unwrap();
        let pages: Vec<Vec<u8>> = account["pages"].as_array().unwrap().iter().map(|page| serde_json::to_vec(page).unwrap()).collect();
        let snapshot = Snapshot::from_pages(&pages).unwrap();
        let cases = account["cases"].as_array().unwrap();
        assert!(cases.len() > 70, "{user}: tệp chuẩn thiếu trường hợp");
        let mut differences = Vec::new();
        for case in cases {
            let path = case["path"].as_str().unwrap();
            let Some(answer) = snapshot.answer(path) else {
                differences.push(format!("{path}: không trả lời được"));
                continue;
            };
            let mut body: Value = serde_json::from_slice(&answer.body).unwrap();
            if path.starts_with("/api/v1/findings?") {
                let ids: Vec<Value> = body["items"].as_array().unwrap().iter().map(|item| item["id"].clone()).collect();
                body["items"] = Value::Array(ids);
            }
            let status = case["status"].as_u64().unwrap() as u16;
            let same = if status >= 400 { body["code"] == case["body"]["code"] } else { body == case["body"] };
            if answer.status != status || !same {
                differences.push(format!("{path}: máy {} {body}\n    web {status} {}", answer.status, case["body"]));
            }
        }
        let shown: Vec<String> = differences.iter().take(5).map(|line| line.chars().take(600).collect()).collect();
        assert!(differences.is_empty(), "{user}: {} chỗ lệch\n{}", differences.len(), shown.join("\n"));
    }
}
