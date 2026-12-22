import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EvidenceLoadError, describeEvidenceFailure, evidenceNetworkFailure } from '../../src/lib/evidence-errors';
import { readServerSource } from './server-source';

describe('lý do không xem được bằng chứng', () => {
  it('kho tệp chưa kết nối nói rõ là việc của quản trị viên', () => {
    const failure = describeEvidenceFailure(503, 'GOOGLE_DRIVE_ADAPTER_NOT_READY');
    expect(failure.message).toContain('Kho lưu tệp chưa kết nối');
    expect(failure.hint).toContain('quản trị viên');
  });

  it('mọi mã 503 của kho Google Drive và cấu hình kho đều cùng một câu', () => {
    const codes = ['GOOGLE_OAUTH_NOT_CONFIGURED', 'GOOGLE_DRIVE_AUTH_FAILED', 'GOOGLE_API_UNAVAILABLE', 'EVIDENCE_STORAGE_MODE_INVALID'];
    const messages = new Set(codes.map(code => describeEvidenceFailure(503, code).message));
    expect(messages.size).toBe(1);
  });

  it('không có quyền thì không đổ lỗi cho kho tệp', () => {
    expect(describeEvidenceFailure(403).message).toBe('Bạn không có quyền xem tệp này.');
    expect(describeEvidenceFailure(401).message).toContain('hết hạn');
  });

  it('phân biệt tệp đã thu hồi với kho không có nội dung', () => {
    expect(describeEvidenceFailure(404, 'EVIDENCE_NOT_FOUND').message).toContain('thu hồi');
    expect(describeEvidenceFailure(404, 'EVIDENCE_CONTENT_NOT_FOUND').message).toContain('kho lưu trữ không có nội dung');
  });

  it('tệp sai checksum bị chặn với lý do riêng, bất kể mã trạng thái', () => {
    for (const status of [409, 422, 500]) {
      expect(describeEvidenceFailure(status, 'EVIDENCE_CHECKSUM_MISMATCH').message).toContain('không còn khớp');
    }
  });

  it('lỗi lạ giữ câu chung cũ và thêm gợi ý theo loại lỗi', () => {
    expect(describeEvidenceFailure(500).message).toBe('Không thể tải bản xem trước của bằng chứng.');
    expect(describeEvidenceFailure(500).hint).toContain('Thử lại sau');
    expect(describeEvidenceFailure(400).hint).toContain('Tải lại trang');
  });

  it('503 không thuộc kho tệp không bị gán nhầm cho Google Drive', () => {
    expect(describeEvidenceFailure(503, 'DATABASE_UNAVAILABLE').message).not.toContain('Kho lưu tệp');
  });

  it('lỗi mạng và lớp lỗi mang theo dòng gợi ý', () => {
    expect(evidenceNetworkFailure.message).toContain('Không kết nối được máy chủ');
    const error = new EvidenceLoadError(evidenceNetworkFailure);
    expect(error.failure.hint).toBe(evidenceNetworkFailure.hint);
    expect(error.message).toBe(evidenceNetworkFailure.message);
  });

  it('chữ không dùng dấu gạch dài hay ngoặc cong', () => {
    const all = [describeEvidenceFailure(503, 'GOOGLE_X'), describeEvidenceFailure(403), describeEvidenceFailure(404), describeEvidenceFailure(500), evidenceNetworkFailure];
    for (const failure of all) expect(`${failure.message}${failure.hint}`).not.toMatch(/[\u2014\u2013\u201c\u201d\u2018\u2019]/);
  });

  it('các mã lỗi giao diện đang đọc vẫn còn ở máy chủ', () => {
    const server = [readServerSource(), ...['server/src/adapters/google-drive.ts', 'server/src/adapters/apps-script-drive.ts']
      .map(file => readFileSync(file, 'utf8'))].join('\n');
    const codes = ['GOOGLE_DRIVE_ADAPTER_NOT_READY', 'EVIDENCE_STORAGE_MODE_INVALID', 'EVIDENCE_NOT_FOUND', 'EVIDENCE_CONTENT_NOT_FOUND', 'EVIDENCE_CHECKSUM_MISMATCH', 'EVIDENCE_SIGNATURE_INVALID'];
    for (const code of codes) expect(server, `Máy chủ không còn mã ${code}, giao diện sẽ rơi về câu chung`).toContain(`'${code}'`);
  });
});
