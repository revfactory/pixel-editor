import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import { historyApi } from '../core/history';
import type { Cel, CoreAction, EditorState, History, PixelBuffer, PixelDocument, RGBA, Rect } from '../core/types';
import {
  DEFAULT_EFFECTS,
  DEFAULT_ONION,
  DEFAULT_PREVIEW,
  DEFAULT_PRIMARY,
  DEFAULT_SECONDARY,
  DEFAULT_TOOL_OPTIONS,
  DEFAULT_VIEW,
  TRANSPARENT,
} from '../core/types';
import { createMoveTool, createSelectTool } from './select';
import type { PointerInput, ToolContext } from './types';

// ─────────────────────────────────────────────────────────────
// ASCII 격자 도우미. 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다)
// ─────────────────────────────────────────────────────────────

const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': TRANSPARENT,
  a: { r: 200, g: 40, b: 40, a: 255 },
  b: { r: 40, g: 200, b: 40, a: 255 },
  c: { r: 40, g: 40, b: 200, a: 255 },
  d: { r: 200, g: 200, b: 40, a: 255 },
  x: { r: 8, g: 248, b: 248, a: 255 },
  y: { r: 200, g: 8, b: 248, a: 255 },
  // 반투명 화소도 섞이지 않고 그대로 옮겨지는지 보려고 둔다
  h: { r: 30, g: 60, b: 90, a: 128 },
};

function grid(rows: readonly string[]): PixelBuffer {
  const height = rows.length;
  const width = rows[0].length;
  const buf = bufferApi.create(width, height);
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`행 ${y}의 길이가 ${width}가 아니다`);
    for (let x = 0; x < width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      bufferApi.set(buf, x, y, c);
    }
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

// ─────────────────────────────────────────────────────────────
// 테스트용 ToolContext: 실제 문서·히스토리, 받은 액션을 기록하는 dispatch, DEFAULT_* 상수로 채운 상태.
// 저장소·액션 구현은 쓰지 않는다(dispatch는 기록만 하고 상태를 바꾸지 않는다)
// ─────────────────────────────────────────────────────────────

interface Harness {
  readonly doc: PixelDocument;
  readonly history: History;
  readonly ctx: ToolContext;
  readonly actions: CoreAction[];
  invalidations: number;
  cel(): Cel;
  setSelection(rect: Rect | null): void;
}

