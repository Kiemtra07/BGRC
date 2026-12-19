import { describe, expect, it } from 'vitest';
import { QrTooLongError, encodeQr, formatBits, reedSolomonRemainder, versionBits } from '../../src/lib/qr-code';

/** Bảng log và mũ của GF(256) để kiểm byte sửa lỗi độc lập với bộ mã hóa. */
const EXP: number[] = [];
const LOG: number[] = [];
for (let value = 1, power = 0; power < 255; power += 1) {
  EXP[power] = value;
  LOG[value] = power;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[(LOG[a] + LOG[b]) % 255]);
/** Giá trị của đa thức (hệ số cao nhất đứng đầu) tại x. */
const evaluate = (codeword: readonly number[], x: number): number => codeword.reduce((acc, coefficient) => mul(acc, x) ^ coefficient, 0);

describe('bộ mã hóa mã QR', () => {
  it('byte sửa lỗi khớp ví dụ chuẩn "HELLO WORLD" phiên bản 1-M', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomonRemainder(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('dữ liệu cộng byte sửa lỗi là một từ mã hợp lệ: mọi nghiệm của đa thức sinh cho kết quả 0', () => {
    for (const degree of [10, 16, 18, 22, 24, 26]) {
      const data = Array.from({ length: 40 }, (_, index) => (index * 53 + degree) % 256);
      const codeword = [...data, ...reedSolomonRemainder(data, degree)];
      for (let root = 0; root < degree; root += 1) expect(evaluate(codeword, EXP[root]), `bậc ${degree}, nghiệm ${root}`).toBe(0);
    }
  });

  it('thông tin định dạng và phiên bản khớp bảng trong chuẩn', () => {
    expect(formatBits(0)).toBe(0b101010000010010);
    expect(formatBits(1)).toBe(0b101000100100101);
    expect(versionBits(7)).toBe(0x07c94);
    expect(versionBits(8)).toBe(0x085bc);
  });

  it('chọn phiên bản nhỏ nhất đủ chỗ và cho ma trận vuông đúng cỡ', () => {
    expect(encodeQr('A'.repeat(14))).toHaveLength(21);
    expect(encodeQr('A'.repeat(15))).toHaveLength(25);
    expect(encodeQr('A'.repeat(213))).toHaveLength(57);
  });

  it('ba mẫu định vị ở ba góc, mẫu thời gian ở hàng 6 và cột 6, ô tối cố định', () => {
    const matrix = encodeQr('https://example.vn/thiet-lap');
    const size = matrix.length;
    const finder = (top: number, left: number) => [0, 1, 2, 3, 4, 5, 6].map(dy => [0, 1, 2, 3, 4, 5, 6].map(dx => {
      const edge = dy === 0 || dy === 6 || dx === 0 || dx === 6;
      const core = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
      return matrix[top + dy][left + dx] === (edge || core);
    }).every(Boolean)).every(Boolean);
    expect(finder(0, 0)).toBe(true);
    expect(finder(0, size - 7)).toBe(true);
    expect(finder(size - 7, 0)).toBe(true);
    for (let index = 8; index < size - 8; index += 1) {
      expect(matrix[6][index], `hàng thời gian ${index}`).toBe(index % 2 === 0);
      expect(matrix[index][6], `cột thời gian ${index}`).toBe(index % 2 === 0);
    }
    expect(matrix[size - 8][8]).toBe(true);
  });

  it('thông tin định dạng ở hai nơi giống nhau và là một trong tám giá trị hợp lệ', () => {
    const matrix = encodeQr('otpauth://totp/Audit%20Monitoring:a?secret=JBSWY3DPEHPK3PXP');
    const size = matrix.length;
    const first: boolean[] = [
      ...[0, 1, 2, 3, 4, 5].map(index => matrix[index][8]), matrix[7][8], matrix[8][8], matrix[8][7],
      ...[5, 4, 3, 2, 1, 0].map(index => matrix[8][index]),
    ];
    const second: boolean[] = [
      ...Array.from({ length: 8 }, (_, index) => matrix[8][size - 1 - index]),
      ...Array.from({ length: 7 }, (_, index) => matrix[size - 7 + index][8]),
    ];
    const toNumber = (bits: boolean[]) => bits.reduce((acc, bit, index) => acc | ((bit ? 1 : 0) << index), 0);
    expect(toNumber(second)).toBe(toNumber(first));
    expect(Array.from({ length: 8 }, (_, mask) => formatBits(mask))).toContain(toNumber(first));
  });

  it('cùng nội dung luôn ra cùng ma trận, nội dung khác ra ma trận khác', () => {
    const text = 'otpauth://totp/x?secret=ABCDEFGH';
    expect(encodeQr(text)).toEqual(encodeQr(text));
    expect(encodeQr(`${text}2`)).not.toEqual(encodeQr(text));
  });

  it('mã hóa tiếng Việt theo UTF-8 nên tính độ dài theo byte', () => {
    expect(encodeQr('Đ'.repeat(7))).toHaveLength(21);
    expect(encodeQr('Đ'.repeat(8))).toHaveLength(25);
  });

  it('báo lỗi rõ khi nội dung vượt 213 byte, không cắt bớt', () => {
    expect(() => encodeQr('a'.repeat(214))).toThrow(QrTooLongError);
    expect(() => encodeQr('a'.repeat(214))).toThrow(/214 byte/);
  });
});
