// MCP 도구 묶음 struct: 레이어·프레임·팔레트 편집과 화면 보기·어니언 스킨·미리보기 설정(아키텍처 13-3절).
// 같은 대상의 액션을 op 하나로 묶었다. 입력 스키마 최상위에 유니언을 둘 수 없어 op별 필드는 모두 선택 필드로 두고,
// 처리 함수에서 op마다 쓰는 값을 검사한다. 쓰지 않는 값을 조용히 무시하면 Claude가 그 값이 적용됐다고 오해하기 때문이다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰는 로그 함수를 부르지 않는다(stdout은 MCP 프로토콜 전용).
// (개정 6) 처리 순서는 아키텍처 13-2절 1이다: 대상과 관계없는 입력 검사 → router.acquire → kit.afterAcquire 안에서 나머지.
// acquire 뒤의 실패는 모두 kit.fail(문구, acq)로 돌려준다. router는 대상이 바뀐 사실을 acquire 한 번에만 알려 주므로,
// 실패 결과에서 빠지면 Claude가 다른 문서를 고치는 줄 모른다(B42, 결정 D61).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { FRAME_DURATION_MAX, FRAME_DURATION_MIN, PREVIEW_SCALES, ZOOM_LEVELS } from '../core/types';
import type { Action, ActionResult, PreviewBackground, PreviewScale, RGBA } from '../core/types';
import { STRICT_HEX_PATTERN } from '../debug/types';
import type { DebugSummary } from '../debug/types';
import { MCP_TOOL_GROUPS, MCP_TOOL_INFO } from './types';
import type { McpResultBody, McpToolDeps, McpToolGroup, McpToolName } from './types';

const strictHex = new RegExp(STRICT_HEX_PATTERN);

// ─────────────────────────────────────────────────────────────
// op별 필드 검사
// ─────────────────────────────────────────────────────────────

/** op 하나가 쓰는 필드. need는 반드시, may는 생략 가능, some은 그중 하나 이상 */
interface OpFields<F extends string> {
  readonly need?: readonly F[];
  readonly may?: readonly F[];
  readonly some?: readonly F[];
}

type OpRules<Op extends string, F extends string> = Readonly<Record<Op, OpFields<F>>>;

function allowedFields<F extends string>(rule: OpFields<F>): readonly F[] {
  return [...(rule.need ?? []), ...(rule.may ?? []), ...(rule.some ?? [])];
}

/** 오류 문구 끝에 붙이는 op별 사용법. Claude가 한 번에 고쳐 다시 부를 수 있게 모든 op를 보여 준다 */
function usage<Op extends string, F extends string>(ops: readonly Op[], rules: OpRules<Op, F>): string {
  const parts = ops.map((op) => {
    const r = rules[op];
    const bits: string[] = [];
    if (r.need !== undefined && r.need.length > 0) bits.push(r.need.join(', '));
    if (r.may !== undefined && r.may.length > 0) bits.push(`${r.may.join(', ')} 생략 가능`);
    if (r.some !== undefined && r.some.length > 0) bits.push(`${r.some.join('·')} 중 하나 이상`);
    return `${op}(${bits.length > 0 ? bits.join('; ') : '없음'})`;
  });
  return `op별로 쓰는 값: ${parts.join(', ')}`;
}

/**
 * op가 받지 않는 값, 빠진 필수 값, "하나 이상" 조건을 한꺼번에 검사한다. 문제가 없으면 null.
 * values에는 op를 뺀 입력 필드를 모두 넣는다(값이 undefined면 주지 않은 것으로 본다)
 */
