import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import vm from 'node:vm';
import { DIRECT, ProxySetupError, parseProxyServer, type ProxyRoute, type ProxyType } from './proxy-settings';

/**
 * Tệp tự cấu hình proxy (PAC) và tự dò WPAD, như hai chế độ cùng tên của Firefox.
 * Tệp PAC là mã JavaScript do mạng cơ quan cấp, nên chạy trong ngữ cảnh `vm` trống, có giới hạn thời gian,
 * và mọi hàm trợ giúp được viết ngay trong ngữ cảnh đó: không có đối tượng nào của Node lọt vào để leo ra ngoài.
 */

const HELPERS = `
var __data = null;
function __init(data) { __data = data; }
function __ip(text) {
  var m = /^(\\d+)\\.(\\d+)\\.(\\d+)\\.(\\d+)$/.exec(text);
  return m ? (+m[1] * 16777216) + (+m[2] * 65536) + (+m[3] * 256) + (+m[4]) : null;
}
function isPlainHostName(host) { return host.indexOf('.') === -1; }
function dnsDomainIs(host, domain) { return host.length >= domain.length && host.substring(host.length - domain.length) === domain; }
function localHostOrDomainIs(host, hostdom) { return host === hostdom || (host.indexOf('.') === -1 && hostdom.indexOf(host + '.') === 0); }
function dnsDomainLevels(host) { return host.split('.').length - 1; }
function dnsResolve(host) {
  if (__ip(host) !== null) return host;
  var found = __data.resolved[host];
  return found === undefined ? null : found;
}
function isResolvable(host) { return dnsResolve(host) !== null; }
function myIpAddress() { return __data.myIp; }
function isInNet(host, pattern, mask) {
  var ip = dnsResolve(host);
  var a = ip === null ? null : __ip(ip), p = __ip(pattern), m = __ip(mask);
  if (a === null || p === null || m === null) return false;
  return ((a & m) >>> 0) === ((p & m) >>> 0);
}
function shExpMatch(text, pattern) {
  var source = pattern.replace(/[.+^$(){}|\\[\\]\\\\]/g, '\\\\$&').replace(/\\*/g, '.*').replace(/\\?/g, '.');
  return new RegExp('^' + source + '$').test(text);
}
function __clock(args) {
  var gmt = args.length && args[args.length - 1] === 'GMT';
  var list = Array.prototype.slice.call(args, 0, gmt ? args.length - 1 : args.length);
  var now = new Date();
  return { gmt: gmt, list: list, now: now };
}
function weekdayRange(first, second, third) {
  var days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  var c = __clock(arguments);
  var today = c.gmt ? c.now.getUTCDay() : c.now.getDay();
  var from = days.indexOf(c.list[0]);
  var to = c.list.length > 1 ? days.indexOf(c.list[1]) : from;
  return from <= to ? today >= from && today <= to : today >= from || today <= to;
}
function timeRange() {
  var c = __clock(arguments), l = c.list, n = c.gmt ? [c.now.getUTCHours(), c.now.getUTCMinutes(), c.now.getUTCSeconds()] : [c.now.getHours(), c.now.getMinutes(), c.now.getSeconds()];
  var current = n[0] * 3600 + n[1] * 60 + n[2], from, to;
  if (l.length === 1) { from = l[0] * 3600; to = from + 3599; }
  else if (l.length === 2) { from = l[0] * 3600; to = l[1] * 3600 + 3599; }
  else if (l.length === 4) { from = l[0] * 3600 + l[1] * 60; to = l[2] * 3600 + l[3] * 60 + 59; }
  else { from = l[0] * 3600 + l[1] * 60 + l[2]; to = l[3] * 3600 + l[4] * 60 + l[5]; }
  return from <= to ? current >= from && current <= to : current >= from || current <= to;
}
function dateRange() { throw new Error('dateRange chưa được hỗ trợ trong tệp PAC'); }
function alert() {}
`;

const TYPE_BY_KEYWORD: Record<string, ProxyType> = { PROXY: 'http', HTTP: 'http', HTTPS: 'https', SOCKS: 'socks5', SOCKS5: 'socks5', SOCKS4: 'socks4' };

/** Đọc kết quả của FindProxyForURL, ví dụ "PROXY a:8080; SOCKS5 b:1080; DIRECT". */
export function parsePacResult(result: string, source: 'pac' | 'auto-detect'): ProxyRoute[] {
  const routes: ProxyRoute[] = [];
  for (const entry of result.split(';').map(part => part.trim()).filter(Boolean)) {
    const [keyword, address] = entry.split(/\s+/);
    if (keyword.toUpperCase() === 'DIRECT') { routes.push(DIRECT); continue; }
    const type = TYPE_BY_KEYWORD[keyword.toUpperCase()];
    if (!type || !address) continue;
    const parsed = parseProxyServer(address, type);
    routes.push({ type, host: parsed.host, port: parsed.port, remoteDns: type === 'socks5', source });
  }
  if (routes.length === 0) throw new ProxySetupError('PROXY_PAC_FAILED', `Tệp PAC trả kết quả không hiểu được: "${result}".`);
  return routes;
}

export interface PacLookupData { resolved: Record<string, string>; myIp: string }

export class PacScript {
  private readonly context: vm.Context;

