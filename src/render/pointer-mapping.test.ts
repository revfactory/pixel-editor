import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ViewState } from '../core/types';
import { canvasMetricsFor } from './renderer';
import type { CanvasMetrics } from './types';
import { viewportApi as vp } from './viewport';

// 통합 검증 N5: 포인터가 가리킨 장치 화소 줄과 브라우저가 문서 화소를 그린 장치 화소 줄이 같은지 검사한다.
// 기대값은 브라우저 스크린샷에서 잰 값(_workspace/tmp/r4/base-*.json)과 손으로 계산한 수를 적는다.
// 구현과 같은 식(가장자리 반올림, 1/64 격자 맞춤)으로 기대값을 다시 계산하지 않는다.

function view(zoom: number, panX = 0, panY = 0): ViewState {
  return { zoom, panX, panY, showGrid: true };
}

function near(actual: number, expected: number, eps: number): boolean {
  return Math.abs(actual - expected) <= eps;
}

interface Origin {
  readonly x: number;
  readonly y: number;
}

/** 브라우저에서 잰 캔버스 하나(r4-pointer-sweep.mjs, 창 1280×800) */
interface Measured {
  readonly run: string;
  readonly dpr: number;
  /** getBoundingClientRect()의 left, top, width, height */
  readonly rect: readonly [number, number, number, number];
  readonly bufferW: number;
  readonly bufferH: number;
  /** 버퍼 0열·0행이 놓인 장치 화소 열·줄(스크린샷에서 잰 값) */
  readonly col0: number;
  readonly row0: number;
  /** 손으로 계산한 layout origin. 줌 16·32×32: floor((버퍼 − 512)/2), 줌 1·64×64: floor((버퍼 − 64)/2) */
  readonly origin16: Origin;
  readonly origin1: Origin;
}

const MEASURED: readonly Measured[] = [
  {
    run: '--dpr 1',
    dpr: 1,
    rect: [120, 39, 880, 639.21875],
    bufferW: 880,
    bufferH: 639,
    col0: 120,
    row0: 39,
    // (880−512)/2 = 184, floor((639−512)/2) = 63 / (880−64)/2 = 408, floor((639−64)/2) = 287
    origin16: { x: 184, y: 63 },
    origin1: { x: 408, y: 287 },
  },
  {
    run: '--force-dsf 1',
    dpr: 1,
    rect: [120, 39, 880, 552.21875],
    bufferW: 880,
    bufferH: 552,
    col0: 120,
    row0: 39,
    // (552−512)/2 = 20 / (552−64)/2 = 244
    origin16: { x: 184, y: 20 },
    origin1: { x: 408, y: 244 },
  },
  {
    run: '--force-dsf 1.25',
    dpr: 1.25,
    rect: [120, 38.79999923706055, 880, 553.7999877929688],
    bufferW: 1100,
    bufferH: 692,
    col0: 150,
    row0: 49,
    // (1100−512)/2 = 294, (692−512)/2 = 90 / (1100−64)/2 = 518, (692−64)/2 = 314
    origin16: { x: 294, y: 90 },
    origin1: { x: 518, y: 314 },
  },
  {
    run: '--force-dsf 1.5',
    dpr: 1.5,
    rect: [120, 38.66666793823242, 880, 554.2083740234375],
    bufferW: 1320,
    bufferH: 831,
    col0: 180,
    row0: 58,
    // (1320−512)/2 = 404, floor((831−512)/2) = 159 / (1320−64)/2 = 628, floor((831−64)/2) = 383
    origin16: { x: 404, y: 159 },
    origin1: { x: 628, y: 383 },
  },
  {
    run: '--force-dsf 1.75',
    dpr: 1.75,
    rect: [120.00000762939453, 38.57143020629883, 880.0000610351562, 554.4910888671875],
    bufferW: 1540,
    bufferH: 970,
    col0: 210,
    row0: 68,
    // (1540−512)/2 = 514, (970−512)/2 = 229 / (1540−64)/2 = 738, (970−64)/2 = 453
    origin16: { x: 514, y: 229 },
    origin1: { x: 738, y: 453 },
  },
  {
    run: '--force-dsf 2',
    dpr: 2,
    rect: [120, 39, 880, 552.2109375],
    bufferW: 1760,
    bufferH: 1104,
    col0: 240,
    row0: 78,
    // (1760−512)/2 = 624, (1104−512)/2 = 296 / (1760−64)/2 = 848, (1104−64)/2 = 520
    origin16: { x: 624, y: 296 },
    origin1: { x: 848, y: 520 },
  },
];

