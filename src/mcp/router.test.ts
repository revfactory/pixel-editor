// mcp-router 수용 기준 검사. 가짜 브리지(테스트가 탭·포트 상태를 바꾼다)와 가짜 대상(저장 텍스트를 정하고 불러온 인자를 기록)을 쓴다.
// 같은 웨이브의 headless.ts는 가져오지 않는다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ActionResult } from '../core/types';
import { DEBUG_AUTOSAVE_NONE, PXE_HOOK_VERSION } from '../debug/types';
import type { DebugSummary, LoadProjectOptions } from '../debug/types';
import { targetRouterApi } from './router';
import { TARGET_TRANSFER_DIRTY_MESSAGE } from './types';
import type { BridgeServer, EditorTarget, LiveTab, TargetKind, TargetMode, TargetRouter } from './types';

const PAGE_URL = 'http://localhost:5173/';
const PORT_ERROR = '포트 5199 사용 중 … PXE_MCP_PORT';

interface FakeTarget extends EditorTarget {
  saveText: string;
  saveCalls: number;
  /** loadProject가 받은 텍스트 */
  readonly loaded: string[];
  /** (개정 6) loadProject가 받은 둘째 인자 */
  readonly loadOpts: (LoadProjectOptions | undefined)[];
  /** loadProject가 돌려줄 값. Error면 거부한다 */
  loadResult: ActionResult | Error;
  /** saveProject가 거부할 Error. null이면 saveText를 돌려준다 */
  saveError: Error | null;
  /** (개정 6) summary()가 돌려줄 dirty */
  dirty: boolean;
  /** (개정 6) summary()가 거부할 Error. null이면 요약을 돌려준다 */
  summaryError: Error | null;
  summaryCalls: number;
}

/** 가짜 요약. 라우터는 dirty만 읽으므로 나머지는 고정값이다 */
function makeSummary(dirty: boolean): DebugSummary {
  return {
    name: '테스트',
    width: 32,
    height: 32,
    layers: [{ id: 'l1', name: '레이어 1', visible: true, opacity: 1 }],
    frames: [{ id: 'f1', duration: 100 }],
    activeLayerId: 'l1',
    activeLayerIndex: 0,
    activeFrame: 0,
    tool: 'pen',
    toolOptions: { brushSize: 1, pixelPerfect: false, fillMode: 'contiguous', shapeFilled: false, symmetry: false, symmetryAxis2: null },
    primary: '#080808',
    secondary: '#f8f8f8',
    palette: ['#080808', '#f8f8f8'],
    selection: null,
    view: { zoom: 8, panX: 0, panY: 0, showGrid: true },
    onion: { enabled: false, before: 1, after: 1, opacity: 0.35 },
    effects: {
      outline: { placement: 'outside', neighbors: 4, color: '#080808' },
      replace: { from: '#080808', to: '#f8f8f8' },
      scope: 'cel',
    },
    preview: { playing: false, frame: 0, scale: 2, background: 'checker' },
    undoDepth: dirty ? 1 : 0,
    redoDepth: 0,
    dirty,
    revision: dirty ? 1 : 0,
    notice: null,
    noticeSeq: null,
    autosave: DEBUG_AUTOSAVE_NONE,
    hover: null,
  };
}

function makeTarget(kind: TargetKind, label: string, saveText = ''): FakeTarget {
  const unused = (): Promise<never> => Promise.reject(new Error('이 테스트에서 쓰지 않는 함수다'));
  const t: FakeTarget = {
    kind,
    label,
    saveText,
    saveCalls: 0,
    loaded: [],
    loadOpts: [],
    loadResult: { ok: true },
    saveError: null,
    dirty: false,
    summaryError: null,
    summaryCalls: 0,
    summary: async () => {
      t.summaryCalls += 1;
      if (t.summaryError !== null) throw t.summaryError;
      return makeSummary(t.dirty);
    },
    getPixel: unused,
    getCompositePixel: unused,
    celHash: unused,
    celCopy: unused,
    alphaStats: unused,
    colorCounts: unused,
    run: unused,
    stroke: unused,
    exportPng: unused,
    exportSheet: unused,
    savePalette: unused,
    loadPalette: unused,
    saveProject: async () => {
      t.saveCalls += 1;
      if (t.saveError !== null) throw t.saveError;
      return t.saveText;
    },
    loadProject: async (text: string, opts?: LoadProjectOptions) => {
      t.loaded.push(text);
      t.loadOpts.push(opts);
      if (t.loadResult instanceof Error) throw t.loadResult;
      return t.loadResult;
    },
    drawPixelMap: unused,
    readPixelMap: unused,
    previewImage: unused,
  };
  return t;
}

