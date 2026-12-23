//! Chuyển lời gọi của giao diện sang bản web, đi qua proxy đã chọn. Cookie và mã CSRF nằm ở đây,
//! nên giao diện không cần biết bản web ở đâu.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::{Duration, Instant};

use percent_encoding::percent_decode_str;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde_json::{json, Value};
use url::Url;

use crate::config::ProxyStore;
use crate::jar::Jar;
use crate::rules::{choose_routes, describe_routes, ProxyError, ProxyHop, ProxyKind, ProxySettings, Route, System};

#[derive(Debug, Clone, Default)]
pub struct AppRequest {
    pub method: String,
    pub path_and_query: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct AppResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Lỗi theo dạng problem+json của bản web, để giao diện đọc được như nhau.
pub fn problem(status: u16, code: &str, title: &str, detail: &str) -> AppResponse {
    let body = json!({
        "type": format!("https://audit-bgs.local/problems/{}", code.to_lowercase().replace('_', "-")),
        "title": title, "status": status, "detail": detail, "code": code,
    });
    AppResponse {
        status,
        headers: vec![
            ("content-type".into(), "application/problem+json; charset=utf-8".into()),
            ("cache-control".into(), "no-store".into()),
        ],
        body: body.to_string().into_bytes(),
    }
}

/// Đường tải tệp mà ứng dụng thay cho địa chỉ tải thẳng lên Google Drive.
const UPLOAD_PREFIX: &str = "/_app/upload/";

const CSRF_COOKIE: &str = "audit_bgs_csrf";
const HOP_BY_HOP: [&str; 9] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];
/// Tiêu đề của giao diện bị bỏ để Rust tự đặt. Bỏ accept-encoding để bản web trả nội dung không nén.
const REPLACED: [&str; 7] = ["host", "origin", "referer", "cookie", "x-csrf-token", "content-length", "accept-encoding"];

fn google_upload(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(|host| host == "www.googleapis.com" || host.ends_with(".googleapis.com"))
}

pub struct Forwarder {
    remote: Url,
    own_origin: String,
    store: RwLock<ProxyStore>,
    system: Arc<dyn System>,
    jar: Mutex<Jar>,
    clients: Mutex<HashMap<Route, reqwest::Client>>,
    uploads: Mutex<HashMap<String, Url>>,
    upload_allowed: fn(&Url) -> bool,
    timeout: Duration,
}

impl Forwarder {
    pub fn new(remote: Url, own_origin: &str, store: ProxyStore, system: Arc<dyn System>) -> Self {
        Self {
            remote,
            own_origin: own_origin.to_string(),
            store: RwLock::new(store),
            system,
            jar: Mutex::default(),
            clients: Mutex::default(),
            uploads: Mutex::default(),
            upload_allowed: google_upload,
            timeout: Duration::from_secs(60),
        }
    }

    pub fn remote(&self) -> &Url {
        &self.remote
    }

    /// Bỏ cookie đang giữ, dùng khi đăng xuất.
    pub fn forget_session(&self) {
        *self.jar() = Jar::default();
    }

    pub fn proxy_store(&self) -> &RwLock<ProxyStore> {
        &self.store
    }

    pub async fn forward(&self, request: AppRequest) -> AppResponse {
        self.handle(request).await.unwrap_or_else(|failure| failure.response())
    }

    /// Như `forward`, nhưng trả `Err` khi lời gọi không tới được bản web (mạng, proxy, chứng chỉ).
    pub async fn attempt(&self, request: AppRequest) -> Result<AppResponse, AppResponse> {
        match self.handle(request).await {
            Ok(response) => Ok(response),
            Err(failure) if failure.unreached => Err(failure.response()),
            Err(failure) => Ok(failure.response()),
        }
    }

    /// Lời từ chối khi yêu cầu không đến từ trang của ứng dụng. Câu trả lời lấy trên máy cũng phải qua kiểm tra này.
    pub fn refuse_foreign(&self, request: &AppRequest) -> Option<AppResponse> {
        let foreign = request.header("origin").is_some_and(|origin| origin != self.own_origin);
        (foreign || request.header("sec-fetch-site") == Some("cross-site"))
            .then(|| problem(403, "GATEWAY_ORIGIN_REJECTED", "Nguồn yêu cầu không hợp lệ", "Chỉ trang của chính ứng dụng này được gọi bản web."))
    }

