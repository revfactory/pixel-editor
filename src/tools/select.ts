// 사각 선택·이동 도구.
// 선택 영역 위치는 히스토리에 넣지 않으므로(아키텍처 D7) 사각 선택은 dispatch만 하고,
// 이동은 화소 변경만 트랜잭션으로 기록한 뒤 옮긴 선택 영역을 dispatch로 따로 알린다.
import { bufferApi } from '../core/buffer';
import { documentApi } from '../core/document';
import type { EditorState, FrameId, LayerId, PixelBuffer, Point, Rect, Transaction } from '../core/types';
import type { PointerInput, Tool, ToolContext, ToolFactory } from './types';

/** 펜·지우개·채우기와 같은 문구를 쓴다(tools-paint 공통 규칙) */
const HIDDEN_LAYER_TEXT = '숨긴 레이어에는 그릴 수 없습니다';

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** 두 점을 모두 포함하는 사각형(양 끝 포함) */
function spanRect(a: Point, b: Point): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}

/** 선택 영역을 rect로 바꾸는 액션. 문서와 겹치지 않으면(null) 선택을 푼다 */
function dispatchSelection(ctx: ToolContext, rect: Rect | null): void {
  if (rect === null) ctx.dispatch({ type: 'selection.clear' });
  else ctx.dispatch({ type: 'selection.set', rect });
}

// ─────────────────────────────────────────────────────────────
// 사각 선택
// ─────────────────────────────────────────────────────────────

interface SelectDrag {
  readonly start: Point;
  /** 누르기 전 선택 영역. cancel하면 이 값으로 되돌린다 */
  readonly before: Rect | null;
  /** 누른 칸을 벗어난 적이 있으면 true. 한 번도 벗어나지 않고 떼면 선택을 푼다 */
  moved: boolean;
  /** 이 끌기에서 마지막으로 dispatch한 사각형(null은 선택 해제). 아직 보내지 않았으면 undefined. 같은 값을 거듭 보내지 않으려고 둔다 */
  sent: Rect | null | undefined;
}

