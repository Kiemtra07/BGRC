//! Đồng bộ với bản web và chọn nơi trả lời mỗi lời gọi: dữ liệu trên máy hay bản web.
//!
//! Luật chọn cho lời đọc: dùng dữ liệu trên máy khi đang mất mạng, hoặc khi từ lần đồng bộ cuối
//! chưa có lệnh ghi nào. Còn lại hỏi web. Lệnh ghi luôn gửi lên web.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use remote::app::{Answer, Layer};
use remote::forward::{problem, AppRequest, AppResponse, Forwarder};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{json, Value};

use crate::password;
use crate::query::{reply, Snapshot};
use crate::vault::{KeyGuard, Vault};

/// Giờ hiện tại tính bằng giây, theo đồng hồ của máy.
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// Tên các mục trong kho.
const SIGN_IN: &str = "dang-nhap";
const SNAPSHOT: &str = "ban-chup";

/// Quá hạn này không đồng bộ được thì không đăng nhập khi mất mạng.
const OFFLINE_DAYS: u64 = 7;
const DAY: u64 = 86_400;
/// Nhịp đồng bộ khi mọi thứ bình thường, và khi đang mất mạng hoặc dữ liệu đã cũ.
const REFRESH: u64 = 300;
const RETRY: u64 = 60;
/// Chặn vòng lặp nếu web trả trang tiếp mãi không hết.
const MAX_PAGES: usize = 1_000;

const CACHED_AT: &str = "x-gateway-cached-at";

/// Bản ghi để đăng nhập khi mất mạng. Cả bản ghi nằm trong kho mã hóa.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignIn {
    password: Option<String>,
    response: Value,
    synced_at: u64,
}

struct Session {
    /// Phân biệt các phiên, để lượt đồng bộ cũ không ghi vào phiên mới.
    number: u64,
    vault: Arc<Vault>,
    data: Option<Arc<Snapshot>>,
    /// Số lệnh ghi đã gửi; `synced_writes` là số đã được lượt đồng bộ cuối bao gồm.
    writes: u64,
    synced_writes: Option<u64>,
    tried_at: u64,
    offline: bool,
    needs_login: bool,
    syncing: bool,
    error: Option<String>,
}

impl Session {
    fn stale(&self) -> bool {
        self.synced_writes != Some(self.writes)
    }

    /// Dữ liệu được phép dùng để trả lời lúc này.
    fn usable(&self) -> Option<(Arc<Snapshot>, bool)> {
        let data = self.data.clone()?;
        (self.offline || !self.stale()).then_some((data, self.offline))
    }
}

struct Inner {
    forwarder: Arc<Forwarder>,
    root: PathBuf,
    guard: Arc<dyn KeyGuard>,
    clock: Clock,
    session: Mutex<Option<Session>>,
    sessions: AtomicU64,
    /// Chỉ một lượt đồng bộ chạy tại một thời điểm.
    gate: tokio::sync::Mutex<()>,
    scheduled: AtomicBool,
    write_delay_ms: AtomicU64,
    background: tokio::sync::watch::Sender<usize>,
}

#[derive(Clone)]
pub struct Desktop(Arc<Inner>);

/// Vì sao một lượt tải bản chụp không xong.
enum Stopped {
    Unreachable,
    NeedsLogin,
    Disabled,
    Other(String),
}

impl Desktop {
    pub fn new(forwarder: Arc<Forwarder>, root: PathBuf, guard: Arc<dyn KeyGuard>, clock: Clock) -> Self {
        Self(Arc::new(Inner {
            forwarder,
            root,
            guard,
            clock,
            session: Mutex::default(),
            sessions: AtomicU64::new(0),
            gate: tokio::sync::Mutex::default(),
            scheduled: AtomicBool::new(false),
            write_delay_ms: AtomicU64::new(3_000),
            background: tokio::sync::watch::Sender::new(0),
        }))
    }

