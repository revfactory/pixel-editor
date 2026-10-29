import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../core/actions';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import { FILE_ACTION_TYPES } from '../core/types';
import type { Action, ActionResult, CoreAction, EditorStore, PixelBuffer, PixelDocument, RGBA } from '../core/types';
import { base64Api } from '../io/base64';
import { pngApi } from '../io/png';
import type { CanvasMetrics } from '../render/types';
import { viewportApi } from '../render/viewport';
import { createFillTool } from '../tools/bucket';
import { createEyedropperTool } from '../tools/eyedropper';
import { createEraserTool, createPenTool } from '../tools/pen';
import { createSelectTool, createMoveTool } from '../tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../tools/shapes';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../tools/types';
import type { Dispatch } from '../ui/types';
import { debugApi } from './hook';
import { DEBUG_RUN_BLOCKED_TYPES, PXE_HOOK_VERSION } from './types';
import type { CelRef, DebugTarget, PxeDebugApi } from './types';

// ASCII 격자 범례. 기대 격자는 손으로 적고, 결과는 훅의 getPixel로 읽어 같은 문자로 바꿔 비교한다.
const RGBA_LEGEND: Readonly<Record<string, RGBA>> = {
  '.': { r: 0, g: 0, b: 0, a: 0 },
  '#': { r: 0x08, g: 0x08, b: 0x08, a: 255 }, // 기본 주 색
  o: { r: 0xf8, g: 0xf8, b: 0xf8, a: 255 }, // 기본 보조 색
  c: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }, // 시안
  h: { r: 0x08, g: 0xf8, b: 0xf8, a: 128 }, // 반투명 시안
  e: { r: 0x08, g: 0xf8, b: 0xf8, a: 1 }, // 반투명 하한
  f: { r: 0x08, g: 0xf8, b: 0xf8, a: 254 }, // 반투명 상한
};
const HEX_LEGEND: Readonly<Record<string, string>> = {
  '.': '#00000000',
  '#': '#080808',
  o: '#f8f8f8',
  c: '#08f8f8',
  h: '#08f8f880',
  e: '#08f8f801',
  f: '#08f8f8fe',
};

/** 테스트 준비용: 저장소를 만들기 전의 문서 셀에 격자를 직접 적는다 */
function paintRows(buf: PixelBuffer, rows: readonly string[]): void {
  if (rows.length !== buf.height) throw new Error(`행 수 ${rows.length}가 높이 ${buf.height}와 다르다`);
  rows.forEach((row, y) => {
    if (row.length !== buf.width) throw new Error(`행 ${y}의 길이가 ${buf.width}가 아니다`);
    for (let x = 0; x < buf.width; x++) {
      const c = RGBA_LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      bufferApi.set(buf, x, y, c);
    }
  });
}

/** 훅의 getPixel로 셀을 읽어 범례 문자 행으로 바꾼다. 범례에 없는 색은 '?' */
function rowsOf(api: PxeDebugApi, at?: CelRef): string[] {
  const { width, height } = api.summary();
  const byHex = new Map(Object.entries(HEX_LEGEND).map(([ch, hex]) => [hex, ch]));
  const out: string[] = [];
  for (let y = 0; y < height; y++) {
    let line = '';
    for (let x = 0; x < width; x++) {
      const hex = api.getPixel(x, y, at);
      line += hex === null ? '!' : (byHex.get(hex) ?? '?');
    }
    out.push(line);
  }
  return out;
}

function expectOk(r: ActionResult): void {
  if (!r.ok) throw new Error(`준비 액션 실패: ${r.message ?? ''}`);
}

/**
 * 레이어·프레임 수를 맞춘 문서에 격자를 적는다. 키는 '레이어 인덱스:프레임 인덱스'(레이어 0이 맨 아래).
 * 레이어·프레임 추가는 실제 액션으로 하고, 셀 내용은 저장소를 만들기 전에 적는다
 */
function buildDoc(
  width: number,
  height: number,
  layerCount: number,
  frameCount: number,
  cels: Readonly<Record<string, readonly string[]>>,
): PixelDocument {
  const tmp = storeApi.create(documentApi.create({ width, height }));
  for (let i = 1; i < layerCount; i++) expectOk(actionsApi.apply(tmp, { type: 'layer.add' }));
  for (let i = 1; i < frameCount; i++) expectOk(actionsApi.apply(tmp, { type: 'frame.add' }));
  const doc = documentApi.clone(tmp.getState().doc);
  for (const [key, rows] of Object.entries(cels)) {
    const [li, fi] = key.split(':').map(Number);
    paintRows(documentApi.celAt(doc, li, fi), rows);
  }
  return doc;
}

