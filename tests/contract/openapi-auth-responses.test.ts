import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { generateTotpCode } from '../../server/src/security/totp';
import { accounts } from '../e2e/auth-helpers.mjs';
import { violations, type Json } from './schema-violations';

/**
 * Route xác thực và bảo mật quản trị được đối chiếu với `docs/openapi.json`: đăng nhập, đổi mật khẩu,
 * cấp và xác nhận Authenticator, cấp mã khôi phục, đổi chính sách MFA.
 *
 * Bài không viết ra mật khẩu hay mã nào. Mật khẩu hiện tại lấy từ tài khoản mẫu của bộ e2e, mật khẩu
 * mới sinh ngẫu nhiên lúc chạy, và thông báo lỗi chỉ nêu phương thức, route và mã trạng thái, không
 * kèm thân phản hồi (thân của vài route này chứa bí mật Authenticator hoặc mã khôi phục).
 *
 * `POST /auth/refresh` không có ở đây: nhánh trả 200 cần Supabase, còn kho cục bộ luôn trả lỗi.
 */

const ORIGIN = 'http://localhost:3000';
const admin = { 'x-user-id': 'user-admin' };

describe('OpenAPI response schemas: xác thực và bảo mật quản trị', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => { await app.ready(); });
  afterAll(async () => { await app.close(); });

  const expectMatches = (method: string, route: string, status: number, actual: number, body: unknown): void => {
    expect(actual, `${method} ${route} trả ${actual}`).toBe(status);
    const schema = document.paths[route]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, `${method} ${route} chưa khai báo thân phản hồi ${status}`).toBeDefined();
    expect(violations(schema!, body, components), `${method} ${route}`).toEqual([]);
  };

  it('đăng nhập rồi đổi mật khẩu bằng phiên cookie', async () => {
    const account = accounts.internalOfficer;
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: account.credentials });
    expectMatches('POST', '/api/v1/auth/login', 200, login.statusCode, login.json());

    const session = login.cookies.find(cookie => cookie.name === 'audit_bgs_session')!.value;
    const csrf = login.cookies.find(cookie => cookie.name === 'audit_bgs_csrf')!.value;
    const changed = await app.inject({
      method: 'POST', url: '/api/v1/auth/password',
      headers: { cookie: `audit_bgs_session=${session}; audit_bgs_csrf=${csrf}`, origin: ORIGIN, 'x-csrf-token': csrf },
      payload: { currentPassword: account.credentials.password, password: `${randomBytes(12).toString('base64url')}aA1!` },
    });
    expectMatches('POST', '/api/v1/auth/password', 200, changed.statusCode, changed.json());
  });

  it('cấp, xác nhận Authenticator, cấp mã khôi phục và đổi chính sách MFA', async () => {
    const userId = 'user-branch-635';
    const issued = await app.inject({ method: 'PUT', url: `/api/v1/admin/users/${userId}/authenticator`, headers: admin, payload: { enabled: true } });
    expectMatches('PUT', '/api/v1/admin/users/{id}/authenticator', 200, issued.statusCode, issued.json());

    const confirmed = await app.inject({
      method: 'POST', url: `/api/v1/admin/users/${userId}/authenticator/confirm`, headers: admin,
      payload: { code: generateTotpCode(issued.json().setup.secret) },
    });
    expectMatches('POST', '/api/v1/admin/users/{id}/authenticator/confirm', 200, confirmed.statusCode, confirmed.json());

    const codes = await app.inject({ method: 'POST', url: `/api/v1/admin/users/${userId}/authenticator/recovery-codes`, headers: admin });
    expectMatches('POST', '/api/v1/admin/users/{id}/authenticator/recovery-codes', 200, codes.statusCode, codes.json());
    expect(codes.json().codes.length, 'phải có ít nhất một mã khôi phục để bài không chỉ kiểm phản hồi rỗng').toBeGreaterThan(0);

    const current = await app.inject({ method: 'GET', url: '/api/v1/admin/security-settings', headers: admin });
    expect(current.statusCode).toBe(200);
    const policy = await app.inject({ method: 'PUT', url: '/api/v1/admin/security-settings', headers: admin, payload: { mfaPolicy: current.json().settings.mfaPolicy } });
    expectMatches('PUT', '/api/v1/admin/security-settings', 200, policy.statusCode, policy.json());

    // Dọn lại để tài khoản mẫu không còn bí mật Authenticator trong trạng thái của tệp này.
    const revoked = await app.inject({ method: 'PUT', url: `/api/v1/admin/users/${userId}/authenticator`, headers: admin, payload: { enabled: false } });
    expect(revoked.statusCode).toBe(200);
  });
});
