// MCP 대상 고르기: 도구 호출마다 서버 안의 헤드리스 에디터와 브라우저 탭(실시간) 중 어느 쪽을 고칠지 정한다.
// 두 대상의 문서는 서로 다르다. 그래서 대상이 바뀐 첫 호출에 그 사실을 알려 Claude가 모르는 사이
// 다른 문서를 고치는 일을 막는다(결정 D51). 문서를 자동으로 옮기지 않는다: 탭에서 하던 작업을 덮어쓸 수 있다.
// (개정 6) 실시간 탭이 다른 탭으로 바뀌어도 알린다(탭마다 문서가 다르다). 옮기기는 옮길 곳에 저장하지 않은 변경이 있으면
// discard 없이 거부하고 모드도 바꾸지 않는다(결정 D65, N9).
// stdout은 MCP 프로토콜 전용이라 이 파일은 콘솔에 쓰지 않는다.
import type { ActionResult } from '../core/types';
import { PXE_HOOK_VERSION } from '../debug/types';
import type { DebugSummary } from '../debug/types';
import { TARGET_TRANSFER_DIRTY_MESSAGE } from './types';
import type {
  BridgeServer,
  EditorTarget,
  LiveTab,
  McpToolName,
  TargetAcquired,
  TargetKind,
  TargetMode,
  TargetRouter,
  TargetRouterApi,
  TargetRouterDeps,
  TargetStatus,
  TargetSwitchOptions,
  TargetSwitchResult,
} from './types';

/** setMode가 브리지 요청에 붙이는 도구 이름(탭 쪽 기록에서 어느 도구의 요청인지 보이게 한다) */
const SWITCH_TOOL: McpToolName = 'editor_target';

const HEADLESS_DESC = '서버 안의 헤드리스 에디터';

/** 브리지가 compatible로 표시했어도 버전이 다르면 쓰지 않는다(가짜 브리지·옛 브리지 대비) */
function isCompatible(tab: LiveTab): boolean {
  return tab.compatible && tab.hookVersion === PXE_HOOK_VERSION;
}

/** 브리지 target()과 같은 규칙: 가장 최근에 접속한 호환 탭 */
function latestCompatible(tabs: readonly LiveTab[]): LiveTab | null {
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    const tab = tabs[i];
    if (tab !== undefined && isCompatible(tab)) return tab;
  }
  return null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** mode와 실시간 후보로 대상 종류를 정한다. live 고정에 탭이 없으면 null */
function kindFor(mode: TargetMode, live: EditorTarget | null): TargetKind | null {
  if (mode === 'headless') return 'headless';
  if (live !== null) return 'live';
  return mode === 'auto' ? 'headless' : null;
}

