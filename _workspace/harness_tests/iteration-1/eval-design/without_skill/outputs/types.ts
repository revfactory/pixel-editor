/**
 * 픽셀 에디터 모듈 계약 (구현 저장소 경로: src/types.ts)
 *
 * 여러 구현 담당이 같은 웨이브에서 동시에 작업할 때 서로 맞춰야 하는 타입을 이 파일 한 곳에 모은다.
 *
 * 규칙
 * - 이 파일은 다른 파일을 import하지 않는다.
 * - 런타임 코드는 상수, celKey(), ok(), err()만 둔다. 나머지는 모두 타입이다.
 * - 웨이브 진행 중에는 이 파일을 고치지 않는다. 바꿀 일이 생기면 architecture.md 10장의
 *   '계약 변경 절차'를 따르고, 웨이브와 웨이브 사이에 반영한다.
 * - 각 모듈 파일은 아래 `...Module` 인터페이스와 같은 이름·시그니처의 함수를 export한다.
 *   모듈의 테스트 파일에서 다음 한 줄로 컴파일 시점에 확인한다.
 *     import * as color from './color';
 *     const contract: ColorModule = color;
 *
 * 좌표계: 스프라이트 좌표는 왼쪽 위가 (0, 0)이고 x는 오른쪽, y는 아래쪽으로 커지는 정수다.
 * 화면 좌표는 캔버스 요소 왼쪽 위 기준 CSS 픽셀이다.
 */

/* =========================================================================
 * 1. 공통 기본 타입
 * ========================================================================= */

/** 같은 string이라도 용도가 다른 ID를 서로 섞어 넘기지 못하게 하는 표시 */
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type DocumentId = Brand<string, 'DocumentId'>;
export type LayerId = Brand<string, 'LayerId'>;
export type FrameId = Brand<string, 'FrameId'>;
export type TagId = Brand<string, 'TagId'>;

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** 왼쪽 위 (x, y)에서 시작하는 사각형. width·height가 0이면 빈 사각형으로 본다. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type AppErrorCode =
  | 'invalid-argument'
  | 'out-of-range'
  | 'not-found'
  | 'layer-locked'
  | 'layer-hidden'
  | 'limit-exceeded'
  | 'parse-error'
  | 'unsupported-format'
  | 'version-mismatch'
  | 'io-failed'
  | 'quota-exceeded'
  | 'internal';

export interface AppError {
  readonly code: AppErrorCode;
  /** 사용자에게 그대로 보여 줄 수 있는 한국어 문장 */
  readonly message: string;
  /** 디버깅용 원본 정보. 화면에 표시하지 않는다. */
  readonly detail?: unknown;
}

/**
 * 예상할 수 있는 실패(잘못된 입력, 잠긴 레이어, 손상된 파일)는 throw하지 않고 Result로 돌려준다.
 * throw는 프로그래밍 오류(불변 조건 위반)에만 쓴다.
 */
export type Result<T, E = AppError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err(code: AppErrorCode, message: string, detail?: unknown): Result<never, AppError> {
  return { ok: false, error: { code, message, detail } };
}

/* =========================================================================
 * 2. 색과 픽셀 버퍼
 * ========================================================================= */

/**
 * 0xRRGGBBAA 형식의 부호 없는 32비트 정수. 비트 연산 뒤에는 항상 `>>> 0`으로 부호를 없앤다.
 * 예: 불투명 빨강 0xff0000ff, 완전 투명 0x00000000
 * 알파가 0인 색은 RGB 값과 관계없이 모두 TRANSPARENT(0)로 정규화한다.
 */
export type Rgba = number;

export const TRANSPARENT: Rgba = 0x00000000;

export interface RgbaChannels {
  /** 0~255 정수 */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface Hsv {
  /** 색상 0 이상 360 미만 */
  readonly h: number;
  /** 채도 0~1 */
  readonly s: number;
  /** 명도 0~1 */
  readonly v: number;
}

/**
 * 한 장의 RGBA 이미지. data는 행 우선 순서의 RGBA 바이트(길이 width*height*4)이며
 * ImageData.data와 같은 배치다. 알파는 미리 곱하지 않은 값(straight alpha)이다.
 *
 * 수정 규칙: 상태(EditorState.doc)에 들어간 버퍼는 절대 수정하지 않는다.
 * 수정은 createBuffer/cloneBuffer로 방금 만든 버퍼에만 하고, 수정을 마친 버퍼를 새 문서에 넣는다.
 */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** 픽셀마다 0 또는 1을 담는 선택 표시. bounds는 1인 픽셀을 모두 감싸는 최소 사각형이다. */
export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly bounds: Rect | null;
}

/**
 * 버퍼를 다른 버퍼에 쓰는 방식
 * - replace: 원본 픽셀로 그대로 덮는다(투명 픽셀도 덮는다)
 * - over: 알파 합성(source-over)한다
 * - opaque-only: 원본에서 알파가 0보다 큰 픽셀만 덮어쓴다. 이동·붙여넣기에 쓴다.
 */
export type BlitMode = 'replace' | 'over' | 'opaque-only';

export type FlipAxis = 'horizontal' | 'vertical';

export interface ColorModule {
  pack(r: number, g: number, b: number, a?: number): Rgba;
  unpack(color: Rgba): RgbaChannels;
  alphaOf(color: Rgba): number;
  withAlpha(color: Rgba, alpha: number): Rgba;
  /** '#rrggbb' 형식. includeAlpha가 true이거나 알파가 255가 아니면 '#rrggbbaa' 형식 */
  toHex(color: Rgba, includeAlpha?: boolean): string;
  /** '#rgb', '#rrggbb', '#rrggbbaa'와 '#' 없는 형식을 받는다. 대소문자를 구분하지 않는다. 형식이 틀리면 null */
  parseHex(text: string): Rgba | null;
  rgbaToHsv(color: Rgba): Hsv;
  hsvToRgba(hsv: Hsv, alpha?: number): Rgba;
  isTransparent(color: Rgba): boolean;
}

export interface PixelBufferModule {
  createBuffer(width: number, height: number, fill?: Rgba): PixelBuffer;
  cloneBuffer(source: PixelBuffer): PixelBuffer;
  inBounds(buffer: PixelBuffer, x: number, y: number): boolean;
  /** 범위 밖이면 TRANSPARENT */
  getPixel(buffer: PixelBuffer, x: number, y: number): Rgba;
  /** buffer를 직접 수정한다. 범위 밖이거나 값이 같으면 false */
  setPixel(buffer: PixelBuffer, x: number, y: number, color: Rgba): boolean;
  /** buffer를 직접 수정한다. rect는 버퍼 범위로 잘라서 적용한다. */
  fillRect(buffer: PixelBuffer, rect: Rect, color: Rgba): void;
  /** rect 영역을 새 버퍼로 복사한다. 범위 밖 부분은 투명으로 채운다. */
  copyRect(source: PixelBuffer, rect: Rect): PixelBuffer;
  /** destination을 직접 수정한다. 실제로 영향을 받은 영역(잘린 사각형)을 돌려주고, 겹치는 곳이 없으면 null */
  writeRect(destination: PixelBuffer, source: PixelBuffer, at: Point, mode: BlitMode): Rect | null;
  /** 두 버퍼에서 값이 다른 픽셀을 모두 감싸는 최소 사각형. 크기가 다르면 throw */
  diffBounds(a: PixelBuffer, b: PixelBuffer): Rect | null;
  equals(a: PixelBuffer, b: PixelBuffer): boolean;
  /** 모든 픽셀의 알파가 0이면 true */
  isEmpty(buffer: PixelBuffer): boolean;
  flip(buffer: PixelBuffer, axis: FlipAxis): PixelBuffer;
  /** factor는 1 이상 정수. 최근접 이웃 방식으로 확대한 새 버퍼 */
  scaleNearest(buffer: PixelBuffer, factor: number): PixelBuffer;
}

/* =========================================================================
 * 3. 문서 모델
 * ========================================================================= */

