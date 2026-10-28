// 채우기 도구. 누르는 순간 한 번 채우고 바로 확정한다(채우기 한 번이 실행 취소 한 단계).
import { documentApi } from '../core/document';
import { fillApi } from '../core/fill';
import type { EditorState, FrameId, LayerId, Point } from '../core/types';
import type { PointerInput, Tool, ToolContext, ToolFactory } from './types';

const HIDDEN_LAYER_TEXT = '숨긴 레이어에는 그릴 수 없습니다';

interface Target {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
}

/** 활성 레이어×활성 프레임. 숨긴 레이어면 경고만 보내고 null */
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

export const createFillTool: ToolFactory = (): Tool => {
  let pressed = false;
  return {
    id: 'fill',
    cursor: 'crosshair',
    down(ctx: ToolContext, p: PointerInput): void {
      pressed = true;
      const state = ctx.getState();
      const target = paintTarget(ctx, state);
      if (target === null) return;
      const color = p.button === 2 ? state.secondary : state.primary;
      const tx = ctx.history.beginTransaction('채우기');
      const cel = tx.cel(target.layerId, target.frameId);
      // 판정 기준은 현재 셀이고 대칭은 적용하지 않는다(명세 2-3).
      // 시작 화소가 이미 같은 색이면 fill이 아무것도 바꾸지 않아 commit이 기록을 남기지 않는다
      const dirty = fillApi.fill(cel, { x: p.x, y: p.y }, color, {
        mode: state.toolOptions.fillMode,
        clip: state.selection,
      });
      if (dirty !== null) ctx.invalidate();
      tx.commit();
    },
    move(): void {
      // 채우기는 누른 순간 끝난다
    },
    up(): void {
      pressed = false;
    },
    cancel(): void {
      // down에서 이미 확정했으므로 되돌릴 것이 없다. 되돌리려면 실행 취소를 쓴다
      pressed = false;
    },
    isBusy(): boolean {
      return pressed;
    },
    footprint(_state: EditorState, p: Point): Point[] {
      return [{ x: p.x, y: p.y }];
    },
  };
};
