//! Cấu hình của ứng dụng: tệp `cau-hinh.env` cạnh tệp chạy (cùng khóa với bản Portable) và cài đặt
//! proxy người dùng lưu từ trang cài đặt. Chuyển từ `server/src/gateway/cli.ts` và `proxy-config.ts`.

use std::collections::HashMap;
use std::path::PathBuf;

use serde_json::{json, Value};
use url::Url;

use crate::rules::{parse_proxy_server, Mode, ProxyError, ProxyKind, ProxySettings};

/// Đọc các dòng `KHOA=gia tri`. Bỏ dòng trống và dòng chú thích, bỏ cặp nháy bao quanh giá trị.
pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    text.trim_start_matches('\u{feff}')
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (key, value) = line.split_once('=').filter(|_| !line.starts_with('#'))?;
            let value = value.trim();
            let quoted = ['"', '\''].iter().find_map(|quote| value.strip_prefix(*quote)?.strip_suffix(*quote));
            // Giá trị không nằm trong nháy thì phần sau dấu # là chú thích, như thư viện dotenv của bản Portable.
            let value = quoted.unwrap_or_else(|| value.split('#').next().unwrap_or_default().trim_end());
            Some((key.trim().to_string(), value.to_string()))
        })
        .filter(|(key, _)| !key.is_empty())
        .collect()
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub remote: Url,
    pub base: ProxySettings,
}

pub fn app_config(env: &HashMap<String, String>) -> Result<AppConfig, String> {
    let get = |name: &str| env.get(name).map(|value| value.trim()).filter(|value| !value.is_empty()).map(str::to_string);
    let flag = |name: &str| match get(name).map(|value| value.to_lowercase()).as_deref() {
        None => Ok(None),
        Some("1" | "true" | "yes" | "on") => Ok(Some(true)),
        Some("0" | "false" | "no" | "off") => Ok(Some(false)),
        Some(_) => Err(format!("{name} chỉ nhận true hoặc false.")),
    };
    let address = get("REMOTE_URL").ok_or("thiếu REMOTE_URL. Đặt địa chỉ bản web, ví dụ REMOTE_URL=https://ten-mien.vercel.app, trong tệp cau-hinh.env cạnh ứng dụng.")?;
    let mode = get("GATEWAY_PROXY_MODE").unwrap_or_else(|| "system".into()).to_lowercase();
    let mode = mode_named(&mode).ok_or("GATEWAY_PROXY_MODE chỉ nhận none, auto, system, manual, pac.")?;
    let socks_version = match get("GATEWAY_PROXY_SOCKS_VERSION").as_deref() {
        None | Some("5") => 5,
        Some("4") => 4,
        Some(_) => return Err("GATEWAY_PROXY_SOCKS_VERSION chỉ nhận 4 hoặc 5.".into()),
    };
    let base = ProxySettings {
        mode,
        http: get("GATEWAY_PROXY_HTTP"),
        https: get("GATEWAY_PROXY_HTTPS"),
        socks: get("GATEWAY_PROXY_SOCKS"),
        socks_version,
        socks_remote_dns: flag("GATEWAY_PROXY_SOCKS_REMOTE_DNS")?,
        use_http_for_https: flag("GATEWAY_PROXY_USE_HTTP_FOR_HTTPS")?,
        pac_url: get("GATEWAY_PROXY_PAC_URL"),
        no_proxy: get("GATEWAY_NO_PROXY"),
        username: get("GATEWAY_PROXY_USER"),
        password: env.get("GATEWAY_PROXY_PASSWORD").filter(|value| !value.is_empty()).cloned(),
    };
    Ok(AppConfig { remote: remote_url(&address)?, base })
}

/// Địa chỉ bản web: chỉ tên miền, bắt buộc https trừ khi là chính máy này.
fn remote_url(address: &str) -> Result<Url, String> {
    let shape = "REMOTE_URL chỉ gồm tên miền, ví dụ https://ten-mien.vercel.app, không kèm đường dẫn.";
    let url = Url::parse(address).map_err(|_| shape.to_string())?;
    let host = url.host_str().ok_or(shape)?;
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() || !url.username().is_empty() {
        return Err(shape.into());
    }
    let this_machine = matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.ends_with(".localhost");
    if url.scheme() != "https" && !(url.scheme() == "http" && this_machine) {
        return Err("REMOTE_URL phải là địa chỉ https. Chỉ máy này (localhost) được dùng http.".into());
    }
    Ok(url)
}

