// ui 계약 파일: 패널, 화면 영역, 대화상자, 단축키 표, 입력 처리.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
//
// 내보내기 규칙:
//   src/ui/shell.ts         → export const shellApi: ShellApi, export const createMenubar: PanelFactory
//   src/ui/toolbar.ts       → export const createToolbar: PanelFactory
//   src/ui/statusbar.ts     → export const createStatusbar: PanelFactory
//   src/ui/color-panel.ts   → export const createColorPanel: PanelFactory
//   src/ui/palette-panel.ts → export const createPalettePanel: PanelFactory
//   src/ui/layers-panel.ts  → export const createLayersPanel: PanelFactory
//   src/ui/timeline-panel.ts→ export const createTimelinePanel: PanelFactory
//   src/ui/preview-panel.ts → export const createPreviewPanel: PreviewPanelFactory
//   src/ui/effects-panel.ts → export const createEffectsPanel: PanelFactory
//   src/ui/dialog.ts        → export const dialogsApi: DialogsApi
//   src/ui/keymap.ts        → export const keymapApi: KeymapApi
//   src/ui/canvas-input.ts  → export const canvasInputApi: CanvasInputApi
import type {
  Action,
  ActionResult,
  EditorState,
  EditorStore,
  NewDocumentOptions,
  NoticeLevel,
  PixelDocument,
  StoreChange,
  ToolId,
} from '../core/types';
import type { PngExportOptions, SpriteSheetOptions } from '../io/types';
import { CANVAS_COLORS, type Renderer } from '../render/types';
import type { ToolContext, ToolRegistry } from '../tools/types';

/** 모든 액션의 입구. CoreAction은 바로 결과를, FileAction은 Promise를 돌려준다 */
export type Dispatch = (action: Action) => ActionResult | Promise<ActionResult>;

export interface PanelContext {
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
}

/**
 * 화면 패널 하나. el을 조립 코드(main.ts)가 영역에 붙인다.
 * update는 처음 한 번 change=null로 불리고, 그 뒤 저장소 알림마다 불린다. 관계없는 키만 바뀌었으면 아무것도 하지 않는다.
 * 패널은 상태를 직접 바꾸지 않고 dispatch만 한다.
 */
export interface Panel {
  readonly el: HTMLElement;
  update(state: EditorState, change: StoreChange | null): void;
  destroy(): void;
}

export type PanelFactory = (ctx: PanelContext) => Panel;

export interface PreviewPanel extends Panel {
  /** 미리보기가 지금 보여 주는 프레임 인덱스(재생 중이면 재생 위치, 멈춤이면 activeFrame) */
  currentFrame(): number;
}

export type PreviewPanelFactory = (ctx: PanelContext) => PreviewPanel;

/** shellApi.mount가 만드는 화면 영역. 각 요소의 id는 UI_REGION_IDS */
export interface ShellRegions {
  readonly banner: HTMLElement;
  readonly menubar: HTMLElement;
  readonly toolbar: HTMLElement;
  /** 편집 캔버스를 넣는 영역. 남는 공간을 모두 차지한다 */
  readonly canvasHost: HTMLElement;
  /** 오른쪽 세로 패널 열(색, 팔레트, 미리보기, 레이어, 효과 순서로 붙인다) */
  readonly side: HTMLElement;
  readonly timeline: HTMLElement;
  readonly statusbar: HTMLElement;
}

export const UI_REGION_IDS = {
  banner: 'pxe-banner',
  menubar: 'pxe-menubar',
  toolbar: 'pxe-toolbar',
  canvasHost: 'pxe-canvas-host',
  side: 'pxe-side',
  timeline: 'pxe-timeline',
  statusbar: 'pxe-statusbar',
} as const;

/**
 * 공통 CSS 변수(이름 → 값). 값은 이 상수에만 둔다.
 * - shellApi.mount가 root.ownerDocument.documentElement에 style.setProperty(이름, 값)로 지정한다.
 *   대화상자는 document.body에 붙으므로 #app이 아니라 문서 루트에 지정해야 대화상자에도 적용된다.
 * - 각 UI 항목의 CSS 파일은 var(--pxe-…)로 이 이름만 쓰고, 변수 값을 다시 정의하지 않는다.
 * 같은 웨이브의 UI 항목들이 서로의 CSS 파일을 읽지 않고도 같은 이름을 쓰도록 계약에 둔다.
 */
