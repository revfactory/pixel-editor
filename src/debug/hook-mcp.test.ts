// 훅 버전 2(MCP 공통 기능)·버전 3(활성 획 거부, 요약의 알림 번호·자동 저장 배너, loadProject markDirty) 검사. 훅은 hook.test.ts와 같은 방식으로 Node에서 설치한다.
// 기대값은 수용 기준의 숫자와 손으로 적은 격자다. 구현과 같은 계산으로 기대값을 만들지 않는다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../core/actions';
import { bufferApi } from '../core/buffer';
import { colorApi } from '../core/color';
import { documentApi } from '../core/document';
import { storeApi } from '../core/store';
import { FILE_ACTION_TYPES } from '../core/types';
import type { Action, ActionResult, CoreAction, EditorStore, PixelBuffer, PixelDocument, Rect } from '../core/types';
import { base64Api } from '../io/base64';
import { fileNameApi } from '../io/filename';
import { pngApi } from '../io/png';
import type { CanvasMetrics } from '../render/types';
import { createFillTool } from '../tools/bucket';
import { createEyedropperTool } from '../tools/eyedropper';
import { createEraserTool, createPenTool } from '../tools/pen';
import { createMoveTool, createSelectTool } from '../tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../tools/shapes';
import type { PointerInput, Tool, ToolContext, ToolRegistry } from '../tools/types';
import type { Dispatch } from '../ui/types';
import { debugApi } from './hook';
import { BRIDGE_METHODS, DEBUG_AUTOSAVE_NONE, HOOK_STROKE_ACTIVE_MESSAGE, PXE_HOOK_VERSION } from './types';
import type { CelRef, DebugAutosave, DebugDeps, PixelMapDrawInput, PxeDebugApi } from './types';

// ─────────────────────────────────────────────────────────────
// 준비
// ─────────────────────────────────────────────────────────────

const METRICS: CanvasMetrics = { left: 0, top: 0, cssWidth: 400, cssHeight: 300, deviceWidth: 400, deviceHeight: 300 };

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

function isCoreAction(a: Action): a is CoreAction {
  return !FILE_ACTION_TYPES.some((t) => t === a.type);
}

interface Harness {
  readonly store: EditorStore;
  readonly api: PxeDebugApi;
  readonly tools: ToolRegistry;
  readonly toolContext: ToolContext;
}

interface SetupOptions {
  readonly autosave?: () => DebugAutosave;
  readonly dispatch?: (store: EditorStore) => Dispatch;
  readonly tools?: ToolRegistry;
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
  const plain: Dispatch = (action) => {
    if (isCoreAction(action)) return actionsApi.apply(store, action);
    return Promise.resolve({ ok: false, message: '테스트 디스패처는 파일 액션을 처리하지 않는다' });
  };
  const dispatch = over.dispatch === undefined ? plain : over.dispatch(store);
  const tools = over.tools ?? makeTools();
  const deps: DebugDeps = {
    store,
    dispatch,
    tools,
    toolContext,
    renderer: { metrics: () => METRICS },
    previewFrame: () => 0,
    ...(over.autosave === undefined ? {} : { autosave: over.autosave }),
  };
  const api = debugApi.install(deps, {});
  return { store, api, tools, toolContext };
}

function expectOk(r: ActionResult): void {
  if (!r.ok) throw new Error(`준비 액션 실패: ${r.message ?? ''}`);
}

function sized(width: number, height: number): Harness {
  return setup(documentApi.create({ width, height }));
}

async function addFrames(api: PxeDebugApi, count: number): Promise<void> {
  for (let i = 0; i < count; i++) expectOk(await api.run({ type: 'frame.add' }));
}

/** 셀 영역을 문자 격자로 읽는다(훅의 getPixel 사용). 범례에 없는 색은 '?' */
const GRID_CHARS: Readonly<Record<string, string>> = {
  '#00000000': '.',
  '#080808': 'K',
  '#08f8f8': 'C',
  '#c808f8': 'M',
  '#08f8f880': 'h',
};
function gridOf(api: PxeDebugApi, r: Rect, at?: CelRef): string[] {
  const out: string[] = [];
  for (let y = r.y; y < r.y + r.h; y++) {
    let line = '';
    for (let x = r.x; x < r.x + r.w; x++) {
      const hex = api.getPixel(x, y, at);
      line += hex === null ? '!' : (GRID_CHARS[hex] ?? '?');
    }
    out.push(line);
  }
  return out;
}

function decodePreview(png: string): PixelBuffer {
  return pngApi.decode(base64Api.decode(png));
}

function hexAt(buf: PixelBuffer, x: number, y: number): string {
  return colorApi.toHex(bufferApi.get(buf, x, y));
}

/** MCP·브리지가 JSON으로 보낸 입력처럼 타입 밖 값(색 이름 등)을 넣는다 */
function fromJson(text: string): PixelMapDrawInput {
  const parsed: PixelMapDrawInput = JSON.parse(text);
  return parsed;
}

const X3: PixelMapDrawInput = { rows: ['K.K', '.K.', 'K.K'], legend: { K: '#080808', '.': null }, x: 2, y: 3 };

// ─────────────────────────────────────────────────────────────
// 버전·함수 목록·효과 요약·저장 표시
// ─────────────────────────────────────────────────────────────

describe('훅 버전 3', () => {
  it('설치한 훅의 version이 PXE_HOOK_VERSION(버전 3)이고, BRIDGE_METHODS의 키 18개와 pixelToClient가 모두 함수다', () => {
    const { api } = setup();
    expect(api.version).toBe(PXE_HOOK_VERSION);
    const members = new Map<string, unknown>(Object.entries(api));
    const names = Object.keys(BRIDGE_METHODS);
    expect(names).toHaveLength(18);
    for (const name of [...names, 'pixelToClient']) expect(typeof members.get(name), name).toBe('function');
  });

  it("기본 문서에서 summary().effects가 {outline: {placement: 'outside', neighbors: 4, color: '#080808'}, replace: {from: '#08f8f8', to: '#c808f8'}, scope: 'cel'}이고, run({type: 'effects.set', patch: {scope: 'all'}}) 뒤 effects.scope가 'all'이다", async () => {
    const { api } = setup();
    expect(api.summary().effects).toEqual({
      outline: { placement: 'outside', neighbors: 4, color: '#080808' },
      replace: { from: '#08f8f8', to: '#c808f8' },
      scope: 'cel',
    });
    expectOk(await api.run({ type: 'effects.set', patch: { scope: 'all' } }));
    expect(api.summary().effects.scope).toBe('all');
    // 반투명 색은 8자리 hex로 보인다
    expectOk(
      await api.run({
        type: 'effects.set',
        patch: { outline: { placement: 'inside', neighbors: 8, color: { r: 8, g: 248, b: 248, a: 128 } } },
      }),
    );
    expect(api.summary().effects.outline).toEqual({ placement: 'inside', neighbors: 8, color: '#08f8f880' });
  });

  it('펜으로 한 점을 칠해 dirty가 true일 때 saveProject()는 dirty를 바꾸지 않는다. saveProject({markSaved: true})는 saveProject()와 같은 텍스트를 돌려주고 그 뒤 dirty가 false다', () => {
    const { api } = setup();
    expect(api.stroke('pen', [{ x: 1, y: 1 }]).ok).toBe(true);
    expect(api.summary().dirty).toBe(true);
    const plain = api.saveProject();
    expect(api.summary().dirty).toBe(true);
    expect(api.saveProject({ markSaved: false })).toBe(plain);
    expect(api.summary().dirty).toBe(true);
    const { revision, undoDepth } = api.summary();
    const marked = api.saveProject({ markSaved: true });
    expect(marked).toBe(plain);
    const after = api.summary();
    expect(after.dirty).toBe(false);
    // 저장 표시는 실행 취소 기록과 revision을 건드리지 않는다
    expect(after.revision).toBe(revision);
    expect(after.undoDepth).toBe(undoDepth);
  });
});

