//! Kho mã hóa trên máy, mỗi tài khoản một thư mục. Khóa dữ liệu do `KeyGuard` giữ (trên Windows là DPAPI).
//! Mỗi tệp là một số dùng một lần (12 byte) rồi tới bản mã AES-256-GCM, gắn với đúng tên của nó.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};

use crate::password::hex;

/// Bọc và mở khóa dữ liệu bằng khóa của người đang dùng máy.
pub trait KeyGuard: Send + Sync {
    fn protect(&self, plain: &[u8]) -> io::Result<Vec<u8>>;
    fn unprotect(&self, sealed: &[u8]) -> io::Result<Vec<u8>>;
}

const KEY_FILE: &str = "khoa";

pub struct Vault {
    dir: PathBuf,
    key: LessSafeKey,
    /// `true` sau khi xóa. Mọi lần ghi và xóa đi qua khóa này nên không ghi lại vào kho đã xóa.
    closed: Mutex<bool>,
}

impl Vault {
    /// Mở kho của một tài khoản, tạo khóa mới khi chưa có.
    pub fn open(root: &Path, account: &str, guard: &dyn KeyGuard) -> io::Result<Self> {
        let dir = folder(root, account);
        fs::create_dir_all(&dir)?;
        let key_file = dir.join(KEY_FILE);
        let raw = match fs::read(&key_file) {
            Ok(sealed) => guard.unprotect(&sealed)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let mut raw = vec![0u8; 32];
                random(&mut raw)?;
                replace(&key_file, &guard.protect(&raw)?)?;
                raw
            }
            Err(error) => return Err(error),
        };
        let key = UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| broken())?;
        Ok(Self { dir, key: LessSafeKey::new(key), closed: Mutex::new(false) })
    }

    /// Có kho nào trên máy không.
    pub fn any(root: &Path) -> bool {
        fs::read_dir(root).is_ok_and(|entries| entries.flatten().any(|entry| entry.path().join(KEY_FILE).is_file()))
    }

    pub fn exists(root: &Path, account: &str) -> bool {
        folder(root, account).join(KEY_FILE).is_file()
    }

    pub fn remove(root: &Path, account: &str) -> io::Result<()> {
        remove_folder(&folder(root, account))
    }

    pub fn write(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        let closed = self.lock();
        self.write_open(&closed, name, bytes)
    }

    /// Đọc rồi ghi lại một mục mà không để lần ghi khác chen giữa. Mục chưa có thì không làm gì.
    pub fn change(&self, name: &str, change: impl FnOnce(Vec<u8>) -> Option<Vec<u8>>) -> io::Result<()> {
        let closed = self.lock();
        match self.read(name)?.and_then(change) {
            Some(bytes) => self.write_open(&closed, name, &bytes),
            None => Ok(()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, bool> {
        self.closed.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write_open(&self, closed: &bool, name: &str, bytes: &[u8]) -> io::Result<()> {
        if *closed {
            return Err(io::Error::new(io::ErrorKind::NotFound, "kho đã xóa"));
        }
        let mut nonce = [0u8; NONCE_LEN];
        random(&mut nonce)?;
        let mut sealed = bytes.to_vec();
        self.key
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(name.as_bytes()), &mut sealed)
            .map_err(|_| broken())?;
        let mut content = nonce.to_vec();
        content.append(&mut sealed);
        replace(&self.file(name), &content)
    }

    /// `None` khi chưa ghi. Sai khóa hoặc tệp bị đổi thì trả lỗi.
    pub fn read(&self, name: &str) -> io::Result<Option<Vec<u8>>> {
        let content = match fs::read(self.file(name)) {
            Ok(content) => content,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let (nonce, sealed) = content.split_at_checked(NONCE_LEN).ok_or_else(broken)?;
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| broken())?;
        let mut sealed = sealed.to_vec();
        let length = self.key.open_in_place(nonce, Aad::from(name.as_bytes()), &mut sealed).map_err(|_| broken())?.len();
        sealed.truncate(length);
        Ok(Some(sealed))
    }

    /// Bỏ một mục. Mục không có thì thôi.
    pub fn delete(&self, name: &str) -> io::Result<()> {
        let closed = self.lock();
        match fs::remove_file(self.file(name)) {
            Err(error) if !*closed && error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    pub fn destroy(&self) -> io::Result<()> {
        let mut closed = self.lock();
        *closed = true;
        remove_folder(&self.dir)
    }

    /// Tên tệp là dấu băm, nên nhìn vào thư mục không biết trong đó có gì.
    fn file(&self, name: &str) -> PathBuf {
        self.dir.join(short_hash(name))
    }
}

fn folder(root: &Path, account: &str) -> PathBuf {
    root.join(short_hash(&account.trim().to_lowercase()))
}

fn short_hash(text: &str) -> String {
    hex(&digest(&SHA256, text.as_bytes()).as_ref()[..16])
}

fn random(bytes: &mut [u8]) -> io::Result<()> {
    SystemRandom::new().fill(bytes).map_err(|_| io::Error::other("không lấy được số ngẫu nhiên"))
}

fn broken() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "không giải mã được dữ liệu trên máy")
}

/// Ghi ra tệp tạm rồi đổi tên, nên tắt máy giữa chừng vẫn còn bản cũ nguyên vẹn.
fn replace(path: &Path, content: &[u8]) -> io::Result<()> {
    let draft = path.with_extension("tam");
    fs::write(&draft, content)?;
    fs::rename(&draft, path)
}

fn remove_folder(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Khóa giả: đảo bit theo một byte, đủ để phân biệt hai người dùng máy.
    pub(crate) struct FakeGuard(pub u8);

    impl KeyGuard for FakeGuard {
        fn protect(&self, plain: &[u8]) -> io::Result<Vec<u8>> {
            Ok(plain.iter().map(|byte| byte ^ self.0).collect())
        }
        fn unprotect(&self, sealed: &[u8]) -> io::Result<Vec<u8>> {
            self.protect(sealed)
        }
    }

    const ACCOUNT: &str = "Can.Bo@ngan-hang.vn";
    const SECRET: &str = "Khách hàng Đặng Gia nợ 1.234 triệu";

    /// Mọi tên và nội dung tệp dưới `dir`, gộp lại để tìm chuỗi lộ.
    pub(crate) fn everything_on_disk(dir: &Path) -> String {
        let mut all = String::new();
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            all.push_str(&entry.file_name().to_string_lossy());
            if entry.path().is_dir() {
                all.push_str(&everything_on_disk(&entry.path()));
            } else {
                all.push_str(&String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap()));
            }
        }
        all
    }

    #[test]
    fn what_was_written_reads_back_but_is_not_readable_on_disk() {
        let root = tempfile::tempdir().unwrap();
        assert!(!Vault::any(root.path()));
        let vault = Vault::open(root.path(), ACCOUNT, &FakeGuard(7)).unwrap();
        assert_eq!(vault.read("ban-chup").unwrap(), None);
        vault.write("ban-chup", b"cu").unwrap();
        vault.write("ban-chup", SECRET.as_bytes()).unwrap();
        // Mở lại bằng cùng khóa, tên viết hoa thường khác nhau vẫn là một tài khoản.
        let again = Vault::open(root.path(), " can.bo@NGAN-HANG.vn ", &FakeGuard(7)).unwrap();
        assert_eq!(again.read("ban-chup").unwrap().as_deref(), Some(SECRET.as_bytes()));
        assert!(Vault::any(root.path()) && Vault::exists(root.path(), ACCOUNT));
        assert!(!Vault::exists(root.path(), "nguoi-khac"));
        let disk = everything_on_disk(root.path()).to_lowercase();
        for leaked in ["đặng gia", "can.bo", "ngan-hang", "ban-chup"] {
            assert!(!disk.contains(leaked), "lộ {leaked}");
        }
    }

    #[test]
    fn another_key_or_a_changed_file_cannot_be_read() {
        let root = tempfile::tempdir().unwrap();
        let vault = Vault::open(root.path(), ACCOUNT, &FakeGuard(7)).unwrap();
        vault.write("a", SECRET.as_bytes()).unwrap();
        vault.write("b", b"khac").unwrap();
        let other = Vault::open(root.path(), ACCOUNT, &FakeGuard(8)).unwrap();
        assert!(other.read("a").is_err());

        // Đổi chỗ hai tệp đã mã hóa cũng không qua được.
        let folder = std::fs::read_dir(root.path()).unwrap().flatten().next().unwrap().path();
        let mut files: Vec<_> = std::fs::read_dir(&folder).unwrap().flatten().map(|entry| entry.path()).filter(|path| path.file_name().unwrap() != "khoa").collect();
        files.sort();
        assert_eq!(files.len(), 2);
        let (first, second) = (std::fs::read(&files[0]).unwrap(), std::fs::read(&files[1]).unwrap());
        std::fs::write(&files[0], second).unwrap();
        std::fs::write(&files[1], first).unwrap();
        assert!(vault.read("a").is_err() && vault.read("b").is_err());
    }

    #[test]
    fn destroying_leaves_nothing() {
        let root = tempfile::tempdir().unwrap();
        let vault = Vault::open(root.path(), ACCOUNT, &FakeGuard(7)).unwrap();
        vault.write("a", b"x").unwrap();
        vault.destroy().unwrap();
        assert!(!Vault::any(root.path()) && !Vault::exists(root.path(), ACCOUNT));
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
        // Lượt đồng bộ đang dở không được ghi lại vào kho đã xóa.
        assert!(vault.write("a", b"x").is_err());
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
        // Xóa kho không còn cũng không phải lỗi.
        Vault::remove(root.path(), ACCOUNT).unwrap();
    }
}
