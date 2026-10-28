// 화면 좌표 변환과 줌 계산.
// DOM·window를 쓰지 않는 순수 함수만 둔다. CanvasMetrics는 호출하는 쪽(renderer.metrics())이 넘긴다.
// 식은 계약 src/render/types.ts의 ViewportApi 주석과 src/core/types.ts의 ViewState 주석을 따른다.
import { ZOOM_LEVELS } from '../core/types';
import type { Point, ViewState } from '../core/types';
import { LAYOUT_UNITS_PER_DEVICE_PX } from './types';
import type { CanvasMetrics, ViewLayout, ViewportApi } from './types';

const MIN_ZOOM = Math.min(...ZOOM_LEVELS);
const MAX_ZOOM = Math.max(...ZOOM_LEVELS);

/** -0을 0으로 바꾼다. 상태 비교(Object.is, toEqual)에서 -0과 0이 서로 다른 값으로 읽히지 않게 한다 */
function noNegZero(v: number): number {
  return v === 0 ? 0 : v;
}

/** 화소 크기가 고르도록 줌은 1 이상의 정수만 쓴다. 상태가 정상이면 ZOOM_LEVELS 값이 그대로 나온다 */
function normalizeZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom < 1) return 1;
  return Math.round(zoom);
}

/** pan은 장치 화소 단위 정수다. 정수가 아닌 값이 와도 문서 경계가 장치 화소에 맞도록 반올림한다 */
function normalizePan(pan: number): number {
  return Number.isFinite(pan) ? noNegZero(Math.round(pan)) : 0;
}

/** CSS→장치 비율의 분자·분모. 크기가 0인(숨겨진) 캔버스에서는 NaN·Infinity가 퍼지지 않도록 1:1로 본다 */
interface Scale {
  readonly device: number;
  readonly css: number;
}

function scaleOf(device: number, css: number): Scale {
  return device > 0 && css > 0 ? { device, css } : { device: 1, css: 1 };
}

/**
 * 클라이언트 좌표 → 캔버스 장치 좌표(실수, 1/LAYOUT_UNITS_PER_DEVICE_PX 격자 위의 값).
 * 계약 식의 계산 순서((client-left)*device/css)를 그대로 지켜, 입력 처리와 디버그 훅이 같은 부동소수 결과를 얻게 한다.
 * 그다음 배치 단위 격자에 맞춘다. Chrome은 포인터 좌표를 float32로 넘겨(406.4 → 406.39999) 정수 장치 화소 위치가
 * 357.99999…로 읽히고 floor하면 앞 화소가 된다. 격자 간격(1/64)보다 작은 오차만 지우므로 357.98은 357로 남는다.
 * clientToPixel과 zoomAt이 이 함수 하나를 함께 써서 클릭 위치와 확대 앵커가 같은 장치 좌표를 가리킨다.
 */
function clientToDevice(client: number, offset: number, s: Scale): number {
  const d = ((client - offset) * s.device) / s.css;
  return Math.round(d * LAYOUT_UNITS_PER_DEVICE_PX) / LAYOUT_UNITS_PER_DEVICE_PX;
}

function deviceToClient(device: number, offset: number, s: Scale): number {
  return offset + (device * s.css) / s.device;
}

/** pan을 뺀 문서 왼쪽 위 장치 좌표. 문서가 캔버스보다 크면 음수이고, floor라서 -112.5는 -113이 된다 */
function centeredOrigin(deviceSize: number, docSize: number, zoom: number): number {
  return Math.floor((deviceSize - docSize * zoom) / 2);
}

function layout(view: ViewState, docW: number, docH: number, m: CanvasMetrics): ViewLayout {
  const zoom = normalizeZoom(view.zoom);
  return {
    zoom,
    originX: noNegZero(centeredOrigin(m.deviceWidth, docW, zoom) + normalizePan(view.panX)),
    originY: noNegZero(centeredOrigin(m.deviceHeight, docH, zoom) + normalizePan(view.panY)),
  };
}

function clientToPixel(clientX: number, clientY: number, l: ViewLayout, m: CanvasMetrics): Point {
  const dx = clientToDevice(clientX, m.left, scaleOf(m.deviceWidth, m.cssWidth));
  const dy = clientToDevice(clientY, m.top, scaleOf(m.deviceHeight, m.cssHeight));
  // 반올림하면 화소 오른쪽 절반을 누를 때 옆 칸이 칠해지므로 floor를 쓴다. 범위 밖 값은 도구가 판단하도록 자르지 않는다
  return {
    x: noNegZero(Math.floor((dx - l.originX) / l.zoom)),
    y: noNegZero(Math.floor((dy - l.originY) / l.zoom)),
  };
}

