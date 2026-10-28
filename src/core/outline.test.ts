import { describe, expect, it } from 'vitest';
import { outlineApi } from './outline';
import type { Neighborhood, OutlinePlacement, PixelBuffer, RGBA } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 버퍼를 만들고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
type Legend = Readonly<Record<string, RGBA>>;

const BLACK: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
const CYAN: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // #08f8f8
const MAGENTA: RGBA = { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }; // #c808f8
const TRANSPARENT: RGBA = { r: 0, g: 0, b: 0, a: 0 };

const LEGEND: Legend = {
  '.': TRANSPARENT,
  '#': { r: 200, g: 100, b: 50, a: 255 },
  k: BLACK,
  c: CYAN,
  m: MAGENTA,
  // 알파 1: 거의 투명하지만 알파 > 0이라 불투명으로 판정한다
  h: { r: 200, g: 100, b: 50, a: 1 },
  // 알파 0이지만 RGB가 0이 아닌 투명 화소
  z: { r: 255, g: 0, b: 0, a: 0 },
};

// 색 교체용 범례. a가 바꿀 색이고 b·R·G·A는 한 채널만 한 단계 다른 색이다.
// a는 검정 k와 RGBA가 같으므로 범례를 나눈다(같은 색이 두 문자에 있으면 toRows가 구분하지 못한다)
const REPLACE_LEGEND: Legend = {
  '.': TRANSPARENT,
  z: { r: 255, g: 0, b: 0, a: 0 },
  m: MAGENTA,
  a: { r: 8, g: 8, b: 8, a: 255 },
  b: { r: 8, g: 8, b: 9, a: 255 },
  R: { r: 9, g: 8, b: 8, a: 255 },
  G: { r: 8, g: 9, b: 8, a: 255 },
  A: { r: 8, g: 8, b: 8, a: 254 },
};
const FROM = REPLACE_LEGEND.a;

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

/** 격자 행에서 문자별 개수 */
function tally(rows: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) for (const ch of row) out[ch] = (out[ch] ?? 0) + 1;
  return out;
}

/** 격자 밖은 '.'(투명)으로 읽는다 */
function charAt(rows: readonly string[], x: number, y: number): string {
  if (y < 0 || y >= rows.length || x < 0 || x >= rows[y].length) return '.';
  return rows[y][x];
}

const UP_DOWN_LEFT_RIGHT: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const PLACEMENTS: readonly OutlinePlacement[] = ['outside', 'inside'];
const NEIGHBORS: readonly Neighborhood[] = [4, 8];

