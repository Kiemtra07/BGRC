import { describe, expect, it } from 'vitest';
import {
  DIRECT, ProxySetupError, chooseRoutes, describeRoutes, matchesNoProxy, parseProxyServer,
  parseWindowsInternetSettings, readSystemProxyFromEnvironment,
  type ProxyDeps, type ProxyHop, type ProxyRoute, type ProxySettings, type SystemProxy,
} from '../../server/src/gateway/proxy-settings';

const web = new URL('https://bgrc.example.vn/api/v1/health');
const plainWeb = new URL('http://bgrc.example.vn/api/v1/health');

function deps(overrides: Partial<ProxyDeps> = {}): ProxyDeps {
  return {
    readSystem: () => null,
    evaluatePac: async () => { throw new Error('không được chạy PAC'); },
    detectPacUrl: async () => null,
    ...overrides,
  };
}
const routesFor = (target: URL, settings: ProxySettings, extra: Partial<ProxyDeps> = {}) => chooseRoutes(target, settings, deps(extra));
const hop = (route: ProxyRoute | undefined): ProxyHop => {
  if (!route || route.type === 'direct') throw new Error('mong đợi một proxy');
  return route;
};

describe('danh sách không dùng proxy', () => {
  it('máy này luôn đi thẳng, kể cả khi danh sách trống', () => {
    for (const host of ['localhost', '127.0.0.1', '::1']) expect(matchesNoProxy(host, 443, '')).toBe(true);
  });

  it('khớp tên máy và mọi tên con của nó', () => {
    expect(matchesNoProxy('noibo.congty.vn', 443, 'congty.vn')).toBe(true);
    expect(matchesNoProxy('congty.vn', 443, '.congty.vn')).toBe(true);
    expect(matchesNoProxy('a.b.congty.vn', 443, '*.congty.vn')).toBe(true);
    expect(matchesNoProxy('congty.vn.evil.com', 443, 'congty.vn')).toBe(false);
    expect(matchesNoProxy('xcongty.vn', 443, 'congty.vn')).toBe(false);
  });

  it('khớp dải IPv4 và dấu sao kiểu Windows', () => {
    expect(matchesNoProxy('10.20.30.40', 443, '10.0.0.0/8')).toBe(true);
    expect(matchesNoProxy('11.20.30.40', 443, '10.0.0.0/8')).toBe(false);
    expect(matchesNoProxy('192.168.1.7', 443, '192.168.1.0/24')).toBe(true);
    expect(matchesNoProxy('172.16.0.9', 443, '172.16.*')).toBe(true);
    expect(matchesNoProxy('172.17.0.9', 443, '172.16.*')).toBe(false);
  });

  it('<local> chỉ khớp tên không có dấu chấm', () => {
    expect(matchesNoProxy('maychu', 80, '<local>')).toBe(true);
    expect(matchesNoProxy('maychu.congty.vn', 80, '<local>')).toBe(false);
  });

  it('có cổng thì phải đúng cổng, dấu sao đơn khớp tất cả', () => {
    expect(matchesNoProxy('noibo.vn', 8080, 'noibo.vn:8080')).toBe(true);
    expect(matchesNoProxy('noibo.vn', 443, 'noibo.vn:8080')).toBe(false);
    expect(matchesNoProxy('bat-ky.vn', 443, '*')).toBe(true);
  });

  it('ngăn bằng dấu phẩy hoặc chấm phẩy, không phân biệt hoa thường', () => {
    expect(matchesNoProxy('A.CongTy.vn', 443, 'x.vn; congty.vn')).toBe(true);
    expect(matchesNoProxy('y.vn', 443, 'x.vn, congty.vn')).toBe(false);
  });
});