export interface Palette {
  readonly name: string;
  /** 순서가 있는 색 목록. 같은 색이 두 번 들어가지 않는다. 최대 LIMITS.maxPaletteColors개 */
  readonly colors: readonly Rgba[];
}

export interface Layer {
  readonly id: LayerId;
  readonly name: string;
  readonly visible: boolean;
  readonly locked: boolean;
  /** 0~1 */
  readonly opacity: number;
}

export interface Frame {
  readonly id: FrameId;
  /** LIMITS.minFrameDurationMs ~ LIMITS.maxFrameDurationMs */
  readonly durationMs: number;
}

export type TagDirection = 'forward' | 'reverse' | 'pingpong';

/** 이름 붙은 프레임 구간(예: 'idle', 'run'). 프레임 순서가 바뀌어도 유지되도록 ID로 가리킨다. */
export interface AnimationTag {
  readonly id: TagId;
  readonly name: string;
  readonly fromFrameId: FrameId;
  /** fromFrameId와 같거나 그보다 뒤에 있는 프레임 */
  readonly toFrameId: FrameId;
  readonly direction: TagDirection;
  /** 타임라인에 표시할 색 */
  readonly color: Rgba;
}

/** `${layerId}:${frameId}` 형식. ID에는 ':'가 들어가지 않는다. */
export type CelKey = `${string}:${string}`;

export function celKey(layerId: LayerId, frameId: FrameId): CelKey {
  return `${layerId}:${frameId}` as CelKey;
}

export interface CelTarget {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
}

/**
 * 셀(cel): 레이어 하나와 프레임 하나가 만나는 칸의 그림.
 * buffer 크기는 항상 문서 크기(width × height)와 같다.
 * 그림이 비어 있는 셀은 cels에 넣지 않는다(없는 키 = 완전 투명).
 */
export interface Cel {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
  readonly buffer: PixelBuffer;
}

export interface SpriteDocument {
  readonly id: DocumentId;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly palette: Palette;
  /** 아래 레이어부터 위 레이어 순서. 최소 1개 */
  readonly layers: readonly Layer[];
  /** 재생 순서. 최소 1개 */
  readonly frames: readonly Frame[];
  readonly cels: Readonly<Record<CelKey, Cel>>;
  readonly tags: readonly AnimationTag[];
  /** 문서를 처음 만든 시각(ISO 8601) */
  readonly createdAt: string;
  /** 마지막으로 프로젝트 파일에 저장한 시각(ISO 8601). serializeProject가 갱신한다. 편집할 때마다 바꾸지 않는다 */
  readonly updatedAt: string;
}

export interface NewDocumentOptions {
  readonly name?: string;
  readonly width: number;
  readonly height: number;
  /** 없으면 빈 팔레트({ name: '빈 팔레트', colors: [] }). UI는 보통 PaletteModule.defaultPalette()를 넘긴다 */
  readonly palette?: Palette;
  /** 지정하면 첫 레이어 첫 프레임을 이 색으로 채운다. 기본은 투명 */
  readonly background?: Rgba;
}

export interface DocumentModule {
  /** 레이어 1개('레이어 1'), 프레임 1개(기본 시간)로 문서를 만든다. 크기가 LIMITS를 벗어나면 throw */
  createDocument(options: NewDocumentOptions): SpriteDocument;
  getCel(doc: SpriteDocument, target: CelTarget): Cel | undefined;
  /** 셀이 있으면 그 버퍼(수정 금지), 없으면 새 투명 버퍼를 돌려준다. 새 버퍼는 문서에 넣지 않는다. */
  getCelBuffer(doc: SpriteDocument, target: CelTarget): PixelBuffer;
  /**
   * 셀 하나를 바꾼 새 문서를 돌려준다. buffer가 null이거나 비어 있으면 셀을 지운다.
   * 입력 문서와 buffer를 수정하지 않는다.
   */
  withCel(doc: SpriteDocument, target: CelTarget, buffer: PixelBuffer | null): SpriteDocument;
  findLayerIndex(doc: SpriteDocument, layerId: LayerId): number;
  findFrameIndex(doc: SpriteDocument, frameId: FrameId): number;
  /** 태그 범위를 재생 순서대로 펼친 프레임 인덱스. pingpong은 양끝을 한 번씩만 넣는다(0,1,2,1). */
  tagFrameIndices(doc: SpriteDocument, tagId: TagId): number[];
  totalDurationMs(doc: SpriteDocument, frames?: FrameSelection): number;
  /** 불변 조건(architecture.md 4.3절)을 모두 검사한다. 위반이 있으면 첫 위반을 오류로 돌려준다. */
  validateDocument(doc: SpriteDocument): Result<SpriteDocument>;
}

export interface IdsModule {
  newDocumentId(): DocumentId;
  newLayerId(): LayerId;
  newFrameId(): FrameId;
  newTagId(): TagId;
}

export type FrameSelection =
  | { readonly kind: 'all' }
  | { readonly kind: 'tag'; readonly tagId: TagId }
  /** from, to 모두 포함하는 프레임 인덱스 범위 */
  | { readonly kind: 'range'; readonly from: number; readonly to: number };

/* =========================================================================
 * 4. 그리기 알고리즘과 효과
 * ========================================================================= */

export type FillMode = 'contiguous' | 'global';

export interface FillOptions {
  /** contiguous: 이어진 같은 색 영역만 / global: 레이어 전체에서 같은 색 */
  readonly mode: FillMode;
  readonly connectivity: 4 | 8;
  /** 채널별 허용 차이 0~255. MVP 기본값 0(정확히 같은 색만) */
  readonly tolerance: number;
}

export interface MirrorSettings {
  /** 세로 기준선 기준으로 좌우 대칭 */
  readonly horizontal: boolean;
  /** 가로 기준선 기준으로 상하 대칭 */
  readonly vertical: boolean;
  /**
   * 기준선 위치(스프라이트 좌표, 0.5 단위 가능). null이면 캔버스 가운데(width / 2, height / 2).
   * 좌우 대칭 점은 x' = 2 * axisX - 1 - x 로 계산한다.
   */
  readonly axisX: number | null;
  readonly axisY: number | null;
}

export interface RasterModule {
  /** 브레젠험 직선. 양 끝점을 포함하고 같은 점을 두 번 넣지 않는다. */
  linePoints(from: Point, to: Point): Point[];
  /** a, b를 마주 보는 두 꼭짓점으로 하는 사각형 테두리(또는 채운 사각형) */
  rectanglePoints(a: Point, b: Point, filled: boolean): Point[];
  /** a, b가 만드는 사각형에 내접하는 타원. 1×1, 1×N, 2×2 같은 작은 크기도 빈틈없이 그린다. */
  ellipsePoints(a: Point, b: Point, filled: boolean): Point[];
  /** Shift 끌기: 사각형·타원은 정사각형으로, 직선은 0°/45°/90° 방향으로 맞춘 끝점 */
  constrainEnd(start: Point, end: Point, shape: 'line' | 'box'): Point;
  /** size×size 정사각형 브러시가 center에 찍는 점. 짝수 크기는 중심이 오른쪽 아래로 치우친다. */
  brushPoints(center: Point, size: number): Point[];
  /** 대칭 설정에 따라 점을 복제한다. 원래 점을 포함하고 중복과 캔버스 밖 점을 뺀다. */
  mirrorPoints(points: readonly Point[], mirror: MirrorSettings, canvas: Size): Point[];
  /** 'ㄴ'자 꺾임의 가운데 점을 지워 1픽셀 두께 선을 만든다(픽셀 퍼펙트). 입력 순서를 유지한다. */
  pixelPerfect(points: readonly Point[]): Point[];
  floodFill(buffer: PixelBuffer, start: Point, options: FillOptions): Mask;
}

export type OutlinePosition = 'outside' | 'inside';