describe('outlineApi.outline 바깥쪽', () => {
  it('5×3 격자 가운데 화소 하나에 바깥쪽 4이웃 외곽선을 적용하면 상하좌우 4화소만 칠해지고 painted는 4다', () => {
    const buf = grid(['.....', '..#..', '.....']);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: null });
    // 칠하면서 판정하면 (1,2)·(3,2)도 칠해진다. 스냅샷 판정이라 4화소만 바뀐다
    expect(toRows(buf)).toEqual(['..k..', '.k#k.', '..k..']);
    expect(res).toEqual({ dirty: { x: 1, y: 0, w: 3, h: 3 }, painted: 4, clipped: 0 });
  });

  it('같은 입력에 바깥쪽 8이웃을 적용하면 둘레 8화소가 칠해진다', () => {
    const buf = grid(['.....', '..#..', '.....']);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 8, color: BLACK, clip: null });
    expect(toRows(buf)).toEqual(['.kkk.', '.k#k.', '.kkk.']);
    expect(res).toEqual({ dirty: { x: 1, y: 0, w: 3, h: 3 }, painted: 8, clipped: 0 });
  });

  it('알파가 1인 화소도 불투명으로 보고 둘레에 외곽선을 칠한다', () => {
    const buf = grid(['...', '.h.', '...']);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: null });
    expect(toRows(buf)).toEqual(['.k.', 'khk', '.k.']);
    expect(res.painted).toBe(4);
  });

  it('검정(#080808) 바깥쪽 4이웃 외곽선 뒤에 시안(#08f8f8) 바깥쪽 4이웃 외곽선을 적용하면, 시안 화소는 모두 원래 투명했고 검정 화소와 상하좌우로 맞닿으며 원래 실루엣 화소와는 상하좌우로 맞닿지 않는다(ASCII 기대 격자로 고정)', () => {
    const input = [
      '...........',
      '...........',
      '...........',
      '....##.....',
      '....###....',
      '.....#.....',
      '...........',
      '...........',
      '...........',
    ];
    const buf = grid(input);

    const first = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: null });
    const afterBlack = [
      '...........',
      '...........',
      '....kk.....',
      '...k##k....',
      '...k###k...',
      '....k#k....',
      '.....k.....',
      '...........',
      '...........',
    ];
    expect(toRows(buf)).toEqual(afterBlack);
    expect(first).toEqual({ dirty: { x: 3, y: 2, w: 5, h: 5 }, painted: 9, clipped: 0 });

    // 두 번째는 첫 번째 외곽선까지 포함한 실루엣을 기준으로 한다
    const second = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: CYAN, clip: null });
    const afterCyan = [
      '...........',
      '....cc.....',
      '...ckkc....',
      '..ck##kc...',
      '..ck###kc..',
      '...ck#kc...',
      '....ckc....',
      '.....c.....',
      '...........',
    ];
    const result = toRows(buf);
    expect(result).toEqual(afterCyan);
    expect(second).toEqual({ dirty: { x: 2, y: 1, w: 7, h: 7 }, painted: 13, clipped: 0 });
    expect(tally(result)).toEqual({ '.': 71, '#': 6, k: 9, c: 13 });

    // 기준 문장의 세 조건을 시안 화소마다 확인한다
    let cyanCount = 0;
    for (let y = 0; y < result.length; y++) {
      for (let x = 0; x < result[y].length; x++) {
        if (result[y][x] !== 'c') continue;
        cyanCount++;
        expect(input[y][x]).toBe('.');
        const touchesBlack = UP_DOWN_LEFT_RIGHT.some(([dx, dy]) => charAt(result, x + dx, y + dy) === 'k');
        const touchesSilhouette = UP_DOWN_LEFT_RIGHT.some(([dx, dy]) => charAt(input, x + dx, y + dy) === '#');
        expect(touchesBlack).toBe(true);
        expect(touchesSilhouette).toBe(false);
      }
    }
    expect(cyanCount).toBe(13);
  });

  it('3×3 버퍼에서 (0,0)만 불투명일 때 바깥쪽 4이웃 외곽선의 clipped는 2, 8이웃은 5다', () => {
    const four = grid(['#..', '...', '...']);
    const r4 = outlineApi.outline(four, { placement: 'outside', neighbors: 4, color: BLACK, clip: null });
    expect(toRows(four)).toEqual(['#k.', 'k..', '...']);
    expect(r4).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 2, clipped: 2 });

    const eight = grid(['#..', '...', '...']);
    const r8 = outlineApi.outline(eight, { placement: 'outside', neighbors: 8, color: BLACK, clip: null });
    expect(toRows(eight)).toEqual(['#k.', 'kk.', '...']);
    expect(r8).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 3, clipped: 5 });
  });

  it('3×3 버퍼에서 (0,0)만 불투명일 때 바깥쪽 4이웃 외곽선의 clipped는 2, 8이웃은 5다(오른쪽 아래 모서리도 같다)', () => {
    const four = grid(['...', '...', '..#']);
    expect(outlineApi.outline(four, { placement: 'outside', neighbors: 4, color: BLACK, clip: null }).clipped).toBe(2);
    const eight = grid(['...', '...', '..#']);
    expect(outlineApi.outline(eight, { placement: 'outside', neighbors: 8, color: BLACK, clip: null }).clipped).toBe(5);
  });

  it('clipped는 여러 화소와 맞닿은 캔버스 밖 위치도 한 번만 센다', () => {
    // 3×1 가로줄: 4이웃은 위 3 + 아래 3 + 좌우 2 = 8, 8이웃은 위 5 + 아래 5 + 좌우 2 = 12
    const four = grid(['###']);
    expect(outlineApi.outline(four, { placement: 'outside', neighbors: 4, color: BLACK, clip: null })).toEqual({
      dirty: null,
      painted: 0,
      clipped: 8,
    });
    const eight = grid(['###']);
    expect(outlineApi.outline(eight, { placement: 'outside', neighbors: 8, color: BLACK, clip: null })).toEqual({
      dirty: null,
      painted: 0,
      clipped: 12,
    });

    // 1×1 문서: 4이웃 4, 8이웃 8
    expect(outlineApi.outline(grid(['#']), { placement: 'outside', neighbors: 4, color: BLACK, clip: null }).clipped).toBe(4);
    expect(outlineApi.outline(grid(['#']), { placement: 'outside', neighbors: 8, color: BLACK, clip: null }).clipped).toBe(8);
  });

  it('clip이 있으면 clip 밖 화소는 투명으로 판정하고 바꾸지 않는다', () => {
    const rows = ['#....', '.....', '...#.'];

    // clip 없이: (0,0) 둘레와 (3,2) 둘레를 모두 칠하고, 캔버스 밖 (-1,0)·(0,-1)·(3,3)을 센다
    const free = grid(rows);
    expect(outlineApi.outline(free, { placement: 'outside', neighbors: 4, color: BLACK, clip: null })).toEqual({
      dirty: { x: 0, y: 0, w: 5, h: 3 },
      painted: 5,
      clipped: 3,
    });
    expect(toRows(free)).toEqual(['#k...', 'k..k.', '..k#k']);

    // clip x1~4: (0,0)은 clip 밖이라 투명으로 보므로 (1,0)을 칠하지 않고, (0,1)은 clip 밖이라 바꾸지 않는다.
    // 잘림은 clip 안 (3,2) 아래의 캔버스 밖 (3,3) 하나만 센다. clip 밖 (0,0) 둘레의 (-1,0)·(0,-1)은 세지 않는다
    const clipped = grid(rows);
    expect(
      outlineApi.outline(clipped, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 1, y: 0, w: 4, h: 3 } }),
    ).toEqual({ dirty: { x: 2, y: 1, w: 3, h: 2 }, painted: 3, clipped: 1 });
    expect(toRows(clipped)).toEqual(['#....', '...k.', '..k#k']);
  });

  it('clipped는 clip이 캔버스 밖으로 걸쳐 있어도 같은 규칙으로 센다', () => {
    // clip이 위쪽으로만 캔버스 밖에 걸쳐도 (0,0)이 clip 안이므로 위 (0,-1)과 왼쪽 (-1,0)을 모두 센다
    const top = grid(['#..', '...', '...']);
    const r2 = outlineApi.outline(top, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 0, y: -1, w: 3, h: 4 } });
    expect(toRows(top)).toEqual(['#k.', 'k..', '...']);
    expect(r2).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 2, clipped: 2 });

    // clip이 왼쪽 위로 캔버스 밖에 걸쳐도 같다
    const corner4 = grid(['#..', '...', '...']);
    expect(
      outlineApi.outline(corner4, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: -1, y: -1, w: 3, h: 3 } }).clipped,
    ).toBe(2);
    const corner8 = grid(['#..', '...', '...']);
    expect(
      outlineApi.outline(corner8, { placement: 'outside', neighbors: 8, color: BLACK, clip: { x: -1, y: -1, w: 3, h: 3 } }).clipped,
    ).toBe(5);
  });
});

