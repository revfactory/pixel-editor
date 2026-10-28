// QA 확인용 테스트(tools-shape-select 1회차). 소스는 고치지 않는다.
import { describe, expect, it } from 'vitest';
import { actionsApi } from '../../src/core/actions';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { historyApi } from '../../src/core/history';
import { storeApi } from '../../src/core/store';
import type { CoreAction, EditorState, PixelBuffer, RGBA } from '../../src/core/types';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
  TRANSPARENT,
} from '../../src/core/types';
import { createMoveTool, createSelectTool } from '../../src/tools/select';
import { createEllipseTool, createLineTool, createRectTool } from '../../src/tools/shapes';
import type { PointerInput, ToolContext } from '../../src/tools/types';

const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': TRANSPARENT,
  '#': DEFAULT_PRIMARY,
  a: { r: 200, g: 40, b: 40, a: 255 },
  b: { r: 40, g: 200, b: 40, a: 255 },
  c: { r: 40, g: 40, b: 200, a: 255 },
  d: { r: 200, g: 200, b: 40, a: 255 },
};

function grid(rows: readonly string[]): PixelBuffer {
  const buf = bufferApi.create(rows[0].length, rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) bufferApi.set(buf, x, y, LEGEND[row[x]]);
  });
  return buf;
}

function toRows(buf: PixelBuffer): string[] {
  const entries = Object.entries(LEGEND);
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    let line = '';
    for (let x = 0; x < buf.width; x++) {
      const c = bufferApi.get(buf, x, y);
      const hit = entries.find(([, e]) => e.r === c.r && e.g === c.g && e.b === c.b && e.a === c.a);
      line += hit ? hit[0] : '?';
    }
    out.push(line);
  }
  return out;
}

function pt(x: number, y: number, extra: Partial<Omit<PointerInput, 'x' | 'y'>> = {}): PointerInput {
  return { x, y, button: 0, shift: false, ctrl: false, alt: false, ...extra };
}

/** 실제 저장소·액션으로 만든 ToolContext(canvas-input과 같은 연결 방식) */
function realCtx(width: number, height: number, rows?: readonly string[]) {
  const doc = documentApi.create({ width, height });
  if (rows !== undefined) bufferApi.paste(documentApi.getCel(doc, 'l1', 'f1'), grid(rows), 0, 0, 'replace');
  const store = storeApi.create(doc);
  const results: { action: CoreAction; ok: boolean }[] = [];
  const ctx: ToolContext = {
    getState: () => store.getState(),
    get history() {
      return store.history;
    },
    dispatch(action) {
      const r = actionsApi.apply(store, action);
      results.push({ action, ok: r.ok });
      return r;
    },
    invalidate: () => store.notifyLivePixels(),
  };
  return { store, ctx, results, cel: () => documentApi.getCel(store.getState().doc, 'l1', 'f1') };
}

/** 기록만 하는 ToolContext */
function fakeCtx(width: number, height: number, rows?: readonly string[], selection: EditorState['selection'] = null) {
  const doc = documentApi.create({ width, height });
  if (rows !== undefined) bufferApi.paste(documentApi.getCel(doc, 'l1', 'f1'), grid(rows), 0, 0, 'replace');
  const history = historyApi.create(doc);
  const state: EditorState = {
    doc,
    tool: 'line',
    toolOptions: DEFAULT_TOOL_OPTIONS,
    primary: DEFAULT_PRIMARY,
    secondary: DEFAULT_SECONDARY,
    activeLayerId: 'l1',
    activeFrame: 0,
    selection,
    view: DEFAULT_VIEW,
    onion: DEFAULT_ONION,
    preview: DEFAULT_PREVIEW,
    effects: DEFAULT_EFFECTS,
    hover: null,
    notice: null,
    dirty: false,
    revision: 0,
  };
  const actions: CoreAction[] = [];
  const ctx: ToolContext = {
    getState: () => state,
    history,
    dispatch(a) {
      actions.push(a);
      return { ok: true };
    },
    invalidate() {},
  };
  return { ctx, history, actions, cel: () => documentApi.getCel(doc, 'l1', 'f1') };
}

