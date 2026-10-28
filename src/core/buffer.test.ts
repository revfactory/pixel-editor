import { describe, expect, it } from 'vitest';
import { bufferApi } from './buffer';
import type { PixelBuffer, RGBA } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 버퍼를 만들고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
type Legend = Readonly<Record<string, RGBA>>;

const LEGEND: Legend = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  A: { r: 255, g: 0, b: 0, a: 255 },
  B: { r: 0, g: 0, b: 255, a: 255 },
  C: { r: 0, g: 255, b: 0, a: 255 },
  h: { r: 255, g: 0, b: 0, a: 128 },
  // 알파만 0이고 RGB가 남은 화소(opaque-only가 건너뛰어야 한다)
  z: { r: 9, g: 9, b: 9, a: 0 },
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
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

const TRANSPARENT_VALUE: RGBA = { r: 0, g: 0, b: 0, a: 0 };
const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };

describe('bufferApi.create·get·set', () => {
  it('create(3,2)의 data 길이는 24이고 모두 0이다. get(buf,-1,0)과 get(buf,3,0)은 투명이고, 범위 밖 set은 false를 돌려주며 data를 바꾸지 않는다', () => {
    const buf = bufferApi.create(3, 2);
    expect(buf.width).toBe(3);
    expect(buf.height).toBe(2);
    expect(buf.data.length).toBe(24);
    expect(Array.from(buf.data).every((v) => v === 0)).toBe(true);

    expect(bufferApi.get(buf, -1, 0)).toEqual(TRANSPARENT_VALUE);
    expect(bufferApi.get(buf, 3, 0)).toEqual(TRANSPARENT_VALUE);
    expect(bufferApi.get(buf, 0, -1)).toEqual(TRANSPARENT_VALUE);
    expect(bufferApi.get(buf, 0, 2)).toEqual(TRANSPARENT_VALUE);

    // 내용이 있는 버퍼에서 범위 밖 set이 이웃 행·열을 건드리지 않는지 본다
    const filled = grid(['ABC', 'CBA']);
    for (const [x, y] of [[-1, 0], [3, 0], [0, -1], [0, 2], [3, 1], [-1, 1], [1.5, 0]]) {
      expect(bufferApi.set(filled, x, y, { r: 1, g: 2, b: 3, a: 4 }), `(${x},${y})`).toBe(false);
      expect(bufferApi.set(buf, x, y, RED), `(${x},${y})`).toBe(false);
    }
    expect(toRows(filled)).toEqual(['ABC', 'CBA']);
    expect(Array.from(buf.data).every((v) => v === 0)).toBe(true);
  });

  it('범위 안 set은 true를 돌려주고 get이 그 값을 읽는다(1×1 버퍼 포함)', () => {
    const buf = bufferApi.create(3, 2);
    expect(bufferApi.set(buf, 2, 1, RED)).toBe(true);
    expect(bufferApi.get(buf, 2, 1)).toEqual(RED);
    expect(toRows(buf)).toEqual(['...', '..A']);

    const one = bufferApi.create(1, 1);
    expect(bufferApi.set(one, 0, 0, { r: 255, g: 0, b: 0, a: 128 })).toBe(true);
    expect(toRows(one)).toEqual(['h']);
    expect(bufferApi.get(one, 1, 0)).toEqual(TRANSPARENT_VALUE);
  });

  it('크기가 0 이상의 정수가 아니면 create가 RangeError를 던진다', () => {
    expect(() => bufferApi.create(-1, 2)).toThrow(RangeError);
    expect(() => bufferApi.create(1.5, 2)).toThrow(RangeError);
    expect(() => bufferApi.create(2, Number.NaN)).toThrow(RangeError);
  });

  it('clone은 같은 내용의 독립된 사본을 만든다', () => {
    const src = grid(['AB', 'C.']);
    const copy = bufferApi.clone(src);
    expect(bufferApi.equals(src, copy)).toBe(true);
    expect(copy.data).not.toBe(src.data);
    bufferApi.set(copy, 1, 1, RED);
    expect(toRows(src)).toEqual(['AB', 'C.']);
    expect(toRows(copy)).toEqual(['AB', 'CA']);
  });
});

