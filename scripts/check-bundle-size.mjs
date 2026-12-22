// Kiểm ngân sách kích thước gói giao diện sau `vite build`. Chạy: node scripts/check-bundle-size.mjs
// Ngân sách nằm ở scripts/bundle-budget.json. Đo theo gzip (mức 6 của zlib) vì đó là số byte thật
// chạy qua mạng. Có ba giới hạn:
//   initial     tổng JS và CSS nạp ngay khi mở trang (script và modulepreload trong dist/index.html)
//   chunk       mỗi tệp JS/CSS, tính theo tên không kèm mã băm; có thể đặt riêng từng tên
//   total       tổng mọi JS và CSS trong dist/assets
// Vượt bất kỳ giới hạn nào thì thoát mã 1 và in rõ tệp nào vượt bao nhiêu.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const assetsDir = path.join(distDir, 'assets');
// Đối số đầu (tuỳ chọn) trỏ tới tệp ngân sách khác, để thử script bằng số cố ý quá chặt.
const budgetPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'scripts', 'bundle-budget.json');

function fail(message) {
  console.error(`bundle-size: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(distDir, 'index.html'))) fail('chưa có dist/index.html, hãy chạy vite build trước.');
const budget = JSON.parse(fs.readFileSync(budgetPath, 'utf8'));

const gzipSize = file => zlib.gzipSync(fs.readFileSync(file)).length;
// Bỏ mã băm 8 ký tự cuối tên (có thể chứa dấu gạch): "AdminPortal-C40fejVw.js" thành "AdminPortal.js".
const stableName = file => file.replace(/-[A-Za-z0-9_-]{8}(\.[a-z]+)$/, '$1');

const assets = fs.readdirSync(assetsDir)
  .filter(name => /\.(js|css)$/.test(name))
  .map(name => ({ name, key: stableName(name), gzip: gzipSize(path.join(assetsDir, name)) }));

const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const initialNames = new Set([...html.matchAll(/(?:src|href)="\/?assets\/([^"]+\.(?:js|css))"/g)].map(match => match[1]));
const initial = assets.filter(asset => initialNames.has(asset.name));
if (initial.length === 0) fail('không đọc được tệp nào nạp ngay từ dist/index.html.');

const problems = [];
const check = (label, actual, limit) => {
  if (typeof limit !== 'number') return;
  if (actual > limit) problems.push(`${label}: ${actual} byte gzip vượt ngân sách ${limit} (thừa ${actual - limit}).`);
};

const initialTotal = initial.reduce((sum, asset) => sum + asset.gzip, 0);
const total = assets.reduce((sum, asset) => sum + asset.gzip, 0);
check('nạp ngay (initial)', initialTotal, budget.initial);
check('tổng mọi tệp (total)', total, budget.total);
for (const asset of assets) {
  check(`tệp ${asset.key}`, asset.gzip, budget.chunks?.[asset.key] ?? budget.chunk);
}

const kb = bytes => `${(bytes / 1024).toFixed(1)} KB`;
console.log(`bundle-size: nạp ngay ${kb(initialTotal)} gzip (ngân sách ${kb(budget.initial)}), tổng ${kb(total)} (ngân sách ${kb(budget.total)}), ${assets.length} tệp.`);
for (const asset of [...assets].sort((a, b) => b.gzip - a.gzip).slice(0, 5)) {
  const limit = budget.chunks?.[asset.key] ?? budget.chunk;
  console.log(`  ${asset.key.padEnd(34)} ${kb(asset.gzip).padStart(10)}  giới hạn ${kb(limit)}`);
}
if (problems.length > 0) {
  console.error('bundle-size: VƯỢT NGÂN SÁCH');
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('Nếu mức tăng là chủ ý, sửa scripts/bundle-budget.json cùng commit và ghi lý do trong mô tả.');
  process.exit(1);
}
console.log('bundle-size: đạt.');
