import { describe, expect, it } from 'vitest';
import { DraftSyncEngine, type DraftTransport } from '../../src/services/draft-sync';
import type { DraftChange, DraftEntry } from '../../src/services/grid-drafts';
import { draftStatusText } from '../../src/components/reports/FindingGridWorkspace';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
};

/** Đồng hồ và bộ hẹn giờ chạy tay, để test không phải chờ thật. */
function manualTime(start = Date.parse('2026-12-19T08:00:00.000Z')) {
  let clock = start;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let next = 1;
  return {
    now: () => new Date(clock),
    timers: {
      set: (callback: () => void, ms: number) => { const id = next++; timers.set(id, { at: clock + ms, callback }); return id; },
      clear: (handle: unknown) => { timers.delete(handle as number); },
    },
    advance(ms: number) {
      clock += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= clock) { timers.delete(id); timer.callback(); }
    },
    get waiting() { return timers.size; },
  };
}

/** Máy chủ giả: giữ nháp, ghi lại từng lần gọi, có thể bật lỗi mạng hoặc lỗi chưa có bảng. */
class FakeServer implements DraftTransport {
  public drafts: Record<string, DraftEntry> = {};
  public saves: Array<Record<string, DraftChange>> = [];
  public closeSaves: Array<Record<string, DraftChange>> = [];
  public failure: { code: string } | null = null;
  public async list() { if (this.failure) throw Object.assign(new Error('lỗi'), this.failure); return structuredClone(this.drafts); }
  public async save(changes: Record<string, DraftChange>) {
    if (this.failure) throw Object.assign(new Error('lỗi'), this.failure);
    this.saves.push(structuredClone(changes));
    for (const [key, change] of Object.entries(changes)) {
      if (change === null) delete this.drafts[key];
      else if (!this.drafts[key] || this.drafts[key].updatedAt <= change.updatedAt) this.drafts[key] = change;
    }
    return structuredClone(this.drafts);
  }
  public saveOnClose(changes: Record<string, DraftChange>) { this.closeSaves.push(structuredClone(changes)); }
}

