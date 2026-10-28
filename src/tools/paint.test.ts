import { describe, expect, it } from 'vitest';
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import { historyApi } from '../core/history';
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
import type {
  CoreAction,
  EditorState,
  History,
  PixelBuffer,
  PixelDocument,
  Point,
  RGBA,
  ToolOptions,
} from '../core/types';
import { createFillTool } from './bucket';
import { createEyedropperTool } from './eyedropper';
import { createEraserTool, createPenTool } from './pen';
import type { PointerInput, Tool, ToolContext } from './types';

// ASCII 격자 도우미: 문자마다 범례 색을 정해 셀을 채우고, 결과 셀을 다시 문자열 행으로 바꿔 비교한다.
// 기대 격자는 손으로 적는다(구현과 같은 계산으로 만들지 않는다).
const C: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 }; // 시안
const Y: RGBA = { r: 0xf8, g: 0xd8, b: 0x08, a: 255 }; // 노랑
const LEGEND: Readonly<Record<string, RGBA>> = {
  '.': TRANSPARENT,
  '#': DEFAULT_PRIMARY,
  o: DEFAULT_SECONDARY,
  c: C,
  y: Y,
};
const HIDDEN_NOTICE: CoreAction = { type: 'notice.show', level: 'warn', text: '숨긴 레이어에는 그릴 수 없습니다' };

