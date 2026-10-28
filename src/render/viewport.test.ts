import { describe, expect, it } from 'vitest';
import { ZOOM_LEVELS } from '../core/types';
import type { Point, ViewState } from '../core/types';
import type { CanvasMetrics } from './types';
import { viewportApi as vp } from './viewport';

// 기대값은 손으로 계산한 숫자를 적는다(구현과 같은 식으로 다시 계산하지 않는다).
// 계산 근거는 각 테스트 주석에 적었다. 장치 좌표 = (client - left) × device/css.

/** 기본 조건: css 400×300, device 800×600(비율 2), 캔버스 왼쪽 위 클라이언트 좌표 (10, 20) */
const M: CanvasMetrics = { left: 10, top: 20, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };
/** devicePixelRatio 1.25 화면: css 400×300, device 500×375 */
const R125: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 500, deviceHeight: 375 };

function view(zoom: number, panX = 0, panY = 0, showGrid = true): ViewState {
  return { zoom, panX, panY, showGrid };
}

function isPlainInt(v: number): boolean {
  return Number.isInteger(v) && !Object.is(v, -0);
}

describe('layout', () => {
  it('css 400×300, device 800×600, 문서 32×32, zoom 8, pan 0일 때 layout은 originX 272, originY 172다', () => {
    // (800 - 32×8)/2 = 272, (600 - 32×8)/2 = 172
    expect(vp.layout(view(8), 32, 32, M)).toEqual({ zoom: 8, originX: 272, originY: 172 });
  });

  it('pan은 장치 화소 단위로 origin에 더해진다', () => {
    expect(vp.layout(view(8, 5, -3), 32, 32, M)).toEqual({ zoom: 8, originX: 277, originY: 169 });
  });

  it('가운데 정렬 값이 .5면 floor로 내린다(양수·음수 모두)', () => {
    // (801-256)/2 = 272.5 → 272, (601-256)/2 = 172.5 → 172
    const odd: CanvasMetrics = { ...M, deviceWidth: 801, deviceHeight: 601 };
    expect(vp.layout(view(8), 32, 32, odd)).toEqual({ zoom: 8, originX: 272, originY: 172 });
    // 문서가 캔버스보다 크다: (799-1024)/2 = -112.5 → -113, (599-1024)/2 = -212.5 → -213
    const small: CanvasMetrics = { ...M, deviceWidth: 799, deviceHeight: 599 };
    expect(vp.layout(view(16), 64, 64, small)).toEqual({ zoom: 16, originX: -113, originY: -213 });
  });

  it('1×1 문서도 가운데에 놓인다', () => {
    // (800-64)/2 = 368, (600-64)/2 = 268
    expect(vp.layout(view(64), 1, 1, M)).toEqual({ zoom: 64, originX: 368, originY: 268 });
  });
});

