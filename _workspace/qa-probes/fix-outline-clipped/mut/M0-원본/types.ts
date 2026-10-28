// core 계약 파일: 문서 모델, 셀 버퍼, 히스토리, 편집 상태, 액션, core 구현 파일의 API 형태.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 두고 구현은 넣지 않는다.
//
// 내보내기 규칙: 각 구현 파일은 아래 `XxxApi` 인터페이스 타입의 상수 하나를 내보낸다.
//   src/core/color.ts     → export const colorApi: ColorApi
//   src/core/buffer.ts    → export const bufferApi: BufferApi
//   src/core/history.ts   → export const historyApi: HistoryApi
//   src/core/document.ts  → export const documentApi: DocumentApi
//   src/core/composite.ts → export const compositeApi: CompositeApi
//   src/core/raster.ts    → export const rasterApi: RasterApi
//   src/core/fill.ts      → export const fillApi: FillApi
//   src/core/outline.ts   → export const outlineApi: OutlineApi
//   src/core/commands.ts  → export const commandsApi: CommandsApi
//   src/core/store.ts     → export const storeApi: StoreApi
//   src/core/actions.ts   → export const actionsApi: ActionsApi
// 다른 모듈은 이 상수만 가져다 쓴다. 인터페이스에 없는 함수를 다른 모듈이 가져다 쓰지 않는다.

// ─────────────────────────────────────────────────────────────
// 1. 기본 값 타입
// ─────────────────────────────────────────────────────────────