/** 테스트 준비용: 셀에 격자를 직접 적는다(히스토리를 거치지 않는 초기 상태) */
function paintRows(buf: PixelBuffer, rows: readonly string[]): void {
  if (rows.length !== buf.height) throw new Error(`행 수 ${rows.length}가 높이 ${buf.height}와 다르다`);
  rows.forEach((row, y) => {
    if (row.length !== buf.width) throw new Error(`행 ${y}의 길이가 ${buf.width}가 아니다`);
    for (let x = 0; x < buf.width; x++) {
      const c = LEGEND[row[x]];
      if (c === undefined) throw new Error(`범례에 없는 문자 '${row[x]}'`);
      bufferApi.set(buf, x, y, c);
    }
  });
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

/** 알파가 0보다 큰 화소 좌표 'x,y'(행 우선 순서) */
function paintedPoints(buf: PixelBuffer): string[] {
  const out: string[] = [];
  for (let y = 0; y < buf.height; y++) {
    for (let x = 0; x < buf.width; x++) {
      if (bufferApi.get(buf, x, y).a > 0) out.push(`${x},${y}`);
    }
  }
  return out;
}

function keysOf(points: readonly Point[]): string[] {
  return points.map((p) => `${p.x},${p.y}`).sort();
}

function initialState(doc: PixelDocument): EditorState {
  return {
    doc,
    tool: 'pen',
    toolOptions: DEFAULT_TOOL_OPTIONS,
    primary: DEFAULT_PRIMARY,
    secondary: DEFAULT_SECONDARY,
    activeLayerId: doc.layers[doc.layers.length - 1].id,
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
}

interface Rig {
  readonly doc: PixelDocument;
  readonly history: History;
  readonly ctx: ToolContext;
  /** dispatch로 받은 액션 */
  readonly actions: CoreAction[];
  invalidations(): number;
  state(): EditorState;
  patch(p: Partial<EditorState>): void;
  options(p: Partial<ToolOptions>): void;
  /** 레이어 인덱스(0이 맨 아래)×프레임 인덱스의 실제 셀 */
  cel(layerIndex?: number, frameIndex?: number): PixelBuffer;
  /** 위에 레이어를 더하고 첫 프레임 셀을 rows로 채운다. 활성 레이어는 바꾸지 않는다 */
  addLayer(rows: readonly string[]): void;
  /** 모든 레이어에 투명 셀을 가진 프레임을 끝에 더한다 */
  addFrame(): void;
}

/**
 * 도구 테스트용 문맥: 실제 문서·히스토리, 받은 액션을 기록하는 dispatch, DEFAULT_* 상수로 채운 상태.
 * 저장소·액션 구현(store.ts, actions.ts)은 쓰지 않는다. 도구 동작만 검사하기 위해서다
 */
function makeRig(rows: readonly string[]): Rig {
  const doc = documentApi.create({ width: rows[0].length, height: rows.length });
  paintRows(documentApi.celAt(doc, 0, 0), rows);
  const history = historyApi.create(doc);
  const actions: CoreAction[] = [];
  let invalidations = 0;
  let state = initialState(doc);
  const ctx: ToolContext = {
    getState: () => state,
    history,
    dispatch(action) {
      actions.push(action);
      return { ok: true };
    },
    invalidate() {
      invalidations++;
    },
  };
  return {
    doc,
    history,
    ctx,
    actions,
    invalidations: () => invalidations,
    state: () => state,
    patch(p) {
      state = { ...state, ...p };
    },
    options(p) {
      state = { ...state, toolOptions: { ...state.toolOptions, ...p } };
    },
    cel: (layerIndex = 0, frameIndex = 0) => documentApi.celAt(doc, layerIndex, frameIndex),
    addLayer(layerRows) {
      const layer = documentApi.makeLayer(doc, `레이어 ${doc.layers.length + 1}`);
      doc.layers.push(layer);
      paintRows(documentApi.getCel(doc, layer.id, doc.frames[0].id), layerRows);
    },
    addFrame() {
      const id = documentApi.uniqueId(doc, 'f');
      doc.frames.push({ id, duration: 100 });
      for (const layer of doc.layers) layer.cels.set(id, bufferApi.create(doc.width, doc.height));
    },
  };
}

const at = (x: number, y: number, button: 0 | 2 = 0): PointerInput => ({
  x,
  y,
  button,
  shift: false,
  ctrl: false,
  alt: false,
});

/** down(첫 점) → move(나머지 점을 차례로) → up(마지막 점). 점이 하나면 down·up만 */
function drag(tool: Tool, ctx: ToolContext, points: readonly (readonly [number, number])[], button: 0 | 2 = 0): void {
  const first = points[0];
  tool.down(ctx, at(first[0], first[1], button));
  for (const [x, y] of points.slice(1)) tool.move(ctx, at(x, y, button));
  const last = points[points.length - 1];
  tool.up(ctx, at(last[0], last[1], button));
}

describe('도구 기본 정보', () => {
  it('팩토리가 만든 도구의 id가 등록 이름과 같고 cursor가 비어 있지 않다', () => {
    const tools = [createPenTool(), createEraserTool(), createFillTool(), createEyedropperTool()];
    expect(tools.map((t) => t.id)).toEqual(['pen', 'eraser', 'fill', 'eyedropper']);
    for (const t of tools) expect(t.cursor).not.toBe('');
  });

  it('팩토리는 부를 때마다 상태를 따로 가진 새 도구를 만든다', () => {
    const r = makeRig(['....']);
    const a = createPenTool();
    const b = createPenTool();
    expect(a).not.toBe(b);
    a.down(r.ctx, at(0, 0));
    expect(a.isBusy()).toBe(true);
    expect(b.isBusy()).toBe(false);
    a.up(r.ctx, at(0, 0));
  });
});

describe('펜', () => {
  it('브러시 1·픽셀 퍼펙트 끔: down(1,1)→move(4,1)→up(4,1)이면 (1,1)~(4,1)이 primary가 되고 undoDepth가 1이며, undo 한 번으로 셀이 획 전 사본과 같아진다', () => {
    const r = makeRig(['c.....', '......', '.....c']);
    r.options({ brushSize: 1, pixelPerfect: false });
    const before = bufferApi.clone(r.cel());
    const pen = createPenTool();
    pen.down(r.ctx, at(1, 1));
    pen.move(r.ctx, at(4, 1));
    pen.up(r.ctx, at(4, 1));
    expect(toRows(r.cel())).toEqual(['c.....', '.####.', '.....c']);
    expect(r.history.undoDepth()).toBe(1);
    expect(r.history.undo()).toBe(true);
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
    expect(toRows(r.cel())).toEqual(['c.....', '......', '.....c']);
  });

  it('픽셀 퍼펙트 켬: down(0,0)→move(1,0)→move(1,1)→move(2,1)→move(2,2)→up(2,2)이면 칠해진 화소는 (0,0),(1,1),(2,2) 세 개이고 셀 알파는 0 또는 255만 있다', () => {
    const r = makeRig(['....', '....', '....', '....']);
    r.options({ brushSize: 1, pixelPerfect: true });
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    pen.move(r.ctx, at(1, 0));
    pen.move(r.ctx, at(1, 1));
    pen.move(r.ctx, at(2, 1));
    pen.move(r.ctx, at(2, 2));
    pen.up(r.ctx, at(2, 2));
    expect(toRows(r.cel())).toEqual(['#...', '.#..', '..#.', '....']);
    expect(paintedPoints(r.cel())).toEqual(['0,0', '1,1', '2,2']);
    const alphas = new Set<number>();
    const d = r.cel().data;
    for (let i = 3; i < d.length; i += 4) alphas.add(d[i]);
    expect([...alphas].sort((a, b) => a - b)).toEqual([0, 255]);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('픽셀 퍼펙트를 끄면 같은 계단 획의 L자 모서리 화소가 남는다(대조)', () => {
    const r = makeRig(['....', '....', '....', '....']);
    r.options({ pixelPerfect: false });
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [1, 0],
      [1, 1],
      [2, 1],
      [2, 2],
    ]);
    expect(toRows(r.cel())).toEqual(['##..', '.##.', '..#.', '....']);
  });

  it('픽셀 퍼펙트는 브러시 1에서만 적용한다: 브러시 2의 L자 획은 모든 스탬프가 남는다', () => {
    const r = makeRig(['....', '....', '....', '....']);
    r.options({ brushSize: 2, pixelPerfect: true });
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(toRows(r.cel())).toEqual(['###.', '###.', '.##.', '....']);
  });

  it('픽셀 퍼펙트가 되돌린 모서리 화소는 획 전 색으로 돌아간다(투명이 아니라 원래 색)', () => {
    const r = makeRig(['cc..', 'cc..', '....']);
    r.options({ pixelPerfect: true });
    r.patch({ primary: Y });
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(toRows(r.cel())).toEqual(['yc..', 'cy..', '....']);
  });

  it('대칭(symmetry true, symmetryAxis2 null)과 픽셀 퍼펙트(브러시 1)를 켠 8×4 문서에서 down(3,0)→move(4,0)→move(4,1)→up(4,1)이면 칠해진 화소가 (3,0),(4,0),(3,1),(4,1) 네 개이고 undoDepth가 1이다', () => {
    const r = makeRig(['........', '........', '........', '........']);
    r.options({ symmetry: true, symmetryAxis2: null, pixelPerfect: true, brushSize: 1 });
    const pen = createPenTool();
    pen.down(r.ctx, at(3, 0));
    pen.move(r.ctx, at(4, 0));
    pen.move(r.ctx, at(4, 1));
    pen.up(r.ctx, at(4, 1));
    expect(toRows(r.cel())).toEqual(['...##...', '...##...', '........', '........']);
    expect(paintedPoints(r.cel())).toEqual(['3,0', '4,0', '3,1', '4,1']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('대칭과 픽셀 퍼펙트를 켠 32×32 문서에서 가운데 축을 건너는 down(15,5)→move(16,5)→move(16,6)→up(16,6)이면 칠해진 화소가 (15,5),(16,5),(15,6),(16,6) 네 개다', () => {
    const r = makeRig(Array.from({ length: 32 }, () => '.'.repeat(32)));
    r.options({ symmetry: true, symmetryAxis2: null, pixelPerfect: true, brushSize: 1 });
    const pen = createPenTool();
    pen.down(r.ctx, at(15, 5));
    pen.move(r.ctx, at(16, 5));
    pen.move(r.ctx, at(16, 6));
    pen.up(r.ctx, at(16, 6));
    expect(paintedPoints(r.cel())).toEqual(['15,5', '16,5', '15,6', '16,6']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('중간 이벤트 없이 down(0,0)→move(10,0)→up(10,0)이면 (0,0)~(10,0) 11화소가 끊김 없이 칠해진다', () => {
    const r = makeRig(['............', '............']);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    pen.move(r.ctx, at(10, 0));
    pen.up(r.ctx, at(10, 0));
    expect(toRows(r.cel())).toEqual(['###########.', '............']);
    expect(paintedPoints(r.cel())).toHaveLength(11);
  });

  it('대각선으로 화소를 건너뛴 이동도 직선으로 잇는다: down(0,0)→move(4,2)', () => {
    const r = makeRig(['.....', '.....', '.....']);
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [4, 2],
    ]);
    expect(toRows(r.cel())).toEqual(['#....', '.##..', '...##']);
  });

  it('up 좌표가 마지막 move와 다르면 up 좌표까지 잇고 확정한다', () => {
    const r = makeRig(['......']);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    pen.move(r.ctx, at(2, 0));
    pen.up(r.ctx, at(5, 0));
    expect(toRows(r.cel())).toEqual(['######']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('button 2로 그리면 secondary 색이 칠해진다', () => {
    const r = makeRig(['.....', '.....', '.....']);
    drag(
      createPenTool(),
      r.ctx,
      [
        [1, 1],
        [3, 1],
      ],
      2,
    );
    expect(toRows(r.cel())).toEqual(['.....', '.ooo.', '.....']);
  });

  it('브러시 3으로 (5,5)를 찍으면 (4,4)~(6,6) 9화소가 칠해진다', () => {
    const r = makeRig(Array.from({ length: 8 }, () => '........'));
    r.options({ brushSize: 3 });
    drag(createPenTool(), r.ctx, [[5, 5]]);
    expect(toRows(r.cel())).toEqual([
      '........',
      '........',
      '........',
      '........',
      '....###.',
      '....###.',
      '....###.',
      '........',
    ]);
    expect(paintedPoints(r.cel())).toHaveLength(9);
  });

  it('짝수 브러시의 기준 화소는 가운데 네 칸 중 왼쪽 위다: 브러시 2·(1,1), 브러시 4·(2,2)', () => {
    const r2 = makeRig(['.....', '.....', '.....', '.....', '.....']);
    r2.options({ brushSize: 2 });
    drag(createPenTool(), r2.ctx, [[1, 1]]);
    expect(toRows(r2.cel())).toEqual(['.....', '.##..', '.##..', '.....', '.....']);

    const r4 = makeRig(['......', '......', '......', '......', '......', '......']);
    r4.options({ brushSize: 4 });
    drag(createPenTool(), r4.ctx, [[2, 2]]);
    expect(toRows(r4.cel())).toEqual(['......', '.####.', '.####.', '.####.', '.####.', '......']);
  });

  it('캔버스 경계: 브러시 3으로 (0,0)을 찍으면 캔버스 안 부분만 칠해진다', () => {
    const r = makeRig(['....', '....', '....', '....']);
    r.options({ brushSize: 3 });
    drag(createPenTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['##..', '##..', '....', '....']);
  });

  it('캔버스 경계: 캔버스 밖 (-2,1)에서 시작해 (2,1)까지 그으면 캔버스 안 화소만 칠해진다', () => {
    const r = makeRig(['....', '....', '....']);
    drag(createPenTool(), r.ctx, [
      [-2, 1],
      [2, 1],
    ]);
    expect(toRows(r.cel())).toEqual(['....', '###.', '....']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('캔버스 밖에서만 움직인 획은 기록을 남기지 않는다', () => {
    const r = makeRig(['....', '....']);
    drag(createPenTool(), r.ctx, [
      [-3, -1],
      [6, -1],
    ]);
    expect(toRows(r.cel())).toEqual(['....', '....']);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('1×1 문서: 대칭을 켜고 (0,0)을 찍으면 한 화소가 칠해지고 undo로 되돌아온다', () => {
    const r = makeRig(['.']);
    r.options({ symmetry: true });
    drag(createPenTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['#']);
    expect(r.history.undoDepth()).toBe(1);
    r.history.undo();
    expect(toRows(r.cel())).toEqual(['.']);
  });

  it('8×8 문서에서 대칭을 켜고(symmetryAxis2 null) (1,1)을 찍으면 (6,1)도 칠해진다', () => {
    const r = makeRig(Array.from({ length: 8 }, () => '........'));
    r.options({ symmetry: true, symmetryAxis2: null });
    drag(createPenTool(), r.ctx, [[1, 1]]);
    expect(toRows(r.cel())).toEqual([
      '........',
      '.#....#.',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ]);
  });

  it('symmetryAxis2가 숫자면 그 값을 축으로 쓴다: 축 5에서 (1,0)의 대칭은 (4,0)', () => {
    const r = makeRig(['........', '........']);
    r.options({ symmetry: true, symmetryAxis2: 5 });
    drag(createPenTool(), r.ctx, [[1, 0]]);
    expect(toRows(r.cel())).toEqual(['.#..#...', '........']);
  });

  it('대칭 획은 원본과 대칭 화소가 한 획이라 undo 한 번으로 함께 되돌아간다', () => {
    const r = makeRig(['........', '........']);
    r.options({ symmetry: true, pixelPerfect: false });
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [2, 1],
    ]);
    // Bresenham (0,0)→(2,1) = (0,0),(1,1),(2,1). 축 7의 대칭 = (7,0),(6,1),(5,1)
    expect(toRows(r.cel())).toEqual(['#......#', '.##..##.']);
    expect(r.history.undoDepth()).toBe(1);
    r.history.undo();
    expect(toRows(r.cel())).toEqual(['........', '........']);
  });

  it('selection {x:0,y:0,w:4,h:4}에서 (2,2)→(6,2) 획은 x 2~3만 칠한다', () => {
    const r = makeRig(['........', '........', '........', '........', '........']);
    r.patch({ selection: { x: 0, y: 0, w: 4, h: 4 } });
    drag(createPenTool(), r.ctx, [
      [2, 2],
      [6, 2],
    ]);
    expect(toRows(r.cel())).toEqual(['........', '........', '..##....', '........', '........']);
  });

  it('도구 옵션·색·선택 영역은 down에서 정하고, 획 도중 상태가 바뀌어도 그 획에는 적용하지 않는다', () => {
    const r = makeRig(['........', '........', '........']);
    r.options({ brushSize: 1, symmetry: false, pixelPerfect: false });
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    r.options({ brushSize: 3, symmetry: true });
    r.patch({ primary: C, selection: { x: 0, y: 0, w: 1, h: 1 } });
    pen.move(r.ctx, at(3, 0));
    pen.up(r.ctx, at(3, 0));
    expect(toRows(r.cel())).toEqual(['####....', '........', '........']);
  });

  it('활성 레이어×활성 프레임 셀만 고친다', () => {
    const r = makeRig(['...']);
    r.addLayer(['...']);
    r.addFrame();
    // 아래 레이어(l1)의 두 번째 프레임에 그린다
    r.patch({ activeLayerId: r.doc.layers[0].id, activeFrame: 1 });
    drag(createPenTool(), r.ctx, [
      [0, 0],
      [2, 0],
    ]);
    expect(toRows(r.cel(0, 1))).toEqual(['###']);
    expect(toRows(r.cel(0, 0))).toEqual(['...']);
    expect(toRows(r.cel(1, 0))).toEqual(['...']);
    expect(toRows(r.cel(1, 1))).toEqual(['...']);
  });

  it('획 하나는 트랜잭션 하나다: 획 동안 활성 트랜잭션 이름이 펜이고, 두 획이면 undoDepth가 2다', () => {
    const r = makeRig(['....', '....']);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    expect(r.history.activeTransaction()?.label).toBe('펜');
    pen.move(r.ctx, at(3, 0));
    pen.up(r.ctx, at(3, 0));
    expect(r.history.activeTransaction()).toBeNull();
    drag(pen, r.ctx, [
      [0, 1],
      [3, 1],
    ]);
    expect(r.history.undoDepth()).toBe(2);
    r.history.undo();
    expect(toRows(r.cel())).toEqual(['####', '....']);
    r.history.undo();
    expect(toRows(r.cel())).toEqual(['....', '....']);
  });

  it('획 도중 화소를 바꾸면 ctx.invalidate()를 부르고, 바꾼 화소가 없는 이동에서는 부르지 않는다', () => {
    const r = makeRig(['....']);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    expect(r.invalidations()).toBe(1);
    // 획 도중에도 실제 셀이 바뀌어 있다(진행 중 화면 갱신용)
    expect(toRows(r.cel())).toEqual(['#...']);
    pen.move(r.ctx, at(2, 0));
    expect(r.invalidations()).toBe(2);
    // 같은 화소로 이동: 새로 칠할 점이 없다
    pen.move(r.ctx, at(2, 0));
    expect(r.invalidations()).toBe(2);
    pen.up(r.ctx, at(2, 0));
    expect(toRows(r.cel())).toEqual(['###.']);
  });

  it('isBusy는 down 뒤 true, up 뒤 false다', () => {
    const r = makeRig(['....']);
    const pen = createPenTool();
    expect(pen.isBusy()).toBe(false);
    pen.down(r.ctx, at(0, 0));
    expect(pen.isBusy()).toBe(true);
    pen.up(r.ctx, at(1, 0));
    expect(pen.isBusy()).toBe(false);
  });

  it('획 도중 cancel하면 셀이 획 전 사본과 같고 undoDepth가 늘지 않는다', () => {
    const r = makeRig(['..c..', '.....', 'c...c']);
    const before = bufferApi.clone(r.cel());
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 1));
    pen.move(r.ctx, at(4, 1));
    expect(toRows(r.cel())).toEqual(['..c..', '#####', 'c...c']);
    const calls = r.invalidations();
    pen.cancel(r.ctx);
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
    expect(r.history.undoDepth()).toBe(0);
    expect(r.history.activeTransaction()).toBeNull();
    expect(pen.isBusy()).toBe(false);
    // 되돌린 셀을 다시 그리게 한다
    expect(r.invalidations()).toBe(calls + 1);
    // cancel 뒤에 온 up은 무시한다
    pen.up(r.ctx, at(4, 1));
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('획 도중 ctx.history.undo()로 트랜잭션이 밖에서 취소되면 이후 move·up이 예외 없이 무시된다', () => {
    const r = makeRig(['.....', '.....', '.....']);
    const pen = createPenTool();
    // 앞 획 A를 확정해 둔다
    drag(pen, r.ctx, [
      [0, 0],
      [4, 0],
    ]);
    expect(r.history.undoDepth()).toBe(1);
    // 획 B 도중 실행 취소: B는 취소되고 A가 되돌아간다
    pen.down(r.ctx, at(0, 2));
    pen.move(r.ctx, at(4, 2));
    expect(r.history.undo()).toBe(true);
    expect(pen.isBusy()).toBe(false);
    expect(() => {
      pen.move(r.ctx, at(2, 1));
      pen.up(r.ctx, at(3, 1));
    }).not.toThrow();
    expect(toRows(r.cel())).toEqual(['.....', '.....', '.....']);
    expect(r.history.undoDepth()).toBe(0);
    expect(r.history.redoDepth()).toBe(1);
    // 그 뒤 새 획은 정상으로 그려진다
    drag(pen, r.ctx, [[2, 1]]);
    expect(toRows(r.cel())).toEqual(['.....', '..#..', '.....']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('획 도중 다른 트랜잭션이 시작되어(기록 없는 undo 포함) 내 트랜잭션이 끝나면 이후 이벤트를 무시한다', () => {
    const r = makeRig(['....']);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    // 기록이 없어도 활성 트랜잭션은 취소된다
    expect(r.history.undo()).toBe(false);
    pen.move(r.ctx, at(3, 0));
    pen.up(r.ctx, at(3, 0));
    expect(toRows(r.cel())).toEqual(['....']);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('획 도중 문서가 바뀌면(ctx.history가 다른 객체) 이후 move·up이 새 문서를 고치지 않는다', () => {
    const docA = documentApi.create({ width: 4, height: 1 });
    const docB = documentApi.create({ width: 4, height: 1 });
    const historyA = historyApi.create(docA);
    const historyB = historyApi.create(docB);
    let history = historyA;
    let state = initialState(docA);
    const ctx: ToolContext = {
      getState: () => state,
      get history() {
        return history;
      },
      dispatch: () => ({ ok: true }),
      invalidate: () => undefined,
    };
    const pen = createPenTool();
    pen.down(ctx, at(0, 0));
    history = historyB;
    state = initialState(docB);
    pen.move(ctx, at(3, 0));
    pen.up(ctx, at(3, 0));
    expect(toRows(documentApi.celAt(docB, 0, 0))).toEqual(['....']);
    expect(historyB.undoDepth()).toBe(0);
    // 옛 문서의 획은 기록 없이 취소된다
    expect(toRows(documentApi.celAt(docA, 0, 0))).toEqual(['....']);
    expect(historyA.undoDepth()).toBe(0);
    expect(historyA.activeTransaction()).toBeNull();
    expect(pen.isBusy()).toBe(false);
  });

  it('활성 레이어가 숨김이면 펜 down이 셀을 바꾸지 않고 level warn인 notice.show를 dispatch한다', () => {
    const r = makeRig(['....', '....']);
    r.doc.layers[0].visible = false;
    const pen = createPenTool();
    pen.down(r.ctx, at(1, 0));
    expect(r.actions).toEqual([HIDDEN_NOTICE]);
    expect(r.history.activeTransaction()).toBeNull();
    pen.move(r.ctx, at(3, 0));
    pen.up(r.ctx, at(3, 0));
    expect(toRows(r.cel())).toEqual(['....', '....']);
    expect(r.history.undoDepth()).toBe(0);
    expect(r.invalidations()).toBe(0);
    // 경고는 누를 때 한 번만 보낸다
    expect(r.actions).toEqual([HIDDEN_NOTICE]);
    expect(pen.isBusy()).toBe(false);
  });

  it('다른 레이어가 숨김이어도 보이는 활성 레이어에는 그린다', () => {
    const r = makeRig(['...']);
    r.addLayer(['...']);
    r.doc.layers[0].visible = false;
    r.patch({ activeLayerId: r.doc.layers[1].id });
    drag(createPenTool(), r.ctx, [[1, 0]]);
    expect(toRows(r.cel(1, 0))).toEqual(['.#.']);
    expect(r.actions).toEqual([]);
  });
});

describe('지우개', () => {
  it('지우개 획은 칠한 화소를 투명으로 만들고 undo 한 번으로 되돌아온다', () => {
    const r = makeRig(['cccccc', 'cccccc', '......']);
    const before = bufferApi.clone(r.cel());
    const eraser = createEraserTool();
    eraser.down(r.ctx, at(1, 0));
    expect(r.history.activeTransaction()?.label).toBe('지우개');
    eraser.move(r.ctx, at(4, 0));
    eraser.up(r.ctx, at(4, 0));
    expect(toRows(r.cel())).toEqual(['c....c', 'cccccc', '......']);
    expect(r.history.undoDepth()).toBe(1);
    r.history.undo();
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
  });

  it('지우개는 버튼과 관계없이 투명으로 만든다(button 2)', () => {
    const r = makeRig(['cccc']);
    drag(
      createEraserTool(),
      r.ctx,
      [
        [0, 0],
        [1, 0],
      ],
      2,
    );
    expect(toRows(r.cel())).toEqual(['..cc']);
  });

  it('지우개도 픽셀 퍼펙트로 L자 모서리를 남기지 않고, 되돌린 모서리는 원래 색이다', () => {
    const r = makeRig(['cc', 'cc']);
    r.options({ pixelPerfect: true, brushSize: 1 });
    drag(createEraserTool(), r.ctx, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(toRows(r.cel())).toEqual(['.c', 'c.']);
  });

  it('지우개도 대칭·브러시 크기·선택 영역을 따른다', () => {
    const r = makeRig(['cccccc', 'cccccc', 'cccccc']);
    r.options({ symmetry: true, brushSize: 2 });
    r.patch({ selection: { x: 0, y: 0, w: 6, h: 1 } });
    drag(createEraserTool(), r.ctx, [[0, 0]]);
    // 브러시 2·(0,0) = (0..1, 0..1), 대칭 축 5 → (4..5, 0..1), 선택 영역이 첫 행뿐이라 첫 행만 지운다
    expect(toRows(r.cel())).toEqual(['..cc..', 'cccccc', 'cccccc']);
  });

  it('획 도중 cancel하면 지운 화소가 되돌아온다', () => {
    const r = makeRig(['cccc']);
    const eraser = createEraserTool();
    eraser.down(r.ctx, at(0, 0));
    eraser.move(r.ctx, at(3, 0));
    expect(toRows(r.cel())).toEqual(['....']);
    eraser.cancel(r.ctx);
    expect(toRows(r.cel())).toEqual(['cccc']);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('활성 레이어가 숨김이면 지우개도 셀을 바꾸지 않고 경고를 보낸다', () => {
    const r = makeRig(['cccc']);
    r.doc.layers[0].visible = false;
    drag(createEraserTool(), r.ctx, [
      [0, 0],
      [3, 0],
    ]);
    expect(toRows(r.cel())).toEqual(['cccc']);
    expect(r.actions).toEqual([HIDDEN_NOTICE]);
    expect(r.history.undoDepth()).toBe(0);
  });
});

describe('채우기', () => {
  it("fillMode 'contiguous'와 'global'이 각각 연속·전역 채우기를 하고, 시작 화소가 이미 같은 색이면 undoDepth가 늘지 않는다", () => {
    const rows = ['..c..', '..c..', '..c..'];

    const cont = makeRig(rows);
    cont.options({ fillMode: 'contiguous' });
    drag(createFillTool(), cont.ctx, [[0, 0]]);
    expect(toRows(cont.cel())).toEqual(['##c..', '##c..', '##c..']);
    expect(cont.history.undoDepth()).toBe(1);

    const glob = makeRig(rows);
    glob.options({ fillMode: 'global' });
    drag(createFillTool(), glob.ctx, [[0, 0]]);
    expect(toRows(glob.cel())).toEqual(['##c##', '##c##', '##c##']);
    expect(glob.history.undoDepth()).toBe(1);

    // 이미 primary인 화소에서 다시 채운다: 연속·전역 모두 기록이 늘지 않는다
    drag(createFillTool(), cont.ctx, [[1, 1]]);
    expect(cont.history.undoDepth()).toBe(1);
    expect(toRows(cont.cel())).toEqual(['##c..', '##c..', '##c..']);
    drag(createFillTool(), glob.ctx, [[4, 2]]);
    expect(glob.history.undoDepth()).toBe(1);
    expect(toRows(glob.cel())).toEqual(['##c##', '##c##', '##c##']);
  });

  it('채우기 한 번은 실행 취소 한 단계이고 undo로 채우기 전 셀이 된다', () => {
    const r = makeRig(['..c..', '..c..']);
    const before = bufferApi.clone(r.cel());
    drag(createFillTool(), r.ctx, [[4, 1]]);
    expect(toRows(r.cel())).toEqual(['..c##', '..c##']);
    expect(r.history.undoDepth()).toBe(1);
    r.history.undo();
    expect(bufferApi.equals(r.cel(), before)).toBe(true);
  });

  it('button 2면 secondary 색으로 채운다', () => {
    const r = makeRig(['..c..']);
    drag(createFillTool(), r.ctx, [[0, 0]], 2);
    expect(toRows(r.cel())).toEqual(['ooc..']);
  });

  it('선택 영역이 있으면 그 안에서만 채운다', () => {
    const r = makeRig(['..c..', '..c..', '..c..']);
    r.patch({ selection: { x: 0, y: 0, w: 1, h: 3 } });
    drag(createFillTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['#.c..', '#.c..', '#.c..']);
  });

  it('채우기는 대칭을 적용하지 않는다', () => {
    const r = makeRig(['.c..']);
    r.options({ symmetry: true });
    drag(createFillTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['#c..']);
  });

  it('1×1 문서 전역 채우기와 캔버스 밖 클릭', () => {
    const r = makeRig(['.']);
    r.options({ fillMode: 'global' });
    drag(createFillTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['#']);
    expect(r.history.undoDepth()).toBe(1);
    expect(() => drag(createFillTool(), r.ctx, [[-1, 0]])).not.toThrow();
    expect(() => drag(createFillTool(), r.ctx, [[1, 0]])).not.toThrow();
    expect(toRows(r.cel())).toEqual(['#']);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('64×64 빈 셀을 연속 채우기로 오류 없이 채운다', () => {
    const r = makeRig(Array.from({ length: 64 }, () => '.'.repeat(64)));
    drag(createFillTool(), r.ctx, [[32, 32]]);
    expect(paintedPoints(r.cel())).toHaveLength(64 * 64);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('활성 레이어가 숨김이면 채우기가 셀을 바꾸지 않고 경고를 보낸다', () => {
    const r = makeRig(['....']);
    r.doc.layers[0].visible = false;
    drag(createFillTool(), r.ctx, [[0, 0]]);
    expect(toRows(r.cel())).toEqual(['....']);
    expect(r.actions).toEqual([HIDDEN_NOTICE]);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('down에서 바로 확정하므로 isBusy는 up까지 true이고, 확정 뒤 cancel해도 채운 화소는 남는다', () => {
    const r = makeRig(['...']);
    const fill = createFillTool();
    fill.down(r.ctx, at(0, 0));
    expect(fill.isBusy()).toBe(true);
    expect(r.history.activeTransaction()).toBeNull();
    expect(r.history.undoDepth()).toBe(1);
    fill.cancel(r.ctx);
    expect(fill.isBusy()).toBe(false);
    expect(toRows(r.cel())).toEqual(['###']);
  });
});

describe('스포이트', () => {
  /** 아래 레이어 l1 '.cc.', 위 레이어 l2(활성) '..y.' */
  function twoLayers(): Rig {
    const r = makeRig(['.cc.']);
    r.addLayer(['..y.']);
    r.patch({ activeLayerId: r.doc.layers[1].id });
    return r;
  }

  it('스포이트는 아래 레이어에만 있는 색 C의 화소를 누르면 color.setPrimary(C)를, button 2면 color.setSecondary(C)를 dispatch하고, 투명 화소에서는 아무것도 dispatch하지 않는다', () => {
    const r = twoLayers();
    const eye = createEyedropperTool();
    drag(eye, r.ctx, [[1, 0]]);
    expect(r.actions).toEqual([{ type: 'color.setPrimary', color: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 } }]);

    r.actions.length = 0;
    drag(eye, r.ctx, [[1, 0]], 2);
    expect(r.actions).toEqual([{ type: 'color.setSecondary', color: { r: 0x08, g: 0xf8, b: 0xf8, a: 255 } }]);

    r.actions.length = 0;
    drag(eye, r.ctx, [[0, 0]]);
    drag(eye, r.ctx, [[3, 0]], 2);
    expect(r.actions).toEqual([]);
  });

  it('보이는 레이어를 합성한 색을 읽는다: 위 레이어가 덮은 화소는 위 색, 위 레이어를 숨기면 아래 색', () => {
    const r = twoLayers();
    const eye = createEyedropperTool();
    drag(eye, r.ctx, [[2, 0]]);
    expect(r.actions).toEqual([{ type: 'color.setPrimary', color: Y }]);

    r.actions.length = 0;
    r.doc.layers[1].visible = false;
    drag(eye, r.ctx, [[2, 0]]);
    // 활성 레이어가 숨김이어도 스포이트는 화소를 바꾸지 않으므로 경고 없이 동작한다
    expect(r.actions).toEqual([{ type: 'color.setPrimary', color: C }]);
  });

  it('문서 밖을 누르면 아무것도 dispatch하지 않는다', () => {
    const r = twoLayers();
    const eye = createEyedropperTool();
    drag(eye, r.ctx, [[-1, 0]]);
    drag(eye, r.ctx, [[4, 0]]);
    drag(eye, r.ctx, [[1, 1]]);
    drag(eye, r.ctx, [[1, -1]]);
    expect(r.actions).toEqual([]);
  });

  it('끄는 동안 move마다 그 화소의 색을 집고, up 뒤 move는 무시한다', () => {
    const r = twoLayers();
    const eye = createEyedropperTool();
    eye.down(r.ctx, at(0, 0));
    expect(eye.isBusy()).toBe(true);
    eye.move(r.ctx, at(1, 0));
    eye.move(r.ctx, at(2, 0));
    eye.up(r.ctx, at(2, 0));
    expect(eye.isBusy()).toBe(false);
    eye.move(r.ctx, at(1, 0));
    expect(r.actions).toEqual([
      { type: 'color.setPrimary', color: C },
      { type: 'color.setPrimary', color: Y },
    ]);
  });

  it('스포이트는 셀과 히스토리를 바꾸지 않는다', () => {
    const r = twoLayers();
    const bottom = bufferApi.clone(r.cel(0, 0));
    const top = bufferApi.clone(r.cel(1, 0));
    const eye = createEyedropperTool();
    eye.down(r.ctx, at(1, 0));
    expect(r.history.activeTransaction()).toBeNull();
    eye.move(r.ctx, at(2, 0));
    eye.cancel(r.ctx);
    expect(eye.isBusy()).toBe(false);
    expect(bufferApi.equals(r.cel(0, 0), bottom)).toBe(true);
    expect(bufferApi.equals(r.cel(1, 0), top)).toBe(true);
    expect(r.history.undoDepth()).toBe(0);
    expect(r.invalidations()).toBe(0);
  });

  it('활성 프레임의 합성 결과를 읽는다', () => {
    const r = makeRig(['c.']);
    r.addFrame();
    paintRows(r.cel(0, 1), ['.y']);
    r.patch({ activeFrame: 1 });
    const eye = createEyedropperTool();
    drag(eye, r.ctx, [[0, 0]]);
    drag(eye, r.ctx, [[1, 0]]);
    expect(r.actions).toEqual([{ type: 'color.setPrimary', color: Y }]);
  });
});

describe('footprint', () => {
  it('footprint는 브러시 2·(3,3)에서 4점이고, 8×8 문서에서 대칭을 켜고 브러시 2·(1,1)이면 8점이다', () => {
    const r = makeRig(Array.from({ length: 8 }, () => '........'));
    const pen = createPenTool();
    r.options({ brushSize: 2, symmetry: false });
    const plain = pen.footprint(r.state(), { x: 3, y: 3 });
    expect(plain).toHaveLength(4);
    expect(keysOf(plain)).toEqual(['3,3', '3,4', '4,3', '4,4']);

    r.options({ brushSize: 2, symmetry: true, symmetryAxis2: null });
    const mirrored = pen.footprint(r.state(), { x: 1, y: 1 });
    expect(mirrored).toHaveLength(8);
    expect(keysOf(mirrored)).toEqual(['1,1', '1,2', '2,1', '2,2', '5,1', '5,2', '6,1', '6,2']);
  });

  it('브러시 1이면 누른 화소 하나이고, 지우개도 같은 규칙이다', () => {
    const r = makeRig(Array.from({ length: 4 }, () => '....'));
    r.options({ brushSize: 1 });
    expect(keysOf(createPenTool().footprint(r.state(), { x: 2, y: 1 }))).toEqual(['2,1']);
    r.options({ brushSize: 3, symmetry: true });
    // 4폭 문서 축 3: (0..2, 0..2)의 대칭은 (1..3, 0..2), 겹치는 칸은 한 번만
    expect(keysOf(createEraserTool().footprint(r.state(), { x: 1, y: 1 }))).toEqual([
      '0,0',
      '0,1',
      '0,2',
      '1,0',
      '1,1',
      '1,2',
      '2,0',
      '2,1',
      '2,2',
      '3,0',
      '3,1',
      '3,2',
    ]);
  });

  it('축에 걸친 대칭 footprint는 중복 없이 돌려준다', () => {
    const r = makeRig(['........', '........']);
    r.options({ brushSize: 2, symmetry: true, symmetryAxis2: null });
    const pts = createPenTool().footprint(r.state(), { x: 3, y: 0 });
    expect(keysOf(pts)).toEqual(['3,0', '3,1', '4,0', '4,1']);
  });

  it('캔버스 밖 점도 footprint에 포함할 수 있다', () => {
    const r = makeRig(['....']);
    r.options({ brushSize: 3 });
    const pts = createPenTool().footprint(r.state(), { x: 0, y: 0 });
    expect(pts).toHaveLength(9);
    expect(keysOf(pts)).toContain('-1,-1');
  });

  it('채우기·스포이트의 footprint는 누른 화소 하나다', () => {
    const r = makeRig(['....']);
    r.options({ brushSize: 4, symmetry: true });
    expect(keysOf(createFillTool().footprint(r.state(), { x: 1, y: 0 }))).toEqual(['1,0']);
    expect(keysOf(createEyedropperTool().footprint(r.state(), { x: 2, y: 0 }))).toEqual(['2,0']);
  });
});