// ─────────────────────────────────────────────────────────────
// drawPixelMap
// ─────────────────────────────────────────────────────────────

describe('drawPixelMap', () => {
  it("32×32 문서에서 drawPixelMap({rows: ['K.K', '.K.', 'K.K'], legend: {K: '#080808', '.': null}, x: 2, y: 3})은 {ok: true, changed: 5}다. getPixel이 (2,3)·(4,3)·(3,4)·(2,5)·(4,5)에서 '#080808', (3,3)·(3,5)에서 '#00000000'이고 undoDepth가 1 늘었다. run({type: 'edit.undo'}) 뒤 celHash가 호출 전과 같다", async () => {
    const { api } = setup();
    const before = api.celHash();
    const depth = api.summary().undoDepth;
    expect(api.drawPixelMap(X3)).toEqual({ ok: true, changed: 5 });
    for (const [x, y] of [
      [2, 3],
      [4, 3],
      [3, 4],
      [2, 5],
      [4, 5],
    ]) {
      expect(api.getPixel(x, y), `(${x},${y})`).toBe('#080808');
    }
    expect(api.getPixel(3, 3)).toBe('#00000000');
    expect(api.getPixel(3, 5)).toBe('#00000000');
    // 격자 둘레 한 칸까지 다른 화소는 그대로다
    expect(gridOf(api, { x: 1, y: 2, w: 5, h: 5 })).toEqual(['.....', '.K.K.', '..K..', '.K.K.', '.....']);
    expect(api.summary().undoDepth).toBe(depth + 1);
    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.celHash()).toBe(before);
  });

  it("같은 drawPixelMap을 한 번 더 부르면 {ok: true, changed: 0}이고 undoDepth와 revision이 그대로다. 범례 값이 '#00000000'인 칸은 화소를 투명으로 지우고 changed에 센다. 범례 값 '#08F8F8'(대문자)도 받는다", () => {
    const { api } = setup();
    expect(api.drawPixelMap(X3)).toEqual({ ok: true, changed: 5 });
    const s = api.summary();
    expect(api.drawPixelMap(X3)).toEqual({ ok: true, changed: 0 });
    expect(api.summary().undoDepth).toBe(s.undoDepth);
    expect(api.summary().revision).toBe(s.revision);

    // 'E'는 지우는 칸, '.'은 건드리지 않는 칸. (2,3)·(4,3)은 지우고 (3,3)은 이미 투명이라 세지 않는다
    expect(api.drawPixelMap({ rows: ['EEE'], legend: { E: '#00000000' }, x: 2, y: 3 })).toEqual({ ok: true, changed: 2 });
    expect(gridOf(api, { x: 1, y: 2, w: 5, h: 5 })).toEqual(['.....', '.....', '..K..', '.K.K.', '.....']);

    expect(api.drawPixelMap({ rows: ['C'], legend: { C: '#08F8F8' }, x: 0, y: 0 })).toEqual({ ok: true, changed: 1 });
    expect(api.getPixel(0, 0)).toBe('#08f8f8');
    // 반투명 8자리 값도 그대로 쓴다
    expect(api.drawPixelMap({ rows: ['h'], legend: { h: '#08F8F880' }, x: 1, y: 0 })).toEqual({ ok: true, changed: 1 });
    expect(api.getPixel(1, 0)).toBe('#08f8f880');
  });

  it("다음 입력은 모두 ok false, changed 0이고 celHash·undoDepth·revision이 호출 전과 같으며 message에 괄호 안 문자열이 있다: rows ['KK', 'K']('rows[1]'), rows ['KZ']와 범례 {K: '#080808'}('Z', 'rows[0]'), 범례 값 'red'('#rrggbb'), 범례 값 '#fff'('#rrggbb'), 32×32에서 x 30의 3열 격자('0~29'), 레이어 1개 문서에서 at {layer: 3}('0~0'), 숨긴 레이어(문구에 '보이'), 범례 키 'AB'('AB')", async () => {
    interface Case {
      readonly label: string;
      readonly input: PixelMapDrawInput;
      readonly at?: CelRef;
      readonly hide?: boolean;
      readonly expectText: readonly string[];
    }
    const K = '#080808';
    const cases: readonly Case[] = [
      { label: '행 길이 다름', input: { rows: ['KK', 'K'], legend: { K } }, expectText: ['rows[1]'] },
      { label: '범례에 없는 문자', input: { rows: ['KZ'], legend: { K } }, expectText: ['Z', 'rows[0]'] },
      { label: "색 이름 'red'", input: fromJson('{"rows": ["K"], "legend": {"K": "#080808", "R": "red"}}'), expectText: ['#rrggbb'] },
      { label: "짧은 hex '#fff'", input: { rows: ['K'], legend: { K: '#fff' } }, expectText: ['#rrggbb'] },
      { label: '문서 밖 x', input: { rows: ['KKK'], legend: { K }, x: 30 }, expectText: ['0~29'] },
      { label: '없는 레이어', input: { rows: ['K'], legend: { K } }, at: { layer: 3 }, expectText: ['0~0'] },
      { label: '숨긴 레이어', input: { rows: ['K'], legend: { K } }, hide: true, expectText: ['보이'] },
      { label: '두 글자 키', input: { rows: ['A'], legend: { A: K, AB: K } }, expectText: ['AB'] },
    ];
    for (const c of cases) {
      const { api } = setup();
      // 빈 셀이 아닌 상태에서 시작해 실패한 호출이 기존 화소를 건드리지 않는지도 본다
      expect(api.drawPixelMap({ rows: ['MM'], legend: { M: '#c808f8' }, x: 0, y: 0 }).ok).toBe(true);
      if (c.hide === true) expectOk(await api.run({ type: 'layer.setProps', props: { visible: false } }));
      const before = api.summary();
      const hash = api.celHash();
      const r = api.drawPixelMap(c.input, c.at);
      expect(r.ok, c.label).toBe(false);
      expect(r.changed, c.label).toBe(0);
      for (const text of c.expectText) expect(r.message, c.label).toContain(text);
      expect(api.celHash(), c.label).toBe(hash);
      const after = api.summary();
      expect(after.undoDepth, c.label).toBe(before.undoDepth);
      expect(after.revision, c.label).toBe(before.revision);
    }
  });

  it('행 길이·범례 문자·문서 범위 문구는 고칠 값을 알려 준다', () => {
    const { api } = setup();
    expect(api.drawPixelMap({ rows: ['KK', 'K'], legend: { K: '#080808' } }).message).toContain('rows[0]은 2자인데 rows[1]은 1자');
    expect(api.drawPixelMap({ rows: ['K.', 'KZ'], legend: { K: '#080808', '.': null } }).message).toContain(
      'rows[1]의 1번째 문자(0부터)',
    );
    const out = api.drawPixelMap({ rows: ['KKK', 'KKK'], legend: { K: '#080808' }, x: 30, y: 31 }).message;
    expect(out).toContain('32×32');
    expect(out).toContain('x 0~29, y 0~30');
    const big = api.drawPixelMap({ rows: ['K'.repeat(33)], legend: { K: '#080808' } }).message;
    expect(big).toContain('32×32');
    expect(big).toContain('큽니다');
    const color = api.drawPixelMap(fromJson('{"rows": ["K"], "legend": {"K": "red"}}')).message;
    expect(color).toContain("'#rrggbb' 또는 '#rrggbbaa'(예: '#08f8f8', 투명 '#00000000')");
    expect(color).toContain("'K'");
    expect(color).toContain("'red'");
  });

  it('비어 있거나 정수가 아닌 입력, 음수 위치, 없는 프레임도 ok false이고 셀을 바꾸지 않는다', () => {
    const { api } = setup();
    const hash = api.celHash();
    const bad: readonly [PixelMapDrawInput, CelRef | undefined, string][] = [
      [{ rows: [], legend: { K: '#080808' } }, undefined, 'rows'],
      [{ rows: [''], legend: { K: '#080808' } }, undefined, 'rows[0]'],
      [{ rows: ['K'], legend: { K: '#080808' }, x: 1.5 }, undefined, '정수'],
      [{ rows: ['K'], legend: { K: '#080808' }, x: -1 }, undefined, 'x 0~31'],
      [{ rows: ['K'], legend: { K: '#080808' } }, { frame: 1 }, '0~0'],
      [fromJson('{"rows": ["K"], "legend": {"K": " #080808"}}'), undefined, '#rrggbb'],
      [fromJson('{"rows": ["K", 3], "legend": {"K": "#080808"}}'), undefined, 'rows[1]'],
      [fromJson('{"rows": ["K"], "legend": ["#080808"]}'), undefined, 'legend'],
    ];
    for (const [input, at, text] of bad) {
      const r = api.drawPixelMap(input, at);
      expect(r).toEqual({ ok: false, message: expect.stringContaining(text), changed: 0 });
    }
    expect(api.celHash()).toBe(hash);
    expect(api.summary().undoDepth).toBe(0);
  });

  it('선택 영역 {x: 0, y: 0, w: 1, h: 1}이 있어도 drawPixelMap은 (5, 5)를 칠한다. 64×64 문서에 64행 64자 격자를 칠해도 undoDepth는 1만 는다', async () => {
    const { api } = setup();
    expectOk(await api.run({ type: 'selection.set', rect: { x: 0, y: 0, w: 1, h: 1 } }));
    // 대칭·브러시 크기도 적용하지 않는다
    expectOk(await api.run({ type: 'toolOptions.set', patch: { symmetry: true, brushSize: 3 } }));
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 5, y: 5 })).toEqual({ ok: true, changed: 1 });
    expect(api.getPixel(5, 5)).toBe('#080808');
    expect(gridOf(api, { x: 4, y: 4, w: 3, h: 3 })).toEqual(['...', '.K.', '...']);
    expect(api.getPixel(26, 5)).toBe('#00000000');
    expect(api.summary().selection).toEqual({ x: 0, y: 0, w: 1, h: 1 });

    const big = sized(64, 64).api;
    const rows = Array.from({ length: 64 }, () => 'K'.repeat(64));
    expect(big.drawPixelMap({ rows, legend: { K: '#080808' } })).toEqual({ ok: true, changed: 4096 });
    expect(big.summary().undoDepth).toBe(1);
    expect(big.alphaStats()).toEqual({ transparent: 0, opaque: 4096, partial: 0 });
    expectOk(await big.run({ type: 'edit.undo' }));
    expect(big.alphaStats()).toEqual({ transparent: 4096, opaque: 0, partial: 0 });
  });

  it('at으로 고른 레이어·프레임 셀만 칠하고, 1×1 문서와 범례 값이 모두 null인 격자도 처리한다', async () => {
    const { api } = setup();
    expectOk(await api.run({ type: 'layer.add' }));
    await addFrames(api, 1);
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 7, y: 8 }, { layer: 0, frame: 1 })).toEqual({
      ok: true,
      changed: 1,
    });
    expect(api.getPixel(7, 8, { layer: 0, frame: 1 })).toBe('#080808');
    expect(api.getPixel(7, 8, { layer: 1, frame: 1 })).toBe('#00000000');
    expect(api.getPixel(7, 8, { layer: 0, frame: 0 })).toBe('#00000000');
    // 레이어 id로도 고른다
    const topId = api.summary().layers[1].id;
    expect(api.drawPixelMap({ rows: ['C'], legend: { C: '#08f8f8' }, x: 0, y: 0 }, { layer: topId, frame: 0 }).changed).toBe(1);
    expect(api.getPixel(0, 0, { layer: 1, frame: 0 })).toBe('#08f8f8');

    const tiny = sized(1, 1).api;
    expect(tiny.drawPixelMap({ rows: ['.'], legend: { '.': null } })).toEqual({ ok: true, changed: 0 });
    expect(tiny.summary().undoDepth).toBe(0);
    expect(tiny.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } })).toEqual({ ok: true, changed: 1 });
    expect(tiny.getPixel(0, 0)).toBe('#080808');
    expect(tiny.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 1 }).ok).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────