function opProblem<Op extends string, F extends string>(
  op: Op,
  ops: readonly Op[],
  fields: readonly F[],
  values: Readonly<Record<F, unknown>>,
  rules: OpRules<Op, F>,
): string | null {
  const rule = rules[op];
  const allowed = allowedFields(rule);
  const given = fields.filter((f) => values[f] !== undefined);
  const problems: string[] = [];

  const extra = given.filter((f) => !allowed.includes(f));
  if (extra.length > 0) {
    // 그 값을 쓰는 op를 알려 주어 Claude가 다른 op로 나눠 부르게 한다
    const where = extra.map((f) => {
      const users = ops.filter((o) => allowedFields(rules[o]).includes(f)).map((o) => `'${o}'`);
      return `${f} 값을 쓰는 op: ${users.join(', ')}`;
    });
    problems.push(`op '${op}'에서는 ${extra.join(', ')} 값을 받지 않는다(${where.join('; ')}).`);
  }
  const missing = (rule.need ?? []).filter((f) => values[f] === undefined);
  if (missing.length > 0) problems.push(`op '${op}'에는 ${missing.join(', ')} 값이 필요하다.`);
  const some = rule.some ?? [];
  if (some.length > 0 && !some.some((f) => values[f] !== undefined)) {
    problems.push(`op '${op}'에는 ${some.join(', ')} 중 하나 이상이 필요하다.`);
  }
  if (problems.length === 0) return null;
  return `${problems.join(' ')} ${usage(ops, rules)}`;
}

/** opProblem을 통과한 뒤에 필수 값을 꺼낸다. 통과했다면 여기서 던지는 일은 없다 */
function present<T>(value: T | undefined, field: string, op: string): T {
  if (value === undefined) throw new Error(`op '${op}'에는 ${field} 값이 필요하다.`);
  return value;
}

/** 실행 시점에 정해지는 위치 범위(레이어·프레임·팔레트 개수) 밖이면 문구, 안이면 null */
function positionError(field: string, value: number | undefined, count: number, what: string): string | null {
  if (value === undefined || (value >= 0 && value < count)) return null;
  if (count === 0) return `${field}(${value})를 쓸 수 없다. ${what}에 항목이 없다(0개).`;
  return `${field}(${value})가 범위 밖이다. ${what} 인덱스는 0~${count - 1}이다(모두 ${count}개, 0부터).`;
}

function failMessage(r: ActionResult): string {
  return r.message ?? '요청을 처리하지 못했다(이유 문구 없음).';
}

/** 액션이 ok=true인데 문구가 있으면(변화 없음 등) 결과에 그대로 싣는다 */
function messageBody(r: ActionResult): McpResultBody {
  return r.message === undefined ? {} : { message: r.message };
}

// ─────────────────────────────────────────────────────────────
// 팔레트 중복 색(결정 D66): 같은 RGBA는 팔레트에 한 번만 둔다
// ─────────────────────────────────────────────────────────────

function sameRgba(a: RGBA, b: RGBA): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

/** 같은 색은 첫 위치만 남긴다. '#080808'과 '#080808ff'처럼 문자열이 달라도 RGBA가 같으면 같은 색이다 */
function uniqueColors(colors: readonly RGBA[]): { readonly colors: readonly RGBA[]; readonly skipped: number } {
  const out: RGBA[] = [];
  for (const c of colors) {
    if (!out.some((kept) => sameRgba(kept, c))) out.push(c);
  }
  return { colors: out, skipped: colors.length - out.length };
}

/**
 * summary().palette에서 index가 아닌 칸 중 color와 같은 색이 있는 첫 칸. 없으면 -1.
 * 요약 팔레트는 colorApi.toHex 결과라 늘 엄격한 형식이지만, 아닌 값이 와도 던지지 않고 건너뛴다
 */
function otherSlotOf(palette: readonly string[], index: number, color: RGBA, toRgba: (hex: string) => RGBA): number {
  return palette.findIndex((hex, i) => i !== index && strictHex.test(hex) && sameRgba(toRgba(hex), color));
}

// ─────────────────────────────────────────────────────────────
// 결과 값
// ─────────────────────────────────────────────────────────────

function layersBody(s: DebugSummary): McpResultBody {
  return {
    layers: s.layers.map((l, index) => ({ index, id: l.id, name: l.name, visible: l.visible, opacity: l.opacity })),
    activeLayerIndex: s.activeLayerIndex,
  };
}

