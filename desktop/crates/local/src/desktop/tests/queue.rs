//! Thao tác làm trên máy: hàng đợi, gửi lại, xung đột và chuyện đổi phiên đăng nhập.

use std::sync::atomic::Ordering;
use std::time::Duration;

use remote::app::Layer;
use remote::forward::{AppRequest, AppResponse};
use serde_json::{json, Value};

use super::{call, header_of, json_of, names, read, sign_in, Bench, APP, CACHED, OTHER_EMAIL, PASSWORD};
use crate::desktop::Desktop;
use crate::vault::tests::everything_on_disk;
use crate::vault::Vault;

const SUBMIT: &str = "/api/v1/findings/f1/actions/submit-branch";
const NOTES: &str = "Đã bổ sung hợp đồng còn thiếu.";

async fn started() -> (Bench, Desktop) {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    (bench, app)
}

async fn submit(app: &Desktop, id: &str) -> AppResponse {
    let version = json_of(&read(app, &format!("/api/v1/findings/{id}")).await)["version"].clone();
    call(app, "POST", &format!("/api/v1/findings/{id}/actions/submit-branch"), json!({ "expectedVersion": version, "resolutionNotes": NOTES })).await
}

async fn add_point(app: &Desktop, id: &str, content: &str) -> AppResponse {
    let version = json_of(&read(app, &format!("/api/v1/findings/{id}")).await)["version"].clone();
    call(app, "POST", &format!("/api/v1/findings/{id}/sub-items"), json!({ "content": content, "expectedVersion": version })).await
}

/// Hai bước như giao diện làm khi tải tệp: xin phiên, rồi gửi thân nhiều phần.
async fn upload(app: &Desktop, id: &str, name: &str, content: &str) -> AppResponse {
    let meta = json!({ "fileName": name, "mimeType": "application/pdf", "fileSize": content.len(), "sha256Checksum": "0".repeat(64) });
    let session = call(app, "POST", &format!("/api/v1/findings/{id}/evidence/upload-session"), meta).await;
    assert_eq!((session.status, json_of(&session)["uploadMode"].as_str().map(str::to_string)), (200, Some("local".to_string())));
    let body = format!("--ranh\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/pdf\r\n\r\n{content}\r\n--ranh--\r\n");
    let headers = vec![("origin".to_string(), APP.to_string()), ("content-type".to_string(), "multipart/form-data; boundary=ranh".to_string())];
    app.api(AppRequest { method: "POST".into(), path_and_query: format!("/api/v1/findings/{id}/evidence"), headers, body: body.into_bytes() }).await
}

async fn sync(app: &Desktop) -> Value {
    json_of(&call(app, "POST", "/_app/sync", Value::Null).await)["sync"].clone()
}

fn pending(app: &Desktop) -> u64 {
    app.status()["sync"]["pending"].as_u64().unwrap_or(99)
}

fn unsent(app: &Desktop) -> Vec<(String, String)> {
    let list = app.status()["sync"]["unsent"].as_array().cloned().unwrap_or_default();
    list.iter().map(|item| (item["state"].as_str().unwrap().to_string(), item["id"].as_str().unwrap().to_string())).collect()
}

async fn detail(app: &Desktop, id: &str) -> Value {
    json_of(&read(app, &format!("/api/v1/findings/{id}")).await)
}

/// Web ghi giờ người dùng bấm để tham chiếu, nên máy gửi giờ đó chứ không phải giờ gửi.
#[tokio::test(flavor = "multi_thread")]
async fn each_queued_action_carries_the_time_it_was_clicked() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let clicked = crate::time::iso(bench.clock.load(Ordering::SeqCst));
    assert_eq!(upload(&app, "f1", "a.pdf", "%PDF a").await.status, 200);
    assert_eq!(add_point(&app, "f2", "Thiếu chữ ký trên biên bản.").await.status, 201);

    bench.pass(3600);
    bench.plug.send(true).unwrap();
    sync(&app).await;
    let expected = ["POST findings/f1/evidence", "POST findings/f2/sub-items"].map(|what| (what.to_string(), clicked.clone()));
    assert_eq!(*bench.web.clicks.lock().unwrap(), expected);
}

