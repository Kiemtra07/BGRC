//! Báo cáo trên máy phải giống web từng ô. Tệp chuẩn do `tests/contract/local-report-parity.test.ts`
//! sinh: cùng bản chụp, cùng yêu cầu, rồi so danh mục, kết quả chạy, xem chi tiết, CSV, HTML và từng
//! phần XML của tệp Excel.
#![cfg(windows)]

use std::collections::BTreeMap;
use std::io::Read;

use local::query::Snapshot;
use local::report::{self, Collate};
use percent_encoding::percent_decode_str;
use serde_json::{json, Value};

/// Giờ trong tệp chuẩn: 2026-06-15T03:00:00.000Z.
const NOW: u64 = 1_781_492_400;

/// Đọc lại gói zip từ mục lục cuối tệp, không dùng mã ghi của ứng dụng.
fn unzip(bytes: &[u8]) -> BTreeMap<String, String> {
    let word = |at: usize| u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap()) as usize;
    let long = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    let end = bytes.len() - 22;
    assert_eq!(long(end), 0x0605_4b50, "thiếu bản ghi cuối gói zip");
    let mut at = long(end + 16);
    let mut parts = BTreeMap::new();
    for _ in 0..word(end + 10) {
        assert_eq!(long(at), 0x0201_4b50);
        let (method, packed, size, name_length) = (word(at + 10), long(at + 20), long(at + 24), word(at + 28));
        let name = String::from_utf8(bytes[at + 46..at + 46 + name_length].to_vec()).unwrap();
        let local = long(at + 42);
        assert_eq!(long(local), 0x0403_4b50);
        let start = local + 30 + word(local + 26) + word(local + 28);
        let data = &bytes[start..start + packed];
        let mut plain = Vec::new();
        match method {
            8 => drop(flate2::read::DeflateDecoder::new(data).read_to_end(&mut plain).unwrap()),
            _ => plain.extend_from_slice(data),
        }
        assert_eq!(plain.len(), size, "{name}: sai kích thước");
        let mut check = flate2::Crc::new();
        check.update(&plain);
        assert_eq!(check.sum() as usize, long(at + 16), "{name}: sai mã kiểm");
        parts.insert(name, String::from_utf8(plain).unwrap());
        at += 46 + name_length + word(at + 30) + word(at + 32);
    }
    parts
}

/// Chỗ lệch đầu tiên của hai chuỗi, kèm một đoạn quanh đó.
fn first_difference(ours: &str, web: &str) -> String {
    let at = ours.chars().zip(web.chars()).take_while(|(a, b)| a == b).count();
    let around = |text: &str| text.chars().skip(at.saturating_sub(60)).take(160).collect::<String>();
    format!("lệch ở ký tự {at}\n    máy: {}\n    web: {}", around(ours), around(web))
}

fn file_name(headers: &[(String, String)]) -> (String, String) {
    let find = |wanted: &str| headers.iter().find(|(name, _)| name == wanted).map(|(_, value)| value.clone()).unwrap_or_default();
    let disposition = find("content-disposition");
    let encoded = disposition.split("filename*=UTF-8''").nth(1).unwrap_or_default();
    (find("content-type"), percent_decode_str(encoded).decode_utf8_lossy().into_owned())
}

#[test]
fn local_reports_match_the_web() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/so-sanh-bao-cao.json")).unwrap();
    let collate: Collate = winsys::vietnamese().expect("Windows phải có ICU tiếng Việt");
    let accounts = fixture["accounts"].as_array().unwrap();
    assert_eq!(accounts.len(), 3);
    let mut differences = Vec::new();
    for account in accounts {
        let user = account["user"].as_str().unwrap();
        let pages: Vec<Vec<u8>> = account["pages"].as_array().unwrap().iter().map(|page| serde_json::to_vec(page).unwrap()).collect();
        let snapshot = Snapshot::from_pages(&pages).unwrap();
        for case in account["cases"].as_array().unwrap() {
            let method = case["method"].as_str().unwrap();
            let path = case["path"].as_str().unwrap();
            let body = case.get("body").map(|body| serde_json::to_vec(body).unwrap()).unwrap_or_default();
            let label = format!("{user} {method} {path} {}", case.get("body").map(Value::to_string).unwrap_or_default());
            let label: String = label.chars().take(420).collect();
            let Some(answer) = report::answer(&snapshot, &collate, method, path, &body, NOW, None) else {
                differences.push(format!("{label}: không trả lời được"));
                continue;
            };
            let response = answer.response;
            let status = case["status"].as_u64().unwrap() as u16;
            let web = &case["answer"];
            if response.status != status {
                differences.push(format!("{label}: máy {} {}\n    web {status}", response.status, String::from_utf8_lossy(&response.body).chars().take(300).collect::<String>()));
                continue;
            }
            if status >= 400 {
                let ours: Value = serde_json::from_slice(&response.body).unwrap();
                for part in ["code", "title", "detail"] {
                    if ours[part] != web[part] {
                        differences.push(format!("{label}: {part} máy {} web {}", ours[part], web[part]));
                    }
                }
                continue;
            }
            if web.get("fileName").is_none() {
                let ours: Value = serde_json::from_slice(&response.body).unwrap();
                if &ours != web {
                    differences.push(format!("{label}: {}", first_difference(&ours.to_string(), &web.to_string())));
                }
                continue;
            }
            let (content_type, name) = file_name(&response.headers);
            if json!(content_type) != web["type"] || json!(name) != web["fileName"] {
                differences.push(format!("{label}: tên tệp máy {name} ({content_type}), web {} ({})", web["fileName"], web["type"]));
            }
            if let Some(text) = web["text"].as_str() {
                let ours = String::from_utf8(response.body).unwrap();
                if ours != text {
                    differences.push(format!("{label}: {}", first_difference(&ours, text)));
                }
                continue;
            }
            let ours = unzip(&response.body);
            let parts = web["parts"].as_object().unwrap();
            if ours.keys().ne(parts.keys().collect::<std::collections::BTreeSet<_>>()) {
                differences.push(format!("{label}: các phần máy {:?}, web {:?}", ours.keys().collect::<Vec<_>>(), parts.keys().collect::<Vec<_>>()));
            }
            for (part, content) in &ours {
                if let Some(expected) = parts.get(part).and_then(Value::as_str) {
                    if content != expected {
                        differences.push(format!("{label} {part}: {}", first_difference(content, expected)));
                    }
                }
            }
        }
    }
    let shown: Vec<String> = differences.iter().take(6).map(|line| line.chars().take(900).collect()).collect();
    assert!(differences.is_empty(), "{} chỗ lệch\n{}", differences.len(), shown.join("\n"));
}