function pixelToClient(x: number, y: number, l: ViewLayout, m: CanvasMetrics): { readonly x: number; readonly y: number } {
  // 화소 중심을 돌려준다. 경계에서 반 화소 떨어져 있어 부동소수 오차가 있어도 clientToPixel이 같은 화소로 되돌린다
  const dx = l.originX + (x + 0.5) * l.zoom;
  const dy = l.originY + (y + 0.5) * l.zoom;
  return {
    x: deviceToClient(dx, m.left, scaleOf(m.deviceWidth, m.cssWidth)),
    y: deviceToClient(dy, m.top, scaleOf(m.deviceHeight, m.cssHeight)),
  };
}

/**
 * 앵커의 장치 좌표 d 아래 문서 위치 u = (d - origin)/zoom(실수)이 새 배율에서도 d에 오도록 하는 pan.
 * 새 origin = d - u×newZoom, pan = 새 origin - 가운데 정렬 origin. 반올림 오차는 최대 0.5 장치 화소라
 * 앵커가 화소 중심이면 확대 전후 같은 화소를 가리킨다.
 */
function anchoredPan(d: number, origin: number, zoom: number, newZoom: number, newCentered: number): number {
  const u = (d - origin) / zoom;
  return normalizePan(d - u * newZoom - newCentered);
}

function zoomAt(
  view: ViewState,
  newZoom: number,
  clientX: number,
  clientY: number,
  docW: number,
  docH: number,
  m: CanvasMetrics,
): ViewState {
  const before = layout(view, docW, docH, m);
  const zoom = normalizeZoom(newZoom);
  const dx = clientToDevice(clientX, m.left, scaleOf(m.deviceWidth, m.cssWidth));
  const dy = clientToDevice(clientY, m.top, scaleOf(m.deviceHeight, m.cssHeight));
  return {
    ...view,
    zoom,
    panX: anchoredPan(dx, before.originX, before.zoom, zoom, centeredOrigin(m.deviceWidth, docW, zoom)),
    panY: anchoredPan(dy, before.originY, before.zoom, zoom, centeredOrigin(m.deviceHeight, docH, zoom)),
  };
}

/**
 * ZOOM_LEVELS에 없는 값(예: 5)도 방향에 맞는 가장 가까운 단계로 옮긴다.
 * 더 갈 단계가 없으면 끝 단계에 머문다. 범위 밖 값(예: 100)도 끝 단계로 돌려 결과가 늘 ZOOM_LEVELS 값이 되게 한다.
 */
function stepZoom(zoom: number, dir: 1 | -1): number {
  if (dir === 1) {
    const larger = ZOOM_LEVELS.filter((z) => z > zoom);
    return larger.length > 0 ? Math.min(...larger) : MAX_ZOOM;
  }
  const smaller = ZOOM_LEVELS.filter((z) => z < zoom);
  return smaller.length > 0 ? Math.max(...smaller) : MIN_ZOOM;
}

function fitZoom(docW: number, docH: number, m: CanvasMetrics): number {
  let best = 1;
  for (const z of ZOOM_LEVELS) {
    // 0.9배 조건을 10·doc·z ≤ 9·device로 바꿔 정수끼리 비교한다. 576 ≤ 640×0.9 같은 경계값에서 부동소수 오차를 피한다
    const fitsW = docW * z * 10 <= m.deviceWidth * 9;
    const fitsH = docH * z * 10 <= m.deviceHeight * 9;
    if (fitsW && fitsH && z > best) best = z;
  }
  return best;
}

function panBy(view: ViewState, dxCss: number, dyCss: number, m: CanvasMetrics): ViewState {
  const sx = scaleOf(m.deviceWidth, m.cssWidth);
  const sy = scaleOf(m.deviceHeight, m.cssHeight);
  return {
    ...view,
    panX: normalizePan(view.panX + (dxCss * sx.device) / sx.css),
    panY: normalizePan(view.panY + (dyCss * sy.device) / sy.css),
  };
}

export const viewportApi: ViewportApi = {
  layout,
  clientToPixel,
  pixelToClient,
  zoomAt,
  stepZoom,
  fitZoom,
  panBy,
};
