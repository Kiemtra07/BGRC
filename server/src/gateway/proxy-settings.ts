import { execFileSync } from 'node:child_process';

/**
 * Cách bản local đi ra mạng, theo bố cục của Firefox: không dùng proxy, tự dò (WPAD), dùng proxy
 * của hệ thống, tự điền riêng từng giao thức (HTTP, HTTPS, SOCKS 4 hoặc 5), hoặc tệp tự cấu hình
 * (PAC). Máy cơ quan thường bắt buộc đi qua proxy; thiếu phần này thì cổng chỉ chạy được ở nhà.
 */
export type ProxyType = 'http' | 'https' | 'socks4' | 'socks5';
export type ProxySource = 'manual' | 'registry' | 'environment' | 'pac' | 'auto-detect';

export interface ProxyHop {
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** SOCKS: để proxy tự phân giải tên máy (SOCKS5 "domain", SOCKS4a). */
  remoteDns: boolean;
  source: ProxySource;
}
export type ProxyRoute = ProxyHop | { type: 'direct' };
export const DIRECT: ProxyRoute = { type: 'direct' };

export interface ProxySettings {
  mode: 'none' | 'auto' | 'system' | 'manual' | 'pac';
  /** Dạng `host:port` hoặc `http://host:port`. Dùng cho mọi giao thức nếu `useHttpForHttps` bật. */
  http?: string;
  /** Proxy riêng cho địa chỉ https. Vẫn là proxy HTTP dùng đường hầm CONNECT, trừ khi ghi `https://`. */
  https?: string;
  socks?: string;
  socksVersion?: 4 | 5;
  /** Mặc định bật với SOCKS5, như tùy chọn "Proxy DNS when using SOCKS v5" của Firefox. */
  socksRemoteDns?: boolean;
  /** "Also use this proxy for HTTPS" của Firefox. Mặc định bật. */
  useHttpForHttps?: boolean;
  pacUrl?: string;
  /** Danh sách "không dùng proxy cho", ngăn bằng dấu phẩy hoặc chấm phẩy. */
  noProxy?: string;
  username?: string;
  password?: string;
}

export interface SystemProxy {
  http?: string;
  https?: string;
  socks?: string;
  noProxy?: string;
  pacUrl?: string;
  source: 'registry' | 'environment';
}

export class ProxySetupError extends Error {
  constructor(public readonly code: 'PROXY_URL_INVALID' | 'PROXY_SCHEME_UNSUPPORTED' | 'PROXY_PAC_FAILED' | 'PROXY_FORM_INVALID', message: string) {
    super(message);
    this.name = 'ProxySetupError';
  }
}

/** Luôn đi thẳng với máy này, giống mặc định của Firefox: "localhost, 127.0.0.1, ::1". */
const ALWAYS_DIRECT = ['localhost', '127.0.0.1', '::1', '[::1]'];
const DEFAULT_PORT: Record<ProxyType, number> = { http: 80, https: 443, socks4: 1080, socks5: 1080 };

function ipv4ToNumber(host: string): number | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/** Một dòng trong danh sách ngoại lệ có khớp máy đích không. Hỗ trợ tên, đuôi miền, dấu `*`, CIDR IPv4, `<local>`. */
function ruleMatches(rule: string, host: string, port: number): boolean {
  if (rule === '*') return true;
  if (rule === '<local>') return !host.includes('.') && !host.includes(':');

  let pattern = rule;
  const portMatch = /^(.*):(\d{1,5})$/.exec(rule);
  if (portMatch && !rule.includes('[') && rule.split(':').length === 2) {
    if (Number(portMatch[2]) !== port) return false;
    pattern = portMatch[1];
  }

  const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(pattern);
  if (cidr) {
    const base = ipv4ToNumber(cidr[1]);
    const address = ipv4ToNumber(host);
    const bits = Number(cidr[2]);
    if (base === null || address === null || bits > 32) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((base & mask) >>> 0) === ((address & mask) >>> 0);
  }

  if (pattern.includes('*')) return globToRegExp(pattern).test(host);
  const bare = pattern.replace(/^\./, '');
  return host === bare || host.endsWith(`.${bare}`);
}

export function matchesNoProxy(host: string, port: number, noProxy: string | undefined): boolean {
  const target = host.toLowerCase();
  if (ALWAYS_DIRECT.includes(target)) return true;
  const rules = (noProxy ?? '').split(/[,;]/).map(rule => rule.trim().toLowerCase()).filter(Boolean);
  return rules.some(rule => ruleMatches(rule, target, port));
}

/**
 * Đọc một địa chỉ proxy. Chấp nhận `host`, `host:port` và dạng có giao thức: `http://`, `https://`,
 * `socks4://`, `socks4a://`, `socks5://`, `socks5h://`. Thiếu cổng thì lấy cổng thường dùng của loại đó.
 */
