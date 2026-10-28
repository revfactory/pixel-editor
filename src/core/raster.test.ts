import { describe, expect, it } from 'vitest';
import { rasterApi } from './raster';
import type { BrushSize, PixelBuffer, PixelPerfectFilter, PlotOptions, Point, RGBA } from './types';
import { TRANSPARENT } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 버퍼를 만들고, 결과 버퍼를 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
type Legend = Readonly<Record<string, RGBA>>;

const INK: RGBA = { r: 8, g: 248, b: 248, a: 255 };
const LEGEND: Legend = {
  '.': TRANSPARENT,
  '#': INK,
  o: { r: 200, g: 30, b: 30, a: 255 },
  h: { r: 30, g: 200, b: 30, a: 128 },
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

function copyOf(buf: PixelBuffer): PixelBuffer {
  return { width: buf.width, height: buf.height, data: new Uint8ClampedArray(buf.data) };
}

/** 점 목록을 (x0,y0)에서 시작하는 w×h 격자에 '#'으로 찍는다. 상자 밖 점이나 중복 점이 있으면 실패한다 */
function shape(points: readonly Point[], x0: number, y0: number, w: number, h: number): string[] {
  const cells = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  for (const p of points) {
    const x = p.x - x0;
    const y = p.y - y0;
    if (x < 0 || y < 0 || x >= w || y >= h) throw new Error(`상자 밖 점 (${p.x},${p.y})`);
    if (cells[y][x] === '#') throw new Error(`중복 점 (${p.x},${p.y})`);
    cells[y][x] = '#';
  }
  return cells.map((r) => r.join(''));
}

function keyOf(p: Point): string {
  return `${p.x},${p.y}`;
}

function keySet(points: readonly Point[]): Set<string> {
  return new Set(points.map(keyOf));
}

function sortedKeys(points: readonly Point[]): string[] {
  return [...keySet(points)].sort();
}

const PLAIN: PlotOptions = { brushSize: 1, mirrorAxis2: null, clip: null };

/**
 * 펜이 쓰는 방식 그대로 획을 처리한다: add는 plot, remove는 획 시작 스냅샷 기준 restore, 둘 다 같은 PlotOptions.
 * filterAxis는 필터에 넘길 축 값이다(보통 opts.mirrorAxis2와 같다)
 */
function penStroke(
  snapshot: PixelBuffer,
  pts: readonly Point[],
  opts: PlotOptions,
  filterAxis: number | null,
): {
  buf: PixelBuffer;
  filter: PixelPerfectFilter;
  results: Array<{ readonly add: Point | null; readonly remove: Point | null }>;
} {
  const buf = copyOf(snapshot);
  const filter = rasterApi.createPixelPerfect(filterAxis);
  const results = pts.map((p) => {
    const r = filter.push(p);
    if (r.remove !== null) rasterApi.restore(buf, snapshot, [r.remove], opts);
    if (r.add !== null) rasterApi.plot(buf, [r.add], INK, opts);
    return r;
  });
  return { buf, filter, results };
}

/** 고정 시드 난수(mulberry32). 같은 시드면 항상 같은 획이 나와 실패를 재현할 수 있다 */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 한 칸씩(8방향 또는 제자리) 움직이는 획. 펜이 직선 보간한 뒤 필터에 넣는 점열과 같은 꼴이다 */
function randomWalk(rnd: () => number, steps: number, w: number, h: number): Point[] {
  let x = Math.floor(rnd() * w);
  let y = Math.floor(rnd() * h);
  const out: Point[] = [{ x, y }];
  for (let i = 0; i < steps; i++) {
    x = Math.min(w - 1, Math.max(0, x + Math.floor(rnd() * 3) - 1));
    y = Math.min(h - 1, Math.max(0, y + Math.floor(rnd() * 3) - 1));
    out.push({ x, y });
  }
  return out;
}

/** 획 시작 전 셀. 불투명·반투명 화소를 섞어 restore가 투명이 아니라 원래 값으로 되돌리는지 함께 본다 */
function randomSnapshot(rnd: () => number, w: number, h: number): PixelBuffer {
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) {
      const r = rnd();
      row += r < 0.2 ? 'o' : r < 0.3 ? 'h' : '.';
    }
    rows.push(row);
  }
  return grid(rows);
}

function sameBytes(a: PixelBuffer, b: PixelBuffer): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

