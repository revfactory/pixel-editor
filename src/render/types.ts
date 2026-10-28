// render 계약 파일: 화면 좌표 변환, 캔버스 렌더러, 어니언 스킨.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
//
// 내보내기 규칙:
//   src/render/viewport.ts → export const viewportApi: ViewportApi   (DOM 사용 금지, Node에서 테스트)
//   src/render/onion.ts    → export const onionApi: OnionApi         (DOM 사용 금지, Node에서 테스트)
//   src/render/renderer.ts → export const rendererApi: RendererApi   (캔버스 사용)
import type { EditorState, OnionSkinSettings, PixelBuffer, PixelDocument, Point, RGBA, ViewState } from '../core/types';

/**
 * Chrome 배치 좌표의 최소 단위(LayoutUnit)는 1/64 장치 화소다.
 * 캔버스 가장자리의 장치 화소 경계(CanvasMetrics, Renderer.syncSize)와 포인터의 장치 좌표(ViewportApi.clientToPixel·zoomAt)를
 * 이 격자에 먼저 맞춘 뒤 반올림하거나 floor한다. getBoundingClientRect() 값과 포인터 좌표에는 float 오차가 섞여
 * .5 경계(38.8 × 1.25 = 48.5)가 48.4999…로, 정수 장치 화소 위치(406.4 × 1.25 − 150 = 358)가 357.99999…로 읽히기 때문이다.
 * renderer.ts와 viewport.ts는 이 값을 따로 정의하지 않고 여기서 가져다 쓴다.
 */
export const LAYOUT_UNITS_PER_DEVICE_PX = 64;

/**
 * 브라우저가 캔버스 버퍼를 그리는 장치 화소 상자를 클라이언트(CSS) 좌표로 나타낸 값. renderer.metrics()가 만든다.
 *
 * 장치 화소 경계 E(c) = Math.round(Math.round(c × dpr × LAYOUT_UNITS_PER_DEVICE_PX) / LAYOUT_UNITS_PER_DEVICE_PX).
 * c는 canvas.getBoundingClientRect()의 가장자리(left·top·right·bottom), dpr은 devicePixelRatio(유한한 양수가 아니면 1)다.
 * 브라우저는 캔버스를 장치 화소 열 E(rect.left)부터 E(rect.right) 앞까지, 줄 E(rect.top)부터 E(rect.bottom) 앞까지 그린다.
 * syncSize 뒤에는 버퍼 열 i가 장치 화소 열 E(rect.left) + i에, 버퍼 행 j가 장치 화소 줄 E(rect.top) + j에 1:1로 놓인다.
 *
 * - left = E(rect.left) / dpr, top = E(rect.top) / dpr
 * - cssWidth = (E(rect.right) − E(rect.left)) / dpr, cssHeight = (E(rect.bottom) − E(rect.top)) / dpr
 * - deviceWidth·deviceHeight = canvas.width·canvas.height(실제 버퍼 크기)
 *
 * getBoundingClientRect() 값을 그대로 넣지 않는다. 캔버스 위치·크기가 소수 CSS 화소이면 그 값으로 구한 장치 좌표가
 * 브라우저가 그린 위치와 최대 0.5 장치 화소 달라, 문서 화소의 첫 장치 화소 줄을 누를 때 앞 화소가 칠해진다
 * (통합 검증 N5. dpr 1, top 39, CSS 높이 639.21875, 버퍼 639: 비율 639/639.21875 때문에 줌 16의 행 경계 32곳 모두 위 행).
 *
 * viewport는 dpr을 따로 받지 않고 CSS→장치 비율을 deviceWidth/cssWidth(세로는 deviceHeight/cssHeight)로 구한다.
 * syncSize 뒤에는 이 비율이 dpr이라 장치 좌표 (clientX − left) × deviceWidth / cssWidth가 clientX × dpr − E(rect.left)와 같다.
 * 버퍼 크기가 아직 맞춰지지 않았으면 이 비율이 브라우저가 버퍼를 늘이거나 줄이는 비율과 같다.
 * 크기가 0인(숨겨진) 캔버스는 cssWidth·deviceWidth가 0일 수 있다.
 */
export interface CanvasMetrics {
  readonly left: number;
  readonly top: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
}