  constructor(source: string) {
    // Ngữ cảnh không có nguyên mẫu: không có `this.constructor` trỏ về hàm tạo của Node.
    this.context = vm.createContext(Object.create(null));
    try {
      vm.runInContext(`${HELPERS}\n${source}`, this.context, { timeout: 2_000, filename: 'proxy.pac' });
    } catch (error) {
      throw new ProxySetupError('PROXY_PAC_FAILED', `Tệp PAC có lỗi: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (vm.runInContext('typeof FindProxyForURL', this.context) !== 'function') {
      throw new ProxySetupError('PROXY_PAC_FAILED', 'Tệp PAC không có hàm FindProxyForURL.');
    }
  }

  find(url: URL, data: PacLookupData): string {
    try {
      vm.runInContext(`__init(${JSON.stringify(data)})`, this.context, { timeout: 1_000 });
      const result = vm.runInContext(`FindProxyForURL(${JSON.stringify(url.href)}, ${JSON.stringify(url.hostname)})`, this.context, { timeout: 2_000 });
      if (typeof result !== 'string') throw new Error('kết quả không phải chuỗi');
      return result;
    } catch (error) {
      throw new ProxySetupError('PROXY_PAC_FAILED', `Chạy tệp PAC bị lỗi: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Tải nội dung tệp PAC, đi thẳng không qua proxy. Giới hạn 1 MB. */
export function fetchPacSource(url: string, timeoutMs = 8_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try { target = new URL(url); } catch { reject(new ProxySetupError('PROXY_PAC_FAILED', `Địa chỉ tệp PAC "${url}" không hợp lệ.`)); return; }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') { reject(new ProxySetupError('PROXY_PAC_FAILED', 'Tệp PAC phải ở địa chỉ http hoặc https.')); return; }
    const request = (target.protocol === 'https:' ? https : http).get(target, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new ProxySetupError('PROXY_PAC_FAILED', `Máy chủ tệp PAC trả HTTP ${response.statusCode}.`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_048_576) { request.destroy(new ProxySetupError('PROXY_PAC_FAILED', 'Tệp PAC lớn hơn 1 MB.')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new ProxySetupError('PROXY_PAC_FAILED', `Không tải được tệp PAC trong ${Math.round(timeoutMs / 1000)} giây.`)));
    request.on('error', error => reject(error instanceof ProxySetupError ? error : new ProxySetupError('PROXY_PAC_FAILED', `Không tải được tệp PAC (${(error as NodeJS.ErrnoException).code ?? error.message}).`)));
  });
}

function firstIPv4(): string {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) if (address.family === 'IPv4' && !address.internal) return address.address;
  }
  return '127.0.0.1';
}

async function resolveQuietly(host: string): Promise<string | undefined> {
  try {
    const found = await Promise.race([
      dns.promises.lookup(host, { family: 4 }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), 2_000)),
    ]);
    return found.address;
  } catch { return undefined; }
}

export interface PacEvaluatorOptions {
  fetchSource?: (url: string) => Promise<string>;
  /** Thời gian giữ tệp PAC đã tải, mặc định 30 phút. */
  ttlMs?: number;
  now?: () => number;
}

/** Hàm chạy PAC có bộ nhớ đệm. Gặp lỗi tải mà còn bản cũ thì dùng bản cũ. */
export function createPacEvaluator(options: PacEvaluatorOptions = {}) {
  const fetchSource = options.fetchSource ?? fetchPacSource;
  const ttl = options.ttlMs ?? 30 * 60_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; script: PacScript; source: string }>();

  return async (pacUrl: string, target: URL, origin: 'pac' | 'auto-detect'): Promise<ProxyRoute[]> => {
    let entry = cache.get(pacUrl);
    if (!entry || now() - entry.at > ttl) {
      try {
        const source = await fetchSource(pacUrl);
        entry = { at: now(), script: new PacScript(source), source };
        cache.set(pacUrl, entry);
      } catch (error) {
        if (!entry) throw error;
      }
    }
    const resolved: Record<string, string> = {};
    if (/dnsResolve|isInNet|isResolvable/.test(entry.source)) {
      const address = await resolveQuietly(target.hostname);
      if (address) resolved[target.hostname] = address;
    }
    return parsePacResult(entry.script.find(target, { resolved, myIp: firstIPv4() }), origin);
  };
}

/** Tự dò tệp PAC theo tên `wpad` (một phần của WPAD; chưa đọc tùy chọn 252 của DHCP). */
export function createPacDetector(fetchSource: (url: string) => Promise<string> = url => fetchPacSource(url, 3_000), env: NodeJS.ProcessEnv = process.env) {
  let cached: { at: number; url: string | null } | null = null;
  return async (): Promise<string | null> => {
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.url;
    const domain = env.USERDNSDOMAIN?.toLowerCase();
    const candidates = ['http://wpad/wpad.dat', ...(domain ? [`http://wpad.${domain}/wpad.dat`] : [])];
    for (const candidate of candidates) {
      try {
        await fetchSource(candidate);
        cached = { at: Date.now(), url: candidate };
        return candidate;
      } catch { /* thử địa chỉ tiếp theo */ }
    }
    cached = { at: Date.now(), url: null };
    return null;
  };
}
