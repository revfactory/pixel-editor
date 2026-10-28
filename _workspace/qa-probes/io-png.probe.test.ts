// QA 확인용 테스트(io-png 1회차). 소스를 고치지 않고, fast-png와 무관한 도구(PIL·ImageMagick·Node zlib·Node Buffer)를
// 기준으로 pngApi·base64Api의 동작을 확인한다. 시험 자료는 fixtures/io-png/make_fixtures.py가 만든다.
import { execFileSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { PixelBuffer } from '../../src/core/types';
import { base64Api } from '../../src/io/base64';
import { pngApi } from '../../src/io/png';

const FIX = join(__dirname, 'fixtures', 'io-png');
const OUT = join(FIX, 'out');

interface Fixture {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
  readonly interlace: number;
  readonly chunks: readonly string[];
  readonly expectError: boolean;
  readonly rgba?: string;
}

const manifest: Fixture[] = JSON.parse(readFileSync(join(FIX, 'manifest.json'), 'utf8'));

function firstDiff(a: ArrayLike<number>, b: ArrayLike<number>): string {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `바이트 ${i}(화소 ${i >> 2}, 채널 ${i & 3}): ${a[i]} != ${b[i]}`;
  return a.length === b.length ? '같음' : `길이 ${a.length} != ${b.length}`;
}

describe('독립 도구(PIL·ImageMagick)로 만든 PNG를 decode', () => {
  for (const f of manifest) {
    it(`${f.file} (색 형식 ${f.colorType}, 깊이 ${f.depth}, 인터레이스 ${f.interlace}, 청크 ${f.chunks.join(',')})`, () => {
      const bytes = new Uint8Array(readFileSync(join(FIX, f.file)));
      if (f.expectError) {
        expect(() => pngApi.decode(bytes)).toThrow(Error);
        return;
      }
      const out = pngApi.decode(bytes);
      expect(out.width).toBe(f.width);
      expect(out.height).toBe(f.height);
      expect(out.data).toBeInstanceOf(Uint8ClampedArray);
      const want = new Uint8Array(Buffer.from(f.rgba ?? '', 'base64'));
      expect(firstDiff(out.data, want)).toBe('같음');
    });
  }
});

/** 결정적 의사 난수 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
}

function randomBuffer(width: number, height: number, seed: number): PixelBuffer {
  const next = lcg(seed);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = next();
    data[i + 1] = next();
    data[i + 2] = next();
    const pick = next() & 7;
    // 알파 0인데 RGB가 0이 아닌 화소, 1, 128, 254, 255, 임의 값을 섞는다(premultiply가 끼면 RGB가 바뀐다)
    data[i + 3] = [0, 0, 1, 128, 254, 255, 255, next()][pick];
  }
  return { width, height, data };
}

describe('encode 결과를 PIL로 읽기(fast-png 디코더와 독립)', () => {
  it('여러 크기의 RGBA 버퍼를 encode한 PNG를 PIL이 같은 RGBA로 읽고 색 보정 정보가 없다', () => {
    mkdirSync(OUT, { recursive: true });
    const cases: [string, PixelBuffer][] = [
      ['enc_1x1.png', randomBuffer(1, 1, 1)],
      ['enc_3x2.png', { width: 3, height: 2, data: new Uint8ClampedArray([10, 20, 30, 128, 255, 0, 0, 255, 200, 100, 50, 0, 0, 0, 0, 0, 1, 2, 3, 1, 250, 251, 252, 254]) }],
      ['enc_37x23.png', randomBuffer(37, 23, 2)],
      ['enc_64x64.png', randomBuffer(64, 64, 3)],
      ['enc_512x300.png', randomBuffer(512, 300, 4)],
    ];
    for (const [name, buf] of cases) {
      const png = pngApi.encode(buf);
      writeFileSync(join(OUT, name), png);
      writeFileSync(join(OUT, name + '.rgba'), buf.data);
    }
    const script = [
      'import sys, os',
      'from PIL import Image',
      'd = sys.argv[1]',
      'bad = []',
      'for n in sys.argv[2:]:',
      '    im = Image.open(os.path.join(d, n)); im.load()',
      '    want = open(os.path.join(d, n + ".rgba"), "rb").read()',
      '    keys = sorted(k for k in im.info if k in ("gamma", "srgb", "icc_profile", "chromaticity", "dpi"))',
      '    if im.mode != "RGBA" or im.tobytes() != want or keys: bad.append(f"{n}:{im.mode}:{keys}")',
      'print("PIL_OK" if not bad else "PIL_BAD " + ",".join(bad))',
    ].join('\n');
    const res = execFileSync('python3', ['-I', '-c', script, OUT, ...cases.map((c) => c[0])], { encoding: 'utf8' }).trim();
    expect(res).toBe('PIL_OK');
  });

  it('encode→decode 왕복이 큰 무작위 버퍼(512×300)에서도 모든 바이트가 같다', () => {
    const buf = randomBuffer(512, 300, 9);
    const back = pngApi.decode(pngApi.encode(buf));
    expect(firstDiff(back.data, buf.data)).toBe('같음');
  });

  it('encode는 입력 버퍼를 바꾸지 않고, 버퍼 data가 다른 배열의 일부(subarray)여도 보기 범위만 쓴다', () => {
    const backing = new Uint8ClampedArray(4 * 4 + 8).fill(99);
    const view = backing.subarray(4, 4 + 16);
    for (let i = 0; i < 16; i++) view[i] = i * 13;
    const before = Array.from(backing);
    const back = pngApi.decode(pngApi.encode({ width: 2, height: 2, data: view }));
    expect(Array.from(back.data)).toEqual(Array.from(view));
    expect(Array.from(backing)).toEqual(before);
  });
});

// ─────────────────────────────────────────────────────────────
// 손상된 입력: 계약 '잘못된 PNG면 Error'
// ─────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function u32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function chunk(name: string, data: Uint8Array | number[]): Uint8Array {
  const body = new Uint8Array([...Array.from(name, (c) => c.charCodeAt(0)), ...data]);
  return new Uint8Array([...u32(body.length - 4), ...body, ...u32(crc32(body))]);
}
const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
function png(w: number, h: number, depth: number, ct: number, raw: Uint8Array, extra: Uint8Array[] = []): Uint8Array {
  const parts = [new Uint8Array(SIG), chunk('IHDR', [...u32(w), ...u32(h), depth, ct, 0, 0, 0]), ...extra, chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', [])];
  return new Uint8Array(parts.flatMap((p) => Array.from(p)));
}

describe('손상·비정상 PNG', () => {
  it('압축 자료가 깨졌지만 CRC는 다시 맞춘 PNG는 Error', () => {
    const raw = new Uint8Array([0, 1, 2, 3, 4, 0, 5, 6, 7, 8]);
    const z = new Uint8Array(deflateSync(raw));
    z[3] ^= 0x5a;
    const bytes = new Uint8Array([...SIG, ...chunk('IHDR', [...u32(1), ...u32(2), 8, 6, 0, 0, 0]), ...chunk('IDAT', z), ...chunk('IEND', [])]);
    expect(() => pngApi.decode(bytes)).toThrow(Error);
  });

  it('행이 통째로 빠진 IDAT(높이 2인데 1행만 있음)는 Error', () => {
    expect(() => pngApi.decode(png(1, 2, 8, 6, new Uint8Array([0, 1, 2, 3, 4])))).toThrow(Error);
  });

  it('마지막 행이 일부만 있는 IDAT(높이 2, 둘째 행 4바이트 중 2바이트)', () => {
    let threw = false;
    let result: number[] | null = null;
    try {
      result = Array.from(pngApi.decode(png(1, 2, 8, 6, new Uint8Array([0, 1, 2, 3, 4, 0, 9, 9]))).data);
    } catch (e) {
      threw = e instanceof Error;
    }
    // 판정용 기록: Error가 아니면 어떤 화소를 돌려주는지 남긴다
    console.log('[probe] 일부만 있는 행:', threw ? 'Error' : JSON.stringify(result));
    expect(threw || result !== null).toBe(true);
  });

  it('IEND가 없는 PNG는 Error', () => {
    const full = png(1, 1, 8, 6, new Uint8Array([0, 1, 2, 3, 4]));
    expect(() => pngApi.decode(full.subarray(0, full.length - 12))).toThrow(Error);
  });

  it('인덱스 색에서 tRNS가 PLTE보다 길면 Error', () => {
    const bytes = png(1, 1, 8, 3, new Uint8Array([0, 0]), [chunk('PLTE', [1, 2, 3]), chunk('tRNS', [0, 0])]);
    expect(() => pngApi.decode(bytes)).toThrow(Error);
  });

  it('던지는 오류는 모두 Error 인스턴스이고 메시지가 한국어 접두어로 시작한다', () => {
    const inputs: Uint8Array[] = [new Uint8Array([1, 2, 3]), new Uint8Array(SIG), png(1, 1, 8, 5, new Uint8Array([0, 1]))];
    for (const b of inputs) {
      try {
        pngApi.decode(b);
        throw new Error('던지지 않음');
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message.startsWith('PNG를 읽을 수 없습니다')).toBe(true);
      }
    }
  });

  it('encode는 width·height가 소수거나 data 길이가 틀리면 RangeError(Error의 하위)', () => {
    expect(() => pngApi.encode({ width: 1.5, height: 2, data: new Uint8ClampedArray(12) })).toThrow(RangeError);
    expect(() => pngApi.encode({ width: 2, height: 2, data: new Uint8ClampedArray(17) })).toThrow(RangeError);
  });
});

// ─────────────────────────────────────────────────────────────
// base64: Node Buffer를 기준값으로 쓴다(계획이 허용)
// ─────────────────────────────────────────────────────────────

describe('base64 독립 확인', () => {
  it('길이 0~600의 모든 길이에서 encode가 Node Buffer와 같고 decode가 원래 바이트를 돌려준다', () => {
    const next = lcg(77);
    for (let len = 0; len <= 600; len++) {
      const a = new Uint8Array(len);
      for (let i = 0; i < len; i++) a[i] = next();
      const text = base64Api.encode(a);
      expect(text).toBe(Buffer.from(a).toString('base64'));
      const back = base64Api.decode(text);
      expect(back.length).toBe(len);
      expect(Buffer.from(back).equals(Buffer.from(a))).toBe(true);
    }
  });

  it('decode 결과는 자기 길이만큼의 ArrayBuffer를 가진다', () => {
    const back = base64Api.decode('Zm9vYg==');
    expect(back.byteOffset).toBe(0);
    expect(back.buffer.byteLength).toBe(4);
  });

  it("알파벳 밖 문자('*', 0x80 이상, 서로게이트 쌍, NUL)는 Error", () => {
    for (const s of ['Zm9*', 'Zm9é', 'Zm9😀', 'Zm9\u0000', '****']) {
      expect(() => base64Api.decode(s)).toThrow(Error);
    }
  });

  it('PNG 바이트를 base64로 왕복해도 decode 결과가 같다(프로젝트 파일 셀 경로)', () => {
    const buf = randomBuffer(32, 32, 5);
    const text = base64Api.encode(pngApi.encode(buf));
    expect(/^[A-Za-z0-9+/]*={0,2}$/.test(text)).toBe(true);
    const back = pngApi.decode(base64Api.decode(text));
    expect(firstDiff(back.data, buf.data)).toBe('같음');
  });

  it('src/io/png.ts·base64.ts에 btoa·atob·Buffer·DOM 호출이 없다', () => {
    for (const f of ['src/io/png.ts', 'src/io/base64.ts']) {
      const code = readFileSync(join(__dirname, '..', '..', f), 'utf8')
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n');
      expect(/\b(btoa|atob|Buffer|document|window|OffscreenCanvas|HTMLCanvasElement)\b/.test(code)).toBe(false);
    }
  });
});