describe('clientToPixel · pixelToClient', () => {
  const L = vp.layout(view(8), 32, 32, M); // origin (272, 172)

  it('같은 조건에서 화소 (0,0), (15,7), (31,31)마다 clientToPixel(pixelToClient(x,y))가 원래 (x,y)다', () => {
    // 화소 중심 장치 좌표 = origin + (x+0.5)×8, 클라이언트 = left/top + 장치/2
    // (0,0): (276,176) → (148,108), (15,7): (396,232) → (208,136), (31,31): (524,424) → (272,232)
    const cases: ReadonlyArray<readonly [Point, Point]> = [
      [{ x: 0, y: 0 }, { x: 148, y: 108 }],
      [{ x: 15, y: 7 }, { x: 208, y: 136 }],
      [{ x: 31, y: 31 }, { x: 272, y: 232 }],
    ];
    for (const [px, client] of cases) {
      const c = vp.pixelToClient(px.x, px.y, L, M);
      expect(c.x).toBeCloseTo(client.x, 9);
      expect(c.y).toBeCloseTo(client.y, 9);
      expect(vp.clientToPixel(c.x, c.y, L, M)).toEqual(px);
    }
  });

  it('화소 5의 왼쪽 경계 클라이언트 좌표는 5로, 그보다 0.01 css px 왼쪽은 4로 바뀐다', () => {
    // 화소 5의 왼쪽 경계: 장치 272+40 = 312 → css 156 → client 166. 위쪽 경계: 172+40 = 212 → 106 → 126
    expect(vp.clientToPixel(166, 126, L, M)).toEqual({ x: 5, y: 5 });
    expect(vp.clientToPixel(165.99, 125.99, L, M)).toEqual({ x: 4, y: 4 });
    // 화소 6의 왼쪽 경계(client 170) 바로 앞은 아직 5다
    expect(vp.clientToPixel(169.99, 129.99, L, M)).toEqual({ x: 5, y: 5 });
    expect(vp.clientToPixel(170, 130, L, M)).toEqual({ x: 6, y: 6 });
  });

  it('문서 왼쪽 바깥을 가리키면 음수 x를 돌려준다(자르지 않는다)', () => {
    // 문서 왼쪽 경계는 client 146. 145 → 장치 270 → (270-272)/8 = -0.25 → -1
    expect(vp.clientToPixel(145, 200, L, M).x).toBe(-1);
    // 캔버스 왼쪽 끝(client 10) → 장치 0 → -272/8 = -34
    expect(vp.clientToPixel(10, 200, L, M).x).toBe(-34);
    // 캔버스보다 더 왼쪽(client 0) → 장치 -20 → -292/8 = -36.5 → -37
    expect(vp.clientToPixel(0, 200, L, M).x).toBe(-37);
  });

  it('문서 위·오른쪽·아래 바깥도 범위 밖 좌표를 그대로 돌려준다', () => {
    // 위: client 20 → 장치 0 → -172/8 = -21.5 → -22
    expect(vp.clientToPixel(200, 20, L, M).y).toBe(-22);
    // 오른쪽 끝: client 410 → 장치 800 → 528/8 = 66, 아래 끝: client 320 → 장치 600 → 428/8 = 53.5 → 53
    expect(vp.clientToPixel(410, 320, L, M)).toEqual({ x: 66, y: 53 });
    // 문서 오른쪽 경계(화소 32, 장치 528 → client 274)
    expect(vp.clientToPixel(273.99, 200, L, M).x).toBe(31);
    expect(vp.clientToPixel(274, 200, L, M).x).toBe(32);
  });

  it('cssWidth 200, deviceWidth 400처럼 CSS로 줄인 캔버스에서도 비율 2를 반영해 같은 화소를 돌려준다', () => {
    // 문서 16×16, zoom 8, 장치 400×300: origin ((400-128)/2, (300-128)/2) = (136, 86)
    // 화소 (3,9)의 중심 장치 좌표 (136+28, 86+76) = (164, 162)
    const full: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };
    const shrunk: CanvasMetrics = { left: 0, top: 0, cssWidth: 200, cssHeight: 150, deviceWidth: 400, deviceHeight: 300 };
    const Lf = vp.layout(view(8), 16, 16, full);
    const Ls = vp.layout(view(8), 16, 16, shrunk);
    expect(Ls).toEqual({ zoom: 8, originX: 136, originY: 86 });
    // 같은 장치 위치는 비율 1 캔버스에서 client (164,162), CSS로 절반 줄인 캔버스에서 client (82,81)이다
    expect(vp.clientToPixel(164, 162, Lf, full)).toEqual({ x: 3, y: 9 });
    expect(vp.clientToPixel(82, 81, Ls, shrunk)).toEqual({ x: 3, y: 9 });
    expect(vp.pixelToClient(3, 9, Ls, shrunk)).toEqual({ x: 82, y: 81 });
    // 줄인 캔버스의 화소 4 왼쪽 경계: 장치 168 → client 84
    expect(vp.clientToPixel(84, 81, Ls, shrunk).x).toBe(4);
    expect(vp.clientToPixel(83.99, 81, Ls, shrunk).x).toBe(3);
  });

  it('비율 1.25 화면에서도 문서의 모든 화소가 pixelToClient → clientToPixel 왕복으로 돌아온다', () => {
    // 문서 32×32, zoom 4: origin ((500-128)/2, floor((375-128)/2)) = (186, 123)
    const L125 = vp.layout(view(4), 32, 32, R125);
    expect(L125).toEqual({ zoom: 4, originX: 186, originY: 123 });
    // 화소 (10,20) 중심 장치 (228, 205) → client (182.4, 164)
    expect(vp.clientToPixel(182.4, 164, L125, R125)).toEqual({ x: 10, y: 20 });
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const c = vp.pixelToClient(x, y, L125, R125);
        expect(vp.clientToPixel(c.x, c.y, L125, R125)).toEqual({ x, y });
      }
    }
  });

  it('크기가 0인 캔버스에서도 NaN을 돌려주지 않는다', () => {
    const hidden: CanvasMetrics = { left: 0, top: 0, cssWidth: 0, cssHeight: 0, deviceWidth: 0, deviceHeight: 0 };
    const Lh = vp.layout(view(8), 16, 16, hidden);
    const p = vp.clientToPixel(5, 5, Lh, hidden);
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    const c = vp.pixelToClient(0, 0, Lh, hidden);
    expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
  });
});

