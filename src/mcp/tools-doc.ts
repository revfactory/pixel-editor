// MCP 도구 묶음 doc: 상태 확인, 대상 전환, 새 문서, 문서 이름, 실행 취소·다시 실행, 알림, 자동 저장 복원.
// 처리 순서·결과 필드·문구 규칙은 아키텍처 문서 13-2절, 도구별 입력·동작은 13-3절 표를 따른다.
// Claude는 도구 설명과 오류 문구만 보고 다음 호출을 정하므로, 실패 문구에 고칠 방법과 관련 도구 이름을 넣는다.
// (개정 6) acquire 뒤의 실패는 모두 kit.fail(문구, acq)로, 나머지 처리는 kit.afterAcquire로 감싼다(B42, D61).
// router는 대상이 바뀐 사실을 acquire 한 번에만 알려 주므로, 실패 결과에서 빠뜨리면 Claude는 다른 문서를 고치는 줄 모른다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰는 로그 함수를 부르지 않는다(stdout은 MCP 프로토콜 전용).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { DOC_SIZE_MAX, DOC_SIZE_MIN } from '../core/types';
import type { Action, ActionResult, NewDocumentOptions, RGBA } from '../core/types';
import type { DebugSummary } from '../debug/types';
import { MCP_TOOL_GROUPS, MCP_TOOL_INFO } from './types';
import type { EditorTarget, McpResultBody, McpToolDeps, McpToolGroup, McpToolName, TargetAcquired } from './types';

/** 입력 스키마(zod 필드 객체)에서 처리 함수가 받는 인자 모양. SDK의 ShapeOutput과 같은 규칙이다 */
type Args<S extends Record<string, z.ZodType>> = { [K in keyof S]: z.output<S[K]> };

/** 이 묶음의 도구 이름. MCP_TOOL_GROUPS.doc과 같아야 한다(테스트가 확인한다) */
type DocToolName =
  | 'editor_status'
  | 'editor_target'
  | 'doc_new'
  | 'doc_rename'
  | 'edit_undo'
  | 'edit_redo'
  | 'notice_set'
  | 'autosave_resolve';

const NAME_MAX = 64;
const NOTICE_TEXT_MAX = 200;
const STEPS_MAX = 50;

// 묶음 정의 JSON은 MCP_TOOL_JSON_BUDGET.doc(7200자) 안이어야 한다(D68). 설명을 늘리면 예산 테스트로 크기를 확인한다
const DESC = {
  editor_status:
    '지금 도구가 고치는 대상(headless: 서버 안 에디터, live: npm run dev로 연 브라우저 탭)과 이유, 연결된 탭 목록을 status로, ' +
    '문서 요약(크기, 레이어·프레임, 팔레트, 활성 레이어·프레임, 도구, 색, 효과 설정, revision, 실행 취소 깊이, dirty)을 summary로 돌려준다. ' +
    'summary.autosave(복원 배너)도 있다. 문서를 바꾸지 않는다. 작업 시작 때와 targetSwitched를 받았을 때 부른다. 대상 고정은 editor_target.',
  editor_target:
    "도구가 고칠 대상을 정한다. auto는 연결된 탭이 있으면 live, 없으면 headless(서버 안 에디터)다. 두 대상의 문서는 서로 다르다. " +
    'transfer: true면 지금 문서를 새 대상으로 옮겨 새 대상 문서를 덮어쓴다. ' +
    'transfer 때 옮길 곳에 저장하지 않은 변경이 있으면 discard: true가 필요하다. ' +
    'mode, current, transferred, message, status를 돌려준다. 지금 상태는 editor_status.',
  doc_new:
    '새 빈 문서를 만든다(레이어 1개, 프레임 1개, 모두 투명). 실행 취소 기록이 비워진다. 저장하지 않은 변경(dirty)이 있으면 거부하므로 ' +
    'project_save로 저장하거나 discard: true를 준다. width, height, name과 revision, undoDepth, dirty를 돌려준다. ' +
    'palette의 같은 색은 한 번만 넣는다(뺀 수 skippedDuplicates). 이름만 바꾸려면 doc_rename.',
  doc_rename:
    '문서 이름을 바꾼다(앞뒤 공백은 지운다). 이름은 프로젝트 파일에 들어간다. 실행 취소 한 단계다. ' +
    '바뀐 name과 changed, revision, undoDepth, dirty를 돌려준다. 같은 이름이면 바뀌지 않고 message로 알린다. 새 문서는 doc_new.',
  edit_undo:
    '문서 변경을 steps번 되돌린다(기본 1, 기록이 적으면 있는 만큼). 문서를 바꾸는 도구 호출 하나, 화면의 획 하나가 각각 한 단계다. ' +
    '되돌린 횟수 undone과 revision, undoDepth, redoDepth, dirty를 돌려준다. undoDepth가 0이면 오류다. 다시 적용은 edit_redo.',
  edit_redo:
    'edit_undo로 되돌린 변경을 steps번 다시 적용한다(기본 1, 기록이 적으면 있는 만큼). 되돌린 뒤 문서를 새로 바꾸면 다시 실행 기록은 사라진다. ' +
    '실제 횟수 redone과 revision, undoDepth, redoDepth, dirty를 돌려준다. redoDepth가 0이면 오류다.',
  notice_set:
    "에디터 상태 표시줄의 알림을 보이거나(op 'show', text 필수, level 기본 info) 지운다(op 'clear', 다른 값을 받지 않음). " +
    '실시간 대상에서 사람에게 진행 상황을 알릴 때 쓴다. 실행 취소 기록을 남기지 않는다. 결과의 notice가 지금 알림 문구다.',
  autosave_resolve:
    "에디터 탭을 열 때 이전 자동 저장 기록이 있으면 뜨는 복원 배너를 처리한다. op 'restore'는 그 기록으로 문서를 바꾸고, 'discard'는 기록을 버린다. " +
    '실시간 대상(npm run dev로 연 탭)에서만 동작하며 헤드리스 대상이거나 복원 배너가 없으면 오류다(editor_status의 summary.autosave). ' +
    'revision, undoDepth, dirty, autosave(배너 상태)를 돌려준다.',
} as const satisfies Readonly<Record<DocToolName, string>>;

