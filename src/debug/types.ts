// debug 계약 파일: 개발 모드 디버그 훅 window.__pxe.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
// QA 담당과 UX 검토 담당이 브라우저 자동화로 상태를 읽고 시나리오를 빠르게 준비하는 데 쓴다.
// 조립 코드는 import.meta.env.DEV일 때만 동적 import로 설치한다(배포 빌드에 들어가지 않는다).
// 저장·불러오기·내보내기는 UI 액션(file.*)을 부르지 않고 데이터를 주고받는 전용 함수로 한다.
// UI 액션은 파일 선택 창이나 응답을 기다리는 대화상자를 열어 자동화를 멈추게 하기 때문이다.
//
// (개정 5) 같은 훅이 Claude Code용 MCP 서버(src/mcp/)의 공통 인터페이스다. 헤드리스 대상은 Node에서 훅을 직접 설치하고,
// 실시간 대상은 브라우저 탭의 브리지 클라이언트(src/debug/bridge-client.ts)가 이 훅 함수를 대신 불러 준다.
// 그래서 훅 함수를 더하거나 시그니처를 바꾸면 src/mcp/types.ts의 커버리지 표와 BRIDGE_METHODS도 함께 바꾼다.
// 브리지 클라이언트는 브라우저 코드라 src/mcp/를 값으로 가져오지 못한다. 그래서 브라우저도 쓰는 브리지 상수·메시지 형식은
// 이 파일에 두고, src/mcp/types.ts가 타입을 다시 내보낸다.
//
// (개정 6) 훅 버전 3. 훅·MCP 경로는 사용자 응답을 기다리는 대화상자를 열지 않는다(DebugDeps.dispatch).
// 실시간 탭에서 사람이 캔버스를 누르고 있는 동안 브리지는 문서를 바꾸는 요청을 미룬다(BRIDGE_WAIT_WHILE_BUSY).
// 요약에 자동 저장 복원 배너 상태(autosave)와 알림 번호(noticeSeq)를 더했다.
//
// 내보내기 규칙:
//   src/debug/hook.ts          → export const debugApi: DebugApi
//                                (내부 모듈 src/debug/pixel-map.ts·preview-image.ts는 hook.ts만 쓴다. 개정 5)
//   src/debug/bridge-client.ts → export const bridgeClientApi: BridgeClientApi (개정 5)
import type {
  Action,
  ActionResult,
  EditorStore,
  EffectScope,
  FileAction,
  HexColor,
  LayerId,
  Neighborhood,
  OnionSkinSettings,
  OutlinePlacement,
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
 * 훅 버전(PxeDebugApi.version). 함수를 더하거나 시그니처·결과 형식을 바꾸면 올린다.
 * MCP 브리지 서버는 브라우저 탭이 보낸 hello의 hookVersion이 이 값과 다르면 그 탭을 쓰지 않고 새로 고치라고 알린다.
 * 개정 5에서 2, 개정 6에서 3(summary의 noticeSeq·autosave, loadProject의 opts, 브리지의 사람 획 대기).
 * 옛 탭(2)은 새 요약 필드가 없고 사람 획을 기다리지 않으므로 서버가 쓰지 않아야 한다
 */
export const PXE_HOOK_VERSION = 3;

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
  /** (개정 5) 효과 패널 설정(state.effects). 색은 colorApi.toHex 형식 */
  readonly effects: DebugEffects;
  /** background는 체커보드면 'checker', 단색이면 HexColor. frame은 미리보기가 지금 보여 주는 프레임 */
  readonly preview: { readonly playing: boolean; readonly frame: number; readonly scale: number; readonly background: HexColor | 'checker' };
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly dirty: boolean;
  readonly revision: number;
  /** 상태 표시줄에 지금 보이는 알림 문구(state.notice.text). 없으면 null */
  readonly notice: string | null;
  /**
   * (개정 6) 그 알림의 번호(state.notice.seq). 알림이 없으면 null. 같은 문구가 다시 떠도 번호가 다르다.
   * MCP 도구는 호출 전후 값이 다를 때만 결과에 notice를 넣는다(그 호출이 만든 알림만 알린다)
   */
  readonly noticeSeq: number | null;
  /** (개정 6) 자동 저장 복원 배너 상태. 헤드리스처럼 자동 저장이 없는 곳은 DEBUG_AUTOSAVE_NONE */
  readonly autosave: DebugAutosave;
  /** 커서 미리보기가 가리키는 화소(state.hover). 포인터가 캔버스 밖이면 null. 경계 클릭 검사(P4)에 쓴다 */
  readonly hover: Point | null;
}

