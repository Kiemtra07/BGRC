import { useEffect, useMemo, useState } from 'react';
import { DraftSyncEngine, type DraftSyncStatus } from '../services/draft-sync';
import { api } from '../services/api';

export interface SyncedDrafts {
  drafts: Record<string, string>;
  status: DraftSyncStatus;
  /** Số nháp chưa được máy chủ xác nhận. */
  pending: number;
  setDraft(key: string, text: string): void;
  clearDraft(key: string): void;
}

const SCOPE = 'grid-explanations';

/** Nháp giải trình của người dùng: giữ ở tab, đồng bộ với máy chủ, gửi nốt khi đóng tab. */
export function useSyncedDrafts(userId: string): SyncedDrafts {
  const engine = useMemo(() => new DraftSyncEngine({
    userId,
    storage: window.sessionStorage,
    transport: {
      list: async () => (await api.getDrafts(SCOPE)).drafts,
      save: async changes => (await api.saveDrafts(SCOPE, changes)).drafts,
      saveOnClose: changes => api.saveDraftsOnClose(SCOPE, changes),
    },
  }), [userId]);
  const [, bump] = useState(0);

  useEffect(() => {
    const unsubscribe = engine.subscribe(() => bump(value => value + 1));
    void engine.start();
    const onHide = () => { if (document.visibilityState === 'hidden') engine.flushOnClose(); };
    const onPageHide = () => engine.flushOnClose();
    const onOnline = () => engine.retry();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
      unsubscribe();
      void engine.flush().finally(() => engine.dispose());
    };
  }, [engine]);

  return {
    drafts: engine.texts,
    status: engine.status,
    pending: engine.pendingCount,
    setDraft: (key, text) => engine.set(key, text),
    clearDraft: key => engine.remove(key),
  };
}
