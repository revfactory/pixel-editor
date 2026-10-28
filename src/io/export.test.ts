import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { compositeApi } from '../core/composite';
import { documentApi } from '../core/document';
import { DEFAULT_PALETTE } from '../core/types';
import type { Cel, Frame, FrameId, Layer, PixelBuffer, PixelDocument, RGBA, Tag } from '../core/types';
import { exportApi } from './export';
import { pngApi } from './png';
import type { AsepriteSheetJson, SpriteSheetOptions } from './types';

// ─────────────────────────────────────────────────────────────
// 시험 자료 도우미. 기대값은 손으로 적은 격자·숫자이고, 구현과 같은 계산으로 만들지 않는다.
// ─────────────────────────────────────────────────────────────

type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  k: { r: 8, g: 8, b: 8, a: 255 },
  c: { r: 8, g: 248, b: 248, a: 255 },
  m: { r: 248, g: 8, b: 248, a: 255 },
  // 반투명 화소: 캔버스 premultiply를 거치면 RGB가 바뀐다
  h: { r: 10, g: 20, b: 30, a: 128 },
  // 프레임 구분용 표식 색
  '1': { r: 255, g: 0, b: 0, a: 255 },
  '2': { r: 0, g: 255, b: 0, a: 255 },
  '3': { r: 0, g: 0, b: 255, a: 255 },
  '4': { r: 255, g: 255, b: 0, a: 255 },
  '5': { r: 255, g: 0, b: 255, a: 255 },
  '6': { r: 128, g: 64, b: 32, a: 255 },
  '7': { r: 32, g: 64, b: 128, a: 255 },
};

const MARKERS: readonly RGBA[] = ['1', '2', '3', '4', '5', '6', '7'].map((k) => LEGEND[k]);

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = height > 0 ? rows[0].length : 0;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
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
function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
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

interface LayerSpec {
  readonly name?: string;
  readonly visible?: boolean;
  readonly opacity?: number;
  /** 프레임 순서대로 ASCII 격자. 빠진 프레임은 투명 셀 */
  readonly cels?: readonly (readonly string[])[];
}

interface DocSpec {
  readonly name?: string;
  readonly width: number;
  readonly height: number;
  readonly frames?: number;
  readonly durations?: readonly number[];
  readonly layers?: readonly LayerSpec[];
  readonly tags?: readonly Tag[];
}

/** 시험용 문서. 명령 모듈 없이 셀을 직접 채우고, 불변 조건을 지키는지 validate로 확인한다 */
function makeDoc(spec: DocSpec): PixelDocument {
  const frameCount = spec.frames ?? 1;
  const frames: Frame[] = [];
  for (let i = 0; i < frameCount; i++) {
    frames.push({ id: `f${i + 1}`, duration: spec.durations?.[i] ?? 100 });
  }
  const layers: Layer[] = (spec.layers ?? [{}]).map((ls, li) => {
    const cels = new Map<FrameId, Cel>();
    frames.forEach((f, fi) => {
      const rows = ls.cels?.[fi];
      const cel = rows === undefined ? bufferApi.create(spec.width, spec.height) : grid(rows);
      if (cel.width !== spec.width || cel.height !== spec.height) throw new Error('셀 격자 크기가 문서 크기와 다르다');
      cels.set(f.id, cel);
    });
    return {
      id: `l${li + 1}`,
      name: ls.name ?? `레이어 ${li + 1}`,
      visible: ls.visible ?? true,
      opacity: ls.opacity ?? 1,
      cels,
    };
  });
  const doc: PixelDocument = {
    name: spec.name ?? 'hero',
    width: spec.width,
    height: spec.height,
    palette: DEFAULT_PALETTE.map((c) => ({ ...c })),
    layers,
    frames,
    tags: (spec.tags ?? []).map((t) => ({ ...t })),
  };
  expect(documentApi.validate(doc)).toEqual([]);
  return doc;
}

/** 프레임 i의 (min(i,w-1), min(i,h-1))에 표식 색 하나를 찍은 한 레이어 문서 */
function markerDoc(width: number, height: number, frames: number, durations?: readonly number[]): PixelDocument {
  const doc = makeDoc({ width, height, frames, durations });
  for (let i = 0; i < frames; i++) {
    const cel = documentApi.celAt(doc, 0, i);
    bufferApi.set(cel, Math.min(i, width - 1), Math.min(i, height - 1), MARKERS[i % MARKERS.length]);
  }
  return doc;
}

function readU32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