/**
 * (개정 6) DebugSummary.autosave. 브라우저 탭을 열 때 이전 자동 저장 기록이 있으면 화면 위쪽에 [복원]·[버리기] 배너가 뜨고,
 * 고를 때까지 자동 저장을 멈춘다(D32). autosave.restore·autosave.discard는 이 배너가 떠 있을 때만 뜻이 있다
 */
export interface DebugAutosave {
  /** 복원 배너가 화면에 떠 있으면 true */
  readonly bannerVisible: boolean;
  /** 배너가 가리키는 기록의 저장 시각(AutosaveRecord.savedAt, ISO 8601). 배너가 없으면 null */
  readonly savedAt: string | null;
}

/** DebugDeps.autosave가 없을 때(헤드리스·테스트) summary().autosave 값 */
export const DEBUG_AUTOSAVE_NONE: DebugAutosave = { bannerVisible: false, savedAt: null };

/** (개정 5) DebugSummary.effects. EffectSettings의 RGBA를 HexColor로 바꾼 사본 */
export interface DebugEffects {
  readonly outline: { readonly placement: OutlinePlacement; readonly neighbors: Neighborhood; readonly color: HexColor };
  readonly replace: { readonly from: HexColor; readonly to: HexColor };
  readonly scope: EffectScope;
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
 * run({type:'document.new', …})로 얻는다. autosave.restore·autosave.discard는 실행한다. 다만 실패 경로(기록 없음·깨짐)가
 * 오류 대화상자를 열 수 있으므로, 조립 코드는 훅에 대화상자를 열지 않는 파일 처리기의 디스패처를 넘긴다(DebugDeps.dispatch, 개정 6)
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

// ─────────────────────────────────────────────────────────────
// (개정 5) 화소 격자와 미리보기 이미지: MCP 서버가 Claude에게 그리기·확인 수단으로 내주는 훅 함수의 형식
// ─────────────────────────────────────────────────────────────

/**
 * 엄격한 색 문자열 형식: '#rrggbb' 또는 '#rrggbbaa'(16진수 대소문자 무관). new RegExp(STRICT_HEX_PATTERN)으로 쓴다.
 * colorApi.parseHex가 받는 '#rgb'와 앞뒤 공백은 받지 않는다. MCP 입력에서 '#fff'가 '#ffffff'인지 실수인지 구분할 수 없기 때문이다
 */
export const STRICT_HEX_PATTERN = '^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$';

/** readPixelMap 결과에서 알파 0인 화소를 나타내는 문자. 범례 값은 '#00000000' */
export const PIXEL_MAP_TRANSPARENT = '.';

/**
 * readPixelMap이 색에 배정하는 문자 순서. '.'·공백·따옴표·역슬래시·역따옴표는 넣지 않았다(JSON 문자열에서 헷갈리지 않게).
 * 팔레트 i번 색(같은 색이 여러 번 있으면 처음 나온 인덱스, i < 문자 수)은 언제나 i번째 문자다. 그 밖의 색(팔레트에 없는 색,
 * 반투명 포함)은 min(팔레트 색 수, 문자 수)번째 문자부터 아직 쓰지 않은 문자를 격자에서 처음 나온 순서(행 우선)로 받는다.
 * 같은 문서를 여러 번 읽어도 팔레트 색의 문자가 바뀌지 않게 하기 위해서다. 알파 0인 화소는 색과 관계없이 '.'이다
 */
export const PIXEL_MAP_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&*+=@?!~^<>[]{}()/|:;,-_';

/** readPixelMap 한 번에 읽는 가로·세로 최대 화소 수. 넘으면 왼쪽 위부터 이 크기로 잘라 읽는다 */
export const PIXEL_MAP_MAX = 64;

/**
 * 화소 격자 범례: 문자 하나 → 색. drawPixelMap에서 null인 문자 칸은 건드리지 않는다(투명으로 지우려면 '#00000000').
 * 키는 길이 1의 문자열이다(공백 문자도 키가 될 수 있다)
 */
export type PixelMapLegend = Readonly<Record<string, HexColor | null>>;

export interface PixelMapDrawInput {
  /** 위에서 아래로 행 배열. 모든 행 길이가 같다. rows[j][i]가 문서 화소 (x + i, y + j) */
  readonly rows: readonly string[];
  readonly legend: PixelMapLegend;
  /** 격자 왼쪽 위가 놓일 문서 좌표. 기본 0 */
  readonly x?: number;
  readonly y?: number;
}

export interface PixelMapDrawResult extends ActionResult {
  /** 값이 실제로 바뀐 화소 수. 실패하면 0 */
  readonly changed: number;
}

export interface PixelMapReadOptions {
  /** 읽을 영역 왼쪽 위. 기본 0 */
  readonly x?: number;
  readonly y?: number;
  /** 기본: 문서 끝까지. 문서 밖 부분은 잘라 내고, 그 뒤 가로·세로를 PIXEL_MAP_MAX로 자른다 */
  readonly width?: number;
  readonly height?: number;
  /** CelRef와 같은 규칙(숫자는 아래(0)부터 센 인덱스, 문자열은 id, 생략하면 활성 레이어). source가 'composite'면 무시 */
  readonly layer?: LayerId | number;
  /** 생략하면 활성 프레임 */
  readonly frame?: number;
  /** 'cel'(기본): 한 셀. 'composite': 그 프레임의 보이는 레이어 합성 결과(compositeApi.compositeFrame) */
  readonly source?: 'cel' | 'composite';
}

export interface PixelMapReadResult {
  /** 실제로 읽은 영역(문서 안, 가로·세로 PIXEL_MAP_MAX 이하) */
  readonly rect: Rect;
  /** rect.h개의 행, 각 rect.w글자 */
  readonly rows: readonly string[];
  /** 격자에 나온 문자만 담는다. '.'(PIXEL_MAP_TRANSPARENT)은 '#00000000'. 이 결과를 그대로 drawPixelMap에 넣으면 같은 화소가 된다 */
  readonly legend: Readonly<Record<string, HexColor>>;
  /** 요청 영역(문서 안으로 자른 것)이 PIXEL_MAP_MAX 때문에 더 잘렸으면 그 요청 영역, 아니면 null. 나머지는 x·y를 옮겨 다시 읽는다 */
  readonly truncatedFrom: Rect | null;
}

/**
 * previewImage의 긴 변 목표(px). n = 그릴 프레임 수, gap = PREVIEW_IMAGE_GAP_PX, W×H = 문서 크기일 때
 * 배율 = max(1, min(floor((maxSize − (n − 1) × gap) / (n × W)), floor(maxSize / H))).
 * 이미지 크기는 가로 n × W × 배율 + (n − 1) × gap, 세로 H × 배율이다(예: 32×32 한 프레임 → 배율 16, 512×512.
 * 32×32 6프레임 → 배율 2, 394×64)
 */
export const PREVIEW_IMAGE_SIZE = { min: 64, max: 1024, default: 512 } as const;

/** 배율 1에서도 긴 변이 이 값을 넘으면 previewImage는 Error를 던진다(축소는 화소를 망가뜨리므로 하지 않는다) */
export const PREVIEW_IMAGE_HARD_LIMIT = 2048;

/**
 * previewImage가 그리는 색. 격자선은 배율 4 이상이고 grid가 true일 때만 그린다:
 * 이미지 화소 (X, Y)에서 X % 배율 = 0 또는 Y % 배율 = 0이면 gridMinor를, 그 원본 좌표가 8의 배수인 선이면 gridMajor를
 * compositeApi.blendOver와 같은 식(source-over, premultiply 없음)으로 덮는다. 프레임 사이 간격은 gap 색으로 칠한다
 */
export const PREVIEW_IMAGE_COLORS = {
  gridMinor: '#80808060',
  gridMajor: '#c0c0c0b0',
  gap: '#1b1b22',
} as const;

/** previewImage에서 frame 'all'일 때 프레임 사이 간격(이미지 화소) */
export const PREVIEW_IMAGE_GAP_PX = 2;

export interface PreviewImageOptions {
  /** 프레임 인덱스, 또는 'all'(모든 프레임을 왼쪽부터 가로로 잇는다). 생략하면 활성 프레임 */
  readonly frame?: number | 'all';
  /** 주면 그 레이어 셀 하나만 그린다(숨김·불투명도 무시). CelRef.layer와 같은 규칙. 생략하면 보이는 레이어 합성 */
  readonly layer?: LayerId | number;
  /**
   * 투명 화소 아래 배경. 'checker'(기본): CANVAS_COLORS.checkerA·checkerB, 한 칸 CHECKER_CELL_PX 이미지 화소.
   * 'transparent': 알파 그대로. HexColor: 그 색 위에 합성
   */
  readonly background?: 'checker' | 'transparent' | HexColor;
  /** 화소 경계선(PREVIEW_IMAGE_COLORS). 기본 true. 배율이 4보다 작으면 무시한다 */
  readonly grid?: boolean;
  /** 긴 변 목표. PREVIEW_IMAGE_SIZE.min~max 정수, 기본 PREVIEW_IMAGE_SIZE.default */
  readonly maxSize?: number;
}

export interface PreviewImage {
  /** 8비트 RGBA PNG(pngApi.encode)의 base64 */
  readonly png: string;
  readonly width: number;
  readonly height: number;
  /** 원본 화소 하나의 이미지 화소 수(정수) */
  readonly scale: number;
  /** 그린 프레임 인덱스(왼쪽부터) */
  readonly frames: readonly number[];
}

/** saveProject의 선택 사항 */
export interface SaveProjectOptions {
  /** true면 직렬화한 뒤 store.markSaved()를 부른다(파일에 실제로 쓴 경우). 기본 false: 상태를 바꾸지 않는다 */
  readonly markSaved?: boolean;
}

/** (개정 6) loadProject의 선택 사항 */
export interface LoadProjectOptions {
  /**
   * true면 문서를 바꾼 뒤 store.markDirty()로 저장하지 않은 상태로 둔다. 파일에서 읽지 않은 문서(MCP 대상 옮기기)에 쓴다.
   * 기본 false: document.replace 결과 그대로(dirty false)
   */
  readonly markDirty?: boolean;
}

/**
 * (개정 6) stroke·drawPixelMap이 활성 트랜잭션(store.history.activeTransaction()이 null이 아님 = 사람이 화면에서 긋는 중인 획)이
 * 있을 때 칠하지 않고 돌려주는 ok=false 문구. 두 함수는 새 트랜잭션을 열면서 사람의 획을 알림 없이 취소하기 때문이다(N7).
 * run·loadPalette·loadProject는 막지 않는다: actionsApi가 획을 취소하고 화면을 다시 그리게 알린다(사람이 획 도중 Ctrl+Z를 누른 것과 같다).
 * 실시간 MCP 경로에서는 브리지 클라이언트가 획이 끝날 때까지 기다리므로(BRIDGE_WAIT_WHILE_BUSY) 이 문구가 나오지 않는다
 */
export const HOOK_STROKE_ACTIVE_MESSAGE =
  '화면에서 그리는 중인 획(포인터를 누른 채)이 있어 칠하지 않았습니다. 획이 끝난 뒤 다시 부르세요.';

/**
 * window.__pxe. 색은 모두 colorApi.toHex 형식이고 투명은 '#00000000'.
 */
export interface PxeDebugApi {
  /** PXE_HOOK_VERSION */
  readonly version: 3;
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
   * deps.dispatch로 액션을 실행한다(개정 6: 브라우저에서는 UI와 같은 store·액션 처리기를 쓰되 파일 액션이
   * 대화상자를 열지 않는 자동화 디스패처다. 화면 경로와 결과·상태 변화는 같고 대화상자 대신 알림만 띄운다).
   * 결과는 동기로 정해진다: 디스패처가 Promise를 돌려주면 ok=false다(hook.ts syncResult. 지금 디스패처는 모두 동기).
   * type이 DEBUG_RUN_BLOCKED_TYPES에 있으면 dispatch하지 않고 ok=false와 대신 쓸 함수 이름이 든 message를 돌려준다
   */
  run(action: Action): Promise<ActionResult>;
  /**
   * 도구 tool 객체(deps.tools[tool])의 down(첫 점) → move(둘째 점부터 마지막 점까지 차례로) → up(마지막 점)을
   * deps.toolContext로 불러 획을 긋는다(도형·선택 도구가 move에서 끝점 도형을 칠하므로 마지막 점에도 move를 부른다).
   * 셀 버퍼를 직접 쓰지 않고 실제 도구·트랜잭션·히스토리 경로를 그대로 거친다. 상태의 tool 값은 바꾸지 않는다.
   * 점이 하나면 down·up만 부른다. 점이 없으면 ok=false.
   * (개정 6) 부를 때 활성 트랜잭션이 있으면(사람이 화면에서 긋는 중) 도구를 부르지 않고 ok=false, message HOOK_STROKE_ACTIVE_MESSAGE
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
  /** 프로젝트 파일 텍스트(projectApi.serialize). opts.markSaved가 true가 아니면 상태(dirty 등)를 바꾸지 않는다 */
  saveProject(opts?: SaveProjectOptions): string;
  /**
   * 프로젝트 파일 텍스트를 projectApi.parse로 읽어 document.replace로 적용. 실패하면 문서를 바꾸지 않고 ok=false와 오류 문구.
   * (개정 6) opts.markDirty가 true이고 적용에 성공하면 이어서 store.markDirty()를 불러 summary().dirty가 true다
   */
  loadProject(text: string, opts?: LoadProjectOptions): ActionResult;