export const UI_THEME_VARS = {
  '--pxe-bg': '#14141a',
  '--pxe-panel': '#1e1e26',
  '--pxe-panel-2': '#262632',
  '--pxe-border': '#34344a',
  '--pxe-text': '#e6e6f0',
  '--pxe-muted': '#9a9ab0',
  '--pxe-accent': '#08f8f8',
  '--pxe-accent-2': '#c808f8',
  '--pxe-warn': '#f8d808',
  '--pxe-danger': '#ff5a6a',
  '--pxe-canvas-bg': CANVAS_COLORS.outside,
  '--pxe-checker-a': CANVAS_COLORS.checkerA,
  '--pxe-checker-b': CANVAS_COLORS.checkerB,
  '--pxe-font': 'system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  '--pxe-mono': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  '--pxe-font-size': '13px',
  '--pxe-gap': '6px',
  '--pxe-radius': '4px',
} as const;

export type UiThemeVar = keyof typeof UI_THEME_VARS;

/**
 * 공통 클래스 이름. 모양은 ui-shell 항목의 shell.css가 정의하고, 패널은 TS에서 className·classList로 붙인다.
 * 패널의 자기 CSS 파일은 자기 요소의 배치만 정하고 이 클래스의 모양을 다시 정의하지 않는다.
 */
export const UI_CLASSES = {
  /** 오른쪽 열·타임라인에 놓이는 패널 상자 하나 */
  panel: 'pxe-panel',
  /** 패널 제목 줄 */
  panelTitle: 'pxe-panel-title',
  /** 버튼·입력칸을 가로로 늘어놓는 줄 */
  row: 'pxe-row',
  /** 일반 버튼 */
  button: 'pxe-btn',
  /** 글자 하나짜리 작은 버튼(←, →, ⇄ 등) */
  iconButton: 'pxe-icon-btn',
  /** 텍스트·숫자 입력칸과 select */
  input: 'pxe-input',
  /** 색 견본 */
  swatch: 'pxe-swatch',
  /** 투명을 나타내는 체커보드 배경(--pxe-checker-a·b) */
  checker: 'pxe-checker',
  /** 경고 문구 상자 */
  warning: 'pxe-warning',
  /** 켜진 상태: 현재 도구, 활성 레이어 행, 활성 프레임 칸, 선택한 견본. aria-pressed·aria-selected와 함께 붙인다 */
  active: 'is-active',
  /** 입력 오류 표시. aria-invalid="true"와 함께 붙인다 */
  invalid: 'is-invalid',
} as const;

/**
 * 조립 코드와 브라우저 자동화(QA·UX 검토)가 요소를 찾을 때 쓰는 data 속성 이름.
 * 예: document.querySelector(`[${UI_DATA_ATTRS.action}="file.save"]`)
 */
export const UI_DATA_ATTRS = {
  /** 값: 버튼이 dispatch하는 Action['type'] */
  action: 'data-action',
  /** 값: ToolId(툴바 버튼) */
  tool: 'data-tool',
  /** 값: 팔레트 견본 인덱스(0부터) */
  index: 'data-index',
  /** 값: LayerId(레이어 행) */
  layerId: 'data-layer-id',
  /** 값: 프레임 인덱스(0부터, 화면 번호는 1부터) */
  frame: 'data-frame',
} as const;

/** 자동화가 캔버스 설정(image-rendering, imageSmoothingEnabled)을 읽을 때 찾는 요소 id */
export const UI_ELEMENT_IDS = {
  /** 편집 캔버스(main.ts가 canvasHost 안에 만든다) */
  editorCanvas: 'pxe-canvas',
  /** 미리보기 패널의 캔버스 */
  previewCanvas: 'pxe-preview-canvas',
} as const;

/** src/ui/shell.ts */
export interface ShellApi {
  /**
   * root 안을 비우고 영역을 만든다. banner는 처음에 숨겨 둔다(hidden).
   * UI_THEME_VARS를 root.ownerDocument.documentElement에 지정한다
   */
  mount(root: HTMLElement): ShellRegions;
}

/**
 * 모달 대화상자. 모두 DOM으로 그리며 window.alert·confirm·prompt를 쓰지 않는다(브라우저 자동화가 멈추기 때문).
 * Esc는 취소, Enter는 확인. 취소하면 null(또는 false)로 끝난다.
 * Enter 예외: 초점이 BUTTON·SUMMARY·TEXTAREA·A에 있으면 그 요소의 기본 동작(누르기·펼치기·줄바꿈)에 맡긴다.
 * 입력칸·닫힌 select·초점 없음에서는 확인이다(내보내기 대화상자는 첫 초점이 select라 Enter 한 번으로 내보낼 수 있어야 한다).
 * 한글 조합 중(isComposing) Enter는 무시한다
 */
