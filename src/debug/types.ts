// debug 계약 파일: 개발 모드 디버그 훅 window.__pxe.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
// QA 담당과 UX 검토 담당이 브라우저 자동화로 상태를 읽고 시나리오를 빠르게 준비하는 데 쓴다.
// 조립 코드는 import.meta.env.DEV일 때만 동적 import로 설치한다(배포 빌드에 들어가지 않는다).
// 저장·불러오기·내보내기는 UI 액션(file.*)을 부르지 않고 데이터를 주고받는 전용 함수로 한다.
// UI 액션은 파일 선택 창이나 응답을 기다리는 대화상자를 열어 자동화를 멈추게 하기 때문이다.
//
// 내보내기 규칙:
//   src/debug/hook.ts → export const debugApi: DebugApi
import type {
  Action,
  ActionResult,
  EditorStore,
  FileAction,
  HexColor,
  LayerId,
  OnionSkinSettings,
  PaletteFormat,
  Point,
  Rect,
  ToolId,
  ToolOptions,
  ViewState,
} from '../core/types';
import type { AsepriteSheetJson, SpriteSheetOptions } from '../io/types';
import type { Renderer } from '../render/types';
import type { ToolContext, ToolRegistry } from '../tools/types';
import type { Dispatch } from '../ui/types';

/**
 * 셀 지정. layer가 숫자면 아래(0)부터 센 인덱스, 문자열이면 레이어 id. frame은 프레임 인덱스.
 * 생략하면 활성 레이어·활성 프레임
 */
export interface CelRef {
  readonly layer?: LayerId | number;
  readonly frame?: number;
}

export interface AlphaStats {
  /** 알파 0 */
  readonly transparent: number;
  /** 알파 255 */
  readonly opaque: number;
  /** 알파 1~254 */
  readonly partial: number;
}

export interface DebugSummary {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  /** 아래(0)부터 */
  readonly layers: readonly { readonly id: string; readonly name: string; readonly visible: boolean; readonly opacity: number }[];
  readonly frames: readonly { readonly id: string; readonly duration: number }[];
  readonly activeLayerId: string;
  readonly activeLayerIndex: number;
  readonly activeFrame: number;
  readonly tool: ToolId;
  readonly toolOptions: ToolOptions;
  readonly primary: HexColor;
  readonly secondary: HexColor;
  readonly palette: readonly HexColor[];
  readonly selection: Rect | null;
  readonly view: ViewState;
  readonly onion: OnionSkinSettings;
  /** background는 체커보드면 'checker', 단색이면 HexColor. frame은 미리보기가 지금 보여 주는 프레임 */
  readonly preview: { readonly playing: boolean; readonly frame: number; readonly scale: number; readonly background: HexColor | 'checker' };
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly dirty: boolean;
  readonly revision: number;
  readonly notice: string | null;
  /** 커서 미리보기가 가리키는 화소(state.hover). 포인터가 캔버스 밖이면 null. 경계 클릭 검사(P4)에 쓴다 */
  readonly hover: Point | null;
}

/** stroke의 선택 사항. 수정 키 중 Alt·Ctrl은 넘기지 않는다(Alt 스포이트 전환은 canvas-input의 일이라 실제 마우스로 검사한다) */
export interface StrokeOptions {
  /** 0: 왼쪽 버튼(주 색), 2: 오른쪽 버튼(보조 색). 기본 0 */
  readonly button?: 0 | 2;
  /** Shift 고정(정사각형·정원·45도). 기본 false */
  readonly shift?: boolean;
}

/**
 * run이 실행하지 않고 ok=false로 돌려보내는 액션 type. 파일 선택 창을 열거나(open·import),
 * 사용자 응답을 기다리는 DOM 대화상자를 열거나(new·exportPng·exportSheet), 파일을 내려받는(save·export) 액션이다.
 * 같은 결과는 PxeDebugApi의 전용 함수(saveProject·loadProject·exportPng·exportSheet·savePalette·loadPalette)와
 * run({type:'document.new', …})로 얻는다. autosave.restore·autosave.discard는 대화상자를 열지 않으므로 실행한다
 */
export const DEBUG_RUN_BLOCKED_TYPES: readonly FileAction['type'][] = [
  'file.new',
  'file.open',
  'file.save',
  'file.exportPng',
  'file.exportSheet',
  'palette.import',
  'palette.export',
];

/**
 * window.__pxe. 색은 모두 colorApi.toHex 형식이고 투명은 '#00000000'.
 */
