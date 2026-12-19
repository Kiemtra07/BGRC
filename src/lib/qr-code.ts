/**
 * Bộ mã hóa mã QR (ISO 18004) viết riêng để màn thiết lập Authenticator có mã quét được mà không cần thêm gói.
 * Chỉ làm đúng phần cần: chế độ byte (UTF-8), mức sửa lỗi M, phiên bản 1 đến 10 (tối đa 213 byte).
 * Đường dẫn otpauth của hệ thống dài khoảng 150 đến 190 byte nên nằm gọn trong giới hạn này.
 */

export type QrMatrix = readonly (readonly boolean[])[];

export class QrTooLongError extends Error {
  constructor(public readonly bytes: number) {
    super(`Nội dung dài ${bytes} byte, vượt giới hạn ${MAX_BYTES} byte của bộ mã hóa.`);
    this.name = 'QrTooLongError';
  }
}

interface VersionSpec {
  /** Số byte sửa lỗi cho mỗi khối. */
  eccPerBlock: number;
  /** Số byte dữ liệu của từng khối, theo thứ tự các khối. */
  blocks: readonly number[];
  /** Tọa độ tâm các mẫu căn chỉnh. */
  alignment: readonly number[];
  /** Số bit thừa cuối chuỗi. */
  remainderBits: number;
}

const repeat = (count: number, value: number): number[] => Array.from({ length: count }, () => value);

/** Mức sửa lỗi M. Tổng byte dữ liệu mỗi phiên bản: 16, 28, 44, 64, 86, 108, 124, 154, 182, 216. */
const VERSIONS: Readonly<Record<number, VersionSpec>> = {
  1: { eccPerBlock: 10, blocks: [16], alignment: [], remainderBits: 0 },
  2: { eccPerBlock: 16, blocks: [28], alignment: [6, 18], remainderBits: 7 },
  3: { eccPerBlock: 26, blocks: [44], alignment: [6, 22], remainderBits: 7 },
  4: { eccPerBlock: 18, blocks: repeat(2, 32), alignment: [6, 26], remainderBits: 7 },
  5: { eccPerBlock: 24, blocks: repeat(2, 43), alignment: [6, 30], remainderBits: 7 },
  6: { eccPerBlock: 16, blocks: repeat(4, 27), alignment: [6, 34], remainderBits: 7 },
  7: { eccPerBlock: 18, blocks: repeat(4, 31), alignment: [6, 22, 38], remainderBits: 0 },
  8: { eccPerBlock: 22, blocks: [...repeat(2, 38), ...repeat(2, 39)], alignment: [6, 24, 42], remainderBits: 0 },
  9: { eccPerBlock: 22, blocks: [...repeat(3, 36), ...repeat(2, 37)], alignment: [6, 26, 46], remainderBits: 0 },
  10: { eccPerBlock: 26, blocks: [...repeat(4, 43), 44], alignment: [6, 28, 50], remainderBits: 0 },
};

const dataCapacity = (version: number): number => VERSIONS[version].blocks.reduce((sum, size) => sum + size, 0);
const lengthFieldBits = (version: number): number => (version < 10 ? 8 : 16);
/** Số byte nội dung tối đa của một phiên bản: trừ 4 bit chế độ và trường độ dài. */
const byteCapacity = (version: number): number => Math.floor((dataCapacity(version) * 8 - 4 - lengthFieldBits(version)) / 8);
const MAX_BYTES = byteCapacity(10);

// --- Số học trên GF(256) với đa thức 0x11D -----------------------------------------------------------

function gfMultiply(x: number, y: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((y >>> bit) & 1) * x;
  }
  return product & 0xff;
}

