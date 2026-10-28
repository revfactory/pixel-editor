// QA 확인용 테스트(core-raster 1회차). 구현과 다른 방식(전수 조사, 원본 C 코드 이식, 무작위 획)으로
// 수용 기준과 다음 웨이브 소비자(tools-paint 펜, tools-shape-select 도형)가 기대하는 조건을 확인한다.
import { describe, expect, it } from 'vitest';
import { rasterApi } from '../../src/core/raster';
import type { PixelBuffer, PlotOptions, Point, RGBA } from '../../src/core/types';

const INK: RGBA = { r: 8, g: 248, b: 248, a: 255 };
const k = (p: Point): string => `${p.x},${p.y}`;
const set = (ps: readonly Point[]): Set<string> => new Set(ps.map(k));

function blank(w: number, h: number): PixelBuffer {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}
function copy(b: PixelBuffer): PixelBuffer {
  return { width: b.width, height: b.height, data: new Uint8ClampedArray(b.data) };
}
function painted(b: PixelBuffer): string[] {
  const out: string[] = [];
  for (let y = 0; y < b.height; y++)
    for (let x = 0; x < b.width; x++) if (b.data[(y * b.width + x) * 4 + 3] !== 0) out.push(`${x},${y}`);
  return out.sort();
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 원본 Zingl plotEllipseRect(논문 목록의 `while (y0-y1 < b)` 판)를 그대로 옮긴 기준 구현
function zinglRef(x0: number, y0: number, x1: number, y1: number): Set<string> {
  const out = new Set<string>();
  const sp = (x: number, y: number): void => {
    out.add(`${x},${y}`);
  };
  let a = Math.abs(x1 - x0);
  const b = Math.abs(y1 - y0);
  let b1 = b & 1;
  let dx = 4 * (1 - a) * b * b;
  let dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a;
  if (x0 > x1) {
    x0 = x1;
    x1 += a;
  }
  if (y0 > y1) y0 = y1;
  y0 += Math.floor((b + 1) / 2);
  y1 = y0 - b1;
  a *= 8 * a;
  b1 = 8 * b * b;
  do {
    sp(x1, y0);
    sp(x0, y0);
    sp(x0, y1);
    sp(x1, y1);
    const e2 = 2 * err;
    if (e2 <= dy) {
      y0++;
      y1--;
      dy += a;
      err += dy;
    }
    if (e2 >= dx || 2 * err > dy) {
      x0++;
      x1--;
      dx += b1;
      err += dx;
    }
  } while (x0 <= x1);
  while (y0 - y1 < b) {
    sp(x0 - 1, y0);
    sp(x1 + 1, y0++);
    sp(x0 - 1, y1);
    sp(x1 + 1, y1--);
  }
  return out;
}

describe('수용 기준 독립 재확인', () => {
  it('line·rect·constrainSquare·stamp·mirror 예시 값', () => {
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 3, y: 1 }).map(k)).toEqual(['0,0', '1,0', '2,1', '3,1']);
    expect(rasterApi.line({ x: 2, y: 2 }, { x: 2, y: 2 }).map(k)).toEqual(['2,2']);
    expect(rasterApi.line({ x: 0, y: 0 }, { x: 0, y: 4 }).map(k)).toEqual(['0,0', '0,1', '0,2', '0,3', '0,4']);
    expect(rasterApi.rect({ x: 0, y: 0 }, { x: 3, y: 3 }, false)).toHaveLength(12);
    expect(rasterApi.rect({ x: 0, y: 0 }, { x: 3, y: 3 }, true)).toHaveLength(16);
    expect(rasterApi.constrainSquare({ x: 0, y: 0 }, { x: 5, y: -2 })).toEqual({ x: 5, y: -5 });
    expect(rasterApi.constrainSquare({ x: 2, y: 2 }, { x: 0, y: 3 })).toEqual({ x: 0, y: 4 });
    expect(rasterApi.mirror({ x: 2, y: 0 }, 7)).toEqual({ x: 5, y: 0 });
    expect(rasterApi.mirror({ x: 3, y: 0 }, 6)).toEqual({ x: 3, y: 0 });
    const s4 = rasterApi.stamp({ x: 5, y: 5 }, 4);
    expect(Math.min(...s4.map((p) => p.x))).toBe(4);
    expect(Math.max(...s4.map((p) => p.x))).toBe(7);
    expect(Math.min(...s4.map((p) => p.y))).toBe(4);
    expect(Math.max(...s4.map((p) => p.y))).toBe(7);
    const s2 = rasterApi.stamp({ x: 5, y: 5 }, 2);
    expect([...set(s2)].sort()).toEqual(['5,5', '5,6', '6,5', '6,6']);
  });

  it('plot 대칭·clip·캔버스 밖·알파', () => {
    const b = blank(8, 8);
    rasterApi.plot(b, [{ x: 1, y: 1 }], INK, { brushSize: 1, mirrorAxis2: 7, clip: null });
    expect(painted(b)).toEqual(['1,1', '6,1']);
    const c = blank(8, 8);
    rasterApi.plot(c, [{ x: 1, y: 1 }], INK, { brushSize: 1, mirrorAxis2: 7, clip: { x: 0, y: 0, w: 4, h: 8 } });
    expect(painted(c)).toEqual(['1,1']);
    const d = blank(4, 4);
    expect(rasterApi.plot(d, [{ x: 4, y: 0 }, { x: -1, y: -1 }], INK, { brushSize: 1, mirrorAxis2: null, clip: null })).toBeNull();
    expect(painted(d)).toEqual([]);
    const e = blank(8, 6);
    rasterApi.plot(e, rasterApi.line({ x: 0, y: 0 }, { x: 7, y: 5 }), INK, { brushSize: 1, mirrorAxis2: null, clip: null });
    for (let i = 3; i < e.data.length; i += 4) expect(e.data[i] === 0 || e.data[i] === 255).toBe(true);
  });
});

