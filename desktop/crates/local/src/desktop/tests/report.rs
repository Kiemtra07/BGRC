//! Trang Báo cáo trên máy: tính và xuất từ bản chụp, mỗi lần xuất đều được ghi nhật ký lên web.

use std::sync::atomic::Ordering;

use remote::app::Layer;
use remote::forward::AppResponse;
use serde_json::{json, Value};

use super::{call, header_of, json_of, read, sign_in, Bench, CACHED, PASSWORD};
use crate::desktop::Desktop;

const TAKEN_NOTE: &str = "dữ liệu trên máy tính đến 23/12/2026 08:02";

async fn started() -> (Bench, Desktop) {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    (bench, app)
}

async fn export(app: &Desktop, format: &str) -> AppResponse {
    let body = json!({ "columns": ["dimension.cif", "dimension.customer"], "format": format, "section": "detail", "query": {} });
    call(app, "POST", "/api/v1/reports/exports", body).await
}

async fn sync(app: &Desktop) -> Value {
    json_of(&call(app, "POST", "/_app/sync", Value::Null).await)["sync"].clone()
}

fn pending(app: &Desktop) -> u64 {
    app.status()["sync"]["pending"].as_u64().unwrap_or(99)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_report_page_works_without_network() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let calls = [
        ("GET", "/api/v1/reports/catalog", Value::Null),
        ("GET", "/api/v1/reports/definitions", Value::Null),
        ("GET", "/api/v1/reports/dashboards", Value::Null),
        ("POST", "/api/v1/reports/runs", json!({})),
        ("POST", "/api/v1/reports/drill", json!({ "query": {} })),
    ];
    for (method, path, body) in calls {
        let response = call(&app, method, path, body).await;
        assert_eq!((response.status, header_of(&response, CACHED).is_some()), (200, true), "{path}: {}", json_of(&response));
    }

    let file = export(&app, "html").await;
    assert_eq!(file.status, 200, "{}", json_of(&file));
    assert!(header_of(&file, "content-disposition").is_some_and(|value| value.starts_with("attachment;")));
    let text = String::from_utf8_lossy(&file.body);
    assert!(text.contains(TAKEN_NOTE) && text.contains("Đặng Gia"));
}

#[tokio::test(flavor = "multi_thread")]
async fn every_export_made_here_reaches_the_web_log_and_cannot_be_dropped() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    export(&app, "csv").await;
    export(&app, "xlsx").await;
    assert_eq!(pending(&app), 2);
    let item = app.status()["sync"]["unsent"][0].clone();
    assert_eq!((item["fixed"].as_bool(), item["label"].as_str()), (Some(true), Some("Nhật ký xuất báo cáo CSV: 2 dòng")));
    assert_eq!(call(&app, "POST", "/_app/queue/discard", json!({ "id": item["id"] })).await.status, 404);
    assert_eq!(pending(&app), 2);

    // Tắt, mở lại rồi có mạng: vẫn gửi đủ.
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!(bench.web.applied(), ["POST reports/exports/log", "POST reports/exports/log"]);
    let logged = bench.web.received.lock().unwrap().clone();
    assert_eq!((logged[0]["format"].as_str(), logged[0]["section"].as_str(), logged[0]["rowCount"].as_u64()), (Some("csv"), Some("detail"), Some(2)));
    assert_eq!(logged[0]["takenAt"], "2026-12-23T01:02:03.000Z");
    assert!(logged[1]["exportedAt"].as_str().is_some_and(|at| at.ends_with('Z')));
    assert_eq!(pending(&app), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_template_saved_without_network_is_listed_and_reaches_the_web_with_the_same_id() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let before = json_of(&read(&app, "/api/v1/reports/definitions").await).as_array().unwrap().len();
    let template = json!({ "name": "  Mẫu lúc mất mạng  ", "filters": {}, "columns": [], "query": { "groupBy": "dimension.branch" }, "exportColumns": ["dimension.cif"], "visibility": "PRIVATE", "sharedWithRoles": [] });
    let saved = call(&app, "POST", "/api/v1/reports/definitions", template).await;
    assert_eq!(saved.status, 201, "{}", json_of(&saved));
    let saved = json_of(&saved);
    let id = saved["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("report-") && id.len() == "report-".len() + 36, "{id}");
    assert_eq!((saved["name"].as_str(), saved["createdByUserId"].as_str()), (Some("Mẫu lúc mất mạng"), Some("u1")));
    let list = json_of(&read(&app, "/api/v1/reports/definitions").await);
    assert_eq!((list.as_array().unwrap().len(), list[0]["id"].as_str()), (before + 1, Some(id.as_str())));

    // Sửa hay xóa mẫu chưa lên web thì chờ.
    let refused = call(&app, "DELETE", &format!("/api/v1/reports/definitions/{id}"), Value::Null).await;
    assert_eq!((refused.status, json_of(&refused)["code"].as_str()), (409, Some("QUEUE_PENDING_FOR_REPORT")));

    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!(bench.web.applied(), ["POST reports/definitions"]);
    assert_eq!(bench.web.received.lock().unwrap()[0]["id"], id.as_str());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_template_name_the_web_would_refuse_is_refused_here() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let refused = call(&app, "POST", "/api/v1/reports/definitions", json!({ "name": " a " })).await;
    assert_eq!((refused.status, json_of(&refused)["code"].as_str()), (422, Some("VALIDATION_ERROR")));
    assert_eq!(pending(&app), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_waiting_export_log_does_not_make_old_data_count_as_fresh() {
    let (_bench, app) = started().await;
    assert_eq!(export(&app, "csv").await.status, 200);
    assert_eq!(pending(&app), 1);
    assert_eq!(call(&app, "POST", "/api/v1/findings/f1/approve", json!({})).await.status, 200);
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["from"], "web");
    // Bản web giả không có đường xuất, nên câu 404 này là lời của web chứ không phải của máy.
    assert_eq!(export(&app, "csv").await.status, 404);
    assert_eq!(pending(&app), 1);
}
