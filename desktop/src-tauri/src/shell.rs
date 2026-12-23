//! Nối cửa sổ Tauri với crate `remote` và `local`: đọc cấu hình, phục vụ địa chỉ `bgs` và giữ cửa sổ
//! trong ứng dụng.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use local::desktop::Desktop;
use local::vault::KeyGuard;
use remote::app::{config_error_page, App, Assets};
use remote::config::{app_config, parse_env_file, ProxyStore};
use remote::forward::{AppRequest, AppResponse, Forwarder};
use tauri::http::{Request, Response, StatusCode};
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Context, Manager, Url, WebviewUrl};

/// Địa chỉ của giao diện trên Windows cho giao thức `bgs`.
const ORIGIN: &str = "http://bgs.localhost";

/// `Err` là lỗi cấu hình, được hiện thành một trang trong cửa sổ.
struct Shell(Result<Arc<App>, String>);

pub fn run(context: Context) -> tauri::Result<()> {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("bgs", |context, request, responder| {
            let shell = context.app_handle().state::<Shell>().0.clone();
            tauri::async_runtime::spawn(async move {
                let response = match shell {
                    Ok(app) => app.handle(incoming(request)).await,
                    Err(message) => config_error_page(&message),
                };
                responder.respond(outgoing(response));
            });
        })
        .setup(|app| {
            let shell = Shell(start(app.handle()));
            app.manage(shell);
            let home = WebviewUrl::CustomProtocol(Url::parse("bgs://localhost/")?);
            WebviewWindowBuilder::new(app, "main", home)
                .title("AuditBGS")
                .inner_size(1280.0, 800.0)
                .min_inner_size(900.0, 600.0)
                .center()
                // Để trang tự nhận thao tác kéo thả tệp như trong trình duyệt.
                .disable_drag_drop_handler()
                .zoom_hotkeys_enabled(true)
                .initialization_script(include_str!("upload-shim.js"))
                .on_navigation(stays_inside)
                .on_new_window(|url, _features| {
                    open_outside(&url);
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(context)
}

struct Bundled {
    handle: AppHandle,
    names: HashSet<String>,
}

impl Assets for Bundled {
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        // Tauri trả index.html cho tên không có, nên phải tự kiểm tra tên trước.
        if !self.names.contains(path) {
            return None;
        }
        self.handle.asset_resolver().get(path.to_string()).map(|asset| (asset.bytes, asset.mime_type))
    }
}

fn start(handle: &AppHandle) -> Result<Arc<App>, String> {
    let env = settings_from_disk_and_environment();
    let config = app_config(&env)?;
    let app_data = || handle.path().app_data_dir().map_err(|error| format!("Không tìm được thư mục lưu cài đặt: {error}"));
    let settings_file = match env.get("GATEWAY_SETTINGS_FILE") {
        Some(path) => PathBuf::from(path),
        None => app_data()?.join("proxy.json"),
    };
    let data_folder = match env.get("GATEWAY_DATA_DIR") {
        Some(path) => PathBuf::from(path),
        None => app_data()?.join("du-lieu"),
    };
    let store = ProxyStore::new(settings_file, config.base);
    let forwarder = Arc::new(Forwarder::new(config.remote, ORIGIN, store, Arc::new(winsys::Windows)));
    let names = handle.asset_resolver().iter().map(|(name, _)| format!("/{}", name.trim_start_matches('/'))).collect();
    let clock = Arc::new(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs()));
    let mut desktop = Desktop::new(forwarder.clone(), data_folder, Arc::new(Dpapi), clock);
    // Không lấy được thứ tự chữ tiếng Việt thì báo cáo vẫn hỏi web như trước.
    if let Some(collate) = winsys::vietnamese() {
        desktop = desktop.with_collation(collate);
    }
    tauri::async_runtime::spawn(desktop.clone().run_timer());
    Ok(Arc::new(App::new(forwarder, ORIGIN, Box::new(Bundled { handle: handle.clone(), names })).with_layer(Arc::new(desktop))))
}

/// Khóa dữ liệu trên máy được Windows giữ cho đúng người đang đăng nhập.
struct Dpapi;

impl KeyGuard for Dpapi {
    fn protect(&self, plain: &[u8]) -> std::io::Result<Vec<u8>> {
        winsys::protect(plain)
    }
    fn unprotect(&self, sealed: &[u8]) -> std::io::Result<Vec<u8>> {
        winsys::unprotect(sealed)
    }
}

/// Tệp `cau-hinh.env` cạnh tệp chạy, biến môi trường cùng tên thì được ưu tiên, giống bản Portable.
fn settings_from_disk_and_environment() -> HashMap<String, String> {
    let file = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|folder: &Path| folder.join("cau-hinh.env")));
    let mut env = file.and_then(|file| std::fs::read_to_string(file).ok()).map(|text| parse_env_file(&text)).unwrap_or_default();
    for (name, value) in std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))) {
        if name == "REMOTE_URL" || name.starts_with("GATEWAY_") {
            env.insert(name, value);
        }
    }
    env
}

fn incoming(request: Request<Vec<u8>>) -> AppRequest {
    let (parts, body) = request.into_parts();
    AppRequest {
        method: parts.method.as_str().to_string(),
        path_and_query: parts.uri.path_and_query().map_or("/", |path| path.as_str()).to_string(),
        headers: parts.headers.iter().filter_map(|(name, value)| Some((name.as_str().to_string(), value.to_str().ok()?.to_string()))).collect(),
        body,
    }
}

fn outgoing(response: AppResponse) -> Response<Vec<u8>> {
    let mut builder = Response::builder().status(response.status);
    for (name, value) in &response.headers {
        builder = builder.header(name, value);
    }
    builder.body(response.body).unwrap_or_else(|_| {
        let mut failed = Response::new(Vec::new());
        *failed.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
        failed
    })
}

fn own_page(url: &Url) -> bool {
    match url.scheme() {
        "bgs" | "about" | "blob" | "data" => true,
        "http" => url.host_str() == Some("bgs.localhost"),
        _ => false,
    }
}

/// Cửa sổ chỉ hiện trang của ứng dụng; liên kết ra ngoài mở bằng trình duyệt mặc định.
fn stays_inside(url: &Url) -> bool {
    let inside = own_page(url);
    if !inside {
        open_outside(url);
    }
    inside
}

fn open_outside(url: &Url) {
    if own_page(url) || !matches!(url.scheme(), "http" | "https") {
        return;
    }
    // Địa chỉ đi thành một tham số riêng, không qua dòng lệnh của cmd nên ký tự & không bị hiểu là lệnh.
    let _ = std::process::Command::new("rundll32").arg("url.dll,FileProtocolHandler").arg(url.as_str()).spawn();
}