describe('타원 전수 조사 1~64', () => {
  it('중복 없음·상자 안·좌우·상하 대칭·모든 행과 열·8연결 단일 고리·채움 행 연속', () => {
    const bad: string[] = [];
    for (let w = 1; w <= 64; w++) {
      for (let h = 1; h <= 64; h++) {
        const o = rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false);
        const f = rasterApi.ellipse({ x: w - 1, y: h - 1 }, { x: 0, y: 0 }, true);
        const os = set(o);
        const fs = set(f);
        const tag = `${w}x${h}`;
        if (os.size !== o.length || fs.size !== f.length) bad.push(`${tag} 중복`);
        for (const p of [...o, ...f]) if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) bad.push(`${tag} 상자 밖 ${k(p)}`);
        for (const p of o) {
          if (!os.has(`${w - 1 - p.x},${p.y}`) || !os.has(`${p.x},${h - 1 - p.y}`)) bad.push(`${tag} 비대칭 ${k(p)}`);
          if (!fs.has(k(p))) bad.push(`${tag} 채움이 테두리를 포함하지 않음 ${k(p)}`);
        }
        for (let y = 0; y < h; y++) if (!o.some((p) => p.y === y)) bad.push(`${tag} 빈 행 ${y}`);
        for (let x = 0; x < w; x++) if (!o.some((p) => p.x === x)) bad.push(`${tag} 빈 열 ${x}`);
        for (let y = 0; y < h; y++) {
          const xs = f.filter((p) => p.y === y).map((p) => p.x);
          if (xs.length && Math.max(...xs) - Math.min(...xs) + 1 !== xs.length) bad.push(`${tag} 채움 행 끊김 ${y}`);
        }
        // 테두리가 8연결 하나로 이어지는가
        const seen = new Set<string>([k(o[0])]);
        const stack = [o[0]];
        while (stack.length) {
          const p = stack.pop() as Point;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const q = `${p.x + dx},${p.y + dy}`;
              if (os.has(q) && !seen.has(q)) {
                seen.add(q);
                stack.push({ x: p.x + dx, y: p.y + dy });
              }
            }
        }
        if (seen.size !== os.size) bad.push(`${tag} 테두리 끊김 ${seen.size}/${os.size}`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('원본 Zingl(상자 안으로 자른 값)과 결과 비교: 다른 크기 목록을 기록한다', () => {
    const diff: string[] = [];
    for (let w = 2; w <= 64; w++) {
      for (let h = 2; h <= 64; h++) {
        const mine = set(rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, false));
        const ref = new Set(
          [...zinglRef(0, 0, w - 1, h - 1)].filter((s) => {
            const [x, y] = s.split(',').map(Number);
            return x >= 0 && y >= 0 && x < w && y < h;
          }),
        );
        const extra = [...mine].filter((s) => !ref.has(s));
        const missing = [...ref].filter((s) => !mine.has(s));
        if (extra.length || missing.length) diff.push(`${w}x${h} +[${extra.join(' ')}] -[${missing.join(' ')}]`);
      }
    }
    console.log(`원본 Zingl과 다른 크기 ${diff.length}개`, diff.slice(0, 12));
    expect(Array.isArray(diff)).toBe(true);
  });

  it('512×512, 512×2, 2×512 타원이 1초 안에 끝나고 대칭이다', () => {
    const t = Date.now();
    for (const [w, h] of [
      [512, 512],
      [512, 2],
      [2, 512],
      [512, 3],
    ]) {
      const o = rasterApi.ellipse({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, true);
      const s = set(o);
      expect(s.size).toBe(o.length);
      for (const p of o) expect(s.has(`${w - 1 - p.x},${h - 1 - p.y}`)).toBe(true);
    }
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

// tools-paint 펜이 계획대로(add는 plot, remove는 tx.snapshot 기준 restore, 같은 PlotOptions) 필터를 쓰는 경로를 흉내 낸다
function penStroke(w: number, h: number, pts: readonly Point[], opts: PlotOptions): { buf: PixelBuffer; expected: PixelBuffer } {
  const snapshot = blank(w, h);
  const buf = copy(snapshot);
  const f = rasterApi.createPixelPerfect();
  for (const p of pts) {
    const r = f.push(p);
    if (r.remove !== null) rasterApi.restore(buf, snapshot, [r.remove], opts);
    if (r.add !== null) rasterApi.plot(buf, [r.add], INK, opts);
  }
  // 남은 점(points())을 한 번에 칠한 결과가 획의 최종 모습이어야 한다
  const expected = copy(snapshot);
  rasterApi.plot(expected, f.points(), INK, opts);
  return { buf, expected };
}

function randomWalk(rnd: () => number, n: number, w: number, h: number): Point[] {
  let x = Math.floor(rnd() * w);
  let y = Math.floor(rnd() * h);
  const out: Point[] = [{ x, y }];
  for (let i = 0; i < n; i++) {
    const nx = Math.min(w - 1, Math.max(0, x + Math.floor(rnd() * 3) - 1));
    const ny = Math.min(h - 1, Math.max(0, y + Math.floor(rnd() * 3) - 1));
    for (const p of rasterApi.line({ x, y }, { x: nx, y: ny }).slice(1)) out.push(p);
    x = nx;
    y = ny;
  }
  return out;
}

describe('픽셀 퍼펙트 필터와 plot·restore 조합', () => {
  it('대칭 없음: 무작위 획 500개에서 획 결과가 points()를 칠한 결과와 같다', () => {
    const rnd = mulberry32(7);
    let fails = 0;
    for (let i = 0; i < 500; i++) {
      const pts = randomWalk(rnd, 40, 12, 12);
      const { buf, expected } = penStroke(12, 12, pts, { brushSize: 1, mirrorAxis2: null, clip: null });
      if (painted(buf).join(' ') !== painted(expected).join(' ')) fails++;
    }
    expect(fails).toBe(0);
  });

  it('대칭 켬(8×4, axis2 7): 축을 건너는 획 (3,0)→(4,0)→(4,1)에서 남은 점 (3,0)과 그 대칭 (4,0)이 지워진다', () => {
    const opts: PlotOptions = { brushSize: 1, mirrorAxis2: 7, clip: null };
    const { buf, expected } = penStroke(8, 4, [{ x: 3, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }], opts);
    // 기대: points()는 (3,0),(4,1) → 대칭 포함 (3,0),(4,0),(3,1),(4,1)
    expect(painted(expected)).toEqual(['3,0', '3,1', '4,0', '4,1']);
    // 실제: L자 모서리 (4,0)을 restore하면서 대칭 화소 (3,0)까지 스냅샷으로 되돌린다
    expect(painted(buf)).toEqual(['3,1', '4,1']);
  });

  it('대칭 켬: 무작위 획에서 결과가 points()를 칠한 결과와 다른 비율', () => {
    const rnd = mulberry32(11);
    let fails = 0;
    const N = 500;
    for (let i = 0; i < N; i++) {
      const pts = randomWalk(rnd, 40, 12, 12);
      const { buf, expected } = penStroke(12, 12, pts, { brushSize: 1, mirrorAxis2: 11, clip: null });
      if (painted(buf).join(' ') !== painted(expected).join(' ')) fails++;
    }
    console.log(`대칭 켬 무작위 획 ${N}개 중 결과가 다른 획 ${fails}개`);
    expect(fails).toBeGreaterThan(0);
  });

  it('긴 획 2만 점의 필터 처리가 1초 안에 끝난다', () => {
    const rnd = mulberry32(3);
    const pts = randomWalk(rnd, 20000, 256, 256);
    const f = rasterApi.createPixelPerfect();
    const t = Date.now();
    for (const p of pts) f.push(p);
    f.points();
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
