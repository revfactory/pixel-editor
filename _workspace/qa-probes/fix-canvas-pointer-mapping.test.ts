// QA 확인용(fix-canvas-pointer-mapping 1회차). 소스는 고치지 않고 판정 근거로만 쓴다.
// 실행: npx vitest run _workspace/qa-probes/fix-canvas-pointer-mapping.test.ts
import { describe, expect, it } from 'vitest';
import { canvasMetricsFor, deviceCanvasSize } from '../../src/render/renderer';
import { viewportApi as vp } from '../../src/render/viewport';
import type { ViewState } from '../../src/core/types';

function view(zoom: number, panX = 0, panY = 0): ViewState {
  return { zoom, panX, panY, showGrid: true };
}

// 결정적 의사 난수(xorshift32)
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}

const DPRS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];

describe('P1 syncSize 뒤 metrics의 비율은 dpr이고 left·top × dpr은 정수 장치 화소다', () => {
  it('무작위 소수 rect 2,000개 × 배율 7가지', () => {
    const r = rng(12345);
    const bad: string[] = [];
    for (const dpr of DPRS) {
      for (let n = 0; n < 2000; n++) {
        const left = Math.fround(r() * 400);
        const top = Math.fround(r() * 120);
        const w = Math.fround(200 + r() * 1800);
        const h = Math.fround(200 + r() * 1200);
        const rect = { left, top, right: left + w, bottom: top + h };
        const buf = deviceCanvasSize(rect, dpr);
        const m = canvasMetricsFor(rect, buf.width, buf.height, dpr);
        const lx = m.left * dpr;
        const ty = m.top * dpr;
        if (Math.abs(lx - Math.round(lx)) > 1e-9 || Math.abs(ty - Math.round(ty)) > 1e-9) bad.push(`${dpr} left/top ${lx} ${ty}`);
        if (Math.abs(m.cssWidth * dpr - buf.width) > 1e-9 || Math.abs(m.cssHeight * dpr - buf.height) > 1e-9) {
          bad.push(`${dpr} size ${m.cssWidth * dpr}/${buf.width} ${m.cssHeight * dpr}/${buf.height}`);
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
});

describe('P2 정수 장치 화소 위치(float32 포함)는 그 장치 화소 줄로 매핑된다', () => {
  it('캔버스 왼쪽 가장자리를 장치 열 K에 두고(rect.left = K/dpr) 버퍼 모든 열 B에서 clientToPixel(줌 1, origin 0)이 B − K다', () => {
    const bad: string[] = [];
    for (const dpr of DPRS) {
      const K = 157;
      const left = Math.fround(K / dpr);
      const bufW = 2400;
      const rect = { left, top: 0, right: left + bufW / dpr, bottom: 100 };
      const m = canvasMetricsFor(rect, bufW, 100, dpr);
      const L = { zoom: 1, originX: 0, originY: 0 };
      for (let b = 0; b < bufW; b++) {
        const B = K + b;
        for (const cx of [B / dpr, Math.fround(B / dpr), (B + 0.5) / dpr, Math.fround((B + 0.5) / dpr), Math.fround((B + 0.99) / dpr)]) {
          const got = vp.clientToPixel(cx, 0, L, m).x;
          if (got !== b) bad.push(`dpr ${dpr} B ${B} cx ${cx}: ${got} ≠ ${b}`);
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
});

describe('P3 격자 맞춤은 Math.round다(계약 ViewportApi.clientToPixel 주석)', () => {
  const ONE = { left: 0, top: 0, cssWidth: 1000, cssHeight: 1000, deviceWidth: 1000, deviceHeight: 1000 };
  const L = { zoom: 1, originX: 0, originY: 0 };
  it('357.99 → 357.984375(floor 357), 357.993 → 358(floor 358)', () => {
    expect(vp.clientToPixel(357.99, 0, L, ONE).x).toBe(357);
    expect(vp.clientToPixel(357.993, 0, L, ONE).x).toBe(358);
  });
});

describe('P4 버퍼를 맞추기 전에는 브라우저가 늘여 그린 비율을 따른다', () => {
  it('dpr 1, rect 880×639.21875, 버퍼 440×320: clientX 120 + 2i는 열 i, clientY 39 + 639/320 × j 근처는 행 j', () => {
    const m = canvasMetricsFor({ left: 120, top: 39, right: 1000, bottom: 678.21875 }, 440, 320, 1);
    const L = { zoom: 1, originX: 0, originY: 0 };
    for (let i = 0; i < 440; i++) {
      expect(vp.clientToPixel(120 + 2 * i, 39, L, m).x).toBe(i);
      expect(vp.clientToPixel(120 + 2 * i + 1.9, 39, L, m).x).toBe(i);
    }
    for (let j = 0; j < 320; j++) {
      expect(vp.clientToPixel(120, 39 + ((j + 0.5) * 639) / 320, L, m).y).toBe(j);
    }
  });
});

describe('P5 확대 앵커: 화소 중심에서 zoomAt 하면 확대 뒤에도 같은 화소가 앵커 아래에 있다', () => {
  it('배율 7가지 × 줌 1→2→4→8→16 × 화소 여러 곳', () => {
    const bad: string[] = [];
    for (const dpr of DPRS) {
      const top = Math.fround(38.8);
      const rect = { left: Math.fround(120.3), top, right: Math.fround(120.3) + 880, bottom: top + 553.8 };
      const buf = deviceCanvasSize(rect, dpr);
      const m = canvasMetricsFor(rect, buf.width, buf.height, dpr);
      for (const [px, py] of [
        [0, 0],
        [5, 27],
        [31, 31],
        [16, 9],
      ] as const) {
        let v = view(1);
        for (const z of [2, 4, 8, 16]) {
          const L = vp.layout(v, 32, 32, m);
          const c = vp.pixelToClient(px, py, L, m);
          const cx = Math.fround(c.x);
          const cy = Math.fround(c.y);
          v = vp.zoomAt(v, z, cx, cy, 32, 32, m);
          const p = vp.clientToPixel(cx, cy, vp.layout(v, 32, 32, m), m);
          if (p.x !== px || p.y !== py) bad.push(`dpr ${dpr} (${px},${py}) 줌 ${z} → (${p.x},${p.y})`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