function harness(width: number, height: number, rows?: readonly string[]): Harness {
  const doc = documentApi.create({ width, height });
  const cel = documentApi.getCel(doc, 'l1', 'f1');
  if (rows !== undefined) bufferApi.paste(cel, grid(rows), 0, 0, 'replace');
  const history = historyApi.create(doc);
  let state: EditorState = {
    doc,
    tool: 'select',
    toolOptions: DEFAULT_TOOL_OPTIONS,
    primary: DEFAULT_PRIMARY,
    secondary: DEFAULT_SECONDARY,
    activeLayerId: 'l1',
    activeFrame: 0,
    selection: null,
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
  const h: Harness = {
    doc,
    history,
    actions,
    invalidations: 0,
    ctx: {
      getState: () => state,
      history,
      dispatch(action) {
        actions.push(action);
        return { ok: true };
      },
      invalidate() {
        h.invalidations++;
      },
    },
    cel: () => documentApi.getCel(doc, 'l1', 'f1'),
    setSelection(rect) {
      state = { ...state, selection: rect };
    },
  };
  return h;
}

function pt(x: number, y: number, extra: Partial<Omit<PointerInput, 'x' | 'y'>> = {}): PointerInput {
  return { x, y, button: 0, shift: false, ctrl: false, alt: false, ...extra };
}

function lastAction(h: Harness): CoreAction | undefined {
  return h.actions[h.actions.length - 1];
}

// ─────────────────────────────────────────────────────────────
// 사각 선택
// ─────────────────────────────────────────────────────────────

describe('사각 선택 도구', () => {
  it('사각 선택 (3,2)→(1,1) 끌기는 selection.set {x:1,y:1,w:3,h:2}를 dispatch하고, 문서 밖까지 끌면 문서 안으로 잘린 사각형을 dispatch한다', () => {
    const h = harness(8, 6, ['a.......', '........', '........', '........', '........', '........']);
    const before = bufferApi.clone(h.cel());
    const tool = createSelectTool();
    tool.down(h.ctx, pt(3, 2));
    expect(tool.isBusy()).toBe(true);
    tool.move(h.ctx, pt(2, 2));
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 2, y: 2, w: 2, h: 1 } });
    tool.move(h.ctx, pt(1, 1));
    tool.up(h.ctx, pt(1, 1));
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 1, y: 1, w: 3, h: 2 } });
    expect(tool.isBusy()).toBe(false);
    // 화소와 히스토리는 그대로다
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(0);
    expect(h.history.activeTransaction()).toBeNull();

    // 문서 밖까지: x 5~10, y -3~4 → 8×6 문서 안 x 5~7, y 0~4
    const out = harness(8, 6);
    const tool2 = createSelectTool();
    tool2.down(out.ctx, pt(5, 4));
    tool2.move(out.ctx, pt(10, -3));
    tool2.up(out.ctx, pt(10, -3));
    expect(lastAction(out)).toEqual({ type: 'selection.set', rect: { x: 5, y: 0, w: 3, h: 5 } });
    for (const a of out.actions) expect(a.type).toBe('selection.set');
  });

  it('사각 선택에서 움직이지 않고 떼면 selection.clear를 dispatch한다', () => {
    const h = harness(4, 4);
    h.setSelection({ x: 0, y: 0, w: 2, h: 2 });
    const tool = createSelectTool();
    tool.down(h.ctx, pt(2, 2));
    // 같은 화소에서 수정 키만 바뀐 move도 움직임이 아니다
    tool.move(h.ctx, pt(2, 2, { shift: true }));
    tool.up(h.ctx, pt(2, 2));
    expect(h.actions).toEqual([{ type: 'selection.clear' }]);
    expect(h.history.undoDepth()).toBe(0);
  });

  it('끌다가 누른 칸으로 돌아와 떼면 그 칸 1×1을 선택한다', () => {
    const h = harness(4, 4);
    const tool = createSelectTool();
    tool.down(h.ctx, pt(1, 1));
    tool.move(h.ctx, pt(3, 3));
    tool.move(h.ctx, pt(1, 1));
    tool.up(h.ctx, pt(1, 1));
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 1, y: 1, w: 1, h: 1 } });
  });

  it('1×1 문서에서 문서 밖까지 끌면 {0,0,1,1}로 잘리고, 문서와 겹치지 않게 끌면 selection.clear를 dispatch한다', () => {
    const h = harness(1, 1);
    const tool = createSelectTool();
    tool.down(h.ctx, pt(-2, -2));
    tool.move(h.ctx, pt(3, 3));
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 0, y: 0, w: 1, h: 1 } });
    tool.move(h.ctx, pt(-1, 5));
    tool.up(h.ctx, pt(-1, 5));
    expect(lastAction(h)).toEqual({ type: 'selection.clear' });
  });

  it('같은 사각형을 거듭 dispatch하지 않는다', () => {
    const h = harness(6, 6);
    const tool = createSelectTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(2, 2));
    tool.move(h.ctx, pt(2, 2, { shift: true }));
    tool.up(h.ctx, pt(2, 2));
    expect(h.actions).toEqual([{ type: 'selection.set', rect: { x: 0, y: 0, w: 3, h: 3 } }]);
  });

  it('끄는 도중 cancel하면 누르기 전 선택 영역으로 되돌리는 액션을 dispatch한다', () => {
    const h = harness(6, 6);
    h.setSelection({ x: 4, y: 4, w: 2, h: 2 });
    const tool = createSelectTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(2, 1));
    tool.cancel(h.ctx);
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 4, y: 4, w: 2, h: 2 } });
    expect(tool.isBusy()).toBe(false);
    // 선택이 없던 상태에서 시작했으면 해제로 되돌린다
    const n = harness(6, 6);
    const tool2 = createSelectTool();
    tool2.down(n.ctx, pt(0, 0));
    tool2.move(n.ctx, pt(2, 1));
    tool2.cancel(n.ctx);
    expect(lastAction(n)).toEqual({ type: 'selection.clear' });
    // 움직이기 전 cancel은 아무것도 dispatch하지 않는다
    const m = harness(6, 6);
    const tool3 = createSelectTool();
    tool3.down(m.ctx, pt(0, 0));
    tool3.cancel(m.ctx);
    expect(m.actions).toEqual([]);
  });

  it('footprint는 누른 칸 하나다', () => {
    const h = harness(4, 4);
    expect(createSelectTool().footprint(h.ctx.getState(), { x: 2, y: 3 })).toEqual([{ x: 2, y: 3 }]);
    expect(createSelectTool().id).toBe('select');
  });
});

