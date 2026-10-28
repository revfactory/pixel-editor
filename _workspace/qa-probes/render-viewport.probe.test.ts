// render-viewport 항목 검증용 확인 테스트(QA). 구현과 다른 경로(계약 주석의 식을 그대로 옮긴 식, 손 계산 값)로 비교한다.
import { describe, expect, it } from 'vitest';
import { ZOOM_LEVELS } from '../../src/core/types';
import type { ViewState } from '../../src/core/types';
import type { CanvasMetrics } from '../../src/render/types';
import { viewportApi as vp } from '../../src/render/viewport';

function view(zoom: number, panX = 0, panY = 0): ViewState {
  return { zoom, panX, panY, showGrid: true };
}

// 결정적 의사 난수(LCG)
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// 계약 식을 그대로 옮긴 기준 구현
function refLayout(v: ViewState, w: number, h: number, m: CanvasMetrics) {
  return {
    zoom: v.zoom,
    originX: Math.floor((m.deviceWidth - w * v.zoom) / 2) + v.panX,
    originY: Math.floor((m.deviceHeight - h * v.zoom) / 2) + v.panY,
  };
}
function refClientToPixel(cx: number, cy: number, l: { zoom: number; originX: number; originY: number }, m: CanvasMetrics) {
  return {
    x: Math.floor(((cx - m.left) * m.deviceWidth / m.cssWidth - l.originX) / l.zoom),
    y: Math.floor(((cy - m.top) * m.deviceHeight / m.cssHeight - l.originY) / l.zoom),
  };
}

// 실제 브라우저에서 나올 법한 비율: 1, 1.25, 1.5, 1.75, 2, 2.25, 3, CSS 축소 2, 홀수 크기
const METRICS: CanvasMetrics[] = [
  { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 },
  { left: 12.5, top: 48.3, cssWidth: 801, cssHeight: 557, deviceWidth: 1001, deviceHeight: 696 },
  { left: 220, top: 36, cssWidth: 913, cssHeight: 641, deviceWidth: 1370, deviceHeight: 962 },
  { left: 3.7, top: 9.1, cssWidth: 777, cssHeight: 433, deviceWidth: 1360, deviceHeight: 758 },
  { left: 10, top: 20, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 },
  { left: 0.33, top: 0.66, cssWidth: 1211, cssHeight: 703, deviceWidth: 2725, deviceHeight: 1582 },
  { left: 5, top: 5, cssWidth: 333, cssHeight: 222, deviceWidth: 999, deviceHeight: 666 },
  { left: 0, top: 0, cssWidth: 200, cssHeight: 150, deviceWidth: 400, deviceHeight: 300 },
];

