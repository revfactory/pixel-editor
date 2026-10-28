// QA 확인용 테스트(debug-hook 1회차). 소스는 고치지 않는다.
// 구현 담당 테스트와 다른 문서·좌표·배치로 수용 기준을 다시 확인하고, 경계 사례를 관찰한다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { FILE_ACTION_TYPES } from '../../src/core/types';
import type { Action, ActionResult, CoreAction, PixelDocument, RGBA } from '../../src/core/types';
import { debugApi } from '../../src/debug/hook';
import type { DebugTarget } from '../../src/debug/types';
import { base64Api } from '../../src/io/base64';
import { pngApi } from '../../src/io/png';
import type { CanvasMetrics } from '../../src/render/types';
import { viewportApi } from '../../src/render/viewport';
import { createFillTool } from '../../src/tools/bucket';
import { createEyedropperTool } from '../../src/tools/eyedropper';
import { createEraserTool, createPenTool } from '../../src/tools/pen';
import { createMoveTool, createSelectTool } from '../../src/tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../../src/tools/shapes';
import type { ToolContext, ToolRegistry } from '../../src/tools/types';
import type { Dispatch } from '../../src/ui/types';

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const GREEN: RGBA = { r: 0, g: 255, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };

function tools(): ToolRegistry {
  return {
    pen: createPenTool(),
    eraser: createEraserTool(),
    fill: createFillTool(),
    eyedropper: createEyedropperTool(),
    line: createLineTool(),
    rect: createRectTool(),
    ellipse: createEllipseTool(),
    select: createSelectTool(),
    move: createMoveTool(),
  };
}

function make(doc: PixelDocument, opts: { metrics?: CanvasMetrics; dispatch?: (store: ReturnType<typeof storeApi.create>, log: Action[]) => Dispatch } = {}) {
  const store = storeApi.create(doc);
  const log: Action[] = [];
  const ctx: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch: (a) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const dispatch: Dispatch =
    opts.dispatch?.(store, log) ??
    ((a: Action) => {
      log.push(a);
      if (FILE_ACTION_TYPES.some((t) => t === a.type)) return Promise.resolve({ ok: false, message: 'file' });
      return actionsApi.apply(store, a as CoreAction);
    });
  const metrics: CanvasMetrics = opts.metrics ?? { left: 0, top: 0, cssWidth: 300, cssHeight: 200, deviceWidth: 450, deviceHeight: 300 };
  const target: DebugTarget = {};
  const reg = tools();
  const api = debugApi.install({ store, dispatch, tools: reg, toolContext: ctx, renderer: { metrics: () => metrics }, previewFrame: () => 7 }, target);
  return { store, api, target, log, ctx, reg, metrics };
}

function ok(r: ActionResult): void {
  if (!r.ok) throw new Error(r.message ?? 'fail');
}