describe('line', () => {
  it('line({x:0,y:0},{x:3,y:1})은 [(0,0),(1,0),(2,1),(3,1)]을 이 순서로 돌려준다', () => {
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 3, y: 1 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);
  });

  it('반대 방향 (3,1)→(0,0), 가파른 선, 45도 선, 음의 좌표로 가는 선도 a에서 b까지 순서대로 돌려준다', () => {
    expect(rasterApi.line({ x: 3, y: 1 }, { x: 0, y: 0 })).toEqual([
      { x: 3, y: 1 },
      { x: 2, y: 1 },
      { x: 1, y: 0 },
      { x: 0, y: 0 },
    ]);
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 1, y: 3 })).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 1 },
      { x: 1, y: 2 },
      { x: 1, y: 3 },
    ]);
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 3, y: 3 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 3, y: 3 },
    ]);
    expect(rasterApi.line({ x: 1, y: 2 }, { x: -2, y: 2 })).toEqual([
      { x: 1, y: 2 },
      { x: 0, y: 2 },
      { x: -1, y: 2 },
      { x: -2, y: 2 },
    ]);
  });

  it('오차가 dy와 같아지는 단계(e2 == dy)에서는 x도 움직인다: line({x:0,y:0},{x:3,y:4})는 [(0,0),(1,1),(2,2),(2,3),(3,4)]', () => {
    // algorithms.md 2절 의사 코드를 손으로 따라간 값. 두 번째 단계에서 e2 = dy = -4라 'e2 >= dy'가 참이다
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 3, y: 4 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 4 },
    ]);
    // 반대 방향도 같은 경계 처리를 거쳐 b에서 a로 간다
    expect(rasterApi.line({ x: 3, y: 4 }, { x: 0, y: 0 })).toEqual([
      { x: 3, y: 4 },
      { x: 2, y: 3 },
      { x: 1, y: 2 },
      { x: 1, y: 1 },
      { x: 0, y: 0 },
    ]);
  });

  it('line(a, a)는 점 a 하나만, line({x:0,y:0},{x:0,y:4})는 (0,0)~(0,4) 다섯 점을 돌려준다', () => {
    expect(rasterApi.line({ x: 5, y: 7 }, { x: 5, y: 7 })).toEqual([{ x: 5, y: 7 }]);
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 0, y: 4 })).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: 2 },
      { x: 0, y: 3 },
      { x: 0, y: 4 },
    ]);
  });

  it('긴 선의 이웃한 두 점은 끊김 없이 8방향으로 붙어 있고 끝점에서 끝난다', () => {
    const pts = rasterApi.line({ x: -3, y: 2 }, { x: 40, y: -11 });
    expect(pts[0]).toEqual({ x: -3, y: 2 });
    expect(pts[pts.length - 1]).toEqual({ x: 40, y: -11 });
    expect(pts.length).toBe(44);
    for (let i = 1; i < pts.length; i++) {
      expect(Math.max(Math.abs(pts[i].x - pts[i - 1].x), Math.abs(pts[i].y - pts[i - 1].y))).toBe(1);
    }
  });

  it('정수가 아닌 좌표는 무한 반복 대신 RangeError를 던진다', () => {
    expect(() => rasterApi.line({ x: 0.5, y: 0 }, { x: 3, y: 1 })).toThrow(RangeError);
    expect(() => rasterApi.line({ x: 0, y: 0 }, { x: Number.NaN, y: 1 })).toThrow(RangeError);
  });
});

describe('rect', () => {
  it('rect({0,0},{3,3},false)는 테두리 12점, filled면 16점이며 a와 b를 바꿔 넣어도 같은 점 집합이다', () => {
    const outline = rasterApi.rect({ x: 0, y: 0 }, { x: 3, y: 3 }, false);
    expect(outline).toHaveLength(12);
    expect(shape(outline, 0, 0, 4, 4)).toEqual([
      '####',
      '#..#',
      '#..#',
      '####',
    ]);
    const filled = rasterApi.rect({ x: 0, y: 0 }, { x: 3, y: 3 }, true);
    expect(filled).toHaveLength(16);
    expect(shape(filled, 0, 0, 4, 4)).toEqual([
      '####',
      '####',
      '####',
      '####',
    ]);
    expect(sortedKeys(rasterApi.rect({ x: 3, y: 3 }, { x: 0, y: 0 }, false))).toEqual(sortedKeys(outline));
    expect(sortedKeys(rasterApi.rect({ x: 3, y: 3 }, { x: 0, y: 0 }, true))).toEqual(sortedKeys(filled));
    // 반대 대각선 두 점으로 지정해도 같은 상자다
    expect(sortedKeys(rasterApi.rect({ x: 0, y: 3 }, { x: 3, y: 0 }, false))).toEqual(sortedKeys(outline));
  });

  it('너비·높이가 1이나 2인 사각형도 중복 없이 상자 안 화소를 돌려준다', () => {
    expect(shape(rasterApi.rect({ x: 2, y: 0 }, { x: 2, y: 3 }, false), 2, 0, 1, 4)).toEqual(['#', '#', '#', '#']);
    expect(shape(rasterApi.rect({ x: 0, y: 1 }, { x: 4, y: 1 }, false), 0, 1, 5, 1)).toEqual(['#####']);
    expect(shape(rasterApi.rect({ x: 0, y: 0 }, { x: 1, y: 1 }, false), 0, 0, 2, 2)).toEqual(['##', '##']);
    expect(shape(rasterApi.rect({ x: 0, y: 0 }, { x: 4, y: 1 }, false), 0, 0, 5, 2)).toEqual(['#####', '#####']);
    expect(rasterApi.rect({ x: 1, y: 1 }, { x: 1, y: 1 }, false)).toEqual([{ x: 1, y: 1 }]);
  });

  it('음의 좌표에 걸친 5×3 사각형 테두리', () => {
    expect(shape(rasterApi.rect({ x: 2, y: 0 }, { x: -2, y: -2 }, false), -2, -2, 5, 3)).toEqual([
      '#####',
      '#...#',
      '#####',
    ]);
  });
});

