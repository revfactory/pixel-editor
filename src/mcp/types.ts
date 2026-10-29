// mcp 계약 파일(개정 5): Claude Code가 에디터를 조작하는 MCP 서버의 대상 인터페이스, 도구 이름·커버리지 표,
// 브리지·경로 제한·서버 조립 API 형태, 상수.
// (개정 6) 실패 결과도 대상 변경 알림을 싣는다(McpToolKit.fail의 acquired, afterAcquire). 결과의 notice는 그 호출이 만든 알림만이다
// (changeInfo가 noticeSeq를 비교). editor_target 옮기기는 새 대상에 저장하지 않은 변경이 있으면 discard 없이는 거부한다.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
//
// src/mcp/는 Node에서만 실행된다(node --import tsx src/mcp/server.ts, .mcp.json). Node API(node:fs, ws)를 써도 된다.
// 대신 DOM을 참조하는 ui·render/renderer·main.ts·app/browser-files.ts를 가져오지 않는다. 가져와도 되는 것은
// core·tools·io·debug/hook.ts 구현과 각 계약 파일(*/types.ts)이다. 브라우저 코드는 이 파일을 `import type`으로만 가져온다.
// 이 폴더 코드는 console.log·console.info·console.debug를 쓰지 않는다(stdout은 MCP 프로토콜 전용). 로그는 console.error.
//
// 내보내기 규칙:
//   src/mcp/tool-kit.ts      → export const toolKit: McpToolKit
//   src/mcp/files.ts         → export const mcpFilesApi: McpFilesApi
//   src/mcp/bridge-server.ts → export const bridgeServerApi: BridgeServerApi
//   src/mcp/headless.ts      → export const headlessTargetApi: HeadlessTargetApi
//   src/mcp/router.ts        → export const targetRouterApi: TargetRouterApi
//   src/mcp/dev-status.ts    → export const devStatusApi: DevStatusApi        (vite.config.ts가 플러그인으로 쓴다)
//   src/mcp/tools-doc.ts     → export const docTools: McpToolGroup
//   src/mcp/tools-draw.ts    → export const drawTools: McpToolGroup
//   src/mcp/tools-struct.ts  → export const structTools: McpToolGroup
//   src/mcp/tools-read.ts    → export const readTools: McpToolGroup
//   src/mcp/tools-file.ts    → export const fileTools: McpToolGroup
//   src/mcp/create-server.ts → export const mcpServerFactory: McpServerFactoryApi
//   src/mcp/runtime.ts       → export const mcpRuntime: McpRuntimeApi
//   src/mcp/server.ts        → 진입점. 내보내는 이름 없음(.mcp.json·npm run mcp가 실행한다)
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Plugin } from 'vite';
import type { z } from 'zod';
import type { Action, ActionResult, EditorStore, Point, RGBA } from '../core/types';
import type { BridgeMethod, DebugSummary, PxeDebugApi } from '../debug/types';

export type {
  BridgeClientMessage,
  BridgeDevStatus,
  BridgeHello,
  BridgeMethod,
  BridgeRequest,
  BridgeResponse,
  BridgeServerMessage,
} from '../debug/types';

// ─────────────────────────────────────────────────────────────
// 1. 서버 정보와 안내문
// ─────────────────────────────────────────────────────────────

/** .mcp.json의 서버 이름과 같다. Claude Code에서 도구가 mcp__pixel-editor__{도구 이름}으로 보인다 */
export const MCP_SERVER_NAME = 'pixel-editor';
export const MCP_SERVER_VERSION = '0.1.0';

/** 파일 도구의 기준 폴더를 바꾸는 환경 변수. 없으면 src/mcp/의 두 단계 위(프로젝트 루트) */
export const MCP_ROOT_ENV = 'PXE_MCP_ROOT';
/** 시작 대상 모드를 정하는 환경 변수(auto·headless·live). 없거나 다른 값이면 auto */
export const MCP_TARGET_ENV = 'PXE_MCP_TARGET';

/**
 * new McpServer(info, { instructions })에 넣는 안내문(2,000자 이내). Claude Code가 서버를 붙일 때 문맥에 싣는다.
 * 도구 설명과 어긋나면 안 되므로 도구 이름·규칙을 바꾸면 이 문구도 함께 고친다
 */
