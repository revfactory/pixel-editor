import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import { historyApi } from '../core/history';
import type { Cel, CoreAction, EditorState, History, PixelBuffer, PixelDocument, RGBA, ToolOptions } from '../core/types';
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
import { createEllipseTool, createLineTool, createRectTool } from './shapes';
import type { PointerInput, ToolContext } from './types';

// ─────────────────────────────────────────────────────────────
// ASCII 격자 도우미. 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다)
// ─────────────────────────────────────────────────────────────

const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': TRANSPARENT,
  '#': DEFAULT_PRIMARY,
  s: DEFAULT_SECONDARY,
  o: { r: 200, g: 40, b: 40, a: 255 },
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

/** 범례 색과 RGBA가 정확히 같은 문자로 바꾼다. 범례에 없는 색은 '?' */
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

function countPainted(buf: PixelBuffer): number {
  let n = 0;
  for (let i = 3; i < buf.data.length; i += 4) if (buf.data[i] > 0) n++;
  return n;
}

// ─────────────────────────────────────────────────────────────
// 테스트용 ToolContext: 실제 문서·히스토리, 받은 액션을 기록하는 dispatch, DEFAULT_* 상수로 채운 상태.
// 저장소·액션 구현은 쓰지 않는다(도구 동작만 검사한다)
// ─────────────────────────────────────────────────────────────

interface Harness {
  readonly doc: PixelDocument;
  readonly history: History;
  readonly ctx: ToolContext;
  readonly actions: CoreAction[];
  invalidations: number;
  cel(): Cel;
  setOptions(patch: Partial<ToolOptions>): void;
  setSelection(rect: EditorState['selection']): void;
}

function harness(width: number, height: number, rows?: readonly string[]): Harness {
  const doc = documentApi.create({ width, height });
  const cel = documentApi.getCel(doc, 'l1', 'f1');
  if (rows !== undefined) bufferApi.paste(cel, grid(rows), 0, 0, 'replace');
  const history = historyApi.create(doc);
  let state: EditorState = {
    doc,
    tool: 'line',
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
    setOptions(patch) {
      state = { ...state, toolOptions: { ...state.toolOptions, ...patch } };
    },
    setSelection(rect) {
      state = { ...state, selection: rect };
    },
  };
  return h;
}

function pt(x: number, y: number, extra: Partial<Omit<PointerInput, 'x' | 'y'>> = {}): PointerInput {
  return { x, y, button: 0, shift: false, ctrl: false, alt: false, ...extra };
}

const blank = (w: number, h: number): string[] => Array.from({ length: h }, () => '.'.repeat(w));

// ─────────────────────────────────────────────────────────────
// 수용 기준
// ─────────────────────────────────────────────────────────────

