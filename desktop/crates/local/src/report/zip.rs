//! Gói zip vừa đủ cho tệp Excel: mỗi phần nén DEFLATE, không có mục thư mục, không mã hóa.

use std::io::{self, Write};

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};

/// Ngày 01/01/1980, mốc đầu của định dạng ngày trong zip. Excel không dùng tới.
const DOS_DATE: u16 = 0x21;
/// Tên phần viết bằng UTF-8.
const UTF8: u16 = 0x0800;
const DEFLATE: u16 = 8;

fn put16(out: &mut Vec<u8>, values: &[u16]) {
    values.iter().for_each(|value| out.extend_from_slice(&value.to_le_bytes()));
}

fn put32(out: &mut Vec<u8>, values: &[usize]) -> io::Result<()> {
    for value in values {
        let value = u32::try_from(*value).map_err(|_| io::Error::other("tệp xuất quá lớn"))?;
        out.extend_from_slice(&value.to_le_bytes());
    }
    Ok(())
}

pub fn pack(parts: &[(String, String)]) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut index = Vec::new();
    for (name, content) in parts {
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::new(6));
        encoder.write_all(content.as_bytes())?;
        let packed = encoder.finish()?;
        let mut crc = Crc::new();
        crc.update(content.as_bytes());
        let offset = out.len();
        let sizes = [crc.sum() as usize, packed.len(), content.len()];
        let name_length = name.len() as u16;

        put32(&mut out, &[0x0403_4b50])?;
        put16(&mut out, &[20, UTF8, DEFLATE, 0, DOS_DATE]);
        put32(&mut out, &sizes)?;
        put16(&mut out, &[name_length, 0]);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&packed);

        put32(&mut index, &[0x0201_4b50])?;
        put16(&mut index, &[20, 20, UTF8, DEFLATE, 0, DOS_DATE]);
        put32(&mut index, &sizes)?;
        put16(&mut index, &[name_length, 0, 0, 0, 0]);
        put32(&mut index, &[0, offset])?;
        index.extend_from_slice(name.as_bytes());
    }
    let (start, size, count) = (out.len(), index.len(), parts.len() as u16);
    out.append(&mut index);
    put32(&mut out, &[0x0605_4b50])?;
    put16(&mut out, &[0, 0, count, count]);
    put32(&mut out, &[size, start])?;
    put16(&mut out, &[0]);
    Ok(out)
}
