-- Chỉ mục cho cách lưu hồ sơ `FINDINGS_STORAGE=records`: mỗi lượt ghi và mỗi lần nạp lại hỏi "những dòng nào
-- đã đổi sau revision X". Không có chỉ mục này câu hỏi đó quét cả bảng; có nó thì chỉ chạm đúng các dòng đổi.
-- Bảng đang được ghi bởi mọi lệnh nghiệp vụ, nên đây là CREATE INDEX thường trên bảng nhỏ so với snapshot.
CREATE INDEX IF NOT EXISTS idx_finding_records_source_revision
  ON finding_records (source_revision);