describe('địa chỉ proxy', () => {
  it('thiếu giao thức thì lấy loại mặc định và cổng thường dùng của loại đó', () => {
    expect(parseProxyServer('proxy.congty.vn:8080', 'http')).toMatchObject({ type: 'http', host: 'proxy.congty.vn', port: 8080 });
    expect(parseProxyServer('proxy.congty.vn', 'http').port).toBe(80);
    expect(parseProxyServer('p.vn', 'socks5').port).toBe(1080);
  });

  it('đọc các giao thức giống Firefox: http, https, socks4, socks4a, socks5, socks5h', () => {
    expect(parseProxyServer('https://p.vn:8443', 'http')).toMatchObject({ type: 'https', port: 8443 });
    expect(parseProxyServer('socks4://p.vn:1080', 'http')).toMatchObject({ type: 'socks4', remoteDns: undefined });
    expect(parseProxyServer('socks4a://p.vn:1080', 'http')).toMatchObject({ type: 'socks4', remoteDns: true });
    expect(parseProxyServer('socks5://p.vn:1080', 'http')).toMatchObject({ type: 'socks5', remoteDns: undefined });
    expect(parseProxyServer('socks5h://p.vn:1080', 'http')).toMatchObject({ type: 'socks5', remoteDns: true });
    expect(parseProxyServer('socks://p.vn', 'http')).toMatchObject({ type: 'socks5', port: 1080 });
  });

  it('địa chỉ IPv6 trong ngoặc vuông', () => {
    expect(parseProxyServer('[::1]:3128', 'http')).toMatchObject({ host: '::1', port: 3128 });
  });

  it('giao thức lạ và địa chỉ hỏng báo lỗi chứ không đi thẳng', () => {
    expect(() => parseProxyServer('ftp://p:21', 'http')).toThrow(/chưa được hỗ trợ/);
    expect(() => parseProxyServer('http://', 'http')).toThrow(ProxySetupError);
    expect(() => parseProxyServer('p.vn:99999', 'http')).toThrow(/Cổng proxy/);
  });
});

describe('proxy của Windows', () => {
  const sample = (lines: string[]) => lines.map(line => `    ${line}`).join('\r\n');

  it('một địa chỉ dùng cho cả http và https', () => {
    const system = parseWindowsInternetSettings(sample([
      'ProxyEnable    REG_DWORD    0x1',
      'ProxyServer    REG_SZ    10.1.1.1:3128',
      'ProxyOverride    REG_SZ    localhost;10.*;<local>',
    ]));
    expect(system).toMatchObject({ http: '10.1.1.1:3128', https: '10.1.1.1:3128', noProxy: 'localhost;10.*;<local>' });
  });

  it('khai riêng từng giao thức thì tách ra, kể cả SOCKS', () => {
    const system = parseWindowsInternetSettings(sample([
      'ProxyEnable    REG_DWORD    0x1',
      'ProxyServer    REG_SZ    http=a.vn:80;https=b.vn:443;socks=s.vn:1080;ftp=c.vn:21',
    ]));
    expect(system).toMatchObject({ http: 'a.vn:80', https: 'b.vn:443', socks: 's.vn:1080' });
  });

  it('tắt proxy thì không có proxy, còn PAC vẫn được ghi nhận', () => {
    expect(parseWindowsInternetSettings(sample(['ProxyEnable    REG_DWORD    0x0', 'ProxyServer    REG_SZ    10.1.1.1:3128']))).toBeNull();
    expect(parseWindowsInternetSettings(sample(['ProxyEnable    REG_DWORD    0x0', 'AutoConfigURL    REG_SZ    http://wpad.vn/proxy.pac']))).toMatchObject({ pacUrl: 'http://wpad.vn/proxy.pac' });
  });
});

describe('proxy từ biến môi trường', () => {
  it('đọc cả chữ hoa lẫn chữ thường, https ưu tiên HTTPS_PROXY', () => {
    expect(readSystemProxyFromEnvironment({ https_proxy: 'p:3128', NO_PROXY: 'a.vn' })).toMatchObject({ https: 'p:3128', noProxy: 'a.vn' });
    expect(readSystemProxyFromEnvironment({})).toBeNull();
  });

  it('ALL_PROXY dùng cho cả hai giao thức khi không có biến riêng', () => {
    expect(readSystemProxyFromEnvironment({ ALL_PROXY: 'socks5://p:1080' })).toMatchObject({ http: 'socks5://p:1080', https: 'socks5://p:1080' });
  });
});

describe('chọn tuyến cho bản web: không dùng proxy', () => {
  it('luôn đi thẳng, bỏ qua mọi proxy đã điền', async () => {
    expect(await routesFor(web, { mode: 'none', http: 'p:1' }, { readSystem: () => ({ https: 'p:2', source: 'environment' }) })).toEqual([DIRECT]);
  });
});

