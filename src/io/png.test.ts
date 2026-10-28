import { deflateSync, inflateSync } from 'node:zlib';
import { encode as fastPngEncode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import type { PixelBuffer, RGBA } from '../core/types';
import { pngApi } from './png';

// ─────────────────────────────────────────────────────────────
// 시험 자료 도우미. 기대값은 손으로 적고, 구현과 같은 계산으로 만들지 않는다.
// ─────────────────────────────────────────────────────────────

type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  t: { r: 0, g: 0, b: 0, a: 0 },
  // 알파 0이지만 RGB가 0이 아닌 화소: premultiply를 거치면 RGB가 0으로 바뀐다
  z: { r: 200, g: 100, b: 50, a: 0 },
  k: { r: 8, g: 8, b: 8, a: 255 },
  c: { r: 8, g: 248, b: 248, a: 255 },
  h: { r: 10, g: 20, b: 30, a: 128 },
  q: { r: 255, g: 255, b: 255, a: 1 },
  '.': { r: 248, g: 248, b: 248, a: 255 },
};

/** 두 색 팔레트 시험용 범례 */
const MONO: Legend = {
  '#': { r: 8, g: 8, b: 8, a: 255 },
  '.': { r: 248, g: 248, b: 248, a: 255 },
};

function grid(rows: readonly string[], legend: Legend = LEGEND): PixelBuffer {
  const height = rows.length;
  const width = height > 0 ? rows[0].length : 0;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = legend[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      const i = (y * width + x) * 4;
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = c.a;
    }
  });
  return { width, height, data };
}