/** premultiply하지 않은 0~255 정수 RGBA. 색 비교는 네 값이 모두 같은지로 한다 */
export interface RGBA {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** 소문자 `#rrggbb`(알파 255) 또는 `#rrggbbaa`. colorApi.toHex의 출력 형식 */
export type HexColor = `#${string}`;

/** 화소 좌표. 항상 정수 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 정수 사각형. 비어 있지 않은 사각형은 w >= 1, h >= 1. 빈 결과는 Rect 대신 null로 나타낸다 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** 완전 투명. 지우개가 칠하는 색, 범위 밖 화소를 읽은 결과 */
export const TRANSPARENT: RGBA = { r: 0, g: 0, b: 0, a: 0 };

/**
 * 셀 화소 버퍼. data 길이는 width*height*4, 행 우선, 화소 순서 R,G,B,A.
 * 화소 (x, y)의 시작 위치는 (y*width + x)*4.
 */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * 셀: 레이어 하나와 프레임 하나가 만나는 칸의 RGBA 화소 데이터(용어표의 `Cel`).
 * 형식은 PixelBuffer와 같다. 합성 결과·내보내기 확대 결과처럼 셀이 아닌 버퍼는 PixelBuffer로 부른다
 */
export type Cel = PixelBuffer;

// ─────────────────────────────────────────────────────────────
// 2. 문서 모델
// ─────────────────────────────────────────────────────────────

export type LayerId = string;
export type FrameId = string;

export interface Layer {
  /** 문서 안에서 고유. 'l1', 'l2' 형식(documentApi.uniqueId) */
  readonly id: LayerId;
  name: string;
  visible: boolean;
  /** 0~1. 합성할 때 셀 알파에 곱한다 */
  opacity: number;
  /** 프레임 id → 셀. 불변 조건: 문서의 모든 프레임에 대해 width×height 셀이 있다(빈 셀도 투명 버퍼) */
  readonly cels: Map<FrameId, Cel>;
}

export interface Frame {
  /** 문서 안에서 고유. 'f1', 'f2' 형식 */
  readonly id: FrameId;
  /** 표시 시간(ms). 정수, FRAME_DURATION_MIN~FRAME_DURATION_MAX */
  duration: number;
}

export type TagDirection = 'forward' | 'reverse' | 'pingpong';

/** 이름 붙인 프레임 구간. MVP에서는 편집 UI가 없고 항상 빈 배열이다(다음 단계 기능) */
export interface Tag {
  name: string;
  from: number;
  to: number;
  direction: TagDirection;
}

/**
 * 문서: 크기, 팔레트, 레이어, 프레임, 셀, 태그를 모두 담은 작업 단위.
 * 용어표의 `Document`에 해당한다. DOM 전역 타입 `Document`와 이름이 겹치지 않도록 PixelDocument로 부른다.
 */
export interface PixelDocument {
  name: string;
  readonly width: number;
  readonly height: number;
  palette: RGBA[];
  /** 0번이 맨 아래 레이어 */
  layers: Layer[];
  /** 배열 순서가 재생 순서 */
  frames: Frame[];
  tags: Tag[];
}

export const DOC_SIZE_MIN = 1;
export const DOC_SIZE_MAX = 512;
export const DOC_SIZE_PRESETS: readonly number[] = [16, 24, 32, 48, 64];
export const DEFAULT_DOC_SIZE = 32;
export const DEFAULT_DOC_NAME = 'sprite';
export const FRAME_DURATION_MIN = 10;
export const FRAME_DURATION_MAX = 65535;
export const FRAME_DURATION_DEFAULT = 100;

/**
 * 새 문서의 기본 팔레트: 참고 화풍(314x680bb.webp, 400x400bb-75.webp)에서 측정한 색 15개.
 * 순서: 검정 외곽선, 남색 그림자 2단, 흰 머리 3단, 피부 2단, 네온 시안, 마젠타, 보라 배경, 노란 잔상 2단, 배경 청록 2단
 */
export const DEFAULT_PALETTE: readonly RGBA[] = [
  { r: 0x08, g: 0x08, b: 0x08, a: 255 }, // #080808
  { r: 0x18, g: 0x18, b: 0x28, a: 255 }, // #181828
  { r: 0x28, g: 0x28, b: 0x38, a: 255 }, // #282838
  { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 }, // #f8f8f8
  { r: 0xe8, g: 0xe8, b: 0xf8, a: 255 }, // #e8e8f8
  { r: 0xc8, g: 0xc8, b: 0xd8, a: 255 }, // #c8c8d8
  { r: 0xf8, g: 0xe8, b: 0xc8, a: 255 }, // #f8e8c8
  { r: 0xf8, g: 0xb8, b: 0x98, a: 255 }, // #f8b898
  { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }, // #08f8f8
  { r: 0xc8, g: 0x08, b: 0xf8, a: 255 }, // #c808f8
  { r: 0xb8, g: 0x08, b: 0xe8, a: 255 }, // #b808e8
  { r: 0xf8, g: 0xd8, b: 0x08, a: 255 }, // #f8d808
  { r: 0xf8, g: 0xf8, b: 0xb8, a: 255 }, // #f8f8b8
  { r: 0x08, g: 0x18, b: 0x18, a: 255 }, // #081818
  { r: 0x18, g: 0x28, b: 0x38, a: 255 }, // #182838
];

export const DEFAULT_PRIMARY: RGBA = { r: 0x08, g: 0x08, b: 0x08, a: 255 }; // #080808
export const DEFAULT_SECONDARY: RGBA = { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 }; // #f8f8f8

// ─────────────────────────────────────────────────────────────
// 3. 문서 변경, 명령, 히스토리
// ─────────────────────────────────────────────────────────────

/**
 * 무엇이 바뀌었는지. 렌더러·패널이 다시 그릴 범위를 정하는 데 쓴다.
 * - pixels: 셀 화소  - layers: 레이어 추가·삭제·순서·속성  - frames: 프레임 추가·삭제·순서·시간
 * - palette: 팔레트  - meta: 문서 이름  - replace: 문서 자체가 새 문서로 바뀜(새 문서·열기·복원)
 */
export type DocChangeKind = 'pixels' | 'layers' | 'frames' | 'palette' | 'meta' | 'replace';

export interface CelRegion {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
  readonly rect: Rect;
}

export interface DocChange {
  readonly kinds: readonly DocChangeKind[];
  /** kinds에 'pixels'가 있을 때 바뀐 셀과 영역. 알 수 없으면 생략한다(전체 다시 그리기) */
  readonly regions?: readonly CelRegion[];
}

/**
 * 히스토리에 쌓이는 변경 단위. 만든 시점의 문서 상태를 기준으로 필요한 값을 붙잡아 둔다.
 * apply와 revert를 번갈아 여러 번 불러도 같은 결과가 나와야 한다(실행 취소·다시 실행 반복).
 */
export interface Command {
  readonly label: string;
  apply(doc: PixelDocument): void;
  revert(doc: PixelDocument): void;
  readonly change: DocChange;
}

/** 히스토리 알림의 원인. execute: 명령 실행, commit: 트랜잭션 확정, undo, redo */
export type HistorySource = 'execute' | 'commit' | 'undo' | 'redo';
export type HistoryListener = (change: DocChange, source: HistorySource) => void;

/**
 * 문서 하나의 실행 취소 기록.
 * 규칙:
 * - execute·push(commit 포함)는 다시 실행 목록을 비운다.
 * - 기록 수가 limit를 넘으면 가장 오래된 기록부터 버린다.
 * - 활성 트랜잭션이 있는 상태에서 execute·undo·redo·beginTransaction을 부르면 먼저 그 트랜잭션을 cancel한다.
 * - 알림은 execute(source 'execute'), commit('commit'), undo('undo'), redo('redo') 뒤에 한 번씩 보낸다.
 *   트랜잭션 진행 중 화소 변경은 알리지 않는다(EditorStore.notifyLivePixels가 맡는다).
 */
export interface History {
  readonly doc: PixelDocument;
  readonly limit: number;
  /** cmd.apply(doc) 후 기록한다 */
  execute(cmd: Command): void;
  /** 이미 문서에 적용된 명령을 기록만 한다. 알림 source는 생략 시 'commit' */
  push(cmd: Command, source?: HistorySource): void;
  /**
   * 되돌릴 기록이 없으면 false.
   * 활성 트랜잭션은 기록이 없어도 먼저 cancel한다. 이 cancel은 알림을 보내지 않으므로(false를 돌려줄 때도 마찬가지)
   * 화면을 다시 그려야 하는 호출 쪽이 알린다. actionsApi는 edit.undo·edit.redo 처리 전에 획을 취소하고
   * EditorStore.notifyLivePixels를 부른다(ENDS_STROKE). 도구 테스트처럼 history.undo를 직접 부르는 쪽은 알림이 없다는 점을 안다
   */
  undo(): boolean;
  /** 다시 실행할 기록이 없으면 false. 활성 트랜잭션 처리는 undo와 같다 */
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  undoDepth(): number;
  redoDepth(): number;
  clear(): void;
  /** 획 하나(포인터 누름~뗌) 또는 여러 셀을 한 번에 바꾸는 작업의 시작 */
  beginTransaction(label: string): Transaction;
  activeTransaction(): Transaction | null;
  /** 구독 해제 함수를 돌려준다 */
  onChange(listener: HistoryListener): () => void;
}

/**
 * 셀 화소 변경 묶음. 처음 접근한 셀마다 스냅샷을 뜨고, 실제 셀 버퍼를 직접 고치게 한다.
 * commit하면 스냅샷과 현재 버퍼를 비교해 바뀐 영역만 담은 명령 하나를 히스토리에 push한다(source 'commit').
 * 획(용어표의 `Stroke`, 포인터를 누른 때부터 뗄 때까지 도구가 만든 변경 묶음)은 도구가 연 트랜잭션 하나다.
 * 외곽선 범위 적용, 선택 영역 지우기처럼 도구가 아닌 작업도 트랜잭션을 쓴다.
 */
export interface Transaction {
  readonly label: string;
  /** commit·cancel 전이면 true. 히스토리가 밖에서 취소했으면 false */
  isActive(): boolean;
  /** 고칠 수 있는 실제 셀. 처음 부를 때 스냅샷을 뜬다. 비활성이면 Error를 던진다 */
  cel(layerId: LayerId, frameId: FrameId): Cel;
  /**
   * cel()을 처음 부른 시점의 사본. 아직 cel()을 부르지 않은 셀이면 지금 사본을 떠 둔다.
   * 트랜잭션이 보관한 객체를 복사하지 않고 그대로 돌려주므로 읽기 전용이다. 돌려받은 버퍼를 고치면
   * 이후 restore·cancel·commit 결과가 틀어진다(펜의 rasterApi.restore, 이동 도구의 bufferApi.crop처럼 읽기만 한다)
   */
  snapshot(layerId: LayerId, frameId: FrameId): PixelBuffer;
  /** 손댄 모든 셀을 스냅샷으로 되돌린다. 트랜잭션은 계속 활성이다(도형 미리보기용) */
  restore(): void;
  /** 바뀐 화소가 없으면 아무것도 기록하지 않고 null을 돌려준다 */
  commit(): Command | null;
  /** 손댄 셀을 스냅샷으로 되돌리고 기록 없이 끝낸다 */
  cancel(): void;
}

export const HISTORY_LIMIT = 200;

// ─────────────────────────────────────────────────────────────
// 4. 편집 상태
// ─────────────────────────────────────────────────────────────

export type ToolId = 'pen' | 'eraser' | 'fill' | 'line' | 'rect' | 'ellipse' | 'eyedropper' | 'select' | 'move';

/** 툴바 표시 순서 */
export const TOOL_IDS: readonly ToolId[] = ['pen', 'eraser', 'fill', 'eyedropper', 'line', 'rect', 'ellipse', 'select', 'move'];

/** 화면 표시 이름과 단축키 안내(툴바 title, 상태 표시줄). 실제 키 처리는 ui/types.ts의 DEFAULT_KEYMAP */
export const TOOL_INFO: Readonly<Record<ToolId, { readonly label: string; readonly key: string }>> = {
  pen: { label: '펜', key: 'B' },
  eraser: { label: '지우개', key: 'E' },
  fill: { label: '채우기', key: 'G' },
  eyedropper: { label: '스포이트', key: 'I' },
  line: { label: '직선', key: 'L' },
  rect: { label: '사각형', key: 'U' },
  ellipse: { label: '타원', key: 'Shift+U' },
  select: { label: '사각 선택', key: 'M' },
  move: { label: '이동', key: 'V' },
};

export type BrushSize = 1 | 2 | 3 | 4;
export const BRUSH_SIZES: readonly BrushSize[] = [1, 2, 3, 4];
export type FillMode = 'contiguous' | 'global';

export interface ToolOptions {
  readonly brushSize: BrushSize;
  /** 펜 L자 모서리 제거. brushSize가 1일 때만 적용 */
  readonly pixelPerfect: boolean;
  readonly fillMode: FillMode;
  /** 사각형·타원 채우기 */
  readonly shapeFilled: boolean;
  /** 좌우 대칭 그리기 */
  readonly symmetry: boolean;
  /** 대칭 축 위치의 두 배 값(x' = axis2 - x). null이면 doc.width - 1(가운데) */
  readonly symmetryAxis2: number | null;
}

/** 화면 확대 단계. 값은 문서 화소 하나가 차지하는 "장치 화소" 수(정수) */
export const ZOOM_LEVELS: readonly number[] = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
/** 이 배율 이상에서만 격자를 그린다 */
export const GRID_MIN_ZOOM = 4;

/**
 * 화면 보기 상태.
 * zoom은 ZOOM_LEVELS의 값(장치 화소/문서 화소). panX·panY는 장치 화소 단위 정수 이동량이다.
 * 문서 왼쪽 위의 장치 좌표: originX = floor((deviceWidth - width*zoom)/2) + panX (Y도 같다).
 * 가운데 기준 확대: zoom이 z에서 z'로 바뀌면 pan' = round(pan * z'/z).
 */
export interface ViewState {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
  readonly showGrid: boolean;
}

export interface OnionSkinSettings {
  readonly enabled: boolean;
  /** 이전 프레임 수 0~3 */
  readonly before: number;
  /** 다음 프레임 수 0~3 */
  readonly after: number;
  /** 가장 가까운 프레임의 불투명도 0~1. k번째 프레임은 opacity/k */
  readonly opacity: number;
}

export type PreviewBackground = { readonly kind: 'checker' } | { readonly kind: 'color'; readonly color: RGBA };
export type PreviewScale = 1 | 2 | 4;
export const PREVIEW_SCALES: readonly PreviewScale[] = [1, 2, 4];

export interface PreviewSettings {
  /** 재생 중이면 미리보기 패널이 프레임 시간대로 반복 재생한다. 편집 화면의 activeFrame은 바꾸지 않는다 */
  readonly playing: boolean;
  readonly background: PreviewBackground;
  /**
   * 미리보기 배율. 미리보기 캔버스 크기(canvas.width·height)는 문서 크기 × scale이다.
   * 캔버스 CSS 크기는 캔버스 크기 × r ÷ devicePixelRatio(px)이고 r = max(1, round(devicePixelRatio))다.
   * 그러면 캔버스 화소 하나가 r개 장치 화소(정수)로 그려져, devicePixelRatio가 1.25·1.5처럼 정수가 아닌 화면에서도
   * 화소 폭이 고르다(dpr 1·2에서는 CSS 크기가 캔버스 크기와 같다)
   */
  readonly scale: PreviewScale;
}

export type OutlinePlacement = 'outside' | 'inside';
export type Neighborhood = 4 | 8;

export interface OutlineSettings {
  readonly placement: OutlinePlacement;
  readonly neighbors: Neighborhood;
  readonly color: RGBA;
}

export interface ColorReplaceSettings {
  readonly from: RGBA;
  readonly to: RGBA;
}

/**
 * 외곽선·색 교체를 적용할 셀 범위.
 * cel: 현재 레이어×현재 프레임, layer: 현재 레이어×모든 프레임, frame: 모든 레이어×현재 프레임, all: 모든 셀
 */
export type EffectScope = 'cel' | 'layer' | 'frame' | 'all';

export interface EffectSettings {
  readonly outline: OutlineSettings;
  readonly replace: ColorReplaceSettings;
  readonly scope: EffectScope;
}

export type NoticeLevel = 'info' | 'warn' | 'error';

/** 상태 표시줄에 보이는 최근 알림. seq는 알림마다 1씩 늘어 같은 문구가 반복돼도 새 알림으로 구분된다 */
export interface Notice {
  readonly level: NoticeLevel;
  readonly text: string;
  readonly seq: number;
}

/**
 * 편집기 전체 상태. 문서(doc)는 같은 객체를 명령이 직접 고치고, 나머지 값은 바뀔 때마다 새 객체로 바꾼다.
 * 불변 조건(EditorStore가 지킨다): activeFrame은 0~frames.length-1, activeLayerId는 있는 레이어,
 * selection은 문서 안으로 잘린 사각형이거나 null.
 */
export interface EditorState {
  readonly doc: PixelDocument;
  readonly tool: ToolId;
  readonly toolOptions: ToolOptions;
  readonly primary: RGBA;
  readonly secondary: RGBA;
  readonly activeLayerId: LayerId;
  readonly activeFrame: number;
  readonly selection: Rect | null;
  readonly view: ViewState;
  readonly onion: OnionSkinSettings;
  readonly preview: PreviewSettings;
  readonly effects: EffectSettings;
  /** 캔버스 위 포인터가 가리키는 화소(캔버스 밖이면 문서 범위 밖 좌표일 수 있다). 포인터가 캔버스를 벗어나면 null */
  readonly hover: Point | null;
  readonly notice: Notice | null;
  /** 마지막 저장(또는 새 문서·열기) 뒤 문서가 바뀌었으면 true */
  readonly dirty: boolean;
  /** 문서가 바뀔 때마다 1씩 늘어난다(히스토리 알림, 문서 교체). 자동 저장·디버그 확인용 */
  readonly revision: number;
}

export const DEFAULT_TOOL_OPTIONS: ToolOptions = {
  brushSize: 1,
  pixelPerfect: true,
  fillMode: 'contiguous',
  shapeFilled: false,
  symmetry: false,
  symmetryAxis2: null,
};

export const DEFAULT_VIEW: ViewState = { zoom: 8, panX: 0, panY: 0, showGrid: true };
export const DEFAULT_ONION: OnionSkinSettings = { enabled: false, before: 1, after: 1, opacity: 0.35 };
export const DEFAULT_PREVIEW: PreviewSettings = { playing: false, background: { kind: 'checker' }, scale: 2 };
export const DEFAULT_EFFECTS: EffectSettings = {
  outline: { placement: 'outside', neighbors: 4, color: { r: 0x08, g: 0x08, b: 0x08, a: 255 } },
  replace: { from: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }, to: { r: 0xc8, g: 0x08, b: 0xf8, a: 255 } },
  scope: 'cel',
};

