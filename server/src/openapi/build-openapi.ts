import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { z } from 'zod';
import * as contracts from '../../../shared/contracts';
import * as userDrafts from '../repositories/user-drafts';
import type * as TS from 'typescript';
import { describeResponses } from './responses';
import { createTypeSchemaConverter } from './type-schema';

/**
 * Sinh tài liệu OpenAPI 3.1 từ chính mã nguồn: danh sách route lấy bằng cách đọc cú pháp của
 * server/src/app.ts, schema yêu cầu lấy từ shared/contracts qua z.toJSONSchema của zod 4.
 *
 * Phạm vi: đường dẫn, phương thức, tham số đường dẫn, điều kiện truy vấn và thân yêu cầu đọc bằng
 * `Schema.parse(req.body|req.query)` (trong hàm xử lý hoặc một hàm cục bộ mà nó gọi), tệp tải lên,
 * mã thành công, kiểu xác thực. Thân phản hồi không có schema khai báo trong mã, nên nó lấy từ kiểu
 * TypeScript mà hàm xử lý trả về hoặc đưa vào `reply.send` (xem responses.ts và type-schema.ts).
 * Route nào đọc dữ liệu vào bằng cách khác được liệt kê trong `unresolved`, route nào chưa suy ra
 * được thân phản hồi nằm trong `responseGaps`, để người đọc biết chỗ còn thiếu.
 */

const ts = createRequire(import.meta.url)('typescript') as typeof TS;

const httpMethods = ['get', 'post', 'put', 'patch', 'delete'] as const;
type HttpMethod = typeof httpMethods[number];
const unsafeMethods = new Set<HttpMethod>(['post', 'put', 'patch', 'delete']);
const maxCallDepth = 2;

export interface SchemaRef {
  /** Tên schema nếu được gọi thẳng, ví dụ LoginSchema. */
  name?: string;
  /** Mã nguồn của biểu thức schema, dùng khi nó dựng tại chỗ. */
  expression: string;
  /** Thân yêu cầu được điền mặc định (object trải payload) rồi mới đưa vào schema. */
  withDefaults?: boolean;
}

export interface RouteInfo {
  method: HttpMethod;
  /** Đường dẫn theo cú pháp Fastify, ví dụ /api/v1/findings/:id. */
  path: string;
  line: number;
  isPublic: boolean;
  bodySchemas: SchemaRef[];
  querySchemas: SchemaRef[];
  multipart: boolean;
  /** Hàm xử lý có đọc req.body, kể cả khi không qua Schema.parse(req.body). */
  readsBody: boolean;
  /** Khóa riêng mà hàm xử lý tự kiểm tra (cron hoặc bộ quét), khác phiên đăng nhập. */
  serviceAuth?: 'cron' | 'scanner';
  successCodes: number[];
  /** Hàm xử lý, để đọc kiểu trả về khi có chương trình TypeScript. Không đưa vào tài liệu. */
  handler?: TS.Node;
  /** Hàm cấp tệp của tệp chứa route, để mở các hàm trả về reply. Không đưa vào tài liệu. */
  localFunctions?: Map<string, TS.Node>;
  /** Tên tệp chứa route, dùng trong thông báo. */
  file?: string;
}

export interface DiscoveredRoutes {
  routes: RouteInfo[];
  publicPaths: string[];
  localFunctions: Map<string, TS.Node>;
  source: TS.SourceFile;
}

/**
 * Đọc danh sách route từ cú pháp. Truyền `program` để dùng cây cú pháp của chương trình, khi đó
 * `RouteInfo.handler` là nút mà TypeChecker hiểu được. `knownPublicPaths` là các đường dẫn công khai
 * khai báo ở tệp khác (route đặt trong server/src/routes/ không tự khai báo `publicPaths`).
 */