/** 실시간 대상에서 배너 없이 autosave_resolve를 부를 때의 문구(13-5절: '배너', 'summary.autosave') */
const NO_BANNER_MESSAGE =
  '자동 저장 복원 배너가 떠 있지 않아 복원·버리기할 기록이 없다(editor_status의 summary.autosave.bannerVisible이 false). ' +
  '탭을 새로 고쳐 배너가 떴을 때만 쓴다.';

function annotationsFor(name: McpToolName): ToolAnnotations {
  const info = MCP_TOOL_INFO[name];
  return info.readOnly ? { readOnlyHint: true } : { destructiveHint: info.destructive };
}

function configFor<S extends Record<string, z.ZodType>>(name: DocToolName, inputSchema: S) {
  return { title: MCP_TOOL_INFO[name].title, description: DESC[name], inputSchema, annotations: annotationsFor(name) };
}

/** hover는 사람 포인터가 가리키는 화소라(커버리지 표의 hover.set 제외 사유) Claude에게 쓸 곳이 없어 결과에서 뺀다 */
function withoutHover(s: DebugSummary): Omit<DebugSummary, 'hover'> {
  const { hover: _hover, ...rest } = s;
  return rest;
}

/** 액션이 성공했지만 알린 문구(변화 없음 등)는 결과에 넣는다(13-2절 6). 그대로 넘기면 Claude가 적용된 줄 안다 */
function messageOf(r: ActionResult): McpResultBody {
  return r.ok && r.message !== undefined && r.message !== '' ? { message: r.message } : {};
}

function failText(r: ActionResult, what: string): string {
  return r.message !== undefined && r.message !== '' ? r.message : `${what}에 실패했다(이유 문구가 없다).`;
}

/**
 * 팔레트에서 RGBA 네 값이 모두 같은 색은 첫 위치만 남긴다(D66). '#080808'과 '#080808ff'도 같은 색이다.
 * 문자 격자의 범례가 팔레트 순서로 문자를 고르므로, 같은 색이 두 칸에 있으면 Claude가 다른 색으로 오해한다
 */
