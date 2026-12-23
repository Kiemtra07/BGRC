//! Cách đi ra mạng theo bố cục của Firefox. Chuyển từ `server/src/gateway/proxy-settings.ts`, giữ
//! nguyên quy tắc và câu báo lỗi để hai bản cư xử như nhau.

use std::net::Ipv4Addr;

use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProxyKind {
    Http,
    Https,
    Socks4,
    Socks5,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProxySource {
    Manual,
    Registry,
    Environment,
    Pac,
    AutoDetect,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ProxyHop {
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    /// SOCKS: để proxy tự phân giải tên máy (SOCKS5 "domain", SOCKS4a).
    pub remote_dns: bool,
    pub source: ProxySource,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Route {
    Direct,
    Proxy(ProxyHop),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    None,
    Auto,
    #[default]
    System,
    Manual,
    Pac,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProxySettings {
    pub mode: Mode,
    pub http: Option<String>,
    pub https: Option<String>,
    pub socks: Option<String>,
    /// 4 hoặc 5. Số khác được coi là 5.
    pub socks_version: u8,
    pub socks_remote_dns: Option<bool>,
    /// Ô "Also use this proxy for HTTPS" của Firefox. Bỏ trống là bật.
    pub use_http_for_https: Option<bool>,
    pub pac_url: Option<String>,
    /// Danh sách "không dùng proxy cho", ngăn bằng dấu phẩy hoặc chấm phẩy.
    pub no_proxy: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemProxy {
    pub http: Option<String>,
    pub https: Option<String>,
    pub socks: Option<String>,
    pub no_proxy: Option<String>,
    pub pac_url: Option<String>,
    pub source: ProxySource,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyError {
    pub code: &'static str,
    pub message: String,
}

impl ProxyError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for ProxyError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(&self.message)
    }
}

impl std::error::Error for ProxyError {}

/// Phần việc cần Windows hoặc mạng, tách ra để test thay bằng bản giả.
pub trait System: Send + Sync {
    fn proxy(&self) -> Option<SystemProxy>;
    /// Tuyến do tệp PAC đã khai chọn cho địa chỉ đích.
    fn pac(&self, pac_url: &str, target: &Url) -> Result<Vec<Route>, ProxyError>;
    /// Tự dò WPAD. `None` khi mạng không công bố tệp PAC.
    fn detect(&self, target: &Url) -> Result<Option<Vec<Route>>, ProxyError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedProxy {
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub remote_dns: Option<bool>,
}

/// Luôn đi thẳng với máy này, giống mặc định của Firefox.
const ALWAYS_DIRECT: [&str; 4] = ["localhost", "127.0.0.1", "::1", "[::1]"];

fn default_port(kind: ProxyKind) -> u16 {
    match kind {
        ProxyKind::Http => 80,
        ProxyKind::Https => 443,
        ProxyKind::Socks4 | ProxyKind::Socks5 => 1080,
    }
}

/// So khớp mẫu chỉ có dấu `*`.
fn matches_stars(pattern: &str, text: &str) -> bool {
    let mut parts = pattern.split('*');
    let first = parts.next().unwrap_or_default();
    let Some(mut rest) = text.strip_prefix(first) else { return false };
    let mut parts: Vec<&str> = parts.collect();
    let Some(last) = parts.pop() else { return rest.is_empty() };
    for part in parts {
        match rest.find(part) {
            Some(at) => rest = &rest[at + part.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

/// Một dòng trong danh sách ngoại lệ: tên, đuôi miền, dấu `*`, CIDR IPv4, `<local>`, `host:port`.
fn rule_matches(rule: &str, host: &str, port: u16) -> bool {
    if rule == "*" {
        return true;
    }
    if rule == "<local>" {
        return !host.contains('.') && !host.contains(':');
    }
    let mut pattern = rule;
    if let Some((name, number)) = rule.split_once(':') {
        let is_port = !number.is_empty() && number.len() <= 5 && number.bytes().all(|b| b.is_ascii_digit());
        if is_port && !rule.contains('[') {
            if number.parse::<u32>().ok() != Some(u32::from(port)) {
                return false;
            }
            pattern = name;
        }
    }
    if let Some((base, bits)) = pattern.split_once('/') {
        if let (Ok(base), Ok(bits)) = (base.parse::<Ipv4Addr>(), bits.parse::<u32>()) {
            let Ok(address) = host.parse::<Ipv4Addr>() else { return false };
            if bits > 32 {
                return false;
            }
            let mask = u32::MAX.checked_shl(32 - bits).unwrap_or(0);
            return u32::from(base) & mask == u32::from(address) & mask;
        }
    }
    if pattern.contains('*') {
        return matches_stars(pattern, host);
    }
    let bare = pattern.strip_prefix('.').unwrap_or(pattern);
    host == bare || host.strip_suffix(bare).is_some_and(|head| head.ends_with('.'))
}

pub fn matches_no_proxy(host: &str, port: u16, no_proxy: Option<&str>) -> bool {
    let target = host.to_lowercase();
    if ALWAYS_DIRECT.contains(&target.as_str()) {
        return true;
    }
    no_proxy
        .unwrap_or_default()
        .split([',', ';'])
        .map(|rule| rule.trim().to_lowercase())
        .filter(|rule| !rule.is_empty())
        .any(|rule| rule_matches(&rule, &target, port))
}

/// Đọc `host`, `host:port` hoặc dạng có giao thức. Thiếu cổng thì lấy cổng thường dùng của loại đó.
pub fn parse_proxy_server(raw: &str, fallback: ProxyKind) -> Result<ParsedProxy, ProxyError> {
    let unreadable = || {
        ProxyError::new("PROXY_URL_INVALID", format!("Địa chỉ proxy \"{raw}\" không đọc được. Viết dạng host:port, ví dụ proxy.congty.vn:8080."))
    };
    let mut rest = raw.trim();
    let mut scheme = None;
    if let Some((name, after)) = rest.split_once("://") {
        let starts_with_letter = name.starts_with(|c: char| c.is_ascii_alphabetic());
        if !starts_with_letter || !name.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)) {
            return Err(unreadable());
        }
        scheme = Some(name.to_lowercase());
        rest = after;
    }
    rest = rest.strip_suffix('/').unwrap_or(rest);
    let (host, port_text) = if let Some(inner) = rest.strip_prefix('[') {
        let (host, after) = inner.split_once(']').ok_or_else(unreadable)?;
        match after.strip_prefix(':') {
            Some(number) => (host, Some(number)),
            None if after.is_empty() => (host, None),
            None => return Err(unreadable()),
        }
    } else {
        match rest.split_once(':') {
            Some((host, number)) => (host, Some(number)),
            None => (rest, None),
        }
    };
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c == '/') {
        return Err(unreadable());
    }
    if port_text.is_some_and(|number| number.is_empty() || number.len() > 5 || !number.bytes().all(|b| b.is_ascii_digit())) {
        return Err(unreadable());
    }

    let mut kind = fallback;
    let mut remote_dns = None;
    match scheme.as_deref() {
        None => {}
        Some("http") => kind = ProxyKind::Http,
        Some("https") => kind = ProxyKind::Https,
        Some("socks" | "socks5") => kind = ProxyKind::Socks5,
        Some("socks5h") => (kind, remote_dns) = (ProxyKind::Socks5, Some(true)),
        Some("socks4") => kind = ProxyKind::Socks4,
        Some("socks4a") => (kind, remote_dns) = (ProxyKind::Socks4, Some(true)),
        Some(other) => {
            return Err(ProxyError::new("PROXY_SCHEME_UNSUPPORTED", format!("Giao thức proxy \"{other}\" chưa được hỗ trợ. Dùng http, https, socks4 hoặc socks5.")));
        }
    }
    let port = match port_text {
        None => default_port(kind),
        Some(number) => number
            .parse::<u16>()
            .ok()
            .filter(|port| *port > 0)
            .ok_or_else(|| ProxyError::new("PROXY_URL_INVALID", format!("Cổng proxy \"{number}\" không hợp lệ. Cổng từ 1 đến 65535.")))?,
    };
    Ok(ParsedProxy { kind, host: host.to_string(), port, remote_dns })
}

/// Dựng cấu hình proxy hệ thống từ các giá trị trong mục Internet Settings của Windows.
pub fn system_from_registry(enabled: bool, server: Option<&str>, exceptions: Option<&str>, pac_url: Option<&str>) -> Option<SystemProxy> {
    let owned = |value: Option<&str>| value.map(str::trim).filter(|value| !value.is_empty()).map(str::to_string);
    let mut system = SystemProxy { http: None, https: None, socks: None, no_proxy: None, pac_url: owned(pac_url), source: ProxySource::Registry };
    let Some(server) = server.map(str::trim).filter(|server| enabled && !server.is_empty()) else {
        return system.pac_url.is_some().then_some(system);
    };
    system.no_proxy = owned(exceptions);
    if server.contains('=') {
        for entry in server.split(';') {
            let Some((scheme, address)) = entry.split_once('=') else { continue };
            match scheme.trim() {
                "http" => system.http = owned(Some(address)),
                "https" => system.https = owned(Some(address)),
                "socks" => system.socks = owned(Some(address)),
                _ => {}
            }
        }
    } else {
        system.http = owned(Some(server));
        system.https = owned(Some(server));
    }
    Some(system)
}

pub fn system_from_environment(read: impl Fn(&str) -> Option<String>) -> Option<SystemProxy> {
    let pick = |names: [&str; 2]| names.iter().find_map(|name| read(name).filter(|value| !value.trim().is_empty()));
    let all = pick(["ALL_PROXY", "all_proxy"]);
    let http = pick(["HTTP_PROXY", "http_proxy"]).or_else(|| all.clone());
    let https = pick(["HTTPS_PROXY", "https_proxy"]).or(all);
    if http.is_none() && https.is_none() {
        return None;
    }
    Some(SystemProxy { http, https, socks: None, no_proxy: pick(["NO_PROXY", "no_proxy"]), pac_url: None, source: ProxySource::Environment })
}

/// Danh sách `host:port` WinHTTP trả về sau khi chạy tệp PAC. Rỗng nghĩa là đi thẳng.
pub fn routes_from_proxy_list(list: Option<&str>, source: ProxySource) -> Result<Vec<Route>, ProxyError> {
    let mut routes = Vec::new();
    for entry in list.unwrap_or_default().split(|c: char| c == ';' || c.is_whitespace()) {
        let address = entry.rsplit('=').next().unwrap_or_default();
        if address.is_empty() {
            continue;
        }
        let parsed = parse_proxy_server(address, ProxyKind::Http)?;
        routes.push(Route::Proxy(ProxyHop {
            kind: parsed.kind,
            host: parsed.host,
            port: parsed.port,
            username: None,
            password: None,
            remote_dns: false,
            source,
        }));
    }
    if routes.is_empty() {
        routes.push(Route::Direct);
    }
    Ok(routes)
}

/// Chọn proxy theo giao thức của đích như Firefox: proxy riêng của giao thức, không có thì SOCKS,
/// không có nữa thì đi thẳng.
fn static_route(target: &Url, settings: &ProxySettings, source: ProxySource) -> Result<Route, ProxyError> {
    let dedicated = if target.scheme() == "https" {
        settings.https.as_ref().or(settings.http.as_ref().filter(|_| settings.use_http_for_https.unwrap_or(true)))
    } else {
        settings.http.as_ref()
    };
    let (parsed, remote_dns) = if let Some(address) = dedicated {
        // Ô proxy HTTP của Firefox cũng nhận địa chỉ dạng socks5://host:port.
        let parsed = parse_proxy_server(address, ProxyKind::Http)?;
        let remote_dns = parsed.remote_dns.unwrap_or(parsed.kind == ProxyKind::Socks5);
        (parsed, remote_dns)
    } else if let Some(address) = settings.socks.as_ref() {
        let fallback = if settings.socks_version == 4 { ProxyKind::Socks4 } else { ProxyKind::Socks5 };
        let parsed = parse_proxy_server(address, fallback)?;
        let remote_dns = parsed.remote_dns.or(settings.socks_remote_dns).unwrap_or(parsed.kind == ProxyKind::Socks5);
        (parsed, remote_dns)
    } else {
        return Ok(Route::Direct);
    };
    Ok(Route::Proxy(ProxyHop {
        kind: parsed.kind,
        host: parsed.host,
        port: parsed.port,
        username: settings.username.clone(),
        password: settings.password.clone(),
        remote_dns,
        source,
    }))
}

/// Tệp PAC chỉ cho biết địa chỉ proxy; tên đăng nhập (nếu có) lấy từ cấu hình.
fn with_login(mut routes: Vec<Route>, settings: &ProxySettings) -> Vec<Route> {
    if settings.username.is_some() {
        for route in &mut routes {
            if let Route::Proxy(hop) = route {
                hop.username.clone_from(&settings.username);
                hop.password.clone_from(&settings.password);
            }
        }
    }
    routes
}

/// Danh sách tuyến thử theo thứ tự cho một địa chỉ đích.
pub fn choose_routes(target: &Url, settings: &ProxySettings, system: &dyn System) -> Result<Vec<Route>, ProxyError> {
    let host = target.host_str().unwrap_or_default();
    let port = target.port_or_known_default().unwrap_or(443);
    let direct = || Ok(vec![Route::Direct]);
    if settings.mode == Mode::None || matches_no_proxy(host, port, settings.no_proxy.as_deref()) {
        return direct();
    }
    match settings.mode {
        Mode::None => direct(),
        Mode::Manual => {
            if settings.http.is_none() && settings.https.is_none() && settings.socks.is_none() {
                return Err(ProxyError::new("PROXY_URL_INVALID", "Chế độ proxy tự điền cần ít nhất một địa chỉ proxy (HTTP, HTTPS hoặc SOCKS)."));
            }
            Ok(vec![static_route(target, settings, ProxySource::Manual)?])
        }
        Mode::Pac => {
            let Some(pac_url) = settings.pac_url.as_deref() else {
                return Err(ProxyError::new("PROXY_PAC_FAILED", "Chế độ tệp PAC cần địa chỉ tệp, ví dụ http://wpad.congty.vn/proxy.pac."));
            };
            Ok(with_login(system.pac(pac_url, target)?, settings))
        }
        Mode::Auto => match system.detect(target)? {
            Some(routes) => Ok(with_login(routes, settings)),
            None => direct(),
        },
        Mode::System => {
            let Some(found) = system.proxy() else { return direct() };
            if let Some(pac_url) = found.pac_url.as_deref() {
                return Ok(with_login(system.pac(pac_url, target)?, settings));
            }
            if matches_no_proxy(host, port, found.no_proxy.as_deref()) {
                return direct();
            }
            // Cấu hình hệ thống đã tách sẵn proxy cho từng giao thức; địa chỉ https không tự dùng proxy http.
            let separate = ProxySettings {
                http: found.http,
                https: found.https,
                socks: found.socks,
                use_http_for_https: Some(false),
                username: settings.username.clone(),
                password: settings.password.clone(),
                ..ProxySettings::default()
            };
            Ok(vec![static_route(target, &separate, found.source)?])
        }
    }
}

fn describe_hop(hop: &ProxyHop) -> String {
    let label = match hop.kind {
        ProxyKind::Http => "proxy HTTP",
        ProxyKind::Https => "proxy HTTPS",
        ProxyKind::Socks4 => "SOCKS4",
        ProxyKind::Socks5 => "SOCKS5",
    };
    let mut extra = vec![match hop.source {
        ProxySource::Manual => "tự điền",
        ProxySource::Registry => "proxy của Windows",
        ProxySource::Environment => "biến môi trường",
        ProxySource::Pac => "theo tệp PAC",
        ProxySource::AutoDetect => "tự dò WPAD",
    }];
    if hop.username.is_some() {
        extra.push("có tên đăng nhập");
    }
    if matches!(hop.kind, ProxyKind::Socks4 | ProxyKind::Socks5) && hop.remote_dns {
        extra.push("DNS ở proxy");
    }
    format!("{label} {}:{} ({})", hop.host, hop.port, extra.join(", "))
}

/// Một dòng cho người dùng biết ứng dụng đang đi ra mạng bằng cách nào.
pub fn describe_routes(routes: &[Route]) -> String {
    let text = |route: &Route| match route {
        Route::Direct => "đi thẳng".to_string(),
        Route::Proxy(hop) => format!("qua {}", describe_hop(hop)),
    };
    match routes {
        [] | [Route::Direct] => "đi thẳng, không qua proxy".to_string(),
        [first] => text(first),
        [first, rest @ ..] => format!("{}; dự phòng: {}", text(first), rest.iter().map(text).collect::<Vec<_>>().join(", rồi ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Fake {
        system: Option<SystemProxy>,
        pac: Vec<Route>,
        detected: Option<Vec<Route>>,
        calls: Mutex<Vec<String>>,
    }

    impl System for Fake {
        fn proxy(&self) -> Option<SystemProxy> {
            self.system.clone()
        }
        fn pac(&self, pac_url: &str, target: &Url) -> Result<Vec<Route>, ProxyError> {
            self.calls.lock().unwrap().push(format!("{pac_url} {}", target.host_str().unwrap()));
            Ok(self.pac.clone())
        }
        fn detect(&self, _target: &Url) -> Result<Option<Vec<Route>>, ProxyError> {
            Ok(self.detected.clone())
        }
    }

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }
    fn web() -> Url {
        url("https://bgrc.example.vn/api/v1/health")
    }
    fn plain_web() -> Url {
        url("http://bgrc.example.vn/api/v1/health")
    }
    fn text(value: &str) -> Option<String> {
        Some(value.to_string())
    }
    fn manual() -> ProxySettings {
        ProxySettings { mode: Mode::Manual, ..Default::default() }
    }
    fn mode(mode: Mode) -> ProxySettings {
        ProxySettings { mode, ..Default::default() }
    }
    fn hop(route: &Route) -> &ProxyHop {
        match route {
            Route::Proxy(hop) => hop,
            Route::Direct => panic!("mong đợi một proxy"),
        }
    }
    fn first(settings: &ProxySettings, target: Url) -> ProxyHop {
        hop(&choose_routes(&target, settings, &Fake::default()).unwrap()[0]).clone()
    }
    fn routes(settings: &ProxySettings, system: &Fake) -> Vec<Route> {
        choose_routes(&web(), settings, system).unwrap()
    }
    fn made(kind: ProxyKind, host: &str, port: u16, remote_dns: bool, source: ProxySource) -> ProxyHop {
        ProxyHop { kind, host: host.into(), port, username: None, password: None, remote_dns, source }
    }

    #[test]
    fn this_machine_is_always_direct() {
        for host in ["localhost", "127.0.0.1", "::1"] {
            assert!(matches_no_proxy(host, 443, Some("")), "{host}");
        }
    }

    #[test]
    fn a_domain_rule_covers_its_subdomains_only() {
        assert!(matches_no_proxy("noibo.congty.vn", 443, Some("congty.vn")));
        assert!(matches_no_proxy("congty.vn", 443, Some(".congty.vn")));
        assert!(matches_no_proxy("a.b.congty.vn", 443, Some("*.congty.vn")));
        assert!(!matches_no_proxy("congty.vn.evil.com", 443, Some("congty.vn")));
        assert!(!matches_no_proxy("xcongty.vn", 443, Some("congty.vn")));
    }

    #[test]
    fn ipv4_ranges_and_windows_stars() {
        assert!(matches_no_proxy("10.20.30.40", 443, Some("10.0.0.0/8")));
        assert!(!matches_no_proxy("11.20.30.40", 443, Some("10.0.0.0/8")));
        assert!(matches_no_proxy("192.168.1.7", 443, Some("192.168.1.0/24")));
        assert!(matches_no_proxy("172.16.0.9", 443, Some("172.16.*")));
        assert!(!matches_no_proxy("172.17.0.9", 443, Some("172.16.*")));
    }

    #[test]
    fn local_keyword_port_and_single_star() {
        assert!(matches_no_proxy("maychu", 80, Some("<local>")));
        assert!(!matches_no_proxy("maychu.congty.vn", 80, Some("<local>")));
        assert!(matches_no_proxy("noibo.vn", 8080, Some("noibo.vn:8080")));
        assert!(!matches_no_proxy("noibo.vn", 443, Some("noibo.vn:8080")));
        assert!(matches_no_proxy("bat-ky.vn", 443, Some("*")));
        assert!(matches_no_proxy("A.CongTy.vn", 443, Some("x.vn; congty.vn")));
        assert!(!matches_no_proxy("y.vn", 443, Some("x.vn, congty.vn")));
    }

    #[test]
    fn a_missing_scheme_takes_the_fallback_kind_and_its_usual_port() {
        let parsed = parse_proxy_server("proxy.congty.vn:8080", ProxyKind::Http).unwrap();
        assert_eq!((parsed.kind, parsed.host.as_str(), parsed.port), (ProxyKind::Http, "proxy.congty.vn", 8080));
        assert_eq!(parse_proxy_server("proxy.congty.vn", ProxyKind::Http).unwrap().port, 80);
        assert_eq!(parse_proxy_server("p.vn", ProxyKind::Socks5).unwrap().port, 1080);
    }

    #[test]
    fn firefox_schemes() {
        let read = |raw: &str| {
            let parsed = parse_proxy_server(raw, ProxyKind::Http).unwrap();
            (parsed.kind, parsed.port, parsed.remote_dns)
        };
        assert_eq!(read("https://p.vn:8443"), (ProxyKind::Https, 8443, None));
        assert_eq!(read("socks4://p.vn:1080"), (ProxyKind::Socks4, 1080, None));
        assert_eq!(read("socks4a://p.vn:1080"), (ProxyKind::Socks4, 1080, Some(true)));
        assert_eq!(read("socks5://p.vn:1080"), (ProxyKind::Socks5, 1080, None));
        assert_eq!(read("socks5h://p.vn:1080"), (ProxyKind::Socks5, 1080, Some(true)));
        assert_eq!(read("socks://p.vn"), (ProxyKind::Socks5, 1080, None));
        assert_eq!(parse_proxy_server("[::1]:3128", ProxyKind::Http).unwrap().host, "::1");
    }

    #[test]
    fn unknown_or_broken_addresses_are_errors() {
        let error = |raw: &str| parse_proxy_server(raw, ProxyKind::Http).unwrap_err();
        assert!(error("ftp://p:21").message.contains("chưa được hỗ trợ"));
        assert_eq!(error("http://").code, "PROXY_URL_INVALID");
        assert!(error("p.vn:99999").message.contains("Cổng proxy"));
    }

    #[test]
    fn windows_settings_with_one_server() {
        let system = system_from_registry(true, Some("10.1.1.1:3128"), Some("localhost;10.*;<local>"), None).unwrap();
        assert_eq!(system.http, text("10.1.1.1:3128"));
        assert_eq!(system.https, text("10.1.1.1:3128"));
        assert_eq!(system.no_proxy, text("localhost;10.*;<local>"));
    }

    #[test]
    fn windows_settings_per_protocol_and_pac() {
        let system = system_from_registry(true, Some("http=a.vn:80;https=b.vn:443;socks=s.vn:1080;ftp=c.vn:21"), None, None).unwrap();
        assert_eq!((system.http, system.https, system.socks), (text("a.vn:80"), text("b.vn:443"), text("s.vn:1080")));
        assert_eq!(system_from_registry(false, Some("10.1.1.1:3128"), None, None), None);
        assert_eq!(system_from_registry(false, None, None, Some("http://wpad.vn/proxy.pac")).unwrap().pac_url, text("http://wpad.vn/proxy.pac"));
    }

    #[test]
    fn environment_variables_in_both_cases() {
        let env = |pairs: &'static [(&str, &str)]| move |name: &str| pairs.iter().find(|pair| pair.0 == name).map(|pair| pair.1.to_string());
        let system = system_from_environment(env(&[("https_proxy", "p:3128"), ("NO_PROXY", "a.vn")])).unwrap();
        assert_eq!((system.https, system.no_proxy), (text("p:3128"), text("a.vn")));
        assert_eq!(system_from_environment(env(&[])), None);
        let all = system_from_environment(env(&[("ALL_PROXY", "socks5://p:1080")])).unwrap();
        assert_eq!((all.http, all.https), (text("socks5://p:1080"), text("socks5://p:1080")));
    }

    #[test]
    fn winhttp_proxy_lists() {
        assert_eq!(routes_from_proxy_list(None, ProxySource::Pac).unwrap(), vec![Route::Direct]);
        let list = routes_from_proxy_list(Some("a.vn:80;https=b.vn:443 c.vn:8080"), ProxySource::Pac).unwrap();
        let hosts: Vec<_> = list.iter().map(|route| (hop(route).host.as_str(), hop(route).port)).collect();
        assert_eq!(hosts, vec![("a.vn", 80), ("b.vn", 443), ("c.vn", 8080)]);
        assert_eq!(routes_from_proxy_list(Some("  "), ProxySource::Pac).unwrap(), vec![Route::Direct]);
    }

    #[test]
    fn no_proxy_mode_ignores_everything() {
        let system = Fake { system: Some(SystemProxy { http: None, https: text("p:2"), socks: None, no_proxy: None, pac_url: None, source: ProxySource::Environment }), ..Default::default() };
        assert_eq!(routes(&ProxySettings { http: text("p:1"), ..mode(Mode::None) }, &system), vec![Route::Direct]);
    }

    #[test]
    fn manual_picks_the_proxy_of_the_target_scheme() {
        let settings = ProxySettings { http: text("a.vn:80"), https: text("b.vn:443"), ..manual() };
        let plain = first(&settings, plain_web());
        assert_eq!((plain.kind, plain.host.as_str(), plain.port, plain.source), (ProxyKind::Http, "a.vn", 80, ProxySource::Manual));
        assert_eq!(first(&settings, web()).host, "b.vn");
    }

    #[test]
    fn manual_shares_the_http_proxy_unless_switched_off() {
        let shared = ProxySettings { http: text("a.vn:8080"), ..manual() };
        assert_eq!(first(&shared, web()).port, 8080);
        let separate = ProxySettings { use_http_for_https: Some(false), ..shared };
        assert_eq!(routes(&separate, &Fake::default()), vec![Route::Direct]);
    }

    #[test]
    fn socks_is_the_fallback_and_dns_follows_the_version() {
        let five = first(&ProxySettings { socks: text("s.vn:1080"), ..manual() }, web());
        assert_eq!((five.kind, five.port, five.remote_dns), (ProxyKind::Socks5, 1080, true));
        let four = first(&ProxySettings { socks: text("s.vn"), socks_version: 4, ..manual() }, web());
        assert_eq!((four.kind, four.remote_dns), (ProxyKind::Socks4, false));
        let local_dns = first(&ProxySettings { socks: text("s.vn"), socks_remote_dns: Some(false), ..manual() }, web());
        assert_eq!((local_dns.kind, local_dns.remote_dns), (ProxyKind::Socks5, false));
        let four_a = first(&ProxySettings { socks: text("socks4a://s.vn"), ..manual() }, web());
        assert_eq!((four_a.kind, four_a.remote_dns), (ProxyKind::Socks4, true));
    }

    #[test]
    fn the_http_box_wins_over_socks_and_accepts_socks_addresses() {
        let both = ProxySettings { http: text("a.vn:80"), socks: text("s.vn"), ..manual() };
        assert_eq!(first(&both, web()).kind, ProxyKind::Http);
        let socks_in_http = first(&ProxySettings { http: text("socks5://s.vn:1080"), ..manual() }, web());
        assert_eq!((socks_in_http.kind, socks_in_http.remote_dns), (ProxyKind::Socks5, true));
    }

    #[test]
    fn login_exceptions_and_missing_address() {
        let settings = ProxySettings { http: text("p.vn:8080"), username: text("an"), password: text("bi mat"), ..manual() };
        let logged = first(&settings, web());
        assert_eq!((logged.username.clone(), logged.password.clone()), (text("an"), text("bi mat")));
        assert!(describe_routes(&[Route::Proxy(logged)]).contains("có tên đăng nhập"));
        let excluded = ProxySettings { no_proxy: text("example.vn"), ..settings };
        assert_eq!(routes(&excluded, &Fake::default()), vec![Route::Direct]);
        assert_eq!(choose_routes(&web(), &manual(), &Fake::default()).unwrap_err().code, "PROXY_URL_INVALID");
    }

    #[test]
    fn system_proxy_by_target_scheme() {
        let system = Fake { system: Some(SystemProxy { http: text("a.vn:80"), https: text("b.vn:443"), socks: None, no_proxy: None, pac_url: None, source: ProxySource::Registry }), ..Default::default() };
        let secure = routes(&mode(Mode::System), &system);
        assert_eq!((hop(&secure[0]).host.as_str(), hop(&secure[0]).source), ("b.vn", ProxySource::Registry));
        let plain = choose_routes(&plain_web(), &mode(Mode::System), &system).unwrap();
        assert_eq!(hop(&plain[0]).host, "a.vn");
    }

    #[test]
    fn system_without_an_https_proxy_goes_direct() {
        let only_http = Fake { system: Some(SystemProxy { http: text("a.vn:80"), https: None, socks: None, no_proxy: None, pac_url: None, source: ProxySource::Environment }), ..Default::default() };
        assert_eq!(routes(&mode(Mode::System), &only_http), vec![Route::Direct]);
        assert_eq!(routes(&mode(Mode::System), &Fake::default()), vec![Route::Direct]);
    }

    #[test]
    fn system_pac_gets_the_typed_login() {
        let system = Fake {
            system: Some(SystemProxy { http: None, https: None, socks: None, no_proxy: None, pac_url: text("http://wpad.vn/proxy.pac"), source: ProxySource::Registry }),
            pac: vec![Route::Proxy(made(ProxyKind::Http, "pac.vn", 3128, false, ProxySource::Pac)), Route::Direct],
            ..Default::default()
        };
        let found = routes(&ProxySettings { username: text("an"), password: text("x"), ..mode(Mode::System) }, &system);
        assert_eq!(*system.calls.lock().unwrap(), vec!["http://wpad.vn/proxy.pac bgrc.example.vn".to_string()]);
        assert_eq!((found.len(), hop(&found[0]).username.clone(), &found[1]), (2, text("an"), &Route::Direct));
    }

    #[test]
    fn system_and_typed_exceptions_both_apply() {
        let system = Fake { system: Some(SystemProxy { http: None, https: text("b.vn:443"), socks: None, no_proxy: text("tren-he-thong.vn"), pac_url: None, source: ProxySource::Environment }), ..Default::default() };
        let direct = |target: &str, settings: &ProxySettings| choose_routes(&url(target), settings, &system).unwrap() == vec![Route::Direct];
        assert!(direct("https://x.tren-he-thong.vn/", &mode(Mode::System)));
        assert!(direct("https://x.them-tay.vn/", &ProxySettings { no_proxy: text("them-tay.vn"), ..mode(Mode::System) }));
        assert_eq!(hop(&routes(&mode(Mode::System), &system)[0]).host, "b.vn");
    }

    #[test]
    fn pac_mode_needs_an_address_and_skips_excluded_hosts() {
        assert!(choose_routes(&web(), &mode(Mode::Pac), &Fake::default()).unwrap_err().message.contains("địa chỉ tệp"));
        let system = Fake { pac: vec![Route::Direct], ..Default::default() };
        let settings = ProxySettings { pac_url: text("http://x.vn/p.pac"), ..mode(Mode::Pac) };
        routes(&settings, &system);
        routes(&ProxySettings { no_proxy: text("example.vn"), ..settings }, &system);
        assert_eq!(system.calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn auto_detect_uses_what_it_finds() {
        let found = vec![Route::Proxy(made(ProxyKind::Http, "tu-do.vn", 1, false, ProxySource::AutoDetect))];
        let system = Fake { detected: Some(found.clone()), ..Default::default() };
        assert_eq!(routes(&mode(Mode::Auto), &system), found);
        assert_eq!(routes(&mode(Mode::Auto), &Fake::default()), vec![Route::Direct]);
    }

    #[test]
    fn descriptions() {
        assert_eq!(describe_routes(&[Route::Direct]), "đi thẳng, không qua proxy");
        let http = Route::Proxy(made(ProxyKind::Http, "p.congty.vn", 8080, false, ProxySource::Manual));
        let socks = Route::Proxy(made(ProxyKind::Socks5, "s.vn", 1080, true, ProxySource::Pac));
        assert_eq!(describe_routes(&[http]), "qua proxy HTTP p.congty.vn:8080 (tự điền)");
        assert_eq!(describe_routes(&[socks, Route::Direct]), "qua SOCKS5 s.vn:1080 (theo tệp PAC, DNS ở proxy); dự phòng: đi thẳng");
    }
}