/** 문서·dirty·revision을 뺀 편집 상태 일부. EditorStore.set이 받는다 */
export type EditorStatePatch = Partial<Omit<EditorState, 'doc' | 'dirty' | 'revision'>>;

export interface StoreChange {
  /**
   * 바뀐 상태 키. set·markDirty·markSaved 알림에는 값이 실제로 바뀐 키만 넣는다.
   * 문서 변경 알림(히스토리 알림, replaceDocument)에는 dirty 값이 이미 같아도 'doc'·'revision'·'dirty'를 항상 넣는다.
   * 그래서 keys.has('dirty')는 "저장 상태가 바뀌었을 수 있다"는 뜻이다. 저장 상태 자체는 state.dirty 값으로 판단한다.
   * live 알림(notifyLivePixels)은 {'doc'}만 넣는다
   */
  readonly keys: ReadonlySet<keyof EditorState>;
  /** 문서 변경 내용. 문서가 바뀌지 않았으면 null */
  readonly doc: DocChange | null;
  /** 트랜잭션 진행 중 화소 알림(notifyLivePixels)이면 true. 이때 revision은 그대로다 */
  readonly live: boolean;
}

export type StoreListener = (change: StoreChange) => void;

/**
 * 편집 상태 저장소. 문서 변경은 history를 통해서만 하고, 저장소는 히스토리 알림을 받아 상태를 갱신한다.
 */
