// QA 확인용 테스트(core-raster 개정 3, 1회차). 구현과 다른 방식으로 createPixelPerfect(mirrorAxis2)를 확인한다.
// 1) 계약 문장을 목록 전체 탐색으로 옮긴 기준 필터와 push 결과·points()를 한 점씩 비교한다.
// 2) 펜 경로(add=plot, remove=restore, 같은 PlotOptions) 결과를 rasterApi.plot을 쓰지 않고 직접 계산한 화소 집합과 비교한다.
// 3) 펜이 직선 보간으로 넣는 점열(이동 이벤트 사이가 여러 칸 벌어진 경우), 홀짝·캔버스 밖 축, 여러 clip을 섞는다.
import { describe, expect, it } from 'vitest';
import { rasterApi } from '../../src/core/raster';
import type { PixelBuffer, PlotOptions, Point, RGBA, Rect } from '../../src/core/types';

const INK: RGBA = { r: 8, g: 248, b: 248, a: 255 };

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

// 계약 문장을 그대로 옮긴 기준 필터. 남은 점 확인은 목록 전체를 훑는다(구현의 개수 Map과 다른 방식)
function refFilter(axis2: number | null) {
  const seq: Point[] = [];
  const has = (x: number, y: number): boolean => seq.some((q) => q.x === x && q.y === y);
  return {
    push(p: Point): { add: Point | null; remove: Point | null } {
      const last = seq[seq.length - 1];
      if (last && last.x === p.x && last.y === p.y) return { add: null, remove: null };
      let b: Point | null = null;
      if (seq.length >= 2) {
        const a = seq[seq.length - 2];
        const bb = seq[seq.length - 1];
        if (
          (a.x === bb.x || a.y === bb.y) &&
          (bb.x === p.x || bb.y === p.y) &&
          Math.abs(a.x - p.x) === 1 &&
          Math.abs(a.y - p.y) === 1
        ) {
          seq.pop();
          b = bb;
        }
      }
      seq.push({ x: p.x, y: p.y });
      let remove: Point | null = null;
      if (b !== null) {
        const keep = has(b.x, b.y) || (axis2 !== null && has(axis2 - b.x, b.y));
        if (!keep) remove = b;
      }
      return { add: { x: p.x, y: p.y }, remove };
    },
    points(): Point[] {
      const seen = new Set<string>();
      const out: Point[] = [];
      for (const q of seq) {
        const k = `${q.x},${q.y}`;
        if (!seen.has(k)) {
          seen.add(k);
          out.push(q);
        }
      }
      return out;
    },
  };
}

// rasterApi.plot을 쓰지 않고 brushSize 1의 칠할 화소 집합을 계산한다
function expectedPixels(points: readonly Point[], w: number, h: number, axis2: number | null, clip: Rect | null): string[] {
  const s = new Set<string>();
  const put = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    if (clip && (x < clip.x || y < clip.y || x >= clip.x + clip.w || y >= clip.y + clip.h)) return;
    s.add(`${x},${y}`);
  };
  for (const p of points) {
    put(p.x, p.y);
    if (axis2 !== null) put(axis2 - p.x, p.y);
  }
  return [...s].sort();
}

// 펜처럼 포인터 위치를 2~3칸씩 뛰게 만들고 그 사이를 line으로 잇는다
function penLikeStroke(rnd: () => number, moves: number, w: number, h: number): Point[] {
  let x = Math.floor(rnd() * w);
  let y = Math.floor(rnd() * h);
  const out: Point[] = [{ x, y }];
  for (let i = 0; i < moves; i++) {
    const nx = Math.min(w - 1, Math.max(0, x + Math.floor(rnd() * 7) - 3));
    const ny = Math.min(h - 1, Math.max(0, y + Math.floor(rnd() * 7) - 3));
    for (const p of rasterApi.line({ x, y }, { x: nx, y: ny }).slice(1)) out.push(p);
    x = nx;
    y = ny;
  }
  return out;
}

function runPen(snapshot: PixelBuffer, pts: readonly Point[], opts: PlotOptions, plotFirst: boolean) {
  const buf = copy(snapshot);
  const f = rasterApi.createPixelPerfect(opts.mirrorAxis2);
  const results: Array<{ add: Point | null; remove: Point | null }> = [];
  for (const p of pts) {
    const r = f.push(p);
    results.push({ add: r.add, remove: r.remove });
    if (plotFirst) {
      if (r.add) rasterApi.plot(buf, [r.add], INK, opts);
      if (r.remove) rasterApi.restore(buf, snapshot, [r.remove], opts);
    } else {
      if (r.remove) rasterApi.restore(buf, snapshot, [r.remove], opts);
      if (r.add) rasterApi.plot(buf, [r.add], INK, opts);
    }
  }
  return { buf, f, results };
}

describe('개정 3 수용 기준 재현(빈 8×4, 축 7)', () => {
  const opts: PlotOptions = { brushSize: 1, mirrorAxis2: 7, clip: null };
  it('(3,0),(4,0),(4,1) → 네 화소', () => {
    const { buf } = runPen(blank(8, 4), [{ x: 3, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }], opts, false);
    expect(painted(buf)).toEqual(['3,0', '3,1', '4,0', '4,1']);
  });
  it('(3,1),(3,0),(4,0) → 네 화소', () => {
    const { buf } = runPen(blank(8, 4), [{ x: 3, y: 1 }, { x: 3, y: 0 }, { x: 4, y: 0 }], opts, false);
    expect(painted(buf)).toEqual(['3,0', '3,1', '4,0', '4,1']);
  });
});

