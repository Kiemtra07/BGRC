import crypto from 'node:crypto';
import type { Finding, UserProfile } from '../../../shared/contracts';
import { scopeSqlForUser } from '../security/scope-predicate';
import type { PostgresClientLike, PostgresPoolLike } from './postgres-state';
import { withBackendTransaction } from './postgres-transaction';

/**
 * Bảng `finding_records`: chiếu hồ sơ ra một bảng thật để Postgres lọc thay cho `Array.filter`.
 *
 * Hôm nay một cán bộ QLKH chi nhánh mở danh sách là nạp toàn bộ hồ sơ của cả 200 đơn vị vào RAM
 * rồi lọc bằng JavaScript để hiển thị 20 dòng. Ở đây mệnh đề phạm vi đi thẳng xuống `WHERE`, nên
 * database chỉ trả về đúng những dòng người đó được xem, bằng chỉ mục.
 *
 * Cột `payload` giữ nguyên vẹn bản ghi hồ sơ. Nhờ vậy đường đọc SQL trả về **đúng cùng một đối
 * tượng** mà đường đọc trong bộ nhớ trả về — điều kiện bắt buộc để bật/tắt giữa hai đường bằng cờ
 * mà người dùng không nhận ra khác biệt nào.
 */

export interface FindingRecordsSyncResult {
  upserted: number;
  deleted: number;
}

export interface FindingListOptions {
  user: UserProfile;
  /** Bộ lọc thô từ query string, cùng đúng những khoá mà applyFindingQueryFilters đọc. */
  query: Record<string, string | undefined>;
  page: number;
  limit: number;
  /** Điểm bắt đầu độc lập với OFFSET cho danh sách SQL có tập dữ liệu lớn. */
  cursor?: FindingListCursor;
}

export interface FindingListCursor {
  createdAt: string;
  id: string;
}

export interface FindingListPage {
  items: Finding[];
  total: number;
  hasMore: boolean;
  nextCursor?: FindingListCursor;
}

/** Cursor chỉ chứa khóa sắp xếp công khai của record; không nhúng scope, bộ lọc hay payload. */
export function encodeFindingListCursor(cursor: FindingListCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeFindingListCursor(value: string): FindingListCursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<FindingListCursor>;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string' || !parsed.id || parsed.id.length > 200) {
      throw new Error('invalid cursor shape');
    }
    const parsedDate = new Date(parsed.createdAt);
    if (!Number.isFinite(parsedDate.getTime())) throw new Error('invalid cursor timestamp');
    return { createdAt: parsedDate.toISOString(), id: parsed.id };
  } catch {
    throw new Error('INVALID_FINDING_CURSOR');
  }
}

/** Thứ tự khóa của JSONB: khóa ngắn đứng trước (đếm theo byte UTF-8), cùng độ dài thì so từng byte. */
function compareJsonbKeys(left: string, right: string): number {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length - rightBytes.length || Buffer.compare(leftBytes, rightBytes);
}

/** Bản sao của giá trị với khóa đối tượng xếp như JSONB ở mọi cấp. Mảng giữ nguyên thứ tự phần tử. */
function inJsonbKeyOrder(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const { toJSON } = value as { toJSON?: () => unknown };
  if (typeof toJSON === 'function') return inJsonbKeyOrder(toJSON.call(value));
  if (Array.isArray(value)) return value.map(inJsonbKeyOrder);
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort(compareJsonbKeys).map(key => [key, inJsonbKeyOrder(record[key])]));
}

/**
 * Vân tay nội dung của một hồ sơ. `evidenceCount` nằm trong vân tay vì nó là cột phẳng của bảng:
 * thêm hay thu hồi một minh chứng phải làm dòng đó được ghi lại, dù bản thân hồ sơ không đổi.
 *
 * Khóa được xếp theo thứ tự của JSONB trước khi băm, nên vân tay như nhau dù hồ sơ được dựng trong bộ nhớ hay đọc
 * từ database. Bản phát hành trước băm `JSON.stringify` của hồ sơ đọc từ database, tức là cùng một chuỗi.
 * Nhờ vậy nâng cấp hoặc quay lại bản đó không cần chạy lại backfill.
 */
export function findingContentHash(finding: Finding, evidenceCount: number): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify(inJsonbKeyOrder(finding)))
    .update(`|evidence:${evidenceCount}`)
    .digest('hex');
}

