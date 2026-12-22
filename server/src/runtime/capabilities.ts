/**
 * Kiểm tra năng lực (capability) của người dùng.
 */
import { UserProfile, hasAppCapability, APP_CAPABILITY_ROLES } from '../../../shared/contracts';
import { requireRoles } from '../security/access-control';

export function requireAppCapability(user: UserProfile, capability: 'CREATE_FINDING' | 'IMPORT_FINDINGS'): void {
  if (!hasAppCapability(user.roles, capability)) {
    requireRoles(user, [...APP_CAPABILITY_ROLES[capability]]);
  }
}