export function discoverRoutes(sourceFile: string, program?: TS.Program, knownPublicPaths: string[] = []): DiscoveredRoutes {
  const fromProgram = program?.getSourceFile(sourceFile.replace(/\\/g, '/'));
  if (program && !fromProgram) throw new Error(`Chương trình TypeScript không chứa ${sourceFile}`);
  const source = fromProgram ?? ts.createSourceFile(sourceFile, fs.readFileSync(sourceFile, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  const constStrings = new Map<string, string>();
  const localFunctions = new Map<string, TS.Node>();
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        if (ts.isStringLiteralLike(declaration.initializer)) constStrings.set(declaration.name.text, declaration.initializer.text);
        else if (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) localFunctions.set(declaration.name.text, declaration.initializer);
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      localFunctions.set(statement.name.text, statement);
    }
  }

  // Hằng chuỗi khai báo ở tệp khác (ví dụ đường dẫn cron dùng chung giữa `publicPaths` và route):
  // đi theo import bằng TypeChecker. Không có `program` thì chỉ đọc được hằng cùng tệp.
  const checker = program?.getTypeChecker();
  const resolveImportedString = (node: TS.Identifier): string | undefined => {
    if (!checker) return undefined;
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol) return undefined;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target.valueDeclaration;
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && ts.isStringLiteralLike(declaration.initializer)) {
      return declaration.initializer.text;
    }
    return undefined;
  };

  const resolveString = (node: TS.Node): string | undefined => {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) return constStrings.get(node.text) ?? resolveImportedString(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = resolveString(node.left);
      const right = resolveString(node.right);
      return left !== undefined && right !== undefined ? left + right : undefined;
    }
    if (ts.isTemplateExpression(node)) {
      let out = node.head.text;
      for (const span of node.templateSpans) {
        const value = resolveString(span.expression);
        if (value === undefined) return undefined;
        out += value + span.literal.text;
      }
      return out;
    }
    return undefined;
  };

  const publicPaths: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'publicPaths') continue;
      const init = declaration.initializer;
      const list = init && ts.isNewExpression(init) ? init.arguments?.[0] : undefined;
      if (!list || !ts.isArrayLiteralExpression(list)) continue;
      for (const element of list.elements) {
        const value = resolveString(element);
        if (value !== undefined) publicPaths.push(value);
      }
    }
  }
  const publicSet = new Set([...publicPaths, ...knownPublicPaths]);

  const scan = (handler: TS.Node, route: RouteInfo, depth: number, visited: Set<string>): void => {
    // Biến gán từ req.body, ví dụ const payload = (req.body ?? {}): parse(payload) hay parse({ ...payload, mặc định }) cũng là thân yêu cầu.
    const bodyVariables = new Set<string>();
    const walk = (node: TS.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && /\b(?:req|request)\.body\b/.test(node.initializer.getText(source))) bodyVariables.add(node.name.text);
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && /^(req|request)$/.test(node.expression.text) && node.name.text === 'body') route.readsBody = true;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee)) {
          const name = callee.name.text;
          const first = node.arguments[0];
          if ((name === 'parse' || name === 'safeParse') && node.arguments.length === 1 && first) {
            const target = /^\(?\s*(?:req|request)\.(body|query)\b/.exec(first.getText(source));
            const fromBodyVariable = ts.isIdentifier(first) && bodyVariables.has(first.text);
            const withDefaults = ts.isObjectLiteralExpression(first) && first.properties.some(property => ts.isSpreadAssignment(property) && ts.isIdentifier(property.expression) && bodyVariables.has(property.expression.text));
            if (target || fromBodyVariable || withDefaults) {
              const ref: SchemaRef = { expression: callee.expression.getText(source) };
              if (ts.isIdentifier(callee.expression)) ref.name = callee.expression.text;
              if (withDefaults) ref.withDefaults = true;
              (target?.[1] === 'query' ? route.querySchemas : route.bodySchemas).push(ref);
            }
          }
          if ((name === 'code' || name === 'status') && first && ts.isNumericLiteral(first)) route.successCodes.push(Number(first.text));
          if (['file', 'files', 'parts'].includes(name) && ts.isIdentifier(callee.expression) && /^(req|request)$/.test(callee.expression.text)) route.multipart = true;
        } else if (ts.isIdentifier(callee) && callee.text === 'requireCronAuthorization') {
          route.serviceAuth = 'cron';
        } else if (ts.isIdentifier(callee) && callee.text === 'requireEvidenceScannerCallback') {
          route.serviceAuth = 'scanner';
        } else if (ts.isIdentifier(callee) && depth < maxCallDepth) {
          const local = localFunctions.get(callee.text);
          if (local && !visited.has(callee.text)) {
            visited.add(callee.text);
            scan(local, route, depth + 1, visited);
          }
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(handler);
  };

  const routes: RouteInfo[] = [];
  const addRoute = (method: HttpMethod, rawPath: string, handler: TS.Node | undefined, node: TS.Node): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const route: RouteInfo = { method, path: rawPath, line, isPublic: publicSet.has(rawPath), bodySchemas: [], querySchemas: [], multipart: false, readsBody: false, successCodes: [], handler, localFunctions, file: path.basename(sourceFile) };
    if (handler) scan(handler, route, 0, new Set());
    route.successCodes = [...new Set(route.successCodes.filter(code => code >= 200 && code < 300))].sort((a, b) => a - b);
    routes.push(route);
  };
  const isHandlerNode = (node: TS.Node): boolean => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'app') {
      const name = node.expression.name.text;
      if ((httpMethods as readonly string[]).includes(name)) {
        const rawPath = node.arguments[0] ? resolveString(node.arguments[0]) : undefined;
        if (rawPath === undefined) throw new Error(`Không đọc được đường dẫn route ở dòng ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        const handler = [...node.arguments].reverse().find(isHandlerNode);
        addRoute(name as HttpMethod, rawPath, handler, node);
      } else if (name === 'route' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
        const props = new Map<string, TS.Expression>();
        for (const property of node.arguments[0].properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) props.set(property.name.text, property.initializer);
        }
        const url = props.get('url') ? resolveString(props.get('url')!) : undefined;
        const methodNode = props.get('method');
        const methods = methodNode && ts.isArrayLiteralExpression(methodNode)
          ? methodNode.elements.map(element => (ts.isStringLiteralLike(element) ? element.text.toLowerCase() : ''))
          : methodNode && ts.isStringLiteralLike(methodNode) ? [methodNode.text.toLowerCase()] : [];
        if (url === undefined || methods.length === 0) throw new Error(`Không đọc được app.route ở dòng ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        const handler = props.get('handler');
        for (const method of methods) {
          if ((httpMethods as readonly string[]).includes(method)) addRoute(method as HttpMethod, url, handler, node);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return { routes, publicPaths, localFunctions, source };
}

const isZodSchema = (value: unknown): value is z.ZodType => typeof value === 'object' && value !== null && '_zod' in value;

const identifierPattern = /^[A-Za-z_$][\w$]*$/;
function resolveSchema(ref: SchemaRef): z.ZodType | undefined {
  const scope: Record<string, unknown> = { z, ...contracts, ...userDrafts };
  if (ref.name) {
    const candidate = scope[ref.name];
    return isZodSchema(candidate) ? candidate : undefined;
  }
  // Biểu thức dựng tại chỗ (z.object({...}), XSchema.partial()...) chỉ chạy với z và các schema trong shared/contracts.
  const names = Object.keys(scope).filter(key => identifierPattern.test(key));
  try {
    const value = new Function(...names, `return (${ref.expression});`)(...names.map(key => scope[key]));
    return isZodSchema(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

type JsonObject = Record<string, unknown>;
function toJsonSchema(schema: z.ZodType): JsonObject {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonObject;
  delete json.$schema;
  if (json.$defs) throw new Error('Schema có $defs (đệ quy hoặc tái sử dụng); bộ sinh chưa hỗ trợ.');
  return json;
}

const pascal = (text: string): string => text.split(/[^A-Za-z0-9]+/).filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join('');

function createProgram(appFile: string): TS.Program {
  const configPath = ts.findConfigFile(path.dirname(appFile), ts.sys.fileExists, 'tsconfig.server.json');
  if (!configPath) throw new Error('Không tìm thấy tsconfig.server.json để đọc kiểu của hàm xử lý.');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
  return ts.createProgram([appFile.replace(/\\/g, '/')], parsed.options);
}

export interface OpenApiBuild {
  document: JsonObject;
  routes: RouteInfo[];
  /** Route chưa suy ra được thân phản hồi (không có kiểu cụ thể, không phải 204 hay chuyển hướng). */
  responseGaps: Array<{ method: string; path: string; line: number }>;
  /** Route có thân hoặc điều kiện đọc ở nơi bộ sinh không đọc được: ghi lại để biết phần còn thiếu. */
  unresolved: Array<{ method: string; path: string; line: number; reason: string }>;
}

export function buildOpenApi(appFile = path.resolve('server/src/app.ts'), version = '1.0.0'): OpenApiBuild {
  const program = createProgram(appFile);
  const checker = program.getTypeChecker();
  const main = discoverRoutes(appFile, program);
  // Route chuyển ra server/src/routes/ vẫn là một phần của hợp đồng: đọc mọi tệp ở đó theo cùng cách.
  const routeDir = path.join(path.dirname(appFile), 'routes');
  const routeFiles = fs.existsSync(routeDir) ? fs.readdirSync(routeDir).filter(name => name.endsWith('.ts')).sort().map(name => path.join(routeDir, name)) : [];
  const routes = [...main.routes, ...routeFiles.flatMap(file => discoverRoutes(file, program, main.publicPaths).routes)];
  const source = main.source;
  const converter = createTypeSchemaConverter(program, checker, source);
  const componentSchemas: Record<string, JsonObject> = {};
  const responseGaps: OpenApiBuild['responseGaps'] = [];
  const unresolved: OpenApiBuild['unresolved'] = [];
  const operationIds = new Set<string>();
  const paths: Record<string, Record<string, JsonObject>> = {};

  const schemaOrRef = (ref: SchemaRef, where: RouteInfo, label: string): JsonObject | undefined => {
    const schema = resolveSchema(ref);
    if (!schema) {
      unresolved.push({ method: where.method.toUpperCase(), path: where.path, line: where.line, reason: `${label}: không dựng được schema từ "${ref.expression.slice(0, 60)}"` });
      return undefined;
    }
    const json = toJsonSchema(schema);
    if (ref.name) {
      componentSchemas[ref.name] = json;
      return { $ref: `#/components/schemas/${ref.name}` };
    }
    return json;
  };

  for (const route of routes) {
    const openApiPath = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const segments = openApiPath.replace(/^\/api\/v1\/?/, '').split('/').filter(Boolean);
    const idBase = route.method + segments.map(segment => (segment.startsWith('{') ? `By${pascal(segment.slice(1, -1))}` : pascal(segment))).join('');
    let operationId = idBase;
    for (let n = 2; operationIds.has(operationId); n += 1) operationId = `${idBase}${n}`;
    operationIds.add(operationId);

    const parameters: JsonObject[] = [];
    for (const match of route.path.matchAll(/:([A-Za-z0-9_]+)/g)) {
      parameters.push({ name: match[1], in: 'path', required: true, schema: { type: 'string' } });
    }
    for (const ref of route.querySchemas) {
      const json = schemaOrRef({ ...ref, name: undefined }, route, 'query');
      const properties = json && typeof json.properties === 'object' ? json.properties as Record<string, JsonObject> : undefined;
      if (!properties) continue;
      const required = new Set(Array.isArray(json!.required) ? json!.required as string[] : []);
      for (const [name, schema] of Object.entries(properties)) {
        if (!parameters.some(item => item.in === 'query' && item.name === name)) parameters.push({ name, in: 'query', required: required.has(name), schema });
      }
    }
    if (unsafeMethods.has(route.method) && !route.isPublic && !route.serviceAuth) parameters.push({ $ref: '#/components/parameters/CsrfToken' });

    const operation: JsonObject = {
      operationId,
      tags: [segments[0] ?? 'root'],
      summary: `${route.method.toUpperCase()} ${openApiPath}`,
    };
    if (parameters.length > 0) operation.parameters = parameters;

    // Một hàm xử lý có thể gọi cùng một schema ở nhiều nhánh: chỉ giữ một bản.
    const distinctBodyRefs = [...new Map(route.bodySchemas.map(ref => [ref.name ?? ref.expression, ref])).values()];
    const bodies = distinctBodyRefs.map(ref => schemaOrRef(ref, route, 'body')).filter((item): item is JsonObject => item !== undefined);
    const content: JsonObject = {};
    if (bodies.length > 0) content['application/json'] = { schema: bodies.length === 1 ? bodies[0] : { anyOf: bodies } };
    if (route.multipart) content['multipart/form-data'] = { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] } };
    if (Object.keys(content).length > 0) {
      const notes: string[] = [];
      if (route.bodySchemas.some(ref => ref.withDefaults)) notes.push('Máy chủ điền giá trị mặc định cho trường thiếu trước khi kiểm tra; schema dưới đây là dạng sau khi điền.');
      operation.requestBody = { required: true, ...(notes.length > 0 ? { description: notes.join(' ') } : {}), content };
    } else if (route.readsBody || route.bodySchemas.length > 0) {
      // Có thân nhưng không dựng được schema: ghi nhận có thân và đánh dấu khoảng trống thay vì bỏ qua.
      operation.requestBody = { required: false, description: 'Có đọc thân yêu cầu nhưng schema chưa tự sinh được.', content: { 'application/json': { schema: {} } } };
      if (route.bodySchemas.length === 0) unresolved.push({ method: route.method.toUpperCase(), path: route.path, line: route.line, reason: 'đọc req.body ngoài Schema.parse(req.body)' });
    }

    const responses: JsonObject = {};
    const analyzed = (route.handler ? describeResponses(route.handler, checker, converter, route.localFunctions ?? new Map()) : []).filter(item => item.status >= 200 && item.status < 400);
    const statuses = [...new Set([...analyzed.map(item => item.status), ...route.successCodes])].sort((a, b) => a - b);
    for (const code of statuses.length > 0 ? statuses : [200]) {
      const forStatus = analyzed.filter(item => item.status === code);
      const content: Record<string, JsonObject[]> = {};
      for (const item of forStatus) {
        if (item.schema && item.contentType) (content[item.contentType] ??= []).push(item.schema);
      }
      if (Object.keys(content).length > 0) {
        responses[String(code)] = {
          description: 'Thành công.',
          content: Object.fromEntries(Object.entries(content).map(([contentType, schemas]) => {
            // Nhiều nhánh có thể trả cùng một dạng: chỉ giữ một bản mỗi dạng.
            const distinct = [...new Map(schemas.map(schema => [JSON.stringify(schema), schema])).values()];
            return [contentType, { schema: distinct.length === 1 ? distinct[0] : { anyOf: distinct } }];
          })),
        };
      } else if (code === 204 || forStatus.some(item => item.noContent)) {
        responses[String(code)] = { description: 'Thành công, không có nội dung.' };
      } else if (forStatus.some(item => item.redirect)) {
        responses[String(code)] = { description: 'Chuyển hướng.' };
      } else {
        responses[String(code)] = { description: 'Thành công. Thân phản hồi chưa có schema.' };
        responseGaps.push({ method: route.method.toUpperCase(), path: route.path, line: route.line });
      }
    }
    if (bodies.length > 0 || route.querySchemas.length > 0) responses['422'] = { $ref: '#/components/responses/Problem' };
    if (!route.isPublic || route.serviceAuth) {
      responses['401'] = { $ref: '#/components/responses/Problem' };
      responses['403'] = { $ref: '#/components/responses/Problem' };
    }
    responses.default = { $ref: '#/components/responses/Problem' };
    operation.responses = responses;

    // Route tự kiểm khóa riêng nằm ngoài lớp phiên đăng nhập (publicPaths hoặc isEvidenceScanCallbackPath), nhưng không phải công khai.
    if (route.serviceAuth === 'cron') operation.security = [{ cronBearer: [] }];
    else if (route.serviceAuth === 'scanner') operation.security = [{ scannerToken: [] }];
    else if (route.isPublic) operation.security = [];

    (paths[openApiPath] ??= {})[route.method] = operation;
  }

  const sortedPaths = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, Object.fromEntries(httpMethods.filter(method => value[method]).map(method => [method, value[method]]))]));
  // Kiểu đặt tên theo khai báo có thể trùng tên một schema yêu cầu: dừng thay vì ghi đè lặng lẽ.
  for (const [name, schema] of Object.entries(converter.components)) {
    if (name in componentSchemas && JSON.stringify(componentSchemas[name]) !== JSON.stringify(schema)) throw new Error(`Schema phản hồi ${name} trùng tên một schema yêu cầu khác nội dung.`);
    componentSchemas[name] = schema;
  }
  const sortedSchemas = Object.fromEntries(Object.entries(componentSchemas).sort(([a], [b]) => a.localeCompare(b)));

  const document: JsonObject = {
    openapi: '3.1.0',
    info: {
      title: 'AuditBGS API',
      version,
      description: 'Hợp đồng HTTP của hệ thống theo dõi khắc phục sai sót kiểm toán. Sinh tự động từ server/src/app.ts và shared/contracts bằng npm run openapi; không sửa tay.',
    },
    servers: [{ url: '/', description: 'Cùng nguồn với giao diện' }],
    security: [{ sessionCookie: [] }],
    tags: [...new Set(Object.values(sortedPaths).flatMap(item => Object.values(item).flatMap(operation => (operation.tags as string[]))))].sort().map(name => ({ name })),
    paths: sortedPaths,
    components: {
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'audit_bgs_session', description: 'Phiên đăng nhập cấp bởi POST /api/v1/auth/login.' },
        cronBearer: { type: 'http', scheme: 'bearer', description: 'Cron của Vercel gọi route chạy SLA và outbox với Authorization: Bearer <CRON_SECRET>.' },
        scannerToken: { type: 'apiKey', in: 'header', name: 'x-evidence-scanner-token', description: 'Dịch vụ quét minh chứng báo kết quả bằng mã callback riêng.' },
      },
      parameters: {
        CsrfToken: { name: 'x-csrf-token', in: 'header', required: false, description: 'Bắt buộc với yêu cầu ghi gửi kèm cookie phiên của trình duyệt: giá trị phải bằng cookie audit_bgs_csrf và yêu cầu phải có Origin của ứng dụng.', schema: { type: 'string' } },
      },
      responses: {
        Problem: { description: 'Lỗi theo dạng problem+json.', content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } } },
      },
      schemas: {
        Problem: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            instance: { type: 'string' },
            code: { type: 'string', description: 'Mã lỗi ổn định, giao diện và bài kiểm tra dựa vào mã này.' },
            invalidParams: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, reason: { type: 'string' } }, required: ['name', 'reason'] } },
          },
          required: ['type', 'title', 'status', 'code'],
        },
        ...sortedSchemas,
      },
    },
  };

  return { document, routes, unresolved, responseGaps };
}

export const openApiFile = path.resolve('docs/openapi.json');
export const serializeOpenApi = (document: JsonObject): string => `${JSON.stringify(document, null, 2)}\n`;