// 개정 3: 선택 영역은 문서 안으로 잘리므로 캔버스 밖 위치는 늘 clip 밖이다.
// 그래도 clip 안 불투명 화소의 캔버스 밖 이웃은 잘림으로 센다
describe('outlineApi.outline 선택 영역이 있을 때 잘림 수', () => {
  it('3×3 버퍼에서 (0,0)만 불투명이고 clip {x:0,y:0,w:3,h:3}(전체 선택)이면 바깥쪽 4이웃 clipped가 2, 8이웃 clipped가 5로 clip null일 때와 같다', () => {
    const FULL = { x: 0, y: 0, w: 3, h: 3 };

    const four = grid(['#..', '...', '...']);
    const r4 = outlineApi.outline(four, { placement: 'outside', neighbors: 4, color: BLACK, clip: FULL });
    expect(toRows(four)).toEqual(['#k.', 'k..', '...']);
    expect(r4).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 2, clipped: 2 });

    const eight = grid(['#..', '...', '...']);
    const r8 = outlineApi.outline(eight, { placement: 'outside', neighbors: 8, color: BLACK, clip: FULL });
    expect(toRows(eight)).toEqual(['#k.', 'kk.', '...']);
    expect(r8).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 3, clipped: 5 });

    // 같은 입력에 clip null을 적용한 결과와 버퍼·반환값이 모두 같다
    const four0 = grid(['#..', '...', '...']);
    expect(outlineApi.outline(four0, { placement: 'outside', neighbors: 4, color: BLACK, clip: null })).toEqual(r4);
    expect(toRows(four0)).toEqual(toRows(four));
    const eight0 = grid(['#..', '...', '...']);
    expect(outlineApi.outline(eight0, { placement: 'outside', neighbors: 8, color: BLACK, clip: null })).toEqual(r8);
    expect(toRows(eight0)).toEqual(toRows(eight));
  });

  it('3×3 버퍼에서 (0,0)만 불투명이고 clip {x:0,y:0,w:2,h:2}면 바깥쪽 4이웃 결과가 painted 2, clipped 2이고 (1,0)과 (0,1)만 칠해진다', () => {
    const buf = grid(['#..', '...', '...']);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 0, y: 0, w: 2, h: 2 } });
    expect(toRows(buf)).toEqual(['#k.', 'k..', '...']);
    expect(res).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 2, clipped: 2 });
  });

  it('3×3 버퍼에서 (0,0)과 (2,2)가 불투명이고 clip {x:1,y:1,w:2,h:2}면 바깥쪽 4이웃 clipped가 2((3,2),(2,3))다. clip 밖 (0,0) 둘레의 캔버스 밖 위치는 세지 않는다', () => {
    const four = grid(['#..', '...', '..#']);
    const r4 = outlineApi.outline(four, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 1, y: 1, w: 2, h: 2 } });
    // (0,0)은 clip 밖이라 투명으로 보므로 (1,0)·(0,1)도 칠하지 않는다
    expect(toRows(four)).toEqual(['#..', '..k', '.k#']);
    expect(r4).toEqual({ dirty: { x: 1, y: 1, w: 2, h: 2 }, painted: 2, clipped: 2 });

    // clip null이면 (0,0) 둘레 (-1,0)·(0,-1)까지 세어 4다
    const free = grid(['#..', '...', '..#']);
    expect(outlineApi.outline(free, { placement: 'outside', neighbors: 4, color: BLACK, clip: null }).clipped).toBe(4);
  });

  it('3×3 버퍼에서 (0,0)과 (2,2)가 불투명이고 clip {x:1,y:1,w:2,h:2}면 바깥쪽 4이웃 clipped가 2((3,2),(2,3))다. clip 밖 (0,0) 둘레의 캔버스 밖 위치는 세지 않는다(8이웃)', () => {
    // 8이웃: (2,2) 둘레의 캔버스 밖 (3,1)·(3,2)·(3,3)·(2,3)·(1,3) 다섯 곳만 센다
    const eight = grid(['#..', '...', '..#']);
    const r8 = outlineApi.outline(eight, { placement: 'outside', neighbors: 8, color: BLACK, clip: { x: 1, y: 1, w: 2, h: 2 } });
    expect(toRows(eight)).toEqual(['#..', '.kk', '.k#']);
    expect(r8).toEqual({ dirty: { x: 1, y: 1, w: 2, h: 2 }, painted: 3, clipped: 5 });
  });

  it('5×5 버퍼에서 (2,2)만 불투명이고 clip {x:2,y:2,w:1,h:1}이면 painted 0, clipped 0이다(clip 때문에 칠하지 않은 캔버스 안 위치는 세지 않는다)', () => {
    const rows = ['.....', '.....', '..#..', '.....', '.....'];
    for (const neighbors of NEIGHBORS) {
      const buf = grid(rows);
      const res = outlineApi.outline(buf, { placement: 'outside', neighbors, color: BLACK, clip: { x: 2, y: 2, w: 1, h: 1 } });
      expect(res).toEqual({ dirty: null, painted: 0, clipped: 0 });
      expect(toRows(buf)).toEqual(rows);
    }
  });

  it('5×5 버퍼에서 (2,2)만 불투명이고 clip {x:2,y:2,w:1,h:1}이면 painted 0, clipped 0이다(clip 때문에 칠하지 않은 캔버스 안 위치는 세지 않는다)(가장자리 화소)', () => {
    // (0,0)만 clip 안: 캔버스 안 (1,0)·(0,1)은 clip 때문에 칠하지 않고 세지도 않는다. 캔버스 밖 (-1,0)·(0,-1)만 센다
    const buf = grid(['#..', '...', '...']);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 0, y: 0, w: 1, h: 1 } });
    expect(res).toEqual({ dirty: null, painted: 0, clipped: 2 });
    expect(toRows(buf)).toEqual(['#..', '...', '...']);

    // clip이 캔버스와 겹치지 않으면 판정할 불투명 화소가 없어 잘림도 0이다
    const away = grid(['#..', '...', '...']);
    expect(
      outlineApi.outline(away, { placement: 'outside', neighbors: 8, color: BLACK, clip: { x: 10, y: 10, w: 2, h: 2 } }),
    ).toEqual({ dirty: null, painted: 0, clipped: 0 });
    expect(toRows(away)).toEqual(['#..', '...', '...']);

    // 안쪽 외곽선은 clip이 있어도 잘림이 0이다
    const inner = grid(['#..', '...', '...']);
    expect(
      outlineApi.outline(inner, { placement: 'inside', neighbors: 8, color: BLACK, clip: { x: 0, y: 0, w: 3, h: 3 } }),
    ).toEqual({ dirty: { x: 0, y: 0, w: 1, h: 1 }, painted: 1, clipped: 0 });
    expect(toRows(inner)).toEqual(['k..', '...', '...']);
  });

  it('clip이 null인 기존 clipped 테스트(3×3 모서리 4이웃 2·8이웃 5, 1×1 버퍼 4·8, 여러 화소와 맞닿은 위치를 한 번만 세기)가 그대로 통과한다', () => {
    // 기대값은 손으로 센 값이다. 각 행: 입력 격자, 이웃, 잘림 수
    const table: readonly (readonly [readonly string[], Neighborhood, number])[] = [
      [['#..', '...', '...'], 4, 2],
      [['#..', '...', '...'], 8, 5],
      [['...', '...', '..#'], 4, 2],
      [['...', '...', '..#'], 8, 5],
      [['#'], 4, 4],
      [['#'], 8, 8],
      [['###'], 4, 8],
      [['###'], 8, 12],
    ];
    for (const [rows, neighbors, expected] of table) {
      const res = outlineApi.outline(grid(rows), { placement: 'outside', neighbors, color: BLACK, clip: null });
      expect(res.clipped).toBe(expected);
    }
  });

  it('(브라우저) 32×32 문서 (0,0)에 화소를 칠하고 Ctrl+A로 모두 선택한 뒤 바깥쪽 4이웃 외곽선을 적용하면 상태 표시줄 알림이 warn이고 문구에 잘린 화소 수 2가 들어간다(외곽선 계산 부분)', () => {
    // Ctrl+A(selection.selectAll)는 선택 영역 {0,0,32,32}를 만들고 액션은 그것을 clip으로 넘긴다.
    // 알림 수준과 문구는 actions.ts가 clipped > 0으로 정한다. 여기서는 clipped가 2로 나오는지 본다
    const rows: string[] = [];
    for (let y = 0; y < 32; y++) rows.push((y === 0 ? '#' : '.') + '.'.repeat(31));
    const buf = grid(rows);
    const res = outlineApi.outline(buf, { placement: 'outside', neighbors: 4, color: BLACK, clip: { x: 0, y: 0, w: 32, h: 32 } });
    expect(res).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, painted: 2, clipped: 2 });
    const out = toRows(buf);
    expect(out[0]).toBe('#k' + '.'.repeat(30));
    expect(out[1]).toBe('k' + '.'.repeat(31));
    expect(tally(out)).toEqual({ '#': 1, k: 2, '.': 32 * 32 - 3 });
  });
});