    /// Thời gian chờ sau một lệnh ghi trước khi đồng bộ, để nhiều lệnh liền nhau chỉ tải một lần.
    pub fn with_write_delay(self, delay: Duration) -> Self {
        self.0.write_delay_ms.store(u64::try_from(delay.as_millis()).unwrap_or(u64::MAX), Ordering::SeqCst);
        self
    }

    /// Đợi mọi lượt đồng bộ chạy ngầm xong. Lượt còn đang chờ hẹn giờ lâu hơn một giây thì không đợi.
    pub async fn settle(&self) {
        let mut running = self.0.background.subscribe();
        let _ = running.wait_for(|count| *count == 0).await;
    }

    /// Đồng bộ nếu đã tới hạn.
    pub async fn tick(&self) {
        let now = self.now();
        let due = self.session().as_ref().is_some_and(|session| {
            let wait = if session.offline || session.stale() { RETRY } else { REFRESH };
            now.saturating_sub(session.tried_at) >= wait
        });
        if due {
            self.sync().await;
        }
    }

    /// Chạy `tick` đều đặn suốt thời gian ứng dụng mở.
    pub async fn run_timer(self) {
        loop {
            tokio::time::sleep(Duration::from_secs(20)).await;
            self.tick().await;
        }
    }

    fn now(&self) -> u64 {
        (self.0.clock)()
    }

    fn session(&self) -> MutexGuard<'_, Option<Session>> {
        self.0.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Sửa phiên, nhưng chỉ khi vẫn là phiên mang số đó.
    fn update(&self, number: u64, change: impl FnOnce(&mut Session)) {
        if let Some(session) = self.session().as_mut().filter(|session| session.number == number) {
            change(session);
        }
    }

    fn reached(&self) {
        let back = self.session().as_mut().is_some_and(|session| std::mem::replace(&mut session.offline, false));
        if back {
            self.sync_later(Duration::ZERO);
        }
    }

    fn unreached(&self) {
        if let Some(session) = self.session().as_mut() {
            session.offline = true;
        }
    }

