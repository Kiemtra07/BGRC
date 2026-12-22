import fs from 'node:fs';
import path from 'node:path';

/**
 * Toàn bộ mã máy chủ do `app.ts` dựng lên: chính `app.ts` cùng các tệp route và runtime đã tách ra
 * khỏi nó. Các test kiểm tra "máy chủ còn có X" đọc nguồn qua hàm này, nên tách thêm route hay hàm
 * ra tệp mới không làm chúng vỡ chỉ vì X đổi chỗ.
 */
export function readServerSource(root = process.cwd()): string {
  const base = path.join(root, 'server', 'src');
  const files = [path.join(base, 'app.ts')];
  for (const dir of ['routes', 'runtime']) {
    const folder = path.join(base, dir);
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder).sort()) if (name.endsWith('.ts')) files.push(path.join(folder, name));
  }
  return files.map(file => fs.readFileSync(file, 'utf8')).join('\n');
}
