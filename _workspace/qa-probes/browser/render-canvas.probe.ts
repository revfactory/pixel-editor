// render-canvas 브라우저 확인(QA). 실제 Chrome 캔버스에서 rendererApi를 실행하고 결과를 window.__qa에 둔다.
// getImageData는 화면 결과를 확인하려고 QA 코드에서만 쓴다(에디터 코드는 쓰지 않는다).
import { bufferApi } from '../../../src/core/buffer';
import { documentApi } from '../../../src/core/document';
import {
  DEFAULT_EFFECTS, DEFAULT_ONION, DEFAULT_PREVIEW, DEFAULT_PRIMARY, DEFAULT_SECONDARY, DEFAULT_TOOL_OPTIONS, DEFAULT_VIEW,
} from '../../../src/core/types';
import type { EditorState, PixelDocument, ViewState } from '../../../src/core/types';
import { rendererApi } from '../../../src/render/renderer';
import { CANVAS_COLORS } from '../../../src/render/types';

function makeDoc(w: number, h: number, frames: number): PixelDocument {
  const doc = documentApi.create({ width: w, height: h });
  for (let f = 2; f <= frames; f++) {
    doc.frames.push({ id: `f${f}`, duration: 100 });
    for (const l of doc.layers) l.cels.set(`f${f}`, bufferApi.create(w, h));
  }
  return doc;
}
function st(doc: PixelDocument, patch: Partial<EditorState> = {}): EditorState {
  return {
    doc, tool: 'pen', toolOptions: DEFAULT_TOOL_OPTIONS, primary: DEFAULT_PRIMARY, secondary: DEFAULT_SECONDARY,
    activeLayerId: doc.layers[doc.layers.length - 1].id, activeFrame: 0, selection: null, view: DEFAULT_VIEW,
    onion: DEFAULT_ONION, preview: DEFAULT_PREVIEW, effects: DEFAULT_EFFECTS, hover: null, notice: null, dirty: false, revision: 0,
    ...patch,
  };
}
function hex(c: string): number[] {
  return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
}
const canvas = document.getElementById('c') as HTMLCanvasElement;
const r = rendererApi.create(canvas);
const out: Record<string, unknown> = {};
out.dpr = devicePixelRatio;
out.syncFirst = r.syncSize();
out.size = [canvas.width, canvas.height];
const ctx = canvas.getContext('2d')!;
const readCtx = ctx; // 같은 컨텍스트를 읽는다(getContext는 같은 객체를 돌려준다)

// 1. zoom 8, 32×32. (0,0) 빨강, (1,0) 파랑, (0,1) 초록
const doc = makeDoc(32, 32, 1);
const cel = documentApi.celAt(doc, 0, 0);
const put = (x: number, y: number, c: number[]) => cel.data.set(c, (y * 32 + x) * 4);
put(0, 0, [255, 0, 0, 255]);
put(1, 0, [0, 0, 255, 255]);
put(0, 1, [0, 255, 0, 255]);
r.render(st(doc), { footprint: [] });
out.computedImageRendering = getComputedStyle(canvas).imageRendering;
out.smoothingAfterRender = ctx.imageSmoothingEnabled;
const m = r.metrics();
const ox = Math.floor((m.deviceWidth - 256) / 2);
const oy = Math.floor((m.deviceHeight - 256) / 2);
out.origin = [ox, oy];
const block = readCtx.getImageData(ox, oy, 8, 8).data;
let allRed = true;
for (let i = 0; i < block.length; i += 4) if (!(block[i] === 255 && block[i + 1] === 0 && block[i + 2] === 0 && block[i + 3] === 255)) allRed = false;
out.pixel00Block8x8AllRed = allRed;
const px = (x: number, y: number) => Array.from(readCtx.getImageData(x, y, 1, 1).data);
out.leftOfOrigin = px(ox - 1, oy);
out.outsideExpected = hex(CANVAS_COLORS.outside).concat(255);
out.pixel10FirstCol = px(ox + 8, oy + 3); // 격자선(흰 0.16)과 겹친 파랑
out.pixel10SecondCol = px(ox + 9, oy + 3); // 순수 파랑이어야 한다
out.pixel10LastCol = px(ox + 15, oy + 3);
out.pixel01Row = px(ox + 3, oy + 9);
out.below00 = px(ox + 3, oy + 7);

