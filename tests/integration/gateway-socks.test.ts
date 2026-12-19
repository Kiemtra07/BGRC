import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { UpstreamError } from '../../server/src/gateway/errors';
import type { ProxyHop } from '../../server/src/gateway/proxy-settings';
import { socksConnect } from '../../server/src/gateway/socks';

/** Proxy SOCKS giả chạy thật trên cổng ngẫu nhiên của máy này. Sau bắt tay nó phản hồi lại mọi byte nhận được. */

const servers: net.Server[] = [];
const connections = new Set<net.Socket>();
afterEach(async () => {
  for (const socket of connections) socket.destroy();
  connections.clear();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.close(() => resolve()); })));
});

function listen(server: net.Server): Promise<number> {
  servers.push(server);
  server.on('connection', socket => connections.add(socket));
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));
}

interface Seen5 {
  methods: number[];
  login: { user: string; pass: string } | null;
  request: { atyp: number; host: string; port: number } | null;
}

function fakeSocks5(options: { login?: { user: string; pass: string }; reply?: number } = {}) {
  const seen: Seen5 = { methods: [], login: null, request: null };
  const server = net.createServer(socket => {
    let stage = 0;
    let buffer = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (stage === 0) {
          if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
          seen.methods = [...buffer.subarray(2, 2 + buffer[1])];
          buffer = buffer.subarray(2 + buffer[1]);
          if (options.login) {
            if (!seen.methods.includes(2)) { socket.end(Buffer.from([5, 0xff])); return; }
            socket.write(Buffer.from([5, 2]));
            stage = 1;
          } else {
            socket.write(Buffer.from([5, 0]));
            stage = 2;
          }
          continue;
        }
        if (stage === 1) {
          if (buffer.length < 2) return;
          const userLength = buffer[1];
          if (buffer.length < 3 + userLength) return;
          const passLength = buffer[2 + userLength];
          if (buffer.length < 3 + userLength + passLength) return;
          const user = buffer.subarray(2, 2 + userLength).toString();
          const pass = buffer.subarray(3 + userLength, 3 + userLength + passLength).toString();
          seen.login = { user, pass };
          buffer = buffer.subarray(3 + userLength + passLength);
          const ok = user === options.login?.user && pass === options.login?.pass;
          socket.write(Buffer.from([1, ok ? 0 : 1]));
          if (!ok) { socket.end(); return; }
          stage = 2;
          continue;
        }
        if (stage === 2) {
          if (buffer.length < 5) return;
          const atyp = buffer[3];
          const addressLength = atyp === 1 ? 4 : atyp === 3 ? 1 + buffer[4] : 16;
          if (buffer.length < 4 + addressLength + 2) return;
          const host = atyp === 1 ? [...buffer.subarray(4, 8)].join('.') : atyp === 3 ? buffer.subarray(5, 5 + buffer[4]).toString() : 'ipv6';
          seen.request = { atyp, host, port: buffer.readUInt16BE(4 + addressLength) };
          buffer = buffer.subarray(4 + addressLength + 2);
          socket.write(Buffer.from([5, options.reply ?? 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (options.reply) { socket.end(); return; }
          stage = 3;
          continue;
        }
        if (buffer.length) socket.write(buffer);
        buffer = Buffer.alloc(0);
        return;
      }
    });
  });
  return { server, seen };
}

function fakeSocks4(options: { reply?: number } = {}) {
  const seen = { command: 0, port: 0, ip: '', userId: '', host: null as string | null };
  const server = net.createServer(socket => {
    let buffer = Buffer.alloc(0);
    let done = false;
    socket.on('error', () => undefined);
    socket.on('data', chunk => {
      if (done) { socket.write(chunk); return; }
      buffer = Buffer.concat([buffer, chunk]);
      const userEnd = buffer.indexOf(0, 8);
      if (buffer.length < 9 || userEnd < 0) return;
      const ip = [...buffer.subarray(4, 8)];
      const is4a = ip[0] === 0 && ip[1] === 0 && ip[2] === 0 && ip[3] !== 0;
      let end = userEnd + 1;
      if (is4a) {
        const hostEnd = buffer.indexOf(0, end);
        if (hostEnd < 0) return;
        seen.host = buffer.subarray(end, hostEnd).toString();
        end = hostEnd + 1;
      }
      Object.assign(seen, { command: buffer[1], port: buffer.readUInt16BE(2), ip: ip.join('.'), userId: buffer.subarray(8, userEnd).toString() });
      socket.write(Buffer.from([0, options.reply ?? 0x5a, 0, 0, 0, 0, 0, 0]));
      if (options.reply) { socket.end(); return; }
      done = true;
      const rest = buffer.subarray(end);
      if (rest.length) socket.write(rest);
    });
  });
  return { server, seen };
}

const hop = (port: number, extra: Partial<ProxyHop> = {}): ProxyHop => ({ type: 'socks5', host: '127.0.0.1', port, remoteDns: true, source: 'manual', ...extra });

async function echo(socket: net.Socket, text: string): Promise<string> {
  const reply = new Promise<Buffer>(resolve => socket.once('data', resolve));
  socket.write(text);
  return (await reply).toString();
}

