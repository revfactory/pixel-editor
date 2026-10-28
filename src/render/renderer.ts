// 편집 캔버스 렌더러.
// 그리기 순서(계약 Renderer 주석): 바깥 배경 → 문서 영역 체커보드 → 어니언 스킨 → 현재 프레임 합성 →
// 격자 → 대칭 축 → 선택 영역 점선 → 커서 미리보기.
// 좌표 계산은 DOM 없이 검사할 수 있도록 planRender(순수 함수)에 모으고, render는 그 결과대로 칠하기만 한다.
// 모듈 최상위에서 document·window에 접근하지 않는다(Node 테스트가 planRender를 가져다 쓴다).
// 렌더러는 상태와 문서를 바꾸지 않는다. 어니언 스킨·합성은 새 버퍼를 만들어 화면에만 올린다.
import { compositeApi } from '../core/composite';
import { GRID_MIN_ZOOM } from '../core/types';
import type { EditorState, OnionSkinSettings, PixelBuffer, PixelDocument, RGBA } from '../core/types';
import { onionApi } from './onion';
import { CANVAS_COLORS, CHECKER_CELL_PX, LAYOUT_UNITS_PER_DEVICE_PX } from './types';
import type { CanvasMetrics, OnionLayer, RenderOverlay, Renderer, RendererApi, ViewLayout } from './types';
import { viewportApi } from './viewport';

/** 장치 화소 단위 정수 사각형 */
export interface DeviceRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** 커서 미리보기. fill: 화소 칸을 주 색 50%로 칠한다. border: 화소 묶음의 바깥 테두리를 흰색으로 그린다 */
export interface CursorPlan {
  readonly mode: 'fill' | 'border';
  readonly rects: readonly DeviceRect[];
}

/** render가 칠할 위치. 모두 장치 화소 정수 좌표다 */
export interface RenderPlan {
  /** 문서 전체가 놓이는 사각형(캔버스 밖 부분 포함). 문서 화소 (x, y)는 (doc.x + x×zoom, doc.y + y×zoom)부터 zoom×zoom 칸 */
  readonly doc: DeviceRect;
  /** 문서 중 캔버스 안에 보이는 부분. 하나도 보이지 않으면 null */
  readonly visibleDoc: DeviceRect | null;
  /** 1 장치 화소 폭의 격자선. 격자를 그리지 않으면 빈 배열 */
  readonly gridLines: readonly DeviceRect[];
  /** 대칭 축 세로선. 대칭이 꺼져 있거나 캔버스 밖이면 null */
  readonly symmetryAxis: DeviceRect | null;
  /** 선택 영역 바깥 경계. 없으면 null */
  readonly selection: DeviceRect | null;
  readonly cursor: CursorPlan;
}

// 격자·대칭 축·선택·커서는 캔버스 위에 덧그리는 표시라 계약 색(CANVAS_COLORS)이 아니라 여기서 정한다
const GRID_COLOR = 'rgba(255, 255, 255, 0.16)';
/** 참고 팔레트의 네온 시안(#08f8f8) */
const SYMMETRY_AXIS_COLOR = 'rgba(8, 248, 248, 0.85)';
const SELECTION_LIGHT = '#ffffff';
const SELECTION_DARK = '#000000';
const SELECTION_DASH = 4;
const CURSOR_BORDER_COLOR = '#ffffff';
const CURSOR_FILL_ALPHA = 0.5;

/** syncSize가 읽고 쓰는 캔버스 속성. Node 테스트가 DOM 없이 가짜 객체로 검사할 수 있게 필요한 것만 둔다 */
export interface SizableCanvas {
  width: number;
  height: number;
  getBoundingClientRect(): ClientEdges;
}

/** getBoundingClientRect()가 돌려주는 값 중 가장자리 네 개 */
export type ClientEdges = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

/** devicePixelRatio가 0·음수·NaN이면(창이 없거나 값이 깨진 경우) 1:1로 본다 */
function normalizeDpr(devicePixelRatio: number): number {
  return Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
}

/**
 * CSS 좌표의 캔버스 가장자리가 놓이는 장치 화소 경계.
 * getBoundingClientRect 값에는 float 오차가 있어 .5 경계(예: 38.8 × 1.25 = 48.5)가 48.4999…로 읽힌다.
 * 배치 단위(1/64 장치 화소) 격자에 먼저 맞춘 뒤 반올림해 브라우저와 같은 쪽으로 반올림한다
 */
