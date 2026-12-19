import { loadDraftState, saveDraftState, type DraftChange, type DraftEntry, type DraftState } from './grid-drafts';
import type { KeyValueStorage } from './staged-import-retry';

export interface DraftTransport {
  list(): Promise<Record<string, DraftEntry>>;
  save(changes: Record<string, DraftChange>): Promise<Record<string, DraftEntry>>;
  /** Gửi lúc đóng tab, không đợi kết quả. */
  saveOnClose(changes: Record<string, DraftChange>): void;
}

/** Nhìn từ giao diện: có đang lưu không, hay vì sao chưa lưu được. */
export type DraftSyncStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'unavailable';

interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface DraftSyncOptions {
  userId: string;
  storage: KeyValueStorage;
  transport: DraftTransport;
  now?: () => Date;
  /** Đợi người dùng ngừng gõ ngần này rồi mới gửi. */
  debounceMs?: number;
  /** Gửi lại sau ngần này khi lần trước hỏng vì mạng. */
  retryMs?: number;
  timers?: Timers;
}

function failureKind(error: unknown): 'unavailable' | 'offline' {
  const code = (error as { code?: string } | undefined)?.code;
  return code === 'DRAFT_STORE_UNAVAILABLE' ? 'unavailable' : 'offline';
}

/**
 * Giữ nháp giải trình ở máy này và đồng bộ với máy chủ. Gõ xong 1,5 giây thì gửi; đóng tab thì gửi nốt;
 * mất mạng thì giữ lại và gửi khi có mạng. Hai máy sửa cùng một nháp thì bản có giờ sửa mới hơn thắng.
 */
export class DraftSyncEngine {
  private state: DraftState;
  private statusValue: DraftSyncStatus = 'idle';
  private readonly listeners = new Set<() => void>();
  private timer: unknown;
  private disposed = false;
  private saving: Promise<void> | null = null;
  private readonly now: () => Date;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly timers: Timers;

  public constructor(private readonly options: DraftSyncOptions) {
    this.now = options.now ?? (() => new Date());
    this.debounceMs = options.debounceMs ?? 1_500;
    this.retryMs = options.retryMs ?? 30_000;
    this.timers = options.timers ?? { set: (callback, ms) => setTimeout(callback, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
    this.state = loadDraftState(options.storage, options.userId, this.now);
  }

  public get status(): DraftSyncStatus { return this.statusValue; }
  public get pendingCount(): number { return Object.keys(this.state.pending).length; }

  /** Nội dung từng nháp để hiện trong ô nhập. */
  public get texts(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.state.entries).map(([key, entry]) => [key, entry.text]));
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Nạp nháp từ máy chủ, gộp với bản trên máy, rồi gửi phần chưa lên. */
  public async start(): Promise<void> {
    try {
      this.merge(await this.options.transport.list(), true);
      this.persist();
      this.setStatus(this.pendingCount > 0 ? 'saving' : 'saved');
      if (this.pendingCount > 0) await this.flush();
    } catch (error) {
      this.setStatus(failureKind(error));
      if (this.pendingCount > 0) this.scheduleRetry();
    }
  }

  public set(key: string, text: string): void {
    if (text === '') { this.remove(key); return; }
    const entry: DraftEntry = { text, updatedAt: this.now().toISOString() };
    this.state.entries[key] = entry;
    this.state.pending[key] = entry;
    this.changed();
  }

  public remove(key: string): void {
    if (!(key in this.state.entries) && !(key in this.state.pending)) return;
    delete this.state.entries[key];
    this.state.pending[key] = null;
    this.changed();
  }

  /** Gửi ngay những gì chưa lên. Trả về khi xong, kể cả khi thất bại (trạng thái cho biết kết quả). */
  public async flush(): Promise<void> {
    this.clearTimer();
    if (this.saving) { await this.saving; }
    if (this.pendingCount === 0) return;
    this.saving = this.send().finally(() => { this.saving = null; });
    await this.saving;
  }

  /** Đóng tab: gửi phần còn lại bằng đường gửi không chờ. */
  public flushOnClose(): void {
    if (this.pendingCount === 0) return;
    this.clearTimer();
    this.options.transport.saveOnClose({ ...this.state.pending });
  }

  /** Có mạng lại: thử gửi ngay. */
  public retry(): void {
    if (this.pendingCount > 0 && this.statusValue !== 'saving') void this.flush();
  }

  public dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.listeners.clear();
  }

  private async send(): Promise<void> {
    const batch = { ...this.state.pending };
    this.setStatus('saving');
    try {
      const server = await this.options.transport.save(batch);
      for (const [key, sent] of Object.entries(batch)) {
        // Chỉ bỏ khỏi hàng chờ nếu người dùng chưa sửa tiếp trong lúc đang gửi.
        const current = this.state.pending[key];
        if (current === sent || (current && sent && current.updatedAt === sent.updatedAt)) delete this.state.pending[key];
      }
      this.merge(server, false);
      this.persist();
      if (this.pendingCount > 0) { this.setStatus('saving'); this.scheduleFlush(); } else this.setStatus('saved');
    } catch (error) {
      this.setStatus(failureKind(error));
      this.scheduleRetry();
    }
  }

  /**
   * Gộp danh sách của máy chủ vào máy này. Bản mới hơn thắng. Nháp có ở máy này, không còn ở máy chủ
   * và không nằm trong hàng chờ nghĩa là đã bị xóa ở máy khác, nên bỏ đi.
   */
  private merge(server: Record<string, DraftEntry>, adoptMissing: boolean): void {
    for (const [key, remote] of Object.entries(server)) {
      const waiting = this.state.pending[key];
      if (waiting !== undefined && (waiting === null || waiting.updatedAt >= remote.updatedAt)) continue;
      const local = this.state.entries[key];
      if (!local || remote.updatedAt > local.updatedAt) this.state.entries[key] = remote;
      if (waiting && waiting.updatedAt < remote.updatedAt) delete this.state.pending[key];
    }
    if (adoptMissing) {
      for (const key of Object.keys(this.state.entries)) {
        if (!(key in server) && !(key in this.state.pending)) delete this.state.entries[key];
      }
    }
    this.emit();
  }

  private changed(): void {
    this.persist();
    this.emit();
    this.scheduleFlush();
  }

  private persist(): void {
    saveDraftState(this.options.storage, this.options.userId, this.state);
  }

  private scheduleFlush(): void {
    if (this.disposed) return;
    this.clearTimer();
    this.timer = this.timers.set(() => { this.timer = undefined; void this.flush(); }, this.debounceMs);
  }

  private scheduleRetry(): void {
    if (this.disposed || this.statusValue === 'unavailable') return;
    this.clearTimer();
    this.timer = this.timers.set(() => { this.timer = undefined; void this.flush(); }, this.retryMs);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
  }

  private setStatus(status: DraftSyncStatus): void {
    if (this.statusValue === status) return;
    this.statusValue = status;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
