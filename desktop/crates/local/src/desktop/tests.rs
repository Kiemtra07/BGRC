//! Chạy lớp dữ liệu trên máy với một bản web giả, qua một đoạn nối có thể rút ra để giả mất mạng.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use remote::app::Layer;
use remote::config::ProxyStore;
use remote::forward::{AppRequest, AppResponse, Forwarder};
use remote::rules::{Mode, ProxyError, ProxySettings, Route, System, SystemProxy};
use serde_json::{json, Value};
use tokio::sync::watch;
use url::Url;

use super::*;
use crate::vault::tests::{everything_on_disk, FakeGuard};

const APP: &str = "http://bgs.localhost";
const PASSWORD: &str = "mat-khau-thu-nghiem";
const EMAIL: &str = "can.bo@ngan-hang.vn";
const CUSTOMER: &str = "Công ty Đặng Gia";
const DAY: u64 = 86_400;

#[derive(Default)]
struct Web {
    version: AtomicUsize,
    snapshots: AtomicUsize,
    reads: AtomicUsize,
    files: AtomicUsize,
    session_revoked: AtomicBool,
    evidence_revoked: AtomicBool,
    unavailable: AtomicBool,
    old_web: AtomicBool,
    disabled: AtomicBool,
}

fn signed_in(headers: &HeaderMap) -> bool {
    headers.get(header::COOKIE).and_then(|value| value.to_str().ok()).is_some_and(|cookie| cookie.contains("audit_bgs_session=s1"))
}

fn failed(status: StatusCode, code: &str) -> Response {
    (status, Json(json!({ "code": code, "detail": "lỗi từ bản web giả" }))).into_response()
}

async fn login(Json(form): Json<Value>) -> Response {
    if form["password"] != PASSWORD {
        return failed(StatusCode::UNAUTHORIZED, "INVALID_CREDENTIALS");
    }
    let cookie = [(header::SET_COOKIE, "audit_bgs_session=s1; Path=/; HttpOnly")];
    (cookie, Json(json!({ "user": { "id": "u1", "email": EMAIL }, "expiresAt": "2030-01-01T00:00:00Z" }))).into_response()
}

fn detail(web: &Web, id: &str) -> Value {
    json!({
        "id": id, "cif": "10482910", "branchCode": "635", "errorCode": "TD01.01", "workflowStatus": "PENDING",
        "customerName": format!("{CUSTOMER} v{}", web.version.load(Ordering::SeqCst)), "exposureAmount": 10, "createdAt": "2026-06-01T00:00:00Z",
        "evidences": [{ "driveFileId": "d1", "status": if web.evidence_revoked.load(Ordering::SeqCst) { "REVOKED" } else { "AVAILABLE" } }], "history": [],
    })
}

