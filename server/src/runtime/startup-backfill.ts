/**
 * Vá dữ liệu lúc khởi động: đưa trạng thái đã lưu từ phiên bản cũ về dạng hiện hành, đồng bộ danh bạ người dùng, tạo quản trị viên đầu tiên từ biến môi trường.
 */
import {
  OrgUnit,
  UserProfile,
  inferCoPlusRole,
  ReportChannel,
} from '../../../shared/contracts';
import { createHeadOfficeOrgUnit, appState } from './state';
import { normalizeFindingSpecialCase } from './finding-support';
import { branchScopeTypeForRole } from '../security/access-control';
import crypto from 'node:crypto';
import { app } from './app-instance';

export function ensureHeadOfficeOrgUnit(units: OrgUnit[]): OrgUnit[] {
  return units.some(unit => unit.type === 'HEAD_OFFICE')
    ? units
    : [createHeadOfficeOrgUnit(), ...units];
}

/**
 * Snapshot of the demo directory as written in code, taken before persisted state is hydrated over
 * `appUsers`. The five demo personas are defined here, not by an administrator, so this stays the
 * source of truth for their identity and CoPlus role code across restarts.
 */
export const seedUserDirectory: UserProfile[] = appState.appUsers.map(user => structuredClone(user));

/** Ids of the records this file seeds, so they can be listed and purged later without guessing. */
export const DEMO_SEED_IDS = {
  users: appState.appUsers.map(user => user.id),
  orgUnits: appState.orgUnits.map(unit => unit.id),
  campaigns: appState.auditCampaigns.map(campaign => campaign.id),
  findings: appState.findings.map(finding => finding.id),
} as const;

/**
 * Backfill the CoPlus provenance that can be derived with certainty from data already on record:
 * the đoàn code from the campaign, and the business line from the sai sót code prefix (TD… is a
 * mã sai sót tín dụng). Risk grade, penalty and reference are judgements the đoàn kiểm tra makes,
 * so they stay blank rather than being invented here.
 *
 * Returns whether anything changed; the caller persists so the startup SLA pass, which reloads
 * findings from disk, does not discard the derived values.
 */
/**
 * Reconcile persisted accounts with the CoPlus directory. The demo personas take their identity
 * from code, so a renamed persona reaches an install that already has state; every other account
 * only gets its CoPlus code filled in, leaving administrator-entered details untouched.
 */
export function backfillUserCoPlusIdentity(): boolean {
  let changed = false;
  const seedById = new Map(seedUserDirectory.map(user => [user.id, user]));
  appState.appUsers = appState.appUsers.map(user => {
    const seed = seedById.get(user.id);
    const next: UserProfile = seed
      ? { ...user, username: seed.username, fullName: seed.fullName, email: seed.email, googleWorkspaceEmail: seed.googleWorkspaceEmail, coplusRole: seed.coplusRole }
      : { ...user, coplusRole: user.coplusRole ?? inferCoPlusRole(user.roles) };
    if (JSON.stringify(next) === JSON.stringify(user)) return user;
    changed = true;
    return next;
  });
  return changed;
}

/**
 * Starter form templates for channels that were created without one. AML is an evidence-backed case
 * review; operational risk is a tabular log that a branch fills in and pushes through without
 * attachments: together they exercise both capture flows.
 */
