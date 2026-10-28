// tools 계약 파일: 도구 인터페이스와 도구가 받는 문맥.
// 설계 담당(editor-architect)만 고친다. 타입·인터페이스·상수만 둔다.
//
// 내보내기 규칙: 도구 파일은 ToolFactory 타입 상수를 내보낸다.
//   src/tools/pen.ts        → createPenTool, createEraserTool
//   src/tools/bucket.ts     → createFillTool
//   src/tools/eyedropper.ts → createEyedropperTool
//   src/tools/shapes.ts     → createLineTool, createRectTool, createEllipseTool
//   src/tools/select.ts     → createSelectTool, createMoveTool
//   src/tools/registry.ts   → export const toolRegistryApi: ToolRegistryApi
import type { ActionResult, CoreAction, EditorState, History, Point, ToolId } from '../core/types';

/** 화소 좌표로 바꾼 포인터 입력. x, y는 Math.floor로 구한 정수이며 캔버스 밖 값일 수 있다 */
export interface PointerInput extends Point {
  /** 0: 왼쪽 버튼(주 색), 2: 오른쪽 버튼(보조 색) */
  readonly button: 0 | 2;
  readonly shift: boolean;
  /** Ctrl 또는 Cmd */
  readonly ctrl: boolean;
  readonly alt: boolean;
}

/**
 * 도구가 쓰는 문맥. 도구는 문서를 직접 고치지 않고 history.beginTransaction()으로 받은 셀만 고친다.
 * 문서 밖 상태(색, 선택 영역, 알림)는 dispatch로 바꾼다.
 */
export interface ToolContext {
  getState(): EditorState;
  /** 현재 문서의 히스토리(문서가 바뀌면 다른 객체가 되므로 매번 읽는다) */
  readonly history: History;
  dispatch(action: CoreAction): ActionResult;
  /** 트랜잭션 중 셀을 고친 뒤 화면을 다시 그리게 한다(EditorStore.notifyLivePixels) */
  invalidate(): void;
}

/**
 * 도구 하나. 상태(누르고 있는지, 시작점, 트랜잭션)는 팩토리가 만든 객체 안에 둔다.
 * 규칙:
 * - down에서 시작한 작업은 up에서 commit하고, cancel에서 되돌린다. 획(Stroke) 하나가 트랜잭션 하나이고 실행 취소 한 단계다.
 * - move·up 때 자신이 연 트랜잭션이 비활성(밖에서 취소됨)이면 그 뒤 이벤트를 무시하고 대기 상태로 돌아간다.
 * - 활성 레이어가 숨김이면 화소를 바꾸는 도구는 아무것도 하지 않고 notice.show(warn)를 보낸다.
 */
export interface Tool {
  readonly id: ToolId;
  /** CSS cursor 값 */
  readonly cursor: string;
  down(ctx: ToolContext, p: PointerInput): void;
  move(ctx: ToolContext, p: PointerInput): void;
  up(ctx: ToolContext, p: PointerInput): void;
  cancel(ctx: ToolContext): void;
  /** down 이후 up·cancel 전이면 true */
  isBusy(): boolean;
  /** 커서 미리보기로 칠해 보일 화소(브러시 크기·대칭 반영). 캔버스 밖 점도 포함할 수 있다 */
  footprint(state: EditorState, p: Point): Point[];
}

export type ToolFactory = () => Tool;
export type ToolRegistry = Readonly<Record<ToolId, Tool>>;

/** src/tools/registry.ts */
export interface ToolRegistryApi {
  /** TOOL_IDS의 모든 도구를 팩토리로 새로 만든다 */
  create(): ToolRegistry;
}

/** Alt를 누른 채 누르면 스포이트로 바꿔 처리하는 도구 */
export const ALT_EYEDROPPER_TOOLS: readonly ToolId[] = ['pen', 'eraser', 'fill', 'line', 'rect', 'ellipse'];
