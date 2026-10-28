// ui-input 브라우저 확인(QA). 실제 Chrome에서 canvasInputApi.attach와 keymapApi.attach를 실제 저장소·액션·렌더러에 붙이고,
// 조작은 CDP 드라이버(ui-input.cdp.mjs)가 실제 마우스·키·휠 입력(trusted 이벤트)으로 한다.
// 도구 구현(W2 tools-*)이 아직 없어 트랜잭션으로 한 화소씩 칠하는 시험용 도구와 시험용 스포이트를 쓴다.
import { actionsApi } from '../../../src/core/actions';
import { bufferApi } from '../../../src/core/buffer';
import { documentApi } from '../../../src/core/document';
import { storeApi } from '../../../src/core/store';
import type { Action, ActionResult, CoreAction, PixelBuffer, Point, ToolId, Transaction } from '../../../src/core/types';
import { FILE_ACTION_TYPES } from '../../../src/core/types';
import { rendererApi } from '../../../src/render/renderer';
import { viewportApi } from '../../../src/render/viewport';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../../../src/tools/types';
import { canvasInputApi } from '../../../src/ui/canvas-input';
import { keymapApi } from '../../../src/ui/keymap';
import { DEFAULT_KEYMAP } from '../../../src/ui/types';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = rendererApi.create(canvas);
renderer.syncSize();

const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
const sent: string[] = [];
const dispatch = (a: Action): ActionResult => {
  sent.push(a.type);
  if (FILE_ACTION_TYPES.some((t) => t === a.type)) return { ok: false, message: 'probe: file action' };
  return actionsApi.apply(store, a as CoreAction);
};

const calls: string[] = [];
function celOf(): PixelBuffer {
  const s = store.getState();
  return documentApi.celAt(s.doc, documentApi.layerIndex(s.doc, s.activeLayerId), s.activeFrame);
}
function paintTool(id: ToolId, paints: boolean): Tool {
  let tx: Transaction | null = null;
  const paint = (ctx: ToolContext, p: PointerInput): void => {
    if (!paints || tx === null || !tx.isActive()) return;
    const s = ctx.getState();
    if (p.x < 0 || p.y < 0 || p.x >= s.doc.width || p.y >= s.doc.height) return;
    const frame = s.doc.frames[s.activeFrame];
    const buf = tx.cel(s.activeLayerId, frame.id);
    const c = p.button === 2 ? s.secondary : s.primary;
    buf.data.set([c.r, c.g, c.b, c.a], (p.y * buf.width + p.x) * 4);
    ctx.invalidate();
  };
  return {
    id,
    cursor: id === 'pen' ? 'crosshair' : 'cell',
    down(ctx, p) { calls.push(`${id}.down ${p.x},${p.y} b${p.button}${p.alt ? ' alt' : ''}`); tx = ctx.history.beginTransaction(id); paint(ctx, p); },
    move(ctx, p) { calls.push(`${id}.move ${p.x},${p.y}`); paint(ctx, p); },
    up(ctx, p) { calls.push(`${id}.up ${p.x},${p.y}`); paint(ctx, p); tx?.commit(); tx = null; },
    cancel() { calls.push(`${id}.cancel`); tx?.cancel(); tx = null; },
    isBusy: () => tx !== null,
    footprint: (_s, p) => [p],
  };
}
function pickTool(): Tool {
  let busy = false;
  return {
    id: 'eyedropper',
    cursor: 'copy',
    down(ctx, p) {
      calls.push(`eyedropper.down ${p.x},${p.y} b${p.button}${p.alt ? ' alt' : ''}`);
      busy = true;
      const s = ctx.getState();
      const buf = documentApi.getCel(s.doc, s.activeLayerId, s.doc.frames[s.activeFrame].id);
      const i = (p.y * buf.width + p.x) * 4;
      const d = buf.data;
      ctx.dispatch({ type: 'color.setPrimary', color: { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] } });
    },
    move(_c, p) { calls.push(`eyedropper.move ${p.x},${p.y}`); },
    up(_c, p) { calls.push(`eyedropper.up ${p.x},${p.y}`); busy = false; },
    cancel() { calls.push('eyedropper.cancel'); busy = false; },
    isBusy: () => busy,
    footprint: (_s, p) => [p],
  };
}
const tools: ToolRegistry = {
  pen: paintTool('pen', true), eraser: paintTool('eraser', true), fill: paintTool('fill', true), eyedropper: pickTool(),
  line: paintTool('line', true), rect: paintTool('rect', true), ellipse: paintTool('ellipse', true),
  select: paintTool('select', false), move: paintTool('move', false),
};
const toolContext: ToolContext = {
  getState: () => store.getState(),
  get history() { return store.history; },
  dispatch: (a: CoreAction) => actionsApi.apply(store, a),
  invalidate: () => store.notifyLivePixels(),
};

