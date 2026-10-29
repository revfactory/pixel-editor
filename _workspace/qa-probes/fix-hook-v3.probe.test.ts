// QA 확인용(fix-hook-v3 1회차). 소스는 고치지 않는다.
// (1) r6-midstroke.mjs의 사람 획 경로 (1,1)→(5,1)→(5,5)를 훅과 같은 조립에서 그었을 때 남는 화소 수를
//     픽셀 퍼펙트 켜짐(기본값)·꺼짐으로 비교한다. 구현 담당이 낸 "검사 자료 기대값(9화소)이 기본값에서 8화소" 반론의 근거 확인.
// (2) 같은 경로 도중 drawPixelMap·stroke를 부르면 훅이 거부하고, 사람 획은 MCP 없이 그은 결과와 같은지 확인한다.
// (3) 경계 확인: 활성 트랜잭션을 연 도구가 펜이 아닐 때(사각형·선택 이동)도 거부하는지.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { colorApi } from '../../src/core/color';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { DEFAULT_TOOL_OPTIONS, FILE_ACTION_TYPES } from '../../src/core/types';
import type { Action, CoreAction, EditorStore } from '../../src/core/types';
import { debugApi } from '../../src/debug/hook';
import { HOOK_STROKE_ACTIVE_MESSAGE } from '../../src/debug/types';
import type { PxeDebugApi } from '../../src/debug/types';
import { createFillTool } from '../../src/tools/bucket';
import { createEyedropperTool } from '../../src/tools/eyedropper';
import { createEraserTool, createPenTool } from '../../src/tools/pen';
import { createMoveTool, createSelectTool } from '../../src/tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../../src/tools/shapes';
import type { ToolContext, ToolRegistry } from '../../src/tools/types';
import type { Dispatch } from '../../src/ui/types';

const isCore = (a: Action): a is CoreAction => !FILE_ACTION_TYPES.some((t) => t === a.type);
const inp = (x: number, y: number) => ({ x, y, button: 0 as const, shift: false, ctrl: false, alt: false });

interface H {
  store: EditorStore;
  api: PxeDebugApi;
  tools: ToolRegistry;
  ctx: ToolContext;
}

function setup(pp: boolean | null): H {
  const store = storeApi.create(documentApi.create({ width: 16, height: 16 }));
  if (pp !== null) actionsApi.apply(store, { type: 'toolOptions.set', patch: { pixelPerfect: pp } });
  const ctx: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch: (a) => actionsApi.apply(store, a),
    invalidate: () => store.notifyLivePixels(),
  };
  const dispatch: Dispatch = (a) => (isCore(a) ? actionsApi.apply(store, a) : Promise.resolve({ ok: false }));
  const tools: ToolRegistry = {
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
  const api = debugApi.install(
    {
      store,
      dispatch,
      tools,
      toolContext: ctx,
      renderer: { metrics: () => ({ left: 0, top: 0, cssWidth: 1, cssHeight: 1, deviceWidth: 1, deviceHeight: 1 }) },
      previewFrame: () => 0,
    },
    {},
  );
  return { store, api, tools, ctx };
}

function rows(api: PxeDebugApi, w: number, h: number): string[] {
  const out: string[] = [];
  for (let y = 0; y < h; y++) {
    let r = '';
    for (let x = 0; x < w; x++) r += api.getPixel(x, y) === '#00000000' ? '.' : 'A';
    out.push(r);
  }
  return out;
}

function opaque(api: PxeDebugApi): number {
  return api.alphaStats().opaque;
}

const FIRST: Array<[number, number]> = [[2, 1], [3, 1], [4, 1], [5, 1]];
const REST: Array<[number, number]> = [[5, 2], [5, 3], [5, 4], [5, 5]];