export interface OutlineOptions {
  readonly color: Rgba;
  /** 4: 상하좌우 이웃만 / 8: 대각선 이웃 포함 */
  readonly connectivity: 4 | 8;
  /** outside: 그림 바깥 투명 픽셀에 외곽선 / inside: 그림 가장자리 픽셀을 외곽선 색으로 */
  readonly position: OutlinePosition;
}

export interface EffectsModule {
  /** 외곽선 픽셀만 담은 새 버퍼(나머지는 투명)를 돌려준다. 원본과 합치는 일은 호출하는 쪽이 한다. */
  outline(buffer: PixelBuffer, options: OutlineOptions): PixelBuffer;
  /** 정확히 from과 같은 픽셀만 바꾼다. 바뀐 픽셀이 없으면 입력 버퍼를 그대로 돌려준다 */
  replaceColor(buffer: PixelBuffer, from: Rgba, to: Rgba): { readonly buffer: PixelBuffer; readonly count: number };
  /** 바꾸지 않고 from과 같은 픽셀 수만 센다(색 바꾸기 대화상자의 미리 보기용) */
  countColor(buffer: PixelBuffer, color: Rgba): number;
}

export interface PaletteModule {
  /** [0] '참고 게임 24색', [1] '회색 8단계'. 값과 순서는 spec.md 2.1절 */
  readonly BUILTIN_PALETTES: readonly Palette[];
  /** BUILTIN_PALETTES[0]의 사본 */
  defaultPalette(): Palette;
  /** 불투명 픽셀의 색을 많이 쓰인 순서로 최대 max개 돌려준다. 같은 횟수면 먼저 나온 색이 앞이다 */
  extractColors(buffers: readonly PixelBuffer[], max: number): Rgba[];
  /** 문서 전체 셀에서 extractColors로 색을 뽑아 이름이 '{문서 이름} 팔레트'인 팔레트를 만든다 */
  paletteFromDocument(doc: SpriteDocument, max: number): Palette;
  addColor(palette: Palette, color: Rgba): Palette;
  removeColorAt(palette: Palette, index: number): Palette;
  moveColor(palette: Palette, from: number, to: number): Palette;
  replaceColorAt(palette: Palette, index: number, color: Rgba): Palette;
}

export type PaletteFormat = 'gpl' | 'hex' | 'pal-jasc';

export interface PaletteFormatsModule {
  parsePalette(text: string, format: PaletteFormat, fallbackName: string): Result<Palette>;
  formatPalette(palette: Palette, format: PaletteFormat): string;
  /** 확장자로 먼저 판단하고, 모르면 첫 줄 내용으로 판단한다 */
  detectPaletteFormat(filename: string, text: string): PaletteFormat | null;
}

/* =========================================================================
 * 5. 합성
 * ========================================================================= */

export interface CompositeOptions {
  /** 기본 false. true면 숨긴 레이어도 합성한다 */
  readonly includeHiddenLayers?: boolean;
  /** 특정 셀 대신 이 버퍼를 쓴다. 그리는 중인 획을 미리 보여 줄 때 쓴다 */
  readonly override?: { readonly target: CelTarget; readonly buffer: PixelBuffer };
  /** 합성할 레이어 인덱스 범위(양끝 포함). 없으면 전체 */
  readonly layerRange?: { readonly from: number; readonly to: number };
}

export interface OnionSkinSettings {
  readonly enabled: boolean;
  /** 앞쪽에 보여 줄 프레임 수 0~3 */
  readonly before: number;
  /** 뒤쪽에 보여 줄 프레임 수 0~3 */
  readonly after: number;
  /** 가장 가까운 프레임의 불투명도 0~1. 한 칸 멀어질 때마다 절반으로 줄인다 */
  readonly opacity: number;
  readonly tintBefore: Rgba;
  readonly tintAfter: Rgba;
}

export interface OnionSkinImage {
  readonly frameIndex: number;
  /** 현재 프레임 기준 거리. 앞 프레임은 음수 */
  readonly offset: number;
  /** 색조와 불투명도를 이미 적용한 버퍼 */
  readonly buffer: PixelBuffer;
}

export interface CompositeModule {
  /** 보이는 레이어를 아래부터 opacity를 반영해 source-over로 합친 새 버퍼 */
  compositeFrame(doc: SpriteDocument, frameIndex: number, options?: CompositeOptions): PixelBuffer;
  /** destination을 직접 수정한다 */
  blendOver(destination: PixelBuffer, source: PixelBuffer, opacity: number): void;
  /** 범위를 벗어나는 프레임은 건너뛴다(처음과 끝을 이어 붙이지 않는다) */
  onionSkin(doc: SpriteDocument, frameIndex: number, settings: OnionSkinSettings): OnionSkinImage[];
  /** 스포이트용. 보이는 레이어를 합친 결과에서 한 픽셀 색 */
  colorAt(doc: SpriteDocument, frameIndex: number, point: Point): Rgba;
}

/* =========================================================================
 * 6. 명령과 실행 취소 기록
 * ========================================================================= */

export type CommandKind =
  | 'pixel-patch'
  | 'clear-rect'
  | 'paste'
  | 'replace-color'
  | 'outline'
  | 'flip'
  | 'resize-canvas'
  | 'layer-add'
  | 'layer-remove'
  | 'layer-move'
  | 'layer-update'
  | 'layer-duplicate'
  | 'layer-merge-down'
  | 'frame-add'
  | 'frame-remove'
  | 'frame-move'
  | 'frame-duration'
  | 'tag-add'
  | 'tag-update'
  | 'tag-remove'
  | 'palette-set'
  | 'document-rename'
  | 'batch';

/**
 * 문서를 바꾸는 유일한 방법. apply는 순수 함수여야 한다.
 * - 입력 doc을 수정하지 않는다.
 * - 새 ID가 필요하면 apply 안에서 만들지 않고 명령을 만들 때 받는다(다시 실행해도 같은 ID가 나와야 한다).
 * - 같은 doc에 두 번 apply하면 같은 결과가 나와야 한다.
 */
export interface Command {
  readonly kind: CommandKind;
  /** 실행 취소 목록과 알림에 보여 줄 한국어 이름. 예: '연필', '레이어 추가' */
  readonly label: string;
  apply(doc: SpriteDocument): Result<CommandResult>;
}

export interface CommandResult {
  readonly doc: SpriteDocument;
  /** 이 변경을 정확히 되돌리는 명령 */
  readonly inverse: Command;
  /** 이 변경을 기록에 보관하는 데 드는 대략적인 바이트 수(버퍼 바이트 합 + 256) */
  readonly byteSize: number;
  /** 실제로 바뀐 것이 없으면 true. 기록에 쌓지 않는다 */
  readonly noop: boolean;
}

/** 한 셀의 rect 영역이 before에서 after로 바뀌었다는 기록. before·after 크기는 rect 크기와 같다 */
export interface PixelPatch {
  readonly target: CelTarget;
  readonly rect: Rect;
  readonly before: PixelBuffer;
  readonly after: PixelBuffer;
}

/** 효과 명령을 적용할 범위 */
export type EffectScope =
  | { readonly kind: 'cel'; readonly target: CelTarget }
  | { readonly kind: 'selection'; readonly target: CelTarget; readonly rect: Rect }
  /** 한 레이어의 모든 프레임 */
  | { readonly kind: 'layer'; readonly layerId: LayerId }
  /** 한 프레임의 모든 레이어 */
  | { readonly kind: 'frame'; readonly frameId: FrameId }
  | { readonly kind: 'document' };

export type OutlineDestination =
  | { readonly kind: 'same-layer' }
  /** 원본 레이어 바로 아래에 새 레이어를 만들어 외곽선만 그린다 */
  | { readonly kind: 'new-layer'; readonly layerId: LayerId; readonly name: string };

export type Anchor =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'center'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right';

export type LayerPatch = Partial<Pick<Layer, 'name' | 'visible' | 'locked' | 'opacity'>>;
export type TagPatch = Partial<Pick<AnimationTag, 'name' | 'fromFrameId' | 'toFrameId' | 'direction' | 'color'>>;

