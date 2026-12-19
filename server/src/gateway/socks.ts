import dns from 'node:dns';
import net from 'node:net';
import { UpstreamError } from './errors';
import type { ProxyHop } from './proxy-settings';

/** Đọc đúng n byte từ socket, theo thứ tự; dùng cho phần bắt tay SOCKS. */
class Reader {
  private buffer = Buffer.alloc(0);
  private waiting: { size: number; resolve: (bytes: Buffer) => void; reject: (error: Error) => void } | null = null;
  private failure: Error | null = null;

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData);
    socket.once('error', error => this.fail(error));
    socket.once('close', () => this.fail(Object.assign(new Error('socks closed'), { code: 'ECONNRESET' })));
  }

  private onData = (chunk: Buffer) => { this.buffer = Buffer.concat([this.buffer, chunk]); this.flush(); };

  private fail(error: Error) {
    this.failure ??= error;
    this.waiting?.reject(this.failure);
    this.waiting = null;
  }

  private flush() {
    if (this.waiting && this.buffer.length >= this.waiting.size) {
      const { size, resolve } = this.waiting;
      this.waiting = null;
      resolve(this.buffer.subarray(0, size));
      this.buffer = this.buffer.subarray(size);
    }
  }

  read(size: number): Promise<Buffer> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => { this.waiting = { size, resolve, reject }; this.flush(); });
  }

  /** Trả socket về trạng thái bình thường sau bắt tay; byte thừa (nếu có) được trả lại luồng. */
  release(): void {
    this.socket.removeListener('data', this.onData);
    if (this.buffer.length) this.socket.unshift(this.buffer);
  }
}

const SOCKS5_REPLY: Record<number, string> = {
  1: 'Proxy SOCKS báo lỗi chung khi nối tới bản web.',
  2: 'Proxy SOCKS không cho phép nối tới bản web (bị luật chặn).',
  3: 'Proxy SOCKS không tìm thấy đường mạng tới bản web.',
  4: 'Proxy SOCKS không tìm thấy máy chủ bản web.',
  5: 'Máy chủ bản web từ chối kết nối từ phía proxy SOCKS.',
  6: 'Proxy SOCKS hết thời gian khi nối tới bản web.',
  7: 'Proxy SOCKS không hỗ trợ lệnh kết nối.',
  8: 'Proxy SOCKS không hỗ trợ kiểu địa chỉ này.',
};

const SOCKS4_REPLY: Record<number, string> = {
  0x5b: 'Proxy SOCKS4 từ chối yêu cầu.',
  0x5c: 'Proxy SOCKS4 cần dịch vụ identd trên máy này, mà máy này không có.',
  0x5d: 'Proxy SOCKS4 không khớp tên người dùng với identd.',
};

const refused = (message: string) => new UpstreamError('PROXY_REFUSED', message);

const NOT_SOCKS = 'Địa chỉ này không trả lời theo giao thức SOCKS. Kiểm tra loại proxy (HTTP hay SOCKS) và cổng.';

/** Phân giải tên máy ngay trên máy này (khi không để proxy phân giải). Lỗi ở đây là lỗi của bản web, không phải của proxy. */
async function lookupAddress(host: string, family?: 4 | 6): Promise<{ address: string; family: 4 | 6 }> {
  try {
    const found = await dns.promises.lookup(host, family ? { family } : {});
    return { address: found.address, family: found.family as 4 | 6 };
  } catch {
    throw new UpstreamError('REMOTE_UNREACHABLE', 'Không tìm thấy máy chủ bản web. Kiểm tra mạng, hoặc bật phân giải tên ở phía proxy (socks5h).');
  }
}

function addressBytes(address: string, family: 4 | 6): Buffer {
  if (family === 4) return Buffer.from(address.split('.').map(Number));
  // IPv6: bung dạng rút gọn "::" rồi đổi từng nhóm 16 bit.
  const [head, tail = ''] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const groups = [...headGroups, ...Array(8 - headGroups.length - tailGroups.length).fill('0'), ...tailGroups];
  const bytes = Buffer.alloc(16);
  groups.forEach((group, index) => bytes.writeUInt16BE(Number.parseInt(group, 16) || 0, index * 2));
  return bytes;
}