export interface EditorStore {
  getState(): EditorState;
  /** 문서 밖 상태를 바꾼다. 값이 실제로 바뀐 키가 없으면 알리지 않는다. 불변 조건을 맞춘 뒤 알린다 */
  set(patch: EditorStatePatch): void;
  /** 현재 문서의 히스토리. replaceDocument 뒤에는 새 객체다(getter로 읽는다) */
  readonly history: History;
  /**
   * 새 문서·열기·복원. 히스토리를 새로 만들고, activeLayerId(맨 위 레이어)·activeFrame(0)·selection(null)·hover(null)을 초기화하고 dirty=false로 둔다.
   * 자동 저장 복원처럼 파일로 저장되지 않은 문서를 넣었으면 호출 쪽이 이어서 markDirty를 부른다
   */
  replaceDocument(doc: PixelDocument): void;
  /** 저장 직후 dirty=false. 이미 false면 알리지 않는다 */
  markSaved(): void;
  /**
   * 히스토리 기록 없이 문서를 "저장하지 않은 변경 있음"으로 표시한다(자동 저장 복원 직후).
   * dirty가 이미 true면 아무것도 하지 않는다. false면 dirty=true로 바꾸고 { keys: {'dirty'}, doc: null, live: false }로 한 번 알린다.
   * revision·히스토리(실행 취소 기록)·문서는 바꾸지 않는다. 그래서 자동 저장(revision 증가에만 반응)은 이 알림으로 쓰지 않는다
   */
  markDirty(): void;
  /** 트랜잭션 진행 중 셀을 직접 고친 뒤 렌더러·패널에 알린다. keys={'doc'}, doc.kinds=['pixels'], live=true */
  notifyLivePixels(): void;
  /** 구독 순서대로 부른다. 구독 해제 함수를 돌려준다 */
  subscribe(listener: StoreListener): () => void;
}

