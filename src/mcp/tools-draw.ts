// MCP 도구 묶음 draw: 화소 격자 그리기, 실제 도구 획, 선택 영역, 외곽선·색 교체, 주 색·보조 색, 도구 옵션.
// Claude가 화면 대신 도구 이름과 JSON 인자로 그리므로, 범위 오류 문구에 허용 범위와 고칠 방법을 넣는다(아키텍처 13-2절).
// 도구 호출 하나는 실행 취소 기록을 최대 하나 남긴다. 선택·색·도구 옵션·효과 설정·활성 레이어·프레임처럼 기록이 남지 않는
// 상태 변경만 한 호출에서 여러 번 부른다.
// 처리 함수는 모두 withTarget을 거친다: acquire 뒤의 실패에 대상 변경 알림(targetSwitched)을 싣기 위해서다(B42, 결정 D61).
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰는 로그 함수를 부르지 않는다(stdout은 MCP 프로토콜 전용).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BRUSH_SIZES } from '../core/types';
import type { Action, ActionResult, BrushSize, HexColor, Point, ToolId, ToolOptions } from '../core/types';
import { STRICT_HEX_PATTERN } from '../debug/types';
import type { CelRef, DebugSummary, PixelMapLegend } from '../debug/types';
import { MCP_TOOL_GROUPS, MCP_TOOL_INFO } from './types';
import type { EditorTarget, McpToolDeps, McpToolGroup, McpToolKit, McpToolName, TargetAcquired } from './types';

/** z.enum에 객체를 넘기면 ToolId가 하나라도 빠졌을 때 타입 검사가 실패한다 */
const TOOL_ENUM: { readonly [K in ToolId]: K } = {
  pen: 'pen',
  eraser: 'eraser',
  fill: 'fill',
  line: 'line',
  rect: 'rect',
  ellipse: 'ellipse',
  eyedropper: 'eyedropper',
  select: 'select',
  move: 'move',
};

const SCOPE_DESC = '범위: cel(기본)·layer(모든 프레임)·frame(모든 레이어)·all';

const DESC = {
  draw_pixel_map:
    '문자 격자로 셀 화소를 한 번에 칠한다(실행 취소 한 단계). rows[j]의 i번째 문자가 화소 (x+i, y+j)이고 legend가 문자를 색으로 바꾼다. ' +
    "값이 null인 문자 칸은 그대로 두고, 투명으로 지우려면 '#00000000'. 선택 영역·대칭은 무시한다. " +
    '결과: pixelsChanged(바뀐 화소 수), revision, undoDepth. 읽기는 read_pixel_map, 확인은 view_image.',
  draw_stroke:
    '펜·지우개·채우기·직선·사각형·타원·스포이트·선택·이동 도구로 실제 획을 긋는다(실행 취소 한 단계). ' +
    '점 1개는 클릭, 2개는 시작·끝, 여러 개는 끌기 경로다. 브러시 크기·픽셀 퍼펙트·대칭·채우기 방식·도형 채움은 tool_set 값을 쓴다. ' +
    'color를 주면 주 색으로 정한 뒤 긋는다. 결과: activeLayerIndex, activeFrame, primary, selection.',
  selection_edit:
    '활성 레이어·프레임의 사각 선택 영역. set: x·y·width·height로 지정, all: 문서 전체, clear: 해제, ' +
    'delete: 선택 안 화소를 투명으로, move: 선택 안 화소(선택이 없으면 셀 전체)를 dx·dy만큼 옮긴다. ' +
    'delete·move는 실행 취소 한 단계. 결과: selection {x, y, w, h} 또는 null. 선택이 있으면 효과 도구도 그 안만 바꾼다.',
  effect_outline:
    '불투명 영역 둘레에 1화소 외곽선을 칠한다(실행 취소 한 단계). 준 값은 효과 설정에 남고, 생략한 값은 지금 설정' +
    "(처음: outside, 4, '#080808', cel)을 쓴다. 이중 외곽선은 '#080808' 다음 '#08f8f8'로 두 번 부른다. " +
    '선택 영역이 있으면 그 안만. 결과: effects(적용한 설정), notice(칠한 화소 수).',
  effect_replace_color:
    'from 색(RGBA가 모두 같은 화소)을 to 색으로 문서에서 직접 바꾼다(실행 취소 한 단계). ' +
    '원본 색 결과도 필요하면 먼저 export_sheet·project_save로 내보낸다. scope를 생략하면 지금 효과 설정(처음 cel)이다. ' +
    '선택 영역이 있으면 그 안만. 외곽선 색을 바꿔 팀 색 변형을 만들 때 쓴다. from과 to가 같으면 오류. ' +
    '결과: effects, notice(바꾼 화소 수).',
  color_set:
    '주 색·보조 색을 바꾼다. primary → secondary → swap 순서로 적용하고 하나 이상 준다. ' +
    '펜·도형·채우기는 주 색을 쓴다. 문서는 그대로라 실행 취소 기록이 없다. 결과: primary, secondary. ' +
    'draw_stroke의 color로도 주 색을 정할 수 있다.',
  tool_set:
    '선택 도구와 도구 옵션을 바꾼다(하나 이상). 옵션은 draw_stroke에도 그대로 쓰인다: brushSize(펜·지우개·직선), ' +
    'pixelPerfect(펜 L자 모서리 제거), fillMode(채우기), shapeFilled(사각형·타원 채움), symmetry(좌우 대칭). ' +
    '실행 취소 기록 없음. 결과: tool, toolOptions.',
} satisfies Readonly<Record<string, string>>;

