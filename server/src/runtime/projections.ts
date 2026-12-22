/**
 * Phép chiếu dữ liệu theo phạm vi người xem: chi nhánh, đơn vị, danh sách người dùng cho quản trị.
 */
import { Finding, UserProfile, OrgUnit } from '../../../shared/contracts';
import { hasFindingAccess } from '../security/access-control';
import { appState } from './state';

export function filterFindingsByScope(items: Finding[], user: UserProfile): Finding[] {
  return items.filter(finding => hasFindingAccess(user, finding));
}

/**
 * Branches the caller may file a finding against. Anyone allowed to create a hồ sơ needs this,
 * not just admins: otherwise the branch picker on the capture form has nothing to offer.
 */
export function getScopedBranchesForUser(user: UserProfile): OrgUnit[] {
  const seesEverything = user.scopes.some(scope => scope.scopeType === 'ALL');
  const scopedBranchCodes = new Set(user.scopes.flatMap(scope => scope.orgUnitCode ? [scope.orgUnitCode] : []));
  const scopedClusters = new Set(user.scopes.flatMap(scope => scope.clusterName ? [scope.clusterName] : []));
  return appState.orgUnits
    .filter(unit => unit.type === 'BRANCH' && unit.isActive)
    .map(unit => ({ ...unit, parentName: appState.orgUnits.find(candidate => candidate.id === unit.parentId)?.name }))
    .filter(unit => seesEverything
      || scopedBranchCodes.has(unit.code)
      || (unit.parentName ? scopedClusters.has(unit.parentName) : false)
      || unit.code === user.branchCode);
}

export interface OrgUnitLookup {
  unitById: Map<string, OrgUnit>;
  userById: Map<string, UserProfile>;
}

export function buildOrgUnitLookup(): OrgUnitLookup {
  return {
    unitById: new Map(appState.orgUnits.map(unit => [unit.id, unit])),
    userById: new Map(appState.appUsers.map(user => [user.id, user])),
  };
}

/** `lookup` chỉ đáng dựng khi chiếu nhiều đơn vị; một đơn vị lẻ thì tra thẳng vẫn rẻ hơn. */
export function projectOrgUnit(unit: OrgUnit, lookup?: OrgUnitLookup): OrgUnit {
  const parent = unit.parentId
    ? lookup?.unitById.get(unit.parentId) ?? appState.orgUnits.find(candidate => candidate.id === unit.parentId)
    : undefined;
  const leader = unit.leaderUserId
    ? lookup?.userById.get(unit.leaderUserId) ?? appState.appUsers.find(candidate => candidate.id === unit.leaderUserId)
    : undefined;
  return { ...unit, parentName: parent?.name, leaderName: leader?.fullName ?? unit.leaderName };
}

export function adminUsersResponse(): UserProfile[] {
  // Ba lượt tra cứu cho mỗi người dùng, nhân với toàn bộ cây tổ chức. Với vài trăm tài khoản và
  // vài trăm đơn vị thì đây là hàng trăm nghìn lượt duyệt mảng cho một màn hình danh sách.
  const unitById = new Map(appState.orgUnits.map(unit => [unit.id, unit]));
  const branchByCode = new Map(
    appState.orgUnits.filter(unit => unit.type === 'BRANCH').map(unit => [unit.code, unit]),
  );
  return appState.appUsers.map(user => {
    const team = user.internalTeamId ? unitById.get(user.internalTeamId) : undefined;
    const branch = user.branchCode ? branchByCode.get(user.branchCode) : undefined;
    const parent = branch?.parentId ? unitById.get(branch.parentId) : undefined;
    const cluster = parent?.type === 'CLUSTER' ? parent : undefined;
    return {
      ...user,
      // `team` tra theo id nên phải kiểm lại kiểu; bản cũ lọc kiểu ngay trong `find`.
      internalTeamName: team?.type === 'INTERNAL_TEAM' ? team.name : user.internalTeamName,
      branchName: branch?.name ?? user.branchName,
      clusterName: cluster?.name ?? user.clusterName,
    };
  });
}

