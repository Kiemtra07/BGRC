import { getCurrentUser } from '../runtime/access';
import { requireAdmin } from '../security/access-control';
import { createGoogleDriveOAuthState, verifyGoogleDriveOAuthState, encryptGoogleDriveRefreshToken } from '../security/google-drive-oauth-state';
import { googleDriveService } from '../adapters/google-drive';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { HttpProblem } from '../http/problem';
import { appState } from '../runtime/state';
import { googleOAuthEncryptionKey } from '../runtime/credentials';
import { persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';

function googleOAuthStateSecret(): string {
  const secret = process.env.GOOGLE_OAUTH_STATE_SECRET;
  if (!secret || secret.length < 16) throw new HttpProblem(503, 'GOOGLE_OAUTH_NOT_CONFIGURED', 'OAuth Google Drive chưa được cấu hình', 'Thiếu GOOGLE_OAUTH_STATE_SECRET trên máy chủ.');
  return secret;
}

export function registerIntegrationRoutes(app: FastifyInstance): void {

  app.get('/api/v1/integrations/google-drive/connect', async (req, reply) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const state = createGoogleDriveOAuthState({ userId: user.id, secret: googleOAuthStateSecret() });
    return reply.redirect(googleDriveService.createOAuthAuthorizationUrl(state));
  });

  app.get('/api/v1/integrations/google-drive/callback', async (req: FastifyRequest<{
    Querystring: { code?: string; error?: string; state?: string };
  }>, reply) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    if (req.query.error) throw new HttpProblem(422, 'GOOGLE_OAUTH_DENIED', 'Kết nối Google Drive bị từ chối', 'Tài khoản Google không chấp thuận quyền truy cập Drive.');
    if (!req.query.code || !req.query.state) throw new HttpProblem(422, 'GOOGLE_OAUTH_CALLBACK_INVALID', 'OAuth callback không hợp lệ', 'Google không trả authorization code hoặc state.');
    const state = verifyGoogleDriveOAuthState({ state: req.query.state, secret: googleOAuthStateSecret() });
    if (state.userId !== user.id) throw new HttpProblem(403, 'GOOGLE_OAUTH_STATE_USER_MISMATCH', 'OAuth callback không hợp lệ', 'Kết nối Google Drive phải được hoàn tất bởi đúng quản trị viên đã bắt đầu.');
    const refreshToken = await googleDriveService.exchangeOAuthCode(req.query.code);
    try {
      appState.googleDriveOAuthCredential = {
        encryptedRefreshToken: encryptGoogleDriveRefreshToken(refreshToken, googleOAuthEncryptionKey()),
        connectedByUserId: user.id,
        connectedAt: new Date().toISOString(),
      };
    } catch {
      googleDriveService.setOAuthRefreshToken(undefined);
      throw new HttpProblem(503, 'GOOGLE_OAUTH_TOKEN_STORAGE_FAILED', 'Không thể lưu kết nối Google Drive', 'Kiểm tra GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY rồi kết nối lại.');
    }
    recordUserSecurityEvent(req, user, {
      type: 'ADMIN_GOOGLE_DRIVE_CONNECTED',
      outcome: 'SUCCESS',
      detail: 'Đấu nối Google Drive cá nhân làm kho minh chứng.',
    });
    await persistLocalState();
    return reply.type('text/html; charset=utf-8').send('<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Google Drive đã kết nối</title></head><body><p>Đã kết nối Google Drive cá nhân. Bạn có thể đóng cửa sổ này và quay lại AuditBGS.</p></body></html>');
  });
}