describe('bufferApi.scaleNearest', () => {
  it('2×1 버퍼 [A,B]를 scaleNearest(…,3)하면 6×3이 되고 모든 행에서 0~2열은 A, 3~5열은 B다. scale 0과 1.5는 RangeError를 던진다', () => {
    const out = bufferApi.scaleNearest(grid(['AB']), 3);
    expect(out.width).toBe(6);
    expect(out.height).toBe(3);
    expect(toRows(out)).toEqual(['AAABBB', 'AAABBB', 'AAABBB']);

    expect(() => bufferApi.scaleNearest(grid(['AB']), 0)).toThrow(RangeError);
    expect(() => bufferApi.scaleNearest(grid(['AB']), 1.5)).toThrow(RangeError);
    expect(() => bufferApi.scaleNearest(grid(['AB']), -2)).toThrow(RangeError);
    expect(() => bufferApi.scaleNearest(grid(['AB']), Number.NaN)).toThrow(RangeError);
  });

  it('2×2 반투명 포함 버퍼를 2배로 키우면 화소마다 2×2 칸이 되고 값이 섞이지 않는다', () => {
    const out = bufferApi.scaleNearest(grid(['Ah', '.B']), 2);
    expect(toRows(out)).toEqual(['AAhh', 'AAhh', '..BB', '..BB']);
  });

  it('배율 1은 같은 내용의 새 버퍼를 돌려준다', () => {
    const src = grid(['AB', 'Ch']);
    const out = bufferApi.scaleNearest(src, 1);
    expect(bufferApi.equals(out, src)).toBe(true);
    expect(out.data).not.toBe(src.data);
  });
});

describe('bufferApi.diffRect·equals·hash·isEmpty', () => {
  it('같은 두 버퍼의 diffRect는 null이고, (1,2)와 (3,0)만 다르면 {x:1,y:0,w:3,h:3}이다', () => {
    const a = grid(['A...', '.B..', '..C.']);
    const b = grid(['A...', '.B..', '..C.']);
    expect(bufferApi.diffRect(a, b)).toBeNull();
    expect(bufferApi.diffRect(a, a)).toBeNull();

    const changed = grid(['A..B', '.B..', '.AC.']);
    expect(bufferApi.diffRect(a, changed)).toEqual({ x: 1, y: 0, w: 3, h: 3 });
  });

  it('diffRect는 알파 한 바이트 차이도 찾고, 크기가 다르면 Error를 던진다', () => {
    const a = grid(['...', '.A.']);
    const b = grid(['...', '.A.']);
    b.data[(1 * 3 + 1) * 4 + 3] = 254;
    expect(bufferApi.diffRect(a, b)).toEqual({ x: 1, y: 1, w: 1, h: 1 });

    expect(() => bufferApi.diffRect(bufferApi.create(2, 3), bufferApi.create(3, 2))).toThrow(Error);
  });

  it('equals는 크기와 모든 바이트가 같을 때만 true다', () => {
    expect(bufferApi.equals(grid(['AB']), grid(['AB']))).toBe(true);
    expect(bufferApi.equals(grid(['AB']), grid(['AC']))).toBe(false);
    // data 길이가 같아도 모양이 다르면 다르다
    expect(bufferApi.equals(bufferApi.create(1, 4), bufferApi.create(2, 2))).toBe(false);
  });

  it('hash는 같은 내용에 같은 값, 바이트 하나가 다르면 다른 값을 돌려주며 소문자 16진수 8자리다', () => {
    const a = grid(['AB.', 'hC.']);
    const b = grid(['AB.', 'hC.']);
    const ha = bufferApi.hash(a);
    expect(ha).toMatch(/^[0-9a-f]{8}$/);
    expect(bufferApi.hash(b)).toBe(ha);

    for (const i of [0, 7, 13, 23]) {
      const c = bufferApi.clone(a);
      c.data[i] = c.data[i] === 0 ? 1 : c.data[i] - 1;
      const hc = bufferApi.hash(c);
      expect(hc, `바이트 ${i}`).toMatch(/^[0-9a-f]{8}$/);
      expect(hc, `바이트 ${i}`).not.toBe(ha);
    }
  });

  it('hash는 FNV-1a 32비트(크기 리틀 엔디언 4바이트씩 + data) 값과 같고 모양이 다르면 값이 다르다', () => {
    // 기대값은 Python으로 따로 계산했다(FNV-1a 표준 시험값 'a' → e40c292c로 계산기를 확인)
    expect(bufferApi.hash(bufferApi.create(1, 1))).toBe('6c1151a5');
    expect(bufferApi.hash(grid(['A.']))).toBe('523f1cb4');
    expect(bufferApi.hash(bufferApi.create(0, 0))).toBe('9be17165');
    expect(bufferApi.hash(bufferApi.create(1, 2))).not.toBe(bufferApi.hash(bufferApi.create(2, 1)));
  });

  it('isEmpty는 모든 알파가 0일 때만 true다', () => {
    expect(bufferApi.isEmpty(bufferApi.create(4, 4))).toBe(true);
    expect(bufferApi.isEmpty(grid(['z.', '.z']))).toBe(true);
    expect(bufferApi.isEmpty(grid(['..', '.h']))).toBe(false);
  });
});

