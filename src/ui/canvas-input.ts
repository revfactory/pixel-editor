// 편집 캔버스의 포인터·휠 입력과, 누르고 있는 동안만 동작하는 키(Space 화면 이동, Esc 획 취소) 처리.
// 화면 좌표 → 화소 좌표 변환은 viewportApi만 쓴다(디버그 훅 pixelToClient와 같은 식을 쓰기 위해서다. 경계 B16).
// DOM 연결(attach)과 판단 로직(createCanvasInputController)을 나눠, 판단 로직을 Node 테스트에서 가짜 이벤트로 검사한다.
// 모듈 최상위에서 window·document에 접근하지 않는다.
import type { EditorStore, Point, ToolId, ViewState } from '../core/types';
import type { CanvasMetrics } from '../render/types';
import { viewportApi } from '../render/viewport';
import { ALT_EYEDROPPER_TOOLS } from '../tools/types';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../tools/types';
import { keymapApi, toTargetLike } from './keymap';
import type { CanvasInput, CanvasInputApi, CanvasInputDeps, Dispatch, PointerModifiers } from './types';

// ─────────────────────────────────────────────────────────────
// 순수 판정
// ─────────────────────────────────────────────────────────────

const NO_MODIFIERS: PointerModifiers = { alt: false, ctrl: false, shift: false };

function pointerTool(current: ToolId, mods: PointerModifiers): ToolId {
  // Alt와 다른 수정 키를 함께 누른 조합은 조합 쪽(도구의 보조 동작, 단축키)이 우선이라 바꾸지 않는다
  if (!mods.alt || mods.ctrl || mods.shift) return current;
  return ALT_EYEDROPPER_TOOLS.includes(current) ? 'eyedropper' : current;
}

/** 휠 한 단계로 보는 누적 이동량(CSS 화소). Windows·Linux 마우스 휠 한 칸이 100이다 */
export const WHEEL_STEP_DELTA = 100;
/** 이 시간(ms)보다 오래 쉬었다가 들어온 휠 입력은 새 조작으로 보고 바로 한 단계 움직인다 */
export const WHEEL_BURST_GAP_MS = 150;

/** WheelEvent.deltaMode(0 화소, 1 줄, 2 쪽)를 CSS 화소로 바꾼다 */
function wheelDeltaPx(deltaY: number, deltaMode: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * WHEEL_STEP_DELTA;
  return deltaY;
}

/**
 * 휠 이벤트 하나를 줌 방향(1 확대, -1 축소, 0 그대로)으로 바꾸는 판정기를 만든다.
 * 트랙패드는 한 번 쓸어도 작은 휠 이벤트를 수십 개 보내므로 이벤트마다 한 단계씩 옮기면 1배에서 64배까지 순식간에 간다.
 * 그래서 새 조작(방향이 바뀌었거나 WHEEL_BURST_GAP_MS 넘게 쉼)의 첫 이벤트에서 한 단계 옮기고,
 * 이어지는 이벤트는 이동량을 모아 WHEEL_STEP_DELTA마다 한 단계 옮긴다.
 * macOS 마우스 휠은 한 칸에 4 정도로 작게 오지만 칸 사이 간격이 길어 칸마다 한 단계 움직인다.
 */
export function createWheelZoomGate(): (deltaY: number, deltaMode: number, timeStamp: number) => 1 | -1 | 0 {
  let lastDir: 1 | -1 | 0 = 0;
  let lastTime = Number.NEGATIVE_INFINITY;
  let acc = 0;
  return (deltaY, deltaMode, timeStamp) => {
    const d = wheelDeltaPx(deltaY, deltaMode);
    if (!Number.isFinite(d) || d === 0) return 0;
    // 휠을 위로(deltaY < 0) 굴리면 확대한다
    const dir: 1 | -1 = d < 0 ? 1 : -1;
    const newBurst = dir !== lastDir || timeStamp - lastTime > WHEEL_BURST_GAP_MS;
    lastDir = dir;
    lastTime = timeStamp;
    if (newBurst) {
      acc = 0;
      return dir;
    }
    acc += Math.abs(d);
    if (acc < WHEEL_STEP_DELTA) return 0;
    acc -= WHEEL_STEP_DELTA;
    return dir;
  };
}