// ─────────────────────────────────────────────────────────────
// 5. 액션
// ─────────────────────────────────────────────────────────────

export interface NewDocumentOptions {
  readonly width: number;
  readonly height: number;
  readonly name?: string;
  /** 생략하면 DEFAULT_PALETTE */
  readonly palette?: readonly RGBA[];
}

export interface LayerPropsPatch {
  readonly name?: string;
  readonly visible?: boolean;
  readonly opacity?: number;
}

/**
 * core가 처리하는 액션(actionsApi.apply). UI 버튼, 단축키, 도구, 디버그 훅이 모두 이 형태로 요청한다.
 * 선택 사항 필드를 생략하면 현재 활성 레이어·프레임을 대상으로 한다.
 */
export type CoreAction =
  | { readonly type: 'tool.select'; readonly tool: ToolId }
  | { readonly type: 'toolOptions.set'; readonly patch: Partial<ToolOptions> }
  | { readonly type: 'color.setPrimary'; readonly color: RGBA }
  | { readonly type: 'color.setSecondary'; readonly color: RGBA }
  | { readonly type: 'color.swap' }
  | { readonly type: 'edit.undo' }
  | { readonly type: 'edit.redo' }
  | { readonly type: 'selection.set'; readonly rect: Rect | null }
  | { readonly type: 'selection.selectAll' }
  | { readonly type: 'selection.clear' }
  | { readonly type: 'selection.delete' }
  | { readonly type: 'document.new'; readonly options: NewDocumentOptions }
  | { readonly type: 'document.replace'; readonly doc: PixelDocument }
  | { readonly type: 'document.rename'; readonly name: string }
  | { readonly type: 'layer.add' }
  | { readonly type: 'layer.remove'; readonly layerId?: LayerId }
  | { readonly type: 'layer.move'; readonly layerId: LayerId; readonly toIndex: number }
  | { readonly type: 'layer.select'; readonly layerId: LayerId }
  | { readonly type: 'layer.setProps'; readonly layerId?: LayerId; readonly props: LayerPropsPatch }
  | { readonly type: 'frame.add' }
  | { readonly type: 'frame.duplicate' }
  | { readonly type: 'frame.remove'; readonly index?: number }
  | { readonly type: 'frame.move'; readonly from: number; readonly to: number }
  | { readonly type: 'frame.select'; readonly index: number }
  | { readonly type: 'frame.prev' }
  | { readonly type: 'frame.next' }
  | { readonly type: 'frame.setDuration'; readonly index?: number; readonly ms: number }
  | { readonly type: 'palette.add'; readonly color: RGBA }
  | { readonly type: 'palette.remove'; readonly index: number }
  | { readonly type: 'palette.move'; readonly from: number; readonly to: number }
  | { readonly type: 'palette.update'; readonly index: number; readonly color: RGBA }
  | { readonly type: 'palette.set'; readonly colors: readonly RGBA[] }
  | { readonly type: 'view.set'; readonly patch: Partial<ViewState> }
  | { readonly type: 'view.zoomIn' }
  | { readonly type: 'view.zoomOut' }
  | { readonly type: 'view.toggleGrid' }
  | { readonly type: 'hover.set'; readonly point: Point | null }
  | { readonly type: 'onion.toggle' }
  | { readonly type: 'onion.set'; readonly patch: Partial<OnionSkinSettings> }
  | { readonly type: 'preview.togglePlay' }
  | { readonly type: 'preview.set'; readonly patch: Partial<PreviewSettings> }
  | { readonly type: 'effects.set'; readonly patch: Partial<EffectSettings> }
  | { readonly type: 'outline.apply'; readonly options?: Partial<OutlineSettings>; readonly scope?: EffectScope }
  | { readonly type: 'colorReplace.apply'; readonly from?: RGBA; readonly to?: RGBA; readonly scope?: EffectScope }
  | { readonly type: 'notice.show'; readonly level: NoticeLevel; readonly text: string }
  | { readonly type: 'notice.clear' };

export type PaletteFormat = 'hex' | 'gpl';

/**
 * 파일·대화상자가 필요한 액션. 브라우저 API를 쓰므로 core가 아니라 src/app/file-actions.ts가 처리한다.
 * 디버그 훅에서 실행하면 파일 선택 창이 열리므로 UX 자동화에서는 디버그 훅의 save·load·export 함수를 쓴다.
 */
export type FileAction =
  | { readonly type: 'file.new' }
  | { readonly type: 'file.open' }
  | { readonly type: 'file.save' }
  | { readonly type: 'file.exportPng' }
  | { readonly type: 'file.exportSheet' }
  | { readonly type: 'palette.import' }
  | { readonly type: 'palette.export'; readonly format: PaletteFormat }
  | { readonly type: 'autosave.restore' }
  | { readonly type: 'autosave.discard' };