    /// Đồng bộ chạy ngầm sau `delay`. Đã có một lượt đang hẹn thì không hẹn thêm.
    fn sync_later(&self, delay: Duration) {
        if self.0.scheduled.swap(true, Ordering::SeqCst) {
            return;
        }
        // Lượt hẹn lâu không tính là "đang chạy", nếu không `settle` sẽ đợi theo nó.
        let counted = delay < Duration::from_secs(1);
        if counted {
            self.0.background.send_modify(|count| *count += 1);
        }
        let app = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            app.0.scheduled.store(false, Ordering::SeqCst);
            app.sync().await;
            if counted {
                app.0.background.send_modify(|count| *count -= 1);
            }
        });
    }

    /// Tải bản chụp mới. Có lệnh ghi chen giữa thì tải thêm một lượt.
    async fn sync(&self) {
        let _turn = self.0.gate.lock().await;
        for _ in 0..3 {
            let now = self.now();
            let Some((number, writes, vault)) = self.session().as_mut().map(|session| {
                session.syncing = true;
                session.tried_at = now;
                (session.number, session.writes, session.vault.clone())
            }) else {
                return;
            };
            let outcome = match self.download().await {
                Ok(pages) => self.keep(vault, pages).await,
                Err(stopped) => Err(stopped),
            };
            let mut again = false;
            match outcome {
                Ok(data) => self.update(number, |session| {
                    again = session.writes != writes;
                    session.data = Some(data);
                    session.synced_writes = Some(writes);
                    (session.offline, session.needs_login, session.error) = (false, false, None);
                }),
                Err(Stopped::Unreachable) => self.update(number, |session| session.offline = true),
                Err(Stopped::NeedsLogin) => self.update(number, |session| (session.offline, session.needs_login) = (false, true)),
                Err(Stopped::Disabled) => self.forget(number),
                Err(Stopped::Other(message)) => self.update(number, |session| (session.offline, session.error) = (false, Some(message))),
            }
            self.update(number, |session| session.syncing = false);
            if !again {
                return;
            }
        }
    }

    async fn download(&self) -> Result<Vec<Vec<u8>>, Stopped> {
        #[derive(Deserialize)]
        struct Next {
            next: Option<String>,
        }
        let mut pages = Vec::new();
        let mut after: Option<String> = None;
        let mut refreshed = false;
        while pages.len() < MAX_PAGES {
            let mut path = "/api/v1/sync/snapshot?limit=500".to_string();
            if let Some(after) = &after {
                path.push_str("&after=");
                path.extend(url::form_urlencoded::byte_serialize(after.as_bytes()));
            }
            let response = self.ask("GET", &path).await?;
            match response.status {
                200 => {
                    let next = serde_json::from_slice::<Next>(&response.body).map_err(|_| Stopped::Other("Bản web trả dữ liệu không đọc được.".into()))?.next;
                    pages.push(response.body);
                    if next.is_none() {
                        return Ok(pages);
                    }
                    if next == after {
                        break;
                    }
                    after = next;
                }
                401 if !refreshed => {
                    refreshed = true;
                    if self.ask("POST", "/api/v1/auth/refresh").await?.status >= 300 {
                        return Err(Stopped::NeedsLogin);
                    }
                }
                401 => return Err(Stopped::NeedsLogin),
                404 => return Err(Stopped::Other("Bản web chưa có chức năng tải dữ liệu về máy. Cần cập nhật bản web.".into())),
                403 if code_of(&response) == "USER_DISABLED" => return Err(Stopped::Disabled),
                status => return Err(Stopped::Other(format!("Bản web trả lỗi {status} khi tải dữ liệu."))),
            }
        }
        Err(Stopped::Other("Bản web trả các trang dữ liệu không hết.".into()))
    }

    /// Gửi lên web. `Err` khi không tới được, kể cả khi proxy hoặc nền tảng trả 502, 503, 504 thay cho web.
    async fn send(&self, request: AppRequest) -> Result<AppResponse, AppResponse> {
        match self.0.forwarder.attempt(request).await {
            Ok(response) if matches!(response.status, 502..=504) => Err(response),
            sent => sent,
        }
    }

    /// Lời gọi của chính ứng dụng tới bản web.
    async fn ask(&self, method: &str, path: &str) -> Result<AppResponse, Stopped> {
        let request = AppRequest { method: method.into(), path_and_query: path.into(), ..AppRequest::default() };
        self.send(request).await.map_err(|_| Stopped::Unreachable)
    }

    /// Đọc bản chụp và ghi xuống kho. Việc nặng nên chạy ngoài luồng xử lý lời gọi.
    async fn keep(&self, vault: Arc<Vault>, pages: Vec<Vec<u8>>) -> Result<Arc<Snapshot>, Stopped> {
        let now = self.now();
        tokio::task::spawn_blocking(move || {
            let data = Snapshot::from_pages(&pages).map_err(Stopped::Other)?;
            let save = || -> std::io::Result<()> {
                let mut content = b"[".to_vec();
                content.extend(pages.join(&b","[..]));
                content.push(b']');
                vault.write(SNAPSHOT, &content)?;
                change_sign_in(&vault, |record| record.synced_at = now)
            };
            save().map_err(|error| Stopped::Other(format!("Không ghi được dữ liệu xuống máy: {error}")))?;
            Ok(Arc::new(data))
        })
        .await
        .unwrap_or_else(|_| Err(Stopped::Other("Đồng bộ bị dừng giữa chừng.".into())))
    }

    /// Xóa dữ liệu của phiên mang số này và khóa lại.
    fn forget(&self, number: u64) {
        let mut session = self.session();
        if session.as_ref().is_some_and(|session| session.number == number) {
            if let Some(session) = session.take() {
                let _ = session.vault.destroy();
            }
            self.0.forwarder.forget_session();
        }
    }

    async fn respond(&self, request: AppRequest) -> AppResponse {
        if let Some(refused) = self.0.forwarder.refuse_foreign(&request) {
            return refused;
        }
        let path = request.path_and_query.split('?').next().unwrap_or_default().to_string();
        if path.starts_with("/_app/upload/") {
            return self.0.forwarder.forward(request).await;
        }
        if path.starts_with("/_app/") {
            return self.own_api(&path, &request.method).await;
        }
        match request.method.as_str() {
            "POST" if path == "/api/v1/auth/login" => self.sign_in(request).await,
            "POST" if path == "/api/v1/auth/logout" => self.sign_out(request).await,
            "GET" if path.starts_with("/api/v1/evidence/") && path.ends_with("/content") => self.evidence(&path, request).await,
            "GET" if path.starts_with("/api/v1/me/drafts/") => self.drafts(&path, request).await,
            "GET" => self.read(&path, request).await,
            "HEAD" | "OPTIONS" => self.0.forwarder.forward(request).await,
            _ => self.write(&path, request).await,
        }
    }

    /// `/_app/sync`: xem trạng thái hoặc đồng bộ ngay. `/_app/lock`: khóa dữ liệu để đăng nhập lại.
    async fn own_api(&self, path: &str, method: &str) -> AppResponse {
        if !["/_app/sync", "/_app/lock"].contains(&path) {
            return problem(404, "GATEWAY_NOT_FOUND", "Không tìm thấy", "Ứng dụng không có địa chỉ này.");
        }
        match method {
            "GET" if path == "/_app/sync" => reply(&self.status()),
            // Khác đăng xuất: dữ liệu vẫn ở trên máy, chỉ cần đăng nhập lại để mở.
            "POST" if path == "/_app/lock" => {
                *self.session() = None;
                self.0.forwarder.forget_session();
                reply(&self.status())
            }
            "POST" => {
                if self.session().is_none() {
                    return problem(401, "AUTH_REQUIRED", "Chưa đăng nhập", "Đăng nhập rồi mới đồng bộ được.");
                }
                self.sync().await;
                reply(&self.status())
            }
            _ => problem(405, "GATEWAY_METHOD_NOT_ALLOWED", "Phương thức không được phép", "Địa chỉ này không nhận phương thức đó."),
        }
    }

    async fn read(&self, path: &str, request: AppRequest) -> AppResponse {
        let usable = self.session().as_ref().and_then(Session::usable);
        if let Some((data, offline)) = &usable {
            if let Some(answer) = data.answer(&request.path_and_query) {
                return if *offline { marked(answer, data.taken_at()) } else { answer };
            }
        }
        let wanted = request.path_and_query.clone();
        match self.send(request).await {
            Ok(response) => {
                self.reached();
                response
            }
            Err(failure) => {
                self.unreached();
                let saved = self.session().as_ref().and_then(|session| session.data.clone());
                if let Some(data) = saved {
                    if let Some(answer) = data.answer(&wanted) {
                        return marked(answer, data.taken_at());
                    }
                } else if self.session().is_none() && path == "/api/v1/me" && Vault::any(&self.0.root) {
                    return problem(401, "AUTH_REQUIRED", "Chưa đăng nhập", "Đang mất mạng. Đăng nhập để xem dữ liệu đã lưu trên máy.");
                }
                failure
            }
        }
    }

    async fn write(&self, path: &str, request: AppRequest) -> AppResponse {
        // Nháp, báo cáo chạy thử và việc của phiên đăng nhập không đổi dữ liệu hồ sơ.
        let changes = !(path.starts_with("/api/v1/me/drafts/")
            || path.starts_with("/api/v1/auth/")
            || ["/api/v1/reports/run", "/api/v1/reports/drill", "/api/v1/reports/export"].contains(&path));
        // Đếm trước khi gửi để lời đọc chen ngang không lấy số cũ, và đếm lại khi có kết quả để lượt
        // đồng bộ chạy trong lúc đang gửi không được coi là đã gồm lệnh này.
        let count = || {
            if changes {
                if let Some(session) = self.session().as_mut() {
                    session.writes += 1;
                }
            }
        };
        count();
        let sent = self.send(request).await;
        count();
        match sent {
            Ok(response) => {
                self.reached();
                if path == "/api/v1/auth/password" && response.status < 300 {
                    self.drop_offline_password();
                }
                if changes && self.session().is_some() {
                    self.sync_later(Duration::from_millis(self.0.write_delay_ms.load(Ordering::SeqCst)));
                }
                response
            }
            Err(failure) => {
                self.unreached();
                failure
            }
        }
    }

    /// Đổi mật khẩu rồi thì dấu băm cũ không được mở dữ liệu nữa.
    fn drop_offline_password(&self) {
        if let Some(session) = self.session().as_ref() {
            let _ = change_sign_in(&session.vault, |record| record.password = None);
        }
    }

    async fn sign_in(&self, request: AppRequest) -> AppResponse {
        let form: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        let account = form["username"].as_str().unwrap_or_default().trim().to_string();
        let typed = form["password"].as_str().unwrap_or_default().to_string();
        // Đang ở màn đăng nhập thì dữ liệu của phiên trước khóa lại, kể cả khi lần này không thành công.
        *self.session() = None;
        match self.send(request).await {
            Ok(response) => {
                if response.status == 200 && !account.is_empty() {
                    self.open_after_sign_in(account, typed, &response).await;
                    self.sync_later(Duration::ZERO);
                } else if response.status == 403 && code_of(&response) == "USER_DISABLED" {
                    let _ = Vault::remove(&self.0.root, &account);
                }
                response
            }
            Err(failure) => self.open_offline(account, typed).await.unwrap_or(failure),
        }
    }

    /// Web đã nhận đăng nhập: mở kho của tài khoản và nhớ bản ghi để lần sau mở được khi mất mạng.
    async fn open_after_sign_in(&self, account: String, typed: String, response: &AppResponse) {
        let Ok(answer) = serde_json::from_slice::<Value>(&response.body) else { return };
        let (root, guard) = (self.0.root.clone(), self.0.guard.clone());
        let name = account.clone();
        let opened = tokio::task::spawn_blocking(move || {
            // Kho cũ không mở được (đổi người dùng Windows, tệp hỏng) thì bỏ và làm lại.
            let vault = Vault::open(&root, &name, guard.as_ref()).or_else(|_| {
                Vault::remove(&root, &name)?;
                Vault::open(&root, &name, guard.as_ref())
            })?;
            let previous = read_sign_in(&vault).filter(|record| record.response["user"]["id"] == answer["user"]["id"]);
            let data = previous.as_ref().and_then(|_| read_snapshot(&vault));
            // Tài khoản còn phải đổi mật khẩu thì chưa cho mở khi mất mạng.
            let password = (answer["user"]["mustChangePassword"] != true).then(|| password::hash(&typed));
            let record = SignIn { password, response: answer, synced_at: previous.map_or(0, |record| record.synced_at) };
            vault.write(SIGN_IN, &serde_json::to_vec(&record)?)?;
            std::io::Result::Ok((Arc::new(vault), data))
        })
        .await;
        if let Ok(Ok((vault, data))) = opened {
            *self.session() = Some(self.begin(vault, data, false));
        }
    }

    /// `None` khi máy không có gì của tài khoản này, để giữ nguyên lỗi mạng.
    async fn open_offline(&self, account: String, typed: String) -> Option<AppResponse> {
        if !Vault::exists(&self.0.root, &account) {
            return None;
        }
        let (root, guard, now) = (self.0.root.clone(), self.0.guard.clone(), self.now());
        let checked = tokio::task::spawn_blocking(move || {
            let vault = Vault::open(&root, &account, guard.as_ref()).ok()?;
            let record = read_sign_in(&vault)?;
            let stored = record.password.as_deref()?;
            if !password::verify(&typed, stored) {
                return Some(Err(problem(401, "INVALID_CREDENTIALS", "Đăng nhập không thành công", "Tài khoản hoặc mật khẩu không đúng.")));
            }
            // Đồng hồ máy bị vặn lùi quá một ngày cũng coi như hết hạn.
            let expired = record.synced_at == 0 || now.saturating_sub(record.synced_at) > OFFLINE_DAYS * DAY || now + DAY < record.synced_at;
            if expired {
                return Some(Err(problem(401, "OFFLINE_LOGIN_EXPIRED", "Cần đăng nhập có mạng", "Đã quá 7 ngày chưa đồng bộ nên không đăng nhập được khi mất mạng. Nối lại mạng rồi đăng nhập.")));
            }
            let data = read_snapshot(&vault)?;
            Some(Ok((Arc::new(vault), data, record.response)))
        })
        .await
        .ok()??;
        Some(match checked {
            Ok((vault, data, answer)) => {
                let response = marked(reply(&answer), data.taken_at());
                *self.session() = Some(self.begin(vault, Some(data), true));
                response
            }
            Err(refused) => refused,
        })
    }

    fn begin(&self, vault: Arc<Vault>, data: Option<Arc<Snapshot>>, offline: bool) -> Session {
        Session {
            number: self.0.sessions.fetch_add(1, Ordering::SeqCst) + 1,
            vault,
            data,
            writes: 0,
            // Mở khi mất mạng thì bản trên máy là mới nhất có được; mở có mạng thì chờ lượt đồng bộ đầu.
            synced_writes: offline.then_some(0),
            tried_at: self.now(),
            offline,
            needs_login: false,
            syncing: false,
            error: None,
        }
    }

    async fn sign_out(&self, request: AppRequest) -> AppResponse {
        let leaving = self.session().take();
        let sent = self.send(request).await;
        self.0.forwarder.forget_session();
        match leaving {
            Some(session) => match session.vault.destroy() {
                Ok(()) => AppResponse { status: 204, headers: vec![("cache-control".into(), "no-store".into())], body: Vec::new() },
                Err(error) => problem(500, "LOCAL_DATA_NOT_REMOVED", "Chưa xóa được dữ liệu trên máy", &format!("Đã đăng xuất nhưng không xóa được dữ liệu trên máy: {error}")),
            },
            None => sent.unwrap_or_else(|failure| failure),
        }
    }

    /// Tệp minh chứng không đổi theo mã của nó, nên đã mở một lần thì lấy lại từ máy.
    async fn evidence(&self, path: &str, request: AppRequest) -> AppResponse {
        let id = path.trim_start_matches("/api/v1/evidence/").trim_end_matches("/content");
        let held = self.session().as_ref().and_then(|session| {
            let data = session.data.as_ref()?;
            // Chỉ tệp còn nằm trong phạm vi của bản chụp.
            data.has_evidence_file(id).then(|| (session.vault.clone(), data.taken_at().to_string(), session.offline))
        });
        let name = format!("tep:{}", request.path_and_query);
        if let Some((vault, taken_at, offline)) = &held {
            if let Some(saved) = vault.read(&name).ok().flatten().and_then(unpack) {
                return if *offline { marked(saved, taken_at) } else { saved };
            }
        }
        match self.send(request).await {
            Ok(response) => {
                self.reached();
                if let Some((vault, ..)) = held.filter(|_| response.status == 200) {
                    let _ = vault.write(&name, &pack(&response));
                }
                response
            }
            Err(failure) => {
                self.unreached();
                failure
            }
        }
    }

    /// Nháp đọc từ web khi có mạng, mất mạng thì lấy bản đã đọc lần trước.
    async fn drafts(&self, path: &str, request: AppRequest) -> AppResponse {
        let name = format!("nhap:{path}");
        let vault = self.session().as_ref().map(|session| session.vault.clone());
        match self.send(request).await {
            Ok(response) => {
                self.reached();
                if let Some(vault) = vault.filter(|_| response.status == 200) {
                    let _ = vault.write(&name, &response.body);
                }
                response
            }
            Err(failure) => {
                self.unreached();
                let Some(vault) = vault else { return failure };
                let saved = vault.read(&name).ok().flatten().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
                let scope = path.trim_start_matches("/api/v1/me/drafts/");
                reply(&saved.unwrap_or_else(|| json!({ "scope": scope, "drafts": {} })))
            }
        }
    }
}

