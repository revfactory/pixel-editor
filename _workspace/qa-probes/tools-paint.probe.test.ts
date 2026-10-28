// QA 확인용 테스트(tools-paint 1회차). 구현과 다른 방식으로 펜·지우개·채우기·스포이트를 확인한다.
// 1) 무작위 획: 실제 펜 도구를 ToolContext로 움직인 결과를, rasterApi를 쓰지 않고 직접 구현한
//    Bresenham·픽셀 퍼펙트(계약 문장대로 목록을 다시 훑는 방식)·스탬프·대칭·clip으로 계산한 셀과 비교한다.
//    획 전 셀에 색을 미리 칠해 두어 "되돌린 모서리는 획 전 색" 규칙도 함께 본다.
// 2) undo 한 번이면 획 전 셀, redo 한 번이면 획 뒤 셀과 바이트까지 같은지 본다.
// 3) 획 도중 history.execute(구조 명령)로 트랜잭션이 밖에서 끝난 경우, 채우기 clip 밖 시작, 스포이트 불투명도 합성.
import { describe, expect, it } from 'vitest';
import { bufferApi } from '../../src/core/buffer';
import { documentApi } from '../../src/core/document';
import { historyApi } from '../../src/core/history';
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
import type { BrushSize, CoreAction, EditorState, PixelBuffer, PixelDocument, Point, RGBA, Rect } from '../../src/core/types';
import { createFillTool } from '../../src/tools/bucket';
import { createEyedropperTool } from '../../src/tools/eyedropper';
import { createEraserTool, createPenTool } from '../../src/tools/pen';
import type { PointerInput, Tool, ToolContext } from '../../src/tools/types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const at = (x: number, y: number, button: 0 | 2 = 0): PointerInput => ({ x, y, button, shift: false, ctrl: false, alt: false });

function stateOf(doc: PixelDocument): EditorState {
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

// ── 독립 기준 계산 ─────────────────────────────────────────
function bres(a: Point, b: Point): Point[] {
  // 정수 Bresenham(오차 누적식). 구현 코드를 가져오지 않고 다시 적는다
  const out: Point[] = [];
  let x = a.x;
  let y = a.y;
  const dx = Math.abs(b.x - a.x);
  const dy = -Math.abs(b.y - a.y);
  const sx = a.x < b.x ? 1 : -1;
  const sy = a.y < b.y ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push({ x, y });
    if (x === b.x && y === b.y) return out;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** 이벤트 좌표열 → 펜이 처리할 점열(down 점 + 각 구간의 첫 점 제외) */
function expand(events: readonly Point[]): Point[] {
  const out: Point[] = [events[0]];
  for (let i = 1; i < events.length; i++) out.push(...bres(events[i - 1], events[i]).slice(1));
  return out;
}

/** algorithms.md 3절: 연속 중복 제외, L자 모서리면 가운데 점을 뺀다. 남은 점 목록(중복 제거) */
function pixelPerfectRef(points: readonly Point[]): Point[] {
  const seq: Point[] = [];
  for (const c of points) {
    const last = seq[seq.length - 1];
    if (last !== undefined && last.x === c.x && last.y === c.y) continue;
    if (seq.length >= 2) {
      const a = seq[seq.length - 2];
      const b = seq[seq.length - 1];
      if ((a.x === b.x || a.y === b.y) && (b.x === c.x || b.y === c.y) && Math.abs(a.x - c.x) === 1 && Math.abs(a.y - c.y) === 1) {
        seq.pop();
      }
    }
    seq.push(c);
  }
  return seq;
}

function expected(
  initial: PixelBuffer,
  pts: readonly Point[],
  color: RGBA,
  size: BrushSize,
  axis2: number | null,
  clip: Rect | null,
): PixelBuffer {
  const out = bufferApi.clone(initial);
  const lo = -Math.floor((size - 1) / 2);
  const hi = Math.ceil((size - 1) / 2);
  const put = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= out.width || y >= out.height) return;
    if (clip !== null && (x < clip.x || y < clip.y || x >= clip.x + clip.w || y >= clip.y + clip.h)) return;
    const i = (y * out.width + x) * 4;
    out.data[i] = color.r;
    out.data[i + 1] = color.g;
    out.data[i + 2] = color.b;
    out.data[i + 3] = color.a;
  };
  for (const p of pts) {
    for (let oy = lo; oy <= hi; oy++)
      for (let ox = lo; ox <= hi; ox++) {
        put(p.x + ox, p.y + oy);
        if (axis2 !== null) put(axis2 - (p.x + ox), p.y + oy);
      }
  }
  return out;
}