/**
 * 픽셀을 바꾸는 명령(src/core/commands/pixel.ts).
 * 잠긴 레이어를 건드리면 apply가 'layer-locked' 오류를 돌려준다.
 * 범위가 여러 셀이면 잠긴 레이어는 건너뛰고, 건너뛴 결과 바뀐 것이 없으면 noop이다.
 */
export interface PixelCommandFactory {
  pixelPatch(patch: PixelPatch, label: string): Command;
  clearRect(target: CelTarget, rect: Rect): Command;
  /** buffer를 at 위치에 opaque-only 방식으로 쓴다 */
  paste(target: CelTarget, buffer: PixelBuffer, at: Point): Command;
  replaceColor(scope: EffectScope, from: Rgba, to: Rgba): Command;
  outline(scope: EffectScope, options: OutlineOptions, destination: OutlineDestination): Command;
  flip(scope: EffectScope, axis: FlipAxis): Command;
  /** 모든 셀을 anchor 기준으로 옮겨 담는다. 잘려 나간 픽셀은 inverse가 보관한다 */
  resizeCanvas(width: number, height: number, anchor: Anchor): Command;
}

/** 문서 구조를 바꾸는 명령(src/core/commands/structure.ts) */
export interface StructureCommandFactory {
  addLayer(params: { readonly id: LayerId; readonly name: string; readonly index: number }): Command;
  /** 마지막 남은 레이어는 지울 수 없다('invalid-argument') */
  removeLayer(layerId: LayerId): Command;
  moveLayer(layerId: LayerId, toIndex: number): Command;
  updateLayer(layerId: LayerId, patch: LayerPatch): Command;
  /** 원본 바로 위에 복제본을 넣는다 */
  duplicateLayer(layerId: LayerId, newId: LayerId, name: string): Command;
  /** 아래 레이어와 합친다. 위 레이어의 opacity를 반영하고, 합친 결과 레이어는 아래 레이어의 ID를 유지한다 */
  mergeLayerDown(layerId: LayerId): Command;
  /** copyFrom을 주면 그 프레임의 모든 셀을 복사한다(버퍼 참조를 공유해도 된다. 어차피 수정하지 않는다) */
  addFrame(params: {
    readonly id: FrameId;
    readonly index: number;
    readonly copyFrom?: FrameId;
    readonly durationMs?: number;
  }): Command;
  /** 마지막 남은 프레임은 지울 수 없다. 태그 경계 프레임을 지우면 태그 범위를 안쪽으로 줄이고, 범위가 비면 태그를 지운다 */
  removeFrame(frameId: FrameId): Command;
  moveFrame(frameId: FrameId, toIndex: number): Command;
  setFrameDuration(frameIds: readonly FrameId[], durationMs: number): Command;
  addTag(tag: AnimationTag): Command;
  updateTag(tagId: TagId, patch: TagPatch): Command;
  removeTag(tagId: TagId): Command;
  setPalette(palette: Palette): Command;
  renameDocument(name: string): Command;
  /** 여러 명령을 한 단계로 묶는다. 중간에 하나라도 실패하면 전체를 적용하지 않는다 */
  batch(label: string, commands: readonly Command[]): Command;
}

export interface HistoryEntry {
  readonly label: string;
  readonly undo: Command;
  readonly redo: Command;
  readonly byteSize: number;
  /** Date.now() 값 */
  readonly at: number;
}