// ─────────────────────────────────────────────────────────────
// 입력 판단 로직(DOM 없음)
// ─────────────────────────────────────────────────────────────

/** PointerEvent에서 쓰는 값. PointerEvent가 이 형태를 만족한다 */
export interface PointerEventLike {
  readonly pointerId: number;
  /** 0 왼쪽, 1 가운데, 2 오른쪽 */
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

/** WheelEvent에서 쓰는 값 */
export interface WheelEventLike {
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly timeStamp: number;
  preventDefault(): void;
}

/** KeyboardEvent에서 쓰는 값(Space·Escape 판정) */
export interface InputKeyEventLike {
  readonly code: string;
  readonly target: unknown;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

export interface CanvasInputControllerDeps {
  readonly store: EditorStore;
  readonly dispatch: Dispatch;
  readonly tools: ToolRegistry;
  readonly toolContext: ToolContext;
  /** 지금 캔버스 크기 정보(renderer.metrics()) */
  metrics(): CanvasMetrics;
  /** 포인터 캡처. 이미 끝난 포인터처럼 캡처할 수 없으면 조용히 넘어간다 */
  capturePointer(pointerId: number): void;
  releasePointer(pointerId: number): void;
  setCursor(cursor: string): void;
  /** 입력 대상이 모달 대화상자 안이면 true. Space를 가로채지 않는다(대화상자 버튼을 Space로 누를 수 있게) */
  isInModal(target: unknown): boolean;
}

/** attach가 DOM 이벤트를 넘기는 처리 함수 묶음 */
export interface CanvasInputController extends CanvasInput {
  pointerDown(e: PointerEventLike): void;
  pointerMove(e: PointerEventLike): void;
  pointerUp(e: PointerEventLike): void;
  /** pointercancel과 lostpointercapture */
  pointerCancel(pointerId: number): void;
  pointerLeave(): void;
  contextMenu(e: { preventDefault(): void }): void;
  wheel(e: WheelEventLike): void;
  /** window keydown(캡처 단계) */
  keyDown(e: InputKeyEventLike): void;
  /** window keyup(캡처 단계) */
  keyUp(e: InputKeyEventLike): void;
  /** window blur */
  blur(): void;
}

/** 누르고 있는 도구 획 */
interface ActiveStroke {
  readonly pointerId: number;
  /** 누른 순간 정한 도구. 뗄 때까지 바꾸지 않는다(Alt를 먼저 떼도 스포이트로 끝난다) */
  readonly tool: Tool;
  readonly button: 0 | 2;
  /** 마지막으로 도구에 넘긴 입력. 같은 화소·수정 키로 다시 부르지 않기 위해 둔다 */
  last: PointerInput;
}

/** 화면 이동(Space 끌기, 가운데 버튼 끌기) */
interface PanDrag {
  readonly pointerId: number;
  /** 이동량을 시작점 기준으로 계산해 반올림 오차가 쌓이지 않게 한다 */
  startX: number;
  startY: number;
  startView: ViewState;
}

function sameInput(a: PointerInput, b: PointerInput): boolean {
  return a.x === b.x && a.y === b.y && a.shift === b.shift && a.ctrl === b.ctrl && a.alt === b.alt && a.button === b.button;
}

function samePoint(a: Point | null, b: Point | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y;
}

function modifiersOf(e: PointerEventLike): PointerModifiers {
  return { alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey };
}

export function createCanvasInputController(deps: CanvasInputControllerDeps): CanvasInputController {
  const { store, dispatch, tools, toolContext } = deps;

  let active: ActiveStroke | null = null;
  let panning: PanDrag | null = null;
  let spaceHeld = false;
  /** 마지막 포인터 위치(클라이언트 좌표). 캔버스를 벗어나면 null */
  let lastClient: { x: number; y: number } | null = null;
  /** 마지막 포인터 이벤트의 수정 키. Alt만 누른 채 움직이면 스포이트 커서를 보여 준다 */
  let lastMods: PointerModifiers = NO_MODIFIERS;
  let hoverRefreshQueued = false;
  let destroyed = false;
  const wheelGate = createWheelZoomGate();

  function toPixel(clientX: number, clientY: number): Point {
    const s = store.getState();
    const m = deps.metrics();
    const layout = viewportApi.layout(s.view, s.doc.width, s.doc.height, m);
    return viewportApi.clientToPixel(clientX, clientY, layout, m);
  }

  function pointerInput(p: Point, button: 0 | 2, e: PointerEventLike): PointerInput {
    return { x: p.x, y: p.y, button, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
  }

  function setHover(p: Point | null): void {
    // 화소가 바뀔 때만 알린다. 같은 화소 안에서 움직일 때마다 렌더·패널 갱신이 일어나지 않게 한다
    if (samePoint(store.getState().hover, p)) return;
    void dispatch({ type: 'hover.set', point: p });
  }

  function cursorNow(): string {
    if (panning !== null) return 'grabbing';
    // 그리는 도중 Space를 눌러도 이번 획은 도구가 끝까지 처리하므로 도구 커서를 유지한다
    if (active !== null) return active.tool.cursor;
    if (spaceHeld) return 'grab';
    return tools[pointerTool(store.getState().tool, lastMods)].cursor;
  }

  function updateCursor(): void {
    deps.setCursor(cursorNow());
  }

  function cancelStroke(): void {
    const a = active;
    if (a === null) return;
    // 도구를 부르기 전에 비워 둔다. 캡처 해제로 lostpointercapture가 다시 들어와도 두 번 취소하지 않는다
    active = null;
    try {
      a.tool.cancel(toolContext);
    } finally {
      deps.releasePointer(a.pointerId);
      updateCursor();
    }
  }

  function endPan(): void {
    const p = panning;
    if (p === null) return;
    panning = null;
    deps.releasePointer(p.pointerId);
    updateCursor();
    // 이동량 반올림으로 포인터 아래 화소가 바뀌었을 수 있다
    queueHoverRefresh();
  }

  function setView(next: ViewState): void {
    const v = store.getState().view;
    const patch: { zoom?: number; panX?: number; panY?: number } = {};
    if (next.zoom !== v.zoom) patch.zoom = next.zoom;
    if (next.panX !== v.panX) patch.panX = next.panX;
    if (next.panY !== v.panY) patch.panY = next.panY;
    if (patch.zoom === undefined && patch.panX === undefined && patch.panY === undefined) return;
    void dispatch({ type: 'view.set', patch });
  }

  /**
   * 보기가 바뀌면(키보드 줌, 화면 맞춤, 새 문서) 포인터가 그대로여도 가리키는 화소가 달라진다.
   * 커서 미리보기와 실제로 칠할 칸이 어긋나지 않도록 마지막 포인터 위치로 hover를 다시 계산한다.
   * 저장소 알림 도중 다시 dispatch하지 않도록 마이크로태스크로 미룬다.
   */
  function queueHoverRefresh(): void {
    if (hoverRefreshQueued) return;
    hoverRefreshQueued = true;
    queueMicrotask(() => {
      hoverRefreshQueued = false;
      if (destroyed || lastClient === null || panning !== null) return;
      setHover(toPixel(lastClient.x, lastClient.y));
    });
  }

  const unsubscribe = store.subscribe((change) => {
    if (change.keys.has('tool')) updateCursor();
    if (change.keys.has('view') || (change.doc !== null && change.doc.kinds.includes('replace'))) queueHoverRefresh();
  });

  function pointerDown(e: PointerEventLike): void {
    // 이미 다른 포인터로 그리거나 이동 중이면 두 번째 포인터(멀티 터치 등)는 무시한다
    if (active !== null || panning !== null) return;
    lastClient = { x: e.clientX, y: e.clientY };
    lastMods = modifiersOf(e);

    if (e.button === 1 || spaceHeld) {
      // 가운데 버튼 자동 스크롤 같은 기본 동작을 막는다
      e.preventDefault();
      panning = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, startView: store.getState().view };
      deps.capturePointer(e.pointerId);
      updateCursor();
      return;
    }
    // 뒤로·앞으로 버튼, 펜 지우개 버튼 등은 그리기 입력이 아니다
    if (e.button !== 0 && e.button !== 2) return;
    const button: 0 | 2 = e.button === 2 ? 2 : 0;

    const s = store.getState();
    const tool = tools[pointerTool(s.tool, lastMods)];
    const p = toPixel(e.clientX, e.clientY);
    setHover(p);
    deps.capturePointer(e.pointerId);
    const input = pointerInput(p, button, e);
    active = { pointerId: e.pointerId, tool, button, last: input };
    updateCursor();
    tool.down(toolContext, input);
  }

  function pointerMove(e: PointerEventLike): void {
    if (panning !== null) {
      if (e.pointerId !== panning.pointerId) return;
      const p = panning;
      // 문서가 포인터를 따라 움직이므로 가리키는 화소는 그대로다. hover는 다시 계산하지 않는다
      setView(viewportApi.panBy(p.startView, e.clientX - p.startX, e.clientY - p.startY, deps.metrics()));
      lastClient = { x: e.clientX, y: e.clientY };
      return;
    }
    if (active !== null && e.pointerId !== active.pointerId) return;
    lastClient = { x: e.clientX, y: e.clientY };
    lastMods = modifiersOf(e);
    const p = toPixel(e.clientX, e.clientY);
    setHover(p);
    if (active === null) {
      updateCursor();
      return;
    }
    const input = pointerInput(p, active.button, e);
    // 같은 화소·같은 수정 키면 도구가 새로 할 일이 없다. 고해상도 마우스는 화소 하나 안에서도 이벤트를 여러 번 보낸다
    if (sameInput(input, active.last)) return;
    active.last = input;
    active.tool.move(toolContext, input);
  }

  function pointerUp(e: PointerEventLike): void {
    if (panning !== null) {
      if (e.pointerId === panning.pointerId) endPan();
      return;
    }
    const a = active;
    if (a === null || e.pointerId !== a.pointerId) return;
    lastClient = { x: e.clientX, y: e.clientY };
    const p = toPixel(e.clientX, e.clientY);
    setHover(p);
    // 캡처 해제가 lostpointercapture를 일으켜도 취소로 처리되지 않도록 먼저 비운다
    active = null;
    try {
      a.tool.up(toolContext, pointerInput(p, a.button, e));
    } finally {
      deps.releasePointer(a.pointerId);
      updateCursor();
    }
  }

  function pointerCancel(pointerId: number): void {
    if (active !== null && active.pointerId === pointerId) cancelStroke();
    if (panning !== null && panning.pointerId === pointerId) endPan();
  }

  function pointerLeave(): void {
    // 누르고 있는 동안에는 캡처 중이라 캔버스 밖 좌표도 계속 받으므로 hover를 지우지 않는다
    if (active !== null || panning !== null) return;
    lastClient = null;
    setHover(null);
  }

  function contextMenu(e: { preventDefault(): void }): void {
    // 오른쪽 버튼은 보조 색으로 칠하는 입력이다
    e.preventDefault();
  }

  function wheel(e: WheelEventLike): void {
    // 페이지 스크롤과 브라우저 확대(트랙패드 핀치는 ctrlKey 휠로 온다)를 막는다
    e.preventDefault();
    const dir = wheelGate(e.deltaY, e.deltaMode, e.timeStamp);
    if (dir === 0) return;
    const s = store.getState();
    const zoom = viewportApi.stepZoom(s.view.zoom, dir);
    if (zoom === s.view.zoom) return;
    const next = viewportApi.zoomAt(s.view, zoom, e.clientX, e.clientY, s.doc.width, s.doc.height, deps.metrics());
    setView(next);
    if (panning !== null) {
      // 끌기 도중 줌이 바뀌면 이후 이동량을 새 보기 기준으로 다시 잰다
      panning.startView = store.getState().view;
      panning.startX = e.clientX;
      panning.startY = e.clientY;
    }
  }

  function keyDown(e: InputKeyEventLike): void {
    if (e.code === 'Space') {
      if (e.defaultPrevented) return;
      if (keymapApi.isTextInputTarget(toTargetLike(e.target)) || deps.isInModal(e.target)) return;
      // 페이지 스크롤과, 초점이 있는 버튼이 Space로 눌리는 것을 막는다(키 반복 입력도 막는다)
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        updateCursor();
      }
      return;
    }
    if (e.code === 'Escape' && active !== null) {
      cancelStroke();
      // 단축키 처리기(버블 단계)가 같은 Esc로 선택 영역을 해제하지 않게 한다
      e.preventDefault();
    }
  }

