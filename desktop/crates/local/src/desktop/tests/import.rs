//! Nhập hồ sơ và đọc tệp khi mất mạng, rồi gửi lên web khi có mạng lại.

use std::sync::atomic::Ordering;

use remote::app::Layer;
use remote::forward::{AppRequest, AppResponse};
use serde_json::{json, Value};

use super::{call, header_of, json_of, read, sign_in, Bench, APP, CACHED, PASSWORD};
use crate::desktop::Desktop;

const IMPORT: &str = "/api/v1/imports/findings";

/// Đăng nhập, rút mạng và để ứng dụng biết là đang mất mạng.
async fn offline() -> (Bench, Desktop) {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    bench.web.imports.store(true, Ordering::SeqCst);
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    bench.unplug();
    sync(&app).await;
    (bench, app)
}

async fn sync(app: &Desktop) -> Value {
    json_of(&call(app, "POST", "/_app/sync", Value::Null).await)["sync"].clone()
}

async fn reconnect(bench: &Bench, app: &Desktop) -> Value {
    bench.plug.send(true).unwrap();
    sync(app).await
}

fn row(cif: &str) -> Value {
    json!({
        "campaignId": "c1", "channelId": "k1", "cif": cif, "customerName": format!("Công ty {cif}"), "clusterName": "Cụm Tây Nguyên",
        "branchCode": "635", "branchName": "Chi nhánh Nam Buôn Hồ", "errorCode": "TD01.01", "errorTitle": "Thiếu chữ ký",
        "description": "Thiếu chữ ký trên biên bản.",
    })
}

fn batch(rows: Vec<Value>) -> Value {
    json!({ "sourceFileName": "nhap.xlsx", "sourceType": "XLSX", "atomic": true, "rows": rows })
}

fn unsent(app: &Desktop) -> Vec<(String, String)> {
    let list = app.status()["sync"]["unsent"].as_array().cloned().unwrap_or_default();
    list.iter().map(|item| (item["state"].as_str().unwrap().to_string(), item["label"].as_str().unwrap().to_string())).collect()
}

async fn total(app: &Desktop) -> u64 {
    json_of(&read(app, "/api/v1/findings?limit=100").await)["total"].as_u64().unwrap()
}