function makeTools(): ToolRegistry {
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

/** 가짜 캔버스 크기: CSS 400×300, 장치 800×600(비율 2), 왼쪽 위 (10, 20) */
const METRICS: CanvasMetrics = { left: 10, top: 20, cssWidth: 400, cssHeight: 300, deviceWidth: 800, deviceHeight: 600 };

function isCoreAction(a: Action): a is CoreAction {
  return !FILE_ACTION_TYPES.some((t) => t === a.type);
}

interface Harness {
  readonly store: EditorStore;
  readonly api: PxeDebugApi;
  readonly target: DebugTarget;
  readonly toolContext: ToolContext;
  /** deps.dispatch가 받은 액션 */
  readonly dispatched: Action[];
}

interface SetupOptions {
  readonly tools?: ToolRegistry;
  readonly previewFrame?: () => number;
  readonly dispatch?: Dispatch;
}

function setup(doc: PixelDocument = documentApi.create({ width: 32, height: 32 }), over: SetupOptions = {}): Harness {
  const store = storeApi.create(doc);
  const toolContext: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch: (a) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const dispatched: Action[] = [];
  const dispatch: Dispatch =
    over.dispatch ??
    ((action) => {
      dispatched.push(action);
      if (isCoreAction(action)) return actionsApi.apply(store, action);
      return Promise.resolve({ ok: false, message: '테스트 디스패처는 파일 액션을 처리하지 않는다' });
    });
  const target: DebugTarget = {};
  const api = debugApi.install(
    {
      store,
      dispatch,
      tools: over.tools ?? makeTools(),
      toolContext,
      renderer: { metrics: () => METRICS },
      previewFrame: over.previewFrame ?? (() => 0),
    },
    target,
  );
  return { store, api, target, toolContext, dispatched };
}

// ─────────────────────────────────────────────────────────────

describe('debugApi.install', () => {
  it('install 뒤 target.__pxe.version은 PXE_HOOK_VERSION(버전 3)이고 PxeDebugApi의 모든 함수(summary, getPixel, getCompositePixel, celHash, celCopy, alphaStats, colorCounts, pixelToClient, run, stroke, exportPng, exportSheet, savePalette, loadPalette, saveProject, loadProject, drawPixelMap, readPixelMap, previewImage)가 있다', () => {
    const { api, target } = setup();
    expect(target.__pxe).toBe(api);
    expect(target.__pxe?.version).toBe(PXE_HOOK_VERSION);
    const fns = {
      summary: target.__pxe?.summary,
      getPixel: target.__pxe?.getPixel,
      getCompositePixel: target.__pxe?.getCompositePixel,
      celHash: target.__pxe?.celHash,
      celCopy: target.__pxe?.celCopy,
      alphaStats: target.__pxe?.alphaStats,
      colorCounts: target.__pxe?.colorCounts,
      pixelToClient: target.__pxe?.pixelToClient,
      run: target.__pxe?.run,
      stroke: target.__pxe?.stroke,
      exportPng: target.__pxe?.exportPng,
      exportSheet: target.__pxe?.exportSheet,
      savePalette: target.__pxe?.savePalette,
      loadPalette: target.__pxe?.loadPalette,
      saveProject: target.__pxe?.saveProject,
      loadProject: target.__pxe?.loadProject,
      drawPixelMap: target.__pxe?.drawPixelMap,
      readPixelMap: target.__pxe?.readPixelMap,
      previewImage: target.__pxe?.previewImage,
    };
    expect(Object.keys(fns)).toHaveLength(19);
    for (const [name, fn] of Object.entries(fns)) {
      expect(typeof fn, name).toBe('function');
    }
  });

  it('hook.ts의 코드(주석 제외)는 window 전역을 참조하지 않고 target 인자로만 훅을 붙인다', () => {
    const source = readFileSync(new URL('./hook.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\bwindow\b/);
    expect(code).not.toMatch(/\bglobalThis\b/);
    expect(code).toContain('target.__pxe = api');
    // 일반 객체 두 개에 각각 설치하면 각자 자기 훅을 가지고 전역에는 아무것도 붙지 않는다
    const a = setup();
    const b = setup();
    expect(a.target.__pxe).toBe(a.api);
    expect(b.target.__pxe).toBe(b.api);
    expect(a.api).not.toBe(b.api);
    expect('__pxe' in globalThis).toBe(false);
  });
});

describe('summary', () => {
  it('새 32×32 문서의 summary는 width 32, layers 1개, frames 1개이고 palette는 소문자 hex 15개이며 hover는 null이다', async () => {
    // 다른 크기 문서에서 시작해 run으로 새 문서를 만든다
    const { api } = setup(documentApi.create({ width: 8, height: 8 }));
    expectOk(await api.run({ type: 'hover.set', point: { x: 1, y: 1 } }));
    expectOk(await api.run({ type: 'document.new', options: { width: 32, height: 32 } }));
    const s = api.summary();
    expect(s.width).toBe(32);
    expect(s.height).toBe(32);
    expect(s.name).toBe('sprite');
    expect(s.layers).toEqual([{ id: 'l1', name: '레이어 1', visible: true, opacity: 1 }]);
    expect(s.frames).toEqual([{ id: 'f1', duration: 100 }]);
    expect(s.palette).toEqual([
      '#080808',
      '#181828',
      '#282838',
      '#f8f8f8',
      '#e8e8f8',
      '#c8c8d8',
      '#f8e8c8',
      '#f8b898',
      '#08f8f8',
      '#c808f8',
      '#b808e8',
      '#f8d808',
      '#f8f8b8',
      '#081818',
      '#182838',
    ]);
    for (const hex of s.palette) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    expect(s.hover).toBeNull();
    expect(s.activeLayerId).toBe('l1');
    expect(s.activeLayerIndex).toBe(0);
    expect(s.activeFrame).toBe(0);
    expect(s.tool).toBe('pen');
    expect(s.primary).toBe('#080808');
    expect(s.secondary).toBe('#f8f8f8');
    expect(s.selection).toBeNull();
    expect(s.undoDepth).toBe(0);
    expect(s.redoDepth).toBe(0);
    expect(s.dirty).toBe(false);
    expect(s.notice).toBeNull();
    expect(s.preview).toEqual({ playing: false, frame: 0, scale: 2, background: 'checker' });
    expect(s.view).toEqual({ zoom: 8, panX: 0, panY: 0, showGrid: true });
  });

  it('summary의 preview.frame은 deps.previewFrame(), hover는 state.hover, 배경색은 hex, notice는 알림 문구다', async () => {
    let previewFrame = 0;
    const { api } = setup(documentApi.create({ width: 8, height: 8 }), { previewFrame: () => previewFrame });
    previewFrame = 2;
    expectOk(await api.run({ type: 'hover.set', point: { x: 3, y: 4 } }));
    expectOk(
      await api.run({ type: 'preview.set', patch: { background: { kind: 'color', color: { r: 8, g: 24, b: 24, a: 255 } } } }),
    );
    expectOk(await api.run({ type: 'notice.show', level: 'info', text: '안내 문구' }));
    expectOk(await api.run({ type: 'layer.add' }));
    const s = api.summary();
    expect(s.preview.frame).toBe(2);
    expect(s.preview.background).toBe('#081818');
    expect(s.hover).toEqual({ x: 3, y: 4 });
    expect(s.notice).toBe('안내 문구');
    expect(s.activeLayerId).toBe('l2');
    expect(s.activeLayerIndex).toBe(1);
    expect(s.undoDepth).toBe(1);
    expect(s.dirty).toBe(true);
    expect(s.revision).toBe(1);
  });
});

// 타입 밖 도구 이름을 ToolId 자리에 넣기 위한 표. 자동화(JS)가 잘못된 이름을 넘기는 경우를 흉내 낸다
const TOOL_NAME_PROBE: Readonly<Record<string, Parameters<PxeDebugApi['stroke']>[0]>> = JSON.parse(
  JSON.stringify({ toString: 'toString', brush: 'brush' }),
);

describe('stroke', () => {
  it("stroke('pen', [{x:0,y:0},{x:3,y:0}]) 뒤 getPixel(3,0)이 primary hex이고 undoDepth가 1 늘며, run({type:'edit.undo'}) 뒤 getPixel(3,0)은 '#00000000'이다", async () => {
    const { api } = setup(documentApi.create({ width: 5, height: 2 }));
    const before = api.summary();
    const hashBefore = api.celHash();
    expect(api.stroke('pen', [{ x: 0, y: 0 }, { x: 3, y: 0 }])).toEqual({ ok: true });
    expect(api.getPixel(3, 0)).toBe(before.primary);
    expect(api.getPixel(3, 0)).toBe('#080808');
    expect(api.summary().undoDepth).toBe(before.undoDepth + 1);
    expect(rowsOf(api)).toEqual(['####.', '.....']);

    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.getPixel(3, 0)).toBe('#00000000');
    expect(rowsOf(api)).toEqual(['.....', '.....']);
    expect(api.celHash()).toBe(hashBefore);
  });

  it("현재 도구가 'pen'일 때 stroke('line', [{x:0,y:0},{x:5,y:5},{x:3,y:1}]) 뒤 칠해진 화소는 (0,0),(1,0),(2,1),(3,1)뿐이고 summary().tool은 'pen' 그대로다", () => {
    const { api } = setup(documentApi.create({ width: 6, height: 6 }));
    expect(api.summary().tool).toBe('pen');
    expect(api.stroke('line', [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 3, y: 1 }]).ok).toBe(true);
    expect(rowsOf(api)).toEqual([
      '##....',
      '..##..',
      '......',
      '......',
      '......',
      '......',
    ]);
    expect(api.summary().tool).toBe('pen');
    // 끌기 하나가 실행 취소 한 단계다
    expect(api.summary().undoDepth).toBe(1);
  });

  it("stroke('pen', [])는 ok false이고 celHash와 undoDepth가 그대로다", () => {
    const { api } = setup(documentApi.create({ width: 4, height: 4 }));
    expectOk(api.stroke('pen', [{ x: 1, y: 1 }]));
    const hash = api.celHash();
    const depth = api.summary().undoDepth;
    expect(depth).toBe(1);

    const r = api.stroke('pen', []);
    expect(r.ok).toBe(false);
    expect(r.message).toBeDefined();
    expect(api.celHash()).toBe(hash);
    expect(api.summary().undoDepth).toBe(depth);

    // 정수가 아닌 좌표도 칠하지 않는다
    expect(api.stroke('pen', [{ x: 0.5, y: 0 }]).ok).toBe(false);
    expect(api.celHash()).toBe(hash);
    expect(api.summary().undoDepth).toBe(depth);
  });

  it('stroke는 deps.tools[tool]의 down(첫 점) → move(둘째 점부터 마지막 점까지) → up(마지막 점)을 deps.toolContext로 부르고, 점이 하나면 down·up만 부른다', () => {
    const log: string[] = [];
    const ctxSeen: ToolContext[] = [];
    const record =
      (kind: string) =>
      (ctx: ToolContext, p: PointerInput): void => {
        ctxSeen.push(ctx);
        log.push(`${kind} ${p.x},${p.y} b${p.button} shift=${String(p.shift)} ctrl=${String(p.ctrl)} alt=${String(p.alt)}`);
      };
    const recorder: Tool = {
      id: 'pen',
      cursor: 'crosshair',
      down: record('down'),
      move: record('move'),
      up: record('up'),
      cancel: () => log.push('cancel'),
      isBusy: () => false,
      footprint: () => [],
    };
    const { api, toolContext } = setup(documentApi.create({ width: 8, height: 8 }), {
      tools: { ...makeTools(), pen: recorder },
    });

    expectOk(api.stroke('pen', [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 2 }], { button: 2, shift: true }));
    expect(log).toEqual([
      'down 1,1 b2 shift=true ctrl=false alt=false',
      'move 2,1 b2 shift=true ctrl=false alt=false',
      'move 3,2 b2 shift=true ctrl=false alt=false',
      'up 3,2 b2 shift=true ctrl=false alt=false',
    ]);
    for (const ctx of ctxSeen) expect(ctx).toBe(toolContext);

    log.length = 0;
    expectOk(api.stroke('pen', [{ x: 4, y: 4 }]));
    expect(log).toEqual(['down 4,4 b0 shift=false ctrl=false alt=false', 'up 4,4 b0 shift=false ctrl=false alt=false']);
  });

  it('stroke 도중 도구가 예외를 던지면 cancel을 부르고 ok false를 돌려준다', () => {
    const log: string[] = [];
    const broken: Tool = {
      id: 'fill',
      cursor: 'crosshair',
      down: () => log.push('down'),
      move: () => {
        throw new Error('고장');
      },
      up: () => log.push('up'),
      cancel: () => log.push('cancel'),
      isBusy: () => false,
      footprint: () => [],
    };
    const { api } = setup(documentApi.create({ width: 4, height: 4 }), { tools: { ...makeTools(), fill: broken } });
    const r = api.stroke('fill', [{ x: 0, y: 0 }, { x: 1, y: 0 }]);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('고장');
    expect(log).toEqual(['down', 'cancel']);
  });

  it("stroke('rect', …, {button: 2})는 보조 색으로 칠하고 실행 취소 한 번으로 되돌아간다", async () => {
    const { api } = setup(documentApi.create({ width: 5, height: 4 }));
    const hash = api.celHash();
    expectOk(api.stroke('rect', [{ x: 0, y: 0 }, { x: 3, y: 2 }], { button: 2 }));
    expect(rowsOf(api)).toEqual(['oooo.', 'o..o.', 'oooo.', '.....']);
    expect(api.summary().undoDepth).toBe(1);
    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.celHash()).toBe(hash);
  });

  it("stroke('select')는 선택 영역만 바꾸고 문서는 바꾸지 않는다(ok true와 변경 없음 문구)", () => {
    const { api } = setup(documentApi.create({ width: 6, height: 6 }));
    const hash = api.celHash();
    const r = api.stroke('select', [{ x: 1, y: 1 }, { x: 3, y: 2 }]);
    expect(r.ok).toBe(true);
    expect(r.message).toBeDefined();
    expect(api.summary().selection).toEqual({ x: 1, y: 1, w: 3, h: 2 });
    expect(api.summary().tool).toBe('pen');
    expect(api.celHash()).toBe(hash);
    expect(api.summary().undoDepth).toBe(0);
  });

  it('숨긴 레이어에 stroke하면 화소가 그대로이고 도구의 경고 알림이 남는다', async () => {
    const { api } = setup(documentApi.create({ width: 3, height: 3 }));
    expectOk(await api.run({ type: 'layer.setProps', props: { visible: false } }));
    const hash = api.celHash();
    const r = api.stroke('pen', [{ x: 1, y: 1 }]);
    expect(r.ok).toBe(true);
    expect(r.message).toBeDefined();
    expect(api.celHash()).toBe(hash);
    expect(api.summary().notice).toBe('숨긴 레이어에는 그릴 수 없습니다');
  });

  it('알 수 없는 도구 이름이면 ok false다', () => {
    const { api } = setup(documentApi.create({ width: 3, height: 3 }));
    const names: string[] = ['toString', 'brush'];
    for (const name of names) {
      const tool = TOOL_NAME_PROBE[name];
      expect(api.stroke(tool, [{ x: 0, y: 0 }]).ok).toBe(false);
    }
  });
});