export interface HistoryLimits {
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export interface HistoryState {
  /** 오래된 것부터 최근 것 순서 */
  readonly past: readonly HistoryEntry[];
  /** 가장 먼저 다시 실행할 것이 맨 뒤 */
  readonly future: readonly HistoryEntry[];
  readonly totalBytes: number;
  readonly limits: HistoryLimits;
}

export interface HistoryStep {
  readonly doc: SpriteDocument;
  readonly history: HistoryState;
}

export interface HistoryModule {
  createHistory(limits?: Partial<HistoryLimits>): HistoryState;
  /**
   * 명령을 적용하고 기록한다. future는 비운다. 한도를 넘으면 오래된 항목부터 버린다.
   * noop이면 doc과 history를 그대로 돌려준다.
   */
  execute(history: HistoryState, doc: SpriteDocument, command: Command): Result<HistoryStep>;
  /** 되돌릴 것이 없으면 null */
  undo(history: HistoryState, doc: SpriteDocument): Result<HistoryStep> | null;
  redo(history: HistoryState, doc: SpriteDocument): Result<HistoryStep> | null;
  canUndo(history: HistoryState): boolean;
  canRedo(history: HistoryState): boolean;
}

/* =========================================================================
 * 7. 선택 영역
 * ========================================================================= */

/** MVP는 사각형 선택만 지원한다 */
export interface SelectionState {
  readonly rect: Rect;
}

export interface ClipboardContent {
  readonly buffer: PixelBuffer;
  /** 복사한 위치. 붙여넣을 때 기본 위치로 쓴다 */
  readonly origin: Point;
}

export interface SelectionModule {
  /** 두 점을 모두 포함하는 사각형을 canvas 범위로 자른다. 겹치는 곳이 없으면 null */
  rectFromPoints(a: Point, b: Point, canvas: Size): Rect | null;
  clampRect(rect: Rect, canvas: Size): Rect | null;
  translateRect(rect: Rect, dx: number, dy: number): Rect;
  containsPoint(rect: Rect, point: Point): boolean;
  /**
   * rect 안의 픽셀을 (dx, dy)만큼 옮긴 새 버퍼를 돌려준다. 원래 자리는 투명이 되고,
   * 옮긴 픽셀은 opaque-only 방식으로 쓴다. movedRect는 옮긴 뒤 캔버스 안에 남은 영역이다.
   */
  moveRegion(buffer: PixelBuffer, rect: Rect, dx: number, dy: number): { readonly buffer: PixelBuffer; readonly movedRect: Rect | null };
}

/* =========================================================================
 * 8. 편집기 상태와 액션
 * ========================================================================= */

export const TOOL_IDS = [
  'pencil',
  'eraser',
  'fill',
  'eyedropper',
  'line',
  'rectangle',
  'ellipse',
  'select-rect',
  'move',
  'pan',
] as const;

export type ToolId = (typeof TOOL_IDS)[number];

export interface ToolOptions {
  /** 1 ~ LIMITS.maxBrushSize */
  readonly brushSize: number;
  /** 브러시 크기가 1일 때만 적용한다 */
  readonly pixelPerfect: boolean;
  readonly fill: FillOptions;
  /** 사각형·타원 도구에서 안을 채울지 */
  readonly shapeFilled: boolean;
  readonly mirror: MirrorSettings;
  /** 스포이트가 합성 결과에서 색을 고를지, 현재 레이어에서만 고를지 */
  readonly eyedropperSource: 'composite' | 'layer';
}

export interface ColorSlots {
  readonly primary: Rgba;
  readonly secondary: Rgba;
}

/** 화면 좌표 = 스프라이트 좌표 × zoom + (panX, panY) */
export interface ViewTransform {
  /** ZOOM_LEVELS 중 하나 */
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export interface ViewState extends ViewTransform {
  /** 캔버스 영역의 크기(CSS 픽셀). CanvasView가 크기 변화를 감지할 때마다 갱신한다 */
  readonly viewportSize: Size;
  /** 픽셀 경계선. zoom이 LIMITS.minZoomForPixelGrid 이상일 때만 그린다 */
  readonly showPixelGrid: boolean;
  /** 타일 경계선(예: 16×16) */
  readonly tileGrid: { readonly enabled: boolean; readonly width: number; readonly height: number };
}

export interface PlaybackState {
  readonly playing: boolean;
  /** null이면 전체 프레임 재생 */
  readonly tagId: TagId | null;
  readonly loop: boolean;
}

export type PreviewBackground =
  | { readonly kind: 'checker' }
  | { readonly kind: 'color'; readonly color: Rgba };

export interface PreviewState {
  readonly background: PreviewBackground;
  /** 미리보기 배율 1~8 정수 */
  readonly scale: number;
}

export type DialogId =
  | 'new-sprite'
  | 'canvas-size'
  | 'outline'
  | 'replace-color'
  | 'export'
  | 'import'
  | 'restore'
  | 'shortcuts';

export interface Toast {
  readonly id: number;
  readonly level: 'info' | 'error';
  readonly message: string;
}

export interface UiState {
  readonly dialog: DialogId | null;
  /** 최근 것이 맨 뒤. 최대 3개만 남긴다 */
  readonly toasts: readonly Toast[];
}

/**
 * 편집기 전체 상태. 리듀서만 새 상태를 만든다.
 * 불변 조건: activeLayerId는 doc.layers에 있다. 0 <= activeFrameIndex < doc.frames.length.
 * selection.rect는 캔버스 안에 있다.
 */
export interface EditorState {
  readonly doc: SpriteDocument;
  readonly history: HistoryState;
  /** 문서가 바뀔 때마다 1씩 는다(실행 취소·다시 실행 포함) */
  readonly revision: number;
  /** 마지막으로 프로젝트 파일을 저장했을 때의 revision. revision과 다르면 저장하지 않은 변경이 있다 */
  readonly savedRevision: number;
  readonly activeLayerId: LayerId;
  readonly activeFrameIndex: number;
  readonly selection: SelectionState | null;
  readonly clipboard: ClipboardContent | null;
  readonly activeTool: ToolId;
  readonly toolOptions: ToolOptions;
  readonly colors: ColorSlots;
  readonly view: ViewState;
  readonly onionSkin: OnionSkinSettings;
  readonly playback: PlaybackState;
  readonly preview: PreviewState;
  /** 캔버스 위 포인터가 가리키는 픽셀. 캔버스 밖이면 null */
  readonly hoverPixel: Point | null;
  readonly ui: UiState;
}

export type DocumentSource = 'new' | 'file' | 'autosave' | 'import';

export type EditorAction =
  /** record가 false면 기록에 남기지 않는다. 레이어 visible·locked만 바꾸는 명령에만 쓴다 */
  | { readonly type: 'doc/execute'; readonly command: Command; readonly record?: boolean }
  /** 문서를 통째로 바꾼다. 기록·선택을 비우고 활성 레이어를 맨 위 레이어, 활성 프레임을 0으로 둔다 */
  | { readonly type: 'doc/load'; readonly doc: SpriteDocument; readonly source: DocumentSource }
  | { readonly type: 'doc/mark-saved' }
  | { readonly type: 'history/undo' }
  | { readonly type: 'history/redo' }
  | { readonly type: 'layer/activate'; readonly layerId: LayerId }
  | { readonly type: 'frame/activate'; readonly index: number }
  | { readonly type: 'tool/select'; readonly tool: ToolId }
  | { readonly type: 'tool/options'; readonly patch: Partial<ToolOptions> }
  | { readonly type: 'color/set'; readonly slot: keyof ColorSlots; readonly color: Rgba }
  | { readonly type: 'color/swap' }
  | { readonly type: 'selection/set'; readonly selection: SelectionState | null }
  | { readonly type: 'clipboard/set'; readonly content: ClipboardContent | null }
  | { readonly type: 'view/update'; readonly patch: Partial<ViewState> }
  | { readonly type: 'onion/update'; readonly patch: Partial<OnionSkinSettings> }
  | { readonly type: 'playback/update'; readonly patch: Partial<PlaybackState> }
  | { readonly type: 'preview/update'; readonly patch: Partial<PreviewState> }
  | { readonly type: 'pointer/hover'; readonly pixel: Point | null }
  | { readonly type: 'ui/open-dialog'; readonly dialog: DialogId }
  | { readonly type: 'ui/close-dialog' }
  | { readonly type: 'ui/toast'; readonly level: Toast['level']; readonly message: string }
  | { readonly type: 'ui/dismiss-toast'; readonly id: number };

export type EditorActionType = EditorAction['type'];

export type Listener = () => void;

export interface EditorStore {
  getState(): EditorState;
  /** 동기로 처리한다. 상태가 바뀐 경우에만 구독자를 부른다 */
  dispatch(action: EditorAction): void;
  /** 돌려받은 함수를 부르면 구독을 끊는다 */
  subscribe(listener: Listener): () => void;
}

export type Reducer = (state: EditorState, action: EditorAction) => EditorState;

export interface StateModule {
  /** doc이 없으면 32×32 새 문서로 시작한다 */
  createInitialState(doc?: SpriteDocument): EditorState;
  /**
   * 순수 함수. 명령이 실패하면 문서는 그대로 두고 오류 알림(toast)만 추가한다.
   * 문서가 바뀐 뒤에는 activeLayerId·activeFrameIndex·selection을 불변 조건에 맞게 고친다.
   */
  reduce: Reducer;
  createStore(initial: EditorState): EditorStore;
}

/** React 쪽 연결(src/ui/store-context.tsx). EditorStoreProvider 컴포넌트도 같은 파일에서 export한다 */
export interface StoreContextModule {
  useEditorStore(): EditorStore;
  /** useSyncExternalStore로 만든다. isEqual 기본값은 Object.is */
  useEditorSelector<T>(selector: (state: EditorState) => T, isEqual?: (a: T, b: T) => boolean): T;
  useDispatch(): (action: EditorAction) => void;
}

/* =========================================================================
 * 9. 도구
 * ========================================================================= */

export type PointerButton = 'primary' | 'secondary' | 'middle';

export interface Modifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  /** macOS는 Cmd, 그 밖의 OS는 Ctrl */
  readonly mod: boolean;
}

export interface ToolPointerEvent {
  /** 내림한 정수 스프라이트 좌표. 캔버스 밖일 수 있다 */
  readonly pixel: Point;
  /** 실수 스프라이트 좌표 */
  readonly position: Point;
  /** 캔버스 요소 기준 CSS 픽셀 좌표 */
  readonly screen: Point;
  readonly button: PointerButton;
  readonly modifiers: Modifiers;
  readonly pointerType: 'mouse' | 'pen' | 'touch';
}

/**
 * 획 하나(누름부터 뗌까지)를 그리는 동안 쓰는 작업용 사본.
 * 원본 셀 버퍼는 건드리지 않고 scratch에만 쓴다. 렌더러는 그리는 동안 원본 대신 scratch를 보여 준다.
 */
export interface StrokeSession {
  readonly target: CelTarget;
  /** 읽기 전용으로 다룬다. 쓰기는 아래 메서드로만 한다 */
  readonly scratch: PixelBuffer;
  /** 지금까지 바뀐 픽셀을 감싸는 사각형 */
  readonly dirtyRect: Rect | null;
  /** 캔버스 밖 점은 무시한다 */
  plot(points: readonly Point[], color: Rgba): void;
  getPixel(x: number, y: number): Rgba;
  getOriginalPixel(x: number, y: number): Rgba;
  /** scratch를 원본으로 되돌린다. 도형 도구가 포인터가 움직일 때마다 다시 그릴 때 쓴다 */
  resetToOriginal(): void;
  writeBuffer(source: PixelBuffer, at: Point, mode: BlitMode): void;
  clearRect(rect: Rect): void;
  /** 원본과 비교해 바뀐 최소 영역을 PixelPatch로 돌려준다. 바뀐 것이 없으면 null. 호출 뒤에는 세션을 쓰지 않는다 */
  finish(): PixelPatch | null;
}

export interface StrokeSessionModule {
  createStrokeSession(target: CelTarget, original: PixelBuffer): StrokeSession;
}

export interface BrushPathOptions {
  readonly size: number;
  readonly mirror: MirrorSettings;
  readonly canvas: Size;
}

export interface BrushModule {
  /** 경로의 각 점에 브러시를 찍고 대칭을 적용한 점 집합(중복 없음) */
  expandBrushPath(path: readonly Point[], options: BrushPathOptions): Point[];
}

export type ToolOverlay =
  /** 포인터 위치에 브러시가 찍힐 픽셀 미리보기 */
  | { readonly kind: 'brush-cursor'; readonly points: readonly Point[]; readonly color: Rgba }
  /** 끌고 있는 선택 사각형 */
  | { readonly kind: 'selection-draft'; readonly rect: Rect };

export type ToolCursor = 'crosshair' | 'cell' | 'grab' | 'grabbing' | 'move' | 'copy' | 'default';

/** 컨트롤러(src/ui/controller/interaction.ts)가 도구에 넘기는 기능 묶음 */
export interface ToolContext {
  getState(): EditorState;
  dispatch(action: EditorAction): void;
  /**
   * 활성 레이어·활성 프레임에 획 세션을 연다.
   * 레이어가 잠겼거나 숨겨져 있으면 null을 돌려주고 컨트롤러가 안내 알림을 띄운다.
   */
  beginStroke(): StrokeSession | null;
  /** 세션을 끝내고 바뀐 것이 있으면 pixelPatch 명령으로 실행·기록한다 */
  commitStroke(session: StrokeSession, label: string): void;
  /** 세션을 버린다. 문서는 바뀌지 않는다 */
  cancelStroke(session: StrokeSession): void;
  setOverlay(overlay: ToolOverlay | null): void;
  sampleColor(point: Point, source: ToolOptions['eyedropperSource']): Rgba;
  /** 상태 변화 없이 화면만 다시 그려야 할 때 */
  requestRender(): void;
}

/**
 * 도구는 누름~뗌 사이의 진행 상태를 자기 안에 가진다. 그래서 팩토리로 만든다.
 * 컨트롤러는 포인터를 누른 동안에만 onPointerMove를 부르고, 누르지 않은 이동은 onHover로 보낸다.
 */
export interface Tool {
  readonly id: ToolId;
  readonly cursor: ToolCursor;
  onPointerDown(ctx: ToolContext, event: ToolPointerEvent): void;
  onPointerMove(ctx: ToolContext, event: ToolPointerEvent): void;
  onPointerUp(ctx: ToolContext, event: ToolPointerEvent): void;
  /** event가 null이면 포인터가 캔버스를 벗어났다 */
  onHover?(ctx: ToolContext, event: ToolPointerEvent | null): void;
  /** Esc, pointercancel, 그리는 도중 도구 전환 */
  onCancel?(ctx: ToolContext): void;
}

export type ToolFactory = () => Tool;

export type ToolRegistry = Readonly<Record<ToolId, Tool>>;

export interface InteractionControllerOptions {
  readonly store: EditorStore;
  readonly renderer: CanvasRenderer;
  readonly tools: ToolRegistry;
  readonly pixelPatch: PixelCommandFactory['pixelPatch'];
}

export interface InteractionController {
  attach(canvas: HTMLCanvasElement): void;
  detach(): void;
  /** 진행 중인 획이 있으면 버린다 */
  cancelActiveGesture(): void;
  getActiveStroke(): StrokeSession | null;
  getOverlay(): ToolOverlay | null;
}

/* =========================================================================
 * 10. 화면 좌표와 렌더링
 * ========================================================================= */

export interface ViewportModule {
  spriteToScreen(view: ViewTransform, point: Point): Point;
  screenToSprite(view: ViewTransform, point: Point): Point;
  /** 내림한 정수 픽셀 좌표 */
  screenToPixel(view: ViewTransform, point: Point): Point;
  /** anchor(화면 좌표)가 가리키는 스프라이트 위치가 확대 뒤에도 같은 화면 위치에 남도록 pan을 고친다 */
  zoomAt(view: ViewTransform, anchor: Point, nextZoom: number): ViewTransform;
  /** ZOOM_LEVELS에서 다음(1) 또는 이전(-1) 단계. 끝이면 그대로 */
  stepZoom(zoom: number, direction: 1 | -1): number;
  /** 스프라이트 전체가 들어가는 가장 큰 ZOOM_LEVELS 값을 고르고 가운데 정렬한다 */
  fitToViewport(sprite: Size, viewport: Size, margin?: number): ViewTransform;
  /** 화면에 보이는 스프라이트 픽셀 범위(캔버스 범위로 자름). 안 보이면 null */
  visiblePixelRect(view: ViewTransform, viewport: Size, sprite: Size): Rect | null;
}

/** 렌더러가 한 번 그릴 때 받는 입력 */
export interface RenderFrameInput {
  readonly state: EditorState;
  readonly stroke: StrokeSession | null;
  readonly overlay: ToolOverlay | null;
}

/** 합성을 마친 뒤 그리기 계획을 세울 때 쓰는 입력(DOM 없이 테스트할 수 있다) */
export interface RenderScene {
  readonly viewport: Size;
  readonly view: ViewState;
  readonly sprite: Size;
  readonly frameImage: PixelBuffer;
  readonly onion: readonly OnionSkinImage[];
  readonly selection: Rect | null;
  readonly overlay: ToolOverlay | null;
  readonly hoverPixel: Point | null;
  /** 켜져 있는 대칭 기준선을 화면에 표시한다 */
  readonly mirror: MirrorSettings;
}

/** 화면 좌표(CSS 픽셀) 기준 그리기 명령 */
export type RenderOp =
  | { readonly kind: 'clear'; readonly color: Rgba }
  | {
      readonly kind: 'checkerboard';
      readonly rect: Rect;
      readonly cellSize: number;
      readonly colors: readonly [Rgba, Rgba];
    }
  | { readonly kind: 'image'; readonly buffer: PixelBuffer; readonly dest: Rect; readonly opacity: number }
  | {
      readonly kind: 'grid';
      readonly rect: Rect;
      readonly stepX: number;
      readonly stepY: number;
      readonly color: Rgba;
    }
  | { readonly kind: 'rect-outline'; readonly rect: Rect; readonly color: Rgba; readonly dashed: boolean }
  | { readonly kind: 'fill-rects'; readonly rects: readonly Rect[]; readonly color: Rgba };

/**
 * 프레임 합성 결과를 캐시한다(src/render/frame-compositor.ts).
 * 그리는 중에는 활성 레이어 아래·위 합성 결과를 재사용하고 활성 레이어만 다시 섞는다.
 */
export interface FrameCompositor {
  compose(state: EditorState, stroke: StrokeSession | null): PixelBuffer;
  /** 캐시 적중 횟수 등 측정값 */
  stats(): { readonly hits: number; readonly misses: number };
}

export interface RenderStats {
  /** 마지막 render 호출에 걸린 시간 */
  readonly lastRenderMs: number;
  readonly compositeHits: number;
  readonly compositeMisses: number;
}

export interface CanvasRenderer {
  attach(canvas: HTMLCanvasElement): void;
  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void;
  render(input: RenderFrameInput): void;
  detach(): void;
  getStats(): RenderStats;
}

export interface RenderModule {
  /** 순수 함수 */
  buildRenderPlan(scene: RenderScene): RenderOp[];
  createFrameCompositor(): FrameCompositor;
  createRenderer(): CanvasRenderer;
}

/* =========================================================================
 * 11. 파일 입출력
 * ========================================================================= */

export const PROJECT_FILE_EXTENSION = '.pixel.json';

export type CelEncoding = 'rgba8-base64' | 'rgba8-deflate-base64';

/** 프로젝트 파일 형식 1판. 색은 모두 '#rrggbbaa' 문자열로 저장한다 */
export interface ProjectFileV1 {
  readonly format: 'pixel-editor-project';
  readonly formatVersion: 1;
  readonly app: { readonly name: string; readonly version: string };
  readonly document: {
    readonly id: string;
    readonly name: string;
    readonly width: number;
    readonly height: number;
    readonly palette: { readonly name: string; readonly colors: readonly string[] };
    readonly layers: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly visible: boolean;
      readonly locked: boolean;
      readonly opacity: number;
    }>;
    readonly frames: ReadonlyArray<{ readonly id: string; readonly durationMs: number }>;
    readonly tags: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly fromFrameId: string;
      readonly toFrameId: string;
      readonly direction: TagDirection;
      readonly color: string;
    }>;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly cels: ReadonlyArray<{
    readonly layerId: string;
    readonly frameId: string;
    readonly encoding: CelEncoding;
    /** 길이 width*height*4 바이트(압축 전)를 인코딩한 문자열 */
    readonly data: string;
  }>;
}