describe('chọn tuyến cho bản web: tự điền theo từng giao thức', () => {
  it('đích http dùng proxy HTTP, đích https dùng proxy HTTPS riêng', async () => {
    const settings: ProxySettings = { mode: 'manual', http: 'a.vn:80', https: 'b.vn:443' };
    expect(hop((await routesFor(plainWeb, settings))[0])).toMatchObject({ type: 'http', host: 'a.vn', port: 80, source: 'manual' });
    expect(hop((await routesFor(web, settings))[0])).toMatchObject({ host: 'b.vn', port: 443 });
  });

  it('mặc định dùng cùng proxy HTTP cho https, như ô "Also use this proxy for HTTPS"', async () => {
    expect(hop((await routesFor(web, { mode: 'manual', http: 'a.vn:8080' }))[0]).port).toBe(8080);
    expect(await routesFor(web, { mode: 'manual', http: 'a.vn:8080', useHttpForHttps: false })).toEqual([DIRECT]);
  });

  it('không có proxy HTTP thì rơi xuống SOCKS, mặc định SOCKS5 và proxy phân giải tên', async () => {
    const route = hop((await routesFor(web, { mode: 'manual', socks: 's.vn:1080' }))[0]);
    expect(route).toMatchObject({ type: 'socks5', host: 's.vn', port: 1080, remoteDns: true });
  });

  it('SOCKS4 mặc định phân giải tên trên máy này, SOCKS5 tắt được phân giải ở proxy', async () => {
    expect(hop((await routesFor(web, { mode: 'manual', socks: 's.vn', socksVersion: 4 }))[0])).toMatchObject({ type: 'socks4', remoteDns: false });
    expect(hop((await routesFor(web, { mode: 'manual', socks: 's.vn', socksRemoteDns: false }))[0])).toMatchObject({ type: 'socks5', remoteDns: false });
    expect(hop((await routesFor(web, { mode: 'manual', socks: 'socks4a://s.vn' }))[0])).toMatchObject({ type: 'socks4', remoteDns: true });
  });

  it('proxy HTTP thắng SOCKS khi có cả hai, như Firefox', async () => {
    expect(hop((await routesFor(web, { mode: 'manual', http: 'a.vn:80', socks: 's.vn' }))[0]).type).toBe('http');
  });

  it('ô proxy HTTP nhận cả địa chỉ socks5://', async () => {
    expect(hop((await routesFor(web, { mode: 'manual', http: 'socks5://s.vn:1080' }))[0])).toMatchObject({ type: 'socks5', remoteDns: true });
  });

  it('gắn tên đăng nhập đã điền vào proxy', async () => {
    const route = hop((await routesFor(web, { mode: 'manual', http: 'p.vn:8080', username: 'an', password: 'bi mat' }))[0]);
    expect(route).toMatchObject({ username: 'an', password: 'bi mat' });
    expect(describeRoutes([route])).toContain('có tên đăng nhập');
  });

  it('tôn trọng danh sách ngoại lệ', async () => {
    expect(await routesFor(web, { mode: 'manual', http: 'p.vn:8080', noProxy: 'example.vn' })).toEqual([DIRECT]);
  });

  it('thiếu địa chỉ thì báo lỗi, không đi thẳng âm thầm', async () => {
    await expect(routesFor(web, { mode: 'manual' })).rejects.toThrow(ProxySetupError);
  });
});

