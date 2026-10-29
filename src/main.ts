// 앱 진입점. 문서·저장소·도구·파일 처리·디스패처를 만들고, 화면 틀에 패널과 편집 캔버스를 붙인다.
// 화면이 필요 없는 조립(createAppCore)과 DOM 조립(boot)을 나눴다. 자동 저장 배너 흐름처럼 화면 없이 판정할 수 있는 부분을
// Node 테스트(app/app.test.ts)가 이 파일에서 가져다 검사한다. 그래서 boot는 document가 있을 때(브라우저 페이지)만 부른다.
import { autosaveApi } from './app/autosave';
import { browserFilesApi } from './app/browser-files';
import { dispatcherApi } from './app/dispatcher';
import { fileActionsApi } from './app/file-actions';
import type { AutosaveHandle, AutosaveRecord, BrowserFiles, FileActionDeps, StorageLike } from './app/types';
import { actionsApi } from './core/actions';
import { documentApi } from './core/document';
import { storeApi } from './core/store';
import { DEFAULT_DOC_SIZE } from './core/types';
import type {
  Action,
  ActionResult,
  CoreAction,
  EditorState,
  EditorStore,
  PixelDocument,
  StoreChange,
  ViewState,
} from './core/types';
import { DEBUG_AUTOSAVE_NONE } from './debug/types';
import type { DebugAutosave } from './debug/types';
import { rendererApi } from './render/renderer';
import type { CanvasMetrics, RenderOverlay } from './render/types';
import { viewportApi } from './render/viewport';
import { toolRegistryApi } from './tools/registry';
import type { ToolContext, ToolRegistry } from './tools/types';
import { canvasInputApi } from './ui/canvas-input';
import { createColorPanel } from './ui/color-panel';
import { dialogsApi } from './ui/dialog';
import { createEffectsPanel } from './ui/effects-panel';
import { keymapApi } from './ui/keymap';
import { createLayersPanel } from './ui/layers-panel';
import { createPalettePanel } from './ui/palette-panel';
import { createPreviewPanel } from './ui/preview-panel';
import { createMenubar, shellApi } from './ui/shell';
import { createStatusbar } from './ui/statusbar';
import { createTimelinePanel } from './ui/timeline-panel';
import { createToolbar } from './ui/toolbar';
import { DEFAULT_KEYMAP, UI_CLASSES, UI_DATA_ATTRS, UI_ELEMENT_IDS } from './ui/types';
import type { DialogApi, Dispatch, Panel, PanelContext } from './ui/types';

// ─────────────────────────────────────────────────────────────
// 화면 없이 계산하는 도우미
// ─────────────────────────────────────────────────────────────

/** 복원 배너 문구 뒷부분. 배너가 떠 있는 동안 편집이 자동 저장되지 않는다는 사실을 알린다 */
export const RESTORE_BANNER_NOTE = '복원하거나 버리기 전에는 자동 저장하지 않습니다.';