describe('직선 도구', () => {
  it('직선: down(0,0)→move(5,5)→move(3,1)→up(3,1)이면 칠해진 화소는 (0,0),(1,0),(2,1),(3,1)뿐이다(중간 미리보기 흔적이 없다)', () => {
    const h = harness(8, 8);
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(5, 5));
    // 미리보기 도중에는 (5,5)까지 대각선이 칠해져 있다
    expect(toRows(h.cel())[5]).toBe('.....#..');
    tool.move(h.ctx, pt(3, 1));
    tool.up(h.ctx, pt(3, 1));
    expect(toRows(h.cel())).toEqual([
      '##......',
      '..##....',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    expect(countPainted(h.cel())).toBe(4);
    expect(tool.isBusy()).toBe(false);
  });

  it('직선을 Shift를 누른 채 (0,0)→(5,1)로 끌면 y=0 가로선 6화소가 된다', () => {
    const h = harness(8, 3);
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0, { shift: true }));
    tool.move(h.ctx, pt(5, 1, { shift: true }));
    tool.up(h.ctx, pt(5, 1, { shift: true }));
    expect(toRows(h.cel())).toEqual(['######..', '........', '........']);
  });

  it('Shift 직선은 세로에 가까우면 세로선, 45도에 가까우면 대각선(한 변 max(|dx|,|dy|))으로 맞춘다', () => {
    const v = harness(4, 6);
    const lineV = createLineTool();
    lineV.down(v.ctx, pt(1, 0, { shift: true }));
    lineV.up(v.ctx, pt(2, 5, { shift: true }));
    expect(toRows(v.cel())).toEqual(['.#..', '.#..', '.#..', '.#..', '.#..', '.#..']);

    const d = harness(6, 6);
    const lineD = createLineTool();
    // (4,3)은 약 36.9도라 45도 쪽이 가깝다 → 끝점 (4,4)
    lineD.down(d.ctx, pt(0, 0, { shift: true }));
    lineD.up(d.ctx, pt(4, 3, { shift: true }));
    expect(toRows(d.cel())).toEqual(['#.....', '.#....', '..#...', '...#..', '....#.', '......']);

    const n = harness(6, 6);
    const lineN = createLineTool();
    // 왼쪽 위로 (−4,−1)은 가로에 가깝다 → 끝점 (1,5)
    lineN.down(n.ctx, pt(5, 5, { shift: true }));
    lineN.up(n.ctx, pt(1, 4, { shift: true }));
    expect(toRows(n.cel())).toEqual(['......', '......', '......', '......', '......', '.#####']);
  });

  it('Shift를 끌기 도중에 떼면 마지막 입력 기준으로 고정 없이 다시 그린다', () => {
    const h = harness(6, 3);
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(5, 1, { shift: true }));
    expect(toRows(h.cel())).toEqual(['######', '......', '......']);
    // 같은 화소에서 Shift만 바뀌어도 다시 그린다
    tool.up(h.ctx, pt(5, 1, { shift: false }));
    expect(toRows(h.cel())).toEqual(['###...', '...###', '......']);
  });

  it('button 2로 끌면 secondary 색으로 칠한다', () => {
    const h = harness(4, 1);
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0, { button: 2 }));
    tool.up(h.ctx, pt(2, 0, { button: 2 }));
    expect(toRows(h.cel())).toEqual(['sss.']);
  });

  it('1×1 문서에서 캔버스 밖까지 끈 직선은 (0,0) 한 화소만 칠하고 예외가 없다', () => {
    const h = harness(1, 1);
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(-3, 7));
    tool.up(h.ctx, pt(3, 3));
    expect(toRows(h.cel())).toEqual(['#']);
    expect(h.history.undoDepth()).toBe(1);
  });

  it('브러시 크기 2로 그은 직선은 각 점의 2×2 칸을 칠한다', () => {
    const h = harness(6, 4);
    h.setOptions({ brushSize: 2 });
    const tool = createLineTool();
    tool.down(h.ctx, pt(1, 1));
    tool.up(h.ctx, pt(3, 1));
    expect(toRows(h.cel())).toEqual(['......', '.####.', '.####.', '......']);
  });

  it('선택 영역이 있으면 그 안에만 칠한다', () => {
    const h = harness(5, 3);
    h.setSelection({ x: 1, y: 0, w: 2, h: 3 });
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 1));
    tool.up(h.ctx, pt(4, 1));
    expect(toRows(h.cel())).toEqual(['.....', '.##..', '.....']);
  });
});