function framesBody(s: DebugSummary): McpResultBody {
  return { frames: s.frames.map((f, index) => ({ index, duration: f.duration })), activeFrame: s.activeFrame };
}

// ─────────────────────────────────────────────────────────────
// 도구별 입력 형식과 op 규칙
// ─────────────────────────────────────────────────────────────

const LAYER_OPS = ['add', 'remove', 'move', 'select', 'set_props'] as const;
type LayerOp = (typeof LAYER_OPS)[number];
type LayerField = 'layer' | 'toIndex' | 'name' | 'visible' | 'opacity';
const LAYER_FIELDS: readonly LayerField[] = ['layer', 'toIndex', 'name', 'visible', 'opacity'];
const LAYER_RULES: OpRules<LayerOp, LayerField> = {
  add: {},
  remove: { may: ['layer'] },
  move: { need: ['layer', 'toIndex'] },
  select: { need: ['layer'] },
  set_props: { may: ['layer'], some: ['name', 'visible', 'opacity'] },
};
interface LayerEditArgs {
  readonly op: LayerOp;
  readonly layer?: number;
  readonly toIndex?: number;
  readonly name?: string;
  readonly visible?: boolean;
  readonly opacity?: number;
}

const FRAME_OPS = ['add', 'duplicate', 'remove', 'move', 'select', 'prev', 'next', 'set_duration'] as const;
type FrameOp = (typeof FRAME_OPS)[number];
type FrameField = 'frame' | 'to' | 'ms';
const FRAME_FIELDS: readonly FrameField[] = ['frame', 'to', 'ms'];
const FRAME_RULES: OpRules<FrameOp, FrameField> = {
  add: { may: ['frame'] },
  duplicate: { may: ['frame'] },
  remove: { may: ['frame'] },
  move: { need: ['to'], may: ['frame'] },
  select: { need: ['frame'] },
  prev: {},
  next: {},
  set_duration: { need: ['ms'], may: ['frame'] },
};
interface FrameEditArgs {
  readonly op: FrameOp;
  readonly frame?: number;
  readonly to?: number;
  readonly ms?: number;
}

const PALETTE_OPS = ['add', 'remove', 'move', 'update', 'set'] as const;
type PaletteOp = (typeof PALETTE_OPS)[number];
type PaletteField = 'color' | 'colors' | 'index' | 'to';
const PALETTE_FIELDS: readonly PaletteField[] = ['color', 'colors', 'index', 'to'];
const PALETTE_RULES: OpRules<PaletteOp, PaletteField> = {
  add: { need: ['color'] },
  remove: { need: ['index'] },
  move: { need: ['index', 'to'] },
  update: { need: ['index', 'color'] },
  set: { need: ['colors'] },
};
interface PaletteEditArgs {
  readonly op: PaletteOp;
  readonly color?: string;
  readonly colors?: readonly string[];
  readonly index?: number;
  readonly to?: number;
}

const VIEW_OPS = ['set', 'zoom_in', 'zoom_out', 'toggle_grid'] as const;
type ViewOp = (typeof VIEW_OPS)[number];
type ViewField = 'zoom' | 'panX' | 'panY' | 'showGrid';
const VIEW_FIELDS: readonly ViewField[] = ['zoom', 'panX', 'panY', 'showGrid'];
const VIEW_RULES: OpRules<ViewOp, ViewField> = {
  set: { some: ['zoom', 'panX', 'panY', 'showGrid'] },
  zoom_in: {},
  zoom_out: {},
  toggle_grid: {},
};
interface ViewSetArgs {
  readonly op?: ViewOp;
  readonly zoom?: number;
  readonly panX?: number;
  readonly panY?: number;
  readonly showGrid?: boolean;
}

const ONION_OPS = ['set', 'toggle'] as const;
type OnionOp = (typeof ONION_OPS)[number];
type OnionField = 'enabled' | 'before' | 'after' | 'opacity';
const ONION_FIELDS: readonly OnionField[] = ['enabled', 'before', 'after', 'opacity'];
const ONION_RULES: OpRules<OnionOp, OnionField> = {
  set: { some: ['enabled', 'before', 'after', 'opacity'] },
  toggle: {},
};
interface OnionSetArgs {
  readonly op?: OnionOp;
  readonly enabled?: boolean;
  readonly before?: number;
  readonly after?: number;
  readonly opacity?: number;
}