    /// Gọi thử đường kiểm tra sức khỏe của bản web bằng cấu hình đang nhập, không lưu.
    pub async fn test(&self, settings: &ProxySettings) -> Value {
        let started = Instant::now();
        let Ok(target) = self.remote.join("/api/v1/health") else { return json!({ "ok": false }) };
        match self.send(settings, Method::GET, &target, HeaderMap::new(), Vec::new(), self.timeout).await {
            Ok((response, routes)) => json!({
                "ok": response.status().as_u16() == 200,
                "status": response.status().as_u16(),
                "network": describe_routes(&routes),
                "ms": u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            }),
            Err(failure) => json!({ "ok": false, "code": failure.code, "message": failure.message }),
        }
    }

    /// Một dòng cho biết ứng dụng đang đi ra mạng bằng cách nào.
    pub async fn network(&self) -> String {
        match self.routes(self.settings(), self.remote.clone()).await {
            Ok(routes) => describe_routes(&routes),
            Err(error) => error.message,
        }
    }

    fn settings(&self) -> ProxySettings {
        self.store.read().unwrap_or_else(PoisonError::into_inner).current().clone()
    }

    fn jar(&self) -> MutexGuard<'_, Jar> {
        self.jar.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn uploads(&self) -> MutexGuard<'_, HashMap<String, Url>> {
        self.uploads.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn handle(&self, request: AppRequest) -> Result<AppResponse, Failure> {
        if let Some(refused) = self.refuse_foreign(&request) {
            return Ok(refused);
        }
        if let Some(token) = request.path_and_query.strip_prefix(UPLOAD_PREFIX) {
            let token = token.to_string();
            return self.upload(&token, request).await;
        }
        let bad_path = || Failure::app(400, "GATEWAY_BAD_PATH", "Đường dẫn không hợp lệ", "Đường dẫn API không hợp lệ.");
        if !request.path_and_query.starts_with('/') {
            return Err(bad_path());
        }
        let target = self.remote.join(&request.path_and_query).map_err(|_| bad_path())?;
        // join đã gộp các đoạn ".." và hiểu "//ten-mien" là máy khác, nên kiểm tra trên kết quả.
        if target.origin() != self.remote.origin() || !target.path().starts_with("/api/") {
            return Err(bad_path());
        }
        let method = Method::from_bytes(request.method.as_bytes()).map_err(|_| bad_path())?;
        let headers = self.api_headers(&request, &method);
        let upload_session = method == Method::POST
            && target.path().starts_with("/api/v1/findings/")
            && target.path().ends_with("/evidence/upload-session");
        let (response, _) = self.send(&self.settings(), method, &target, headers, request.body, self.timeout).await?;

        let status = response.status().as_u16();
        let mut out = Vec::new();
        {
            let mut jar = self.jar();
            for (name, value) in response.headers() {
                let Ok(text) = value.to_str() else { continue };
                match name.as_str() {
                    "set-cookie" => jar.absorb(text),
                    "location" => out.push(("location".to_string(), self.local_location(text))),
                    name if HOP_BY_HOP.contains(&name) || name == "content-length" => {}
                    name => out.push((name.to_string(), text.to_string())),
                }
            }
        }
        let mut body = response.bytes().await.map_err(|_| Failure::cut_off())?.to_vec();
        if upload_session && status == 200 {
            body = self.route_upload_through_app(body)?;
        }
        Ok(AppResponse { status, headers: out, body })
    }

    /// Đổi địa chỉ của bản web trong tiêu đề Location sang địa chỉ của ứng dụng.
    fn local_location(&self, location: &str) -> String {
        let origin = self.remote.origin().ascii_serialization();
        match location.strip_prefix(&origin) {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{}{rest}", self.own_origin),
            _ => location.to_string(),
        }
    }