impl Layer for Desktop {
    fn api(&self, request: AppRequest) -> Answer<'_> {
        Box::pin(self.respond(request))
    }

    fn status(&self) -> Value {
        let session = self.session();
        let Some(session) = session.as_ref() else { return json!({ "sync": { "open": false } }) };
        json!({ "sync": {
            "open": true,
            "total": session.data.as_ref().map(|data| data.total()),
            "takenAt": session.data.as_ref().map(|data| data.taken_at()),
            "syncing": session.syncing,
            "offline": session.offline,
            "needsLogin": session.needs_login,
            "stale": session.stale(),
            "error": session.error,
        }})
    }
}

fn read_sign_in(vault: &Vault) -> Option<SignIn> {
    serde_json::from_slice(&vault.read(SIGN_IN).ok()??).ok()
}

fn change_sign_in(vault: &Vault, change: impl FnOnce(&mut SignIn)) -> std::io::Result<()> {
    vault.change(SIGN_IN, |bytes| {
        let mut record: SignIn = serde_json::from_slice(&bytes).ok()?;
        change(&mut record);
        serde_json::to_vec(&record).ok()
    })
}

fn read_snapshot(vault: &Vault) -> Option<Arc<Snapshot>> {
    let content = vault.read(SNAPSHOT).ok()??;
    let pages: Vec<&RawValue> = serde_json::from_slice(&content).ok()?;
    let pages: Vec<Vec<u8>> = pages.iter().map(|page| page.get().as_bytes().to_vec()).collect();
    Snapshot::from_pages(&pages).ok().map(Arc::new)
}