describe('ellipse', () => {
  it('ellipse({0,0},{3,3},false) 결과는 x→3-x 반사와 y→3-y 반사에 대해 각각 같은 집합이고, 모든 점이 상자 안에 있으며 상자의 각 행에 점이 하나 이상 있다. 5×3 상자({0,0},{4,2})도 좌우·상하 대칭이다', () => {
    const e44 = rasterApi.ellipse({ x: 0, y: 0 }, { x: 3, y: 3 }, false);
    // shape는 상자 밖 점과 중복 점이 있으면 실패한다
    expect(shape(e44, 0, 0, 4, 4)).toEqual([
      '.##.',
      '#..#',
      '#..#',
      '.##.',
    ]);
    const s44 = keySet(e44);
    expect(keySet(e44.map((p) => ({ x: 3 - p.x, y: p.y })))).toEqual(s44);
    expect(keySet(e44.map((p) => ({ x: p.x, y: 3 - p.y })))).toEqual(s44);
    for (let y = 0; y <= 3; y++) expect(e44.some((p) => p.y === y)).toBe(true);

    const e53 = rasterApi.ellipse({ x: 0, y: 0 }, { x: 4, y: 2 }, false);
    expect(shape(e53, 0, 0, 5, 3)).toEqual([
      '.###.',
      '#...#',
      '.###.',
    ]);
    const s53 = keySet(e53);
    expect(keySet(e53.map((p) => ({ x: 4 - p.x, y: p.y })))).toEqual(s53);
    expect(keySet(e53.map((p) => ({ x: p.x, y: 2 - p.y })))).toEqual(s53);
  });

  it('짝수·홀수 크기 타원의 화소 배치(6×6, 8×8, 7×4, 9×5)', () => {
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 5, y: 5 }, false), 0, 0, 6, 6)).toEqual([
      '..##..',
      '.#..#.',
      '#....#',
      '#....#',
      '.#..#.',
      '..##..',
    ]);
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 7, y: 7 }, false), 0, 0, 8, 8)).toEqual([
      '..####..',
      '.#....#.',
      '#......#',
      '#......#',
      '#......#',
      '#......#',
      '.#....#.',
      '..####..',
    ]);
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 6, y: 3 }, false), 0, 0, 7, 4)).toEqual([
      '.#####.',
      '#.....#',
      '#.....#',
      '.#####.',
    ]);
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 8, y: 4 }, false), 0, 0, 9, 5)).toEqual([
      '..#####..',
      '.#.....#.',
      '#.......#',
      '.#.....#.',
      '..#####..',
    ]);
  });

  it('a, b를 바꾸거나 음의 좌표로 옮겨도 같은 모양이다', () => {
    const base = sortedKeys(rasterApi.ellipse({ x: 0, y: 0 }, { x: 3, y: 3 }, false));
    expect(sortedKeys(rasterApi.ellipse({ x: 3, y: 3 }, { x: 0, y: 0 }, false))).toEqual(base);
    expect(sortedKeys(rasterApi.ellipse({ x: 3, y: 0 }, { x: 0, y: 3 }, false))).toEqual(base);
    expect(shape(rasterApi.ellipse({ x: -2, y: -1 }, { x: 1, y: 2 }, false), -2, -1, 4, 4)).toEqual([
      '.##.',
      '#..#',
      '#..#',
      '.##.',
    ]);
  });

  it('ellipse({0,0},{0,4},false)처럼 너비가 1이면 상자 안 5점을 모두 돌려준다', () => {
    const tall = rasterApi.ellipse({ x: 0, y: 0 }, { x: 0, y: 4 }, false);
    expect(tall).toHaveLength(5);
    expect(shape(tall, 0, 0, 1, 5)).toEqual(['#', '#', '#', '#', '#']);
    // 높이가 1인 경우와 1×1 상자도 같은 규칙이다
    expect(shape(rasterApi.ellipse({ x: 3, y: 2 }, { x: 0, y: 2 }, false), 0, 2, 4, 1)).toEqual(['####']);
    expect(rasterApi.ellipse({ x: 7, y: 7 }, { x: 7, y: 7 }, true)).toEqual([{ x: 7, y: 7 }]);
  });

  it('ellipse(…,true)는 같은 상자의 false 결과를 모두 포함하고 각 행의 점이 끊김 없이 이어진다', () => {
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 3, y: 3 }, true), 0, 0, 4, 4)).toEqual([
      '.##.',
      '####',
      '####',
      '.##.',
    ]);
    expect(shape(rasterApi.ellipse({ x: 0, y: 0 }, { x: 4, y: 2 }, true), 0, 0, 5, 3)).toEqual([
      '.###.',
      '#####',
      '.###.',
    ]);
    const boxes: Array<[number, number]> = [
      [4, 4],
      [5, 3],
      [6, 6],
      [7, 4],
      [9, 5],
      [12, 7],
      [16, 16],
      [3, 11],
    ];
    for (const [w, h] of boxes) {
      const outline = rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false);
      const filled = rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, true);
      const filledSet = keySet(filled);
      expect(filledSet.size).toBe(filled.length);
      for (const p of outline) expect(filledSet.has(keyOf(p))).toBe(true);
      for (let y = 0; y < h; y++) {
        const xs = filled.filter((p) => p.y === y).map((p) => p.x);
        expect(xs.length).toBeGreaterThan(0);
        // 끊김이 없으면 개수 = 오른쪽 끝 - 왼쪽 끝 + 1
        expect(Math.max(...xs) - Math.min(...xs) + 1).toBe(xs.length);
      }
    }
  });

  it('1~24 크기의 모든 상자에서 중복 없음, 상자 안, 좌우·상하 대칭, 모든 행과 열에 점이 있다', () => {
    for (let w = 1; w <= 24; w++) {
      for (let h = 1; h <= 24; h++) {
        for (const filled of [false, true]) {
          const pts = rasterApi.ellipse({ x: 10, y: -5 }, { x: 10 + w - 1, y: -5 + h - 1 }, filled);
          const set = keySet(pts);
          const label = `${w}×${h} ${filled ? '채움' : '테두리'}`;
          expect(set.size, label).toBe(pts.length);
          for (const p of pts) {
            const inside = p.x >= 10 && p.x <= 10 + w - 1 && p.y >= -5 && p.y <= -5 + h - 1;
            expect(inside, label).toBe(true);
            expect(set.has(keyOf({ x: 20 + w - 1 - p.x, y: p.y })), label).toBe(true);
            expect(set.has(keyOf({ x: p.x, y: -10 + h - 1 - p.y })), label).toBe(true);
          }
          for (let y = -5; y <= -5 + h - 1; y++) expect(pts.some((p) => p.y === y), label).toBe(true);
          for (let x = 10; x <= 10 + w - 1; x++) expect(pts.some((p) => p.x === x), label).toBe(true);
        }
      }
    }
  });
});

