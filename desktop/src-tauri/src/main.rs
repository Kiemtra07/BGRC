//! AuditBGS chạy trên máy: một cửa sổ WebView2 và địa chỉ riêng `bgs` phục vụ cả giao diện lẫn lời gọi
//! API. Không mở cổng mạng nào.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

mod shell;

fn main() {
    if let Err(error) = shell::run(tauri::generate_context!()) {
        eprintln!("Không khởi động được AuditBGS: {error}");
        std::process::exit(1);
    }
}