export interface ProjectFileModule {
  /** 셀은 rgba8-deflate-base64로 저장한다(CompressionStream 'deflate') */
  serializeProject(doc: SpriteDocument): Promise<string>;
  /** 두 인코딩을 모두 읽는다. 읽은 뒤 validateDocument를 통과해야 성공이다 */
  parseProject(text: string): Promise<Result<SpriteDocument>>;
}

export interface Base64Module {
  encodeBase64(bytes: Uint8Array): string;
  decodeBase64(text: string): Result<Uint8Array>;
}

export type SheetLayout = 'horizontal' | 'vertical' | 'grid';

export interface SpriteSheetOptions {
  readonly layout: SheetLayout;
  /** grid일 때 한 줄의 칸 수. 없으면 ceil(sqrt(프레임 수)) */
  readonly columns?: number;
  /** 칸 사이 간격(배율 적용 후 픽셀) */
  readonly padding: number;
  /** 1 ~ LIMITS.maxExportScale 정수 */
  readonly scale: number;
  readonly frames: FrameSelection;
  /** JSON meta.image에 적을 이미지 파일 이름 */
  readonly imageFileName: string;
}

export interface SheetFrameInput {
  /** JSON frames[].filename. 기본 규칙: '{문서 이름} {프레임 인덱스}.png' */
  readonly name: string;
  readonly buffer: PixelBuffer;
  readonly durationMs: number;
}

