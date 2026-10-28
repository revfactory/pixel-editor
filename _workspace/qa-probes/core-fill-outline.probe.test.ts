// QA 확인용 테스트(core-fill-outline 1회차). 소스와 다른 방식(큐 BFS·전수 조사)으로 만든 기준 구현과
// 무작위 격자에서 결과를 비교하고, 구현 담당이 고른 해석 3가지와 다음 웨이브 소비자 조건을 확인한다.
import { describe, expect, it } from 'vitest';
import { fillApi } from '../../src/core/fill';
import { outlineApi } from '../../src/core/outline';
import type { FillMode, Neighborhood, OutlinePlacement, PixelBuffer, RGBA, Rect } from '../../src/core/types';

// ── 난수 ──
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

const COLORS: readonly RGBA[] = [
  { r: 0, g: 0, b: 0, a: 0 },
  { r: 255, g: 0, b: 0, a: 0 }, // RGB가 0이 아닌 투명
  { r: 8, g: 8, b: 8, a: 255 },
  { r: 8, g: 8, b: 9, a: 255 },
  { r: 8, g: 8, b: 8, a: 254 },
  { r: 8, g: 248, b: 248, a: 255 },
];

function randomBuffer(rnd: () => number, w: number, h: number, ncolors: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const c = COLORS[Math.floor(rnd() * ncolors)];
    data[p * 4] = c.r;
    data[p * 4 + 1] = c.g;
    data[p * 4 + 2] = c.b;
    data[p * 4 + 3] = c.a;
  }
  return { width: w, height: h, data };
}

function clone(b: PixelBuffer): PixelBuffer {
  return { width: b.width, height: b.height, data: Uint8ClampedArray.from(b.data) };
}

function randomClip(rnd: () => number, w: number, h: number): Rect | null {
  if (rnd() < 0.35) return null;
  const x = Math.floor(rnd() * (w + 4)) - 2;
  const y = Math.floor(rnd() * (h + 4)) - 2;
  return { x, y, w: 1 + Math.floor(rnd() * (w + 2)), h: 1 + Math.floor(rnd() * (h + 2)) };
}

function px(b: PixelBuffer, x: number, y: number): RGBA {
  const i = (y * b.width + x) * 4;
  return { r: b.data[i], g: b.data[i + 1], b: b.data[i + 2], a: b.data[i + 3] };
}
function same(a: RGBA, b: RGBA): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}
function setPx(b: PixelBuffer, x: number, y: number, c: RGBA): void {
  const i = (y * b.width + x) * 4;
  b.data[i] = c.r;
  b.data[i + 1] = c.g;
  b.data[i + 2] = c.b;
  b.data[i + 3] = c.a;
}
function inClip(clip: Rect | null, x: number, y: number): boolean {
  return clip === null || (x >= clip.x && x < clip.x + clip.w && y >= clip.y && y < clip.y + clip.h);
}
function onCanvas(b: PixelBuffer, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < b.width && y < b.height;
}

/** 두 버퍼에서 값이 다른 화소의 수와 경계 상자 */
function diff(a: PixelBuffer, b: PixelBuffer): { n: number; rect: Rect | null } {
  let n = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      if (same(px(a, x, y), px(b, x, y))) continue;
      n++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return { n, rect: n === 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

// ── 기준 구현: 큐 BFS 채우기 ──
function refFill(b: PixelBuffer, s: { x: number; y: number }, color: RGBA, mode: FillMode, clip: Rect | null): void {
  if (!onCanvas(b, s.x, s.y) || !inClip(clip, s.x, s.y)) return;
  const target = px(b, s.x, s.y);
  if (same(target, color)) return;
  if (mode === 'global') {
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++) if (inClip(clip, x, y) && same(px(b, x, y), target)) setPx(b, x, y, color);
    return;
  }
  const seen = new Uint8Array(b.width * b.height);
  const q: [number, number][] = [[s.x, s.y]];
  seen[s.y * b.width + s.x] = 1;
  for (let k = 0; k < q.length; k++) {
    const [x, y] = q[k];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = x + dx;
      const ny = y + dy;
      if (!onCanvas(b, nx, ny) || !inClip(clip, nx, ny) || seen[ny * b.width + nx]) continue;
      if (!same(px(b, nx, ny), target)) continue;
      seen[ny * b.width + nx] = 1;
      q.push([nx, ny]);
    }
  }
  for (const [x, y] of q) setPx(b, x, y, color);
}

// ── 기준 구현: 전수 조사 외곽선 ──
const N4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const N8 = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]];

