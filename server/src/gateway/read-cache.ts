import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Bộ nhớ đệm đọc ngoại tuyến của cổng nội bộ. Khi mất mạng hoặc bản web ngừng trả lời, màn hình vẫn mở được
 * bằng dữ liệu của lần xem gần nhất, kèm dòng báo "đang xem bản đã lưu".
 *
 * Khóa mã hóa suy ra từ mã phiên đăng nhập. Mã phiên chỉ nằm trong cookie của trình duyệt, không nằm ở đĩa,
 * nên lấy trộm thư mục đệm không đọc được gì. Đăng xuất hay đăng nhập lại (mã phiên mới) thì bản cũ không
 * mở được nữa và bị xóa.
 */

/** Chỉ các màn đọc dữ liệu; không đệm quản trị, xác thực, tệp bằng chứng hay nháp. */
const CACHEABLE_PATH = /^\/api\/v1\/(?:me|bootstrap|campaigns|org-units\/branches|channels\/active|workspace\/my-work|findings(?:\/[^/]+)?|customers\/[^/]+\/case|dashboards\/summary|reports\/(?:summary|definitions|catalog|dashboards))$/;

export function isCacheableRead(method: string | undefined, pathname: string): boolean {
  return (method ?? 'GET') === 'GET' && CACHEABLE_PATH.test(pathname);
}

export interface CachedResponse {
  status: number;
  contentType: string;
  body: Buffer;
  storedAt: string;
}

export interface ReadCacheOptions {
  dir: string;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  /** Quá thời hạn này thì bỏ. Mặc định 8 giờ, bằng đời một phiên đăng nhập. */
  ttlMs?: number;
  now?: () => number;
}

interface Keys { bucket: string; encryption: Buffer; naming: Buffer }

function deriveKeys(sessionToken: string): Keys {
  const secret = Buffer.from(sessionToken, 'utf8');
  const salt = Buffer.from('audit-bgs-gateway-read-cache-v1');
  const expand = (info: string) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, 32));
  return {
    bucket: crypto.createHash('sha256').update(secret).digest('hex').slice(0, 24),
    encryption: expand('aes-256-gcm'),
    naming: expand('file-names'),
  };
}

export class ReadCache {
  private readonly maxEntryBytes: number;
  private readonly maxTotalBytes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly dir: string;

  public constructor(options: ReadCacheOptions) {
    this.dir = path.resolve(options.dir);
    this.maxEntryBytes = options.maxEntryBytes ?? 2 * 1024 * 1024;
    this.maxTotalBytes = options.maxTotalBytes ?? 50 * 1024 * 1024;
    this.ttlMs = options.ttlMs ?? 8 * 60 * 60 * 1_000;
    this.now = options.now ?? Date.now;
  }

  public get entryLimit(): number { return this.maxEntryBytes; }

  private fileFor(keys: Keys, requestKey: string): string {
    const name = crypto.createHmac('sha256', keys.naming).update(requestKey).digest('hex');
    return path.join(this.dir, keys.bucket, `${name}.bin`);
  }

  public async get(sessionToken: string, requestKey: string): Promise<CachedResponse | null> {
    const keys = deriveKeys(sessionToken);
    const file = this.fileFor(keys, requestKey);
    try {
      const blob = await fs.promises.readFile(file);
      if (blob.length < 29) return null;
      const decipher = crypto.createDecipheriv('aes-256-gcm', keys.encryption, blob.subarray(0, 12));
      decipher.setAAD(Buffer.from(requestKey));
      decipher.setAuthTag(blob.subarray(12, 28));
      const plain = Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
      const stored = JSON.parse(plain.toString('utf8')) as { status: number; contentType: string; body: string; storedAt: string };
      if (this.now() - Date.parse(stored.storedAt) > this.ttlMs) {
        await fs.promises.rm(file, { force: true });
        return null;
      }
      return { status: stored.status, contentType: stored.contentType, body: Buffer.from(stored.body, 'base64'), storedAt: stored.storedAt };
    } catch {
      // Không có, hỏng hoặc khóa không khớp (phiên khác): coi như chưa có bản đã lưu.
      return null;
    }
  }

  public async put(sessionToken: string, requestKey: string, response: { status: number; contentType: string; body: Buffer }): Promise<void> {
    if (response.body.length > this.maxEntryBytes) return;
    const keys = deriveKeys(sessionToken);
    const file = this.fileFor(keys, requestKey);
    const plain = Buffer.from(JSON.stringify({
      status: response.status,
      contentType: response.contentType,
      body: response.body.toString('base64'),
      storedAt: new Date(this.now()).toISOString(),
    }), 'utf8');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keys.encryption, iv);
    cipher.setAAD(Buffer.from(requestKey));
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporary, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { mode: 0o600 });
    await fs.promises.rename(temporary, file);
    // Giờ sửa tệp theo đồng hồ của bộ đệm, để thứ tự "cũ nhất" không phụ thuộc độ phân giải của hệ tệp.
    const stamp = new Date(this.now());
    await fs.promises.utimes(file, stamp, stamp);
    await this.enforceLimits();
  }

  /** Đăng xuất: xóa toàn bộ bản đã lưu của phiên này. */
  public async dropSession(sessionToken: string): Promise<void> {
    await fs.promises.rm(path.join(this.dir, deriveKeys(sessionToken).bucket), { recursive: true, force: true });
  }

  /** Bỏ mọi phiên khác phiên đang dùng: đăng nhập lại (mã phiên mới) thì bản của phiên cũ không còn đọc được. */
  public async dropOtherSessions(currentToken: string): Promise<void> {
    const keep = deriveKeys(currentToken).bucket;
    for (const bucket of await this.buckets()) if (bucket !== keep) await fs.promises.rm(path.join(this.dir, bucket), { recursive: true, force: true });
  }

  /** Dọn bản quá hạn. Gọi lúc khởi động. */
  public async sweep(): Promise<void> {
    for (const file of await this.files()) if (this.now() - file.mtimeMs > this.ttlMs) await fs.promises.rm(file.path, { force: true });
    await this.removeEmptyBuckets();
  }

  private async buckets(): Promise<string[]> {
    try {
      return (await fs.promises.readdir(this.dir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
    } catch {
      return [];
    }
  }

  private async files(): Promise<Array<{ path: string; size: number; mtimeMs: number }>> {
    const found: Array<{ path: string; size: number; mtimeMs: number }> = [];
    for (const bucket of await this.buckets()) {
      const folder = path.join(this.dir, bucket);
      for (const name of await fs.promises.readdir(folder).catch(() => [] as string[])) {
        if (!name.endsWith('.bin')) continue;
        const stat = await fs.promises.stat(path.join(folder, name)).catch(() => null);
        if (stat) found.push({ path: path.join(folder, name), size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    return found;
  }

  private async removeEmptyBuckets(): Promise<void> {
    for (const bucket of await this.buckets()) {
      const folder = path.join(this.dir, bucket);
      if ((await fs.promises.readdir(folder).catch(() => ['x'])).length === 0) await fs.promises.rm(folder, { recursive: true, force: true });
    }
  }

  private async enforceLimits(): Promise<void> {
    const files = await this.files();
    let total = files.reduce((sum, file) => sum + file.size, 0);
    if (total <= this.maxTotalBytes) return;
    for (const file of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= this.maxTotalBytes) break;
      await fs.promises.rm(file.path, { force: true });
      total -= file.size;
    }
  }
}

/** Mã phiên trong cookie của yêu cầu, hoặc undefined nếu chưa đăng nhập. */
export function sessionTokenFromCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === 'audit_bgs_session') {
      const value = part.slice(separator + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}
