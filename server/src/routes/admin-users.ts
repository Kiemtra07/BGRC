import { requireCatalogManager, getCurrentUser } from '../runtime/access';
import { adminUsersResponse } from '../runtime/projections';
import { FastifyRequest, FastifyInstance } from 'fastify';
import { requireAdmin, hasFindingAccess } from '../security/access-control';
import {
  CreateUserSchema,
  BulkUserImportSchema,
  BulkUserImportResult,
  UpdateUserDTO,
  UpdateUserSchema,
  UserOpenItems,
  UpdateAuthenticatorSchema,
  mfaPolicyCovers,
  mfaPolicyLabels,
  UpdateAuthenticatorResponse,
  ConfirmAuthenticatorEnrollmentSchema,
  ConfirmAuthenticatorEnrollmentResponse,
  ResetUserPasswordSchema,
  CreatedUserResponse,
  UserProfile,
  OpenApprovalItem,
  HandoverRecipientOption,
  HANDOVER_MAX_ITEMS,
} from '../../../shared/contracts';
import crypto from 'node:crypto';
import { normalizeProblem, HttpProblem } from '../http/problem';
import { appState } from '../runtime/state';
import {
  generateTotpSecret,
  encryptTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  decryptTotpSecret,
} from '../security/totp';
import { hashPassword } from '../security/password';
import { approvalStagesHeldBy, eligibleRecipientsForStage } from '../modules/workflow/approval-assignment';
import { requireRecentStepUp, supabaseAuthAdapter } from '../runtime/auth-session';
import { resolveUserAssignment } from '../runtime/user-assignment';
import { HANDOVER_INELIGIBLE_MESSAGE, requireHandoverUser } from '../runtime/handover';
import { applyAuthenticatorProjection, authenticatorEncryptionKey, generateTemporaryPassword, isAuthenticatorConfirmed, normalizeRecoveryCode } from '../runtime/credentials';
import type { UserAssignmentInput } from '../runtime/user-assignment';
import { clearLoginFailures } from '../runtime/login-security';
import { idempotencyContext } from '../runtime/idempotency';
import { persistLocalState, recordUserSecurityEvent } from '../runtime/persistence';
import { createUserAccount } from '../runtime/user-accounts';
import { findingStore } from '../runtime/finding-store';

function formatRecoveryCode(): string {
  return crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{1,4}/g)!.join('-');
}

function hasUserAssignmentUpdate(input: UserAssignmentInput): boolean {
  return ['internalTeamId', 'teamRole', 'clusterId', 'clusterName', 'branchCode', 'departmentId', 'department']
    .some(key => Object.prototype.hasOwnProperty.call(input, key));
}

/**
 * Người đang giữ hồ sơ ở bước duyệt không được khóa, xóa hay chuyển chi nhánh: hồ sơ ghim vào họ sẽ
 * đứng yên vì không ai khác duyệt được. Kiểm tra trên toàn bộ hồ sơ, không theo phạm vi của quản trị viên.
 */
function assertNoOpenApprovalItems(user: UserProfile, action: string): void {
  const held = approvalStagesHeldBy(findingStore.scanAll(), user.id);
  if (!held.length) return;
  throw new HttpProblem(
    409,
    'USER_HAS_OPEN_ITEMS',
    'Tài khoản còn hồ sơ đang giữ',
    `${user.fullName} còn ${held.length} hồ sơ đang giữ ở bước duyệt. Hãy bàn giao hồ sơ trước khi ${action}.`,
  );
}