// readPixelMap
// ─────────────────────────────────────────────────────────────

describe('readPixelMap', () => {
  it("(5)의 그림을 칠한 32×32 기본 문서에서 readPixelMap({x: 2, y: 3, width: 3, height: 3})은 rect {x: 2, y: 3, w: 3, h: 3}, rows ['A.A', '.A.', 'A.A'], legend {A: '#080808', '.': '#00000000'}, truncatedFrom null이다(기본 팔레트 0번이 #080808)", () => {
    const { api } = setup();
    expect(api.drawPixelMap(X3).ok).toBe(true);
    expect(api.readPixelMap({ x: 2, y: 3, width: 3, height: 3 })).toEqual({
      rect: { x: 2, y: 3, w: 3, h: 3 },
      rows: ['A.A', '.A.', 'A.A'],
      legend: { A: '#080808', '.': '#00000000' },
      truncatedFrom: null,
    });
    // 투명 화소가 없는 영역이면 '.'이 범례에 없다
    expect(api.readPixelMap({ x: 2, y: 3, width: 1, height: 1 }).legend).toEqual({ A: '#080808' });
  });

  it("기본 팔레트(15색) 문서의 한 행에 왼쪽부터 '#123456', '#08080880', '#08f8f8', '#c808f8'을 칠해 그 행을 읽으면 rows[0]이 'PQIJ'이고 legend.P가 '#123456', legend.Q가 '#08080880'이다", () => {
    const { api } = sized(4, 2);
    expect(api.summary().palette).toHaveLength(15);
    const drawn = api.drawPixelMap({
      rows: ['abcd'],
      legend: { a: '#123456', b: '#08080880', c: '#08f8f8', d: '#c808f8' },
      x: 0,
      y: 1,
    });
    expect(drawn).toEqual({ ok: true, changed: 4 });
    const read = api.readPixelMap({ y: 1 });
    expect(read.rect).toEqual({ x: 0, y: 1, w: 4, h: 1 });
    expect(read.rows[0]).toBe('PQIJ');
    expect(read.legend).toEqual({ P: '#123456', Q: '#08080880', I: '#08f8f8', J: '#c808f8' });
  });

  it('팔레트에 같은 색이 두 번 있으면 앞 인덱스 문자를 쓰고, 팔레트 밖 색은 행 우선으로 처음 나온 순서대로 문자를 받으며, 알파 0인 화소는 RGB와 관계없이 . 이다', async () => {
    const { api } = sized(3, 2);
    // 팔레트 3색(0번과 2번이 같은 색). 팔레트 밖 색은 3번째 문자 'D'부터 받는다
    expectOk(
      await api.run({
        type: 'palette.set',
        colors: [
          { r: 0x11, g: 0x11, b: 0x11, a: 255 },
          { r: 0x08, g: 0x08, b: 0x08, a: 255 },
          { r: 0x11, g: 0x11, b: 0x11, a: 255 },
        ],
      }),
    );
    expect(api.summary().palette).toEqual(['#111111', '#080808', '#111111']);
    const drawn = api.drawPixelMap({
      rows: ['kbz', 'ac.'],
      legend: { k: '#080808', b: '#222222', a: '#111111', c: '#333333', z: '#ff000000', '.': null },
    });
    expect(drawn).toEqual({ ok: true, changed: 5 });
    expect(api.readPixelMap()).toEqual({
      rect: { x: 0, y: 0, w: 3, h: 2 },
      rows: ['BD.', 'AE.'],
      legend: { A: '#111111', B: '#080808', D: '#222222', E: '#333333', '.': '#00000000' },
      truncatedFrom: null,
    });
  });

  it('readPixelMap 결과의 rows·legend를 같은 크기 새 문서의 drawPixelMap에 같은 x·y로 넣으면 두 셀의 celHash가 같다', () => {
    const src = setup().api;
    expect(
      src.drawPixelMap({
        rows: ['KKCC.', 'K.hMM', '.zzK.'],
        legend: { K: '#080808', C: '#08f8f8', h: '#08f8f880', M: '#c808f8', z: '#123456', '.': null },
        x: 3,
        y: 4,
      }).ok,
    ).toBe(true);
    const read = src.readPixelMap();
    expect(read.rect).toEqual({ x: 0, y: 0, w: 32, h: 32 });

    const dst = setup().api;
    // 새 문서에 미리 다른 그림을 칠해 두어도 '.' 칸이 투명으로 지운다
    expect(dst.drawPixelMap({ rows: ['MMMM', 'MMMM'], legend: { M: '#c808f8' }, x: 2, y: 3 }).ok).toBe(true);
    expect(dst.drawPixelMap({ rows: read.rows, legend: read.legend, x: read.rect.x, y: read.rect.y }).ok).toBe(true);
    expect(dst.celHash()).toBe(src.celHash());

    // 부분 영역도 같은 x·y에 넣으면 같은 화소가 된다
    const part = src.readPixelMap({ x: 3, y: 4, width: 5, height: 3 });
    const dst2 = setup().api;
    expect(dst2.drawPixelMap({ rows: part.rows, legend: part.legend, x: part.rect.x, y: part.rect.y }).ok).toBe(true);
    expect(dst2.celHash()).toBe(src.celHash());
  });

  it("256×256 문서에서 readPixelMap()은 rect {x: 0, y: 0, w: 64, h: 64}, 64자 행 64개, truncatedFrom {x: 0, y: 0, w: 256, h: 256}이다. 32×32에서 {x: 30, y: 0, width: 10, height: 2}는 rect {x: 30, y: 0, w: 2, h: 2}, truncatedFrom null이다. {x: 40}은 Error이고 문구에 '32×32'가 있다", () => {
    const big = sized(256, 256).api;
    const r = big.readPixelMap();
    expect(r.rect).toEqual({ x: 0, y: 0, w: 64, h: 64 });
    expect(r.rows).toHaveLength(64);
    for (const row of r.rows) expect(row).toBe('.'.repeat(64));
    expect(r.truncatedFrom).toEqual({ x: 0, y: 0, w: 256, h: 256 });

    const { api } = setup();
    const edge = api.readPixelMap({ x: 30, y: 0, width: 10, height: 2 });
    expect(edge.rect).toEqual({ x: 30, y: 0, w: 2, h: 2 });
    expect(edge.rows).toEqual(['..', '..']);
    expect(edge.truncatedFrom).toBeNull();
    expect(() => api.readPixelMap({ x: 40 })).toThrow(/32×32/);
  });

  it('잘린 요청 사각형은 문서와 교차한 것이고, 음수 시작은 문서 안으로 자르며, 정수가 아니거나 1보다 작은 크기는 Error다', () => {
    const wide = sized(100, 10).api;
    const r = wide.readPixelMap({ x: 10 });
    expect(r.rect).toEqual({ x: 10, y: 0, w: 64, h: 10 });
    expect(r.truncatedFrom).toEqual({ x: 10, y: 0, w: 90, h: 10 });

    const { api } = setup();
    expect(api.readPixelMap({ x: -5, y: -5, width: 10, height: 10 }).rect).toEqual({ x: 0, y: 0, w: 5, h: 5 });
    expect(() => api.readPixelMap({ width: 0 })).toThrow();
    expect(() => api.readPixelMap({ x: 1.5 })).toThrow(/정수/);
    expect(() => api.readPixelMap({ y: 32 })).toThrow(/x는 0~31, y는 0~31/);
    expect(() => api.readPixelMap({ layer: 2 })).toThrow(/0~0/);
    expect(() => api.readPixelMap({ source: 'composite', frame: 3 })).toThrow(/0~0/);

    const tiny = sized(1, 1).api;
    expect(tiny.readPixelMap()).toEqual({ rect: { x: 0, y: 0, w: 1, h: 1 }, rows: ['.'], legend: { '.': '#00000000' }, truncatedFrom: null });
  });

  it('영역의 서로 다른 색이 남은 문자보다 많으면 Error이고 색 수와 더 작은 영역을 읽으라는 안내가 있다', () => {
    const { api } = sized(10, 10);
    // 팔레트 15색이 문자 15개를 차지해 팔레트 밖 색에 남은 문자는 89 - 15 = 74개다. 서로 다른 색 100개를 칠한다
    const legend: Record<string, `#${string}`> = {};
    const chars: string[] = [];
    for (let i = 0; i < 100; i++) {
      const ch = String.fromCharCode(0x100 + i);
      chars.push(ch);
      legend[ch] = `#1020${i.toString(16).padStart(2, '0')}`;
    }
    const rows = Array.from({ length: 10 }, (_, y) => chars.slice(y * 10, y * 10 + 10).join(''));
    expect(api.drawPixelMap({ rows, legend }).changed).toBe(100);
    expect(() => api.readPixelMap()).toThrow(/100개[\s\S]*더 작은 영역/);
    // 74색 이하 영역(7행 = 70색)은 읽힌다
    expect(api.readPixelMap({ height: 7 }).rows).toHaveLength(7);
  });

  it("레이어 두 개 문서에서 위 레이어(인덱스 1)에만 칠하고 숨기면 source 'composite' 읽기에는 그 화소가 '.'이고, {source: 'cel', layer: 1} 읽기에는 보인다", async () => {
    const { api } = setup();
    expectOk(await api.run({ type: 'layer.add' }));
    expect(api.summary().layers).toHaveLength(2);
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 3, y: 3 }, { layer: 1 }).changed).toBe(1);
    const area = { x: 3, y: 3, width: 1, height: 1 };
    expect(api.readPixelMap({ ...area, source: 'composite' }).rows).toEqual(['A']);
    const topId = api.summary().layers[1].id;
    expectOk(await api.run({ type: 'layer.setProps', layerId: topId, props: { visible: false } }));
    expect(api.readPixelMap({ ...area, source: 'composite' })).toEqual({
      rect: { x: 3, y: 3, w: 1, h: 1 },
      rows: ['.'],
      legend: { '.': '#00000000' },
      truncatedFrom: null,
    });
    expect(api.readPixelMap({ ...area, source: 'cel', layer: 1 })).toEqual({
      rect: { x: 3, y: 3, w: 1, h: 1 },
      rows: ['A'],
      legend: { A: '#080808' },
      truncatedFrom: null,
    });
  });
});