/** 문서 크기 상한(512)에 맞춘 좌표 범위. 문서마다 다른 범위는 처리 함수에서 검사한다 */
const coord = (description: string) => z.number().int().min(0).max(511).describe(description);

function makeShapes(kit: McpToolKit) {
  const scope = z.enum(['cel', 'layer', 'frame', 'all']).optional().describe(SCOPE_DESC);
  return {
    draw_pixel_map: {
      rows: z.array(z.string().min(1).max(512)).min(1).max(512).describe('위에서 아래로 행 문자열. 모든 행이 같은 길이'),
      legend: z
        .record(z.string(), z.union([kit.schemas.color('칠할 색'), z.null()]))
        .describe('문자 하나 → 색, null이면 그 칸은 그대로'),
      x: coord('격자 왼쪽 위 x(기본 0)').optional(),
      y: coord('격자 왼쪽 위 y(기본 0)').optional(),
      layer: kit.schemas.layer(),
      frame: kit.schemas.frame(),
    },
    draw_stroke: {
      tool: z.enum(TOOL_ENUM).describe('쓸 도구'),
      points: z
        .array(z.object({ x: coord('x(오른쪽으로 증가)'), y: coord('y(아래로 증가)') }))
        .min(1)
        .max(4096)
        .describe('점 목록. 왼쪽 위 (0,0) 기준 정수 좌표'),
      color: kit.schemas.color('먼저 주 색으로 정할 색(생략: 지금 주 색)').optional(),
      layer: kit.schemas.layer(),
      frame: kit.schemas.frame(),
    },
    selection_edit: {
      op: z.enum(['set', 'all', 'clear', 'delete', 'move']).describe('동작'),
      x: coord('set: 왼쪽 위 x').optional(),
      y: coord('set: 왼쪽 위 y').optional(),
      width: z.number().int().min(1).max(512).optional().describe('set: 너비(화소)'),
      height: z.number().int().min(1).max(512).optional().describe('set: 높이(화소)'),
      dx: z.number().int().min(-511).max(511).optional().describe('move: 가로 이동(오른쪽 +)'),
      dy: z.number().int().min(-511).max(511).optional().describe('move: 세로 이동(아래 +)'),
    },
    effect_outline: {
      placement: z.enum(['outside', 'inside']).optional().describe('outside(바깥쪽) 또는 inside(안쪽)'),
      neighbors: z.literal([4, 8]).optional().describe('4(상하좌우) 또는 8(대각선 포함)'),
      color: kit.schemas.color('외곽선 색').optional(),
      scope,
    },
    effect_replace_color: {
      from: kit.schemas.color('바꿀 색'),
      to: kit.schemas.color('새 색'),
      scope,
    },
    color_set: {
      primary: kit.schemas.color('주 색').optional(),
      secondary: kit.schemas.color('보조 색').optional(),
      swap: z.boolean().optional().describe('true면 주 색과 보조 색을 맞바꾼다'),
    },
    tool_set: {
      tool: z.enum(TOOL_ENUM).optional().describe('선택할 도구'),
      brushSize: z.number().int().min(1).max(4).optional().describe('브러시 크기 1~4'),
      pixelPerfect: z.boolean().optional().describe('펜 픽셀 퍼펙트(크기 1에서만)'),
      fillMode: z.enum(['contiguous', 'global']).optional().describe('contiguous(이어진 영역)·global(같은 색 전체)'),
      shapeFilled: z.boolean().optional().describe('사각형·타원 안을 채운다'),
      symmetry: z.boolean().optional().describe('좌우 대칭 그리기'),
      symmetryAxis2: z
        .number()
        .int()
        .min(0)
        .max(1022)
        .nullable()
        .optional()
        .describe('대칭 축 x의 두 배 0~2(W−1), null은 가운데'),
    },
  };
}