const MODES: [(&str, Mode); 5] = [("none", Mode::None), ("auto", Mode::Auto), ("system", Mode::System), ("manual", Mode::Manual), ("pac", Mode::Pac)];

fn mode_named(name: &str) -> Option<Mode> {
    MODES.iter().find(|item| item.0 == name).map(|item| item.1)
}

fn invalid(message: impl Into<String>) -> ProxyError {
    ProxyError::new("PROXY_FORM_INVALID", message)
}

fn text(body: &Value, name: &str, label: &str, max: usize) -> Result<Option<String>, ProxyError> {
    match &body[name] {
        Value::Null => Ok(None),
        Value::String(value) if value.chars().count() > max => Err(invalid(format!("{label} quá dài, tối đa {max} ký tự."))),
        Value::String(value) => Ok(Some(value.trim().to_string()).filter(|value| !value.is_empty())),
        _ => Err(invalid(format!("{label} phải là chữ."))),
    }
}

fn switch(body: &Value, name: &str, label: &str) -> Result<Option<bool>, ProxyError> {
    match &body[name] {
        Value::Null => Ok(None),
        Value::Bool(value) => Ok(Some(*value)),
        _ => Err(invalid(format!("{label} chỉ nhận bật hoặc tắt."))),
    }
}

fn address(body: &Value, name: &str, label: &str, fallback: ProxyKind) -> Result<Option<String>, ProxyError> {
    let value = text(body, name, label, 300)?;
    if let Some(value) = &value {
        parse_proxy_server(value, fallback)?;
    }
    Ok(value)
}

/// Đọc và kiểm tra các trường proxy của một thân yêu cầu hoặc tệp đã lưu. Chưa xét tới mật khẩu.
fn parse_fields(body: &Value) -> Result<ProxySettings, ProxyError> {
    if !body.is_object() {
        return Err(invalid("Nội dung cấu hình không đúng dạng."));
    }
    let mode = body["mode"].as_str().and_then(mode_named).ok_or_else(|| invalid("Chế độ proxy không hợp lệ."))?;
    let socks_version = match &body["socksVersion"] {
        Value::Null => 5,
        value => match value.as_u64() {
            Some(4) => 4,
            Some(5) => 5,
            _ => return Err(invalid("Phiên bản SOCKS chỉ nhận 4 hoặc 5.")),
        },
    };
    let settings = ProxySettings {
        mode,
        http: address(body, "http", "Proxy HTTP", ProxyKind::Http)?,
        https: address(body, "https", "Proxy HTTPS", ProxyKind::Http)?,
        socks: address(body, "socks", "Máy chủ SOCKS", if socks_version == 4 { ProxyKind::Socks4 } else { ProxyKind::Socks5 })?,
        socks_version,
        socks_remote_dns: switch(body, "socksRemoteDns", "Phân giải tên máy qua proxy")?,
        use_http_for_https: switch(body, "useHttpForHttps", "Dùng proxy HTTP cho HTTPS")?,
        pac_url: text(body, "pacUrl", "Địa chỉ tệp PAC", 2_000)?,
        no_proxy: text(body, "noProxy", "Danh sách không dùng proxy", 4_000)?
            .map(|list| list.split(['\r', '\n']).filter(|line| !line.is_empty()).collect::<Vec<_>>().join(", ")),
        username: text(body, "username", "Tên đăng nhập proxy", 200)?,
        password: None,
    };
    if mode == Mode::Manual && settings.http.is_none() && settings.https.is_none() && settings.socks.is_none() {
        return Err(invalid("Chế độ proxy tự điền cần ít nhất một địa chỉ proxy (HTTP, HTTPS hoặc SOCKS)."));
    }
    if mode == Mode::Pac && settings.pac_url.is_none() {
        return Err(invalid("Chế độ tệp PAC cần địa chỉ tệp, ví dụ http://wpad.congty.vn/proxy.pac."));
    }
    if let Some(pac_url) = &settings.pac_url {
        let lower = pac_url.to_lowercase();
        let rest = lower.strip_prefix("http://").or_else(|| lower.strip_prefix("https://"));
        if !rest.is_some_and(|rest| !rest.is_empty() && !rest.contains(char::is_whitespace)) {
            return Err(invalid("Tệp PAC phải ở địa chỉ http hoặc https."));
        }
    }
    Ok(settings)
}