describe('constrainSquare', () => {
  it('constrainSquare({0,0},{5,-2})는 (5,-5), constrainSquare({2,2},{0,3})는 (0,4)다', () => {
    expect(rasterApi.constrainSquare({ x: 0, y: 0 }, { x: 5, y: -2 })).toEqual({ x: 5, y: -5 });
    expect(rasterApi.constrainSquare({ x: 2, y: 2 }, { x: 0, y: 3 })).toEqual({ x: 0, y: 4 });
  });

  it('한 축 변화가 0이면 그 축은 양의 방향으로 정사각형을 만들고, a=b면 a를 돌려준다', () => {
    expect(rasterApi.constrainSquare({ x: 0, y: 0 }, { x: 0, y: 3 })).toEqual({ x: 3, y: 3 });
    expect(rasterApi.constrainSquare({ x: 4, y: 4 }, { x: 1, y: 4 })).toEqual({ x: 1, y: 7 });
    expect(rasterApi.constrainSquare({ x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
  });
});

describe('stamp', () => {
  it('stamp({5,5},1)은 [(5,5)], 크기 2는 x·y가 {5,6}, 크기 3은 {4,5,6}, 크기 4는 {4,5,6,7}인 정사각형이다', () => {
    expect(rasterApi.stamp({ x: 5, y: 5 }, 1)).toEqual([{ x: 5, y: 5 }]);
    const cases: Array<[BrushSize, number[]]> = [
      [2, [5, 6]],
      [3, [4, 5, 6]],
      [4, [4, 5, 6, 7]],
    ];
    for (const [size, range] of cases) {
      const expected: string[] = [];
      for (const y of range) for (const x of range) expected.push(keyOf({ x, y }));
      const pts = rasterApi.stamp({ x: 5, y: 5 }, size);
      expect(pts).toHaveLength(size * size);
      expect(sortedKeys(pts)).toEqual([...expected].sort());
    }
  });
});

describe('mirror', () => {
  it('mirror({2,0},7)은 (5,0), mirror({3,0},6)은 (3,0)이다', () => {
    expect(rasterApi.mirror({ x: 2, y: 0 }, 7)).toEqual({ x: 5, y: 0 });
    expect(rasterApi.mirror({ x: 3, y: 0 }, 6)).toEqual({ x: 3, y: 0 });
    expect(rasterApi.mirror({ x: 0, y: 9 }, 7)).toEqual({ x: 7, y: 9 });
  });
});

describe('createPixelPerfect', () => {
  it('createPixelPerfect(null)에 (0,0),(1,0),(1,1),(2,1),(2,2)를 차례로 넣고 add는 plot, remove는 restore(brushSize 1, mirrorAxis2 null, clip null)로 처리하면 최종 칠한 화소는 (0,0),(1,1),(2,2) 세 개다', () => {
    const snapshot = grid([
      '....',
      '....',
      '....',
      '....',
    ]);
    const buf = copyOf(snapshot);
    const filter = rasterApi.createPixelPerfect(null);
    const seq: Point[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 2, y: 2 },
    ];
    const results = seq.map((p) => {
      const r = filter.push(p);
      if (r.remove !== null) rasterApi.restore(buf, snapshot, [r.remove], PLAIN);
      if (r.add !== null) rasterApi.plot(buf, [r.add], INK, PLAIN);
      return r;
    });
    expect(results).toEqual([
      { add: { x: 0, y: 0 }, remove: null },
      { add: { x: 1, y: 0 }, remove: null },
      { add: { x: 1, y: 1 }, remove: { x: 1, y: 0 } },
      { add: { x: 2, y: 1 }, remove: null },
      { add: { x: 2, y: 2 }, remove: { x: 2, y: 1 } },
    ]);
    expect(toRows(buf)).toEqual([
      '#...',
      '.#..',
      '..#.',
      '....',
    ]);
    expect(filter.points()).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ]);
  });

  it('빼낸 L자 모서리 화소는 투명이 아니라 획 시작 전 스냅샷 색으로 돌아간다', () => {
    const snapshot = grid([
      '.oh',
      'ooo',
    ]);
    const buf = copyOf(snapshot);
    const filter = rasterApi.createPixelPerfect(null);
    for (const p of [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
    ]) {
      const r = filter.push(p);
      if (r.remove !== null) rasterApi.restore(buf, snapshot, [r.remove], PLAIN);
      if (r.add !== null) rasterApi.plot(buf, [r.add], INK, PLAIN);
    }
    // (2,0)이 빠지고 반투명 h가 그대로 돌아온다
    expect(toRows(buf)).toEqual([
      '##h',
      'oo#',
    ]);
  });

  it('createPixelPerfect(null)에 직전과 같은 점을 넣으면 add와 remove가 모두 null이다', () => {
    const filter = rasterApi.createPixelPerfect(null);
    expect(filter.push({ x: 3, y: 3 })).toEqual({ add: { x: 3, y: 3 }, remove: null });
    expect(filter.push({ x: 3, y: 3 })).toEqual({ add: null, remove: null });
    expect(filter.push({ x: 4, y: 3 })).toEqual({ add: { x: 4, y: 3 }, remove: null });
    expect(filter.push({ x: 4, y: 3 })).toEqual({ add: null, remove: null });
    expect(filter.points()).toEqual([
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ]);
  });

  it('곧은 획과 대각선 획에서는 아무 점도 빼지 않는다', () => {
    const straight = rasterApi.createPixelPerfect(null);
    for (let x = 0; x < 4; x++) expect(straight.push({ x, y: 0 }).remove).toBeNull();
    const diagonal = rasterApi.createPixelPerfect(null);
    for (let i = 0; i < 4; i++) expect(diagonal.push({ x: i, y: i }).remove).toBeNull();
    expect(diagonal.points()).toHaveLength(4);
  });

  it('L자 모서리로 빠진 점이 획 앞부분에서 이미 칠한 화소면 remove는 null이라 그 화소가 남는다', () => {
    const filter = rasterApi.createPixelPerfect(null);
    expect(filter.push({ x: 1, y: 1 })).toEqual({ add: { x: 1, y: 1 }, remove: null });
    expect(filter.push({ x: 1, y: 0 })).toEqual({ add: { x: 1, y: 0 }, remove: null });
    expect(filter.push({ x: 1, y: 1 })).toEqual({ add: { x: 1, y: 1 }, remove: null });
    // (1,0)→(1,1)→(0,1)은 L자라 꼬리의 (1,1)이 빠지지만, 첫 점 (1,1)이 획에 남아 있다
    expect(filter.push({ x: 0, y: 1 })).toEqual({ add: { x: 0, y: 1 }, remove: null });
    expect(filter.points()).toEqual([
      { x: 1, y: 1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ]);
  });

  it('createPixelPerfect(7)에 (3,0),(4,0),(4,1)을 차례로 넣고 add는 plot, remove는 restore(brushSize 1, mirrorAxis2 7, clip null)로 처리하면 8×4 버퍼에서 칠한 화소가 (3,0),(4,0),(3,1),(4,1) 네 개다', () => {
    const opts: PlotOptions = { brushSize: 1, mirrorAxis2: 7, clip: null };
    const { buf, results, filter } = penStroke(
      grid([
        '........',
        '........',
        '........',
        '........',
      ]),
      [
        { x: 3, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 1 },
      ],
      opts,
      7,
    );
    // (4,0)은 L자 모서리라 빠지지만 대칭 점 (3,0)이 획에 남아 있으므로 알리지 않는다
    expect(results).toEqual([
      { add: { x: 3, y: 0 }, remove: null },
      { add: { x: 4, y: 0 }, remove: null },
      { add: { x: 4, y: 1 }, remove: null },
    ]);
    expect(filter.points()).toEqual([
      { x: 3, y: 0 },
      { x: 4, y: 1 },
    ]);
    expect(toRows(buf)).toEqual([
      '...##...',
      '...##...',
      '........',
      '........',
    ]);
  });

  it('같은 조건에서 (3,1),(3,0),(4,0)을 차례로 넣어도 칠한 화소가 (3,0),(4,0),(3,1),(4,1) 네 개다(새 점이 빼낸 점의 대칭 점인 경우)', () => {
    const opts: PlotOptions = { brushSize: 1, mirrorAxis2: 7, clip: null };
    const { buf, results, filter } = penStroke(
      grid([
        '........',
        '........',
        '........',
        '........',
      ]),
      [
        { x: 3, y: 1 },
        { x: 3, y: 0 },
        { x: 4, y: 0 },
      ],
      opts,
      7,
    );
    // 빠진 (3,0)의 대칭 점이 새 점 (4,0) 자신이다. c를 넣은 뒤 판정하므로 remove는 null이다
    expect(results).toEqual([
      { add: { x: 3, y: 1 }, remove: null },
      { add: { x: 3, y: 0 }, remove: null },
      { add: { x: 4, y: 0 }, remove: null },
    ]);
    expect(filter.points()).toEqual([
      { x: 3, y: 1 },
      { x: 4, y: 0 },
    ]);
    expect(toRows(buf)).toEqual([
      '...##...',
      '...##...',
      '........',
      '........',
    ]);
  });

  it('대칭을 켜도 b와 대칭 점이 모두 획에 없으면 remove로 b를 알리고, restore가 두 화소를 함께 스냅샷 색으로 되돌린다', () => {
    const opts: PlotOptions = { brushSize: 1, mirrorAxis2: 7, clip: null };
    const { buf, results } = penStroke(
      grid([
        '.o....o.',
        '........',
      ]),
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
      opts,
      7,
    );
    expect(results[2]).toEqual({ add: { x: 1, y: 1 }, remove: { x: 1, y: 0 } });
    expect(toRows(buf)).toEqual([
      '#o....o#',
      '.#....#.',
    ]);
  });

  it('mirrorAxis2가 null이면 b만 본다: 대칭 점 자리에 획 점이 있어도 b를 remove로 알린다', () => {
    const filter = rasterApi.createPixelPerfect(null);
    filter.push({ x: 3, y: 0 });
    filter.push({ x: 4, y: 0 });
    expect(filter.push({ x: 4, y: 1 })).toEqual({ add: { x: 4, y: 1 }, remove: { x: 4, y: 0 } });
  });

  it('mirrorAxis2가 정수가 아니면 RangeError를 던진다', () => {
    expect(() => rasterApi.createPixelPerfect(7.5)).toThrow(RangeError);
  });

  it('고정 시드로 만든 무작위 획(12×12 버퍼, 획마다 점 40개 안팎)을 mirrorAxis2 null·11·10과 clip null·{x:2,y:1,w:7,h:9}의 6가지 조합마다 1000개 이상 처리하면, add=plot·remove=restore로 칠한 버퍼가 points()를 같은 PlotOptions로 한 번에 plot한 버퍼와 모두 같다', () => {
    const rnd = mulberry32(20261014);
    const combos: PlotOptions[] = [];
    for (const mirrorAxis2 of [null, 11, 10]) {
      for (const clip of [null, { x: 2, y: 1, w: 7, h: 9 }]) combos.push({ brushSize: 1, mirrorAxis2, clip });
    }
    const STROKES = 1000;
    let total = 0;
    for (const opts of combos) {
      let mismatches = 0;
      // 대칭 축을 모르는 필터(null)로 같은 획을 처리하면 어긋나는 획 수. 이 값이 0보다 크면
      // 무작위 획이 "빠진 점의 대칭 점이 획에 남은" 경우를 실제로 거친다는 뜻이다
      let blindMismatches = 0;
      let pointCount = 0;
      for (let i = 0; i < STROKES; i++) {
        const snapshot = randomSnapshot(rnd, 12, 12);
        const pts = randomWalk(rnd, 40, 12, 12);
        pointCount += pts.length;
        const { buf, filter } = penStroke(snapshot, pts, opts, opts.mirrorAxis2);
        const expected = copyOf(snapshot);
        rasterApi.plot(expected, filter.points(), INK, opts);
        if (!sameBytes(buf, expected)) mismatches++;
        if (opts.mirrorAxis2 !== null) {
          const blind = penStroke(snapshot, pts, opts, null);
          const blindExpected = copyOf(snapshot);
          rasterApi.plot(blindExpected, blind.filter.points(), INK, opts);
          if (!sameBytes(blind.buf, blindExpected)) blindMismatches++;
        }
        total++;
      }
      const label = `mirrorAxis2 ${opts.mirrorAxis2}, clip ${opts.clip === null ? 'null' : 'on'}`;
      expect(mismatches, label).toBe(0);
      if (opts.mirrorAxis2 !== null) expect(blindMismatches, label).toBeGreaterThan(0);
      const avg = pointCount / STROKES;
      expect(avg, label).toBeGreaterThan(25);
      expect(avg, label).toBeLessThan(45);
    }
    expect(total).toBe(6 * STROKES);
  });

  it('remove로 알린 점과 그 대칭 점은 push 직후 points()에 없으므로, plot을 restore보다 먼저 해도 같은 버퍼가 된다', () => {
    const rnd = mulberry32(77);
    for (const mirrorAxis2 of [null, 11, 10]) {
      const opts: PlotOptions = { brushSize: 1, mirrorAxis2, clip: null };
      let removes = 0;
      for (let i = 0; i < 300; i++) {
        const snapshot = randomSnapshot(rnd, 12, 12);
        const pts = randomWalk(rnd, 40, 12, 12);
        const filter = rasterApi.createPixelPerfect(mirrorAxis2);
        const swapped = copyOf(snapshot);
        for (const p of pts) {
          const r = filter.push(p);
          if (r.add !== null) rasterApi.plot(swapped, [r.add], INK, opts);
          if (r.remove !== null) {
            removes++;
            const kept = keySet(filter.points());
            const rm = r.remove;
            expect(kept.has(keyOf(rm))).toBe(false);
            if (mirrorAxis2 !== null) expect(kept.has(keyOf({ x: mirrorAxis2 - rm.x, y: rm.y }))).toBe(false);
            rasterApi.restore(swapped, snapshot, [rm], opts);
          }
        }
        const expected = copyOf(snapshot);
        rasterApi.plot(expected, filter.points(), INK, opts);
        expect(sameBytes(swapped, expected)).toBe(true);
      }
      expect(removes).toBeGreaterThan(0);
    }
  });

  it('긴 획 2만 점을 넣어도 남은 점 판정이 목록 전체를 훑지 않아 금방 끝난다', () => {
    const rnd = mulberry32(3);
    const pts = randomWalk(rnd, 20000, 256, 256);
    const filter = rasterApi.createPixelPerfect(255);
    const started = Date.now();
    for (const p of pts) filter.push(p);
    const kept = filter.points();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(kept.length).toBeGreaterThan(0);
  });
});

describe('plot·restore', () => {
  it('8×8 버퍼에 mirrorAxis2 7로 (1,1)을 plot하면 (1,1)과 (6,1)이 칠해지고, clip {x:0,y:0,w:4,h:8}을 더하면 (1,1)만 칠해진다', () => {
    const empty = Array<string>(8).fill('........');
    const mirrored = grid(empty);
    const r1 = rasterApi.plot(mirrored, [{ x: 1, y: 1 }], INK, { brushSize: 1, mirrorAxis2: 7, clip: null });
    expect(toRows(mirrored)).toEqual([
      '........',
      '.#....#.',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    expect(r1).toEqual({ x: 1, y: 1, w: 6, h: 1 });

    const clipped = grid(empty);
    const r2 = rasterApi.plot(clipped, [{ x: 1, y: 1 }], INK, {
      brushSize: 1,
      mirrorAxis2: 7,
      clip: { x: 0, y: 0, w: 4, h: 8 },
    });
    expect(toRows(clipped)).toEqual([
      '........',
      '.#......',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    expect(r2).toEqual({ x: 1, y: 1, w: 1, h: 1 });
  });

  it('브러시 스탬프를 먼저 찍고 그 화소들을 대칭하므로 짝수 브러시도 축 반대편에 같은 모양이 생긴다', () => {
    const buf = grid([
      '......',
      '......',
    ]);
    const r = rasterApi.plot(buf, [{ x: 0, y: 0 }], INK, { brushSize: 2, mirrorAxis2: 5, clip: null });
    expect(toRows(buf)).toEqual([
      '##..##',
      '##..##',
    ]);
    expect(r).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  });

  it('홀수 너비 가운데 열의 점은 대칭 점이 자기 자신이다', () => {
    const buf = grid([
      '.....',
    ]);
    rasterApi.plot(buf, [{ x: 2, y: 0 }], INK, { brushSize: 1, mirrorAxis2: 4, clip: null });
    expect(toRows(buf)).toEqual(['..#..']);
  });

  it('캔버스 밖 점만 plot하면 버퍼가 바뀌지 않고 null을 돌려준다', () => {
    const buf = grid([
      'o...',
      '.h..',
      '....',
    ]);
    const before = copyOf(buf);
    const r = rasterApi.plot(
      buf,
      [
        { x: -1, y: 0 },
        { x: 4, y: 1 },
        { x: 2, y: -5 },
        { x: 0, y: 3 },
      ],
      INK,
      PLAIN,
    );
    expect(r).toBeNull();
    expect(buf.data).toEqual(before.data);
    // 크기 4 브러시가 모두 밖에 걸리는 경우와, 대칭 점까지 밖인 경우
    expect(rasterApi.plot(buf, [{ x: -3, y: -3 }], INK, { brushSize: 4, mirrorAxis2: null, clip: null })).toBeNull();
    expect(rasterApi.plot(buf, [{ x: -1, y: 1 }], INK, { brushSize: 1, mirrorAxis2: 10, clip: null })).toBeNull();
    expect(buf.data).toEqual(before.data);
  });

  it('캔버스 경계에 걸친 브러시는 안쪽 화소만 칠하고 경계 사각형도 안쪽만 담는다', () => {
    const buf = grid([
      '....',
      '....',
      '....',
    ]);
    const r = rasterApi.plot(buf, [{ x: -2, y: -1 }], INK, { brushSize: 4, mirrorAxis2: null, clip: null });
    expect(toRows(buf)).toEqual([
      '#...',
      '#...',
      '....',
    ]);
    expect(r).toEqual({ x: 0, y: 0, w: 1, h: 2 });
  });

  it('1×1 문서에서는 크기 3 브러시와 대칭을 써도 화소 하나만 칠한다', () => {
    const buf = grid(['.']);
    const r = rasterApi.plot(buf, [{ x: 0, y: 0 }], INK, { brushSize: 3, mirrorAxis2: 0, clip: null });
    expect(toRows(buf)).toEqual(['#']);
    expect(r).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('clip 밖 화소는 칠하지 않고, clip 경계는 x+w·y+h를 포함하지 않는다', () => {
    const buf = grid([
      '.....',
      '.....',
      '.....',
      '.....',
    ]);
    const r = rasterApi.plot(buf, rasterApi.rect({ x: 0, y: 0 }, { x: 4, y: 3 }, true), INK, {
      brushSize: 1,
      mirrorAxis2: null,
      clip: { x: 1, y: 1, w: 3, h: 2 },
    });
    expect(toRows(buf)).toEqual([
      '.....',
      '.###.',
      '.###.',
      '.....',
    ]);
    expect(r).toEqual({ x: 1, y: 1, w: 3, h: 2 });
  });

  it('지우개처럼 투명 색으로 plot하면 그 화소의 RGBA가 모두 0이 된다', () => {
    const buf = grid([
      'oh',
      'oo',
    ]);
    rasterApi.plot(buf, [{ x: 1, y: 0 }], TRANSPARENT, PLAIN);
    expect(toRows(buf)).toEqual([
      'o.',
      'oo',
    ]);
  });

  it('불투명 색으로 line({0,0},{7,5})의 점을 plot한 버퍼에는 알파 1~254 화소가 없다', () => {
    const buf = grid(Array<string>(6).fill('........'));
    const pts = rasterApi.line({ x: 0, y: 0 }, { x: 7, y: 5 });
    rasterApi.plot(buf, pts, INK, PLAIN);
    let partial = 0;
    let opaque = 0;
    for (let i = 3; i < buf.data.length; i += 4) {
      const a = buf.data[i];
      if (a > 0 && a < 255) partial++;
      if (a === 255) opaque++;
    }
    expect(partial).toBe(0);
    expect(opaque).toBe(8);
  });

  it('plot한 모든 점을 restore하면 버퍼가 작업 전 사본과 같아지고 같은 경계 사각형을 돌려준다', () => {
    const snapshot = grid([
      'o.h...',
      '..o...',
      'h....o',
      '......',
    ]);
    const buf = copyOf(snapshot);
    const opts: PlotOptions = { brushSize: 2, mirrorAxis2: 5, clip: { x: 0, y: 0, w: 6, h: 3 } };
    const pts = rasterApi.line({ x: 0, y: 0 }, { x: 2, y: 3 });
    const painted = rasterApi.plot(buf, pts, INK, opts);
    expect(buf.data).not.toEqual(snapshot.data);
    const restored = rasterApi.restore(buf, snapshot, pts, opts);
    expect(buf.data).toEqual(snapshot.data);
    expect(restored).toEqual(painted);
  });

  it('restore는 대칭·clip을 plot과 똑같이 적용해 그 화소만 스냅샷 값으로 되돌린다', () => {
    const snapshot = grid([
      'oooooo',
      'oooooo',
    ]);
    const buf = grid([
      '######',
      '######',
    ]);
    const r = rasterApi.restore(buf, snapshot, [{ x: 0, y: 0 }], {
      brushSize: 1,
      mirrorAxis2: 5,
      clip: { x: 0, y: 0, w: 3, h: 2 },
    });
    expect(toRows(buf)).toEqual([
      'o#####',
      '######',
    ]);
    expect(r).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(rasterApi.restore(buf, snapshot, [{ x: 9, y: 9 }], PLAIN)).toBeNull();
  });

  it('스냅샷 크기가 버퍼와 다르면 restore는 RangeError를 던진다', () => {
    const buf = grid(['..', '..']);
    const snapshot = grid(['...']);
    expect(() => rasterApi.restore(buf, snapshot, [{ x: 0, y: 0 }], PLAIN)).toThrow(RangeError);
  });
});