type Shapes = ReturnType<typeof makeShapes>;
type ArgsOf<K extends keyof Shapes> = z.infer<z.ZodObject<Shapes[K]>>;

function annotationsFor(name: McpToolName): ToolAnnotations {
  const info = MCP_TOOL_INFO[name];
  return info.readOnly ? { readOnlyHint: true } : { destructiveHint: info.destructive };
}

/** 액션 결과가 ok인데 붙은 문구(변화 없음 등). Claude가 값이 적용됐는지 판단하도록 결과에 넣는다 */
function messageBody(messages: readonly (string | undefined)[]): { message?: string } {
  const list = messages.filter((m): m is string => typeof m === 'string' && m.length > 0);
  return list.length === 0 ? {} : { message: list.join(' ') };
}

function okMessage(r: ActionResult): string | undefined {
  return r.ok ? r.message : undefined;
}

function failText(r: ActionResult, what: string): string {
  return r.message ?? `${what}에 실패했다(이유 없음)`;
}

/** 셀 지정. 실시간 대상은 JSON으로 보내므로 없는 값은 키를 넣지 않는다 */
function celRef(layer: number | undefined, frame: number | undefined): CelRef {
  if (layer !== undefined && frame !== undefined) return { layer, frame };
  if (layer !== undefined) return { layer };
  if (frame !== undefined) return { frame };
  return {};
}

const strictHex = new RegExp(STRICT_HEX_PATTERN);

function isHexColor(s: string): s is HexColor {
  return strictHex.test(s);
}

/**
 * 스키마가 이미 색 형식을 검사했지만 값의 타입은 string이라 HexColor로 좁힌다. 형식이 틀린 값이 오면
 * 스키마와 같은 색 형식 문구로 실패한다. Object.fromEntries는 '__proto__' 같은 키도 자기 속성으로 만든다
 */
function toLegend(legend: Readonly<Record<string, string | null>>, kit: McpToolKit): PixelMapLegend {
  return Object.fromEntries(
    Object.entries(legend).map(([k, v]): [string, HexColor | null] => {
      if (v === null) return [k, null];
      if (isHexColor(v)) return [k, v];
      // hexToRgba가 스키마와 같은 색 형식 문구로 던진다. 던지지 않는 경우에 대비해 범례 문자를 넣은 문구를 둔다
      kit.hexToRgba(v);
      throw new Error(`범례 '${k}'의 값 '${v}'은 색 형식이 아니다`);
    }),
  );
}

