// MCP 헤드리스 대상: 브라우저 없이 Node에서 저장소·도구 등록부·도구 문맥·디스패처를 조립하고 디버그 훅을 설치한다.
// 실시간 대상(브라우저 탭)과 같은 훅 구현을 쓰므로 두 대상의 도구 결과가 같다(pixel-mcp 1-2절, 경계 B39).
// DOM을 참조하는 조립 코드·화면 모듈·브라우저 파일 입출력은 가져오지 않는다. Node에서 불러오는 순간 실패하기 때문이다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 아무것도 쓰지 않는다(표준 출력은 MCP 프로토콜 전용).
import { actionsApi } from '../core/actions';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import { DEFAULT_DOC_SIZE, FILE_ACTION_TYPES } from '../core/types';
import type { Action, FileAction } from '../core/types';
import { debugApi } from '../debug/hook';
import type { DebugDeps, PxeDebugApi } from '../debug/types';
import { toolRegistryApi } from '../tools/registry';
import type { CanvasMetrics } from '../render/types';
import type { ToolContext } from '../tools/types';
import type { EditorTarget, HeadlessEngine, HeadlessTargetApi, TargetKind } from './types';

/**
 * 헤드리스 대상은 자동 저장 기록(브라우저 localStorage)도 파일 대화상자도 없다.
 * 파일 대화상자 액션은 훅의 차단 목록이 먼저 막고, 여기에는 자동 저장 복원·버리기가 온다
 */
const LIVE_ONLY_MESSAGE =
  '자동 저장·파일 대화상자 액션은 실시간 대상(npm run dev로 연 브라우저 탭)에서만 쓸 수 있습니다. 헤드리스 대상에는 자동 저장 기록이 없습니다.';

/** 화면이 없으므로 고정 크기 캔버스로 대신한다. 화면 좌표 함수(pixelToClient)만 이 값을 쓴다 */
const HEADLESS_METRICS: CanvasMetrics = { left: 0, top: 0, cssWidth: 1024, cssHeight: 768, deviceWidth: 1024, deviceHeight: 768 };

function isFileAction(action: Action): action is FileAction {
  return FILE_ACTION_TYPES.some((t) => t === action.type);
}

function createEngine(): HeadlessEngine {
  const doc = documentApi.create({ width: DEFAULT_DOC_SIZE, height: DEFAULT_DOC_SIZE });
  const store = storeApi.create(doc);
  const tools = toolRegistryApi.create();
  const toolContext: ToolContext = {
    getState: () => store.getState(),
    // 새 문서·열기 뒤에는 히스토리가 새 객체라 한 번 읽어 두지 않고 매번 저장소에서 읽는다
    get history() {
      return store.history;
    },
    dispatch: (a) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const dispatch: DebugDeps['dispatch'] = (action) => {
    if (isFileAction(action)) return { ok: false, message: LIVE_ONLY_MESSAGE };
    return actionsApi.apply(store, action);
  };
  const deps: DebugDeps = {
    store,
    dispatch,
    tools,
    toolContext,
    renderer: { metrics: () => HEADLESS_METRICS },
    // 헤드리스에는 재생 타이머가 없으므로 미리보기는 늘 활성 프레임을 보여 준다
    previewFrame: () => store.getState().activeFrame,
  };
  // window 대신 빈 객체에 설치한다. 엔진마다 따로 설치해 서로 상태를 나누지 않는다
  const api = debugApi.install(deps, {});
  return { api, store };
}

/**
 * 동기 훅 함수를 Promise로 감싼다. 함수 본문을 then 안에서 부르므로 훅이 던진 Error는 동기 예외가 아니라
 * 거부된 Promise가 되고, ok=false 결과는 이행 값으로 그대로 전달된다(실시간 대상과 같은 모양).
 * 메서드마다 적어 두어 PxeDebugApi에 브리지 함수가 늘면 EditorTarget 타입 검사가 여기를 채우라고 알린다
 */
function toTarget(api: PxeDebugApi, kind: TargetKind, label: string): EditorTarget {
  const later = (): Promise<void> => Promise.resolve();
  const target: EditorTarget = {
    kind,
    label,
    summary: (...a) => later().then(() => api.summary(...a)),
    getPixel: (...a) => later().then(() => api.getPixel(...a)),
    getCompositePixel: (...a) => later().then(() => api.getCompositePixel(...a)),
    celHash: (...a) => later().then(() => api.celHash(...a)),
    celCopy: (...a) => later().then(() => api.celCopy(...a)),
    alphaStats: (...a) => later().then(() => api.alphaStats(...a)),
    colorCounts: (...a) => later().then(() => api.colorCounts(...a)),
    run: (...a) => later().then(() => api.run(...a)),
    stroke: (...a) => later().then(() => api.stroke(...a)),
    exportPng: (...a) => later().then(() => api.exportPng(...a)),
    exportSheet: (...a) => later().then(() => api.exportSheet(...a)),
    savePalette: (...a) => later().then(() => api.savePalette(...a)),
    loadPalette: (...a) => later().then(() => api.loadPalette(...a)),
    saveProject: (...a) => later().then(() => api.saveProject(...a)),
    loadProject: (...a) => later().then(() => api.loadProject(...a)),
    drawPixelMap: (...a) => later().then(() => api.drawPixelMap(...a)),
    readPixelMap: (...a) => later().then(() => api.readPixelMap(...a)),
    previewImage: (...a) => later().then(() => api.previewImage(...a)),
  };
  return Object.freeze(target);
}

function create(): EditorTarget {
  return toTarget(createEngine().api, 'headless', '헤드리스');
}

export const headlessTargetApi: HeadlessTargetApi = { createEngine, toTarget, create };
