// QA 확인용 테스트(fix-outline-clipped 1회차).
// 1) 계약 OutlineResult.clipped(개정 3) 문장을 그대로 옮긴 전수 조사 기준 구현과 무작위 격자에서 비교한다.
//    기준 구현은 캔버스 둘레 3칸까지 모든 캔버스 밖 위치를 훑는다(구현의 '띠 1칸만 본다'와 다른 방식).
// 2) (브라우저) 기준 6의 액션 경로(selectAll → outline.apply → notice)를 저장소·액션으로 실행한다.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { outlineApi } from '../../src/core/outline';
import { storeApi } from '../../src/core/store';
import type { Neighborhood, OutlinePlacement, PixelBuffer, RGBA, Rect } from '../../src/core/types';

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
  { r: 255, g: 0, b: 0, a: 0 },
  { r: 8, g: 8, b: 8, a: 255 },
  { r: 8, g: 248, b: 248, a: 255 },
  { r: 8, g: 8, b: 8, a: 1 },
];

function randomBuffer(rnd: () => number, w: number, h: number): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  const density = rnd();
  for (let p = 0; p < w * h; p++) {
    const c = rnd() < density ? COLORS[2 + Math.floor(rnd() * 3)] : COLORS[Math.floor(rnd() * 2)];
    data[p * 4] = c.r;
    data[p * 4 + 1] = c.g;
    data[p * 4 + 2] = c.b;
    data[p * 4 + 3] = c.a;
  }
  return { width: w, height: h, data };
}

/** 선택 영역처럼 문서 안으로 잘린 clip(전체 선택 포함), 캔버스 밖으로 걸친 clip, null을 섞는다 */
function randomClip(rnd: () => number, w: number, h: number): Rect | null {
  const k = rnd();
  if (k < 0.2) return null;
  if (k < 0.4) return { x: 0, y: 0, w, h };
  if (k < 0.7) {
    const x = Math.floor(rnd() * w);
    const y = Math.floor(rnd() * h);
    return { x, y, w: 1 + Math.floor(rnd() * (w - x)), h: 1 + Math.floor(rnd() * (h - y)) };
  }
  const x = Math.floor(rnd() * (w + 4)) - 2;
  const y = Math.floor(rnd() * (h + 4)) - 2;
  return { x, y, w: 1 + Math.floor(rnd() * (w + 2)), h: 1 + Math.floor(rnd() * (h + 2)) };
}

