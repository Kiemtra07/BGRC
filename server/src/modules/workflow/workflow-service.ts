import { 
  WorkflowStatus, 
  SubmitBranchCommandDTO, 
  BranchControlApproveCommandDTO, 
  BranchControlRejectCommandDTO, 
  BranchLeaderApproveCommandDTO,
  BranchLeaderRejectCommandDTO,
  InternalWaiveCommandDTO, 
  InternalRejectCommandDTO,
  UserProfile,
  Finding,
  StageCommand,
  stageCommands,
} from '../../../../shared/contracts';

/** Lý do một lệnh bị từ chối: mã HTTP, mã lỗi giữ nguyên với bên ngoài, và câu giải thích cho người dùng. */
export interface WorkflowDenial {
  status: number;
  code: string;
  detail: string;
}

const deny = (status: number, code: string, detail: string): WorkflowDenial => ({ status, code, detail });

/** Lỗi nghiệp vụ của workflow. Mã và trạng thái HTTP là trường riêng, không nằm trong chuỗi thông điệp. */
export class WorkflowError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(denial: WorkflowDenial) {
    super(denial.detail);
    this.name = 'WorkflowError';
    this.status = denial.status;
    this.code = denial.code;
  }
}

const versionConflict = (finding: Pick<Finding, 'version'>, expectedVersion: number): WorkflowError => new WorkflowError(deny(
  409,
  'VERSION_CONFLICT',
  `Hồ sơ đã được người khác cập nhật (phiên bản hiện tại ${finding.version}, bạn đang xem ${expectedVersion}). Hãy tải lại rồi thử lại.`,
));

export class WorkflowCommandService {
  /** Lý do từ chối nếu người dùng không phải người được giao ở bước này, ngược lại null. */
  private approverDenial(
    finding: Finding,
    user: UserProfile,
    field: 'branchControllerUserId' | 'branchLeaderUserId' | 'internalApproverUserId',
    stage: 'BRANCH_CONTROLLER' | 'BRANCH_LEADER' | 'INTERNAL_APPROVER',
    label: string,
  ): WorkflowDenial | null {
    const selectedUserId = finding.approvalRoute?.[field];
    if (selectedUserId && selectedUserId !== user.id) {
      return deny(403, 'APPROVER_NOT_ASSIGNED', `Hồ sơ này được phân cho ${label} khác duyệt.`);
    }
    const latestAssignment = finding.approvalRoute?.assignmentHistory
      ?.filter(assignment => assignment.stage === stage)
      .at(-1);
    // Một lần giao tạm đã hết hạn chỉ chặn đúng người đang được giao; người mới được chọn ở lần
    // chuyển sau không bị lịch sử cũ chặn lại.
    if (
      latestAssignment?.validUntil
      && latestAssignment.assignedUserId === selectedUserId
      && Date.parse(latestAssignment.validUntil) <= Date.now()
    ) {
      return deny(409, 'APPROVAL_ASSIGNMENT_EXPIRED', `Thời hạn được giao cho ${label} đã kết thúc; quản trị viên phải giao lại người duyệt.`);
    }
    return null;
  }

  /**
   * Trạng thái hồ sơ sẽ sang khi người đang giữ bước hiện tại chuyển nó đi. Các lệnh nộp và duyệt
   * dưới đây và màn hình chọn người nhận cùng đọc hàm này nên không thể lệch nhau về việc ai nhận.
   * Trả về `undefined` khi không có bước nào để chuyển tiếp (đã đóng, hoặc đang ở Hội sở).
   */
  public nextStatusAfterForward(
    finding: Pick<Finding, 'workflowStatus' | 'isSpecialCase' | 'approvalRoute'>,
    workflowType: 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' = 'TWO_TIER',
  ): WorkflowStatus | undefined {
    switch (finding.workflowStatus) {
      case 'PENDING':
      case 'REJECTED':
        return workflowType === 'ONE_TIER' ? 'SUBMITTED_INTERNAL' : 'SUBMITTED_BRANCH';
      case 'SUBMITTED_BRANCH':
        // Dấu sao (hoặc tuyến ba cấp đã ghim requiresBranchLeaderApproval) chèn bước Lãnh đạo chi
        // nhánh bắt buộc; ngược lại Kiểm soát chi nhánh chuyển thẳng lên Hội sở.
        return finding.approvalRoute?.requiresBranchLeaderApproval || finding.isSpecialCase
          ? 'SUBMITTED_BRANCH_LEADER'
          : 'SUBMITTED_INTERNAL';
      case 'SUBMITTED_BRANCH_LEADER':
        return 'SUBMITTED_INTERNAL';
      default:
        return undefined;
    }
  }