  function keyUp(e: InputKeyEventLike): void {
    if (e.code !== 'Space' || !spaceHeld) return;
    spaceHeld = false;
    // 일부 브라우저는 Space 버튼 누름을 keyup에서 처리한다
    e.preventDefault();
    updateCursor();
  }

  function blur(): void {
    // 창을 떠나면 keyup·pointerup을 받지 못하므로 누르고 있던 상태를 모두 푼다
    cancelStroke();
    endPan();
    spaceHeld = false;
    updateCursor();
  }

  function isBusy(): boolean {
    return panning !== null || (active !== null && active.tool.isBusy());
  }

  function destroy(): void {
    if (destroyed) return;
    cancelStroke();
    endPan();
    destroyed = true;
    unsubscribe();
  }

  updateCursor();

  return {
    pointerDown,
    pointerMove,
    pointerUp,
    pointerCancel,
    pointerLeave,
    contextMenu,
    wheel,
    keyDown,
    keyUp,
    blur,
    isBusy,
    destroy,
  };
}

// ─────────────────────────────────────────────────────────────
// DOM 연결
// ─────────────────────────────────────────────────────────────

function isInModal(target: unknown): boolean {
  // Element가 없는 환경(Node)에서는 대화상자도 없다
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.closest('[aria-modal="true"]') !== null;
}

function attach(deps: CanvasInputDeps): CanvasInput {
  const { canvas } = deps;
  const win = canvas.ownerDocument.defaultView ?? window;

  const ctl = createCanvasInputController({
    store: deps.store,
    dispatch: deps.dispatch,
    tools: deps.tools,
    toolContext: deps.toolContext,
    metrics: () => deps.renderer.metrics(),
    capturePointer: (id) => {
      try {
        canvas.setPointerCapture(id);
      } catch {
        // 이미 떼어진 포인터면 InvalidStateError가 난다. 캡처 없이도 pointerup은 캔버스 위에서 받는다
      }
    },
    releasePointer: (id) => {
      try {
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      } catch {
        // 이미 풀린 캡처
      }
    },
    setCursor: (cursor) => {
      if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
    },
    isInModal,
  });

  // 터치·펜으로 끌 때 브라우저가 페이지를 스크롤하지 않게 한다
  canvas.style.touchAction = 'none';

  const onPointerDown = (e: PointerEvent): void => ctl.pointerDown(e);
  const onPointerMove = (e: PointerEvent): void => ctl.pointerMove(e);
  const onPointerUp = (e: PointerEvent): void => ctl.pointerUp(e);
  const onPointerCancel = (e: PointerEvent): void => ctl.pointerCancel(e.pointerId);
  const onPointerLeave = (): void => ctl.pointerLeave();
  const onContextMenu = (e: MouseEvent): void => ctl.contextMenu(e);
  const onWheel = (e: WheelEvent): void => ctl.wheel(e);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Space' || e.code === 'Escape') ctl.keyDown(e);
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space' || e.code === 'Escape') ctl.keyUp(e);
  };
  const onBlur = (): void => ctl.blur();

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('contextmenu', onContextMenu);
  // passive false여야 preventDefault로 페이지 스크롤·브라우저 확대를 막을 수 있다
  canvas.addEventListener('wheel', onWheel, { passive: false });
  // 캡처 단계: 단축키 처리기(버블 단계)보다 먼저 Esc를 받아 획을 취소하고 preventDefault한다
  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  win.addEventListener('blur', onBlur);

  let detached = false;
  return {
    isBusy: () => ctl.isBusy(),
    destroy: () => {
      if (detached) return;
      detached = true;
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('lostpointercapture', onPointerCancel);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keyup', onKeyUp, true);
      win.removeEventListener('blur', onBlur);
      ctl.destroy();
    },
  };
}

export const canvasInputApi: CanvasInputApi = {
  pointerTool,
  attach,
};
