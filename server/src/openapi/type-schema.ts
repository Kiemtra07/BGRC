import { createRequire } from 'node:module';
import type * as TS from 'typescript';

/**
 * Đổi một kiểu TypeScript thành JSON Schema, để thân phản hồi của route lấy thẳng từ kiểu mà hàm
 * xử lý trả về. Kiểu có tên khai báo trong dự án (interface, type, enum) thành một mục trong
 * components/schemas và được tham chiếu bằng $ref; kiểu vô danh được đặt tại chỗ.
 *
 * Mô tả dạng JSON mà máy chủ gửi đi, không phải dạng trong bộ nhớ: Date thành chuỗi, hàm và
 * undefined bị bỏ, thuộc tính tùy chọn không nằm trong `required`.
 */

const ts = createRequire(import.meta.url)('typescript') as typeof TS;

export type JsonObject = Record<string, unknown>;

export interface TypeSchemaConverter {
  /** Trả về `undefined` khi kiểu không xuất hiện trong JSON (never, undefined, hàm). */
  toSchema(type: TS.Type): JsonObject | undefined;
  /** Kiểu mà thân phản hồi gửi đi dưới dạng nhị phân (Buffer, luồng) chứ không phải JSON. */
  isBinary(type: TS.Type): boolean;
  isString(type: TS.Type): boolean;
  components: Record<string, JsonObject>;
}

const maxDepth = 16;
const binaryNames = new Set(['Buffer', 'Uint8Array', 'ArrayBuffer', 'Blob', 'Readable', 'ReadableStream', 'PassThrough', 'Transform']);

