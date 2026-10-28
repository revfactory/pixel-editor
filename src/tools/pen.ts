// 펜·지우개 도구. 두 도구는 칠하는 색만 다르고 획 처리(직선 잇기, 픽셀 퍼펙트, 대칭, 선택 영역 제한)는 같다.
// 획 하나(down~up)는 트랜잭션 하나이고 실행 취소 한 단계다.
import { documentApi } from '../core/document';
import { rasterApi } from '../core/raster';
import { TRANSPARENT } from '../core/types';
import type {
  Cel,
  EditorState,
  FrameId,
  History,
  LayerId,
  PixelPerfectFilter,
  PlotOptions,
  Point,
  RGBA,
  ToolId,
  Transaction,
} from '../core/types';
import type { PointerInput, Tool, ToolContext, ToolFactory } from './types';

const HIDDEN_LAYER_TEXT = '숨긴 레이어에는 그릴 수 없습니다';

interface Target {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
}

/** 활성 레이어×활성 프레임. 숨긴 레이어면 경고만 보내고 null(보이지 않는 곳에 그려지는 실수를 막는다) */
function paintTarget(ctx: ToolContext, state: EditorState): Target | null {
  const doc = state.doc;
  const layer = documentApi.findLayer(doc, state.activeLayerId);
  if (layer === undefined) return null;
  if (!layer.visible) {
    ctx.dispatch({ type: 'notice.show', level: 'warn', text: HIDDEN_LAYER_TEXT });
    return null;
  }
  if (!Number.isInteger(state.activeFrame) || state.activeFrame < 0 || state.activeFrame >= doc.frames.length) return null;
  return { layerId: layer.id, frameId: doc.frames[state.activeFrame].id };
}

/**
 * ToolOptions.symmetryAxis2(null이면 가운데)를 PlotOptions.mirrorAxis2(null이면 대칭 없음)로 바꾼다.
 * 두 필드는 null의 뜻이 다르므로 그대로 넘기면 안 된다
 */
function mirrorAxis2Of(state: EditorState): number | null {
  const o = state.toolOptions;
  if (!o.symmetry) return null;
  return o.symmetryAxis2 ?? state.doc.width - 1;
}

interface Stroke {
  readonly history: History;
  readonly tx: Transaction;
  readonly target: Target;
  readonly cel: Cel;
  readonly color: RGBA;
  /** down에서 정해 획이 끝날 때까지 바꾸지 않는다. 필터의 mirrorAxis2와 plot·restore의 값이 같아야 결과가 맞는다 */
  readonly opts: PlotOptions;
  readonly filter: PixelPerfectFilter | null;
  last: Point;
}

/** 화소 하나를 획에 넣는다. 셀을 건드렸으면 true */
function paintPoint(s: Stroke, q: Point): boolean {
  if (s.filter === null) return rasterApi.plot(s.cel, [q], s.color, s.opts) !== null;
  const { add, remove } = s.filter.push(q);
  let touched = false;
  if (remove !== null) {
    // 되돌릴 색은 획 시작 스냅샷에서 읽는다. 이미 칠한 셀에서는 원래 색을 알 수 없다.
    // 스냅샷은 트랜잭션이 보관한 객체라 읽기만 한다
    const snap = s.tx.snapshot(s.target.layerId, s.target.frameId);
    if (rasterApi.restore(s.cel, snap, [remove], s.opts) !== null) touched = true;
  }
  if (add !== null && rasterApi.plot(s.cel, [add], s.color, s.opts) !== null) touched = true;
  return touched;
}

/** 직전 화소에서 p까지 직선으로 잇는다. 포인터 이벤트 사이가 벌어져도 획이 끊기지 않게 한다 */
function extendTo(s: Stroke, p: Point): boolean {
  const pts = rasterApi.line(s.last, p);
  let touched = false;
  // 첫 점은 직전 화소라 이미 처리했다
  for (let i = 1; i < pts.length; i++) {
    if (paintPoint(s, pts[i])) touched = true;
  }
  s.last = { x: p.x, y: p.y };
  return touched;
}