export const MCP_SERVER_INSTRUCTIONS = [
  '게임용 픽셀(도트) 에디터를 조작하는 서버다. 사람이 에디터 화면에서 하는 일(그리기, 레이어·프레임, 팔레트, 외곽선, 색 교체, 미리보기, 저장·내보내기)을 모두 도구로 할 수 있다.',
  '좌표: 왼쪽 위가 (0,0)이고 x는 오른쪽, y는 아래로 늘어나는 0부터의 정수다. 문서 크기는 editor_status로 확인한다.',
  "색: '#rrggbb' 또는 '#rrggbbaa'. 투명은 '#00000000'. 읽기 도구도 같은 형식으로 돌려주므로 읽은 값을 그대로 다시 넣을 수 있다.",
  '레이어 번호는 0이 맨 아래다(에디터 화면의 레이어 패널은 위에서부터 보여 준다). 프레임 번호는 0부터다. layer·frame을 생략하면 활성 레이어·프레임이다.',
  '대상: npm run dev로 연 브라우저 에디터 탭이 연결되어 있으면 그 탭(live)을 바로 고치고, 없으면 서버 안의 헤드리스 에디터(headless)를 고친다. 모든 결과의 target 값이 실제로 고친 곳이다. 두 대상의 문서는 서로 다르다. editor_target으로 대상을 고정하거나 문서를 옮긴다. 헤드리스 문서는 서버가 끝나면 사라지므로 project_save로 저장한다.',
  "live에서 사람이 캔버스를 누르고 있으면 문서를 바꾸는 호출은 손을 뗄 때까지(최대 8초) 기다린다. 넘으면 '그리는 중' 오류이니 잠시 뒤 다시 부른다. 자동 저장 복원 배너는 editor_status의 summary.autosave로 보이며, autosave_resolve는 사용자가 원할 때만 부른다.",
  '실행 취소: 문서를 바꾸는 도구 호출 하나가 실행 취소 한 단계다(edit_undo). 선택 영역·활성 레이어·프레임은 되돌리지 않으므로 결과의 selection·activeLayerIndex·activeFrame을 확인한다.',
  '기본 팔레트 15색에 참고 화풍 8색(#080808, #08f8f8, #c808f8, #f8f8f8, #c8c8d8, #181828, #f8e8c8, #f8d808)이 이미 있다. summary.palette에 없는 색만 palette_edit로 더한다.',
  "권장 순서: editor_status → doc_new → draw_pixel_map으로 실루엣 → view_image로 확인 → effect_outline(바깥쪽, 먼저 '#080808' 다음 '#08f8f8') → frame_edit duplicate와 draw_pixel_map으로 동작 프레임 → view_image {frame:'all', maxSize: 1024, grid: false} → export_sheet. effect_replace_color는 문서를 직접 바꾸므로 원본 색 결과가 필요하면 먼저 export_sheet·project_save로 내보낸다.",
  '그림을 고칠 때는 read_pixel_map으로 읽은 행을 고쳐 draw_pixel_map으로 다시 칠한다. 펜·채우기·도형은 draw_stroke가 실제 도구 경로(픽셀 퍼펙트·대칭 옵션 포함)로 그린다.',
  "파일 경로는 프로젝트 폴더 기준 상대 경로다(예: 'exports/hero-sheet.png'). 폴더 밖 경로는 거부한다. 같은 이름 파일은 overwrite: true일 때만 덮어쓴다.",
].join('\n');

// ─────────────────────────────────────────────────────────────
// 2. 도구 이름과 묶음
// ─────────────────────────────────────────────────────────────

