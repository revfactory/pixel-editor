// tools-doc 수용 기준 검사. SDK Client를 InMemoryTransport로 서버와 잇고 헤드리스 대상에서 도구를 부른다.
// 결과 JSON만 보지 않고 같은 대상의 summary·celHash·getPixel로 상태를 직접 확인한다. 기대값은 결과를 그대로 적는다.
// 같은 웨이브의 다른 도구 묶음은 쓰지 않으므로 준비 그림은 대상 함수(drawPixelMap)로 만든다.
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 테스트마다 지운다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Action, ActionResult, HexColor } from '../core/types';
import { DEBUG_AUTOSAVE_NONE, PXE_HOOK_VERSION } from '../debug/types';
import type { DebugAutosave } from '../debug/types';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import { toolKit } from './tool-kit';
import { docTools } from './tools-doc';
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_GROUPS,
  MCP_TOOL_INFO,
  MCP_TOOL_JSON_BUDGET,
  TARGET_TRANSFER_DIRTY_MESSAGE,
} from './types';
import type { BridgeServer, EditorTarget, LiveTab, McpToolName, TargetMode, TargetRouter } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const SOURCE_PATH = fileURLToPath(new URL('./tools-doc.ts', import.meta.url));
const LIVE_URL = 'http://localhost:5180/';

interface Session {
  readonly client: Client;
  readonly router: TargetRouter;
  readonly registered: readonly McpToolName[];
  readonly dir: string;
}

