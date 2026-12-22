import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../../server/src/app';
import { buildOpenApi, openApiFile, serializeOpenApi } from '../../server/src/openapi/build-openapi';

/**
 * docs/openapi.json là hợp đồng HTTP sinh ra từ mã nguồn. Bài này giữ ba điều: tệp đã commit khớp
 * với mã (sửa route hay schema mà quên chạy npm run openapi thì CI đỏ), mọi route Fastify đăng ký thật
 * đều có mặt trong tài liệu và ngược lại, và tài liệu tự nhất quán (tham chiếu, operationId, tham số).
 */

type Json = Record<string, any>;
const methods = ['get', 'post', 'put', 'patch', 'delete'];

describe('OpenAPI contract', () => {
  const build = buildOpenApi(undefined, JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  const document = build.document as Json;
  const operations = Object.entries(document.paths as Json).flatMap(([route, item]) =>
    Object.entries(item as Json).filter(([method]) => methods.includes(method)).map(([method, operation]) => ({ route, method, operation: operation as Json })));

  beforeAll(async () => {
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  it('docs/openapi.json khớp mã nguồn hiện tại', () => {
    const committed = fs.readFileSync(openApiFile, 'utf8').replace(/\r\n/g, '\n');
    expect(committed, 'Chạy npm run openapi rồi commit docs/openapi.json').toBe(serializeOpenApi(build.document));
  });

  it('mọi route Fastify đã đăng ký đều có trong tài liệu và ngược lại', () => {
    const tree = app.printRoutes({ commonPrefix: false });
    let registered = 0;
    for (const match of tree.matchAll(/\(([A-Z, ]+)\)/g)) {
      registered += match[1]!.split(',').map(item => item.trim()).filter(item => item && item !== 'HEAD' && item !== 'OPTIONS').length;
    }
    expect(operations.length).toBe(registered);
    for (const { route, method } of operations) {
      const fastifyUrl = route.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1');
      expect(app.hasRoute({ method: method.toUpperCase() as 'GET', url: fastifyUrl }), `${method.toUpperCase()} ${route} không có trong ứng dụng`).toBe(true);
    }
  });

  it('operationId không trùng và mỗi tham số đường dẫn đều được khai báo', () => {
    const ids = operations.map(item => item.operation.operationId as string);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { route, operation } of operations) {
      const declared = new Set(((operation.parameters ?? []) as Json[]).filter(item => item.in === 'path').map(item => item.name));
      for (const match of route.matchAll(/\{([A-Za-z0-9_]+)\}/g)) expect(declared.has(match[1]), `${route} thiếu tham số ${match[1]}`).toBe(true);
    }
  });

  it('mọi $ref trỏ tới một phần tử có thật', () => {
    const refs: string[] = [];
    const collect = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          if (key === '$ref' && typeof child === 'string') refs.push(child);
          else collect(child);
        }
      }
    };
    collect(document);
    expect(refs.length).toBeGreaterThan(100);
    for (const ref of refs) {
      const target = ref.replace(/^#\//, '').split('/').reduce<unknown>((node, key) => (node as Json | undefined)?.[key], document);
      expect(target, `${ref} không tồn tại`).toBeDefined();
    }
  });

  it('bộ sinh mô tả được mọi thân yêu cầu, không còn khoảng trống', () => {
    // Route mới đọc dữ liệu vào theo cách bộ sinh không thấy thì bài này đỏ: sửa bộ sinh hoặc đưa schema ra nơi nó đọc được.
    expect(build.unresolved).toEqual([]);
  });

  it('mọi route đều có thân phản hồi suy ra từ kiểu, hoặc là 204 hay chuyển hướng', () => {
    // Route mới trả dữ liệu theo cách bộ sinh không đọc được (kiểu any, hàm trả về ngoài thân hàm xử lý) thì bài này đỏ.
    expect(build.responseGaps).toEqual([]);
    const login = (document.paths as Json)['/api/v1/auth/login'].post.responses['200'].content['application/json'].schema;
    expect(login.properties.user).toEqual({ $ref: '#/components/schemas/UserProfile' });
    expect(login.required).toEqual(expect.arrayContaining(['user', 'expiresAt']));
    const noContent = (document.paths as Json)['/api/v1/admin/campaigns/{id}'].delete.responses['204'];
    expect(noContent.content).toBeUndefined();
    const redirect = (document.paths as Json)['/api/v1/auth/google'].get.responses['302'];
    expect(redirect.description).toBe('Chuyển hướng.');
    const csv = (document.paths as Json)['/api/v1/reports/exports'].post.responses['200'].content;
    expect(Object.keys(csv)).toEqual(expect.arrayContaining(['text/csv; charset=utf-8', 'text/html; charset=utf-8']));
  });

  it('đăng nhập công khai, route ghi cần mã CSRF, route nội bộ dùng khóa riêng', () => {
    const paths = document.paths as Json;
    const login = paths['/api/v1/auth/login'].post as Json;
    expect(login.security).toEqual([]);
    expect(login.requestBody.content['application/json'].schema).toEqual({ $ref: '#/components/schemas/LoginSchema' });
    expect(((login.parameters ?? []) as Json[]).some(item => item.$ref === '#/components/parameters/CsrfToken')).toBe(false);

    const createChannel = paths['/api/v1/admin/channels'].post as Json;
    expect((createChannel.parameters as Json[]).some(item => item.$ref === '#/components/parameters/CsrfToken')).toBe(true);
    expect(createChannel.responses['403']).toBeDefined();

    const cron = paths['/api/v1/internal/sla/run'].post as Json;
    expect(cron.security).toEqual([{ cronBearer: [] }]);
    expect(cron.responses['401']).toBeDefined();
    expect(((cron.parameters ?? []) as Json[]).some(item => item.$ref === '#/components/parameters/CsrfToken')).toBe(false);

    const scan = paths['/api/v1/internal/evidence-scans/{id}/complete'].post as Json;
    expect(scan.security).toEqual([{ scannerToken: [] }]);
    expect(((scan.parameters ?? []) as Json[]).some(item => item.$ref === '#/components/parameters/CsrfToken')).toBe(false);

    // Chỉ các route tự kiểm khóa riêng mới được bỏ qua phiên; mọi route còn lại dùng phiên mặc định.
    const withOwnSecurity = operations.filter(item => item.operation.security !== undefined).map(item => `${item.method} ${item.route}`).sort();
    expect(withOwnSecurity.filter(item => !item.includes('/internal/'))).toEqual([
      'get /api/v1/auth/google',
      'get /api/v1/auth/google/callback',
      'get /api/v1/health',
      'get /api/v1/ready',
      'post /api/v1/auth/forgot-password',
      'post /api/v1/auth/login',
      'post /api/v1/auth/logout',
      'post /api/v1/auth/refresh',
    ]);
  });

  it('điều kiện truy vấn và tệp tải lên được mô tả', () => {
    const paths = document.paths as Json;
    const list = paths['/api/v1/findings'].get as Json;
    const limit = (list.parameters as Json[]).find(item => item.in === 'query' && item.name === 'limit');
    expect(limit?.schema).toMatchObject({ minimum: 1, maximum: 100, default: 20 });

    const upload = paths['/api/v1/findings/{id}/evidence'].post as Json;
    expect(upload.requestBody.content['multipart/form-data'].schema.properties.file).toEqual({ type: 'string', format: 'binary' });
  });
});