export function parseProxyServer(raw: string, fallback: ProxyType): { type: ProxyType; host: string; port: number; remoteDns?: boolean } {
  const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\[[^\]]+\]|[^:/\s]+)(?::(\d{1,5}))?\/?$/i.exec(raw.trim());
  if (!match) throw new ProxySetupError('PROXY_URL_INVALID', `Địa chỉ proxy "${raw}" không đọc được. Viết dạng host:port, ví dụ proxy.congty.vn:8080.`);
  let type = fallback;
  let remoteDns: boolean | undefined;
  switch (match[1]?.toLowerCase()) {
    case undefined: break;
    case 'http': type = 'http'; break;
    case 'https': type = 'https'; break;
    case 'socks': case 'socks5': type = 'socks5'; break;
    case 'socks5h': type = 'socks5'; remoteDns = true; break;
    case 'socks4': type = 'socks4'; break;
    case 'socks4a': type = 'socks4'; remoteDns = true; break;
    default: throw new ProxySetupError('PROXY_SCHEME_UNSUPPORTED', `Giao thức proxy "${match[1]}" chưa được hỗ trợ. Dùng http, https, socks4 hoặc socks5.`);
  }
  const port = match[3] ? Number(match[3]) : DEFAULT_PORT[type];
  if (port < 1 || port > 65535) throw new ProxySetupError('PROXY_URL_INVALID', `Cổng proxy "${match[3]}" không hợp lệ. Cổng từ 1 đến 65535.`);
  return { type, host: match[2].replace(/^\[|\]$/g, ''), port, remoteDns };
}

/** Đọc mục Internet Options của Windows, nơi Chrome, Edge và chế độ "proxy hệ thống" của Firefox lấy cấu hình. */
export function parseWindowsInternetSettings(output: string): SystemProxy | null {
  const read = (name: string): string | undefined => new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'mi').exec(output)?.[1];
  const pacUrl = read('AutoConfigURL');
  const enabled = Number.parseInt(read('ProxyEnable') ?? '0', 16) === 1;
  const server = read('ProxyServer');
  if (!enabled || !server) return pacUrl ? { pacUrl, source: 'registry' } : null;

  const system: SystemProxy = { source: 'registry', noProxy: read('ProxyOverride'), pacUrl };
  if (server.includes('=')) {
    for (const entry of server.split(';')) {
      const [scheme, address] = entry.split('=');
      if (scheme === 'http') system.http = address;
      if (scheme === 'https') system.https = address;
      if (scheme === 'socks') system.socks = address;
    }
  } else {
    system.http = server;
    system.https = server;
  }
  return system;
}

export function readSystemProxyFromEnvironment(env: NodeJS.ProcessEnv): SystemProxy | null {
  const pick = (...names: string[]) => names.map(name => env[name]).find(value => value && value.trim());
  const all = pick('ALL_PROXY', 'all_proxy');
  const http = pick('HTTP_PROXY', 'http_proxy') ?? all;
  const https = pick('HTTPS_PROXY', 'https_proxy') ?? all;
  if (!http && !https) return null;
  return { http, https, noProxy: pick('NO_PROXY', 'no_proxy'), source: 'environment' };
}

export type SystemProxyReader = () => SystemProxy | null;

export function defaultSystemProxyReader(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): SystemProxyReader {
  return () => {
    if (platform === 'win32') {
      try {
        const output = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
        return parseWindowsInternetSettings(output);
      } catch {
        return readSystemProxyFromEnvironment(env);
      }
    }
    return readSystemProxyFromEnvironment(env);
  };
}

/** Phần việc cần mạng hoặc đọc tệp, tách ra để test thay bằng bản giả. */
export interface ProxyDeps {
  readSystem: SystemProxyReader;
  /** Chạy tệp PAC cho một địa chỉ đích và trả danh sách tuyến theo thứ tự thử. */
  evaluatePac: (pacUrl: string, target: URL, source: 'pac' | 'auto-detect') => Promise<ProxyRoute[]>;
  /** Tự dò địa chỉ tệp PAC (WPAD). Trả null nếu không thấy. */
  detectPacUrl: () => Promise<string | null>;
}

interface StaticProxies { http?: string; https?: string; socks?: string; socksVersion?: 4 | 5; socksRemoteDns?: boolean; useHttpForHttps: boolean }

function withLogin(hop: Omit<ProxyHop, 'source'>, source: ProxySource, settings: ProxySettings): ProxyHop {
  return { ...hop, username: settings.username, password: settings.password, source };
}

