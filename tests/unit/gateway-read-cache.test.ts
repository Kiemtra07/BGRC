import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReadCache, isCacheableRead, sessionTokenFromCookie } from '../../server/src/gateway/read-cache';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-cache-'));
const reply = (text: string) => ({ status: 200, contentType: 'application/json; charset=utf-8', body: Buffer.from(text) });
const allFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? allFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

describe('bộ nhớ đệm đọc ngoại tuyến', () => {
  it('lưu rồi đọc lại đúng nội dung của cùng một phiên', async () => {
    const cache = new ReadCache({ dir: tempDir() });
    await cache.put('phien-a', 'GET /api/v1/findings?page=1', reply('{"items":[1,2,3]}'));
    const hit = await cache.get('phien-a', 'GET /api/v1/findings?page=1');
    expect(hit?.body.toString()).toBe('{"items":[1,2,3]}');
    expect(hit?.contentType).toContain('application/json');
    expect(await cache.get('phien-a', 'GET /api/v1/findings?page=2')).toBeNull();
  });

  it('phiên khác không đọc được, kể cả khi biết đúng đường dẫn', async () => {
    const dir = tempDir();
    const cache = new ReadCache({ dir });
    await cache.put('phien-a', 'GET /api/v1/me', reply('{"user":"an"}'));
    expect(await cache.get('phien-b', 'GET /api/v1/me')).toBeNull();
  });

  it('trên đĩa không có chữ rõ: nội dung, đường dẫn và mã phiên đều không lộ', async () => {
    const dir = tempDir();
    const cache = new ReadCache({ dir });
    await cache.put('ma-phien-bi-mat-123', 'GET /api/v1/findings?search=nguyen', reply('{"khachHang":"Công ty Cà Phê Tây Nguyên Xanh"}'));
    const files = allFiles(dir);
    expect(files).toHaveLength(1);
    const disk = fs.readFileSync(files[0]);
    expect(disk.includes(Buffer.from('Cà Phê'))).toBe(false);
    expect(disk.includes(Buffer.from('khachHang'))).toBe(false);
    expect(files[0]).not.toContain('findings');
    expect(files[0]).not.toContain('ma-phien-bi-mat-123');
  });

  it('tệp bị sửa thì không đọc được, thay vì trả nội dung giả', async () => {
    const dir = tempDir();
    const cache = new ReadCache({ dir });
    await cache.put('phien-a', 'GET /api/v1/me', reply('{"user":"an"}'));
    const [file] = allFiles(dir);
    const blob = fs.readFileSync(file);
    blob[blob.length - 1] ^= 0xff;
    fs.writeFileSync(file, blob);
    expect(await cache.get('phien-a', 'GET /api/v1/me')).toBeNull();
  });

  it('quá hạn thì bỏ và xóa tệp', async () => {
    const dir = tempDir();
    let clock = Date.parse('2026-12-19T08:00:00.000Z');
    const cache = new ReadCache({ dir, ttlMs: 60_000, now: () => clock });
    await cache.put('phien-a', 'GET /api/v1/me', reply('{}'));
    clock += 59_000;
    expect(await cache.get('phien-a', 'GET /api/v1/me')).not.toBeNull();
    clock += 2_000;
    expect(await cache.get('phien-a', 'GET /api/v1/me')).toBeNull();
    expect(allFiles(dir)).toHaveLength(0);
  });

  it('đăng xuất xóa bản của phiên đó; đăng nhập mới xóa bản của các phiên khác', async () => {
    const dir = tempDir();
    const cache = new ReadCache({ dir });
    await cache.put('phien-a', 'GET /api/v1/me', reply('a'));
    await cache.put('phien-b', 'GET /api/v1/me', reply('b'));
    await cache.dropSession('phien-a');
    expect(await cache.get('phien-a', 'GET /api/v1/me')).toBeNull();
    expect(await cache.get('phien-b', 'GET /api/v1/me')).not.toBeNull();
    await cache.put('phien-c', 'GET /api/v1/me', reply('c'));
    await cache.dropOtherSessions('phien-c');
    expect(await cache.get('phien-b', 'GET /api/v1/me')).toBeNull();
    expect(await cache.get('phien-c', 'GET /api/v1/me')).not.toBeNull();
  });

  it('không lưu phản hồi quá lớn', async () => {
    const dir = tempDir();
    const cache = new ReadCache({ dir, maxEntryBytes: 100 });
    await cache.put('phien-a', 'GET /api/v1/findings', reply('x'.repeat(101)));
    expect(allFiles(dir)).toHaveLength(0);
  });

  it('vượt tổng dung lượng thì bỏ bản cũ nhất trước', async () => {
    const dir = tempDir();
    let clock = Date.parse('2026-12-19T08:00:00.000Z');
    const cache = new ReadCache({ dir, maxTotalBytes: 1_200, now: () => clock });
    for (const name of ['mot', 'hai', 'ba']) {
      await cache.put('phien-a', `GET /api/v1/findings/${name}`, reply(name.repeat(200)));
      clock += 1_000;
    }
    const remaining = allFiles(dir).reduce((sum, file) => sum + fs.statSync(file).size, 0);
    expect(remaining).toBeLessThanOrEqual(1_200);
    expect(await cache.get('phien-a', 'GET /api/v1/findings/ba')).not.toBeNull();
  });

  it('dọn bản quá hạn và thư mục rỗng khi khởi động', async () => {
    const dir = tempDir();
    let clock = Date.now();
    const cache = new ReadCache({ dir, ttlMs: 60_000, now: () => clock });
    await cache.put('phien-a', 'GET /api/v1/me', reply('{}'));
    clock += 120_000;
    await cache.sweep();
    expect(fs.readdirSync(dir)).toHaveLength(0);
  });
});

describe('những yêu cầu được phép đệm', () => {
  it('chỉ các lần đọc dữ liệu của màn hình', () => {
    for (const pathname of ['/api/v1/me', '/api/v1/bootstrap', '/api/v1/findings', '/api/v1/findings/find-001', '/api/v1/workspace/my-work', '/api/v1/customers/10482910/case', '/api/v1/reports/summary', '/api/v1/campaigns', '/api/v1/org-units/branches', '/api/v1/channels/active']) {
      expect(isCacheableRead('GET', pathname), pathname).toBe(true);
    }
  });

  it('không đệm xác thực, quản trị, bằng chứng, nháp, nhập liệu hay lệnh ghi', () => {
    for (const pathname of ['/api/v1/auth/login', '/api/v1/admin/users', '/api/v1/admin/audit-events', '/api/v1/evidence/drive_1/content', '/api/v1/findings/find-001/evidence/e1', '/api/v1/findings/find-001/next-approvers', '/api/v1/me/drafts/grid-explanations', '/api/v1/imports/findings', '/api/v1/integrations/google-drive/connect']) {
      expect(isCacheableRead('GET', pathname), pathname).toBe(false);
    }
    expect(isCacheableRead('POST', '/api/v1/findings')).toBe(false);
    expect(isCacheableRead('PUT', '/api/v1/me')).toBe(false);
  });
});

describe('mã phiên trong cookie', () => {
  it('lấy đúng cookie phiên giữa các cookie khác', () => {
    expect(sessionTokenFromCookie('a=1; audit_bgs_session=abc123; audit_bgs_csrf=xyz')).toBe('abc123');
    expect(sessionTokenFromCookie('xaudit_bgs_session=nope')).toBeUndefined();
    expect(sessionTokenFromCookie('audit_bgs_session=')).toBeUndefined();
    expect(sessionTokenFromCookie(undefined)).toBeUndefined();
  });
});