export interface PxeDebugApi {
  readonly version: 1;
  summary(): DebugSummary;
  /** 셀 화소. 좌표가 문서 밖이거나 셀 지정이 잘못되면 null */
  getPixel(x: number, y: number, at?: CelRef): HexColor | null;
  /** 보이는 레이어 합성 결과의 화소. frame 생략 시 활성 프레임 */
  getCompositePixel(x: number, y: number, frame?: number): HexColor | null;
  /** bufferApi.hash 값. 실행 취소 전후 비교용 */
  celHash(at?: CelRef): string;
  /** 셀 사본(data는 일반 배열) */
  celCopy(at?: CelRef): { readonly width: number; readonly height: number; readonly data: number[] };
  /** 셀 또는 'composite'(활성 프레임 합성 결과)의 알파 분포 */
  alphaStats(at?: CelRef | 'composite'): AlphaStats;
  /** 색별 화소 수(투명 제외). 'all'이면 모든 레이어·프레임 셀을 합산 */
  colorCounts(at?: CelRef | 'all'): Record<string, number>;
  /** 화소 중심의 클라이언트 좌표(브라우저 자동화가 클릭할 위치) */
  pixelToClient(x: number, y: number): { readonly x: number; readonly y: number };
  /**
   * UI와 같은 디스패처(deps.dispatch)로 액션을 실행한다.
   * type이 DEBUG_RUN_BLOCKED_TYPES에 있으면 dispatch하지 않고 ok=false와 대신 쓸 함수 이름이 든 message를 돌려준다
   */
  run(action: Action): Promise<ActionResult>;
  /**
   * 도구 tool 객체(deps.tools[tool])의 down(첫 점) → move(둘째 점부터 마지막 점까지 차례로) → up(마지막 점)을
   * deps.toolContext로 불러 획을 긋는다(도형·선택 도구가 move에서 끝점 도형을 칠하므로 마지막 점에도 move를 부른다).
   * 셀 버퍼를 직접 쓰지 않고 실제 도구·트랜잭션·히스토리 경로를 그대로 거친다. 상태의 tool 값은 바꾸지 않는다.
   * 점이 하나면 down·up만 부른다. 점이 없으면 ok=false
   */
  stroke(tool: ToolId, points: readonly Point[], opts?: StrokeOptions): ActionResult;

  // ── 파일 입출력 전용 함수: 파일 선택 창·대화상자·내려받기 없이 데이터만 주고받는다 ──

  /** 활성 프레임(또는 frame) PNG(exportApi.png 결과 bytes)의 base64. scale 기본 1 */
  exportPng(opts?: { readonly scale?: number; readonly frame?: number }): string;
  /** 스프라이트 시트(exportApi.sheet) PNG base64와 JSON 데이터. 기본값: scale 1, horizontal, padding 0 */
  exportSheet(opts?: Partial<SpriteSheetOptions>): { readonly png: string; readonly json: AsepriteSheetJson };
  /** 현재 팔레트 파일 텍스트(paletteFilesApi.format) */
  savePalette(format: PaletteFormat): string;
  /** 팔레트 파일 텍스트를 읽어 palette.set으로 적용(실행 취소 가능). 읽을 수 없거나 색이 0개면 ok=false */
  loadPalette(text: string, format: PaletteFormat): ActionResult;
  /** 프로젝트 파일 텍스트(projectApi.serialize). 상태(dirty 등)를 바꾸지 않는다 */
  saveProject(): string;
  /** 프로젝트 파일 텍스트를 projectApi.parse로 읽어 document.replace로 적용. 실패하면 문서를 바꾸지 않고 ok=false와 오류 문구 */
  loadProject(text: string): ActionResult;
}

export interface DebugDeps {
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
  readonly tools: ToolRegistry;
  readonly toolContext: ToolContext;
  readonly renderer: Pick<Renderer, 'metrics'>;
  /** 미리보기 패널의 currentFrame */
  readonly previewFrame: () => number;
}

/** 훅을 붙일 대상. 브라우저에서는 window, Node 테스트에서는 일반 객체 */
export interface DebugTarget {
  __pxe?: PxeDebugApi;
}

/** src/debug/hook.ts */
export interface DebugApi {
  /** target.__pxe에 훅을 설치하고 돌려준다 */
  install(deps: DebugDeps, target: DebugTarget): PxeDebugApi;
}

declare global {
  interface Window {
    __pxe?: PxeDebugApi;
  }
}