/** 자동 저장 시각(ISO 8601)을 지역 시각 'YYYY-MM-DD HH:mm'으로. 읽을 수 없는 값이면 받은 문자열 그대로 */
export function formatSavedAt(savedAt: string): string {
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return savedAt;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function restoreBannerText(record: AutosaveRecord): string {
  return `저장하지 않은 이전 작업이 있습니다(${formatSavedAt(record.savedAt)}). ${RESTORE_BANNER_NOTE}`;
}

const EMPTY_OVERLAY: RenderOverlay = { footprint: [] };

/** 렌더러에 넘길 커서 미리보기. 포인터가 캔버스 위에 있으면 현재 도구의 footprint, 없으면 빈 목록 */
export function overlayFor(state: EditorState, tools: ToolRegistry): RenderOverlay {
  const hover = state.hover;
  if (hover === null) return EMPTY_OVERLAY;
  return { footprint: tools[state.tool].footprint(state, hover) };
}

/** 화면 맞춤 보기(view.set 패치). 캔버스가 아직 배치되지 않아 장치 크기가 0이면 맞출 기준이 없어 null */
export function fitViewPatch(doc: PixelDocument, m: CanvasMetrics): Partial<ViewState> | null {
  if (!(m.deviceWidth > 0) || !(m.deviceHeight > 0)) return null;
  return { zoom: viewportApi.fitZoom(doc.width, doc.height, m), panX: 0, panY: 0 };
}

/** 새 문서·열기·복원(문서 교체) 알림이면 true. 문서 크기가 바뀌었을 수 있어 화면 맞춤을 다시 한다 */
export function needsFit(change: StoreChange): boolean {
  return change.doc !== null && change.doc.kinds.includes('replace');
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

// ─────────────────────────────────────────────────────────────
// 화면 없는 조립: 저장소·도구·파일 처리·디스패처·자동 저장
// ─────────────────────────────────────────────────────────────

/** 자동 저장 복원 배너. 모달이 아니다(D9). 브라우저에서는 배너 영역 DOM, 테스트에서는 기록용 가짜 */
export interface RestoreBanner {
  /** 문구와 [복원]·[버리기] 버튼을 보인다. 버튼은 dispatch로 autosave.restore·autosave.discard를 보낸다 */
  show(text: string, dispatch: Dispatch): void;
  hide(): void;
}

export interface AppCoreDeps {
  readonly doc: PixelDocument;
  readonly storage: StorageLike;
  readonly dialogs: DialogApi;
  readonly files: BrowserFiles;
  readonly banner: RestoreBanner;
  /** 생략하면 AUTOSAVE_DELAY_MS */
  readonly autosaveDelayMs?: number;
}

export interface AppCore {
  readonly store: EditorStore;
  readonly tools: ToolRegistry;
  /** 캔버스 입력과 디버그 훅이 함께 쓰는 문맥(같은 객체여야 자동화 획이 실제 입력과 같은 경로를 거친다) */
  readonly toolContext: ToolContext;
  /** 화면 버튼·메뉴·단축키·배너 버튼용. 파일 액션이 대화상자·파일 선택 창을 연다 */
  readonly dispatch: Dispatch;
  /**
   * (개정 6) 디버그 훅·MCP용. dispatch와 같은 store·배너·저장소를 쓰지만 파일 처리기가 interactive: false라
   * 사람의 응답을 기다리는 창을 열지 않는다(D59). 실패는 상태 표시줄 오류 알림과 ok=false 결과로 알린다
   */
  readonly automationDispatch: Dispatch;
  /**
   * 시작할 때 한 번 부른다. 이전 자동 저장 기록이 없으면 바로 자동 저장을 시작하고,
   * 있으면 시작하지 않고 복원 배너를 보인다(배너의 [복원]·[버리기]가 끝난 뒤 hideBanner에서 시작한다)
   */
  startAutosave(): void;
  isAutosaveRunning(): boolean;
  /** 페이지를 떠나기 직전 대기 중인 자동 저장을 바로 쓴다. 아직 시작하지 않았으면 아무것도 하지 않는다 */
  flushAutosave(): void;
  /** (개정 6) 복원 배너 상태의 사본. 디버그 훅 summary().autosave로 나간다 */
  autosaveStatus(): DebugAutosave;
}

export function createAppCore(deps: AppCoreDeps): AppCore {
  const { storage, banner } = deps;
  const store = storeApi.create(deps.doc);
  const dispatchCore = (action: CoreAction): ActionResult => actionsApi.apply(store, action);
  const tools = toolRegistryApi.create();
  const toolContext: ToolContext = {
    getState: () => store.getState(),
    // 새 문서·열기·복원 뒤에는 히스토리가 새 객체이므로 매번 저장소에서 읽는다
    get history() {
      return store.history;
    },
    dispatch: dispatchCore,
    invalidate: () => store.notifyLivePixels(),
  };

  let autosave: AutosaveHandle | null = null;
  // 배너를 보일 때·숨길 때 함께 바꾼다. 훅은 이 값으로 배너가 떠 있는지 안다(MCP autosave_resolve 사전 확인)
  let bannerState: DebugAutosave = DEBUG_AUTOSAVE_NONE;

  function ensureAutosave(): AutosaveHandle {
    // hideBanner는 [복원]·[버리기]·기록 없는 복원에서 여러 번 불릴 수 있다. 두 번 시작하면 변경마다 두 번 쓴다
    if (autosave !== null) return autosave;
    const handle = autosaveApi.start(
      store,
      storage,
      (text, level) => {
        dispatchCore({ type: 'notice.show', level, text });
      },
      deps.autosaveDelayMs,
    );
    autosave = handle;
    return handle;
  }

  function hideBanner(): void {
    banner.hide();
    bannerState = DEBUG_AUTOSAVE_NONE;
    const startedNow = autosave === null;
    const handle = ensureAutosave();
    // 배너가 떠 있는 동안 한 작업(사람·MCP)은 revision 변화가 자동 저장 구독 전에 지나가, 다음 변경 전까지 기록되지 않는다(D62).
    // 이미 돌던 자동 저장은 그 변경을 보았으므로 다시 쓰지 않는다([복원] 뒤 [버리기]처럼 두 번째로 불린 경우).
    // 기록이 남아 있으면 [복원]에 성공한 경우다. 저장소의 기록이 지금 문서와 같으므로 옛 기록을 덮어쓰지 않는다
    if (startedNow && store.getState().dirty && autosaveApi.read(storage) === null) handle.saveNow();
  }

  const fileDeps: FileActionDeps = {
    store,
    dispatchCore,
    dialogs: deps.dialogs,
    files: deps.files,
    storage,
    hideBanner,
  };
  const dispatch = dispatcherApi.create(store, fileActionsApi.create(fileDeps));
  // 같은 store·배너·저장소를 쓰므로 두 디스패처의 상태 변화(문서, 배너, 기록)는 같고 실패를 알리는 방법만 다르다
  const automationDispatch = dispatcherApi.create(store, fileActionsApi.create({ ...fileDeps, interactive: false }));

  return {
    store,
    tools,
    toolContext,
    dispatch,
    automationDispatch,
    startAutosave(): void {
      if (autosave !== null) return;
      const record = autosaveApi.read(storage);
      if (record === null) {
        ensureAutosave();
        return;
      }
      // 배너가 떠 있는 동안 자동 저장하면 1초 뒤 옛 기록이 지금 문서로 덮여 [복원]이 옛 작업을 돌려주지 못한다(D32)
      banner.show(restoreBannerText(record), dispatch);
      bannerState = { bannerVisible: true, savedAt: record.savedAt };
    },
    isAutosaveRunning: () => autosave !== null,
    flushAutosave(): void {
      autosave?.flush();
    },
    autosaveStatus: () => ({ ...bannerState }),
  };
}

// ─────────────────────────────────────────────────────────────
// DOM 조립
// ─────────────────────────────────────────────────────────────

const STORAGE_UNAVAILABLE = '브라우저 저장소를 쓸 수 없습니다.';

/** 사이트 데이터를 막은 브라우저용. 모든 호출이 예외를 던져 자동 저장이 경고 한 번으로 알리게 한다 */
const UNAVAILABLE_STORAGE: StorageLike = {
  getItem: () => {
    throw new Error(STORAGE_UNAVAILABLE);
  },
  setItem: () => {
    throw new Error(STORAGE_UNAVAILABLE);
  },
  removeItem: () => {
    throw new Error(STORAGE_UNAVAILABLE);
  },
};

function browserStorage(win: Window): StorageLike {
  try {
    // 사이트 데이터 차단 상태에서는 localStorage 속성을 읽기만 해도 SecurityError가 난다
    return win.localStorage;
  } catch {
    return UNAVAILABLE_STORAGE;
  }
}

type BannerActionType = 'autosave.restore' | 'autosave.discard';

function createBannerView(el: HTMLElement): RestoreBanner {
  const page = el.ownerDocument;

  function makeButton(label: string, type: BannerActionType, title: string): HTMLButtonElement {
    const b = page.createElement('button');
    b.type = 'button';
    b.className = UI_CLASSES.button;
    b.textContent = label;
    b.title = title;
    b.setAttribute(UI_DATA_ATTRS.action, type);
    return b;
  }

  return {
    show(text: string, dispatch: Dispatch): void {
      const message = page.createElement('span');
      message.className = 'pxe-banner-text';
      message.textContent = text;
      const restore = makeButton('복원', 'autosave.restore', '자동 저장한 이전 작업으로 바꿉니다');
      const discard = makeButton('버리기', 'autosave.discard', '자동 저장 기록을 지우고 지금 문서로 계속합니다');
      const buttons = [restore, discard];
      const run = (action: Action): void => {
        // 복원이 끝나기 전에 두 번 누르면 같은 작업이 겹치므로 결과가 올 때까지 버튼을 막는다
        for (const b of buttons) b.disabled = true;
        void Promise.resolve()
          .then(() => dispatch(action))
          .catch(() => undefined)
          .finally(() => {
            // 복원에 실패하면 배너가 남아 있으므로 다시 고를 수 있게 한다
            for (const b of buttons) b.disabled = false;
          });
      };
      restore.addEventListener('click', () => run({ type: 'autosave.restore' }));
      discard.addEventListener('click', () => run({ type: 'autosave.discard' }));
      el.replaceChildren(message, restore, discard);
      el.hidden = false;
    },
    hide(): void {
      el.hidden = true;
      el.replaceChildren();
    },
  };
}

/** devicePixelRatio가 바뀌면(창을 다른 배율 모니터로 옮김) 부른다. 캔버스 CSS 크기가 그대로면 ResizeObserver가 알리지 않는다 */
function watchDevicePixelRatio(win: Window, onChange: () => void): void {
  if (typeof win.matchMedia !== 'function') return;
  const arm = (): void => {
    const mq = win.matchMedia(`(resolution: ${win.devicePixelRatio}dppx)`);
    mq.addEventListener(
      'change',
      () => {
        onChange();
        arm();
      },
      { once: true },
    );
  };
  arm();
}

/** 크롬이 레이아웃 반복을 알리는 무해한 오류. 콘솔에도 남지 않으므로 알림으로 보이지 않는다 */
function isBenignWindowError(message: unknown): boolean {
  return typeof message === 'string' && message.startsWith('ResizeObserver loop');
}

function boot(page: Document): void {
  const win = page.defaultView;
  if (win === null) throw new Error('창(window)이 없는 문서에서는 에디터를 시작할 수 없습니다.');
  const root = page.getElementById('app');
  if (root === null) throw new Error('#app 요소가 없습니다.');

  // 화면 틀
  const regions = shellApi.mount(root);

  // 편집 캔버스와 렌더러
  const canvas = page.createElement('canvas');
  canvas.id = UI_ELEMENT_IDS.editorCanvas;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  regions.canvasHost.append(canvas);
  const renderer = rendererApi.create(canvas);
  renderer.syncSize();

  // 문서·저장소·도구·파일 처리·디스패처
  const dialogs = dialogsApi.create(page.body);
  const core = createAppCore({
    doc: documentApi.create({ width: DEFAULT_DOC_SIZE, height: DEFAULT_DOC_SIZE }),
    storage: browserStorage(win),
    dialogs,
    files: browserFilesApi.create(),
    banner: createBannerView(regions.banner),
  });
  const { store, tools, toolContext, dispatch } = core;

  // 오류 알림. 알림을 보이는 중에 또 오류가 나면(상태 표시줄 갱신 실패 등) 같은 알림을 되풀이하지 않는다
  let reporting = false;
  const notifyError = (err: unknown): void => {
    if (reporting) return;
    reporting = true;
    try {
      const r = dispatch({ type: 'notice.show', level: 'error', text: `오류가 발생했습니다: ${errorText(err)}` });
      if (r instanceof Promise) r.catch(() => undefined);
    } catch {
      // 알림까지 실패하면 콘솔에만 남는다
    } finally {
      reporting = false;
    }
  };
  /** 패널 갱신·렌더 중 예외. 개발자가 볼 수 있게 콘솔에 남기고 상태 표시줄에도 알린다 */
  const reportInternalError = (err: unknown): void => {
    console.error(err);
    // 저장소 알림 도중 다시 dispatch하지 않도록 미룬다
    if (!reporting) queueMicrotask(() => notifyError(err));
  };
  win.addEventListener('error', (e: ErrorEvent) => {
    if (isBenignWindowError(e.message)) return;
    notifyError(e.error ?? e.message);
  });
  win.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => notifyError(e.reason));

  // 패널 배치. 오른쪽 열은 색, 팔레트, 미리보기, 레이어, 효과 순서다
  const ctx: PanelContext = { store, dispatch };
  const preview = createPreviewPanel(ctx);
  const statusbar = createStatusbar(ctx);
  const placements: readonly (readonly [Panel, HTMLElement])[] = [
    [createMenubar(ctx), regions.menubar],
    [createToolbar(ctx), regions.toolbar],
    [createColorPanel(ctx), regions.side],
    [createPalettePanel(ctx), regions.side],
    [preview, regions.side],
    [createLayersPanel(ctx), regions.side],
    [createEffectsPanel(ctx), regions.side],
    [createTimelinePanel(ctx), regions.timeline],
    [statusbar, regions.statusbar],
  ];
  const panels: Panel[] = [];
  for (const [panel, host] of placements) {
    host.append(panel.el);
    panels.push(panel);
  }

  // 렌더링: 알림이 한 프레임에 여러 번 와도(획 진행 중 live 알림, hover) 한 번만 그린다
  let frameRequest: number | null = null;
  const draw = (): void => {
    if (frameRequest !== null) {
      win.cancelAnimationFrame(frameRequest);
      frameRequest = null;
    }
    const state = store.getState();
    renderer.render(state, overlayFor(state, tools));
  };
  const requestDraw = (): void => {
    if (frameRequest !== null) return;
    frameRequest = win.requestAnimationFrame(() => {
      frameRequest = null;
      try {
        draw();
      } catch (err) {
        reportInternalError(err);
      }
    });
  };

  // 화면 맞춤. 캔버스 크기가 아직 0이면 크기가 잡히는 첫 ResizeObserver 알림에서 다시 맞춘다
  let fitPending = true;
  const fit = (): void => {
    const patch = fitViewPatch(store.getState().doc, renderer.metrics());
    fitPending = patch === null;
    if (patch !== null) void dispatch({ type: 'view.set', patch });
  };

  store.subscribe((change) => {
    const state = store.getState();
    // 패널 하나가 실패해도 나머지 패널과 캔버스는 갱신한다
    for (const panel of panels) {
      try {
        panel.update(state, change);
      } catch (err) {
        reportInternalError(err);
      }
    }
    requestDraw();
    // 알림 처리 도중 view.set을 보내면 뒤쪽 구독자가 알림을 거꾸로 받으므로 마이크로태스크로 미룬다
    if (needsFit(change)) queueMicrotask(fit);
  });

  const initial = store.getState();
  for (const panel of panels) {
    try {
      panel.update(initial, null);
    } catch (err) {
      reportInternalError(err);
    }
  }

  // 캔버스 영역 크기 변화
  const onResize = (): void => {
    if (!renderer.syncSize()) return;
    if (fitPending) fit();
    // 크기를 바꾸면 캔버스 내용이 지워지고 imageSmoothingEnabled가 true로 돌아가므로 다음 프레임을 기다리지 않고 바로 그린다
    draw();
  };
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(onResize).observe(regions.canvasHost);
  } else {
    win.addEventListener('resize', onResize);
  }
  watchDevicePixelRatio(win, onResize);

  // 자동 저장(기록이 있으면 복원 배너부터). 배너가 캔버스 영역 높이를 줄이므로 화면 맞춤보다 먼저 보인다
  core.startAutosave();
  // 마지막 변경 뒤 1초 안에 새로 고침·탭 닫기를 해도 변경을 잃지 않게 한다
  win.addEventListener('pagehide', () => core.flushAutosave());

  // 시작할 때 화면 맞춤. 배너가 생겨 바뀐 캔버스 크기를 먼저 반영한다
  renderer.syncSize();
  fit();
  draw();

  // 입력: 캔버스 포인터·휠과 단축키. 그리는 중이거나 대화상자가 열려 있으면 단축키를 무시한다
  const canvasInput = canvasInputApi.attach({ canvas, store, dispatch, tools, toolContext, renderer });
  keymapApi.attach(win, dispatch, DEFAULT_KEYMAP, () => canvasInput.isBusy() || dialogs.isOpen());

  // 개발 모드 디버그 훅과 MCP 브리지 클라이언트. 배포 빌드에서는 이 분기와 두 모듈이 빠진다(D19, D44)
  if (import.meta.env.DEV) {
    import('./debug/hook')
      .then(async ({ debugApi }) => {
        // 훅·MCP 경로는 대화상자를 열지 않는 디스패처를 쓴다. 화면 디스패처를 넘기면 autosave.restore 실패가
        // 오류 대화상자를 열어 요청이 시간 초과로 끝나고 창이 남아 단축키를 막는다(N8, D59)
        const api = debugApi.install(
          {
            store,
            dispatch: core.automationDispatch,
            tools,
            toolContext,
            renderer,
            previewFrame: () => preview.currentFrame(),
            autosave: () => core.autosaveStatus(),
          },
          win,
        );
        // 훅을 먼저 설치한다. 브리지 모듈을 불러오지 못해도 window.__pxe는 쓸 수 있다
        const { bridgeClientApi } = await import('./debug/bridge-client');
        // 연결 표시는 상태 표시줄 영역(regions.statusbar) 안, 상태 표시줄 패널 줄의 끝에 붙고 연결 중에만 보인다.
        // 영역 요소는 flex가 아니라서 영역에 바로 붙이면 표시가 패널 아래 새 줄로 내려가 연결될 때마다 캔버스 높이가 줄어든다.
        // 패널 요소(.pxe-status)는 flex 줄이고 칸 요소를 다시 만들지 않으므로(statusbar.ts) 표시의 margin-left: auto가 오른쪽 끝에 놓인다
        const update = bridgeClientApi.mountIndicator(statusbar.el);
        // 사람이 캔버스를 누르고 있는 동안 MCP 쓰기 요청은 탭 안에서 기다린다(N7). 대화상자 열림은 넣지 않는다(D60):
        // 대화상자는 확인을 받은 뒤 액션을 보내므로 열려 있는 동안 문서를 쥐고 있지 않다
        const startBridge = () =>
          bridgeClientApi.start({
            api,
            pageUrl: win.location.href,
            fetchStatus: bridgeClientApi.domStatusFetcher(win),
            createSocket: bridgeClientApi.domSocketFactory(win),
            onStatus: update,
            isBusy: () => canvasInput.isBusy(),
          });
        let handle = startBridge();
        win.addEventListener('pagehide', () => handle.stop());
        // 뒤로 가기 캐시에서 페이지가 돌아오면 pagehide에서 멈춘 연결을 새로 시작한다(멈춘 핸들은 다시 시작하지 않는다)
        win.addEventListener('pageshow', (e: PageTransitionEvent) => {
          if (!e.persisted) return;
          handle.stop();
          handle = startBridge();
        });
      })
      .catch(notifyError);
  }
}

function showFatal(page: Document, err: unknown): void {
  const host = page.getElementById('app') ?? page.body;
  const box = page.createElement('pre');
  box.style.whiteSpace = 'pre-wrap';
  box.style.padding = '16px';
  box.textContent = `픽셀 에디터를 시작하지 못했습니다.\n${errorText(err)}`;
  host.replaceChildren(box);
}

if (typeof document !== 'undefined') {
  try {
    boot(document);
  } catch (err) {
    showFatal(document, err);
    throw err;
  }
}
