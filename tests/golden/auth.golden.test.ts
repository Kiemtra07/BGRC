import { afterAll, describe, it } from 'vitest';
import { app } from '../../server/src/app';
import { accounts } from '../e2e/auth-helpers.mjs';
import { openGolden } from './golden-file';

/**
 * Kịch bản vàng về xác thực và phiên: đăng nhập, cookie, CSRF, đổi mật khẩu, khóa tạm. Chỉ ghi trạng thái
 * HTTP, mã lỗi và vai trò, không bao giờ ghi mật khẩu hay mã phiên. Dùng các tài khoản mẫu của dữ liệu thử
 * (`tests/e2e/auth-helpers.mjs`); mỗi tệp test có bản trạng thái riêng nên khóa tạm ở đây không lan sang test khác.
 */

const { expectGolden, finishGolden } = openGolden('auth.golden', '# Kịch bản vàng xác thực và phiên. Sinh bằng: UPDATE_GOLDEN=1 npm run test:golden. Không sửa tay.');
afterAll(async () => { finishGolden(); await app.close(); });

const ORIGIN = 'http://localhost:3000';

interface Outcome { status: number; code: string }
const outcomeOf = (response: { statusCode: number; json(): unknown; body: string }): Outcome => {
  let code = '';
  if (response.statusCode >= 400) {
    try { code = (response.json() as { code?: string }).code ?? '?'; } catch { code = '?'; }
  }
  return { status: response.statusCode, code };
};
const show = ({ status, code }: Outcome): string => (code ? `${status} ${code}` : String(status));

type Credentials = { username: string; password: string };
const login = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload });

async function session(credentials: Credentials) {
  const response = await login(credentials);
  if (response.statusCode !== 200) throw new Error(`Đăng nhập mẫu thất bại: ${response.statusCode}`);
  const token = response.cookies.find(cookie => cookie.name === 'audit_bgs_session')!.value;
  const csrf = response.cookies.find(cookie => cookie.name === 'audit_bgs_csrf')!.value;
  return {
    cookie: `audit_bgs_session=${token}; audit_bgs_csrf=${csrf}`,
    csrf,
    json: (response.json() as { user: { id: string; roles: string[] } }).user,
  };
}

const withSession = (s: { cookie: string; csrf: string }, extra: Record<string, string> = {}) => ({ cookie: s.cookie, origin: ORIGIN, 'x-csrf-token': s.csrf, ...extra });
const me = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/v1/me', headers });