describe('bufferApi.crop·paste·clearRect', () => {
  it("일부가 범위 밖인 crop은 밖 부분이 투명이고, paste 'opaque-only'는 src 알파가 0인 위치의 dst 화소를 바꾸지 않는다", () => {
    const src = grid(['ABC', 'CAB', 'BCA']);
    const cropped = bufferApi.crop(src, { x: -1, y: 1, w: 3, h: 3 });
    expect(cropped.width).toBe(3);
    expect(cropped.height).toBe(3);
    expect(toRows(cropped)).toEqual(['.CA', '.BC', '...']);

    const dst = grid(['AAA', 'AAA']);
    const piece = grid(['Bz', '.h']);
    const rect = bufferApi.paste(dst, piece, 1, 0, 'opaque-only');
    expect(rect).toEqual({ x: 1, y: 0, w: 2, h: 2 });
    // 반투명 h는 섞지 않고 그대로 덮어쓴다
    expect(toRows(dst)).toEqual(['ABA', 'AAh']);
  });

  it('완전히 밖인 crop은 모두 투명이고 원본은 그대로다', () => {
    const src = grid(['AB', 'CA']);
    expect(toRows(bufferApi.crop(src, { x: 5, y: -4, w: 2, h: 1 }))).toEqual(['..']);
    expect(toRows(src)).toEqual(['AB', 'CA']);
  });

  it("paste 'replace'는 투명 화소까지 덮어쓰고 캔버스로 잘린 대상 영역을 돌려준다. 완전히 밖이면 null이다", () => {
    const dst = grid(['AAA', 'AAA']);
    expect(bufferApi.paste(dst, grid(['Bz', '.h']), 1, 0, 'replace')).toEqual({ x: 1, y: 0, w: 2, h: 2 });
    expect(toRows(dst)).toEqual(['ABz', 'A.h']);

    const edge = grid(['AAA', 'AAA']);
    expect(bufferApi.paste(edge, grid(['BC', 'CB']), 2, 1, 'replace')).toEqual({ x: 2, y: 1, w: 1, h: 1 });
    expect(toRows(edge)).toEqual(['AAA', 'AAB']);

    const neg = grid(['AAA', 'AAA']);
    expect(bufferApi.paste(neg, grid(['BC', 'CB']), -1, -1, 'opaque-only')).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(toRows(neg)).toEqual(['BAA', 'AAA']);

    const outside = grid(['AAA', 'AAA']);
    expect(bufferApi.paste(outside, grid(['BC']), 3, 0, 'replace')).toBeNull();
    expect(bufferApi.paste(outside, grid(['BC']), -2, 0, 'replace')).toBeNull();
    expect(toRows(outside)).toEqual(['AAA', 'AAA']);
  });

  it('같은 버퍼를 자기 자신에 겹쳐 붙여도 원래 내용 기준으로 복사한다', () => {
    const col = grid(['A', 'B', '.']);
    bufferApi.paste(col, col, 0, 1, 'replace');
    expect(toRows(col)).toEqual(['A', 'A', 'B']);

    const row = grid(['AB..']);
    bufferApi.paste(row, row, 1, 0, 'replace');
    expect(toRows(row)).toEqual(['AAB.']);
  });

  it('clearRect는 잘린 영역만 투명으로 만들고 그 영역을 돌려준다. 완전히 밖이면 null이다', () => {
    const buf = grid(['AAA', 'AAA']);
    expect(bufferApi.clearRect(buf, { x: 1, y: -1, w: 5, h: 2 })).toEqual({ x: 1, y: 0, w: 2, h: 1 });
    expect(toRows(buf)).toEqual(['A..', 'AAA']);
    expect(bufferApi.clearRect(buf, { x: 0, y: 2, w: 3, h: 3 })).toBeNull();
    expect(toRows(buf)).toEqual(['A..', 'AAA']);
  });
});

describe('bufferApi.unionRect·clipRect', () => {
  it('unionRect는 두 사각형을 모두 덮는 경계 사각형이고 null은 무시한다', () => {
    expect(bufferApi.unionRect(null, null)).toBeNull();
    expect(bufferApi.unionRect({ x: 1, y: 2, w: 3, h: 4 }, null)).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(bufferApi.unionRect(null, { x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(bufferApi.unionRect({ x: 0, y: 0, w: 1, h: 1 }, { x: 3, y: 2, w: 2, h: 2 })).toEqual({ x: 0, y: 0, w: 5, h: 4 });
  });

  it('clipRect는 (0,0,width,height) 안으로 자르고 겹치지 않으면 null이다', () => {
    expect(bufferApi.clipRect({ x: -2, y: 1, w: 5, h: 10 }, 4, 4)).toEqual({ x: 0, y: 1, w: 3, h: 3 });
    expect(bufferApi.clipRect({ x: 0, y: 0, w: 4, h: 4 }, 4, 4)).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    expect(bufferApi.clipRect({ x: 4, y: 0, w: 2, h: 2 }, 4, 4)).toBeNull();
    expect(bufferApi.clipRect({ x: -3, y: 0, w: 3, h: 2 }, 4, 4)).toBeNull();
    expect(bufferApi.clipRect({ x: 1, y: 1, w: 0, h: 2 }, 4, 4)).toBeNull();
  });
});