describe('outlineApi.outline 안쪽', () => {
  it('5×5 가운데 3×3 불투명 블록에 안쪽 4이웃 외곽선을 적용하면 테두리 8화소만 바뀌고 가운데 화소는 그대로다. 블록이 캔버스 가장자리에 닿으면 가장자리 화소도 테두리로 본다', () => {
    const buf = grid(['.....', '.###.', '.###.', '.###.', '.....']);
    const res = outlineApi.outline(buf, { placement: 'inside', neighbors: 4, color: BLACK, clip: null });
    expect(toRows(buf)).toEqual(['.....', '.kkk.', '.k#k.', '.kkk.', '.....']);
    expect(res).toEqual({ dirty: { x: 1, y: 1, w: 3, h: 3 }, painted: 8, clipped: 0 });
  });

  it('5×5 가운데 3×3 불투명 블록에 안쪽 4이웃 외곽선을 적용하면 테두리 8화소만 바뀌고 가운데 화소는 그대로다. 블록이 캔버스 가장자리에 닿으면 가장자리 화소도 테두리로 본다(가장자리)', () => {
    const corner = grid(['###.', '###.', '###.', '....']);
    const r1 = outlineApi.outline(corner, { placement: 'inside', neighbors: 4, color: BLACK, clip: null });
    expect(toRows(corner)).toEqual(['kkk.', 'k#k.', 'kkk.', '....']);
    expect(r1).toEqual({ dirty: { x: 0, y: 0, w: 3, h: 3 }, painted: 8, clipped: 0 });

    const full = grid(['###', '###', '###']);
    const r2 = outlineApi.outline(full, { placement: 'inside', neighbors: 4, color: BLACK, clip: null });
    expect(toRows(full)).toEqual(['kkk', 'k#k', 'kkk']);
    expect(r2).toEqual({ dirty: { x: 0, y: 0, w: 3, h: 3 }, painted: 8, clipped: 0 });

    // 1×1 문서: 둘레가 모두 캔버스 밖이라 유일한 화소가 테두리다
    const one = grid(['#']);
    expect(outlineApi.outline(one, { placement: 'inside', neighbors: 4, color: BLACK, clip: null })).toEqual({
      dirty: { x: 0, y: 0, w: 1, h: 1 },
      painted: 1,
      clipped: 0,
    });
    expect(toRows(one)).toEqual(['k']);
  });

  it('안쪽 외곽선은 4이웃과 8이웃의 결과가 다르다(십자 모양)', () => {
    const plus = ['.....', '..#..', '.###.', '..#..', '.....'];
    const four = grid(plus);
    expect(outlineApi.outline(four, { placement: 'inside', neighbors: 4, color: BLACK, clip: null }).painted).toBe(4);
    expect(toRows(four)).toEqual(['.....', '..k..', '.k#k.', '..k..', '.....']);

    const eight = grid(plus);
    expect(outlineApi.outline(eight, { placement: 'inside', neighbors: 8, color: BLACK, clip: null }).painted).toBe(5);
    expect(toRows(eight)).toEqual(['.....', '..k..', '.kkk.', '..k..', '.....']);
  });

  it('안쪽 외곽선 색이 투명이어도 스냅샷으로 판정해 테두리만 바뀐다', () => {
    // 칠하면서 판정하면 지운 테두리 때문에 가운데도 테두리로 보여 모두 지워진다
    const buf = grid(['.....', '.###.', '.###.', '.###.', '.....']);
    const res = outlineApi.outline(buf, { placement: 'inside', neighbors: 4, color: TRANSPARENT, clip: null });
    expect(toRows(buf)).toEqual(['.....', '.....', '..#..', '.....', '.....']);
    expect(res.painted).toBe(8);
  });

  it('안쪽 외곽선에서 clip 밖 화소는 투명으로 판정하고 바꾸지 않는다', () => {
    const buf = grid(['#####', '#####', '#####', '#####', '#####']);
    const res = outlineApi.outline(buf, { placement: 'inside', neighbors: 4, color: BLACK, clip: { x: 1, y: 1, w: 3, h: 3 } });
    expect(toRows(buf)).toEqual(['#####', '#kkk#', '#k#k#', '#kkk#', '#####']);
    expect(res).toEqual({ dirty: { x: 1, y: 1, w: 3, h: 3 }, painted: 8, clipped: 0 });
  });
});