describe('run', () => {
  it("run({type:'file.open'})과 run({type:'file.save'})는 deps.dispatch를 부르지 않고 ok false이며 message에 각각 'loadProject', 'saveProject'가 들어간다. run({type:'tool.select', tool:'fill'})은 summary().tool을 'fill'로 바꾼다", async () => {
    const { api, dispatched } = setup();
    const open = await api.run({ type: 'file.open' });
    expect(open.ok).toBe(false);
    expect(open.message).toContain('loadProject');
    const save = await api.run({ type: 'file.save' });
    expect(save.ok).toBe(false);
    expect(save.message).toContain('saveProject');
    expect(dispatched).toEqual([]);

    const sel = await api.run({ type: 'tool.select', tool: 'fill' });
    expect(sel.ok).toBe(true);
    expect(api.summary().tool).toBe('fill');
    expect(dispatched).toEqual([{ type: 'tool.select', tool: 'fill' }]);
  });

  it('DEBUG_RUN_BLOCKED_TYPES의 7개 액션은 모두 dispatch하지 않고 대신 쓸 함수 이름을 알린다. autosave.restore는 dispatch한다', async () => {
    const { api, dispatched } = setup();
    const expected: readonly (readonly [Action, string])[] = [
      [{ type: 'file.new' }, 'document.new'],
      [{ type: 'file.open' }, 'loadProject'],
      [{ type: 'file.save' }, 'saveProject'],
      [{ type: 'file.exportPng' }, 'exportPng'],
      [{ type: 'file.exportSheet' }, 'exportSheet'],
      [{ type: 'palette.import' }, 'loadPalette'],
      [{ type: 'palette.export', format: 'gpl' }, 'savePalette'],
    ];
    expect(expected.map(([a]) => a.type)).toEqual([...DEBUG_RUN_BLOCKED_TYPES]);
    for (const [action, alt] of expected) {
      const r = await api.run(action);
      expect(r.ok, action.type).toBe(false);
      expect(r.message, action.type).toContain(alt);
    }
    expect(dispatched).toEqual([]);

    await api.run({ type: 'autosave.restore' });
    expect(dispatched).toEqual([{ type: 'autosave.restore' }]);
  });

  it('run은 deps.dispatch 결과를 그대로 돌려주고, dispatch가 던진 예외는 ok false로 바꾼다', async () => {
    const ok = setup();
    expect(await ok.api.run({ type: 'edit.undo' })).toEqual({ ok: false, message: '되돌릴 기록이 없습니다' });

    const throwing = setup(documentApi.create({ width: 2, height: 2 }), {
      dispatch: () => {
        throw new Error('디스패처 고장');
      },
    });
    const r = await throwing.api.run({ type: 'layer.add' });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('디스패처 고장');
  });
});