function refOutline(
  b: PixelBuffer,
  placement: OutlinePlacement,
  neighbors: Neighborhood,
  color: RGBA,
  clip: Rect | null,
): { clipped: number } {
  const snap = clone(b);
  const solid = (x: number, y: number): boolean => onCanvas(snap, x, y) && inClip(clip, x, y) && px(snap, x, y).a > 0;
  const offs = neighbors === 8 ? N8 : N4;
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      if (!inClip(clip, x, y)) continue;
      const me = solid(x, y);
      if (placement === 'outside' && !me && offs.some(([dx, dy]) => solid(x + dx, y + dy))) setPx(b, x, y, color);
      if (placement === 'inside' && me && offs.some(([dx, dy]) => !solid(x + dx, y + dy))) setPx(b, x, y, color);
    }
  }
  let clipped = 0;
  if (placement === 'outside') {
    for (let y = -3; y < b.height + 3; y++) {
      for (let x = -3; x < b.width + 3; x++) {
        if (onCanvas(b, x, y) || !inClip(clip, x, y)) continue;
        if (offs.some(([dx, dy]) => solid(x + dx, y + dy))) clipped++;
      }
    }
  }
  return { clipped };
}

function refReplace(b: PixelBuffer, from: RGBA, to: RGBA, clip: Rect | null): void {
  for (let y = 0; y < b.height; y++)
    for (let x = 0; x < b.width; x++) if (inClip(clip, x, y) && same(px(b, x, y), from)) setPx(b, x, y, to);
}

const RUNS = 3000;

describe('QA 확인: 무작위 격자에서 기준 구현과 비교', () => {
  it('fill(연속·전역, clip 포함)은 큐 BFS 기준 구현과 버퍼가 같고 dirty는 바뀐 화소의 경계 상자다', () => {
    const rnd = mulberry32(12345);
    for (let run = 0; run < RUNS; run++) {
      const w = 1 + Math.floor(rnd() * 12);
      const h = 1 + Math.floor(rnd() * 12);
      const buf = randomBuffer(rnd, w, h, 2 + Math.floor(rnd() * 4));
      const before = clone(buf);
      const expected = clone(buf);
      const clip = randomClip(rnd, w, h);
      const mode: FillMode = rnd() < 0.5 ? 'contiguous' : 'global';
      const start = { x: Math.floor(rnd() * (w + 2)) - 1, y: Math.floor(rnd() * (h + 2)) - 1 };
      const color = COLORS[Math.floor(rnd() * COLORS.length)];
      const dirty = fillApi.fill(buf, start, color, { mode, clip });
      refFill(expected, start, color, mode, clip);
      const ctx = JSON.stringify({ run, w, h, clip, mode, start, color });
      expect(Array.from(buf.data), ctx).toEqual(Array.from(expected.data));
      expect(dirty, ctx).toEqual(diff(before, buf).rect);
    }
  });

  it('outline(4·8이웃, 바깥·안쪽, clip 포함)은 전수 조사 기준 구현과 버퍼·clipped가 같고 painted·dirty는 실제로 바뀐 화소 수·경계 상자다', () => {
    const rnd = mulberry32(777);
    for (let run = 0; run < RUNS; run++) {
      const w = 1 + Math.floor(rnd() * 10);
      const h = 1 + Math.floor(rnd() * 10);
      const buf = randomBuffer(rnd, w, h, 2 + Math.floor(rnd() * 5));
      const before = clone(buf);
      const expected = clone(buf);
      const clip = randomClip(rnd, w, h);
      const placement: OutlinePlacement = rnd() < 0.5 ? 'outside' : 'inside';
      const neighbors: Neighborhood = rnd() < 0.5 ? 4 : 8;
      const color = COLORS[Math.floor(rnd() * COLORS.length)];
      const res = outlineApi.outline(buf, { placement, neighbors, color, clip });
      const ref = refOutline(expected, placement, neighbors, color, clip);
      const ctx = JSON.stringify({ run, w, h, clip, placement, neighbors, color });
      expect(Array.from(buf.data), ctx).toEqual(Array.from(expected.data));
      const d = diff(before, buf);
      expect(res, ctx).toEqual({ dirty: d.rect, painted: d.n, clipped: ref.clipped });
    }
  });

  it('replaceColor는 기준 구현과 버퍼가 같고 count·dirty가 실제로 바뀐 화소 수·경계 상자다', () => {
    const rnd = mulberry32(4242);
    for (let run = 0; run < RUNS; run++) {
      const w = 1 + Math.floor(rnd() * 10);
      const h = 1 + Math.floor(rnd() * 10);
      const buf = randomBuffer(rnd, w, h, 2 + Math.floor(rnd() * 5));
      const before = clone(buf);
      const expected = clone(buf);
      const clip = randomClip(rnd, w, h);
      const from = COLORS[Math.floor(rnd() * COLORS.length)];
      const to = COLORS[Math.floor(rnd() * COLORS.length)];
      const res = outlineApi.replaceColor(buf, from, to, clip);
      refReplace(expected, from, to, clip);
      const ctx = JSON.stringify({ run, w, h, clip, from, to });
      expect(Array.from(buf.data), ctx).toEqual(Array.from(expected.data));
      const d = diff(before, buf);
      expect(res, ctx).toEqual({ dirty: d.rect, count: d.n });
    }
  });
});

