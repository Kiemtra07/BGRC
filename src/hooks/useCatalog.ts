import { useCallback, useEffect, useState, type ComponentProps } from 'react';
import type { AuditCampaign, OrgUnit, ReportChannel, UserProfile } from '../../shared/contracts';
import { api, type BootstrapResponse } from '../services/api';
import type { AdminPortal } from '../components/admin/AdminPortal';

type AdminPortalProps = ComponentProps<typeof AdminPortal>;

/** Các callback ghi mà trang Cấu hình cần; mỗi cái gọi máy chủ rồi cập nhật đúng danh sách của nó. */
export type AdminCatalogHandlers = Pick<AdminPortalProps,
  | 'onOrgUnitCreated' | 'onOrgUnitUpdated' | 'onOrgUnitDeleted' | 'onOrgUnitsImported'
  | 'onUserCreated' | 'onUsersImported' | 'onUserUpdated' | 'onUserDeleted' | 'onUserPasswordReset' | 'onAuthenticatorChange'
  | 'onChannelCreated' | 'onChannelUpdated' | 'onChannelDeleted'
  | 'onCampaignCreated' | 'onCampaignUpdated' | 'onCampaignDeleted' | 'onCampaignImportDraft' | 'onCampaignProvisionDrive'>;

/**
 * Phần danh mục cần thay sau một lượt đồng bộ. Trang cấu hình đã tải thì lấy lại bản đầy đủ, để đơn vị
 * và loại báo cáo rút gọn của lượt khởi động không đè lên; không lấy được thì giữ phần đang có.
 */
export async function catalogAfterSync(
  bootstrap: Pick<BootstrapResponse, 'channels' | 'campaigns' | 'branches'>,
  adminLoaded: boolean,
  loadAdmin: typeof api.getAdminBootstrap = api.getAdminBootstrap,
): Promise<{ campaigns: AuditCampaign[]; orgUnits?: OrgUnit[]; channels?: ReportChannel[]; users?: UserProfile[] }> {
  if (!adminLoaded) return { campaigns: bootstrap.campaigns, orgUnits: bootstrap.branches, channels: bootstrap.channels };
  const admin = await loadAdmin().catch(() => null);
  return admin ? { campaigns: bootstrap.campaigns, ...admin } : { campaigns: bootstrap.campaigns };
}

/**
 * Danh mục dùng chung của cả ứng dụng: kênh dữ liệu, chuyên đề, đơn vị và người dùng.
 *
 * Kênh, chuyên đề và đơn vị đến cùng lượt khởi động nên màn hồ sơ dùng ngay. Người dùng và bản đầy
 * đủ của danh mục chỉ cần cho trang Cấu hình, nên chỉ tải khi người có quyền mở trang đó, một lần.
 */