export interface SheetTagInput {
  readonly name: string;
  /** 내보내는 프레임 목록 안에서의 인덱스 */
  readonly from: number;
  readonly to: number;
  readonly direction: TagDirection;
}

export interface SheetRectJson {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Aseprite가 내보내는 'JSON Array' 형식과 같은 필드 이름·구조를 쓴다 */
export interface SpriteSheetJson {
  readonly frames: ReadonlyArray<{
    readonly filename: string;
    readonly frame: SheetRectJson;
    readonly rotated: false;
    readonly trimmed: false;
    readonly spriteSourceSize: SheetRectJson;
    readonly sourceSize: { readonly w: number; readonly h: number };
    readonly duration: number;
  }>;
  readonly meta: {
    readonly app: string;
    readonly version: string;
    readonly image: string;
    readonly format: 'RGBA8888';
    readonly size: { readonly w: number; readonly h: number };
    /** 문자열로 적는다. 예: '1' */
    readonly scale: string;
    readonly frameTags: ReadonlyArray<{
      readonly name: string;
      readonly from: number;
      readonly to: number;
      readonly direction: TagDirection;
    }>;
  };
}

export interface SpriteSheetModule {
  /** 프레임 버퍼를 배율에 맞춰 키운 뒤 한 장에 배치한다. 결과가 LIMITS.maxExportPixels를 넘으면 'limit-exceeded' */
  packSheet(
    frames: readonly SheetFrameInput[],
    tags: readonly SheetTagInput[],
    options: SpriteSheetOptions,
  ): Result<{ readonly image: PixelBuffer; readonly json: SpriteSheetJson }>;
}

export interface ImageCodecModule {
  /**
   * 자체 PNG 인코더(src/io/png-encoder.ts, CompressionStream 'deflate' 사용).
   * 캔버스를 거치지 않으므로 반투명 픽셀 값도 바뀌지 않는다. Node 20에서도 동작한다
   */
  encodePng(buffer: PixelBuffer): Promise<Blob>;
  /** 브라우저 전용. createImageBitmap으로 읽는다. 한 변이 LIMITS.maxCanvasSize를 넘어도 읽지만 호출하는 쪽에서 자른다 */
  decodeImage(file: Blob): Promise<Result<PixelBuffer>>;
}

export interface GifFrameInput {
  readonly buffer: PixelBuffer;
  readonly durationMs: number;
}

export interface GifOptions {
  readonly scale: number;
  /** false면 한 번만 재생 */
  readonly loop: boolean;
  /** 반투명 픽셀(알파 1~254)을 합성할 배경색. GIF는 완전 투명 아니면 불투명만 표현한다 */
  readonly matte: Rgba;
}

export interface GifModule {
  /**
   * 색이 255개 이하면 그대로 쓰고(투명 1칸 별도), 넘으면 양자화한 뒤 warnings에 적는다.
   * 프레임 시간은 10ms 단위로 반올림하고 최소 20ms로 맞춘다.
   */
  encodeGif(
    frames: readonly GifFrameInput[],
    options: GifOptions,
  ): Result<{ readonly bytes: Uint8Array; readonly warnings: readonly string[] }>;
}

export interface DownloadModule {
  downloadBlob(blob: Blob, filename: string): void;
}

export type ExportRequest =
  | { readonly kind: 'png-frame'; readonly frameIndex: number; readonly scale: number }
  /**
   * 아이콘용. targetSize(16~4096) 정사각형 안에 들어가는 가장 큰 정수배로 키우고 가운데 놓는다.
   * LIMITS.maxExportScale을 적용하지 않는다. 그림이 targetSize보다 크면 'out-of-range'
   */
  | {
      readonly kind: 'png-icon';
      readonly frameIndex: number;
      readonly targetSize: number;
      readonly background: Rgba | null;
    }
  | { readonly kind: 'png-sheet'; readonly sheet: SpriteSheetOptions; readonly includeJson: boolean }
  | {
      readonly kind: 'gif';
      readonly frames: FrameSelection;
      readonly scale: number;
      readonly loop: boolean;
      readonly matte: Rgba;
    }
  | { readonly kind: 'project' }
  | { readonly kind: 'palette'; readonly format: PaletteFormat };

export interface ExportArtifact {
  readonly filename: string;
  readonly mimeType: string;
  readonly blob: Blob;
}

export interface ExportServiceModule {
  runExport(
    doc: SpriteDocument,
    request: ExportRequest,
  ): Promise<Result<{ readonly artifacts: readonly ExportArtifact[]; readonly warnings: readonly string[] }>>;
}

export interface SliceOptions {
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly spacingX: number;
  readonly spacingY: number;
  /** 완전히 투명한 칸은 프레임으로 만들지 않는다 */
  readonly skipEmpty: boolean;
}

export type ImportRequest =
  | { readonly kind: 'project'; readonly file: Blob }
  /** slice가 있으면 칸마다 프레임 하나로 나눈다 */
  | { readonly kind: 'image-as-document'; readonly file: Blob; readonly name: string; readonly slice?: SliceOptions }
  /** 현재 문서 크기에 맞춰 왼쪽 위 기준으로 자른 버퍼를 돌려준다 */
  | { readonly kind: 'image-as-layer'; readonly file: Blob; readonly docSize: Size }
  | { readonly kind: 'palette'; readonly file: Blob; readonly filename: string };

export type ImportOutcome =
  | { readonly kind: 'document'; readonly doc: SpriteDocument }
  | { readonly kind: 'layer-image'; readonly buffer: PixelBuffer }
  | { readonly kind: 'palette'; readonly palette: Palette };

export interface ImportServiceModule {
  runImport(request: ImportRequest): Promise<Result<ImportOutcome>>;
  /** 순수 함수. 왼쪽 위에서 오른쪽으로, 위에서 아래로 칸을 읽는다 */
  sliceImage(image: PixelBuffer, options: SliceOptions): PixelBuffer[];
}

export interface AutosaveRecord {
  /** ISO 8601 */
  readonly savedAt: string;
  readonly doc: SpriteDocument;
}

/** IndexedDB에 저장 항목 하나('current')만 둔다. 버퍼는 구조화 복제로 그대로 저장한다 */
export interface AutosaveStore {
  save(doc: SpriteDocument): Promise<Result<void>>;
  /** 저장된 문서가 validateDocument를 통과하지 못하면 'parse-error' */
  loadLatest(): Promise<Result<AutosaveRecord | null>>;
  clear(): Promise<void>;
}

export interface AutosaveModule {
  createAutosave(databaseName?: string): AutosaveStore;
}

/* =========================================================================
 * 12. 단축키
 * ========================================================================= */

/**
 * 키를 한 번 누를 때 실행하는 단축키(src/ui/shortcuts.ts).
 * 누르는 동안만 유지되는 임시 도구(Space = 손, Alt = 스포이트)는 InteractionController가 처리하고 여기에 넣지 않는다.
 */
export interface ShortcutBinding {
  /** 예: 'B', 'Shift+O', 'Mod+Z', 'Mod+Shift+Z', '[', 'ArrowLeft'. 'Mod'는 macOS에서 Cmd, 그 밖에서 Ctrl */
  readonly keys: string;
  /** 단축키 안내 대화상자에 보여 줄 한국어 설명 */
  readonly description: string;
  /** 기본 false. true면 입력 칸에 포커스가 있어도 실행한다(예: Mod+S) */
  readonly allowInInput?: boolean;
  run(store: EditorStore): void;
}

/**
 * 메뉴와 단축키가 함께 쓰는 편집 동작(src/ui/edit-actions.ts).
 * 모두 store를 받아 필요한 액션을 dispatch한다. 할 수 없는 상황(예: 클립보드가 비었음)이면 아무것도 하지 않는다.
 */
export interface EditActionsModule {
  undo(store: EditorStore): void;
  redo(store: EditorStore): void;
  /** 선택 영역이 없으면 현재 셀 전체를 복사한다 */
  copy(store: EditorStore): void;
  cut(store: EditorStore): void;
  /** 복사한 위치에 붙여넣고 붙여넣은 영역을 선택한다 */
  paste(store: EditorStore): void;
  deleteSelection(store: EditorStore): void;
  selectAll(store: EditorStore): void;
  deselect(store: EditorStore): void;
  /** 선택 영역이 있으면 그 영역, 없으면 현재 셀을 뒤집는다 */
  flip(store: EditorStore, axis: FlipAxis): void;
  /** 선택 영역(없으면 현재 셀 전체)을 dx, dy만큼 옮긴다 */
  nudge(store: EditorStore, dx: number, dy: number): void;
  /** 현재 프레임 바로 뒤에 프레임을 넣고 그 프레임으로 이동한다 */
  addFrame(store: EditorStore, mode: 'empty' | 'duplicate'): void;
  removeFrame(store: EditorStore): void;
  /** 처음과 끝을 이어서 이동한다 */
  gotoFrame(store: EditorStore, delta: number): void;
  /** viewportSize 가운데를 기준으로 확대·축소한다 */
  zoom(store: EditorStore, direction: 1 | -1): void;
  fitToScreen(store: EditorStore): void;
  /** zoom 1, 가운데 정렬 */
  actualSize(store: EditorStore): void;
  togglePixelGrid(store: EditorStore): void;
  toggleOnionSkin(store: EditorStore): void;
  togglePlayback(store: EditorStore): void;
  swapColors(store: EditorStore): void;
  adjustBrushSize(store: EditorStore, delta: number): void;
  /** 프로젝트 파일을 내려받고 doc/mark-saved를 dispatch한다 */
  saveProject(store: EditorStore): Promise<void>;
}

/* =========================================================================
 * 13. 한도, 기본값, 테스트 ID
 * ========================================================================= */

export const LIMITS = {
  minCanvasSize: 1,
  maxCanvasSize: 512,
  maxLayers: 32,
  maxFrames: 256,
  maxTags: 64,
  minFrameDurationMs: 10,
  maxFrameDurationMs: 10_000,
  maxBrushSize: 8,
  maxPaletteColors: 256,
  maxExportScale: 32,
  /** 내보내는 이미지 한 장의 최대 픽셀 수(4096 × 4096). Safari 캔버스 한도에 맞춘다 */
  maxExportPixels: 16_777_216,
  historyMaxEntries: 200,
  historyMaxBytes: 64 * 1024 * 1024,
  autosaveDebounceMs: 3_000,
  minZoomForPixelGrid: 8,
  maxToasts: 3,
} as const;

export const ZOOM_LEVELS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64] as const;

