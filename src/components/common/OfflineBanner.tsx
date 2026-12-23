import React, { useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';
import { getConnectionSnapshot, offlineNotice, subscribeConnection } from '../../services/connection-state';
import { keepsWorkOffline } from '../../services/gateway';

/** Băng báo khi màn hình đang hiện bản đã lưu thay vì dữ liệu mới nhất của bản web. */
export const OfflineBanner: React.FC = () => {
  const { cachedAt } = useSyncExternalStore(subscribeConnection, getConnectionSnapshot, getConnectionSnapshot);
  const notice = offlineNotice(cachedAt, keepsWorkOffline());
  if (!notice) return null;
  return <p role="status" data-testid="offline-banner" className="flex items-start gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900">
    <WifiOff className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    <span>{notice}</span>
  </p>;
};