const PREVIEW_OPS = ['set', 'toggle_play'] as const;
type PreviewOp = (typeof PREVIEW_OPS)[number];
type PreviewField = 'playing' | 'background' | 'scale';
const PREVIEW_FIELDS: readonly PreviewField[] = ['playing', 'background', 'scale'];
const PREVIEW_RULES: OpRules<PreviewOp, PreviewField> = {
  set: { some: ['playing', 'background', 'scale'] },
  toggle_play: {},
};
interface PreviewSetArgs {
  readonly op?: PreviewOp;
  readonly playing?: boolean;
  readonly background?: string;
  readonly scale?: number;
}

const BACKGROUND_MESSAGE =
  "background는 'checker'(체커보드) 또는 색('#rrggbb'·'#rrggbbaa', 예: 게임 배경 '#081818')이다.";

/** 'checker' 또는 엄격한 색 문자열만 받는다. 최상위 유니언을 둘 수 없어 스키마 대신 여기서 검사한다 */
function parseBackground(value: string, deps: McpToolDeps): PreviewBackground | null {
  if (value === 'checker') return { kind: 'checker' };
  if (!strictHex.test(value)) return null;
  return { kind: 'color', color: deps.kit.hexToRgba(value) };
}

// ─────────────────────────────────────────────────────────────
// 등록
// ─────────────────────────────────────────────────────────────

/** title·annotations는 계약 표(MCP_TOOL_INFO)에서 가져온다 */
function toolConfigBase(name: McpToolName): {
  readonly title: string;
  readonly annotations: { readonly readOnlyHint: true } | { readonly destructiveHint: boolean };
} {
  const info = MCP_TOOL_INFO[name];
  return {
    title: info.title,
    annotations: info.readOnly ? { readOnlyHint: true } : { destructiveHint: info.destructive },
  };
}

type Registrar = (server: McpServer, deps: McpToolDeps) => void;

function registerLayerEdit(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'layer_edit',
    {
      ...toolConfigBase('layer_edit'),
      description:
        '레이어를 더하고(add: 활성 레이어 바로 위에 만들어 선택) 지우고(remove) 순서를 바꾸고(move) 고르고(select) ' +
        '이름·표시·불투명도를 바꾼다(set_props). 레이어 번호는 0이 맨 아래, layer를 생략하면 활성 레이어다. ' +
        '결과: layers와 activeLayerIndex. 그리기 도구는 활성 레이어에 칠한다.',
      inputSchema: {
        op: z.enum(LAYER_OPS).describe('동작. op마다 쓰는 값이 다르다'),
        layer: kit.schemas.layer(),
        toIndex: z.number().int().min(0).max(255).optional().describe('move: 옮긴 뒤 위치(0이 맨 아래)'),
        name: z.string().min(1).max(64).optional().describe('set_props: 새 이름(1~64자)'),
        visible: z.boolean().optional().describe('set_props: 화면 표시 여부'),
        opacity: z.number().min(0).max(1).optional().describe('set_props: 불투명도 0~1'),
      },
    },
    kit.guard(async (args: LayerEditArgs): Promise<CallToolResult> => {
      // 대상과 관계없는 입력 검사는 acquire 전에 한다. 여기서 실패하면 대상 변경 알림은 다음 호출이 받는다
      const values: Record<LayerField, unknown> = {
        layer: args.layer,
        toIndex: args.toIndex,
        name: args.name,
        visible: args.visible,
        opacity: args.opacity,
      };
      const problem = opProblem(args.op, LAYER_OPS, LAYER_FIELDS, values, LAYER_RULES);
      if (problem !== null) return kit.fail(problem);
      // 액션은 공백뿐인 이름을 조용히 무시하므로 여기서 막는다(name은 set_props만 받는다)
      if (args.name !== undefined && args.name.trim() === '') return kit.fail('name은 공백이 아닌 글자를 1자 이상 담아야 한다.');

      const acq = router.acquire('layer_edit');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const layerErr = kit.layerError(before, args.layer);
        if (layerErr !== null) return kit.fail(layerErr, acq);
        // 계약의 액션은 레이어 id를 받으므로 아래(0)부터 센 인덱스를 id로 바꾼다
        const layerId = args.layer === undefined ? undefined : before.layers[args.layer].id;

        let action: Action;
        switch (args.op) {
          case 'add':
            action = { type: 'layer.add' };
            break;
          case 'remove':
            action = { type: 'layer.remove', layerId };
            break;
          case 'move': {
            const toIndex = present(args.toIndex, 'toIndex', args.op);
            const posErr = positionError('toIndex', toIndex, before.layers.length, '레이어');
            if (posErr !== null) return kit.fail(`${posErr} 0이 맨 아래다.`, acq);
            action = { type: 'layer.move', layerId: present(layerId, 'layer', args.op), toIndex };
            break;
          }
          case 'select':
            action = { type: 'layer.select', layerId: present(layerId, 'layer', args.op) };
            break;
          case 'set_props':
            action = {
              type: 'layer.setProps',
              layerId,
              props: { name: args.name, visible: args.visible, opacity: args.opacity },
            };
            break;
        }
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), ...layersBody(after) });
      });
    }),
  );
}