// ─────────────────────────────────────────────────────────────
// previewImage
// ─────────────────────────────────────────────────────────────

describe('previewImage', () => {
  it("32×32 한 프레임에서 (0,0)·(1,0)만 '#080808'일 때 previewImage()는 {width: 512, height: 512, scale: 16, frames: [0]}이다. pngApi.decode한 이미지에서 (8, 8)은 '#080808', (16, 8)은 gridMinor를 덮은 '#353535', (0, 8)은 gridMajor를 덮은 '#878787', 투명 화소 (2, 2)의 안쪽 (40, 40)은 체커 색 '#3a3a46'(격자선 아님)이다. grid: false면 (16, 8)이 '#080808'이다", () => {
    const { api } = setup();
    expect(api.drawPixelMap({ rows: ['KK'], legend: { K: '#080808' } }).changed).toBe(2);
    const img = api.previewImage();
    expect({ width: img.width, height: img.height, scale: img.scale, frames: img.frames }).toEqual({
      width: 512,
      height: 512,
      scale: 16,
      frames: [0],
    });
    const buf = decodePreview(img.png);
    expect([buf.width, buf.height]).toEqual([512, 512]);
    expect(hexAt(buf, 8, 8)).toBe('#080808');
    expect(hexAt(buf, 16, 8)).toBe('#353535');
    expect(hexAt(buf, 0, 8)).toBe('#878787');
    expect(hexAt(buf, 40, 40)).toBe('#3a3a46');
    // 홀수 칸 체커(격자선 아님)와, 원본 x 8 세로선(주선)이 체커 홀수 칸 위에 덮인 색
    expect(hexAt(buf, 49, 41)).toBe('#2e2e38');
    expect(hexAt(buf, 128, 41)).toBe('#939396');

    const plain = decodePreview(api.previewImage({ grid: false }).png);
    expect(hexAt(plain, 16, 8)).toBe('#080808');
    expect(hexAt(plain, 0, 8)).toBe('#080808');
    expect(hexAt(plain, 128, 41)).toBe('#2e2e38');
  });

  it("background 'transparent'·grid false면 투명 화소 자리 (40, 40)의 알파가 0이고, background '#102030'·grid false면 그 자리가 '#102030'이다", () => {
    const { api } = setup();
    expect(api.drawPixelMap({ rows: ['Kh'], legend: { K: '#080808', h: '#08f8f880' } }).changed).toBe(2);
    const clear = decodePreview(api.previewImage({ background: 'transparent', grid: false }).png);
    expect(bufferApi.get(clear, 40, 40).a).toBe(0);
    expect(hexAt(clear, 8, 8)).toBe('#080808');
    // 투명 배경이면 반투명 화소가 그대로 나온다(셀 버퍼에서 만들어 premultiply를 거치지 않는다)
    expect(hexAt(clear, 24, 8)).toBe('#08f8f880');

    const solid = decodePreview(api.previewImage({ background: '#102030', grid: false }).png);
    expect(hexAt(solid, 40, 40)).toBe('#102030');
    expect(hexAt(solid, 8, 8)).toBe('#080808');
    expect(() => api.previewImage({ background: '#fff' })).toThrow(/#rrggbb/);
  });

  it("32×32 6프레임 문서에서 previewImage({frame: 'all'})는 {width: 394, height: 64, scale: 2, frames: [0, 1, 2, 3, 4, 5]}이고 (64, 10)·(65, 10)이 '#1b1b22'다. 32×32 한 프레임에서 {maxSize: 64}는 scale 2, 64×64이고 {maxSize: 63}은 Error다", async () => {
    const { api } = setup();
    await addFrames(api, 5);
    expect(api.summary().frames).toHaveLength(6);
    // 프레임 1의 (0,0)만 칠해 두 번째 영역의 왼쪽 위(66, 0)에 보이는지 본다
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }, { frame: 1 }).changed).toBe(1);
    const img = api.previewImage({ frame: 'all' });
    expect({ width: img.width, height: img.height, scale: img.scale, frames: img.frames }).toEqual({
      width: 394,
      height: 64,
      scale: 2,
      frames: [0, 1, 2, 3, 4, 5],
    });
    const buf = decodePreview(img.png);
    expect([buf.width, buf.height]).toEqual([394, 64]);
    expect(hexAt(buf, 64, 10)).toBe('#1b1b22');
    expect(hexAt(buf, 65, 10)).toBe('#1b1b22');
    // 첫 영역 오른쪽 끝 열은 체커다: (63, 10)은 칸 (7, 1) 짝수, (63, 0)은 칸 (7, 0) 홀수
    expect(hexAt(buf, 63, 10)).toBe('#3a3a46');
    expect(hexAt(buf, 63, 0)).toBe('#2e2e38');
    expect(hexAt(buf, 66, 0)).toBe('#080808');
    expect(hexAt(buf, 67, 1)).toBe('#080808');
    expect(hexAt(buf, 0, 0)).toBe('#3a3a46');
    expect(hexAt(buf, 392, 63)).toBe('#3a3a46');

    const one = setup().api;
    const small = one.previewImage({ maxSize: 64 });
    expect([small.scale, small.width, small.height]).toEqual([2, 64, 64]);
    expect(() => one.previewImage({ maxSize: 63 })).toThrow(/64~1024/);
    expect(() => one.previewImage({ maxSize: 1025 })).toThrow();
    expect(() => one.previewImage({ maxSize: 100.5 })).toThrow();
    expect(() => api.previewImage({ frame: 6 })).toThrow(/0~5/);
    expect(api.previewImage({ frame: 2 }).frames).toEqual([2]);
  });

  it("512×512 6프레임 문서에서 previewImage({frame: 'all'})는 Error이고 문구에 '2048'이 있다. 같은 문서의 previewImage()는 scale 1, 512×512다. layer를 준 previewImage는 숨긴 레이어의 화소도 그린다", async () => {
    const huge = sized(512, 512).api;
    await addFrames(huge, 5);
    expect(() => huge.previewImage({ frame: 'all' })).toThrow(/2048/);
    const single = huge.previewImage();
    expect([single.scale, single.width, single.height]).toEqual([1, 512, 512]);

    const { api } = setup();
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }).changed).toBe(1);
    expectOk(await api.run({ type: 'layer.setProps', props: { visible: false } }));
    const withLayer = decodePreview(api.previewImage({ layer: 0, grid: false }).png);
    expect(hexAt(withLayer, 8, 8)).toBe('#080808');
    const composite = decodePreview(api.previewImage({ grid: false }).png);
    expect(hexAt(composite, 8, 8)).toBe('#3a3a46');
    expect(() => api.previewImage({ layer: 1 })).toThrow(/0~0/);
  });

  it('1×1 문서의 미리보기는 배율 512이고 캔버스 없이 셀 버퍼에서 만든 PNG다', () => {
    const tiny = sized(1, 1).api;
    expect(tiny.drawPixelMap({ rows: ['K'], legend: { K: '#080808' } }).changed).toBe(1);
    const img = tiny.previewImage({ grid: false });
    expect([img.scale, img.width, img.height]).toEqual([512, 512, 512]);
    const buf = decodePreview(img.png);
    expect(hexAt(buf, 0, 0)).toBe('#080808');
    expect(hexAt(buf, 511, 511)).toBe('#080808');
  });
});