#[tokio::test(flavor = "multi_thread")]
async fn ten_actions_done_without_network_reach_the_web_once_and_in_order() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let version = detail(&app, "f1").await["version"].clone();
    let customer = json!({ "targetType": "CUSTOMER", "branchCode": "635", "cif": "10482910" });
    let star = call(&app, "PUT", "/api/v1/findings/f1/special-case", json!({ "isSpecialCase": true, "expectedVersion": version })).await;
    assert_eq!(star.status, 200);
    assert_eq!(upload(&app, "f1", "a.pdf", "%PDF a").await.status, 200);
    assert_eq!(submit(&app, "f1").await.status, 200);
    assert_eq!(add_point(&app, "f2", "Thiếu chữ ký trên biên bản.").await.status, 201);
    assert_eq!(add_point(&app, "f2", "Hợp đồng thiếu phụ lục.").await.status, 201);
    assert_eq!(upload(&app, "f2", "b.pdf", "%PDF b").await.status, 200);
    assert_eq!(submit(&app, "f2").await.status, 200);
    assert_eq!(call(&app, "PUT", "/api/v1/workspace/watch-targets", customer.clone()).await.status, 200);
    assert_eq!(call(&app, "PUT", "/api/v1/workspace/accepted", customer).await.status, 200);
    let watched = json_of(&read(&app, "/api/v1/workspace/my-work").await)["watchTargets"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(call(&app, "PATCH", &format!("/api/v1/workspace/watch-targets/{watched}/priority"), json!({ "isPriority": true })).await.status, 200);
    assert_eq!(pending(&app), 10);

    // Màn hình đã đổi theo, dù chưa có gì lên web.
    let first = detail(&app, "f1").await;
    assert_eq!((first["workflowStatus"].as_str(), first["version"].as_u64(), first["isSpecialCase"].as_bool()), (Some("SUBMITTED_BRANCH"), Some(3), Some(true)));
    assert_eq!(first["resolutionNotes"], NOTES);
    assert_eq!(first["history"].as_array().unwrap().len(), 2);
    assert_eq!(detail(&app, "f2").await["subItems"].as_array().unwrap().len(), 2);
    let list = read(&app, "/api/v1/findings?workflowStatus=SUBMITTED_BRANCH").await;
    assert_eq!((json_of(&list)["total"].as_u64(), header_of(&list, CACHED).is_some()), (Some(2), true));
    assert!(bench.web.applied().is_empty());
    let disk = everything_on_disk(bench.dir.path());
    for leaked in [NOTES, "%PDF a", "b.pdf", "phụ lục"] {
        assert!(!disk.contains(leaked), "lộ {leaked}");
    }

    // Hai việc thêm minh chứng phải phân biệt được bằng tên tệp.
    let labels: Vec<String> = app.status()["sync"]["unsent"].as_array().unwrap().iter().map(|item| item["label"].as_str().unwrap().to_string()).collect();
    assert!(labels[1].contains("a.pdf") && labels[5].contains("b.pdf"), "{labels:?}");
    // Việc trên danh sách cá nhân cũng nói về ai.
    assert!([7, 8, 9].iter().all(|&at| labels[at].contains("Đặng Gia")), "{labels:?}");

    // Tắt, mở lại khi vẫn mất mạng.
    let app = bench.open();
    assert_eq!(sign_in(&app, PASSWORD).await.status, 200);
    assert_eq!(pending(&app), 10);
    assert_eq!(detail(&app, "f2").await["workflowStatus"], "SUBMITTED_BRANCH");

    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    let status = sync(&app).await;
    assert_eq!((status["pending"].as_u64(), status["unsent"].as_array().map(Vec::len)), (Some(0), Some(0)), "{status}");
    assert_eq!(bench.web.applied(), [
        "PUT findings/f1/special-case", "POST findings/f1/evidence", "POST findings/f1/actions/submit-branch",
        "POST findings/f2/sub-items", "POST findings/f2/sub-items", "POST findings/f2/evidence", "POST findings/f2/actions/submit-branch",
        "PUT workspace/watch-targets", "PUT workspace/accepted", "PATCH workspace/watch-targets/that-watch-targets/priority",
    ]);
    sync(&app).await;
    assert_eq!(bench.web.applied().len(), 10, "đồng bộ lại không gửi thêm");
}

#[tokio::test(flavor = "multi_thread")]
async fn online_the_screen_changes_first_and_the_app_sends_by_itself() {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    let app = bench.open().with_write_delay(Duration::from_millis(20));
    sign_in(&app, PASSWORD).await;
    let answered = submit(&app, "f1").await;
    assert_eq!((answered.status, json_of(&answered)["workflowStatus"].as_str().map(str::to_string)), (200, Some("SUBMITTED_BRANCH".to_string())));
    app.settle().await;
    assert_eq!((bench.web.applied().len(), pending(&app)), (1, 0));
    assert_eq!(detail(&app, "f1").await["workflowStatus"], "SUBMITTED_BRANCH");
}

