import { describe, expect, it } from 'vitest';
import { WorkflowCommandService } from '../../server/src/modules/workflow/workflow-service';
import { Finding, StageCommand, UserProfile, UserRole, WorkflowStatus, stageCommands } from '../../shared/contracts';

const service = new WorkflowCommandService();

const user = (id: string, roles: UserRole[]): UserProfile => ({
  id,
  username: id,
  email: `${id}@example.test`,
  fullName: id,
  portal: roles.some(role => role.startsWith('BRANCH')) ? 'BRANCH' : 'INTERNAL',
  roles,
  primaryRole: roles[0],
  isActive: true,
  scopes: [{ scopeType: 'ALL' }],
});

const users = {
  input: user('u-input', ['BRANCH_INPUT']),
  controller: user('u-controller', ['BRANCH_CONTROLLER']),
  otherController: user('u-controller-2', ['BRANCH_CONTROLLER']),
  leader: user('u-leader', ['BRANCH_LEADER']),
  approver: user('u-approver', ['INTERNAL_APPROVER']),
  supervisor: user('u-supervisor', ['SUPERVISOR']),
  officer: user('u-officer', ['INTERNAL_OFFICER']),
  viewer: user('u-viewer', ['VIEWER']),
  admin: user('u-admin', ['ADMIN']),
  inputAndController: user('u-both', ['BRANCH_INPUT', 'BRANCH_CONTROLLER']),
};

const finding = (workflowStatus: WorkflowStatus, patch: Partial<Finding> = {}): Finding => ({
  id: 'find-x',
  workflowStatus,
  version: 1,
  ...patch,
} as Finding);

const statuses: WorkflowStatus[] = ['PENDING', 'SUBMITTED_BRANCH', 'SUBMITTED_BRANCH_LEADER', 'SUBMITTED_INTERNAL', 'REJECTED', 'WAIVED_RESOLVED'];

describe('allowedCommands', () => {
  it('khớp từng lệnh với validateTransition cho mọi trạng thái và vai trò', () => {
    for (const status of statuses) {
      for (const [name, person] of Object.entries(users)) {
        const target = finding(status);
        const allowed = service.allowedCommands(target, person);
        for (const command of stageCommands) {
          let passes = true;
          try {
            service.validateTransition(target, command, person);
          } catch {
            passes = false;
          }
          expect(allowed.includes(command), `${status} / ${name} / ${command}`).toBe(passes);
        }
      }
    }
  });

  it('mỗi bước chỉ mở đúng lệnh của vai trò giữ bước đó', () => {
    const cases: Array<[WorkflowStatus, keyof typeof users, StageCommand[]]> = [
      ['PENDING', 'input', ['SUBMIT_BRANCH']],
      ['REJECTED', 'input', ['SUBMIT_BRANCH']],
      ['SUBMITTED_BRANCH', 'controller', ['BRANCH_CONTROL_APPROVE', 'BRANCH_CONTROL_REJECT']],
      ['SUBMITTED_BRANCH_LEADER', 'leader', ['BRANCH_LEADER_APPROVE', 'BRANCH_LEADER_REJECT']],
      ['SUBMITTED_INTERNAL', 'approver', ['INTERNAL_WAIVE', 'INTERNAL_REJECT']],
      ['SUBMITTED_INTERNAL', 'supervisor', ['INTERNAL_WAIVE', 'INTERNAL_REJECT']],
    ];
    for (const [status, who, expected] of cases) {
      expect(service.allowedCommands(finding(status), users[who]), `${status} / ${who}`).toEqual(expected);
    }
  });

  it('không mở lệnh nào cho cán bộ kiểm tra, người chỉ xem và quản trị viên', () => {
    for (const status of statuses) {
      for (const who of ['officer', 'viewer', 'admin'] as const) {
        expect(service.allowedCommands(finding(status), users[who]), `${status} / ${who}`).toEqual([]);
      }
    }
  });

  it('người ở sai bước hoặc sai vai trò không có lệnh', () => {
    expect(service.allowedCommands(finding('SUBMITTED_BRANCH'), users.input)).toEqual([]);
    expect(service.allowedCommands(finding('PENDING'), users.controller)).toEqual([]);
    expect(service.allowedCommands(finding('SUBMITTED_INTERNAL'), users.leader)).toEqual([]);
  });

  it('người có hai vai trò nhận lệnh của cả hai bước tương ứng', () => {
    expect(service.allowedCommands(finding('PENDING'), users.inputAndController)).toEqual(['SUBMIT_BRANCH']);
    expect(service.allowedCommands(finding('SUBMITTED_BRANCH'), users.inputAndController))
      .toEqual(['BRANCH_CONTROL_APPROVE', 'BRANCH_CONTROL_REJECT']);
  });

  it('hồ sơ đã giao cho người duyệt khác thì người còn lại không có lệnh', () => {
    const assigned = finding('SUBMITTED_BRANCH', {
      approvalRoute: { branchControllerUserId: users.controller.id, requiresBranchLeaderApproval: false },
    });
    expect(service.allowedCommands(assigned, users.controller)).toHaveLength(2);
    expect(service.allowedCommands(assigned, users.otherController)).toEqual([]);
  });

  it('hồ sơ chưa giao ai thì mọi người đủ quyền đều nhận được', () => {
    const open = finding('SUBMITTED_BRANCH');
    expect(service.allowedCommands(open, users.controller)).toHaveLength(2);
    expect(service.allowedCommands(open, users.otherController)).toHaveLength(2);
  });

  it('lần giao tạm đã hết hạn khóa đúng người được giao', () => {
    const expired = finding('SUBMITTED_BRANCH', {
      approvalRoute: {
        branchControllerUserId: users.controller.id,
        requiresBranchLeaderApproval: false,
        assignmentHistory: [{
          stage: 'BRANCH_CONTROLLER',
          assignedUserId: users.controller.id,
          assignedByUserId: 'u-admin',
          reason: 'Giao thay trong thời gian nghỉ phép.',
          assignedAt: '2026-01-01T00:00:00.000Z',
          validUntil: '2026-01-02T00:00:00.000Z',
        }],
      },
    });
    expect(service.allowedCommands(expired, users.controller)).toEqual([]);
  });

  it('hồ sơ đã bỏ lỗi vĩnh viễn không còn lệnh nào', () => {
    for (const person of Object.values(users)) {
      expect(service.allowedCommands(finding('WAIVED_RESOLVED'), person)).toEqual([]);
    }
  });
});
