//! Định tuyến mọi yêu cầu của cửa sổ ứng dụng: giao diện đóng gói sẵn, trang cài đặt proxy và lời gọi
//! tới bản web. Chuyển từ `gateway.ts` và `settings-routes.ts`, giữ nguyên địa chỉ để dùng chung trang.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, PoisonError};

use serde_json::{json, Value};

use crate::forward::{problem, AppRequest, AppResponse, Forwarder};
use crate::rules::ProxyError;

/// Tệp giao diện đóng gói trong ứng dụng.
pub trait Assets: Send + Sync {
    /// Nội dung và kiểu của tệp theo đường dẫn bắt đầu bằng "/". `None` khi không có.
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)>;
}

pub type Answer<'a> = Pin<Box<dyn Future<Output = AppResponse> + Send + 'a>>;

/// Lớp đứng trước bộ chuyển tiếp: trả lời bằng dữ liệu trên máy và đồng bộ.
pub trait Layer: Send + Sync {
    /// Trả lời một lời gọi `/api/*` hoặc `/_app/*`.
    fn api(&self, request: AppRequest) -> Answer<'_>;
    /// Các trường thêm vào `/_gateway/status`.
    fn status(&self) -> Value;
}

pub struct App {
    forwarder: Arc<Forwarder>,
    own_origin: String,
    assets: Box<dyn Assets>,
    layer: Option<Arc<dyn Layer>>,
}

impl App {
    pub fn new(forwarder: Arc<Forwarder>, own_origin: &str, assets: Box<dyn Assets>) -> Self {
        Self { forwarder, own_origin: own_origin.to_string(), assets, layer: None }
    }

    pub fn with_layer(mut self, layer: Arc<dyn Layer>) -> Self {
        self.layer = Some(layer);
        self
    }

    pub async fn handle(&self, request: AppRequest) -> AppResponse {
        let path = request.path_and_query.split('?').next().unwrap_or_default().to_string();
        let reading = matches!(request.method.as_str(), "GET" | "HEAD");
        if path.starts_with("/api/") || path.starts_with("/_app/") {
            return match &self.layer {
                Some(layer) => layer.api(request).await,
                None => self.forwarder.forward(request).await,
            };
        }
        if path.starts_with("/_gateway/api/") {
            return self.settings_api(&path, request).await;
        }
        if !reading {
            return problem(405, "GATEWAY_METHOD_NOT_ALLOWED", "Phương thức không được phép", "Địa chỉ này không nhận phương thức đó.");
        }
        match path.as_str() {
            "/_gateway/status" => {
                let remote = self.forwarder.remote().origin().ascii_serialization();
                let mut status = json!({ "remote": remote, "network": self.forwarder.network().await, "offlineCache": self.layer.is_some() });
                if let (Some(layer), Some(fields)) = (&self.layer, status.as_object_mut()) {
                    if let Value::Object(extra) = layer.status() {
                        fields.extend(extra);
                    }
                }
                json_reply(&status)
            }
            "/_gateway/settings" => self.file("/_gateway/settings.html"),
            "/_gateway/settings.js" => self.file("/_gateway/settings.js"),
            "/" => self.file("/index.html"),
            _ if self.assets.get(&path).is_some() => self.file(&path),
            // Địa chỉ có phần mở rộng là tệp thật bị thiếu; địa chỉ còn lại là màn hình của ứng dụng.
            _ if path.rsplit('/').next().is_some_and(|name| name.contains('.')) => {
                problem(404, "GATEWAY_FILE_NOT_FOUND", "Không tìm thấy tệp", "Tệp này không có trong bản giao diện đã đóng gói.")
            }
            _ => self.file("/index.html"),
        }
    }