export function useCatalog({ adminActive, onError }: {
  /** Đang ở trang Cấu hình và có quyền cấu hình danh mục. */
  adminActive: boolean;
  onError: (message: string) => void;
}) {
  const [channels, setChannels] = useState<ReportChannel[]>([]);
  const [campaigns, setCampaigns] = useState<AuditCampaign[]>([]);
  const [orgUnits, setOrgUnits] = useState<OrgUnit[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [adminCatalogLoaded, setAdminCatalogLoaded] = useState(false);

  useEffect(() => {
    if (!adminActive || adminCatalogLoaded) return;
    let active = true;
    api.getAdminBootstrap()
      .then(({ users: userList, orgUnits: units, channels: allChannels }) => {
        if (!active) return;
        setUsers(userList);
        setOrgUnits(units);
        setChannels(allChannels);
        setAdminCatalogLoaded(true);
      })
      .catch(reason => { if (active) onError(reason instanceof Error ? reason.message : 'Không thể tải dữ liệu cấu hình.'); });
    return () => { active = false; };
  }, [adminActive, adminCatalogLoaded]);

  /** Nhận danh mục từ lượt khởi động. */
  const applyBootstrap = useCallback((bootstrap: Pick<BootstrapResponse, 'channels' | 'campaigns' | 'branches'>) => {
    setChannels(bootstrap.channels);
    setCampaigns(bootstrap.campaigns);
    setOrgUnits(bootstrap.branches);
  }, []);

  const refreshAfterSync = async (bootstrap: Pick<BootstrapResponse, 'channels' | 'campaigns' | 'branches'>) => {
    const next = await catalogAfterSync(bootstrap, adminCatalogLoaded);
    setCampaigns(next.campaigns);
    if (next.orgUnits) setOrgUnits(next.orgUnits);
    if (next.channels) setChannels(next.channels);
    if (next.users) setUsers(next.users);
  };

  /** Đăng xuất: bỏ phần chỉ dành cho quản trị để người đăng nhập sau không thấy danh sách người dùng của người trước. */
  const resetAdmin = useCallback(() => {
    setAdminCatalogLoaded(false);
    setUsers([]);
  }, []);

  /** Tạo chuyên đề rồi kích hoạt ngay, để màn Nhập dữ liệu dùng được trong một bước. */
  const createActiveCampaign = async (campaign: Parameters<typeof api.createCampaign>[0]): Promise<AuditCampaign> => {
    const created = await api.createCampaign(campaign);
    const active = await api.updateCampaign(created.id, { expectedVersion: created.version, status: 'ACTIVE' });
    setCampaigns(previous => [...previous, active]);
    return active;
  };

  const adminHandlers: AdminCatalogHandlers = {
    onOrgUnitCreated: async unit => { const created = await api.createOrgUnit(unit); setOrgUnits(previous => [...previous, created]); },
    onOrgUnitUpdated: async (id, unit) => { const updated = await api.updateOrgUnit(id, unit); setOrgUnits(previous => previous.map(item => item.id === id ? updated : item)); },
    onOrgUnitDeleted: async id => { await api.deleteOrgUnit(id); setOrgUnits(previous => previous.filter(item => item.id !== id)); },
    onOrgUnitsImported: async batch => { const result = await api.importOrgUnits(batch); setOrgUnits(previous => [...previous, ...result.created.map(row => row.unit)]); return result; },
    onUserCreated: async user => { const created = await api.createUser(user); setUsers(previous => [...previous, created.user]); return created; },
    onUsersImported: async batch => { const result = await api.importUsers(batch); setUsers(previous => [...previous, ...result.created.map(row => row.user)]); return result; },
    onUserUpdated: async (id, data) => { const result = await api.updateUser(id, data); setUsers(previous => previous.map(item => item.id === id ? result.user : item)); return result.user; },
    onUserDeleted: async id => { await api.deleteUser(id); setUsers(previous => previous.filter(item => item.id !== id)); },
    onUserPasswordReset: id => api.resetUserPassword(id),
    onAuthenticatorChange: async (id, data) => { const result = await api.updateUserAuthenticator(id, data); setUsers(previous => previous.map(item => item.id === id ? result.user : item)); return result; },
    onChannelCreated: async channel => { const created = await api.createChannel(channel); setChannels(previous => [...previous, created]); },
    onChannelUpdated: async (id, channel) => { const updated = await api.updateChannel(id, channel); setChannels(previous => previous.map(item => item.id === id ? updated : item)); },
    onChannelDeleted: async id => { await api.deleteChannel(id); setChannels(previous => previous.filter(item => item.id !== id)); },
    onCampaignCreated: async campaign => { const created = await api.createCampaign(campaign); setCampaigns(previous => [...previous, created]); },
    onCampaignUpdated: async (id, campaign) => { const updated = await api.updateCampaign(id, campaign); setCampaigns(previous => previous.map(item => item.id === id ? updated : item)); },
    onCampaignDeleted: async id => { await api.deleteCampaign(id); setCampaigns(previous => previous.filter(item => item.id !== id)); },
    onCampaignImportDraft: file => api.importCampaignDraft(file),
    onCampaignProvisionDrive: async id => { const updated = await api.provisionCampaignDrive(id); setCampaigns(previous => previous.map(item => item.id === id ? updated : item)); },
  };

  return { channels, campaigns, orgUnits, users, adminCatalogLoaded, applyBootstrap, refreshAfterSync, resetAdmin, createActiveCampaign, adminHandlers };
}