async function socks5(socket: net.Socket, reader: Reader, hop: ProxyHop, host: string, port: number): Promise<void> {
  const withLogin = Boolean(hop.username);
  socket.write(Buffer.from(withLogin ? [5, 2, 0, 2] : [5, 1, 0]));
  const [version, method] = await reader.read(2);
  if (version !== 5) throw refused(NOT_SOCKS);
  if (method === 0xff) {
    throw new UpstreamError('PROXY_AUTH_REQUIRED', withLogin
      ? 'Proxy SOCKS5 không chấp nhận cách đăng nhập tên và mật khẩu.'
      : 'Proxy SOCKS5 yêu cầu tên đăng nhập và mật khẩu. Điền GATEWAY_PROXY_USER và GATEWAY_PROXY_PASSWORD.');
  }
  if (method === 2) {
    const user = Buffer.from(hop.username ?? '');
    const pass = Buffer.from(hop.password ?? '');
    socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
    const [, status] = await reader.read(2);
    if (status !== 0) throw new UpstreamError('PROXY_AUTH_REQUIRED', 'Proxy SOCKS5 từ chối tên đăng nhập hoặc mật khẩu.');
  } else if (method !== 0) {
    throw refused('Proxy SOCKS5 chọn cách đăng nhập mà cổng không hỗ trợ.');
  }

  let destination: Buffer;
  const literal = net.isIP(host);
  if (literal) {
    destination = Buffer.concat([Buffer.from([literal === 4 ? 1 : 4]), addressBytes(host, literal as 4 | 6)]);
  } else if (hop.remoteDns) {
    const name = Buffer.from(host);
    destination = Buffer.concat([Buffer.from([3, name.length]), name]);
  } else {
    const found = await lookupAddress(host);
    destination = Buffer.concat([Buffer.from([found.family === 4 ? 1 : 4]), addressBytes(found.address, found.family)]);
  }
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), destination, portBytes]));

  const [replyVersion, reply, , type] = await reader.read(4);
  if (replyVersion !== 5) throw refused(NOT_SOCKS);
  if (reply !== 0) throw refused(SOCKS5_REPLY[reply] ?? `Proxy SOCKS5 từ chối kết nối (mã ${reply}).`);
  const tail = type === 1 ? 4 : type === 4 ? 16 : (await reader.read(1))[0];
  await reader.read(tail + 2);
}

async function socks4(socket: net.Socket, reader: Reader, hop: ProxyHop, host: string, port: number): Promise<void> {
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  const user = Buffer.concat([Buffer.from(hop.username ?? ''), Buffer.from([0])]);
  let request: Buffer;
  if (net.isIP(host) === 4) {
    request = Buffer.concat([Buffer.from([4, 1]), portBytes, addressBytes(host, 4), user]);
  } else if (net.isIP(host) === 6) {
    throw refused('SOCKS4 không hỗ trợ địa chỉ IPv6.');
  } else if (hop.remoteDns) {
    // SOCKS4a: địa chỉ 0.0.0.x báo proxy tự phân giải tên máy đứng sau phần tên người dùng.
    request = Buffer.concat([Buffer.from([4, 1]), portBytes, Buffer.from([0, 0, 0, 1]), user, Buffer.from(host), Buffer.from([0])]);
  } else {
    const found = await lookupAddress(host, 4);
    request = Buffer.concat([Buffer.from([4, 1]), portBytes, addressBytes(found.address, 4), user]);
  }
  socket.write(request);
  const reply = await reader.read(8);
  if (reply[0] !== 0) throw refused(NOT_SOCKS);
  if (reply[1] !== 0x5a) throw refused(SOCKS4_REPLY[reply[1]] ?? `Proxy SOCKS4 từ chối kết nối (mã ${reply[1]}).`);
}

/** Nối tới host:port qua proxy SOCKS4, 4a hoặc 5 và trả socket đã thông đường. */
export async function socksConnect(hop: ProxyHop, host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const connection = net.connect({ host: hop.host, port: hop.port });
    connection.setTimeout(timeoutMs, () => connection.destroy(Object.assign(new Error('socks timeout'), { code: 'ETIMEDOUT' })));
    connection.once('connect', () => resolve(connection));
    connection.once('error', reject);
  });
  const reader = new Reader(socket);
  try {
    if (hop.type === 'socks5') await socks5(socket, reader, hop, host, port);
    else await socks4(socket, reader, hop, host, port);
  } catch (error) {
    socket.destroy();
    throw error;
  }
  reader.release();
  socket.setTimeout(0);
  return socket;
}
