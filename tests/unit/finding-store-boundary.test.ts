import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const serverSrc = resolve(__dirname, '../../server/src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

/** Bỏ chú thích để câu giải thích nhắc tới `appState.findings` không bị tính là một chỗ đọc. */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/**
 * Các tệp được chạm thẳng vào `appState.findings`. `finding-store.ts` là đường vào đọc và thêm.
 * Các tệp còn lại là vòng đời của cả mảng: nạp lúc khởi động (`bootstrap.ts`), dựng và phục hồi bản
 * lưu (`persistence.ts`), sao lưu bổ sung khi khởi động (`startup-backfill.ts`), và nạp, làm tươi,
 * nhận bản đã gộp, hoàn lại khi hồ sơ nằm ở bảng riêng (`finding-storage.ts`, B5). B5 vẫn giữ cả
 * mảng trong bộ nhớ nên danh sách chưa co lại; thêm tên vào đây thì phải nói vì sao trong commit.
 */
const allowed = [
  'runtime/bootstrap.ts',
  'runtime/finding-storage.ts',
  'runtime/finding-store.ts',
  'runtime/persistence.ts',
  'runtime/startup-backfill.ts',
];

describe('ranh giới của kho hồ sơ', () => {
  it('chỉ vòng đời trạng thái và finding-store.ts được dùng appState.findings', () => {
    const offenders = sourceFiles(serverSrc)
      .filter(file => /\bappState\.findings\b/.test(withoutComments(readFileSync(file, 'utf8'))))
      .map(file => relative(serverSrc, file).split('\\').join('/'))
      .filter(file => !allowed.includes(file))
      .sort();
    // Route và hàm nghiệp vụ phải đọc hồ sơ qua `findingStore` (runtime/finding-store.ts).
    expect(offenders).toEqual([]);
  });

  it('mọi tệp trong danh sách được phép vẫn còn dùng appState.findings', () => {
    // Một tệp hết dùng thì phải rút khỏi danh sách, nếu không danh sách phình dần thành vô nghĩa.
    const stale = allowed.filter(file => !/\bappState\.findings\b/.test(withoutComments(readFileSync(join(serverSrc, file), 'utf8'))));
    expect(stale).toEqual([]);
  });
});
