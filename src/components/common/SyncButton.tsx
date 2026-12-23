import React, { useEffect, useRef, useState } from 'react';
import { CloudUpload, RefreshCw } from 'lucide-react';
import { behindGateway } from '../../services/gateway';
import { discardUnsent, lockLocalData, readSyncStatus, screenIsOutdated, syncLabel, syncSucceeded, type SyncStatus } from '../../services/sync-status';
import { UnsentDialog } from './UnsentDialog';

/** Hỏi dày khi đang tải để nút mở khóa ngay khi xong, hỏi thưa khi không có gì chạy. */
const BUSY_MS = 700;
// Lời hỏi được trả ngay trên máy. Hỏi thưa thì số việc chờ hiện trễ sau mỗi lần bấm.
const IDLE_MS = 1_500;

/**
 * Nút Đồng bộ, giờ của dữ liệu đang giữ trên máy và số việc chưa gửi lên web. Chỉ hiện trong ứng dụng
 * trên máy. Khi phiên web đã hết thì nút thành "Đăng nhập lại", vì đăng xuất sẽ xóa dữ liệu trên máy.
 */
export const SyncButton: React.FC<{ onSynced: () => Promise<unknown> }> = ({ onSynced }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [running, setRunning] = useState(false);
  const [listing, setListing] = useState(false);
  const last = useRef<SyncStatus | null>(null);
  const reload = useRef(onSynced);
  reload.current = onSynced;

  /** Ghi trạng thái mới. Ứng dụng tự gửi ngầm, nên gửi xong hay bị từ chối thì màn hình phải tải lại. */
  const receive = (next: SyncStatus | null) => {
    if (next && screenIsOutdated(last.current, next)) void reload.current();
    last.current = next;
    setStatus(next);
  };

  useEffect(() => {
    if (!behindGateway()) return undefined;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      const next = await readSyncStatus();
      if (stopped) return;
      receive(next);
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
      // Tải lỗi thì giữ nguyên màn hình; dòng chữ cạnh nút đã nói lý do.
      last.current = next;
      setStatus(next);
      if (next && syncSucceeded(next)) await onSynced();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex items-center gap-2" data-testid="sync-control">
      <span role="status" className="hidden max-w-[16rem] truncate text-xs text-teal-100 md:block" title={label}>{label}</span>
      {status.unsent.length > 0 && (
        <button type="button" onClick={() => setListing(true)} title="Xem việc chưa đồng bộ" aria-label={`Xem ${status.unsent.length} việc chưa đồng bộ`} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-300 px-2.5 py-2 text-xs font-black text-slate-900 hover:bg-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
          <CloudUpload className="h-4 w-4" aria-hidden="true" />
          {status.unsent.length}
        </button>
      )}
      {listing && <UnsentDialog items={status.unsent} onClose={() => setListing(false)} onDiscard={async id => {
        const next = await discardUnsent(id);
        if (!next) return;
        last.current = next;
        setStatus(next);
        await reload.current();
      }} />}
      <button type="button" onClick={() => void sync()} disabled={busy} title={label} className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/30 px-3 py-2 text-xs font-bold text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60">
        <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
        {status.needsLogin ? 'Đăng nhập lại' : 'Đồng bộ'}
      </button>
    </div>
  );
};