// 2. 창(CSS) 크기 변경 → syncSize true → render → smoothing false
canvas.style.width = '520px';
canvas.style.height = '330px';
out.syncAfterResize = r.syncSize();
out.sizeAfterResize = [canvas.width, canvas.height];
out.smoothingRightAfterSync = ctx.imageSmoothingEnabled;
r.render(st(doc), { footprint: [] });
out.smoothingAfterResizeRender = ctx.imageSmoothingEnabled;
out.computedImageRenderingAfterResize = getComputedStyle(canvas).imageRendering;
canvas.style.width = '400px';
canvas.style.height = '300px';
r.syncSize();

// 3. 격자: 투명 문서에서 문서 영역 화소가 체커 두 색만인지
const blank = makeDoc(32, 32, 1);
const A = hex(CANVAS_COLORS.checkerA), B = hex(CANVAS_COLORS.checkerB);
function nonChecker(view: ViewState): number {
  r.render(st(blank, { view }), { footprint: [] });
  const mm = r.metrics();
  const z = view.zoom;
  const x0 = Math.floor((mm.deviceWidth - 32 * z) / 2), y0 = Math.floor((mm.deviceHeight - 32 * z) / 2);
  const d = readCtx.getImageData(x0, y0, 32 * z, 32 * z).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const isA = d[i] === A[0] && d[i + 1] === A[1] && d[i + 2] === A[2];
    const isB = d[i] === B[0] && d[i + 1] === B[1] && d[i + 2] === B[2];
    if (!isA && !isB) n++;
  }
  return n;
}
out.gridZoom3 = nonChecker({ zoom: 3, panX: 0, panY: 0, showGrid: true });
out.gridZoom8Off = nonChecker({ zoom: 8, panX: 0, panY: 0, showGrid: false });
out.gridZoom8On_control = nonChecker({ zoom: 8, panX: 0, panY: 0, showGrid: true });
out.gridZoom4On_control = nonChecker({ zoom: 4, panX: 0, panY: 0, showGrid: true });

// 4. 어니언 켜고 render 전후 셀 해시
const anim = makeDoc(16, 16, 4);
for (let f = 0; f < 4; f++) {
  const c = documentApi.celAt(anim, 0, f);
  c.data.set([200, 50, 50, 128, 10, 10, 10, 255], (f * 16 + f) * 4);
}
const hashes = () => anim.layers.flatMap((l) => anim.frames.map((f) => bufferApi.hash(documentApi.getCel(anim, l.id, f.id))));
const h0 = hashes();
for (let f = 0; f < 4; f++) r.render(st(anim, { activeFrame: f, onion: { enabled: true, before: 3, after: 3, opacity: 1 } }), { footprint: [{ x: 2, y: 2 }] });
out.celHashUnchangedWithOnion = JSON.stringify(h0) === JSON.stringify(hashes());
// 어니언이 실제로 그려졌는지(프레임 1에서 0번 프레임의 화소(0,0) 위치가 이전 틴트 계열)
r.render(st(anim, { activeFrame: 1, view: { zoom: 8, panX: 0, panY: 0, showGrid: false }, onion: { enabled: true, before: 1, after: 1, opacity: 1 } }), { footprint: [] });
const mm = r.metrics();
const ax = Math.floor((mm.deviceWidth - 128) / 2), ay = Math.floor((mm.deviceHeight - 128) / 2);
out.onionBeforePixel = px(ax + 3, ay + 3); // 0번 프레임 (0,0): 알파 128 → 틴트 빨강이 체커 위에 반투명
out.onionAfterPixel = px(ax + 2 * 8 + 3, ay + 2 * 8 + 3); // 2번 프레임 (2,2): 알파 128 → 틴트 파랑
out.currentPixel = px(ax + 8 + 3, ay + 8 + 3); // 1번 프레임 (1,1): 알파 128 빨강
out.done = true;
(window as unknown as { __qa: unknown }).__qa = out;
document.getElementById('out')!.textContent = JSON.stringify(out, null, 1);