    fn file(&self, path: &str) -> AppResponse {
        let Some((mut body, mime)) = self.assets.get(path) else {
            return problem(404, "GATEWAY_FILE_NOT_FOUND", "Không tìm thấy tệp", "Tệp này không có trong bản giao diện đã đóng gói.");
        };
        if path == "/index.html" {
            // Đánh dấu trang ứng dụng để giao diện hiện liên kết cài đặt kết nối.
            let marked = String::from_utf8_lossy(&body).replacen("</head>", "<meta name=\"audit-bgs-gateway\" content=\"settings\"></head>", 1);
            body = marked.into_bytes();
        }
        // Tệp trong /assets/ có mã băm trong tên nên nội dung không bao giờ đổi.
        let cache = if path.starts_with("/assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
        reply(200, &mime, cache, body)
    }

    async fn settings_api(&self, path: &str, request: AppRequest) -> AppResponse {
        let testing = path == "/_gateway/api/proxy/test";
        if !testing && path != "/_gateway/api/proxy" {
            return problem(404, "GATEWAY_NOT_FOUND", "Không tìm thấy", "Ứng dụng không có địa chỉ này.");
        }
        let header = |name: &str| request.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str());
        let forbidden = || problem(403, "GATEWAY_ORIGIN_REJECTED", "Nguồn yêu cầu không hợp lệ", "Chỉ trang cài đặt của ứng dụng được gọi vào đây.");
        let origin = header("origin");
        let site = header("sec-fetch-site");
        let method = request.method.as_str();
        if !testing && matches!(method, "GET" | "HEAD") {
            if site == Some("cross-site") || origin.is_some_and(|origin| origin != self.own_origin) {
                return forbidden();
            }
            return self.view().await;
        }
        let allowed: &[&str] = if testing { &["POST"] } else { &["PUT", "DELETE"] };
        if !allowed.contains(&method) {
            return problem(405, "GATEWAY_METHOD_NOT_ALLOWED", "Phương thức không được phép", "Địa chỉ này không nhận phương thức đó.");
        }
        // Lệnh ghi luôn kèm Origin; thiếu hoặc khác nghĩa là không phải trang của ứng dụng.
        if origin != Some(self.own_origin.as_str()) || site.is_some_and(|site| site != "same-origin") {
            return forbidden();
        }
        if method == "DELETE" {
            self.forwarder.proxy_store().write().unwrap_or_else(PoisonError::into_inner).reset();
            return self.view().await;
        }
        let json_type = header("content-type").is_some_and(|value| value.to_ascii_lowercase().starts_with("application/json"));
        if !json_type {
            return problem(415, "GATEWAY_JSON_REQUIRED", "Kiểu nội dung không hợp lệ", "Cấu hình phải gửi dạng JSON.");
        }
        if request.body.len() > MAX_SETTINGS_BODY {
            return problem(413, "GATEWAY_BODY_TOO_LARGE", "Nội dung quá lớn", "Cấu hình gửi lên lớn hơn 16 KB.");
        }
        let Ok(form) = serde_json::from_slice::<Value>(&request.body) else {
            return problem(400, "PROXY_FORM_INVALID", "Cấu hình chưa hợp lệ", "Nội dung gửi lên không phải JSON.");
        };
        let rejected = |error: ProxyError| {
            let status = if error.code == "GATEWAY_SETTINGS_FAILED" { 500 } else { 400 };
            problem(status, error.code, "Cấu hình chưa hợp lệ", &error.message)
        };
        if testing {
            let choice = self.forwarder.proxy_store().read().unwrap_or_else(PoisonError::into_inner).resolve(&form);
            return match choice {
                Ok(choice) => json_reply(&self.forwarder.test(&choice.settings).await),
                Err(error) => rejected(error),
            };
        }
        let saved = self.forwarder.proxy_store().write().unwrap_or_else(PoisonError::into_inner).save(&form);
        match saved {
            Ok(()) => self.view().await,
            Err(error) => rejected(error),
        }
    }

    async fn view(&self) -> AppResponse {
        let network = self.forwarder.network().await;
        let mut view = self.forwarder.proxy_store().read().unwrap_or_else(PoisonError::into_inner).view();
        view["remote"] = json!(self.forwarder.remote().origin().ascii_serialization());
        view["network"] = json!(network);
        json_reply(&view)
    }
}

const MAX_SETTINGS_BODY: usize = 16 * 1024;

/// Cùng bộ tiêu đề bảo mật với vercel.json, trừ HSTS vì địa chỉ trong ứng dụng là http.
const SECURITY_HEADERS: [(&str, &str); 6] = [
    ("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"),
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("referrer-policy", "no-referrer"),
    ("cross-origin-opener-policy", "same-origin"),
    ("permissions-policy", "geolocation=(), microphone=(), camera=(), payment=()"),
];