export const DEFAULTS = {
  spriteWidth: 32,
  spriteHeight: 32,
  frameDurationMs: 100,
  /** 참고 이미지의 검은 옷 색 */
  primaryColor: 0x0a0a0bff,
  /** 참고 이미지의 흰 머리 색 */
  secondaryColor: 0xfefefeff,
  /** 참고 게임 화면의 가장 어두운 배경색 */
  previewBackground: 0x091a20ff,
  onionOpacity: 0.35,
  onionTintBefore: 0xff4060ff,
  onionTintAfter: 0x40c0ffff,
  tagColor: 0x20fcf4ff,
  outlineColor: 0x20fcf4ff,
} as const;

/**
 * E2E 테스트가 요소를 찾을 때 쓰는 data-testid 값. UI 담당은 이 값을 그대로 붙인다.
 */
export const TEST_IDS = {
  canvas: 'canvas-view',
  tool: (id: ToolId) => `tool-${id}`,
  brushSize: 'option-brush-size',
  pixelPerfect: 'option-pixel-perfect',
  mirrorHorizontal: 'option-mirror-h',
  mirrorVertical: 'option-mirror-v',
  fillMode: 'option-fill-mode',
  shapeFilled: 'option-shape-filled',
  primaryColor: 'color-primary',
  secondaryColor: 'color-secondary',
  hexInput: 'color-hex-input',
  paletteSwatch: (index: number) => `palette-swatch-${index}`,
  paletteAdd: 'palette-add',
  layerRow: (index: number) => `layer-row-${index}`,
  layerAdd: 'layer-add',
  layerRemove: 'layer-remove',
  layerVisible: (index: number) => `layer-visible-${index}`,
  layerLock: (index: number) => `layer-lock-${index}`,
  frameCell: (index: number) => `frame-cell-${index}`,
  frameAdd: 'frame-add',
  frameDuplicate: 'frame-duplicate',
  frameRemove: 'frame-remove',
  frameDuration: 'frame-duration-input',
  playToggle: 'play-toggle',
  onionToggle: 'onion-toggle',
  tagRow: (index: number) => `tag-${index}`,
  previewCanvas: 'preview-canvas',
  previewBackground: 'preview-background',
  menu: (name: 'file' | 'edit' | 'sprite' | 'view' | 'help') => `menu-${name}`,
  menuItem: (id: string) => `menu-item-${id}`,
  dialog: (id: DialogId) => `dialog-${id}`,
  dialogConfirm: 'dialog-confirm',
  dialogCancel: 'dialog-cancel',
  statusCoords: 'status-coords',
  statusZoom: 'status-zoom',
  statusSaved: 'status-saved',
  toast: 'toast',
} as const;

/* =========================================================================
 * 14. E2E 테스트용 디버그 연결
 * ========================================================================= */

/** 개발·테스트 빌드에서만 window.__PIXEL_EDITOR__에 붙인다. 운영 빌드에는 넣지 않는다 */
export interface DebugHandle {
  getState(): EditorState;
  dispatch(action: EditorAction): void;
  /** 셀 하나의 픽셀 값을 '#rrggbbaa'로 */
  celPixelHex(target: CelTarget, point: Point): string;
  /** 합성 결과의 픽셀 값을 '#rrggbbaa'로 */
  compositePixelHex(frameIndex: number, point: Point): string;
  getRenderStats(): RenderStats;
}

declare global {
  interface Window {
    __PIXEL_EDITOR__?: DebugHandle;
  }
}