function registerFrameEdit(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'frame_edit',
    {
      ...toolConfigBase('frame_edit'),
      description:
        '애니메이션 프레임을 더하고(add: 빈 프레임, duplicate: 복제. 둘 다 그 프레임 바로 뒤에 넣어 선택) 지우고(remove) ' +
        '옮기고(move) 고르고(select·prev·next) 표시 시간을 바꾼다(set_duration). frame을 생략하면 활성 프레임이다. ' +
        "결과: frames(index, duration)와 activeFrame. 동작 확인은 view_image {frame:'all'}.",
      inputSchema: {
        op: z.enum(FRAME_OPS).describe('동작. op마다 쓰는 값이 다르다'),
        frame: kit.schemas.frame(),
        to: z.number().int().min(0).max(9999).optional().describe('move: 옮긴 뒤 위치(0부터)'),
        ms: z
          .number()
          .int()
          .min(FRAME_DURATION_MIN)
          .max(FRAME_DURATION_MAX)
          .optional()
          .describe('set_duration: 표시 시간(ms)'),
      },
    },
    kit.guard(async (args: FrameEditArgs): Promise<CallToolResult> => {
      const values: Record<FrameField, unknown> = { frame: args.frame, to: args.to, ms: args.ms };
      const problem = opProblem(args.op, FRAME_OPS, FRAME_FIELDS, values, FRAME_RULES);
      if (problem !== null) return kit.fail(problem);

      const acq = router.acquire('frame_edit');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const frameErr = kit.frameError(before, args.frame);
        if (frameErr !== null) return kit.fail(frameErr, acq);

        let action: Action;
        switch (args.op) {
          case 'add':
          case 'duplicate': {
            // 그 프레임 뒤에 넣으려면 먼저 고른다. 선택은 실행 취소 기록을 남기지 않아 호출 하나가 한 단계로 남는다
            if (args.frame !== undefined && args.frame !== before.activeFrame) {
              const sel = await t.run({ type: 'frame.select', index: args.frame });
              if (!sel.ok) return kit.fail(failMessage(sel), acq);
            }
            action = args.op === 'add' ? { type: 'frame.add' } : { type: 'frame.duplicate' };
            break;
          }
          case 'remove':
            action = { type: 'frame.remove', index: args.frame };
            break;
          case 'move': {
            const to = present(args.to, 'to', args.op);
            const posErr = positionError('to', to, before.frames.length, '프레임');
            if (posErr !== null) return kit.fail(posErr, acq);
            action = { type: 'frame.move', from: args.frame ?? before.activeFrame, to };
            break;
          }
          case 'select':
            action = { type: 'frame.select', index: present(args.frame, 'frame', args.op) };
            break;
          case 'prev':
            action = { type: 'frame.prev' };
            break;
          case 'next':
            action = { type: 'frame.next' };
            break;
          case 'set_duration':
            action = { type: 'frame.setDuration', index: args.frame, ms: present(args.ms, 'ms', args.op) };
            break;
        }
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), ...framesBody(after) });
      });
    }),
  );
}