describe('SOCKS5', () => {
  it('gửi tên máy cho proxy phân giải và chuyển dữ liệu qua đường nối', async () => {
    const proxy = fakeSocks5();
    const socket = await socksConnect(hop(await listen(proxy.server)), 'bgrc.example.vn', 443, 2_000);
    expect(proxy.seen.request).toEqual({ atyp: 3, host: 'bgrc.example.vn', port: 443 });
    expect(proxy.seen.methods).toEqual([0]);
    expect(await echo(socket, 'xin chao')).toBe('xin chao');
    socket.destroy();
  });

  it('địa chỉ IP thì gửi thẳng địa chỉ, không gửi tên', async () => {
    const proxy = fakeSocks5();
    const socket = await socksConnect(hop(await listen(proxy.server)), '10.1.2.3', 8080, 2_000);
    expect(proxy.seen.request).toEqual({ atyp: 1, host: '10.1.2.3', port: 8080 });
    socket.destroy();
  });

  it('tắt phân giải ở proxy thì máy này tự tra tên rồi gửi địa chỉ', async () => {
    const proxy = fakeSocks5();
    const socket = await socksConnect(hop(await listen(proxy.server), { remoteDns: false }), 'localhost', 443, 2_000);
    expect([1, 4]).toContain(proxy.seen.request?.atyp);
    expect(proxy.seen.request?.host).not.toBe('localhost');
    socket.destroy();
  });

  it('đăng nhập bằng tên và mật khẩu khi proxy yêu cầu', async () => {
    const proxy = fakeSocks5({ login: { user: 'an', pass: 'bi mat' } });
    const port = await listen(proxy.server);
    const socket = await socksConnect(hop(port, { username: 'an', password: 'bi mat' }), 'bgrc.example.vn', 443, 2_000);
    expect(proxy.seen.login).toEqual({ user: 'an', pass: 'bi mat' });
    expect(proxy.seen.methods).toEqual([0, 2]);
    socket.destroy();
  });

  it('thiếu hoặc sai tên đăng nhập thì báo cần đăng nhập', async () => {
    const proxy = fakeSocks5({ login: { user: 'an', pass: 'bi mat' } });
    const port = await listen(proxy.server);
    await expect(socksConnect(hop(port), 'bgrc.example.vn', 443, 2_000)).rejects.toMatchObject({ code: 'PROXY_AUTH_REQUIRED' });
    await expect(socksConnect(hop(port, { username: 'an', password: 'sai' }), 'bgrc.example.vn', 443, 2_000)).rejects.toMatchObject({ code: 'PROXY_AUTH_REQUIRED' });
  });

  it('proxy từ chối kết nối thì báo đúng lý do', async () => {
    const blocked = fakeSocks5({ reply: 2 });
    await expect(socksConnect(hop(await listen(blocked.server)), 'bgrc.example.vn', 443, 2_000)).rejects.toThrow(/bị luật chặn/);
    const refusedByRemote = fakeSocks5({ reply: 5 });
    await expect(socksConnect(hop(await listen(refusedByRemote.server)), 'bgrc.example.vn', 443, 2_000)).rejects.toMatchObject({ code: 'PROXY_REFUSED', message: expect.stringContaining('từ chối') });
  });

  it('nói SOCKS với một proxy HTTP thì báo sai loại proxy', async () => {
    const server = net.createServer(socket => { socket.on('error', () => undefined); socket.on('data', () => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')); });
    const error = await socksConnect(hop(await listen(server)), 'bgrc.example.vn', 443, 2_000).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UpstreamError);
    expect(error).toMatchObject({ code: 'PROXY_REFUSED', message: expect.stringContaining('không trả lời theo giao thức SOCKS') });
  });

  it('proxy ngắt giữa chừng thì báo lỗi nối, không treo', async () => {
    const server = net.createServer(socket => { socket.on('error', () => undefined); socket.on('data', () => socket.destroy()); });
    await expect(socksConnect(hop(await listen(server)), 'bgrc.example.vn', 443, 2_000)).rejects.toMatchObject({ code: 'ECONNRESET' });
  });

  it('proxy không nghe thì lỗi nối của mạng', async () => {
    const closed = net.createServer();
    const port = await listen(closed);
    await new Promise<void>(resolve => closed.close(() => resolve()));
    await expect(socksConnect(hop(port), 'bgrc.example.vn', 443, 2_000)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});

describe('SOCKS4 và SOCKS4a', () => {
  it('SOCKS4 gửi địa chỉ IPv4 và tên người dùng', async () => {
    const proxy = fakeSocks4();
    const socket = await socksConnect(hop(await listen(proxy.server), { type: 'socks4', username: 'an' }), '10.1.2.3', 8080, 2_000);
    expect(proxy.seen).toMatchObject({ command: 1, port: 8080, ip: '10.1.2.3', userId: 'an', host: null });
    expect(await echo(socket, 'ping')).toBe('ping');
    socket.destroy();
  });

  it('SOCKS4a gửi tên máy để proxy phân giải', async () => {
    const proxy = fakeSocks4();
    const socket = await socksConnect(hop(await listen(proxy.server), { type: 'socks4' }), 'bgrc.example.vn', 443, 2_000);
    expect(proxy.seen).toMatchObject({ ip: '0.0.0.1', host: 'bgrc.example.vn', port: 443 });
    socket.destroy();
  });

  it('tắt phân giải ở proxy thì tự tra địa chỉ IPv4', async () => {
    const proxy = fakeSocks4();
    const socket = await socksConnect(hop(await listen(proxy.server), { type: 'socks4', remoteDns: false }), 'localhost', 443, 2_000);
    expect(proxy.seen.ip).toBe('127.0.0.1');
    expect(proxy.seen.host).toBeNull();
    socket.destroy();
  });

  it('proxy từ chối thì báo lý do, địa chỉ IPv6 bị từ chối ngay', async () => {
    const proxy = fakeSocks4({ reply: 0x5b });
    await expect(socksConnect(hop(await listen(proxy.server), { type: 'socks4' }), '10.1.2.3', 443, 2_000)).rejects.toThrow(/SOCKS4 từ chối/);
    const other = fakeSocks4();
    await expect(socksConnect(hop(await listen(other.server), { type: 'socks4' }), '::1', 443, 2_000)).rejects.toThrow(/IPv6/);
  });
});
