/**
 * Tạo tài khoản người dùng: kiểm tra đơn vị, sinh mật khẩu tạm, ghi dấu vết an ninh.
 */
import { FastifyRequest } from 'fastify';
import {
  CreateUserDTO,
  CreatedUserResponse,
  UserProfile,
  inferCoPlusRole,
} from '../../../shared/contracts';
import { appState } from './state';
import { HttpProblem } from '../http/problem';
import { resolveUserAssignment } from './user-assignment';
import crypto from 'node:crypto';
import { generateTemporaryPassword } from './credentials';
import { supabaseAuthAdapter } from './auth-session';
import { hashPassword } from '../security/password';
import { recordUserSecurityEvent } from './persistence';
import { getCurrentUser } from './access';

export async function createUserAccount(req: FastifyRequest, body: CreateUserDTO): Promise<CreatedUserResponse> {
  if (appState.appUsers.some(user => user.email.toLowerCase() === body.email.toLowerCase())) {
    throw new HttpProblem(409, 'USER_EMAIL_EXISTS', 'Email đã được sử dụng', 'Đã tồn tại tài khoản với email này.');
  }

  const assignment = resolveUserAssignment({ id: `new-${crypto.randomUUID()}`, portal: body.portal, primaryRole: body.primaryRole }, body);
  const newUser: UserProfile = {
    id: `user-${crypto.randomUUID()}`,
    username: body.username || body.email.split('@')[0],
    email: body.email,
    fullName: body.fullName,
    phone: body.phone,
    portal: body.portal,
    roles: body.roles,
    primaryRole: body.primaryRole,
    googleWorkspaceEmail: body.googleWorkspaceEmail?.trim().toLowerCase(),
    // Every account carries a CoPlus code so the UI can name its role the way the handbook does;
    // fall back to the closest match when the caller did not state one.
    coplusRole: body.coplusRole ?? inferCoPlusRole(body.roles),
    ...assignment,
    isActive: body.isActive,
  };
  const normalizedUsername = newUser.username.toLocaleLowerCase('vi-VN');
  if (appState.credentialDirectory.some(item => item.username === normalizedUsername)) {
    throw new HttpProblem(409, 'USER_NAME_EXISTS', 'Tên đăng nhập đã tồn tại', 'Chọn một tên đăng nhập khác.');
  }
  newUser.username = normalizedUsername;

  // Không có mật khẩu thì tài khoản vô dụng: sinh mật khẩu tạm và trả về đúng một lần.
  const temporaryPassword = body.password ? undefined : generateTemporaryPassword();
  const initialPassword = body.password ?? temporaryPassword!;
  if (process.env.AUTH_MODE === 'supabase') {
    if (!supabaseAuthAdapter) throw new HttpProblem(503, 'SUPABASE_AUTH_NOT_CONFIGURED', 'Supabase Auth chưa sẵn sàng', 'Quản trị viên cần cấu hình Supabase Auth trước khi cấp tài khoản.');
    try {
      const authUser = await supabaseAuthAdapter.createUser({
        email: body.email.toLocaleLowerCase('en-US'),
        password: initialPassword,
        email_confirm: true,
        user_metadata: { full_name: body.fullName, username: normalizedUsername },
      });
      newUser.authUserId = authUser.id;
    } catch (error) {
      throw new HttpProblem(422, 'SUPABASE_USER_CREATE_FAILED', 'Không thể tạo tài khoản Supabase', error instanceof Error ? error.message : 'Supabase Auth từ chối tài khoản.');
    }
  } else {
    appState.credentialDirectory.push({
      userId: newUser.id,
      username: normalizedUsername,
      passwordHash: await hashPassword(initialPassword),
    });
  }

  appState.appUsers.push(newUser);
  recordUserSecurityEvent(req, getCurrentUser(req), {
    type: 'ADMIN_USER_CREATED',
    outcome: 'SUCCESS',
    subject: newUser.username,
    detail: `Cấp tài khoản ${newUser.fullName} với vai trò ${newUser.roles.join(', ')} (${newUser.portal}).`,
  });
  if (newUser.internalTeamId && newUser.teamRole === 'LEAD') {
    const internalTeam = appState.orgUnits.find(unit => unit.id === newUser.internalTeamId);
    if (internalTeam) {
      internalTeam.leaderUserId = newUser.id;
      internalTeam.leaderName = newUser.fullName;
      internalTeam.updatedAt = new Date().toISOString();
    }
  }
  return { user: newUser, temporaryPassword } satisfies CreatedUserResponse;
}