/** Hồ sơ người dùng đang giữ, giới hạn trong phạm vi của người xem; có người nhận thì đánh dấu hồ sơ nào chuyển được. */
function openItemsOf(user: UserProfile, viewer: UserProfile, recipient?: UserProfile): UserOpenItems {
  const held = approvalStagesHeldBy(findingStore.scanAll(), user.id);
  const visible = held.filter(entry => hasFindingAccess(viewer, entry.finding));
  const eligibleCounts = new Map<string, number>();
  const items: OpenApprovalItem[] = [];
  for (const { finding, stage, isCurrentStage } of visible) {
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appState.appUsers);
    for (const candidate of eligible) eligibleCounts.set(candidate.id, (eligibleCounts.get(candidate.id) ?? 0) + 1);
    const transferable = recipient ? eligible.some(candidate => candidate.id === recipient.id) : undefined;
    items.push({
      findingId: finding.id,
      cif: finding.cif,
      customerName: finding.customerName,
      errorCode: finding.errorCode,
      branchCode: finding.branchCode,
      branchName: finding.branchName,
      workflowStatus: finding.workflowStatus,
      deadlineDate: finding.deadlineDate,
      version: finding.version,
      stage,
      isCurrentStage,
      ...(recipient ? { transferable, blockedReason: transferable ? undefined : HANDOVER_INELIGIBLE_MESSAGE } : {}),
    });
  }
  items.sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate) || left.cif.localeCompare(right.cif));
  const recipientOptions: HandoverRecipientOption[] = appState.appUsers
    .filter(candidate => eligibleCounts.has(candidate.id))
    .map(candidate => ({
      id: candidate.id,
      fullName: candidate.fullName,
      department: candidate.department,
      eligibleCount: eligibleCounts.get(candidate.id)!,
    }))
    .sort((left, right) => right.eligibleCount - left.eligibleCount || left.fullName.localeCompare(right.fullName, 'vi'));
  return {
    userId: user.id,
    fullName: user.fullName,
    items: items.slice(0, HANDOVER_MAX_ITEMS),
    total: held.length,
    hiddenOutOfScope: held.length - visible.length,
    recipientOptions,
    acceptedTargets: appState.workspaceAccepted.filter(target => target.userId === user.id).length,
    watchTargets: appState.workspaceWatchTargets.filter(target => target.userId === user.id).length,
  };
}