function create(deps: TargetRouterDeps): TargetRouter {
  const bridge = deps.bridge;
  let mode: TargetMode = deps.initialMode ?? 'auto';
  let headless: EditorTarget | null = null;
  /** 바로 앞 acquire(또는 setMode가 알린) 대상 종류. 처음에는 null */
  let lastKind: TargetKind | null = null;
  /** 그때의 최신 호환 탭 번호(LiveTab.id)와 주소. 대상이 헤드리스였거나 탭 목록에 없으면 null */
  let lastTabId: number | null = null;
  let lastTabUrl: string | null = null;

  // 헤드리스 엔진 조립은 무거워 서버 시작 2초 제한에 걸릴 수 있으므로 처음 필요할 때 한 번만 만든다
  const getHeadless = (): EditorTarget => {
    if (headless === null) headless = deps.createHeadless();
    return headless;
  };

  const liveCandidate = (label?: McpToolName): EditorTarget | null => bridge?.target(label) ?? null;

  const tabAddress = (live: EditorTarget): string => latestCompatible(bridge?.tabs() ?? [])?.pageUrl ?? live.label;

  /** 이번에 쓰는 대상을 기억한다. 실시간이면 지금 최신 호환 탭의 번호·주소도 함께 기억한다 */
  const remember = (kind: TargetKind, live: EditorTarget | null): void => {
    lastKind = kind;
    const tab = kind === 'live' ? latestCompatible(bridge?.tabs() ?? []) : null;
    lastTabId = tab?.id ?? null;
    lastTabUrl = tab?.pageUrl ?? (kind === 'live' && live !== null ? live.label : null);
  };

  const describe = (kind: TargetKind, live: EditorTarget | null): string =>
    kind === 'live' && live !== null ? `실시간 브라우저 탭(${tabAddress(live)})` : HEADLESS_DESC;

  /** 호환되지 않는 탭만 연결된 경우의 설명. 그런 탭이 없으면 null */
  const incompatibleNote = (): string | null => {
    const old = (bridge?.tabs() ?? []).filter((tab) => !isCompatible(tab));
    if (old.length === 0) return null;
    const urls = old.map((tab) => tab.pageUrl).join(', ');
    const versions = [...new Set(old.map((tab) => tab.hookVersion))].join(', ');
    return (
      `연결된 브라우저 탭(${urls})은 훅 버전이 서버와 달라(탭 ${versions}, 서버 ${PXE_HOOK_VERSION}) 쓰지 않는다. ` +
      '탭을 새로 고치면 새 코드로 다시 연결된다.'
    );
  };

  /** 포트를 열지 못한 이유. 브리지가 문구를 주지 않으면 포트 번호로 만든다 */
  const portError = (b: BridgeServer): string =>
    b.error() ?? `MCP 브리지 포트 ${b.port()}가 열려 있지 않아 실시간 연결(브라우저 탭)을 쓸 수 없다.`;

  /** 브리지 쪽 사정으로 실시간 대상을 쓸 수 없는 이유. 단순히 탭이 없으면 null */
  const bridgeBlocker = (): string | null => {
    if (bridge === null) return '이 MCP 서버는 실시간 연결(브라우저 탭)을 쓰지 않는 설정으로 시작했다.';
    if (!bridge.listening()) return portError(bridge);
    return incompatibleNote();
  };

  /** live 고정인데 호환 탭이 없을 때의 문구(acquire 오류, setMode 실패, status 이유) */
  const liveMissingMessage = (): string => {
    const head = 'live 대상으로 쓸 브라우저 탭이 없다.';
    const fix = "헤드리스 에디터를 쓰려면 editor_target {mode: 'auto'}로 바꾼다.";
    if (bridge === null) {
      return `${head} 이 MCP 서버는 실시간 연결 없이 시작해 npm run dev로 연 에디터 탭도 연결되지 않는다. ${fix}`;
    }
    // 포트를 열지 못했으면 탭을 열어도 접속할 곳이 없으므로 탭을 열라는 안내만 주지 않는다
    if (!bridge.listening()) {
      return `${head} ${portError(bridge)} 포트를 열기 전에는 npm run dev로 연 에디터 탭도 연결되지 않는다. ${fix}`;
    }
    const old = incompatibleNote();
    const why = old === null ? '' : ` ${old}`;
    return `${head}${why} npm run dev로 연 에디터 탭을 열거나 새로 고친 뒤 다시 부른다. ${fix}`;
  };

  const reason = (live: EditorTarget | null): string => {
    if (mode === 'headless') {
      const blocker = bridgeBlocker();
      let note = '';
      if (live !== null) {
        note = ` 호환되는 브라우저 탭(${tabAddress(live)})이 연결되어 있지만 고치지 않는다. 탭을 고치려면 editor_target {mode: 'auto'}로 바꾼다.`;
      } else if (blocker !== null) {
        note = ` 참고: ${blocker}`;
      }
      return `헤드리스로 고정되어 있어(mode 'headless') ${HEADLESS_DESC}를 쓴다.${note}`;
    }
    if (live !== null) {
      const count = (bridge?.tabs() ?? []).filter(isCompatible).length;
      const many = count > 1 ? ` 호환 탭 ${count}개 중 가장 최근에 접속한 탭이다.` : '';
      const head =
        mode === 'live'
          ? `live로 고정되어 있고 호환되는 브라우저 탭(${tabAddress(live)})이 연결되어 있어`
          : `호환되는 브라우저 탭(${tabAddress(live)})이 연결되어 있어`;
      return `${head} 그 탭의 문서를 실시간으로 고친다.${many}`;
    }
    if (mode === 'live') return liveMissingMessage();
    // auto, 실시간 후보 없음
    if (bridge === null) return `실시간 연결(브라우저 탭)을 쓰지 않는 설정이라 ${HEADLESS_DESC}를 쓴다.`;
    if (!bridge.listening()) return `${portError(bridge)} 지금은 ${HEADLESS_DESC}로 계속한다.`;
    const old = incompatibleNote();
    if (old !== null) return `${old} 그동안은 ${HEADLESS_DESC}를 쓴다.`;
    return (
      `연결된 브라우저 탭이 없어 ${HEADLESS_DESC}를 쓴다. ` +
      'npm run dev로 에디터를 열면 몇 초 안에 연결되고, 그 뒤 호출부터 그 탭을 바로 고친다.'
    );
  };

  /** (개정 6) 실시간 → 실시간인데 최신 호환 탭이 바뀐 첫 호출의 문구 */
  const tabChangedMessage = (newUrl: string, oldUrl: string): string =>
    `다른 브라우저 탭(${newUrl})이 연결되어 이번 호출부터 그 탭의 문서를 고친다. ` +
    `앞 탭(${oldUrl})의 문서와 다른 문서다. ` +
    (newUrl === oldUrl ? '주소가 같으면 앞 탭을 새로 고쳐 다시 연결된 경우일 수 있다. ' : '') +
    '앞 탭이 아직 열려 있고 그 문서가 필요하면 새로 연결된 탭을 닫는다(가장 최근에 연결된 탭을 고치므로 다음 호출부터 앞 탭으로 돌아간다). ' +
    '지금 문서는 editor_status로 확인한다.';

  const switchedMessage = (kind: TargetKind, target: EditorTarget): string => {
    if (kind === 'live') {
      return (
        `브라우저 탭(${tabAddress(target)})이 연결되어 이번 호출부터 그 탭의 문서를 실시간으로 고친다. ` +
        '지금까지 고친 헤드리스 문서와 다른 문서다. ' +
        "헤드리스 문서를 탭으로 옮기려면 editor_target {mode: 'headless'} 뒤 {mode: 'live', transfer: true}를 부른다."
      );
    }
    return (
      `호환되는 브라우저 탭 연결이 없어져 이번 호출부터 ${HEADLESS_DESC}를 고친다. ` +
      '헤드리스 문서는 탭의 문서와 다른 문서다(탭에서 하던 문서는 탭에 그대로 있다). ' +
      'npm run dev로 연 에디터 탭이 다시 연결되면 그 탭으로 돌아간다.'
    );
  };

  const status = (): TargetStatus => {
    const live = mode === 'headless' ? (bridge?.target() ?? null) : liveCandidate();
    return {
      mode,
      current: kindFor(mode, live),
      reason: reason(live),
      live:
        bridge === null
          ? { port: 0, listening: false, error: null, tabs: [] }
          : { port: bridge.port(), listening: bridge.listening(), error: bridge.error(), tabs: bridge.tabs() },
    };
  };

  const acquire = (tool: McpToolName): TargetAcquired => {
    // headless 고정이면 탭을 묻지 않는다(브리지 대상 객체를 만들 필요가 없다)
    const live = mode === 'headless' ? null : liveCandidate(tool);
    let target: EditorTarget;
    let kind: TargetKind;
    if (live !== null) {
      target = live;
      kind = 'live';
    } else if (mode === 'live') {
      // 실패한 호출은 lastKind를 바꾸지 않는다
      throw new Error(liveMissingMessage());
    } else {
      target = getHeadless();
      kind = 'headless';
    }
    const prevKind = lastKind;
    const prevTabId = lastTabId;
    const prevTabUrl = lastTabUrl;
    remember(kind, live);
    let switched: string | null = null;
    if (prevKind !== null && prevKind !== kind) {
      switched = switchedMessage(kind, target);
    } else if (kind === 'live' && prevKind === 'live' && prevTabId !== null && lastTabId !== null && prevTabId !== lastTabId) {
      switched = tabChangedMessage(lastTabUrl ?? target.label, prevTabUrl ?? '주소 모름');
    }
    return { target, switched };
  };

  const setMode = async (next: TargetMode, opts?: TargetSwitchOptions): Promise<TargetSwitchResult> => {
    if (next === 'live' && liveCandidate(SWITCH_TOOL) === null) {
      return { ok: false, message: liveMissingMessage(), transferred: false, status: status() };
    }
    const prevMode = mode;
    const fromLive = prevMode === 'headless' ? null : liveCandidate(SWITCH_TOOL);
    const fromKind = kindFor(prevMode, fromLive);
    // 새 대상은 mode 값과 관계없이 next로 정해지므로 모드를 바꾸기 전에 구한다(옮기기 거부 때 모드를 그대로 두려고)
    const toLive = next === 'headless' ? null : liveCandidate(SWITCH_TOOL);
    const toKind = kindFor(next, toLive);
    const toDesc = toKind === null ? '없음' : describe(toKind, toLive);
    const wantTransfer = opts?.transfer === true;

    // (개정 6) 옮기기는 옮길 곳의 저장하지 않은 변경을 먼저 확인한다. 거부하면 모드도 바꾸지 않는다(D65)
    if (wantTransfer && fromKind !== null && toKind !== null && fromKind !== toKind) {
      const to = toKind === 'live' ? toLive : getHeadless();
      if (to !== null) {
        const keep = (message: string): TargetSwitchResult => ({ ok: false, message, transferred: false, status: status() });
        let summary: DebugSummary;
        try {
          summary = await to.summary();
        } catch (err) {
          return keep(
            `옮길 곳(${toDesc})의 상태를 읽지 못했다: ${errorText(err)}. 대상 모드와 문서를 바꾸지 않았다(지금 모드 '${prevMode}').`,
          );
        }
        if (summary.dirty && opts?.discard !== true) {
          return keep(
            `${TARGET_TRANSFER_DIRTY_MESSAGE} 옮길 곳: ${toDesc}. ` +
              `그 작업을 지키려면 editor_target {mode: '${toKind}'}로 바꿔 project_save로 먼저 저장하고, ` +
              `버려도 되면 {mode: '${next}', transfer: true, discard: true}로 다시 부른다.`,
          );
        }
      }
    }

    mode = next;
    // setMode 결과가 이미 새 대상을 알리므로 다음 acquire는 이 대상(종류·탭 번호)과 비교한다.
    // 그 사이 탭이 끊기거나 바뀌어 대상이 또 바뀌면 그때는 알린다
    if (toKind !== null) remember(toKind, toLive);

    const head =
      prevMode === next
        ? `대상 모드는 이미 '${next}'다. 지금 대상: ${toDesc}.`
        : `대상 모드를 '${prevMode}'에서 '${next}'로 바꿨다. 지금 대상: ${toDesc}.`;

    if (!wantTransfer || fromKind === null || toKind === null || fromKind === toKind) {
      let tail = '';
      if (wantTransfer && fromKind === null) {
        tail = ' 바꾸기 전 대상이 없어(live 고정에 연결된 탭 없음) 옮길 문서가 없다.';
      } else if (wantTransfer) {
        tail = ' 바꾸기 전과 같은 대상이라 문서를 옮기지 않았다.';
      } else if (fromKind !== null && toKind !== null && fromKind !== toKind) {
        tail =
          ' 문서는 옮기지 않았다. 두 대상의 문서는 서로 다르다. ' +
          `옮기려면 editor_target {mode: '${prevMode}'}로 되돌린 뒤 {mode: '${next}', transfer: true}로 다시 바꾼다.`;
      }
      return { ok: true, message: head + tail, transferred: false, status: status() };
    }

    // 여기서는 두 종류가 다르다: 하나는 실시간 후보, 다른 하나는 헤드리스(필요하면 지금 만든다)
    const from = fromKind === 'live' ? fromLive : getHeadless();
    const to = toKind === 'live' ? toLive : getHeadless();
    const fromDesc = describe(fromKind, fromLive);
    const fail = (why: string): TargetSwitchResult => ({
      ok: false,
      message:
        `대상 모드는 '${next}'로 바뀌었지만(지금 대상: ${toDesc}) 문서를 옮기지 못했다. ${why} ` +
        `바꾸기 전 모드로 돌아가려면 editor_target {mode: '${prevMode}'}를 부른다.`,
      transferred: false,
      status: status(),
    });
    if (from === null || to === null) return fail('옮길 대상을 찾지 못했다.');

    let text: string;
    try {
      text = await from.saveProject();
    } catch (err) {
      return fail(`바꾸기 전 대상(${fromDesc})에서 프로젝트 텍스트를 받지 못했다: ${errorText(err)}. 새 대상의 문서는 그대로다.`);
    }
    let r: ActionResult;
    try {
      // 옮긴 문서는 파일로 저장된 적이 없으므로 저장 안 됨으로 둔다(다음 doc_new가 확인 없이 지우지 않게)
      r = await to.loadProject(text, { markDirty: true });
    } catch (err) {
      return fail(`새 대상(${toDesc})에 문서를 넣지 못했다: ${errorText(err)}.`);
    }
    if (!r.ok) {
      return fail(`새 대상(${toDesc})이 프로젝트 텍스트를 읽지 못했다: ${r.message ?? '이유 문구가 없다'}. 새 대상의 문서는 바뀌지 않았다.`);
    }
    return {
      ok: true,
      message: `${head} 바꾸기 전 대상(${fromDesc})의 문서를 프로젝트 텍스트로 옮겨 지금 대상의 문서를 바꿨다.`,
      transferred: true,
      status: status(),
    };
  };

  return { acquire, status, setMode };
}

export const targetRouterApi: TargetRouterApi = { create };