/** 디코더를 거치지 않고 IHDR에서 직접 읽은 크기·형식 */
function ihdr(bytes: Uint8Array): { width: number; height: number; depth: number; colorType: number } {
  return { width: readU32(bytes, 16), height: readU32(bytes, 20), depth: bytes[24], colorType: bytes[25] };
}

function chunkNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const len = readU32(bytes, at);
    names.push(String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]));
    at += 12 + len;
  }
  return names;
}

function opaqueCount(buf: PixelBuffer): number {
  let n = 0;
  for (let i = 3; i < buf.data.length; i += 4) if (buf.data[i] !== 0) n++;
  return n;
}

const H1: SpriteSheetOptions = { scale: 1, layout: { kind: 'horizontal' }, padding: 0 };

// ─────────────────────────────────────────────────────────────
// 가로 한 줄 시트
// ─────────────────────────────────────────────────────────────

describe('exportApi.sheet 가로 한 줄', () => {
  it('32×32, 6프레임 문서를 horizontal·scale 1로 내보내면 PNG를 decode한 크기가 192×32이고 JSON meta.size가 {w:192,h:32}, frames 6개의 frame.x가 0,32,64,96,128,160, duration이 모두 100이다', () => {
    const doc = markerDoc(32, 32, 6);
    const sheet = exportApi.sheet(doc, H1);
    const decoded = pngApi.decode(sheet.png.bytes);

    expect([decoded.width, decoded.height]).toEqual([192, 32]);
    expect(ihdr(sheet.png.bytes)).toEqual({ width: 192, height: 32, depth: 8, colorType: 6 });
    expect(sheet.data.meta.size).toEqual({ w: 192, h: 32 });
    expect(sheet.data.frames).toHaveLength(6);
    expect(sheet.data.frames.map((f) => f.frame.x)).toEqual([0, 32, 64, 96, 128, 160]);
    expect(sheet.data.frames.map((f) => f.frame.y)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(sheet.data.frames.map((f) => [f.frame.w, f.frame.h])).toEqual([
      [32, 32],
      [32, 32],
      [32, 32],
      [32, 32],
      [32, 32],
      [32, 32],
    ]);
    expect(sheet.data.frames.map((f) => f.duration)).toEqual([100, 100, 100, 100, 100, 100]);

    // 프레임 i의 표식 (i,i)가 i번째 칸에 놓였는지: 시트 좌표 (32i+i, i)
    const expectedMarkers: readonly [number, number, string][] = [
      [0, 0, '1'],
      [33, 1, '2'],
      [66, 2, '3'],
      [99, 3, '4'],
      [132, 4, '5'],
      [165, 5, '6'],
    ];
    for (const [x, y, key] of expectedMarkers) {
      expect(bufferApi.get(decoded, x, y)).toEqual(LEGEND[key]);
    }
    expect(opaqueCount(decoded)).toBe(6);
  });

  it('duration은 프레임마다 설정한 시간(ms)과 같다', () => {
    const doc = markerDoc(4, 4, 4, [100, 80, 120, 65535]);
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.data.frames.map((f) => f.duration)).toEqual([100, 80, 120, 65535]);
  });

  it('scale 2면 PNG가 384×64이고 frame 좌표와 크기가 2배이며 meta.scale이 \'2\', 파일 이름에 \'@2x\'가 들어간다', () => {
    const doc = markerDoc(32, 32, 6);
    const sheet = exportApi.sheet(doc, { scale: 2, layout: { kind: 'horizontal' }, padding: 0 });
    const decoded = pngApi.decode(sheet.png.bytes);

    expect([decoded.width, decoded.height]).toEqual([384, 64]);
    expect(sheet.data.meta.size).toEqual({ w: 384, h: 64 });
    expect(sheet.data.frames.map((f) => f.frame)).toEqual([
      { x: 0, y: 0, w: 64, h: 64 },
      { x: 64, y: 0, w: 64, h: 64 },
      { x: 128, y: 0, w: 64, h: 64 },
      { x: 192, y: 0, w: 64, h: 64 },
      { x: 256, y: 0, w: 64, h: 64 },
      { x: 320, y: 0, w: 64, h: 64 },
    ]);
    for (const f of sheet.data.frames) {
      expect(f.sourceSize).toEqual({ w: 64, h: 64 });
      expect(f.spriteSourceSize).toEqual({ x: 0, y: 0, w: 64, h: 64 });
    }
    expect(sheet.data.meta.scale).toBe('2');
    expect(sheet.png.filename).toBe('hero-sheet@2x.png');
    expect(sheet.json.filename).toBe('hero-sheet@2x.json');
    expect(sheet.data.meta.image).toBe('hero-sheet@2x.png');
    expect(exportApi.png(doc, { scale: 2, frameIndex: 0 }).filename).toBe('hero@2x.png');

    // 프레임 2의 표식 (2,2)는 2배 확대 후 시트 (128+4..128+5, 4..5) 네 화소가 된다
    for (const [x, y] of [
      [132, 4],
      [133, 4],
      [132, 5],
      [133, 5],
    ]) {
      expect(bufferApi.get(decoded, x, y)).toEqual(LEGEND['3']);
    }
    expect(opaqueCount(decoded)).toBe(24);
  });

  it('scale 2·padding 1 가로 시트는 각 프레임을 최근접 2배로 놓고 간격 열을 투명으로 둔다', () => {
    const doc = makeDoc({
      width: 2,
      height: 2,
      frames: 2,
      layers: [{ cels: [['kc', '.k'], ['m.', 'cm']] }],
    });
    const sheet = exportApi.sheet(doc, { scale: 2, layout: { kind: 'horizontal' }, padding: 1 });
    expect(toRows(pngApi.decode(sheet.png.bytes))).toEqual([
      'kkcc.mm..',
      'kkcc.mm..',
      '..kk.ccmm',
      '..kk.ccmm',
    ]);
    expect(sheet.data.frames.map((f) => f.frame)).toEqual([
      { x: 0, y: 0, w: 4, h: 4 },
      { x: 5, y: 0, w: 4, h: 4 },
    ]);
    expect(sheet.data.meta.size).toEqual({ w: 9, h: 4 });
  });
});