/** Chọn proxy theo giao thức của đích như Firefox: proxy riêng của giao thức, không có thì SOCKS, không có nữa thì đi thẳng. */
function staticRoute(target: URL, proxies: StaticProxies, settings: ProxySettings, source: ProxySource): ProxyRoute {
  const isHttps = target.protocol === 'https:';
  const dedicated = isHttps ? (proxies.https ?? (proxies.useHttpForHttps ? proxies.http : undefined)) : proxies.http;
  if (dedicated) {
    // Ô proxy HTTP của Firefox cũng nhận địa chỉ dạng socks5://host:port, nên loại có thể là SOCKS.
    const parsed = parseProxyServer(dedicated, 'http');
    return withLogin({ ...parsed, remoteDns: parsed.remoteDns ?? parsed.type === 'socks5' }, source, settings);
  }
  if (proxies.socks) {
    const parsed = parseProxyServer(proxies.socks, proxies.socksVersion === 4 ? 'socks4' : 'socks5');
    const remoteDns = parsed.remoteDns ?? proxies.socksRemoteDns ?? parsed.type === 'socks5';
    return withLogin({ ...parsed, remoteDns }, source, settings);
  }
  return DIRECT;
}

/** Danh sách tuyến thử theo thứ tự cho một địa chỉ đích. Tuyến cuối có thể là đi thẳng (dự phòng của PAC). */
export async function chooseRoutes(target: URL, settings: ProxySettings, deps: ProxyDeps): Promise<ProxyRoute[]> {
  const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
  if (settings.mode === 'none') return [DIRECT];
  if (matchesNoProxy(target.hostname, port, settings.noProxy)) return [DIRECT];

  if (settings.mode === 'manual') {
    if (!settings.http && !settings.https && !settings.socks) throw new ProxySetupError('PROXY_URL_INVALID', 'Chế độ proxy tự điền cần ít nhất một địa chỉ proxy (HTTP, HTTPS hoặc SOCKS).');
    return [staticRoute(target, { ...settings, useHttpForHttps: settings.useHttpForHttps ?? true }, settings, 'manual')];
  }

  if (settings.mode === 'pac') {
    if (!settings.pacUrl) throw new ProxySetupError('PROXY_PAC_FAILED', 'Chế độ tệp PAC cần địa chỉ tệp, ví dụ http://wpad.congty.vn/proxy.pac.');
    return withLoginAll(await deps.evaluatePac(settings.pacUrl, target, 'pac'), settings);
  }

  if (settings.mode === 'auto') {
    const found = await deps.detectPacUrl();
    return found ? withLoginAll(await deps.evaluatePac(found, target, 'auto-detect'), settings) : [DIRECT];
  }

  const system = deps.readSystem();
  if (!system) return [DIRECT];
  if (system.pacUrl) return withLoginAll(await deps.evaluatePac(system.pacUrl, target, 'pac'), settings);
  if (matchesNoProxy(target.hostname, port, system.noProxy)) return [DIRECT];
  // Cấu hình hệ thống đã tách sẵn proxy cho từng giao thức; địa chỉ https không tự dùng proxy http.
  return [staticRoute(target, { ...system, useHttpForHttps: false }, settings, system.source)];
}

/** Tệp PAC chỉ cho biết địa chỉ proxy; tên đăng nhập (nếu có) lấy từ cấu hình. */
function withLoginAll(routes: ProxyRoute[], settings: ProxySettings): ProxyRoute[] {
  if (!settings.username) return routes;
  return routes.map(route => (route.type === 'direct' ? route : { ...route, username: settings.username, password: settings.password }));
}

function describeHop(hop: ProxyHop): string {
  const label = { http: 'proxy HTTP', https: 'proxy HTTPS', socks4: 'SOCKS4', socks5: 'SOCKS5' }[hop.type];
  const where = { manual: 'tự điền', registry: 'proxy của Windows', environment: 'biến môi trường', pac: 'theo tệp PAC', 'auto-detect': 'tự dò WPAD' }[hop.source];
  const extra = [where, hop.username ? 'có tên đăng nhập' : '', hop.type.startsWith('socks') && hop.remoteDns ? 'DNS ở proxy' : ''].filter(Boolean).join(', ');
  return `${label} ${hop.host}:${hop.port} (${extra})`;
}

/** Một dòng cho người dùng biết bản local đang đi ra mạng bằng cách nào. */
export function describeRoutes(routes: ProxyRoute[]): string {
  const [first, ...rest] = routes;
  const text = (route: ProxyRoute) => (route.type === 'direct' ? 'đi thẳng' : `qua ${describeHop(route)}`);
  if (!first || (first.type === 'direct' && rest.length === 0)) return 'đi thẳng, không qua proxy';
  return rest.length ? `${text(first)}; dự phòng: ${rest.map(text).join(', rồi ')}` : text(first);
}