describe('getPixel·getCompositePixel·celHash·celCopy', () => {
  // 3×2, 레이어 2개(아래 l1, 위 l2), 프레임 1개
  const twoLayers = (): PixelDocument =>
    buildDoc(3, 2, 2, 1, {
      '0:0': ['o..', '...'],
      '1:0': ['#..', '.c.'],
    });

  it('getPixel(-1,0)은 null이고, 레이어 2개 문서에서 getPixel(x,y,{layer:1})은 위 레이어 값을 읽는다', () => {
    const { api } = setup(twoLayers());
    expect(api.getPixel(-1, 0)).toBeNull();
    expect(api.getPixel(0, -1)).toBeNull();
    expect(api.getPixel(3, 0)).toBeNull();
    expect(api.getPixel(0, 2)).toBeNull();
    expect(api.getPixel(0.5, 0)).toBeNull();

    expect(api.getPixel(0, 0, { layer: 1 })).toBe('#080808');
    expect(api.getPixel(1, 1, { layer: 1 })).toBe('#08f8f8');
    expect(api.getPixel(0, 0, { layer: 0 })).toBe('#f8f8f8');
    expect(api.getPixel(1, 1, { layer: 0 })).toBe('#00000000');
    expect(api.getPixel(0, 0, { layer: 'l2' })).toBe('#080808');
    expect(api.getPixel(0, 0, { layer: 'l1' })).toBe('#f8f8f8');
    expect(rowsOf(api, { layer: 1 })).toEqual(['#..', '.c.']);
    expect(rowsOf(api, { layer: 0 })).toEqual(['o..', '...']);
    // 생략하면 활성 레이어(새 저장소는 맨 위 레이어)
    expect(api.summary().activeLayerId).toBe('l2');
    expect(api.getPixel(0, 0)).toBe('#080808');

    // 잘못된 셀 지정은 null
    expect(api.getPixel(0, 0, { layer: 2 })).toBeNull();
    expect(api.getPixel(0, 0, { layer: -1 })).toBeNull();
    expect(api.getPixel(0, 0, { layer: 0.5 })).toBeNull();
    expect(api.getPixel(0, 0, { layer: 'l9' })).toBeNull();
    expect(api.getPixel(0, 0, { frame: 1 })).toBeNull();
  });

  it('getPixel의 레이어 생략은 activeLayerId, 프레임 생략은 activeFrame을 쓴다', async () => {
    const { api } = setup(buildDoc(2, 1, 2, 2, { '0:0': ['#.'], '0:1': ['.c'], '1:1': ['o.'] }));
    expectOk(await api.run({ type: 'layer.select', layerId: 'l1' }));
    expectOk(await api.run({ type: 'frame.select', index: 1 }));
    expect(api.getPixel(0, 0)).toBe('#00000000');
    expect(api.getPixel(1, 0)).toBe('#08f8f8');
    expect(api.getPixel(0, 0, { frame: 0 })).toBe('#080808');
    expect(api.getPixel(0, 0, { layer: 1 })).toBe('#f8f8f8');
  });

  it('celHash·celCopy는 잘못된 셀 지정이면 Error를 던지고, celCopy는 셀과 같은 값의 일반 배열 사본이다', () => {
    const doc = twoLayers();
    const { api } = setup(doc);
    expect(() => api.celHash({ layer: 5 })).toThrow(Error);
    expect(() => api.celCopy({ layer: 'nope' })).toThrow(Error);
    expect(() => api.celCopy({ frame: 3 })).toThrow(Error);
    expect(() => api.alphaStats({ layer: 9 })).toThrow(Error);
    expect(() => api.colorCounts({ frame: -1 })).toThrow(Error);

    expect(api.celHash({ layer: 1 })).toBe(bufferApi.hash(documentApi.celAt(doc, 1, 0)));
    expect(api.celHash({ layer: 1 })).not.toBe(api.celHash({ layer: 0 }));
    expect(api.celHash({ layer: 1 })).toMatch(/^[0-9a-f]{8}$/);

    const copy = api.celCopy({ layer: 1 });
    expect(copy.width).toBe(3);
    expect(copy.height).toBe(2);
    expect(Array.isArray(copy.data)).toBe(true);
    // 행 0: #08 08 08 ff, 투명, 투명 / 행 1: 투명, 시안 08 f8 f8 ff, 투명
    expect(copy.data).toEqual([
      8, 8, 8, 255, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 8, 248, 248, 255, 0, 0, 0, 0,
    ]);
    copy.data[0] = 99;
    expect(api.getPixel(0, 0, { layer: 1 })).toBe('#080808');
  });

  it('getCompositePixel은 보이는 레이어만 합성한 화소를 읽고 범위 밖·잘못된 프레임이면 null이다', async () => {
    const { api } = setup(twoLayers());
    expect(api.getCompositePixel(0, 0)).toBe('#080808');
    expect(api.getCompositePixel(1, 1)).toBe('#08f8f8');
    expect(api.getCompositePixel(2, 1)).toBe('#00000000');
    expect(api.getCompositePixel(-1, 0)).toBeNull();
    expect(api.getCompositePixel(0, 2)).toBeNull();
    expect(api.getCompositePixel(0, 0, 1)).toBeNull();

    expectOk(await api.run({ type: 'layer.setProps', layerId: 'l2', props: { visible: false } }));
    expect(api.getCompositePixel(0, 0)).toBe('#f8f8f8');
    expect(api.getCompositePixel(1, 1)).toBe('#00000000');
  });
});

