//! Đường nối từ ứng dụng trên máy tới bản web: quy tắc proxy, cấu hình và phần chuyển tiếp.
#![forbid(unsafe_code)]

pub mod app;
pub mod config;
pub mod forward;
pub mod jar;
pub mod rules;