function reedSolomonDivisor(degree: number): number[] {
  const result = repeat(degree - 1, 0).concat([1]);
  let root = 1;
  for (let step = 0; step < degree; step += 1) {
    for (let index = 0; index < degree; index += 1) {
      result[index] = gfMultiply(result[index], root);
      if (index + 1 < degree) result[index] ^= result[index + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

/** Phần dư khi chia dữ liệu cho đa thức sinh: chính là các byte sửa lỗi. */
export function reedSolomonRemainder(data: readonly number[], degree: number): number[] {
  const divisor = reedSolomonDivisor(degree);
  const result = repeat(degree, 0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() as number);
    result.push(0);
    divisor.forEach((coefficient, index) => { result[index] ^= gfMultiply(coefficient, factor); });
  }
  return result;
}

// --- Dữ liệu và byte sửa lỗi -------------------------------------------------------------------------

function utf8(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

function buildDataCodewords(bytes: readonly number[], version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => { for (let bit = length - 1; bit >= 0; bit -= 1) bits.push((value >>> bit) & 1); };
  push(0b0100, 4);
  push(bytes.length, lengthFieldBits(version));
  for (const byte of bytes) push(byte, 8);
  const capacityBits = dataCapacity(version) * 8;
  push(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords: number[] = [];
  for (let index = 0; index < bits.length; index += 8) codewords.push(parseInt(bits.slice(index, index + 8).join(''), 2));
  for (let pad = 0xec; codewords.length < dataCapacity(version); pad ^= 0xec ^ 0x11) codewords.push(pad);
  return codewords;
}

/** Chia dữ liệu thành khối, tính byte sửa lỗi cho từng khối rồi xen kẽ theo cột như chuẩn quy định. */
function interleave(data: readonly number[], version: number): number[] {
  const { blocks, eccPerBlock } = VERSIONS[version];
  const dataBlocks: number[][] = [];
  let offset = 0;
  for (const size of blocks) { dataBlocks.push(data.slice(offset, offset + size)); offset += size; }
  const eccBlocks = dataBlocks.map(block => reedSolomonRemainder(block, eccPerBlock));
  const result: number[] = [];
  const longest = Math.max(...blocks);
  for (let column = 0; column < longest; column += 1) {
    for (const block of dataBlocks) if (column < block.length) result.push(block[column]);
  }
  for (let column = 0; column < eccPerBlock; column += 1) {
    for (const block of eccBlocks) result.push(block[column]);
  }
  return result;
}

// --- Ma trận ------------------------------------------------------------------------------------------

const bitOf = (value: number, index: number): boolean => ((value >>> index) & 1) !== 0;

/** 15 bit thông tin định dạng cho mức M và một mặt nạ: dữ liệu 5 bit, BCH(15,5), rồi XOR 0x5412. */
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask;
  let remainder = data;
  for (let step = 0; step < 10; step += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

/** 18 bit thông tin phiên bản (từ phiên bản 7): BCH(18,6). */
export function versionBits(version: number): number {
  let remainder = version;
  for (let step = 0; step < 12; step += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  return (version << 12) | remainder;
}

class Grid {
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];

  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => repeat(this.size, 0).map(() => false));
    this.isFunction = Array.from({ length: this.size }, () => repeat(this.size, 0).map(() => false));
    this.drawFunctionPatterns();
  }

  private setFunction(x: number, y: number, dark: boolean): void {
    this.modules[y][x] = dark;
    this.isFunction[y][x] = true;
  }

  private drawFunctionPatterns(): void {
    const { size } = this;
    for (let index = 0; index < size; index += 1) {
      this.setFunction(6, index, index % 2 === 0);
      this.setFunction(index, 6, index % 2 === 0);
    }
    this.drawFinder(3, 3);
    this.drawFinder(size - 4, 3);
    this.drawFinder(3, size - 4);
    const centers = VERSIONS[this.version].alignment;
    centers.forEach((cy, row) => centers.forEach((cx, column) => {
      const last = centers.length - 1;
      const overlapsFinder = (row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0);
      if (!overlapsFinder) this.drawAlignment(cx, cy);
    }));
    this.drawFormat(0);
    this.drawVersion();
  }

  private drawFinder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < this.size && y >= 0 && y < this.size) this.setFunction(x, y, distance !== 2 && distance !== 4);
      }
    }
  }

  private drawAlignment(cx: number, cy: number): void {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) this.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  drawFormat(mask: number): void {
    const bits = formatBits(mask);
    const { size } = this;
    for (let index = 0; index <= 5; index += 1) this.setFunction(8, index, bitOf(bits, index));
    this.setFunction(8, 7, bitOf(bits, 6));
    this.setFunction(8, 8, bitOf(bits, 7));
    this.setFunction(7, 8, bitOf(bits, 8));
    for (let index = 9; index < 15; index += 1) this.setFunction(14 - index, 8, bitOf(bits, index));
    for (let index = 0; index < 8; index += 1) this.setFunction(size - 1 - index, 8, bitOf(bits, index));
    for (let index = 8; index < 15; index += 1) this.setFunction(8, size - 15 + index, bitOf(bits, index));
    this.setFunction(8, size - 8, true);
  }

  private drawVersion(): void {
    if (this.version < 7) return;
    const bits = versionBits(this.version);
    for (let index = 0; index < 18; index += 1) {
      const dark = bitOf(bits, index);
      const a = this.size - 11 + (index % 3);
      const b = Math.floor(index / 3);
      this.setFunction(a, b, dark);
      this.setFunction(b, a, dark);
    }
  }

  /** Đặt các bit dữ liệu theo đường ngoằn ngoèo từ góc dưới phải, hai cột một lượt, bỏ qua cột thời gian. */
  drawCodewords(codewords: readonly number[]): void {
    let bitIndex = 0;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vertical = 0; vertical < this.size; vertical += 1) {
        for (let column = 0; column < 2; column += 1) {
          const x = right - column;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? this.size - 1 - vertical : vertical;
          if (!this.isFunction[y][x] && bitIndex < codewords.length * 8) {
            this.modules[y][x] = bitOf(codewords[bitIndex >>> 3], 7 - (bitIndex & 7));
            bitIndex += 1;
          }
        }
      }
    }
  }

  applyMask(mask: number): void {
    for (let y = 0; y < this.size; y += 1) {
      for (let x = 0; x < this.size; x += 1) {
        let invert: boolean;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          default: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (invert && !this.isFunction[y][x]) this.modules[y][x] = !this.modules[y][x];
      }
    }
  }

  /** Điểm phạt theo bốn luật của chuẩn; mặt nạ điểm thấp nhất dễ quét nhất. */
  penalty(): number {
    const { size, modules } = this;
    let score = 0;
    const scanLine = (read: (index: number) => boolean): void => {
      let run = 1;
      for (let index = 1; index < size; index += 1) {
        if (read(index) === read(index - 1)) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
      const text = Array.from({ length: size }, (_, index) => (read(index) ? '1' : '0')).join('');
      for (const pattern of ['10111010000', '00001011101']) {
        for (let at = text.indexOf(pattern); at !== -1; at = text.indexOf(pattern, at + 1)) score += 40;
      }
    };
    for (let y = 0; y < size; y += 1) scanLine(index => modules[y][index]);
    for (let x = 0; x < size; x += 1) scanLine(index => modules[index][x]);
    for (let y = 0; y < size - 1; y += 1) {
      for (let x = 0; x < size - 1; x += 1) {
        const color = modules[y][x];
        if (color === modules[y][x + 1] && color === modules[y + 1][x] && color === modules[y + 1][x + 1]) score += 3;
      }
    }
    const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
    const total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  }
}

/** Mã hóa một chuỗi thành ma trận ô tối/sáng. Ném QrTooLongError khi chuỗi quá dài. */
export function encodeQr(text: string): QrMatrix {
  const bytes = utf8(text);
  const version = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find(candidate => bytes.length <= byteCapacity(candidate));
  if (!version) throw new QrTooLongError(bytes.length);
  const codewords = interleave(buildDataCodewords(bytes, version), version);

  let best: Grid | undefined;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const grid = new Grid(version);
    grid.drawCodewords(codewords);
    grid.applyMask(mask);
    grid.drawFormat(mask);
    const score = grid.penalty();
    if (score < bestScore) { best = grid; bestScore = score; }
  }
  return (best as Grid).modules.map(row => [...row]);
}