function edgesOf(rect: readonly [number, number, number, number]): {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
} {
  const [left, top, width, height] = rect;
  return { left, top, right: left + width, bottom: top + height };
}

function metricsOf(c: Measured): CanvasMetrics {
  return canvasMetricsFor(edgesOf(c.rect), c.bufferW, c.bufferH, c.dpr);
}

function byRun(run: string): Measured {
  const c = MEASURED.find((m) => m.run === run);
  if (c === undefined) throw new Error(`실측 표에 ${run}이 없다`);
  return c;
}

/** 줌 16·32×32 문서, 줌 1·64×64 문서 */
interface Condition {
  readonly zoom: number;
  readonly size: number;
  readonly origin: (c: Measured) => Origin;
}
const CONDITIONS: readonly Condition[] = [
  { zoom: 16, size: 32, origin: (c) => c.origin16 },
  { zoom: 1, size: 64, origin: (c) => c.origin1 },
];

/** 장치 화소 줄 B를 가리키는 포인터 위치 네 가지: 정수 장치 화소, 그 float32 값, 장치 화소 가운데, 그 float32 값 */
function pointerPositions(b: number, dpr: number): readonly number[] {
  return [b / dpr, Math.fround(b / dpr), (b + 0.5) / dpr, Math.fround((b + 0.5) / dpr)];
}

