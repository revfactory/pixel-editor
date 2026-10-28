// 직선·사각형·타원 도구.
// 끄는 동안 포인터가 움직일 때마다 tx.restore()로 셀을 스냅샷으로 되돌린 뒤 새 도형을 칠한다.
// 렌더러는 별도 미리보기 층 없이 문서만 그리므로, 이렇게 해야 지나간 위치의 흔적이 남지 않는다.
import { documentApi } from '../core/document';
import { rasterApi } from '../core/raster';
import type {
  EditorState,
  FrameId,
  LayerId,
  PlotOptions,
  Point,
  RGBA,
  ToolId,
  Transaction,
} from '../core/types';
import type { PointerInput, Tool, ToolContext, ToolFactory } from './types';

type ShapeKind = 'line' | 'rect' | 'ellipse';

/** 펜·지우개·채우기와 같은 문구를 쓴다(tools-paint 공통 규칙) */
const HIDDEN_LAYER_TEXT = '숨긴 레이어에는 그릴 수 없습니다';

/** 22.5도. 가로·세로·45도 가운데 가장 가까운 방향을 고르는 경계 */
const SNAP_BOUNDARY_TAN = Math.tan(Math.PI / 8);

interface Target {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
}

/** 활성 레이어×활성 프레임. 숨긴 레이어면 경고를 보내고 null */
function paintTarget(ctx: ToolContext, state: EditorState): Target | null {
  const layer = documentApi.findLayer(state.doc, state.activeLayerId);
  const frame = state.doc.frames[state.activeFrame];
  if (layer === undefined || frame === undefined) return null;
  if (!layer.visible) {
    ctx.dispatch({ type: 'notice.show', level: 'warn', text: HIDDEN_LAYER_TEXT });
    return null;
  }
  return { layerId: layer.id, frameId: frame.id };
}

/** ToolOptions.symmetryAxis2(null이면 가운데)를 PlotOptions.mirrorAxis2(null이면 대칭 없음)로 바꾼다 */
function mirrorAxis2Of(state: EditorState): number | null {
  const o = state.toolOptions;
  if (!o.symmetry) return null;
  return o.symmetryAxis2 ?? state.doc.width - 1;
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * Shift 직선: 끝점을 시작점 기준 가로·세로·45도 대각선 중 각도가 가장 가까운 방향에 맞춘다.
 * 대각선은 사각형의 정사각형 고정과 같은 길이(max(|dx|,|dy|))를 쓴다.
 */
function snapLineEnd(a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (ady <= adx * SNAP_BOUNDARY_TAN) return { x: b.x, y: a.y };
  if (adx <= ady * SNAP_BOUNDARY_TAN) return { x: a.x, y: b.y };
  return rasterApi.constrainSquare(a, b);
}

function shapePoints(kind: ShapeKind, a: Point, b: Point, shift: boolean, filled: boolean): Point[] {
  switch (kind) {
    case 'line':
      return rasterApi.line(a, shift ? snapLineEnd(a, b) : b);
    case 'rect':
      return rasterApi.rect(a, shift ? rasterApi.constrainSquare(a, b) : b, filled);
    case 'ellipse':
      return rasterApi.ellipse(a, shift ? rasterApi.constrainSquare(a, b) : b, filled);
  }
}

/** 브러시 칸과 대칭 칸. 축 위에서 겹치는 칸은 한 번만 넣는다 */
function brushFootprint(state: EditorState, p: Point): Point[] {
  const axis2 = mirrorAxis2Of(state);
  const out: Point[] = [];
  const seen = new Set<string>();
  const put = (q: Point): void => {
    const key = `${q.x},${q.y}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(q);
  };
  for (const q of rasterApi.stamp(p, state.toolOptions.brushSize)) {
    put(q);
    if (axis2 !== null) put(rasterApi.mirror(q, axis2));
  }
  return out;
}

/** 끌기 하나 동안 고정하는 값. down에서 정하고 바꾸지 않는다 */
interface Drag {
  readonly tx: Transaction;
  readonly target: Target;
  readonly start: Point;
  readonly color: RGBA;
  readonly filled: boolean;
  readonly plot: PlotOptions;
  /** 마지막으로 칠한 도형의 입력(끝점, Shift). 같으면 다시 칠하지 않는다 */
  lastEnd: Point;
  lastShift: boolean;
}

function createShapeTool(id: ToolId, kind: ShapeKind, label: string): Tool {
  let drag: Drag | null = null;

  /** 트랜잭션이 밖에서 취소됐으면(획 도중 실행 취소 등) 대기 상태로 돌아가고 null */
  function live(): Drag | null {
    if (drag === null) return null;
    if (!drag.tx.isActive()) {
      drag = null;
      return null;
    }
    return drag;
  }

  function render(ctx: ToolContext, d: Drag, p: PointerInput): void {
    const end: Point = { x: p.x, y: p.y };
    // 셀을 스냅샷으로 되돌린 뒤 새 도형만 칠한다. 앞 도형의 흔적을 남기지 않기 위해서다
    d.tx.restore();
    const cel = d.tx.cel(d.target.layerId, d.target.frameId);
    rasterApi.plot(cel, shapePoints(kind, d.start, end, p.shift, d.filled), d.color, d.plot);
    d.lastEnd = end;
    d.lastShift = p.shift;
    ctx.invalidate();
  }

  return {
    id,
    cursor: 'crosshair',
    down(ctx, p) {
      // 이전 끌기가 끝나지 않았으면 기록 없이 되돌린다(beginTransaction도 활성 트랜잭션을 취소한다)
      if (drag !== null) {
        drag.tx.cancel();
        drag = null;
      }
      const state = ctx.getState();
      const target = paintTarget(ctx, state);
      if (target === null) return;
      const tx = ctx.history.beginTransaction(label);
      const start: Point = { x: p.x, y: p.y };
      drag = {
        tx,
        target,
        start,
        color: p.button === 2 ? state.secondary : state.primary,
        filled: state.toolOptions.shapeFilled,
        plot: { brushSize: state.toolOptions.brushSize, mirrorAxis2: mirrorAxis2Of(state), clip: state.selection },
        lastEnd: start,
        lastShift: p.shift,
      };
      // 누른 자리에 점 하나짜리 도형을 바로 보인다
      render(ctx, drag, p);
    },
    move(ctx, p) {
      const d = live();
      if (d === null) return;
      if (samePoint(d.lastEnd, p) && d.lastShift === p.shift) return;
      render(ctx, d, p);
    },
    up(ctx, p) {
      const d = live();
      if (d === null) return;
      if (!samePoint(d.lastEnd, p) || d.lastShift !== p.shift) render(ctx, d, p);
      drag = null;
      // 끌기 하나가 명령 하나다. 바뀐 화소가 없으면 기록하지 않는다
      d.tx.commit();
    },
    cancel(ctx) {
      const d = drag;
      drag = null;
      if (d === null) return;
      d.tx.cancel();
      ctx.invalidate();
    },
    isBusy() {
      return live() !== null;
    },
    footprint(state, p) {
      return brushFootprint(state, p);
    },
  };
}

export const createLineTool: ToolFactory = () => createShapeTool('line', 'line', '직선');
export const createRectTool: ToolFactory = () => createShapeTool('rect', 'rect', '사각형');
export const createEllipseTool: ToolFactory = () => createShapeTool('ellipse', 'ellipse', '타원');