// ─────────────────────────────────────────────────────────────
// 훅 버전 3: 활성 획 거부, 요약의 알림 번호·자동 저장 배너, loadProject markDirty, 팔레트 이름 줄기
// ─────────────────────────────────────────────────────────────

const BANNER_ON: DebugAutosave = { bannerVisible: true, savedAt: '2026-10-28T00:00:00.000Z' };

function press(x: number, y: number): PointerInput {
  return { x, y, button: 0, shift: false, ctrl: false, alt: false };
}

/** 화면 입력이 하듯 도구 객체를 직접 불러 사람이 누른 채 긋는 중인 획(활성 트랜잭션)을 만든다 */
function holdPenStroke(h: Harness): void {
  h.tools.pen.down(h.toolContext, press(1, 1));
  h.tools.pen.move(h.toolContext, press(2, 1));
}

/** 불린 메서드를 적는 도구. 거부된 호출이 도구에 닿지 않았는지 본다 */
function recorderTool(log: string[]): Tool {
  return {
    id: 'line',
    cursor: 'crosshair',
    down: () => log.push('down'),
    move: () => log.push('move'),
    up: () => log.push('up'),
    cancel: () => log.push('cancel'),
    isBusy: () => false,
    footprint: () => [],
  };
}

describe('훅 버전 3', () => {
  it('install 뒤 version이 3이고 PXE_HOOK_VERSION과 같다. hook.test.ts·hook-mcp.test.ts에 숫자 2로 훅 버전을 단언하는 줄이 없다(파일 검색)', () => {
    const { api } = setup();
    expect(api.version).toBe(3);
    expect(api.version).toBe(PXE_HOOK_VERSION);
    for (const file of ['./hook.test.ts', './hook-mcp.test.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source.length, file).toBeGreaterThan(0);
      const bad = source.split('\n').filter((line) => /version\)\.(toBe|toEqual|toStrictEqual)\(2\)/i.test(line));
      expect(bad, file).toEqual([]);
    }
  });
});