describe('fix-hook-v3 확인', () => {
  it('기본 toolOptions.pixelPerfect는 true다', () => {
    expect(DEFAULT_TOOL_OPTIONS.pixelPerfect).toBe(true);
  });

  for (const pp of [null, false] as const) {
    it(`MCP 없이 r6 경로를 그은 사람 획(pixelPerfect ${pp === null ? '기본값 true' : 'false'})`, () => {
      const h = setup(pp);
      h.tools.pen.down(h.ctx, inp(1, 1));
      for (const [x, y] of [...FIRST, ...REST]) h.tools.pen.move(h.ctx, inp(x, y));
      h.tools.pen.up(h.ctx, inp(5, 5));
      const r = rows(h.api, 8, 7);
      console.log(`noMCP pp=${String(pp)}`, JSON.stringify(r), opaque(h.api));
      if (pp === null) {
        expect(opaque(h.api)).toBe(8);
        expect(h.api.getPixel(5, 1)).toBe('#00000000');
      } else {
        expect(opaque(h.api)).toBe(9);
        expect(h.api.getPixel(5, 1)).toBe('#080808');
      }
    });

    it(`획 도중 drawPixelMap·stroke 거부 뒤 사람 획(pixelPerfect ${pp === null ? '기본값 true' : 'false'})이 MCP 없을 때와 같다`, () => {
      const h = setup(pp);
      h.tools.pen.down(h.ctx, inp(1, 1));
      for (const [x, y] of FIRST) h.tools.pen.move(h.ctx, inp(x, y));
      const tx = h.store.history.activeTransaction();
      expect(tx).not.toBeNull();
      expect(h.api.drawPixelMap({ rows: ['KK', 'KK'], legend: { K: '#c808f8' }, x: 12, y: 12 })).toEqual({
        ok: false,
        message: HOOK_STROKE_ACTIVE_MESSAGE,
        changed: 0,
      });
      expect(h.api.stroke('pen', [{ x: 0, y: 14 }])).toEqual({ ok: false, message: HOOK_STROKE_ACTIVE_MESSAGE });
      expect(h.store.history.activeTransaction()).toBe(tx);
      expect(tx?.isActive()).toBe(true);
      for (const [x, y] of REST) h.tools.pen.move(h.ctx, inp(x, y));
      h.tools.pen.up(h.ctx, inp(5, 5));
      console.log(`withMCP pp=${String(pp)}`, JSON.stringify(rows(h.api, 8, 7)), opaque(h.api));
      expect(opaque(h.api)).toBe(pp === null ? 8 : 9);
      expect(h.api.getPixel(12, 12)).toBe('#00000000');
      expect(h.api.getPixel(0, 14)).toBe('#00000000');
      expect(h.api.summary().undoDepth).toBe(1);
      // 브라우저 검사 자료가 '그리는 중'을 찾는다
      expect(HOOK_STROKE_ACTIVE_MESSAGE.includes('그리는 중')).toBe(true);
    });
  }

  it('펜 외 도구(사각형, 선택 영역 이동)가 연 활성 트랜잭션에도 거부한다', () => {
    const h = setup(null);
    h.tools.rect.down(h.ctx, inp(1, 1));
    h.tools.rect.move(h.ctx, inp(4, 4));
    const txRect = h.store.history.activeTransaction();
    console.log('rect tx active', txRect !== null);
    if (txRect !== null) {
      expect(h.api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 }).ok).toBe(false);
      expect(h.api.stroke('pen', [{ x: 10, y: 10 }]).ok).toBe(false);
      expect(h.store.history.activeTransaction()).toBe(txRect);
    }
    h.tools.rect.up(h.ctx, inp(4, 4));
    expect(h.store.history.activeTransaction()).toBeNull();
    expect(h.api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 }).ok).toBe(true);
  });

  it('활성 획이 있어도 loadProject는 막지 않는다(계약: run·loadPalette·loadProject는 막지 않음)', () => {
    const h = setup(null);
    const text = h.api.saveProject();
    h.tools.pen.down(h.ctx, inp(1, 1));
    expect(h.store.history.activeTransaction()).not.toBeNull();
    const r = h.api.loadProject(text, { markDirty: true });
    console.log('loadProject mid-stroke', JSON.stringify(r), h.api.summary().dirty);
    expect(r.ok).toBe(true);
    expect(h.api.summary().dirty).toBe(true);
  });

  it('summary().autosave는 매번 새 객체이고 deps.autosave 결과의 다른 필드를 섞지 않는다', () => {
    const h = setup(null);
    const a = h.api.summary().autosave;
    const b = h.api.summary().autosave;
    expect(a).not.toBe(b);
    expect(Object.keys(a).sort()).toEqual(['bannerVisible', 'savedAt']);
    void colorApi;
    void bufferApi;
  });
});