describe('QA 확인: 큰 버퍼', () => {
  it('512×512(DOC_SIZE_MAX) 단색 연속 채우기가 예외 없이 모두 바뀐다', () => {
    const n = 512;
    const buf: PixelBuffer = { width: n, height: n, data: new Uint8ClampedArray(n * n * 4) };
    const t0 = performance.now();
    const dirty = fillApi.fill(buf, { x: 100, y: 300 }, { r: 1, g: 2, b: 3, a: 255 }, { mode: 'contiguous', clip: null });
    const ms = performance.now() - t0;
    expect(dirty).toEqual({ x: 0, y: 0, w: n, h: n });
    let changed = 0;
    for (let i = 3; i < buf.data.length; i += 4) if (buf.data[i] === 255) changed++;
    expect(changed).toBe(n * n);
    expect(ms).toBeLessThan(2000);
  });

  it('512×512 세로 뱀 모양 통로(한 줄마다 1화소 스팬)도 예외 없이 끝까지 칠한다', () => {
    const n = 512;
    const buf: PixelBuffer = { width: n, height: n, data: new Uint8ClampedArray(n * n * 4) };
    // 홀수 열은 벽, 벽마다 위·아래 끝에 번갈아 한 칸 틈
    const WALL: RGBA = { r: 9, g: 9, b: 9, a: 255 };
    let walls = 0;
    for (let x = 1; x < n; x += 2) {
      const gapY = x % 4 === 1 ? n - 1 : 0;
      for (let y = 0; y < n; y++) {
        if (y === gapY) continue;
        setPx(buf, x, y, WALL);
        walls++;
      }
    }
    const t0 = performance.now();
    expect(() => fillApi.fill(buf, { x: 0, y: 0 }, { r: 1, g: 2, b: 3, a: 255 }, { mode: 'contiguous', clip: null })).not.toThrow();
    const ms = performance.now() - t0;
    let painted = 0;
    let left = 0;
    for (let i = 0; i < buf.data.length; i += 4) {
      if (buf.data[i] === 1 && buf.data[i + 3] === 255) painted++;
      if (buf.data[i + 3] === 0) left++;
    }
    expect(painted).toBe(n * n - walls);
    expect(left).toBe(0);
    expect(ms).toBeLessThan(2000);
  });
});

describe('QA 확인: 구현 담당 해석 3가지와 소비자 조건', () => {
  const BLACK: RGBA = { r: 8, g: 8, b: 8, a: 255 };
  const OPAQUE: RGBA = { r: 200, g: 100, b: 50, a: 255 };

  it('해석 1: 안쪽 외곽선을 같은 색으로 두 번 적용하면 두 번째는 painted 0, dirty null(트랜잭션 commit null과 일치)', () => {
    const buf: PixelBuffer = { width: 5, height: 5, data: new Uint8ClampedArray(100) };
    for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) setPx(buf, x, y, OPAQUE);
    const first = outlineApi.outline(buf, { placement: 'inside', neighbors: 4, color: BLACK, clip: null });
    expect(first.painted).toBe(8);
    const snap = clone(buf);
    const second = outlineApi.outline(buf, { placement: 'inside', neighbors: 4, color: BLACK, clip: null });
    expect(second).toEqual({ dirty: null, painted: 0, clipped: 0 });
    expect(Array.from(buf.data)).toEqual(Array.from(snap.data));
  });

  it('해석 2: clip이 캔버스 밖으로 걸치면 clip 안 캔버스 밖 위치를 센다. 문서 안으로 잘린 selection(전체 선택 포함)이면 clipped는 항상 0이다', () => {
    const make = (): PixelBuffer => {
      const b: PixelBuffer = { width: 3, height: 3, data: new Uint8ClampedArray(36) };
      setPx(b, 0, 0, OPAQUE);
      return b;
    };
    const opts = { placement: 'outside' as const, neighbors: 4 as const, color: BLACK };
    expect(outlineApi.outline(make(), { ...opts, clip: null }).clipped).toBe(2);
    expect(outlineApi.outline(make(), { ...opts, clip: { x: -1, y: -1, w: 5, h: 5 } }).clipped).toBe(2);
    // selection.selectAll이 만드는 문서 크기 선택 영역: 칠한 결과는 clip null과 같지만 clipped는 0
    const all = make();
    const none = make();
    const rAll = outlineApi.outline(all, { ...opts, clip: { x: 0, y: 0, w: 3, h: 3 } });
    const rNone = outlineApi.outline(none, { ...opts, clip: null });
    expect(Array.from(all.data)).toEqual(Array.from(none.data));
    expect(rAll.painted).toBe(rNone.painted);
    expect(rAll.clipped).toBe(0);
    expect(rNone.clipped).toBe(2);
  });

  it('해석 3: replaceColor from==to는 {dirty:null,count:0}이고 버퍼가 그대로다. from 화소가 없을 때와 결과가 구분되지 않는다', () => {
    const buf: PixelBuffer = { width: 2, height: 1, data: new Uint8ClampedArray(8) };
    setPx(buf, 0, 0, BLACK);
    const snap = clone(buf);
    expect(outlineApi.replaceColor(buf, BLACK, BLACK, null)).toEqual({ dirty: null, count: 0 });
    expect(Array.from(buf.data)).toEqual(Array.from(snap.data));
    // from 화소가 없는 경우도 같은 결과
    expect(outlineApi.replaceColor(buf, OPAQUE, BLACK, null)).toEqual({ dirty: null, count: 0 });
  });
});