  /**
   * Nguồn duy nhất cho câu hỏi "người này làm được lệnh này với hồ sơ này không". Trả về lý do từ
   * chối có cấu trúc (mã HTTP, mã lỗi, câu giải thích) hoặc null nếu được.
   * Không ném lỗi để màn hình danh sách hỏi được cho hàng nghìn hồ sơ mà không tốn chi phí tạo lỗi.
   */
  private transitionDenial(finding: Finding, command: string, user: UserProfile): WorkflowDenial | null {
    if (finding.workflowStatus === 'WAIVED_RESOLVED') {
      return deny(409, 'FINDING_IS_TERMINAL', 'Hồ sơ đã được bỏ lỗi vĩnh viễn, không thể chỉnh sửa.');
    }

    switch (command) {
      case 'SUBMIT_BRANCH': {
        if (finding.workflowStatus !== 'PENDING' && finding.workflowStatus !== 'REJECTED') {
          return deny(409, 'INVALID_TRANSITION', `Không thể nộp duyệt từ trạng thái ${finding.workflowStatus}`);
        }
        if (!user.roles.includes('BRANCH_INPUT')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Cán bộ Chi nhánh mới được thực hiện nộp hồ sơ.');
        }
        return null;
      }
      case 'BRANCH_CONTROL_APPROVE': {
        if (finding.workflowStatus !== 'SUBMITTED_BRANCH') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải ở trạng thái CHỜ KIỂM SOÁT CHI NHÁNH (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('BRANCH_CONTROLLER')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Kiểm soát chi nhánh mới có quyền đồng ý xử lý lỗi.');
        }
        return this.approverDenial(finding, user, 'branchControllerUserId', 'BRANCH_CONTROLLER', 'người kiểm soát chi nhánh');
      }
      case 'BRANCH_CONTROL_REJECT': {
        if (finding.workflowStatus !== 'SUBMITTED_BRANCH') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải ở trạng thái CHỜ KIỂM SOÁT CHI NHÁNH (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('BRANCH_CONTROLLER')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Kiểm soát chi nhánh mới có quyền chuyển trả hồ sơ.');
        }
        return this.approverDenial(finding, user, 'branchControllerUserId', 'BRANCH_CONTROLLER', 'người kiểm soát chi nhánh');
      }
      case 'BRANCH_LEADER_APPROVE': {
        if (finding.workflowStatus !== 'SUBMITTED_BRANCH_LEADER') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải ở trạng thái CHỜ LÃNH ĐẠO CHI NHÁNH (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('BRANCH_LEADER')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Lãnh đạo chi nhánh mới có quyền phê duyệt bước này.');
        }
        return this.approverDenial(finding, user, 'branchLeaderUserId', 'BRANCH_LEADER', 'lãnh đạo chi nhánh');
      }
      case 'BRANCH_LEADER_REJECT': {
        if (finding.workflowStatus !== 'SUBMITTED_BRANCH_LEADER') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải ở trạng thái CHỜ LÃNH ĐẠO CHI NHÁNH (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('BRANCH_LEADER')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Lãnh đạo chi nhánh mới có quyền chuyển trả hồ sơ.');
        }
        return this.approverDenial(finding, user, 'branchLeaderUserId', 'BRANCH_LEADER', 'lãnh đạo chi nhánh');
      }
      case 'INTERNAL_WAIVE': {
        if (finding.workflowStatus !== 'SUBMITTED_INTERNAL') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải được Kiểm soát chi nhánh chuyển lên Khối Nội Bộ trước khi bỏ lỗi (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('INTERNAL_APPROVER') && !user.roles.includes('SUPERVISOR')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Khối Nội Bộ / Lãnh đạo mới có quyền phê duyệt bỏ lỗi.');
        }
        return this.approverDenial(finding, user, 'internalApproverUserId', 'INTERNAL_APPROVER', 'người duyệt nội bộ');
      }
      case 'INTERNAL_REJECT': {
        if (finding.workflowStatus !== 'SUBMITTED_INTERNAL') {
          return deny(409, 'INVALID_TRANSITION', `Hồ sơ phải ở trạng thái CHỜ NỘI BỘ DUYỆT (hiện tại: ${finding.workflowStatus})`);
        }
        if (!user.roles.includes('INTERNAL_APPROVER') && !user.roles.includes('SUPERVISOR')) {
          return deny(403, 'FORBIDDEN', 'Chỉ Khối Nội Bộ mới có quyền từ chối bỏ lỗi.');
        }
        return this.approverDenial(finding, user, 'internalApproverUserId', 'INTERNAL_APPROVER', 'người duyệt nội bộ');
      }
      default:
        return deny(400, 'UNKNOWN_COMMAND', `Lệnh không hợp lệ: ${command}`);
    }
  }

