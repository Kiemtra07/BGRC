/**
 * Thêm mục theo dõi (target) vào không gian làm việc của người dùng.
 */
import type { WorkspaceTargetRecord } from './types';
import { WorkspaceTargetCommandDTO, UserProfile, WorkspaceTarget } from '../../../shared/contracts';
import { findingsForWorkspaceTarget, workspaceTargetKey, projectWorkspaceTarget } from './workspace';
import { HttpProblem } from '../http/problem';
import crypto from 'node:crypto';
import { persistLocalState } from './persistence';

export async function addWorkspaceTarget(collection: WorkspaceTargetRecord[], dto: WorkspaceTargetCommandDTO, user: UserProfile): Promise<WorkspaceTarget> {
  const matches = findingsForWorkspaceTarget(dto, user);
  if (!matches.length) {
    throw new HttpProblem(404, 'WORKSPACE_TARGET_NOT_FOUND', 'Không tìm thấy phạm vi', 'Cụm, chi nhánh hoặc khách hàng không tồn tại trong phạm vi dữ liệu được cấp.');
  }
  const key = workspaceTargetKey(dto);
  let record = collection.find(item => item.userId === user.id && workspaceTargetKey(item) === key);
  if (!record) {
    record = { id: `workspace-${crypto.randomUUID()}`, userId: user.id, ...dto, createdAt: new Date().toISOString() };
    collection.push(record);
    await persistLocalState();
  }
  return projectWorkspaceTarget(record, user)!;
}

