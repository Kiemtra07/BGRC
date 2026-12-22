import { requireAdmin } from '../security/access-control';
import { getCurrentUser } from '../runtime/access';
import { FastifyRequest, FastifyInstance } from 'fastify';
import {
  SecuritySettingsSchema,
  mfaPolicyCovers,
  mfaPolicyLabels,
  SecuritySettingsResponse,
} from '../../../shared/contracts';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { requireRecentStepUp } from '../runtime/auth-session';
import { applyAuthenticatorProjection, isAuthenticatorConfirmed } from '../runtime/credentials';
import { persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';

/** Chính sách bảo mật chung: quyết định ai phải nhập mã Google Authenticator khi đăng nhập. */
function securitySettingsResponse(): SecuritySettingsResponse {
  const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
  const covered = appState.appUsers.filter(user => user.isActive && mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal));
  return {
    settings: appState.securitySettings,
    coveredUserCount: covered.length,
    pendingEnrolment: covered
      .filter(user => !configured.has(user.id))
      .map(user => ({ id: user.id, fullName: user.fullName, email: user.email, portal: user.portal })),
    enrolment: appState.appUsers
      .filter(user => user.isActive)
      .map(user => ({
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        portal: user.portal,
        configured: configured.has(user.id),
        covered: mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal),
      }))
      .sort((a, b) => Number(b.covered) - Number(a.covered) || Number(a.configured) - Number(b.configured) || a.fullName.localeCompare(b.fullName, 'vi')),
  };
}

export function registerAdminSecurityRoutes(app: FastifyInstance): void {

  app.get('/api/v1/admin/security-settings', async (req) => {
    requireAdmin(getCurrentUser(req));
    return securitySettingsResponse();
  });

  app.put('/api/v1/admin/security-settings', async (req: FastifyRequest<{ Body: unknown }>) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = SecuritySettingsSchema.parse(req.body);
    const previous = appState.securitySettings.mfaPolicy;
    const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map(item => item.userId));
    const pendingEnrolment = appState.appUsers.filter(user => user.isActive && mfaPolicyCovers(body.mfaPolicy, user.portal) && !configured.has(user.id));
    if (pendingEnrolment.length > 0) {
      throw new HttpProblem(409, 'MFA_ENROLMENT_INCOMPLETE', 'Chưa hoàn tất ghi danh Authenticator', `Không thể áp chính sách khi còn ${pendingEnrolment.length} tài khoản chưa xác nhận Google Authenticator.`);
    }
    appState.securitySettings = {
      mfaPolicy: body.mfaPolicy,
      updatedAt: new Date().toISOString(),
      updatedByUserId: actor.id,
      updatedByName: actor.fullName,
    };
    applyAuthenticatorProjection();
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_MFA_POLICY_CHANGED',
      outcome: 'SUCCESS',
      subject: actor.username,
      detail: `Đổi chính sách Google Authenticator: ${mfaPolicyLabels[previous]} → ${mfaPolicyLabels[body.mfaPolicy]}.`,
    });
    await persistLocalState();
    return securitySettingsResponse();
  });
}