// ─────────────────────────────────────────────────────────────
// 격자 시트
// ─────────────────────────────────────────────────────────────

describe('exportApi.sheet 격자', () => {
  it('grid columns 4, padding 1, 6프레임이면 PNG가 131×65이고 5번 프레임(0부터) 좌표가 (33,33)이다', () => {
    const doc = markerDoc(32, 32, 6);
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'grid', columns: 4 }, padding: 1 });
    const decoded = pngApi.decode(sheet.png.bytes);

    expect([decoded.width, decoded.height]).toEqual([131, 65]);
    expect(sheet.data.meta.size).toEqual({ w: 131, h: 65 });
    expect(sheet.data.frames[5].frame).toEqual({ x: 33, y: 33, w: 32, h: 32 });
    expect(sheet.data.frames.map((f) => [f.frame.x, f.frame.y])).toEqual([
      [0, 0],
      [33, 0],
      [66, 0],
      [99, 0],
      [0, 33],
      [33, 33],
    ]);
    // 5번 프레임 표식 (5,5)는 시트 (38,38)
    expect(bufferApi.get(decoded, 38, 38)).toEqual(LEGEND['6']);
  });

  it('격자 배치는 행 우선으로 놓고 간격과 빈 칸은 투명이다(1×1 문서 6프레임, 4열, 간격 1)', () => {
    const doc = markerDoc(1, 1, 6);
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'grid', columns: 4 }, padding: 1 });
    expect(toRows(pngApi.decode(sheet.png.bytes))).toEqual([
      '1.2.3.4',
      '.......',
      '5.6....',
    ]);
  });

  it('격자 배치에 배율과 간격을 함께 주면 간격은 배율과 무관한 PNG 화소 수다(1×1 문서 3프레임, 2열, 배율 2, 간격 2)', () => {
    const doc = markerDoc(1, 1, 3);
    const sheet = exportApi.sheet(doc, { scale: 2, layout: { kind: 'grid', columns: 2 }, padding: 2 });
    expect(toRows(pngApi.decode(sheet.png.bytes))).toEqual([
      '11..22',
      '11..22',
      '......',
      '......',
      '33....',
      '33....',
    ]);
    expect(sheet.data.frames.map((f) => f.frame)).toEqual([
      { x: 0, y: 0, w: 2, h: 2 },
      { x: 4, y: 0, w: 2, h: 2 },
      { x: 0, y: 4, w: 2, h: 2 },
    ]);
  });

  it('정사각형이 아닌 5×3 문서 3프레임을 2열·간격 1로 놓으면 11×7이고 좌표는 (0,0),(6,0),(0,4)다', () => {
    const doc = markerDoc(5, 3, 3);
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'grid', columns: 2 }, padding: 1 });
    expect(ihdr(sheet.png.bytes)).toMatchObject({ width: 11, height: 7 });
    expect(sheet.data.frames.map((f) => f.frame)).toEqual([
      { x: 0, y: 0, w: 5, h: 3 },
      { x: 6, y: 0, w: 5, h: 3 },
      { x: 0, y: 4, w: 5, h: 3 },
    ]);
  });
});