describe('QA 확인: 무작위 표본이 의미 있는 경우를 포함하는지', () => {
  it('표본에 clipped>0, clip이 캔버스 밖에 걸친 경우, 칠한 경우가 충분히 들어 있다', () => {
    const rnd = mulberry32(777);
    let clippedPos = 0;
    let clipOff = 0;
    let paintedPos = 0;
    let clipWithClipped = 0;
    for (let run = 0; run < RUNS; run++) {
      const w = 1 + Math.floor(rnd() * 10);
      const h = 1 + Math.floor(rnd() * 10);
      const buf = randomBuffer(rnd, w, h, 2 + Math.floor(rnd() * 5));
      const clip = randomClip(rnd, w, h);
      const placement: OutlinePlacement = rnd() < 0.5 ? 'outside' : 'inside';
      const neighbors: Neighborhood = rnd() < 0.5 ? 4 : 8;
      const color = COLORS[Math.floor(rnd() * COLORS.length)];
      const res = outlineApi.outline(buf, { placement, neighbors, color, clip });
      if (res.clipped > 0) clippedPos++;
      if (res.painted > 0) paintedPos++;
      if (clip !== null && (clip.x < 0 || clip.y < 0 || clip.x + clip.w > w || clip.y + clip.h > h)) clipOff++;
      if (clip !== null && res.clipped > 0) clipWithClipped++;
    }
    console.log(JSON.stringify({ clippedPos, clipOff, paintedPos, clipWithClipped }));
    expect(clippedPos).toBeGreaterThan(100);
    expect(clipOff).toBeGreaterThan(100);
    expect(paintedPos).toBeGreaterThan(1000);
    expect(clipWithClipped).toBeGreaterThan(50);
  });
});

describe('QA 확인: 계약 밖 색 값(0~255 정수가 아님)에 대한 연속 채우기', () => {
  it('color.r=300으로 r=255 영역을 연속 채우기하면 칠해도 화소가 대상 색 그대로라 끝나지 않는다(쓰기 횟수 한도로 끊어 확인)', () => {
    const real = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < real.length; i += 4) {
      real[i] = 255;
      real[i + 3] = 255;
    }
    let writes = 0;
    const LIMIT = 100000;
    const data = new Proxy(real, {
      get(t, p) {
        const v = Reflect.get(t, p, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, p, v) {
        if (++writes > LIMIT) throw new Error('write limit');
        return Reflect.set(t, p, v, t);
      },
    });
    const buf: PixelBuffer = { width: 4, height: 4, data };
    expect(() => fillApi.fill(buf, { x: 0, y: 0 }, { r: 300, g: 0, b: 0, a: 255 }, { mode: 'contiguous', clip: null })).toThrow(
      'write limit',
    );
    // 같은 입력에서 전역 채우기·외곽선·색 교체는 한 번만 훑으므로 끝난다
    writes = 0;
    expect(() => fillApi.fill(buf, { x: 0, y: 0 }, { r: 300, g: 0, b: 0, a: 255 }, { mode: 'global', clip: null })).not.toThrow();
  });
});