describe('canvasMetricsFor', () => {
  it('canvasMetricsFor({left: 120, top: 39, right: 1000, bottom: 678.21875}, 880, 639, 1)는 {left: 120, top: 39, cssWidth: 880, cssHeight: 639, deviceWidth: 880, deviceHeight: 639}다', () => {
    // 아래 가장자리 678.21875는 장치 줄 678에 놓인다(브라우저 실측 버퍼 높이 639 = 678 − 39)
    expect(canvasMetricsFor({ left: 120, top: 39, right: 1000, bottom: 678.21875 }, 880, 639, 1)).toEqual({
      left: 120,
      top: 39,
      cssWidth: 880,
      cssHeight: 639,
      deviceWidth: 880,
      deviceHeight: 639,
    });
  });

  it('배율 1.25 실측 rect(left 120, top 38.79999923706055, width 880, height 553.7999877929688)와 버퍼 1100×692로 canvasMetricsFor를 부르면 left, top, cssWidth, cssHeight에 1.25를 곱한 값이 150, 49, 1100, 692다(오차 1e-9)', () => {
    // 실측: 버퍼 0열은 장치 열 150, 0행은 장치 줄 49(48.5를 위로 반올림한 줄)에 그려졌다
    const m = metricsOf(byRun('--force-dsf 1.25'));
    expect(near(m.left * 1.25, 150, 1e-9)).toBe(true);
    expect(near(m.top * 1.25, 49, 1e-9)).toBe(true);
    expect(near(m.cssWidth * 1.25, 1100, 1e-9)).toBe(true);
    expect(near(m.cssHeight * 1.25, 692, 1e-9)).toBe(true);
    expect(m.deviceWidth).toBe(1100);
    expect(m.deviceHeight).toBe(692);
  });

  it('실측 표의 나머지 배율에서도 left·top × dpr이 스크린샷에서 잰 버퍼 0열·0행 위치와 같고 cssWidth·cssHeight × dpr이 버퍼 크기와 같다(오차 1e-9)', () => {
    for (const c of MEASURED) {
      const m = metricsOf(c);
      const got = [m.left * c.dpr, m.top * c.dpr, m.cssWidth * c.dpr, m.cssHeight * c.dpr];
      const want = [c.col0, c.row0, c.bufferW, c.bufferH];
      got.forEach((v, k) => expect(near(v, want[k] ?? Number.NaN, 1e-9), `${c.run} ${k}: ${v}`).toBe(true));
    }
  });

  it('canvasMetricsFor({left: 120, top: 39, right: 1000, bottom: 678.21875}, 300, 150, 1)은 {left: 120, top: 39, cssWidth: 880, cssHeight: 639, deviceWidth: 300, deviceHeight: 150}이다(버퍼를 맞추기 전에는 cssWidth가 버퍼가 아니라 그리는 상자 크기를 따른다)', () => {
    expect(canvasMetricsFor({ left: 120, top: 39, right: 1000, bottom: 678.21875 }, 300, 150, 1)).toEqual({
      left: 120,
      top: 39,
      cssWidth: 880,
      cssHeight: 639,
      deviceWidth: 300,
      deviceHeight: 150,
    });
  });

  it('canvasMetricsFor({left: 0, top: 0, right: 320.4, bottom: 240.6}, 320, 241, d)는 d가 0, -2, NaN일 때 모두 {left: 0, top: 0, cssWidth: 320, cssHeight: 241, deviceWidth: 320, deviceHeight: 241}이다. 크기 0 캔버스(rect left·top·right·bottom 모두 10, 버퍼 0×0, dpr 1.5)의 metrics로 layout·clientToPixel을 부르면 x·y가 유한한 수다', () => {
    // dpr을 1로 보면 오른쪽 320.4 → 장치 열 320, 아래 240.6 → 장치 줄 241
    for (const d of [0, -2, Number.NaN]) {
      expect(canvasMetricsFor({ left: 0, top: 0, right: 320.4, bottom: 240.6 }, 320, 241, d)).toEqual({
        left: 0,
        top: 0,
        cssWidth: 320,
        cssHeight: 241,
        deviceWidth: 320,
        deviceHeight: 241,
      });
    }
    // 숨겨진 캔버스: 10 × 1.5 = 장치 15 → left·top 10, 크기 0
    const hidden = canvasMetricsFor({ left: 10, top: 10, right: 10, bottom: 10 }, 0, 0, 1.5);
    expect(hidden).toEqual({ left: 10, top: 10, cssWidth: 0, cssHeight: 0, deviceWidth: 0, deviceHeight: 0 });
    const L = vp.layout(view(16), 32, 32, hidden);
    expect([L.zoom, L.originX, L.originY].every(Number.isFinite)).toBe(true);
    for (const [cx, cy] of [
      [10, 10],
      [0, 0],
      [57.3, -4.9],
    ] as const) {
      const p = vp.clientToPixel(cx, cy, L, hidden);
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });
});

describe('실측 캔버스에서 clientToPixel', () => {
  it('dpr 1 실측 캔버스(spec 표 첫 줄), 32×32 문서, 줌 16, pan 0에서 layout의 originY는 63이고 clientToPixel(560, 262)의 y는 10, clientToPixel(560, 261)의 y는 9다. 64×64 문서, 줌 1에서 clientToPixel(560, 346)의 y는 20이다(수정 전에는 9와 19)', () => {
    const c = byRun('--dpr 1');
    const m = metricsOf(c);
    const L16 = vp.layout(view(16), 32, 32, m);
    expect(L16.originY).toBe(63);
    // 장치 줄 262 = 39 + 63 + 16×10: 행 10의 첫 줄(qa-int-r1-edgeclick.mjs에서 흰색이 시작된 줄)
    expect(vp.clientToPixel(560, 262, L16, m).y).toBe(10);
    expect(vp.clientToPixel(560, 261, L16, m).y).toBe(9);
    // 장치 줄 346 = 39 + 287 + 20: 행 20(qa-int-r1-edgeclick-z1.mjs)
    const L1 = vp.layout(view(1), 64, 64, m);
    expect(vp.clientToPixel(560, 346, L1, m).y).toBe(20);
  });

  it('실측 캔버스에서 clientToPixel 결과가 다음과 같다: 배율 1.25·줌 16·32×32에서 clientX Math.fround(508/1.25)의 x는 4, 배율 1.5·줌 16에서 clientY Math.fround(377/1.5)의 y는 10, 배율 1.75·줌 24·32×32에서 clientX Math.fround(596/1.75)의 x는 0, 배율 2·줌 24에서 clientY 123의 y는 0이다', () => {
    // 1.25: 장치 열 508 − 150 = 버퍼 열 358 = 294 + 16×4 → 화소 4의 첫 열. float32로 406.39999가 넘어온다
    const m125 = metricsOf(byRun('--force-dsf 1.25'));
    expect(vp.clientToPixel(Math.fround(508 / 1.25), 300, vp.layout(view(16), 32, 32, m125), m125).x).toBe(4);
    // 1.5: 장치 줄 377 − 58 = 319 = 159 + 16×10 → 행 10의 첫 줄
    const m15 = metricsOf(byRun('--force-dsf 1.5'));
    expect(vp.clientToPixel(500, Math.fround(377 / 1.5), vp.layout(view(16), 32, 32, m15), m15).y).toBe(10);
    // 1.75·줌 24: originX = (1540 − 768)/2 = 386. 장치 열 596 − 210 = 386 → 화소 0의 첫 열
    const m175 = metricsOf(byRun('--force-dsf 1.75'));
    expect(vp.clientToPixel(Math.fround(596 / 1.75), 300, vp.layout(view(24), 32, 32, m175), m175).x).toBe(0);
    // 2·줌 24: originY = (1104 − 768)/2 = 168. clientY 123 → 장치 줄 246 − 78 = 168 → 행 0의 첫 줄
    const m2 = metricsOf(byRun('--force-dsf 2'));
    expect(vp.clientToPixel(500, 123, vp.layout(view(24), 32, 32, m2), m2).y).toBe(0);
  });

  it('spec 실측 표의 6가지 캔버스 × (줌 16·32×32 문서, 줌 1·64×64 문서), pan 0의 12가지 조건마다, 문서가 그려진 모든 장치 화소 줄 B(실측 0행 위치 + originY부터 문서 높이 × 줌 개)에서 clientY가 B/dpr, Math.fround(B/dpr), (B+0.5)/dpr, Math.fround((B+0.5)/dpr)인 네 경우 모두 clientToPixel의 y가 floor((B − 실측 0행 위치 − originY)/zoom)이다. 열(clientX, 실측 0열 위치, originX)도 같다', () => {
    const mismatches: string[] = [];
    let checked = 0;
    for (const c of MEASURED) {
      const m = metricsOf(c);
      for (const cond of CONDITIONS) {
        const o = cond.origin(c);
        const L = vp.layout(view(cond.zoom), cond.size, cond.size, m);
        expect(L, `${c.run} 줌 ${cond.zoom}`).toEqual({ zoom: cond.zoom, originX: o.x, originY: o.y });
        const span = cond.size * cond.zoom;
        // 문서 바로 앞 줄(k = −1)과 바로 뒤 줄(k = span)도 넣어 문서 경계 바깥이 −1·size로 나오는지 함께 본다
        for (let k = -1; k <= span; k++) {
          const want = Math.floor(k / cond.zoom);
          const rowB = c.row0 + o.y + k;
          const colB = c.col0 + o.x + k;
          for (const pos of pointerPositions(rowB, c.dpr)) {
            const got = vp.clientToPixel(300, pos, L, m).y;
            checked++;
            if (got !== want) mismatches.push(`${c.run} 줌 ${cond.zoom} 행 B=${rowB} clientY=${pos}: ${got} ≠ ${want}`);
          }
          for (const pos of pointerPositions(colB, c.dpr)) {
            const got = vp.clientToPixel(pos, 300, L, m).x;
            checked++;
            if (got !== want) mismatches.push(`${c.run} 줌 ${cond.zoom} 열 B=${colB} clientX=${pos}: ${got} ≠ ${want}`);
          }
        }
      }
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
    // 6 캔버스 × (514 + 66)줄 × 4 위치 × 행·열 2
    expect(checked).toBe(6 * (514 + 66) * 4 * 2);
  });

  it('같은 12가지 조건에서 모든 i(0 ≤ i < 문서 크기)에 대해 pixelToClient(i, 크기−1−i)의 x × dpr − 실측 0열 위치가 originX + (i + 0.5) × zoom과, y × dpr − 실측 0행 위치가 originY + (크기−1−i + 0.5) × zoom과 1e-6 안에서 같고, 그 좌표를 clientToPixel에 넣으면 (i, 크기−1−i)가 나온다', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const c of MEASURED) {
      const m = metricsOf(c);
      for (const cond of CONDITIONS) {
        const o = cond.origin(c);
        const L = vp.layout(view(cond.zoom), cond.size, cond.size, m);
        for (let i = 0; i < cond.size; i++) {
          const j = cond.size - 1 - i;
          const p = vp.pixelToClient(i, j, L, m);
          const devX = p.x * c.dpr - c.col0;
          const devY = p.y * c.dpr - c.row0;
          const wantX = o.x + (i + 0.5) * cond.zoom;
          const wantY = o.y + (j + 0.5) * cond.zoom;
          if (!near(devX, wantX, 1e-6) || !near(devY, wantY, 1e-6)) {
            failures.push(`${c.run} 줌 ${cond.zoom} (${i},${j}): 장치 (${devX}, ${devY}) ≠ (${wantX}, ${wantY})`);
          }
          const back = vp.clientToPixel(p.x, p.y, L, m);
          if (back.x !== i || back.y !== j) failures.push(`${c.run} 줌 ${cond.zoom} (${i},${j}) 왕복 → (${back.x},${back.y})`);
          checked++;
        }
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // 6 캔버스 × (32 + 64)
    expect(checked).toBe(6 * 96);
  });
});

describe('장치 좌표의 1/64 격자 맞춤', () => {
  const ONE: CanvasMetrics = { left: 0, top: 0, cssWidth: 1000, cssHeight: 1000, deviceWidth: 1000, deviceHeight: 1000 };

  it('metrics {left 0, top 0, cssWidth 1000, cssHeight 1000, deviceWidth 1000, deviceHeight 1000}, layout {zoom 1, originX 0, originY 0}에서 clientToPixel(357.99999, 0)의 x는 358이고 clientToPixel(357.98, 0)의 x는 357이다', () => {
    const L = { zoom: 1, originX: 0, originY: 0 };
    // 357.99999는 격자 간격(1/64 = 0.015625)보다 훨씬 작은 오차라 358로 맞춰진다. 357.98은 357.984375로 맞춰져 357로 남는다
    expect(vp.clientToPixel(357.99999, 0, L, ONE).x).toBe(358);
    expect(vp.clientToPixel(357.98, 0, L, ONE).x).toBe(357);
    // 세로도 같다
    expect(vp.clientToPixel(0, 357.99999, L, ONE).y).toBe(358);
    expect(vp.clientToPixel(0, 357.98, L, ONE).y).toBe(357);
    // 캔버스 왼쪽 바깥(음수)에서도 같은 쪽으로 맞춘다: −0.00001 → 0, −0.02 → −0.015625 → −1
    expect(vp.clientToPixel(-0.00001, 0, L, ONE).x).toBe(0);
    expect(vp.clientToPixel(-0.02, 0, L, ONE).x).toBe(-1);
  });

  it('zoomAt도 clientToPixel과 같은 격자 맞춤으로 앵커의 장치 좌표를 구한다: 앵커 500.50001은 500.5와 같은 pan을 낸다', () => {
    // 32×32, 줌 1 → 2. 줌 1 origin = floor((1000 − 32)/2) = 484, 줌 2 가운데 origin = floor((1000 − 64)/2) = 468
    // 앵커 d = 500.5: u = 16.5, 새 origin = 500.5 − 33 = 467.5, pan = −0.5 → Math.round → 0
    // 격자 맞춤이 없으면 d = 500.50001에서 u = 16.50001, 새 origin = 467.49999, pan = −0.50001 → −1이 된다
    const v1 = view(1);
    expect(vp.zoomAt(v1, 2, 500.5, 500.5, 32, 32, ONE)).toEqual(view(2, 0, 0));
    expect(vp.zoomAt(v1, 2, 500.50001, 500.50001, 32, 32, ONE)).toEqual(view(2, 0, 0));
  });
});

describe('renderer.ts·viewport.ts 파일 검사', () => {
  // 블록 주석과 줄 주석을 지운 코드. 두 파일에는 '//'가 들어간 문자열이 없다
  function codeOf(file: string): string {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  }
  const rendererCode = codeOf('./renderer.ts');
  const viewportCode = codeOf('./viewport.ts');
  const importsConstant = /import\s*\{[^}]*\bLAYOUT_UNITS_PER_DEVICE_PX\b[^}]*\}\s*from\s*'\.\/types'/;
  const declaresConstant = /\b(?:const|let|var)\s+LAYOUT_UNITS_PER_DEVICE_PX\b/;

  it("renderer.ts와 viewport.ts의 코드(주석 제외)에 LAYOUT_UNITS_PER_DEVICE_PX를 정의하는 const 선언이 없고 두 파일 모두 './types'에서 이 이름을 import한다. renderer.ts의 metrics() 본문은 canvasMetricsFor(canvas.getBoundingClientRect(), canvas.width, canvas.height, …)를 돌려준다(파일 검색으로 확인)", () => {
    for (const [name, code] of [
      ['renderer.ts', rendererCode],
      ['viewport.ts', viewportCode],
    ] as const) {
      expect(code, name).not.toMatch(declaresConstant);
      expect(code, name).toMatch(importsConstant);
    }
    const start = rendererCode.indexOf('function metrics(');
    expect(start).toBeGreaterThan(-1);
    const end = rendererCode.indexOf('function ', start + 1);
    const body = rendererCode.slice(start, end);
    expect(body).toMatch(/return canvasMetricsFor\(canvas\.getBoundingClientRect\(\), canvas\.width, canvas\.height, /);
    // rect 값을 그대로 넘기던 이전 구현이 남아 있지 않다
    expect(body).not.toMatch(/\.width,\s*\n?\s*cssHeight|cssWidth:\s*\w+\.width/);
    // onion.test.ts가 syncSize 본문을 잘라 읽는 순서(syncSize 다음 metrics)를 지킨다
    expect(rendererCode.indexOf('function syncSize(')).toBeLessThan(start);
  });
});