const N4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const N8 = [...N4, [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/** 계약 문장: 캔버스 밖 위치 가운데 이웃(4·8)에 판정용 불투명 화소(캔버스 안, clip 안, 알파 > 0)가 있는 위치 수 */
function refClipped(b: PixelBuffer, placement: OutlinePlacement, neighbors: Neighborhood, clip: Rect | null): number {
  if (placement !== 'outside') return 0;
  const inClip = (x: number, y: number) =>
    clip === null || (x >= clip.x && x < clip.x + clip.w && y >= clip.y && y < clip.y + clip.h);
  const onCanvas = (x: number, y: number) => x >= 0 && y >= 0 && x < b.width && y < b.height;
  const solid = (x: number, y: number) => onCanvas(x, y) && inClip(x, y) && b.data[(y * b.width + x) * 4 + 3] > 0;
  const offs = neighbors === 8 ? N8 : N4;
  let n = 0;
  for (let y = -3; y < b.height + 3; y++)
    for (let x = -3; x < b.width + 3; x++) {
      if (onCanvas(x, y)) continue;
      if (offs.some(([dx, dy]) => solid(x + dx, y + dy))) n++;
    }
  return n;
}

describe('fix-outline-clipped 기준 구현 대조', () => {
  it('무작위 4000건에서 clipped가 계약 문장(개정 3) 기준 구현과 같다', () => {
    const rnd = mulberry32(20261014);
    let fullSelectWithClip = 0;
    for (let run = 0; run < 4000; run++) {
      const w = 1 + Math.floor(rnd() * 9);
      const h = 1 + Math.floor(rnd() * 9);
      const buf = randomBuffer(rnd, w, h);
      const snap: PixelBuffer = { width: w, height: h, data: Uint8ClampedArray.from(buf.data) };
      const clip = randomClip(rnd, w, h);
      const placement: OutlinePlacement = rnd() < 0.75 ? 'outside' : 'inside';
      const neighbors: Neighborhood = rnd() < 0.5 ? 4 : 8;
      const expected = refClipped(snap, placement, neighbors, clip);
      const res = outlineApi.outline(buf, { placement, neighbors, color: COLORS[3], clip });
      expect(res.clipped, JSON.stringify({ run, w, h, clip, placement, neighbors })).toBe(expected);
      if (clip !== null && clip.x === 0 && clip.y === 0 && clip.w === w && clip.h === h && expected > 0) fullSelectWithClip++;
    }
    // 전체 선택 사례 가운데 잘림이 0보다 큰 경우가 충분히 나왔는지(규칙 변경을 실제로 시험했는지)
    expect(fullSelectWithClip).toBeGreaterThan(100);
  });

  it('전체 선택 clip은 clip null과 버퍼·반환값이 모두 같다(무작위 1000건)', () => {
    const rnd = mulberry32(99);
    for (let run = 0; run < 1000; run++) {
      const w = 1 + Math.floor(rnd() * 9);
      const h = 1 + Math.floor(rnd() * 9);
      const a = randomBuffer(rnd, w, h);
      const b: PixelBuffer = { width: w, height: h, data: Uint8ClampedArray.from(a.data) };
      const placement: OutlinePlacement = rnd() < 0.5 ? 'outside' : 'inside';
      const neighbors: Neighborhood = rnd() < 0.5 ? 4 : 8;
      const ra = outlineApi.outline(a, { placement, neighbors, color: COLORS[2], clip: { x: 0, y: 0, w, h } });
      const rb = outlineApi.outline(b, { placement, neighbors, color: COLORS[2], clip: null });
      expect(ra, JSON.stringify({ run })).toEqual(rb);
      expect(Array.from(a.data)).toEqual(Array.from(b.data));
    }
  });
});

describe('fix-outline-clipped (브라우저) 기준 6의 액션 경로', () => {
  const BLACK = { r: 8, g: 8, b: 8, a: 255 };

  function setup(): ReturnType<typeof storeApi.create> {
    const d = documentApi.create({ width: 32, height: 32 });
    bufferApi.set(documentApi.celAt(d, 0, 0), 0, 0, { r: 200, g: 100, b: 50, a: 255 });
    return storeApi.create(d);
  }

  it('32×32 문서 (0,0)에 화소, 전체 선택 후 바깥쪽 4이웃 외곽선이면 notice가 warn이고 문구에 2가 들어간다', () => {
    const s = setup();
    expect(actionsApi.apply(s, { type: 'selection.selectAll' }).ok).toBe(true);
    expect(s.getState().selection).toEqual({ x: 0, y: 0, w: 32, h: 32 });
    const r = actionsApi.apply(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: BLACK } });
    expect(r.ok).toBe(true);
    const n = s.getState().notice;
    expect(n?.level).toBe('warn');
    expect(n?.text).toBe('외곽선 2화소가 캔버스 밖으로 잘렸습니다');
    expect(n?.text).toContain('2');
    // 칠한 결과와 실행 취소 1단계
    const cel = documentApi.celAt(s.getState().doc, 0, 0);
    expect(bufferApi.get(cel, 1, 0)).toEqual(BLACK);
    expect(bufferApi.get(cel, 0, 1)).toEqual(BLACK);
    expect(s.history.undoDepth()).toBe(1);
  });

  it('선택 영역을 캔버스 밖으로 걸쳐 지정해도 문서 안으로 잘린 뒤 같은 경고가 나온다', () => {
    const s = setup();
    actionsApi.apply(s, { type: 'selection.set', rect: { x: -5, y: -5, w: 10, h: 10 } });
    expect(s.getState().selection).toEqual({ x: 0, y: 0, w: 5, h: 5 });
    actionsApi.apply(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 8, color: BLACK } });
    expect(s.getState().notice?.level).toBe('warn');
    expect(s.getState().notice?.text).toBe('외곽선 5화소가 캔버스 밖으로 잘렸습니다');
  });

  it('가장자리 화소가 선택 영역 밖이면 잘림 경고 없이 info다', () => {
    const s = setup();
    actionsApi.apply(s, { type: 'selection.set', rect: { x: 5, y: 5, w: 10, h: 10 } });
    actionsApi.apply(s, { type: 'outline.apply', options: { placement: 'outside', neighbors: 4, color: BLACK } });
    expect(s.getState().notice?.level).toBe('info');
    expect(s.getState().notice?.text).toBe('바뀐 화소가 없습니다');
  });
});
