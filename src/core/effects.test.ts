import { describe, expect, it } from 'vitest';
import { commandsApi } from './commands';
import { documentApi } from './document';
import { effectsApi } from './effects';
import { historyApi } from './history';
import type { OutlineOptions, PixelBuffer, PixelDocument, RGBA } from './types';

// ASCII 격자 도우미. 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
const BODY: RGBA = { r: 200, g: 100, b: 50, a: 255 };
const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const MAGENTA: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }; // #c808f8
const CLEAR: RGBA = { r: 0, g: 0, b: 0, a: 0 };

const LEGEND: Readonly<Record<string, RGBA>> = { '.': CLEAR, '#': BODY, k: BLACK, c: CYAN, m: MAGENTA };

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * height * 4);
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      data.set([c.r, c.g, c.b, c.a], (y * width + x) * 4);
    }
  });
  return { width, height, data };
}

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const i = (y * buf.width + x) * 4;
      const d = buf.data;
      const hit = entries.find(([, c]) => c.r === d[i] && c.g === d[i + 1] && c.b === d[i + 2] && c.a === d[i + 3]);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

/** layers×frames 문서. 레이어 id l1..., 프레임 id f1... */
function makeDoc(width: number, height: number, layers: number, frames: number): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let i = 1; i < layers; i++) commandsApi.addLayer(doc, doc.layers.length).apply(doc);
  for (let i = 1; i < frames; i++) commandsApi.addFrame(doc, doc.frames.length).apply(doc);
  return doc;
}

function paint(doc: PixelDocument, layerIndex: number, frameIndex: number, rows: readonly string[]): void {
  documentApi.celAt(doc, layerIndex, frameIndex).data.set(grid(rows).data);
}

function rowsOf(doc: PixelDocument, layerIndex: number, frameIndex: number): string[] {
  return toRows(documentApi.celAt(doc, layerIndex, frameIndex));
}

const OUTSIDE_4_BLACK: OutlineOptions = { placement: 'outside', neighbors: 4, color: BLACK, clip: null };

describe('effectsApi.scopeTargets: 범위별 셀 목록', () => {
  // 2레이어 × 3프레임, 활성 레이어 l2(인덱스 1), 활성 프레임 1(f2)
  const doc = makeDoc(2, 2, 2, 3);

  it("cel은 활성 레이어×활성 프레임 하나다", () => {
    expect(effectsApi.scopeTargets(doc, 'cel', 'l2', 1)).toEqual([{ layerId: 'l2', frameId: 'f2' }]);
  });

  it('layer는 활성 레이어×모든 프레임(재생 순서)이다', () => {
    expect(effectsApi.scopeTargets(doc, 'layer', 'l2', 1)).toEqual([
      { layerId: 'l2', frameId: 'f1' },
      { layerId: 'l2', frameId: 'f2' },
      { layerId: 'l2', frameId: 'f3' },
    ]);
  });

  it('frame은 모든 레이어(아래부터)×활성 프레임이다', () => {
    expect(effectsApi.scopeTargets(doc, 'frame', 'l2', 1)).toEqual([
      { layerId: 'l1', frameId: 'f2' },
      { layerId: 'l2', frameId: 'f2' },
    ]);
  });

  it('all은 모든 레이어×모든 프레임이다', () => {
    expect(effectsApi.scopeTargets(doc, 'all', 'l2', 1)).toEqual([
      { layerId: 'l1', frameId: 'f1' },
      { layerId: 'l1', frameId: 'f2' },
      { layerId: 'l1', frameId: 'f3' },
      { layerId: 'l2', frameId: 'f1' },
      { layerId: 'l2', frameId: 'f2' },
      { layerId: 'l2', frameId: 'f3' },
    ]);
  });

  it('활성 프레임이나 활성 레이어가 문서에 없으면 Error', () => {
    expect(() => effectsApi.scopeTargets(doc, 'cel', 'l2', 3)).toThrow(Error);
    expect(() => effectsApi.scopeTargets(doc, 'cel', 'l9', 0)).toThrow(Error);
  });

  it('프레임·레이어가 하나뿐인 문서에서 all은 셀 하나다', () => {
    const single = makeDoc(1, 1, 1, 1);
    expect(effectsApi.scopeTargets(single, 'all', 'l1', 0)).toEqual([{ layerId: 'l1', frameId: 'f1' }]);
  });
});