// ─────────────────────────────────────────────────────────────
// 이동
// ─────────────────────────────────────────────────────────────

describe('이동 도구', () => {
  it('selection {x:1,y:1,w:2,h:2}에서 이동 도구로 (+2,+1) 끌면 그 화소가 (3,2)~(4,3)으로 옮겨지고 원래 자리는 투명이 되며 selection.set {x:3,y:2,w:2,h:2}를 dispatch한다. undo 한 번으로 셀이 이동 전 사본과 같다', () => {
    const h = harness(6, 5, ['......', '.ab...', '.cd...', '......', '......']);
    h.setSelection({ x: 1, y: 1, w: 2, h: 2 });
    const before = bufferApi.clone(h.cel());
    const tool = createMoveTool();
    tool.down(h.ctx, pt(1, 1));
    tool.move(h.ctx, pt(2, 1));
    // 끄는 도중에도 셀이 옮겨진 모습이다
    expect(toRows(h.cel())).toEqual(['......', '..ab..', '..cd..', '......', '......']);
    tool.move(h.ctx, pt(3, 2));
    tool.up(h.ctx, pt(3, 2));
    expect(toRows(h.cel())).toEqual(['......', '......', '...ab.', '...cd.', '......']);
    expect(h.actions).toEqual([{ type: 'selection.set', rect: { x: 3, y: 2, w: 2, h: 2 } }]);
    expect(h.history.undoDepth()).toBe(1);
    expect(h.history.undo()).toBe(true);
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
  });

  it('선택 영역 없이 이동하면 셀 전체가 옮겨지고 문서 밖으로 나간 화소는 commit 뒤 사라진다', () => {
    const h = harness(4, 3, ['a..b', '....', 'c..d']);
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(1, 1));
    tool.up(h.ctx, pt(1, 1));
    expect(toRows(h.cel())).toEqual(['....', '.a..', '....']);
    expect(h.history.undoDepth()).toBe(1);
    // 선택 영역이 없었으므로 선택 액션을 보내지 않는다
    expect(h.actions).toEqual([]);
    // 되돌려 옮겨도 밖으로 나갔던 b·c·d는 돌아오지 않는다
    tool.down(h.ctx, pt(2, 2));
    tool.up(h.ctx, pt(1, 1));
    expect(toRows(h.cel())).toEqual(['a...', '....', '....']);
    expect(h.history.undoDepth()).toBe(2);
  });

  it('옮기는 조각의 투명 화소는 도착 위치의 기존 화소를 지우지 않는다', () => {
    // 선택 {0,0,2,2}의 조각은 a. / .b 이고, 오른쪽으로 1칸 옮기면 조각의 투명 칸 (1,0)이 x 위에 놓인다
    const h = harness(5, 3, ['a.x..', '.by..', '.....']);
    h.setSelection({ x: 0, y: 0, w: 2, h: 2 });
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(1, 0));
    expect(toRows(h.cel())).toEqual(['.ax..', '..b..', '.....']);
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 1, y: 0, w: 2, h: 2 } });
  });

  it('반투명 화소는 섞이지 않고 같은 RGBA로 옮겨진다', () => {
    const h = harness(3, 1, ['h.x']);
    h.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(2, 0));
    expect(toRows(h.cel())).toEqual(['..h']);
  });

  it('도형·이동 도중 cancel하면 셀이 시작 전 사본과 같고 undoDepth가 그대로다(이동)', () => {
    const h = harness(4, 4, ['ab..', 'cd..', '....', '....']);
    const tool = createMoveTool();
    // 기록이 하나 있는 상태에서 시작한다
    tool.down(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(1, 0));
    expect(h.history.undoDepth()).toBe(1);
    const before = bufferApi.clone(h.cel());
    h.setSelection({ x: 1, y: 0, w: 2, h: 2 });
    tool.down(h.ctx, pt(1, 0));
    tool.move(h.ctx, pt(2, 2));
    expect(bufferApi.equals(h.cel(), before)).toBe(false);
    const invalidated = h.invalidations;
    tool.cancel(h.ctx);
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(1);
    expect(h.history.activeTransaction()).toBeNull();
    expect(h.invalidations).toBeGreaterThan(invalidated);
    expect(tool.isBusy()).toBe(false);
    // cancel 뒤의 up은 무시되고 선택 영역도 옮기지 않는다
    tool.up(h.ctx, pt(2, 2));
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.actions).toEqual([]);
  });

  it('선택 영역을 문서 밖으로 일부 밀면 잘린 사각형을, 완전히 밀면 selection.clear를 dispatch한다', () => {
    const h = harness(4, 2, ['..ab', '..cd']);
    h.setSelection({ x: 2, y: 0, w: 2, h: 2 });
    const tool = createMoveTool();
    tool.down(h.ctx, pt(2, 0));
    tool.up(h.ctx, pt(3, 0));
    expect(toRows(h.cel())).toEqual(['...a', '...c']);
    expect(lastAction(h)).toEqual({ type: 'selection.set', rect: { x: 3, y: 0, w: 1, h: 2 } });

    const g = harness(4, 2, ['..ab', '..cd']);
    g.setSelection({ x: 2, y: 0, w: 2, h: 2 });
    const tool2 = createMoveTool();
    tool2.down(g.ctx, pt(2, 0));
    tool2.up(g.ctx, pt(2, 5));
    expect(toRows(g.cel())).toEqual(['....', '....']);
    expect(lastAction(g)).toEqual({ type: 'selection.clear' });
  });

  it('움직이지 않고 떼면 기록도 선택 액션도 남기지 않는다', () => {
    const h = harness(3, 3, ['a..', '...', '...']);
    h.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    const before = bufferApi.clone(h.cel());
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(2, 2));
    tool.move(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(0, 0));
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(0);
    expect(h.actions).toEqual([]);
  });

  it('이동 도중 history.undo()로 트랜잭션이 밖에서 취소되면 이후 move·up이 예외 없이 무시된다', () => {
    const h = harness(3, 3, ['a..', '...', '...']);
    const before = bufferApi.clone(h.cel());
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(1, 1));
    expect(h.history.undo()).toBe(false);
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(() => tool.move(h.ctx, pt(2, 2))).not.toThrow();
    expect(() => tool.up(h.ctx, pt(2, 2))).not.toThrow();
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(0);
    expect(tool.isBusy()).toBe(false);
  });

  it('활성 레이어가 숨김이면 이동 down이 셀을 바꾸지 않고 level warn인 notice.show를 dispatch한다', () => {
    const h = harness(3, 3, ['a..', '...', '...']);
    const layer = documentApi.findLayer(h.doc, 'l1');
    if (layer === undefined) throw new Error('레이어 l1이 없다');
    layer.visible = false;
    const before = bufferApi.clone(h.cel());
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(1, 1));
    tool.up(h.ctx, pt(1, 1));
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(0);
    expect(h.actions).toEqual([{ type: 'notice.show', level: 'warn', text: '숨긴 레이어에는 그릴 수 없습니다' }]);
  });

  it('이동은 같은 문서의 다른 프레임 셀을 바꾸지 않고 활성 프레임 셀만 옮긴다', () => {
    const h = harness(3, 1, ['a..']);
    // 두 번째 프레임을 테스트 준비로 직접 붙인다(셀마다 별도 버퍼)
    h.doc.frames.push({ id: 'f2', duration: 100 });
    const layer = documentApi.findLayer(h.doc, 'l1');
    if (layer === undefined) throw new Error('레이어 l1이 없다');
    layer.cels.set('f2', grid(['x..']));
    const tool = createMoveTool();
    tool.down(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(1, 0));
    expect(toRows(h.cel())).toEqual(['.a.']);
    expect(toRows(documentApi.getCel(h.doc, 'l1', 'f2'))).toEqual(['x..']);
  });

  it('footprint는 비어 있고 id는 move다', () => {
    const h = harness(4, 4);
    expect(createMoveTool().footprint(h.ctx.getState(), { x: 1, y: 1 })).toEqual([]);
    expect(createMoveTool().id).toBe('move');
  });
});