  // ── (개정 5) MCP용 그리기·확인 함수. 헤드리스·실시간 두 대상이 같은 구현을 쓴다 ──

  /**
   * 화소 격자를 셀(at, 생략하면 활성 레이어·프레임)에 한 번에 칠한다. 트랜잭션 하나라 실행 취소 한 단계다.
   * 실패 조건(문서를 바꾸지 않고 ok=false와 고칠 방법을 넣은 문구): rows가 비었거나 행 길이가 다름, 범례에 없는 문자
   * (문자와 첫 위치), 키 길이가 1이 아닌 범례, STRICT_HEX_PATTERN이 아닌 범례 값, x·y가 정수가 아님,
   * 격자 상자가 문서 밖으로 나감(허용 범위 x 0~W−w, y 0~H−h를 문구에 넣는다), 셀 지정 오류(있는 레이어·프레임 범위를 문구에 넣는다),
   * 숨긴 레이어(화면 도구와 같은 규칙: 숨긴 레이어에는 칠하지 않는다. 레이어를 보이게 한 뒤 다시 칠하라고 알린다).
   * 칠하기는 actions.ts의 selection.delete처럼 store.history.beginTransaction → tx.cel(레이어 id, 프레임 id)를 고친 뒤 commit이다.
   * 선택 영역·대칭·브러시 크기는 적용하지 않는다. 바뀐 화소가 없으면 commit이 기록을 남기지 않고 ok=true, changed 0.
   * (개정 6) 활성 트랜잭션이 있으면(사람이 화면에서 긋는 중) 칠하지 않고 ok=false, message HOOK_STROKE_ACTIVE_MESSAGE, changed 0.
   * 이 검사는 다른 검사보다 먼저 한다
   */
  drawPixelMap(input: PixelMapDrawInput, at?: CelRef): PixelMapDrawResult;
  /** 영역을 화소 격자로 읽는다. 셀 지정이 잘못됐거나 영역이 문서와 겹치지 않거나 문자가 모자라면 Error(문구에 문서 크기·범위) */
  readPixelMap(opts?: PixelMapReadOptions): PixelMapReadResult;
  /** 합성 결과(또는 한 레이어)를 정수 배율 최근접 확대한 PNG. 캔버스를 쓰지 않고 셀 버퍼에서 만든다. 잘못된 지정이면 Error */
  previewImage(opts?: PreviewImageOptions): PreviewImage;
}

export interface DebugDeps {
  readonly store: EditorStore;
  /**
   * run이 쓰는 디스패처. (개정 6) 브라우저 조립 코드는 UI 디스패처가 아니라 대화상자를 열지 않는 파일 처리기
   * (FileActionDeps.interactive false)를 쓰는 디스패처를 넘긴다. 훅·MCP 경로가 사람의 응답을 기다리는 창을 열면
   * 요청이 시간 초과로 끝나고 창이 화면에 남아 단축키를 막기 때문이다(N8)
   */
  readonly dispatch: Dispatch;
  readonly tools: ToolRegistry;
  readonly toolContext: ToolContext;
  readonly renderer: Pick<Renderer, 'metrics'>;
  /** 미리보기 패널의 currentFrame */
  readonly previewFrame: () => number;
  /** (개정 6) 자동 저장 복원 배너 상태. 생략하면 summary().autosave가 DEBUG_AUTOSAVE_NONE */
  readonly autosave?: () => DebugAutosave;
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

// ─────────────────────────────────────────────────────────────
// (개정 5) MCP 실시간 연결(브리지). 브라우저 탭 → MCP 서버 방향으로 WebSocket을 연다.
// 서버 구현은 src/mcp/bridge-server.ts, 브라우저 구현은 src/debug/bridge-client.ts.
// ─────────────────────────────────────────────────────────────

/**
 * 브리지로 부를 수 있는 훅 함수 이름. 화면 좌표 함수(pixelToClient)는 MCP가 쓰지 않으므로 뺀다.
 * MCP 대상 인터페이스(src/mcp/types.ts의 EditorTarget)도 이 이름들로 만든다
 */
export type BridgeMethod = Exclude<keyof PxeDebugApi, 'version' | 'pixelToClient'>;

/**
 * 브리지 클라이언트가 실행을 허락하는 함수 목록. 서버가 보낸 method가 이 표의 자기 속성이 아니면 실행하지 않고 오류로 답한다.
 * Record라서 PxeDebugApi에 함수가 늘면 타입 검사가 이 표를 채우라고 알린다
 */
export const BRIDGE_METHODS: Readonly<Record<BridgeMethod, true>> = {
  summary: true,
  getPixel: true,
  getCompositePixel: true,
  celHash: true,
  celCopy: true,
  alphaStats: true,
  colorCounts: true,
  run: true,
  stroke: true,
  exportPng: true,
  exportSheet: true,
  savePalette: true,
  loadPalette: true,
  saveProject: true,
  loadProject: true,
  drawPixelMap: true,
  readPixelMap: true,
  previewImage: true,
};

/** MCP 서버가 브리지 WebSocket을 여는 주소(이 주소에만 연다) */
export const BRIDGE_HOST = '127.0.0.1';
/** 기본 포트. 환경 변수 BRIDGE_PORT_ENV로 바꾼다(1~65535 정수가 아니면 기본값) */
export const BRIDGE_DEFAULT_PORT = 5199;
export const BRIDGE_PORT_ENV = 'PXE_MCP_PORT';

/**
 * Vite 개발 서버(같은 출처)가 응답하는 브리지 상태 경로. 응답 본문은 BridgeDevStatus JSON(항상 200).
 * 브라우저가 MCP 서버 포트에 직접 접속을 시도하면 서버가 없을 때마다 콘솔에 연결 실패 오류가 남는다.
 * 그래서 먼저 이 경로로 서버가 떠 있는지 묻고, available일 때만 WebSocket을 연다
 */
export const BRIDGE_STATUS_PATH = '/__pxe_mcp/status';

/** MCP 서버의 브리지 HTTP 포트가 GET에 답하는 경로. 본문은 src/mcp/types.ts의 BridgeHealth JSON */
export const BRIDGE_HEALTH_PATH = '/__pxe_mcp/health';

export interface BridgeDevStatus {
  /** 127.0.0.1:port의 BRIDGE_HEALTH_PATH가 MCP 브리지 응답이면 true */
  readonly available: boolean;
  readonly port: number;
}

/** 브라우저 클라이언트의 재시도 간격. 실패할 때마다 두 배로 늘리고 최대값에서 멈춘다. 연결되면 최소값으로 돌아간다 */
export const BRIDGE_RETRY_MIN_MS = 1000;
export const BRIDGE_RETRY_MAX_MS = 5000;

/** 브라우저 탭이 연결 직후 보내는 첫 메시지 */
export interface BridgeHello {
  readonly kind: 'hello';
  /** PxeDebugApi.version */
  readonly hookVersion: number;
  /** location.href */
  readonly pageUrl: string;
}

/** 서버 → 탭: 훅 함수 하나를 불러 달라는 요청. params는 함수 인자 배열(JSON으로 오가는 값만) */
export interface BridgeRequest {
  readonly kind: 'request';
  /** 서버가 정하는 연결 안 고유 번호 */
  readonly id: number;
  readonly method: BridgeMethod;
  readonly params: readonly unknown[];
  /** 요청한 MCP 도구 이름. 탭의 연결 표시에 "최근 작업"으로 보인다 */
  readonly label?: string;
}

/** 탭 → 서버: 요청 결과. 훅 함수가 던진 Error·거부는 ok false와 그 message */
export type BridgeResponse =
  | { readonly kind: 'response'; readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly kind: 'response'; readonly id: number; readonly ok: false; readonly error: string };

/** 탭이 보내는 메시지(JSON 텍스트 프레임) */
export type BridgeClientMessage = BridgeHello | BridgeResponse;
/** 서버가 보내는 메시지(JSON 텍스트 프레임) */
export type BridgeServerMessage = BridgeRequest;

/**
 * idle: 시작 전·중지됨. waiting: 상태 경로를 조회하며 서버를 기다림. connecting: WebSocket 여는 중.
 * connected: hello를 보낸 뒤 연결 유지 중
 */
export type BridgeClientState = 'idle' | 'waiting' | 'connecting' | 'connected';

export interface BridgeClientStatus {
  readonly state: BridgeClientState;
  /** 마지막으로 알게 된 서버 포트. 모르면 null */
  readonly port: number | null;
  /** 마지막으로 처리한 요청의 label(없으면 method). 없으면 null */
  readonly lastLabel: string | null;
  /** 연결된 시각(ISO 8601). 연결 중이 아니면 null */
  readonly connectedAt: string | null;
}

/**
 * 연결 표시 요소. 개발 모드 화면의 상태 표시줄 패널 요소(statusbar 패널의 el, 클래스 pxe-status) 안 마지막 자식으로 붙는다.
 * 그 패널은 flex 줄이고 갱신할 때 칸 요소를 다시 만들지 않으므로 표시가 지워지지 않는다. 표시는 margin-left: auto로 줄 오른쪽 끝에 놓인다.
 * connected일 때만 보이고(hidden=false) 다른 상태에서는 숨긴다. 그래야 MCP를 쓰지 않는 평소 화면·UX 검토 배치가 그대로다.
 * stateAttr 속성 값은 BridgeClientState다
 */
export const BRIDGE_UI = {
  indicatorId: 'pxe-mcp-status',
  stateAttr: 'data-mcp-state',
  /** connected일 때 요소 글자. title 속성은 `MCP 브리지 127.0.0.1:{port} · 최근 작업: {lastLabel 또는 '없음'}` */
  label: 'Claude 연결됨',
} as const;

/**
 * (개정 6) 사람이 실시간 탭 캔버스를 누르고 있는 동안(BridgeClientDeps.isBusy가 true) 브리지 클라이언트가 미룰 요청.
 * true인 함수는 문서·상태를 바꾸거나(run·stroke·drawPixelMap·loadPalette·loadProject), 획 도중의 커밋하지 않은 화소를
 * 파일 내용으로 만들므로(exportPng·exportSheet·savePalette·saveProject) 획이 끝난 뒤 실행한다.
 * false인 함수(읽기)는 기다리지 않고 바로 실행한다. 화면에 보이는 그대로(획 도중 화소 포함)를 돌려준다.
 * 사람이 오래 누르고 있어도 editor_status 같은 확인 호출이 막히지 않게 하기 위해서다.
 * 단, 앞에 기다리는 요청이 있으면 받은 순서를 지키려고 그 뒤에 선다(실행 순서 규칙은 BridgeClientApi.start).
 * Record라서 BRIDGE_METHODS에 함수가 늘면 타입 검사가 이 표를 채우라고 알린다
 */
export const BRIDGE_WAIT_WHILE_BUSY: Readonly<Record<BridgeMethod, boolean>> = {
  summary: false,
  getPixel: false,
  getCompositePixel: false,
  celHash: false,
  celCopy: false,
  alphaStats: false,
  colorCounts: false,
  run: true,
  stroke: true,
  exportPng: true,
  exportSheet: true,
  savePalette: true,
  loadPalette: true,
  saveProject: true,
  loadProject: true,
  drawPixelMap: true,
  readPixelMap: false,
  previewImage: false,
};

/** (개정 6) 기다리는 요청이 있을 때 isBusy를 다시 확인하는 간격 */
export const BRIDGE_BUSY_POLL_MS = 50;
/**
 * (개정 6) 한 요청이 사람 획을 기다리는 최대 시간. 넘으면 실행하지 않고 ok false, error BRIDGE_BUSY_MESSAGE로 답한다.
 * 서버의 BRIDGE_REQUEST_TIMEOUT_MS(10초)보다 짧아야 서버가 엉뚱한 시간 초과 문구를 내지 않는다
 */
export const BRIDGE_BUSY_WAIT_MS = 8000;
/** (개정 6) 기다리다 BRIDGE_BUSY_WAIT_MS를 넘긴 요청의 오류 문구. MCP 도구가 그대로 사용자에게 보여 준다 */
export const BRIDGE_BUSY_MESSAGE =
  '사용자가 브라우저 탭에서 그리는 중(캔버스를 누른 채)이라 8초 동안 기다렸지만 끝나지 않아 실행하지 않았다. 잠시 뒤 같은 도구를 다시 부른다.';

/** 연결·끊김 때 api.run({type:'notice.show', level:'info', text})로 띄우는 상태 표시줄 알림 */
export const BRIDGE_NOTICES = {
  connected: 'Claude Code(MCP)가 이 탭에 연결되었습니다. Claude가 고친 내용이 바로 보입니다.',
  disconnected: 'Claude Code(MCP) 연결이 끊겼습니다. MCP 서버가 다시 뜨면 자동으로 연결합니다.',
} as const;

/** 소켓 사건 처리기. 브라우저 WebSocket·Node ws를 같은 모양으로 감싸려고 둔다 */
export interface BridgeSocketHandlers {
  onOpen(): void;
  /** 텍스트 프레임 본문 */
  onMessage(data: string): void;
  /** 닫힘·오류 모두 한 번만 부른다 */
  onClose(): void;
}

export interface BridgeSocket {
  send(data: string): void;
  close(): void;
}

export type BridgeSocketFactory = (url: string, handlers: BridgeSocketHandlers) => BridgeSocket;

export interface BridgeTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface BridgeClientDeps {
  readonly api: PxeDebugApi;
  readonly pageUrl: string;
  /** 같은 출처 BRIDGE_STATUS_PATH 조회. 실패하면 거부한다(다음 재시도 때 다시 부른다) */
  readonly fetchStatus: () => Promise<BridgeDevStatus>;
  /** `ws://${BRIDGE_HOST}:${port}/` 주소로 소켓을 연다 */
  readonly createSocket: BridgeSocketFactory;
  /** 상태가 바뀔 때마다(요청 처리로 lastLabel이 바뀔 때 포함) 부른다 */
  readonly onStatus: (status: BridgeClientStatus) => void;
  /** 생략하면 전역 setTimeout·clearTimeout */
  readonly timers?: BridgeTimers;
  /**
   * (개정 6) 사람이 캔버스를 누르고 있으면(획·이동·끌기 중) true. 브라우저 조립 코드는 canvasInput.isBusy를 넘긴다.
   * 생략하면 항상 false(기다리지 않는다)
   */
  readonly isBusy?: () => boolean;
  /** (개정 6) 기다린 시간을 재는 시계(밀리초). 생략하면 Date.now */
  readonly now?: () => number;
}

export interface BridgeClientHandle {
  status(): BridgeClientStatus;
  /** 타이머를 지우고 소켓을 닫고 idle이 된다. 다시 시작하지 않는다 */
  stop(): void;
}

/**
 * src/debug/bridge-client.ts. 브라우저 코드다. 모듈 최상위에서 DOM·window에 접근하지 않는다(Node 테스트가 가져다 쓴다).
 * src/mcp/를 값으로 가져오지 않는다
 */
export interface BridgeClientApi {
  /**
   * 바로 waiting으로 시작해 fetchStatus를 부른다. available이면 소켓을 열고, 열리면 BridgeHello를 보내고 connected가 된다.
   * 연결될 때(BRIDGE_NOTICES.connected)와 연결이 끊길 때(connected에서 벗어날 때만, BRIDGE_NOTICES.disconnected)
   * api.run({type:'notice.show', level:'info', text})으로 화면 알림을 띄운다. stop()으로 멈출 때는 알리지 않는다.
   * 요청은 Object.hasOwn(BRIDGE_METHODS, method)일 때만 api[method](...params)를 부르고(Promise면 기다린다) BridgeResponse로 답한다.
   * params의 최상위 null은 undefined로 바꿔 넘긴다(서버는 뒤쪽 undefined 인자를 잘라 보내고, JSON은 undefined를 나타내지 못한다).
   * 결과가 undefined면 null로 보낸다. 해석할 수 없는 메시지는 무시한다.
   * (개정 6) 실행 순서 규칙. 클라이언트는 받은 요청을 줄(FIFO) 하나로 관리한다.
   *   1) 허락되지 않은 method는 줄과 상관없이 바로 오류로 답한다.
   *   2) 줄이 비어 있고 (BRIDGE_WAIT_WHILE_BUSY[method]가 false 또는 isBusy()가 false)면 바로 실행한다.
   *   3) 그 밖에는 받은 시각(now())과 함께 줄 끝에 넣고, 확인 타이머가 없으면 BRIDGE_BUSY_POLL_MS 뒤로 건다.
   *   4) 확인 때마다 줄 앞에서부터: isBusy()가 false면 그 요청을 실행하고 다음으로 넘어간다(앞 요청의 응답을 기다리지 않고
   *      받은 순서대로 부른다. 훅 함수는 동기거나 run처럼 dispatch 결과만 기다리므로 부른 순서가 적용 순서다).
   *      isBusy()가 true면, 앞 요청이 읽기(false)면 실행하고 넘어가고, 기다리는 요청이면서 받은 지 BRIDGE_BUSY_WAIT_MS가
   *      지났으면 실행하지 않고 {ok: false, error: BRIDGE_BUSY_MESSAGE}로 답하고 넘어가며, 아니면 멈추고 다음 확인을 건다.
   *   5) 연결이 끊기거나 stop()하면 줄을 답 없이 버리고 확인 타이머를 지운다(서버가 끊김 오류로 답한다).
   * 끊기거나 서버가 없으면 BRIDGE_RETRY_MIN_MS부터 두 배씩, 최대 BRIDGE_RETRY_MAX_MS 간격으로 다시 시도한다
   */
  start(deps: BridgeClientDeps): BridgeClientHandle;
  /** host 끝에 연결 표시 요소(BRIDGE_UI)를 만들어 붙이고, 상태를 받아 그 요소를 갱신하는 함수를 돌려준다 */
  mountIndicator(host: HTMLElement): (status: BridgeClientStatus) => void;
  /** win.WebSocket으로 BridgeSocketFactory를 만든다(브라우저용) */
  domSocketFactory(win: Window): BridgeSocketFactory;
  /** win.fetch(BRIDGE_STATUS_PATH)로 BridgeDevStatus를 읽는 함수(브라우저용) */
  domStatusFetcher(win: Window): () => Promise<BridgeDevStatus>;
}

declare global {
  interface Window {
    __pxe?: PxeDebugApi;
  }
}