export const STARTER_FORM_TEMPLATES: Record<string, NonNullable<ReportChannel['schemaConfig']>> = {
  COMPLIANCE_AML: {
    tableName: 'compliance_aml',
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    fields: [
      { fieldKey: 'ma_giao_dich', label: 'Mã giao dịch', dataType: 'string', isRequired: true, excelHeaderAliases: ['Mã giao dịch'], displayOrder: 1, showInTableGrid: true },
      { fieldKey: 'loai_canh_bao', label: 'Loại cảnh báo', dataType: 'select', isRequired: true, excelHeaderAliases: ['Loại cảnh báo'], displayOrder: 2, showInTableGrid: true, dropdownOptions: [
        { label: 'Giao dịch đáng ngờ', value: 'giao_dich_dang_ngo' },
        { label: 'Vượt ngưỡng báo cáo', value: 'vuot_nguong_bao_cao' },
        { label: 'Trùng danh sách cấm vận', value: 'trung_danh_sach_cam_van' },
      ] },
      { fieldKey: 'ngay_canh_bao', label: 'Ngày cảnh báo', dataType: 'date', isRequired: false, excelHeaderAliases: ['Ngày cảnh báo'], displayOrder: 3, showInTableGrid: true },
      { fieldKey: 'gia_tri_giao_dich', label: 'Giá trị giao dịch (triệu đồng)', dataType: 'currency', isRequired: false, excelHeaderAliases: ['Giá trị giao dịch'], displayOrder: 4, showInTableGrid: true },
      { fieldKey: 'ket_luan_ra_soat', label: 'Kết luận rà soát', dataType: 'textarea', isRequired: false, excelHeaderAliases: ['Kết luận rà soát'], displayOrder: 5, showInTableGrid: false },
    ],
    formTemplate: {
      name: 'Mẫu rà soát cảnh báo AML', source: 'MANUAL', presentationMode: 'CASE_REVIEW', allowEvidenceAttachments: true,
      blocks: [
        { id: 'aml_section_1', type: 'SECTION', title: 'NỘI DUNG RÀ SOÁT', width: 'FULL' },
        { id: 'aml_sub_1', type: 'SUBSECTION', title: 'Thông tin cảnh báo', width: 'FULL' },
        { id: 'aml_f_1', type: 'FIELD', fieldKey: 'ma_giao_dich', width: 'THIRD' },
        { id: 'aml_f_2', type: 'FIELD', fieldKey: 'loai_canh_bao', width: 'THIRD' },
        { id: 'aml_f_3', type: 'FIELD', fieldKey: 'ngay_canh_bao', width: 'THIRD' },
        { id: 'aml_f_4', type: 'FIELD', fieldKey: 'gia_tri_giao_dich', width: 'THIRD' },
        { id: 'aml_sub_2', type: 'SUBSECTION', title: 'Kết luận', width: 'FULL' },
        { id: 'aml_f_5', type: 'FIELD', fieldKey: 'ket_luan_ra_soat', width: 'FULL' },
      ],
    },
  },
  OPERATIONAL_RISK: {
    tableName: 'operational_risk',
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    fields: [
      { fieldKey: 'su_kien_rui_ro', label: 'Sự kiện rủi ro', dataType: 'string', isRequired: true, excelHeaderAliases: ['Sự kiện rủi ro'], displayOrder: 1, showInTableGrid: true },
      { fieldKey: 'bo_phan_phat_sinh', label: 'Bộ phận phát sinh', dataType: 'string', isRequired: false, excelHeaderAliases: ['Bộ phận phát sinh'], displayOrder: 2, showInTableGrid: true },
      { fieldKey: 'ngay_phat_sinh', label: 'Ngày phát sinh', dataType: 'date', isRequired: false, excelHeaderAliases: ['Ngày phát sinh'], displayOrder: 3, showInTableGrid: true },
      { fieldKey: 'ton_that_uoc_tinh', label: 'Tổn thất ước tính (triệu đồng)', dataType: 'currency', isRequired: false, excelHeaderAliases: ['Tổn thất ước tính'], displayOrder: 4, showInTableGrid: true },
      { fieldKey: 'bien_phap_xu_ly', label: 'Biện pháp xử lý', dataType: 'string', isRequired: false, excelHeaderAliases: ['Biện pháp xử lý'], displayOrder: 5, showInTableGrid: true },
    ],
    formTemplate: {
      name: 'Bảng ghi nhận sự vụ rủi ro vận hành', source: 'MANUAL', presentationMode: 'EXCEL_GRID', allowEvidenceAttachments: false,
      blocks: [
        { id: 'opr_section_1', type: 'SECTION', title: 'SỰ VỤ RỦI RO VẬN HÀNH', width: 'FULL' },
        { id: 'opr_f_1', type: 'FIELD', fieldKey: 'su_kien_rui_ro', width: 'THIRD' },
        { id: 'opr_f_2', type: 'FIELD', fieldKey: 'bo_phan_phat_sinh', width: 'THIRD' },
        { id: 'opr_f_3', type: 'FIELD', fieldKey: 'ngay_phat_sinh', width: 'THIRD' },
        { id: 'opr_f_4', type: 'FIELD', fieldKey: 'ton_that_uoc_tinh', width: 'THIRD' },
        { id: 'opr_f_5', type: 'FIELD', fieldKey: 'bien_phap_xu_ly', width: 'THIRD' },
      ],
    },
  },
};