describe('exportApi.sheetLayout', () => {
  it('grid columns는 1~frameCount로 잘린다: 6프레임에 10열이면 가로 한 줄, 0열·음수 열이면 1열이다', () => {
    const grid10: SpriteSheetOptions = { scale: 1, layout: { kind: 'grid', columns: 10 }, padding: 0 };
    expect(exportApi.sheetLayout(6, 32, 32, grid10)).toEqual(exportApi.sheetLayout(6, 32, 32, H1));
    expect(exportApi.sheetLayout(6, 32, 32, grid10)).toMatchObject({ width: 192, height: 32 });

    const grid0: SpriteSheetOptions = { scale: 1, layout: { kind: 'grid', columns: 0 }, padding: 0 };
    expect(exportApi.sheetLayout(3, 32, 32, grid0)).toEqual({
      positions: [
        { x: 0, y: 0 },
        { x: 0, y: 32 },
        { x: 0, y: 64 },
      ],
      width: 32,
      height: 96,
    });
    const gridNeg: SpriteSheetOptions = { scale: 1, layout: { kind: 'grid', columns: -3 }, padding: 0 };
    expect(exportApi.sheetLayout(3, 32, 32, gridNeg)).toMatchObject({ width: 32, height: 96 });
  });

  it('소수 열 수는 내림한다: 6프레임에 2.7열이면 2열 3행이다', () => {
    const opts: SpriteSheetOptions = { scale: 1, layout: { kind: 'grid', columns: 2.7 }, padding: 0 };
    expect(exportApi.sheetLayout(6, 32, 32, opts)).toMatchObject({ width: 64, height: 96 });
  });

  it('sheetLayout 크기는 실제 시트 PNG 크기·meta.size와 같다(대화상자 표시 크기와 결과 일치)', () => {
    const doc = markerDoc(5, 3, 7);
    const cases: readonly SpriteSheetOptions[] = [
      H1,
      { scale: 3, layout: { kind: 'horizontal' }, padding: 2 },
      { scale: 1, layout: { kind: 'grid', columns: 3 }, padding: 1 },
      { scale: 2, layout: { kind: 'grid', columns: 5 }, padding: 0 },
    ];
    const expectedSizes: readonly [number, number][] = [
      [35, 3],
      [117, 9],
      [17, 11],
      [50, 12],
    ];
    cases.forEach((opts, i) => {
      const layout = exportApi.sheetLayout(7, 5, 3, opts);
      const sheet = exportApi.sheet(doc, opts);
      expect([layout.width, layout.height]).toEqual(expectedSizes[i]);
      expect(ihdr(sheet.png.bytes)).toMatchObject({ width: layout.width, height: layout.height });
      expect(sheet.data.meta.size).toEqual({ w: layout.width, h: layout.height });
      expect(sheet.data.frames.map((f) => ({ x: f.frame.x, y: f.frame.y }))).toEqual(layout.positions);
    });
  });

  it('프레임 수·프레임 크기가 1 이상의 정수가 아니면 RangeError를 던진다', () => {
    expect(() => exportApi.sheetLayout(0, 32, 32, H1)).toThrow(RangeError);
    expect(() => exportApi.sheetLayout(2, 0, 32, H1)).toThrow(RangeError);
    expect(() => exportApi.sheetLayout(2, 32, 1.5, H1)).toThrow(RangeError);
  });
});

// ─────────────────────────────────────────────────────────────
// 프레임 PNG와 합성
// ─────────────────────────────────────────────────────────────