  public validateTransition(
    finding: Finding,
    command: string,
    user: UserProfile
  ): void {
    const denial = this.transitionDenial(finding, command, user);
    if (denial) throw new WorkflowError(denial);
  }

  /**
   * Các lệnh chuyển bước mà người dùng này làm được ngay với hồ sơ này. Dùng đúng luật của
   * validateTransition nên danh sách này, nút trên màn hình và việc chờ xử lý không thể lệch nhau.
   * Chưa tính điều kiện nội dung như minh chứng hay ý sai sót chưa duyệt; các điều kiện đó vẫn do
   * từng lệnh kiểm khi thực hiện.
   */
  public allowedCommands(finding: Finding, user: UserProfile): StageCommand[] {
    return stageCommands.filter(command => this.transitionDenial(finding, command, user) === null);
  }

  public executeSubmitBranch(
    finding: Finding,
    dto: SubmitBranchCommandDTO,
    user: UserProfile,
    workflowType: 'ONE_TIER' | 'TWO_TIER' | 'THREE_TIER' = 'TWO_TIER',
  ): Finding {
    this.validateTransition(finding, 'SUBMIT_BRANCH', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    const updated: Finding = {
      ...finding,
      workflowStatus: this.nextStatusAfterForward(finding, workflowType)!,
      resolutionNotes: dto.resolutionNotes,
      version: finding.version + 1,
      rejectedFromStage: undefined,
      rejectionReason: undefined,
      rejectedByUserName: undefined,
      rejectedAt: undefined,
      updatedAt: new Date().toISOString(),
    };

    return updated;
  }

  public executeBranchControlApprove(finding: Finding, dto: BranchControlApproveCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'BRANCH_CONTROL_APPROVE', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    const updated: Finding = {
      ...finding,
      workflowStatus: this.nextStatusAfterForward(finding)!,
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };

    return updated;
  }

  public executeBranchControlReject(finding: Finding, dto: BranchControlRejectCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'BRANCH_CONTROL_REJECT', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    const updated: Finding = {
      ...finding,
      workflowStatus: 'REJECTED',
      rejectedFromStage: 'BRANCH_CONTROL_REVIEW',
      rejectionReason: dto.reason,
      rejectedByUserName: user.fullName,
      rejectedAt: new Date().toISOString(),
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };

    return updated;
  }

  public executeBranchLeaderApprove(finding: Finding, dto: BranchLeaderApproveCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'BRANCH_LEADER_APPROVE', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    return {
      ...finding,
      workflowStatus: this.nextStatusAfterForward(finding)!,
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };
  }

  public executeBranchLeaderReject(finding: Finding, dto: BranchLeaderRejectCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'BRANCH_LEADER_REJECT', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    return {
      ...finding,
      workflowStatus: 'REJECTED',
      rejectedFromStage: 'BRANCH_LEADER_REVIEW',
      rejectionReason: dto.reason,
      rejectedByUserName: user.fullName,
      rejectedAt: new Date().toISOString(),
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };
  }

  public executeInternalWaive(finding: Finding, dto: InternalWaiveCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'INTERNAL_WAIVE', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    const updated: Finding = {
      ...finding,
      workflowStatus: 'WAIVED_RESOLVED',
      slaStatus: 'CLOSED',
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };

    return updated;
  }

  public executeInternalReject(finding: Finding, dto: InternalRejectCommandDTO, user: UserProfile): Finding {
    this.validateTransition(finding, 'INTERNAL_REJECT', user);
    if (dto.expectedVersion !== finding.version) {
      throw versionConflict(finding, dto.expectedVersion);
    }

    // Hồ sơ trả về chi nhánh; nộp lại phải qua Kiểm soát chi nhánh.
    const updated: Finding = {
      ...finding,
      workflowStatus: 'REJECTED',
      rejectedFromStage: 'INTERNAL_REVIEW',
      rejectionReason: dto.reason,
      rejectedByUserName: user.fullName,
      rejectedAt: new Date().toISOString(),
      version: finding.version + 1,
      updatedAt: new Date().toISOString(),
    };

    return updated;
  }
}

export const workflowService = new WorkflowCommandService();