fn reply(status: u16, content_type: &str, cache: &str, body: Vec<u8>) -> AppResponse {
    let headers = [("content-type", content_type), ("cache-control", cache)]
        .into_iter()
        .chain(SECURITY_HEADERS)
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    AppResponse { status, headers, body }
}

fn json_reply(value: &Value) -> AppResponse {
    reply(200, "application/json; charset=utf-8", "no-store", value.to_string().into_bytes())
}

/// Trang hiện khi cấu hình chưa dùng được, thay cho việc ứng dụng tắt không lời.
pub fn config_error_page(message: &str) -> AppResponse {
    let safe = message.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let page = format!(
        "<!doctype html><html lang=\"vi\"><head><meta charset=\"utf-8\"><title>AuditBGS</title></head>\
         <body style=\"font-family:Segoe UI,sans-serif;margin:3rem;max-width:40rem\"><h1>Chưa mở được AuditBGS</h1>\
         <p>{safe}</p><p>Sửa tệp cau-hinh.env cạnh ứng dụng bằng Notepad rồi mở lại.</p></body></html>"
    );
    reply(500, "text/html; charset=utf-8", "no-store", page.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ProxyStore;
    use crate::rules::{ProxySettings, Route, System, SystemProxy};
    use axum::routing::get;
    use url::Url;

    const APP: &str = "http://bgs.localhost";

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

    struct Files;
    impl Assets for Files {
        fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
            let (body, mime) = match path {
                "/index.html" => ("<html><head><title>x</title></head></html>", "text/html"),
                "/assets/a.js" => ("let a", "text/javascript"),
                "/_gateway/settings.html" => ("<h1>Cai dat</h1>", "text/html"),
                "/_gateway/settings.js" => ("'use strict'", "text/javascript"),
                _ => return None,
            };
            Some((body.as_bytes().to_vec(), mime.to_string()))
        }
    }

    async fn app() -> (App, tempfile::TempDir) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let remote = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let router = axum::Router::new().route("/api/v1/health", get(|| async { "{\"status\":\"ok\"}" }));
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let dir = tempfile::tempdir().unwrap();
        let store = ProxyStore::new(dir.path().join("proxy.json"), ProxySettings::default());
        let forwarder = Forwarder::new(remote, APP, store, Arc::new(NoSystem));
        (App::new(Arc::new(forwarder), APP, Box::new(Files)), dir)
    }

    async fn call(app: &App, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> AppResponse {
        app.handle(AppRequest {
            method: method.into(),
            path_and_query: path.into(),
            headers: headers.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
            body: body.as_bytes().to_vec(),
        })
        .await
    }
    fn header<'a>(response: &'a AppResponse, name: &str) -> &'a str {
        response.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str()).unwrap_or_default()
    }
    fn text(response: &AppResponse) -> String {
        String::from_utf8_lossy(&response.body).into_owned()
    }
    fn body(response: &AppResponse) -> Value {
        serde_json::from_slice(&response.body).unwrap_or(Value::Null)
    }
    const JSON: [(&str, &str); 2] = [("origin", APP), ("content-type", "application/json")];

    #[tokio::test(flavor = "multi_thread")]
    async fn serves_the_interface_and_marks_it() {
        let (app, _dir) = app().await;
        for path in ["/", "/index.html", "/ho-so/find-1?tab=2"] {
            let page = call(&app, "GET", path, &[], "").await;
            assert_eq!(page.status, 200, "{path}");
            assert!(text(&page).contains("<meta name=\"audit-bgs-gateway\" content=\"settings\"></head>"), "{path}");
            assert!(header(&page, "content-security-policy").contains("connect-src 'self'"));
            assert_eq!(header(&page, "cache-control"), "no-cache");
        }
        let script = call(&app, "GET", "/assets/a.js", &[], "").await;
        assert_eq!((header(&script, "content-type"), text(&script).as_str()), ("text/javascript", "let a"));
        assert!(header(&script, "cache-control").contains("immutable"));
        assert_eq!(call(&app, "GET", "/assets/thieu.js", &[], "").await.status, 404);
        assert_eq!(call(&app, "POST", "/index.html", &[], "").await.status, 405);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn api_calls_go_to_the_web_and_status_names_it() {
        let (app, _dir) = app().await;
        assert_eq!(text(&call(&app, "GET", "/api/v1/health", &[], "").await), "{\"status\":\"ok\"}");
        let status = body(&call(&app, "GET", "/_gateway/status", &[], "").await);
        assert!(status["remote"].as_str().unwrap().starts_with("http://127.0.0.1:"));
        assert_eq!((status["network"].as_str(), status["offlineCache"].as_bool()), (Some("đi thẳng, không qua proxy"), Some(false)));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_settings_page_shows_the_current_settings() {
        let (app, _dir) = app().await;
        assert!(text(&call(&app, "GET", "/_gateway/settings", &[], "").await).contains("Cai dat"));
        assert_eq!(header(&call(&app, "GET", "/_gateway/settings.js", &[], "").await, "content-type"), "text/javascript");
        let view = body(&call(&app, "GET", "/_gateway/api/proxy", &[], "").await);
        assert_eq!((view["saved"].as_bool(), view["settings"]["mode"].as_str()), (Some(false), Some("system")));
        assert!(view["remote"].is_string() && view["network"].is_string());
        assert_eq!(call(&app, "GET", "/_gateway/api/khac", &[], "").await.status, 404);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn saving_needs_the_app_origin_and_json() {
        let (app, _dir) = app().await;
        let body_text = "{\"mode\":\"none\"}";
        let path = "/_gateway/api/proxy";
        for headers in [&[("content-type", "application/json")][..], &[("origin", "https://ke-gian.vn"), ("content-type", "application/json")][..]] {
            assert_eq!(call(&app, "PUT", path, headers, body_text).await.status, 403);
        }
        assert_eq!(call(&app, "PUT", path, &[("origin", APP), ("content-type", "text/plain")], body_text).await.status, 415);
        assert_eq!(call(&app, "PUT", path, &JSON, "{hong").await.status, 400);
        assert_eq!(call(&app, "PUT", path, &JSON, &" ".repeat(17 * 1024)).await.status, 413);
        assert_eq!(call(&app, "PATCH", path, &JSON, body_text).await.status, 405);
        let rejected = call(&app, "PUT", path, &JSON, "{\"mode\":\"manual\"}").await;
        assert_eq!((rejected.status, body(&rejected)["code"].as_str().map(str::to_string)), (400, Some("PROXY_FORM_INVALID".to_string())));

        let saved = body(&call(&app, "PUT", path, &JSON, body_text).await);
        assert_eq!((saved["saved"].as_bool(), saved["settings"]["mode"].as_str()), (Some(true), Some("none")));
        let reset = body(&call(&app, "DELETE", path, &[("origin", APP)], "").await);
        assert_eq!(reset["saved"], false);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn trying_settings_reports_without_saving() {
        let (app, _dir) = app().await;
        let tried = body(&call(&app, "POST", "/_gateway/api/proxy/test", &JSON, "{\"mode\":\"none\"}").await);
        assert_eq!((tried["ok"].as_bool(), tried["status"].as_u64()), (Some(true), Some(200)));
        assert_eq!(body(&call(&app, "GET", "/_gateway/api/proxy", &[], "").await)["saved"], false);
        assert_eq!(call(&app, "GET", "/_gateway/api/proxy/test", &[], "").await.status, 405);
    }

    struct Local;
    impl Layer for Local {
        fn api(&self, request: AppRequest) -> Answer<'_> {
            Box::pin(async move { problem(418, "TU_LOP_TREN_MAY", "x", &request.path_and_query) })
        }
        fn status(&self) -> Value {
            json!({ "sync": { "open": true } })
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_local_layer_answers_api_calls_and_reports_in_status() {
        let (app, _dir) = app().await;
        let app = app.with_layer(Arc::new(Local));
        for path in ["/api/v1/health", "/_app/sync", "/_app/upload/ab"] {
            assert_eq!(call(&app, "POST", path, &[], "").await.status, 418, "{path}");
        }
        let status = body(&call(&app, "GET", "/_gateway/status", &[], "").await);
        assert_eq!((status["offlineCache"].as_bool(), status["sync"]["open"].as_bool()), (Some(true), Some(true)));
        assert!(status["remote"].is_string());
    }

    #[test]
    fn a_config_problem_is_shown_as_text_not_markup() {
        let page = config_error_page("thiếu REMOTE_URL <script>");
        assert_eq!(page.status, 500);
        assert!(text(&page).contains("thiếu REMOTE_URL &lt;script&gt;"));
        assert!(header(&page, "content-type").starts_with("text/html"));
    }
}