describe('kịch bản vàng xác thực', () => {
  it('A01 đăng nhập: tài khoản mẫu, sai thông tin, thiếu trường', async () => {
    const lines: string[] = [];
    for (const [name, account] of Object.entries(accounts)) {
      const response = await login(account.credentials);
      const user = (response.json() as { user?: { id: string; roles: string[]; portal: string } }).user;
      lines.push(`${name.padEnd(17)} ${show(outcomeOf(response))} id=${user?.id} vai trò=${user?.roles.join('+')} cổng=${user?.portal}`);
    }
    const { username, password } = accounts.branchInput.credentials;
    const cases: Array<[string, Record<string, unknown>]> = [
      ['sai mật khẩu', { username, password: `${password}x` }],
      ['tên đăng nhập không có', { username: 'khong.co.nguoi.nay', password }],
      ['tên viết hoa', { username: username.toUpperCase(), password }],
      ['tên có khoảng trắng hai đầu', { username: `  ${username}  `, password }],
      ['dạng email', { username: `${username}@bidv.com.vn`, password }],
      ['thiếu mật khẩu', { username }],
      ['thiếu tên đăng nhập', { password }],
      ['mật khẩu rỗng', { username, password: '' }],
      ['thân yêu cầu rỗng', {}],
    ];
    for (const [title, payload] of cases) lines.push(`${title.padEnd(30)} ${show(outcomeOf(await login(payload)))}`);
    const wrongPassword = await login({ username, password: `${password}x` });
    const unknownUser = await login({ username: 'khong.co.nguoi.nay', password });
    lines.push(`sai mật khẩu và tên không có trả cùng một thân lỗi: ${wrongPassword.body === unknownUser.body}`);
    expectGolden('A01 đăng nhập', lines);
  });

  it('A02 cookie phiên: cờ bảo vệ và vòng đời đăng nhập, đọc, đăng xuất', async () => {
    const response = await login(accounts.branchController.credentials);
    const sessionCookie = response.cookies.find(cookie => cookie.name === 'audit_bgs_session')!;
    const csrfCookie = response.cookies.find(cookie => cookie.name === 'audit_bgs_csrf')!;
    const lines = [
      `cookie phiên: HttpOnly=${sessionCookie.httpOnly} SameSite=${sessionCookie.sameSite} Path=${sessionCookie.path} Max-Age=${sessionCookie.maxAge}`,
      `cookie CSRF: HttpOnly=${csrfCookie.httpOnly ?? false} SameSite=${csrfCookie.sameSite} Path=${csrfCookie.path} Max-Age=${csrfCookie.maxAge}`,
    ];
    const s = await session(accounts.branchController.credentials);
    lines.push(`đọc /me khi có phiên: ${show(outcomeOf(await me({ cookie: s.cookie })))} id=${s.json.id}`);
    lines.push(`đọc /me khi không có cookie: ${show(outcomeOf(await me({})))}`);
    lines.push(`đọc /me với mã phiên giả: ${show(outcomeOf(await me({ cookie: 'audit_bgs_session=ma-phien-khong-co-that' })))}`);
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: withSession(s) });
    const cleared = [logout.headers['set-cookie']].flat().map(item => String(item).split(';')[0]).join(' | ');
    lines.push(`đăng xuất: ${show(outcomeOf(logout))}, xóa cookie: ${cleared}`);
    lines.push(`đọc /me sau khi đăng xuất, cùng cookie cũ: ${show(outcomeOf(await me({ cookie: s.cookie })))}`);
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: withSession(s) });
    lines.push(`đăng xuất lần hai với phiên đã hủy: ${show(outcomeOf(again))}`);
    lines.push(`làm mới phiên khi không dùng Supabase: ${show(outcomeOf(await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { origin: ORIGIN } })))}`);
    expectGolden('A02 cookie và vòng đời phiên', lines);
  });

  it('A03 bảo vệ CSRF cho thao tác ghi bằng cookie', async () => {
    const s = await session(accounts.branchController.credentials);
    const wrongPassword = { currentPassword: 'mat-khau-hien-tai-sai', password: 'Mat-khau-moi-dai-2026' };
    const write = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/v1/auth/password', headers, payload: wrongPassword });
    const lines = [
      `không có Origin: ${show(outcomeOf(await write({ cookie: s.cookie, 'x-csrf-token': s.csrf })))}`,
      `Origin của trang khác: ${show(outcomeOf(await write({ cookie: s.cookie, origin: 'https://trang-la.example.com', 'x-csrf-token': s.csrf })))}`,
      `đúng Origin, thiếu mã CSRF: ${show(outcomeOf(await write({ cookie: s.cookie, origin: ORIGIN })))}`,
      `đúng Origin, mã CSRF sai: ${show(outcomeOf(await write({ cookie: s.cookie, origin: ORIGIN, 'x-csrf-token': `${s.csrf}x` })))}`,
      `đúng Origin, đúng mã CSRF (tới được nghiệp vụ, mật khẩu hiện tại sai): ${show(outcomeOf(await write(withSession(s))))}`,
      `thao tác đọc không cần Origin hay mã CSRF: ${show(outcomeOf(await me({ cookie: s.cookie })))}`,
      `thao tác ghi không dùng cookie (cầu nối tiêu đề x-user-id của môi trường test) không bị kiểm CSRF: ${show(outcomeOf(await write({ 'x-user-id': s.json.id })))}`,
    ];
    expectGolden('A03 CSRF', lines);
  });

  it('A04 đổi mật khẩu: luật độ dài, mật khẩu hiện tại, thu hồi phiên khác, mật khẩu cũ hết hiệu lực', async () => {
    const { username, password: oldPassword } = accounts.branchController.credentials;
    const newPassword = 'Mat-khau-moi-so-hai-2026';
    const first = await session({ username, password: oldPassword });
    const second = await session({ username, password: oldPassword });
    const change = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/auth/password', headers: withSession(first), payload });
    const lines = [
      `mật khẩu mới 11 ký tự: ${show(outcomeOf(await change({ currentPassword: oldPassword, password: 'Ngan-11-kt!' })))}`,
      `mật khẩu mới 12 ký tự nhưng mật khẩu hiện tại sai: ${show(outcomeOf(await change({ currentPassword: `${oldPassword}x`, password: 'Du-12-ky-tu!' })))}`,
      `thiếu mật khẩu hiện tại: ${show(outcomeOf(await change({ password: 'Du-12-ky-tu!' })))}`,
      `thiếu mật khẩu mới: ${show(outcomeOf(await change({ currentPassword: oldPassword })))}`,
      `mật khẩu mới dài 201 ký tự: ${show(outcomeOf(await change({ currentPassword: oldPassword, password: 'a'.repeat(201) })))}`,
    ];
    lines.push(`đổi đúng: ${show(outcomeOf(await change({ currentPassword: oldPassword, password: newPassword })))}`);
    lines.push(`phiên vừa đổi mật khẩu, sau khi đổi (cũng bị thu hồi): ${show(outcomeOf(await me({ cookie: first.cookie })))}`);
    lines.push(`phiên khác của cùng người dùng: ${show(outcomeOf(await me({ cookie: second.cookie })))}`);
    lines.push(`đăng nhập bằng mật khẩu cũ: ${show(outcomeOf(await login({ username, password: oldPassword })))}`);
    lines.push(`đăng nhập bằng mật khẩu mới: ${show(outcomeOf(await login({ username, password: newPassword })))}`);
    expectGolden('A04 đổi mật khẩu', lines);
  });

  it('A05 khóa tạm sau nhiều lần sai, kể cả tên không tồn tại, và không lan sang tài khoản khác', async () => {
    const { username, password } = accounts.internalOfficer.credentials;
    const sequence: string[] = [];
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      sequence.push(`${attempt}:${show(outcomeOf(await login({ username, password: `sai-lan-${attempt}` })))}`);
    }
    const lines = [
      `chín lần sai liên tiếp: ${sequence.join(' ')}`,
      `đúng mật khẩu khi đang bị khóa: ${show(outcomeOf(await login({ username, password })))}`,
      `cùng tên viết hoa khi đang bị khóa: ${show(outcomeOf(await login({ username: username.toUpperCase(), password })))}`,
      `tài khoản khác không bị khóa lây: ${show(outcomeOf(await login(accounts.branchInput.credentials)))}`,
    ];
    const ghost: string[] = [];
    for (let attempt = 1; attempt <= 9; attempt += 1) ghost.push(`${attempt}:${show(outcomeOf(await login({ username: 'ten.khong.ton.tai', password: `sai-lan-${attempt}` })))}`);
    lines.push(`tên không tồn tại cũng đếm và khóa như tên thật: ${ghost.join(' ')}`);
    expectGolden('A05 khóa tạm', lines);
  });
});