describe('stepZoom', () => {
  it('stepZoom(8,1)=12, stepZoom(64,1)=64, stepZoom(1,-1)=1, stepZoom(5,1)=6, stepZoom(5,-1)=4다', () => {
    expect(vp.stepZoom(8, 1)).toBe(12);
    expect(vp.stepZoom(64, 1)).toBe(64);
    expect(vp.stepZoom(1, -1)).toBe(1);
    expect(vp.stepZoom(5, 1)).toBe(6);
    expect(vp.stepZoom(5, -1)).toBe(4);
  });

  it('모든 단계에서 다음·이전 단계로 옮긴다', () => {
    const up = ZOOM_LEVELS.map((z) => vp.stepZoom(z, 1));
    const down = ZOOM_LEVELS.map((z) => vp.stepZoom(z, -1));
    expect(up).toEqual([2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 64]);
    expect(down).toEqual([1, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48]);
  });

  it('범위 밖 값도 ZOOM_LEVELS 안의 값으로 옮긴다', () => {
    expect(vp.stepZoom(100, 1)).toBe(64);
    expect(vp.stepZoom(100, -1)).toBe(64);
    expect(vp.stepZoom(0.5, 1)).toBe(1);
    expect(vp.stepZoom(0.5, -1)).toBe(1);
    expect(vp.stepZoom(10, 1)).toBe(12);
    expect(vp.stepZoom(10, -1)).toBe(8);
  });
});