export type Action = CoreAction | FileAction;
export type ActionType = Action['type'];

/** 디스패처가 FileAction으로 보내야 하는 type 목록 */
export const FILE_ACTION_TYPES: readonly FileAction['type'][] = [
  'file.new',
  'file.open',
  'file.save',
  'file.exportPng',
  'file.exportSheet',
  'palette.import',
  'palette.export',
  'autosave.restore',
  'autosave.discard',
];

/** ok는 "요청한 상태가 되었는가". 이미 그 상태여서 할 일이 없었으면 ok=true와 message */
export interface ActionResult {
  readonly ok: boolean;
  readonly message?: string;
}

// ─────────────────────────────────────────────────────────────
// 6. core 구현 파일의 API
// ─────────────────────────────────────────────────────────────

/** src/core/color.ts */
export interface ColorApi {
  /** '#RGB', '#RRGGBB', '#RRGGBBAA'(대소문자 무관, 앞뒤 공백 허용). 그 밖은 null. '#'이 없으면 null */
  parseHex(text: string): RGBA | null;
  /** a=255면 소문자 '#rrggbb', 아니면 '#rrggbbaa' */
  toHex(c: RGBA): HexColor;
  /** r,g,b,a 네 값이 모두 같으면 true */
  equals(a: RGBA, b: RGBA): boolean;
}

export type PasteMode = 'replace' | 'opaque-only';

/** src/core/buffer.ts */
export interface BufferApi {
  /** 모두 0(투명)인 버퍼 */
  create(width: number, height: number): PixelBuffer;
  clone(src: PixelBuffer): PixelBuffer;
  /** 범위 밖이면 TRANSPARENT와 같은 값 */
  get(buf: PixelBuffer, x: number, y: number): RGBA;
  /** 범위 밖이면 아무것도 하지 않고 false */
  set(buf: PixelBuffer, x: number, y: number, c: RGBA): boolean;
  /** 크기와 모든 바이트가 같으면 true */
  equals(a: PixelBuffer, b: PixelBuffer): boolean;
  /** FNV-1a 32비트(width·height를 각각 4바이트 리틀 엔디언으로 먼저 넣고 data 전체). 소문자 16진수 8자리 */
  hash(buf: PixelBuffer): string;
  /** 모든 알파가 0이면 true */
  isEmpty(buf: PixelBuffer): boolean;
  /** rect 크기의 새 버퍼. 원본 범위 밖 부분은 투명 */
  crop(buf: PixelBuffer, rect: Rect): PixelBuffer;
  /**
   * src를 dst의 (x, y)에 복사한다. replace는 모든 화소, opaque-only는 src 알파가 0보다 큰 화소만 덮어쓴다(섞지 않는다).
   * 캔버스로 잘린 대상 영역을 돌려준다. 완전히 밖이면 null
   */
  paste(dst: PixelBuffer, src: PixelBuffer, x: number, y: number, mode: PasteMode): Rect | null;
  /** rect 안을 투명으로 만든다. 잘린 영역을 돌려준다. 완전히 밖이면 null */
  clearRect(buf: PixelBuffer, rect: Rect): Rect | null;
  /** 두 버퍼에서 값이 다른 화소의 경계 사각형. 같으면 null. 크기가 다르면 Error */
  diffRect(a: PixelBuffer, b: PixelBuffer): Rect | null;
  unionRect(a: Rect | null, b: Rect | null): Rect | null;
  /** (0,0,width,height) 안으로 자른다. 겹치지 않으면 null */
  clipRect(rect: Rect, width: number, height: number): Rect | null;
  /** 결과 (X,Y) = 원본 (floor(X/s), floor(Y/s)). s가 1 이상의 정수가 아니면 RangeError */
  scaleNearest(buf: PixelBuffer, scale: number): PixelBuffer;
}

/** src/core/history.ts */
export interface HistoryApi {
  /** limit 기본값 HISTORY_LIMIT */
  create(doc: PixelDocument, limit?: number): History;
}

/** src/core/document.ts */
export interface DocumentApi {
  /**
   * 새 문서: 레이어 1개(id 'l1', 이름 '레이어 1', visible, opacity 1), 프레임 1개(id 'f1', FRAME_DURATION_DEFAULT),
   * 투명 셀, 태그 없음. name 기본 DEFAULT_DOC_NAME, palette 기본 DEFAULT_PALETTE 사본.
   * width·height가 DOC_SIZE_MIN~DOC_SIZE_MAX 정수가 아니면 RangeError
   */
  create(opts: NewDocumentOptions): PixelDocument;
  findLayer(doc: PixelDocument, layerId: LayerId): Layer | undefined;
  /** 없으면 -1 */
  layerIndex(doc: PixelDocument, layerId: LayerId): number;
  /** 없으면 -1 */
  frameIndex(doc: PixelDocument, frameId: FrameId): number;
  /** 없으면 Error */
  getCel(doc: PixelDocument, layerId: LayerId, frameId: FrameId): Cel;
  /** 인덱스로 찾는다. 범위 밖이면 Error */
  celAt(doc: PixelDocument, layerIndex: number, frameIndex: number): Cel;
  /** `${prefix}${n}` 중 쓰이지 않은 가장 작은 n(1부터) */
  uniqueId(doc: PixelDocument, prefix: 'l' | 'f'): string;
  /** 문서에 넣지 않은 새 레이어. 모든 프레임에 투명 셀을 만든다. id는 uniqueId(doc, 'l') */
  makeLayer(doc: PixelDocument, name: string): Layer;
  /** 셀 버퍼까지 복사한 깊은 사본 */
  clone(doc: PixelDocument): PixelDocument;
  /**
   * 불변 조건 위반 목록. 위반마다 한국어 문장 하나. 문제가 없으면 [].
   * 검사 규칙: 레이어·프레임 0개, 레이어·프레임 id 중복, 셀 누락, 셀 크기 불일치, 셀 data 길이(width×height×4) 불일치,
   * 두 셀이 같은 data 버퍼를 함께 씀(셀마다 별도 버퍼여야 한다), 문서에 없는 프레임의 셀이 cels Map에 남음,
   * 프레임 시간 범위(FRAME_DURATION_MIN~MAX 정수), 레이어 불투명도 범위(0~1), 팔레트 채널이 0~255 정수가 아님,
   * 태그 구간이 프레임 범위를 벗어남.
   * 그래서 문서를 직접 조립하는 쪽(프로젝트 불러오기 등)은 빠진 셀을 셀마다 새 투명 버퍼로 채우고, 프레임이 없는 셀을 남기지 않는다
   */
  validate(doc: PixelDocument): string[];
}

