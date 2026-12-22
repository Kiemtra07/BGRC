/**
 * Điều kiện và nhãn của việc bàn giao hồ sơ khi người dùng đổi vai trò hoặc nghỉ.
 */
import { UserProfile } from '../../../shared/contracts';
import { appState } from './state';
import { HttpProblem } from '../http/problem';

export const HANDOVER_INELIGIBLE_MESSAGE = 'Người nhận không đủ điều kiện: thiếu vai trò, ngoài phạm vi, hoặc đã giữ một bước khác của hồ sơ này.';

export const handoverStageLabels = {
  BRANCH_CONTROLLER: 'Kiểm soát chi nhánh',
  BRANCH_LEADER: 'Lãnh đạo chi nhánh',
  INTERNAL_APPROVER: 'Phê duyệt HT',
} as const;

export function requireHandoverUser(id: string, label: string): UserProfile {
  const found = appState.appUsers.find(candidate => candidate.id === id);
  if (!found) throw new HttpProblem(404, 'USER_NOT_FOUND', 'Không tìm thấy tài khoản', `${label} không tồn tại.`);
  return found;
}

