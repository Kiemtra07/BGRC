//! Phần cần tới Windows: đọc proxy trong Internet Options, chạy tệp PAC bằng WinHTTP (đúng bộ máy mà
//! Edge và Chrome dùng) và bọc khóa bằng DPAPI. Đây là crate duy nhất của ứng dụng được dùng `unsafe`.
//!
//! WinHTTP bỏ qua các dòng `SOCKS` trong tệp PAC. Mạng cần SOCKS thì chọn chế độ tự điền.

mod collate;

pub use collate::vietnamese;

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use remote::rules::{
    routes_from_proxy_list, system_from_environment, system_from_registry, ProxyError, ProxySource, Route, System, SystemProxy,
};
use url::Url;
use windows_sys::Win32::Foundation::{GetLastError, GlobalFree, LocalFree};
use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
use windows_sys::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpGetProxyForUrl, WinHttpOpen, WinHttpSetTimeouts, ERROR_WINHTTP_AUTODETECTION_FAILED,
    WINHTTP_ACCESS_TYPE_NAMED_PROXY, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_AUTOPROXY_AUTO_DETECT, WINHTTP_AUTOPROXY_CONFIG_URL,
    WINHTTP_AUTOPROXY_OPTIONS, WINHTTP_AUTO_DETECT_TYPE_DHCP, WINHTTP_AUTO_DETECT_TYPE_DNS_A, WINHTTP_PROXY_INFO,
};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

pub struct Windows;

impl System for Windows {
    fn proxy(&self) -> Option<SystemProxy> {
        // Đọc được mục cài đặt thì tin nó, kể cả khi không có proxy; chỉ xét biến môi trường khi không đọc được.
        internet_settings().unwrap_or_else(|| system_from_environment(|name| std::env::var(name).ok()))
    }

    fn pac(&self, pac_url: &str, target: &Url) -> Result<Vec<Route>, ProxyError> {
        ask_winhttp(target, Some(pac_url)).map_err(|code| {
            ProxyError::new("PROXY_PAC_FAILED", format!("Không tải hoặc không chạy được tệp PAC {pac_url} (lỗi Windows {code})."))
        })
    }

    fn detect(&self, target: &Url) -> Result<Option<Vec<Route>>, ProxyError> {
        match ask_winhttp(target, None) {
            Ok(routes) => Ok(Some(routes)),
            Err(ERROR_WINHTTP_AUTODETECTION_FAILED) => Ok(None),
            Err(code) => Err(ProxyError::new("PROXY_PAC_FAILED", format!("Tự dò proxy không chạy được (lỗi Windows {code})."))),
        }
    }
}

/// `None` khi không mở được khóa registry.
fn internet_settings() -> Option<Option<SystemProxy>> {
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
    let text = |name: &str| key.get_value::<String, _>(name).ok();
    let enabled = key.get_value::<u32, _>("ProxyEnable").is_ok_and(|value| value == 1);
    Some(system_from_registry(enabled, text("ProxyServer").as_deref(), text("ProxyOverride").as_deref(), text("AutoConfigURL").as_deref()))
}

struct Session(*mut c_void);