function createBrushTool(id: ToolId, label: string, colorOf: (state: EditorState, p: PointerInput) => RGBA): Tool {
  let stroke: Stroke | null = null;
  /** down은 받았지만 칠할 수 없는 상태(숨긴 레이어). up·cancel까지 이벤트를 무시한다 */
  let blocked = false;

  /** 진행 중인 획. 밖에서 트랜잭션이 끝났거나 문서(히스토리)가 바뀌었으면 획을 버리고 null */
  function current(ctx: ToolContext): Stroke | null {
    const s = stroke;
    if (s === null) return null;
    if (s.tx.isActive() && ctx.history === s.history) return s;
    // 문서가 바뀐 경우 옛 문서의 트랜잭션은 아직 활성이므로 정리해 둔다
    if (s.tx.isActive()) s.tx.cancel();
    stroke = null;
    return null;
  }

  function abort(ctx: ToolContext): void {
    blocked = false;
    const s = stroke;
    stroke = null;
    if (s !== null && s.tx.isActive()) {
      s.tx.cancel();
      ctx.invalidate();
    }
  }

  return {
    id,
    cursor: 'crosshair',
    down(ctx: ToolContext, p: PointerInput): void {
      // up 없이 down이 다시 오면 앞 획은 버린다
      abort(ctx);
      const state = ctx.getState();
      const target = paintTarget(ctx, state);
      if (target === null) {
        blocked = true;
        return;
      }
      const mirrorAxis2 = mirrorAxis2Of(state);
      const opts: PlotOptions = { brushSize: state.toolOptions.brushSize, mirrorAxis2, clip: state.selection };
      // 픽셀 퍼펙트는 브러시 1에서만 쓴다. 큰 브러시에서 모서리 칸을 되돌리면 이웃 스탬프가 칠한 화소까지 지워진다
      const filter =
        state.toolOptions.pixelPerfect && opts.brushSize === 1 ? rasterApi.createPixelPerfect(mirrorAxis2) : null;
      // 문서가 바뀌면 히스토리도 바뀌므로 획을 시작할 때 읽는다
      const history = ctx.history;
      const tx = history.beginTransaction(label);
      const s: Stroke = {
        history,
        tx,
        target,
        cel: tx.cel(target.layerId, target.frameId),
        color: colorOf(state, p),
        opts,
        filter,
        last: { x: p.x, y: p.y },
      };
      stroke = s;
      if (paintPoint(s, s.last)) ctx.invalidate();
    },
    move(ctx: ToolContext, p: PointerInput): void {
      const s = current(ctx);
      if (s === null) return;
      if (extendTo(s, p)) ctx.invalidate();
    },
    up(ctx: ToolContext, p: PointerInput): void {
      blocked = false;
      const s = current(ctx);
      stroke = null;
      if (s === null) return;
      if (extendTo(s, p)) ctx.invalidate();
      // 바뀐 화소가 없으면 commit이 기록을 남기지 않는다
      s.tx.commit();
    },
    cancel(ctx: ToolContext): void {
      abort(ctx);
    },
    isBusy(): boolean {
      return blocked || (stroke !== null && stroke.tx.isActive());
    },
    footprint(state: EditorState, p: Point): Point[] {
      const pts = rasterApi.stamp(p, state.toolOptions.brushSize);
      const axis2 = mirrorAxis2Of(state);
      if (axis2 === null) return pts;
      // 축에 걸친 브러시는 원래 칸과 대칭 칸이 겹치므로 한 번만 넣는다
      const seen = new Set(pts.map((q) => `${q.x},${q.y}`));
      const out = pts.slice();
      for (const q of pts) {
        const m = rasterApi.mirror(q, axis2);
        const key = `${m.x},${m.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
      return out;
    },
  };
}

export const createPenTool: ToolFactory = () =>
  createBrushTool('pen', '펜', (state, p) => (p.button === 2 ? state.secondary : state.primary));

/** 펜과 같은 경로로 투명을 칠한다. 버튼과 관계없이 투명이다 */
export const createEraserTool: ToolFactory = () => createBrushTool('eraser', '지우개', () => TRANSPARENT);