/// Các trường ghi ra tệp và trả cho trang cài đặt, không bao giờ gồm mật khẩu.
fn fields(settings: &ProxySettings) -> Value {
    let mode = MODES.iter().find(|item| item.1 == settings.mode).map(|item| item.0);
    let mut out = json!({ "mode": mode, "socksVersion": if settings.socks_version == 4 { 4 } else { 5 } });
    let texts = [
        ("http", &settings.http), ("https", &settings.https), ("socks", &settings.socks),
        ("pacUrl", &settings.pac_url), ("noProxy", &settings.no_proxy), ("username", &settings.username),
    ];
    for (name, value) in texts {
        if let Some(value) = value {
            out[name] = json!(value);
        }
    }
    for (name, value) in [("socksRemoteDns", settings.socks_remote_dns), ("useHttpForHttps", settings.use_http_for_https)] {
        if let Some(value) = value {
            out[name] = json!(value);
        }
    }
    out
}

/// Mật khẩu đã nhập chỉ đi kèm đúng các máy chủ proxy lúc nhập, như cách Firefox gắn mật khẩu với proxy.
fn same_servers(a: &ProxySettings, b: &ProxySettings) -> bool {
    (&a.http, &a.https, &a.socks, &a.pac_url) == (&b.http, &b.https, &b.socks, &b.pac_url)
}

/// Cài đặt proxy đọc từ trang cài đặt hoặc tệp đã lưu.
#[derive(Debug, Clone)]
pub struct Choice {
    pub settings: ProxySettings,
    pub remember_password: bool,
    /// Người dùng bỏ mật khẩu: lần mở sau cũng không lấy lại mật khẩu trong tệp env.
    pub password_cleared: bool,
}

pub struct ProxyStore {
    file: PathBuf,
    base: ProxySettings,
    settings: ProxySettings,
    saved: bool,
    remember_password: bool,
}

impl ProxyStore {
    pub fn new(file: PathBuf, base: ProxySettings) -> Self {
        let mut store = Self { file, settings: base.clone(), base, saved: false, remember_password: false };
        store.load();
        store
    }

    pub fn current(&self) -> &ProxySettings {
        &self.settings
    }

    /// Cài đặt để hiện trên trang. Không bao giờ chứa mật khẩu.
    pub fn view(&self) -> Value {
        json!({
            "saved": self.saved,
            "rememberPassword": self.remember_password,
            "hasPassword": self.settings.password.is_some(),
            "settings": fields(&self.settings),
        })
    }

    /// Đọc thân yêu cầu của trang cài đặt thành cấu hình để lưu hoặc thử, chưa đổi gì.
    pub fn resolve(&self, body: &Value) -> Result<Choice, ProxyError> {
        let mut settings = parse_fields(body)?;
        let remember_password = switch(body, "rememberPassword", "Lưu mật khẩu")?.unwrap_or(false);
        let cleared = switch(body, "clearPassword", "Xóa mật khẩu")?.unwrap_or(false);
        let typed = match &body["password"] {
            Value::Null => None,
            Value::String(value) if value.chars().count() <= 500 => Some(value.clone()).filter(|value| !value.is_empty()),
            _ => return Err(invalid("Mật khẩu proxy không hợp lệ.")),
        };
        if settings.username.is_some() {
            let keep = !cleared && settings.username == self.settings.username && same_servers(&settings, &self.settings);
            settings.password = typed.or_else(|| self.settings.password.clone().filter(|_| keep));
        }
        let password_cleared = cleared && settings.password.is_none();
        Ok(Choice { settings, remember_password, password_cleared })
    }

