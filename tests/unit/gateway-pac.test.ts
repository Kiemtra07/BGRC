import { describe, expect, it } from 'vitest';
import { PacScript, createPacDetector, createPacEvaluator, parsePacResult } from '../../server/src/gateway/pac';
import { DIRECT, ProxySetupError } from '../../server/src/gateway/proxy-settings';

const CORPORATE_PAC = `
function FindProxyForURL(url, host) {
  if (isPlainHostName(host) || dnsDomainIs(host, '.noibo.congty.vn')) return 'DIRECT';
  if (shExpMatch(url, '*/tai-lieu/*')) return 'PROXY tailieu.congty.vn:3128';
  if (isInNet(host, '10.0.0.0', '255.0.0.0')) return 'DIRECT';
  if (url.substring(0, 6) === 'https:') return 'PROXY a.congty.vn:8080; SOCKS5 s.congty.vn:1080; DIRECT';
  return 'PROXY b.congty.vn:3128';
}`;

const data = { resolved: { 'bgrc.example.vn': '203.0.113.9', 'kho.example.vn': '10.9.8.7' }, myIp: '192.168.1.5' };
const find = (script: PacScript, href: string, extra = data) => script.find(new URL(href), extra);

describe('kết quả của FindProxyForURL', () => {
  it('đọc danh sách tuyến theo thứ tự', () => {
    const routes = parsePacResult('PROXY a.vn:8080; SOCKS5 s.vn:1080; SOCKS4 t.vn; DIRECT', 'pac');
    expect(routes).toMatchObject([
      { type: 'http', host: 'a.vn', port: 8080 },
      { type: 'socks5', host: 's.vn', port: 1080, remoteDns: true },
      { type: 'socks4', host: 't.vn', port: 1080 },
      DIRECT,
    ]);
  });

  it('nhận HTTPS, SOCKS và bỏ qua từ khóa lạ', () => {
    expect(parsePacResult('HTTPS p.vn:8443; FTP x.vn:21; direct', 'auto-detect')).toMatchObject([{ type: 'https', port: 8443, source: 'auto-detect' }, DIRECT]);
  });

  it('kết quả không hiểu được thì báo lỗi, không đi thẳng âm thầm', () => {
    expect(() => parsePacResult('', 'pac')).toThrow(ProxySetupError);
    expect(() => parsePacResult('GIBBERISH', 'pac')).toThrow(/không hiểu được/);
  });
});

describe('chạy tệp PAC', () => {
  const script = new PacScript(CORPORATE_PAC);

  it('tên ngắn và tên miền nội bộ đi thẳng', () => {
    expect(find(script, 'https://maychu/')).toBe('DIRECT');
    expect(find(script, 'https://kho.noibo.congty.vn/')).toBe('DIRECT');
  });

  it('khớp mẫu đường dẫn bằng shExpMatch', () => {
    expect(find(script, 'http://bgrc.example.vn/tai-lieu/a.pdf')).toBe('PROXY tailieu.congty.vn:3128');
  });

  it('isInNet dùng địa chỉ đã tra sẵn', () => {
    expect(find(script, 'https://kho.example.vn/')).toBe('DIRECT');
    expect(find(script, 'https://bgrc.example.vn/')).toBe('PROXY a.congty.vn:8080; SOCKS5 s.congty.vn:1080; DIRECT');
    expect(find(script, 'http://bgrc.example.vn/')).toBe('PROXY b.congty.vn:3128');
  });

  it('tra không ra tên thì isInNet coi như không khớp thay vì nổ lỗi', () => {
    expect(find(script, 'http://khong-tra-duoc.example.vn/', { resolved: {}, myIp: '10.0.0.5' })).toBe('PROXY b.congty.vn:3128');
  });

  it('myIpAddress, dnsResolve, dnsDomainLevels và localHostOrDomainIs', () => {
    const helpers = new PacScript(`function FindProxyForURL(url, host) {
      return [myIpAddress(), dnsResolve(host), dnsDomainLevels(host), localHostOrDomainIs('www', 'www.congty.vn'), isResolvable('x.vn')].join('|');
    }`);
    expect(find(helpers, 'http://bgrc.example.vn/')).toBe('192.168.1.5|203.0.113.9|2|true|false');
  });

  it('weekdayRange và timeRange trả đúng kiểu logic', () => {
    const calendar = new PacScript(`function FindProxyForURL() {
      return [weekdayRange('SUN', 'SAT'), timeRange(0, 23), weekdayRange('MON', 'MON', 'GMT') === weekdayRange('MON', 'MON', 'GMT')].join('|');
    }`);
    expect(find(calendar, 'http://x.vn/')).toBe('true|true|true');
  });
});

