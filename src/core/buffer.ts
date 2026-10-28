// 셀 버퍼 연산. 행 우선 RGBA, 화소 (x, y)의 시작 위치는 (y*width + x)*4다.
// 히스토리·명령·내보내기가 이 함수들로 버퍼를 다룬다.
import type { BufferApi, PasteMode, PixelBuffer, RGBA, Rect } from './types';

function assertSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new RangeError(`버퍼 크기는 0 이상의 정수여야 합니다: ${width}×${height}`);
  }
}

function assertIntPoint(x: number, y: number, what: string): void {
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new RangeError(`${what} 좌표는 정수여야 합니다: (${x}, ${y})`);
  }
}

/** 정수가 아닌 좌표도 범위 밖으로 본다. 소수 좌표를 그대로 인덱스로 쓰면 다른 화소를 읽기 때문이다 */
function inBounds(buf: PixelBuffer, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < buf.width && y < buf.height;
}

function create(width: number, height: number): PixelBuffer {
  assertSize(width, height);
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function clone(src: PixelBuffer): PixelBuffer {
  return { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data) };
}

function get(buf: PixelBuffer, x: number, y: number): RGBA {
  if (!inBounds(buf, x, y)) return { r: 0, g: 0, b: 0, a: 0 };
  const i = (y * buf.width + x) * 4;
  const d = buf.data;
  return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] };
}

function set(buf: PixelBuffer, x: number, y: number, c: RGBA): boolean {
  if (!inBounds(buf, x, y)) return false;
  const i = (y * buf.width + x) * 4;
  const d = buf.data;
  d[i] = c.r;
  d[i + 1] = c.g;
  d[i + 2] = c.b;
  d[i + 3] = c.a;
  return true;
}

function equals(a: PixelBuffer, b: PixelBuffer): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  const da = a.data;
  const db = b.data;
  for (let i = 0; i < da.length; i++) {
    if (da[i] !== db[i]) return false;
  }
  return true;
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function hash(buf: PixelBuffer): string {
  let h = FNV_OFFSET;
  // 크기를 먼저 넣어 1×2와 2×1처럼 data가 같고 모양이 다른 버퍼를 구분한다
  for (const v of [buf.width, buf.height]) {
    for (let k = 0; k < 4; k++) {
      h ^= (v >>> (8 * k)) & 0xff;
      h = Math.imul(h, FNV_PRIME);
    }
  }
  const d = buf.data;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i];
    h = Math.imul(h, FNV_PRIME);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function isEmpty(buf: PixelBuffer): boolean {
  const d = buf.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 0) return false;
  }
  return true;
}