    fn api_headers(&self, request: &AppRequest, method: &Method) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in &request.headers {
            let name = name.to_ascii_lowercase();
            if HOP_BY_HOP.contains(&name.as_str()) || REPLACED.contains(&name.as_str()) || name.starts_with("sec-") {
                continue;
            }
            if let (Ok(name), Ok(value)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
                headers.append(name, value);
            }
        }
        let writes = ![Method::GET, Method::HEAD, Method::OPTIONS].contains(method);
        let origin = self.remote.origin().ascii_serialization();
        let jar = self.jar();
        let added = [
            ("origin", (writes || request.header("origin").is_some()).then(|| origin.clone())),
            ("referer", request.header("referer").and_then(|referer| referer.strip_prefix(&self.own_origin)).map(|rest| format!("{origin}{rest}"))),
            ("cookie", jar.header()),
            ("x-csrf-token", jar.get(CSRF_COOKIE).filter(|_| writes).map(|token| percent_decode_str(token).decode_utf8_lossy().into_owned())),
        ];
        for (name, value) in added {
            if let Some(value) = value.and_then(|value| HeaderValue::from_str(&value).ok()) {
                headers.insert(name, value);
            }
        }
        headers
    }

    /// Ứng dụng không cho giao diện gọi ra ngoài, nên địa chỉ tải thẳng lên Drive được thay bằng đường của ứng dụng.
    fn route_upload_through_app(&self, body: Vec<u8>) -> Result<Vec<u8>, Failure> {
        let Ok(mut session) = serde_json::from_slice::<Value>(&body) else { return Ok(body) };
        if session["uploadMode"] != "google-drive" {
            return Ok(body);
        }
        let rejected = || Failure::app(502, "UPLOAD_URL_REJECTED", "Địa chỉ tải tệp không hợp lệ", "Bản web trả về địa chỉ tải tệp không thuộc Google Drive.");
        let url = session["uploadUrl"].as_str().and_then(|url| Url::parse(url).ok()).ok_or_else(rejected)?;
        if !(self.upload_allowed)(&url) {
            return Err(rejected());
        }
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| rejected())?;
        let token: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        session["uploadUrl"] = json!(format!("{UPLOAD_PREFIX}{token}"));
        self.uploads().insert(token, url);
        Ok(session.to_string().into_bytes())
    }

    async fn upload(&self, token: &str, request: AppRequest) -> Result<AppResponse, Failure> {
        let target = self.uploads().get(token).cloned().filter(|_| request.method == "PUT").ok_or_else(|| {
            Failure::app(404, "UPLOAD_SESSION_UNKNOWN", "Phiên tải tệp không còn", "Phiên tải tệp đã dùng hoặc đã hết. Chọn lại tệp rồi tải lên.")
        })?;
        // Chỉ gửi hai tiêu đề mô tả tệp: cookie và mã CSRF của bản web không được rời sang Google.
        let mut headers = HeaderMap::new();
        for name in ["content-type", "content-range"] {
            if let Some(value) = request.header(name).and_then(|value| HeaderValue::from_str(value).ok()) {
                headers.insert(name, value);
            }
        }
        // Tệp bằng chứng có thể lớn và mạng cơ quan có thể chậm, nên chờ lâu hơn lời gọi API.
        let (response, _) = self.send(&self.settings(), Method::PUT, &target, headers, request.body, self.timeout * 10).await?;
        let status = response.status().as_u16();
        if response.status().is_success() {
            self.uploads().remove(token);
        }
        let out = ["content-type", "range"]
            .iter()
            .filter_map(|name| Some((name.to_string(), response.headers().get(*name)?.to_str().ok()?.to_string())))
            .collect();
        let body = response.bytes().await.map_err(|_| Failure::cut_off())?.to_vec();
        Ok(AppResponse { status, headers: out, body })
    }

    /// Đọc proxy của Windows và tệp PAC có thể chờ mạng, nên chạy ngoài luồng xử lý chính.
    async fn routes(&self, settings: ProxySettings, target: Url) -> Result<Vec<Route>, ProxyError> {
        let system = Arc::clone(&self.system);
        tokio::task::spawn_blocking(move || choose_routes(&target, &settings, system.as_ref()))
            .await
            .unwrap_or_else(|_| Err(ProxyError::new("PROXY_PAC_FAILED", "Không đọc được cấu hình proxy.")))
    }

    fn client(&self, route: &Route) -> Result<reqwest::Client, Failure> {
        let mut clients = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = clients.get(route) {
            return Ok(client.clone());
        }
        let client = build_client(route).map_err(|_| {
            Failure::setup(ProxyError::new("PROXY_URL_INVALID", "Địa chỉ proxy không dùng được. Kiểm tra lại máy chủ, cổng và loại proxy."))
        })?;
        clients.insert(route.clone(), client.clone());
        Ok(client)
    }

    /// Thử lần lượt các tuyến. Chỉ sang tuyến kế khi chưa nối được, nên lệnh ghi không bị gửi hai lần.
    async fn send(
        &self,
        settings: &ProxySettings,
        method: Method,
        target: &Url,
        headers: HeaderMap,
        body: Vec<u8>,
        timeout: Duration,
    ) -> Result<(reqwest::Response, Vec<Route>), Failure> {
        let routes = self.routes(settings.clone(), target.clone()).await.map_err(Failure::setup)?;
        let mut first = None;
        for route in &routes {
            let sent = self
                .client(route)?
                .request(method.clone(), target.clone())
                .headers(headers.clone())
                .body(body.clone())
                .timeout(timeout)
                .send()
                .await;
            match sent {
                Ok(response) if response.status().as_u16() == 407 && matches!(route, Route::Proxy(_)) => {
                    return Err(Failure::proxy_login(response.headers()));
                }
                Ok(response) => return Ok((response, routes)),
                Err(error) => {
                    let failure = describe(&error, route);
                    if !error.is_connect() {
                        return Err(failure);
                    }
                    first.get_or_insert(failure);
                }
            }
        }
        Err(first.unwrap_or_else(Failure::cut_off))
    }
}

