//! Đọc gói zip của DOCX và XLSX: mục lục ở cuối tệp, mỗi mục để nguyên hoặc nén DEFLATE.
//! Gói mã hóa, gói ZIP64 và kiểu nén khác coi như tệp hỏng.

use std::io::Read;

use flate2::read::DeflateDecoder;

pub struct Entry {
    name: String,
    method: u16,
    at: usize,
    pub packed: u64,
    pub size: u64,
}

impl Entry {
    pub fn is_folder(&self) -> bool {
        self.name.ends_with('/')
    }
}

pub struct Archive<'a> {
    bytes: &'a [u8],
    pub entries: Vec<Entry>,
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    bytes.get(at..at.checked_add(2)?).map(|part| u16::from_le_bytes([part[0], part[1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes.get(at..at.checked_add(4)?).map(|part| u32::from_le_bytes([part[0], part[1], part[2], part[3]]))
}

impl<'a> Archive<'a> {
    pub fn open(bytes: &'a [u8]) -> Option<Self> {
        // Bản ghi cuối dài 22 byte, sau nó chỉ có thể là chú thích tối đa 65535 byte.
        let last = bytes.len().checked_sub(22)?;
        let end = (last.saturating_sub(65_535)..=last).rev().find(|&at| u32_at(bytes, at) == Some(0x0605_4b50))?;
        let count = u16_at(bytes, end + 10)?;
        let mut at = u32_at(bytes, end + 16)? as usize;
        let mut entries = Vec::new();
        for _ in 0..count {
            if u32_at(bytes, at)? != 0x0201_4b50 || u16_at(bytes, at + 8)? & 1 != 0 {
                return None;
            }
            let (packed, size) = (u32_at(bytes, at + 20)?, u32_at(bytes, at + 24)?);
            let name_length = u16_at(bytes, at + 28)? as usize;
            let skipped = u16_at(bytes, at + 30)? as usize + u16_at(bytes, at + 32)? as usize;
            let local = u32_at(bytes, at + 42)?;
            if [packed, size, local].contains(&u32::MAX) {
                return None;
            }
            let name = String::from_utf8_lossy(bytes.get(at + 46..at + 46 + name_length)?).into_owned();
            entries.push(Entry { name, method: u16_at(bytes, at + 10)?, at: local as usize, packed: u64::from(packed), size: u64::from(size) });
            at += 46 + name_length + skipped;
        }
        Some(Self { bytes, entries })
    }

    /// `None` khi gói không có mục này, `Some(None)` khi mục hỏng. Chỉ gọi sau khi đã kiểm giới hạn kích thước.
    pub fn read(&self, name: &str) -> Option<Option<Vec<u8>>> {
        let entry = self.entries.iter().rev().find(|entry| entry.name == name)?;
        Some(self.content(entry))
    }

    fn content(&self, entry: &Entry) -> Option<Vec<u8>> {
        if u32_at(self.bytes, entry.at)? != 0x0403_4b50 {
            return None;
        }
        let start = entry.at + 30 + u16_at(self.bytes, entry.at + 26)? as usize + u16_at(self.bytes, entry.at + 28)? as usize;
        let packed = self.bytes.get(start..start.checked_add(entry.packed as usize)?)?;
        let content = match entry.method {
            0 => packed.to_vec(),
            8 => {
                let mut content = Vec::new();
                DeflateDecoder::new(packed).take(entry.size + 1).read_to_end(&mut content).ok()?;
                content
            }
            _ => return None,
        };
        (content.len() as u64 == entry.size).then_some(content)
    }
}