describe('pixelToClient', () => {
  it('pixelToClient는 같은 metrics로 viewportApi.pixelToClient를 부른 값과 같다', async () => {
    const { api } = setup();
    // 32×32, zoom 8, pan 0: originX = floor((800-256)/2) = 272, originY = floor((600-256)/2) = 172
    // 화소 (0,0) 중심 장치 좌표 (276, 176) → 클라이언트 (10 + 276/2, 20 + 176/2) = (148, 108)
    expect(api.pixelToClient(0, 0)).toEqual({ x: 148, y: 108 });

    expectOk(await api.run({ type: 'view.set', patch: { panX: 3, panY: -5 } }));
    // originX 275, originY 167 → 화소 (5,7) 중심 (319, 227) → (10 + 159.5, 20 + 113.5)
    expect(api.pixelToClient(5, 7)).toEqual({ x: 169.5, y: 133.5 });

    const s = api.summary();
    const layout = viewportApi.layout(s.view, s.width, s.height, METRICS);
    for (const [x, y] of [
      [0, 0],
      [5, 7],
      [31, 31],
      [-1, 40],
    ]) {
      const p = api.pixelToClient(x, y);
      expect(p).toEqual(viewportApi.pixelToClient(x, y, layout, METRICS));
      // 그 위치를 입력 변환에 넣으면 같은 화소로 돌아온다
      expect(viewportApi.clientToPixel(p.x, p.y, layout, METRICS)).toEqual({ x, y });
    }
  });
});

