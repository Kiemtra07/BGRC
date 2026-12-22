import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Phải chạy trước mọi lệnh nhập: bộ chuyển đổi Supabase chỉ được dựng khi nạp mô-đun, theo biến môi trường lúc đó.
// Địa chỉ và khóa dưới đây là giá trị giả cho test; không có lời gọi mạng nào, vì `refreshSession` bị thay.
vi.hoisted(() => {
  process.env.AUTH_MODE = 'supabase';
  process.env.SUPABASE_URL = 'https://supabase-gia-lap.invalid';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'khoa-gia-lap-cho-test';
});

import { app } from '../../server/src/app';
import { buildOpenApi } from '../../server/src/openapi/build-openapi';
import { supabaseAuthAdapter } from '../../server/src/runtime/auth-session';
import { appState } from '../../server/src/runtime/state';
import { violations, type Json } from './schema-violations';

/**
 * `POST /auth/refresh` chỉ trả 200 khi máy chủ chạy ở chế độ Supabase và Supabase cấp phiên mới. Bài này
 * dựng ứng dụng ở chế độ Supabase với cấu hình giả, thay `refreshSession` bằng phiên giả có đúng hình dạng
 * của bộ chuyển đổi, và so phản hồi của ROUTE với `docs/openapi.json`. Nó không chứng minh Supabase thật
 * trả đúng hình dạng đó; phần đó vẫn phải thử ở staging.
 */
describe('OpenAPI response schemas: làm mới phiên Supabase', () => {
  const document = buildOpenApi().document as Json;
  const components = document.components.schemas as Json;

  beforeAll(async () => {
    await app.ready();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('cấp phiên mới cho tài khoản đang hoạt động', async () => {
    expect(supabaseAuthAdapter, 'ứng dụng phải đang ở chế độ Supabase').toBeDefined();
    const account = appState.appUsers.find(item => item.id === 'user-admin' && item.isActive);
    expect(account).toBeDefined();
    vi.spyOn(supabaseAuthAdapter!, 'refreshSession').mockResolvedValue({
      accessToken: 'access-gia-lap', refreshToken: 'refresh-moi-gia-lap', expiresIn: 3600,
      user: { id: 'supabase-user-gia-lap', email: account!.email },
    } as never);

    const csrf = 'ma-csrf-gia-lap-cho-test';
    const response = await app.inject({
      method: 'POST', url: '/api/v1/auth/refresh',
      headers: { cookie: `audit_bgs_supabase_refresh=refresh-cu-gia-lap; audit_bgs_csrf=${csrf}`, origin: 'http://localhost:3000', 'x-csrf-token': csrf },
    });

    expect(response.statusCode, response.body.slice(0, 300)).toBe(200);
    const schema = document.paths['/api/v1/auth/refresh']?.post?.responses?.['200']?.content?.['application/json']?.schema as Json | undefined;
    expect(schema, 'POST /api/v1/auth/refresh chưa khai báo thân phản hồi 200').toBeDefined();
    expect(violations(schema!, response.json(), components), 'POST /api/v1/auth/refresh').toEqual([]);
    expect(response.json().user.id).toBe('user-admin');
  });
});
