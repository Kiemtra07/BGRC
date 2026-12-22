import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Finding, UserProfile } from '../../shared/contracts';
import {
  decodeFindingListCursor,
  encodeFindingListCursor,
  PostgresFindingRecords,
  buildListQuery,
  findingContentHash,
} from '../../server/src/repositories/finding-records';

interface QueryResult { rows: Array<Record<string, unknown>>; rowCount: number }

class FakeClient {
  public readonly queries: Array<{ sql: string; params: unknown[] }> = [];
  public released = false;
  public constructor(
    private readonly hashRows: Array<Record<string, unknown>> = [],
    private readonly payloadRows: Array<Record<string, unknown>> = [],
  ) {}

  public async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    this.queries.push({ sql: normalized, params });
    if (/SELECT finding_id, content_hash FROM finding_records/i.test(normalized)) {
      return { rows: this.hashRows, rowCount: this.hashRows.length };
    }
    if (/SELECT finding_id, payload, evidence_count FROM finding_records/i.test(normalized)) {
      return { rows: this.payloadRows, rowCount: this.payloadRows.length };
    }
    return { rows: [], rowCount: 0 };
  }

  public release(): void { this.released = true; }
}

class FakePool {
  public constructor(public readonly client: FakeClient) {}
  public async connect(): Promise<FakeClient> { return this.client; }
}

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'find-1', campaignId: 'camp-1', channelId: 'chan-1', channelCode: 'TD',
  cif: '10482910', customerName: 'Công ty ABC', clusterName: 'Cụm Tây Nguyên',
  branchCode: '635', branchName: 'Chi nhánh Nam Buôn Hồ', department: 'Phòng QLKH 1',
  officerName: 'Nguyễn Văn A', errorCode: 'TD01.01', errorTitle: 'Lỗi', description: '',
  workflowStatus: 'PENDING', slaStatus: 'ON_TRACK', isOverdue: false,
  deadlineDate: '2026-10-01', auditDate: '2026-09-01',
  exposureAmount: 100, creditBalance: 200, version: 1,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  evidences: [], subItems: [],
  ...over,
} as Finding);

const adminUser: UserProfile = {
  id: 'admin', username: 'admin', email: 'a@b.c', fullName: 'Admin', portal: 'INTERNAL',
  roles: ['ADMIN'], primaryRole: 'ADMIN', isActive: true,
  scopes: [{ scopeType: 'ALL' }],
} as UserProfile;

const branchUser: UserProfile = {
  id: 'u2', username: 'u2', email: 'u@b.c', fullName: 'U2', portal: 'BRANCH',
  roles: ['BRANCH_INPUT'], primaryRole: 'BRANCH_INPUT', isActive: true,
  branchCode: '635', department: 'Phòng QLKH 1',
  scopes: [{ scopeType: 'DEPARTMENT', orgUnitCode: '635', departmentName: 'Phòng QLKH 1' }],
} as UserProfile;

const query = (over: Record<string, string | undefined> = {}) =>
  buildListQuery({ user: adminUser, query: over, page: 1, limit: 20 });