/** src/core/composite.ts */
export interface CompositeApi {
  /** 보이는 레이어를 아래부터 source-over로 합성한 새 버퍼. 셀은 바꾸지 않는다 */
  compositeFrame(doc: PixelDocument, frameIndex: number): PixelBuffer;
  /**
   * dst 위에 src를 opacity로 합성한다(premultiply 없음, 결과는 Math.round).
   * srcA = a/255 × opacity, outA = srcA + dstA×(1-srcA), outRGB = (srcRGB×srcA + dstRGB×dstA×(1-srcA)) / outA, outA가 0이면 (0,0,0,0)
   */
  blendOver(dst: PixelBuffer, src: PixelBuffer, opacity: number): void;
}

export interface PlotOptions {
  readonly brushSize: BrushSize;
  /** 대칭 축의 두 배 값. null이면 대칭 없음 */
  readonly mirrorAxis2: number | null;
  /** 이 사각형 밖은 칠하지 않는다(선택 영역). null이면 제한 없음 */
  readonly clip: Rect | null;
}

/**
 * 픽셀 퍼펙트 필터. 획의 화소를 순서대로 넣으면 칠할 화소와 되돌릴 화소를 알려 준다.
 * 사용법(펜·지우개, brushSize 1): add는 plot, remove는 restore(획 시작 스냅샷)로 처리하고, 둘 다 같은 PlotOptions를 쓴다.
 * 이 규칙대로 처리하면 획 결과는 언제나 points()를 같은 PlotOptions로 한 번에 plot한 결과와 같다(대칭·clip 포함)
 */
export interface PixelPerfectFilter {
  /**
   * 직전 점과 같으면 {add: null, remove: null}.
   * L자 모서리(직전 두 점 a, b와 새 점 c)가 생기면 b를 획에서 빼고, 새 점 c까지 넣은 뒤 남은 점에 b도, 그 대칭 점
   * (mirrorAxis2 - b.x, b.y)도 없을 때만 remove에 b를 넣는다. 둘 중 하나라도 남아 있으면 b 화소는 칠한 채로 남아야 하므로
   * remove는 null이다(대칭 restore는 b와 대칭 점을 함께 되돌리기 때문이다). mirrorAxis2가 null이면 b만 본다
   */
  push(p: Point): { readonly add: Point | null; readonly remove: Point | null };
  /** 지금까지 남은 점(중복 제거, 순서 유지) */
  points(): readonly Point[];
}

/** src/core/raster.ts — 모든 함수는 정수 좌표만 다룬다 */
export interface RasterApi {
  /** Bresenham. a에서 b까지 순서대로. a=b면 점 하나 */
  line(a: Point, b: Point): Point[];
  /** a, b를 포함하는 경계 상자의 테두리(filled면 내부까지). 중복 없음 */
  rect(a: Point, b: Point, filled: boolean): Point[];
  /** 경계 상자에 맞춘 중점 타원. 좌우·상하 대칭. 너비나 높이가 1이면 상자 안 모든 화소. 중복 없음 */
  ellipse(a: Point, b: Point, filled: boolean): Point[];
  /** Shift 고정: b를 a 기준 정사각형 꼭짓점으로 바꾼다. 한 변 = max(|dx|,|dy|), 방향 부호 유지 */
  constrainSquare(a: Point, b: Point): Point;
  /** n×n 브러시 칸. 오프셋 범위 -floor((n-1)/2) ~ ceil((n-1)/2) */
  stamp(p: Point, size: BrushSize): Point[];
  /** x' = axis2 - x, y는 그대로 */
  mirror(p: Point, axis2: number): Point;
  /**
   * 픽셀 퍼펙트 필터를 만든다. mirrorAxis2는 같은 획의 plot·restore에 넘기는 PlotOptions.mirrorAxis2와 같은 값이다
   * (대칭이 꺼져 있으면 null). 도구는 획을 시작할 때(down) 값을 정하고 획이 끝날 때까지 바꾸지 않는다
   */
  createPixelPerfect(mirrorAxis2: number | null): PixelPerfectFilter;
  /** 점마다 stamp, 대칭, clip, 캔버스 범위를 적용해 color로 칠한다. 칠한 화소의 경계 사각형, 없으면 null */
  plot(buf: PixelBuffer, points: readonly Point[], color: RGBA, opts: PlotOptions): Rect | null;
  /** plot과 같은 화소 집합을 snapshot 값으로 되돌린다(픽셀 퍼펙트 제거용) */
  restore(buf: PixelBuffer, snapshot: PixelBuffer, points: readonly Point[], opts: PlotOptions): Rect | null;
}

export interface FillOptions {
  readonly mode: FillMode;
  /** 선택 영역. 밖은 판정·칠하기 모두 하지 않는다. null이면 제한 없음 */
  readonly clip: Rect | null;
}

