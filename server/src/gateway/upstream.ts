import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import type { Readable } from 'node:stream';
import { UpstreamError, describeUpstreamError } from './errors';
import type { ProxyHop, ProxyRoute } from './proxy-settings';
import { socksConnect } from './socks';

function proxyRefusal(status: number, authenticate: string | string[] | undefined): UpstreamError {
  if (status === 407) {
    const schemes = [authenticate].flat().filter(Boolean).join(' ').toLowerCase();
    if (/ntlm|negotiate|kerberos/.test(schemes) && !/basic/.test(schemes)) {
      return new UpstreamError('PROXY_AUTH_UNSUPPORTED', 'Proxy yêu cầu đăng nhập kiểu Windows (NTLM hoặc Kerberos), cổng nội bộ chưa hỗ trợ. Nhờ quản trị mạng cho phép tài khoản dùng đăng nhập Basic hoặc mở sẵn địa chỉ bản web.');
    }
    return new UpstreamError('PROXY_AUTH_REQUIRED', 'Proxy yêu cầu tên đăng nhập và mật khẩu, hoặc thông tin đã điền chưa đúng.');
  }
  if (status === 403) return new UpstreamError('PROXY_REFUSED', 'Proxy chặn truy cập tới bản web. Nhờ quản trị mạng mở địa chỉ này.');
  return new UpstreamError('PROXY_REFUSED', `Proxy từ chối kết nối (HTTP ${status}).`);
}

const basic = (hop: ProxyHop): string | undefined =>
  hop.username ? `Basic ${Buffer.from(`${hop.username}:${hop.password ?? ''}`).toString('base64')}` : undefined;

const serverName = (host: string): string | undefined => (net.isIP(host) ? undefined : host);

function connectTcp(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => socket.destroy(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', error => { clearTimeout(timer); reject(error); });
  });
}

/** Bắt tay TLS, trên đường mạng sẵn có (`socket`) hoặc nối mới tới host:port. */
function connectTls(options: tls.ConnectionOptions, timeoutMs: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect(options);
    const timer = setTimeout(() => secure.destroy(Object.assign(new Error('tls timeout'), { code: 'ETIMEDOUT' })), timeoutMs);
    secure.once('secureConnect', () => { clearTimeout(timer); resolve(secure); });
    secure.once('error', error => { clearTimeout(timer); reject(error); });
  });
}

/** Mở đường hầm CONNECT trên socket đã nối tới proxy HTTP, cho bản web chạy HTTPS. */
function openTunnel(proxySocket: net.Socket, authority: string, authorization: string | undefined, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      createConnection: () => proxySocket,
      method: 'CONNECT',
      path: authority,
      headers: { host: authority, ...(authorization ? { 'proxy-authorization': authorization } : {}) },
    });
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error('proxy timeout'), { code: 'ETIMEDOUT' })));
    request.once('connect', (response, socket) => {
      if (response.statusCode === 200) { request.setTimeout(0); resolve(socket); return; }
      socket.destroy();
      reject(proxyRefusal(response.statusCode ?? 502, response.headers['proxy-authenticate']));
    });
    request.once('error', error => reject(describeUpstreamError(error, { viaProxy: true })));
    request.end();
  });
}

interface Connection {
  socket: net.Socket;
  /** Proxy HTTP thường (đích http): gửi địa chỉ đầy đủ thay vì đường dẫn. */
  absoluteForm: boolean;
  proxyAuthorization?: string;
}

const viaProxy = <T>(work: Promise<T>): Promise<T> => work.catch(error => { throw describeUpstreamError(error, { viaProxy: true }); });
const viaRemote = <T>(work: Promise<T>): Promise<T> => work.catch(error => { throw describeUpstreamError(error, { viaProxy: false }); });

/** Dựng đường nối tới bản web theo một tuyến: đi thẳng, qua proxy HTTP/HTTPS (CONNECT) hoặc qua SOCKS. */
async function openConnection(route: ProxyRoute, target: URL, timeoutMs: number): Promise<Connection> {
  const secure = target.protocol === 'https:';
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const port = Number(target.port) || (secure ? 443 : 80);

  if (route.type === 'direct') {
    const socket = await viaRemote(secure ? connectTls({ host, port, servername: serverName(host) }, timeoutMs) : connectTcp(host, port, timeoutMs));
    return { socket, absoluteForm: false };
  }

  if (route.type === 'socks4' || route.type === 'socks5') {
    const raw = await viaProxy(socksConnect(route, host, port, timeoutMs));
    const socket = secure ? await viaRemote(connectTls({ socket: raw, servername: serverName(host) }, timeoutMs)) : raw;
    return { socket, absoluteForm: false };
  }

  const proxySocket = await viaProxy(route.type === 'https'
    ? connectTls({ host: route.host, port: route.port, servername: serverName(route.host) }, timeoutMs)
    : connectTcp(route.host, route.port, timeoutMs));
  const authorization = basic(route);
  if (!secure) return { socket: proxySocket, absoluteForm: true, proxyAuthorization: authorization };

  const authority = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
  const tunnel = await openTunnel(proxySocket, authority, authorization, timeoutMs).catch(error => { proxySocket.destroy(); throw error; });
  // Chứng chỉ của bản web vẫn được kiểm tra đầu cuối, qua đường hầm.
  return { socket: await viaRemote(connectTls({ socket: tunnel, servername: serverName(host) }, timeoutMs)), absoluteForm: false };
}

export interface UpstreamRequest {
  method: string;
  headers: http.OutgoingHttpHeaders;
  body?: Readable;
}

/**
 * Gửi một yêu cầu tới bản web theo danh sách tuyến (thử lần lượt như kết quả của tệp PAC) và trả về phản hồi
 * để chuyển tiếp dạng luồng. Chỉ chuyển sang tuyến kế khi chưa nối được; nội dung yêu cầu chưa đọc nên không mất.
 */
export async function requestUpstream(target: URL, init: UpstreamRequest, routes: ProxyRoute[], timeoutMs: number): Promise<http.IncomingMessage> {
  let firstError: UpstreamError | undefined;
  let connection: Connection | undefined;
  for (const route of routes) {
    try {
      connection = await openConnection(route, target, timeoutMs);
      break;
    } catch (error) {
      firstError ??= describeUpstreamError(error, { viaProxy: route.type !== 'direct' });
    }
  }
  if (!connection) throw firstError ?? new UpstreamError('REMOTE_UNREACHABLE', 'Không kết nối được tới bản web. Kiểm tra mạng rồi thử lại.');

  const { socket, absoluteForm, proxyAuthorization } = connection;
  return new Promise((resolve, reject) => {
    const request = http.request({
      createConnection: () => socket,
      method: init.method,
      path: absoluteForm ? target.href : `${target.pathname}${target.search}`,
      headers: { ...init.headers, host: target.host, ...(proxyAuthorization ? { 'proxy-authorization': proxyAuthorization } : {}) },
    });
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error('upstream timeout'), { code: 'ETIMEDOUT' })));
    request.once('response', resolve);
    request.once('error', error => { socket.destroy(); reject(describeUpstreamError(error, { viaProxy: false })); });
    if (init.body) {
      init.body.once('error', error => request.destroy(error));
      init.body.pipe(request);
    } else {
      request.end();
    }
  });
}