function createSelectToolImpl(): Tool {
  let drag: SelectDrag | null = null;

  function update(ctx: ToolContext, d: SelectDrag, p: Point): void {
    const s = ctx.getState();
    const rect = bufferApi.clipRect(spanRect(d.start, p), s.doc.width, s.doc.height);
    if (d.sent !== undefined && sameRect(rect, d.sent)) return;
    d.sent = rect;
    dispatchSelection(ctx, rect);
  }

  return {
    id: 'select',
    cursor: 'crosshair',
    down(ctx, p) {
      drag = { start: { x: p.x, y: p.y }, before: ctx.getState().selection, moved: false, sent: undefined };
    },
    move(ctx, p) {
      const d = drag;
      if (d === null) return;
      if (!d.moved && samePoint(d.start, p)) return;
      d.moved = true;
      update(ctx, d, p);
    },
    up(ctx, p) {
      const d = drag;
      if (d === null) return;
      drag = null;
      if (!d.moved && samePoint(d.start, p)) {
        // 움직이지 않은 클릭은 선택 해제다
        ctx.dispatch({ type: 'selection.clear' });
        return;
      }
      d.moved = true;
      update(ctx, d, p);
    },
    cancel(ctx) {
      const d = drag;
      drag = null;
      if (d === null || d.sent === undefined) return;
      // 끄는 동안 바꾼 선택 영역을 누르기 전 값으로 되돌린다
      if (!sameRect(d.sent, d.before)) dispatchSelection(ctx, d.before);
    },
    isBusy() {
      return drag !== null;
    },
    footprint(_state, p) {
      // 선택을 시작할 칸만 보인다
      return [{ x: p.x, y: p.y }];
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 이동
// ─────────────────────────────────────────────────────────────

interface MoveDrag {
  readonly tx: Transaction;
  readonly layerId: LayerId;
  readonly frameId: FrameId;
  readonly start: Point;
  /** 옮길 영역(선택 영역, 없으면 문서 전체) */
  readonly area: Rect;
  /** 누른 시점의 영역 화소. 트랜잭션 스냅샷에서 잘라 둔 사본이라 고쳐도 된다 */
  readonly piece: PixelBuffer;
  /** 누를 때 선택 영역이 있었는지. 있었으면 떼고 나서 옮긴 자리로 선택 영역을 옮긴다 */
  readonly hadSelection: boolean;
  dx: number;
  dy: number;
}

/** 활성 레이어·프레임. 숨긴 레이어면 경고를 보내고 null */
function moveTarget(ctx: ToolContext, state: EditorState): { layerId: LayerId; frameId: FrameId } | null {
  const layer = documentApi.findLayer(state.doc, state.activeLayerId);
  const frame = state.doc.frames[state.activeFrame];
  if (layer === undefined || frame === undefined) return null;
  if (!layer.visible) {
    ctx.dispatch({ type: 'notice.show', level: 'warn', text: HIDDEN_LAYER_TEXT });
    return null;
  }
  return { layerId: layer.id, frameId: frame.id };
}

function createMoveToolImpl(): Tool {
  let drag: MoveDrag | null = null;

  function live(): MoveDrag | null {
    if (drag === null) return null;
    if (!drag.tx.isActive()) {
      // 획 도중 실행 취소 등으로 밖에서 취소됐다. 이후 이벤트는 무시한다
      drag = null;
      return null;
    }
    return drag;
  }

  /** 셀을 누른 시점으로 되돌린 뒤 영역을 비우고 조각을 (dx, dy)만큼 옮겨 붙인다 */
  function shift(ctx: ToolContext, d: MoveDrag, p: PointerInput): void {
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    if (dx === d.dx && dy === d.dy) return;
    d.dx = dx;
    d.dy = dy;
    d.tx.restore();
    const cel = d.tx.cel(d.layerId, d.frameId);
    if (dx !== 0 || dy !== 0) {
      bufferApi.clearRect(cel, d.area);
      // 조각의 투명 화소가 도착 자리의 화소를 지우지 않도록 불투명 화소만 덮어쓴다
      bufferApi.paste(cel, d.piece, d.area.x + dx, d.area.y + dy, 'opaque-only');
    }
    ctx.invalidate();
  }

  return {
    id: 'move',
    cursor: 'move',
    down(ctx, p) {
      if (drag !== null) {
        drag.tx.cancel();
        drag = null;
      }
      const state = ctx.getState();
      const target = moveTarget(ctx, state);
      if (target === null) return;
      const { width, height } = state.doc;
      const sel = state.selection === null ? null : bufferApi.clipRect(state.selection, width, height);
      const area: Rect = sel ?? { x: 0, y: 0, w: width, h: height };
      const tx = ctx.history.beginTransaction('이동');
      // tx.snapshot은 트랜잭션이 보관한 버퍼라 읽기만 한다. crop은 새 버퍼를 만든다
      const piece = bufferApi.crop(tx.snapshot(target.layerId, target.frameId), area);
      drag = {
        tx,
        layerId: target.layerId,
        frameId: target.frameId,
        start: { x: p.x, y: p.y },
        area,
        piece,
        hadSelection: sel !== null,
        dx: 0,
        dy: 0,
      };
    },
    move(ctx, p) {
      const d = live();
      if (d === null) return;
      shift(ctx, d, p);
    },
    up(ctx, p) {
      const d = live();
      if (d === null) return;
      shift(ctx, d, p);
      drag = null;
      // 이동 하나가 명령 하나다. 화소가 그대로면 기록하지 않는다
      d.tx.commit();
      if (!d.hadSelection || (d.dx === 0 && d.dy === 0)) return;
      // 선택 영역 위치는 히스토리 밖 상태다. 문서 밖으로 밀린 부분은 잘라 낸다
      const s = ctx.getState();
      const moved: Rect = { x: d.area.x + d.dx, y: d.area.y + d.dy, w: d.area.w, h: d.area.h };
      dispatchSelection(ctx, bufferApi.clipRect(moved, s.doc.width, s.doc.height));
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
    footprint() {
      // 이동은 칠하지 않으므로 커서 미리보기 화소가 없다
      return [];
    },
  };
}

export const createSelectTool: ToolFactory = () => createSelectToolImpl();
export const createMoveTool: ToolFactory = () => createMoveToolImpl();