const ci = canvasInputApi.attach({ canvas, store, dispatch, tools, toolContext, renderer });
keymapApi.attach(window, dispatch, DEFAULT_KEYMAP, () => ci.isBusy());

function draw(): void {
  const s = store.getState();
  const fp: Point[] = s.hover === null ? [] : tools[s.tool].footprint(s, s.hover);
  renderer.render(s, { footprint: fp });
}
store.subscribe(() => draw());
draw();

// 이벤트 관찰: 캔버스 리스너 뒤(버블 단계, document)에서 기본 동작이 막혔는지 기록한다
const seen: string[] = [];
document.addEventListener('contextmenu', (e) => seen.push(`contextmenu prevented=${e.defaultPrevented}`));
document.addEventListener('wheel', (e) => seen.push(`wheel prevented=${e.defaultPrevented} dy=${e.deltaY}`), { passive: true });
document.addEventListener('pointerdown', (e) => seen.push(`pointerdown b${e.button} cx=${e.clientX} cy=${e.clientY} alt=${e.altKey}`));
document.addEventListener('keydown', (e) => seen.push(`keydown ${e.code} key=${JSON.stringify(e.key)} prevented=${e.defaultPrevented} alt=${e.altKey}`));

function layout() {
  const s = store.getState();
  return viewportApi.layout(s.view, s.doc.width, s.doc.height, renderer.metrics());
}

const qa = {
  store,
  sent,
  calls,
  seen,
  metrics: () => renderer.metrics(),
  pixelToClient: (x: number, y: number) => viewportApi.pixelToClient(x, y, layout(), renderer.metrics()),
  /** 화소 x의 왼쪽 경계, 화소 y의 위쪽 경계 클라이언트 좌표 */
  boundaryClient: (x: number, y: number) => {
    const l = layout();
    const m = renderer.metrics();
    return { x: m.left + ((l.originX + x * l.zoom) * m.cssWidth) / m.deviceWidth, y: m.top + ((l.originY + y * l.zoom) * m.cssHeight) / m.deviceHeight };
  },
  celHash: () => bufferApi.hash(celOf()),
  pixel: (x: number, y: number) => Array.from(celOf().data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)),
  opaque: () => {
    const b = celOf();
    const out: string[] = [];
    for (let y = 0; y < b.height; y++) for (let x = 0; x < b.width; x++) if (b.data[(y * b.width + x) * 4 + 3] !== 0) out.push(`${x},${y}`);
    return out;
  },
  setPixel: (x: number, y: number, rgba: number[]) => {
    const s = store.getState();
    const tx = store.history.beginTransaction('qa');
    tx.cel(s.activeLayerId, s.doc.frames[s.activeFrame].id).data.set(rgba, (y * 32 + x) * 4);
    tx.commit();
  },
  snap: () => {
    const s = store.getState();
    return {
      tool: s.tool, view: s.view, hover: s.hover, primary: s.primary, selection: s.selection,
      frames: s.doc.frames.length, layers: s.doc.layers.length, activeFrame: s.activeFrame,
      undoDepth: store.history.undoDepth(), cursor: canvas.style.cursor, busy: ci.isBusy(),
      scrollY: window.scrollY, ti: (document.getElementById('ti') as HTMLInputElement).value,
      active: document.activeElement?.id ?? document.activeElement?.tagName,
    };
  },
  apply: (a: CoreAction) => actionsApi.apply(store, a),
  reset: () => {
    store.replaceDocument(documentApi.create({ width: 32, height: 32 }));
    store.set({ tool: 'pen' });
    calls.length = 0;
    seen.length = 0;
    sent.length = 0;
  },
};
(window as unknown as { __qa: typeof qa }).__qa = qa;
document.title = 'ready';