describe('outlineApi.outline 빈 버퍼', () => {
  it('모두 투명한 버퍼에 외곽선을 적용하면 painted 0, dirty null, clipped 0이다', () => {
    for (const placement of PLACEMENTS) {
      for (const neighbors of NEIGHBORS) {
        for (const rows of [['...', '...', '...'], ['z.z', '.z.'], ['.']]) {
          const buf = grid(rows);
          const before = Uint8ClampedArray.from(buf.data);
          const res = outlineApi.outline(buf, { placement, neighbors, color: BLACK, clip: null });
          expect(res).toEqual({ dirty: null, painted: 0, clipped: 0 });
          expect(buf.data).toEqual(before);
        }
      }
    }
  });
});

describe('outlineApi.replaceColor', () => {
  const INPUT = ['aab.a', 'AaRa.', 'Gaa.a'];

  it('replaceColor는 from과 RGBA가 정확히 같은 화소만 바꾸고 count는 바꾼 화소 수와 같으며 다른 색 화소 수는 그대로다. clip 밖은 바꾸지 않는다', () => {
    expect(tally(INPUT)).toEqual({ a: 8, b: 1, A: 1, R: 1, G: 1, '.': 3 });
    const buf = grid(INPUT, REPLACE_LEGEND);
    const res = outlineApi.replaceColor(buf, FROM, MAGENTA, null);
    const result = toRows(buf, REPLACE_LEGEND);
    expect(result).toEqual(['mmb.m', 'AmRm.', 'Gmm.m']);
    expect(res).toEqual({ dirty: { x: 0, y: 0, w: 5, h: 3 }, count: 8 });
    // 바뀐 색 a 8개가 m 8개가 되고, 한 단계 다른 색들과 투명은 개수가 그대로다
    expect(tally(result)).toEqual({ m: 8, b: 1, A: 1, R: 1, G: 1, '.': 3 });
  });

  it('replaceColor는 from과 RGBA가 정확히 같은 화소만 바꾸고 count는 바꾼 화소 수와 같으며 다른 색 화소 수는 그대로다. clip 밖은 바꾸지 않는다(clip)', () => {
    const buf = grid(INPUT, REPLACE_LEGEND);
    const res = outlineApi.replaceColor(buf, FROM, MAGENTA, { x: 1, y: 0, w: 2, h: 2 });
    expect(toRows(buf, REPLACE_LEGEND)).toEqual(['amb.a', 'AmRa.', 'Gaa.a']);
    expect(res).toEqual({ dirty: { x: 1, y: 0, w: 1, h: 2 }, count: 2 });

    // 캔버스와 겹치지 않는 clip이면 아무것도 바꾸지 않는다
    const away = grid(INPUT, REPLACE_LEGEND);
    expect(outlineApi.replaceColor(away, FROM, MAGENTA, { x: 10, y: 10, w: 2, h: 2 })).toEqual({ dirty: null, count: 0 });
    expect(toRows(away, REPLACE_LEGEND)).toEqual(INPUT);
  });

  it('replaceColor는 from과 RGBA가 정확히 같은 화소만 바꾸고 count는 바꾼 화소 수와 같으며 다른 색 화소 수는 그대로다. clip 밖은 바꾸지 않는다(투명 from, 같은 from·to)', () => {
    // (0,0,0,0)만 바꾸고 RGB가 다른 투명 화소 (255,0,0,0)은 그대로 둔다
    const buf = grid(['.z', 'z.'], REPLACE_LEGEND);
    expect(outlineApi.replaceColor(buf, TRANSPARENT, MAGENTA, null)).toEqual({ dirty: { x: 0, y: 0, w: 2, h: 2 }, count: 2 });
    expect(toRows(buf, REPLACE_LEGEND)).toEqual(['mz', 'zm']);

    const same = grid(INPUT, REPLACE_LEGEND);
    expect(outlineApi.replaceColor(same, FROM, FROM, null)).toEqual({ dirty: null, count: 0 });
    expect(toRows(same, REPLACE_LEGEND)).toEqual(INPUT);

    const none = grid(['bRG'], REPLACE_LEGEND);
    expect(outlineApi.replaceColor(none, FROM, MAGENTA, null)).toEqual({ dirty: null, count: 0 });
    expect(toRows(none, REPLACE_LEGEND)).toEqual(['bRG']);
  });
});