async fn upload(app: &Desktop, path: &str, name: &str, content: &[u8]) -> AppResponse {
    let mut body = format!("--ranh\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend_from_slice(content);
    body.extend_from_slice(b"\r\n--ranh--\r\n");
    let headers = vec![("origin".to_string(), APP.to_string()), ("content-type".to_string(), "multipart/form-data; boundary=ranh".to_string())];
    app.api(AppRequest { method: "POST".into(), path_and_query: path.into(), headers, body }).await
}

#[tokio::test(flavor = "multi_thread")]
async fn findings_imported_offline_show_at_once_and_reach_the_web_once() {
    let (bench, app) = offline().await;
    let answer = call(&app, "POST", IMPORT, batch(vec![row("90000001"), row("90000002")])).await;
    let body = json_of(&answer);
    assert_eq!((answer.status, body["findingCount"].as_u64(), body["customerCount"].as_u64()), (201, Some(2), Some(2)));
    let id = body["findings"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(total(&app).await, 4);
    assert_eq!(unsent(&app), [("waiting".to_string(), "Nhập hồ sơ: nhap.xlsx, 2 dòng".to_string())]);

    // Web chưa có hồ sơ này, nên việc chưa làm được trên máy phải đợi.
    let early = call(&app, "POST", &format!("/api/v1/findings/{id}/actions/submit-branch"), json!({ "expectedVersion": 1 })).await;
    assert_eq!((early.status, json_of(&early)["code"].as_str().map(str::to_string)), (409, Some("QUEUE_PENDING_FOR_FINDING".to_string())));

    assert_eq!(reconnect(&bench, &app).await["pending"], 0);
    assert_eq!(bench.web.applied(), ["POST imports/findings"]);
    let received = bench.web.received.lock().unwrap()[0].clone();
    assert_eq!(received["rows"].as_array().map(Vec::len), Some(2));
    assert_eq!(received["clientIds"][0], id.as_str());
    assert_eq!(bench.web.clicks.lock().unwrap().len(), 1);
}

/// Bản web cũ tự đặt mã hồ sơ, nên địa chỉ máy còn giữ phải được đổi sang mã thật.
#[tokio::test(flavor = "multi_thread")]
async fn an_old_web_names_the_findings_itself_and_the_machine_follows() {
    let (bench, app) = offline().await;
    bench.web.own_ids.store(true, Ordering::SeqCst);
    let body = json_of(&call(&app, "POST", IMPORT, batch(vec![row("90000003")])).await);
    let id = body["findings"][0]["id"].as_str().unwrap().to_string();
    reconnect(&bench, &app).await;
    let after = json_of(&read(&app, &format!("/api/v1/findings/{id}")).await);
    assert_eq!(after["id"], "find-web-1");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_batch_is_staged_and_saved_offline_then_sent_in_the_same_order() {
    let (bench, app) = offline().await;
    let mut broken = row("90000005");
    broken["cif"] = json!("9");
    let staged = call(&app, "POST", "/api/v1/imports/findings/stage", batch(vec![row("90000004"), broken])).await;
    let header = json_of(&staged);
    assert_eq!((staged.status, header["validRowsCount"].as_u64(), header["errorRowsCount"].as_u64()), (201, Some(1), Some(1)));
    let id = header["id"].as_str().unwrap().to_string();
    let view = format!("/api/v1/imports/findings/{id}/staging");
    assert_eq!(json_of(&read(&app, &view).await)["total"], 2);

    let commit = call(&app, "POST", &format!("/api/v1/imports/findings/{id}/commit"), json!({ "maxRows": 250, "allowPartial": true })).await;
    let done = json_of(&commit);
    assert_eq!((commit.status, done["committedThisCheckpoint"].as_u64(), done["remainingRows"].as_u64()), (200, Some(1), Some(0)));
    assert_eq!(json_of(&read(&app, &view).await)["items"][0]["commitStatus"], "COMMITTED");
    assert_eq!(total(&app).await, 3);
    let labels: Vec<String> = unsent(&app).into_iter().map(|(_, label)| label).collect();
    assert_eq!(labels, ["Nhận lô nhập: nhap.xlsx, 2 dòng", "Lưu một đợt của lô nhập: nhap.xlsx"]);

    reconnect(&bench, &app).await;
    assert_eq!(bench.web.applied(), ["POST imports/findings/stage", "POST imports/findings/batch-web-1/commit"]);
    // Giao diện còn giữ mã lô của máy, hỏi tiếp thì được chuyển sang mã thật.
    assert_eq!(json_of(&read(&app, &view).await)["batch"]["id"], "batch-web-1");
}

#[tokio::test(flavor = "multi_thread")]
async fn dropping_a_staged_batch_drops_the_saves_made_from_it() {
    let (bench, app) = offline().await;
    let staged = json_of(&call(&app, "POST", "/api/v1/imports/findings/stage", batch(vec![row("90000007")])).await);
    let id = staged["id"].as_str().unwrap();
    let commit = call(&app, "POST", &format!("/api/v1/imports/findings/{id}/commit"), json!({ "maxRows": 250 })).await;
    assert_eq!((commit.status, total(&app).await), (200, 3));

    let first = app.status()["sync"]["unsent"][0]["id"].clone();
    assert_eq!(call(&app, "POST", "/_app/queue/discard", json!({ "id": first })).await.status, 200);
    assert_eq!((unsent(&app).len(), total(&app).await), (0, 2));
    reconnect(&bench, &app).await;
    assert!(bench.web.applied().is_empty());
}

/// Chuyên đề tạo lúc mất mạng bị web từ chối thì lô nhập vào nó dừng theo, không gửi lên.
#[tokio::test(flavor = "multi_thread")]
async fn an_import_into_an_offline_campaign_stops_with_it() {
    let (bench, app) = offline().await;
    let campaign = json!({
        "code": "CD-MOI", "name": "Chuyên đề mới", "decisionNo": "1/QĐ", "startDate": "2026-01-01", "endDate": "2026-12-31",
        "branchCodes": ["635"], "reportChannelIds": ["k1"], "members": [{ "userId": "u1" }],
    });
    let made = call(&app, "POST", "/api/v1/admin/campaigns", campaign).await;
    assert_eq!(made.status, 201);
    let mut into = row("90000006");
    into["campaignId"] = json_of(&made)["id"].clone();
    assert_eq!(call(&app, "POST", IMPORT, batch(vec![into])).await.status, 201);

    bench.web.taken("CD-MOI");
    reconnect(&bench, &app).await;
    let states: Vec<String> = unsent(&app).into_iter().map(|(state, _)| state).collect();
    assert_eq!(states, ["failed", "blocked"]);
    assert!(bench.web.applied().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn files_are_read_without_network() {
    let (_bench, app) = offline().await;
    let fixture: Value = serde_json::from_str(include_str!("../../../tests/fixtures/so-sanh-nhap.json")).unwrap();
    let hex = fixture["files"][0]["hex"].as_str().unwrap();
    let content: Vec<u8> = (0..hex.len() / 2).map(|at| u8::from_str_radix(&hex[at * 2..at * 2 + 2], 16).unwrap()).collect();

    let preview = upload(&app, "/api/v1/imports/findings/docx-preview", "tieu-bien-ban.docx", &content).await;
    assert_eq!((preview.status, json_of(&preview)["rows"].as_array().map(Vec::len)), (200, Some(5)));
    assert!(header_of(&preview, CACHED).is_some());
    // Đọc PDF cần máy chủ, nên mất mạng thì báo như mọi việc cần mạng.
    let pdf = upload(&app, "/api/v1/imports/findings/document-preview", "bien-ban.pdf", b"%PDF-1.7").await;
    assert!(pdf.status >= 500, "{}", pdf.status);
}