impl AppRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str())
    }
}

fn build_client(route: &Route) -> reqwest::Result<reqwest::Client> {
    // no_proxy trước: chỉ dùng proxy do quy tắc của ứng dụng chọn, không để thư viện tự đọc biến môi trường.
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15));
    if let Route::Proxy(hop) = route {
        builder = builder.proxy(proxy_for(hop)?);
    }
    builder.build()
}

fn proxy_for(hop: &ProxyHop) -> reqwest::Result<reqwest::Proxy> {
    let scheme = match (hop.kind, hop.remote_dns) {
        (ProxyKind::Http, _) => "http",
        (ProxyKind::Https, _) => "https",
        (ProxyKind::Socks4, false) => "socks4",
        (ProxyKind::Socks4, true) => "socks4a",
        (ProxyKind::Socks5, false) => "socks5",
        (ProxyKind::Socks5, true) => "socks5h",
    };
    let host = if hop.host.contains(':') { format!("[{}]", hop.host) } else { hop.host.clone() };
    let proxy = reqwest::Proxy::all(format!("{scheme}://{host}:{}", hop.port))?;
    // SOCKS4 không có mật khẩu, và thư viện dừng hẳn chương trình nếu cố gắn.
    Ok(match &hop.username {
        Some(username) if hop.kind != ProxyKind::Socks4 => proxy.basic_auth(username, hop.password.as_deref().unwrap_or_default()),
        _ => proxy,
    })
}

struct Failure {
    status: u16,
    code: &'static str,
    title: &'static str,
    message: String,
    /// Lời gọi chưa tới được bản web.
    unreached: bool,
}

const UNREACHABLE_TITLE: &str = "Không kết nối được bản web";

impl Failure {
    fn app(status: u16, code: &'static str, title: &'static str, message: &str) -> Self {
        Self { status, code, title, message: message.to_string(), unreached: false }
    }

    fn network(status: u16, code: &'static str, message: &str) -> Self {
        Self { unreached: true, ..Self::app(status, code, UNREACHABLE_TITLE, message) }
    }

    fn setup(error: ProxyError) -> Self {
        Self { status: 502, code: error.code, title: "Cấu hình proxy chưa dùng được", message: error.message, unreached: true }
    }

    fn cut_off() -> Self {
        Self::network(502, "REMOTE_UNREACHABLE", "Kết nối tới bản web bị ngắt giữa chừng. Thử lại.")
    }

    fn proxy_login(headers: &HeaderMap) -> Self {
        let offered = headers.get_all("proxy-authenticate").iter().filter_map(|value| value.to_str().ok()).collect::<Vec<_>>().join(" ").to_lowercase();
        let windows_only = ["ntlm", "negotiate", "kerberos"].iter().any(|scheme| offered.contains(scheme)) && !offered.contains("basic");
        if windows_only {
            return Self::network(502, "PROXY_AUTH_UNSUPPORTED", "Proxy yêu cầu đăng nhập kiểu Windows (NTLM hoặc Kerberos), ứng dụng chưa hỗ trợ. Nhờ quản trị mạng cho phép đăng nhập Basic hoặc mở sẵn địa chỉ bản web.");
        }
        Self::network(502, "PROXY_AUTH_REQUIRED", "Proxy yêu cầu tên đăng nhập và mật khẩu, hoặc thông tin đã điền chưa đúng.")
    }
}

impl Failure {
    fn response(&self) -> AppResponse {
        problem(self.status, self.code, self.title, &self.message)
    }
}

