import React from 'react';
import { BarChart3, FileUp, LayoutDashboard, Settings } from 'lucide-react';
import { UserProfile, coplusRoleLabel } from '../../../shared/contracts';
import { userRoleLabels } from '../../content/ui-copy';
import type { RouteSurface } from '../../lib/app-route';
import { SyncButton } from './SyncButton';
import { UserMenu } from './UserMenu';

/** Thanh đầu trang: tên hệ thống, bốn màn chính theo quyền, và menu tài khoản. */
export const AppHeader: React.FC<{
  surface: RouteSurface;
  currentUser: UserProfile;
  canImport: boolean;
  canConfigureCatalog: boolean;
  onNavigate: (surface: RouteSurface) => void;
  onChangePassword: () => void;
  onLogout: () => void;
  onSynced: () => Promise<unknown>;
}> = ({ surface, currentUser, canImport, canConfigureCatalog, onNavigate, onChangePassword, onLogout, onSynced }) => (
  <header className="sticky top-0 z-40 bg-[#006b68] text-white shadow-lg shadow-teal-950/10">
    <div className="mx-auto flex min-w-0 max-w-[1480px] flex-wrap items-center gap-2 px-3 py-3 sm:px-6 lg:flex-nowrap lg:gap-4">
      <div className="flex min-w-0 shrink-0 items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-sm font-black text-brand-600">AM</div>
        <div className="min-w-0"><h1 className="truncate text-sm font-black tracking-wide">AUDIT MONITORING</h1><p className="hidden text-xs text-teal-100 sm:block">Quản lý sai sót và hồ sơ khắc phục</p></div>
      </div>
      <nav className="order-3 flex min-w-0 w-full max-w-full gap-1 overflow-x-auto border-t border-white/10 pt-2 lg:order-none lg:w-auto lg:flex-1 lg:border-t-0 lg:pt-0" aria-label="Điều hướng chính">
        <NavButton active={surface === 'CASES'} onClick={() => onNavigate('CASES')} icon={<LayoutDashboard />} label="Hồ sơ khách hàng" />
        {canImport && <NavButton active={surface === 'IMPORT'} onClick={() => onNavigate('IMPORT')} icon={<FileUp />} label="Nhập dữ liệu" />}
        <NavButton active={surface === 'REPORTS'} onClick={() => onNavigate('REPORTS')} icon={<BarChart3 />} label="Báo cáo" />
        {canConfigureCatalog && <NavButton active={surface === 'ADMIN'} onClick={() => onNavigate('ADMIN')} icon={<Settings />} label="Cấu hình" />}
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <SyncButton onSynced={onSynced} />
        <UserMenu
          fullName={currentUser.fullName}
          unit={currentUser.department || currentUser.branchName || currentUser.clusterName || 'Chưa phân công'}
          roleText={currentUser.coplusRole ? coplusRoleLabel(currentUser.coplusRole) : userRoleLabels[currentUser.primaryRole]}
          onChangePassword={onChangePassword}
          onLogout={onLogout}
        />
      </div>
    </div>
  </header>
);

const NavButton: React.FC<{ active: boolean; onClick: () => void; icon: React.ReactElement; label: string }> = ({ active, onClick, icon, label }) => <button onClick={onClick} className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${active ? 'bg-white text-brand-600' : 'text-teal-50 hover:bg-white/10'}`}>{React.cloneElement(icon, { className: 'h-4 w-4' } as React.HTMLAttributes<HTMLElement>)}{label}</button>;