/** Only fills channels that carry no template at all; an administrator's own config is untouched. */
export function backfillChannelFormTemplates(): boolean {
  let changed = false;
  const starterChannelIds = new Set<string>();
  appState.reportChannels = appState.reportChannels.map(channel => {
    const starter = STARTER_FORM_TEMPLATES[channel.code.toUpperCase()];
    if (!starter) return channel;
    starterChannelIds.add(channel.id);
    const hasTemplate = (channel.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0
      || (channel.schemaConfig?.fields.length ?? 0) > 0;
    if (hasTemplate) return channel;
    changed = true;
    return { ...channel, schemaConfig: structuredClone(starter) };
  });

  // A finding resolves its form from the channel version it is pinned to, so a snapshot left
  // without a template would keep serving the old case-review defaults. Patching it in place is
  // correct here rather than cutting a new version: version pinning protects a finding from a later
  // policy change, and these channels had no configuration to change: this fills a gap.
  appState.reportChannelVersions = appState.reportChannelVersions.map(version => {
    if (!starterChannelIds.has(version.channelId)) return version;
    if ((version.snapshot.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0) return version;
    const channel = appState.reportChannels.find(item => item.id === version.channelId);
    if (!channel?.schemaConfig?.formTemplate) return version;
    changed = true;
    return { ...version, snapshot: { ...version.snapshot, schemaConfig: structuredClone(channel.schemaConfig) } };
  });
  return changed;
}

export function backfillFindingProvenance(): boolean {
  let changed = false;
  appState.findings = appState.findings.map(finding => {
    const campaignId = finding.campaignId ?? 'campaign-regular-2026';
    const inspectionTeamCode = finding.inspectionTeamCode
      ?? appState.auditCampaigns.find(campaign => campaign.id === campaignId)?.code;
    const businessLine = finding.businessLine
      ?? (finding.errorCode.toUpperCase().startsWith('TD') ? 'TIN_DUNG' as const : undefined);
    if (campaignId === finding.campaignId
      && inspectionTeamCode === finding.inspectionTeamCode
      && businessLine === finding.businessLine) return finding;
    changed = true;
    return { ...finding, campaignId, inspectionTeamCode, businessLine };
  });
  return changed;
}

export function backfillFindingSpecialCase(): boolean {
  let changed = false;
  appState.findings = appState.findings.map(finding => {
    const normalized = normalizeFindingSpecialCase(finding);
    if (normalized !== finding) changed = true;
    return normalized;
  });
  return changed;
}

export function synchronizeUserDirectoryModel(): boolean {
  const now = new Date().toISOString();
  let changed = false;
  const baselineTeams: OrgUnit[] = [
    {
      id: 'org-team-credit-audit',
      code: 'TEAM_CREDIT_AUDIT_01',
      name: 'Nhóm Kiểm toán Tín dụng 01',
      type: 'INTERNAL_TEAM',
      parentId: 'org-ho',
      leaderUserId: 'user-internal-supervisor',
      leaderName: 'Trần Lãnh Đạo (Giám Đốc Ban Kiểm Toán)',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'org-team-compliance',
      code: 'TEAM_COMPLIANCE_01',
      name: 'Nhóm Giám sát Tuân thủ 01',
      type: 'INTERNAL_TEAM',
      parentId: 'org-ho',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ];
  for (const team of baselineTeams) {
    if (!appState.orgUnits.some(unit => unit.id === team.id || unit.code === team.code)) {
      appState.orgUnits.push(team);
      changed = true;
    }
  }

  const creditTeam = appState.orgUnits.find(unit => unit.id === 'org-team-credit-audit');
  for (const user of appState.appUsers) {
    const credential = appState.credentialDirectory.find(item => item.userId === user.id);
    if (credential && user.username !== credential.username) {
      user.username = credential.username;
      changed = true;
    }
    if (!user.googleWorkspaceEmail && user.email) {
      user.googleWorkspaceEmail = user.email;
      changed = true;
    }
    if (creditTeam && user.id === 'user-internal-supervisor' && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: 'LEAD' as const,
      });
      changed = true;
    }
    if (creditTeam && user.id === 'user-internal-officer' && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: 'MEMBER' as const,
      });
      changed = true;
    }
    if (user.portal === 'BRANCH' && user.branchCode) {
      const branch = appState.orgUnits.find(unit => unit.type === 'BRANCH' && unit.code === user.branchCode);
      const cluster = branch ? appState.orgUnits.find(unit => unit.type === 'CLUSTER' && unit.id === branch.parentId) : undefined;
      const department = branch
        ? appState.orgUnits.find(unit => unit.type === 'DEPARTMENT' && unit.parentId === branch.id && unit.name === user.department)
        : undefined;
      if (branch && cluster && (user.branchName !== branch.name || user.clusterName !== cluster.name || (department && user.orgUnitId !== department.id))) {
        user.branchName = branch.name;
        user.clusterName = cluster.name;
        user.orgUnitId = department?.id ?? branch.id;
        user.scopes = [{
          scopeType: branchScopeTypeForRole(user.primaryRole),
          orgUnitId: branch.id,
          orgUnitCode: branch.code,
          clusterName: cluster.name,
          branchName: branch.name,
          departmentName: department?.name ?? user.department,
        }];
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * With demo seeding off there is no account to sign in with, so an instance holding real data is
 * opened by exactly one administrator supplied through the environment. The password is provided
 * pre-hashed: a plaintext password in an environment variable would be readable from the process
 * table and from the hosting dashboard.
 *
 * Generate the hash with:  node -e "import('./server/src/security/password.ts')" : or the
 * `npm run auth:hash-password` helper.
 */
export async function bootstrapAdministratorFromEnvironment(): Promise<boolean> {
  const username = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim().toLocaleLowerCase('vi-VN');
  const passwordHash = process.env.BOOTSTRAP_ADMIN_PASSWORD_HASH?.trim();
  if (!username || !passwordHash) return false;

  // Credentials live in memory, not in persisted state, so they must be re-registered on every
  // boot: including boots where the account itself was already persisted by an earlier one.
  const existing = appState.appUsers.find(user => user.username.toLocaleLowerCase('vi-VN') === username);
  if (existing) {
    const registered = appState.credentialDirectory.find(item => item.userId === existing.id);
    if (registered) registered.passwordHash = passwordHash;
    else appState.credentialDirectory.push({ userId: existing.id, username, passwordHash });
    return false;
  }

  const admin: UserProfile = {
    id: `user-${crypto.randomUUID()}`,
    username,
    email: process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || `${username}@localhost`,
    fullName: process.env.BOOTSTRAP_ADMIN_FULLNAME?.trim() || 'Quản trị hệ thống',
    portal: 'INTERNAL',
    roles: ['ADMIN'],
    primaryRole: 'ADMIN',
    coplusRole: 'ADMIN_HT',
    isActive: true,
    scopes: [{ scopeType: 'ALL' }],
  };
  appState.appUsers.push(admin);
  appState.credentialDirectory.push({ userId: admin.id, username, passwordHash });
  app.log.info({ username }, 'Đã tạo tài khoản quản trị khởi tạo từ biến môi trường');
  return true;
}