const INK: RGBA = { r: 0x08, g: 0xf8, b: 0xf8, a: 255 };
const BG1: RGBA = { r: 0xf8, g: 0xd8, b: 0x08, a: 255 };
const BG2: RGBA = { r: 0x80, g: 0x10, b: 0x40, a: 255 };

describe('tools-paint 확인: 무작위 획 대조', () => {
  it('펜·지우개 무작위 획 1200개가 독립 계산 결과와 바이트까지 같고, undo·redo로 전후 셀이 정확히 돌아온다', () => {
    const rnd = mulberry32(20261014);
    let mismatches = 0;
    let ppRemoved = 0;
    let ppSymRemoved = 0;
    let changedCount = 0;
    const firstFail: string[] = [];
    for (let trial = 0; trial < 1200; trial++) {
      const w = 1 + Math.floor(rnd() * 12);
      const h = 1 + Math.floor(rnd() * 8);
      const doc = documentApi.create({ width: w, height: h });
      const cel = documentApi.celAt(doc, 0, 0);
      // 획 전 셀을 두 색과 투명으로 무작위로 칠한다
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const r = rnd();
          bufferApi.set(cel, x, y, r < 0.5 ? TRANSPARENT : r < 0.75 ? BG1 : BG2);
        }
      const initial = bufferApi.clone(cel);
      const history = historyApi.create(doc);
      const eraser = rnd() < 0.3;
      const size = (rnd() < 0.6 ? 1 : 1 + Math.floor(rnd() * 4)) as BrushSize;
      const pixelPerfect = rnd() < 0.7;
      const symmetry = rnd() < 0.5;
      const axisChoice = rnd();
      const symmetryAxis2 = axisChoice < 0.5 ? null : Math.floor(rnd() * (2 * w + 4)) - 2;
      const clip: Rect | null =
        rnd() < 0.3
          ? (() => {
              const x = Math.floor(rnd() * w);
              const y = Math.floor(rnd() * h);
              return { x, y, w: 1 + Math.floor(rnd() * (w - x)), h: 1 + Math.floor(rnd() * (h - y)) };
            })()
          : null;
      const button: 0 | 2 = rnd() < 0.3 ? 2 : 0;
      let state: EditorState = {
        ...stateOf(doc),
        toolOptions: { ...DEFAULT_TOOL_OPTIONS, brushSize: size, pixelPerfect, symmetry, symmetryAxis2 },
        primary: INK,
        selection: clip,
      };
      const ctx: ToolContext = {
        getState: () => state,
        history,
        dispatch: () => ({ ok: true }),
        invalidate: () => undefined,
      };
      // 이벤트: 한두 칸씩 움직이는 계단·되돌아가기, 가끔 멀리 뛰기, 캔버스 밖 포함
      const n = 1 + Math.floor(rnd() * 14);
      const events: Point[] = [];
      let x = Math.floor(rnd() * (w + 2)) - 1;
      let y = Math.floor(rnd() * (h + 2)) - 1;
      events.push({ x, y });
      for (let i = 1; i < n; i++) {
        if (rnd() < 0.15) {
          x = Math.floor(rnd() * (w + 4)) - 2;
          y = Math.floor(rnd() * (h + 4)) - 2;
        } else {
          x += Math.floor(rnd() * 3) - 1;
          y += Math.floor(rnd() * 3) - 1;
        }
        events.push({ x, y });
      }
      const tool = eraser ? createEraserTool() : createPenTool();
      tool.down(ctx, at(events[0].x, events[0].y, button));
      for (let i = 1; i < events.length; i++) tool.move(ctx, at(events[i].x, events[i].y, button));
      const last = events[events.length - 1];
      tool.up(ctx, at(last.x, last.y, button));
      // 획 도중 옵션이 바뀌어도 적용하지 않는다는 규칙 확인용으로 up 뒤 상태를 흔들어 둔다(결과에 영향 없어야 함)
      state = { ...state, toolOptions: { ...state.toolOptions, brushSize: 4 } };

      const axis2 = symmetry ? (symmetryAxis2 ?? w - 1) : null;
      const raw = expand(events);
      const pts = pixelPerfect && size === 1 ? pixelPerfectRef(raw) : raw;
      if (pixelPerfect && size === 1 && new Set(pts.map((q) => q.x + "," + q.y)).size < new Set(raw.map((q) => q.x + "," + q.y)).size) {
        ppRemoved++;
        if (symmetry) ppSymRemoved++;
      }
      const color = eraser ? TRANSPARENT : button === 2 ? DEFAULT_SECONDARY : INK;
      const want = expected(initial, pts, color, size, axis2, clip);
      const changed = !bufferApi.equals(want, initial);
      if (changed) changedCount++;
      const okCel = bufferApi.equals(cel, want);
      const okDepth = history.undoDepth() === (changed ? 1 : 0);
      const after = bufferApi.clone(cel);
      let okUndo = true;
      let okRedo = true;
      if (changed) {
        history.undo();
        okUndo = bufferApi.equals(cel, initial);
        history.redo();
        okRedo = bufferApi.equals(cel, after);
      }
      if (!(okCel && okDepth && okUndo && okRedo)) {
        mismatches++;
        if (firstFail.length < 3)
          firstFail.push(
            JSON.stringify({ trial, w, h, eraser, size, pixelPerfect, symmetry, symmetryAxis2, clip, button, events, okCel, okDepth, okUndo, okRedo }),
          );
      }
    }
    expect(firstFail).toEqual([]);
    expect(mismatches).toBe(0);
    // 무작위 표본이 실제로 모서리 제거·대칭 경우를 충분히 지나는지 확인한다
    expect(ppRemoved).toBeGreaterThan(100);
    expect(ppSymRemoved).toBeGreaterThan(40);
    expect(changedCount).toBeGreaterThan(600);
    console.log(`표본: 모서리 제거 ${ppRemoved}, 대칭+제거 ${ppSymRemoved}, 셀 변경 ${changedCount}`);
  });
});