#[tokio::test(flavor = "multi_thread")]
async fn work_on_a_finding_someone_else_changed_is_set_aside_with_what_follows_it() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    assert_eq!(add_point(&app, "f1", "Thiếu chữ ký trên biên bản.").await.status, 201);
    assert_eq!(submit(&app, "f1").await.status, 200);
    assert_eq!(submit(&app, "f2").await.status, 200);
    bench.web.change("f1", |stored| stored.version += 1);
    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!(bench.web.applied(), ["POST findings/f2/actions/submit-branch"], "hồ sơ khác vẫn gửi");
    let list = unsent(&app);
    assert_eq!(list.iter().map(|item| item.0.as_str()).collect::<Vec<_>>(), ["failed", "blocked"]);
    assert_eq!(app.status()["sync"]["unsent"][0]["note"], "Thiếu chữ ký trên biên bản.", "còn chữ đã gõ để làm lại");
    let mine = detail(&app, "f1").await;
    assert_eq!((mine["workflowStatus"].as_str(), mine["version"].as_u64()), (Some("PENDING"), Some(2)), "màn hình theo web");
    // Làm tiếp trên hồ sơ đó thì thao tác mới sẽ kẹt sau cái hỏng, nên phải bỏ cái hỏng trước.
    let again = submit(&app, "f1").await;
    assert_eq!((again.status, json_of(&again)["code"].as_str().map(str::to_string)), (409, Some("QUEUE_HAS_FAILURE".to_string())));

    let discarded = call(&app, "POST", "/_app/queue/discard", json!({ "id": list[0].1 })).await;
    assert_eq!((discarded.status, unsent(&app).len()), (200, 0), "bỏ cái đầu thì bỏ luôn cái đi sau");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_lost_on_the_way_is_not_applied_twice() {
    let (bench, app) = started().await;
    bench.web.lose_answers.store(true, Ordering::SeqCst);
    assert_eq!(submit(&app, "f1").await.status, 200);
    sync(&app).await;
    assert_eq!((pending(&app), bench.web.applied().len()), (1, 1));
    bench.web.lose_answers.store(false, Ordering::SeqCst);
    let status = sync(&app).await;
    assert_eq!((status["pending"].as_u64(), bench.web.applied().len(), unsent(&app).len()), (Some(0), 1, 0), "{status}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_evidence_file_is_refused_at_once() {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    bench.web.no_evidence.store(true, Ordering::SeqCst);
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let refused = submit(&app, "f1").await;
    assert_eq!((refused.status, json_of(&refused)["code"].as_str().map(str::to_string)), (422, Some("EVIDENCE_REQUIRED_FOR_WORKFLOW".to_string())));
    assert_eq!(pending(&app), 0);
    // Tải tệp xong thì nộp được, và tệp chờ gửi mở xem lại được.
    let added = json_of(&upload(&app, "f1", "a.pdf", "%PDF cho gui").await);
    let shown = read(&app, added["driveUrl"].as_str().unwrap()).await;
    assert_eq!((shown.status, shown.body.as_slice()), (200, b"%PDF cho gui".as_slice()));
    assert_eq!(submit(&app, "f1").await.status, 200);
    assert_eq!(pending(&app), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_file_added_twice_is_sent_twice() {
    let (bench, app) = started().await;
    upload(&app, "f1", "a.pdf", "%PDF a").await;
    sync(&app).await;
    upload(&app, "f1", "a.pdf", "%PDF a").await;
    let status = sync(&app).await;
    assert_eq!((status["pending"].as_u64(), bench.web.applied().len()), (Some(0), 2), "{status}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_busy_web_keeps_work_on_the_watch_list_in_order() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let customer = json!({ "targetType": "CUSTOMER", "branchCode": "635", "cif": "10482910" });
    let target = json_of(&call(&app, "PUT", "/api/v1/workspace/watch-targets", customer).await)["id"].as_str().unwrap().to_string();
    call(&app, "PATCH", &format!("/api/v1/workspace/watch-targets/{target}/priority"), json!({ "isPriority": true })).await;
    bench.web.busy_watch.store(true, Ordering::SeqCst);
    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    // Mục chưa được thêm thì lệnh đặt ưu tiên cho nó phải đợi, không được gửi với mã tạm.
    assert_eq!((pending(&app), bench.web.applied().len()), (2, 0));
    bench.web.busy_watch.store(false, Ordering::SeqCst);
    sync(&app).await;
    assert_eq!(bench.web.applied(), ["PUT workspace/watch-targets", "PATCH workspace/watch-targets/that-watch-targets/priority"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_submit_waits_while_its_file_is_being_scanned() {
    let bench = Bench::new().await;
    bench.web.previews.store(true, Ordering::SeqCst);
    bench.web.no_evidence.store(true, Ordering::SeqCst);
    bench.web.quarantine.store(true, Ordering::SeqCst);
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    upload(&app, "f1", "a.pdf", "%PDF a").await;
    submit(&app, "f1").await;
    sync(&app).await;
    assert_eq!(unsent(&app).iter().map(|item| item.0.as_str()).collect::<Vec<_>>(), ["waiting"]);
    bench.web.change("f1", |stored| stored.evidences[0]["status"] = json!("AVAILABLE"));
    let status = sync(&app).await;
    assert_eq!(status["pending"], 0, "{status}");
    assert_eq!(bench.web.applied(), ["POST findings/f1/evidence", "POST findings/f1/actions/submit-branch"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ended_web_session_holds_the_queue_until_signing_in_again() {
    let (bench, app) = started().await;
    bench.web.session_revoked.store(true, Ordering::SeqCst);
    assert_eq!(submit(&app, "f1").await.status, 200);
    let status = sync(&app).await;
    assert_eq!((status["needsLogin"].as_bool(), status["pending"].as_u64()), (Some(true), Some(1)));
    bench.web.session_revoked.store(false, Ordering::SeqCst);
    call(&app, "POST", "/_app/lock", Value::Null).await;
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!((bench.web.applied().len(), pending(&app)), (1, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_with_unsent_work_keeps_it() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    submit(&app, "f1").await;
    assert_eq!(call(&app, "POST", "/api/v1/auth/logout", Value::Null).await.status, 204);
    assert_eq!(app.status()["sync"]["open"], false);
    assert!(Vault::any(&bench.vaults()));
    bench.plug.send(true).unwrap();
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!((bench.web.applied().len(), pending(&app)), (1, 0));
    // Hết việc chờ thì đăng xuất xóa dữ liệu như cũ.
    call(&app, "POST", "/api/v1/auth/logout", Value::Null).await;
    assert!(!Vault::any(&bench.vaults()));
}

#[tokio::test(flavor = "multi_thread")]
async fn another_account_never_sends_the_previous_queue() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    submit(&app, "f1").await;
    bench.plug.send(true).unwrap();
    let other = call(&app, "POST", "/api/v1/auth/login", json!({ "username": OTHER_EMAIL, "password": PASSWORD })).await;
    assert_eq!(other.status, 200);
    app.settle().await;
    sync(&app).await;
    assert_eq!((bench.web.applied().len(), pending(&app)), (0, 0));
    sign_in(&app, PASSWORD).await;
    sync(&app).await;
    assert_eq!(bench.web.applied(), ["POST findings/f1/actions/submit-branch"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_in_progress_never_mixes_two_accounts() {
    let (bench, app) = started().await;
    bench.web.snapshot_delay_ms.store(300, Ordering::SeqCst);
    let running = app.clone();
    let download = tokio::spawn(async move { sync(&running).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    call(&app, "POST", "/api/v1/auth/login", json!({ "username": OTHER_EMAIL, "password": PASSWORD })).await;
    download.await.unwrap();
    app.settle().await;
    bench.web.snapshot_delay_ms.store(0, Ordering::SeqCst);
    bench.unplug();
    let app = bench.open();
    sign_in(&app, PASSWORD).await;
    let shown = names(&read(&app, "/api/v1/findings").await);
    assert_eq!(shown.len(), 2);
    assert!(shown.iter().all(|name| !name.contains("người khác")), "{shown:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chosen_recipient_shows_on_the_route_straight_away() {
    let (bench, app) = started().await;
    bench.unplug();
    sync(&app).await;
    let body = json!({ "expectedVersion": 1, "resolutionNotes": NOTES, "approverSelections": { "BRANCH_CONTROLLER": "ks2" } });
    assert_eq!(call(&app, "POST", SUBMIT, body).await.status, 200);
    let route = json_of(&read(&app, "/api/v1/findings/f1/approval-route").await);
    assert_eq!(route["steps"][1]["assigneeName"], "Kiểm Soát Hai");
    assert_eq!(detail(&app, "f1").await["approvalRoute"]["branchControllerUserId"], "ks2");
    assert_eq!(json_of(&read(&app, "/api/v1/findings/f1/next-approvers").await)["options"].as_array().map(Vec::len), Some(0));
    assert_eq!(json_of(&read(&app, "/api/v1/findings/f2/next-approvers").await)["options"].as_array().map(Vec::len), Some(2));
}