const setup = (server = new FakeServer(), storage = memoryStorage()) => {
  const time = manualTime();
  const engine = new DraftSyncEngine({ userId: 'an', storage, transport: server, now: time.now, timers: time.timers, debounceMs: 1_500, retryMs: 30_000 });
  return { server, storage, time, engine };
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('đồng bộ nháp giải trình', () => {
  it('gõ xong 1,5 giây mới gửi, gõ liên tục chỉ gửi một lần với bản cuối', async () => {
    const { server, time, engine } = setup();
    await engine.start();
    engine.set('f1', 'Đã');
    time.advance(1_000);
    engine.set('f1', 'Đã sửa');
    time.advance(1_000);
    expect(server.saves).toHaveLength(0);
    time.advance(600);
    await settle();
    expect(server.saves).toHaveLength(1);
    expect(server.saves[0].f1).toMatchObject({ text: 'Đã sửa' });
    expect(engine.status).toBe('saved');
    expect(engine.pendingCount).toBe(0);
  });

  it('xóa chữ trong ô thì xóa nháp cả ở máy chủ', async () => {
    const { server, time, engine } = setup();
    await engine.start();
    engine.set('f1', 'x');
    await engine.flush();
    expect(Object.keys(server.drafts)).toEqual(['f1']);
    engine.set('f1', '');
    time.advance(1_600);
    await settle();
    expect(server.drafts).toEqual({});
    expect(engine.texts).toEqual({});
  });

  it('mở lại ở máy khác: nạp nháp từ máy chủ', async () => {
    const server = new FakeServer();
    server.drafts.f1 = { text: 'Viết ở máy trước', updatedAt: '2026-12-19T07:00:00.000Z' };
    const { engine } = setup(server);
    await engine.start();
    expect(engine.texts).toEqual({ f1: 'Viết ở máy trước' });
    expect(engine.status).toBe('saved');
  });

  it('bản mới hơn thắng khi hai máy sửa cùng một nháp', async () => {
    const server = new FakeServer();
    const storage = memoryStorage();
    storage.setItem('audit-bgs:grid-draft-sync:an', JSON.stringify({ entries: { f1: { text: 'trên máy này, cũ', updatedAt: '2026-12-19T06:00:00.000Z' } }, pending: {} }));
    server.drafts.f1 = { text: 'máy kia, mới hơn', updatedAt: '2026-12-19T07:00:00.000Z' };
    const { engine } = setup(server, storage);
    await engine.start();
    expect(engine.texts.f1).toBe('máy kia, mới hơn');
  });

  it('nháp gõ lúc mất mạng được giữ rồi gửi khi có mạng', async () => {
    const server = new FakeServer();
    server.failure = { code: 'API_NETWORK_ERROR' };
    const { storage, time, engine } = setup(server);
    await engine.start();
    expect(engine.status).toBe('offline');
    engine.set('f1', 'Gõ lúc mất mạng');
    time.advance(1_600);
    await settle();
    expect(engine.status).toBe('offline');
    expect(engine.pendingCount).toBe(1);
    // Đóng trình duyệt rồi mở lại: hàng chờ vẫn còn trên máy.
    const reopened = new DraftSyncEngine({ userId: 'an', storage, transport: server, now: time.now, timers: time.timers });
    expect(reopened.pendingCount).toBe(1);
    server.failure = null;
    engine.retry();
    await settle();
    expect(server.drafts.f1.text).toBe('Gõ lúc mất mạng');
    expect(engine.status).toBe('saved');
  });

  it('tự thử lại sau 30 giây khi lần trước hỏng vì mạng', async () => {
    const server = new FakeServer();
    const { time, engine } = setup(server);
    await engine.start();
    server.failure = { code: 'API_NETWORK_ERROR' };
    engine.set('f1', 'x');
    time.advance(1_600);
    await settle();
    expect(engine.status).toBe('offline');
    server.failure = null;
    time.advance(30_000);
    await settle();
    expect(server.drafts.f1.text).toBe('x');
  });

  it('máy chủ chưa có bảng nháp thì báo riêng và không thử lại liên tục', async () => {
    const server = new FakeServer();
    server.failure = { code: 'DRAFT_STORE_UNAVAILABLE' };
    const { time, engine } = setup(server);
    await engine.start();
    engine.set('f1', 'x');
    time.advance(1_600);
    await settle();
    expect(engine.status).toBe('unavailable');
    expect(time.waiting).toBe(0);
    expect(engine.texts.f1).toBe('x');
  });

  it('nháp bị xóa ở máy khác thì mất luôn ở máy này, trừ khi đang chờ gửi', async () => {
    const server = new FakeServer();
    const storage = memoryStorage();
    const stamp = '2026-12-19T06:00:00.000Z';
    storage.setItem('audit-bgs:grid-draft-sync:an', JSON.stringify({
      entries: { daXoaOMayKhac: { text: 'a', updatedAt: stamp }, chuaGui: { text: 'b', updatedAt: stamp } },
      pending: { chuaGui: { text: 'b', updatedAt: stamp } },
    }));
    const { engine } = setup(server, storage);
    await engine.start();
    expect(Object.keys(engine.texts)).toEqual(['chuaGui']);
    expect(server.drafts.chuaGui.text).toBe('b');
  });

  it('sửa tiếp trong lúc đang gửi thì phần sửa thêm vẫn được gửi', async () => {
    const server = new FakeServer();
    const { time, engine } = setup(server);
    await engine.start();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = server.save.bind(server);
    server.save = async changes => { await gate; return original(changes); };
    engine.set('f1', 'bản một');
    const flushing = engine.flush();
    time.advance(10);
    engine.set('f1', 'bản hai');
    release();
    await flushing;
    time.advance(1_600);
    await settle();
    expect(server.drafts.f1.text).toBe('bản hai');
    expect(engine.pendingCount).toBe(0);
  });

  it('đóng tab gửi nốt phần chưa lên bằng đường gửi không chờ', async () => {
    const { server, engine } = setup();
    await engine.start();
    engine.set('f1', 'chưa kịp gửi');
    engine.flushOnClose();
    expect(server.closeSaves).toHaveLength(1);
    expect(server.closeSaves[0].f1).toMatchObject({ text: 'chưa kịp gửi' });
  });

  it('không có gì chờ thì đóng tab không gửi gì', async () => {
    const { server, engine } = setup();
    await engine.start();
    engine.flushOnClose();
    expect(server.closeSaves).toHaveLength(0);
  });

  it('báo cho giao diện mỗi khi nháp hoặc trạng thái đổi, ngừng báo sau khi hủy đăng ký', async () => {
    const { time, engine } = setup();
    let calls = 0;
    const stop = engine.subscribe(() => { calls += 1; });
    await engine.start();
    engine.set('f1', 'x');
    expect(calls).toBeGreaterThan(0);
    stop();
    const before = calls;
    time.advance(1_600);
    await settle();
    expect(calls).toBe(before);
  });
});

describe('câu báo trạng thái nháp', () => {
  it('mỗi trạng thái có một câu riêng, nói đúng việc nháp đang ở đâu', () => {
    expect(draftStatusText('saved', 0)).toContain('đã lưu trên máy chủ');
    expect(draftStatusText('saving', 1)).toContain('Đang lưu');
    expect(draftStatusText('offline', 2)).toContain('Chưa gửi được 2 nháp');
    expect(draftStatusText('unavailable', 1)).toContain('giữ trên máy này');
    expect(draftStatusText('idle', 0)).toContain('Đang đối chiếu');
  });
});