describe('debug-hook 확인용', () => {
  it('A3 32×32 기본 문서: pen 두 점 획 사이를 메우고 undo 한 번에 투명으로 돌아간다', async () => {
    const { api } = make(documentApi.create({ width: 32, height: 32 }));
    const s0 = api.summary();
    expect(api.stroke('pen', [{ x: 0, y: 0 }, { x: 3, y: 0 }]).ok).toBe(true);
    for (const x of [0, 1, 2, 3]) expect(api.getPixel(x, 0)).toBe(s0.primary);
    expect(api.getPixel(4, 0)).toBe('#00000000');
    expect(api.summary().undoDepth).toBe(s0.undoDepth + 1);
    ok(await api.run({ type: 'edit.undo' }));
    expect(api.getPixel(3, 0)).toBe('#00000000');
    expect(api.colorCounts()).toEqual({});
  });

  it('A4 line 마지막 점 기준 선, 도구 상태 그대로(현재 도구 fill로도 확인)', async () => {
    const { api } = make(documentApi.create({ width: 6, height: 6 }));
    expect(api.stroke('line', [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 3, y: 1 }]).ok).toBe(true);
    const painted: string[] = [];
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (api.getPixel(x, y) !== '#00000000') painted.push(`${x},${y}`);
    expect(painted).toEqual(['0,0', '1,0', '2,1', '3,1']);
    expect(api.summary().tool).toBe('pen');
    ok(await api.run({ type: 'tool.select', tool: 'fill' }));
    ok(api.stroke('rect', [{ x: 0, y: 3 }, { x: 2, y: 5 }]));
    expect(api.summary().tool).toBe('fill');
  });

  it('A5 빈 점 목록은 rect·line에서도 ok false, 상태 그대로', () => {
    const { api } = make(documentApi.create({ width: 4, height: 4 }));
    ok(api.stroke('pen', [{ x: 2, y: 2 }]));
    const h = api.celHash();
    const d = api.summary().undoDepth;
    for (const t of ['pen', 'rect', 'line'] as const) {
      const r = api.stroke(t, []);
      expect(r.ok).toBe(false);
    }
    expect(api.celHash()).toBe(h);
    expect(api.summary().undoDepth).toBe(d);
  });

  it('A6 차단 액션은 dispatch하지 않고 run이 Promise를 돌려준다', async () => {
    const { api, log } = make(documentApi.create({ width: 4, height: 4 }));
    const p = api.run({ type: 'file.open' });
    expect(p).toBeInstanceOf(Promise);
    const r1 = await p;
    const r2 = await api.run({ type: 'file.save' });
    expect([r1.ok, r2.ok]).toEqual([false, false]);
    expect(r1.message).toContain('loadProject');
    expect(r2.message).toContain('saveProject');
    expect(log).toHaveLength(0);
    ok(await api.run({ type: 'tool.select', tool: 'fill' }));
    expect(api.summary().tool).toBe('fill');
    expect(log).toEqual([{ type: 'tool.select', tool: 'fill' }]);
  });

  it('A7 레이어 순서를 바꾼 뒤에도 숫자 지정은 doc.layers(아래부터) 인덱스다', async () => {
    const { api, store } = make(documentApi.create({ width: 2, height: 1 }));
    ok(await api.run({ type: 'layer.add' })); // l2 위
    ok(await api.run({ type: 'layer.add' })); // l3 맨 위
    // 각 레이어에 다른 색을 칠한다: 활성 레이어를 바꿔 가며 pen
    for (const [id, color] of [['l1', RED], ['l2', GREEN], ['l3', BLUE]] as const) {
      ok(await api.run({ type: 'layer.select', layerId: id }));
      ok(await api.run({ type: 'color.setPrimary', color }));
      ok(api.stroke('pen', [{ x: 0, y: 0 }]));
    }
    // l3를 맨 아래로
    ok(await api.run({ type: 'layer.move', layerId: 'l3', toIndex: 0 }));
    const order = store.getState().doc.layers.map((l) => l.id);
    expect(order).toEqual(['l3', 'l1', 'l2']);
    expect(api.getPixel(0, 0, { layer: 0 })).toBe('#0000ff');
    expect(api.getPixel(0, 0, { layer: 1 })).toBe('#ff0000');
    expect(api.getPixel(0, 0, { layer: 2 })).toBe('#00ff00');
    // 맨 위 인덱스 값이 합성 결과와 같다
    expect(api.getCompositePixel(0, 0)).toBe(api.getPixel(0, 0, { layer: 2 }));
    expect(api.getPixel(-1, 0)).toBeNull();
    expect(api.getPixel(0, 0, { layer: 3 })).toBeNull();
    expect(api.getPixel(0, 0, { layer: 0, frame: 0.5 })).toBeNull();
    expect(() => api.celHash({ frame: 0.5 })).toThrow(Error);
    // summary.layers도 아래부터
    expect(api.summary().layers.map((l) => l.id)).toEqual(['l3', 'l1', 'l2']);
    expect(api.summary().activeLayerIndex).toBe(0);
  });

  it('A8 비정수 장치 비율·줌 3·팬에서도 viewportApi.pixelToClient와 같고 clientToPixel로 되돌아온다', async () => {
    const metrics: CanvasMetrics = { left: 33, top: 7, cssWidth: 301, cssHeight: 199, deviceWidth: 452, deviceHeight: 298 };
    const { api, store } = make(documentApi.create({ width: 17, height: 9 }), { metrics });
    ok(await api.run({ type: 'view.set', patch: { zoom: 3, panX: -11, panY: 4 } }));
    const s = store.getState();
    const layout = viewportApi.layout(s.view, 17, 9, metrics);
    for (const [x, y] of [[0, 0], [16, 8], [8, 4], [3, 7]]) {
      const p = api.pixelToClient(x, y);
      expect(p).toEqual(viewportApi.pixelToClient(x, y, layout, metrics));
      expect(viewportApi.clientToPixel(p.x, p.y, layout, metrics)).toEqual({ x, y });
    }
  });

  it('A9 grid 배치·배율 3·간격 2에서도 PNG 크기와 meta.size가 같다', async () => {
    const { api } = make(documentApi.create({ width: 5, height: 4 }));
    ok(api.stroke('pen', [{ x: 4, y: 3 }]));
    ok(await api.run({ type: 'frame.duplicate' }));
    ok(await api.run({ type: 'frame.duplicate' }));
    const { png, json } = api.exportSheet({ scale: 3, padding: 2, layout: { kind: 'grid', columns: 2 } });
    const img = pngApi.decode(base64Api.decode(png));
    expect({ w: img.width, h: img.height }).toEqual(json.meta.size);
    // 2열 2행: 너비 2×15 + 2 = 32, 높이 2×12 + 2 = 26
    expect(json.meta.size).toEqual({ w: 32, h: 26 });
    expect(bufferApi.get(img, 14, 11)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(bufferApi.get(img, 15, 11)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('A10 alphaStats: 알파 0·1·128·254·255 경계', () => {
    const doc = documentApi.create({ width: 5, height: 2 });
    const cel = documentApi.celAt(doc, 0, 0);
    [0, 1, 128, 254, 255].forEach((a, x) => bufferApi.set(cel, x, 0, { r: 10, g: 20, b: 30, a }));
    // 알파 0이지만 RGB가 남은 화소
    bufferApi.set(cel, 0, 1, { r: 9, g: 9, b: 9, a: 0 });
    const { api } = make(doc);
    expect(api.alphaStats()).toEqual({ transparent: 6, opaque: 1, partial: 3 });
    expect(api.alphaStats('composite')).toEqual({ transparent: 6, opaque: 1, partial: 3 });
    // 알파 0 화소는 RGB와 관계없이 colorCounts에서 빠진다
    expect(api.colorCounts()).toEqual({ '#0a141e01': 1, '#0a141e80': 1, '#0a141efe': 1, '#0a141e': 1 });
  });

  it('A11 colorCounts(all)은 숨긴 레이어 셀까지 합산한다', async () => {
    const { api } = make(documentApi.create({ width: 3, height: 3 }));
    ok(api.stroke('pen', [{ x: 0, y: 0 }, { x: 2, y: 0 }])); // l1 f0: 3화소 #080808
    ok(await api.run({ type: 'frame.add' }));
    ok(await api.run({ type: 'color.setPrimary', color: RED }));
    ok(api.stroke('rect', [{ x: 0, y: 0 }, { x: 2, y: 2 }])); // l1 f1: 8화소 빨강
    ok(await api.run({ type: 'layer.add' }));
    ok(api.stroke('pen', [{ x: 1, y: 1 }])); // l2 f1: 1화소 빨강
    ok(await api.run({ type: 'layer.setProps', props: { visible: false } }));
    expect(api.colorCounts('all')).toEqual({ '#080808': 3, '#ff0000': 9 });
  });

  it('A12 레이어 2·프레임 2 문서 왕복과 version 2 거부', async () => {
    const { api, log } = make(documentApi.create({ width: 4, height: 3 }));
    ok(api.stroke('pen', [{ x: 0, y: 0 }, { x: 3, y: 2 }]));
    ok(await api.run({ type: 'frame.add' }));
    ok(await api.run({ type: 'layer.add' }));
    ok(await api.run({ type: 'color.setPrimary', color: { r: 1, g: 2, b: 3, a: 77 } }));
    ok(api.stroke('rect', [{ x: 0, y: 0 }, { x: 3, y: 2 }]));
    const refs = [{ layer: 0, frame: 0 }, { layer: 0, frame: 1 }, { layer: 1, frame: 0 }, { layer: 1, frame: 1 }];
    const hashes = refs.map((r) => api.celHash(r));
    const text = api.saveProject();
    ok(await api.run({ type: 'document.new', options: { width: 9, height: 9 } }));
    expect(api.summary().width).toBe(9);
    ok(api.loadProject(text));
    expect(refs.map((r) => api.celHash(r))).toEqual(hashes);
    expect(api.summary().width).toBe(4);
    expect(api.summary().layers).toHaveLength(2);
    expect(api.summary().frames).toHaveLength(2);
    const n = log.length;
    const v2 = JSON.stringify({ ...JSON.parse(text), version: 2 });
    const r = api.loadProject(v2);
    expect(r.ok).toBe(false);
    expect(typeof r.message).toBe('string');
    expect(log).toHaveLength(n);
    expect(refs.map((x) => api.celHash(x))).toEqual(hashes);
  });

  it('A13 바꾼 팔레트 gpl 왕복, 머리글 없는 텍스트는 팔레트·실행 취소 깊이 그대로', async () => {
    const { api } = make(documentApi.create({ width: 2, height: 2 }));
    ok(await api.run({ type: 'palette.set', colors: [BLUE, RED, GREEN, { r: 17, g: 34, b: 51, a: 255 }] }));
    const before = api.summary().palette;
    const gpl = api.savePalette('gpl');
    ok(await api.run({ type: 'palette.move', from: 0, to: 3 }));
    expect(api.summary().palette).not.toEqual(before);
    expect(api.loadPalette(gpl, 'gpl').ok).toBe(true);
    expect(api.summary().palette).toEqual(before);
    const depth = api.summary().undoDepth;
    const bad = api.loadPalette(gpl.replace('GIMP Palette\n', ''), 'gpl');
    expect(bad.ok).toBe(false);
    expect(api.summary().palette).toEqual(before);
    expect(api.summary().undoDepth).toBe(depth);
  });

  it('A14 hook.ts 코드에 window·globalThis·self·document 전역 참조가 없다', () => {
    const src = readFileSync(new URL('../../src/debug/hook.ts', import.meta.url), 'utf8');
    // 주석과 문자열 리터럴('document.new' 같은 액션 type, import 경로)을 지운 코드만 본다
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
    expect(code).not.toMatch(/\bwindow\b/);
    expect(code).not.toMatch(/\bglobalThis\b/);
    expect(code).not.toMatch(/\bself\b/);
    expect(code).not.toMatch(/\bdocument\./);
  });

  it('E1 A2 기본 32×32 summary, preview.frame은 deps.previewFrame 값', () => {
    const { api } = make(documentApi.create({ width: 32, height: 32 }));
    const s = api.summary();
    expect(s.width).toBe(32);
    expect(s.layers).toHaveLength(1);
    expect(s.frames).toHaveLength(1);
    expect(s.palette).toHaveLength(15);
    for (const h of s.palette) expect(h).toMatch(/^#[0-9a-f]{6}$/);
    expect(s.hover).toBeNull();
    expect(s.preview.frame).toBe(7);
  });

  it('E2 관찰: 디스패처가 Promise를 돌려주면 loadPalette는 ok false지만 팔레트는 바뀐다', async () => {
    const { api } = make(documentApi.create({ width: 2, height: 2 }), {
      dispatch: (store) => async (a: Action) => actionsApi.apply(store, a as CoreAction),
    });
    const r = api.loadPalette('ff0000\n', 'hex');
    expect(r.ok).toBe(false);
    expect(api.summary().palette).toEqual(['#ff0000']);
  });

  it('E3 관찰: 같은 도구 객체가 캔버스 획 도중일 때 stroke를 부르면', () => {
    const { api, reg, ctx } = make(documentApi.create({ width: 4, height: 1 }));
    reg.pen.down(ctx, { x: 0, y: 0, button: 0, shift: false, ctrl: false, alt: false });
    const r = api.stroke('pen', [{ x: 3, y: 0 }]);
    // 결과를 기록만 한다
    console.log('E3', JSON.stringify(r), api.summary().undoDepth, [0, 1, 2, 3].map((x) => api.getPixel(x, 0)).join(' '), reg.pen.isBusy());
  });
});
