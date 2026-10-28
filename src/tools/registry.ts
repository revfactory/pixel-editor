// 도구 등록부. TOOL_IDS의 도구 아홉 개를 팩토리로 새로 만들어 id → 도구 객체 표로 묶는다.
// 캔버스 입력과 디버그 훅이 같은 표의 같은 객체를 써야 자동화 획과 마우스 획이 같은 도구 상태를 거친다(경계 B19, B32).
import type { ToolId } from '../core/types';
import { createFillTool } from './bucket';
import { createEyedropperTool } from './eyedropper';
import { createEraserTool, createPenTool } from './pen';
import { createMoveTool, createSelectTool } from './select';
import { createEllipseTool, createLineTool, createRectTool } from './shapes';
import type { Tool, ToolFactory, ToolRegistry, ToolRegistryApi } from './types';

/** ToolId마다 팩토리 하나. Record로 두어 ToolId가 늘면 여기서 타입 검사가 실패한다 */
const FACTORIES: Readonly<Record<ToolId, ToolFactory>> = {
  pen: createPenTool,
  eraser: createEraserTool,
  fill: createFillTool,
  eyedropper: createEyedropperTool,
  line: createLineTool,
  rect: createRectTool,
  ellipse: createEllipseTool,
  select: createSelectTool,
  move: createMoveTool,
};

/** 팩토리가 다른 id의 도구를 돌려주면 단축키·툴바 선택과 실제 동작이 어긋나므로 만들 때 바로 막는다 */
function build(id: ToolId): Tool {
  const tool = FACTORIES[id]();
  if (tool.id !== id) throw new Error(`도구 등록부: '${id}' 팩토리가 '${tool.id}' 도구를 만들었습니다.`);
  return tool;
}

function create(): ToolRegistry {
  const registry: Record<ToolId, Tool> = {
    pen: build('pen'),
    eraser: build('eraser'),
    fill: build('fill'),
    eyedropper: build('eyedropper'),
    line: build('line'),
    rect: build('rect'),
    ellipse: build('ellipse'),
    select: build('select'),
    move: build('move'),
  };
  // 표를 고정해 소비자(캔버스 입력·디버그 훅)가 도구 객체를 바꿔 끼우지 못하게 한다
  return Object.freeze(registry);
}

export const toolRegistryApi: ToolRegistryApi = { create };