describe('zoomAt', () => {
  it('zoomAt으로 4에서 8로 확대할 때 앵커가 화소 중심이면 확대 전후 clientToPixel(앵커)가 같다(앵커 3곳)', () => {
    // zoom 4: origin ((800-128)/2, (600-128)/2) = (336, 236). zoom 8의 가운데 정렬 origin은 (272, 172)
    // 새 pan = (d - (x+0.5)×8) - 272, d = 336 + (x+0.5)×4
    // (0,0): d (338,238) → client (179,139) → 새 origin (334,234) → pan (62, 62)
    // (31,31): d (462,362) → client (241,201) → 새 origin (210,110) → pan (-62, -62)
    // (7,20): d (366,318) → client (193,179) → 새 origin (306,154) → pan (34, -18)
    const v4 = view(4);
    const L4 = vp.layout(v4, 32, 32, M);
    expect(L4).toEqual({ zoom: 4, originX: 336, originY: 236 });
    const cases: ReadonlyArray<readonly [Point, Point, ViewState]> = [
      [{ x: 0, y: 0 }, { x: 179, y: 139 }, view(8, 62, 62)],
      [{ x: 31, y: 31 }, { x: 241, y: 201 }, view(8, -62, -62)],
      [{ x: 7, y: 20 }, { x: 193, y: 179 }, view(8, 34, -18)],
    ];
    for (const [px, anchor, expected] of cases) {
      expect(vp.pixelToClient(px.x, px.y, L4, M)).toEqual(anchor);
      expect(vp.clientToPixel(anchor.x, anchor.y, L4, M)).toEqual(px);
      const v8 = vp.zoomAt(v4, 8, anchor.x, anchor.y, 32, 32, M);
      expect(v8).toEqual(expected);
      expect(vp.clientToPixel(anchor.x, anchor.y, vp.layout(v8, 32, 32, M), M)).toEqual(px);
    }
  });

  it('비율 1.25 화면에서 4에서 6으로 확대해도 앵커 아래 화소가 유지되고 pan은 반올림된다', () => {
    // zoom 4 origin (186, 123). zoom 6 가운데 정렬 origin (floor((500-192)/2), floor((375-192)/2)) = (154, 91)
    // 화소 (10,20) 중심 앵커 client (182.4, 164) → d (228, 205) → 새 origin (228-63, 205-123) = (165, 82) → pan (11, -9)
    const v4 = view(4);
    const v6 = vp.zoomAt(v4, 6, 182.4, 164, 32, 32, R125);
    expect(v6).toEqual(view(6, 11, -9));
    // 중심이 아닌 앵커: d.x = 229(client 183.2) → u = 43/4 = 10.75 → 새 origin 229 - 64.5 = 164.5 → pan 10.5 → 11
    const off = vp.zoomAt(v4, 6, 183.2, 164, 32, 32, R125);
    expect(off.panX).toBe(11);
    expect(vp.clientToPixel(183.2, 164, vp.layout(off, 32, 32, R125), R125)).toEqual({ x: 10, y: 20 });
  });

  it('축소(8 → 4)와 pan이 있는 상태에서도 앵커 아래 화소가 유지된다', () => {
    const v8 = view(8, 40, -24);
    const L8 = vp.layout(v8, 32, 32, M);
    for (const px of [{ x: 0, y: 0 }, { x: 31, y: 31 }, { x: 12, y: 3 }]) {
      const a = vp.pixelToClient(px.x, px.y, L8, M);
      const v4 = vp.zoomAt(v8, 4, a.x, a.y, 32, 32, M);
      expect(v4.zoom).toBe(4);
      expect(vp.clientToPixel(a.x, a.y, vp.layout(v4, 32, 32, M), M)).toEqual(px);
    }
  });

  it('같은 배율로 zoomAt하면 pan이 바뀌지 않고, showGrid는 유지되며 입력 view는 그대로다', () => {
    const v = view(8, 5, -3, false);
    const copy = { ...v };
    expect(vp.zoomAt(v, 8, 123.4, 56.7, 32, 32, M)).toEqual(view(8, 5, -3, false));
    expect(vp.zoomAt(v, 12, 123.4, 56.7, 32, 32, M).showGrid).toBe(false);
    expect(v).toEqual(copy);
  });
});

