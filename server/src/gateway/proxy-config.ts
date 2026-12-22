import fs from 'node:fs';
import path from 'node:path';
import { ProxySetupError, parseProxyServer, type ProxySettings, type ProxyType } from './proxy-settings';

/**
 * Cấu hình proxy sửa được trên trang cài đặt của bản local. Cấu hình ban đầu lấy từ biến môi trường
 * (`.env` hoặc `cau-hinh.env`); khi người dùng bấm lưu thì ghi vào một tệp JSON riêng và tệp đó được
 * ưu tiên. Mật khẩu chỉ ghi vào tệp khi người dùng chọn, còn lại chỉ giữ trong bộ nhớ.
 */
const MODES: ReadonlyArray<ProxySettings['mode']> = ['none', 'auto', 'system', 'manual', 'pac'];

export interface ProxyChoice {
  settings: ProxySettings;
  rememberPassword: boolean;
  /** Người dùng bỏ mật khẩu: lần khởi động sau cũng không lấy lại mật khẩu trong tệp env. */
  passwordCleared: boolean;
}

export interface ProxyView {
  saved: boolean;
  rememberPassword: boolean;
  hasPassword: boolean;
  settings: Omit<ProxySettings, 'password'>;
}

const invalid = (message: string) => new ProxySetupError('PROXY_FORM_INVALID', message);

function text(body: Record<string, unknown>, name: string, label: string, max: number): string | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalid(`${label} phải là chữ.`);
  if (value.length > max) throw invalid(`${label} quá dài, tối đa ${max} ký tự.`);
  return value.trim() || undefined;
}

function flag(body: Record<string, unknown>, name: string, label: string): boolean | undefined {
  const value = body[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw invalid(`${label} chỉ nhận bật hoặc tắt.`);
  return value;
}

function address(body: Record<string, unknown>, name: string, label: string, fallback: ProxyType): string | undefined {
  const value = text(body, name, label, 300);
  if (value) parseProxyServer(value, fallback);
  return value;
}

/** Đọc và kiểm tra các trường proxy của một thân yêu cầu hoặc tệp đã lưu. Chưa xét tới mật khẩu. */
function parseFields(body: Record<string, unknown>): ProxySettings {
  const mode = MODES.find(item => item === body.mode);
  if (!mode) throw invalid('Chế độ proxy không hợp lệ.');
  const socksVersion = body.socksVersion ?? 5;
  if (socksVersion !== 4 && socksVersion !== 5) throw invalid('Phiên bản SOCKS chỉ nhận 4 hoặc 5.');

  const settings: ProxySettings = {
    mode,
    http: address(body, 'http', 'Proxy HTTP', 'http'),
    https: address(body, 'https', 'Proxy HTTPS', 'http'),
    socks: address(body, 'socks', 'Máy chủ SOCKS', socksVersion === 4 ? 'socks4' : 'socks5'),
    socksVersion,
    socksRemoteDns: flag(body, 'socksRemoteDns', 'Phân giải tên máy qua proxy'),
    useHttpForHttps: flag(body, 'useHttpForHttps', 'Dùng proxy HTTP cho HTTPS'),
    pacUrl: text(body, 'pacUrl', 'Địa chỉ tệp PAC', 2_000),
    noProxy: text(body, 'noProxy', 'Danh sách không dùng proxy', 4_000)?.replace(/[\r\n]+/g, ', '),
    username: text(body, 'username', 'Tên đăng nhập proxy', 200),
  };

  if (mode === 'manual' && !settings.http && !settings.https && !settings.socks) {
    throw invalid('Chế độ proxy tự điền cần ít nhất một địa chỉ proxy (HTTP, HTTPS hoặc SOCKS).');
  }
  if (mode === 'pac' && !settings.pacUrl) throw invalid('Chế độ tệp PAC cần địa chỉ tệp, ví dụ http://wpad.congty.vn/proxy.pac.');
  if (settings.pacUrl && !/^https?:\/\/\S+$/i.test(settings.pacUrl)) throw invalid('Tệp PAC phải ở địa chỉ http hoặc https.');
  return settings;
}

/** Mật khẩu đã nhập chỉ đi kèm đúng các máy chủ proxy lúc nhập, giống cách Firefox gắn mật khẩu với proxy. */
function sameServers(a: ProxySettings, b: ProxySettings): boolean {
  return (['http', 'https', 'socks', 'pacUrl'] as const).every(name => (a[name] ?? '') === (b[name] ?? ''));
}

function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Nội dung cấu hình không đúng dạng.');
  return body as Record<string, unknown>;
}

export class ProxyConfigStore {
  private state: { settings: ProxySettings; saved: boolean; rememberPassword: boolean };

  constructor(private readonly file: string, private readonly base: ProxySettings) {
    this.state = { settings: base, saved: false, rememberPassword: false };
    this.load();
  }

  current(): ProxySettings {
    return this.state.settings;
  }

  view(): ProxyView {
    const { password, ...settings } = this.state.settings;
    return { saved: this.state.saved, rememberPassword: this.state.rememberPassword, hasPassword: Boolean(password), settings };
  }

  /** Đọc thân yêu cầu của trang cài đặt thành cấu hình để lưu hoặc thử, chưa đổi gì. */
  resolve(body: unknown): ProxyChoice {
    const fields = asObject(body);
    const settings = parseFields(fields);
    const rememberPassword = flag(fields, 'rememberPassword', 'Lưu mật khẩu') ?? false;
    const cleared = flag(fields, 'clearPassword', 'Xóa mật khẩu') ?? false;
    const typed = fields.password;
    if (typed !== undefined && typed !== null && (typeof typed !== 'string' || typed.length > 500)) throw invalid('Mật khẩu proxy không hợp lệ.');

    const current = this.state.settings;
    if (settings.username) {
      if (typed) settings.password = typed as string;
      else if (!cleared && settings.username === current.username && sameServers(settings, current)) settings.password = current.password;
    }
    return { settings, rememberPassword, passwordCleared: cleared && !settings.password };
  }

  save(body: unknown): void {
    const { settings, rememberPassword, passwordCleared } = this.resolve(body);
    const { password, ...fields } = settings;
    const content = JSON.stringify({ ...fields, rememberPassword, passwordCleared, ...(rememberPassword && password ? { password } : {}) }, null, 2);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, content, { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    this.state = { settings, saved: true, rememberPassword };
  }

  reset(): void {
    fs.rmSync(this.file, { force: true });
    this.state = { settings: this.base, saved: false, rememberPassword: false };
  }

  private load(): void {
    try {
      const stored = asObject(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      const settings = parseFields(stored);
      if (typeof stored.password === 'string') settings.password = stored.password;
      else if (!stored.passwordCleared && settings.username && settings.username === this.base.username && sameServers(settings, this.base)) {
        settings.password = this.base.password;
      }
      this.state = { settings, saved: true, rememberPassword: stored.rememberPassword === true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      console.warn(`Không đọc được cấu hình proxy đã lưu (${this.file}), dùng cấu hình ban đầu.`);
    }
  }
}