function registerPaletteEdit(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'palette_edit',
    {
      ...toolConfigBase('palette_edit'),
      description:
        '문서 팔레트를 고친다: add(color를 끝에 더함), remove(index), move(index의 색을 to 위치로), ' +
        'update(index의 색을 color로), set(colors로 통째로 바꿈). 인덱스는 0부터다. ' +
        '같은 색은 두 칸에 두지 않는다: add는 이미 있는 색, update는 다른 칸에 있는 색이면 바꾸지 않고(changed false), ' +
        'set은 중복 색을 한 번만 넣는다(skippedDuplicates). 결과: palette 배열. ' +
        '그리는 색은 color_set, 파일 저장·불러오기는 palette_save·palette_load.',
      inputSchema: {
        op: z.enum(PALETTE_OPS).describe('동작. op마다 쓰는 값이 다르다'),
        color: kit.schemas.color('add·update: 색').optional(),
        colors: z.array(kit.schemas.color('색')).min(1).max(256).optional().describe('set: 새 팔레트(1~256색)'),
        index: z.number().int().min(0).max(255).optional().describe('remove·move·update: 색 인덱스'),
        to: z.number().int().min(0).max(255).optional().describe('move: 옮긴 뒤 인덱스'),
      },
    },
    kit.guard(async (args: PaletteEditArgs): Promise<CallToolResult> => {
      const values: Record<PaletteField, unknown> = {
        color: args.color,
        colors: args.colors,
        index: args.index,
        to: args.to,
      };
      const problem = opProblem(args.op, PALETTE_OPS, PALETTE_FIELDS, values, PALETTE_RULES);
      if (problem !== null) return kit.fail(problem);
      // set의 중복 색은 문서와 관계없이 정해지므로 acquire 전에 거른다(결정 D66). 액션(palette.set)은 그대로 둔다
      const setColors =
        args.op === 'set' ? uniqueColors(present(args.colors, 'colors', args.op).map((c) => kit.hexToRgba(c))) : undefined;

      const acq = router.acquire('palette_edit');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const n = before.palette.length;
        const indexErr = positionError('index', args.index, n, '팔레트') ?? positionError('to', args.to, n, '팔레트');
        if (indexErr !== null) return kit.fail(indexErr, acq);
        // set이면 0도 싣는다. Claude가 중복이 없었다는 사실도 결과에서 바로 읽게 한다
        const skippedBody: McpResultBody = setColors === undefined ? {} : { skippedDuplicates: setColors.skipped };

        let action: Action;
        switch (args.op) {
          case 'add':
            action = { type: 'palette.add', color: kit.hexToRgba(present(args.color, 'color', args.op)) };
            break;
          case 'remove':
            action = { type: 'palette.remove', index: present(args.index, 'index', args.op) };
            break;
          case 'move':
            action = {
              type: 'palette.move',
              from: present(args.index, 'index', args.op),
              to: present(args.to, 'to', args.op),
            };
            break;
          case 'update': {
            const index = present(args.index, 'index', args.op);
            const color = kit.hexToRgba(present(args.color, 'color', args.op));
            const other = otherSlotOf(before.palette, index, color, (hex) => kit.hexToRgba(hex));
            if (other >= 0) {
              // add가 이미 있는 색에 changed false를 돌려주는 것과 같은 방식: 오류가 아니라 바꾸지 않은 성공이다
              const info = await kit.changeInfo(t, before);
              const after = await t.summary();
              return kit.ok(acq, {
                ...info,
                message: `이미 팔레트 ${other}번에 있는 색이다(같은 색을 두 칸에 둘 수 없다)`,
                palette: after.palette,
              });
            }
            action = { type: 'palette.update', index, color };
            break;
          }
          case 'set':
            action = { type: 'palette.set', colors: present(setColors, 'colors', args.op).colors };
            break;
        }
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), palette: after.palette, ...skippedBody });
      });
    }),
  );
}