describe('활성 트랜잭션(사람이 긋는 중인 획) 거부', () => {
  it("16×16 문서에서 펜 도구 객체의 down(1,1)·move(2,1)로 활성 트랜잭션을 만든 상태: drawPixelMap({rows: ['K'], legend: {K: '#c808f8'}, x: 10, y: 10})이 {ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE, changed: 0}이고 (10,10)이 '#00000000', (1,1)·(2,1)은 펜 색이며 activeTransaction()이 호출 전과 같은 객체다. 같은 상태의 stroke('pen', [{x: 5, y: 5}])도 ok false·같은 문구이고 (5,5)가 투명이다. 이어서 펜 move(3,1)·up을 부르면 undoDepth가 호출 전보다 1 크고 (1,1)~(3,1)이 펜 색이다", async () => {
    const h = setup(documentApi.create({ width: 16, height: 16 }));
    const { api, store } = h;
    holdPenStroke(h);
    const tx = store.history.activeTransaction();
    expect(tx).not.toBeNull();
    const before = api.summary();
    expect(before.primary).toBe('#080808');
    const notes: string[] = [];
    const off = store.subscribe(() => notes.push('알림'));

    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 })).toEqual({
      ok: false,
      message: HOOK_STROKE_ACTIVE_MESSAGE,
      changed: 0,
    });
    expect(api.getPixel(10, 10)).toBe('#00000000');
    expect(api.getPixel(1, 1)).toBe('#080808');
    expect(api.getPixel(2, 1)).toBe('#080808');
    expect(store.history.activeTransaction()).toBe(tx);
    expect(tx?.isActive()).toBe(true);

    expect(api.stroke('pen', [{ x: 5, y: 5 }])).toEqual({ ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE });
    expect(api.getPixel(5, 5)).toBe('#00000000');
    expect(store.history.activeTransaction()).toBe(tx);
    // 거부한 호출은 저장소 알림도 보내지 않는다(화면이 사람 획을 그대로 보여 준다)
    expect(notes).toEqual([]);
    off();

    h.tools.pen.move(h.toolContext, press(3, 1));
    h.tools.pen.up(h.toolContext, press(3, 1));
    expect(store.history.activeTransaction()).toBeNull();
    expect(api.summary().undoDepth).toBe(before.undoDepth + 1);
    expect(gridOf(api, { x: 0, y: 0, w: 5, h: 3 })).toEqual(['.....', '.KKK.', '.....']);
    expect(gridOf(api, { x: 9, y: 9, w: 3, h: 3 })).toEqual(['...', '...', '...']);
    expect(gridOf(api, { x: 4, y: 4, w: 3, h: 3 })).toEqual(['...', '...', '...']);
    // 사람 획은 실행 취소 한 단계이고 거부한 호출의 기록은 없다
    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.alphaStats()).toEqual({ transparent: 256, opaque: 0, partial: 0 });
    expect(api.summary().undoDepth).toBe(before.undoDepth);
  });

  it('활성 트랜잭션 거부는 다른 검사보다 먼저다: 잘못된 drawPixelMap 입력·없는 도구·빈 점 목록도 같은 문구이고, 거부한 stroke는 도구 객체의 down·move·up·cancel을 부르지 않는다', () => {
    const log: string[] = [];
    const h = setup(documentApi.create({ width: 16, height: 16 }), { tools: { ...makeTools(), line: recorderTool(log) } });
    const { api, store } = h;
    holdPenStroke(h);
    const tx = store.history.activeTransaction();
    const hash = api.celHash();

    expect(api.drawPixelMap({ rows: [], legend: { K: '#080808' } })).toEqual({
      ok: false,
      message: HOOK_STROKE_ACTIVE_MESSAGE,
      changed: 0,
    });
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 99 })).toEqual({
      ok: false,
      message: HOOK_STROKE_ACTIVE_MESSAGE,
      changed: 0,
    });
    expect(api.stroke('line', [{ x: 0, y: 0 }, { x: 5, y: 5 }])).toEqual({ ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE });
    expect(api.stroke('line', [])).toEqual({ ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE });
    expect(api.stroke('pen', [{ x: 0.5, y: 0 }])).toEqual({ ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE });
    expect(log).toEqual([]);
    expect(api.celHash()).toBe(hash);
    expect(store.history.activeTransaction()).toBe(tx);

    // 활성 획이 없으면 같은 도구가 down·move·up 순서로 불린다(거부 검사가 도구 호출을 막는 유일한 원인인지 확인)
    h.tools.pen.up(h.toolContext, press(2, 1));
    expect(api.stroke('line', [{ x: 0, y: 0 }, { x: 5, y: 5 }]).ok).toBe(true);
    expect(log).toEqual(['down', 'move', 'up']);
  });

  it('활성 트랜잭션이 있어도 run·loadPalette는 막지 않는다(액션 처리기가 사람 획을 취소한다)', async () => {
    const h = setup(documentApi.create({ width: 8, height: 8 }));
    holdPenStroke(h);
    const pal = h.api.loadPalette('#112233\n#445566\n', 'hex');
    expect(pal.ok).toBe(true);
    expect(h.api.summary().palette).toEqual(['#112233', '#445566']);

    holdPenStroke(h);
    const sel = await h.api.run({ type: 'tool.select', tool: 'fill' });
    expect(sel.ok).toBe(true);
    expect(h.api.summary().tool).toBe('fill');
  });

  it('활성 트랜잭션이 없을 때 drawPixelMap·stroke의 기존 테스트 결과가 그대로다(헤드리스 경로 회귀 없음)', async () => {
    const h = setup(documentApi.create({ width: 16, height: 16 }));
    const { api, store } = h;
    // 사람 획이 끝난 뒤(up)
    holdPenStroke(h);
    h.tools.pen.up(h.toolContext, press(2, 1));
    expect(store.history.activeTransaction()).toBeNull();
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 })).toEqual({ ok: true, changed: 1 });
    expect(api.stroke('pen', [{ x: 5, y: 5 }])).toEqual({ ok: true });
    expect(gridOf(api, { x: 0, y: 0, w: 4, h: 2 })).toEqual(['....', '.KK.']);
    expect(api.getPixel(10, 10)).toBe('#c808f8');
    expect(api.getPixel(5, 5)).toBe('#080808');
    expect(api.summary().undoDepth).toBe(3);

    // 사람 획을 취소한 뒤(cancel)
    h.tools.pen.down(h.toolContext, press(7, 7));
    h.tools.pen.cancel(h.toolContext);
    expect(store.history.activeTransaction()).toBeNull();
    expect(api.getPixel(7, 7)).toBe('#00000000');
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 11, y: 10 })).toEqual({ ok: true, changed: 1 });
    expect(api.summary().undoDepth).toBe(4);
    expectOk(await api.run({ type: 'edit.undo' }));
    expect(api.getPixel(11, 10)).toBe('#00000000');
    expect(api.getPixel(10, 10)).toBe('#c808f8');
  });
});

