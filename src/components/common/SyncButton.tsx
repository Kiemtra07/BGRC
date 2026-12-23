import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { behindGateway } from '../../services/gateway';
import { lockLocalData, readSyncStatus, syncLabel, syncSucceeded, type SyncStatus } from '../../services/sync-status';

/** Hỏi dày khi đang tải để nút mở khóa ngay khi xong, hỏi thưa khi không có gì chạy. */
const BUSY_MS = 700;
const IDLE_MS = 5_000;

/**
 * Nút Đồng bộ và giờ của dữ liệu đang giữ trên máy. Chỉ hiện trong ứng dụng trên máy. Khi phiên web đã
 * hết thì nút thành "Đăng nhập lại", vì đăng xuất sẽ xóa dữ liệu trên máy.
 */
export const SyncButton: React.FC<{ onSynced: () => Promise<unknown> }> = ({ onSynced }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!behindGateway()) return undefined;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      const next = await readSyncStatus();
      if (stopped) return;
      setStatus(next);
      timer = window.setTimeout(() => void poll(), next?.syncing ? BUSY_MS : IDLE_MS);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);

  if (!status) return null;
  const busy = running || status.syncing;
  const label = syncLabel(busy ? { ...status, syncing: true } : status);

  const sync = async () => {
    if (status.needsLogin) {
      if (await lockLocalData()) window.location.reload();
      return;
    }
    setRunning(true);
    try {
      const next = await readSyncStatus('POST');
      setStatus(next);
      // Tải lỗi thì giữ nguyên màn hình; dòng chữ cạnh nút đã nói lý do.
      if (next && syncSucceeded(next)) await onSynced();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex items-center gap-2" data-testid="sync-control">
      <span role="status" className="hidden max-w-[16rem] truncate text-xs text-teal-100 md:block" title={label}>{label}</span>
      <button type="button" onClick={() => void sync()} disabled={busy} title={label} className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/30 px-3 py-2 text-xs font-bold text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60">
        <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
        {status.needsLogin ? 'Đăng nhập lại' : 'Đồng bộ'}
      </button>
    </div>
  );
};