describe('exportApi.png와 레이어 합성', () => {
  it('숨긴 레이어에만 있는 화소는 내보낸 PNG에서 투명이다', () => {
    const doc = makeDoc({
      width: 3,
      height: 2,
      layers: [
        { name: '몸', cels: [['k..', '.k.']] },
        { name: '숨김', visible: false, cels: [['cc.', '..c']] },
      ],
    });
    const frame = pngApi.decode(exportApi.png(doc, { scale: 1, frameIndex: 0 }).bytes);
    expect(toRows(frame)).toEqual(['k..', '.k.']);

    const sheet = pngApi.decode(exportApi.sheet(doc, H1).png.bytes);
    expect(toRows(sheet)).toEqual(['k..', '.k.']);
  });

  it('모든 레이어를 숨긴 문서를 내보내면 PNG 전체가 투명이다', () => {
    const doc = makeDoc({ width: 2, height: 2, layers: [{ visible: false, cels: [['kk', 'kk']] }] });
    expect(toRows(pngApi.decode(exportApi.png(doc, { scale: 2, frameIndex: 0 }).bytes))).toEqual([
      '....',
      '....',
      '....',
      '....',
    ]);
  });

  it('png()의 scale 1 결과를 decode하면 compositeFrame 결과와 모든 바이트가 같다(반투명 화소 RGB 포함)', () => {
    const doc = makeDoc({
      width: 3,
      height: 2,
      layers: [
        { cels: [['kh.', 'c.h']] },
        { opacity: 0.5, cels: [['..m', 'h..']] },
      ],
    });
    const decoded = pngApi.decode(exportApi.png(doc, { scale: 1, frameIndex: 0 }).bytes);
    const composed = compositeApi.compositeFrame(doc, 0);
    expect([decoded.width, decoded.height]).toEqual([3, 2]);
    expect(Array.from(decoded.data)).toEqual(Array.from(composed.data));

    // 손으로 계산한 값: 아래 레이어만 있는 반투명 화소는 그대로, 위 레이어(불투명도 0.5)만 있는 마젠타는 알파 128
    expect(bufferApi.get(decoded, 0, 0)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(bufferApi.get(decoded, 1, 0)).toEqual({ r: 10, g: 20, b: 30, a: 128 });
    expect(bufferApi.get(decoded, 2, 0)).toEqual({ r: 248, g: 8, b: 248, a: 128 });
    expect(bufferApi.get(decoded, 1, 1)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('png()는 frameIndex로 고른 프레임을 정수 배율로 최근접 확대한다', () => {
    const doc = makeDoc({
      width: 2,
      height: 1,
      frames: 2,
      layers: [{ cels: [['k.'], ['ch']] }],
    });
    const file = exportApi.png(doc, { scale: 4, frameIndex: 1 });
    expect(file.mime).toBe('image/png');
    expect(file.filename).toBe('hero@4x.png');
    expect(toRows(pngApi.decode(file.bytes))).toEqual([
      'cccchhhh',
      'cccchhhh',
      'cccchhhh',
      'cccchhhh',
    ]);
    expect(toRows(pngApi.decode(exportApi.png(doc, { scale: 1, frameIndex: 0 }).bytes))).toEqual(['k.']);
  });

  it('png()에 범위 밖 frameIndex를 넣으면 Error를 던진다', () => {
    const doc = markerDoc(2, 2, 2);
    expect(() => exportApi.png(doc, { scale: 1, frameIndex: 2 })).toThrow(Error);
    expect(() => exportApi.png(doc, { scale: 1, frameIndex: -1 })).toThrow(Error);
  });

  it('1×1 문서(레이어·프레임 하나)도 1×1 PNG와 프레임 하나짜리 시트로 내보낸다', () => {
    const doc = makeDoc({ width: 1, height: 1, layers: [{ cels: [['h']] }] });
    expect(toRows(pngApi.decode(exportApi.png(doc, { scale: 1, frameIndex: 0 }).bytes))).toEqual(['h']);
    const sheet = exportApi.sheet(doc, { scale: 1, layout: { kind: 'grid', columns: 4 }, padding: 3 });
    expect(toRows(pngApi.decode(sheet.png.bytes))).toEqual(['h']);
    expect(sheet.data.frames.map((f) => f.frame)).toEqual([{ x: 0, y: 0, w: 1, h: 1 }]);
    expect(sheet.data.meta.size).toEqual({ w: 1, h: 1 });
  });

  it('내보내기는 문서 셀을 바꾸지 않는다', () => {
    const doc = makeDoc({
      width: 3,
      height: 2,
      frames: 2,
      layers: [{ cels: [['kh.', 'c.h']] }, { opacity: 0.5, cels: [['..m', 'h..'], ['mmm', '...']] }],
    });
    const before = documentApi.clone(doc);
    exportApi.png(doc, { scale: 2, frameIndex: 1 });
    exportApi.sheet(doc, { scale: 3, layout: { kind: 'grid', columns: 1 }, padding: 2 });
    doc.layers.forEach((l, li) => {
      doc.frames.forEach((_, fi) => {
        expect(bufferApi.equals(documentApi.celAt(doc, li, fi), documentApi.celAt(before, li, fi))).toBe(true);
      });
    });
  });

  it('내보낸 PNG 청크는 IHDR, IDAT, IEND뿐이고 8비트 RGBA다', () => {
    const doc = markerDoc(4, 4, 3);
    for (const bytes of [exportApi.png(doc, { scale: 2, frameIndex: 0 }).bytes, exportApi.sheet(doc, H1).png.bytes]) {
      expect(chunkNames(bytes)).toEqual(['IHDR', 'IDAT', 'IEND']);
      expect(ihdr(bytes)).toMatchObject({ depth: 8, colorType: 6 });
    }
  });
});

// ─────────────────────────────────────────────────────────────
// 좌표 성질, 입력 검사
// ─────────────────────────────────────────────────────────────

describe('시트 좌표 성질과 입력 검사', () => {
  it('모든 frame 사각형이 meta.size 안에 있고 서로 겹치지 않는다', () => {
    const cases: readonly { readonly frames: number; readonly opts: SpriteSheetOptions }[] = [
      { frames: 6, opts: H1 },
      { frames: 6, opts: { scale: 2, layout: { kind: 'horizontal' }, padding: 3 } },
      { frames: 6, opts: { scale: 1, layout: { kind: 'grid', columns: 4 }, padding: 1 } },
      { frames: 7, opts: { scale: 3, layout: { kind: 'grid', columns: 1 }, padding: 2 } },
      { frames: 7, opts: { scale: 1, layout: { kind: 'grid', columns: 5 }, padding: 0 } },
      { frames: 1, opts: { scale: 4, layout: { kind: 'grid', columns: 3 }, padding: 5 } },
    ];
    for (const { frames, opts } of cases) {
      const doc = markerDoc(5, 3, frames);
      const sheet = exportApi.sheet(doc, opts);
      const { w: sw, h: sh } = sheet.data.meta.size;
      expect(ihdr(sheet.png.bytes)).toMatchObject({ width: sw, height: sh });
      const rects = sheet.data.frames.map((f) => f.frame);
      expect(rects).toHaveLength(frames);
      for (const r of rects) {
        expect(r.w).toBe(5 * opts.scale);
        expect(r.h).toBe(3 * opts.scale);
        expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= sw && r.y + r.h <= sh).toBe(true);
      }
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
          expect(apart).toBe(true);
        }
      }
    }
  });

  it('scale 0, scale 1.5, padding -1은 RangeError를 던진다', () => {
    const doc = markerDoc(4, 4, 2);
    expect(() => exportApi.png(doc, { scale: 0, frameIndex: 0 })).toThrow(RangeError);
    expect(() => exportApi.png(doc, { scale: 1.5, frameIndex: 0 })).toThrow(RangeError);
    expect(() => exportApi.png(doc, { scale: Number.NaN, frameIndex: 0 })).toThrow(RangeError);

    expect(() => exportApi.sheet(doc, { scale: 0, layout: { kind: 'horizontal' }, padding: 0 })).toThrow(RangeError);
    expect(() => exportApi.sheet(doc, { scale: 1.5, layout: { kind: 'horizontal' }, padding: 0 })).toThrow(RangeError);
    expect(() => exportApi.sheet(doc, { scale: 1, layout: { kind: 'horizontal' }, padding: -1 })).toThrow(RangeError);
    expect(() => exportApi.sheet(doc, { scale: 1, layout: { kind: 'grid', columns: 2 }, padding: 0.5 })).toThrow(
      RangeError,
    );

    expect(() => exportApi.sheetLayout(2, 4, 4, { scale: 0, layout: { kind: 'horizontal' }, padding: 0 })).toThrow(
      RangeError,
    );
    expect(() => exportApi.sheetLayout(2, 4, 4, { scale: 1.5, layout: { kind: 'horizontal' }, padding: 0 })).toThrow(
      RangeError,
    );
    expect(() => exportApi.sheetLayout(2, 4, 4, { scale: 1, layout: { kind: 'horizontal' }, padding: -1 })).toThrow(
      RangeError,
    );
  });
});

// ─────────────────────────────────────────────────────────────
// JSON 메타데이터와 파일 이름
// ─────────────────────────────────────────────────────────────

describe('시트 JSON과 파일 이름', () => {
  it("meta.app은 'pixel-editor', meta.format은 'RGBA8888', meta.image는 PNG 파일 이름과 같고, json.bytes를 TextDecoder로 읽어 JSON.parse한 값이 data와 같다", () => {
    const doc = makeDoc({
      width: 2,
      height: 2,
      frames: 2,
      layers: [
        { name: '몸', cels: [['k.', '..']] },
        { name: '외곽선', visible: false, opacity: 0.5, cels: [['.c', '..']] },
      ],
      tags: [{ name: 'run', from: 0, to: 1, direction: 'pingpong' }],
    });
    const sheet = exportApi.sheet(doc, H1);
    const { meta } = sheet.data;

    expect(meta.app).toBe('pixel-editor');
    expect(meta.version).toBe('1');
    expect(meta.format).toBe('RGBA8888');
    expect(meta.image).toBe(sheet.png.filename);
    expect(meta.scale).toBe('1');
    expect(sheet.png.mime).toBe('image/png');
    expect(sheet.json.mime).toBe('application/json');

    const text = new TextDecoder().decode(sheet.json.bytes);
    expect(JSON.parse(text)).toEqual(sheet.data);
    // 들여쓰기 2칸(JSON.stringify(data, null, 2))
    expect(text.startsWith('{\n  "frames": [\n    {\n      "filename": "hero 0.png",')).toBe(true);
    // 한글 레이어 이름이 UTF-8로 들어간다
    expect(text).toContain('"name": "외곽선"');

    // 숨긴 레이어도 아래부터 모두 적고, 불투명도는 0~255 정수
    expect(meta.layers).toEqual([
      { name: '몸', opacity: 255, blendMode: 'normal' },
      { name: '외곽선', opacity: 128, blendMode: 'normal' },
    ]);
    expect(meta.frameTags).toEqual([{ name: 'run', from: 0, to: 1, direction: 'pingpong' }]);
  });

  it('태그가 없는 문서(MVP)의 frameTags는 빈 배열이고, 작은 문서의 시트 JSON 전체가 Aseprite 배열 형식과 같다', () => {
    const doc = makeDoc({ width: 2, height: 2, frames: 2, durations: [100, 150], layers: [{ name: 'body' }] });
    const sheet = exportApi.sheet(doc, H1);
    const expected: AsepriteSheetJson = {
      frames: [
        {
          filename: 'hero 0.png',
          frame: { x: 0, y: 0, w: 2, h: 2 },
          rotated: false,
          trimmed: false,
          spriteSourceSize: { x: 0, y: 0, w: 2, h: 2 },
          sourceSize: { w: 2, h: 2 },
          duration: 100,
        },
        {
          filename: 'hero 1.png',
          frame: { x: 2, y: 0, w: 2, h: 2 },
          rotated: false,
          trimmed: false,
          spriteSourceSize: { x: 0, y: 0, w: 2, h: 2 },
          sourceSize: { w: 2, h: 2 },
          duration: 150,
        },
      ],
      meta: {
        app: 'pixel-editor',
        version: '1',
        image: 'hero-sheet.png',
        format: 'RGBA8888',
        size: { w: 4, h: 2 },
        scale: '1',
        frameTags: [],
        layers: [{ name: 'body', opacity: 255, blendMode: 'normal' }],
      },
    };
    expect(sheet.data).toEqual(expected);
    expect(JSON.parse(new TextDecoder().decode(sheet.json.bytes))).toEqual(expected);
  });

  it("문서 이름이 'hero'이고 scale 1이면 파일 이름은 'hero.png', 'hero-sheet.png', 'hero-sheet.json'이다", () => {
    const doc = markerDoc(4, 4, 2);
    expect(doc.name).toBe('hero');
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('hero.png');
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.png.filename).toBe('hero-sheet.png');
    expect(sheet.json.filename).toBe('hero-sheet.json');
    expect(sheet.data.meta.image).toBe('hero-sheet.png');
    expect(sheet.data.frames.map((f) => f.filename)).toEqual(['hero 0.png', 'hero 1.png']);
  });

  it("scale 4면 파일 이름은 'hero@4x.png', 'hero-sheet@4x.png', 'hero-sheet@4x.json'이다", () => {
    const doc = markerDoc(4, 4, 1);
    expect(exportApi.png(doc, { scale: 4, frameIndex: 0 }).filename).toBe('hero@4x.png');
    const sheet = exportApi.sheet(doc, { scale: 4, layout: { kind: 'horizontal' }, padding: 0 });
    expect(sheet.png.filename).toBe('hero-sheet@4x.png');
    expect(sheet.json.filename).toBe('hero-sheet@4x.json');
  });

  it("문서 이름이 비어 있으면 기본 이름 'sprite'로 파일 이름을 만든다", () => {
    const doc = makeDoc({ name: '  ', width: 1, height: 1 });
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('sprite.png');
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.png.filename).toBe('sprite-sheet.png');
    expect(sheet.data.frames[0].filename).toBe('sprite 0.png');
  });
});

