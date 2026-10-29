// mcp-server 실시간 통합 검사. 실제 브리지(bridgeServerApi.start, 포트 0), 라우터, mcpServerFactory로 서버를 만들고
// InMemoryTransport Client로 잇는다. 브라우저 탭은 headlessTargetApi.createEngine()의 훅에 bridgeClientApi.start를 붙여
// ws WebSocket(Origin http://localhost:5180)으로 접속시킨다. 탭 쪽 화소는 그 엔진의 훅 함수로 직접 읽고 쓴다.
// 기대 화소는 계산하지 않고 직접 적는다. 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만들고 지운다.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { bridgeClientApi } from '../debug/bridge-client';
import type { BridgeClientHandle, BridgeSocketFactory } from '../debug/types';
import { base64Api } from '../io/base64';
import { pngApi } from '../io/png';
import { bridgeServerApi } from './bridge-server';
import { mcpServerFactory } from './create-server';
import { mcpFilesApi } from './files';
import { headlessTargetApi } from './headless';
import { targetRouterApi } from './router';
import type { BridgeServer, HeadlessEngine, McpToolName } from './types';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP_BASE = path.join(PROJECT_ROOT, '_workspace', 'tmp');
const PAGE_URL = 'http://localhost:5180/';
const TEST_TIMEOUT_MS = 20000;

interface Called {
  readonly isError: boolean;
  readonly text: string;
  readonly body: Record<string, unknown>;
  readonly content: readonly unknown[];
}

interface Live {
  readonly client: Client;
  readonly bridge: BridgeServer;
  /** 가짜 탭의 에디터 엔진 */
  readonly tab: HeadlessEngine;
  /** 가짜 탭을 (다시) 접속시킨다. 앞 연결은 끊지 않으므로 먼저 stop한다. isBusy는 사람이 캔버스를 누르고 있는지(개정 6) */
  connectTab(isBusy?: () => boolean): BridgeClientHandle;
  /** 브리지가 남긴 로그 줄 */
  readonly bridgeLog: string[];
}

const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(() => {
  mkdirSync(TMP_BASE, { recursive: true });
});

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function at(v: unknown, ...keys: (string | number)[]): unknown {
  let cur: unknown = v;
  for (const k of keys) {
    if (typeof k === 'number') {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[k];
    } else {
      if (!isRecord(cur)) return undefined;
      cur = cur[k];
    }
  }
  return cur;
}

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

/** Node ws로 만든 BridgeSocketFactory. 브라우저 탭처럼 Origin을 붙이고, 닫힘·오류는 한 번만 알린다 */
const wsFactory: BridgeSocketFactory = (url, handlers) => {
  const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:5180' } });
  let closed = false;
  const closeOnce = (): void => {
    if (closed) return;
    closed = true;
    handlers.onClose();
  };
  ws.on('open', () => handlers.onOpen());
  ws.on('message', (data) => handlers.onMessage(rawText(data)));
  ws.on('close', closeOnce);
  ws.on('error', closeOnce);
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
  };
};

async function openLive(): Promise<Live> {
  const base = mkdtempSync(path.join(TMP_BASE, 'mcp-live-'));
  tempDirs.push(base);
  const bridgeLog: string[] = [];
  const bridge = await bridgeServerApi.start({ port: 0, log: (line) => bridgeLog.push(line) });
  cleanups.push(() => bridge.close());
  expect(bridge.listening()).toBe(true);

  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(base) });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'mcp-live-test', version: '1' });
  await client.connect(clientSide);
  cleanups.push(() => client.close());

  const tab = headlessTargetApi.createEngine();
  const connectTab = (isBusy?: () => boolean): BridgeClientHandle => {
    const handle = bridgeClientApi.start({
      api: tab.api,
      pageUrl: PAGE_URL,
      fetchStatus: async () => ({ available: true, port: bridge.port() }),
      createSocket: wsFactory,
      onStatus: () => undefined,
      ...(isBusy === undefined ? {} : { isBusy }),
    });
    cleanups.push(() => handle.stop());
    return handle;
  };
  return { client, bridge, tab, connectTab, bridgeLog };
}

async function call(client: Client, name: McpToolName, args: Record<string, unknown> = {}): Promise<Called> {
  const r = await client.callTool({ name, arguments: args });
  const content: readonly unknown[] = Array.isArray(r.content) ? r.content : [];
  const texts: string[] = [];
  for (const c of content) {
    if (isRecord(c) && typeof c.text === 'string') texts.push(c.text);
  }
  const sc: unknown = r.structuredContent;
  return { isError: r.isError === true, text: texts.join('\n'), body: isRecord(sc) ? sc : {}, content };
}