interface FakeBridge extends BridgeServer {
  tabList: LiveTab[];
  liveTarget: EditorTarget | null;
  isListening: boolean;
  errorText: string | null;
  portNumber: number;
  /** target()이 받은 label */
  readonly targetLabels: (string | undefined)[];
}

function makeBridge(): FakeBridge {
  const b: FakeBridge = {
    tabList: [],
    liveTarget: null,
    isListening: true,
    errorText: null,
    portNumber: 5199,
    targetLabels: [],
    port: () => b.portNumber,
    listening: () => b.isListening,
    error: () => b.errorText,
    tabs: () => b.tabList,
    target: (label?: string) => {
      b.targetLabels.push(label);
      return b.liveTarget;
    },
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return b;
}

function tab(id: number, pageUrl: string, hookVersion: number): LiveTab {
  return { id, pageUrl, connectedAt: '2026-10-28T00:00:00.000Z', hookVersion, compatible: hookVersion === PXE_HOOK_VERSION };
}

interface Fixture {
  readonly bridge: FakeBridge;
  readonly live: FakeTarget;
  readonly headless: FakeTarget;
  readonly router: TargetRouter;
  /** createHeadless가 불린 횟수 */
  created(): number;
  connect(): void;
  disconnect(): void;
}

function setup(initialMode?: TargetMode): Fixture {
  const bridge = makeBridge();
  const live = makeTarget('live', PAGE_URL, 'LIVE-PROJECT');
  const headless = makeTarget('headless', '헤드리스', 'HEADLESS-PROJECT');
  let count = 0;
  const router = targetRouterApi.create({
    bridge,
    createHeadless: () => {
      count += 1;
      return headless;
    },
    initialMode,
  });
  return {
    bridge,
    live,
    headless,
    router,
    created: () => count,
    connect: () => {
      bridge.tabList = [tab(1, PAGE_URL, PXE_HOOK_VERSION)];
      bridge.liveTarget = live;
    },
    disconnect: () => {
      bridge.tabList = [];
      bridge.liveTarget = null;
    },
  };
}

describe('targetRouterApi', () => {
  it('auto·탭 없음에서 acquire를 세 번 부르면 세 번 모두 헤드리스이고 createHeadless는 한 번만 불렸으며 switched는 모두 null이다. 라우터를 만들기만 하고 acquire·setMode를 부르지 않으면 createHeadless가 불리지 않는다', () => {
    const f = setup();
    expect(f.created()).toBe(0);
    const a = f.router.acquire('editor_status');
    const b = f.router.acquire('draw_pixel_map');
    const c = f.router.acquire('read_pixel_map');
    expect(a.target).toBe(f.headless);
    expect(b.target).toBe(f.headless);
    expect(c.target).toBe(f.headless);
    expect([a.switched, b.switched, c.switched]).toEqual([null, null, null]);
    expect(f.created()).toBe(1);
    // 도구 이름을 브리지 요청 label로 넘긴다
    expect(f.bridge.targetLabels).toEqual(['editor_status', 'draw_pixel_map', 'read_pixel_map']);
  });

  it('auto·탭 없음: bridge가 null이어도 헤드리스를 한 번만 만들고, headless 시작 모드는 탭을 묻지 않는다', () => {
    let count = 0;
    const headless = makeTarget('headless', '헤드리스');
    const router = targetRouterApi.create({
      bridge: null,
      createHeadless: () => {
        count += 1;
        return headless;
      },
    });
    expect(count).toBe(0);
    expect(router.acquire('doc_new').target).toBe(headless);
    expect(router.acquire('doc_new').target).toBe(headless);
    expect(count).toBe(1);

    const f = setup('headless');
    f.connect();
    expect(f.router.acquire('doc_new').target).toBe(f.headless);
    expect(f.bridge.targetLabels).toEqual([]);
  });

  it("auto에서 호환 탭이 생기면 다음 acquire가 live이고 switched에 '실시간'이 있다. 탭이 사라지면 다음 acquire가 headless이고 switched에 '헤드리스'가 있다. 그다음 acquire의 switched는 null이다", () => {
    const f = setup();
    const first = f.router.acquire('editor_status');
    expect(first.target.kind).toBe('headless');
    expect(first.switched).toBeNull();

    f.connect();
    const toLive = f.router.acquire('draw_pixel_map');
    expect(toLive.target).toBe(f.live);
    expect(toLive.switched).toContain('실시간');
    expect(toLive.switched).toContain(PAGE_URL);
    const stillLive = f.router.acquire('draw_pixel_map');
    expect(stillLive.target).toBe(f.live);
    expect(stillLive.switched).toBeNull();

    f.disconnect();
    const toHeadless = f.router.acquire('draw_pixel_map');
    expect(toHeadless.target).toBe(f.headless);
    expect(toHeadless.switched).toContain('헤드리스');
    expect(toHeadless.switched).toContain('탭의 문서와 다른 문서');

    const after = f.router.acquire('draw_pixel_map');
    expect(after.target).toBe(f.headless);
    expect(after.switched).toBeNull();
    // 헤드리스로 돌아와도 처음 만든 엔진을 다시 쓴다
    expect(f.created()).toBe(1);
  });

  it('처음 acquire가 live여도 switched는 null이다(앞 acquire가 없으면 알리지 않는다)', () => {
    const f = setup();
    f.connect();
    const a = f.router.acquire('editor_status');
    expect(a.target).toBe(f.live);
    expect(a.switched).toBeNull();
    expect(f.created()).toBe(0);
  });

  it("setMode('live')를 탭 없이 부르면 ok false, status().mode가 그대로 'auto'이고 message에 'npm run dev'가 있다. mode live에 탭이 있다가 사라지면 acquire가 Error를 던지고 문구에 'npm run dev'와 'auto'가 있다", async () => {
    const f = setup();
    const refused = await f.router.setMode('live');
    expect(refused.ok).toBe(false);
    expect(refused.transferred).toBe(false);
    expect(refused.message).toContain('npm run dev');
    expect(refused.message).toContain('editor_target');
    expect(refused.status.mode).toBe('auto');
    expect(f.router.status().mode).toBe('auto');

    f.connect();
    const switched = await f.router.setMode('live');
    expect(switched.ok).toBe(true);
    expect(f.router.status().mode).toBe('live');
    expect(f.router.acquire('draw_stroke').target).toBe(f.live);

    f.disconnect();
    expect(() => f.router.acquire('draw_stroke')).toThrow(Error);
    let message = '';
    try {
      f.router.acquire('draw_stroke');
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toContain('npm run dev');
    expect(message).toContain('auto');
    expect(message).toContain('editor_target');
    // live 고정에서는 헤드리스를 만들지 않는다
    expect(f.created()).toBe(0);
  });

  it('실패한 acquire는 마지막 종류를 바꾸지 않는다: live 고정에서 탭이 끊겨 실패한 뒤 다시 붙으면 switched는 null이다', () => {
    const f = setup('live');
    f.connect();
    expect(f.router.acquire('editor_status').switched).toBeNull();
    f.disconnect();
    expect(() => f.router.acquire('editor_status')).toThrow(Error);
    f.connect();
    const again = f.router.acquire('editor_status');
    expect(again.target).toBe(f.live);
    expect(again.switched).toBeNull();
  });

  it("live 대상이 있을 때 setMode('headless', {transfer: true})는 live 대상의 saveProject를 부르고 그 텍스트로 헤드리스의 loadProject를 불러 {ok: true, transferred: true}다. loadProject가 {ok: false, message: '깨진 파일'}이면 ok false, message에 '깨진 파일'이 있고 status().mode는 'headless'다", async () => {
    const ok = setup();
    ok.connect();
    const r = await ok.router.setMode('headless', { transfer: true });
    expect(ok.live.saveCalls).toBe(1);
    expect(ok.headless.loaded).toEqual(['LIVE-PROJECT']);
    expect(r.ok).toBe(true);
    expect(r.transferred).toBe(true);
    expect(r.status.mode).toBe('headless');
    expect(ok.router.status().mode).toBe('headless');

    const bad = setup();
    bad.connect();
    bad.headless.loadResult = { ok: false, message: '깨진 파일' };
    const failed = await bad.router.setMode('headless', { transfer: true });
    expect(failed.ok).toBe(false);
    expect(failed.transferred).toBe(false);
    expect(failed.message).toContain('깨진 파일');
    expect(bad.headless.loaded).toEqual(['LIVE-PROJECT']);
    expect(bad.router.status().mode).toBe('headless');
    expect(failed.status.mode).toBe('headless');
  });

  it('헤드리스 → 실시간으로 옮기기: headless 모드에서 setMode(live, transfer)는 헤드리스 문서를 탭의 loadProject로 넣는다', async () => {
    const f = setup('headless');
    f.connect();
    const r = await f.router.setMode('live', { transfer: true });
    expect(r).toMatchObject({ ok: true, transferred: true });
    expect(f.headless.saveCalls).toBe(1);
    expect(f.live.loaded).toEqual(['HEADLESS-PROJECT']);
    expect(f.headless.loaded).toEqual([]);
    expect(r.message).toContain('옮겨');
  });

  it('두 대상이 같으면 옮기지 않는다: auto·탭 없음에서 setMode(headless, transfer)는 saveProject·loadProject를 부르지 않고 ok true, transferred false다', async () => {
    const f = setup();
    const r = await f.router.setMode('headless', { transfer: true });
    expect(r).toMatchObject({ ok: true, transferred: false });
    expect(f.headless.saveCalls).toBe(0);
    expect(f.headless.loaded).toEqual([]);
    expect(f.router.status().mode).toBe('headless');
    expect(r.message).toContain('옮기지 않았다');
  });

  it('transfer 없이 대상 종류가 바뀌면 문서를 옮기지 않고 그 사실을 알린다', async () => {
    const f = setup();
    f.connect();
    const r = await f.router.setMode('headless');
    expect(r).toMatchObject({ ok: true, transferred: false });
    expect(f.live.saveCalls).toBe(0);
    expect(f.headless.loaded).toEqual([]);
    expect(r.message).toContain('옮기지 않았다');
    // transfer 없는 전환에는 헤드리스를 만들 필요가 없다
    expect(f.created()).toBe(0);
  });

  it('saveProject가 거부되거나 loadProject가 예외를 던지면 ok false, 모드는 바뀐 채 이유가 message에 있다', async () => {
    const saveFail = setup();
    saveFail.connect();
    saveFail.live.saveError = new Error('탭이 응답하지 않았다');
    const r1 = await saveFail.router.setMode('headless', { transfer: true });
    expect(r1).toMatchObject({ ok: false, transferred: false });
    expect(r1.message).toContain('탭이 응답하지 않았다');
    expect(saveFail.headless.loaded).toEqual([]);
    expect(saveFail.router.status().mode).toBe('headless');

    const loadThrow = setup('headless');
    loadThrow.connect();
    loadThrow.live.loadResult = new Error('브라우저 탭 연결이 끊겼다');
    const r2 = await loadThrow.router.setMode('live', { transfer: true });
    expect(r2).toMatchObject({ ok: false, transferred: false });
    expect(r2.message).toContain('브라우저 탭 연결이 끊겼다');
    expect(loadThrow.router.status().mode).toBe('live');
  });

  it('setMode 뒤 첫 acquire에는 switched 문구를 붙이지 않는다', async () => {
    const f = setup();
    f.connect();
    expect(f.router.acquire('editor_status').target).toBe(f.live);
    await f.router.setMode('headless', { transfer: true });
    const a = f.router.acquire('draw_pixel_map');
    expect(a.target).toBe(f.headless);
    expect(a.switched).toBeNull();

    await f.router.setMode('auto');
    const b = f.router.acquire('draw_pixel_map');
    expect(b.target).toBe(f.live);
    expect(b.switched).toBeNull();
  });

  it("bridge.listening()이 false이고 error()가 '포트 5199 사용 중 … PXE_MCP_PORT'이면 status().reason에 그 문구가 있고 current가 'headless'다. bridge가 null이면 live.tabs가 []이고 current가 'headless'다", () => {
    const f = setup();
    f.bridge.isListening = false;
    f.bridge.errorText = PORT_ERROR;
    const s = f.router.status();
    expect(s.reason).toContain(PORT_ERROR);
    expect(s.current).toBe('headless');
    expect(s.live).toEqual({ port: 5199, listening: false, error: PORT_ERROR, tabs: [] });
    expect(f.router.acquire('editor_status').target).toBe(f.headless);

    const noBridge = targetRouterApi.create({ bridge: null, createHeadless: () => makeTarget('headless', '헤드리스') });
    const n = noBridge.status();
    expect(n.live.tabs).toEqual([]);
    expect(n.live).toEqual({ port: 0, listening: false, error: null, tabs: [] });
    expect(n.current).toBe('headless');
    expect(n.mode).toBe('auto');
    expect(n.reason).toContain('쓰지 않는 설정');
  });

  it("hookVersion 1인 탭만 있으면(target()은 null) status().current가 'headless'이고 reason에 '새로 고'가 있다. auto·탭 없음의 reason에 'npm run dev'가 있고, 호환 탭이 있으면 reason에 그 탭 pageUrl이 있다", () => {
    const old = setup();
    old.bridge.tabList = [tab(1, 'http://localhost:5180/', 1)];
    old.bridge.liveTarget = null;
    const s1 = old.router.status();
    expect(s1.current).toBe('headless');
    expect(s1.reason).toContain('새로 고');
    expect(s1.reason).toContain(`탭 1, 서버 ${PXE_HOOK_VERSION}`);

    const none = setup();
    const s2 = none.router.status();
    expect(s2.current).toBe('headless');
    expect(s2.reason).toContain('npm run dev');

    const withTab = setup();
    withTab.connect();
    const s3 = withTab.router.status();
    expect(s3.current).toBe('live');
    expect(s3.reason).toContain(PAGE_URL);
  });

  it("live 고정·탭 없음이면 current가 null이고 reason에 'npm run dev'와 'auto'가 있다. headless 고정이면 탭이 있어도 current가 'headless'다", () => {
    const live = setup('live');
    const s = live.router.status();
    expect(s.mode).toBe('live');
    expect(s.current).toBeNull();
    expect(s.reason).toContain('npm run dev');
    expect(s.reason).toContain("editor_target {mode: 'auto'}");

    const fixed = setup('headless');
    fixed.connect();
    const h = fixed.router.status();
    expect(h.current).toBe('headless');
    expect(h.reason).toContain('고정');
    expect(h.reason).toContain(PAGE_URL);
  });

  it('status()의 live.tabs는 bridge.tabs()와 같고 status()를 불러도 createHeadless가 불리지 않는다', () => {
    const f = setup();
    f.bridge.tabList = [tab(1, 'http://localhost:5180/', 1), tab(2, PAGE_URL, PXE_HOOK_VERSION)];
    f.bridge.liveTarget = f.live;
    const s = f.router.status();
    expect(s.live.tabs).toEqual(f.bridge.tabs());
    expect(s.live.port).toBe(5199);
    expect(s.live.listening).toBe(true);
    expect(s.live.error).toBeNull();
    f.disconnect();
    f.router.status();
    const h = setup('headless');
    h.router.status();
    expect(f.created()).toBe(0);
    expect(h.created()).toBe(0);
  });

  // ── (개정 6) 탭 바뀜 알림 ──

  it("router: 탭 1(호환)로 live acquire 뒤 탭 2가 최신 호환 탭이 되면 다음 acquire의 switched에 '다른 브라우저 탭'과 탭 2의 pageUrl이 있고, 그다음 acquire의 switched는 null이다. 탭이 그대로면 switched null(기존)이다", () => {
    const f = setup();
    f.connect();
    expect(f.router.acquire('editor_status').switched).toBeNull();
    // 탭이 그대로면 알리지 않는다
    expect(f.router.acquire('draw_pixel_map').switched).toBeNull();

    // 사용자가 탭을 하나 더 열었다
    const second = makeTarget('live', 'http://localhost:5181/');
    f.bridge.tabList = [tab(1, PAGE_URL, PXE_HOOK_VERSION), tab(2, 'http://localhost:5181/', PXE_HOOK_VERSION)];
    f.bridge.liveTarget = second;
    const moved = f.router.acquire('draw_pixel_map');
    expect(moved.target).toBe(second);
    expect(moved.switched).toContain('다른 브라우저 탭');
    expect(moved.switched).toContain('http://localhost:5181/');
    // 앞 탭 주소와 다른 문서라는 사실
    expect(moved.switched).toContain(PAGE_URL);
    expect(moved.switched).toContain('다른 문서');
    expect(f.router.acquire('draw_pixel_map').switched).toBeNull();

    // 더 최근에 붙은 탭이라도 훅 버전이 다르면 대상이 아니므로 알리지 않는다
    f.bridge.tabList = [...f.bridge.tabList, tab(3, 'http://localhost:5182/', 1)];
    expect(f.router.acquire('draw_pixel_map').switched).toBeNull();

    // 같은 주소의 탭이 새로 고쳐져 번호가 바뀌어도 알린다
    f.bridge.tabList = [tab(1, PAGE_URL, PXE_HOOK_VERSION), tab(4, 'http://localhost:5181/', PXE_HOOK_VERSION)];
    const refreshed = f.router.acquire('read_pixel_map');
    expect(refreshed.switched).toContain('다른 브라우저 탭');
    expect(refreshed.switched).toContain('http://localhost:5181/');
    expect(f.router.acquire('read_pixel_map').switched).toBeNull();
  });

  it('탭 바뀜: setMode가 새 탭을 알렸으면 다음 acquire는 알리지 않는다. 실패한 acquire(live 고정·탭 없음)는 기억한 탭 번호를 바꾸지 않아 다른 탭으로 다시 붙으면 알린다', async () => {
    const f = setup();
    f.connect();
    expect(f.router.acquire('editor_status').switched).toBeNull();
    const second = makeTarget('live', 'http://localhost:5181/');
    f.bridge.tabList = [tab(1, PAGE_URL, PXE_HOOK_VERSION), tab(2, 'http://localhost:5181/', PXE_HOOK_VERSION)];
    f.bridge.liveTarget = second;
    const r = await f.router.setMode('live');
    expect(r.ok).toBe(true);
    expect(r.message).toContain('http://localhost:5181/');
    expect(f.router.acquire('draw_pixel_map').switched).toBeNull();

    // live 고정에서 탭이 모두 끊겨 acquire가 실패한 뒤 탭 2가 다시 붙으면 같은 탭이라 알리지 않는다
    f.bridge.tabList = [];
    f.bridge.liveTarget = null;
    expect(() => f.router.acquire('draw_pixel_map')).toThrow(Error);
    f.bridge.tabList = [tab(2, 'http://localhost:5181/', PXE_HOOK_VERSION)];
    f.bridge.liveTarget = second;
    expect(f.router.acquire('draw_pixel_map').switched).toBeNull();

    // 다시 실패한 뒤 다른 탭(5)이 붙으면 알린다
    f.bridge.tabList = [];
    f.bridge.liveTarget = null;
    expect(() => f.router.acquire('draw_pixel_map')).toThrow(Error);
    const third = makeTarget('live', 'http://localhost:5183/');
    f.bridge.tabList = [tab(5, 'http://localhost:5183/', PXE_HOOK_VERSION)];
    f.bridge.liveTarget = third;
    const again = f.router.acquire('draw_pixel_map');
    expect(again.target).toBe(third);
    expect(again.switched).toContain('다른 브라우저 탭');
    expect(again.switched).toContain('http://localhost:5183/');
    expect(again.switched).toContain('http://localhost:5181/');
  });

  // ── (개정 6) 옮기기 전 저장 안 됨 확인 ──

  it("router setMode(transfer): 옮길 곳 summary().dirty가 true이면 discard 없이 {ok: false, transferred: false}이고 message가 TARGET_TRANSFER_DIRTY_MESSAGE로 시작하며 'project_save'와 'discard: true'가 있고, status().mode가 호출 전 모드이며, 두 대상의 saveProject·loadProject가 불리지 않는다. {transfer: true, discard: true}면 옮기고 loadProject가 (텍스트, {markDirty: true})로 불린다. dirty가 false면 discard 없이 옮긴다. transfer 없는 전환과 같은 종류 사이 전환은 summary를 부르지 않는다. summary가 거부되면 모드 그대로 ok false다", async () => {
    // 헤드리스 → 실시간: 탭 문서가 저장 안 됨
    const f = setup('headless');
    f.connect();
    f.live.dirty = true;
    expect(f.router.acquire('editor_status').target).toBe(f.headless);
    const refused = await f.router.setMode('live', { transfer: true });
    expect(refused.ok).toBe(false);
    expect(refused.transferred).toBe(false);
    expect(refused.message.startsWith(TARGET_TRANSFER_DIRTY_MESSAGE)).toBe(true);
    expect(refused.message.startsWith('옮길 곳의 문서에 저장하지 않은 변경이 있어 대상 모드와 문서를 바꾸지 않았다.')).toBe(true);
    expect(refused.message).toContain('project_save');
    expect(refused.message).toContain('discard: true');
    expect(refused.message).toContain(PAGE_URL);
    expect(refused.message).toContain("editor_target {mode: 'live'}");
    expect(refused.status.mode).toBe('headless');
    expect(f.router.status().mode).toBe('headless');
    expect(f.live.summaryCalls).toBe(1);
    expect([f.headless.saveCalls, f.live.saveCalls]).toEqual([0, 0]);
    expect([f.headless.loaded, f.live.loaded]).toEqual([[], []]);
    // 거부는 기억한 대상도 바꾸지 않는다: 다음 acquire는 그대로 헤드리스이고 알림이 없다
    const kept = f.router.acquire('draw_pixel_map');
    expect(kept.target).toBe(f.headless);
    expect(kept.switched).toBeNull();

    // discard: true면 옮기고 옮긴 문서를 저장 안 됨으로 표시하게 한다
    const forced = await f.router.setMode('live', { transfer: true, discard: true });
    expect(forced).toMatchObject({ ok: true, transferred: true });
    expect(f.headless.saveCalls).toBe(1);
    expect(f.live.loaded).toEqual(['HEADLESS-PROJECT']);
    expect(f.live.loadOpts).toEqual([{ markDirty: true }]);
    expect(f.router.status().mode).toBe('live');

    // 실시간 → 헤드리스: 헤드리스가 저장 안 됨
    const back = setup();
    back.connect();
    back.headless.dirty = true;
    const r2 = await back.router.setMode('headless', { transfer: true });
    expect(r2).toMatchObject({ ok: false, transferred: false });
    expect(r2.message.startsWith(TARGET_TRANSFER_DIRTY_MESSAGE)).toBe(true);
    expect(r2.message).toContain('헤드리스');
    expect(r2.message).toContain("editor_target {mode: 'headless'}");
    expect(r2.message).toContain("{mode: 'headless', transfer: true, discard: true}");
    expect(back.router.status().mode).toBe('auto');
    expect([back.live.saveCalls, back.headless.loaded.length]).toEqual([0, 0]);

    // dirty가 false면 discard 없이 옮긴다
    const clean = setup();
    clean.connect();
    const r3 = await clean.router.setMode('headless', { transfer: true });
    expect(r3).toMatchObject({ ok: true, transferred: true });
    expect(clean.headless.summaryCalls).toBe(1);
    expect(clean.headless.loaded).toEqual(['LIVE-PROJECT']);
    expect(clean.headless.loadOpts).toEqual([{ markDirty: true }]);

    // transfer 없는 전환은 summary를 부르지 않는다
    const plain = setup();
    plain.connect();
    plain.live.dirty = true;
    plain.headless.dirty = true;
    expect(await plain.router.setMode('headless')).toMatchObject({ ok: true, transferred: false });
    expect(await plain.router.setMode('auto')).toMatchObject({ ok: true, transferred: false });
    expect([plain.live.summaryCalls, plain.headless.summaryCalls]).toEqual([0, 0]);

    // 같은 종류 사이 전환(auto·탭 없음 → headless)은 transfer여도 summary를 부르지 않는다
    const same = setup();
    same.headless.dirty = true;
    expect(await same.router.setMode('headless', { transfer: true })).toMatchObject({ ok: true, transferred: false });
    expect(same.headless.summaryCalls).toBe(0);
    expect(same.headless.loaded).toEqual([]);

    // summary가 거부되면 모드 그대로 ok false
    const broken = setup('headless');
    broken.connect();
    broken.live.summaryError = new Error('탭이 응답하지 않았다');
    const r4 = await broken.router.setMode('live', { transfer: true });
    expect(r4).toMatchObject({ ok: false, transferred: false });
    expect(r4.message).toContain('상태를 읽지 못했다');
    expect(r4.message).toContain('탭이 응답하지 않았다');
    expect(broken.router.status().mode).toBe('headless');
    expect([broken.headless.saveCalls, broken.live.loaded.length]).toEqual([0, 0]);
  });

  it('router.ts는 console.log·info·debug를 쓰지 않고 headless.ts를 가져오지 않는다', () => {
    const source = readFileSync(new URL('./router.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/console\.(log|info|debug)/);
    expect(source).not.toMatch(/from '\.\/headless'/);
  });
});