function registerViewSet(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'view_set',
    {
      ...toolConfigBase('view_set'),
      description:
        '에디터 화면 보기를 바꾼다: 줌 단계, 화면 이동(panX·panY), 격자 표시. op를 생략하면 set(준 값만 바꿈), ' +
        'zoom_in·zoom_out은 한 단계 확대·축소, toggle_grid는 격자 표시를 뒤집는다. 결과: view. ' +
        '그림은 바뀌지 않는다. 그림 확인은 view_image.',
      inputSchema: {
        op: z.enum(VIEW_OPS).optional().describe('생략하면 set(준 값만 바꾼다)'),
        zoom: z.number().int().min(1).max(64).optional().describe(`줌 단계: ${ZOOM_LEVELS.join(', ')}`),
        panX: z.number().int().min(-65536).max(65536).optional().describe('가로 이동(장치 화소, 0이 가운데)'),
        panY: z.number().int().min(-65536).max(65536).optional().describe('세로 이동(장치 화소, 0이 가운데)'),
        showGrid: z.boolean().optional().describe('화소 격자 표시 여부'),
      },
    },
    kit.guard(async (args: ViewSetArgs): Promise<CallToolResult> => {
      const op = args.op ?? 'set';
      const values: Record<ViewField, unknown> = {
        zoom: args.zoom,
        panX: args.panX,
        panY: args.panY,
        showGrid: args.showGrid,
      };
      const problem = opProblem(op, VIEW_OPS, VIEW_FIELDS, values, VIEW_RULES);
      if (problem !== null) return kit.fail(problem);
      if (args.zoom !== undefined && !ZOOM_LEVELS.includes(args.zoom)) {
        return kit.fail(`zoom(${args.zoom})은 줌 단계가 아니다. 쓸 수 있는 값: ${ZOOM_LEVELS.join(', ')}`);
      }

      let action: Action;
      switch (op) {
        case 'set':
          action = {
            type: 'view.set',
            patch: { zoom: args.zoom, panX: args.panX, panY: args.panY, showGrid: args.showGrid },
          };
          break;
        case 'zoom_in':
          action = { type: 'view.zoomIn' };
          break;
        case 'zoom_out':
          action = { type: 'view.zoomOut' };
          break;
        case 'toggle_grid':
          action = { type: 'view.toggleGrid' };
          break;
      }
      const acq = router.acquire('view_set');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), view: after.view });
      });
    }),
  );
}

function registerOnionSet(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'onion_set',
    {
      ...toolConfigBase('onion_set'),
      description:
        '어니언 스킨(앞뒤 프레임을 반투명하게 겹쳐 보기)을 켜고 끄거나 설정한다. op를 생략하면 set(준 값만 바꿈), ' +
        'toggle은 켜기·끄기를 뒤집는다. 결과: onion(enabled, before, after, opacity). ' +
        '편집 화면 표시만 바뀌고 그림과 내보내기에는 들어가지 않는다.',
      inputSchema: {
        op: z.enum(ONION_OPS).optional().describe('생략하면 set(준 값만 바꾼다)'),
        enabled: z.boolean().optional().describe('어니언 스킨 켜기'),
        before: z.number().int().min(0).max(3).optional().describe('겹칠 앞 프레임 수(0~3)'),
        after: z.number().int().min(0).max(3).optional().describe('겹칠 뒤 프레임 수(0~3)'),
        opacity: z.number().min(0).max(1).optional().describe('가장 가까운 프레임 불투명도(0~1)'),
      },
    },
    kit.guard(async (args: OnionSetArgs): Promise<CallToolResult> => {
      const op = args.op ?? 'set';
      const values: Record<OnionField, unknown> = {
        enabled: args.enabled,
        before: args.before,
        after: args.after,
        opacity: args.opacity,
      };
      const problem = opProblem(op, ONION_OPS, ONION_FIELDS, values, ONION_RULES);
      if (problem !== null) return kit.fail(problem);

      const action: Action =
        op === 'toggle'
          ? { type: 'onion.toggle' }
          : {
              type: 'onion.set',
              patch: { enabled: args.enabled, before: args.before, after: args.after, opacity: args.opacity },
            };
      const acq = router.acquire('onion_set');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), onion: after.onion });
      });
    }),
  );
}