    pub fn save(&mut self, body: &Value) -> Result<(), ProxyError> {
        let choice = self.resolve(body)?;
        let mut content = fields(&choice.settings);
        content["rememberPassword"] = json!(choice.remember_password);
        content["passwordCleared"] = json!(choice.password_cleared);
        if let Some(password) = choice.settings.password.as_ref().filter(|_| choice.remember_password) {
            content["password"] = json!(password);
        }
        let temporary = self.file.with_extension("json.tmp");
        self.file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&temporary, format!("{content:#}")))
            .and_then(|()| std::fs::rename(&temporary, &self.file))
            .map_err(|error| ProxyError::new("GATEWAY_SETTINGS_FAILED", format!("Không ghi được tệp cài đặt: {error}")))?;
        self.settings = choice.settings;
        self.saved = true;
        self.remember_password = choice.remember_password;
        Ok(())
    }

    pub fn reset(&mut self) {
        let _ = std::fs::remove_file(&self.file);
        self.settings = self.base.clone();
        self.saved = false;
        self.remember_password = false;
    }

    /// Tệp hỏng hoặc không đọc được thì giữ cấu hình ban đầu.
    fn load(&mut self) {
        let Ok(text) = std::fs::read_to_string(&self.file) else { return };
        let Ok(stored) = serde_json::from_str::<Value>(&text) else { return };
        let Ok(mut settings) = parse_fields(&stored) else { return };
        if let Some(password) = stored["password"].as_str() {
            settings.password = Some(password.to_string());
        } else if stored["passwordCleared"] != true
            && settings.username.is_some()
            && settings.username == self.base.username
            && same_servers(&settings, &self.base)
        {
            settings.password.clone_from(&self.base.password);
        }
        self.settings = settings;
        self.saved = true;
        self.remember_password = stored["rememberPassword"] == true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect()
    }
    fn store(dir: &tempfile::TempDir, base: ProxySettings) -> ProxyStore {
        ProxyStore::new(dir.path().join("proxy.json"), base)
    }
    fn manual(extra: Value) -> Value {
        let mut body = json!({ "mode": "manual", "http": "p.vn:8080" });
        for (key, value) in extra.as_object().unwrap() {
            body[key] = value.clone();
        }
        body
    }
    fn saved_text(dir: &tempfile::TempDir) -> String {
        std::fs::read_to_string(dir.path().join("proxy.json")).unwrap()
    }

    #[test]
    fn env_file_lines() {
        let found = parse_env_file("\u{feff}# chu thich\r\nREMOTE_URL = https://a.vn \r\n\r\nGATEWAY_PROXY_PASSWORD=\"co dau # va = \"\r\nHONG\r\n");
        assert_eq!(found.get("REMOTE_URL").unwrap(), "https://a.vn");
        assert_eq!(found.get("GATEWAY_PROXY_PASSWORD").unwrap(), "co dau # va = ");
        assert_eq!(found.len(), 2);
    }

    #[test]
    fn the_web_address_is_required_and_must_be_https() {
        assert!(app_config(&env(&[])).unwrap_err().contains("REMOTE_URL"));
        assert!(app_config(&env(&[("REMOTE_URL", "http://bgrc.example.vn")])).unwrap_err().contains("https"));
        assert!(app_config(&env(&[("REMOTE_URL", "https://a.vn/duong/dan")])).is_err());
        assert_eq!(app_config(&env(&[("REMOTE_URL", "http://localhost:4000")])).unwrap().remote.as_str(), "http://localhost:4000/");
    }

    #[test]
    fn proxy_settings_come_from_the_same_keys_as_the_portable_build() {
        let config = app_config(&env(&[("REMOTE_URL", "https://a.vn")])).unwrap();
        assert_eq!((config.base.mode, config.base.socks_version), (Mode::System, 5));
        let config = app_config(&env(&[
            ("REMOTE_URL", "https://a.vn"), ("GATEWAY_PROXY_MODE", "Manual"), ("GATEWAY_PROXY_SOCKS", "s.vn:1080"),
            ("GATEWAY_PROXY_SOCKS_VERSION", "4"), ("GATEWAY_PROXY_SOCKS_REMOTE_DNS", "off"), ("GATEWAY_NO_PROXY", "a.vn"),
            ("GATEWAY_PROXY_USER", "an"), ("GATEWAY_PROXY_PASSWORD", "x"),
        ])).unwrap();
        assert_eq!((config.base.mode, config.base.socks_version, config.base.socks_remote_dns), (Mode::Manual, 4, Some(false)));
        assert_eq!((config.base.no_proxy.as_deref(), config.base.username.as_deref(), config.base.password.as_deref()), (Some("a.vn"), Some("an"), Some("x")));
        for bad in [("GATEWAY_PROXY_MODE", "khac"), ("GATEWAY_PROXY_SOCKS_VERSION", "6"), ("GATEWAY_PROXY_USE_HTTP_FOR_HTTPS", "co")] {
            assert!(app_config(&env(&[("REMOTE_URL", "https://a.vn"), bad])).unwrap_err().contains(bad.0), "{}", bad.0);
        }
    }

    #[test]
    fn saved_settings_win_and_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut first = store(&dir, ProxySettings::default());
        assert_eq!(first.view()["saved"], false);
        first.save(&manual(json!({ "noProxy": "a.vn\nb.vn" }))).unwrap();
        let again = store(&dir, ProxySettings::default());
        assert_eq!((again.current().mode, again.current().http.as_deref()), (Mode::Manual, Some("p.vn:8080")));
        assert_eq!(again.current().no_proxy.as_deref(), Some("a.vn, b.vn"));
        assert_eq!(again.view()["settings"]["noProxy"], "a.vn, b.vn");
        let mut again = again;
        again.reset();
        assert_eq!((again.current().mode, again.view()["saved"].clone()), (Mode::System, json!(false)));
    }

    #[test]
    fn invalid_forms_are_rejected_without_changing_anything() {
        let dir = tempfile::tempdir().unwrap();
        let mut proxy = store(&dir, ProxySettings::default());
        for body in [
            json!(null), json!({ "mode": "x" }), json!({ "mode": "manual" }), json!({ "mode": "pac" }),
            json!({ "mode": "pac", "pacUrl": "file:///a" }), json!({ "mode": "manual", "http": "ftp://p" }),
            json!({ "mode": "none", "socksVersion": 6 }), json!({ "mode": "none", "socksRemoteDns": "co" }),
            json!({ "mode": "none", "username": "a".repeat(201) }),
        ] {
            assert!(proxy.save(&body).is_err(), "{body}");
        }
        assert_eq!(proxy.current(), &ProxySettings::default());
        assert!(!dir.path().join("proxy.json").exists());
    }

    #[test]
    fn the_password_reaches_the_file_only_when_asked_and_never_the_view() {
        let dir = tempfile::tempdir().unwrap();
        let mut proxy = store(&dir, ProxySettings::default());
        proxy.save(&manual(json!({ "username": "an", "password": "mat-khau-1" }))).unwrap();
        assert!(!saved_text(&dir).contains("mat-khau-1"));
        assert_eq!(proxy.current().password.as_deref(), Some("mat-khau-1"));
        assert_eq!(proxy.view()["hasPassword"], true);
        assert!(!proxy.view().to_string().contains("mat-khau-1"));

        proxy.save(&manual(json!({ "username": "an", "rememberPassword": true }))).unwrap();
        assert!(saved_text(&dir).contains("mat-khau-1"));
        assert_eq!(store(&dir, ProxySettings::default()).current().password.as_deref(), Some("mat-khau-1"));
    }

    #[test]
    fn the_password_stays_with_the_servers_it_was_typed_for() {
        let dir = tempfile::tempdir().unwrap();
        let mut proxy = store(&dir, ProxySettings::default());
        proxy.save(&manual(json!({ "username": "an", "password": "x" }))).unwrap();
        assert!(proxy.resolve(&manual(json!({ "username": "an", "http": "khac.vn:80" }))).unwrap().settings.password.is_none());
        assert!(proxy.resolve(&manual(json!({ "username": "binh" }))).unwrap().settings.password.is_none());
        assert!(proxy.resolve(&manual(json!({ "username": "an", "clearPassword": true }))).unwrap().settings.password.is_none());
        assert_eq!(proxy.resolve(&manual(json!({ "username": "an" }))).unwrap().settings.password.as_deref(), Some("x"));
    }

    #[test]
    fn a_cleared_env_password_stays_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let base = ProxySettings { mode: Mode::Manual, http: Some("p.vn:8080".into()), username: Some("an".into()), password: Some("tu-env".into()), ..Default::default() };
        let mut proxy = store(&dir, base.clone());
        proxy.save(&manual(json!({ "username": "an" }))).unwrap();
        assert_eq!(store(&dir, base.clone()).current().password.as_deref(), Some("tu-env"));
        proxy.save(&manual(json!({ "username": "an", "clearPassword": true }))).unwrap();
        assert!(store(&dir, base).current().password.is_none());
    }

    #[test]
    fn a_broken_file_falls_back_to_the_base_settings() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("proxy.json"), "{khong phai json").unwrap();
        assert_eq!(store(&dir, ProxySettings::default()).view()["saved"], false);
    }
}