// ─────────────────────────────────────────────────────────────
// 파일 이름 줄기(fix-io-filenames). 기대 이름은 손으로 적는다
// ─────────────────────────────────────────────────────────────

describe('내보내기 파일 이름 줄기', () => {
  it("이름이 'hero/run:1'인 32×32 문서의 exportApi.png(배율 2) 파일 이름은 'hero_run_1@2x.png'다", () => {
    const doc = makeDoc({ name: 'hero/run:1', width: 32, height: 32 });
    expect(exportApi.png(doc, { scale: 2, frameIndex: 0 }).filename).toBe('hero_run_1@2x.png');
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('hero_run_1.png');
  });

  it("같은 이름 2프레임 문서의 exportApi.sheet(배율 1) 결과에서 PNG 이름은 'hero_run_1-sheet.png', JSON 이름은 'hero_run_1-sheet.json', data.meta.image는 PNG 이름과 같고 frames[].filename은 'hero_run_1 0.png', 'hero_run_1 1.png'다", () => {
    const doc = makeDoc({ name: 'hero/run:1', width: 32, height: 32, frames: 2 });
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.png.filename).toBe('hero_run_1-sheet.png');
    expect(sheet.json.filename).toBe('hero_run_1-sheet.json');
    expect(sheet.data.meta.image).toBe('hero_run_1-sheet.png');
    expect(sheet.data.meta.image).toBe(sheet.png.filename);
    expect(sheet.data.frames.map((f) => f.filename)).toEqual(['hero_run_1 0.png', 'hero_run_1 1.png']);
    // 내려받는 JSON 바이트에도 거른 이름이 들어간다(엔진 로더는 data가 아니라 이 바이트를 읽는다)
    const parsed: unknown = JSON.parse(new TextDecoder().decode(sheet.json.bytes));
    expect(parsed).toEqual(sheet.data);
    expect(new TextDecoder().decode(sheet.json.bytes)).not.toContain('hero/run:1');
  });

  it("거를 문자가 든 이름의 배율 2 시트는 'hero_run_1-sheet@2x.png'·'.json'이고 meta.image가 PNG 이름과 같다", () => {
    const doc = makeDoc({ name: 'hero/run:1', width: 2, height: 2, frames: 2 });
    const sheet = exportApi.sheet(doc, { scale: 2, layout: { kind: 'horizontal' }, padding: 0 });
    expect(sheet.png.filename).toBe('hero_run_1-sheet@2x.png');
    expect(sheet.json.filename).toBe('hero_run_1-sheet@2x.json');
    expect(sheet.data.meta.image).toBe('hero_run_1-sheet@2x.png');
    expect(sheet.data.frames.map((f) => f.filename)).toEqual(['hero_run_1 0.png', 'hero_run_1 1.png']);
  });

  it('이름에 거를 문자가 없는 문서의 내보내기 결과(파일 이름, 시트 JSON 전체)는 고치기 전과 같다(export.test.ts의 기존 기대값이 그대로 통과한다)', () => {
    // 안쪽 공백·한글·안쪽 '.'은 거를 문자가 아니므로 이름이 그대로 쓰인다
    const doc = makeDoc({ name: '달리기 v1.2', width: 1, height: 1, frames: 2, durations: [100, 150], layers: [{ name: 'body' }] });
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('달리기 v1.2.png');
    expect(exportApi.png(doc, { scale: 2, frameIndex: 1 }).filename).toBe('달리기 v1.2@2x.png');
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.png.filename).toBe('달리기 v1.2-sheet.png');
    expect(sheet.json.filename).toBe('달리기 v1.2-sheet.json');
    const expected: AsepriteSheetJson = {
      frames: [
        {
          filename: '달리기 v1.2 0.png',
          frame: { x: 0, y: 0, w: 1, h: 1 },
          rotated: false,
          trimmed: false,
          spriteSourceSize: { x: 0, y: 0, w: 1, h: 1 },
          sourceSize: { w: 1, h: 1 },
          duration: 100,
        },
        {
          filename: '달리기 v1.2 1.png',
          frame: { x: 1, y: 0, w: 1, h: 1 },
          rotated: false,
          trimmed: false,
          spriteSourceSize: { x: 0, y: 0, w: 1, h: 1 },
          sourceSize: { w: 1, h: 1 },
          duration: 150,
        },
      ],
      meta: {
        app: 'pixel-editor',
        version: '1',
        image: '달리기 v1.2-sheet.png',
        format: 'RGBA8888',
        size: { w: 2, h: 1 },
        scale: '1',
        frameTags: [],
        layers: [{ name: 'body', opacity: 255, blendMode: 'normal' }],
      },
    };
    expect(sheet.data).toEqual(expected);
  });

  it('이름 앞뒤의 공백과 .은 파일 이름에서 빠지고, 문서 이름 자체는 바뀌지 않는다', () => {
    const doc = makeDoc({ name: ' .hero. ', width: 1, height: 1 });
    expect(exportApi.png(doc, { scale: 1, frameIndex: 0 }).filename).toBe('hero.png');
    const sheet = exportApi.sheet(doc, H1);
    expect(sheet.png.filename).toBe('hero-sheet.png');
    expect(sheet.data.frames[0].filename).toBe('hero 0.png');
    expect(doc.name).toBe(' .hero. ');
  });
});