const sessions: Session[] = [];

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) {
    await s.client.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

interface SwitchableBridge {
  readonly bridge: BridgeServer;
  /** 사람이 npm run dev 탭을 열어 연결된 상태로 바꾼다 */
  attach(live: EditorTarget): void;
  /** 탭 연결이 끊긴 상태로 바꾼다 */
  detach(): void;
}

/** 탭 목록과 실시간 대상을 테스트가 정하고 도중에 바꿀 수 있는 가짜 브리지. 포트는 열린 것으로 둔다 */
function switchableBridge(initial: EditorTarget | null = null): SwitchableBridge {
  let live = initial;
  const tab: LiveTab = {
    id: 1,
    pageUrl: LIVE_URL,
    connectedAt: '2026-10-28T00:00:00.000Z',
    hookVersion: PXE_HOOK_VERSION,
    compatible: true,
  };
  const bridge: BridgeServer = {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => (live === null ? [] : [tab]),
    target: () => live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return {
    bridge,
    attach: (t) => {
      live = t;
    },
    detach: () => {
      live = null;
    },
  };
}

function fakeBridge(live: EditorTarget | null): BridgeServer {
  return switchableBridge(live).bridge;
}

/** 헤드리스 엔진을 실시간 대상처럼 감싼 가짜 브라우저 탭 */
function fakeLiveTarget(): EditorTarget {
  return headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', LIVE_URL);
}

const SAVED_AT = '2026-10-28T01:02:03.000Z';

interface AutosaveTab {
  readonly target: EditorTarget;
  /** 대상의 run이 받은 액션 전부(순서대로) */
  readonly runs: Action[];
}

/**
 * 자동 저장 복원 배너 상태를 가진 가짜 브라우저 탭. 브라우저 조립 코드가 넘기는 summary().autosave를 흉내 낸다.
 * autosave.restore·discard는 result를 돌려주고, 성공이면 배너를 숨긴다(13-6절 2의 interactive: false 표).
 * 실패(깨진 기록)면 배너를 그대로 둔다. 다른 액션은 헤드리스 엔진이 실행한다
 */
function autosaveTab(bannerVisible: boolean, result: ActionResult = { ok: true }): AutosaveTab {
  const base = fakeLiveTarget();
  let autosave: DebugAutosave = bannerVisible ? { bannerVisible: true, savedAt: SAVED_AT } : DEBUG_AUTOSAVE_NONE;
  const runs: Action[] = [];
  const target: EditorTarget = {
    ...base,
    summary: async () => ({ ...(await base.summary()), autosave }),
    run: async (action: Action) => {
      runs.push(action);
      if (action.type === 'autosave.restore' || action.type === 'autosave.discard') {
        if (result.ok) autosave = DEBUG_AUTOSAVE_NONE;
        return result;
      }
      return base.run(action);
    },
  };
  return { target, runs };
}

async function open(opts: { readonly bridge?: BridgeServer | null; readonly initialMode?: TargetMode } = {}): Promise<Session> {
  const dir = mkdtempSync(path.join(TMP_BASE, 'tools-doc-'));
  const router = targetRouterApi.create({
    bridge: opts.bridge ?? null,
    createHeadless: () => headlessTargetApi.create(),
    initialMode: opts.initialMode,
  });
  const files = mcpFilesApi.create(dir);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const registered = docTools.register(server, { router, files, kit: toolKit });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-doc-test', version: '1' });
  await client.connect(clientSide);
  const s: Session = { client, router, registered, dir };
  sessions.push(s);
  return s;
}

/** 도구가 쓰는 대상과 같은 객체. 헤드리스만 쓰는 세션에서는 늘 같은 헤드리스 대상이다 */
function targetOf(s: Session): EditorTarget {
  return s.router.acquire('editor_status').target;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface Called {
  readonly isError: boolean;
  readonly body: Record<string, unknown>;
  /** content의 text를 줄바꿈으로 이은 문자열 */
  readonly text: string;
}

async function call(s: Session, name: McpToolName, args: Record<string, unknown> = {}): Promise<Called> {
  const r = await s.client.callTool({ name, arguments: args });
  const sc: unknown = r.structuredContent;
  const content: unknown = r.content;
  const text = Array.isArray(content)
    ? content.map((c: unknown) => (isRecord(c) && typeof c.text === 'string' ? c.text : '')).join('\n')
    : '';
  return { isError: r.isError === true, body: isRecord(sc) ? sc : {}, text };
}

async function paint(t: EditorTarget, x: number, y: number, color: HexColor = '#080808'): Promise<void> {
  const r = await t.drawPixelMap({ rows: ['K'], legend: { K: color }, x, y });
  expect(r).toEqual({ ok: true, changed: 1 });
}

const CHANGE_KEYS = ['changed', 'revision', 'undoDepth', 'redoDepth', 'dirty'] as const;

describe('도구 등록과 정의', () => {
  it("listTools()의 도구 이름 집합이 MCP_TOOL_GROUPS['doc']와 같고(8개), register가 돌려준 배열도 같다", async () => {
    const s = await open();
    const { tools } = await s.client.listTools();
    const expected = [
      'autosave_resolve',
      'doc_new',
      'doc_rename',
      'edit_redo',
      'edit_undo',
      'editor_status',
      'editor_target',
      'notice_set',
    ];
    expect(tools.map((t) => t.name).sort()).toEqual(expected);
    expect([...MCP_TOOL_GROUPS.doc].sort()).toEqual(expected);
    expect(tools).toHaveLength(8);
    expect([...s.registered]).toEqual([...MCP_TOOL_GROUPS.doc]);
  });

  it("모든 도구의 inputSchema.type이 'object'이고 최상위에 anyOf·oneOf가 없으며 모든 properties에 description이 있다. 도구 description은 100자 이상이다. title이 MCP_TOOL_INFO의 title이고, annotations가 readOnly 도구는 readOnlyHint true, 나머지는 destructiveHint가 MCP_TOOL_INFO의 destructive 값이다", async () => {
    const s = await open();
    const { tools } = await s.client.listTools();
    expect(tools).toHaveLength(8);
    for (const tool of tools) {
      const name = tool.name;
      const info = MCP_TOOL_INFO[MCP_TOOL_GROUPS.doc.find((n) => n === name) ?? 'editor_status'];
      expect(MCP_TOOL_GROUPS.doc.some((n) => n === name), name).toBe(true);
      expect(tool.inputSchema.type, name).toBe('object');
      expect(tool.inputSchema, name).not.toHaveProperty('anyOf');
      expect(tool.inputSchema, name).not.toHaveProperty('oneOf');
      const props = tool.inputSchema.properties ?? {};
      for (const [prop, schema] of Object.entries(props)) {
        expect(isRecord(schema), `${name}.${prop}`).toBe(true);
        const d = isRecord(schema) ? schema.description : undefined;
        expect(typeof d, `${name}.${prop}`).toBe('string');
        expect(String(d).length, `${name}.${prop}`).toBeGreaterThan(0);
        // .int()만 두면 ±2^53 범위가 들어가므로 정수 필드는 좁은 min·max를 함께 가진다
        if (isRecord(schema) && schema.type === 'integer') {
          expect(schema.minimum, `${name}.${prop}`).toBeGreaterThanOrEqual(0);
          expect(schema.maximum, `${name}.${prop}`).toBeLessThanOrEqual(512);
        }
      }
      expect((tool.description ?? '').length, name).toBeGreaterThanOrEqual(100);
      expect(tool.title, name).toBe(info.title);
      if (info.readOnly) {
        expect(tool.annotations?.readOnlyHint, name).toBe(true);
      } else {
        expect(tool.annotations?.destructiveHint, name).toBe(info.destructive);
      }
    }
    // 표의 값이 실제로 섞여 있는지(읽기 1, 파괴 2, 나머지 5) 확인해 위 비교가 한쪽 값만 검사하지 않게 한다
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('editor_status')?.annotations).toEqual({ readOnlyHint: true });
    expect(byName.get('doc_new')?.annotations).toEqual({ destructiveHint: true });
    expect(byName.get('editor_target')?.annotations).toEqual({ destructiveHint: true });
    expect(byName.get('doc_rename')?.annotations).toEqual({ destructiveHint: false });
    expect(byName.get('doc_new')?.title).toBe('새 문서');
  });

  it("JSON.stringify((await client.listTools()).tools, null, 2).length가 MCP_TOOL_JSON_BUDGET['doc'] 이하다", async () => {
    const s = await open();
    const { tools } = await s.client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    expect(MCP_TOOL_JSON_BUDGET.doc).toBe(7200);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.doc);
  });

  it('src/mcp/tools-doc.ts에 다른 tools-*.ts import와 console.log·console.info·console.debug 호출이 없다(파일 검색)', () => {
    const src = readFileSync(SOURCE_PATH, 'utf8');
    expect(src.length).toBeGreaterThan(1000);
    expect(src).not.toMatch(/from\s+['"]\.\/tools-/);
    expect(src).not.toMatch(/import\(\s*['"]\.\/tools-/);
    expect(src).not.toMatch(/console\.(log|info|debug)\s*\(/);
    // 검색식이 실제로 맞는지: 같은 식이 위반 문자열에는 걸린다
    expect("import { drawTools } from './tools-draw';").toMatch(/from\s+['"]\.\/tools-/);
    expect('console.log("x")').toMatch(/console\.(log|info|debug)\s*\(/);
  });

  it('tools-doc.ts에 failAfter가 없다(파일 검색). acquire 뒤 처리는 kit.afterAcquire로 감싸고 실패는 kit.fail(문구, acq)로 돌려준다', () => {
    const src = readFileSync(SOURCE_PATH, 'utf8');
    expect(src).not.toMatch(/failAfter/);
    expect(src).toMatch(/kit\.afterAcquire\(acq,/);
    // 주석을 뺀 코드에서 kit.fail(…) 호출마다 괄호 짝을 맞춰 인자를 읽고, 마지막 인자가 acq인지 본다
    const code = src
      .split('\n')
      .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
      .join('\n');
    const calls: string[] = [];
    for (let i = code.indexOf('kit.fail('); i >= 0; i = code.indexOf('kit.fail(', i + 1)) {
      let depth = 0;
      let end = i + 'kit.fail'.length;
      for (; end < code.length; end += 1) {
        const ch = code[end];
        if (ch === '(') depth += 1;
        if (ch === ')') depth -= 1;
        if (depth === 0) break;
      }
      calls.push(code.slice(i, end + 1));
    }
    const withoutAcq = calls.filter((c) => !/,\s*acq,?\s*\)$/.test(c));
    // acquire하지 않는 editor_target의 router 실패 하나만 acq 없이 돌려준다.
    // 나머지(doc_new 3, doc_rename 2, 실행 취소 2, notice_set 4, autosave_resolve 2)는 모두 acq를 넘긴다
    expect(withoutAcq).toEqual(['kit.fail(r.message)']);
    expect(calls).toHaveLength(14);
  });

  it("(개정 6) editor_status 설명에 'summary.autosave(복원 배너)', editor_target 설명에 discard 안내와 discard 매개변수(boolean, 설명 있음), autosave_resolve 설명에 '복원 배너가 없으면 오류다(editor_status의 summary.autosave)'가 있고 '기록이 없으면 오류다'는 없다", async () => {
    const s = await open();
    const { tools } = await s.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('editor_status')?.description).toContain('summary.autosave(복원 배너)');
    const target = byName.get('editor_target');
    expect(target?.description).toContain('transfer 때 옮길 곳에 저장하지 않은 변경이 있으면 discard: true가 필요하다');
    const discard = target?.inputSchema.properties?.discard;
    expect(discard).toEqual({ type: 'boolean', description: '옮길 곳의 저장 안 한 변경을 버린다(기본 false)' });
    expect(target?.inputSchema.required).toEqual(['mode']);
    const autosave = byName.get('autosave_resolve')?.description ?? '';
    expect(autosave).toContain('복원 배너가 없으면 오류다(editor_status의 summary.autosave)');
    expect(autosave).not.toContain('기록이 없으면 오류다');
  });
});

describe('editor_status', () => {
  it("editor_status {}는 ok이고 structuredContent의 target·status.current가 'headless', status.mode가 'auto', status.reason에 'npm run dev'가 있으며, summary.width가 32이고 summary에 hover 키가 없고 summary.effects가 있다", async () => {
    // 'npm run dev' 안내는 포트를 열었는데 탭이 없을 때의 문구라(13-5절) 탭 없는 가짜 브리지를 쓴다
    const s = await open({ bridge: fakeBridge(null) });
    const r = await call(s, 'editor_status');
    expect(r.isError).toBe(false);
    expect(r.body.ok).toBe(true);
    expect(r.body.target).toBe('headless');
    expect(r.body).toHaveProperty('status.current', 'headless');
    expect(r.body).toHaveProperty('status.mode', 'auto');
    const status = r.body.status;
    expect(isRecord(status) ? String(status.reason) : '').toContain('npm run dev');
    expect(r.body).toHaveProperty('status.live.listening', true);
    expect(r.body).toHaveProperty('status.live.tabs', []);
    expect(r.body).toHaveProperty('summary.width', 32);
    expect(r.body).toHaveProperty('summary.height', 32);
    expect(r.body.summary).not.toHaveProperty('hover');
    expect(r.body).toHaveProperty('summary.effects.scope');
    expect(r.body).toHaveProperty('summary.undoDepth', 0);
    // content 텍스트는 structuredContent와 같은 JSON이다
    expect(JSON.parse(r.text)).toEqual(r.body);
  });

  it("live 고정에 탭이 없어(status.current null) 대상을 얻을 수 없어도 editor_status는 ok이고 summary가 null이다", async () => {
    const s = await open({ bridge: fakeBridge(null), initialMode: 'live' });
    const r = await call(s, 'editor_status');
    expect(r.isError).toBe(false);
    expect(r.body.ok).toBe(true);
    expect(r.body.summary).toBeNull();
    expect(r.body).toHaveProperty('status.current', null);
    expect(r.body).toHaveProperty('status.mode', 'live');
    expect(r.body).not.toHaveProperty('target');
    const status = r.body.status;
    expect(isRecord(status) ? String(status.reason) : '').toContain('npm run dev');
  });
});

describe('editor_target', () => {
  it("editor_target {mode: 'headless'}는 ok이고 mode 'headless'다. 가짜 브리지에 탭이 없을 때 {mode: 'live'}는 isError이고 문구에 'npm run dev'가 있으며 그 뒤 editor_status의 status.mode는 'headless' 그대로다", async () => {
    const s = await open({ bridge: fakeBridge(null) });
    const h = await call(s, 'editor_target', { mode: 'headless' });
    expect(h.isError).toBe(false);
    expect(h.body.mode).toBe('headless');
    expect(h.body.current).toBe('headless');
    expect(h.body.target).toBe('headless');
    expect(h.body.transferred).toBe(false);
    expect(typeof h.body.message).toBe('string');
    expect(h.body).toHaveProperty('status.mode', 'headless');

    const live = await call(s, 'editor_target', { mode: 'live' });
    expect(live.isError).toBe(true);
    expect(live.text).toContain('npm run dev');
    expect(live.body.ok).toBe(false);

    const st = await call(s, 'editor_status');
    expect(st.isError).toBe(false);
    expect(st.body).toHaveProperty('status.mode', 'headless');
    expect(st.body.target).toBe('headless');
  });

  it("가짜 실시간 대상이 있을 때, 헤드리스에 한 화소를 칠한 뒤 {mode: 'live', transfer: true}는 ok, transferred true이고 실시간 대상의 celHash가 헤드리스와 같다", async () => {
    const live = fakeLiveTarget();
    const s = await open({ bridge: fakeBridge(live) });
    // auto에서는 탭이 연결되어 있으므로 먼저 헤드리스로 고정해 헤드리스 문서에 그린다
    const h = await call(s, 'editor_target', { mode: 'headless' });
    expect(h.isError).toBe(false);
    const headless = targetOf(s);
    expect(headless.kind).toBe('headless');
    await paint(headless, 5, 6, '#08f8f8');
    expect(await live.getPixel(5, 6)).toBe('#00000000');
    expect(await live.celHash()).not.toBe(await headless.celHash());

    const r = await call(s, 'editor_target', { mode: 'live', transfer: true });
    expect(r.isError).toBe(false);
    expect(r.body.transferred).toBe(true);
    expect(r.body.mode).toBe('live');
    expect(r.body.current).toBe('live');
    expect(r.body.target).toBe('live');
    expect(await live.celHash()).toBe(await headless.celHash());
    expect(await live.getPixel(5, 6)).toBe('#08f8f8');

    // 그 뒤 도구는 실시간 대상을 고친다
    const st = await call(s, 'editor_status');
    expect(st.body.target).toBe('live');
    expect(st.body).toHaveProperty('status.current', 'live');
  });

  it("옮길 곳(가짜 실시간 대상)이 dirty일 때 editor_target {mode: 'live', transfer: true}는 isError이고 문구에 '저장하지 않은 변경'과 'discard'가 있으며 이어 부른 editor_status의 status.mode가 호출 전 모드다. {mode: 'live', transfer: true, discard: true}는 transferred true이고 실시간 대상 summary().dirty가 true다", async () => {
    // 사람이 탭에서 (3,3)에 노란 화소를 그려 저장하지 않은 상태
    const live = fakeLiveTarget();
    await paint(live, 3, 3, '#f8f808');
    expect((await live.summary()).dirty).toBe(true);
    const s = await open({ bridge: fakeBridge(live) });
    expect((await call(s, 'editor_target', { mode: 'headless' })).isError).toBe(false);
    const headless = targetOf(s);
    await paint(headless, 5, 6, '#08f8f8');
    const liveHash = await live.celHash();
    const liveRevision = (await live.summary()).revision;

    const refused = await call(s, 'editor_target', { mode: 'live', transfer: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('저장하지 않은 변경');
    expect(refused.text).toContain('discard');
    expect(refused.text).toContain('project_save');
    // router 문구를 그대로 전한다(acquire하지 않는 도구라 앞에 덧붙이는 문구가 없다)
    expect(refused.text.startsWith(TARGET_TRANSFER_DIRTY_MESSAGE)).toBe(true);
    expect(refused.body).toEqual({ ok: false, error: refused.text });

    const st = await call(s, 'editor_status');
    expect(st.isError).toBe(false);
    expect(st.body).toHaveProperty('status.mode', 'headless');
    expect(st.body.target).toBe('headless');
    // 탭 문서는 그대로다
    expect(await live.celHash()).toBe(liveHash);
    expect(await live.getPixel(3, 3)).toBe('#f8f808');
    expect((await live.summary()).revision).toBe(liveRevision);

    const moved = await call(s, 'editor_target', { mode: 'live', transfer: true, discard: true });
    expect(moved.isError).toBe(false);
    expect(moved.body.transferred).toBe(true);
    expect(moved.body.mode).toBe('live');
    expect(moved.body.current).toBe('live');
    const after = await live.summary();
    expect(after.dirty).toBe(true);
    expect(await live.getPixel(3, 3)).toBe('#00000000');
    expect(await live.getPixel(5, 6)).toBe('#08f8f8');
    expect(await live.celHash()).toBe(await headless.celHash());
  });

  it("옮길 곳이 dirty가 아니면 discard: true도 그대로 옮기고, transfer 없이 준 discard는 문서를 옮기지 않는다(transferred false)", async () => {
    const live = fakeLiveTarget();
    const s = await open({ bridge: fakeBridge(live) });
    expect((await call(s, 'editor_target', { mode: 'headless' })).isError).toBe(false);
    await paint(targetOf(s), 0, 0, '#08f8f8');

    const plain = await call(s, 'editor_target', { mode: 'live', discard: true });
    expect(plain.isError).toBe(false);
    expect(plain.body.transferred).toBe(false);
    expect(await live.getPixel(0, 0)).toBe('#00000000');

    expect((await call(s, 'editor_target', { mode: 'headless' })).isError).toBe(false);
    const moved = await call(s, 'editor_target', { mode: 'live', transfer: true, discard: true });
    expect(moved.isError).toBe(false);
    expect(moved.body.transferred).toBe(true);
    expect(await live.getPixel(0, 0)).toBe('#08f8f8');
  });
});

describe('doc_new', () => {
  it("doc_new {width: 48, height: 24, name: 'hero'}는 ok이고 summary가 48×24, name 'hero', undoDepth 0이다", async () => {
    const s = await open();
    const r = await call(s, 'doc_new', { width: 48, height: 24, name: 'hero' });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ ok: true, target: 'headless', width: 48, height: 24, name: 'hero', changed: true, undoDepth: 0 });
    const sum = await targetOf(s).summary();
    expect(sum.width).toBe(48);
    expect(sum.height).toBe(24);
    expect(sum.name).toBe('hero');
    expect(sum.undoDepth).toBe(0);
    expect(sum.dirty).toBe(false);
    expect(sum.layers).toHaveLength(1);
    expect(sum.frames).toHaveLength(1);
    // palette를 생략하면 기본 팔레트 15색이다
    expect(sum.palette).toHaveLength(15);
    expect(await targetOf(s).alphaStats()).toEqual({ transparent: 48 * 24, opaque: 0, partial: 0 });
  });

  it("palette ['#080808', '#08f8f8']를 주면 summary.palette가 그 두 색이다", async () => {
    const s = await open();
    const r = await call(s, 'doc_new', { width: 16, height: 16, palette: ['#080808', '#08f8f8'] });
    expect(r.isError).toBe(false);
    expect((await targetOf(s).summary()).palette).toEqual(['#080808', '#08f8f8']);
    // 이름을 생략하면 'sprite'
    expect(r.body.name).toBe('sprite');
  });

  it('1×1 문서도 만들 수 있다(가장자리 크기)', async () => {
    const s = await open();
    const r = await call(s, 'doc_new', { width: 1, height: 1 });
    expect(r.isError).toBe(false);
    const sum = await targetOf(s).summary();
    expect([sum.width, sum.height]).toEqual([1, 1]);
  });

  it("width 0·513은 isError다. palette ['red']는 isError이고 문구에 '#rrggbb'가 있다", async () => {
    const s = await open();
    const t = targetOf(s);
    const hash = await t.celHash();
    const zero = await call(s, 'doc_new', { width: 0, height: 16 });
    expect(zero.isError).toBe(true);
    const big = await call(s, 'doc_new', { width: 513, height: 16 });
    expect(big.isError).toBe(true);
    const red = await call(s, 'doc_new', { width: 16, height: 16, palette: ['red'] });
    expect(red.isError).toBe(true);
    expect(red.text).toContain('#rrggbb');
    const blank = await call(s, 'doc_new', { width: 16, height: 16, name: '   ' });
    expect(blank.isError).toBe(true);
    expect(blank.text).toContain('name');
    // 실패한 호출은 문서를 바꾸지 않는다
    const sum = await t.summary();
    expect([sum.width, sum.height, sum.revision]).toEqual([32, 32, 0]);
    expect(await t.celHash()).toBe(hash);
  });

  it("한 화소를 칠해 dirty인 문서에서 doc_new {width: 16, height: 16}은 isError이고 문구에 'discard'와 'project_save'가 있으며 문서 크기·celHash가 그대로다. discard: true면 ok이고 16×16이다", async () => {
    const s = await open();
    const t = targetOf(s);
    await paint(t, 0, 0);
    const before = await t.summary();
    expect(before.dirty).toBe(true);
    const hash = await t.celHash();

    const r = await call(s, 'doc_new', { width: 16, height: 16 });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('discard');
    expect(r.text).toContain('project_save');
    expect(r.text).toContain(`revision ${before.revision}`);
    // 대상이 바뀌지 않은 호출의 실패는 이유 문구만 담는다
    expect(r.text.startsWith("지금 문서 'sprite'에 저장하지 않은 변경이 있다")).toBe(true);
    expect(r.body).toEqual({ ok: false, error: r.text });
    const kept = await t.summary();
    expect([kept.width, kept.height]).toEqual([32, 32]);
    expect(await t.celHash()).toBe(hash);
    expect(await t.getPixel(0, 0)).toBe('#080808');

    const ok = await call(s, 'doc_new', { width: 16, height: 16, discard: true });
    expect(ok.isError).toBe(false);
    expect(ok.body).toMatchObject({ width: 16, height: 16, dirty: false, undoDepth: 0 });
    const after = await t.summary();
    expect([after.width, after.height]).toEqual([16, 16]);
    expect(await t.getPixel(0, 0)).toBe('#00000000');
  });

  it("doc_new {width: 8, height: 8, palette: ['#080808', '#080808', '#ff0000'], discard: true} 뒤 summary.palette가 ['#080808', '#ff0000']이고 결과 skippedDuplicates가 1이다. 중복이 없으면 0이다", async () => {
    const s = await open();
    const t = targetOf(s);
    await paint(t, 0, 0);
    const dup = await call(s, 'doc_new', { width: 8, height: 8, palette: ['#080808', '#080808', '#ff0000'], discard: true });
    expect(dup.isError).toBe(false);
    expect(dup.body.skippedDuplicates).toBe(1);
    expect((await t.summary()).palette).toEqual(['#080808', '#ff0000']);
    expect(dup.body).toMatchObject({ width: 8, height: 8 });

    const none = await call(s, 'doc_new', { width: 8, height: 8, palette: ['#080808', '#ff0000'] });
    expect(none.isError).toBe(false);
    expect(none.body.skippedDuplicates).toBe(0);
    expect((await t.summary()).palette).toEqual(['#080808', '#ff0000']);
  });

  it("palette의 중복은 RGBA 네 값으로 판단해 첫 위치만 남긴다: '#080808ff'는 '#080808'과 같은 색이고 '#08080800'(투명)은 다른 색이다. 모두 같은 색이면 한 색만 남는다. palette를 주지 않으면 skippedDuplicates가 없다", async () => {
    const s = await open();
    const t = targetOf(s);
    const mixed = await call(s, 'doc_new', {
      width: 4,
      height: 4,
      palette: ['#ff0000', '#080808', '#080808ff', '#08080800', '#ff0000'],
    });
    expect(mixed.isError).toBe(false);
    expect(mixed.body.skippedDuplicates).toBe(2);
    expect((await t.summary()).palette).toEqual(['#ff0000', '#080808', '#08080800']);

    const same = await call(s, 'doc_new', { width: 4, height: 4, palette: ['#f8d808', '#f8d808', '#f8d808'] });
    expect(same.body.skippedDuplicates).toBe(2);
    expect((await t.summary()).palette).toEqual(['#f8d808']);

    const plain = await call(s, 'doc_new', { width: 4, height: 4 });
    expect(plain.isError).toBe(false);
    expect(plain.body).not.toHaveProperty('skippedDuplicates');
    expect((await t.summary()).palette).toHaveLength(15);
  });
});

describe('doc_rename', () => {
  it("doc_rename {name: 'run'} 뒤 summary.name이 'run'이다. name ''은 isError다", async () => {
    const s = await open();
    const t = targetOf(s);
    const r = await call(s, 'doc_rename', { name: 'run' });
    expect(r.isError).toBe(false);
    expect(r.body.name).toBe('run');
    expect(r.body.changed).toBe(true);
    expect((await t.summary()).name).toBe('run');

    const empty = await call(s, 'doc_rename', { name: '' });
    expect(empty.isError).toBe(true);
    const blank = await call(s, 'doc_rename', { name: '  ' });
    expect(blank.isError).toBe(true);
    expect((await t.summary()).name).toBe('run');
  });

  it('doc_rename → edit_undo 한 번이면 이름이 작업 전 값으로 돌아간다', async () => {
    const s = await open();
    const t = targetOf(s);
    expect((await t.summary()).name).toBe('sprite');
    await call(s, 'doc_rename', { name: 'run' });
    expect((await t.summary()).undoDepth).toBe(1);
    const u = await call(s, 'edit_undo');
    expect(u.isError).toBe(false);
    expect(u.body.undone).toBe(1);
    expect((await t.summary()).name).toBe('sprite');
  });

  it('같은 이름으로 바꾸면 changed false이고 message로 알린다', async () => {
    const s = await open();
    const r = await call(s, 'doc_rename', { name: 'sprite' });
    expect(r.isError).toBe(false);
    expect(r.body.changed).toBe(false);
    expect(typeof r.body.message).toBe('string');
    expect((await targetOf(s).summary()).undoDepth).toBe(0);
  });
});

describe('edit_undo·edit_redo', () => {
  it("대상 함수로 drawPixelMap을 세 번 부른 뒤 edit_undo {steps: 2}는 undone 2, undoDepth 1이고 celHash가 첫 그리기 뒤와 같다. edit_redo {steps: 5}는 redone 2다. 새 문서에서 edit_undo {}는 isError이고 문구에 '되돌릴'이 있다", async () => {
    const s = await open();
    const t = targetOf(s);

    const fresh = await call(s, 'edit_undo');
    expect(fresh.isError).toBe(true);
    expect(fresh.text).toContain('되돌릴');

    await paint(t, 0, 0);
    const afterFirst = await t.celHash();
    await paint(t, 1, 0);
    await paint(t, 2, 0);
    const afterThird = await t.celHash();
    expect((await t.summary()).undoDepth).toBe(3);

    const u = await call(s, 'edit_undo', { steps: 2 });
    expect(u.isError).toBe(false);
    expect(u.body.undone).toBe(2);
    expect(u.body.undoDepth).toBe(1);
    expect(u.body.redoDepth).toBe(2);
    expect(await t.celHash()).toBe(afterFirst);
    expect(await t.getPixel(0, 0)).toBe('#080808');
    expect(await t.getPixel(1, 0)).toBe('#00000000');
    expect(await t.getPixel(2, 0)).toBe('#00000000');

    const r = await call(s, 'edit_redo', { steps: 5 });
    expect(r.isError).toBe(false);
    expect(r.body.redone).toBe(2);
    expect(r.body.redoDepth).toBe(0);
    expect(r.body.undoDepth).toBe(3);
    expect(await t.celHash()).toBe(afterThird);
    expect(await t.getPixel(2, 0)).toBe('#080808');
  });

  it('한 화소 그리기 → edit_undo {} 한 번이면 셀 해시가 작업 전 값과 같다', async () => {
    const s = await open();
    const t = targetOf(s);
    const empty = await t.celHash();
    await paint(t, 31, 31);
    const u = await call(s, 'edit_undo', {});
    expect(u.body.undone).toBe(1);
    expect(await t.celHash()).toBe(empty);
  });

  it("새 문서에서 edit_redo {}는 isError이고 문구에 'edit_undo'가 있다. steps 0·51은 isError다", async () => {
    const s = await open();
    const r = await call(s, 'edit_redo');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('edit_undo');
    await paint(targetOf(s), 0, 0);
    expect((await call(s, 'edit_undo', { steps: 0 })).isError).toBe(true);
    expect((await call(s, 'edit_undo', { steps: 51 })).isError).toBe(true);
    expect((await targetOf(s).summary()).undoDepth).toBe(1);
  });

  it('layer_edit add로 레이어 1을 만든 뒤 remove {layer: 1} → edit_undo 결과의 activeLayerIndex·activeFrame·selection이 그 뒤 editor_status summary의 값과 같다. edit_redo 결과에도 세 필드가 있다', async () => {
    const s = await open();
    const t = targetOf(s);
    // layer_edit add·remove가 부르는 액션(layer.add, layer.remove {layerId})을 대상 함수로 부른다.
    // struct 묶음(tools-struct.ts)은 같은 웨이브에서 고치는 중이라 이 테스트가 가져오지 않는다
    expect(await t.run({ type: 'frame.add' })).toEqual({ ok: true });
    expect(await t.run({ type: 'selection.set', rect: { x: 1, y: 2, w: 3, h: 4 } })).toEqual({ ok: true });
    expect(await t.run({ type: 'layer.add' })).toEqual({ ok: true });
    const added = await t.summary();
    expect(added.activeLayerIndex).toBe(1);
    const layer1 = added.layers[1];
    expect(layer1).toBeDefined();
    expect(await t.run({ type: 'layer.remove', layerId: layer1?.id })).toEqual({ ok: true });
    expect((await t.summary()).layers).toHaveLength(1);

    const u = await call(s, 'edit_undo');
    expect(u.isError).toBe(false);
    expect(u.body.undone).toBe(1);
    // 레이어 1은 돌아오지만 활성 레이어는 0 그대로, 프레임 1·선택 영역도 그대로다(실행 취소는 이 셋을 되돌리지 않는다, D67)
    expect(u.body.activeLayerIndex).toBe(0);
    expect(u.body.activeFrame).toBe(1);
    expect(u.body.selection).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    const st = await call(s, 'editor_status');
    expect(st.body).toHaveProperty('summary.layers.length', 2);
    expect(st.body).toHaveProperty('summary.activeLayerIndex', u.body.activeLayerIndex);
    expect(st.body).toHaveProperty('summary.activeFrame', u.body.activeFrame);
    expect(st.body).toHaveProperty('summary.selection', u.body.selection);

    const r = await call(s, 'edit_redo');
    expect(r.isError).toBe(false);
    expect(r.body.redone).toBe(1);
    expect(r.body).toMatchObject({ activeLayerIndex: 0, activeFrame: 1, selection: { x: 1, y: 2, w: 3, h: 4 } });
    const st2 = await call(s, 'editor_status');
    expect(st2.body).toHaveProperty('summary.layers.length', 1);
    expect(st2.body).toHaveProperty('summary.activeLayerIndex', r.body.activeLayerIndex);
    expect(st2.body).toHaveProperty('summary.activeFrame', r.body.activeFrame);
    expect(st2.body).toHaveProperty('summary.selection', r.body.selection);
  });

  it('선택 영역이 없는 1×1 문서에서도 edit_undo·edit_redo 결과의 selection이 null로 실린다', async () => {
    const s = await open();
    const t = targetOf(s);
    expect((await call(s, 'doc_new', { width: 1, height: 1 })).isError).toBe(false);
    await paint(t, 0, 0);
    const u = await call(s, 'edit_undo');
    expect(u.isError).toBe(false);
    expect(u.body).toHaveProperty('selection', null);
    expect(u.body).toMatchObject({ activeLayerIndex: 0, activeFrame: 0 });
    expect(await t.getPixel(0, 0)).toBe('#00000000');
    const r = await call(s, 'edit_redo');
    expect(r.body).toHaveProperty('selection', null);
    expect(r.body).toMatchObject({ activeLayerIndex: 0, activeFrame: 0 });
    expect(await t.getPixel(0, 0)).toBe('#080808');
  });
});

describe('notice_set', () => {
  it("notice_set {op: 'show', text: '안녕'} 뒤 summary.notice가 '안녕', {op: 'clear'} 뒤 null이다. {op: 'show'}(text 없음)와 {op: 'clear', text: 'x'}는 isError이고 문구에 'text'가 있다", async () => {
    const s = await open();
    const t = targetOf(s);
    const show = await call(s, 'notice_set', { op: 'show', text: '안녕' });
    expect(show.isError).toBe(false);
    expect(show.body.notice).toBe('안녕');
    expect((await t.summary()).notice).toBe('안녕');

    const clear = await call(s, 'notice_set', { op: 'clear' });
    expect(clear.isError).toBe(false);
    expect(clear.body.notice).toBeNull();
    expect((await t.summary()).notice).toBeNull();

    const noText = await call(s, 'notice_set', { op: 'show' });
    expect(noText.isError).toBe(true);
    expect(noText.text).toContain('text');

    const clearText = await call(s, 'notice_set', { op: 'clear', text: 'x' });
    expect(clearText.isError).toBe(true);
    expect(clearText.text).toContain('text');

    const clearLevel = await call(s, 'notice_set', { op: 'clear', level: 'warn' });
    expect(clearLevel.isError).toBe(true);
    expect(clearLevel.text).toContain('level');

    // 알림은 실행 취소 기록을 남기지 않는다
    expect((await t.summary()).undoDepth).toBe(0);
  });

  it("notice_set {op: 'show', text: '안녕'} 결과 notice가 '안녕'(기존)이고, 이어서 부른 doc_rename {name: 'run'} 결과 notice가 null이다", async () => {
    const s = await open();
    const t = targetOf(s);
    const show = await call(s, 'notice_set', { op: 'show', text: '안녕' });
    expect(show.isError).toBe(false);
    expect(show.body.notice).toBe('안녕');
    const renamed = await call(s, 'doc_rename', { name: 'run' });
    expect(renamed.isError).toBe(false);
    expect(renamed.body.notice).toBeNull();
    // 상태 표시줄에는 앞 호출의 알림이 그대로 남아 있다. 결과가 null인 것은 이 호출이 만든 알림이 아니라서다
    expect((await t.summary()).notice).toBe('안녕');
    // 같은 문구를 다시 띄워도 새 알림이므로 결과에 실린다
    const again = await call(s, 'notice_set', { op: 'show', text: '안녕' });
    expect(again.body.notice).toBe('안녕');
  });
});

describe('autosave_resolve', () => {
  it("autosave_resolve {op: 'restore'}와 {op: 'discard'}는 헤드리스 대상에서 isError이고 문구에 '실시간 대상'이 있다", async () => {
    const s = await open();
    const t = targetOf(s);
    const hash = await t.celHash();
    const restore = await call(s, 'autosave_resolve', { op: 'restore' });
    expect(restore.isError).toBe(true);
    expect(restore.text).toContain('실시간 대상');
    const discard = await call(s, 'autosave_resolve', { op: 'discard' });
    expect(discard.isError).toBe(true);
    expect(discard.text).toContain('실시간 대상');
    // 헤드리스는 배너 확인 없이 디스패처 문구로 실패한다(배너 문구가 아니다)
    expect(restore.text).not.toContain('bannerVisible');
    expect(discard.text).not.toContain('bannerVisible');
    expect(await t.celHash()).toBe(hash);
    expect((await t.summary()).revision).toBe(0);
  });

  it("가짜 실시간 대상의 summary().autosave.bannerVisible이 false면 {op: 'restore'}·{op: 'discard'} 모두 isError, 문구에 '배너'와 'summary.autosave'가 있고 대상의 run이 불리지 않는다", async () => {
    const tab = autosaveTab(false);
    const s = await open({ bridge: fakeBridge(tab.target) });
    expect(targetOf(s).kind).toBe('live');
    const hash = await tab.target.celHash();
    for (const op of ['restore', 'discard'] as const) {
      const r = await call(s, 'autosave_resolve', { op });
      expect(r.isError, op).toBe(true);
      expect(r.text, op).toContain('배너');
      expect(r.text, op).toContain('summary.autosave');
      expect(r.text, op).toContain('bannerVisible이 false');
      // 대상이 바뀌지 않은 호출이라 문구만 담는다
      expect(r.body, op).toEqual({ ok: false, error: r.text });
    }
    expect(tab.runs).toEqual([]);
    expect(await tab.target.celHash()).toBe(hash);
  });

  it("가짜 실시간 대상의 bannerVisible이 true면 run이 {type: 'autosave.restore'}로 불리고 결과에 autosave(실행 뒤 배너 상태)가 있다", async () => {
    const tab = autosaveTab(true);
    const s = await open({ bridge: fakeBridge(tab.target) });
    const st = await call(s, 'editor_status');
    expect(st.body).toHaveProperty('summary.autosave', { bannerVisible: true, savedAt: SAVED_AT });

    const r = await call(s, 'autosave_resolve', { op: 'restore' });
    expect(r.isError).toBe(false);
    expect(tab.runs).toEqual([{ type: 'autosave.restore' }]);
    expect(r.body.target).toBe('live');
    expect(r.body.autosave).toEqual({ bannerVisible: false, savedAt: null });
    for (const key of CHANGE_KEYS) expect(r.body, key).toHaveProperty(key);
  });

  it("bannerVisible이 true일 때 {op: 'discard'}는 run을 {type: 'autosave.discard'}로 부르고, 깨진 기록처럼 run이 ok=false면 isError로 그 문구를 전하고 배너 상태는 그대로다", async () => {
    const tab = autosaveTab(true);
    const s = await open({ bridge: fakeBridge(tab.target) });
    const d = await call(s, 'autosave_resolve', { op: 'discard' });
    expect(d.isError).toBe(false);
    expect(tab.runs).toEqual([{ type: 'autosave.discard' }]);
    expect(d.body.autosave).toEqual({ bannerVisible: false, savedAt: null });

    const broken = autosaveTab(true, { ok: false, message: '자동 저장 기록을 읽지 못했다(깨진 기록).' });
    const s2 = await open({ bridge: fakeBridge(broken.target) });
    const r = await call(s2, 'autosave_resolve', { op: 'restore' });
    expect(r.isError).toBe(true);
    expect(r.text).toBe('자동 저장 기록을 읽지 못했다(깨진 기록).');
    expect(broken.runs).toEqual([{ type: 'autosave.restore' }]);
    expect((await broken.target.summary()).autosave).toEqual({ bannerVisible: true, savedAt: SAVED_AT });
  });
});

describe('공통 결과 필드와 오류 뒤 세션 유지', () => {
  it('문서를 바꾸는 도구(doc_new, doc_rename, edit_undo, edit_redo)의 structuredContent에 changed, revision, undoDepth, redoDepth, dirty가 있다. 위 오류 호출들 뒤에도 같은 세션의 editor_status가 ok다', async () => {
    const s = await open();
    const t = targetOf(s);

    const created = await call(s, 'doc_new', { width: 24, height: 24 });
    const renamed = await call(s, 'doc_rename', { name: 'run' });
    const undone = await call(s, 'edit_undo');
    const redone = await call(s, 'edit_redo');
    for (const [label, r] of [
      ['doc_new', created],
      ['doc_rename', renamed],
      ['edit_undo', undone],
      ['edit_redo', redone],
    ] as const) {
      expect(r.isError, label).toBe(false);
      for (const key of CHANGE_KEYS) expect(r.body, `${label}.${key}`).toHaveProperty(key);
      expect(r.body.changed, label).toBe(true);
      expect(typeof r.body.revision, label).toBe('number');
    }
    // 마지막 호출의 revision은 대상의 지금 revision과 같다
    expect(redone.body.revision).toBe((await t.summary()).revision);
    expect(created.body).toMatchObject({ undoDepth: 0, redoDepth: 0, dirty: false });
    expect(redone.body).toMatchObject({ undoDepth: 1, redoDepth: 0, dirty: true });

    // 위에서 확인한 오류 호출들을 한 세션에서 차례로 부른다
    await paint(t, 0, 0);
    const failures: Called[] = [
      await call(s, 'doc_new', { width: 0, height: 16 }),
      await call(s, 'doc_new', { width: 513, height: 16 }),
      await call(s, 'doc_new', { width: 16, height: 16, palette: ['red'] }),
      await call(s, 'doc_new', { width: 16, height: 16 }),
      await call(s, 'doc_rename', { name: '' }),
      await call(s, 'edit_redo'),
      await call(s, 'notice_set', { op: 'show' }),
      await call(s, 'notice_set', { op: 'clear', text: 'x' }),
      await call(s, 'autosave_resolve', { op: 'restore' }),
      await call(s, 'autosave_resolve', { op: 'discard' }),
      await call(s, 'editor_target', { mode: 'live' }),
    ];
    for (const f of failures) expect(f.isError, f.text).toBe(true);

    const st = await call(s, 'editor_status');
    expect(st.isError).toBe(false);
    expect(st.body.ok).toBe(true);
    expect(st.body).toHaveProperty('summary.name', 'run');
    expect(st.body).toHaveProperty('summary.width', 24);
  });
});

describe('대상이 바뀐 첫 호출의 targetSwitched(D51, 13-2절 7)', () => {
  it('헤드리스에서 dirty 문서로 작업하던 중 사람이 탭을 열어 그린 뒤 연결되면, 첫 doc_new {16,16}은 isError이고 문구와 structuredContent.targetSwitched에 실시간·탭 주소가 있으며 탭 문서는 그대로다', async () => {
    const b = switchableBridge();
    const s = await open({ bridge: b.bridge });
    const headless = targetOf(s);
    expect(headless.kind).toBe('headless');
    await paint(headless, 0, 0);
    expect((await headless.summary()).dirty).toBe(true);

    // 사람이 npm run dev 탭에서 (3,3)에 노란 화소를 그린 상태로 연결된다
    const live = fakeLiveTarget();
    await paint(live, 3, 3, '#f8f808');
    b.attach(live);
    const liveHash = await live.celHash();
    const liveBefore = await live.summary();
    expect(liveBefore.dirty).toBe(true);
    expect(liveBefore.undoDepth).toBe(1);

    const r = await call(s, 'doc_new', { width: 16, height: 16 });
    expect(r.isError).toBe(true);
    expect(r.body.ok).toBe(false);
    expect(r.text).toContain('실시간');
    expect(r.text).toContain(LIVE_URL);
    expect(r.text).toContain('discard');
    expect(r.text).toContain('project_save');
    const switched = r.body.targetSwitched;
    expect(typeof switched).toBe('string');
    expect(String(switched)).toContain('실시간');
    expect(String(switched)).toContain(LIVE_URL);
    expect(r.body.error).toBe(r.text);

    // 실패했으므로 탭 문서도 헤드리스 문서도 바뀌지 않는다
    const liveAfter = await live.summary();
    expect([liveAfter.width, liveAfter.height, liveAfter.undoDepth, liveAfter.revision]).toEqual([
      32,
      32,
      1,
      liveBefore.revision,
    ]);
    expect(await live.celHash()).toBe(liveHash);
    expect(await live.getPixel(3, 3)).toBe('#f8f808');
    expect(await headless.getPixel(0, 0)).toBe('#080808');

    // 알림은 바뀐 뒤 첫 호출에만 온다. 그래서 위 실패 결과가 알림을 실어야 했다
    const st = await call(s, 'editor_status');
    expect(st.isError).toBe(false);
    expect(st.body.target).toBe('live');
    expect(st.body).not.toHaveProperty('targetSwitched');
  });

  it("탭 연결이 끊겨 헤드리스로 바뀐 첫 호출 edit_undo {}가 isError이면 문구와 targetSwitched에 '헤드리스'가 있다", async () => {
    const live = fakeLiveTarget();
    const b = switchableBridge(live);
    const s = await open({ bridge: b.bridge });
    expect(targetOf(s).kind).toBe('live');
    await paint(live, 1, 1);
    const liveHash = await live.celHash();
    b.detach();

    const r = await call(s, 'edit_undo');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('되돌릴');
    expect(r.text).toContain('헤드리스');
    expect(String(r.body.targetSwitched)).toContain('헤드리스');
    // 헤드리스는 새 문서라 되돌릴 것이 없고, 탭 문서는 건드리지 않는다
    expect(await live.celHash()).toBe(liveHash);
    expect((await live.summary()).undoDepth).toBe(1);

    const again = await call(s, 'edit_undo');
    expect(again.isError).toBe(true);
    expect(again.body).not.toHaveProperty('targetSwitched');
    expect(again.text).not.toContain('헤드리스');
  });

  const liveToHeadless: ReadonlyArray<readonly [McpToolName, Record<string, unknown>, string]> = [
    ['doc_rename', { name: '   ' }, 'name이 공백뿐이다'],
    ['edit_undo', {}, '되돌릴 단계가 없다'],
  ];

  it.each(liveToHeadless)(
    "가짜 브리지로 실시간 → 헤드리스로 바뀐 첫 호출이 %s %j(처리 함수 검사 실패)이면 isError이고 structuredContent.targetSwitched가 문자열이며 text에 '대상이 바뀌었다'가 있다",
    async (tool, args, reason) => {
      const live = fakeLiveTarget();
      const b = switchableBridge(live);
      const s = await open({ bridge: b.bridge });
      const first = await call(s, 'editor_status');
      expect(first.body.target).toBe('live');
      const liveHash = await live.celHash();
      b.detach();

      const r = await call(s, tool, args);
      expect(r.isError).toBe(true);
      expect(typeof r.body.targetSwitched).toBe('string');
      expect(String(r.body.targetSwitched)).toContain('헤드리스');
      expect(r.text).toContain('대상이 바뀌었다');
      // 문구 모양은 계약 McpToolKit.fail 주석대로다: 바뀐 사실 → 줄바꿈 → 실패 이유
      const head = `대상이 바뀌었다: ${String(r.body.targetSwitched)}\n이번 호출은 실패했다: `;
      expect(r.text.startsWith(head)).toBe(true);
      expect(r.text.slice(head.length).startsWith(reason)).toBe(true);
      expect(r.body.error).toBe(r.text);
      expect(await live.celHash()).toBe(liveHash);

      // 알림은 한 번만 온다. 다음 호출은 헤드리스 그대로라 알림이 없다
      const next = await call(s, 'editor_status');
      expect(next.body.target).toBe('headless');
      expect(next.body).not.toHaveProperty('targetSwitched');
    },
  );

  const failingCalls: ReadonlyArray<readonly [McpToolName, Record<string, unknown>, string]> = [
    ['doc_new', { width: 16, height: 16, name: '   ' }, 'name'],
    ['doc_rename', { name: '  ' }, 'name'],
    ['edit_undo', {}, '되돌릴'],
    ['edit_redo', {}, '다시 실행할'],
    ['notice_set', { op: 'show' }, 'text'],
    ['notice_set', { op: 'clear', text: 'x' }, 'text'],
    ['notice_set', { op: 'clear', level: 'warn' }, 'level'],
    ['autosave_resolve', { op: 'restore' }, '자동 저장'],
  ];

  it.each(failingCalls)(
    '헤드리스 → 실시간으로 바뀐 첫 호출 %s %j가 처리 함수 안에서 실패해도 targetSwitched를 싣고, 두 번째 실패에는 싣지 않는다',
    async (tool, args, reason) => {
      const b = switchableBridge();
      const s = await open({ bridge: b.bridge });
      expect(targetOf(s).kind).toBe('headless');
      const live = fakeLiveTarget();
      b.attach(live);
      const liveHash = await live.celHash();

      const first = await call(s, tool, args);
      expect(first.isError).toBe(true);
      expect(first.text).toContain(reason);
      expect(first.text).toContain(LIVE_URL);
      expect(first.text.startsWith('대상이 바뀌었다: ')).toBe(true);
      expect(String(first.body.targetSwitched)).toContain('실시간');
      expect(await live.celHash()).toBe(liveHash);
      expect((await live.summary()).revision).toBe(0);

      const second = await call(s, tool, args);
      expect(second.isError).toBe(true);
      expect(second.text).toContain(reason);
      expect(second.text).not.toContain(LIVE_URL);
      expect(second.body).toEqual({ ok: false, error: second.text });
    },
  );

  it('바뀐 첫 호출에서 탭이 응답하지 않아 대상 함수가 거부해도(doc_rename) isError이고 그 이유와 targetSwitched가 함께 온다', async () => {
    const b = switchableBridge();
    const s = await open({ bridge: b.bridge });
    expect(targetOf(s).kind).toBe('headless');
    const base = fakeLiveTarget();
    const broken: EditorTarget = {
      ...base,
      run: () => Promise.reject(new Error('탭이 응답하지 않았다(시간 초과). 탭을 새로 고친다.')),
    };
    b.attach(broken);

    const r = await call(s, 'doc_rename', { name: 'run' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('탭이 응답하지 않았다');
    expect(r.text).toContain(LIVE_URL);
    expect(r.text.startsWith('대상이 바뀌었다: ')).toBe(true);
    expect(String(r.body.targetSwitched)).toContain('실시간');
    expect((await base.summary()).name).toBe('sprite');
  });

  it('바뀐 첫 호출 editor_status에서 탭이 요약을 돌려주지 못해도 isError이고 targetSwitched가 온다', async () => {
    const b = switchableBridge();
    const s = await open({ bridge: b.bridge });
    expect(targetOf(s).kind).toBe('headless');
    const broken: EditorTarget = {
      ...fakeLiveTarget(),
      summary: () => Promise.reject(new Error('탭 연결이 끊겼다.')),
    };
    b.attach(broken);

    const r = await call(s, 'editor_status');
    expect(r.isError).toBe(true);
    expect(r.text).toContain('탭 연결이 끊겼다');
    expect(String(r.body.targetSwitched)).toContain(LIVE_URL);
  });

  it('바뀐 첫 호출이 성공하면(doc_rename) 결과에 targetSwitched가 있고 탭 문서만 바뀐다', async () => {
    const b = switchableBridge();
    const s = await open({ bridge: b.bridge });
    const headless = targetOf(s);
    const live = fakeLiveTarget();
    b.attach(live);

    const r = await call(s, 'doc_rename', { name: 'run' });
    expect(r.isError).toBe(false);
    expect(r.body.target).toBe('live');
    expect(String(r.body.targetSwitched)).toContain(LIVE_URL);
    expect((await live.summary()).name).toBe('run');
    expect((await headless.summary()).name).toBe('sprite');
  });
});