fn code_of(response: &AppResponse) -> String {
    serde_json::from_slice::<Value>(&response.body).ok().and_then(|body| body["code"].as_str().map(str::to_string)).unwrap_or_default()
}

/// Gắn dấu để giao diện hiện dòng "đang xem dữ liệu đã lưu".
fn marked(mut response: AppResponse, taken_at: &str) -> AppResponse {
    response.headers.push((CACHED_AT.into(), taken_at.to_string()));
    response
}

/// Một dòng JSON ghi tiêu đề, xuống dòng, rồi tới nội dung tệp.
fn pack(response: &AppResponse) -> Vec<u8> {
    let kept: Vec<&(String, String)> = response.headers.iter().filter(|(name, _)| ["content-type", "content-disposition"].contains(&name.to_ascii_lowercase().as_str())).collect();
    let mut packed = json!(kept).to_string().into_bytes();
    packed.push(b'\n');
    packed.extend_from_slice(&response.body);
    packed
}

fn unpack(packed: Vec<u8>) -> Option<AppResponse> {
    let split = packed.iter().position(|byte| *byte == b'\n')?;
    let mut headers: Vec<(String, String)> = serde_json::from_slice(&packed[..split]).ok()?;
    headers.push(("cache-control".into(), "no-store".into()));
    headers.push(("x-content-type-options".into(), "nosniff".into()));
    Some(AppResponse { status: 200, headers, body: packed[split + 1..].to_vec() })
}

#[cfg(test)]
mod tests;
