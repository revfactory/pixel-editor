// QA 확인용(debug-hook-mcp 1회차): 획 도중(활성 트랜잭션)에 drawPixelMap이 들어올 때의 동작 관찰.
// 실시간 대상에서 사용자가 끌기 중일 때 MCP 호출이 오면 생길 수 있다. 소스는 고치지 않는다.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { documentApi } from '../../src/core/document';
import { storeApi } from '../../src/core/store';
import { FILE_ACTION_TYPES } from '../../src/core/types';
import type { Action, CoreAction } from '../../src/core/types';
import { debugApi } from '../../src/debug/hook';
import { createPenTool, createEraserTool } from '../../src/tools/pen';
import { createFillTool } from '../../src/tools/bucket';
import { createEyedropperTool } from '../../src/tools/eyedropper';
import { createMoveTool, createSelectTool } from '../../src/tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../../src/tools/shapes';
import type { ToolContext, ToolRegistry } from '../../src/tools/types';
import type { Dispatch } from '../../src/ui/types';

const isCore = (a: Action): a is CoreAction => !FILE_ACTION_TYPES.some((t) => t === a.type);

describe('획 도중 drawPixelMap', () => {
  it('관찰: 펜 down·move 뒤 drawPixelMap, 그 뒤 펜 move·up', () => {
    const store = storeApi.create(documentApi.create({ width: 32, height: 32 }));
    let live = 0;
    const toolContext: ToolContext = {
      getState: () => store.getState(),
      get history() { return store.history; },
      dispatch: (a) => actionsApi.apply(store, a),
      invalidate: () => { live++; store.notifyLivePixels(); },
    };
    const dispatch: Dispatch = (a) => (isCore(a) ? actionsApi.apply(store, a) : Promise.resolve({ ok: false }));
    const pen = createPenTool();
    const tools: ToolRegistry = { pen, eraser: createEraserTool(), fill: createFillTool(), eyedropper: createEyedropperTool(), line: createLineTool(), rect: createRectTool(), ellipse: createEllipseTool(), select: createSelectTool(), move: createMoveTool() };
    const api = debugApi.install({ store, dispatch, tools, toolContext, renderer: { metrics: () => ({ left: 0, top: 0, cssWidth: 1, cssHeight: 1, deviceWidth: 1, deviceHeight: 1 }) }, previewFrame: () => 0 }, {});
    const inp = (x: number, y: number) => ({ x, y, button: 0 as const, shift: false, ctrl: false, alt: false });
    pen.down(toolContext, inp(0, 0));
    pen.move(toolContext, inp(1, 0));
    const txBefore = store.history.activeTransaction();
    const notes: string[] = [];
    store.subscribe((c) => notes.push([...c.keys].join(',') + (c.live ? ':live' : '')));
    const r = api.drawPixelMap({ rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 });
    const strokeCancelled = txBefore !== null && !txBefore.isActive();
    let afterErr = '';
    try {
      pen.move(toolContext, inp(2, 0));
      pen.up(toolContext, inp(2, 0));
    } catch (e) {
      afterErr = String(e);
    }
    console.log(JSON.stringify({ r, strokeCancelled, notes, pixel00: api.getPixel(0, 0), pixel20: api.getPixel(2, 0), undoDepth: api.summary().undoDepth, afterErr }));
    expect(r.ok).toBe(true);
  });
});