/** src/core/fill.ts */
export interface FillApi {
  /**
   * contiguous: 시작 화소와 RGBA가 같은 4방향 연결 영역(스캔라인 + 명시적 스택, 재귀 금지).
   * global: 셀(clip 안) 전체에서 시작 화소와 같은 색.
   * 시작 화소 색 = color, 시작점이 캔버스·clip 밖이면 아무것도 바꾸지 않고 null. 바뀐 영역을 돌려준다
   */
  fill(buf: PixelBuffer, start: Point, color: RGBA, opts: FillOptions): Rect | null;
}

export interface OutlineOptions {
  readonly placement: OutlinePlacement;
  readonly neighbors: Neighborhood;
  readonly color: RGBA;
  /** 있으면 clip 밖 화소는 투명으로 보고(판정), 바꾸지 않는다(변경). 액션은 선택 영역을 넘긴다(전체 선택 포함) */
  readonly clip: Rect | null;
}

export interface OutlineResult {
  /** 바뀐 화소의 경계 사각형. 없으면 null */
  readonly dirty: Rect | null;
  /** 칠한 화소 수 */
  readonly painted: number;
  /**
   * 바깥쪽 외곽선이 캔버스 밖으로 나가 칠하지 못한 위치 수(중복 없이). 안쪽 외곽선은 0.
   * 캔버스 밖 위치 가운데 이웃(4·8)에 판정용 불투명 화소가 있는 위치를 센다. clip이 있어도 같은 규칙이다:
   * clip 밖 화소는 투명으로 보므로 clip 안 불투명 화소의 이웃만 세어지고, clip이 문서 전체(전체 선택)면
   * clip이 없을 때와 같은 값이 나온다. clip 때문에 칠하지 않은 캔버스 안 위치는 세지 않는다
   */
  readonly clipped: number;
}

export interface ReplaceResult {
  readonly dirty: Rect | null;
  readonly count: number;
}

/** src/core/outline.ts */
export interface OutlineApi {
  /**
   * 판정은 호출 시점 버퍼의 사본(스냅샷)으로 한다. 알파 > 0이면 불투명.
   * outside: 투명이고 이웃 중 하나라도 불투명인 화소를 color로 칠한다.
   * inside: 불투명이고 이웃 중 하나라도 투명(캔버스 밖 포함)인 화소를 color로 바꾼다.
   */
  outline(buf: PixelBuffer, opts: OutlineOptions): OutlineResult;
  /** RGBA가 from과 정확히 같은 화소만 to로 바꾼다. clip이 있으면 그 안에서만 */
  replaceColor(buf: PixelBuffer, from: RGBA, to: RGBA, clip: Rect | null): ReplaceResult;
}

/**
 * src/core/commands.ts — 구조 변경 명령 팩토리. 만든 시점의 문서 상태를 붙잡으므로 만든 즉시 history.execute에 넘긴다.
 * 바꿀 것이 없으면(같은 위치로 이동, 마지막 레이어·프레임 삭제, 같은 값 등) null을 돌려준다.
 */
export interface CommandsApi {
  /** index 위치에 새 레이어(documentApi.makeLayer). name 생략 시 '레이어 N'(쓰이지 않은 가장 작은 N) */
  addLayer(doc: PixelDocument, index: number, name?: string): Command;
  /** 레이어가 1개뿐이면 null */
  removeLayer(doc: PixelDocument, layerId: LayerId): Command | null;
  moveLayer(doc: PixelDocument, layerId: LayerId, toIndex: number): Command | null;
  /** name은 앞뒤 공백을 지우고 빈 문자열이면 무시, opacity는 0~1로 자른다 */
  setLayerProps(doc: PixelDocument, layerId: LayerId, patch: LayerPropsPatch): Command | null;
  /** index 위치에 투명 셀로 채운 새 프레임. duration 생략 시 FRAME_DURATION_DEFAULT */
  addFrame(doc: PixelDocument, index: number, duration?: number): Command;
  /** frameIndex+1 위치에 같은 시간·셀 사본을 가진 새 프레임 */
  duplicateFrame(doc: PixelDocument, frameIndex: number): Command;
  /** 프레임이 1개뿐이면 null */
  removeFrame(doc: PixelDocument, frameIndex: number): Command | null;
  moveFrame(doc: PixelDocument, from: number, to: number): Command | null;
  /** ms를 반올림하고 FRAME_DURATION_MIN~MAX로 자른다 */
  setFrameDuration(doc: PixelDocument, frameIndex: number, ms: number): Command | null;
  /** 팔레트 전체 교체(추가·삭제·순서·수정·불러오기 모두 이 명령으로) */
  setPalette(doc: PixelDocument, colors: readonly RGBA[]): Command | null;
  rename(doc: PixelDocument, name: string): Command | null;
  /** apply는 순서대로, revert는 역순으로. change는 하위 명령 change를 합친 것 */
  group(label: string, cmds: readonly Command[]): Command;
}

/** src/core/store.ts */
export interface StoreApi {
  /**
   * tool 'pen', DEFAULT_TOOL_OPTIONS, DEFAULT_PRIMARY·SECONDARY, activeLayerId=맨 위 레이어, activeFrame 0,
   * selection·hover·notice null, DEFAULT_VIEW·ONION·PREVIEW·EFFECTS, dirty false, revision 0
   */
  initialState(doc: PixelDocument): EditorState;
  create(doc: PixelDocument): EditorStore;
}

/** src/core/actions.ts */
export interface ActionsApi {
  /** CoreAction 하나를 처리한다. 예외를 밖으로 던지지 않고 ok=false와 message로 알린다 */
  apply(store: EditorStore, action: CoreAction): ActionResult;
}
