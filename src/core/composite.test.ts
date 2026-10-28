import { describe, expect, it } from 'vitest';
import { compositeApi } from './composite';
import { documentApi } from './document';
import type { Cel, PixelBuffer, PixelDocument, RGBA } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 셀을 칠하고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 합성 기대값(보라·반투명 결과 등)은 손으로 계산해 범례에 적는다. 구현과 같은 식으로 만들지 않는다.
type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  r: { r: 255, g: 0, b: 0, a: 255 },
  b: { r: 0, g: 0, b: 255, a: 255 },
  g: { r: 0, g: 255, b: 0, a: 255 },
  // 반투명 빨강(알파 128)
  h: { r: 255, g: 0, b: 0, a: 128 },
  // 파랑 위에 빨강을 opacity 0.5로 합성한 결과: 127.5 → Math.round → 128
  p: { r: 128, g: 0, b: 128, a: 255 },
};

function paint(cel: Cel, rows: readonly string[], legend: Legend = LEGEND): void {
  if (rows.length !== cel.height) throw new Error(`행 수 ${rows.length}가 셀 높이 ${cel.height}와 다르다`);
  rows.forEach((row, y) => {
    if (row.length !== cel.width) throw new Error(`행 ${y}의 길이가 ${cel.width}가 아니다`);
    for (let x = 0; x < cel.width; x++) {
      const c = legend[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      const i = (y * cel.width + x) * 4;
      cel.data[i] = c.r;
      cel.data[i + 1] = c.g;
      cel.data[i + 2] = c.b;
      cel.data[i + 3] = c.a;
    }
  });
}

function grid(rows: readonly string[], legend: Legend = LEGEND): PixelBuffer {
  const height = rows.length;
  const width = height > 0 ? rows[0].length : 0;
  const buf: PixelBuffer = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  paint(buf, rows, legend);
  return buf;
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
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

function px(buf: PixelBuffer, x: number, y: number): number[] {
  const i = (y * buf.width + x) * 4;
  return [buf.data[i], buf.data[i + 1], buf.data[i + 2], buf.data[i + 3]];
}

/** 레이어 수만큼 레이어를 둔 문서. layers[0]이 맨 아래 */
function docWithLayers(width: number, height: number, layerCount: number): PixelDocument {
  const doc = documentApi.create({ width, height });
  for (let i = 1; i < layerCount; i++) doc.layers.push(documentApi.makeLayer(doc, `레이어 ${i + 1}`));
  return doc;
}

describe('compositeApi.compositeFrame', () => {
  it('불투명 빨강 레이어(아래)와 불투명 파랑 레이어(위)를 합성하면 파랑이고, 위 레이어를 숨기면 빨강이다', () => {
    const doc = docWithLayers(3, 2, 2);
    paint(documentApi.celAt(doc, 0, 0), ['rrr', 'rrr']);
    paint(documentApi.celAt(doc, 1, 0), ['bbb', 'bbb']);
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['bbb', 'bbb']);

    doc.layers[1].visible = false;
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['rrr', 'rrr']);
  });

  it('위 레이어의 투명 화소에서는 아래 레이어가 보인다(레이어 0번이 맨 아래)', () => {
    const doc = docWithLayers(3, 2, 3);
    paint(documentApi.celAt(doc, 0, 0), ['rrr', 'rrr']);
    paint(documentApi.celAt(doc, 1, 0), ['b..', '.bb']);
    paint(documentApi.celAt(doc, 2, 0), ['..g', '...']);
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['brg', 'rbb']);

    // 순서를 바꾸면 빨강이 맨 위가 되어 전부 덮는다
    doc.layers.reverse();
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['rrr', 'rrr']);
  });

  it('아래 (0,0,255,255) 위에 opacity 0.5인 레이어의 (255,0,0,255)를 합성하면 (128,0,128,255)다', () => {
    const doc = docWithLayers(2, 1, 2);
    paint(documentApi.celAt(doc, 0, 0), ['bb']);
    paint(documentApi.celAt(doc, 1, 0), ['r.']);
    doc.layers[1].opacity = 0.5;
    const out = compositeApi.compositeFrame(doc, 0);
    expect(px(out, 0, 0)).toEqual([128, 0, 128, 255]);
    expect(toRows(out)).toEqual(['pb']);
  });

  it('빈 바탕 위에 (255,0,0,128) 화소를 opacity 1로 합성하면 (255,0,0,128) 그대로다', () => {
    const doc = docWithLayers(2, 2, 1);
    paint(documentApi.celAt(doc, 0, 0), ['h.', '.h']);
    const out = compositeApi.compositeFrame(doc, 0);
    expect(px(out, 0, 0)).toEqual([255, 0, 0, 128]);
    expect(toRows(out)).toEqual(['h.', '.h']);
  });

  it('모든 레이어를 숨긴 프레임의 합성 결과는 모두 투명이고, compositeFrame 실행 전후 셀 data는 같다', () => {
    const doc = docWithLayers(3, 2, 2);
    paint(documentApi.celAt(doc, 0, 0), ['rhr', 'r.r']);
    paint(documentApi.celAt(doc, 1, 0), ['.b.', 'bhb']);
    const before = doc.layers.map((l) => new Uint8ClampedArray(documentApi.getCel(doc, l.id, 'f1').data));

    doc.layers[0].visible = false;
    doc.layers[1].visible = false;
    const hidden = compositeApi.compositeFrame(doc, 0);
    expect(toRows(hidden)).toEqual(['...', '...']);
    expect(hidden.data.every((v) => v === 0)).toBe(true);
    expect(documentApi.celAt(doc, 0, 0).data).toEqual(before[0]);
    expect(documentApi.celAt(doc, 1, 0).data).toEqual(before[1]);

    // 보이게 해서 실제로 섞는 경우에도 셀은 바뀌지 않고, 결과는 셀과 다른 새 버퍼다
    doc.layers[0].visible = true;
    doc.layers[1].visible = true;
    doc.layers[1].opacity = 0.5;
    const shown = compositeApi.compositeFrame(doc, 0);
    expect(shown.data).not.toBe(documentApi.celAt(doc, 0, 0).data);
    expect(documentApi.celAt(doc, 0, 0).data).toEqual(before[0]);
    expect(documentApi.celAt(doc, 1, 0).data).toEqual(before[1]);
  });

  it('opacity 0인 레이어는 건너뛴다', () => {
    const doc = docWithLayers(2, 1, 2);
    paint(documentApi.celAt(doc, 0, 0), ['r.']);
    paint(documentApi.celAt(doc, 1, 0), ['bb']);
    doc.layers[1].opacity = 0;
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['r.']);
  });

  it('frameIndex 프레임의 셀만 합성하고, 범위 밖 인덱스는 Error를 던진다', () => {
    const doc = docWithLayers(2, 1, 1);
    doc.frames.push({ id: 'f2', duration: 100 });
    doc.layers[0].cels.set('f2', { width: 2, height: 1, data: new Uint8ClampedArray(8) });
    paint(documentApi.celAt(doc, 0, 0), ['r.']);
    paint(documentApi.celAt(doc, 0, 1), ['.b']);
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['r.']);
    expect(toRows(compositeApi.compositeFrame(doc, 1))).toEqual(['.b']);
    expect(() => compositeApi.compositeFrame(doc, 2)).toThrow(Error);
    expect(() => compositeApi.compositeFrame(doc, -1)).toThrow(Error);
  });

  it('1×1 문서와 레이어·프레임이 하나뿐인 문서도 합성한다', () => {
    const doc = docWithLayers(1, 1, 1);
    expect(toRows(compositeApi.compositeFrame(doc, 0))).toEqual(['.']);
    paint(documentApi.celAt(doc, 0, 0), ['g']);
    const out = compositeApi.compositeFrame(doc, 0);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    expect(toRows(out)).toEqual(['g']);
  });
});