const asDate = (value?: string): string | null => (value && value.trim() ? value.slice(0, 10) : null);
const asText = (value?: string | null): string | null => (value === undefined || value === null || value === '' ? null : value);

/** Thứ tự cột phải khớp đúng danh sách trong câu INSERT bên dưới. */
function rowValues(finding: Finding, evidenceCount: number, hash: string, sourceRevision: string): unknown[] {
  return [
    finding.id,
    asText(finding.campaignId),
    finding.channelId,
    asText(finding.channelCode),
    finding.cif,
    finding.customerName,
    asText(finding.clusterName),
    asText(finding.branchCode),
    asText(finding.branchName),
    asText(finding.department),
    asText(finding.officerName),
    finding.errorCode,
    asText(finding.errorGroup),
    asText(finding.errorTitle),
    asText(finding.businessLine),
    asText(finding.riskLevel),
    finding.workflowStatus,
    finding.slaStatus,
    Boolean(finding.isOverdue),
    Boolean(finding.isSpecialCase),
    asDate(finding.auditDate),
    asDate(finding.deadlineDate),
    Number(finding.exposureAmount ?? 0),
    Number(finding.creditBalance ?? 0),
    Number(finding.version ?? 1),
    evidenceCount,
    finding.createdAt,
    finding.updatedAt,
    JSON.stringify(finding),
    hash,
    sourceRevision,
  ];
}

const COLUMNS = [
  'finding_id', 'campaign_id', 'channel_id', 'channel_code', 'cif', 'customer_name',
  'cluster_name', 'branch_code', 'branch_name', 'department', 'officer_name',
  'error_code', 'error_group', 'error_title', 'business_line', 'risk_level',
  'workflow_status', 'sla_status', 'is_overdue', 'is_special_case',
  'audit_date', 'deadline_date', 'exposure_amount', 'credit_balance', 'version',
  'evidence_count', 'created_at', 'updated_at', 'payload', 'content_hash', 'source_revision',
];

/** Ép kiểu cho những cột mà driver không tự suy ra được từ tham số. */
const COLUMN_CASTS: Record<string, string> = {
  audit_date: '::date',
  deadline_date: '::date',
  created_at: '::timestamptz',
  updated_at: '::timestamptz',
  payload: '::jsonb',
  source_revision: '::bigint',
};

/** Ghi theo lô để một lần nhập lớn không dựng ra câu lệnh vượt giới hạn tham số của Postgres. */
const UPSERT_BATCH_SIZE = 200;

/** Một dòng `finding_records` đã đọc lên: hồ sơ nguyên vẹn, số minh chứng khả dụng và revision snapshot lúc ghi. */
export interface FindingRecordRow {
  finding: Finding;
  evidenceCount: number;
  sourceRevision: string;
}

function toFindingRecordRow(row: Record<string, unknown>): FindingRecordRow {
  return {
    finding: row.payload as Finding,
    evidenceCount: Number(row.evidence_count ?? 0),
    sourceRevision: String(row.source_revision),
  };
}

const ROW_ORDER = 'ORDER BY created_at DESC, finding_id DESC';

export class PostgresFindingRecords {
  private readonly pool: PostgresPoolLike;
  /**
   * Vân tay của những dòng tiến trình này tin là đang nằm dưới database. Có nó thì mỗi lượt đồng bộ
   * chỉ gửi đi những hồ sơ thật sự đổi, thay vì đẩy cả 20.000 dòng mỗi lần ai đó bấm một nút.
   * `undefined` nghĩa là chưa đọc lần nào — lần đồng bộ đầu của mỗi instance sẽ nạp nó.
   */
  private knownHashes: Map<string, string> | undefined;

  public constructor(options: { pool: PostgresPoolLike }) {
    this.pool = options.pool;
  }

  public async sync(
    findings: readonly Finding[],
    evidenceCountById: ReadonlyMap<string, number>,
    sourceRevision: string,
  ): Promise<FindingRecordsSyncResult> {
    return withBackendTransaction(this.pool, async client => {
      const known = this.knownHashes ?? await this.loadHashes(client);
      const { result, nextHashes } = await this.applyDiff(client, known, findings, evidenceCountById, sourceRevision);

      // Chỉ tin vào bộ nhớ đệm sau khi transaction đã ghi xong. Gán sớm hơn thì một lần COMMIT hỏng
      // sẽ để lại cache nói rằng dòng đã ghi, và lượt đồng bộ sau bỏ qua đúng những dòng chưa ghi.
      this.knownHashes = nextHashes;
      return result;
    }).catch(error => {
      // Lượt sau phải đọc lại vân tay từ database thay vì tin vào bộ nhớ đệm có thể đã lệch.
      this.knownHashes = undefined;
      throw error;
    });
  }

