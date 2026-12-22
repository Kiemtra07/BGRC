/**
 * Bộ kiểm JSON Schema vừa đủ cho phần bộ sinh OpenAPI tạo ra, dùng chung cho các bài kiểm phản hồi.
 * Chỉ hiểu `$ref`, `type`, `enum`, `const`, `anyOf`, `object`, `array`; không phải bộ kiểm đầy đủ.
 */

export type Json = Record<string, any>;

export function violations(schema: Json, value: unknown, components: Json, at = '$'): string[] {
  if (schema.$ref) {
    const target = components[String(schema.$ref).replace('#/components/schemas/', '')];
    return target ? violations(target, value, components, at) : [`${at}: $ref không tồn tại ${schema.$ref}`];
  }
  if (Array.isArray(schema.anyOf)) {
    const attempts = schema.anyOf.map((option: Json) => violations(option, value, components, at));
    return attempts.some((list: string[]) => list.length === 0) ? [] : [`${at}: không khớp nhánh nào trong ${attempts.length} nhánh (${attempts.map((list: string[]) => list[0]).join(' | ')})`];
  }
  if ('const' in schema && value !== schema.const) return [`${at}: cần ${JSON.stringify(schema.const)}, nhận ${JSON.stringify(value)}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return [`${at}: ${JSON.stringify(value)} ngoài ${JSON.stringify(schema.enum)}`];

  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const type = schema.type as string | undefined;
  if (type) {
    const ok = type === actual || (type === 'integer' && Number.isInteger(value)) || (type === 'number' && actual === 'number');
    if (!ok) return [`${at}: cần ${type}, nhận ${actual}`];
  }
  const problems: string[] = [];
  if (actual === 'object') {
    const record = value as Json;
    for (const name of (schema.required ?? []) as string[]) {
      if (!(name in record) || record[name] === undefined) problems.push(`${at}.${name}: thiếu trường bắt buộc`);
    }
    for (const [name, child] of Object.entries((schema.properties ?? {}) as Json)) {
      if (name in record && record[name] !== undefined) problems.push(...violations(child as Json, record[name], components, `${at}.${name}`));
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      for (const [name, item] of Object.entries(record)) {
        if (!(name in (schema.properties ?? {}))) problems.push(...violations(schema.additionalProperties as Json, item, components, `${at}.${name}`));
      }
    }
  }
  if (actual === 'array' && schema.items) {
    (value as unknown[]).slice(0, 25).forEach((item, index) => problems.push(...violations(schema.items as Json, item, components, `${at}[${index}]`)));
  }
  return problems;
}