function clipRect(rect: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(rect.x, 0);
  const y0 = Math.max(rect.y, 0);
  const x1 = Math.min(rect.x + rect.w, width);
  const y1 = Math.min(rect.y + rect.h, height);
  // NaN이 섞이면 비교가 모두 false가 되어 null로 떨어진다
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (a === null) return b;
  if (b === null) return a;
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function crop(buf: PixelBuffer, rect: Rect): PixelBuffer {
  assertIntPoint(rect.x, rect.y, 'crop');
  const out = create(rect.w, rect.h);
  const inside = clipRect(rect, buf.width, buf.height);
  if (inside === null) return out;
  const rowBytes = inside.w * 4;
  for (let y = inside.y; y < inside.y + inside.h; y++) {
    const s = (y * buf.width + inside.x) * 4;
    const d = ((y - rect.y) * rect.w + (inside.x - rect.x)) * 4;
    out.data.set(buf.data.subarray(s, s + rowBytes), d);
  }
  return out;
}

function paste(dst: PixelBuffer, src: PixelBuffer, x: number, y: number, mode: PasteMode): Rect | null {
  assertIntPoint(x, y, 'paste');
  if (mode !== 'replace' && mode !== 'opaque-only') {
    throw new RangeError(`알 수 없는 paste 방식입니다: ${String(mode)}`);
  }
  const target = clipRect({ x, y, w: src.width, h: src.height }, dst.width, dst.height);
  if (target === null) return null;
  // 같은 메모리를 가리키는 버퍼끼리 복사하면 앞에서 쓴 행을 뒤에서 다시 읽게 되므로 원본을 먼저 떠 둔다
  const sd = src.data.buffer === dst.data.buffer ? src.data.slice() : src.data;
  const dd = dst.data;
  const sx0 = target.x - x;
  for (let row = 0; row < target.h; row++) {
    const sy = target.y - y + row;
    const s = (sy * src.width + sx0) * 4;
    const d = ((target.y + row) * dst.width + target.x) * 4;
    if (mode === 'replace') {
      dd.set(sd.subarray(s, s + target.w * 4), d);
      continue;
    }
    // opaque-only: 알파가 0보다 큰 화소를 섞지 않고 그대로 덮어쓴다(반투명 가장자리 얼룩 방지)
    for (let k = 0; k < target.w; k++) {
      const si = s + k * 4;
      if (sd[si + 3] === 0) continue;
      const di = d + k * 4;
      dd[di] = sd[si];
      dd[di + 1] = sd[si + 1];
      dd[di + 2] = sd[si + 2];
      dd[di + 3] = sd[si + 3];
    }
  }
  return target;
}

function clearRect(buf: PixelBuffer, rect: Rect): Rect | null {
  const target = clipRect(rect, buf.width, buf.height);
  if (target === null) return null;
  for (let y = target.y; y < target.y + target.h; y++) {
    const s = (y * buf.width + target.x) * 4;
    buf.data.fill(0, s, s + target.w * 4);
  }
  return target;
}

function diffRect(a: PixelBuffer, b: PixelBuffer): Rect | null {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`크기가 다른 버퍼는 비교할 수 없습니다: ${a.width}×${a.height}, ${b.width}×${b.height}`);
  }
  const da = a.data;
  const db = b.data;
  const w = a.width;
  let minX = w;
  let minY = -1;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < a.height; y++) {
    const row = y * w * 4;
    let first = -1;
    let last = -1;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (da[i] !== db[i] || da[i + 1] !== db[i + 1] || da[i + 2] !== db[i + 2] || da[i + 3] !== db[i + 3]) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    if (minY < 0) minY = y;
    maxY = y;
    if (first < minX) minX = first;
    if (last > maxX) maxX = last;
  }
  if (minY < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function scaleNearest(buf: PixelBuffer, scale: number): PixelBuffer {
  if (!Number.isInteger(scale) || scale < 1) {
    throw new RangeError(`확대 배율은 1 이상의 정수여야 합니다: ${scale}`);
  }
  const out = create(buf.width * scale, buf.height * scale);
  const sd = buf.data;
  const od = out.data;
  const outRow = out.width * 4;
  for (let y = 0; y < buf.height; y++) {
    // 원본 한 행을 가로로 늘린 첫 행을 만들고, 같은 행을 scale-1번 아래로 복사한다
    const first = y * scale * outRow;
    for (let x = 0; x < buf.width; x++) {
      const s = (y * buf.width + x) * 4;
      for (let k = 0; k < scale; k++) {
        const d = first + (x * scale + k) * 4;
        od[d] = sd[s];
        od[d + 1] = sd[s + 1];
        od[d + 2] = sd[s + 2];
        od[d + 3] = sd[s + 3];
      }
    }
    for (let k = 1; k < scale; k++) {
      od.copyWithin(first + k * outRow, first, first + outRow);
    }
  }
  return out;
}

export const bufferApi: BufferApi = {
  create,
  clone,
  get,
  set,
  equals,
  hash,
  isEmpty,
  crop,
  paste,
  clearRect,
  diffRect,
  unionRect,
  clipRect,
  scaleNearest,
};