  /**
   * Như `sync` nhưng chạy trên giao dịch có sẵn của người gọi, để bản chiếu cùng COMMIT hoặc cùng
   * ROLLBACK với snapshot (`FINDINGS_WRITE_PATH=dual`). Lỗi ở đây làm hỏng cả lệnh chứ không chỉ ghi
   * log, nên không có gì lệch nhịp giữa hai nơi.
   *
   * Luôn đọc vân tay từ database và không dùng bộ nhớ đệm: giao dịch này chưa chắc COMMIT, và nơi gọi
   * đang giữ khóa ghi của snapshot nên không ai khác sửa bảng trong lúc so.
   */
  public async syncWithin(
    client: PostgresClientLike,
    findings: readonly Finding[],
    evidenceCountById: ReadonlyMap<string, number>,
    sourceRevision: string,
  ): Promise<FindingRecordsSyncResult> {
    this.knownHashes = undefined;
    const known = await this.loadHashes(client);
    return (await this.applyDiff(client, known, findings, evidenceCountById, sourceRevision)).result;
  }

  private async applyDiff(
    client: PostgresClientLike,
    known: ReadonlyMap<string, string>,
    findings: readonly Finding[],
    evidenceCountById: ReadonlyMap<string, number>,
    sourceRevision: string,
  ): Promise<{ result: FindingRecordsSyncResult; nextHashes: Map<string, string> }> {
    const changed: Finding[] = [];
    const nextHashes = new Map<string, string>();
    for (const finding of findings) {
      const evidenceCount = evidenceCountById.get(finding.id) ?? 0;
      const hash = findingContentHash(finding, evidenceCount);
      nextHashes.set(finding.id, hash);
      if (known.get(finding.id) !== hash) changed.push(finding);
    }
    const removed = [...known.keys()].filter(id => !nextHashes.has(id));

    for (let start = 0; start < changed.length; start += UPSERT_BATCH_SIZE) {
      await this.upsertBatch(client, changed.slice(start, start + UPSERT_BATCH_SIZE), evidenceCountById, nextHashes, sourceRevision);
    }
    if (removed.length > 0) {
      await client.query(
        'DELETE FROM finding_records WHERE finding_id = ANY($1::text[]) AND source_revision <= $2::bigint',
        [removed, sourceRevision],
      );
    }
    return { result: { upserted: changed.length, deleted: removed.length }, nextHashes };
  }

  private async loadHashes(client: PostgresClientLike): Promise<Map<string, string>> {
    const result = await client.query('SELECT finding_id, content_hash FROM finding_records');
    return new Map(result.rows.map(row => [String(row.finding_id), String(row.content_hash)]));
  }

  /**
   * Vân tay lưu sẵn có thể được tính theo cách khác: bản phát hành trước băm theo thứ tự khóa lúc ghi.
   * Trước khi kết luận là lệch, băm lại chính nội dung đang nằm trong bảng rồi so với snapshot.
   */
  private async contentMismatches(
    client: PostgresClientLike,
    ids: readonly string[],
    expected: ReadonlyMap<string, string>,
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const result = await client.query(
      'SELECT finding_id, payload, evidence_count FROM finding_records WHERE finding_id = ANY($1::text[])',
      [ids],
    );
    const matching = new Set(result.rows
      .filter(row => findingContentHash(row.payload as Finding, Number(row.evidence_count)) === expected.get(String(row.finding_id)))
      .map(row => String(row.finding_id)));
    return ids.filter(id => !matching.has(id));
  }

  private async upsertBatch(
    client: PostgresClientLike,
    batch: readonly Finding[],
    evidenceCountById: ReadonlyMap<string, number>,
    hashes: ReadonlyMap<string, string>,
    sourceRevision: string,
  ): Promise<void> {
    if (batch.length === 0) return;
    const params: unknown[] = [];
    const tuples = batch.map(finding => {
      const offset = params.length;
      params.push(...rowValues(finding, evidenceCountById.get(finding.id) ?? 0, hashes.get(finding.id)!, sourceRevision));
      return `(${COLUMNS.map((column, index) => `$${offset + index + 1}${COLUMN_CASTS[column] ?? ''}`).join(', ')})`;
    });
    const updates = COLUMNS.filter(column => column !== 'finding_id')
      .map(column => `${column} = EXCLUDED.${column}`)
      .join(', ');
    await client.query(
      `INSERT INTO finding_records(${COLUMNS.join(', ')}) VALUES ${tuples.join(', ')}
       ON CONFLICT (finding_id) DO UPDATE SET ${updates}
       WHERE finding_records.source_revision <= EXCLUDED.source_revision`,
      params,
    );
  }

