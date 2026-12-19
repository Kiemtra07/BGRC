import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from 'vitest';

const updating = process.env.UPDATE_GOLDEN === '1';

/** Tệp vàng là văn bản thuần: mỗi kịch bản bắt đầu bằng một dòng "## <mã> <tên>". */
function parse(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  let current: string | null = null;
  let lines: string[] = [];
  const flush = () => { if (current) sections.set(current, lines.join('\n')); };
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) { flush(); current = line.slice(3); lines = []; } else if (current) lines.push(line);
  }
  flush();
  return sections;
}

/** Mỗi tệp test mở một tệp vàng riêng, để thêm mảng kiểm tra mới không làm nhiễu diff của mảng cũ. */
export function openGolden(fileName: string, header: string) {
  const file = resolve(__dirname, fileName);
  const expected = existsSync(file) ? parse(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')) : new Map<string, string>();
  const produced = new Map<string, string>();

  return {
    expectGolden(id: string, lines: string[]): void {
      const actual = lines.join('\n').trimEnd();
      produced.set(id, actual);
      if (updating) return;
      expect(expected.has(id), `Thiếu kịch bản "${id}" trong ${fileName}. Chạy UPDATE_GOLDEN=1 nếu đây là kịch bản mới.`).toBe(true);
      expect(actual).toBe(expected.get(id)!.trimEnd());
    },
    /** Ghi lại tệp vàng khi UPDATE_GOLDEN=1; ngược lại báo kịch bản có trong tệp mà test không còn chạy. */
    finishGolden(): void {
      if (updating) {
        const body = [...produced].map(([id, text]) => `## ${id}\n${text}`).join('\n\n');
        writeFileSync(file, `${header}\n\n${body}\n`);
        return;
      }
      const stale = [...expected.keys()].filter(id => !produced.has(id));
      expect(stale, 'Kịch bản có trong tệp vàng nhưng không còn được chạy').toEqual([]);
    },
  };
}