describe('summary의 noticeSeq·autosave', () => {
  it('summary().noticeSeq는 알림이 없으면 null, notice.show 뒤 state.notice.seq와 같은 수이고, 같은 문구로 한 번 더 show하면 1 커진다. notice.clear 뒤 null이다', async () => {
    const { api, store } = setup();
    expect(api.summary().notice).toBeNull();
    expect(api.summary().noticeSeq).toBeNull();

    expectOk(await api.run({ type: 'notice.show', level: 'info', text: '같은 문구' }));
    const first = api.summary();
    expect(first.notice).toBe('같은 문구');
    expect(first.noticeSeq).toBe(store.getState().notice?.seq);
    // 새 저장소의 첫 알림 번호
    expect(first.noticeSeq).toBe(1);

    expectOk(await api.run({ type: 'notice.show', level: 'info', text: '같은 문구' }));
    const second = api.summary();
    expect(second.notice).toBe('같은 문구');
    expect(second.noticeSeq).toBe(2);
    expect(second.noticeSeq).toBe(store.getState().notice?.seq);

    expectOk(await api.run({ type: 'notice.clear' }));
    expect(api.summary().notice).toBeNull();
    expect(api.summary().noticeSeq).toBeNull();

    // 도구가 낸 경고 알림도 같은 번호 규칙이다(숨긴 레이어에 그리기)
    expectOk(await api.run({ type: 'layer.setProps', props: { visible: false } }));
    expect(api.stroke('pen', [{ x: 1, y: 1 }]).ok).toBe(true);
    expect(api.summary().notice).toBe('숨긴 레이어에는 그릴 수 없습니다');
    expect(api.summary().noticeSeq).toBe(3);
  });

  it("deps.autosave 없이 install하면 summary().autosave가 {bannerVisible: false, savedAt: null}, deps.autosave가 {bannerVisible: true, savedAt: '2026-10-28T00:00:00.000Z'}를 돌려주면 그 값이고, 돌려받은 객체를 고쳐도 다음 summary() 값이 바뀌지 않는다", () => {
    const none = setup().api;
    const off = none.summary().autosave;
    expect(off).toEqual({ bannerVisible: false, savedAt: null });
    Reflect.set(off, 'bannerVisible', true);
    Reflect.set(off, 'savedAt', 'x');
    expect(none.summary().autosave).toEqual({ bannerVisible: false, savedAt: null });
    // 계약 상수도 그대로다(사본을 돌려준다)
    expect(DEBUG_AUTOSAVE_NONE).toEqual({ bannerVisible: false, savedAt: null });

    let current: DebugAutosave = BANNER_ON;
    const source = BANNER_ON;
    const { api } = setup(undefined, { autosave: () => current });
    const got = api.summary().autosave;
    expect(got).toEqual({ bannerVisible: true, savedAt: '2026-10-28T00:00:00.000Z' });
    expect(got).not.toBe(source);
    Reflect.set(got, 'bannerVisible', false);
    Reflect.set(got, 'savedAt', null);
    expect(api.summary().autosave).toEqual({ bannerVisible: true, savedAt: '2026-10-28T00:00:00.000Z' });
    expect(source).toEqual({ bannerVisible: true, savedAt: '2026-10-28T00:00:00.000Z' });

    // 부를 때마다 deps.autosave를 다시 읽는다(배너를 닫으면 바로 보인다)
    current = { bannerVisible: false, savedAt: null };
    expect(api.summary().autosave).toEqual({ bannerVisible: false, savedAt: null });
  });
});