describe('tệp PAC hỏng hoặc có hại', () => {
  it('thiếu hàm FindProxyForURL', () => {
    expect(() => new PacScript('var x = 1;')).toThrow(/FindProxyForURL/);
  });

  it('lỗi cú pháp báo kèm tên lỗi', () => {
    expect(() => new PacScript('function FindProxyForURL( {')).toThrow(/Tệp PAC có lỗi/);
  });

  it('vòng lặp vô hạn bị cắt thay vì treo cổng', () => {
    const script = new PacScript('function FindProxyForURL() { while (true) {} }');
    expect(() => find(script, 'http://x.vn/')).toThrow(/Chạy tệp PAC bị lỗi/);
  });

  it('kết quả không phải chuỗi bị từ chối', () => {
    expect(() => find(new PacScript('function FindProxyForURL() { return 5; }'), 'http://x.vn/')).toThrow(ProxySetupError);
  });

  it('mã trong tệp PAC không với tới process hay require của máy này', () => {
    const probe = new PacScript(`function FindProxyForURL() {
      var reach = [typeof process, typeof require, typeof globalThis.process];
      try { reach.push(typeof this.constructor.constructor('return process')()); } catch (e) { reach.push('chặn'); }
      return reach.join('|');
    }`);
    const result = find(probe, 'http://x.vn/');
    expect(result).not.toMatch(/object/);
    expect(result.startsWith('undefined|undefined|undefined')).toBe(true);
  });
});

describe('bộ chạy PAC có nhớ đệm', () => {
  const target = new URL('https://bgrc.example.vn/api');

  it('chỉ tải tệp một lần trong thời hạn nhớ đệm, tải lại khi hết hạn', async () => {
    let downloads = 0;
    let clock = 0;
    const evaluate = createPacEvaluator({ fetchSource: async () => { downloads += 1; return 'function FindProxyForURL() { return "PROXY p.vn:1"; }'; }, ttlMs: 1_000, now: () => clock });
    await evaluate('http://x/p.pac', target, 'pac');
    await evaluate('http://x/p.pac', target, 'pac');
    expect(downloads).toBe(1);
    clock = 2_000;
    await evaluate('http://x/p.pac', target, 'pac');
    expect(downloads).toBe(2);
  });

  it('tải lại thất bại mà còn bản cũ thì dùng bản cũ, chưa có bản nào thì báo lỗi', async () => {
    let failing = false;
    let clock = 0;
    const evaluate = createPacEvaluator({
      fetchSource: async () => { if (failing) throw new ProxySetupError('PROXY_PAC_FAILED', 'mất mạng'); return 'function FindProxyForURL() { return "PROXY p.vn:1"; }'; },
      ttlMs: 1_000, now: () => clock,
    });
    await expect(createPacEvaluator({ fetchSource: async () => { throw new ProxySetupError('PROXY_PAC_FAILED', 'mất mạng'); } })('http://y/p.pac', target, 'pac')).rejects.toThrow(/mất mạng/);
    await evaluate('http://x/p.pac', target, 'pac');
    failing = true;
    clock = 5_000;
    expect(await evaluate('http://x/p.pac', target, 'pac')).toMatchObject([{ host: 'p.vn', port: 1 }]);
  });

  it('chỉ tra tên máy khi tệp PAC có dùng hàm cần DNS', async () => {
    const evaluate = createPacEvaluator({ fetchSource: async () => 'function FindProxyForURL(u, h) { return isInNet(h, "127.0.0.0", "255.0.0.0") ? "DIRECT" : "PROXY p.vn:1"; }' });
    expect(await evaluate('http://x/p.pac', new URL('http://localhost/'), 'pac')).toEqual([DIRECT]);
  });
});

describe('tự dò WPAD', () => {
  it('thử wpad, rồi wpad theo miền của máy, và nhớ kết quả', async () => {
    const tried: string[] = [];
    const detect = createPacDetector(async url => { tried.push(url); if (!url.includes('wpad.congty.vn')) throw new Error('không có'); return ''; }, { USERDNSDOMAIN: 'CONGTY.VN' });
    expect(await detect()).toBe('http://wpad.congty.vn/wpad.dat');
    expect(await detect()).toBe('http://wpad.congty.vn/wpad.dat');
    expect(tried).toEqual(['http://wpad/wpad.dat', 'http://wpad.congty.vn/wpad.dat']);
  });

  it('không thấy tệp nào thì trả null', async () => {
    const detect = createPacDetector(async () => { throw new Error('không có'); }, {});
    expect(await detect()).toBeNull();
  });
});