async function ok(client: Client, name: McpToolName, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const r = await call(client, name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
  expect(r.body.ok).toBe(true);
  return r.body;
}

async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await cond()) return;
    if (Date.now() > end) throw new Error(`${timeoutMs}ms 안에 ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** editor_status의 status.current가 want가 될 때까지 기다린다(최대 3초) */
async function waitCurrent(client: Client, want: 'live' | 'headless'): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = {};
  await waitFor(
    async () => {
      last = await ok(client, 'editor_status', {});
      return at(last, 'status', 'current') === want;
    },
    3000,
    `editor_status의 current가 '${want}'가 되지 않았다`,
  );
  return last;
}

describe('실시간 대상(가짜 브라우저 탭)', () => {
  it(
    "가짜 탭이 붙으면 editor_status의 status.current가 'live'가 되고 status.live.tabs[0].pageUrl이 'http://localhost:5180/'이다(최대 3초 기다림). MCP draw_pixel_map {rows: ['K'], legend: {K: '#c808f8'}, x: 10, y: 10}의 target이 'live'이고 탭 엔진의 getPixel(10, 10)이 '#c808f8'이다(L2)",
    async () => {
      const live = await openLive();
      // 탭이 붙기 전에는 헤드리스다
      const first = await ok(live.client, 'editor_status', {});
      expect(at(first, 'status', 'current')).toBe('headless');

      live.connectTab();
      const status = await waitCurrent(live.client, 'live');
      expect(at(status, 'status', 'live', 'tabs', 0, 'pageUrl')).toBe(PAGE_URL);
      expect(at(status, 'status', 'live', 'tabs', 0, 'compatible')).toBe(true);
      expect(status.target).toBe('live');

      expect(live.tab.api.getPixel(10, 10)).toBe('#00000000');
      const drawn = await ok(live.client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 });
      expect(drawn.target).toBe('live');
      expect(drawn.pixelsChanged).toBe(1);
      expect(live.tab.api.getPixel(10, 10)).toBe('#c808f8');
      // 탭의 실행 취소 기록에 한 단계로 쌓였다
      expect(live.tab.api.summary().undoDepth).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "탭 엔진에서 stroke('pen', [{x: 0, y: 0}])로 칠한 화소를 MCP pixel_read {points: [{x: 0, y: 0}]}가 '#080808'로 읽는다(L3). view_image {}가 실시간 대상에서 이미지 결과를 돌려준다",
    async () => {
      const live = await openLive();
      live.connectTab();
      await waitCurrent(live.client, 'live');

      const r = live.tab.api.stroke('pen', [{ x: 0, y: 0 }]);
      expect(r.ok).toBe(true);
      const read = await ok(live.client, 'pixel_read', { points: [{ x: 0, y: 0 }] });
      expect(read.target).toBe('live');
      expect(at(read, 'pixels', 0)).toEqual({ x: 0, y: 0, color: '#080808' });

      const view = await call(live.client, 'view_image', {});
      expect(view.isError, view.text).toBe(false);
      expect(view.body.target).toBe('live');
      const image = view.content.find((c) => isRecord(c) && c.type === 'image');
      expect(at(image, 'mimeType')).toBe('image/png');
      const data = at(image, 'data');
      expect(typeof data).toBe('string');
      const png = pngApi.decode(base64Api.decode(typeof data === 'string' ? data : ''));
      expect(png.width).toBe(view.body.width);
      expect(png.height).toBe(view.body.height);
      // 탭 문서 32×32를 정수 배율로 키운 정사각 이미지
      expect(png.width).toBe(png.height);
      expect(png.width % 32).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "탭 handle.stop() 뒤 auto에서 draw_pixel_map의 target이 'headless'이고 targetSwitched에 '헤드리스'가 있다. editor_target {mode: 'live'}는 isError이고 문구에 'npm run dev'가 있다(L5). live.test.ts: 탭이 dirty일 때 editor_target {mode: 'live', transfer: true}가 isError이고 문구에 '저장하지 않은 변경'이 있으며 editor_status의 status.mode가 'headless'다. 탭에서 saveProject({markSaved: true}) 뒤 다시 부르면 transferred true이고 탭 celHash가 헤드리스와 같으며 탭 summary().dirty가 true다",
    async () => {
      const live = await openLive();
      const handle = live.connectTab();
      await waitCurrent(live.client, 'live');
      const onTab = await ok(live.client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#c808f8' }, x: 10, y: 10 });
      expect(onTab.target).toBe('live');

      handle.stop();
      await waitFor(() => live.bridge.tabs().length === 0, 3000, '브리지가 탭 연결 끊김을 알아채지 못했다');

      const fallback = await ok(live.client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
      expect(fallback.target).toBe('headless');
      expect(typeof fallback.targetSwitched).toBe('string');
      expect(fallback.targetSwitched).toContain('헤드리스');
      // 다음 호출부터는 바뀐 사실을 다시 알리지 않는다
      const again = await ok(live.client, 'pixel_read', { points: [{ x: 0, y: 0 }] });
      expect(again.targetSwitched).toBeUndefined();
      expect(at(again, 'pixels', 0, 'color')).toBe('#080808');

      const fixed = await call(live.client, 'editor_target', { mode: 'live' });
      expect(fixed.isError).toBe(true);
      expect(fixed.text).toContain('npm run dev');
      // 실패한 전환은 모드를 바꾸지 않았다
      const after = await ok(live.client, 'editor_status', {});
      expect(at(after, 'status', 'mode')).toBe('auto');
      expect(at(after, 'status', 'current')).toBe('headless');

      // 헤드리스 문서를 탭 문서와 다르게 만든 뒤 해시를 적어 둔다
      const pinned = await ok(live.client, 'editor_target', { mode: 'headless' });
      expect(pinned.current).toBe('headless');
      await ok(live.client, 'draw_pixel_map', { rows: ['YY', 'YY'], legend: { Y: '#f8d808' }, x: 20, y: 5 });
      const headlessCel = await ok(live.client, 'cel_inspect', {});
      expect(headlessCel.target).toBe('headless');
      const headlessHash = headlessCel.hash;
      expect(typeof headlessHash).toBe('string');

      live.connectTab();
      await waitFor(() => live.bridge.target() !== null, 3000, '탭이 다시 접속하지 않았다');
      expect(live.tab.api.celHash()).not.toBe(headlessHash);
      // 탭은 끊기기 전 문서를 그대로 가지고 있다. MCP로 그린 뒤 저장하지 않아 dirty다
      expect(live.tab.api.getPixel(10, 10)).toBe('#c808f8');
      expect(live.tab.api.summary().dirty).toBe(true);
      const tabHashBefore = live.tab.api.celHash();

      // (개정 6) 옮길 곳(탭)에 저장하지 않은 변경이 있으면 discard 없이는 옮기지 않고 모드도 그대로다(N9)
      const refused = await call(live.client, 'editor_target', { mode: 'live', transfer: true });
      expect(refused.isError, refused.text).toBe(true);
      expect(refused.text).toContain('저장하지 않은 변경');
      expect(refused.text).toContain('project_save');
      const kept = await ok(live.client, 'editor_status', {});
      expect(at(kept, 'status', 'mode')).toBe('headless');
      expect(at(kept, 'status', 'current')).toBe('headless');
      expect(live.tab.api.celHash()).toBe(tabHashBefore);
      expect(live.tab.api.getPixel(10, 10)).toBe('#c808f8');
      expect(live.tab.api.summary().dirty).toBe(true);

      // 사람이 탭 문서를 저장했다고 표시하면 옮긴다
      live.tab.api.saveProject({ markSaved: true });
      expect(live.tab.api.summary().dirty).toBe(false);
      const moved = await ok(live.client, 'editor_target', { mode: 'live', transfer: true });
      expect(moved.transferred).toBe(true);
      expect(moved.current).toBe('live');
      expect(live.tab.api.celHash()).toBe(headlessHash);
      // 옮긴 문서는 파일로 저장된 적이 없으므로 저장 안 됨이다(loadProject(text, {markDirty: true}))
      expect(live.tab.api.summary().dirty).toBe(true);
      expect(live.tab.api.getPixel(20, 5)).toBe('#f8d808');
      expect(live.tab.api.getPixel(0, 0)).toBe('#080808');
      expect(live.tab.api.getPixel(10, 10)).toBe('#00000000');
      // 이제 MCP 도구도 탭을 고친다
      const liveCel = await ok(live.client, 'cel_inspect', {});
      expect(liveCel.target).toBe('live');
      expect(liveCel.hash).toBe(headlessHash);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '(개정 6) 실제 브리지 왕복: 가짜 탭의 isBusy()가 true인 동안 MCP draw_pixel_map은 탭 엔진에 칠하지 않고 답하지 않는다. isBusy()가 false가 되면 실행되어 결과가 성공이고 화소가 칠해지며 탭 undoDepth가 1이다',
    async () => {
      const live = await openLive();
      let pressing = false;
      live.connectTab(() => pressing);
      await waitCurrent(live.client, 'live');

      pressing = true;
      let settled = false;
      const pending = call(live.client, 'draw_pixel_map', { rows: ['K'], legend: { K: '#c808f8' }, x: 3, y: 4 }).then((r) => {
        settled = true;
        return r;
      });
      // 확인 간격(50ms)의 여러 배를 기다려도 칠하지 않는다
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);
      expect(live.tab.api.getPixel(3, 4)).toBe('#00000000');
      expect(live.tab.api.summary().undoDepth).toBe(0);

      pressing = false;
      const done = await pending;
      expect(done.isError, done.text).toBe(false);
      expect(done.body.target).toBe('live');
      expect(done.body.pixelsChanged).toBe(1);
      expect(live.tab.api.getPixel(3, 4)).toBe('#c808f8');
      expect(live.tab.api.summary().undoDepth).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );
});