/** 장치 화소 기준 배치. 모두 정수 */
export interface ViewLayout {
  readonly zoom: number;
  readonly originX: number;
  readonly originY: number;
}

/** src/render/viewport.ts */
export interface ViewportApi {
  /** originX = floor((deviceWidth - docW*zoom)/2) + panX, originY도 같다 */
  layout(view: ViewState, docW: number, docH: number, m: CanvasMetrics): ViewLayout;
  /**
   * 클라이언트 좌표 → 화소 좌표.
   * 장치 좌표 d = (clientX − left) × deviceWidth / cssWidth를 1/LAYOUT_UNITS_PER_DEVICE_PX 격자에 맞춘 뒤
   * (d' = Math.round(d × LAYOUT_UNITS_PER_DEVICE_PX) / LAYOUT_UNITS_PER_DEVICE_PX) x = floor((d' − originX) / zoom). y도 같다.
   * 격자 맞춤은 float 오차만 지운다: d가 357.99999면 358(floor 358), 357.98이면 357.984375(floor 357).
   * 크기가 0인 캔버스(cssWidth·deviceWidth 0)는 비율을 1로 본다. 캔버스 밖이면 범위 밖 값 그대로
   */
  clientToPixel(clientX: number, clientY: number, layout: ViewLayout, m: CanvasMetrics): Point;
  /**
   * 화소 (x, y)의 중심이 있는 클라이언트 좌표(실수): left + (originX + (x + 0.5) × zoom) × cssWidth / deviceWidth. y도 같다.
   * m이 syncSize 뒤의 renderer.metrics()이면 결과 × dpr − E(rect.left)가 브라우저가 그 화소를 그린 장치 화소 칸의 중심이다.
   * 디버그 훅과 브라우저 자동화가 클릭 위치로 쓴다. clientToPixel(pixelToClient(x, y))는 (x, y)다
   */
  pixelToClient(x: number, y: number, layout: ViewLayout, m: CanvasMetrics): { readonly x: number; readonly y: number };
  /**
   * 앵커(클라이언트 좌표) 아래의 문서 위치가 그대로 있도록 zoom을 newZoom으로 바꾼 ViewState. pan은 정수로 반올림.
   * 앵커의 장치 좌표는 clientToPixel과 같은 방법(격자 맞춤 포함)으로 구한다
   */
  zoomAt(view: ViewState, newZoom: number, clientX: number, clientY: number, docW: number, docH: number, m: CanvasMetrics): ViewState;
  /** ZOOM_LEVELS에서 zoom보다 큰(dir=1) 또는 작은(dir=-1) 첫 값. 끝이면 그대로 */
  stepZoom(zoom: number, dir: 1 | -1): number;
  /** docW*z ≤ deviceWidth*0.9이고 docH*z ≤ deviceHeight*0.9인 가장 큰 ZOOM_LEVELS 값. 없으면 1 */
  fitZoom(docW: number, docH: number, m: CanvasMetrics): number;
  /**
   * CSS 화소 이동량을 장치 화소로 바꿔 pan에 더한다(정수 반올림).
   * 부를 때마다 반올림하므로 끌기처럼 작은 이동을 여러 번 나눠 넘기면 오차가 쌓인다(비율 1.5에서 1px씩 10번이면 +20/-10).
   * 끌기는 시작 시점의 view에 시작점부터의 누적 CSS 이동량을 넘겨 부른다
   */
  panBy(view: ViewState, dxCss: number, dyCss: number, m: CanvasMetrics): ViewState;
}

/** 어니언 스킨으로 그릴 프레임 하나 */
export interface OnionLayer {
  readonly frameIndex: number;
  readonly side: 'before' | 'after';
  /** 불투명 화소는 틴트 색 RGB + 원래 알파, 투명 화소는 투명 */
  readonly buffer: PixelBuffer;
  /** settings.opacity / k (k = 현재 프레임과의 거리) */
  readonly opacity: number;
}

/** 이전 프레임 틴트(빨강), 다음 프레임 틴트(파랑) */
export const ONION_TINT_BEFORE: RGBA = { r: 0xf0, g: 0x40, b: 0x40, a: 255 };
export const ONION_TINT_AFTER: RGBA = { r: 0x40, g: 0x80, b: 0xf0, a: 255 };