describe('기준 필터와 한 점씩 비교', () => {
  it('축 null·짝·홀·캔버스 밖, 크기 여러 가지에서 push 결과와 points()가 기준 필터와 같다', () => {
    const rnd = mulberry32(424242);
    const sizes: Array<[number, number]> = [
      [8, 4],
      [12, 12],
      [16, 16],
      [7, 9],
      [32, 8],
    ];
    let compared = 0;
    let removes = 0;
    let keptByMirror = 0;
    for (const [w, h] of sizes) {
      for (const axis2 of [null, w - 1, w - 2, w, 0, -3, 2 * w + 1]) {
        for (let i = 0; i < 300; i++) {
          const pts = penLikeStroke(rnd, 15, w, h);
          const mine = rasterApi.createPixelPerfect(axis2);
          const ref = refFilter(axis2);
          const blind = refFilter(null);
          for (const p of pts) {
            const a = mine.push(p);
            const b = ref.push(p);
            const c = blind.push(p);
            expect(a).toEqual(b);
            if (b.remove) removes++;
            if (c.remove && !b.remove) keptByMirror++;
            compared++;
          }
          expect(mine.points()).toEqual(ref.points());
        }
      }
    }
    expect(compared).toBeGreaterThan(50000);
    expect(removes).toBeGreaterThan(0);
    expect(keptByMirror).toBeGreaterThan(0);
  });
});

describe('펜 경로 결과 = points()의 화소 집합(plot을 쓰지 않고 계산)', () => {
  it('무작위 스냅샷·clip·축 조합, restore 먼저와 plot 먼저 모두 같은 결과', () => {
    const rnd = mulberry32(99);
    let strokes = 0;
    for (const [w, h] of [
      [12, 12],
      [9, 6],
      [16, 10],
    ] as Array<[number, number]>) {
      const clips: Array<Rect | null> = [null, { x: 2, y: 1, w: 5, h: 4 }, { x: 0, y: 0, w: Math.floor(w / 2), h }];
      for (const axis2 of [null, w - 1, w - 2, 3]) {
        for (const clip of clips) {
          const opts: PlotOptions = { brushSize: 1, mirrorAxis2: axis2, clip };
          for (let i = 0; i < 200; i++) {
            // 스냅샷: 일부 화소에 반투명·불투명 색을 둔다
            const snap = blank(w, h);
            for (let j = 0; j < w * h; j++) {
              const r = rnd();
              if (r < 0.15) snap.data.set([200, 30, 30, 255], j * 4);
              else if (r < 0.25) snap.data.set([30, 200, 30, 128], j * 4);
            }
            const pts = penLikeStroke(rnd, 12, w, h);
            const A = runPen(snap, pts, opts, false);
            const B = runPen(snap, pts, opts, true);
            const ref = refFilter(axis2);
            for (const p of pts) ref.push(p);
            // 기대 버퍼: 스냅샷에 기준 필터 points()의 화소 집합만 INK로 덮는다
            const exp = copy(snap);
            for (const key of expectedPixels(ref.points(), w, h, axis2, clip)) {
              const [x, y] = key.split(',').map(Number);
              exp.data.set([INK.r, INK.g, INK.b, INK.a], (y * w + x) * 4);
            }
            expect(Array.from(A.buf.data)).toEqual(Array.from(exp.data));
            expect(Array.from(B.buf.data)).toEqual(Array.from(exp.data));
            strokes++;
          }
        }
      }
    }
    expect(strokes).toBe(3 * 4 * 3 * 200);
  });
});

describe('입력 검사와 성능', () => {
  it('정수 축(음수·캔버스 밖 포함)은 받고, 정수가 아니거나 undefined면 RangeError', () => {
    expect(() => rasterApi.createPixelPerfect(-3)).not.toThrow();
    expect(() => rasterApi.createPixelPerfect(1000)).not.toThrow();
    expect(() => rasterApi.createPixelPerfect(null)).not.toThrow();
    expect(() => rasterApi.createPixelPerfect(3.5)).toThrow(RangeError);
    expect(() => rasterApi.createPixelPerfect(Number.NaN)).toThrow(RangeError);
    expect(() => rasterApi.createPixelPerfect(undefined as unknown as null)).toThrow(RangeError);
  });

  it('직선 보간 획 5만 점, 대칭 켬, 1초 안', () => {
    const rnd = mulberry32(5);
    const pts = penLikeStroke(rnd, 20000, 128, 128);
    const f = rasterApi.createPixelPerfect(127);
    const t = Date.now();
    for (const p of pts) f.push(p);
    f.points();
    const ms = Date.now() - t;
    console.log(`점 ${pts.length}개 처리 ${ms}ms`);
    expect(pts.length).toBeGreaterThan(40000);
    expect(ms).toBeLessThan(1000);
  });

  it('push에 넘긴 객체를 나중에 바꿔도 points()가 바뀌지 않는다', () => {
    const f = rasterApi.createPixelPerfect(null);
    const p = { x: 1, y: 1 };
    f.push(p);
    (p as { x: number }).x = 9;
    expect(f.points()).toEqual([{ x: 1, y: 1 }]);
  });
});