describe('사각형 도구', () => {
  it('사각형: (1,1)→(4,3) 끌기는 테두리 10화소를 칠하고 내부 (2,2),(3,2)는 투명이다. shapeFilled면 12화소다', () => {
    const h = harness(6, 5);
    const tool = createRectTool();
    tool.down(h.ctx, pt(1, 1));
    tool.move(h.ctx, pt(5, 4));
    tool.move(h.ctx, pt(4, 3));
    tool.up(h.ctx, pt(4, 3));
    expect(toRows(h.cel())).toEqual(['......', '.####.', '.#..#.', '.####.', '......']);
    expect(countPainted(h.cel())).toBe(10);
    expect(bufferApi.get(h.cel(), 2, 2)).toEqual(TRANSPARENT);
    expect(bufferApi.get(h.cel(), 3, 2)).toEqual(TRANSPARENT);

    const f = harness(6, 5);
    f.setOptions({ shapeFilled: true });
    const filled = createRectTool();
    filled.down(f.ctx, pt(1, 1));
    filled.up(f.ctx, pt(4, 3));
    expect(toRows(f.cel())).toEqual(['......', '.####.', '.####.', '.####.', '......']);
    expect(countPainted(f.cel())).toBe(12);
  });

  it('대칭을 켠 8×8 문서에서 (0,0)→(1,1) 사각형은 (6,0)~(7,1)에도 칠해진다', () => {
    const h = harness(8, 8);
    h.setOptions({ symmetry: true, symmetryAxis2: null });
    const tool = createRectTool();
    tool.down(h.ctx, pt(0, 0));
    tool.up(h.ctx, pt(1, 1));
    expect(toRows(h.cel())).toEqual([
      '##....##',
      '##....##',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
    expect(h.history.undoDepth()).toBe(1);
  });

  it('캔버스 경계를 넘는 사각형은 캔버스 안 부분만 칠한다', () => {
    const h = harness(4, 4);
    const tool = createRectTool();
    tool.down(h.ctx, pt(-2, -2));
    tool.up(h.ctx, pt(2, 2));
    expect(toRows(h.cel())).toEqual(['..#.', '..#.', '###.', '....']);
  });

  it('Shift 사각형은 정사각형으로 고정한다', () => {
    const h = harness(5, 5);
    const tool = createRectTool();
    tool.down(h.ctx, pt(0, 0, { shift: true }));
    tool.up(h.ctx, pt(3, 1, { shift: true }));
    expect(toRows(h.cel())).toEqual(['####.', '#..#.', '#..#.', '####.', '.....']);
  });
});

describe('타원 도구', () => {
  it('타원: Shift를 누른 채 (0,0)→(4,2)로 끌면 5×5 상자의 타원이 되고 결과가 좌우·상하 대칭이다', () => {
    const h = harness(6, 6);
    const tool = createEllipseTool();
    tool.down(h.ctx, pt(0, 0, { shift: true }));
    tool.move(h.ctx, pt(4, 2, { shift: true }));
    tool.up(h.ctx, pt(4, 2, { shift: true }));
    expect(toRows(h.cel())).toEqual(['.###..', '#...#.', '#...#.', '#...#.', '.###..', '......']);
    const rows = toRows(h.cel());
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        expect(rows[y][x]).toBe(rows[y][4 - x]);
        expect(rows[y][x]).toBe(rows[4 - y][x]);
      }
    }
  });

  it('shapeFilled 타원은 테두리와 내부를 함께 칠한다', () => {
    const h = harness(5, 5);
    h.setOptions({ shapeFilled: true });
    const tool = createEllipseTool();
    tool.down(h.ctx, pt(4, 4));
    tool.up(h.ctx, pt(0, 0));
    expect(toRows(h.cel())).toEqual(['.###.', '#####', '#####', '#####', '.###.']);
  });
});