impl Drop for Session {
    fn drop(&mut self) {
        // SAFETY: handle do WinHttpOpen trả về, khác null, và chỉ đóng ở đây một lần.
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// Đọc chuỗi WinHTTP cấp phát rồi trả lại bộ nhớ.
///
/// # Safety
/// `pointer` là null, hoặc là chuỗi UTF-16 kết thúc bằng 0 do WinHTTP cấp bằng GlobalAlloc và chưa giải phóng.
unsafe fn take_string(pointer: *mut u16) -> Option<String> {
    if pointer.is_null() {
        return None;
    }
    let mut length = 0;
    while *pointer.add(length) != 0 {
        length += 1;
    }
    let text = String::from_utf16_lossy(std::slice::from_raw_parts(pointer, length));
    GlobalFree(pointer.cast());
    Some(text)
}

/// Hỏi WinHTTP đường đi cho một địa chỉ, theo tệp PAC đã khai hoặc tự dò WPAD. Lỗi là mã lỗi Windows.
fn ask_winhttp(target: &Url, pac_url: Option<&str>) -> Result<Vec<Route>, u32> {
    let agent = wide("AuditBGS");
    // SAFETY: chuỗi kết thúc bằng 0 sống qua lời gọi; hai tham số proxy được phép null với NO_PROXY.
    let handle = unsafe { WinHttpOpen(agent.as_ptr(), WINHTTP_ACCESS_TYPE_NO_PROXY, null(), null(), 0) };
    if handle.is_null() {
        // SAFETY: không có điều kiện.
        return Err(unsafe { GetLastError() });
    }
    let session = Session(handle);
    // SAFETY: handle còn mở. Giới hạn thời gian để tệp PAC ở máy chủ chậm không treo lời gọi.
    unsafe { WinHttpSetTimeouts(session.0, 5_000, 10_000, 10_000, 10_000) };

    let url = wide(target.as_str());
    let pac = pac_url.map(wide);
    let mut options = WINHTTP_AUTOPROXY_OPTIONS {
        dwFlags: if pac.is_some() { WINHTTP_AUTOPROXY_CONFIG_URL } else { WINHTTP_AUTOPROXY_AUTO_DETECT },
        dwAutoDetectFlags: if pac.is_some() { 0 } else { WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A },
        lpszAutoConfigUrl: pac.as_ref().map_or(null(), |text| text.as_ptr()),
        lpvReserved: null_mut(),
        dwReserved: 0,
        fAutoLogonIfChallenged: 1,
    };
    let mut info = WINHTTP_PROXY_INFO { dwAccessType: 0, lpszProxy: null_mut(), lpszProxyBypass: null_mut() };
    // SAFETY: handle còn mở; url, pac, options và info đều sống qua lời gọi.
    if unsafe { WinHttpGetProxyForUrl(session.0, url.as_ptr(), &mut options, &mut info) } == 0 {
        // SAFETY: không có điều kiện.
        return Err(unsafe { GetLastError() });
    }
    // SAFETY: lời gọi thành công nên hai chuỗi là null hoặc do WinHTTP cấp, mỗi chuỗi lấy đúng một lần.
    let (list, _bypass) = unsafe { (take_string(info.lpszProxy), take_string(info.lpszProxyBypass)) };
    let list = list.filter(|_| info.dwAccessType == WINHTTP_ACCESS_TYPE_NAMED_PROXY);
    let source = if pac_url.is_some() { ProxySource::Pac } else { ProxySource::AutoDetect };
    routes_from_proxy_list(list.as_deref(), source).map_err(|_| 0)
}

/// Bọc dữ liệu bằng khóa của người đang đăng nhập Windows (DPAPI).
pub fn protect(plain: &[u8]) -> std::io::Result<Vec<u8>> {
    let input = blob(plain)?;
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    // SAFETY: input trỏ vào plain còn sống qua lời gọi và không bị sửa; output do Windows điền.
    let done = unsafe { CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output) };
    take_blob(done, output)
}

/// Mở dữ liệu đã bọc bằng `protect`. Người dùng Windows khác hoặc dữ liệu bị đổi thì lỗi.
pub fn unprotect(sealed: &[u8]) -> std::io::Result<Vec<u8>> {
    let input = blob(sealed)?;
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    // SAFETY: như ở `protect`.
    let done = unsafe { CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output) };
    take_blob(done, output)
}

fn blob(bytes: &[u8]) -> std::io::Result<CRYPT_INTEGER_BLOB> {
    let length = u32::try_from(bytes.len()).map_err(std::io::Error::other)?;
    Ok(CRYPT_INTEGER_BLOB { cbData: length, pbData: bytes.as_ptr().cast_mut() })
}

/// Chép kết quả DPAPI ra rồi trả lại bộ nhớ Windows đã cấp.
fn take_blob(done: i32, output: CRYPT_INTEGER_BLOB) -> std::io::Result<Vec<u8>> {
    if done == 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: lời gọi thành công nên pbData là vùng cbData byte do Windows cấp bằng LocalAlloc, giải phóng một lần.
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    // SAFETY: như trên; không còn tham chiếu nào tới vùng này.
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn dpapi_wraps_and_unwraps_for_this_user() {
        let key = b"khoa du lieu dai 32 byte de thu!";
        let sealed = protect(key).unwrap();
        assert!(!sealed.windows(8).any(|part| part == &key[..8]));
        assert_eq!(unprotect(&sealed).unwrap(), key);
        let mut changed = sealed.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(unprotect(&changed).is_err());
    }

    /// Máy chủ nhỏ chỉ trả một tệp PAC.
    fn serve_pac(script: &'static str) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for mut socket in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let _ = socket.read(&mut request);
                let _ = write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{script}",
                    script.len()
                );
            }
        });
        format!("http://{address}/proxy.pac")
    }

    const PAC: &str = "function FindProxyForURL(url, host) { if (host == 'truc-tiep.example.test') return 'DIRECT'; return 'PROXY pac.example.test:3128'; }";

    #[test]
    fn windows_runs_the_pac_file() {
        let pac_url = serve_pac(PAC);
        let through = Windows.pac(&pac_url, &Url::parse("https://bgrc.example.test/api").unwrap()).unwrap();
        match &through[0] {
            Route::Proxy(hop) => assert_eq!((hop.host.as_str(), hop.port), ("pac.example.test", 3128)),
            Route::Direct => panic!("mong đợi đi qua proxy: {through:?}"),
        }
        let direct = Windows.pac(&pac_url, &Url::parse("https://truc-tiep.example.test/").unwrap()).unwrap();
        assert_eq!(direct, vec![Route::Direct]);
    }

    #[test]
    fn a_missing_pac_file_is_an_error_not_a_direct_connection() {
        let error = Windows.pac("http://127.0.0.1:1/proxy.pac", &Url::parse("https://bgrc.example.test/").unwrap()).unwrap_err();
        assert_eq!(error.code, "PROXY_PAC_FAILED");
    }

    #[test]
    fn reading_the_windows_settings_does_not_fail() {
        // Kết quả tùy máy; chỉ cần đọc được mà không dừng chương trình.
        let _ = Windows.proxy();
    }
}