function deviceEdge(cssPos: number, dpr: number): number {
  return Math.round(Math.round(cssPos * dpr * LAYOUT_UNITS_PER_DEVICE_PX) / LAYOUT_UNITS_PER_DEVICE_PX);
}

/**
 * 브라우저가 캔버스 버퍼를 그리는 장치 화소 상자를 CSS 좌표로 돌려준다(계약 CanvasMetrics 주석의 식).
 * rect 값을 그대로 쓰면 소수 CSS 위치·크기 때문에 포인터의 장치 좌표가 브라우저가 그린 줄과 최대 0.5 장치 화소 어긋나
 * 문서 화소의 첫 장치 화소 줄을 누를 때 앞 화소가 칠해진다(통합 검증 N5).
 * cssWidth·cssHeight는 버퍼 크기 / dpr이 아니라 그리는 상자 크기로 둔다. 버퍼를 맞추기 전(창 크기 변경 직후)에는
 * 브라우저가 버퍼를 상자에 맞춰 늘이거나 줄여 그리므로, 상자 크기로 비율을 구해야 포인터가 그 확대를 따라간다
 */
export function canvasMetricsFor(
  rect: ClientEdges,
  bufferWidth: number,
  bufferHeight: number,
  devicePixelRatio: number,
): CanvasMetrics {
  const dpr = normalizeDpr(devicePixelRatio);
  const left = deviceEdge(rect.left, dpr);
  const top = deviceEdge(rect.top, dpr);
  const right = deviceEdge(rect.right, dpr);
  const bottom = deviceEdge(rect.bottom, dpr);
  return {
    left: left / dpr,
    top: top / dpr,
    cssWidth: Math.max(0, right - left) / dpr,
    cssHeight: Math.max(0, bottom - top) / dpr,
    deviceWidth: bufferWidth,
    deviceHeight: bufferHeight,
  };
}

/**
 * 캔버스가 화면에서 실제로 차지하는 장치 화소 크기. 버퍼 크기가 이 값과 다르면 브라우저가 버퍼를 다시 늘리거나 줄여
 * 문서 화소 폭이 줄마다 달라진다(배율 1.25에서 줌 16 화소가 16·15 장치 화소로 섞임).
 * - clientWidth·clientHeight는 CSS 크기를 정수로 반올림한 값이라 쓰지 않는다(553.8 → 554, × 1.25 = 693행, 실제 692행).
 * - 브라우저는 캔버스 가장자리를 장치 화소에 맞춰 그리므로 CSS 크기 × dpr을 통째로 반올림하지 않고
 *   양쪽 가장자리를 각각 반올림한 차이를 쓴다. 크기만 반올림하면 위치에 따라 1 장치 화소 어긋난다
 *   (위 11.475, 높이 501.15 css, 배율 1.25: 크기 반올림 626행, 실제 627행)
 */
export function deviceCanvasSize(rect: ClientEdges, devicePixelRatio: number): { width: number; height: number } {
  const dpr = normalizeDpr(devicePixelRatio);
  return {
    width: Math.max(0, deviceEdge(rect.right, dpr) - deviceEdge(rect.left, dpr)),
    height: Math.max(0, deviceEdge(rect.bottom, dpr) - deviceEdge(rect.top, dpr)),
  };
}

/** 캔버스 버퍼 크기를 deviceCanvasSize에 맞춘다. 크기가 바뀌었으면 true */
export function syncCanvasSize(canvas: SizableCanvas, devicePixelRatio: number): boolean {
  const { width, height } = deviceCanvasSize(canvas.getBoundingClientRect(), devicePixelRatio);
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}

function intersect(a: DeviceRect, b: DeviceRect): DeviceRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/**
 * 문서 화소 경계마다 1 장치 화소 선. 캔버스에 보이는 선만 만든다(줌 64, 512 문서에서도 선 수가 캔버스 크기에 묶이게).
 * 문서 바깥 테두리는 바깥 배경과 체커보드 색 차이로 보이므로 안쪽 경계(1 ~ 크기-1)만 그린다
 */
function gridLines(state: EditorState, layout: ViewLayout, vis: DeviceRect | null): DeviceRect[] {
  const z = layout.zoom;
  if (!state.view.showGrid || z < GRID_MIN_ZOOM || vis === null) return [];
  const { width, height } = state.doc;
  const out: DeviceRect[] = [];
  const i0 = Math.max(1, Math.ceil((vis.x - layout.originX) / z));
  const i1 = Math.min(width - 1, Math.floor((vis.x + vis.w - 1 - layout.originX) / z));
  for (let i = i0; i <= i1; i++) out.push({ x: layout.originX + i * z, y: vis.y, w: 1, h: vis.h });
  const j0 = Math.max(1, Math.ceil((vis.y - layout.originY) / z));
  const j1 = Math.min(height - 1, Math.floor((vis.y + vis.h - 1 - layout.originY) / z));
  for (let j = j0; j <= j1; j++) out.push({ x: vis.x, y: layout.originY + j * z, w: vis.w, h: 1 });
  return out;
}