describe('도형 끌기와 실행 취소', () => {
  it('도형 끌기 하나는 undoDepth를 1 늘리고 undo 한 번으로 셀이 끌기 전 사본과 같아진다', () => {
    const rows = ['o.....', '......', '..o...', '......', '.....o'];
    for (const make of [createLineTool, createRectTool, createEllipseTool]) {
      const h = harness(6, 5, rows);
      const before = bufferApi.clone(h.cel());
      const tool = make();
      tool.down(h.ctx, pt(0, 0));
      tool.move(h.ctx, pt(2, 2));
      tool.move(h.ctx, pt(5, 1));
      tool.move(h.ctx, pt(4, 4));
      tool.up(h.ctx, pt(5, 4));
      expect(h.history.undoDepth()).toBe(1);
      expect(bufferApi.equals(h.cel(), before)).toBe(false);
      expect(h.history.undo()).toBe(true);
      expect(bufferApi.equals(h.cel(), before)).toBe(true);
    }
  });

  it('도형·이동 도중 cancel하면 셀이 시작 전 사본과 같고 undoDepth가 그대로다(도형)', () => {
    const rows = ['o...', '.o..', '....'];
    for (const make of [createLineTool, createRectTool, createEllipseTool]) {
      const h = harness(4, 3, rows);
      // 앞서 기록이 하나 있는 상태에서 시작한다
      const first = make();
      first.down(h.ctx, pt(3, 2));
      first.up(h.ctx, pt(3, 2));
      expect(h.history.undoDepth()).toBe(1);
      const before = bufferApi.clone(h.cel());
      const tool = make();
      tool.down(h.ctx, pt(0, 0));
      tool.move(h.ctx, pt(3, 2));
      expect(bufferApi.equals(h.cel(), before)).toBe(false);
      const invalidated = h.invalidations;
      tool.cancel(h.ctx);
      expect(bufferApi.equals(h.cel(), before)).toBe(true);
      expect(h.history.undoDepth()).toBe(1);
      expect(tool.isBusy()).toBe(false);
      expect(h.invalidations).toBeGreaterThan(invalidated);
      // cancel 뒤의 up은 무시된다
      tool.up(h.ctx, pt(3, 2));
      expect(bufferApi.equals(h.cel(), before)).toBe(true);
      expect(h.history.undoDepth()).toBe(1);
    }
  });

  it('끌기 도중 history.undo()로 트랜잭션이 밖에서 취소되면 이후 move·up이 예외 없이 무시된다', () => {
    const h = harness(5, 5);
    const before = bufferApi.clone(h.cel());
    const tool = createRectTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(3, 3));
    expect(h.history.undo()).toBe(false);
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(() => tool.move(h.ctx, pt(4, 4))).not.toThrow();
    expect(() => tool.up(h.ctx, pt(4, 4))).not.toThrow();
    expect(bufferApi.equals(h.cel(), before)).toBe(true);
    expect(h.history.undoDepth()).toBe(0);
    expect(tool.isBusy()).toBe(false);
  });

  it('활성 레이어가 숨김이면 도형 down이 셀을 바꾸지 않고 level warn인 notice.show를 dispatch한다', () => {
    const h = harness(4, 4);
    const layer = documentApi.findLayer(h.doc, 'l1');
    if (layer === undefined) throw new Error('레이어 l1이 없다');
    layer.visible = false;
    const tool = createLineTool();
    tool.down(h.ctx, pt(0, 0));
    tool.move(h.ctx, pt(3, 3));
    tool.up(h.ctx, pt(3, 3));
    expect(toRows(h.cel())).toEqual(blank(4, 4));
    expect(h.history.undoDepth()).toBe(0);
    expect(h.history.activeTransaction()).toBeNull();
    expect(h.actions).toEqual([{ type: 'notice.show', level: 'warn', text: '숨긴 레이어에는 그릴 수 없습니다' }]);
  });

  it('끄는 동안 isBusy가 true이고 화소를 바꿀 때 invalidate를 부른다', () => {
    const h = harness(4, 4);
    const tool = createLineTool();
    expect(tool.isBusy()).toBe(false);
    tool.down(h.ctx, pt(0, 0));
    expect(tool.isBusy()).toBe(true);
    const n = h.invalidations;
    tool.move(h.ctx, pt(3, 0));
    expect(h.invalidations).toBe(n + 1);
    tool.up(h.ctx, pt(3, 0));
    expect(tool.isBusy()).toBe(false);
  });
});

describe('도구 객체', () => {
  it('팩토리는 id가 line·rect·ellipse인 새 도구를 만든다', () => {
    expect(createLineTool().id).toBe('line');
    expect(createRectTool().id).toBe('rect');
    expect(createEllipseTool().id).toBe('ellipse');
    expect(createLineTool()).not.toBe(createLineTool());
  });

  it('footprint는 브러시 칸과 대칭 칸이고, 축 위에서 겹치는 칸은 한 번만 넣는다', () => {
    const h = harness(8, 8);
    h.setOptions({ brushSize: 2 });
    const tool = createRectTool();
    expect(tool.footprint(h.ctx.getState(), { x: 3, y: 3 })).toEqual([
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ]);
    h.setOptions({ brushSize: 1, symmetry: true });
    expect(tool.footprint(h.ctx.getState(), { x: 1, y: 1 })).toEqual([
      { x: 1, y: 1 },
      { x: 6, y: 1 },
    ]);
    // symmetryAxis2 6이면 x=3이 축 위다
    h.setOptions({ symmetryAxis2: 6 });
    expect(tool.footprint(h.ctx.getState(), { x: 3, y: 0 })).toEqual([{ x: 3, y: 0 }]);
  });
});
