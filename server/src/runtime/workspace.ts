/**
 * Không gian làm việc của người dùng: việc cần làm, mục theo dõi và phép chiếu của chúng.
 */
import {
  Finding,
  UserProfile,
  WorkspaceTargetCommandDTO,
  WorkspaceTarget,
} from '../../../shared/contracts';
import { workflowService } from '../modules/workflow/workflow-service';
import { appState } from './state';
import type { WorkspaceTargetRecord } from './types';
import { sortWatchTargets } from '../modules/workspace/workspace-priority';
import { withAllowedActions, withEvidenceProjection } from './finding-support';
import { findingStore } from './finding-store';

/**
 * Hồ sơ đang chờ chính người này xử lý: có ít nhất một lệnh chuyển bước họ làm được. Dùng chung luật
 * với các lệnh nên không còn hồ sơ hiện trong "Chờ bạn xử lý" mà bấm vào lại bị từ chối (người duyệt
 * đã giao cho người khác, vai trò không có quyền, lần giao tạm đã hết hạn).
 */
export function isActionableForUser(finding: Finding, user: UserProfile): boolean {
  return workflowService.allowedCommands(finding, user).length > 0;
}

export function withWorkspaceProjection(finding: Finding, user: UserProfile) {
  return {
    ...withAllowedActions(withEvidenceProjection(finding), user),
    isFollowing: appState.findingFollows.some(item => item.userId === user.id && item.findingId === finding.id),
  };
}

export function workspaceTargetKey(target: WorkspaceTargetCommandDTO): string {
  if (target.targetType === 'CLUSTER') return `CLUSTER:${target.clusterName}`;
  if (target.targetType === 'BRANCH') return `BRANCH:${target.branchCode}`;
  return `CUSTOMER:${target.branchCode}:${target.cif}`;
}

export function findingsForWorkspaceTarget(target: WorkspaceTargetCommandDTO, user: UserProfile): Finding[] {
  return findingStore.inScope(user).filter(finding => {
    if (target.targetType === 'CLUSTER') return finding.clusterName === target.clusterName;
    if (target.targetType === 'BRANCH') return finding.branchCode === target.branchCode;
    return finding.branchCode === target.branchCode && finding.cif === target.cif;
  });
}

export function projectWorkspaceTarget(target: WorkspaceTargetRecord, user: UserProfile): WorkspaceTarget | null {
  const matches = findingsForWorkspaceTarget(target, user);
  const representative = matches[0];
  if (!representative) return null;
  const label = target.targetType === 'CLUSTER'
    ? representative.clusterName
    : target.targetType === 'BRANCH'
      ? `${representative.branchCode} · ${representative.branchName}`
      : representative.customerName;
  return {
    id: target.id,
    targetType: target.targetType,
    targetKey: workspaceTargetKey(target),
    label,
    clusterName: representative.clusterName,
    branchCode: target.targetType === 'CLUSTER' ? undefined : representative.branchCode,
    branchName: target.targetType === 'CLUSTER' ? undefined : representative.branchName,
    cif: target.targetType === 'CUSTOMER' ? representative.cif : undefined,
    customerName: target.targetType === 'CUSTOMER' ? representative.customerName : undefined,
    representativeFindingId: representative.id,
    channelId: representative.channelId,
    matchedFindingCount: matches.length,
    createdAt: target.createdAt,
    isPriority: Boolean(target.isPriority),
    prioritizedAt: target.prioritizedAt,
  };
}

export function getMyWorkForUser(user: UserProfile) {
  const scoped = findingStore.inScope(user);
  const actionable = scoped
    .filter(finding => isActionableForUser(finding, user))
    .map(finding => withWorkspaceProjection(finding, user))
    .sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate));
  const followingIds = new Set(
    appState.findingFollows.filter(item => item.userId === user.id).map(item => item.findingId),
  );
  const following = scoped
    .filter(finding => followingIds.has(finding.id))
    .map(finding => withWorkspaceProjection(finding, user))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const accepted = appState.workspaceAccepted
    .filter(target => target.userId === user.id)
    .map(target => projectWorkspaceTarget(target, user))
    .filter((target): target is WorkspaceTarget => Boolean(target))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const watchTargets = sortWatchTargets(appState.workspaceWatchTargets
    .filter(target => target.userId === user.id)
    .map(target => projectWorkspaceTarget(target, user))
    .filter((target): target is WorkspaceTarget => Boolean(target)));
  return { actionable, following, accepted, watchTargets };
}

