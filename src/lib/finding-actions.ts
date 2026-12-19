import type { Finding, StageCommand } from '../../shared/contracts';

/**
 * Người đang đăng nhập có làm được lệnh này với hồ sơ này không, theo máy chủ. Giao diện không tự
 * suy ra từ vai trò và trạng thái; hồ sơ thiếu danh sách thì coi như chưa làm được gì.
 */
export const canDo = (finding: Pick<Finding, 'allowedActions'> | undefined, command: StageCommand): boolean =>
  finding?.allowedActions?.includes(command) ?? false;
