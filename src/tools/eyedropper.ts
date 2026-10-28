// 스포이트. 보이는 레이어를 합성한 색을 읽어 주 색·보조 색을 바꾼다. 셀과 히스토리는 건드리지 않는다.
// 외곽선·몸 레이어를 나눠 그릴 때 다른 레이어의 색을 바로 집을 수 있도록 활성 셀이 아니라 합성 결과를 읽는다.
import { bufferApi } from '../core/buffer';
import { compositeApi } from '../core/composite';
import type { EditorState, PixelBuffer, Point, RGBA } from '../core/types';
import type { PointerInput, Tool, ToolContext, ToolFactory } from './types';

export const createEyedropperTool: ToolFactory = (): Tool => {
  let pressed = false;
  /** down 때 한 번 합성한 결과. 끄는 동안 화소마다 다시 합성하지 않는다(스포이트는 문서를 바꾸지 않는다) */
  let image: PixelBuffer | null = null;

  function pick(ctx: ToolContext, p: PointerInput): void {
    if (image === null) return;
    // 문서 밖 좌표는 투명으로 읽히므로 알파 검사에서 함께 걸러진다
    const c = bufferApi.get(image, p.x, p.y);
    if (c.a === 0) return;
    const color: RGBA = { r: c.r, g: c.g, b: c.b, a: c.a };
    if (p.button === 2) ctx.dispatch({ type: 'color.setSecondary', color });
    else ctx.dispatch({ type: 'color.setPrimary', color });
  }

  function release(): void {
    pressed = false;
    image = null;
  }

  return {
    id: 'eyedropper',
    cursor: 'crosshair',
    down(ctx: ToolContext, p: PointerInput): void {
      release();
      pressed = true;
      const state = ctx.getState();
      const f = state.activeFrame;
      if (!Number.isInteger(f) || f < 0 || f >= state.doc.frames.length) return;
      image = compositeApi.compositeFrame(state.doc, f);
      pick(ctx, p);
    },
    move(ctx: ToolContext, p: PointerInput): void {
      if (!pressed) return;
      pick(ctx, p);
    },
    up(): void {
      release();
    },
    cancel(): void {
      // 바꾼 색은 되돌리지 않는다. 색 변경은 실행 취소 대상이 아닌 편집 상태다
      release();
    },
    isBusy(): boolean {
      return pressed;
    },
    footprint(_state: EditorState, p: Point): Point[] {
      return [{ x: p.x, y: p.y }];
    },
  };
};