export interface DialogApi {
  /** 대화상자가 하나라도 열려 있으면 true. 단축키 처리기가 이때 단축키를 무시한다(Enter·Esc가 대화상자와 겹치지 않도록) */
  isOpen(): boolean;
  confirm(message: string, okLabel?: string): Promise<boolean>;
  message(text: string, level?: NoticeLevel): Promise<void>;
  newDocument(initial: NewDocumentOptions): Promise<NewDocumentOptions | null>;
  exportPng(doc: PixelDocument, initial: PngExportOptions): Promise<PngExportOptions | null>;
  exportSheet(doc: PixelDocument, initial: SpriteSheetOptions): Promise<SpriteSheetOptions | null>;
}

/** src/ui/dialog.ts */
export interface DialogsApi {
  create(host: HTMLElement): DialogApi;
}

/**
 * 단축키 하나. code는 KeyboardEvent.code(배열 기준 물리 키, 예: 'KeyB', 'Comma')로 맞추고 KeyboardEvent.key는 보지 않는다.
 * key로 맞추면 한글 입력 상태에서 'b'가 'ㅠ'로, macOS에서 Option+N이 '˜'로 들어와 단축키가 동작하지 않기 때문이다.
 * ctrl은 Ctrl 또는 Cmd. 생략한 수정 키는 "누르지 않음"으로 정확히 비교한다.
 */
export interface KeyBinding {
  readonly code: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly action: Action;
  /** 도움말·툴팁 표시용 */
  readonly label: string;
}

/**
 * 기본 단축키 표(Aseprite 기본 키 관례). Space 끌기(화면 이동), Alt 누르는 동안 스포이트, 마우스 휠 줌, Esc 획 취소는
 * 누르고 있는 동안의 동작이라 이 표가 아니라 canvas-input이 처리한다.
 * Alt와 다른 키를 함께 누른 조합(Alt+N)은 이 표가 처리하고, 스포이트 전환은 Alt만 누른 경우에만 한다(CanvasInputApi.pointerTool).
 */
export const DEFAULT_KEYMAP: readonly KeyBinding[] = [
  { code: 'KeyB', action: { type: 'tool.select', tool: 'pen' }, label: '펜' },
  { code: 'KeyE', action: { type: 'tool.select', tool: 'eraser' }, label: '지우개' },
  { code: 'KeyG', action: { type: 'tool.select', tool: 'fill' }, label: '채우기' },
  { code: 'KeyI', action: { type: 'tool.select', tool: 'eyedropper' }, label: '스포이트' },
  { code: 'KeyL', action: { type: 'tool.select', tool: 'line' }, label: '직선' },
  { code: 'KeyU', action: { type: 'tool.select', tool: 'rect' }, label: '사각형' },
  { code: 'KeyU', shift: true, action: { type: 'tool.select', tool: 'ellipse' }, label: '타원' },
  { code: 'KeyM', action: { type: 'tool.select', tool: 'select' }, label: '사각 선택' },
  { code: 'KeyV', action: { type: 'tool.select', tool: 'move' }, label: '이동' },
  { code: 'KeyX', action: { type: 'color.swap' }, label: '주 색·보조 색 바꾸기' },
  { code: 'Equal', action: { type: 'view.zoomIn' }, label: '확대' },
  { code: 'Equal', shift: true, action: { type: 'view.zoomIn' }, label: '확대(+)' },
  { code: 'NumpadAdd', action: { type: 'view.zoomIn' }, label: '확대(숫자패드 +)' },
  { code: 'Minus', action: { type: 'view.zoomOut' }, label: '축소' },
  { code: 'NumpadSubtract', action: { type: 'view.zoomOut' }, label: '축소(숫자패드 -)' },
  { code: 'Comma', action: { type: 'frame.prev' }, label: '이전 프레임' },
  { code: 'ArrowLeft', action: { type: 'frame.prev' }, label: '이전 프레임' },
  { code: 'Period', action: { type: 'frame.next' }, label: '다음 프레임' },
  { code: 'ArrowRight', action: { type: 'frame.next' }, label: '다음 프레임' },
  { code: 'Enter', action: { type: 'preview.togglePlay' }, label: '재생·정지' },
  { code: 'KeyZ', ctrl: true, action: { type: 'edit.undo' }, label: '실행 취소' },
  { code: 'KeyZ', ctrl: true, shift: true, action: { type: 'edit.redo' }, label: '다시 실행' },
  { code: 'KeyY', ctrl: true, action: { type: 'edit.redo' }, label: '다시 실행' },
  { code: 'KeyS', ctrl: true, action: { type: 'file.save' }, label: '프로젝트 저장' },
  { code: 'KeyO', ctrl: true, action: { type: 'file.open' }, label: '프로젝트 열기' },
  { code: 'KeyA', ctrl: true, action: { type: 'selection.selectAll' }, label: '모두 선택' },
  { code: 'KeyD', ctrl: true, action: { type: 'selection.clear' }, label: '선택 해제' },
  { code: 'Escape', action: { type: 'selection.clear' }, label: '선택 해제' },
  { code: 'Delete', action: { type: 'selection.delete' }, label: '선택 영역 지우기' },
  { code: 'Backspace', action: { type: 'selection.delete' }, label: '선택 영역 지우기' },
  { code: 'Quote', ctrl: true, action: { type: 'view.toggleGrid' }, label: '격자 보이기·숨기기' },
  { code: 'F3', action: { type: 'onion.toggle' }, label: '어니언 스킨 켜기·끄기' },
  { code: 'KeyN', shift: true, action: { type: 'layer.add' }, label: '새 레이어' },
  { code: 'KeyN', alt: true, action: { type: 'frame.duplicate' }, label: '새 프레임(현재 프레임 복제)' },
];

