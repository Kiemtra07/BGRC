//! Chuyên đề làm trên máy: tạo, sửa, xóa khi mất mạng rồi gửi lên web theo đúng thứ tự.

use std::sync::atomic::Ordering;

use remote::app::Layer;
use remote::forward::AppResponse;
use serde_json::{json, Value};

use super::{call, header_of, json_of, read, sign_in, Bench, CACHED, PASSWORD};
use crate::desktop::Desktop;

const MAKE: &str = "/api/v1/admin/campaigns";

async fn started() -> (Bench, Desktop) {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    (bench, app)
}

/// Đã đăng nhập và đồng bộ, rồi rút mạng.
async fn unplugged() -> (Bench, Desktop) {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    (bench, app)
}

async fn sync(app: &Desktop) -> Value {
    json_of(&call(app, "POST", "/_app/sync", Value::Null).await)["sync"].clone()
}

async fn reconnect(bench: &Bench, app: &Desktop) {
    bench.plug.send(true).unwrap();
    sync(app).await;
}

fn form(code: &str) -> Value {
    json!({
        "code": code, "name": "Kiểm tra tín dụng", "decisionNo": "12/QĐ-KTNB", "startDate": "2026-08-01", "endDate": "2026-09-30",
        "leadUserId": "u1", "members": [{ "userId": "u1", "memberRole": "LEAD", "assignedBranchCodes": ["635"] }],
        "branchCodes": ["635"], "reportChannelIds": ["k1"],
    })
}

async fn create(app: &Desktop, code: &str) -> Value {
    let response = call(app, "POST", MAKE, form(code)).await;
    assert_eq!(response.status, 201, "{}", json_of(&response));
    json_of(&response)
}

async fn edit(app: &Desktop, id: &str, body: Value) -> AppResponse {
    call(app, "PATCH", &format!("{MAKE}/{id}"), body).await
}

async fn shown(app: &Desktop) -> Vec<Value> {
    json_of(&read(app, "/api/v1/bootstrap").await)["campaigns"].as_array().cloned().unwrap_or_default()
}

fn codes(campaigns: &[Value]) -> Vec<String> {
    campaigns.iter().map(|item| item["code"].as_str().unwrap_or_default().to_string()).collect()
}

fn unsent(app: &Desktop) -> Vec<Value> {
    app.status()["sync"]["unsent"].as_array().cloned().unwrap_or_default()
}

fn states(app: &Desktop) -> Vec<String> {
    unsent(app).iter().map(|item| item["state"].as_str().unwrap().to_string()).collect()
}

fn code_in(response: &AppResponse) -> (u16, String) {
    (response.status, json_of(response)["code"].as_str().unwrap_or_default().to_string())
}