async fn snapshot(State(web): State<Arc<Web>>, headers: HeaderMap, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    web.snapshots.fetch_add(1, Ordering::SeqCst);
    if web.old_web.load(Ordering::SeqCst) {
        return failed(StatusCode::NOT_FOUND, "NOT_FOUND");
    }
    if web.disabled.load(Ordering::SeqCst) {
        return failed(StatusCode::FORBIDDEN, "USER_DISABLED");
    }
    if web.session_revoked.load(Ordering::SeqCst) || !signed_in(&headers) {
        return failed(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED");
    }
    // Hai trang, mỗi trang một hồ sơ, để đường ghép trang được chạy thật.
    let second = query.get("after").map(String::as_str) == Some("f1");
    let (rank, id) = if second { (0, "f2") } else { (1, "f1") };
    let mut page = json!({
        "schema": 1, "takenAt": "2026-12-23T01:02:03.000Z", "total": 2, "next": if second { Value::Null } else { json!("f1") },
        "items": [{ "rank": rank, "detail": detail(&web, id), "approvalRoute": { "findingId": id } }],
    });
    if !second {
        page["me"] = json!({ "user": { "id": "u1", "email": EMAIL } });
        page["bootstrap"] = json!({ "channels": [], "campaigns": [{ "id": "c1" }], "branches": [], "summary": {}, "work": { "items": [] } });
    }
    Json(page).into_response()
}

fn web_router(web: Arc<Web>) -> Router {
    Router::new()
        .route("/api/v1/auth/login", post(login))
        .route("/api/v1/auth/logout", post(|| async { StatusCode::NO_CONTENT }))
        .route("/api/v1/sync/snapshot", get(snapshot))
        .route("/api/v1/me", get(|headers: HeaderMap| async move {
            if signed_in(&headers) { Json(json!({ "user": "web" })).into_response() } else { failed(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED") }
        }))
        .route("/api/v1/findings", get(|State(web): State<Arc<Web>>| async move {
            web.reads.fetch_add(1, Ordering::SeqCst);
            Json(json!({ "from": "web" }))
        }))
        .route("/api/v1/findings/f1/slow", post(|State(web): State<Arc<Web>>| async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            web.version.fetch_add(1, Ordering::SeqCst);
            Json(json!({ "ok": true }))
        }))
        .route("/api/v1/findings/f1/approve", post(|State(web): State<Arc<Web>>| async move {
            web.version.fetch_add(1, Ordering::SeqCst);
            Json(json!({ "ok": true }))
        }))
        .route("/api/v1/evidence/:id/content", get(|State(web): State<Arc<Web>>| async move {
            web.files.fetch_add(1, Ordering::SeqCst);
            ([(header::CONTENT_TYPE, "application/pdf"), (header::CONTENT_DISPOSITION, "inline; filename=\"a.pdf\"")], "%PDF noi dung")
        }))
        .route("/api/v1/me/drafts/:scope", get(|| async { Json(json!({ "scope": "x", "drafts": { "a": 1 } })) }))
        .with_state(web.clone())
        // Proxy cơ quan hoặc nền tảng trả 503 khi bản web không chạy.
        .layer(axum::middleware::from_fn(move |request, next: axum::middleware::Next| {
            let web = web.clone();
            async move {
                if web.unavailable.load(Ordering::SeqCst) {
                    return failed(StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE");
                }
                next.run(request).await
            }
        }))
}

/// Đoạn nối giữa ứng dụng và bản web giả. Đặt `false` là rút dây: mọi kết nối đang mở và mới đều đứt.
async fn cable(upstream: SocketAddr) -> (Url, watch::Sender<bool>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let (switch, plugged) = watch::channel(true);
    tokio::spawn(async move {
        loop {
            let Ok((mut client, _)) = listener.accept().await else { return };
            let mut plugged = plugged.clone();
            if !*plugged.borrow() {
                continue;
            }
            tokio::spawn(async move {
                let Ok(mut server) = tokio::net::TcpStream::connect(upstream).await else { return };
                tokio::select! {
                    _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
                    _ = plugged.wait_for(|on| !on) => {}
                }
            });
        }
    });
    (address, switch)
}

struct NoSystem;
impl System for NoSystem {
    fn proxy(&self) -> Option<SystemProxy> {
        None
    }
    fn pac(&self, _: &str, _: &Url) -> Result<Vec<Route>, ProxyError> {
        Ok(vec![Route::Direct])
    }
    fn detect(&self, _: &Url) -> Result<Option<Vec<Route>>, ProxyError> {
        Ok(None)
    }
}

struct Bench {
    web: Arc<Web>,
    remote: Url,
    plug: watch::Sender<bool>,
    clock: Arc<AtomicU64>,
    dir: tempfile::TempDir,
}

impl Bench {
    async fn new() -> Self {
        let web = Arc::new(Web::default());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream = listener.local_addr().unwrap();
        let router = web_router(web.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let (remote, plug) = cable(upstream).await;
        Self { web, remote, plug, clock: Arc::new(AtomicU64::new(1_000 * DAY)), dir: tempfile::tempdir().unwrap() }
    }

    /// Một lần mở ứng dụng. Gọi lại là tắt rồi mở: cùng thư mục dữ liệu, phiên web không còn.
    fn open(&self) -> Desktop {
        let settings = ProxySettings { mode: Mode::None, ..Default::default() };
        let store = ProxyStore::new(self.dir.path().join("proxy.json"), settings);
        let forwarder = Arc::new(Forwarder::new(self.remote.clone(), APP, store, Arc::new(NoSystem)));
        let clock = self.clock.clone();
        Desktop::new(forwarder, self.vaults(), Arc::new(FakeGuard(5)), Arc::new(move || clock.load(Ordering::SeqCst)))
            .with_write_delay(Duration::from_secs(3600))
    }

    fn vaults(&self) -> std::path::PathBuf {
        self.dir.path().join("du-lieu")
    }

    fn unplug(&self) {
        self.plug.send(false).unwrap();
    }

    fn pass(&self, seconds: u64) {
        self.clock.fetch_add(seconds, Ordering::SeqCst);
    }
}

async fn call(app: &Desktop, method: &str, path: &str, body: Value) -> AppResponse {
    let headers = if method == "GET" { vec![] } else { vec![("origin".to_string(), APP.to_string()), ("content-type".to_string(), "application/json".to_string())] };
    let body = if body.is_null() { Vec::new() } else { body.to_string().into_bytes() };
    app.api(AppRequest { method: method.into(), path_and_query: path.into(), headers, body }).await
}

async fn read(app: &Desktop, path: &str) -> AppResponse {
    call(app, "GET", path, Value::Null).await
}

async fn sign_in(app: &Desktop, password: &str) -> AppResponse {
    let response = call(app, "POST", "/api/v1/auth/login", json!({ "username": EMAIL, "password": password })).await;
    app.settle().await;
    response
}

fn json_of(response: &AppResponse) -> Value {
    serde_json::from_slice(&response.body).unwrap_or(Value::Null)
}

fn header_of<'a>(response: &'a AppResponse, name: &str) -> Option<&'a str> {
    response.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str())
}

fn names(response: &AppResponse) -> Vec<String> {
    json_of(response)["items"].as_array().map(|items| items.iter().map(|item| item["customerName"].as_str().unwrap().to_string()).collect()).unwrap_or_default()
}

const CACHED: &str = "x-gateway-cached-at";

#[tokio::test(flavor = "multi_thread")]
async fn after_signing_in_reads_come_from_the_machine() {
    let bench = Bench::new().await;
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    let list = read(&app, "/api/v1/findings").await;
    assert_eq!(json_of(&list)["total"], 2);
    assert_eq!(json_of(&list)["items"][0]["id"], "f2", "thứ tự của web, không phải thứ tự trang");
    assert_eq!(header_of(&list, CACHED), None);
    assert_eq!(json_of(&read(&app, "/api/v1/me").await)["user"]["id"], "u1");
    assert_eq!(json_of(&read(&app, "/api/v1/campaigns").await)[0]["id"], "c1");
    assert_eq!(bench.web.reads.load(Ordering::SeqCst), 0);
    let status = app.status();
    assert_eq!((status["sync"]["open"].as_bool(), status["sync"]["total"].as_u64(), status["sync"]["offline"].as_bool()), (Some(true), Some(2), Some(false)));
    let disk = everything_on_disk(bench.dir.path()).to_lowercase();
    for leaked in ["đặng gia", "can.bo", PASSWORD, "10482910"] {
        assert!(!disk.contains(leaked), "lộ {leaked}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_write_reads_come_from_the_web_until_synced_again() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    assert_eq!(call(&app, "POST", "/api/v1/findings/f1/approve", json!({})).await.status, 200);
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["from"], "web");
    let synced = json_of(&call(&app, "POST", "/_app/sync", Value::Null).await);
    assert_eq!((synced["sync"]["stale"].as_bool(), synced["sync"]["error"].as_str()), (Some(false), None));
    assert_eq!(names(&read(&app, "/api/v1/findings").await), vec![format!("{CUSTOMER} v1"); 2]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sync_during_a_slow_write_does_not_count_as_including_it() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let writing = app.clone();
    let write = tokio::spawn(async move { call(&writing, "POST", "/api/v1/findings/f1/slow", json!({})).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    call(&app, "POST", "/_app/sync", Value::Null).await;
    assert_eq!(write.await.unwrap().status, 200);
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["from"], "web");
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_in_again_locks_the_previous_data_first() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    assert_eq!(sign_in(&app, "sai-mat-khau").await.status, 401);
    assert_eq!(app.status()["sync"]["open"], false);
    assert_eq!(json_of(&read(&app, "/api/v1/me").await)["user"], "web");
}

#[tokio::test(flavor = "multi_thread")]
async fn with_the_web_down_saved_data_is_shown_and_marked() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.unplug();
    let status = json_of(&call(&app, "POST", "/_app/sync", Value::Null).await);
    assert_eq!(status["sync"]["offline"], true);
    let list = read(&app, "/api/v1/findings?search=%C4%91%E1%BA%B7ng").await;
    assert_eq!((list.status, json_of(&list)["total"].as_u64()), (200, Some(2)));
    assert_eq!(header_of(&list, CACHED), Some("2026-12-23T01:02:03.000Z"));
    assert_eq!(json_of(&read(&app, "/api/v1/findings/f1").await)["id"], "f1");
    let write = call(&app, "POST", "/api/v1/findings/f1/approve", json!({})).await;
    assert_eq!((write.status, json_of(&write)["code"].as_str().map(str::to_string)), (502, Some("REMOTE_UNREACHABLE".to_string())));
    assert_eq!(read(&app, "/api/v1/findings").await.status, 200, "ghi hỏng vẫn xem được");
    assert_eq!(read(&app, "/api/v1/reports/summary").await.status, 502);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_web_that_answers_503_counts_as_down() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.web.unavailable.store(true, Ordering::SeqCst);
    let status = json_of(&call(&app, "POST", "/_app/sync", Value::Null).await);
    assert_eq!((status["sync"]["offline"].as_bool(), status["sync"]["error"].as_str()), (Some(true), None));
    let list = read(&app, "/api/v1/findings").await;
    assert_eq!((list.status, header_of(&list, CACHED).is_some()), (200, true));
    assert_eq!(call(&app, "POST", "/api/v1/findings/f1/approve", json!({})).await.status, 503, "ghi thì báo đúng lỗi của web");
    let reopened = bench.open();
    let again = sign_in(&reopened, PASSWORD).await;
    assert_eq!((again.status, header_of(&again, CACHED).is_some()), (200, true));
}

#[tokio::test(flavor = "multi_thread")]
async fn reopening_without_network_needs_the_right_password() {
    let bench = Bench::new().await;
    sign_in(&bench.open(), PASSWORD).await;
    let app = bench.open();
    bench.unplug();
    let me = read(&app, "/api/v1/me").await;
    assert_eq!((me.status, json_of(&me)["code"].as_str().map(str::to_string)), (401, Some("AUTH_REQUIRED".to_string())), "để giao diện hiện màn đăng nhập");
    assert_eq!(read(&app, "/api/v1/findings").await.status, 502, "chưa đăng nhập thì không có dữ liệu");
    let wrong = sign_in(&app, "sai-mat-khau").await;
    assert_eq!((wrong.status, json_of(&wrong)["code"].as_str().map(str::to_string)), (401, Some("INVALID_CREDENTIALS".to_string())));
    assert_eq!(read(&app, "/api/v1/findings").await.status, 502);
    let right = sign_in(&app, PASSWORD).await;
    assert_eq!((right.status, json_of(&right)["user"]["id"].as_str().map(str::to_string)), (200, Some("u1".to_string())));
    assert!(header_of(&right, CACHED).is_some());
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["total"], 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn offline_sign_in_ends_seven_days_after_the_last_sync() {
    let bench = Bench::new().await;
    sign_in(&bench.open(), PASSWORD).await;
    bench.unplug();
    bench.pass(7 * DAY);
    assert_eq!(sign_in(&bench.open(), PASSWORD).await.status, 200);
    bench.pass(1);
    let late = sign_in(&bench.open(), PASSWORD).await;
    assert_eq!((late.status, json_of(&late)["code"].as_str().map(str::to_string)), (401, Some("OFFLINE_LOGIN_EXPIRED".to_string())));
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_removes_the_data() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    assert!(Vault::any(&bench.vaults()));
    assert_eq!(call(&app, "POST", "/api/v1/auth/logout", Value::Null).await.status, 204);
    assert!(!Vault::any(&bench.vaults()));
    assert_eq!(app.status()["sync"]["open"], false);
    assert_eq!(read(&app, "/api/v1/me").await.status, 401, "cookie của web đã bị bỏ");
    bench.unplug();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 502);
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_without_network_still_removes_the_data() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.unplug();
    assert_eq!(call(&app, "POST", "/api/v1/auth/logout", Value::Null).await.status, 204);
    assert!(!Vault::any(&bench.vaults()));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ended_web_session_keeps_the_data_and_asks_to_sign_in() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.web.session_revoked.store(true, Ordering::SeqCst);
    let status = json_of(&call(&app, "POST", "/_app/sync", Value::Null).await);
    assert_eq!((status["sync"]["needsLogin"].as_bool(), status["sync"]["offline"].as_bool()), (Some(true), Some(false)));
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["total"], 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn locking_to_sign_in_again_keeps_the_data() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let locked = call(&app, "POST", "/_app/lock", Value::Null).await;
    assert_eq!((locked.status, app.status()["sync"]["open"].as_bool()), (200, Some(false)));
    assert!(Vault::any(&bench.vaults()));
    assert_eq!(read(&app, "/api/v1/me").await.status, 401, "cookie của web đã bị bỏ, giao diện hiện màn đăng nhập");
    assert_eq!(read(&app, "/_app/lock").await.status, 405);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_web_without_the_download_still_works_online() {
    let bench = Bench::new().await;
    bench.web.old_web.store(true, Ordering::SeqCst);
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    assert_eq!(app.status()["sync"]["error"], "Bản web chưa có chức năng tải dữ liệu về máy. Cần cập nhật bản web.");
    assert_eq!(json_of(&read(&app, "/api/v1/findings").await)["from"], "web");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_disabled_account_loses_its_data() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    bench.web.disabled.store(true, Ordering::SeqCst);
    call(&app, "POST", "/_app/sync", Value::Null).await;
    assert_eq!(app.status()["sync"]["open"], false);
    assert!(!Vault::any(&bench.vaults()));
}

#[tokio::test(flavor = "multi_thread")]
async fn opened_evidence_can_be_seen_again_without_network() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let first = read(&app, "/api/v1/evidence/d1/content").await;
    assert_eq!((first.status, header_of(&first, "content-type")), (200, Some("application/pdf")));
    bench.unplug();
    let again = read(&app, "/api/v1/evidence/d1/content").await;
    assert_eq!((again.status, header_of(&again, "content-type"), header_of(&again, "content-disposition")), (200, Some("application/pdf"), Some("inline; filename=\"a.pdf\"")));
    assert_eq!(again.body, first.body);
    assert_eq!(bench.web.files.load(Ordering::SeqCst), 1);
    assert_eq!(read(&app, "/api/v1/evidence/d2/content").await.status, 502);
    assert!(!everything_on_disk(bench.dir.path()).contains("noi dung"));
}

#[tokio::test(flavor = "multi_thread")]
async fn revoked_evidence_is_not_served_from_the_machine() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    assert_eq!(read(&app, "/api/v1/evidence/d1/content").await.status, 200);
    bench.web.evidence_revoked.store(true, Ordering::SeqCst);
    call(&app, "POST", "/_app/sync", Value::Null).await;
    bench.unplug();
    assert_eq!(read(&app, "/api/v1/evidence/d1/content").await.status, 502);
}

#[tokio::test(flavor = "multi_thread")]
async fn drafts_are_kept_for_offline_reading() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    assert_eq!(json_of(&read(&app, "/api/v1/me/drafts/x").await)["drafts"]["a"], 1);
    bench.unplug();
    assert_eq!(json_of(&read(&app, "/api/v1/me/drafts/x").await)["drafts"]["a"], 1);
    assert_eq!(json_of(&read(&app, "/api/v1/me/drafts/khac").await), json!({ "scope": "khac", "drafts": {} }));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_timer_syncs_every_five_minutes() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let first = bench.web.snapshots.load(Ordering::SeqCst);
    bench.pass(299);
    app.tick().await;
    assert_eq!(bench.web.snapshots.load(Ordering::SeqCst), first);
    bench.pass(1);
    app.tick().await;
    assert_eq!(bench.web.snapshots.load(Ordering::SeqCst), first + 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_starts_a_sync_by_itself() {
    let bench = Bench::new().await;
    let app = bench.open().with_write_delay(Duration::from_millis(20));
    sign_in(&app, PASSWORD).await;
    call(&app, "POST", "/api/v1/findings/f1/approve", json!({})).await;
    app.settle().await;
    assert_eq!(names(&read(&app, "/api/v1/findings").await), vec![format!("{CUSTOMER} v1"); 2]);
}

#[tokio::test(flavor = "multi_thread")]
async fn another_page_gets_nothing_from_the_machine() {
    let bench = Bench::new().await;
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    for (method, path) in [("GET", "/api/v1/findings"), ("GET", "/_app/sync"), ("POST", "/_app/sync")] {
        let response = app.api(AppRequest { method: method.into(), path_and_query: path.into(), headers: vec![("origin".into(), "https://ke-gian.vn".into())], body: Vec::new() }).await;
        assert_eq!(response.status, 403, "{method} {path}");
    }
    assert_eq!(read(&app, "/_app/khac").await.status, 404);
}