/** 범례 색과 RGBA가 정확히 같은 문자로 바꾼다. 범례에 없는 색은 '?' */
function toRows(buf: PixelBuffer, legend: Legend = LEGEND): string[] {
  const entries = Object.entries(legend);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit === undefined ? '?' : hit[0];
    }
    out.push(line);
  }
  return out;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function concat(parts: readonly (Uint8Array | readonly number[])[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function makeChunk(name: string, data: readonly number[] | Uint8Array): Uint8Array {
  const body = concat([Array.from(name, (ch) => ch.charCodeAt(0)), data]);
  return concat([u32(body.length - 4), body, u32(crc32(body))]);
}

interface HandPng {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
  readonly interlace?: number;
  /** 필터 바이트를 뺀 행 자료(비트 깊이 8 미만은 바이트로 묶은 값) */
  readonly rows: readonly (readonly number[])[];
  /** IDAT 앞에 넣을 청크(PLTE, tRNS 등) */
  readonly before?: readonly Uint8Array[];
  /** 첫 청크를 IHDR이 아닌 것으로 바꿀 때 */
  readonly omitIhdr?: boolean;
}

/** fast-png를 거치지 않고 PNG 바이트를 직접 만든다(fast-png 인코더가 만들 수 없는 형식 시험용) */
function handPng(spec: HandPng): Uint8Array {
  const ihdr = makeChunk('IHDR', [...u32(spec.width), ...u32(spec.height), spec.depth, spec.colorType, 0, 0, spec.interlace ?? 0]);
  const raw = concat(spec.rows.map((r) => [0, ...r]));
  const idat = makeChunk('IDAT', new Uint8Array(deflateSync(raw)));
  return concat([PNG_SIGNATURE, ...(spec.omitIhdr === true ? [] : [ihdr]), ...(spec.before ?? []), idat, makeChunk('IEND', [])]);
}

interface ParsedChunk {
  readonly name: string;
  readonly data: Uint8Array;
  readonly crcOk: boolean;
}

function readChunks(bytes: Uint8Array): ParsedChunk[] {
  const out: ParsedChunk[] = [];
  let o = 8;
  while (o < bytes.length) {
    const len = ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
    const name = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    const data = bytes.slice(o + 8, o + 8 + len);
    const stored = ((bytes[o + 8 + len] << 24) | (bytes[o + 9 + len] << 16) | (bytes[o + 10 + len] << 8) | bytes[o + 11 + len]) >>> 0;
    out.push({ name, data, crcOk: crc32(bytes.slice(o + 4, o + 8 + len)) === stored });
    o += 12 + len;
  }
  return out;
}

/** PNG 명세 9절의 필터를 되돌려 8비트 RGBA 행 자료를 얻는다(fast-png 디코더와 독립된 확인용) */
function unfilterRgba8(inflated: Uint8Array, width: number, height: number): number[] {
  const bpp = 4;
  const stride = width * bpp;
  const out: number[] = [];
  let prev = new Array<number>(stride).fill(0);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = inflated[start];
    const line = new Array<number>(stride).fill(0);
    for (let i = 0; i < stride; i++) {
      const x = inflated[start + 1 + i];
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v: number;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`알 수 없는 필터 ${filter}`);
      line[i] = v & 255;
    }
    out.push(...line);
    prev = line;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// encode
// ─────────────────────────────────────────────────────────────

describe('pngApi.encode', () => {
  it('(10,20,30,128) 반투명 화소를 포함한 3×2 버퍼를 encode→decode하면 data의 모든 바이트가 원본과 같다', () => {
    const original = [
      10, 20, 30, 128, /**/ 255, 0, 0, 255, /**/ 200, 100, 50, 0,
      0, 0, 0, 0, /*    */ 1, 2, 3, 1, /*    */ 250, 251, 252, 254,
    ];
    const buf: PixelBuffer = { width: 3, height: 2, data: new Uint8ClampedArray(original) };
    const back = pngApi.decode(pngApi.encode(buf));
    expect(back.width).toBe(3);
    expect(back.height).toBe(2);
    expect(back.data).toBeInstanceOf(Uint8ClampedArray);
    expect(Array.from(back.data)).toEqual([
      10, 20, 30, 128, 255, 0, 0, 255, 200, 100, 50, 0,
      0, 0, 0, 0, 1, 2, 3, 1, 250, 251, 252, 254,
    ]);
    // 원본 버퍼는 바뀌지 않는다
    expect(Array.from(buf.data)).toEqual(original);
  });

  it('encode 결과의 IHDR은 색 형식 6, 비트 깊이 8이고 청크 이름은 IHDR, IDAT, IEND뿐이다(gAMA·sRGB·iCCP·cHRM·tEXt 없음)', () => {
    const bytes = pngApi.encode(grid(['hck', 'tzq']));
    expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
    const chunks = readChunks(bytes);
    expect(chunks.map((c) => c.name)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks.every((c) => c.crcOk)).toBe(true);
    // 너비 3, 높이 2, 비트 깊이 8, 색 형식 6, 압축 0, 필터 0, 인터레이스 0
    expect(Array.from(chunks[0].data)).toEqual([0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
    for (const banned of ['gAMA', 'sRGB', 'iCCP', 'cHRM', 'tEXt', 'zTXt', 'iTXt', 'pHYs', 'PLTE', 'tRNS']) {
      expect(chunks.some((c) => c.name === banned)).toBe(false);
    }
  });

  it('IDAT을 zlib으로 풀고 필터를 되돌리면 원본 RGBA 바이트와 같다(fast-png 디코더 없이 확인)', () => {
    const buf = grid(['hck.', 'tzqk', 'cccc']);
    const bytes = pngApi.encode(buf);
    const idat = concat(readChunks(bytes).filter((c) => c.name === 'IDAT').map((c) => c.data));
    const raw = unfilterRgba8(new Uint8Array(inflateSync(idat)), 4, 3);
    expect(raw).toEqual([
      10, 20, 30, 128, 8, 248, 248, 255, 8, 8, 8, 255, 248, 248, 248, 255,
      0, 0, 0, 0, 200, 100, 50, 0, 255, 255, 255, 1, 8, 8, 8, 255,
      8, 248, 248, 255, 8, 248, 248, 255, 8, 248, 248, 255, 8, 248, 248, 255,
    ]);
  });

  it('1×1 문서도 encode→decode 왕복에서 화소가 같다', () => {
    for (const ch of ['t', 'z', 'h', 'k', 'q']) {
      const back = pngApi.decode(pngApi.encode(grid([ch])));
      expect(back.width).toBe(1);
      expect(back.height).toBe(1);
      expect(toRows(back)).toEqual([ch]);
    }
  });

  it('외곽선 스프라이트 격자를 encode→decode하면 같은 격자가 나온다', () => {
    const rows = [
      'ttcccctt',
      'tcckkcct',
      'cckhhkcc',
      'ckhzzhkc',
      'cckhhkcc',
      'tcckkcct',
      'ttcccctq',
    ];
    const back = pngApi.decode(pngApi.encode(grid(rows)));
    expect(toRows(back)).toEqual([
      'ttcccctt',
      'tcckkcct',
      'cckhhkcc',
      'ckhzzhkc',
      'cckhhkcc',
      'tcckkcct',
      'ttcccctq',
    ]);
  });

  it('결과 Uint8Array는 자기 길이만큼의 ArrayBuffer를 가진다(.buffer를 그대로 써도 남는 바이트가 없다)', () => {
    const bytes = pngApi.encode(grid(['kc', 'ct']));
    expect(bytes.byteOffset).toBe(0);
    expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
    expect(readChunks(new Uint8Array(bytes.buffer)).map((c) => c.name)).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('data 길이가 width×height×4와 다르거나 크기가 0이면 Error를 던진다', () => {
    expect(() => pngApi.encode({ width: 2, height: 2, data: new Uint8ClampedArray(15) })).toThrow(Error);
    expect(() => pngApi.encode({ width: 0, height: 1, data: new Uint8ClampedArray(0) })).toThrow(Error);
  });
});

// ─────────────────────────────────────────────────────────────
// decode: 색 형식 변환
// ─────────────────────────────────────────────────────────────

describe('pngApi.decode 색 형식', () => {
  it('fast-png로 만든 채널 3(RGB) PNG를 decode하면 모든 알파가 255다', () => {
    const png = fastPngEncode({
      width: 3,
      height: 2,
      channels: 3,
      depth: 8,
      data: new Uint8Array([10, 20, 30, 0, 0, 0, 255, 255, 255, 1, 2, 3, 128, 64, 32, 7, 8, 9]),
    });
    const out = pngApi.decode(png);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(Array.from(out.data)).toEqual([
      10, 20, 30, 255, 0, 0, 0, 255, 255, 255, 255, 255,
      1, 2, 3, 255, 128, 64, 32, 255, 7, 8, 9, 255,
    ]);
  });

  it('16비트 RGB PNG는 각 채널의 상위 8비트를 쓰고 알파는 255다', () => {
    const png = fastPngEncode({
      width: 2,
      height: 1,
      channels: 3,
      depth: 16,
      data: new Uint16Array([0x1234, 0xabcd, 0x00ff, 0xff00, 0x0001, 0xffff]),
    });
    expect(Array.from(pngApi.decode(png).data)).toEqual([0x12, 0xab, 0x00, 255, 0xff, 0x00, 0xff, 255]);
  });

  it('16비트 RGBA PNG는 알파까지 상위 8비트를 쓴다', () => {
    const png = fastPngEncode({
      width: 2,
      height: 1,
      channels: 4,
      depth: 16,
      data: new Uint16Array([0x0a00, 0x14ff, 0x1e80, 0x80ff, 0xffff, 0x0000, 0x0101, 0x00ff]),
    });
    expect(Array.from(pngApi.decode(png).data)).toEqual([10, 20, 30, 128, 255, 0, 1, 0]);
  });

  it('RGB PNG에 tRNS 색 키가 있으면 그 색과 같은 화소만 알파 0이다', () => {
    const png = handPng({
      width: 3,
      height: 1,
      depth: 8,
      colorType: 2,
      rows: [[10, 20, 30, 40, 50, 60, 10, 20, 31]],
      before: [makeChunk('tRNS', [0, 10, 0, 20, 0, 30])],
    });
    expect(Array.from(pngApi.decode(png).data)).toEqual([10, 20, 30, 0, 40, 50, 60, 255, 10, 20, 31, 255]);
  });

  it('RGB PNG의 추천 팔레트(PLTE)는 무시하고 RGB 값을 그대로 쓴다', () => {
    const png = handPng({
      width: 2,
      height: 1,
      depth: 8,
      colorType: 2,
      rows: [[1, 2, 3, 4, 5, 6]],
      before: [makeChunk('PLTE', [9, 9, 9])],
    });
    expect(Array.from(pngApi.decode(png).data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  it('회색(채널 1) PNG를 decode하면 R=G=B=원래 값이고 알파가 255다', () => {
    const png = fastPngEncode({ width: 4, height: 1, channels: 1, depth: 8, data: new Uint8Array([0, 1, 128, 255]) });
    expect(Array.from(pngApi.decode(png).data)).toEqual([
      0, 0, 0, 255, 1, 1, 1, 255, 128, 128, 128, 255, 255, 255, 255, 255,
    ]);
  });

  it('회색 1·2·4비트 PNG는 0~255로 늘린 값을 R=G=B에 쓰고 행 끝 남는 비트는 무시한다', () => {
    // 2비트 5×2: 0,1,2,3,0 / 3,3,0,1,2 → 0b00011011 0b00000000 / 0b11110001 0b10000000
    const d2 = fastPngEncode({ width: 5, height: 2, channels: 1, depth: 2, data: new Uint8Array([0x1b, 0x00, 0xf1, 0x80]) });
    const g2 = pngApi.decode(d2);
    expect(g2.width).toBe(5);
    expect(g2.height).toBe(2);
    expect(Array.from(g2.data)).toEqual([
      0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255, 255, 255, 255, 255, 0, 0, 0, 255,
      255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255,
    ]);
    // 1비트 3×2: 1,0,1 / 0,1,1 → 0b10100000 / 0b01100000
    const d1 = fastPngEncode({ width: 3, height: 2, channels: 1, depth: 1, data: new Uint8Array([0xa0, 0x60]) });
    expect(Array.from(pngApi.decode(d1).data)).toEqual([
      255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
      0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    ]);
    // 4비트 3×1: 0,15,8 → 0x0f 0x80. 8 × 17 = 136
    const d4 = fastPngEncode({ width: 3, height: 1, channels: 1, depth: 4, data: new Uint8Array([0x0f, 0x80]) });
    expect(Array.from(pngApi.decode(d4).data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 136, 136, 136, 255]);
  });

  it('회색 16비트 PNG는 상위 8비트를 R=G=B에 쓴다', () => {
    const png = fastPngEncode({ width: 4, height: 1, channels: 1, depth: 16, data: new Uint16Array([0x0000, 0x7fff, 0x8000, 0xffff]) });
    expect(Array.from(pngApi.decode(png).data)).toEqual([0, 0, 0, 255, 127, 127, 127, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
  });

  it('회색+알파(채널 2) PNG는 R=G=B=회색 값, A=알파 값이다', () => {
    const png = fastPngEncode({ width: 3, height: 1, channels: 2, depth: 8, data: new Uint8Array([50, 0, 60, 128, 70, 255]) });
    expect(Array.from(pngApi.decode(png).data)).toEqual([50, 50, 50, 0, 60, 60, 60, 128, 70, 70, 70, 255]);
  });

  it('회색 PNG에 tRNS 값이 있으면 원래 표본 값이 같은 화소만 알파 0이다(8비트·2비트)', () => {
    const g8 = handPng({ width: 3, height: 1, depth: 8, colorType: 0, rows: [[0, 7, 255]], before: [makeChunk('tRNS', [0, 7])] });
    expect(Array.from(pngApi.decode(g8).data)).toEqual([0, 0, 0, 255, 7, 7, 7, 0, 255, 255, 255, 255]);
    // 2비트 값 0,1,2,1 → 0b00011001, 투명 키 1(늘리기 전 값)
    const g2 = handPng({ width: 4, height: 1, depth: 2, colorType: 0, rows: [[0x19]], before: [makeChunk('tRNS', [0, 1])] });
    expect(Array.from(pngApi.decode(g2).data)).toEqual([0, 0, 0, 255, 85, 85, 85, 0, 170, 170, 170, 255, 85, 85, 85, 0]);
  });

  it('인덱스 색 8비트 PNG는 palette와 transparency 표로 RGBA를 만든다', () => {
    const png = fastPngEncode({
      width: 4,
      height: 2,
      channels: 1,
      depth: 8,
      // fast-png 인코더는 알파가 255가 아닌 항목만 tRNS에 쓰므로 투명 항목을 앞에 둔다
      palette: [
        [0, 0, 0, 0],
        [10, 20, 30, 128],
        [200, 100, 50, 255],
        [255, 255, 255, 255],
      ],
      data: new Uint8Array([3, 2, 1, 0, 0, 1, 2, 3]),
    });
    expect(readChunks(png).map((c) => c.name)).toEqual(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
    expect(Array.from(pngApi.decode(png).data)).toEqual([
      255, 255, 255, 255, 200, 100, 50, 255, 10, 20, 30, 128, 0, 0, 0, 0,
      0, 0, 0, 0, 10, 20, 30, 128, 200, 100, 50, 255, 255, 255, 255, 255,
    ]);
  });

  it('인덱스 색 2비트 PNG에서 tRNS가 팔레트보다 짧으면 나머지 항목은 알파 255다', () => {
    // 값 2,1,0,1,2 → 0b10010001 0b10000000
    const png = handPng({
      width: 5,
      height: 1,
      depth: 2,
      colorType: 3,
      rows: [[0x91, 0x80]],
      before: [makeChunk('PLTE', [255, 0, 0, 0, 255, 0, 0, 0, 255]), makeChunk('tRNS', [0])],
    });
    expect(Array.from(pngApi.decode(png).data)).toEqual([
      0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 255, 255,
    ]);
  });

  it('인덱스 색 1비트 PNG에서 너비가 8의 배수가 아니어도 행마다 바이트 경계에서 다시 읽는다', () => {
    // 1=밝은 색('.'), 0=어두운 색('#'). 행0: 1000000110 → 0x81 0x80, 행1: 0101010101 → 0x55 0x40
    const png = handPng({
      width: 10,
      height: 2,
      depth: 1,
      colorType: 3,
      rows: [
        [0x81, 0x80],
        [0x55, 0x40],
      ],
      before: [makeChunk('PLTE', [8, 8, 8, 248, 248, 248])],
    });
    expect(toRows(pngApi.decode(png), MONO)).toEqual(['.######..#', '#.#.#.#.#.']);
  });

  it('인터레이스(Adam7) 8비트 RGBA PNG도 같은 화소로 읽는다', () => {
    const src = grid([
      'ttcccctttc',
      'tcckkccttk',
      'cckhhkccth',
      'ckhzzhkczq',
      'cckhhkccqt',
      'tcckkcctkc',
      'ttcccctqhz',
      'kkkkkkkkkk',
      'hzqtc.kkhz',
    ]);
    const png = fastPngEncode({ width: src.width, height: src.height, channels: 4, depth: 8, data: src.data }, { interlace: 'Adam7' });
    expect(readChunks(png)[0].data[12]).toBe(1);
    expect(toRows(pngApi.decode(png))).toEqual([
      'ttcccctttc',
      'tcckkccttk',
      'cckhhkccth',
      'ckhzzhkczq',
      'cckhhkccqt',
      'tcckkcctkc',
      'ttcccctqhz',
      'kkkkkkkkkk',
      'hzqtc.kkhz',
    ]);
  });

  it('다른 배열 일부를 가리키는 Uint8Array(subarray)도 읽는다', () => {
    const png = pngApi.encode(grid(['hc', 'zt']));
    const backing = new Uint8Array(png.length + 10).fill(77);
    backing.set(png, 5);
    expect(toRows(pngApi.decode(backing.subarray(5, 5 + png.length)))).toEqual(['hc', 'zt']);
  });
});

// ─────────────────────────────────────────────────────────────
// decode: 잘못된 입력
// ─────────────────────────────────────────────────────────────

describe('pngApi.decode 오류', () => {
  const valid = (): Uint8Array => pngApi.encode(grid(['hck', 'tzq']));

  it('PNG가 아닌 바이트를 decode하면 Error를 던진다', () => {
    expect(() => pngApi.decode(new Uint8Array([]))).toThrow(Error);
    expect(() => pngApi.decode(new TextEncoder().encode('this is plain text, definitely not a PNG image file'))).toThrow(Error);
    const jpegLike = new Uint8Array(64);
    jpegLike.set([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0]);
    expect(() => pngApi.decode(jpegLike)).toThrow(Error);
    // 서명만 있고 나머지는 쓰레기
    expect(() => pngApi.decode(concat([PNG_SIGNATURE, new Uint8Array(40).fill(0xaa)]))).toThrow(Error);
  });

  it('PNG가 중간에서 잘렸으면 Error를 던진다', () => {
    const bytes = valid();
    expect(() => pngApi.decode(bytes.subarray(0, bytes.length - 12))).toThrow(Error);
    expect(() => pngApi.decode(bytes.subarray(0, 40))).toThrow(Error);
    expect(() => pngApi.decode(bytes.subarray(0, 20))).toThrow(Error);
  });

  it('IDAT 바이트 하나가 바뀌어 CRC가 맞지 않으면 Error를 던진다', () => {
    const bytes = valid().slice();
    // 서명 8 + IHDR 25 + IDAT 길이·이름 8 다음의 세 번째 자료 바이트를 바꾼다
    bytes[8 + 25 + 8 + 2] ^= 0xff;
    expect(() => pngApi.decode(bytes)).toThrow(Error);
  });

  it('자료는 그대로이고 저장된 CRC 값만 틀려도 Error를 던진다', () => {
    // IHDR의 CRC는 32번 바이트에서 끝난다. 압축 해제는 성공하므로 CRC 검사만 이 손상을 잡는다
    const ihdrCrc = valid().slice();
    ihdrCrc[32] ^= 0x01;
    expect(() => pngApi.decode(ihdrCrc)).toThrow(Error);
    // IEND 바로 앞 4바이트가 IDAT의 CRC다
    const idatCrc = valid().slice();
    idatCrc[idatCrc.length - 12 - 1] ^= 0x01;
    expect(() => pngApi.decode(idatCrc)).toThrow(Error);
  });

  it('첫 청크가 IHDR이 아니면 Error를 던진다', () => {
    const png = handPng({ width: 1, height: 1, depth: 8, colorType: 6, rows: [[1, 2, 3, 4]], omitIhdr: true });
    expect(() => pngApi.decode(png)).toThrow(Error);
  });

  it('색 형식과 비트 깊이 조합이 명세에 없거나 크기가 0이면 Error를 던진다', () => {
    // RGB 4비트
    expect(() => pngApi.decode(handPng({ width: 1, height: 1, depth: 4, colorType: 2, rows: [[0x12, 0x30]] }))).toThrow(Error);
    // 색 형식 5
    expect(() => pngApi.decode(handPng({ width: 1, height: 1, depth: 8, colorType: 5, rows: [[1]] }))).toThrow(Error);
    // 너비 0
    expect(() => pngApi.decode(handPng({ width: 0, height: 1, depth: 8, colorType: 6, rows: [[]] }))).toThrow(Error);
  });

  it('인덱스 색 PNG의 색 번호가 팔레트 범위를 넘거나 PLTE가 없으면 Error를 던진다', () => {
    const outOfRange = handPng({
      width: 2,
      height: 1,
      depth: 8,
      colorType: 3,
      rows: [[0, 5]],
      before: [makeChunk('PLTE', [1, 2, 3, 4, 5, 6])],
    });
    expect(() => pngApi.decode(outOfRange)).toThrow(Error);
    const noPalette = handPng({ width: 2, height: 1, depth: 8, colorType: 3, rows: [[0, 0]] });
    expect(() => pngApi.decode(noPalette)).toThrow(Error);
  });

  it('비트 깊이 8 미만 인터레이스 PNG는 틀린 화소 대신 Error를 던진다', () => {
    const png = handPng({ width: 4, height: 1, depth: 1, colorType: 0, interlace: 1, rows: [[0x80]] });
    expect(() => pngApi.decode(png)).toThrow(Error);
  });
});