describe('P1 실제 저장소·액션과 연결', () => {
  it('사각 선택 → 이동 → edit.undo 흐름에서 모든 dispatch가 ok이고 선택·화소가 기준대로 바뀐다', () => {
    const r = realCtx(6, 5, ['......', '.ab...', '.cd...', '......', '......']);
    const sel = createSelectTool();
    sel.down(r.ctx, pt(2, 2));
    sel.move(r.ctx, pt(1, 1));
    sel.up(r.ctx, pt(1, 1));
    expect(r.store.getState().selection).toEqual({ x: 1, y: 1, w: 2, h: 2 });
    const before = bufferApi.clone(r.cel());
    const mv = createMoveTool();
    mv.down(r.ctx, pt(1, 1));
    mv.move(r.ctx, pt(2, 1));
    mv.move(r.ctx, pt(3, 2));
    mv.up(r.ctx, pt(3, 2));
    expect(toRows(r.cel())).toEqual(['......', '......', '...ab.', '...cd.', '......']);
    expect(r.store.getState().selection).toEqual({ x: 3, y: 2, w: 2, h: 2 });
    expect(r.results.every((x) => x.ok)).toBe(true);
    expect(r.store.history.undoDepth()).toBe(1);
    expect(actionsApi.apply(r.store, { type: 'edit.undo' }).ok).toBe(true);
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
  });

  it('도형 끌기 도중 edit.undo 액션(ENDS_STROKE)이 오면 셀이 되돌아가고 이후 move·up은 무시된다', () => {
    const r = realCtx(5, 5);
    const before = bufferApi.clone(r.cel());
    const tool = createRectTool();
    tool.down(r.ctx, pt(0, 0));
    tool.move(r.ctx, pt(3, 3));
    actionsApi.apply(r.store, { type: 'edit.undo' });
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
    tool.move(r.ctx, pt(4, 4));
    tool.up(r.ctx, pt(4, 4));
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
    expect(r.store.history.undoDepth()).toBe(0);
    expect(tool.isBusy()).toBe(false);
  });

  it('도형 끌기 도중 frame.next(획을 끝내지 않는 액션)로 활성 프레임이 바뀌어도 down 때 프레임에 칠한다', () => {
    const r = realCtx(4, 1);
    actionsApi.apply(r.store, { type: 'frame.add' });
    actionsApi.apply(r.store, { type: 'frame.select', index: 0 } as CoreAction);
    expect(r.store.getState().activeFrame).toBe(0);
    const f0 = r.store.getState().doc.frames[0].id;
    const f1 = r.store.getState().doc.frames[1].id;
    const tool = createLineTool();
    tool.down(r.ctx, pt(0, 0));
    actionsApi.apply(r.store, { type: 'frame.next' });
    tool.up(r.ctx, pt(3, 0));
    const doc = r.store.getState().doc;
    expect(toRows(documentApi.getCel(doc, 'l1', f0))).toEqual(['####']);
    expect(toRows(documentApi.getCel(doc, 'l1', f1))).toEqual(['....']);
    expect(r.store.history.undoDepth()).toBeGreaterThanOrEqual(1);
  });
});

describe('P2 Shift 고정 방향', () => {
  it('왼쪽 위 대각선(−4,−3)은 45도로 맞춰 (1,1)까지 긋는다', () => {
    const f = fakeCtx(6, 6);
    const tool = createLineTool();
    tool.down(f.ctx, pt(5, 5, { shift: true }));
    tool.up(f.ctx, pt(1, 2, { shift: true }));
    expect(toRows(f.cel())).toEqual(['......', '.#....', '..#...', '...#..', '....#.', '.....#']);
  });

  it('Shift 타원을 오른쪽 아래→왼쪽 위로 끌어도 5×5 원이다', () => {
    const f = fakeCtx(5, 5);
    const tool = createEllipseTool();
    tool.down(f.ctx, pt(4, 4, { shift: true }));
    tool.up(f.ctx, pt(0, 2, { shift: true }));
    expect(toRows(f.cel())).toEqual(['.###.', '#...#', '#...#', '#...#', '.###.']);
  });
});

describe('P3 이동 도구 경계 사례', () => {
  it('문서 밖까지 끌었다가 돌아와도 흔적이 없다', () => {
    const f = fakeCtx(4, 2, ['ab..', 'cd..']);
    const tool = createMoveTool();
    tool.down(f.ctx, pt(0, 0));
    tool.move(f.ctx, pt(6, 0));
    expect(toRows(f.cel())).toEqual(['....', '....']);
    tool.move(f.ctx, pt(1, 1));
    tool.move(f.ctx, pt(1, 0));
    tool.up(f.ctx, pt(1, 0));
    expect(toRows(f.cel())).toEqual(['.ab.', '.cd.']);
    expect(f.history.undoDepth()).toBe(1);
    expect(f.history.undo()).toBe(true);
    expect(toRows(f.cel())).toEqual(['ab..', 'cd..']);
    expect(f.history.redo()).toBe(true);
    expect(toRows(f.cel())).toEqual(['.ab.', '.cd.']);
  });

  it('끄는 도중 다시 down이 오면 앞 끌기를 기록 없이 되돌리고 새로 시작한다', () => {
    const f = fakeCtx(4, 1, ['a...']);
    const tool = createMoveTool();
    tool.down(f.ctx, pt(0, 0));
    tool.move(f.ctx, pt(2, 0));
    tool.down(f.ctx, pt(0, 0));
    tool.up(f.ctx, pt(1, 0));
    expect(toRows(f.cel())).toEqual(['.a..']);
    expect(f.history.undoDepth()).toBe(1);
  });

  it('문서 밖에 걸친 선택 영역(잘리지 않은 값)도 잘라서 옮긴다', () => {
    const f = fakeCtx(4, 3, ['ab..', 'cd..', '....'], { x: -1, y: -1, w: 3, h: 3 });
    const tool = createMoveTool();
    tool.down(f.ctx, pt(0, 0));
    tool.up(f.ctx, pt(1, 1));
    expect(toRows(f.cel())).toEqual(['....', '.ab.', '.cd.']);
    expect(f.actions).toEqual([{ type: 'selection.set', rect: { x: 1, y: 1, w: 2, h: 2 } }]);
  });
});

describe('P4 화소 정확성', () => {
  it('도형 도구가 만든 알파는 0 또는 255뿐이다', () => {
    for (const make of [createLineTool, createRectTool, createEllipseTool]) {
      const f = fakeCtx(16, 16);
      const tool = make();
      tool.down(f.ctx, pt(1, 2));
      tool.move(f.ctx, pt(9, 13));
      tool.up(f.ctx, pt(14, 11));
      const alphas = new Set<number>();
      const data = f.cel().data;
      for (let i = 3; i < data.length; i += 4) alphas.add(data[i]);
      expect([...alphas].every((a) => a === 0 || a === 255)).toBe(true);
    }
  });
});