/** 키 이벤트에서 단축키 판정에 쓰는 값만 뽑은 형태(Node 테스트에서 가짜 이벤트로 만들 수 있게) */
export interface KeyEventLike {
  readonly code: string;
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** 입력 요소 판정에 쓰는 대상 요소 형태(Node 테스트에서 가짜 객체로 만들 수 있게) */
export interface TargetLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
}

/** src/ui/keymap.ts */
export interface KeymapApi {
  /** code와 수정 키(ctrl = ctrlKey || metaKey)가 정확히 같은 첫 항목. e.key는 비교에 쓰지 않는다. 없으면 null */
  match(e: KeyEventLike, keymap: readonly KeyBinding[]): KeyBinding | null;
  /** 키 입력을 받는 요소면 true: INPUT(type이 button·checkbox·radio·submit·reset·color·file인 것 제외), TEXTAREA, SELECT, contentEditable */
  isTextInputTarget(target: TargetLike | null): boolean;
  /** 같은 code·수정 키 조합이 두 번 이상 나온 항목 설명 목록. 없으면 [] */
  findConflicts(keymap: readonly KeyBinding[]): string[];
  /**
   * window keydown에 단축키를 붙인다. defaultPrevented 이벤트, 입력 요소 대상, isBusy()가 true일 때는 무시한다.
   * 조립 코드는 isBusy로 canvasInput.isBusy() || dialogs.isOpen()을 넘긴다.
   * 맞는 항목이 있으면 preventDefault 후 dispatch. 떼어 내는 함수를 돌려준다
   */
  attach(target: Window, dispatch: Dispatch, keymap: readonly KeyBinding[], isBusy: () => boolean): () => void;
}

export interface CanvasInputDeps {
  readonly canvas: HTMLCanvasElement;
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
  readonly tools: ToolRegistry;
  readonly toolContext: ToolContext;
  readonly renderer: Renderer;
}

export interface CanvasInput {
  /** 도구가 누르고 있는 중이거나 화면 이동 중이면 true(단축키 처리기가 이때 단축키를 무시한다) */
  isBusy(): boolean;
  destroy(): void;
}

/** pointerdown 시점에 눌려 있던 수정 키(ctrl = ctrlKey || metaKey) */
export interface PointerModifiers {
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly shift: boolean;
}

/** src/ui/canvas-input.ts */
export interface CanvasInputApi {
  /**
   * pointerdown을 처리할 도구. Alt만 눌렀고(ctrl·shift 없음) current가 ALT_EYEDROPPER_TOOLS에 있으면 'eyedropper',
   * 그 밖에는 current. Alt와 다른 수정 키를 함께 누른 경우는 조합 쪽이 우선이라 스포이트로 바꾸지 않는다(순수 함수)
   */
  pointerTool(current: ToolId, mods: PointerModifiers): ToolId;
  attach(deps: CanvasInputDeps): CanvasInput;
}