describe('loadProject markDirty', () => {
  it('loadProject(saveProject())는 ok이고 summary().dirty가 false, loadProject(같은 텍스트, {markDirty: true})는 ok이고 dirty가 true다. 깨진 텍스트에 {markDirty: true}를 주면 ok false이고 dirty·revision이 호출 전 값 그대로다', () => {
    const { api } = setup(documentApi.create({ width: 4, height: 4 }));
    expectOk(api.stroke('pen', [{ x: 0, y: 0 }]));
    expect(api.summary().dirty).toBe(true);
    const text = api.saveProject();

    expect(api.loadProject(text).ok).toBe(true);
    expect(api.summary().dirty).toBe(false);

    expect(api.loadProject(text, { markDirty: true }).ok).toBe(true);
    const marked = api.summary();
    expect(marked.dirty).toBe(true);
    expect(api.getPixel(0, 0)).toBe('#080808');
    // 저장 안 됨 표시는 실행 취소 기록을 남기지 않는다
    expect(marked.undoDepth).toBe(0);

    expect(api.loadProject(text, { markDirty: false }).ok).toBe(true);
    const clean = api.summary();
    expect(clean.dirty).toBe(false);

    const broken = api.loadProject('{ 깨진 JSON', { markDirty: true });
    expect(broken.ok).toBe(false);
    expect(api.summary().dirty).toBe(clean.dirty);
    expect(api.summary().revision).toBe(clean.revision);
  });

  it('디스패처가 document.replace를 거부하면 {markDirty: true}여도 dirty를 바꾸지 않는다', () => {
    const { api } = setup(documentApi.create({ width: 2, height: 2 }), {
      dispatch: (store) => (action) => {
        if (action.type === 'document.replace') return { ok: false, message: '테스트: 거부' };
        if (isCoreAction(action)) return actionsApi.apply(store, action);
        return Promise.resolve({ ok: false });
      },
    });
    const text = api.saveProject();
    const before = api.summary();
    expect(before.dirty).toBe(false);
    expect(api.loadProject(text, { markDirty: true })).toEqual({ ok: false, message: '테스트: 거부' });
    expect(api.summary().dirty).toBe(false);
    expect(api.summary().revision).toBe(before.revision);
  });
});

describe('savePalette 이름 줄기(N4)', () => {
  it("문서 이름이 'hero/run:1'일 때 savePalette('gpl')의 'Name:' 줄 값이 fileNameApi.stem('hero/run:1')과 같다", async () => {
    const { api } = setup(documentApi.create({ width: 2, height: 2, name: 'hero/run:1' }));
    expect(api.summary().name).toBe('hero/run:1');
    const lines = api.savePalette('gpl').split('\n');
    const nameLine = lines.find((l) => l.startsWith('Name:'));
    expect(nameLine).toBe(`Name: ${fileNameApi.stem('hero/run:1')}`);
    expect(nameLine).toBe('Name: hero_run_1');
    expect(lines[0]).toBe('GIMP Palette');

    // 이름을 바꾸면 그 이름의 줄기를 쓴다(예약 문자는 '_', 앞뒤 공백과 끝의 '.'은 지운다)
    expectOk(await api.run({ type: 'document.rename', name: ' 달리기*v2. ' }));
    expect(api.savePalette('gpl').split('\n')[1]).toBe('Name: 달리기_v2');
    // hex 형식은 이름 줄이 없다
    expect(api.savePalette('hex').includes('Name')).toBe(false);
  });
});

describe('Node·브라우저 공용 모듈', () => {
  it('src/debug/pixel-map.ts와 src/debug/preview-image.ts에 document, window, getImageData, HTMLCanvasElement, import.meta 문자열이 없다(파일 검색)', () => {
    for (const file of ['./pixel-map.ts', './preview-image.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source.length, file).toBeGreaterThan(0);
      for (const word of ['document', 'window', 'getImageData', 'HTMLCanvasElement', 'import.meta']) {
        expect(source.includes(word), `${file}에 ${word}`).toBe(false);
      }
    }
  });
});