describe('계약 식과 같은 결과', () => {
  it('정상 입력(ZOOM_LEVELS, 정수 pan)에서 layout이 계약 식과 같다', () => {
    const r = rng(1);
    let n = 0;
    for (const m of METRICS) {
      for (const z of ZOOM_LEVELS) {
        for (let k = 0; k < 20; k++) {
          const w = 1 + Math.floor(r() * 128);
          const h = 1 + Math.floor(r() * 128);
          const v = view(z, Math.floor(r() * 801) - 400, Math.floor(r() * 801) - 400);
          expect(vp.layout(v, w, h, m)).toEqual(refLayout(v, w, h, m));
          n++;
        }
      }
    }
    expect(n).toBe(METRICS.length * ZOOM_LEVELS.length * 20);
  });

  it('clientToPixel이 계약 식(같은 계산 순서)과 비트 단위로 같다(임의 클라이언트 좌표)', () => {
    const r = rng(2);
    let n = 0;
    for (const m of METRICS) {
      for (const z of ZOOM_LEVELS) {
        const l = refLayout(view(z, Math.floor(r() * 201) - 100, Math.floor(r() * 201) - 100), 32, 32, m);
        for (let k = 0; k < 200; k++) {
          const cx = m.left - 50 + r() * (m.cssWidth + 100);
          const cy = m.top - 50 + r() * (m.cssHeight + 100);
          const got = vp.clientToPixel(cx, cy, l, m);
          const exp = refClientToPixel(cx, cy, l, m);
          expect(got.x === exp.x || (got.x === 0 && exp.x === 0)).toBe(true);
          expect(got.y === exp.y || (got.y === 0 && exp.y === 0)).toBe(true);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(19000);
  });

  it('모든 비율·모든 줌에서 pixelToClient → clientToPixel 왕복(64×64 문서의 모든 화소)', () => {
    let n = 0;
    for (const m of METRICS) {
      for (const z of ZOOM_LEVELS) {
        const l = vp.layout(view(z, 7, -11), 64, 64, m);
        for (let y = 0; y < 64; y++) {
          for (let x = 0; x < 64; x++) {
            const c = vp.pixelToClient(x, y, l, m);
            const p = vp.clientToPixel(c.x, c.y, l, m);
            if (p.x !== x || p.y !== y) throw new Error(`왕복 실패 m=${JSON.stringify(m)} z=${z} (${x},${y}) → ${JSON.stringify(p)}`);
            n++;
          }
        }
      }
    }
    expect(n).toBe(METRICS.length * ZOOM_LEVELS.length * 4096);
  });
});

describe('수용 기준 손 계산 재확인', () => {
  const M: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };
  it('layout originX 272, originY 172 (left/top 0인 metrics에서도)', () => {
    expect(vp.layout(view(8), 32, 32, M)).toEqual({ zoom: 8, originX: 272, originY: 172 });
  });
  it('화소 5 왼쪽 경계 client = (272+40)/2 = 156 → 5, 155.99 → 4', () => {
    const l = vp.layout(view(8), 32, 32, M);
    expect(vp.clientToPixel(156, 106, l, M)).toEqual({ x: 5, y: 5 });
    expect(vp.clientToPixel(155.99, 105.99, l, M)).toEqual({ x: 4, y: 4 });
  });
  it('왼쪽 바깥은 음수 x', () => {
    const l = vp.layout(view(8), 32, 32, M);
    // client 135 → 장치 270 → (270-272)/8 → -1
    expect(vp.clientToPixel(135, 150, l, M).x).toBe(-1);
    expect(vp.clientToPixel(-100, 150, l, M).x).toBe(Math.floor((-200 - 272) / 8));
  });
  it('panBy 비율 2: panX +20, panY -10, 다른 필드 유지', () => {
    expect(vp.panBy({ zoom: 12, panX: -7, panY: 9, showGrid: false }, 10, -5, M)).toEqual({ zoom: 12, panX: 13, panY: -1, showGrid: false });
  });
  it('fitZoom(32,32, 800×600)=16', () => {
    expect(vp.fitZoom(32, 32, M)).toBe(16);
  });
});

describe('zoomAt', () => {
  it('모든 줌 쌍(새 줌 2 이상)·모든 비율에서 화소 중심 앵커의 화소가 유지된다', () => {
    const r = rng(3);
    let n = 0;
    for (const m of METRICS) {
      for (const z of ZOOM_LEVELS) {
        for (const z2 of ZOOM_LEVELS.filter((q) => q >= 2)) {
          const v = view(z, Math.floor(r() * 101) - 50, Math.floor(r() * 101) - 50);
          const l = vp.layout(v, 32, 32, m);
          for (let k = 0; k < 6; k++) {
            const x = Math.floor(r() * 32);
            const y = Math.floor(r() * 32);
            const a = vp.pixelToClient(x, y, l, m);
            const v2 = vp.zoomAt(v, z2, a.x, a.y, 32, 32, m);
            expect(v2.zoom).toBe(z2);
            const p = vp.clientToPixel(a.x, a.y, vp.layout(v2, 32, 32, m), m);
            if (p.x !== x || p.y !== y) throw new Error(`앵커 유지 실패 m=${JSON.stringify(m)} ${z}→${z2} (${x},${y}) → ${JSON.stringify(p)}`);
            n++;
          }
        }
      }
    }
    expect(n).toBe(METRICS.length * 12 * 11 * 6);
  });

  it('(결함 재현, minor) 비율 1.25에서 2 → 1로 축소하면 화소 중심 앵커가 옆 화소로 바뀐다', () => {
    // css 400×300, device 500×375, zoom 2, pan (-20,-20), 문서 32×32 → origin (198, 135)
    // 화소 (14,14) 중심 장치 좌표 (227, 164) → client (181.6, 131.2)
    // 정확한 계산: u = 14.5, 새 origin = 164 - 14.5 = 149.5, pan = round(149.5 - 171) = -21 → origin 150 → floor(164-150) = 14
    // 부동소수: clientToDevice(131.2) = 163.99999999999997이라 floor(13.99999999999997) = 13이 된다
    const m: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 500, deviceHeight: 375 };
    const v = view(2, -20, -20);
    const l = vp.layout(v, 32, 32, m);
    expect(l).toEqual({ zoom: 2, originX: 198, originY: 135 });
    const a = vp.pixelToClient(14, 14, l, m);
    const v1 = vp.zoomAt(v, 1, a.x, a.y, 32, 32, m);
    expect(vp.clientToPixel(a.x, a.y, vp.layout(v1, 32, 32, m), m)).toEqual({ x: 14, y: 14 });
  });

  it('중심이 아닌 앵커에서도 앵커 아래 문서 위치의 어긋남은 0.5 장치 화소 이하다', () => {
    const r = rng(4);
    for (const m of METRICS) {
      const rx = m.deviceWidth / m.cssWidth;
      for (let k = 0; k < 300; k++) {
        const z = ZOOM_LEVELS[Math.floor(r() * ZOOM_LEVELS.length)];
        const z2 = ZOOM_LEVELS[Math.floor(r() * ZOOM_LEVELS.length)];
        const v = view(z, Math.floor(r() * 201) - 100, 0);
        const l = vp.layout(v, 40, 40, m);
        const cx = m.left + r() * m.cssWidth;
        const d = (cx - m.left) * rx;
        const u = (d - l.originX) / z;
        const l2 = vp.layout(vp.zoomAt(v, z2, cx, m.top, 40, 40, m), 40, 40, m);
        const drift = Math.abs(l2.originX + u * z2 - d);
        expect(drift).toBeLessThanOrEqual(0.5 + 1e-9);
      }
    }
  });

  it('캔버스 가운데를 앵커로 쓰면 장치 크기가 짝수일 때 키보드 식 pan\' = round(pan*z\'/z)와 같다', () => {
    const m: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };
    const v = view(8, 20, -12);
    const v2 = vp.zoomAt(v, 16, 200, 150, 32, 32, m);
    expect(v2).toEqual(view(16, 40, -24));
  });
});