function toBrushSize(n: number): BrushSize | undefined {
  return BRUSH_SIZES.find((b) => b === n);
}

/** 숫자 끝자리 읽는 소리에 받침이 없으면(2 이, 4 사, 5 오, 9 구) '가', 있으면 '이'(tool-kit 문구와 같은 규칙) */
function particle(n: number): '이' | '가' {
  const last = String(Math.abs(n)).slice(-1);
  return ['2', '4', '5', '9'].includes(last) ? '가' : '이';
}

async function runOk(t: EditorTarget, action: Action, what: string, kit: McpToolKit): Promise<ActionResult> {
  const r = await t.run(action);
  kit.expectOk(r, what);
  return r;
}

function register(server: McpServer, deps: McpToolDeps): readonly McpToolName[] {
  const { router, kit } = deps;
  const shapes = makeShapes(kit);
  const registered: McpToolName[] = [];

  const config = <K extends keyof Shapes>(name: K) => ({
    title: MCP_TOOL_INFO[name].title,
    description: DESC[name],
    inputSchema: shapes[name],
    annotations: annotationsFor(name),
  });

  /**
   * 처리 순서 공통부(아키텍처 13-2절 1): 대상 고르기 → 나머지는 afterAcquire 안에서 호출 전 요약부터 한다.
   * router는 대상이 바뀐 사실을 이 acquire에서 한 번만 알려 주므로, 그 뒤의 실패는 모두 kit.fail(문구, acq)로 돌려주고
   * 던진 Error(탭 응답 없음, 훅 Error, expectOk)는 afterAcquire가 acq와 함께 실패 결과로 바꾼다(B42).
   * 입력만 보는 검사도 acquire 뒤에 둔다. 앞에 두면 그 실패가 acquire를 건너뛰어 대상이 바뀐 사실이 다음 호출로 밀린다
   */
  const withTarget = (
    name: McpToolName,
    body: (acq: TargetAcquired, t: EditorTarget, before: DebugSummary) => Promise<CallToolResult>,
  ): Promise<CallToolResult> => {
    const acq = router.acquire(name);
    return kit.afterAcquire(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      return body(acq, t, before);
    });
  };

  // ── draw_pixel_map ──
  server.registerTool(
    'draw_pixel_map',
    config('draw_pixel_map'),
    kit.guard(async (args: ArgsOf<'draw_pixel_map'>) =>
      withTarget('draw_pixel_map', async (acq, t, before) => {
        const celErr = kit.layerError(before, args.layer) ?? kit.frameError(before, args.frame);
        if (celErr !== null) return kit.fail(celErr, acq);
        const r = await t.drawPixelMap(
          { rows: args.rows, legend: toLegend(args.legend, kit), x: args.x ?? 0, y: args.y ?? 0 },
          celRef(args.layer, args.frame),
        );
        if (!r.ok) return kit.fail(failText(r, '격자 그리기'), acq);
        // 공통 필드 changed는 revision이 바뀌었는지(boolean)라, 바뀐 화소 수는 이름을 달리한다
        return kit.ok(acq, { ...(await kit.changeInfo(t, before)), pixelsChanged: r.changed, ...messageBody([r.message]) });
      }),
    ),
  );
  registered.push('draw_pixel_map');

  // ── draw_stroke ──
  server.registerTool(
    'draw_stroke',
    config('draw_stroke'),
    kit.guard(async (args: ArgsOf<'draw_stroke'>) =>
      withTarget('draw_stroke', async (acq, t, before) => {
        const celErr = kit.layerError(before, args.layer) ?? kit.frameError(before, args.frame);
        if (celErr !== null) return kit.fail(celErr, acq);
        const points: Point[] = args.points.map((p) => ({ x: p.x, y: p.y }));
        for (let i = 0; i < points.length; i++) {
          const err = kit.pointError(before, points[i], `points[${i}]`);
          if (err !== null) return kit.fail(err, acq);
        }
        // 활성 레이어·프레임·주 색은 실행 취소 기록이 아니라 획과 함께 불러도 한 단계다
        if (args.layer !== undefined && args.layer !== before.activeLayerIndex) {
          await runOk(t, { type: 'layer.select', layerId: before.layers[args.layer].id }, '레이어 선택', kit);
        }
        if (args.frame !== undefined && args.frame !== before.activeFrame) {
          await runOk(t, { type: 'frame.select', index: args.frame }, '프레임 선택', kit);
        }
        if (args.color !== undefined) {
          await runOk(t, { type: 'color.setPrimary', color: kit.hexToRgba(args.color) }, '주 색 지정', kit);
        }
        const r = await t.stroke(args.tool, points);
        if (!r.ok) return kit.fail(failText(r, `도구 ${args.tool}`), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, {
          ...info,
          tool: args.tool,
          activeLayerIndex: after.activeLayerIndex,
          activeFrame: after.activeFrame,
          primary: after.primary,
          selection: after.selection,
          ...messageBody([r.message]),
        });
      }),
    ),
  );
  registered.push('draw_stroke');

  // ── selection_edit ──
  server.registerTool(
    'selection_edit',
    config('selection_edit'),
    kit.guard(async (args: ArgsOf<'selection_edit'>) =>
      withTarget('selection_edit', async (acq, t, before) => {
        const { op } = args;
        const W = before.width;
        const H = before.height;
        const rectFields = { x: args.x, y: args.y, width: args.width, height: args.height };
        const moveFields = { dx: args.dx, dy: args.dy };
        const given = (fields: Record<string, number | undefined>): string[] =>
          Object.entries(fields)
            .filter(([, v]) => v !== undefined)
            .map(([k]) => k);
        // op가 쓰지 않는 필드를 무시하면 Claude가 값이 적용됐다고 오해하므로 막는다
        const unused = [...(op === 'set' ? [] : given(rectFields)), ...(op === 'move' ? [] : given(moveFields))];
        if (unused.length > 0) {
          const hint = op === 'set' ? '(dx·dy는 op move에서 쓴다)' : op === 'move' ? '(x·y·width·height는 op set에서 쓴다)' : '';
          return kit.fail(`op '${op}'는 ${unused.join(', ')}를 받지 않는다${hint}`, acq);
        }

        let r: ActionResult;
        if (op === 'set') {
          const { x, y, width, height } = args;
          if (x === undefined || y === undefined || width === undefined || height === undefined) {
            const missing = Object.entries(rectFields)
              .filter(([, v]) => v === undefined)
              .map(([k]) => k);
            return kit.fail(`op 'set'에는 x, y, width, height가 모두 필요하다(빠진 값: ${missing.join(', ')})`, acq);
          }
          if (x >= W || y >= H) {
            return kit.fail(
              `선택 사각형의 왼쪽 위 (${x}, ${y})${particle(y)} 문서 ${W}×${H} 밖이라 겹치는 칸이 없다. x는 0~${W - 1}, y는 0~${H - 1}이어야 한다`,
              acq,
            );
          }
          r = await t.run({ type: 'selection.set', rect: { x, y, w: width, h: height } });
        } else if (op === 'all') {
          r = await t.run({ type: 'selection.selectAll' });
        } else if (op === 'clear') {
          r = await t.run({ type: 'selection.clear' });
        } else if (op === 'delete') {
          if (before.selection === null) {
            return kit.fail("선택 영역이 없어 지울 것이 없다. 먼저 selection_edit {op: 'set' 또는 'all'}로 선택한다", acq);
          }
          r = await t.run({ type: 'selection.delete' });
        } else {
          const { dx, dy } = args;
          if (dx === undefined || dy === undefined) {
            return kit.fail("op 'move'에는 dx와 dy가 모두 필요하다(움직이지 않는 축은 0)", acq);
          }
          if (dx === 0 && dy === 0) return kit.fail('dx와 dy가 모두 0이라 옮길 것이 없다', acq);
          if (Math.abs(dx) > W - 1 || Math.abs(dy) > H - 1) {
            return kit.fail(
              `이동량 (dx ${dx}, dy ${dy})${particle(dy)} 범위 밖이다. dx는 -${W - 1}~${W - 1}, dy는 -${H - 1}~${H - 1}이어야 한다(문서 ${W}×${H})`,
              acq,
            );
          }
          // 이동 도구는 누른 점과 뗀 점의 차이만큼 옮긴다. 두 점이 모두 문서 안이 되도록 반대쪽 가장자리에서 시작한다
          const sx = dx < 0 ? W - 1 : 0;
          const sy = dy < 0 ? H - 1 : 0;
          r = await t.stroke('move', [
            { x: sx, y: sy },
            { x: sx + dx, y: sy + dy },
          ]);
        }
        if (!r.ok) return kit.fail(failText(r, `선택 영역 ${op}`), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, selection: after.selection, ...messageBody([r.message]) });
      }),
    ),
  );
  registered.push('selection_edit');

  // ── effect_outline ──
  server.registerTool(
    'effect_outline',
    config('effect_outline'),
    kit.guard(async (args: ArgsOf<'effect_outline'>) =>
      withTarget('effect_outline', async (acq, t, before) => {
        const cur = before.effects;
        if (args.placement !== undefined || args.neighbors !== undefined || args.color !== undefined || args.scope !== undefined) {
          // effects.set은 실행 취소 기록이 아니다. 적용(outline.apply)이 이 호출의 유일한 기록이다
          const outline = {
            placement: args.placement ?? cur.outline.placement,
            neighbors: args.neighbors ?? cur.outline.neighbors,
            color: kit.hexToRgba(args.color ?? cur.outline.color),
          };
          await runOk(t, { type: 'effects.set', patch: { outline, scope: args.scope ?? cur.scope } }, '효과 설정', kit);
        }
        const r = await t.run({ type: 'outline.apply' });
        if (!r.ok) return kit.fail(failText(r, '외곽선'), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, effects: after.effects, ...messageBody([r.message]) });
      }),
    ),
  );
  registered.push('effect_outline');

  // ── effect_replace_color ──
  server.registerTool(
    'effect_replace_color',
    config('effect_replace_color'),
    kit.guard(async (args: ArgsOf<'effect_replace_color'>) =>
      withTarget('effect_replace_color', async (acq, t, before) => {
        const from = kit.hexToRgba(args.from);
        const to = kit.hexToRgba(args.to);
        // 액션도 같은 색을 거부하지만, 그 전에 효과 설정이 바뀌지 않도록 먼저 막는다('#ABCDEF'와 '#abcdefff'도 같은 색)
        if (from.r === to.r && from.g === to.g && from.b === to.b && from.a === to.a) {
          return kit.fail(`from과 to가 같은 색(${args.from}, ${args.to})이라 바꿀 것이 없다. 다른 색을 준다`, acq);
        }
        const scope = args.scope ?? before.effects.scope;
        await runOk(t, { type: 'effects.set', patch: { replace: { from, to }, scope } }, '효과 설정', kit);
        const r = await t.run({ type: 'colorReplace.apply' });
        if (!r.ok) return kit.fail(failText(r, '색 교체'), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, effects: after.effects, ...messageBody([r.message]) });
      }),
    ),
  );
  registered.push('effect_replace_color');

  // ── color_set ──
  server.registerTool(
    'color_set',
    config('color_set'),
    kit.guard(async (args: ArgsOf<'color_set'>) =>
      withTarget('color_set', async (acq, t, before) => {
        if (args.primary === undefined && args.secondary === undefined && args.swap !== true) {
          return kit.fail('바꿀 값이 없다. primary·secondary(색) 또는 swap: true 중 하나 이상을 준다', acq);
        }
        const messages: (string | undefined)[] = [];
        if (args.primary !== undefined) {
          const r = await runOk(t, { type: 'color.setPrimary', color: kit.hexToRgba(args.primary) }, '주 색', kit);
          messages.push(okMessage(r));
        }
        if (args.secondary !== undefined) {
          const r = await runOk(t, { type: 'color.setSecondary', color: kit.hexToRgba(args.secondary) }, '보조 색', kit);
          messages.push(okMessage(r));
        }
        if (args.swap === true) await runOk(t, { type: 'color.swap' }, '색 맞바꾸기', kit);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, primary: after.primary, secondary: after.secondary, ...messageBody(messages) });
      }),
    ),
  );
  registered.push('color_set');

  // ── tool_set ──
  server.registerTool(
    'tool_set',
    config('tool_set'),
    kit.guard(async (args: ArgsOf<'tool_set'>) =>
      withTarget('tool_set', async (acq, t, before) => {
        const patch: { -readonly [K in keyof ToolOptions]?: ToolOptions[K] } = {};
        if (args.brushSize !== undefined) {
          const size = toBrushSize(args.brushSize);
          if (size === undefined) return kit.fail(`brushSize ${args.brushSize}는 받지 않는다. 1~4 정수를 준다`, acq);
          patch.brushSize = size;
        }
        if (args.pixelPerfect !== undefined) patch.pixelPerfect = args.pixelPerfect;
        if (args.fillMode !== undefined) patch.fillMode = args.fillMode;
        if (args.shapeFilled !== undefined) patch.shapeFilled = args.shapeFilled;
        if (args.symmetry !== undefined) patch.symmetry = args.symmetry;
        if (args.symmetryAxis2 !== undefined) {
          const max = 2 * (before.width - 1);
          if (args.symmetryAxis2 !== null && args.symmetryAxis2 > max) {
            return kit.fail(
              `symmetryAxis2 ${args.symmetryAxis2}${particle(args.symmetryAxis2)} 범위 밖이다. 0~${max}(축 x 위치의 두 배, 문서 너비 ${before.width}) 또는 null(가운데)을 준다`,
              acq,
            );
          }
          patch.symmetryAxis2 = args.symmetryAxis2;
        }
        const hasPatch = Object.keys(patch).length > 0;
        if (args.tool === undefined && !hasPatch) {
          return kit.fail(
            '바꿀 값이 없다. tool, brushSize, pixelPerfect, fillMode, shapeFilled, symmetry, symmetryAxis2 중 하나 이상을 준다',
            acq,
          );
        }
        const messages: (string | undefined)[] = [];
        if (args.tool !== undefined) messages.push(okMessage(await runOk(t, { type: 'tool.select', tool: args.tool }, '도구 선택', kit)));
        if (hasPatch) messages.push(okMessage(await runOk(t, { type: 'toolOptions.set', patch }, '도구 옵션', kit)));
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, tool: after.tool, toolOptions: after.toolOptions, ...messageBody(messages) });
      }),
    ),
  );
  registered.push('tool_set');

  // 계약 목록과 등록 순서가 어긋나면 서버 조립(create-server)이 이름 집합 검사로 잡지만, 여기서 먼저 알린다
  const expected = MCP_TOOL_GROUPS.draw;
  if (expected.length !== registered.length || expected.some((n, i) => registered[i] !== n)) {
    throw new Error(`draw 묶음 등록 목록이 계약과 다르다: ${registered.join(', ')}`);
  }
  return registered;
}

export const drawTools: McpToolGroup = { id: 'draw', register };