function registerPreviewSet(server: McpServer, deps: McpToolDeps): void {
  const { router, kit } = deps;
  server.registerTool(
    'preview_set',
    {
      ...toolConfigBase('preview_set'),
      description:
        '미리보기 패널의 재생·배경·배율을 바꾼다. op를 생략하면 set(준 값만 바꿈), toggle_play는 재생·정지를 뒤집는다. ' +
        "background는 'checker' 또는 색(예: 게임 배경 '#081818'). 결과: preview. " +
        '헤드리스 대상은 상태 값만 바뀐다. 그림 확인은 view_image.',
      inputSchema: {
        op: z.enum(PREVIEW_OPS).optional().describe('생략하면 set(준 값만 바꾼다)'),
        playing: z.boolean().optional().describe('재생 여부'),
        background: z.string().optional().describe("'checker' 또는 '#rrggbb' 색"),
        scale: z.number().int().min(1).max(4).optional().describe('미리보기 배율 1·2·4'),
      },
    },
    kit.guard(async (args: PreviewSetArgs): Promise<CallToolResult> => {
      const op = args.op ?? 'set';
      const values: Record<PreviewField, unknown> = {
        playing: args.playing,
        background: args.background,
        scale: args.scale,
      };
      const problem = opProblem(op, PREVIEW_OPS, PREVIEW_FIELDS, values, PREVIEW_RULES);
      if (problem !== null) return kit.fail(problem);

      let action: Action;
      if (op === 'toggle_play') {
        action = { type: 'preview.togglePlay' };
      } else {
        let scale: PreviewScale | undefined;
        if (args.scale !== undefined) {
          scale = PREVIEW_SCALES.find((s) => s === args.scale);
          if (scale === undefined) {
            return kit.fail(`scale(${args.scale})은 미리보기 배율이 아니다. 쓸 수 있는 값: ${PREVIEW_SCALES.join(', ')}`);
          }
        }
        let background: PreviewBackground | undefined;
        if (args.background !== undefined) {
          const parsed = parseBackground(args.background, deps);
          if (parsed === null) return kit.fail(`${BACKGROUND_MESSAGE} 받은 값: '${args.background}'`);
          background = parsed;
        }
        action = { type: 'preview.set', patch: { playing: args.playing, background, scale } };
      }
      const acq = router.acquire('preview_set');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failMessage(r), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, ...messageBody(r), preview: after.preview });
      });
    }),
  );
}

const REGISTRARS: Readonly<Partial<Record<McpToolName, Registrar>>> = {
  layer_edit: registerLayerEdit,
  frame_edit: registerFrameEdit,
  palette_edit: registerPaletteEdit,
  view_set: registerViewSet,
  onion_set: registerOnionSet,
  preview_set: registerPreviewSet,
};

/** 계약의 묶음 목록(MCP_TOOL_GROUPS.struct) 순서대로 등록한다. 목록에 구현이 없는 이름이 있으면 서버 조립 때 바로 알린다 */
function register(server: McpServer, deps: McpToolDeps): readonly McpToolName[] {
  const registered: McpToolName[] = [];
  for (const name of MCP_TOOL_GROUPS.struct) {
    const registrar = REGISTRARS[name];
    if (registrar === undefined) throw new Error(`도구 묶음 struct에 '${name}' 구현이 없다(src/mcp/tools-struct.ts).`);
    registrar(server, deps);
    registered.push(name);
  }
  return registered;
}

export const structTools: McpToolGroup = { id: 'struct', register };