export function registerAdminUserRoutes(app: FastifyInstance): void {

  app.get('/api/v1/admin/users', async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return adminUsersResponse();
  });

  app.post('/api/v1/admin/users', async (req: FastifyRequest<{ Body: unknown }>) => {
    requireAdmin(getCurrentUser(req));
    await requireRecentStepUp(req);
    const response = await createUserAccount(req, CreateUserSchema.parse(req.body));
    await persistLocalState();
    return response;
  });

  app.post('/api/v1/admin/users/imports/commit', async (req: FastifyRequest<{ Body: unknown }>, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = BulkUserImportSchema.parse(req.body);
    const idempotency = await idempotencyContext<BulkUserImportResult>(req, actor, body);
    if (idempotency.replay) return reply.code(201).send(idempotency.replay);

    const batchId = `user-import-${crypto.randomUUID()}`;
    const result: BulkUserImportResult = { batchId, created: [], failed: [] };
    for (const row of body.rows) {
      try {
        const created = await createUserAccount(req, row.user);
        result.created.push({ rowNumber: row.rowNumber, ...created });
      } catch (error) {
        const problem = normalizeProblem(error);
        if (problem.status >= 500) throw error;
        result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
      }
    }

    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_USER_IMPORT_COMMITTED',
      outcome: 'SUCCESS',
      subject: batchId,
      detail: `Nhập theo lô: tạo ${result.created.length} tài khoản, ${result.failed.length} dòng không tạo.`,
    });
    await persistLocalState({
      completeIdempotency: { context: idempotency, response: result, status: 201 },
    });
    return reply.code(201).send(result);
  });

  app.patch('/api/v1/admin/users/:id', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body: UpdateUserDTO = UpdateUserSchema.parse(req.body);
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    if (user.id === actor.id && body.isActive === false) throw new HttpProblem(409, 'USER_SELF_LOCK', 'Không thể tự khóa tài khoản', 'Hãy cấp quyền cho một quản trị viên khác trước.');
    const changesBranch = body.branchCode !== undefined && (body.branchCode ?? undefined) !== user.branchCode;
    if (body.isActive === false && user.isActive) assertNoOpenApprovalItems(user, 'khóa tài khoản');
    else if (changesBranch) assertNoOpenApprovalItems(user, 'chuyển sang chi nhánh khác');
    if (body.email && appState.appUsers.some(item => item.id !== user.id && item.email.toLocaleLowerCase('en-US') === body.email!.toLocaleLowerCase('en-US'))) {
      throw new HttpProblem(409, 'USER_EMAIL_EXISTS', 'Email đã được sử dụng', 'Đã tồn tại tài khoản với email này.');
    }
    if (body.username && appState.appUsers.some(item => item.id !== user.id && item.username.toLocaleLowerCase('vi-VN') === body.username!.toLocaleLowerCase('vi-VN'))) {
      throw new HttpProblem(409, 'USER_NAME_EXISTS', 'Tên đăng nhập đã tồn tại', 'Chọn một tên đăng nhập khác.');
    }
    const previousTeamId = user.internalTeamId;
    const assignmentInput: UserAssignmentInput = hasUserAssignmentUpdate(body)
      ? body
      : {
          internalTeamId: user.internalTeamId,
          teamRole: user.teamRole,
          clusterId: user.branchCode
            ? appState.orgUnits.find(unit => unit.type === 'BRANCH' && unit.code === user.branchCode)?.parentId
            : undefined,
          clusterName: user.branchCode ? undefined : user.clusterName,
          branchCode: user.branchCode,
          department: user.department,
        };
    const assignment = resolveUserAssignment(user, assignmentInput);
    if (process.env.AUTH_MODE === 'supabase' && supabaseAuthAdapter && user.authUserId) {
      await supabaseAuthAdapter.updateUser(user.authUserId, {
        ...(body.email ? { email: body.email.toLocaleLowerCase('en-US'), email_confirm: true } : {}),
        ...(body.fullName !== undefined ? { user_metadata: { full_name: body.fullName } } : {}),
        ...(body.isActive !== undefined ? { ban_duration: body.isActive ? 'none' : '876000h' } : {}),
      });
    }
    if (body.email) user.email = body.email.toLocaleLowerCase('en-US');
    if (body.username) user.username = body.username.toLocaleLowerCase('vi-VN');
    if (body.fullName !== undefined) user.fullName = body.fullName;
    if (body.phone !== undefined) user.phone = body.phone;
    if (body.googleWorkspaceEmail !== undefined) {
      user.googleWorkspaceEmail = body.googleWorkspaceEmail ? body.googleWorkspaceEmail.toLocaleLowerCase('en-US') : undefined;
    }
    Object.assign(user, assignment);
    if (body.isActive !== undefined) user.isActive = body.isActive;
    if (previousTeamId && (previousTeamId !== user.internalTeamId || user.teamRole !== 'LEAD')) {
      const previousTeam = appState.orgUnits.find(unit => unit.id === previousTeamId);
      if (previousTeam?.leaderUserId === user.id) {
        previousTeam.leaderUserId = undefined;
        previousTeam.leaderName = undefined;
        previousTeam.updatedAt = new Date().toISOString();
      }
    }
    if (user.internalTeamId && user.teamRole === 'LEAD') {
      const nextTeam = appState.orgUnits.find(unit => unit.id === user.internalTeamId);
      if (nextTeam) {
        nextTeam.leaderUserId = user.id;
        nextTeam.leaderName = user.fullName;
        nextTeam.updatedAt = new Date().toISOString();
      }
    }
    if (body.isActive === false) {
      const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
      recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_DISABLED', outcome: 'SUCCESS', subject: user.username, detail: `Khóa tài khoản ${user.fullName}; thu hồi ${revokedSessions} phiên.` });
    } else {
      recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_UPDATED', outcome: 'SUCCESS', subject: user.username, detail: `Cập nhật hồ sơ tài khoản ${user.fullName}.` });
    }
    await persistLocalState();
    return { user };
  });

  app.delete('/api/v1/admin/users/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const index = appState.appUsers.findIndex(item => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    const user = appState.appUsers[index];
    if (user.id === actor.id) throw new HttpProblem(409, 'USER_SELF_DELETE', 'Không thể tự xóa tài khoản', 'Hãy cấp quyền cho một quản trị viên khác trước.');
    assertNoOpenApprovalItems(user, 'xóa tài khoản');
    if (process.env.AUTH_MODE === 'supabase' && supabaseAuthAdapter && user.authUserId) await supabaseAuthAdapter.deleteUser(user.authUserId, { shouldSoftDelete: true });
    appState.appUsers.splice(index, 1);
    appState.credentialDirectory = appState.credentialDirectory.filter(entry => entry.userId !== user.id);
    appState.authenticatorCredentials = appState.authenticatorCredentials.filter(entry => entry.userId !== user.id);
    await appState.sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, actor, { type: 'ADMIN_USER_DELETED', outcome: 'SUCCESS', subject: user.username, detail: `Xóa tài khoản ${user.fullName}.` });
    await persistLocalState();
    return reply.code(204).send();
  });

  app.get('/api/v1/admin/users/:id/open-items', async (req: FastifyRequest<{ Params: { id: string }; Querystring: { toUserId?: string } }>): Promise<UserOpenItems> => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    const user = requireHandoverUser(req.params.id, 'Tài khoản');
    const toUserId = typeof req.query?.toUserId === 'string' && req.query.toUserId ? req.query.toUserId : undefined;
    return openItemsOf(user, actor, toUserId ? requireHandoverUser(toUserId, 'Người nhận') : undefined);
  });

  /**
   * Cấp hoặc thu hồi mã thiết lập Google Authenticator cho một tài khoản.
   * Việc *bắt buộc* nhập mã do chính sách chung quyết định; endpoint này chỉ lo phần ghi danh,
   * vì mỗi người cần một secret riêng để quét QR. Secret chỉ trả về đúng một lần và phải được
   * xác nhận bằng một mã TOTP trước khi có hiệu lực.
   */
  app.put('/api/v1/admin/users/:id/authenticator', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = UpdateAuthenticatorSchema.parse(req.body);
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    // Revoking the secret of an account the policy still covers would lock that person out at the
    // next login with no way back in, so refuse instead of creating the dead end.
    if (!body.enabled && mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal)) {
      throw new HttpProblem(409, 'MFA_REQUIRED_BY_POLICY', 'Chính sách đang bắt buộc Authenticator', `Không thể thu hồi mã của ${user.fullName} khi chính sách hệ thống là "${mfaPolicyLabels[appState.securitySettings.mfaPolicy]}". Hãy đổi chính sách trước.`);
    }

    let setup: UpdateAuthenticatorResponse['setup'];
    const existing = appState.authenticatorCredentials.find(item => item.userId === user.id);
    if (body.enabled) {
      if (!existing) {
        const secret = generateTotpSecret();
        appState.authenticatorCredentials.push({
          userId: user.id,
          encryptedSecret: encryptTotpSecret(secret, authenticatorEncryptionKey()),
          issuedAt: new Date().toISOString(),
        });
        appState.usedTotpCounters = appState.usedTotpCounters.filter(record => record.userId !== user.id);
        setup = { secret, otpauthUri: buildOtpAuthUri(secret, user.email) };
      }
    } else {
      appState.authenticatorCredentials = appState.authenticatorCredentials.filter(item => item.userId !== user.id);
      appState.usedTotpCounters = appState.usedTotpCounters.filter(record => record.userId !== user.id);
      appState.recoveryCodeSets = appState.recoveryCodeSets.filter(record => record.userId !== user.id);
      user.authenticatorConfigured = false;
      const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
      recordUserSecurityEvent(req, actor, {
        type: 'ADMIN_AUTHENTICATOR_TOGGLED',
        outcome: 'SUCCESS',
        subject: user.username,
        detail: `Thu hồi mã Google Authenticator của ${user.fullName}; thu hồi ${revokedSessions} phiên.`,
      });
      await persistLocalState();
      return { user } satisfies UpdateAuthenticatorResponse;
    }

    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_AUTHENTICATOR_TOGGLED',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: setup
        ? `Cấp mã thiết lập Google Authenticator cho ${user.fullName}; đang chờ xác nhận mã TOTP.`
        : `Giữ nguyên cấu hình Google Authenticator hiện có của ${user.fullName}.`,
    });
    applyAuthenticatorProjection();
    await persistLocalState();
    return { user, ...(setup ? { setup } : {}) } satisfies UpdateAuthenticatorResponse;
  });

  /** Xác nhận thiết bị vừa quét secret trước khi credential có thể được dùng khi đăng nhập. */
  app.post('/api/v1/admin/users/:id/authenticator/confirm', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = ConfirmAuthenticatorEnrollmentSchema.parse(req.body);
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    const credential = appState.authenticatorCredentials.find(item => item.userId === user.id);
    if (!credential) throw new HttpProblem(409, 'MFA_ENROLMENT_NOT_STARTED', 'Chưa cấp mã Authenticator', 'Hãy cấp mã Google Authenticator trước khi xác nhận.');
    if (isAuthenticatorConfirmed(credential)) throw new HttpProblem(409, 'MFA_ALREADY_CONFIGURED', 'Authenticator đã được xác nhận', 'Tài khoản này đã hoàn tất ghi danh Google Authenticator.');

    let valid = false;
    try {
      valid = verifyTotpCode(decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey()), body.code, Date.now());
    } catch {
      throw new HttpProblem(503, 'MFA_CREDENTIAL_INVALID', 'Authenticator chưa sẵn sàng', 'Không thể đọc cấu hình Google Authenticator của tài khoản.');
    }
    if (!valid) throw new HttpProblem(401, 'MFA_INVALID_CODE', 'Mã Authenticator không hợp lệ', 'Nhập lại mã 6 chữ số đang hiển thị trong Google Authenticator.');

    credential.confirmedAt = new Date().toISOString();
    applyAuthenticatorProjection();
    const confirmedUser = appState.appUsers.find(item => item.id === user.id)!;
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_AUTHENTICATOR_ENROLLED',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: `Xác nhận thiết bị Google Authenticator cho ${user.fullName}.`,
    });
    await persistLocalState();
    return { user: confirmedUser } satisfies ConfirmAuthenticatorEnrollmentResponse;
  });

  /** Replaces the one-time recovery codes for a confirmed Authenticator credential. */
  app.post('/api/v1/admin/users/:id/authenticator/recovery-codes', async (req: FastifyRequest<{ Params: { id: string } }>) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    if (!appState.authenticatorCredentials.some(item => item.userId === user.id && isAuthenticatorConfirmed(item))) {
      throw new HttpProblem(409, 'MFA_ENROLMENT_INCOMPLETE', 'Chưa hoàn tất Authenticator', 'Chỉ tạo mã dự phòng sau khi thiết bị Google Authenticator đã được xác nhận.');
    }
    const codes = Array.from({ length: 10 }, formatRecoveryCode);
    appState.recoveryCodeSets = [
      ...appState.recoveryCodeSets.filter(item => item.userId !== user.id),
      { userId: user.id, codeHashes: await Promise.all(codes.map(code => hashPassword(normalizeRecoveryCode(code)))), issuedAt: new Date().toISOString() },
    ];
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_AUTHENTICATOR_RECOVERY_CODES_ISSUED',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: `Cấp lại 10 mã dự phòng Google Authenticator cho ${user.fullName}.`,
    });
    await persistLocalState();
    return { codes };
  });

  /** Đặt lại mật khẩu cho một tài khoản. Trả mật khẩu tạm khi quản trị viên không tự đặt. */
  app.post('/api/v1/admin/users/:id/password', async (req: FastifyRequest<{ Params: { id: string }; Body: unknown }>) => {
    requireAdmin(getCurrentUser(req));
    await requireRecentStepUp(req);
    const body = ResetUserPasswordSchema.parse(req.body ?? {});
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) {
      throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    }
    const temporaryPassword = body.password ? undefined : generateTemporaryPassword();
    const nextPassword = body.password ?? temporaryPassword!;
    if (process.env.AUTH_MODE === 'supabase') {
      if (!supabaseAuthAdapter || !user.authUserId) throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_LINKED', 'Tài khoản chưa liên kết Supabase', 'Hãy đồng bộ tài khoản Auth trước khi đặt lại mật khẩu.');
      await supabaseAuthAdapter.updateUser(user.authUserId, { password: nextPassword });
    } else {
      const passwordHash = await hashPassword(nextPassword);
      const existing = appState.credentialDirectory.find(item => item.userId === user.id);
      if (existing) existing.passwordHash = passwordHash;
      else appState.credentialDirectory.push({ userId: user.id, username: user.username.toLocaleLowerCase('vi-VN'), passwordHash });
    }

    // Đổi mật khẩu phải đá mọi phiên đang mở, nếu không người bị thu hồi vẫn dùng tiếp được.
    const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
    await clearLoginFailures(user.username.toLocaleLowerCase('vi-VN'));
    recordUserSecurityEvent(req, getCurrentUser(req), {
      type: 'ADMIN_USER_PASSWORD_RESET',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: `Đặt lại mật khẩu cho ${user.fullName}; thu hồi ${revokedSessions} phiên đang mở.`,
    });
    await persistLocalState();
    return { user, temporaryPassword } satisfies CreatedUserResponse;
  });

  /** Gửi email đặt lại mật khẩu qua Supabase Auth cho đúng email của tài khoản. */
  app.post('/api/v1/admin/users/:id/password-reset-email', async (req: FastifyRequest<{ Params: { id: string } }>, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const user = appState.appUsers.find(item => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', 'Tài khoản không tồn tại.');
    if (process.env.AUTH_MODE !== 'supabase' || !supabaseAuthAdapter) {
      throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_CONFIGURED', 'Supabase Auth chưa sẵn sàng', 'Chỉ có thể gửi email reset khi Supabase Auth đã được cấu hình.');
    }
    const baseUrl = process.env.APP_BASE_URL?.trim() || `${req.protocol}://${req.headers.host ?? 'localhost'}`;
    await supabaseAuthAdapter.sendPasswordReset(user.email.toLocaleLowerCase('en-US'), `${baseUrl}/reset-password`);
    recordUserSecurityEvent(req, actor, {
      type: 'ADMIN_USER_PASSWORD_RESET_EMAIL_SENT',
      outcome: 'SUCCESS',
      subject: user.username,
      detail: `Gửi email đặt lại mật khẩu tới ${user.email}.`,
    });
    return reply.code(204).send();
  });
}