describe('chọn tuyến cho bản web: proxy hệ thống', () => {
  it('chọn proxy theo giao thức của đích', async () => {
    const system = (): SystemProxy => ({ http: 'a.vn:80', https: 'b.vn:443', source: 'registry' });
    expect(hop((await routesFor(web, { mode: 'system' }, { readSystem: system }))[0])).toMatchObject({ host: 'b.vn', source: 'registry' });
    expect(hop((await routesFor(plainWeb, { mode: 'system' }, { readSystem: system }))[0]).host).toBe('a.vn');
  });

  it('chỉ có HTTP_PROXY thì địa chỉ https đi thẳng, như curl', async () => {
    expect(await routesFor(web, { mode: 'system' }, { readSystem: () => ({ http: 'a.vn:80', source: 'environment' }) })).toEqual([DIRECT]);
  });

  it('không có cấu hình hệ thống thì đi thẳng', async () => {
    expect(await routesFor(web, { mode: 'system' })).toEqual([DIRECT]);
  });

  it('hệ thống dùng PAC thì chạy PAC và gắn tên đăng nhập đã điền', async () => {
    const seen: string[] = [];
    const routes = await routesFor(web, { mode: 'system', username: 'an', password: 'x' }, {
      readSystem: () => ({ pacUrl: 'http://wpad.vn/proxy.pac', source: 'registry' }),
      evaluatePac: async (pacUrl, target) => { seen.push(`${pacUrl} ${target.hostname}`); return [{ type: 'http', host: 'pac.vn', port: 3128, remoteDns: false, source: 'pac' }, DIRECT]; },
    });
    expect(seen).toEqual(['http://wpad.vn/proxy.pac bgrc.example.vn']);
    expect(routes).toHaveLength(2);
    expect(hop(routes[0])).toMatchObject({ host: 'pac.vn', username: 'an' });
    expect(routes[1]).toEqual(DIRECT);
  });

  it('ghép danh sách ngoại lệ của hệ thống và của người dùng', async () => {
    const system = (): SystemProxy => ({ https: 'b.vn:443', noProxy: 'tren-he-thong.vn', source: 'environment' });
    expect(await routesFor(new URL('https://x.tren-he-thong.vn/'), { mode: 'system' }, { readSystem: system })).toEqual([DIRECT]);
    expect(await routesFor(new URL('https://x.them-tay.vn/'), { mode: 'system', noProxy: 'them-tay.vn' }, { readSystem: system })).toEqual([DIRECT]);
    expect(hop((await routesFor(web, { mode: 'system' }, { readSystem: system }))[0]).host).toBe('b.vn');
  });
});

describe('chọn tuyến cho bản web: tệp PAC và tự dò', () => {
  it('chế độ PAC cần có địa chỉ tệp', async () => {
    await expect(routesFor(web, { mode: 'pac' })).rejects.toThrow(/địa chỉ tệp/);
  });

  it('chế độ PAC chạy tệp đã khai, máy trong danh sách ngoại lệ không cần chạy', async () => {
    const calls: string[] = [];
    const evaluatePac: ProxyDeps['evaluatePac'] = async pacUrl => { calls.push(pacUrl); return [DIRECT]; };
    await routesFor(web, { mode: 'pac', pacUrl: 'http://x.vn/p.pac' }, { evaluatePac });
    await routesFor(web, { mode: 'pac', pacUrl: 'http://x.vn/p.pac', noProxy: 'example.vn' }, { evaluatePac });
    expect(calls).toEqual(['http://x.vn/p.pac']);
  });

  it('tự dò: thấy tệp PAC thì chạy nó, không thấy thì đi thẳng', async () => {
    const evaluatePac: ProxyDeps['evaluatePac'] = async (pacUrl, _target, source) => [{ type: 'http', host: pacUrl, port: 1, remoteDns: false, source }];
    expect(hop((await routesFor(web, { mode: 'auto' }, { detectPacUrl: async () => 'http://wpad/wpad.dat', evaluatePac }))[0])).toMatchObject({ host: 'http://wpad/wpad.dat', source: 'auto-detect' });
    expect(await routesFor(web, { mode: 'auto' })).toEqual([DIRECT]);
  });
});

describe('mô tả cách đi ra mạng', () => {
  it('đi thẳng', () => {
    expect(describeRoutes([DIRECT])).toBe('đi thẳng, không qua proxy');
  });

  it('proxy tự điền, SOCKS và dự phòng của PAC', () => {
    const http: ProxyHop = { type: 'http', host: 'p.congty.vn', port: 8080, remoteDns: false, source: 'manual' };
    const socks: ProxyHop = { type: 'socks5', host: 's.vn', port: 1080, remoteDns: true, source: 'pac' };
    expect(describeRoutes([http])).toBe('qua proxy HTTP p.congty.vn:8080 (tự điền)');
    expect(describeRoutes([socks, DIRECT])).toBe('qua SOCKS5 s.vn:1080 (theo tệp PAC, DNS ở proxy); dự phòng: đi thẳng');
  });
});
