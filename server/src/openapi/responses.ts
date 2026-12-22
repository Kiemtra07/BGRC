import { createRequire } from 'node:module';
import type * as TS from 'typescript';
import type { JsonObject, TypeSchemaConverter } from './type-schema';

/**
 * Đọc thân phản hồi của một hàm xử lý route từ kiểu TypeScript.
 *
 * Hai dạng trả lời được nhận ra:
 * - `return <giá trị>`: Fastify gửi giá trị đó bằng mã 200 (hoặc mã đã đặt bằng `reply.code(n);` đứng riêng).
 * - `return reply.code(n).type(...).header(...).send(<giá trị>)`: mã, kiểu nội dung và thân lấy từ chuỗi gọi.
 *   Chuỗi được nhận ra bằng kiểu FastifyReply của từng mắt xích, không dựa vào tên biến.
 *
 * Một hàm cục bộ trả về reply (ví dụ `sendFile(ext, contentType)`) được mở ra, với đối số chuỗi
 * thế vào tham số.
 */

const ts = createRequire(import.meta.url)('typescript') as typeof TS;

export interface ResponseInfo {
  status: number;
  contentType?: string;
  schema?: JsonObject;
  noContent?: boolean;
  redirect?: boolean;
}

interface Chain {
  status?: number;
  contentType?: string;
  redirect?: boolean;
  sent?: boolean;
  body?: TS.Expression;
}

type Env = Map<string, TS.Expression>;

const isFunctionLike = (node: TS.Node): boolean =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);

const unwrap = (node: TS.Expression): TS.Expression => {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current) || ts.isAwaitExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) current = current.expression;
    else return current;
  }
};

export function describeResponses(
  handler: TS.Node,
  checker: TS.TypeChecker,
  converter: TypeSchemaConverter,
  topLevelFunctions: Map<string, TS.Node>,
): ResponseInfo[] {
  // Hàm khai báo ngay trong thân hàm xử lý (ví dụ sendFile) cũng được mở ra khi nó trả về reply.
  const localFunctions = new Map(topLevelFunctions);

  const isReply = (node: TS.Node): boolean => checker.getTypeAtLocation(node).getSymbol()?.getName() === 'FastifyReply';

  const literalString = (node: TS.Expression | undefined, env: Env): string | undefined => {
    if (!node) return undefined;
    const value = unwrap(node);
    if (ts.isStringLiteralLike(value)) return value.text;
    if (ts.isIdentifier(value)) {
      const bound = env.get(value.text);
      return bound && bound !== node ? literalString(bound, env) : undefined;
    }
    return undefined;
  };

  /** Đọc một chuỗi gọi trên reply; `undefined` nếu biểu thức không phải reply. */
  const readChain = (expression: TS.Expression, env: Env, depth: number): Chain | undefined => {
    const node = unwrap(expression);
    if (!isReply(node)) return undefined;
    if (ts.isIdentifier(node)) return localFunctions.has(node.text) ? undefined : {};
    if (!ts.isCallExpression(node)) return undefined;

    const callee = node.expression;
    if (ts.isIdentifier(callee)) {
      // Hàm cục bộ trả về reply: mở thân biểu thức của nó, thế đối số chuỗi vào tham số.
      const local = localFunctions.get(callee.text);
      if (!local || depth > 2 || !(ts.isArrowFunction(local) || ts.isFunctionExpression(local))) return undefined;
      if (ts.isBlock(local.body)) return undefined;
      const inner: Env = new Map(env);
      local.parameters.forEach((parameter, index) => {
        const argument = node.arguments[index];
        if (ts.isIdentifier(parameter.name) && argument) inner.set(parameter.name.text, argument);
      });
      return readChain(local.body, inner, depth + 1);
    }
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const chain = readChain(callee.expression, env, depth);
    if (!chain) return undefined;

    const method = callee.name.text;
    const [first, second] = node.arguments;
    if ((method === 'code' || method === 'status') && first && ts.isNumericLiteral(first)) chain.status = Number(first.text);
    else if (method === 'type') chain.contentType = literalString(first, env) ?? chain.contentType;
    else if (method === 'header' && literalString(first, env)?.toLowerCase() === 'content-type') chain.contentType = literalString(second, env) ?? chain.contentType;
    else if (method === 'redirect') {
      chain.redirect = true;
      const numeric = node.arguments.find(argument => ts.isNumericLiteral(argument));
      if (numeric && ts.isNumericLiteral(numeric)) chain.status = Number(numeric.text);
    } else if (method === 'send') {
      chain.sent = true;
      chain.body = first;
    }
    return chain;
  };

  const awaitedTypeOf = (node: TS.Node): TS.Type => {
    const type = checker.getTypeAtLocation(node);
    return checker.getAwaitedType(type) ?? type;
  };

  const found: ResponseInfo[] = [];
  const standaloneStatuses = new Set<number>();

  const fromChain = (chain: Chain): void => {
    const status = chain.status ?? (chain.redirect ? 302 : 200);
    if (chain.redirect) { found.push({ status, redirect: true }); return; }
    if (!chain.sent) return;
    if (!chain.body) { found.push({ status, noContent: true }); return; }
    const type = awaitedTypeOf(chain.body);
    if (converter.isBinary(type)) {
      found.push({ status, contentType: chain.contentType ?? 'application/octet-stream', schema: { type: 'string', format: 'binary' } });
    } else if (converter.isString(type) || (chain.contentType && !/json/i.test(chain.contentType))) {
      found.push({ status, contentType: chain.contentType ?? 'text/plain', schema: { type: 'string' } });
    } else {
      const schema = converter.toSchema(type);
      if (schema) found.push({ status, contentType: 'application/json', schema });
    }
  };

  const plainReturns: TS.Expression[] = [];
  const visit = (node: TS.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) localFunctions.set(node.name.text, node.initializer);
    if (isFunctionLike(node) && node !== handler) return;
    if (ts.isReturnStatement(node) && node.expression) {
      const chain = readChain(node.expression, new Map(), 0);
      if (chain) fromChain(chain);
      else if (!isReply(unwrap(node.expression))) plainReturns.push(node.expression);
    } else if (ts.isExpressionStatement(node)) {
      const chain = readChain(node.expression, new Map(), 0);
      if (chain) {
        if (chain.sent || chain.redirect) fromChain(chain);
        else if (chain.status !== undefined) standaloneStatuses.add(chain.status);
      }
    }
    ts.forEachChild(node, visit);
  };
  const body = (handler as TS.FunctionLikeDeclaration).body;
  if (body && !ts.isBlock(body)) plainReturns.push(body as TS.Expression);
  else if (body) visit(body);

  // `reply.code(201);` đứng riêng rồi `return giá-trị` gửi giá trị đó bằng mã đã đặt.
  const successOnly = [...standaloneStatuses].filter(code => code >= 200 && code < 300);
  const plainStatus = successOnly.length === 1 ? successOnly[0]! : 200;
  for (const expression of plainReturns) {
    const type = awaitedTypeOf(expression);
    if (type.flags & (ts.TypeFlags.Never | ts.TypeFlags.Void | ts.TypeFlags.Undefined)) continue;
    if (converter.isBinary(type)) { found.push({ status: plainStatus, contentType: 'application/octet-stream', schema: { type: 'string', format: 'binary' } }); continue; }
    if (converter.isString(type)) { found.push({ status: plainStatus, contentType: 'text/plain', schema: { type: 'string' } }); continue; }
    const schema = converter.toSchema(type);
    if (schema) found.push({ status: plainStatus, contentType: 'application/json', schema });
  }
  return found;
}