describe('tools-paint 확인: 경계 사례', () => {
  function rig(w: number, h: number) {
    const doc = documentApi.create({ width: w, height: h });
    const history = historyApi.create(doc);
    const actions: CoreAction[] = [];
    let inval = 0;
    let state = stateOf(doc);
    const ctx: ToolContext = {
      getState: () => state,
      history,
      dispatch(a) {
        actions.push(a);
        return { ok: true };
      },
      invalidate() {
        inval++;
      },
    };
    return {
      doc,
      history,
      ctx,
      actions,
      inval: () => inval,
      set(p: Partial<EditorState>) {
        state = { ...state, ...p };
      },
    };
  }

  it('획 도중 history.execute(구조 명령)로 활성 트랜잭션이 끝나면 이후 move·up은 셀을 바꾸지 않고 기록도 더하지 않는다', () => {
    const r = rig(5, 1);
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    pen.move(r.ctx, at(1, 0));
    r.history.execute({
      label: '빈 명령',
      change: { kinds: ['layers'], regions: [] },
      apply: () => undefined,
      revert: () => undefined,
    });
    expect(r.history.undoDepth()).toBe(1);
    pen.move(r.ctx, at(4, 0));
    pen.up(r.ctx, at(4, 0));
    const c = documentApi.celAt(r.doc, 0, 0);
    expect(bufferApi.get(c, 0, 0).a).toBe(0);
    expect(bufferApi.get(c, 4, 0).a).toBe(0);
    expect(r.history.undoDepth()).toBe(1);
  });

  it('채우기: 시작점이 선택 영역 밖이면 셀·기록·invalidate 모두 그대로다', () => {
    const r = rig(4, 2);
    r.set({ selection: { x: 0, y: 0, w: 2, h: 2 } });
    const fill = createFillTool();
    fill.down(r.ctx, at(3, 1));
    fill.up(r.ctx, at(3, 1));
    expect(r.history.undoDepth()).toBe(0);
    expect(r.inval()).toBe(0);
    expect(r.history.activeTransaction()).toBeNull();
  });

  it('채우기는 대칭 축을 써도 시작점 쪽만 채운다(분리된 두 영역)', () => {
    const r = rig(5, 1);
    const c = documentApi.celAt(r.doc, 0, 0);
    bufferApi.set(c, 2, 0, BG1);
    r.set({ toolOptions: { ...DEFAULT_TOOL_OPTIONS, symmetry: true } });
    const fill = createFillTool();
    fill.down(r.ctx, at(0, 0));
    fill.up(r.ctx, at(0, 0));
    expect([0, 1, 2, 3, 4].map((x) => bufferApi.get(c, x, 0).a)).toEqual([255, 255, 255, 0, 0]);
  });

  it('스포이트: 불투명도 50% 레이어의 색은 합성 결과(알파 128)로 집힌다(명세상 알파>0이면 집는다)', () => {
    const r = rig(2, 1);
    documentApi.celAt(r.doc, 0, 0);
    r.doc.layers[0].opacity = 0.5;
    bufferApi.set(documentApi.celAt(r.doc, 0, 0), 0, 0, BG1);
    const eye = createEyedropperTool();
    eye.down(r.ctx, at(0, 0));
    eye.up(r.ctx, at(0, 0));
    expect(r.actions).toEqual([{ type: 'color.setPrimary', color: { ...BG1, a: 128 } }]);
  });

  it('펜: 활성 레이어가 숨김이면 isBusy는 up 전까지 true이고, 그 사이 레이어를 다시 켜도 그 획은 칠하지 않는다', () => {
    const r = rig(4, 1);
    r.doc.layers[0].visible = false;
    const pen = createPenTool();
    pen.down(r.ctx, at(0, 0));
    expect(pen.isBusy()).toBe(true);
    r.doc.layers[0].visible = true;
    pen.move(r.ctx, at(3, 0));
    pen.up(r.ctx, at(3, 0));
    expect(bufferApi.get(documentApi.celAt(r.doc, 0, 0), 3, 0).a).toBe(0);
    expect(r.actions.filter((a) => a.type === 'notice.show')).toHaveLength(1);
    expect(pen.isBusy()).toBe(false);
  });

  it('지우개 cancel: 셀이 획 전과 같고 invalidate를 한 번 더 부른다', () => {
    const r = rig(3, 1);
    const c = documentApi.celAt(r.doc, 0, 0);
    for (let x = 0; x < 3; x++) bufferApi.set(c, x, 0, BG2);
    const before = bufferApi.clone(c);
    const er = createEraserTool();
    er.down(r.ctx, at(0, 0));
    er.move(r.ctx, at(2, 0));
    const n = r.inval();
    er.cancel(r.ctx);
    expect(bufferApi.equals(c, before)).toBe(true);
    expect(r.inval()).toBe(n + 1);
    expect(r.history.undoDepth()).toBe(0);
  });

  it('펜 획 뒤 tx.snapshot 버퍼(트랜잭션 보관 객체)를 고치지 않는다: 같은 획에서 모서리 제거를 여러 번 해도 결과가 원래 색이다', () => {
    const r = rig(4, 4);
    const c = documentApi.celAt(r.doc, 0, 0);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) bufferApi.set(c, x, y, BG2);
    r.set({ primary: INK });
    const pen = createPenTool();
    // 계단 두 번: (1,0)과 (2,1)이 모서리로 빠진다
    pen.down(r.ctx, at(0, 0));
    for (const [x, y] of [
      [1, 0],
      [1, 1],
      [2, 1],
      [2, 2],
      [3, 2],
      [3, 3],
    ] as const)
      pen.move(r.ctx, at(x, y));
    pen.up(r.ctx, at(3, 3));
    const ink = (x: number, y: number): boolean => bufferApi.get(c, x, y).r === INK.r && bufferApi.get(c, x, y).g === INK.g;
    expect(ink(0, 0) && ink(1, 1) && ink(2, 2) && ink(3, 3)).toBe(true);
    expect(bufferApi.get(c, 1, 0)).toEqual(BG2);
    expect(bufferApi.get(c, 2, 1)).toEqual(BG2);
    expect(bufferApi.get(c, 3, 2)).toEqual(BG2);
    r.history.undo();
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) expect(bufferApi.get(c, x, y)).toEqual(BG2);
  });
});

// Tool 형식 미사용 경고 방지
export type _Unused = Tool;
