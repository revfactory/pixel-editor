// 앱 진입점. 문서·저장소·도구·파일 처리·디스패처를 만들고, 화면 틀에 패널과 편집 캔버스를 붙인다.
// 화면이 필요 없는 조립(createAppCore)과 DOM 조립(boot)을 나눴다. 자동 저장 배너 흐름처럼 화면 없이 판정할 수 있는 부분을
// Node 테스트(app/app.test.ts)가 이 파일에서 가져다 검사한다. 그래서 boot는 document가 있을 때(브라우저 페이지)만 부른다.
import { autosaveApi } from './app/autosave';
import { browserFilesApi } from './app/browser-files';
import { dispatcherApi } from './app/dispatcher';
import { fileActionsApi } from './app/file-actions';
import type { AutosaveHandle, AutosaveRecord, BrowserFiles, StorageLike } from './app/types';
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
  readonly dispatch: Dispatch;
  /**
   * 시작할 때 한 번 부른다. 이전 자동 저장 기록이 없으면 바로 자동 저장을 시작하고,
   * 있으면 시작하지 않고 복원 배너를 보인다(배너의 [복원]·[버리기]가 끝난 뒤 hideBanner에서 시작한다)
   */
  startAutosave(): void;
  isAutosaveRunning(): boolean;
  /** 페이지를 떠나기 직전 대기 중인 자동 저장을 바로 쓴다. 아직 시작하지 않았으면 아무것도 하지 않는다 */
  flushAutosave(): void;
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

  function ensureAutosave(): void {
    // hideBanner는 [복원]·[버리기]·기록 없는 복원에서 여러 번 불릴 수 있다. 두 번 시작하면 변경마다 두 번 쓴다
    if (autosave !== null) return;
    autosave = autosaveApi.start(
      store,
      storage,
      (text, level) => {
        dispatchCore({ type: 'notice.show', level, text });
      },
      deps.autosaveDelayMs,
    );
  }

  function hideBanner(): void {
    banner.hide();
    ensureAutosave();
  }

  const fileActions = fileActionsApi.create({
    store,
    dispatchCore,
    dialogs: deps.dialogs,
    files: deps.files,
    storage,
    hideBanner,
  });
  const dispatch = dispatcherApi.create(store, fileActions);

  return {
    store,
    tools,
    toolContext,
    dispatch,
    startAutosave(): void {
      if (autosave !== null) return;
      const record = autosaveApi.read(storage);
      if (record === null) {
        ensureAutosave();
        return;
      }
      // 배너가 떠 있는 동안 자동 저장하면 1초 뒤 옛 기록이 지금 문서로 덮여 [복원]이 옛 작업을 돌려주지 못한다(D32)
      banner.show(restoreBannerText(record), dispatch);
    },
    isAutosaveRunning: () => autosave !== null,
    flushAutosave(): void {
      autosave?.flush();
    },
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
  const placements: readonly (readonly [Panel, HTMLElement])[] = [
    [createMenubar(ctx), regions.menubar],
    [createToolbar(ctx), regions.toolbar],
    [createColorPanel(ctx), regions.side],
    [createPalettePanel(ctx), regions.side],
    [preview, regions.side],
    [createLayersPanel(ctx), regions.side],
    [createEffectsPanel(ctx), regions.side],
    [createTimelinePanel(ctx), regions.timeline],
    [createStatusbar(ctx), regions.statusbar],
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

  // 개발 모드 디버그 훅. 배포 빌드에서는 이 분기와 훅 모듈이 빠진다(D19)
  if (import.meta.env.DEV) {
    import('./debug/hook')
      .then(({ debugApi }) => {
        debugApi.install(
          { store, dispatch, tools, toolContext, renderer, previewFrame: () => preview.currentFrame() },
          win,
        );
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
