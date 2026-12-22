import { describe, expect, it } from 'vitest';
import type { WorkflowEvent } from '../../shared/contracts';
import { insertOutboxEvents } from '../../server/src/repositories/outbox';
import { PostgresStateRepository } from '../../server/src/repositories/postgres-state';
import { createStateRepository } from '../../server/src/repositories/state-repository';

interface TestState {
  label: string;
  values: number[];
}

interface QueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number;
}

class FakePostgresClient {
  public readonly queries: string[] = [];
  public released = false;
  private transactionState: TestState | undefined;
  private transactionVersion = 0;

  public constructor(
    public state?: TestState,
    public version = 0,
  ) {}

  public async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    this.queries.push(normalized);
    if (normalized === 'BEGIN' || normalized === "BEGIN; SET LOCAL app.runtime_role = 'backend'") {
      this.transactionState = structuredClone(this.state);
      this.transactionVersion = this.version;
    } else if (normalized === 'ROLLBACK') {
      this.state = structuredClone(this.transactionState);
      this.version = this.transactionVersion;
    } else if (/SELECT payload, version FROM app_state_snapshots/i.test(normalized)) {
      return this.state
        ? { rows: [{ payload: structuredClone(this.state), version: this.version }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    } else if (/INSERT INTO app_state_snapshots/i.test(normalized)) {
      this.state = structuredClone(params[1] as TestState);
      this.version += 1;
      return { rows: [{ version: this.version }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  public release(): void {
    this.released = true;
  }
}

class FakePostgresPool {
  public constructor(public readonly client: FakePostgresClient) {}

  public async connect(): Promise<FakePostgresClient> {
    return this.client;
  }
}

describe('PostgresStateRepository', () => {
  it('reports durable only after a live PostgreSQL probe succeeds', async () => {
    const client = new FakePostgresClient();
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await expect(repository.getStatus()).resolves.toEqual({ mode: 'postgres', durable: true, ready: true });
    expect(client.queries).toContain('SELECT 1');
    expect(client.released).toBe(true);
  });

  it('loads a cloned fallback when PostgreSQL has not been backfilled yet', async () => {
    const fallback = { label: 'Khởi tạo', values: [1] };
    const client = new FakePostgresClient();
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    const loaded = await repository.load(fallback);
    loaded.values.push(2);

    expect(fallback.values).toEqual([1]);
    expect(client.queries).toContain("BEGIN; SET LOCAL app.runtime_role = 'backend'");
    expect(client.queries).toContain('COMMIT');
  });

  it('exposes whether the one-time backfill target already exists', async () => {
    const client = new FakePostgresClient();
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await expect(repository.hasSnapshot()).resolves.toBe(false);
    await repository.save({ label: 'Đã backfill', values: [1] });
    await expect(repository.hasSnapshot()).resolves.toBe(true);
  });

  it('serializes updates and persists the latest database snapshot in one transaction', async () => {
    const client = new FakePostgresClient({ label: 'Bản mới nhất', values: [1, 2] }, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    const saved = await repository.update({ label: 'Bản cũ', values: [] }, latest => {
      latest.values.push(3);
    });

    expect(saved).toEqual({ label: 'Bản mới nhất', values: [1, 2, 3] });
    expect(client.state).toEqual(saved);
    expect(client.queries.some(sql => /pg_advisory_xact_lock/i.test(sql))).toBe(true);
    expect(client.queries.at(-1)).toBe('COMMIT');
  });

  it('writes workflow history in the same transaction as the snapshot', async () => {
    const client = new FakePostgresClient({ label: 'Bản mới nhất', values: [1] }, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });
    const event: WorkflowEvent = {
      id: 'evt-test-001',
      findingId: 'find-test-001',
      command: 'SUBMIT_BRANCH',
      fromStatus: 'PENDING',
      toStatus: 'SUBMITTED_BRANCH',
      actorUserId: 'user-test-001',
      actorName: 'Người kiểm thử',
      actorRole: 'BRANCH_INPUT',
      createdAt: '2026-09-02T00:00:00.000Z',
    };

    await repository.updateWithWorkflowEvents({ label: 'Bản cũ', values: [] }, latest => {
      latest.values.push(2);
    }, [event]);

    const ledgerWrite = client.queries.findIndex(sql => /INSERT INTO workflow_event_ledger/i.test(sql));
    const snapshotWrite = client.queries.findIndex(sql => /INSERT INTO app_state_snapshots/i.test(sql));
    expect(ledgerWrite).toBeGreaterThan(snapshotWrite);
    expect(client.queries.at(-1)).toBe('COMMIT');
  });

  it('runs a command finalizer before the snapshot transaction commits', async () => {
    const client = new FakePostgresClient({ label: 'Bản mới nhất', values: [1] }, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await repository.updateWithWorkflowEvents(
      { label: 'Bản cũ', values: [] },
      latest => { latest.values.push(2); },
      [],
      async transactionClient => { await transactionClient.query('UPDATE idempotency_keys SET response_status = 200'); },
    );

    const finalizer = client.queries.findIndex(sql => /UPDATE idempotency_keys/i.test(sql));
    const snapshotWrite = client.queries.findIndex(sql => /INSERT INTO app_state_snapshots/i.test(sql));
    const commit = client.queries.findIndex(sql => sql === 'COMMIT');
    expect(finalizer).toBeGreaterThan(snapshotWrite);
    expect(finalizer).toBeLessThan(commit);
  });

  it('hands the saved state to the finalizer so a projection is written from what was committed', async () => {
    const client = new FakePostgresClient({ label: 'Bản mới nhất', values: [1] }, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });
    let seen: TestState | undefined;
    let versionSeen: string | undefined;

    const saved = await repository.updateWithWorkflowEvents(
      { label: 'Bản cũ', values: [] },
      latest => { latest.values.push(2); },
      [],
      async (_transactionClient, state) => {
        seen = state;
        versionSeen = repository.currentVersion();
      },
    );

    expect(seen).toEqual({ label: 'Bản mới nhất', values: [1, 2] });
    expect(seen).toBe(saved);
    // Bản chiếu phải mang đúng số phiên bản vừa ghi, không phải số của lần đọc trước.
    expect(versionSeen).toBe('5');
  });

  it('commits an outbox delivery in the same transaction as the updated snapshot', async () => {
    const client = new FakePostgresClient({ label: 'SLA trước khi đánh giá', values: [1] }, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await repository.updateWithWorkflowEvents(
      { label: 'Bản cũ', values: [] },
      latest => { latest.values.push(2); },
      [],
      transactionClient => insertOutboxEvents(transactionClient, [{
        eventType: 'SLA_REMINDER', aggregateType: 'FINDING', aggregateId: 'find-test-001',
        payload: { findingId: 'find-test-001' }, dedupeKey: 'sla-reminder:find-test-001:2026-09-05:1',
      }]),
    );

    const snapshotWrite = client.queries.findIndex(sql => /INSERT INTO app_state_snapshots/i.test(sql));
    const outboxWrite = client.queries.findIndex(sql => /INSERT INTO outbox_events/i.test(sql));
    const commit = client.queries.findIndex(sql => sql === 'COMMIT');
    expect(outboxWrite).toBeGreaterThan(snapshotWrite);
    expect(outboxWrite).toBeLessThan(commit);
  });

  it('rolls back the snapshot when a canonical command finalizer fails', async () => {
    const committed = { label: 'Lịch sử giao lại trước đó', values: [1] };
    const client = new FakePostgresClient(committed, 4);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await expect(repository.updateWithWorkflowEvents(
      committed,
      latest => { latest.values.push(2); },
      [],
      async () => { throw new Error('canonical assignment history failed'); },
    )).rejects.toThrow('canonical assignment history failed');

    expect(client.state).toEqual(committed);
    expect(client.queries.at(-1)).toBe('ROLLBACK');
  });

  it('rolls back and keeps the committed snapshot when a transform fails', async () => {
    const committed = { label: 'Đã bền vững', values: [7] };
    const client = new FakePostgresClient(committed, 2);
    const repository = new PostgresStateRepository<TestState>({ pool: new FakePostgresPool(client) });

    await expect(repository.update(committed, latest => {
      latest.values.push(8);
      throw new Error('transform failed');
    })).rejects.toThrow('transform failed');

    expect(client.state).toEqual(committed);
    expect(client.queries.at(-1)).toBe('ROLLBACK');
  });

  it('fails readiness truthfully when PostgreSQL cannot be reached', async () => {
    const repository = new PostgresStateRepository<TestState>({
      pool: {
        connect: async () => {
          throw new Error('connection refused');
        },
      },
    });

    await expect(repository.getStatus()).resolves.toMatchObject({
      mode: 'postgres',
      durable: false,
      ready: false,
      warning: expect.stringMatching(/connection refused/i),
    });
  });

  it('selects Postgres explicitly while retaining local-json for development', () => {
    const pool = new FakePostgresPool(new FakePostgresClient());
    const postgresRepository = createStateRepository<TestState>({
      dataStoreMode: 'postgres',
      filePath: 'unused-in-postgres.json',
      postgresPool: pool,
    });
    const localRepository = createStateRepository<TestState>({
      dataStoreMode: 'local-json',
      filePath: 'data/local-state.json',
      persistenceEnabled: false,
    });

    expect(postgresRepository).toBeInstanceOf(PostgresStateRepository);
    expect(localRepository.getStatus()).toEqual({ mode: 'local-json', durable: true });
    expect(() => createStateRepository<TestState>({
      dataStoreMode: 'postgres-typo',
      filePath: 'unused.json',
    })).toThrow(/DATA_STORE_MODE.*postgres.*local-json.*memory/i);
  });
});