describe('exportPng·exportSheet', () => {
  it('exportSheet의 png를 base64 decode → pngApi.decode한 크기가 json.meta.size와 같다', async () => {
    const { api } = setup(documentApi.create({ width: 4, height: 3 }));
    expectOk(api.stroke('pen', [{ x: 0, y: 0 }]));
    expectOk(await api.run({ type: 'frame.duplicate' }));

    // 프레임 2개, 배율 2, 간격 1, 가로 배치: 너비 2×4×2 + 1 = 17, 높이 3×2 = 6
    const { png, json } = api.exportSheet({ scale: 2, padding: 1 });
    const img = pngApi.decode(base64Api.decode(png));
    expect({ w: img.width, h: img.height }).toEqual(json.meta.size);
    expect(json.meta.size).toEqual({ w: 17, h: 6 });
    expect(json.frames.map((f) => f.frame)).toEqual([
      { x: 0, y: 0, w: 8, h: 6 },
      { x: 9, y: 0, w: 8, h: 6 },
    ]);
    const px = (x: number, y: number): RGBA => bufferApi.get(img, x, y);
    expect(px(0, 0)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(px(1, 1)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(px(2, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    // 간격 열은 투명, 두 번째 프레임은 복제한 같은 그림
    expect(px(8, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(px(9, 0)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(px(10, 1)).toEqual({ r: 8, g: 8, b: 8, a: 255 });

    // 기본값: 배율 1, 가로 배치, 간격 0
    const plain = api.exportSheet();
    const plainImg = pngApi.decode(base64Api.decode(plain.png));
    expect({ w: plainImg.width, h: plainImg.height }).toEqual(plain.json.meta.size);
    expect(plain.json.meta.size).toEqual({ w: 8, h: 3 });
  });

  it('exportPng는 활성 프레임(또는 frame) PNG를 배율대로 base64로 돌려주고, 잘못된 프레임이면 Error다', async () => {
    const { api } = setup(documentApi.create({ width: 2, height: 2 }));
    expectOk(api.stroke('pen', [{ x: 0, y: 0 }]));
    expectOk(await api.run({ type: 'frame.add' }));
    expect(api.summary().activeFrame).toBe(1);

    const first = pngApi.decode(base64Api.decode(api.exportPng({ scale: 3, frame: 0 })));
    expect(first.width).toBe(6);
    expect(first.height).toBe(6);
    expect(bufferApi.get(first, 2, 2)).toEqual({ r: 8, g: 8, b: 8, a: 255 });
    expect(bufferApi.get(first, 3, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });

    // frame 생략 시 활성 프레임(빈 새 프레임), 배율 생략 시 1
    const active = pngApi.decode(base64Api.decode(api.exportPng()));
    expect(active.width).toBe(2);
    expect(bufferApi.isEmpty(active)).toBe(true);

    expect(() => api.exportPng({ frame: 2 })).toThrow(Error);
  });
});

describe('alphaStats·colorCounts', () => {
  it('alphaStats는 투명·불투명·반투명 화소 수를 정확히 센다', async () => {
    const { api } = setup(buildDoc(4, 2, 1, 1, { '0:0': ['#h..', '..ho'] }));
    expect(api.alphaStats()).toEqual({ transparent: 4, opaque: 2, partial: 2 });
    expect(api.alphaStats({ layer: 0, frame: 0 })).toEqual({ transparent: 4, opaque: 2, partial: 2 });
    expect(api.alphaStats('composite')).toEqual({ transparent: 4, opaque: 2, partial: 2 });

    // 레이어 불투명도 0.5면 합성 결과의 불투명 화소도 반투명이 되고, 셀은 그대로다
    expectOk(await api.run({ type: 'layer.setProps', props: { opacity: 0.5 } }));
    expect(api.alphaStats('composite')).toEqual({ transparent: 4, opaque: 0, partial: 4 });
    expect(api.alphaStats()).toEqual({ transparent: 4, opaque: 2, partial: 2 });

    // 알파 1과 254는 반투명, 0만 투명, 255만 불투명이다
    const edge = setup(buildDoc(4, 1, 1, 1, { '0:0': ['ef.#'] }));
    expect(edge.api.alphaStats()).toEqual({ transparent: 1, opaque: 1, partial: 2 });
    expect(edge.api.colorCounts()).toEqual({ '#08f8f801': 1, '#08f8f8fe': 1, '#080808': 1 });

    // 1×1 빈 문서
    const tiny = setup(documentApi.create({ width: 1, height: 1 }));
    expect(tiny.api.alphaStats()).toEqual({ transparent: 1, opaque: 0, partial: 0 });
    expect(tiny.api.alphaStats('composite')).toEqual({ transparent: 1, opaque: 0, partial: 0 });
  });

  it("colorCounts('all')은 모든 레이어·프레임 셀의 색별 화소 수 합계다", () => {
    const { api } = setup(
      buildDoc(3, 1, 2, 2, {
        '0:0': ['##.'],
        '0:1': ['#c.'],
        '1:0': ['h..'],
        '1:1': ['..c'],
      }),
    );
    expect(api.colorCounts('all')).toEqual({ '#080808': 3, '#08f8f8': 2, '#08f8f880': 1 });
    // 생략하면 활성 셀(맨 위 레이어 × 프레임 0)
    expect(api.colorCounts()).toEqual({ '#08f8f880': 1 });
    expect(api.colorCounts({ layer: 0, frame: 1 })).toEqual({ '#080808': 1, '#08f8f8': 1 });

    const empty = setup(documentApi.create({ width: 2, height: 2 }));
    expect(empty.api.colorCounts()).toEqual({});
    expect(empty.api.colorCounts('all')).toEqual({});
  });
});

describe('saveProject·loadProject', () => {
  it('loadProject(saveProject()) 뒤 celHash가 같다. version 2 프로젝트 텍스트로 loadProject를 부르면 ok false이고 celHash와 summary().width가 그대로다', async () => {
    const { api, dispatched } = setup(documentApi.create({ width: 5, height: 4 }));
    expectOk(api.stroke('pen', [{ x: 0, y: 0 }, { x: 4, y: 3 }]));
    const saved = api.celHash();
    const before = api.summary();
    const text = api.saveProject();
    // 저장 텍스트를 만들어도 상태는 그대로다
    const after = api.summary();
    expect(after.dirty).toBe(before.dirty);
    expect(after.dirty).toBe(true);
    expect(after.revision).toBe(before.revision);
    expect(after.undoDepth).toBe(before.undoDepth);

    expectOk(api.stroke('rect', [{ x: 0, y: 1 }, { x: 2, y: 3 }]));
    expect(api.celHash()).not.toBe(saved);

    const loaded = api.loadProject(text);
    expect(loaded.ok).toBe(true);
    expect(api.celHash()).toBe(saved);
    expect(api.summary().width).toBe(5);
    expect(dispatched[dispatched.length - 1]?.type).toBe('document.replace');

    // 다른 크기 문서로 바꾼 뒤 version 2 텍스트를 넣는다
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('프로젝트 텍스트가 객체가 아니다');
    const v2 = JSON.stringify({ ...parsed, version: 2 });
    expect(v2).toContain('"version":2');
    expectOk(await api.run({ type: 'document.new', options: { width: 7, height: 7 } }));
    expectOk(api.stroke('pen', [{ x: 6, y: 6 }]));
    const hash7 = api.celHash();
    const count = dispatched.length;

    const r = api.loadProject(v2);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('2');
    expect(api.celHash()).toBe(hash7);
    expect(api.summary().width).toBe(7);
    expect(dispatched).toHaveLength(count);

    const broken = api.loadProject('{ 깨진 JSON');
    expect(broken.ok).toBe(false);
    expect(api.summary().width).toBe(7);
  });
});

describe('savePalette·loadPalette', () => {
  it("loadPalette(savePalette('gpl'), 'gpl')는 ok true이고 팔레트 순서·값이 그대로다. 'GIMP Palette' 머리글이 없는 텍스트는 ok false이고 팔레트가 그대로다", async () => {
    const { api, dispatched } = setup(documentApi.create({ width: 2, height: 2 }));
    const original = api.summary().palette;
    // 기본 팔레트 왕복
    const roundTrip = api.loadPalette(api.savePalette('gpl'), 'gpl');
    expect(roundTrip.ok).toBe(true);
    expect(api.summary().palette).toEqual(original);

    expectOk(
      await api.run({
        type: 'palette.set',
        colors: [
          { r: 255, g: 0, b: 0, a: 255 },
          { r: 0, g: 255, b: 0, a: 255 },
          { r: 0, g: 0, b: 255, a: 255 },
        ],
      }),
    );
    const gpl = api.savePalette('gpl');
    expect(gpl).toBe('GIMP Palette\nName: sprite\nColumns: 8\n#\n255 0 0\t#ff0000\n0 255 0\t#00ff00\n0 0 255\t#0000ff\n');

    // 팔레트를 바꾼 뒤 저장한 텍스트를 다시 읽으면 순서·값이 저장 때와 같다
    expectOk(await api.run({ type: 'palette.remove', index: 0 }));
    expect(api.summary().palette).toEqual(['#00ff00', '#0000ff']);
    const depth = api.summary().undoDepth;
    const r = api.loadPalette(gpl, 'gpl');
    expect(r.ok).toBe(true);
    expect(api.summary().palette).toEqual(['#ff0000', '#00ff00', '#0000ff']);
    expect(dispatched[dispatched.length - 1]?.type).toBe('palette.set');
    // palette.set으로 적용하므로 실행 취소할 수 있다
    expect(api.summary().undoDepth).toBe(depth + 1);
    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.summary().palette).toEqual(['#00ff00', '#0000ff']);

    // 머리글 없는 gpl
    const count = dispatched.length;
    const bad = api.loadPalette('255 0 0\tred\n0 0 0\n', 'gpl');
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('GIMP Palette');
    expect(api.summary().palette).toEqual(['#00ff00', '#0000ff']);
    expect(dispatched).toHaveLength(count);
  });

  it('hex 형식도 저장·불러오기가 되고, 색이 없는 텍스트는 ok false다', () => {
    const { api } = setup(documentApi.create({ width: 2, height: 2 }));
    expectOk(api.loadPalette('#112233\n445566\n', 'hex'));
    expect(api.summary().palette).toEqual(['#112233', '#445566']);
    expect(api.savePalette('hex')).toBe('112233\n445566\n');

    expect(api.loadPalette('', 'hex').ok).toBe(false);
    expect(api.loadPalette('zzzzzz\n', 'hex').ok).toBe(false);
    expect(api.summary().palette).toEqual(['#112233', '#445566']);
  });
});