/**
 * 대칭 쌍 x와 axis2 - x의 화소 중심 한가운데, 즉 문서 좌표 (axis2 + 1)/2에 세로선을 둔다
 * (화소 인덱스로는 axis2/2). 폭 2는 축을 사이에 두고 양쪽 장치 화소 한 칸씩이 되도록 고른 값이다
 */
function symmetryAxis(state: EditorState, layout: ViewLayout, docRect: DeviceRect, canvas: DeviceRect): DeviceRect | null {
  if (!state.toolOptions.symmetry) return null;
  const z = layout.zoom;
  const axis2 = state.toolOptions.symmetryAxis2 ?? state.doc.width - 1;
  const center = layout.originX + ((axis2 + 1) * z) / 2;
  const w = z >= 2 ? 2 : 1;
  return intersect({ x: Math.round(center - w / 2), y: docRect.y, w, h: docRect.h }, canvas);
}

function selectionRect(state: EditorState, layout: ViewLayout): DeviceRect | null {
  const s = state.selection;
  if (s === null || s.w <= 0 || s.h <= 0) return null;
  const z = layout.zoom;
  return { x: layout.originX + s.x * z, y: layout.originY + s.y * z, w: s.w * z, h: s.h * z };
}

/**
 * 커서 미리보기 칸. 문서 밖 점은 도구가 칠하지 않으므로 빼고, 대칭으로 겹친 점은 한 번만 넣는다.
 * 지우개(또는 주 색이 완전 투명)는 칠해 보일 색이 없으므로 화소 묶음의 바깥 테두리만 그린다
 */
function cursorPlan(state: EditorState, overlay: RenderOverlay, layout: ViewLayout): CursorPlan {
  const { width, height } = state.doc;
  const z = layout.zoom;
  const keys = new Set<number>();
  const cells: { x: number; y: number }[] = [];
  for (const p of overlay.footprint) {
    if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) continue;
    const key = p.y * width + p.x;
    if (keys.has(key)) continue;
    keys.add(key);
    cells.push({ x: p.x, y: p.y });
  }
  const has = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height && keys.has(y * width + x);
  const border = state.tool === 'eraser' || state.primary.a === 0;
  const rects: DeviceRect[] = [];
  for (const c of cells) {
    const x = layout.originX + c.x * z;
    const y = layout.originY + c.y * z;
    if (!border) {
      rects.push({ x, y, w: z, h: z });
      continue;
    }
    // 이웃 칸이 묶음에 없을 때만 그 변을 그려, 브러시 2~4 크기에서도 안쪽 선 없이 바깥 테두리만 남긴다
    if (!has(c.x, c.y - 1)) rects.push({ x, y, w: z, h: 1 });
    if (!has(c.x, c.y + 1)) rects.push({ x, y: y + z - 1, w: z, h: 1 });
    if (!has(c.x - 1, c.y)) rects.push({ x, y, w: 1, h: z });
    if (!has(c.x + 1, c.y)) rects.push({ x: x + z - 1, y, w: 1, h: z });
  }
  return { mode: border ? 'border' : 'fill', rects };
}

/** 상태와 배치에서 칠할 위치를 계산한다. 캔버스와 문서를 건드리지 않는 순수 함수다 */
export function planRender(
  state: EditorState,
  overlay: RenderOverlay,
  layout: ViewLayout,
  canvasWidth: number,
  canvasHeight: number,
): RenderPlan {
  const z = layout.zoom;
  const doc: DeviceRect = { x: layout.originX, y: layout.originY, w: state.doc.width * z, h: state.doc.height * z };
  const canvas: DeviceRect = { x: 0, y: 0, w: canvasWidth, h: canvasHeight };
  const visibleDoc = intersect(doc, canvas);
  return {
    doc,
    visibleDoc,
    gridLines: gridLines(state, layout, visibleDoc),
    symmetryAxis: symmetryAxis(state, layout, doc, canvas),
    selection: selectionRect(state, layout),
    cursor: cursorPlan(state, overlay, layout),
  };
}