describe('fitZoom', () => {
  it('fitZoom(32,32, device 800×600)은 16이다', () => {
    // 0.9배 영역 720×540: 32×16 = 512 ≤ 540, 32×24 = 768 > 540
    expect(vp.fitZoom(32, 32, M)).toBe(16);
  });

  it('가로·세로 중 좁은 쪽, 경계값 같음, 들어갈 단계가 없을 때 1', () => {
    // 64×64: 64×8 = 512 ≤ 540, 64×12 = 768 > 540
    expect(vp.fitZoom(64, 64, M)).toBe(8);
    // 64×16: 가로 64×8 = 512 ≤ 720, 64×12 = 768 > 720 → 8
    expect(vp.fitZoom(64, 16, M)).toBe(8);
    // 1×1: 64 ≤ 540 → 가장 큰 단계 64
    expect(vp.fitZoom(1, 1, M)).toBe(64);
    // 640×0.9 = 576 = 48×12 → 같으면 들어간다
    const sq640: CanvasMetrics = { ...M, deviceWidth: 640, deviceHeight: 640 };
    expect(vp.fitZoom(48, 48, sq640)).toBe(12);
    // 639×0.9 = 575.1 < 576 → 한 단계 아래 8
    const sq639: CanvasMetrics = { ...M, deviceWidth: 639, deviceHeight: 639 };
    expect(vp.fitZoom(48, 48, sq639)).toBe(8);
    // 1000×1 > 720이라 어떤 단계도 안 들어간다 → 1
    expect(vp.fitZoom(1000, 10, M)).toBe(1);
    const hidden: CanvasMetrics = { left: 0, top: 0, cssWidth: 0, cssHeight: 0, deviceWidth: 0, deviceHeight: 0 };
    expect(vp.fitZoom(32, 32, hidden)).toBe(1);
  });
});

describe('panBy', () => {
  it('비율 2인 metrics에서 panBy(view,10,-5)는 panX를 20 늘리고 panY를 10 줄인다', () => {
    expect(vp.panBy(view(8), 10, -5, M)).toEqual(view(8, 20, -10));
    expect(vp.panBy(view(8, 3, 4, false), 10, -5, M)).toEqual(view(8, 23, -6, false));
  });

  it('비율 1과 1.25에서도 장치 화소로 바꿔 더한다', () => {
    const one: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };
    expect(vp.panBy(view(8), 10, -5, one)).toEqual(view(8, 10, -5));
    // 4×1.25 = 5, -4×1.25 = -5
    expect(vp.panBy(view(8), 4, -4, R125)).toEqual(view(8, 5, -5));
  });
});

describe('정수 결과', () => {
  const metricsList: readonly CanvasMetrics[] = [
    M,
    R125,
    { left: 3.5, top: 7.25, cssWidth: 333, cssHeight: 217, deviceWidth: 499, deviceHeight: 326 },
    { left: 0, top: 0, cssWidth: 200, cssHeight: 150, deviceWidth: 400, deviceHeight: 300 },
  ];
  const docs: ReadonlyArray<readonly [number, number]> = [[1, 1], [16, 16], [31, 17], [64, 64]];
  const pans: ReadonlyArray<readonly [number, number]> = [[0, 0], [7, -13], [-120, 45]];
  const anchors: ReadonlyArray<readonly [number, number]> = [[13.37, 99.1], [150.5, 120.25], [0, 0], [-40.2, 500.9]];

  it('layout과 zoomAt 결과의 zoom·originX·originY·panX·panY는 모두 정수다', () => {
    let checked = 0;
    for (const m of metricsList) {
      for (const [w, h] of docs) {
        for (const z of ZOOM_LEVELS) {
          for (const [px, py] of pans) {
            const v = view(z, px, py);
            const l = vp.layout(v, w, h, m);
            expect([l.zoom, l.originX, l.originY].every(isPlainInt)).toBe(true);
            for (const [ax, ay] of anchors) {
              for (const nz of [vp.stepZoom(z, 1), vp.stepZoom(z, -1)]) {
                const r = vp.zoomAt(v, nz, ax, ay, w, h, m);
                const rl = vp.layout(r, w, h, m);
                expect([r.zoom, r.panX, r.panY, rl.originX, rl.originY].every(isPlainInt)).toBe(true);
                checked++;
              }
            }
          }
        }
      }
    }
    // 4 metrics × 4 문서 × 12 단계 × 3 pan × 4 앵커 × 2 방향
    expect(checked).toBe(4608);
  });

  it('정수가 아닌 pan이 들어와도 layout의 origin은 정수다', () => {
    // pan 2.6 → 3, -1.4 → -1: (272+3, 172-1)
    expect(vp.layout(view(8, 2.6, -1.4), 32, 32, M)).toEqual({ zoom: 8, originX: 275, originY: 171 });
  });
});