export function createTypeSchemaConverter(program: TS.Program, checker: TS.TypeChecker, location: TS.Node): TypeSchemaConverter {
  const components: Record<string, JsonObject> = {};
  const nameOfType = new Map<TS.Type, string>();
  const typeOfName = new Map<string, TS.Type>();

  const isProjectFile = (file: TS.SourceFile): boolean =>
    !program.isSourceFileDefaultLibrary(file) && !program.isSourceFileFromExternalLibrary(file) && !file.fileName.includes('/node_modules/');

  const symbolOf = (type: TS.Type): TS.Symbol | undefined => type.aliasSymbol ?? type.getSymbol();

  const labelOf = (type: TS.Type): string | undefined => {
    const base = declaredName(type);
    if (base) return base;
    if (type.flags & ts.TypeFlags.StringLike) return 'String';
    if (type.flags & ts.TypeFlags.NumberLike) return 'Number';
    if (type.flags & ts.TypeFlags.BooleanLike) return 'Boolean';
    return undefined;
  };

  /** Tên khai báo của kiểu trong dự án, kèm đối số kiểu nếu có (Paged<Finding> thành Paged_Finding). */
  function declaredName(type: TS.Type): string | undefined {
    const symbol = symbolOf(type);
    if (!symbol) return undefined;
    const base = symbol.getName();
    if (base.startsWith('__')) return undefined;
    const declarations = symbol.getDeclarations() ?? [];
    if (declarations.length === 0 || !declarations.every(declaration => isProjectFile(declaration.getSourceFile()))) return undefined;
    if (!declarations.some(declaration => ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration) || ts.isClassDeclaration(declaration) || ts.isEnumDeclaration(declaration))) return undefined;
    const args = type.aliasSymbol
      ? type.aliasTypeArguments
      : (type.flags & ts.TypeFlags.Object) && ((type as TS.ObjectType).objectFlags & ts.ObjectFlags.Reference) ? checker.getTypeArguments(type as TS.TypeReference) : undefined;
    if (!args || args.length === 0) return base;
    const labels = args.map(labelOf);
    // Đối số không có tên gọn thì không đặt tên chung: nội dung sẽ được đặt tại chỗ.
    if (labels.some(label => label === undefined)) return undefined;
    return `${base}_${labels.join('_')}`.replace(/[^A-Za-z0-9_]/g, '_');
  }

  const isArray = (type: TS.Type): boolean => checker.isArrayType(type);

  const literalOf = (type: TS.Type): string | number | boolean | undefined => {
    if (type.isStringLiteral()) return type.value;
    if (type.isNumberLiteral()) return type.value;
    if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type) === 'true';
    return undefined;
  };

  function convertUnion(type: TS.UnionType, depth: number): JsonObject | undefined {
    const members: TS.Type[] = [];
    let sawTrue = false;
    let sawFalse = false;
    for (const member of type.types) {
      if (member.flags & ts.TypeFlags.BooleanLiteral) {
        if (checker.typeToString(member) === 'true') sawTrue = true;
        else sawFalse = true;
      } else {
        members.push(member);
      }
    }
    const results: JsonObject[] = [];
    const strings: string[] = [];
    const numbers: number[] = [];
    const pushLiteral = (value: string | number | boolean): void => {
      if (typeof value === 'string') strings.push(value);
      else if (typeof value === 'number') numbers.push(value);
      else results.push({ type: 'boolean', const: value });
    };
    if (sawTrue && sawFalse) results.push({ type: 'boolean' });
    else if (sawTrue) pushLiteral(true);
    else if (sawFalse) pushLiteral(false);
    for (const member of members) {
      const literal = literalOf(member);
      if (literal !== undefined) { pushLiteral(literal); continue; }
      const converted = convert(member, depth + 1);
      if (converted) results.push(converted);
    }
    if (strings.length === 1) results.unshift({ type: 'string', const: strings[0] });
    else if (strings.length > 1) results.unshift({ type: 'string', enum: strings });
    if (numbers.length === 1) results.push({ type: 'number', const: numbers[0] });
    else if (numbers.length > 1) results.push({ type: 'number', enum: numbers });
    if (results.length === 0) return undefined;
    if (results.length === 1) return results[0];
    return { anyOf: results };
  }

  function convertObject(type: TS.Type, depth: number): JsonObject | undefined {
    const symbol = type.getSymbol();
    const builtinName = symbol && (symbol.getDeclarations() ?? []).every(declaration => !isProjectFile(declaration.getSourceFile())) ? symbol.getName() : undefined;
    if (builtinName === 'Date') return { type: 'string', format: 'date-time' };
    if (builtinName && binaryNames.has(builtinName)) return { type: 'string', format: 'binary' };
    if (builtinName === 'Promise') {
      const awaited = checker.getAwaitedType(type);
      return awaited && awaited !== type ? convert(awaited, depth + 1) : {};
    }
    if (builtinName === 'Set' || builtinName === 'ReadonlySet') {
      const [item] = checker.getTypeArguments(type as TS.TypeReference);
      return { type: 'array', uniqueItems: true, items: (item && convert(item, depth + 1)) ?? {} };
    }
    if (builtinName === 'Map' || builtinName === 'ReadonlyMap' || builtinName === 'RegExp' || builtinName === 'Error') return { type: 'object' };
    if (isArray(type)) {
      const [item] = checker.getTypeArguments(type as TS.TypeReference);
      return { type: 'array', items: (item && convert(item, depth + 1)) ?? {} };
    }
    if (checker.isTupleType(type)) {
      const items = checker.getTypeArguments(type as TS.TypeReference).map(item => convert(item, depth + 1) ?? {});
      return { type: 'array', prefixItems: items, minItems: items.length, maxItems: items.length };
    }

    const properties = checker.getPropertiesOfType(type);
    const indexInfos = checker.getIndexInfosOfType(type);
    // Một hàm không đi qua JSON; kiểu vừa gọi được vừa có thuộc tính thì giữ phần thuộc tính.
    if (properties.length === 0 && indexInfos.length === 0 && type.getCallSignatures().length > 0) return undefined;

    const schema: JsonObject = { type: 'object' };
    const props: Record<string, JsonObject> = {};
    const required: string[] = [];
    for (const property of properties) {
      const propertyType = checker.getTypeOfSymbolAtLocation(property, location);
      // Thuộc tính kiểu hàm hay chỉ có undefined thì JSON.stringify bỏ đi.
      if (propertyType.getCallSignatures().length > 0 && propertyType.getProperties().length === 0) continue;
      const converted = convert(propertyType, depth + 1);
      if (!converted) continue;
      props[property.getName()] = converted;
      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 || (propertyType.isUnion() && propertyType.types.some(member => member.flags & ts.TypeFlags.Undefined));
      if (!optional) required.push(property.getName());
    }
    if (Object.keys(props).length > 0) schema.properties = props;
    if (required.length > 0) schema.required = required;
    const valueInfo = indexInfos.find(info => info.keyType.flags & ts.TypeFlags.String) ?? indexInfos[0];
    if (valueInfo) schema.additionalProperties = convert(valueInfo.type, depth + 1) ?? {};
    return schema;
  }

  function convertBody(type: TS.Type, depth: number): JsonObject | undefined {
    if (depth > maxDepth) return {};
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter | ts.TypeFlags.Index | ts.TypeFlags.IndexedAccess | ts.TypeFlags.Conditional | ts.TypeFlags.Substitution)) return {};
    if (flags & (ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.ESSymbolLike)) return undefined;
    if (flags & ts.TypeFlags.Null) return { type: 'null' };
    if (flags & ts.TypeFlags.NonPrimitive) return { type: 'object' };
    if (type.isUnion()) return convertUnion(type, depth);
    const literal = literalOf(type);
    if (literal !== undefined) return { type: typeof literal, const: literal };
    if (flags & ts.TypeFlags.BigIntLike) return { type: 'integer' };
    if (flags & ts.TypeFlags.StringLike) return { type: 'string' };
    if (flags & ts.TypeFlags.NumberLike) return { type: 'number' };
    if (flags & ts.TypeFlags.BooleanLike) return { type: 'boolean' };
    return convertObject(type, depth);
  }

  function convert(type: TS.Type, depth: number): JsonObject | undefined {
    const existing = nameOfType.get(type);
    if (existing) return { $ref: `#/components/schemas/${existing}` };
    const name = declaredName(type);
    if (!name || depth > maxDepth) return convertBody(type, depth);

    // Gán tên trước khi dựng nội dung để kiểu đệ quy gặp lại chính nó thì dùng $ref thay vì lặp vô hạn.
    let unique = name;
    for (let n = 2; typeOfName.has(unique) && typeOfName.get(unique) !== type; n += 1) unique = `${name}_${n}`;
    nameOfType.set(type, unique);
    typeOfName.set(unique, type);
    const body = convertBody(type, depth + 1);
    nameOfType.delete(type);
    typeOfName.delete(unique);
    // Kiểu vô hướng (alias của string, number...) không đáng một mục riêng: đặt tại chỗ.
    if (!body || body.$ref || (typeof body.type === 'string' && !('properties' in body) && !('items' in body) && !('enum' in body) && !('additionalProperties' in body))) return body;
    nameOfType.set(type, unique);
    typeOfName.set(unique, type);
    components[unique] = body;
    return { $ref: `#/components/schemas/${unique}` };
  }

  return {
    toSchema: type => convert(type, 0),
    isBinary(type) {
      const symbol = type.getSymbol();
      if (symbol && binaryNames.has(symbol.getName())) return true;
      return type.isUnion() ? type.types.length > 0 && type.types.every(member => member.flags & ts.TypeFlags.Undefined || this.isBinary(member)) : false;
    },
    isString: type => (type.flags & ts.TypeFlags.StringLike) !== 0 && !type.isUnion(),
    components,
  };
}