/** 서버가 등록하는 도구 전체(31개). 등록 코드와 커버리지 표가 모두 이 이름만 쓴다 */
export const MCP_TOOL_NAMES = [
  'editor_status',
  'editor_target',
  'doc_new',
  'doc_rename',
  'edit_undo',
  'edit_redo',
  'notice_set',
  'autosave_resolve',
  'draw_pixel_map',
  'draw_stroke',
  'selection_edit',
  'effect_outline',
  'effect_replace_color',
  'color_set',
  'tool_set',
  'layer_edit',
  'frame_edit',
  'palette_edit',
  'view_set',
  'onion_set',
  'preview_set',
  'read_pixel_map',
  'pixel_read',
  'cel_inspect',
  'view_image',
  'project_save',
  'project_open',
  'export_png',
  'export_sheet',
  'palette_save',
  'palette_load',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** 도구 묶음 = 구현 파일 하나(src/mcp/tools-{묶음}.ts) */
export type McpToolGroupId = 'doc' | 'draw' | 'struct' | 'read' | 'file';

/** 묶음별 도구. 각 tools-*.ts는 정확히 이 목록을 등록한다(빠짐·추가 없음) */
export const MCP_TOOL_GROUPS: Readonly<Record<McpToolGroupId, readonly McpToolName[]>> = {
  doc: ['editor_status', 'editor_target', 'doc_new', 'doc_rename', 'edit_undo', 'edit_redo', 'notice_set', 'autosave_resolve'],
  draw: ['draw_pixel_map', 'draw_stroke', 'selection_edit', 'effect_outline', 'effect_replace_color', 'color_set', 'tool_set'],
  struct: ['layer_edit', 'frame_edit', 'palette_edit', 'view_set', 'onion_set', 'preview_set'],
  read: ['read_pixel_map', 'pixel_read', 'cel_inspect', 'view_image'],
  file: ['project_save', 'project_open', 'export_png', 'export_sheet', 'palette_save', 'palette_load'],
};

/**
 * 묶음별 도구 정의 크기 상한: 그 묶음 도구만 등록한 서버의 listTools() 결과 tools 배열을
 * JSON.stringify(tools, null, 2)로 만든 문자열 길이. 다섯 값의 합 41,100자 ÷ 3.5 ≈ 11,743으로,
 * MCP 검토 M3 기준(approxToolTokens = 전체 길이 ÷ 3.5 ≤ 12,000)을 지킨다. 설계 때 실제 SDK 1.32.2로 잰 값
 * (이 파일의 title·주석 규칙, 계획의 입력 스키마, 도구 설명 200자·매개변수 설명 30자에서 doc 7,053, draw 11,476,
 * struct 8,977, read 6,305, file 6,706)보다 조금 크게 잡았다. 도구 설명은 평균 200자 안팎, 매개변수 설명은 30자 안팎으로 쓴다
 */
export const MCP_TOOL_JSON_BUDGET: Readonly<Record<McpToolGroupId, number>> = {
  doc: 7200,
  draw: 11600,
  struct: 9100,
  read: 6400,
  file: 6800,
};

/**
 * 도구 표시 이름과 주석(annotations). 등록할 때 title은 이 값, annotations는
 * readOnly면 { readOnlyHint: true }, 아니면 { destructiveHint: destructive }로 넣는다.
 * destructive: 문서를 통째로 바꾸거나 지우는 동작이 있는 도구(새 문서, 프로젝트 열기, 대상 문서 옮기기, 레이어·프레임 삭제)
 */
export interface McpToolInfo {
  readonly title: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
}

export const MCP_TOOL_INFO: Readonly<Record<McpToolName, McpToolInfo>> = {
  editor_status: { title: '에디터 상태', readOnly: true, destructive: false },
  editor_target: { title: '대상 전환', readOnly: false, destructive: true },
  doc_new: { title: '새 문서', readOnly: false, destructive: true },
  doc_rename: { title: '문서 이름', readOnly: false, destructive: false },
  edit_undo: { title: '실행 취소', readOnly: false, destructive: false },
  edit_redo: { title: '다시 실행', readOnly: false, destructive: false },
  notice_set: { title: '알림 표시', readOnly: false, destructive: false },
  autosave_resolve: { title: '자동 저장 복원', readOnly: false, destructive: false },
  draw_pixel_map: { title: '화소 격자 그리기', readOnly: false, destructive: false },
  draw_stroke: { title: '도구로 획 긋기', readOnly: false, destructive: false },
  selection_edit: { title: '선택 영역', readOnly: false, destructive: false },
  effect_outline: { title: '외곽선', readOnly: false, destructive: false },
  effect_replace_color: { title: '색 교체', readOnly: false, destructive: false },
  color_set: { title: '주 색·보조 색', readOnly: false, destructive: false },
  tool_set: { title: '도구·옵션', readOnly: false, destructive: false },
  layer_edit: { title: '레이어 편집', readOnly: false, destructive: true },
  frame_edit: { title: '프레임 편집', readOnly: false, destructive: true },
  palette_edit: { title: '팔레트 편집', readOnly: false, destructive: false },
  view_set: { title: '화면 보기', readOnly: false, destructive: false },
  onion_set: { title: '어니언 스킨', readOnly: false, destructive: false },
  preview_set: { title: '미리보기 재생', readOnly: false, destructive: false },
  read_pixel_map: { title: '화소 격자 읽기', readOnly: true, destructive: false },
  pixel_read: { title: '화소 읽기', readOnly: true, destructive: false },
  cel_inspect: { title: '셀 통계', readOnly: true, destructive: false },
  view_image: { title: '미리보기 이미지', readOnly: true, destructive: false },
  project_save: { title: '프로젝트 저장', readOnly: false, destructive: false },
  project_open: { title: '프로젝트 열기', readOnly: false, destructive: true },
  export_png: { title: 'PNG 내보내기', readOnly: false, destructive: false },
  export_sheet: { title: '시트 내보내기', readOnly: false, destructive: false },
  palette_save: { title: '팔레트 저장', readOnly: false, destructive: false },
  palette_load: { title: '팔레트 불러오기', readOnly: false, destructive: false },
};

// ─────────────────────────────────────────────────────────────
// 3. 커버리지 표: 에디터 기능(액션·훅 함수)마다 그것을 노출하는 도구, 또는 제외 사유
//    한 줄에 하나씩 `'키': { tool: '도구' }` 또는 `키: { excluded: '이유' }` 형식으로 쓴다(mcp-coverage.mjs가 읽는다).
//    제외는 사람 포인터·화면 좌표에만 의미가 있는 것만 허용한다(pixel-mcp 스킬 2절).
// ─────────────────────────────────────────────────────────────

export type McpCoverage = { readonly tool: McpToolName } | { readonly excluded: string };

export const MCP_ACTION_COVERAGE: Readonly<Record<Action['type'], McpCoverage>> = {
  'tool.select': { tool: 'tool_set' },
  'toolOptions.set': { tool: 'tool_set' },
  'color.setPrimary': { tool: 'color_set' },
  'color.setSecondary': { tool: 'color_set' },
  'color.swap': { tool: 'color_set' },
  'edit.undo': { tool: 'edit_undo' },
  'edit.redo': { tool: 'edit_redo' },
  'selection.set': { tool: 'selection_edit' },
  'selection.selectAll': { tool: 'selection_edit' },
  'selection.clear': { tool: 'selection_edit' },
  'selection.delete': { tool: 'selection_edit' },
  'document.new': { tool: 'doc_new' },
  'document.replace': { tool: 'project_open' },
  'document.rename': { tool: 'doc_rename' },
  'layer.add': { tool: 'layer_edit' },
  'layer.remove': { tool: 'layer_edit' },
  'layer.move': { tool: 'layer_edit' },
  'layer.select': { tool: 'layer_edit' },
  'layer.setProps': { tool: 'layer_edit' },
  'frame.add': { tool: 'frame_edit' },
  'frame.duplicate': { tool: 'frame_edit' },
  'frame.remove': { tool: 'frame_edit' },
  'frame.move': { tool: 'frame_edit' },
  'frame.select': { tool: 'frame_edit' },
  'frame.prev': { tool: 'frame_edit' },
  'frame.next': { tool: 'frame_edit' },
  'frame.setDuration': { tool: 'frame_edit' },
  'palette.add': { tool: 'palette_edit' },
  'palette.remove': { tool: 'palette_edit' },
  'palette.move': { tool: 'palette_edit' },
  'palette.update': { tool: 'palette_edit' },
  'palette.set': { tool: 'palette_edit' },
  'view.set': { tool: 'view_set' },
  'view.zoomIn': { tool: 'view_set' },
  'view.zoomOut': { tool: 'view_set' },
  'view.toggleGrid': { tool: 'view_set' },
  'hover.set': { excluded: '사람 포인터가 캔버스 위에서 가리키는 화소(커서 미리보기)라 화면 포인터가 없는 MCP 클라이언트에는 해당 동작이 없다' },
  'onion.toggle': { tool: 'onion_set' },
  'onion.set': { tool: 'onion_set' },
  'preview.togglePlay': { tool: 'preview_set' },
  'preview.set': { tool: 'preview_set' },
  'effects.set': { tool: 'effect_outline' },
  'outline.apply': { tool: 'effect_outline' },
  'colorReplace.apply': { tool: 'effect_replace_color' },
  'notice.show': { tool: 'notice_set' },
  'notice.clear': { tool: 'notice_set' },
  'file.new': { tool: 'doc_new' },
  'file.open': { tool: 'project_open' },
  'file.save': { tool: 'project_save' },
  'file.exportPng': { tool: 'export_png' },
  'file.exportSheet': { tool: 'export_sheet' },
  'palette.import': { tool: 'palette_load' },
  'palette.export': { tool: 'palette_save' },
  'autosave.restore': { tool: 'autosave_resolve' },
  'autosave.discard': { tool: 'autosave_resolve' },
};

// run은 액션을 실행하는 거의 모든 도구가 쓴다. 표에는 대표로 doc_new를 적고, 액션별 연결은 MCP_ACTION_COVERAGE가 맡는다.
// effects.set은 effect_outline·effect_replace_color 둘 다 적용 전에 부르며 표에는 effect_outline을 적었다.
export const MCP_HOOK_COVERAGE: Readonly<Record<Exclude<keyof PxeDebugApi, 'version'>, McpCoverage>> = {
  summary: { tool: 'editor_status' },
  getPixel: { tool: 'pixel_read' },
  getCompositePixel: { tool: 'pixel_read' },
  celHash: { tool: 'cel_inspect' },
  celCopy: { tool: 'export_png' },
  alphaStats: { tool: 'cel_inspect' },
  colorCounts: { tool: 'cel_inspect' },
  pixelToClient: { excluded: '브라우저 화면의 클라이언트 좌표(사람 포인터로 누를 위치)라 화소 좌표로 일하는 MCP 클라이언트에는 쓸 곳이 없다' },
  run: { tool: 'doc_new' },
  stroke: { tool: 'draw_stroke' },
  exportPng: { tool: 'export_png' },
  exportSheet: { tool: 'export_sheet' },
  savePalette: { tool: 'palette_save' },
  loadPalette: { tool: 'palette_load' },
  saveProject: { tool: 'project_save' },
  loadProject: { tool: 'project_open' },
  drawPixelMap: { tool: 'draw_pixel_map' },
  readPixelMap: { tool: 'read_pixel_map' },
  previewImage: { tool: 'view_image' },
};

// ─────────────────────────────────────────────────────────────
// 4. 대상(헤드리스·실시간): 도구 계층은 어느 대상인지 모르고 이 인터페이스만 쓴다
// ─────────────────────────────────────────────────────────────

export type TargetKind = 'headless' | 'live';
/** auto: 호환되는 브라우저 탭이 연결되어 있으면 live, 없으면 headless */
export type TargetMode = 'auto' | TargetKind;

type AsyncFn<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;

/** PxeDebugApi의 브리지 함수(BridgeMethod)를 Promise로 감싼 모양. 훅 함수가 늘면 자동으로 따라 는다 */
export type AsyncDebugApi = { readonly [K in BridgeMethod]: AsyncFn<PxeDebugApi[K]> };

/**
 * 도구가 일하는 에디터 하나. 훅 함수가 던진 Error·ok=false 결과는 그대로 전달한다(Error는 거부된 Promise).
 * 실시간 대상은 인자와 결과가 JSON으로 오간다. 그래서 run에 document.replace(PixelDocument는 JSON이 아니다)를 넣지 않는다.
 * 문서를 통째로 바꿀 때는 loadProject를 쓴다.
 * 실시간 대상(bridge-server.ts)은 탭이 보낸 결과 JSON을 실행 중 검사 없이 그 훅 함수의 반환 타입으로 넘긴다(B40).
 * 그래서 BridgeMethod 함수의 인자·반환 값은 JSON으로 왕복되는 값(문자열·수·boolean·null·배열·일반 객체)이어야 한다.
 * Uint8Array·Map·Date·undefined가 든 값을 돌려주도록 훅을 바꾸면 타입 검사가 잡지 못하므로, 그 변경을 하는 항목이
 * 브리지 왕복(live.test.ts 방식) 테스트를 함께 더한다
 */
export interface EditorTarget extends AsyncDebugApi {
  readonly kind: TargetKind;
  /** 사람이 읽을 설명. 헤드리스는 '헤드리스', 실시간은 탭 주소 */
  readonly label: string;
}

/** src/mcp/headless.ts가 Node에서 조립한 에디터 엔진 */
export interface HeadlessEngine {
  readonly api: PxeDebugApi;
  readonly store: EditorStore;
}

/** src/mcp/headless.ts */
export interface HeadlessTargetApi {
  /**
   * DEFAULT_DOC_SIZE 정사각 새 문서로 storeApi 저장소, toolRegistryApi 도구, 도구 문맥(main.ts의 createAppCore와 같은 모양),
   * 디스패처(CoreAction은 actionsApi.apply, FileAction은 실행하지 않고 ok=false와 '실시간 대상(브라우저 탭)에서만' 안내),
   * 가짜 화면 크기(renderer.metrics), previewFrame(활성 프레임)을 만들어 debugApi.install(deps, {})로 훅을 받는다
   */
  createEngine(): HeadlessEngine;
  /** 동기 훅을 EditorTarget으로 감싼다(BridgeMethod마다 async 함수 하나). 테스트의 가짜 브라우저도 이것을 쓴다 */
  toTarget(api: PxeDebugApi, kind: TargetKind, label: string): EditorTarget;
  /** toTarget(createEngine().api, 'headless', '헤드리스') */
  create(): EditorTarget;
}

// ─────────────────────────────────────────────────────────────
// 5. 실시간 연결(브리지 서버). 브라우저 쪽 형식·상수는 src/debug/types.ts(BRIDGE_*, Bridge*)
// ─────────────────────────────────────────────────────────────

/** 요청 하나를 기다리는 최대 시간. 넘으면 그 요청은 '탭이 응답하지 않았다'는 Error로 끝난다 */
export const BRIDGE_REQUEST_TIMEOUT_MS = 10000;

/** WebSocket 핸드셰이크 Origin 허용 형식(new RegExp로 쓴다). Origin이 없거나 맞지 않으면 403으로 거절한다 */
export const BRIDGE_ALLOWED_ORIGIN_PATTERN = '^http://(localhost|127\\.0\\.0\\.1)(:\\d{1,5})?$';

/** 브리지 HTTP 포트의 GET BRIDGE_HEALTH_PATH 응답 본문 */
export interface BridgeHealth {
  readonly name: 'pixel-editor-mcp';
  /** 서버가 기대하는 훅 버전(PXE_HOOK_VERSION) */
  readonly hookVersion: number;
}

export interface LiveTab {
  /** 서버가 접속마다 1부터 붙이는 번호 */
  readonly id: number;
  readonly pageUrl: string;
  /** hello를 받은 시각(ISO 8601) */
  readonly connectedAt: string;
  readonly hookVersion: number;
  /** hookVersion이 PXE_HOOK_VERSION과 같으면 true. 아니면 그 탭을 대상으로 쓰지 않는다 */
  readonly compatible: boolean;
}

export interface BridgeServerOptions {
  /** 0이면 운영체제가 빈 포트를 고른다(테스트용) */
  readonly port: number;
  /** 기본 BRIDGE_HOST. 다른 주소는 받지 않는다(127.0.0.1에만 연다) */
  readonly host?: string;
  /** 기본 BRIDGE_REQUEST_TIMEOUT_MS */
  readonly requestTimeoutMs?: number;
  /** 기본 console.error */
  readonly log?: (line: string) => void;
}

export interface BridgeServer {
  /** 실제로 연 포트(열지 못했으면 요청한 포트) */
  port(): number;
  listening(): boolean;
  /** 열지 못한 이유(한국어, 포트 번호와 PXE_MCP_PORT 안내 포함). 열었으면 null */
  error(): string | null;
  /** hello를 보낸 탭, 접속 순서 */
  tabs(): readonly LiveTab[];
  /**
   * 가장 최근에 접속한 호환 탭의 대상. 없으면 null. label(MCP 도구 이름)은 요청의 BridgeRequest.label로 보낸다.
   * 대상 함수는 인자 배열의 뒤쪽 undefined를 잘라 params로 보내고 BridgeResponse를 기다린다. 응답 ok=false면 그 error 문구의 Error,
   * 시간 초과·연결 끊김이면 탭을 다시 열거나 새로 고치라는 안내가 든 Error로 거부한다
   */
  target(label?: string): EditorTarget | null;
  /** 탭이 접속(hello)하거나 끊길 때 부른다. 구독 해제 함수를 돌려준다 */
  onTabsChanged(listener: () => void): () => void;
  /** 모든 연결과 대기 중 요청을 끝내고(대기 요청은 거부) 포트를 닫는다 */
  close(): Promise<void>;
}

/** src/mcp/bridge-server.ts */
export interface BridgeServerApi {
  /**
   * HTTP 서버 하나에 GET BRIDGE_HEALTH_PATH(200, BridgeHealth JSON)와 WebSocket 업그레이드를 함께 받는다. 다른 요청은 404.
   * 업그레이드는 isAllowedOrigin이 true일 때만 받는다. 거부하지 않는다: 포트를 열지 못하면(EADDRINUSE 등) listening()=false와 error()로 알린다
   */
  start(opts: BridgeServerOptions): Promise<BridgeServer>;
  /** env[BRIDGE_PORT_ENV]가 1~65535 정수 문자열이면 그 값, 아니면 BRIDGE_DEFAULT_PORT */
  portFromEnv(env: Readonly<Record<string, string | undefined>>): number;
  /** BRIDGE_ALLOWED_ORIGIN_PATTERN에 맞으면 true. undefined·빈 문자열은 false */
  isAllowedOrigin(origin: string | undefined): boolean;
}

/** src/mcp/dev-status.ts: Vite 개발 서버가 BRIDGE_STATUS_PATH에 답하게 하는 플러그인 */
export interface DevStatusApi {
  /**
   * apply 'serve' 플러그인. configureServer에서 BRIDGE_STATUS_PATH GET에 항상 200과 BridgeDevStatus JSON으로 답한다.
   * port는 bridgeServerApi.portFromEnv(env 또는 process.env), available은 probe 결과다
   */
  vitePlugin(env?: Readonly<Record<string, string | undefined>>): Plugin;
  /** http://127.0.0.1:port BRIDGE_HEALTH_PATH가 timeoutMs(기본 DEV_STATUS_PROBE_TIMEOUT_MS) 안에 name 'pixel-editor-mcp'로 답하면 true */
  probe(port: number, timeoutMs?: number): Promise<boolean>;
}

export const DEV_STATUS_PROBE_TIMEOUT_MS = 300;

// ─────────────────────────────────────────────────────────────
// 6. 대상 고르기(라우터)
// ─────────────────────────────────────────────────────────────

export interface TargetStatus {
  readonly mode: TargetMode;
  /** 지금 도구를 부르면 쓸 대상. mode가 live인데 호환 탭이 없으면 null */
  readonly current: TargetKind | null;
  /** 왜 그 대상인지(한국어). 탭이 없으면 npm run dev 탭을 열라는 안내, 포트 사용 중이면 그 사실과 PXE_MCP_PORT 안내 */
  readonly reason: string;
  readonly live: {
    readonly port: number;
    readonly listening: boolean;
    readonly error: string | null;
    readonly tabs: readonly LiveTab[];
  };
}

export interface TargetAcquired {
  readonly target: EditorTarget;
  /**
   * 바로 앞 acquire와 대상이 달라졌으면 그 사실을 알리는 문구, 아니면 null. 달라진 경우:
   * 종류가 바뀜(예: 탭 연결이 끊겨 헤드리스로 돌아왔다), 또는 (개정 6) 둘 다 live인데 탭이 바뀜
   * (bridge.tabs()에서 가장 최근에 접속한 호환 탭의 LiveTab.id가 앞 acquire 때와 다름. 사용자가 탭을 하나 더 열었거나 새로 고침).
   * 탭이 바뀐 문구에는 '다른 브라우저 탭', 새 탭 주소, 앞 탭과 다른 문서라는 사실을 넣는다.
   * router는 acquire에서 기억한 값을 바로 바꾸므로, 도구는 성공·실패 결과 모두에 이 값을 실어야 한다(McpToolKit.ok·fail·afterAcquire)
   */
  readonly switched: string | null;
}

/** (개정 6) TargetRouter.setMode의 선택 사항 */
export interface TargetSwitchOptions {
  /** true면 바꾸기 전 대상의 문서를 새 대상으로 옮긴다(기본 false) */
  readonly transfer?: boolean;
  /** true면 새 대상의 저장하지 않은 변경(summary().dirty)을 버리고 옮긴다(기본 false). transfer가 true일 때만 뜻이 있다 */
  readonly discard?: boolean;
}

/**
 * (개정 6) 옮기기를 거부할 때(새 대상이 dirty, discard 없음) TargetSwitchResult.message의 시작 문구.
 * 뒤에 새 대상 설명과 고칠 방법(그 대상에서 project_save로 먼저 저장하거나 discard: true)을 잇는다
 */
export const TARGET_TRANSFER_DIRTY_MESSAGE = '옮길 곳의 문서에 저장하지 않은 변경이 있어 대상 모드와 문서를 바꾸지 않았다.';

export interface TargetSwitchResult {
  readonly ok: boolean;
  readonly message: string;
  /** 문서를 옮겼으면 true */
  readonly transferred: boolean;
  readonly status: TargetStatus;
}

export interface TargetRouter {
  /**
   * 도구 한 번 호출에 쓸 대상. mode가 live인데 호환 탭이 없으면 Error(문구: npm run dev로 연 에디터 탭을 열거나
   * 새로 고치라는 안내와 editor_target {mode:'auto'} 안내). headless 대상은 처음 필요할 때 한 번 만든다
   */
  acquire(tool: McpToolName): TargetAcquired;
  status(): TargetStatus;
  /**
   * 모드를 바꾼다. live인데 호환 탭이 없으면 바꾸지 않고 ok=false. transfer가 true면 바꾸기 전 대상의 saveProject()를
   * 바꾼 뒤 대상의 loadProject(text, {markDirty: true})에 넣는다(두 대상이 같으면 옮기지 않는다). 옮긴 문서는 파일로 저장된 적이
   * 없으므로 새 대상의 dirty가 true다. 옮기기에 실패하면 모드는 바뀐 채 ok=false와 이유.
   * (개정 6) transfer가 true이고 두 대상이 다르면, 모드를 바꾸기 전에 새 대상의 summary()를 읽어 dirty가 true이고 discard가
   * true가 아니면 모드를 바꾸지 않고(status().mode 그대로) ok=false, transferred false, message는
   * TARGET_TRANSFER_DIRTY_MESSAGE로 시작한다. summary()가 실패하면 그 이유로 같은 방식(모드 그대로) ok=false
   */
  setMode(mode: TargetMode, opts?: TargetSwitchOptions): Promise<TargetSwitchResult>;
}

export interface TargetRouterDeps {
  /** null이면 실시간 연결 없이 헤드리스만 쓴다 */
  readonly bridge: BridgeServer | null;
  readonly createHeadless: () => EditorTarget;
  /** 기본 'auto' */
  readonly initialMode?: TargetMode;
}

/** src/mcp/router.ts */
export interface TargetRouterApi {
  create(deps: TargetRouterDeps): TargetRouter;
}

// ─────────────────────────────────────────────────────────────
// 7. 경로 제한 파일 입출력. MCP 서버의 파일 쓰기는 Claude Code의 파일 권한 확인을 거치지 않으므로 여기서 막는다
// ─────────────────────────────────────────────────────────────

/** readText가 읽는 최대 크기(바이트). 넘으면 Error */
export const MCP_READ_MAX_BYTES = 32 * 1024 * 1024;

export interface McpWriteResult {
  /** 쓴 파일의 절대 경로 */
  readonly path: string;
  readonly bytes: number;
}

export interface McpFiles {
  /** 절대 경로(정규화). 모든 경로는 이 폴더 안이어야 한다 */
  readonly root: string;
  /**
   * 상대 경로는 root 기준, 절대 경로는 그대로 풀어 정규화한다. 결과가 root 밖이면(.., 다른 절대 경로,
   * 존재하는 가장 가까운 상위 폴더의 실제 경로(realpath)가 root 밖인 심볼릭 링크 포함)
   * Error(문구에 받은 경로와 root, '프로젝트 폴더 기준 상대 경로를 쓰라'는 안내).
   * 빈 경로(공백만 포함)면 Error(문구에 '경로가 비어 있다'와 같은 안내. 받은 경로가 비어 있으므로 경로·root는 넣지 않아도 된다)
   */
  resolve(path: string): string;
  /**
   * 쓰기 전 점검: resolve, 이미 파일이 있고 overwrite가 false면 Error(문구에 기존 파일의 절대 경로와 overwrite: true 안내),
   * 그 경로가 폴더면 Error. 통과하면 절대 경로. 파일을 만들거나 바꾸지 않는다
   */
  checkWritable(path: string, overwrite: boolean): Promise<string>;
  /** checkWritable 뒤 부모 폴더를 만들고(recursive) 쓴다. 문자열은 UTF-8 */
  write(path: string, data: Uint8Array | string, overwrite: boolean): Promise<McpWriteResult>;
  /** resolve 뒤 UTF-8로 읽는다. 없으면 Error(절대 경로 포함), MCP_READ_MAX_BYTES를 넘으면 Error */
  readText(path: string): Promise<string>;
}

/** src/mcp/files.ts */
export interface McpFilesApi {
  /** root는 절대 경로여야 한다(아니면 Error). 실제 경로(realpath)로 바꿔 둔다 */
  create(root: string): McpFiles;
}

// ─────────────────────────────────────────────────────────────
// 8. 도구 공통 도우미와 도구 묶음
// ─────────────────────────────────────────────────────────────

/** 도구 결과 JSON에 덧붙이는 값 */
export type McpResultBody = Readonly<Record<string, unknown>>;

/** 입력 스키마 조각. 모두 .describe()가 붙어 있다(MCP 검토 M4: 매개변수 설명) */
export interface McpSchemaKit {
  /** STRICT_HEX_PATTERN 문자열. 형식이 틀리면 "색은 '#rrggbb' 또는 '#rrggbbaa' 형식이다(예: '#08f8f8', 투명 '#00000000')" 문구 */
  color(description: string): z.ZodString;
  /** 선택 사항 레이어 번호 0~255. 설명: 0이 맨 아래, 생략하면 활성 레이어 */
  layer(): z.ZodOptional<z.ZodNumber>;
  /** 선택 사항 프레임 번호 0~9999. 설명: 0부터, 생략하면 활성 프레임 */
  frame(): z.ZodOptional<z.ZodNumber>;
  /** 프로젝트 폴더 기준 상대 경로 문자열 1~512자 */
  path(description: string): z.ZodString;
  /** 선택 사항 boolean. 설명: 같은 이름 파일이 있을 때 true면 덮어쓴다(기본 false) */
  overwrite(): z.ZodOptional<z.ZodBoolean>;
}

/** src/mcp/tool-kit.ts */
export interface McpToolKit {
  readonly schemas: McpSchemaKit;
  /**
   * 성공 결과. 본문 = { ok: true, target: acquired.target.kind, ...body }에 acquired.switched가 있으면 targetSwitched를 더한다.
   * content는 본문의 JSON.stringify 한 덩어리(text), structuredContent는 같은 객체. acquired가 null이면 target을 넣지 않는다
   */
  ok(acquired: TargetAcquired | null, body?: McpResultBody): CallToolResult;
  /**
   * 실패 결과. isError true, content는 문구 텍스트 하나, structuredContent { ok: false, error: 문구 }.
   * 문구는 message다. (개정 6) acquired가 있고 acquired.switched가 null이 아니면 문구가
   * `대상이 바뀌었다: ${switched}\n이번 호출은 실패했다: ${message}`이고 structuredContent에 targetSwitched: switched를 더한다.
   * acquire 뒤의 모든 실패는 acquired를 넘긴다(13-2절 1). acquire 전 실패(스키마 밖 검사 등)는 생략한다
   */
  fail(message: string, acquired?: TargetAcquired | null): CallToolResult;
  /** 이미지 결과. content = [image(PNG base64, image/png), text(ok와 같은 본문 JSON)], structuredContent는 본문 */
  image(acquired: TargetAcquired, pngBase64: string, body?: McpResultBody): CallToolResult;
  /** 처리 함수를 감싼다. 던진 Error는 fail(message)로, 그 밖의 값은 fail(String(값))으로 바꾼다. 서버 프로세스를 끝내지 않는다 */
  guard<A>(handler: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult>;
  /**
   * (개정 6) acquire 바로 뒤의 나머지 처리를 감싼다. run이 던진 Error(탭 응답 없음, 훅 Error, expectOk 등)는
   * fail(message, acquired)로, 그 밖의 값은 fail(String(값), acquired)로 바꾼다. 처리 함수의 모양:
   * `const acq = router.acquire(name); return kit.afterAcquire(acq, async () => { … return kit.fail(문구, acq) … })`
   */
  afterAcquire(acquired: TargetAcquired, run: () => Promise<CallToolResult>): Promise<CallToolResult>;
  /**
   * 문서를 바꾸는 도구의 공통 결과 필드. target.summary()를 다시 읽어
   * { changed: revision이 before와 다르면 true, revision, undoDepth, redoDepth, dirty, notice }를 돌려준다.
   * (개정 6) notice는 after.noticeSeq가 before.noticeSeq와 다를 때만 after.notice(알림을 지웠으면 null), 같으면 null이다.
   * 상태 표시줄에 남아 있는 앞 호출의 알림을 이번 호출 결과로 오해하지 않게 한다
   */
  changeInfo(target: EditorTarget, before: DebugSummary): Promise<McpResultBody>;
  /** STRICT_HEX_PATTERN 색을 RGBA로. 형식이 틀리면 schemas.color와 같은 문구의 Error */
  hexToRgba(hex: string): RGBA;
  /**
   * layer가 undefined면 null. 범위 밖이면 "레이어 N이 없다. 있는 레이어: 0 '이름'(id), 1 …(0이 맨 아래)" 문구.
   * 이 인터페이스의 문구 예에서 N·(x, y) 뒤 조사 '이'·'가'는 숫자 끝 발음에 맞춰 고른다(예: '레이어 1이 없다', '레이어 5가 없다',
   * '(32, 0)이 문서 밖이다'). 테스트는 조사를 뺀 부분 문자열로 확인한다
   */
  layerError(summary: DebugSummary, layer: number | undefined): string | null;
  /** frame이 undefined면 null. 범위 밖이면 "프레임 N이 없다. 프레임은 0~M이다(모두 K개)" 문구(조사는 layerError와 같은 규칙) */
  frameError(summary: DebugSummary, frame: number | undefined): string | null;
  /** 문서 밖이면 "{what} (x, y)가 문서 밖이다. x는 0~W−1, y는 0~H−1이어야 한다(문서 W×H)" 문구(조사는 layerError와 같은 규칙), 안이면 null */
  pointError(summary: DebugSummary, p: Point, what?: string): string | null;
  /** r.ok가 false면 Error(`${what}: ${r.message}`)를 던진다 */
  expectOk(r: ActionResult, what: string): void;
}

export interface McpToolDeps {
  readonly router: TargetRouter;
  readonly files: McpFiles;
  readonly kit: McpToolKit;
}

/** 도구 묶음 파일 하나(tools-*.ts)가 내보내는 값 */
export interface McpToolGroup {
  readonly id: McpToolGroupId;
  /**
   * MCP_TOOL_GROUPS[id]의 도구를 server.registerTool로 모두 등록하고 등록한 이름을 돌려준다.
   * 각 도구: title·annotations는 MCP_TOOL_INFO, inputSchema는 zod 필드 객체(최상위 유니언 없음), 처리 함수는 kit.guard로 감싼다
   */
  register(server: McpServer, deps: McpToolDeps): readonly McpToolName[];
}

// ─────────────────────────────────────────────────────────────
// 9. 서버 조립과 실행
// ─────────────────────────────────────────────────────────────

export interface McpServerDeps {
  readonly router: TargetRouter;
  readonly files: McpFiles;
}

/** src/mcp/create-server.ts */
export interface McpServerFactoryApi {
  /**
   * new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { instructions: MCP_SERVER_INSTRUCTIONS })에
   * 도구 묶음 다섯 개를 toolKit과 함께 등록한다. 등록한 이름 집합이 MCP_TOOL_NAMES와 다르면 Error. 서버 객체 하나는 전송 하나에만 연결한다
   */
  create(deps: McpServerDeps): McpServer;
}

/** src/mcp/runtime.ts */
export interface McpRuntimeApi {
  /**
   * stdio 서버를 띄운다: 파일 기준 폴더(env[MCP_ROOT_ENV] 또는 프로젝트 루트), 브리지 서버(bridgeServerApi.portFromEnv),
   * 라우터(env[MCP_TARGET_ENV], 헤드리스는 처음 필요할 때 만든다), mcpServerFactory.create, StdioServerTransport 연결.
   * stdin이 끝나거나 닫히면 브리지를 닫고 프로세스를 끝낸다. 연결까지 2초 안에 끝난다(느린 준비는 첫 도구 호출 때)
   */
  run(env: Readonly<Record<string, string | undefined>>): Promise<void>;
}