/** src/render/onion.ts */
export interface OnionApi {
  /**
   * 현재 프레임 앞뒤 프레임의 합성 결과를 틴트한 목록. 먼 프레임부터 가까운 프레임 순서(가까운 것이 위에 그려지도록).
   * 범위 밖 프레임은 건너뛴다(처음·끝을 넘어 돌지 않는다). settings.enabled가 false면 []. 문서는 바꾸지 않는다
   */
  build(doc: PixelDocument, frameIndex: number, settings: OnionSkinSettings): OnionLayer[];
}

/**
 * 캔버스에 직접 칠하는 공통 색. 편집 캔버스 렌더러(renderer.ts)와 미리보기 패널(ui/preview-panel.ts)이 같은 값을 쓰고,
 * UI 테마 변수(ui/types.ts의 UI_THEME_VARS)도 이 값을 가져다 쓴다.
 * 렌더러는 CSS 변수를 읽지 않고 이 상수를 쓴다(CSS 변수는 W3 UI 항목이 만들므로 W2 렌더러가 기댈 수 없다).
 */
export const CANVAS_COLORS = {
  /** 편집 캔버스에서 문서 영역 밖 배경 */
  outside: '#1b1b22',
  /** 투명 화소를 나타내는 체커보드의 두 색 */
  checkerA: '#3a3a46',
  checkerB: '#2e2e38',
} as const;

/** 체커보드 한 칸의 크기. 편집 캔버스는 장치 화소, 미리보기 캔버스는 캔버스 화소 단위다 */
export const CHECKER_CELL_PX = 8;

/** 렌더러가 상태 밖에서 받는 그리기 정보 */
export interface RenderOverlay {
  /** 커서 미리보기 화소(현재 도구의 footprint). 비어 있으면 그리지 않는다 */
  readonly footprint: readonly Point[];
}

/**
 * 편집 캔버스 렌더러. 그리기 순서: 바깥 배경 → 문서 영역 체커보드 → 어니언 스킨 → 현재 프레임 합성 →
 * 격자(showGrid이고 zoom ≥ GRID_MIN_ZOOM) → 대칭 축(toolOptions.symmetry) → 선택 영역 점선 → 커서 미리보기.
 * 바깥 배경은 CANVAS_COLORS.outside, 체커보드는 CANVAS_COLORS.checkerA·checkerB와 CHECKER_CELL_PX(장치 화소)다.
 * 문서 화소는 정수 배율 최근접 확대로만 그린다. render마다 imageSmoothingEnabled=false를 다시 지정한다.
 */
export interface Renderer {
  readonly canvas: HTMLCanvasElement;
  /**
   * canvas.width·height를 브라우저가 캔버스를 그리는 장치 화소 크기에 맞춘다:
   * width = E(rect.right) − E(rect.left), height = E(rect.bottom) − E(rect.top)
   * (E는 CanvasMetrics 주석의 장치 화소 경계, rect는 getBoundingClientRect(), dpr은 devicePixelRatio).
   * CSS 크기 × dpr을 한 번에 반올림하지 않는다. 위치가 소수 CSS 화소이면 1 장치 화소 어긋난다
   * (top 11.475, CSS 높이 501.15, 배율 1.25: 한 번에 반올림하면 626, 가장자리마다 반올림하면 627이고 브라우저도 627).
   * 정수로 반올림된 clientWidth·clientHeight도 쓰지 않는다. 크기가 바뀌었으면 true
   */
  syncSize(): boolean;
  /**
   * CanvasMetrics 주석의 식으로 지금 값을 구한다. 부를 때마다 getBoundingClientRect()와 devicePixelRatio를 다시 읽는다.
   * 장치 화소 경계 E는 syncSize와 같은 식으로 구한다
   */
  metrics(): CanvasMetrics;
  render(state: EditorState, overlay: RenderOverlay): void;
}

/** src/render/renderer.ts */
export interface RendererApi {
  /** canvas.style.imageRendering = 'pixelated'을 지정하고 렌더러를 만든다 */
  create(canvas: HTMLCanvasElement): Renderer;
}