describe('compositeApi.blendOver', () => {
  it('결과 반올림은 Math.round다: 126.5는 127이 된다(Uint8ClampedArray의 짝수 반올림이면 126)', () => {
    const dst = grid(['k'], { k: { r: 0, g: 0, b: 0, a: 255 } });
    const src = grid(['s'], { s: { r: 253, g: 1, b: 255, a: 255 } });
    compositeApi.blendOver(dst, src, 0.5);
    // r = 253×0.5 = 126.5 → 127, g = 0.5 → 1, b = 127.5 → 128, a = 255
    expect(px(dst, 0, 0)).toEqual([127, 1, 128, 255]);
  });

  it('반투명 위에 반투명을 합성하면 계약 공식의 값을 얻는다', () => {
    // 손 계산: s = d = 128/255 ≈ 0.50196, outA = s(2-s) ≈ 0.75196 → ×255 = 191.75 → 192
    // r = 255·s / outA = 255/(2-s) ≈ 170.22 → 170, b = 255·s(1-s) / outA = 127/(2-s) ≈ 84.78 → 85
    const dst = grid(['B'], { B: { r: 0, g: 0, b: 255, a: 128 } });
    const src = grid(['h']);
    compositeApi.blendOver(dst, src, 1);
    expect(px(dst, 0, 0)).toEqual([170, 0, 85, 192]);
  });

  it('src 알파가 0인 화소는 dst를 그대로 두고, src는 바뀌지 않는다', () => {
    const dst = grid(['rb', '..']);
    const src = grid(['.g', 'h.']);
    const srcBefore = new Uint8ClampedArray(src.data);
    compositeApi.blendOver(dst, src, 1);
    expect(toRows(dst)).toEqual(['rg', 'h.']);
    expect(src.data).toEqual(srcBefore);
  });

  it('opacity가 0이면 아무것도 바꾸지 않고, 크기가 다른 버퍼는 Error를 던진다', () => {
    const dst = grid(['r.']);
    compositeApi.blendOver(dst, grid(['bb']), 0);
    expect(toRows(dst)).toEqual(['r.']);
    expect(() => compositeApi.blendOver(dst, grid(['b']), 1)).toThrow(Error);
  });
});
