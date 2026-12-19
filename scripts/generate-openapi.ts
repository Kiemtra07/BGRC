import fs from 'node:fs';
import { buildOpenApi, openApiFile, serializeOpenApi } from '../server/src/openapi/build-openapi';

/**
 * npm run openapi         ghi docs/openapi.json
 * npm run openapi:check   so bản sinh lại với docs/openapi.json, lệch thì thoát mã 1 (CI dùng)
 */
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string;
const { document, routes, unresolved } = buildOpenApi(undefined, version);
const next = serializeOpenApi(document);

if (process.argv.includes('--check')) {
  const current = fs.existsSync(openApiFile) ? fs.readFileSync(openApiFile, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== next) {
    console.error('docs/openapi.json không khớp mã nguồn. Chạy: npm run openapi');
    process.exit(1);
  }
  console.log(`openapi: khớp (${routes.length} thao tác)`);
} else {
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync(openApiFile, next);
  console.log(`openapi: ghi ${openApiFile} (${routes.length} thao tác, ${Object.keys(document.paths as object).length} đường dẫn)`);
}
if (unresolved.length > 0) {
  console.log(`\nChưa mô tả được ${unresolved.length} chỗ:`);
  for (const item of unresolved) console.log(`  ${item.method} ${item.path} (app.ts:${item.line}): ${item.reason}`);
}
