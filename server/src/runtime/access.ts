/**
 * Người dùng của yêu cầu hiện tại và các kiểm tra quyền dùng chung.
 */
import { FastifyRequest } from 'fastify';
import { UserProfile, APP_CAPABILITY_ROLES, hasAppCapability } from '../../../shared/contracts';
import { HttpProblem } from '../http/problem';
import { requireRoles } from '../security/access-control';

export const requestUsers = new WeakMap<FastifyRequest, UserProfile>();

// ----------------------------------------------------
// AUTH HELPER (Data Scope Resolution P0-12)
// ----------------------------------------------------
export function getCurrentUser(req: FastifyRequest): UserProfile {
  const user = requestUsers.get(req);
  if (!user) {
    throw new HttpProblem(401, 'AUTH_REQUIRED', 'Chưa xác thực', 'Không tìm thấy ngữ cảnh người dùng cho yêu cầu.');
  }
  return user;
}

export const catalogManagerRoles = APP_CAPABILITY_ROLES.CONFIGURE_CATALOG;

export function requireCatalogManager(user: UserProfile): void {
  if (!hasAppCapability(user.roles, 'CONFIGURE_CATALOG')) requireRoles(user, [...catalogManagerRoles]);
}

