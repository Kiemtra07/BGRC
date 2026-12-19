import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const srcRoot = resolve(__dirname, '../../src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** Bỏ chú thích để câu giải thích "thay cho window.prompt" không bị tính là một lời gọi. */
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('hộp thoại gốc của trình duyệt', () => {
  it('giao diện không còn gọi window.confirm, window.alert hay window.prompt', () => {
    const offenders = sourceFiles(srcRoot).filter(file => /\bwindow\.(confirm|alert|prompt)\s*\(/.test(withoutComments(readFileSync(file, 'utf8'))));
    // window.prompt hiện mật khẩu thành chữ rõ và không cho thử lại, nên hỏi mật khẩu phải qua hộp thoại riêng (StepUpDialog).
    expect(offenders.map(file => file.slice(srcRoot.length + 1))).toEqual([]);
  });
});