#[tokio::test(flavor = "multi_thread")]
async fn the_configuration_screen_opens_without_network() {
    let (_bench, app) = unplugged().await;
    let answer = read(&app, "/api/v1/admin/bootstrap").await;
    assert_eq!(answer.status, 200);
    assert!(header_of(&answer, CACHED).is_some(), "phải ghi rõ là dữ liệu đã lưu");
    assert_eq!(json_of(&answer)["users"][0]["id"], "u1");
    assert_eq!(json_of(&answer)["channels"][0]["id"], "k1");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_campaign_made_without_network_shows_at_once_and_reaches_the_web_once() {
    let (bench, app) = unplugged().await;
    let made = create(&app, "CD-MOI").await;
    assert_eq!((made["status"].as_str(), made["version"].as_u64(), made["createdByUserId"].as_str()), (Some("DRAFT"), Some(1), Some("u1")));
    let id = made["id"].as_str().unwrap().to_string();
    assert_eq!((id.len(), &id[..9]), (45, "campaign-"));
    assert_eq!(codes(&shown(&app).await), ["CD-01", "CD-MOI"]);
    assert_eq!(unsent(&app)[0]["label"], "Tạo chuyên đề: CD-MOI");
    assert!(bench.web.campaigns().is_empty());

    // Web nhận rồi nhưng câu trả lời mất dọc đường: gửi lại không tạo bản thứ hai.
    bench.web.lose_answers.store(true, Ordering::SeqCst);
    reconnect(&bench, &app).await;
    bench.web.lose_answers.store(false, Ordering::SeqCst);
    sync(&app).await;
    assert_eq!(unsent(&app).len(), 0);
    let stored = bench.web.campaigns();
    assert_eq!((stored.len(), stored[0]["id"].as_str()), (1, Some(id.as_str())));
    assert_eq!(codes(&shown(&app).await), ["CD-01", "CD-MOI"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_code_already_in_use_is_refused_at_once() {
    let (_bench, app) = unplugged().await;
    assert_eq!(code_in(&call(&app, "POST", MAKE, form("cd-01")).await), (409, "CAMPAIGN_CODE_EXISTS".to_string()));
    assert_eq!(unsent(&app).len(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_made_without_network_are_sent_after_the_campaign_itself() {
    let (bench, app) = unplugged().await;
    let id = create(&app, "CD-MOI").await["id"].as_str().unwrap().to_string();
    let renamed = edit(&app, &id, json!({ "name": "Kiểm tra huy động", "expectedVersion": 1 })).await;
    assert_eq!((renamed.status, json_of(&renamed)["version"].as_u64()), (200, Some(2)));
    let started = edit(&app, &id, json!({ "status": "ACTIVE", "expectedVersion": 2 })).await;
    assert_eq!((started.status, json_of(&started)["status"].as_str().map(str::to_string)), (200, Some("ACTIVE".to_string())));
    assert_eq!(code_in(&edit(&app, &id, json!({ "name": "Cũ", "expectedVersion": 1 })).await), (409, "CAMPAIGN_VERSION_CONFLICT".to_string()));
    assert_eq!(code_in(&edit(&app, &id, json!({ "status": "DRAFT", "expectedVersion": 3 })).await), (409, "CAMPAIGN_TRANSITION_INVALID".to_string()));

    reconnect(&bench, &app).await;
    assert_eq!(unsent(&app).len(), 0);
    assert_eq!(bench.web.applied(), ["POST admin/campaigns".to_string(), format!("PATCH admin/campaigns/{id}"), format!("PATCH admin/campaigns/{id}")]);
    let stored = bench.web.campaigns();
    assert_eq!((stored[0]["name"].as_str(), stored[0]["status"].as_str(), stored[0]["version"].as_u64()), (Some("Kiểm tra huy động"), Some("ACTIVE"), Some(3)));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_draft_can_be_removed() {
    let (bench, app) = unplugged().await;
    assert_eq!(code_in(&call(&app, "DELETE", &format!("{MAKE}/c1"), Value::Null).await), (409, "CAMPAIGN_DELETE_REQUIRES_DRAFT".to_string()));
    let id = create(&app, "CD-BO").await["id"].as_str().unwrap().to_string();
    assert_eq!(call(&app, "DELETE", &format!("{MAKE}/{id}"), Value::Null).await.status, 204);
    assert_eq!(codes(&shown(&app).await), ["CD-01"]);
    reconnect(&bench, &app).await;
    assert_eq!(unsent(&app).len(), 0);
    assert!(bench.web.campaigns().is_empty());
    assert_eq!(bench.web.applied(), ["POST admin/campaigns".to_string(), format!("DELETE admin/campaigns/{id}")]);
}

#[tokio::test(flavor = "multi_thread")]
async fn when_the_web_refuses_the_new_campaign_what_follows_waits_and_goes_together() {
    let (bench, app) = unplugged().await;
    // Mã này được người khác dùng sau lúc máy tải dữ liệu.
    bench.web.taken("CD-WEB");
    let id = create(&app, "CD-WEB").await["id"].as_str().unwrap().to_string();
    assert_eq!(edit(&app, &id, json!({ "status": "ACTIVE", "expectedVersion": 1 })).await.status, 200);
    reconnect(&bench, &app).await;
    assert_eq!(states(&app), ["failed", "blocked"]);
    assert!(bench.web.applied().is_empty());
    assert_eq!(code_in(&edit(&app, &id, json!({ "name": "Tên khác", "expectedVersion": 2 })).await).1, "QUEUE_HAS_FAILURE");

    let first = unsent(&app)[0]["id"].clone();
    assert_eq!(call(&app, "POST", "/_app/queue/discard", json!({ "id": first })).await.status, 200);
    assert_eq!(unsent(&app).len(), 0);
    assert_eq!(codes(&shown(&app).await), ["CD-01"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_the_web_no_longer_accepts_leaves_the_web_version_on_screen() {
    let (bench, app) = unplugged().await;
    // Web giả coi mọi lần sửa c1 là đã bị người khác sửa trước.
    assert_eq!(edit(&app, "c1", json!({ "name": "Tên sửa trên máy", "expectedVersion": 3 })).await.status, 200);
    assert_eq!(shown(&app).await[0]["name"], "Tên sửa trên máy");
    reconnect(&bench, &app).await;
    assert_eq!(states(&app), ["failed"]);
    assert_eq!(shown(&app).await[0]["name"], "Chuyên đề một");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_web_that_gives_its_own_id_is_followed() {
    let (bench, app) = unplugged().await;
    bench.web.own_ids.store(true, Ordering::SeqCst);
    let id = create(&app, "CD-MOI").await["id"].as_str().unwrap().to_string();
    assert_eq!(edit(&app, &id, json!({ "status": "ACTIVE", "expectedVersion": 1 })).await.status, 200);
    reconnect(&bench, &app).await;
    assert_eq!(unsent(&app).len(), 0);
    let stored = bench.web.campaigns();
    assert_eq!((stored[0]["id"].as_str(), stored[0]["status"].as_str()), (Some("campaign-web-1"), Some("ACTIVE")));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_drive_folder_waits_until_the_campaign_is_on_the_web() {
    let (bench, app) = unplugged().await;
    let id = create(&app, "CD-MOI").await["id"].as_str().unwrap().to_string();
    bench.plug.send(true).unwrap();
    let answer = call(&app, "POST", &format!("{MAKE}/{id}/provision-drive"), Value::Null).await;
    assert_eq!(code_in(&answer), (409, "QUEUE_PENDING_FOR_CAMPAIGN".to_string()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_web_that_sends_no_configuration_data_is_asked_directly() {
    let bench = Bench::new().await;
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    assert_eq!(call(&app, "POST", MAKE, form("CD-MOI")).await.status, 201);
    assert_eq!(unsent(&app).len(), 0);
    assert_eq!(bench.web.campaigns().len(), 1);
}