  /**
   * Bảng chiếu đã sẵn sàng chưa.
   *
   * Bật cờ đọc bằng SQL mà chưa chạy migration thì *mọi* lần mở danh sách hồ sơ trả về 500 kèm
   * thông báo thô của driver — người dùng chỉ thấy màn hình hỏng, còn nguyên nhân thật thì nằm ở
   * cấu hình triển khai. Hỏi một câu lúc khởi động để hỏng ở chỗ có người đọc được.
   */
  public async assertReady(): Promise<void> {
    try {
      await withBackendTransaction(this.pool, client =>
        client.query('SELECT 1 FROM finding_records LIMIT 1'));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        'FINDINGS_READ_PATH=sql nhưng không đọc được bảng finding_records. '
        + 'Hãy chạy `npm run db:migrate` trước khi bật cờ này. Chi tiết: ' + reason,
      );
    }
  }

  /**
   * Kiểm tra bảng chiếu đã bắt kịp snapshot trước khi cho phép đường đọc SQL phục vụ người dùng.
   * Chỉ đếm dòng là chưa đủ: một lần backfill dở dang có thể vô tình thay một hồ sơ bằng hồ sơ cũ
   * nhưng vẫn giữ nguyên tổng số. So vân tay giúp phát hiện cả thiếu, thừa và lệch nội dung.
   */
  public async assertCoverage(
    findings: readonly Finding[],
    evidenceCountById: ReadonlyMap<string, number>,
  ): Promise<void> {
    const expected = new Map(
      findings.map(item => [item.id, findingContentHash(item, evidenceCountById.get(item.id) ?? 0)]),
    );
    await withBackendTransaction(this.pool, async client => {
      const actual = await this.loadHashes(client);
      const missing = [...expected.keys()].filter(id => !actual.has(id));
      const stale = [...actual.keys()].filter(id => !expected.has(id));
      const differing = [...expected.keys()].filter(id => actual.has(id) && actual.get(id) !== expected.get(id));
      const changed = await this.contentMismatches(client, differing, expected);
      if (missing.length === 0 && stale.length === 0 && changed.length === 0) return;

      throw new Error(
        'FINDING_RECORDS_NOT_BACKFILLED — bảng finding_records chưa khớp snapshot. '
        + `missing=${missing.length}; stale=${stale.length}; changed=${changed.length}. `
        + 'Chạy `npm run db:backfill:finding-records:dry-run`, đối chiếu số lượng, rồi mới backfill.',
      );
    });
  }

  /**
   * Toàn bộ dòng, mới nhất trước (cùng thứ tự đường đọc SQL). Đây là cách nạp hồ sơ khi `FINDINGS_STORAGE=records`:
   * bảng này là nơi lưu hồ sơ, snapshot không còn mang chúng.
   */
  public async loadAllWithin(client: PostgresClientLike): Promise<FindingRecordRow[]> {
    const result = await client.query(`SELECT payload, evidence_count, source_revision FROM finding_records ${ROW_ORDER}`);
    return result.rows.map(toFindingRecordRow);
  }

  /** Những dòng ghi sau `revision`, tức do lượt ghi của nơi khác mà bộ nhớ này chưa thấy. */
  public async loadChangedSinceWithin(client: PostgresClientLike, revision: string): Promise<FindingRecordRow[]> {
    const result = await client.query(
      `SELECT payload, evidence_count, source_revision FROM finding_records WHERE source_revision > $1::bigint ${ROW_ORDER}`,
      [revision],
    );
    return result.rows.map(toFindingRecordRow);
  }

  public async countWithin(client: PostgresClientLike): Promise<number> {
    const result = await client.query('SELECT count(*)::int AS total FROM finding_records');
    return Number(result.rows[0]?.total ?? 0);
  }

  public async loadAll(): Promise<FindingRecordRow[]> {
    return withBackendTransaction(this.pool, client => this.loadAllWithin(client));
  }

  /** Dòng đổi sau `revision` cùng tổng số dòng, đọc trong một giao dịch để hai con số cùng một thời điểm. */
  public async pullChangesSince(revision: string): Promise<{ rows: FindingRecordRow[]; total: number }> {
    return withBackendTransaction(this.pool, async client => ({
      rows: await this.loadChangedSinceWithin(client, revision),
      total: await this.countWithin(client),
    }));
  }

  /**
   * Ghi các hồ sơ đã gộp và xóa các hồ sơ đã bị gỡ, trên giao dịch của người gọi. Người gọi giữ khóa ghi của
   * snapshot nên không ai khác sửa bảng giữa lúc đọc và lúc ghi; `sourceRevision` là phiên bản snapshot vừa ghi.
   */
  public async writeWithin(
    client: PostgresClientLike,
    upserts: readonly { finding: Finding; evidenceCount: number }[],
    deletedIds: readonly string[],
    sourceRevision: string,
  ): Promise<FindingRecordsSyncResult> {
    const evidenceCountById = new Map(upserts.map(item => [item.finding.id, item.evidenceCount]));
    const hashes = new Map(upserts.map(item => [item.finding.id, findingContentHash(item.finding, item.evidenceCount)]));
    const findings = upserts.map(item => item.finding);
    for (let start = 0; start < findings.length; start += UPSERT_BATCH_SIZE) {
      await this.upsertBatch(client, findings.slice(start, start + UPSERT_BATCH_SIZE), evidenceCountById, hashes, sourceRevision);
    }
    if (deletedIds.length > 0) {
      await client.query('DELETE FROM finding_records WHERE finding_id = ANY($1::text[])', [deletedIds]);
    }
    return { upserted: findings.length, deleted: deletedIds.length };
  }

  public async list(options: FindingListOptions): Promise<FindingListPage> {
    const { sql, params } = buildListQuery(options);
    return withBackendTransaction(this.pool, async client => {
      const result = await client.query(sql, params);
      const rows = options.cursor ? result.rows.slice(0, options.limit) : result.rows;
      const total = result.rows.length > 0 ? Number(result.rows[0].total_count) : 0;
      const hasMore = options.cursor
        ? result.rows.length > options.limit
        : (options.page - 1) * options.limit + rows.length < total;
      const last = rows.at(-1);
      return {
        // `payload` là bản ghi hồ sơ nguyên vẹn, nên không có bước dựng lại nào để mà sai.
        items: rows.map(row => row.payload as Finding),
        total,
        hasMore,
        ...(hasMore && last ? {
          nextCursor: {
            createdAt: new Date(last.created_at as string | number | Date).toISOString(),
            id: String(last.finding_id),
          },
        } : {}),
      };
    });
  }

  /** Load a caller's full SQL-filtered scope for analytics without hydrating the global snapshot. */
  public async listAll(options: Omit<FindingListOptions, 'page' | 'limit'>): Promise<Finding[]> {
    const items: Finding[] = [];
    const pageSize = 1_000;
    let cursor = options.cursor;
    while (true) {
      const result = await this.list({ ...options, page: 1, limit: pageSize, cursor });
      items.push(...result.items);
      if (!result.hasMore || !result.nextCursor) break;
      cursor = result.nextCursor;
    }
    return items;
  }
}

