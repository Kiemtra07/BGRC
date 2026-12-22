/**
 * Phân luồng người dùng vào đội, cụm và đơn vị.
 */
import { UserProfile } from '../../../shared/contracts';
import { HttpProblem } from '../http/problem';
import { appState } from './state';
import { branchScopeTypeForRole } from '../security/access-control';

// Admin: Users
export type UserAssignmentInput = {
  internalTeamId?: string | null;
  teamRole?: 'MEMBER' | 'LEAD' | null;
  clusterId?: string | null;
  clusterName?: string | null;
  branchCode?: string | null;
  departmentId?: string | null;
  department?: string | null;
};

export type UserAssignmentProjection = Pick<UserProfile, 'orgUnitId' | 'internalTeamId' | 'internalTeamName' | 'teamRole' | 'clusterName' | 'branchCode' | 'branchName' | 'department' | 'scopes'>;

export function invalidUserAssignment(detail: string, code = 'USER_ASSIGNMENT_INVALID'): never {
  throw new HttpProblem(422, code, 'Phân luồng người dùng không hợp lệ', detail);
}

export function resolveUserAssignment(user: Pick<UserProfile, 'id' | 'portal' | 'primaryRole'>, input: UserAssignmentInput): UserAssignmentProjection {
  const internalTeamId = input.internalTeamId || undefined;
  const clusterId = input.clusterId || undefined;
  const clusterName = input.clusterName || undefined;
  const branchCode = input.branchCode || undefined;
  const departmentId = input.departmentId || undefined;
  const departmentName = input.department || undefined;
  const hasBranchAssignment = Boolean(clusterId || clusterName || branchCode || departmentId || departmentName);

  if (user.portal === 'INTERNAL') {
    if (hasBranchAssignment) invalidUserAssignment('Tài khoản nội bộ chỉ được phân vào Nhóm nội bộ.');
    if (!internalTeamId) {
      if (input.teamRole) invalidUserAssignment('Không thể đặt vai trò nhóm khi chưa chọn Nhóm nội bộ.');
      return {
        orgUnitId: undefined,
        internalTeamId: undefined,
        internalTeamName: undefined,
        teamRole: undefined,
        clusterName: undefined,
        branchCode: undefined,
        branchName: undefined,
        department: undefined,
        scopes: ['ADMIN', 'SUPERVISOR'].includes(user.primaryRole) ? [{ scopeType: 'ALL' }] : [],
      };
    }

    const internalTeam = appState.orgUnits.find(unit => unit.id === internalTeamId && unit.type === 'INTERNAL_TEAM' && unit.isActive);
    if (!internalTeam) invalidUserAssignment('Nhóm nội bộ không tồn tại hoặc đã ngừng hoạt động.', 'INTERNAL_TEAM_INVALID');
    const expectedTeamRole = user.primaryRole === 'INTERNAL_APPROVER'
      ? 'LEAD'
      : user.primaryRole === 'INTERNAL_OFFICER' ? 'MEMBER' : input.teamRole ?? undefined;
    if (expectedTeamRole && input.teamRole !== expectedTeamRole) {
      invalidUserAssignment(`Vai trò nhóm của ${user.primaryRole} phải là ${expectedTeamRole}.`);
    }
    if (expectedTeamRole === 'LEAD' && appState.appUsers.some(candidate => (
      candidate.id !== user.id && candidate.isActive && candidate.internalTeamId === internalTeam.id && candidate.teamRole === 'LEAD'
    ))) {
      throw new HttpProblem(409, 'INTERNAL_TEAM_LEAD_EXISTS', 'Nhóm đã có trưởng nhóm', 'Mỗi nhóm chỉ có một Trưởng nhóm kiểm soát đang hoạt động.');
    }
    return {
      orgUnitId: internalTeam.id,
      internalTeamId: internalTeam.id,
      internalTeamName: internalTeam.name,
      teamRole: expectedTeamRole,
      clusterName: undefined,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [{ scopeType: 'ALL' }],
    };
  }

  if (internalTeamId || input.teamRole) invalidUserAssignment('Tài khoản chi nhánh không được phân vào Nhóm nội bộ.');
  if (!hasBranchAssignment) {
    return {
      orgUnitId: undefined,
      internalTeamId: undefined,
      internalTeamName: undefined,
      teamRole: undefined,
      clusterName: undefined,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [],
    };
  }

  if (departmentName && !branchCode && !departmentId) {
    invalidUserAssignment('Phòng / PGD phải đi cùng Chi nhánh hoặc departmentId để xác định địa bàn.');
  }

  const sameName = (left: string | undefined, right: string | undefined): boolean => (
    left !== undefined && right !== undefined && left.toLocaleLowerCase('vi-VN') === right.toLocaleLowerCase('vi-VN')
  );
  const requestedCluster = clusterId
    ? appState.orgUnits.find(unit => unit.id === clusterId && unit.type === 'CLUSTER' && unit.isActive)
    : !branchCode && !departmentId && clusterName
      ? appState.orgUnits.find(unit => unit.type === 'CLUSTER' && unit.isActive && sameName(unit.name, clusterName))
      : undefined;
  if ((clusterId || (!branchCode && !departmentId && clusterName)) && !requestedCluster) {
    invalidUserAssignment('Cụm địa bàn không tồn tại hoặc đã ngừng hoạt động.', 'CLUSTER_ASSIGNMENT_INVALID');
  }

  let branch = branchCode
    ? appState.orgUnits.find(unit => unit.code === branchCode && unit.type === 'BRANCH' && unit.isActive)
    : undefined;
  let cluster = requestedCluster;
  if (branch) {
    const branchCluster = appState.orgUnits.find(unit => unit.id === branch!.parentId && unit.type === 'CLUSTER' && unit.isActive);
    if (!branchCluster || (cluster && branchCluster.id !== cluster.id)) {
      invalidUserAssignment('Chi nhánh không thuộc Cụm địa bàn đã chọn.', 'BRANCH_ASSIGNMENT_INVALID');
    }
    cluster = branchCluster;
  }

  const requestedDepartment = departmentId
    ? appState.orgUnits.find(unit => unit.id === departmentId && unit.type === 'DEPARTMENT' && unit.isActive)
    : undefined;
  if (departmentId && !requestedDepartment) {
    invalidUserAssignment('Phòng / PGD không tồn tại hoặc đã ngừng hoạt động.', 'DEPARTMENT_ASSIGNMENT_INVALID');
  }
  if (requestedDepartment) {
    const departmentBranch = appState.orgUnits.find(unit => unit.id === requestedDepartment.parentId && unit.type === 'BRANCH' && unit.isActive);
    const departmentCluster = departmentBranch?.parentId
      ? appState.orgUnits.find(unit => unit.id === departmentBranch.parentId && unit.type === 'CLUSTER' && unit.isActive)
      : undefined;
    if (!departmentBranch || !departmentCluster || (branch && departmentBranch.id !== branch.id) || (cluster && departmentCluster.id !== cluster.id)) {
      invalidUserAssignment('Phòng / PGD không thuộc Chi nhánh và Cụm địa bàn đã chọn.', 'BRANCH_ASSIGNMENT_INVALID');
    }
    branch = departmentBranch;
    cluster = departmentCluster;
  }

  if (!branch && (branchCode || departmentName)) {
    invalidUserAssignment('Chi nhánh không tồn tại hoặc đã ngừng hoạt động.', 'BRANCH_ASSIGNMENT_INVALID');
  }

  const department = departmentId
    ? requestedDepartment
    : departmentName
      ? appState.orgUnits.find(unit => unit.parentId === branch?.id && unit.type === 'DEPARTMENT' && sameName(unit.name, departmentName) && unit.isActive)
      : undefined;
  if (departmentName && (!department || !sameName(department.name, departmentName))) {
    invalidUserAssignment('Phòng / PGD không tồn tại trong Chi nhánh đã chọn.', 'DEPARTMENT_ASSIGNMENT_INVALID');
  }
  if (!cluster && !branch && !department) {
    // This is a valid account-first state only when the caller supplied no routing data. Any
    // non-empty assignment input must resolve to at least a cluster.
    invalidUserAssignment('Không thể xác định Cụm địa bàn từ thông tin phân luồng.', 'CLUSTER_ASSIGNMENT_INVALID');
  }

  if (cluster && !branch && !department) {
    return {
      orgUnitId: cluster.id,
      internalTeamId: undefined,
      internalTeamName: undefined,
      teamRole: undefined,
      clusterName: cluster.name,
      branchCode: undefined,
      branchName: undefined,
      department: undefined,
      scopes: [{ scopeType: 'CLUSTER', orgUnitId: cluster.id, clusterName: cluster.name }],
    };
  }
  if (!branch || !cluster) {
    invalidUserAssignment('Không thể xác định đầy đủ Cụm và Chi nhánh từ thông tin phân luồng.', 'BRANCH_ASSIGNMENT_INVALID');
  }

  return {
    orgUnitId: department?.id ?? branch.id,
    internalTeamId: undefined,
    internalTeamName: undefined,
    teamRole: undefined,
    clusterName: cluster.name,
    branchCode: branch.code,
    branchName: branch.name,
    department: department?.name,
    scopes: [{
      scopeType: department ? branchScopeTypeForRole(user.primaryRole) : 'BRANCH',
      orgUnitId: branch.id,
      orgUnitCode: branch.code,
      clusterName: cluster.name,
      branchName: branch.name,
      ...(department ? { departmentName: department.name } : {}),
    }],
  };
}