/// Đổi lỗi mạng của thư viện thành mã ổn định, cùng bộ mã với bản Portable.
fn describe(error: &reqwest::Error, route: &Route) -> Failure {
    let mut causes = String::new();
    // Bỏ lớp ngoài cùng vì nó chứa cả địa chỉ đang gọi.
    let mut next = std::error::Error::source(error);
    while let Some(cause) = next {
        causes.push_str(&cause.to_string().to_lowercase());
        causes.push('\n');
        next = cause.source();
    }
    let via_proxy = matches!(route, Route::Proxy(_));
    if via_proxy && causes.contains("proxy authorization required") {
        return Failure::proxy_login(&HeaderMap::new());
    }
    if via_proxy && causes.contains("tunnel error") && causes.contains("unsuccessful") {
        return Failure::network(502, "PROXY_REFUSED", "Proxy từ chối mở đường tới bản web. Nhờ quản trị mạng mở địa chỉ này.");
    }
    if causes.contains("certificate") {
        return if matches!(route, Route::Proxy(hop) if hop.kind == ProxyKind::Https) {
            Failure::network(502, "PROXY_REFUSED", "Chứng chỉ của proxy HTTPS không được máy này tin cậy. Cài chứng chỉ gốc của cơ quan vào Windows.")
        } else {
            Failure::network(502, "REMOTE_TLS_UNTRUSTED", "Chứng chỉ của bản web không được máy này tin cậy. Mạng cơ quan có thể đang chèn chứng chỉ riêng: cài chứng chỉ gốc của cơ quan vào Windows.")
        };
    }
    match (via_proxy && error.is_connect(), error.is_timeout()) {
        (true, true) => Failure::network(504, "PROXY_UNREACHABLE", "Proxy không trả lời kịp. Kiểm tra địa chỉ và cổng proxy."),
        (true, false) => Failure::network(502, "PROXY_UNREACHABLE", "Không nối được tới proxy. Kiểm tra địa chỉ, cổng và loại proxy (HTTP hay SOCKS)."),
        (false, true) => Failure::network(504, "REMOTE_TIMEOUT", "Bản web không trả lời kịp. Thử lại sau ít phút."),
        (false, false) if causes.contains("dns error") => Failure::network(502, "REMOTE_UNREACHABLE", "Không tìm thấy máy chủ bản web. Kiểm tra mạng và địa chỉ bản web."),
        (false, false) => Failure::network(502, "REMOTE_UNREACHABLE", "Không kết nối được tới bản web. Kiểm tra mạng rồi thử lại."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rules::SystemProxy;
    use axum::extract::Request;
    use axum::http::{header, HeaderMap, StatusCode};
    use axum::response::IntoResponse;
    use axum::routing::{get, post, put};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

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

    fn text<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
        headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or_default()
    }

    fn web_app(base: String) -> axum::Router {
        let session = |headers: HeaderMap| async move {
            if text(&headers, "cookie").contains("audit_bgs_session=s1") {
                (StatusCode::OK, "{\"user\":{}}").into_response()
            } else {
                StatusCode::UNAUTHORIZED.into_response()
            }
        };
        let login = || async {
            let mut headers = HeaderMap::new();
            headers.append(header::SET_COOKIE, "audit_bgs_session=s1; Path=/; HttpOnly; Secure; Domain=web.vn".parse().unwrap());
            headers.append(header::SET_COOKIE, "audit_bgs_csrf=ma%2Dcsrf; Path=/; Secure".parse().unwrap());
            (headers, "{\"user\":{}}")
        };
        let logout = || async {
            let mut headers = HeaderMap::new();
            headers.append(header::SET_COOKIE, "audit_bgs_session=; Path=/; Max-Age=0".parse().unwrap());
            headers.append(header::SET_COOKIE, "audit_bgs_csrf=; Path=/; Max-Age=0".parse().unwrap());
            (StatusCode::NO_CONTENT, headers)
        };
        let echo = |headers: HeaderMap, body: String| async move {
            json!({
                "origin": text(&headers, "origin"), "cookie": text(&headers, "cookie"), "csrf": text(&headers, "x-csrf-token"),
                "key": text(&headers, "idempotency-key"), "encoding": text(&headers, "accept-encoding"), "body": body,
            })
            .to_string()
        };
        let moved_to = format!("{base}/api/v1/me");
        let drive = format!("{base}/drive/upload?upload_id=1");
        let stored = |headers: HeaderMap, body: String| async move {
            json!({ "range": text(&headers, "content-range"), "cookie": text(&headers, "cookie"), "origin": text(&headers, "origin"), "length": body.len() }).to_string()
        };
        axum::Router::new()
            .route("/api/v1/me", get(session))
            .route("/api/v1/health", get(|| async { "{\"status\":\"ok\"}" }))
            .route("/api/v1/auth/login", post(login))
            .route("/api/v1/auth/logout", post(logout))
            .route("/api/v1/echo", post(echo))
            .route("/api/v1/moved", get(move || async move { (StatusCode::FOUND, [(header::LOCATION, moved_to)]) }))
            .route(
                "/api/v1/findings/f1/evidence/upload-session",
                post(move || async move { ([(header::CONTENT_TYPE, "application/json")], json!({ "uploadMode": "google-drive", "uploadUrl": drive, "driveFileId": "d1" }).to_string()) }),
            )
            .route("/drive/upload", put(stored))
    }

    async fn serve(build: impl FnOnce(String) -> axum::Router) -> Url {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let router = build(base.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Url::parse(&base).unwrap()
    }

    /// Proxy giả trả đúng một câu cho mọi yêu cầu, kể cả CONNECT.
    async fn raw_proxy(reply: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = [0u8; 4096];
                let _ = socket.read(&mut request).await;
                let _ = socket.write_all(reply.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });
        address
    }

    fn forwarder(remote: Url, proxy: ProxySettings) -> (Forwarder, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let store = ProxyStore::new(dir.path().join("proxy.json"), proxy);
        (Forwarder::new(remote, APP, store, Arc::new(NoSystem)), dir)
    }

    async fn web() -> (Forwarder, tempfile::TempDir) {
        forwarder(serve(web_app).await, ProxySettings::default())
    }

    fn request(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> AppRequest {
        AppRequest {
            method: method.into(),
            path_and_query: path.into(),
            headers: headers.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
            body: body.as_bytes().to_vec(),
        }
    }
    fn header_of<'a>(response: &'a AppResponse, name: &str) -> Option<&'a str> {
        response.headers.iter().find(|item| item.0.eq_ignore_ascii_case(name)).map(|item| item.1.as_str())
    }
    fn body(response: &AppResponse) -> Value {
        serde_json::from_slice(&response.body).unwrap_or(Value::Null)
    }
    async fn sign_in(app: &Forwarder) -> AppResponse {
        app.forward(request("POST", "/api/v1/auth/login", &[("origin", APP)], "{}")).await
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn keeps_the_session_and_hides_cookies_from_the_window() {
        let (app, _dir) = web().await;
        assert_eq!(app.forward(request("GET", "/api/v1/me", &[], "")).await.status, 401);
        let signed = sign_in(&app).await;
        assert_eq!((signed.status, header_of(&signed, "set-cookie")), (200, None));
        assert_eq!(app.forward(request("GET", "/api/v1/me", &[], "")).await.status, 200);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn writes_carry_the_stored_csrf_and_the_web_origin() {
        let (app, _dir) = web().await;
        sign_in(&app).await;
        let headers = [("origin", APP), ("x-csrf-token", "gia-mao"), ("cookie", "la=1"), ("idempotency-key", "k1"), ("accept-encoding", "gzip")];
        let seen = body(&app.forward(request("POST", "/api/v1/echo?a=1", &headers, "noi dung")).await);
        assert_eq!(seen["origin"], app.remote().origin().ascii_serialization());
        assert_eq!(seen["csrf"], "ma-csrf");
        assert_eq!(seen["cookie"], "audit_bgs_csrf=ma%2Dcsrf; audit_bgs_session=s1");
        assert_eq!((seen["key"].as_str(), seen["encoding"].as_str(), seen["body"].as_str()), (Some("k1"), Some(""), Some("noi dung")));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn logging_out_forgets_the_session() {
        let (app, _dir) = web().await;
        sign_in(&app).await;
        assert_eq!(app.forward(request("POST", "/api/v1/auth/logout", &[("origin", APP)], "")).await.status, 204);
        assert_eq!(app.forward(request("GET", "/api/v1/me", &[], "")).await.status, 401);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn refuses_foreign_origins_and_paths_outside_the_api() {
        let (app, _dir) = web().await;
        let foreign = app.forward(request("POST", "/api/v1/echo", &[("origin", "https://ke-gian.vn")], "")).await;
        assert_eq!((foreign.status, body(&foreign)["code"].as_str().map(str::to_string)), (403, Some("GATEWAY_ORIGIN_REJECTED".to_string())));
        for path in ["//ke-gian.vn/api/v1/me", "/api/../drive/upload", "/api/%2e%2e/drive/upload", "/index.html", "https://ke-gian.vn/api/x", "/apixyz"] {
            assert_eq!(app.forward(request("GET", path, &[], "")).await.status, 400, "{path}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn redirects_point_back_into_the_app() {
        let (app, _dir) = web().await;
        let moved = app.forward(request("GET", "/api/v1/moved", &[], "")).await;
        assert_eq!((moved.status, header_of(&moved, "location")), (302, Some("http://bgs.localhost/api/v1/me")));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_unreachable_web_is_a_readable_problem() {
        let (app, _dir) = forwarder(Url::parse("http://127.0.0.1:1").unwrap(), ProxySettings::default());
        let failed = app.forward(request("GET", "/api/v1/me", &[], "")).await;
        assert_eq!((failed.status, body(&failed)["code"].as_str().map(str::to_string)), (502, Some("REMOTE_UNREACHABLE".to_string())));
        assert!(header_of(&failed, "content-type").unwrap().starts_with("application/problem+json"));
    }

    fn through(proxy: &str) -> ProxySettings {
        ProxySettings { mode: crate::rules::Mode::Manual, http: Some(proxy.into()), ..Default::default() }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn requests_go_through_the_typed_proxy() {
        let proxy = serve(|_| axum::Router::new().fallback(|request: Request| async move { request.uri().to_string() })).await;
        let settings = through(&format!("127.0.0.1:{}", proxy.port().unwrap()));
        let (app, _dir) = forwarder(Url::parse("http://bgrc.example.test").unwrap(), settings.clone());
        let answered = app.forward(request("GET", "/api/v1/me?x=1", &[], "")).await;
        assert_eq!((answered.status, String::from_utf8(answered.body).unwrap()), (200, "http://bgrc.example.test/api/v1/me?x=1".to_string()));
        assert!(app.network().await.starts_with("qua proxy HTTP 127.0.0.1:"));
        assert_eq!(app.test(&settings).await["ok"], true);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_proxy_that_wants_a_login_is_reported_not_bypassed() {
        let proxy = raw_proxy("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        for remote in ["http://bgrc.example.test", "https://bgrc.example.test"] {
            let (app, _dir) = forwarder(Url::parse(remote).unwrap(), through(&proxy));
            let failed = app.forward(request("GET", "/api/v1/me", &[], "")).await;
            assert_eq!((failed.status, body(&failed)["code"].as_str().map(str::to_string)), (502, Some("PROXY_AUTH_REQUIRED".to_string())), "{remote}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_dead_proxy_is_named_as_the_problem() {
        let (app, _dir) = forwarder(Url::parse("https://bgrc.example.test").unwrap(), through("127.0.0.1:1"));
        assert_eq!(body(&app.forward(request("GET", "/api/v1/me", &[], "")).await)["code"], "PROXY_UNREACHABLE");
        let tried = app.test(&through("127.0.0.1:1")).await;
        assert_eq!((tried["ok"].as_bool(), tried["code"].as_str()), (Some(false), Some("PROXY_UNREACHABLE")));
    }

    /// Máy chủ SOCKS tối giản: SOCKS5 đòi đăng nhập hoặc SOCKS4a, nối mọi đích về `web` và ghi lại đích được hỏi.
    async fn socks_proxy(web: String, seen: Arc<Mutex<Vec<String>>>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let (web, seen) = (web.clone(), Arc::clone(&seen));
                tokio::spawn(async move {
                    async fn text(client: &mut tokio::net::TcpStream) -> std::io::Result<String> {
                        let mut bytes = vec![0u8; usize::from(client.read_u8().await?)];
                        client.read_exact(&mut bytes).await?;
                        Ok(String::from_utf8_lossy(&bytes).into_owned())
                    }
                    async fn until_nul(client: &mut tokio::net::TcpStream) -> std::io::Result<String> {
                        let mut bytes = Vec::new();
                        loop {
                            match client.read_u8().await? {
                                0 => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
                                byte => bytes.push(byte),
                            }
                        }
                    }
                    if client.read_u8().await? == 5 {
                        let _methods = text(&mut client).await?;
                        client.write_all(&[5, 2]).await?;
                        client.read_u8().await?;
                        let (user, secret) = (text(&mut client).await?, text(&mut client).await?);
                        client.write_all(&[1, 0]).await?;
                        let mut head = [0u8; 4];
                        client.read_exact(&mut head).await?;
                        // Kiểu 3 là tên miền: proxy tự phân giải.
                        let host = if head[3] == 3 { text(&mut client).await? } else { "da-phan-giai-truoc".to_string() };
                        let port = client.read_u16().await?;
                        seen.lock().unwrap().push(format!("socks5 {user}:{secret} {host}:{port}"));
                        client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
                    } else {
                        client.read_u8().await?;
                        let port = client.read_u16().await?;
                        client.read_u32().await?;
                        let _user_id = until_nul(&mut client).await?;
                        let host = until_nul(&mut client).await?;
                        seen.lock().unwrap().push(format!("socks4a {host}:{port}"));
                        client.write_all(&[0, 0x5a, 0, 0, 0, 0, 0, 0]).await?;
                    }
                    let mut upstream = tokio::net::TcpStream::connect(web).await?;
                    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
                    Ok::<_, std::io::Error>(())
                });
            }
        });
        address
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn requests_go_through_socks_with_the_name_resolved_there() {
        let web = serve(web_app).await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let proxy = socks_proxy(format!("127.0.0.1:{}", web.port().unwrap()), Arc::clone(&seen)).await;
        for address in [format!("socks5://{proxy}"), format!("socks4a://{proxy}")] {
            let settings = ProxySettings {
                mode: crate::rules::Mode::Manual,
                socks: Some(address.clone()),
                socks_version: 5,
                username: Some("an".into()),
                password: Some("bi mat".into()),
                ..Default::default()
            };
            let (app, _dir) = forwarder(Url::parse("http://bgrc.example.test").unwrap(), settings);
            let answered = app.forward(request("GET", "/api/v1/health", &[], "")).await;
            assert_eq!(answered.status, 200, "{address}: {}", String::from_utf8_lossy(&answered.body));
        }
        assert_eq!(*seen.lock().unwrap(), vec!["socks5 an:bi mat bgrc.example.test:80", "socks4a bgrc.example.test:80"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn attempt_says_whether_the_web_was_reached() {
        let (app, _dir) = web().await;
        let answered = app.attempt(request("GET", "/api/v1/health", &[], "")).await;
        assert_eq!(answered.map(|response| response.status).map_err(|response| response.status), Ok(200));
        // Ứng dụng tự từ chối thì không phải là mất mạng.
        let refused = app.attempt(request("GET", "/api/v1/health", &[("origin", "https://ke-gian.vn")], "")).await;
        assert_eq!(refused.map(|response| response.status).map_err(|response| response.status), Ok(403));
        let (app, _dir) = forwarder(Url::parse("http://127.0.0.1:1").unwrap(), ProxySettings { mode: crate::rules::Mode::None, ..Default::default() });
        let lost = app.attempt(request("GET", "/api/v1/health", &[], "")).await;
        assert_eq!(lost.map(|response| response.status).map_err(|response| response.status), Err(502));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn drive_uploads_go_through_the_app() {
        let (mut app, _dir) = web().await;
        app.upload_allowed = |url| url.host_str() == Some("127.0.0.1");
        sign_in(&app).await;
        let session = body(&app.forward(request("POST", "/api/v1/findings/f1/evidence/upload-session", &[("origin", APP)], "{}")).await);
        let target = session["uploadUrl"].as_str().unwrap().to_string();
        assert!(target.starts_with("/_app/upload/") && session["driveFileId"] == "d1", "{session}");
        let headers = [("origin", APP), ("content-type", "text/plain"), ("content-range", "bytes 0-4/5")];
        let sent = app.forward(request("PUT", &target, &headers, "12345")).await;
        assert_eq!(sent.status, 200);
        let seen = body(&sent);
        assert_eq!((seen["range"].as_str(), seen["cookie"].as_str(), seen["origin"].as_str(), seen["length"].as_u64()), (Some("bytes 0-4/5"), Some(""), Some(""), Some(5)));
        assert_eq!(app.forward(request("PUT", &target, &headers, "12345")).await.status, 404);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_google_upload_addresses_are_accepted() {
        let (app, _dir) = web().await;
        let refused = app.forward(request("POST", "/api/v1/findings/f1/evidence/upload-session", &[("origin", APP)], "{}")).await;
        assert_eq!((refused.status, body(&refused)["code"].as_str().map(str::to_string)), (502, Some("UPLOAD_URL_REJECTED".to_string())));
        assert_eq!(app.forward(request("PUT", "/_app/upload/khong-co", &[], "x")).await.status, 404);
        assert!(google_upload(&Url::parse("https://www.googleapis.com/upload/drive/v3/files?upload_id=1").unwrap()));
        for bad in ["http://www.googleapis.com/x", "https://googleapis.com.ke-gian.vn/x", "https://ke-gian.vn/x"] {
            assert!(!google_upload(&Url::parse(bad).unwrap()), "{bad}");
        }
    }
}