/**
 * Dịch bộ lọc của màn hình danh sách thành một truy vấn.
 *
 * Mỗi điều kiện ở đây phải nói đúng cùng một điều với nhánh tương ứng trong `applyFindingQueryFilters`.
 * Chỗ dễ lệch nhất là tìm kiếm tự do: chỉ mục trigram trên `search_text` gộp năm trường thành một
 * chuỗi, nên một từ khoá vắt qua ranh giới hai trường sẽ khớp ở SQL mà không khớp ở JavaScript. Nên
 * `search_text` chỉ dùng để **thu hẹp** tập ứng viên bằng chỉ mục; điều kiện đúng vẫn là phép so
 * từng trường ngay bên cạnh. Chỉ mục để chạy nhanh, vị từ để chạy đúng.
 */
export function buildListQuery(options: FindingListOptions): { sql: string; params: unknown[] } {
  const { user, query, page, limit, cursor } = options;
  const params: unknown[] = [];
  const placeholder = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  const scope = scopeSqlForUser(user, 'f', 1);
  params.push(...scope.params);
  const conditions: string[] = [scope.sql];

  const eq = (column: string, value?: string) => {
    if (value) conditions.push(`${column} = ${placeholder(value)}`);
  };
  // Bộ lọc rỗng trong JavaScript so bằng `(f.department || '') === value`, nên chuỗi rỗng dưới
  // database (lưu thành NULL) phải khớp với chuỗi rỗng người dùng gửi lên.
  const eqNullable = (column: string, value?: string) => {
    if (value === undefined) return;
    conditions.push(`coalesce(${column}, '') = ${placeholder(value)}`);
  };

  if (query.channelId) {
    const value = placeholder(query.channelId);
    conditions.push(`(f.channel_id = ${value} OR f.channel_code = ${value})`);
  }
  eq('f.campaign_id', query.campaignId);
  eq('f.workflow_status', query.workflowStatus);
  if (query.slaStatus) {
    // Quá hạn cắt ngang mọi trạng thái SLA đã lưu, đúng như phía JavaScript suy lại.
    conditions.push(query.slaStatus === 'OVERDUE'
      ? `(f.is_overdue OR f.sla_status = ${placeholder('OVERDUE')})`
      : `(NOT f.is_overdue AND f.sla_status = ${placeholder(query.slaStatus)})`);
  }
  eq('f.branch_code', query.branchCode);
  eqNullable('f.department', query.department);
  eq('f.cluster_name', query.clusterName);
  eq('f.error_code', query.errorCode);
  eqNullable('f.error_group', query.errorGroup);
  eqNullable('f.officer_name', query.officerName);
  eq('f.risk_level', query.riskLevel);
  eq('f.business_line', query.businessLine);

  if (query.unresolvedOnly === 'true') {
    conditions.push(`f.workflow_status <> ${placeholder('WAIVED_RESOLVED')}`);
  }
  if (query.specialOnly === 'true') conditions.push('f.is_special_case');
  if (query.hasEvidence === 'YES') conditions.push('f.evidence_count > 0');
  if (query.hasEvidence === 'NO') conditions.push('f.evidence_count = 0');

  // Cùng phép suy ngày với JavaScript: dùng auditDate, thiếu thì lấy ngày của createdAt.
  const findingDate = "coalesce(f.audit_date, (f.created_at AT TIME ZONE 'UTC')::date)";
  if (query.dateFrom) conditions.push(`${findingDate} >= ${placeholder(query.dateFrom)}::date`);
  if (query.dateTo) conditions.push(`${findingDate} <= ${placeholder(query.dateTo)}::date`);

  if (query.search) {
    const needle = query.search.toLowerCase();
    const like = placeholder(`%${needle}%`);
    const term = placeholder(needle);
    // `search_text` gộp năm trường nên chỉ dùng để thu hẹp bằng chỉ mục GIN; phép so từng trường
    // ngay sau đó mới là điều kiện đúng, khớp từng ký tự với bản JavaScript.
    conditions.push(`(f.search_text LIKE ${like} AND (
      position(${term} in f.cif) > 0
      OR position(${term} in lower(f.customer_name)) > 0
      OR position(${term} in lower(f.error_code)) > 0
      OR position(${term} in lower(coalesce(f.branch_name, ''))) > 0
      OR position(${term} in lower(coalesce(f.cluster_name, ''))) > 0
    ))`);
  }

  if (cursor) {
    const cursorCreatedAt = placeholder(cursor.createdAt);
    const cursorId = placeholder(cursor.id);
    // COUNT chạy trước keyset condition để API vẫn giữ đúng `total` của toàn bộ kết quả lọc.
    // Lấy một dòng dư để xác định `hasMore` mà không dùng OFFSET.
    const cursorLimit = placeholder(limit + 1);
    const sql = `WITH scoped_findings AS (
      SELECT f.payload, f.created_at, f.finding_id, count(*) OVER () AS total_count
        FROM finding_records f
       WHERE ${conditions.join(' AND ')}
    )
    SELECT payload, total_count, created_at, finding_id
      FROM scoped_findings
     WHERE (created_at, finding_id) < (${cursorCreatedAt}::timestamptz, ${cursorId})
     ORDER BY created_at DESC, finding_id DESC
     LIMIT ${cursorLimit}`;
    return { sql, params };
  }

  const offset = Math.max(0, (page - 1) * limit);
  const sql = `SELECT f.payload, count(*) OVER () AS total_count
                 FROM finding_records f
                WHERE ${conditions.join(' AND ')}
                ORDER BY f.created_at DESC, f.finding_id DESC
                LIMIT ${placeholder(limit)} OFFSET ${placeholder(offset)}`;
  return { sql, params };
}