/** 저장소 불변 조건이 깨진 순간에도 그리기 루프가 예외로 멈추지 않도록 프레임 인덱스를 범위 안으로 맞춘다 */
function clampFrame(index: number, count: number): number {
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.floor(index), count - 1);
}

function cssColor(c: RGBA): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a / 255})`;
}

/** 어니언 스킨 결과를 다시 계산하지 않아도 되는 조건. 다른 프레임 셀은 기록(revision 증가)으로만 바뀐다 */
interface OnionCacheKey {
  readonly doc: PixelDocument;
  readonly revision: number;
  readonly frame: number;
  readonly frameCount: number;
  readonly settings: OnionSkinSettings;
}

function sameOnionKey(a: OnionCacheKey, b: OnionCacheKey): boolean {
  return (
    a.doc === b.doc &&
    a.revision === b.revision &&
    a.frame === b.frame &&
    a.frameCount === b.frameCount &&
    a.settings.enabled === b.settings.enabled &&
    a.settings.before === b.settings.before &&
    a.settings.after === b.settings.after &&
    a.settings.opacity === b.settings.opacity
  );
}

/** 체커보드 무늬 한 장(2×2칸). 문서 원점에 맞춰 반복해 팬을 옮겨도 무늬가 문서와 함께 움직인다 */
function makeCheckerPattern(ctx: CanvasRenderingContext2D, owner: Document): CanvasPattern | null {
  const tile = owner.createElement('canvas');
  const c = CHECKER_CELL_PX;
  tile.width = c * 2;
  tile.height = c * 2;
  const t = tile.getContext('2d');
  if (t === null) return null;
  t.fillStyle = CANVAS_COLORS.checkerA;
  t.fillRect(0, 0, c * 2, c * 2);
  t.fillStyle = CANVAS_COLORS.checkerB;
  t.fillRect(c, 0, c, c);
  t.fillRect(0, c, c, c);
  return ctx.createPattern(tile, 'repeat');
}

/** 2D 컨텍스트를 얻는다. 내부 함수들이 null 검사를 반복하지 않도록 여기서 한 번만 확인한다 */
function context2d(c: HTMLCanvasElement, what: string): CanvasRenderingContext2D {
  const x = c.getContext('2d');
  if (x === null) throw new Error(`${what}의 2D 컨텍스트를 만들 수 없습니다.`);
  return x;
}

function create(canvas: HTMLCanvasElement): Renderer {
  canvas.style.imageRendering = 'pixelated';
  const ctx = context2d(canvas, '편집 캔버스');
  const owner = canvas.ownerDocument;
  // 문서 크기의 보조 캔버스. 화소를 putImageData로 1:1로 올린 뒤 drawImage로 정수 배율 확대한다
  const scratch = owner.createElement('canvas');
  const sctx = context2d(scratch, '보조 캔버스');
  const checker = makeCheckerPattern(ctx, owner);
  let imageData: ImageData | null = null;
  let onionKey: OnionCacheKey | null = null;
  let onionLayers: OnionLayer[] = [];

  /** syncSize와 metrics가 같은 곳에서 dpr을 읽어야 버퍼 크기와 포인터 좌표의 장치 화소 경계가 일치한다 */
  function currentDpr(): number {
    const view = owner.defaultView;
    return view !== null ? view.devicePixelRatio : 1;
  }

  function syncSize(): boolean {
    if (!syncCanvasSize(canvas, currentDpr())) return false;
    // 크기를 바꾸면 컨텍스트 상태가 기본값(imageSmoothingEnabled = true)으로 돌아간다
    ctx.imageSmoothingEnabled = false;
    return true;
  }

  function metrics(): CanvasMetrics {
    // 창 이동·확대로 위치와 dpr이 바뀔 수 있어 부를 때마다 다시 읽는다
    return canvasMetricsFor(canvas.getBoundingClientRect(), canvas.width, canvas.height, currentDpr());
  }

  /** 버퍼를 보조 캔버스에 그대로 올린다. putImageData는 합성하지 않고 덮어써 이전 내용이 남지 않는다 */
  function upload(buf: PixelBuffer): void {
    if (scratch.width !== buf.width || scratch.height !== buf.height) {
      scratch.width = buf.width;
      scratch.height = buf.height;
    }
    let img = imageData;
    if (img === null || img.width !== buf.width || img.height !== buf.height) {
      img = sctx.createImageData(buf.width, buf.height);
      imageData = img;
    }
    // 셀 버퍼를 ImageData에 복사해 올린다. 캔버스에서 되읽은 값은 어디서도 원본으로 쓰지 않는다
    img.data.set(buf.data);
    sctx.putImageData(img, 0, 0);
  }

  function drawDocImage(r: DeviceRect): void {
    ctx.drawImage(scratch, r.x, r.y, r.w, r.h);
  }

  function onionFor(state: EditorState, frame: number): OnionLayer[] {
    const key: OnionCacheKey = {
      doc: state.doc,
      revision: state.revision,
      frame,
      frameCount: state.doc.frames.length,
      settings: state.onion,
    };
    if (onionKey === null || !sameOnionKey(onionKey, key)) {
      onionLayers = onionApi.build(state.doc, frame, state.onion);
      onionKey = key;
    }
    return onionLayers;
  }

  function fillRects(rects: readonly DeviceRect[], color: string): void {
    if (rects.length === 0) return;
    ctx.fillStyle = color;
    // 경로 하나로 칠해 선이 겹치는 교차점도 반투명 색이 두 번 쌓이지 않게 한다
    ctx.beginPath();
    for (const r of rects) ctx.rect(r.x, r.y, r.w, r.h);
    ctx.fill();
  }

  function drawSelection(r: DeviceRect): void {
    // 0.5 오프셋으로 1 장치 화소 선이 두 화소에 번지지 않게 한다. 선은 선택 영역 가장자리 화소 안쪽에 놓인다
    const x = r.x + 0.5;
    const y = r.y + 0.5;
    const w = Math.max(0, r.w - 1);
    const h = Math.max(0, r.h - 1);
    ctx.lineWidth = 1;
    ctx.setLineDash([SELECTION_DASH, SELECTION_DASH]);
    ctx.lineDashOffset = 0;
    ctx.strokeStyle = SELECTION_LIGHT;
    ctx.strokeRect(x, y, w, h);
    ctx.lineDashOffset = SELECTION_DASH;
    ctx.strokeStyle = SELECTION_DARK;
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  function drawCursor(cursor: CursorPlan, primary: RGBA): void {
    if (cursor.rects.length === 0) return;
    if (cursor.mode === 'border') {
      fillRects(cursor.rects, CURSOR_BORDER_COLOR);
      return;
    }
    ctx.globalAlpha = CURSOR_FILL_ALPHA;
    fillRects(cursor.rects, cssColor(primary));
    ctx.globalAlpha = 1;
  }

  function render(state: EditorState, overlay: RenderOverlay): void {
    const doc = state.doc;
    const cw = canvas.width;
    const ch = canvas.height;
    // 캔버스 크기가 바뀌면 이 값이 기본값(true)으로 돌아가므로 그릴 때마다 다시 지정한다
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    const layout = viewportApi.layout(state.view, doc.width, doc.height, metrics());
    const plan = planRender(state, overlay, layout, cw, ch);

    // 1. 바깥 배경
    ctx.fillStyle = CANVAS_COLORS.outside;
    ctx.fillRect(0, 0, cw, ch);

    const vis = plan.visibleDoc;
    if (vis !== null) {
      // 2. 문서 영역 체커보드(투명 화소 표시)
      if (checker !== null) {
        ctx.save();
        ctx.translate(layout.originX, layout.originY);
        ctx.fillStyle = checker;
        ctx.fillRect(vis.x - layout.originX, vis.y - layout.originY, vis.w, vis.h);
        ctx.restore();
      } else {
        ctx.fillStyle = CANVAS_COLORS.checkerA;
        ctx.fillRect(vis.x, vis.y, vis.w, vis.h);
      }

      const frame = clampFrame(state.activeFrame, doc.frames.length);
      // 3. 어니언 스킨: 먼 프레임부터 받은 순서대로 그려 가까운 프레임이 위에 온다
      for (const layer of onionFor(state, frame)) {
        if (!(layer.opacity > 0)) continue;
        upload(layer.buffer);
        ctx.globalAlpha = layer.opacity;
        drawDocImage(plan.doc);
      }
      ctx.globalAlpha = 1;

      // 4. 현재 프레임 합성
      upload(compositeApi.compositeFrame(doc, frame));
      drawDocImage(plan.doc);

      // 5. 격자
      fillRects(plan.gridLines, GRID_COLOR);
    }

    // 6. 대칭 축
    if (plan.symmetryAxis !== null) fillRects([plan.symmetryAxis], SYMMETRY_AXIS_COLOR);
    // 7. 선택 영역
    if (plan.selection !== null) drawSelection(plan.selection);
    // 8. 커서 미리보기
    drawCursor(plan.cursor, state.primary);
  }

  return { canvas, syncSize, metrics, render };
}

export const rendererApi: RendererApi = { create };