describe('truy vấn danh sách hồ sơ bằng SQL', () => {
  it('luôn đặt phạm vi dữ liệu vào truy vấn, kể cả khi không có bộ lọc nào', () => {
    const scoped = buildListQuery({ user: branchUser, query: {}, page: 1, limit: 20 });
    expect(scoped.sql).toContain('f.branch_code = $1');
    expect(scoped.sql).toContain('f.department');
    // Tài khoản không có phạm vi thì truy vấn phải trả rỗng, không phải trả tất cả.
    const noScope = buildListQuery({
      user: { ...branchUser, scopes: [] } as UserProfile,
      query: {}, page: 1, limit: 20,
    });
    expect(noScope.sql).toContain('WHERE false');
  });

  /**
   * Đây là lớp lỗi nguy hiểm nhất của việc chuyển đường đọc: một bộ lọc mà giao diện vẫn cho chọn
   * nhưng SQL lặng lẽ bỏ qua. Người dùng lọc theo chi nhánh mình và nhận về hồ sơ của chi nhánh
   * khác — không có thông báo lỗi nào, chỉ có dữ liệu sai. Nên mọi khoá mà applyFindingQueryFilters
   * đọc đều phải làm truy vấn đổi đi.
   */
  it('không bỏ quên âm thầm bất kỳ bộ lọc nào của màn hình', () => {
    const baseline = query().sql;
    const filters: Record<string, string> = {
      channelId: 'chan-1', campaignId: 'camp-1', workflowStatus: 'PENDING', slaStatus: 'DUE_SOON',
      branchCode: '635', department: 'Phòng QLKH 1', clusterName: 'Cụm Tây Nguyên',
      errorCode: 'TD01.01', errorGroup: 'TD', officerName: 'Nguyễn Văn A',
      riskLevel: 'HIGH', businessLine: 'CREDIT',
      unresolvedOnly: 'true', specialOnly: 'true', hasEvidence: 'YES',
      dateFrom: '2026-01-01', dateTo: '2026-12-31', search: 'abc',
    };
    for (const [key, value] of Object.entries(filters)) {
      const withFilter = query({ [key]: value });
      expect(withFilter.sql, `bộ lọc ${key} không tác động tới truy vấn`).not.toBe(baseline);
    }
  });

  it('suy lại trạng thái quá hạn đúng như phía JavaScript', () => {
    // Quá hạn cắt ngang mọi trạng thái SLA đã lưu; hỏi DUE_SOON thì hồ sơ quá hạn phải bị loại.
    expect(query({ slaStatus: 'OVERDUE' }).sql).toContain('(f.is_overdue OR f.sla_status = $1)');
    expect(query({ slaStatus: 'DUE_SOON' }).sql).toContain('(NOT f.is_overdue AND f.sla_status = $1)');
  });

  it('so bộ lọc rỗng bằng coalesce để chuỗi rỗng khớp NULL', () => {
    // JavaScript so `(f.department || '') === value`, nên hồ sơ chưa gắn phòng phải khớp giá trị rỗng.
    const rendered = query({ department: '' });
    expect(rendered.sql).toContain("coalesce(f.department, '') = $1");
    expect(rendered.params.slice(0, 1)).toEqual(['']);
  });

  it('dùng chỉ mục để thu hẹp nhưng vẫn so từng trường để chạy đúng', () => {
    const rendered = query({ search: 'BUÔN' });
    // Chỉ mục GIN trên search_text gộp năm trường, nên một từ khoá vắt qua ranh giới hai trường sẽ
    // khớp ở đó mà không khớp bên JavaScript. Vị từ so từng trường mới là điều kiện đúng.
    expect(rendered.sql).toContain('f.search_text LIKE');
    expect(rendered.sql).toContain('position($2 in f.cif) > 0');
    expect(rendered.sql).toContain('position($2 in lower(f.customer_name)) > 0');
    expect(rendered.sql).toContain('position($2 in lower(coalesce(f.cluster_name, \'\'))) > 0');
    expect(rendered.params).toContain('%buôn%');
    expect(rendered.params).toContain('buôn');
  });

  it('đếm tổng số dòng khớp trong cùng một lượt đi, và phân trang xác định', () => {
    const rendered = buildListQuery({ user: adminUser, query: {}, page: 3, limit: 20 });
    expect(rendered.sql).toContain('count(*) OVER () AS total_count');
    expect(rendered.sql).toContain('ORDER BY f.created_at DESC, f.finding_id DESC');
    // LIMIT rồi OFFSET là hai tham số cuối; trang 3 với 20 dòng bắt đầu từ dòng 40.
    expect(rendered.params.slice(-2)).toEqual([20, 40]);
  });

  it('dùng keyset cursor cho trang sâu mà vẫn giữ total của toàn bộ tập đã lọc', () => {
    const cursor = { createdAt: '2026-09-03T01:02:03.000Z', id: 'find-older' };
    const rendered = buildListQuery({ user: adminUser, query: {}, page: 1, limit: 20, cursor });

    expect(rendered.sql).toContain('WITH scoped_findings AS');
    expect(rendered.sql).toContain('count(*) OVER () AS total_count');
    expect(rendered.sql).toContain('(created_at, finding_id) < ($1::timestamptz, $2)');
    expect(rendered.sql).not.toContain('OFFSET');
    // Lấy thêm một dòng để trả nextCursor chính xác mà không suy diễn từ total.
    expect(rendered.params).toEqual([cursor.createdAt, cursor.id, 21]);
  });

  it('mã hóa cursor opaque và từ chối dữ liệu không hợp lệ', () => {
    const cursor = { createdAt: '2026-09-03T01:02:03.000Z', id: 'find-older' };
    expect(decodeFindingListCursor(encodeFindingListCursor(cursor))).toEqual(cursor);
    expect(() => decodeFindingListCursor('not-a-valid-cursor')).toThrow('INVALID_FINDING_CURSOR');
  });

  it('đánh số tham số liên tục từ phạm vi sang bộ lọc, không trùng không nhảy', () => {
    const rendered = buildListQuery({
      user: branchUser,
      query: { workflowStatus: 'PENDING', branchCode: '635' },
      page: 1, limit: 20,
    });
    const used = [...rendered.sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1]));
    expect(Math.max(...used)).toBe(rendered.params.length);
    expect(new Set(used).size).toBeLessThanOrEqual(rendered.params.length);
    for (let i = 1; i <= rendered.params.length; i++) expect(used).toContain(i);
  });
});