describe('stepZoom', () => {
  it('단계 사이 값은 방향에 맞는 가장 가까운 단계로 간다', () => {
    const r = rng(5);
    for (let k = 0; k < 2000; k++) {
      const z = 1 + r() * 63;
      const up = vp.stepZoom(z, 1);
      const down = vp.stepZoom(z, -1);
      const expUp = ZOOM_LEVELS.find((q) => q > z) ?? 64;
      const expDown = [...ZOOM_LEVELS].reverse().find((q) => q < z) ?? 1;
      expect(up).toBe(expUp);
      expect(down).toBe(expDown);
    }
    // 손 계산: 7 → 8 / 6, 13 → 16 / 12, 50 → 64 / 48
    expect([vp.stepZoom(7, 1), vp.stepZoom(7, -1)]).toEqual([8, 6]);
    expect([vp.stepZoom(13, 1), vp.stepZoom(13, -1)]).toEqual([16, 12]);
    expect([vp.stepZoom(50, 1), vp.stepZoom(50, -1)]).toEqual([64, 48]);
  });
});

describe('fitZoom', () => {
  it('독립 구현(유리수 비교)과 같다', () => {
    const r = rng(6);
    for (let k = 0; k < 3000; k++) {
      const m: CanvasMetrics = {
        left: 0, top: 0, cssWidth: 100, cssHeight: 100,
        deviceWidth: 1 + Math.floor(r() * 3000), deviceHeight: 1 + Math.floor(r() * 3000),
      };
      const w = 1 + Math.floor(r() * 256);
      const h = 1 + Math.floor(r() * 256);
      // BigInt로 docW*z ≤ 0.9*device를 판정한다
      let best = 1;
      for (const z of ZOOM_LEVELS) {
        const okW = BigInt(w * z) * 10n <= BigInt(m.deviceWidth) * 9n;
        const okH = BigInt(h * z) * 10n <= BigInt(m.deviceHeight) * 9n;
        if (okW && okH) best = Math.max(best, z);
      }
      expect(vp.fitZoom(w, h, m)).toBe(best);
    }
  });
});

describe('panBy 반올림(소비자 참고)', () => {
  it('비율 1.5에서 1 css px씩 오른쪽·왼쪽으로 10번 옮기면 이동량이 비대칭이다', () => {
    const m: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 600, deviceHeight: 450 };
    let right = view(8);
    let left = view(8);
    for (let i = 0; i < 10; i++) {
      right = vp.panBy(right, 1, 0, m);
      left = vp.panBy(left, -1, 0, m);
    }
    // 누적 이동량 10 css px = 15 장치 화소가 맞지만 호출마다 반올림해 +20, -10이 된다
    expect(right.panX).toBe(20);
    expect(left.panX).toBe(-10);
    // 끌기 시작 view에 누적 이동량을 한 번에 넘기면 정확하다
    expect(vp.panBy(view(8), 10, 0, m).panX).toBe(15);
    expect(vp.panBy(view(8), -10, 0, m).panX).toBe(-15);
  });
});