function uniqueColors(colors: readonly RGBA[]): { readonly colors: RGBA[]; readonly skipped: number } {
  const seen = new Set<string>();
  const out: RGBA[] = [];
  for (const c of colors) {
    const key = `${c.r},${c.g},${c.b},${c.a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return { colors: out, skipped: colors.length - out.length };
}

interface Begun {
  readonly acq: TargetAcquired;
  readonly t: EditorTarget;
  readonly before: DebugSummary;
}

/**
 * 13-2절 처리 순서의 앞부분(대상 얻기 → 호출 전 요약) 뒤에 body를 부른다. acquire 뒤 처리는 kit.afterAcquire로 감싸
 * body나 요약 읽기가 던진 Error(탭 응답 없음 등)에도 대상 변경 알림이 실린다.
 * acquire 자체가 던지면(live 고정·탭 없음) router가 기억한 대상을 바꾸지 않으므로 guard에 그대로 맡긴다
 */
function withTarget(deps: McpToolDeps, name: McpToolName, body: (b: Begun) => Promise<CallToolResult>): Promise<CallToolResult> {
  const acq = deps.router.acquire(name);
  return deps.kit.afterAcquire(acq, async () => {
    const t = acq.target;
    const before = await t.summary();
    return body({ acq, t, before });
  });
}

function registerStatus(server: McpServer, deps: McpToolDeps): void {
  const { kit, router } = deps;
  const shape = {};
  server.registerTool(
    'editor_status',
    configFor('editor_status', shape),
    kit.guard(async (_args: Args<typeof shape>) => {
      const status = router.status();
      // live 고정인데 탭이 없으면 acquire가 실패한다. 상태 확인 도구는 그때도 이유를 보여 줘야 하므로 acquire하지 않는다
      if (status.current === null) return kit.ok(null, { status, summary: null });
      const acq = router.acquire('editor_status');
      return kit.afterAcquire(acq, async () => kit.ok(acq, { status, summary: withoutHover(await acq.target.summary()) }));
    }),
  );
}

function registerTarget(server: McpServer, deps: McpToolDeps): void {
  const { kit, router } = deps;
  const shape = {
    mode: z.enum(['auto', 'headless', 'live']).describe('auto: 탭이 있으면 live, 없으면 headless'),
    transfer: z.boolean().optional().describe('true면 지금 문서를 새 대상으로 옮긴다(기본 false)'),
    discard: z.boolean().optional().describe('옮길 곳의 저장 안 한 변경을 버린다(기본 false)'),
  };
  server.registerTool(
    'editor_target',
    configFor('editor_target', shape),
    kit.guard(async (args: Args<typeof shape>) => {
      // acquire하지 않는 도구다. 옮길 곳이 dirty면 router가 모드를 그대로 두고 TARGET_TRANSFER_DIRTY_MESSAGE로 거부한다(D65)
      const r = await router.setMode(args.mode, { transfer: args.transfer === true, discard: args.discard === true });
      if (!r.ok) return kit.fail(r.message);
      const s = r.status;
      return kit.ok(null, {
        target: s.current,
        mode: s.mode,
        current: s.current,
        transferred: r.transferred,
        message: r.message,
        status: s,
      });
    }),
  );
}

function registerDocNew(server: McpServer, deps: McpToolDeps): void {
  const { kit } = deps;
  const size = (what: string) =>
    z.number().int().min(DOC_SIZE_MIN).max(DOC_SIZE_MAX).describe(`${what}(화소) ${DOC_SIZE_MIN}~${DOC_SIZE_MAX}`);
  const shape = {
    width: size('너비'),
    height: size('높이'),
    name: z.string().min(1).max(NAME_MAX).optional().describe(`문서 이름 1~${NAME_MAX}자(기본 'sprite')`),
    palette: z.array(kit.schemas.color('팔레트 색')).min(1).max(256).optional().describe('팔레트 색 1~256개(기본 15색)'),
    discard: z.boolean().optional().describe('true면 저장 안 한 변경을 버린다(기본 false)'),
  };
  server.registerTool(
    'doc_new',
    configFor('doc_new', shape),
    kit.guard((args: Args<typeof shape>) =>
      withTarget(deps, 'doc_new', async ({ acq, t, before }) => {
        if (args.name !== undefined && args.name.trim() === '') {
          return kit.fail(`name이 공백뿐이다. 1~${NAME_MAX}자 이름을 주거나 생략한다(기본 'sprite').`, acq);
        }
        if (before.dirty && args.discard !== true) {
          return kit.fail(
            `지금 문서 '${before.name}'에 저장하지 않은 변경이 있다(dirty, revision ${before.revision}). ` +
              "project_save로 저장한 뒤 다시 부르거나, 변경을 버리고 새로 만들려면 discard: true를 함께 준다.",
            acq,
          );
        }
        const palette = args.palette === undefined ? null : uniqueColors(args.palette.map((c) => kit.hexToRgba(c)));
        const options: NewDocumentOptions = {
          width: args.width,
          height: args.height,
          ...(args.name === undefined ? {} : { name: args.name }),
          ...(palette === null ? {} : { palette: palette.colors }),
        };
        const r = await t.run({ type: 'document.new', options });
        if (!r.ok) return kit.fail(failText(r, '새 문서 만들기'), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, {
          ...info,
          width: after.width,
          height: after.height,
          name: after.name,
          // palette를 주지 않았으면 뺄 색도 없으므로 필드를 넣지 않는다
          ...(palette === null ? {} : { skippedDuplicates: palette.skipped }),
          ...messageOf(r),
        });
      }),
    ),
  );
}

function registerRename(server: McpServer, deps: McpToolDeps): void {
  const { kit } = deps;
  const shape = {
    name: z.string().min(1).max(NAME_MAX).describe(`새 문서 이름 1~${NAME_MAX}자`),
  };
  server.registerTool(
    'doc_rename',
    configFor('doc_rename', shape),
    kit.guard((args: Args<typeof shape>) =>
      withTarget(deps, 'doc_rename', async ({ acq, t, before }) => {
        if (args.name.trim() === '') {
          return kit.fail(`name이 공백뿐이다. 공백이 아닌 글자가 든 1~${NAME_MAX}자 이름을 준다.`, acq);
        }
        const r = await t.run({ type: 'document.rename', name: args.name });
        if (!r.ok) return kit.fail(failText(r, '문서 이름 바꾸기'), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, name: after.name, ...messageOf(r) });
      }),
    ),
  );
}

interface HistoryStepSpec {
  readonly tool: 'edit_undo' | 'edit_redo';
  readonly action: Action;
  readonly depth: (s: DebugSummary) => number;
  readonly countKey: 'undone' | 'redone';
  readonly stepsDesc: string;
  readonly emptyMessage: string;
  readonly what: string;
}

const UNDO_SPEC: HistoryStepSpec = {
  tool: 'edit_undo',
  action: { type: 'edit.undo' },
  depth: (s) => s.undoDepth,
  countKey: 'undone',
  stepsDesc: `되돌릴 단계 수 1~${STEPS_MAX}(기본 1)`,
  emptyMessage:
    '되돌릴 단계가 없다(undoDepth 0). 새 문서·프로젝트 열기 직후이거나 이미 처음 상태까지 되돌렸다. ' +
    '되돌린 변경을 다시 적용하려면 edit_redo를 쓴다.',
  what: '실행 취소',
};

const REDO_SPEC: HistoryStepSpec = {
  tool: 'edit_redo',
  action: { type: 'edit.redo' },
  depth: (s) => s.redoDepth,
  countKey: 'redone',
  stepsDesc: `다시 적용할 단계 수 1~${STEPS_MAX}(기본 1)`,
  emptyMessage:
    '다시 실행할 단계가 없다(redoDepth 0). edit_undo로 되돌린 뒤에만 쓸 수 있고, 되돌린 뒤 문서를 새로 바꾸면 다시 실행 기록은 사라진다.',
  what: '다시 실행',
};

function registerHistoryStep(server: McpServer, deps: McpToolDeps, spec: HistoryStepSpec): void {
  const { kit } = deps;
  const shape = {
    steps: z.number().int().min(1).max(STEPS_MAX).optional().describe(spec.stepsDesc),
  };
  server.registerTool(
    spec.tool,
    configFor(spec.tool, shape),
    kit.guard((args: Args<typeof shape>) =>
      withTarget(deps, spec.tool, async ({ acq, t, before }) => {
        const depth = spec.depth(before);
        if (depth === 0) return kit.fail(spec.emptyMessage, acq);
        const want = Math.min(args.steps ?? 1, depth);
        let count = 0;
        let stopped: string | null = null;
        while (count < want) {
          const r = await t.run(spec.action);
          if (!r.ok) {
            stopped = failText(r, spec.what);
            break;
          }
          count += 1;
        }
        if (count === 0 && stopped !== null) return kit.fail(stopped, acq);
        // 중간에 멈췄어도 이미 적용한 단계는 되돌릴 수 없으므로 성공으로 알리고 멈춘 이유를 message에 넣는다
        const note = stopped === null ? {} : { message: `${count}단계 ${spec.what} 뒤 멈췄다: ${stopped}` };
        const info = await kit.changeInfo(t, before);
        // 실행 취소는 선택 영역·활성 레이어·프레임을 되돌리지 않는다(D67). Claude가 지금 값을 바로 보게 결과에 싣는다
        const after = await t.summary();
        return kit.ok(acq, {
          ...info,
          [spec.countKey]: count,
          activeLayerIndex: after.activeLayerIndex,
          activeFrame: after.activeFrame,
          selection: after.selection,
          ...note,
        });
      }),
    ),
  );
}

function registerNotice(server: McpServer, deps: McpToolDeps): void {
  const { kit } = deps;
  const shape = {
    op: z.enum(['show', 'clear']).describe('show: 알림 표시, clear: 알림 지우기'),
    text: z.string().min(1).max(NOTICE_TEXT_MAX).optional().describe(`알림 문구 1~${NOTICE_TEXT_MAX}자(show에 필수)`),
    level: z.enum(['info', 'warn', 'error']).optional().describe('알림 수준(show만, 기본 info)'),
  };
  server.registerTool(
    'notice_set',
    configFor('notice_set', shape),
    kit.guard((args: Args<typeof shape>) =>
      withTarget(deps, 'notice_set', async ({ acq, t, before }) => {
        let action: Action;
        if (args.op === 'show') {
          if (args.text === undefined) return kit.fail(`op 'show'에는 text가 필요하다(알림 문구 1~${NOTICE_TEXT_MAX}자).`, acq);
          if (args.text.trim() === '') return kit.fail('text가 공백뿐이다. 보일 문구를 넣는다.', acq);
          action = { type: 'notice.show', level: args.level ?? 'info', text: args.text };
        } else {
          // 쓰지 않는 값을 조용히 무시하면 Claude가 그 값이 적용된 줄 안다(13-2절 4)
          const extra =
            args.text !== undefined && args.level !== undefined
              ? 'text와 level을'
              : args.text !== undefined
                ? 'text를'
                : args.level !== undefined
                  ? 'level을'
                  : null;
          if (extra !== null) {
            return kit.fail(
              `op 'clear'는 ${extra} 받지 않는다(지금 알림을 지우기만 한다). 알림을 바꾸려면 op 'show'에 text를 준다.`,
              acq,
            );
          }
          action = { type: 'notice.clear' };
        }
        const r = await t.run(action);
        if (!r.ok) return kit.fail(failText(r, '알림 바꾸기'), acq);
        return kit.ok(acq, { ...(await kit.changeInfo(t, before)), ...messageOf(r) });
      }),
    ),
  );
}

function registerAutosave(server: McpServer, deps: McpToolDeps): void {
  const { kit } = deps;
  const shape = {
    op: z.enum(['restore', 'discard']).describe('restore: 기록으로 복원, discard: 기록 버리기'),
  };
  server.registerTool(
    'autosave_resolve',
    configFor('autosave_resolve', shape),
    kit.guard((args: Args<typeof shape>) =>
      withTarget(deps, 'autosave_resolve', async ({ acq, t, before }) => {
        // 배너가 없을 때 복원하면 사람이 이미 고른 결과(버리기 뒤 새 기록)를 되돌릴 수 있어 run을 부르지 않는다(D64, 13-6절 3).
        // 헤드리스는 배너가 늘 없지만 run을 불러 디스패처의 '실시간 대상에서만' 문구를 그대로 전한다
        if (t.kind === 'live' && !before.autosave.bannerVisible) return kit.fail(NO_BANNER_MESSAGE, acq);
        const r = await t.run({ type: args.op === 'restore' ? 'autosave.restore' : 'autosave.discard' });
        if (!r.ok) return kit.fail(failText(r, '자동 저장 기록 처리'), acq);
        const info = await kit.changeInfo(t, before);
        const after = await t.summary();
        return kit.ok(acq, { ...info, autosave: after.autosave, ...messageOf(r) });
      }),
    ),
  );
}

function registerOne(server: McpServer, deps: McpToolDeps, name: McpToolName): void {
  switch (name) {
    case 'editor_status':
      return registerStatus(server, deps);
    case 'editor_target':
      return registerTarget(server, deps);
    case 'doc_new':
      return registerDocNew(server, deps);
    case 'doc_rename':
      return registerRename(server, deps);
    case 'edit_undo':
      return registerHistoryStep(server, deps, UNDO_SPEC);
    case 'edit_redo':
      return registerHistoryStep(server, deps, REDO_SPEC);
    case 'notice_set':
      return registerNotice(server, deps);
    case 'autosave_resolve':
      return registerAutosave(server, deps);
    default:
      throw new Error(`doc 묶음에 없는 도구다: ${name}`);
  }
}

export const docTools: McpToolGroup = {
  id: 'doc',
  register(server, deps) {
    // 계약의 묶음 목록 순서대로 등록해 등록 이름과 계약이 어긋나지 않게 한다
    const names = MCP_TOOL_GROUPS.doc;
    for (const name of names) registerOne(server, deps, name);
    return [...names];
  },
};