describe('đồng bộ bảng chiếu hồ sơ', () => {
  const noEvidence = new Map<string, number>();

  it('lần đầu nạp vân tay từ database rồi ghi mọi hồ sơ', async () => {
    const client = new FakeClient([]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });
    const result = await records.sync([finding({ id: 'a' }), finding({ id: 'b' })], noEvidence, '1');

    expect(result).toEqual({ upserted: 2, deleted: 0 });
    expect(client.queries.some(q => /SELECT finding_id, content_hash/i.test(q.sql))).toBe(true);
    expect(client.queries.filter(q => /INSERT INTO finding_records/i.test(q.sql))).toHaveLength(1);
    expect(client.released).toBe(true);
  });

  it('lượt sau không ghi gì khi không có hồ sơ nào đổi', async () => {
    const client = new FakeClient([]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });
    const items = [finding({ id: 'a' }), finding({ id: 'b' })];
    await records.sync(items, noEvidence, '1');
    client.queries.length = 0;

    const second = await records.sync(items, noEvidence, '2');
    expect(second).toEqual({ upserted: 0, deleted: 0 });
    // Đây là toàn bộ lý do có cột content_hash: không đẩy lại 20.000 dòng ở mỗi lần ai đó bấm nút.
    expect(client.queries.filter(q => /INSERT INTO finding_records/i.test(q.sql))).toHaveLength(0);
    expect(client.queries.filter(q => /SELECT finding_id, content_hash/i.test(q.sql))).toHaveLength(0);
  });

  it('chỉ ghi lại đúng hồ sơ vừa đổi, và xoá hồ sơ đã biến mất', async () => {
    const client = new FakeClient([]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });
    await records.sync([finding({ id: 'a' }), finding({ id: 'b' })], noEvidence, '1');
    client.queries.length = 0;

    const result = await records.sync([finding({ id: 'a', workflowStatus: 'SUBMITTED_BRANCH' })], noEvidence, '2');
    expect(result).toEqual({ upserted: 1, deleted: 1 });
    const del = client.queries.find(q => /DELETE FROM finding_records/i.test(q.sql));
    expect(del?.params).toEqual([['b'], '2']);
  });

  it('không cho projection từ snapshot cũ ghi đè hoặc xoá dòng mới hơn', async () => {
    const client = new FakeClient([{ finding_id: 'a', content_hash: 'newer-hash' }]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });

    await records.sync([], noEvidence, '7');

    const deletion = client.queries.find(q => /DELETE FROM finding_records/i.test(q.sql));
    expect(deletion?.sql).toContain('source_revision <= $2::bigint');
    expect(deletion?.params).toEqual([['a'], '7']);

    client.queries.length = 0;
    await records.sync([finding({ id: 'a', workflowStatus: 'SUBMITTED_BRANCH' })], noEvidence, '7');
    const upsert = client.queries.find(q => /INSERT INTO finding_records/i.test(q.sql));
    expect(upsert?.sql).toContain('WHERE finding_records.source_revision <= EXCLUDED.source_revision');
  });

  it('coi việc thêm minh chứng là một thay đổi cần ghi lại', async () => {
    const client = new FakeClient([]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });
    const items = [finding({ id: 'a' })];
    await records.sync(items, noEvidence, '1');
    client.queries.length = 0;

    // Hồ sơ không đổi, nhưng cột evidence_count thì đổi — bộ lọc "đã có minh chứng" đọc cột đó.
    const result = await records.sync(items, new Map([['a', 2]]), '2');
    expect(result.upserted).toBe(1);
  });

  it('quên bộ nhớ đệm khi ghi hỏng, để lượt sau đọc lại từ database', async () => {
    class FailingClient extends FakeClient {
      public override async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
        if (/INSERT INTO finding_records/i.test(sql)) throw new Error('mất kết nối');
        return super.query(sql, params);
      }
    }
    const client = new FailingClient([]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });
    await expect(records.sync([finding({ id: 'a' })], noEvidence, '1')).rejects.toThrow('mất kết nối');

    // Giữ lại bộ nhớ đệm sau một lượt hỏng là bỏ qua đúng những dòng chưa hề được ghi.
    client.queries.length = 0;
    await expect(records.sync([finding({ id: 'a' })], noEvidence, '2')).rejects.toThrow();
    expect(client.queries.some(q => /SELECT finding_id, content_hash/i.test(q.sql))).toBe(true);
  });

  describe('ghi trong giao dịch của người gọi (syncWithin)', () => {
    it('dùng đúng client được đưa vào, không mở hay đóng giao dịch, không trả client về pool', async () => {
      const own = new FakeClient([]);
      const poolClient = new FakeClient([]);
      const records = new PostgresFindingRecords({ pool: new FakePool(poolClient) as never });

      const result = await records.syncWithin(own as never, [finding({ id: 'a' }), finding({ id: 'b' })], noEvidence, '5');

      expect(result).toEqual({ upserted: 2, deleted: 0 });
      expect(own.queries.filter(q => /INSERT INTO finding_records/i.test(q.sql))).toHaveLength(1);
      expect(own.queries.some(q => /^(BEGIN|COMMIT|ROLLBACK)/i.test(q.sql))).toBe(false);
      expect(own.released).toBe(false);
      expect(poolClient.queries).toHaveLength(0);
    });

    it('luôn đọc vân tay từ database, không tin bộ nhớ đệm của lượt ghi ngoài giao dịch', async () => {
      const own = new FakeClient([]);
      const records = new PostgresFindingRecords({ pool: new FakePool(new FakeClient([])) as never });
      const items = [finding({ id: 'a' })];
      await records.sync(items, noEvidence, '1');
      own.queries.length = 0;

      const result = await records.syncWithin(own as never, items, noEvidence, '2');

      // Giao dịch này chưa chắc COMMIT, và cache chỉ phản ánh những gì đã COMMIT.
      expect(own.queries.some(q => /SELECT finding_id, content_hash/i.test(q.sql))).toBe(true);
      expect(result).toEqual({ upserted: 1, deleted: 0 });
    });

    it('không để lại cache sau khi chạy, vì giao dịch của người gọi có thể bị ROLLBACK', async () => {
      const own = new FakeClient([]);
      const outside = new FakeClient([]);
      const records = new PostgresFindingRecords({ pool: new FakePool(outside) as never });
      const items = [finding({ id: 'a' })];

      await records.syncWithin(own as never, items, noEvidence, '1');
      await records.sync(items, noEvidence, '2');

      // Nếu syncWithin để lại cache, lượt này bỏ qua dòng 'a' dù giao dịch kia chưa từng COMMIT.
      expect(outside.queries.some(q => /SELECT finding_id, content_hash/i.test(q.sql))).toBe(true);
      expect(outside.queries.filter(q => /INSERT INTO finding_records/i.test(q.sql))).toHaveLength(1);
    });

    it('để lỗi nổi lên cho người gọi thay vì nuốt, để cả lệnh bị hủy cùng snapshot', async () => {
      class FailingClient extends FakeClient {
        public override async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
          if (/INSERT INTO finding_records/i.test(sql)) throw new Error('mất kết nối');
          return super.query(sql, params);
        }
      }
      const records = new PostgresFindingRecords({ pool: new FakePool(new FakeClient([])) as never });
      await expect(records.syncWithin(new FailingClient([]) as never, [finding({ id: 'a' })], noEvidence, '1'))
        .rejects.toThrow('mất kết nối');
    });

    it('xóa dòng đã biến mất bằng cùng điều kiện chống ghi đè dòng mới hơn', async () => {
      const own = new FakeClient([{ finding_id: 'gone', content_hash: 'h' }]);
      const records = new PostgresFindingRecords({ pool: new FakePool(new FakeClient([])) as never });

      const result = await records.syncWithin(own as never, [], noEvidence, '9');

      expect(result).toEqual({ upserted: 0, deleted: 1 });
      const deletion = own.queries.find(q => /DELETE FROM finding_records/i.test(q.sql));
      expect(deletion?.sql).toContain('source_revision <= $2::bigint');
      expect(deletion?.params).toEqual([['gone'], '9']);
    });
  });

  const reverseKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(reverseKeys);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([key, inner]) => [key, reverseKeys(inner)]));
    }
    return value;
  };

  describe('tương thích với vân tay mà bản đã phát hành lưu trong bảng', () => {
    it('hồ sơ đọc lại từ JSONB cho đúng vân tay cũ, là SHA-256 của JSON.stringify', () => {
      // Đúng chuỗi PostgreSQL trả về cho cột jsonb: khóa ngắn đứng trước, cùng độ dài thì so theo byte.
      const fromJsonb = JSON.parse(
        '{"id":"a","cif":"10482910","version":2,"auditDate":"2026-09-01","branchCode":"635","approvalRoute":{"mode":"x","stages":[{"a":1,"bb":2}]}}',
      ) as Finding;
      const released = crypto.createHash('sha256').update(JSON.stringify(fromJsonb)).update('|evidence:2').digest('hex');

      expect(findingContentHash(fromJsonb, 2)).toBe(released);
      expect(findingContentHash(reverseKeys(fromJsonb) as Finding, 2)).toBe(released);
    });

    const item = finding({ id: 'a' });
    const oldHashRows = [{ finding_id: 'a', content_hash: 'van-tay-tinh-theo-thu-tu-khoa-khac' }];
    const recordsWith = (payload: unknown, evidenceCount: number) => new PostgresFindingRecords({
      pool: new FakePool(new FakeClient(oldHashRows, [{ finding_id: 'a', payload, evidence_count: evidenceCount }])) as never,
    });

    it('chấp nhận dòng có vân tay cũ khi nội dung trong bảng vẫn khớp hồ sơ', async () => {
      await expect(recordsWith(reverseKeys(item), 0).assertCoverage([item], noEvidence)).resolves.toBeUndefined();
    });

    it('vẫn từ chối khi nội dung trong bảng khác hồ sơ', async () => {
      await expect(recordsWith({ ...item, workflowStatus: 'REJECTED' }, 0).assertCoverage([item], noEvidence))
        .rejects.toThrow(/changed=1\./);
    });

    it('vẫn từ chối khi số minh chứng trong bảng khác snapshot', async () => {
      await expect(recordsWith(item, 3).assertCoverage([item], noEvidence)).rejects.toThrow(/changed=1\./);
    });
  });

  describe('vân tay không phụ thuộc thứ tự khóa', () => {
    // JSONB sắp khóa theo độ dài rồi theo chữ cái, nên cùng một hồ sơ đọc từ database có thứ tự khóa khác với bản trong bộ nhớ.
    const rich = finding({
      id: 'rich',
      evidences: [{ id: 'e1', fileName: 'a.pdf', status: 'AVAILABLE' }, { id: 'e2', fileName: 'b.pdf', status: 'AVAILABLE' }] as Finding['evidences'],
      subItems: [{ id: 's1', title: 'Mục 1', status: 'PENDING' }] as Finding['subItems'],
    });

    it('cùng nội dung, khóa đảo thứ tự ở mọi cấp, thì cùng vân tay', () => {
      const reordered = reverseKeys(rich) as Finding;
      expect(Object.keys(reordered)).not.toEqual(Object.keys(rich));
      expect(findingContentHash(reordered, 2)).toBe(findingContentHash(rich, 2));
    });

    it('đổi thứ tự phần tử mảng vẫn là đổi nội dung', () => {
      const swapped = { ...rich, evidences: [...(rich.evidences ?? [])].reverse() } as Finding;
      expect(findingContentHash(swapped, 2)).not.toBe(findingContentHash(rich, 2));
    });

    it('đổi một giá trị lồng sâu làm đổi vân tay', () => {
      const edited = { ...rich, subItems: [{ ...(rich.subItems?.[0] ?? {}), status: 'DONE' }] } as Finding;
      expect(findingContentHash(edited, 2)).not.toBe(findingContentHash(rich, 2));
    });

    it('khóa mang giá trị undefined giống như không có khóa, như JSON.stringify vẫn làm', () => {
      const withUndefined = { ...rich, businessLine: undefined } as Finding;
      const without = { ...rich } as Finding;
      delete (without as { businessLine?: unknown }).businessLine;
      expect(findingContentHash(withUndefined, 0)).toBe(findingContentHash(without, 0));
    });
  });

  it('vân tay đổi theo nội dung hồ sơ và theo số minh chứng', () => {
    const base = finding();
    expect(findingContentHash(base, 0)).toBe(findingContentHash(finding(), 0));
    expect(findingContentHash(base, 0)).not.toBe(findingContentHash(base, 1));
    expect(findingContentHash(base, 0)).not.toBe(findingContentHash(finding({ workflowStatus: 'REJECTED' }), 0));
  });

  it('từ chối đường đọc SQL khi bảng chiếu thiếu hoặc lệch hồ sơ', async () => {
    const client = new FakeClient([
      { finding_id: 'a', content_hash: findingContentHash(finding({ id: 'a' }), 0) },
    ]);
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });

    await expect(records.assertCoverage([finding({ id: 'a' }), finding({ id: 'b' })], noEvidence))
      .rejects.toThrow(/FINDING_RECORDS_NOT_BACKFILLED/);
  });

  it('chấp nhận đường đọc SQL khi toàn bộ ID và vân tay đều khớp', async () => {
    const items = [finding({ id: 'a' }), finding({ id: 'b' })];
    const client = new FakeClient(items.map(item => ({
      finding_id: item.id,
      content_hash: findingContentHash(item, 0),
    })));
    const records = new PostgresFindingRecords({ pool: new FakePool(client) as never });

    await expect(records.assertCoverage(items, noEvidence)).resolves.toBeUndefined();
  });

  it('cắt dòng dư của keyset page và trả cursor của dòng cuối được phát', async () => {
    class CursorPageClient extends FakeClient {
      public override async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
        if (/WITH scoped_findings AS/i.test(sql)) {
          return {
            rowCount: 3,
            rows: [
              { payload: finding({ id: 'newer' }), created_at: '2026-09-03T03:00:00.000Z', finding_id: 'newer', total_count: '5' },
              { payload: finding({ id: 'middle' }), created_at: '2026-09-03T02:00:00.000Z', finding_id: 'middle', total_count: '5' },
              { payload: finding({ id: 'older' }), created_at: '2026-09-03T01:00:00.000Z', finding_id: 'older', total_count: '5' },
            ],
          };
        }
        return super.query(sql, params);
      }
    }

    const records = new PostgresFindingRecords({ pool: new FakePool(new CursorPageClient()) as never });
    const page = await records.list({
      user: adminUser,
      query: {},
      page: 1,
      limit: 2,
      cursor: { createdAt: '2026-09-04T00:00:00.000Z', id: 'start' },
    });

    expect(page.items.map(item => item.id)).toEqual(['newer', 'middle']);
    expect(page).toMatchObject({
      total: 5,
      hasMore: true,
      nextCursor: { createdAt: '2026-09-03T02:00:00.000Z', id: 'middle' },
    });
  });

  it('quét toàn bộ phạm vi SQL bằng cursor thay vì tăng OFFSET', async () => {
    class CursorAwareRecords extends PostgresFindingRecords {
      public readonly calls: Array<Parameters<PostgresFindingRecords['list']>[0]> = [];

      public override async list(options: Parameters<PostgresFindingRecords['list']>[0]) {
        this.calls.push(options);
        if (!options.cursor) {
          return {
            items: [finding({ id: 'first' })], total: 2, hasMore: true,
            nextCursor: { createdAt: '2026-09-03T02:00:00.000Z', id: 'first' },
          };
        }
        return { items: [finding({ id: 'second' })], total: 2, hasMore: false };
      }
    }

    const records = new CursorAwareRecords({ pool: new FakePool(new FakeClient()) as never });
    await expect(records.listAll({ user: adminUser, query: {} })).resolves.toEqual([
      expect.objectContaining({ id: 'first' }),
      expect.objectContaining({ id: 'second' }),
    ]);
    expect(records.calls).toHaveLength(2);
    expect(records.calls[0]?.cursor).toBeUndefined();
    expect(records.calls[1]?.cursor).toEqual({ createdAt: '2026-09-03T02:00:00.000Z', id: 'first' });
  });
});