describe('effectsApi.applyOutline: 범위 전체가 트랜잭션 하나', () => {
  it('세 셀을 셀마다 따로 판정해 칠하고, 실행 취소 한 번으로 셋 다 돌아온다', () => {
    const doc = makeDoc(5, 3, 1, 3);
    paint(doc, 0, 0, ['.....', '..#..', '.....']);
    paint(doc, 0, 1, ['.....', '.#...', '.....']);
    paint(doc, 0, 2, ['.....', '..##.', '.....']);
    const before = [0, 1, 2].map((f) => rowsOf(doc, 0, f));
    const history = historyApi.create(doc);

    const targets = effectsApi.scopeTargets(doc, 'layer', 'l1', 0);
    const r = effectsApi.applyOutline(history, targets, OUTSIDE_4_BLACK);

    expect(rowsOf(doc, 0, 0)).toEqual(['..k..', '.k#k.', '..k..']);
    expect(rowsOf(doc, 0, 1)).toEqual(['.k...', 'k#k..', '.k...']);
    expect(rowsOf(doc, 0, 2)).toEqual(['..kk.', '.k##k', '..kk.']);
    expect(r.painted).toBe(4 + 4 + 6);
    expect(r.clipped).toBe(0);
    expect(r.command).not.toBeNull();
    expect(history.undoDepth()).toBe(1);
    expect(history.activeTransaction()).toBeNull();

    expect(history.undo()).toBe(true);
    expect([0, 1, 2].map((f) => rowsOf(doc, 0, f))).toEqual(before);
  });

  it('잘린 위치 수는 셀마다 센 값의 합이다', () => {
    // 2×1 셀 두 개. 각 셀의 불투명 화소 하나가 왼쪽 끝에 닿아 위·아래·왼쪽 3곳이 잘린다
    const doc = makeDoc(2, 1, 1, 2);
    paint(doc, 0, 0, ['#.']);
    paint(doc, 0, 1, ['#.']);
    const history = historyApi.create(doc);
    const r = effectsApi.applyOutline(history, effectsApi.scopeTargets(doc, 'layer', 'l1', 0), OUTSIDE_4_BLACK);
    expect(rowsOf(doc, 0, 0)).toEqual(['#k']);
    expect(rowsOf(doc, 0, 1)).toEqual(['#k']);
    expect(r.clipped).toBe(6);
    expect(r.painted).toBe(2);
  });

  it('투명 화소만 있는 셀이면 기록하지 않고 command가 null이다', () => {
    const doc = makeDoc(3, 3, 2, 2);
    const history = historyApi.create(doc);
    const r = effectsApi.applyOutline(history, effectsApi.scopeTargets(doc, 'all', 'l1', 0), OUTSIDE_4_BLACK);
    expect(r).toEqual({ painted: 0, clipped: 0, command: null });
    expect(history.undoDepth()).toBe(0);
    expect(history.activeTransaction()).toBeNull();
  });

  it('clip(선택 영역) 밖은 판정에서 투명으로 보고 칠하지 않는다', () => {
    const doc = makeDoc(5, 3, 1, 1);
    paint(doc, 0, 0, ['.....', '.#.#.', '.....']);
    const history = historyApi.create(doc);
    // 왼쪽 세 열만 선택: 오른쪽 # 은 판정에서 빠지고, 왼쪽 # 둘레도 x<3 안에서만 칠한다
    const r = effectsApi.applyOutline(history, [{ layerId: 'l1', frameId: 'f1' }], {
      ...OUTSIDE_4_BLACK,
      clip: { x: 0, y: 0, w: 3, h: 3 },
    });
    expect(rowsOf(doc, 0, 0)).toEqual(['.k...', 'k#k#.', '.k...']);
    expect(r.painted).toBe(4);
  });

  it('도중에 예외가 나면 이미 칠한 셀도 되돌리고 기록 없이 다시 던진다', () => {
    const doc = makeDoc(3, 3, 1, 1);
    paint(doc, 0, 0, ['...', '.#.', '...']);
    const history = historyApi.create(doc);
    const targets = [
      { layerId: 'l1', frameId: 'f1' },
      { layerId: 'l9', frameId: 'f1' },
    ];
    expect(() => effectsApi.applyOutline(history, targets, OUTSIDE_4_BLACK)).toThrow(Error);
    expect(rowsOf(doc, 0, 0)).toEqual(['...', '.#.', '...']);
    expect(history.undoDepth()).toBe(0);
    expect(history.activeTransaction()).toBeNull();
  });
});

describe('effectsApi.applyColorReplace', () => {
  it('모든 셀에서 RGBA가 같은 화소만 바꾸고 실행 취소 한 번으로 모두 돌아온다', () => {
    const doc = makeDoc(3, 2, 2, 2);
    paint(doc, 0, 0, ['cc#', 'k..']);
    paint(doc, 0, 1, ['c..', '..c']);
    paint(doc, 1, 0, ['kcc', 'c..']);
    paint(doc, 1, 1, ['...', '#k.']);
    const history = historyApi.create(doc);
    const r = effectsApi.applyColorReplace(history, effectsApi.scopeTargets(doc, 'all', 'l1', 0), CYAN, MAGENTA, null);

    expect(rowsOf(doc, 0, 0)).toEqual(['mm#', 'k..']);
    expect(rowsOf(doc, 0, 1)).toEqual(['m..', '..m']);
    expect(rowsOf(doc, 1, 0)).toEqual(['kmm', 'm..']);
    expect(rowsOf(doc, 1, 1)).toEqual(['...', '#k.']);
    expect(r.count).toBe(7);
    expect(history.undoDepth()).toBe(1);

    history.undo();
    expect(rowsOf(doc, 0, 0)).toEqual(['cc#', 'k..']);
    expect(rowsOf(doc, 0, 1)).toEqual(['c..', '..c']);
    expect(rowsOf(doc, 1, 0)).toEqual(['kcc', 'c..']);
    expect(rowsOf(doc, 1, 1)).toEqual(['...', '#k.']);
  });

  it('clip이 있으면 그 안에서만 바꾼다', () => {
    const doc = makeDoc(4, 1, 1, 1);
    paint(doc, 0, 0, ['cccc']);
    const history = historyApi.create(doc);
    const r = effectsApi.applyColorReplace(history, [{ layerId: 'l1', frameId: 'f1' }], CYAN, MAGENTA, {
      x: 1,
      y: 0,
      w: 2,
      h: 1,
    });
    expect(rowsOf(doc, 0, 0)).toEqual(['cmmc']);
    expect(r.count).toBe(2);
  });

  it('바꿀 색이 없으면 command가 null이고 기록하지 않는다', () => {
    const doc = makeDoc(2, 2, 1, 1);
    paint(doc, 0, 0, ['#k', 'k#']);
    const history = historyApi.create(doc);
    const r = effectsApi.applyColorReplace(history, [{ layerId: 'l1', frameId: 'f1' }], CYAN, MAGENTA, null);
    expect(r).toEqual({ count: 0, command: null });
    expect(history.undoDepth()).toBe(0);
  });
});
