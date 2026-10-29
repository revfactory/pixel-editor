// 브리지 서버 시험. ws의 WebSocket 클라이언트로 브라우저 탭을 흉내 낸다(hello를 보내고 요청에 가짜 결과로 답한다).
// 모든 서버는 포트 0으로 열고, 서버·소켓은 각 시험이 끝날 때 닫는다.
import { readFileSync } from 'node:fs';
import { connect, createServer as createNetServer } from 'node:net';
import type { Server as NetServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { BRIDGE_DEFAULT_PORT, BRIDGE_HOST, BRIDGE_METHODS, PXE_HOOK_VERSION } from '../debug/types';
import { bridgeServerApi, createBridgeServerApi } from './bridge-server';
import type { BridgeServer, BridgeServerOptions } from './types';

const servers: BridgeServer[] = [];
const sockets: WebSocket[] = [];
const netServers: NetServer[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(
    netServers.splice(0).map((s) => new Promise<void>((resolve) => (s.listening ? s.close(() => resolve()) : resolve()))),
  );
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface LogBox {
  readonly lines: string[];
  readonly log: (line: string) => void;
}

function logBox(): LogBox {
  const lines: string[] = [];
  return { lines, log: (line) => lines.push(line) };
}

async function startServer(opts: Partial<BridgeServerOptions> = {}, api = bridgeServerApi): Promise<BridgeServer> {
  const server = await api.start({ port: 0, log: () => {}, ...opts });
  servers.push(server);
  return server;
}

function wsUrl(server: BridgeServer): string {
  return `ws://127.0.0.1:${server.port()}/`;
}

function openSocket(server: BridgeServer, origin?: string): WebSocket {
  const ws = new WebSocket(wsUrl(server), origin === undefined ? {} : { headers: { Origin: origin } });
  sockets.push(ws);
  return ws;
}

type Handshake = { readonly opened: true } | { readonly status: number };

/** 접속 결과: 열렸으면 opened, 서버가 업그레이드를 거절하면 그 HTTP 상태(클라이언트 'unexpected-response') */
function handshake(ws: WebSocket): Promise<Handshake> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ opened: true }));
    ws.once('unexpected-response', (req, res) => {
      resolve({ status: res.statusCode ?? 0 });
      req.destroy();
    });
    ws.on('error', reject);
  });
}

function nextTabsChange(server: BridgeServer): Promise<void> {
  return new Promise((resolve) => {
    const off = server.onTabsChanged(() => {
      off();
      resolve();
    });
  });
}

function waitClose(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) resolve(-1);
    else ws.once('close', (code) => resolve(code));
  });
}

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('조건을 기다리다 시간이 지났다');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** 가짜 브라우저 탭: 받은 요청을 모으고, respond가 돌려준 값으로 답한다(undefined면 답하지 않는다) */
interface FakeTab {
  readonly ws: WebSocket;
  readonly received: Record<string, unknown>[];
  respond: (req: Record<string, unknown>) => Record<string, unknown> | undefined;
}

async function connectTab(
  server: BridgeServer,
  opts: { origin?: string; hookVersion?: number; pageUrl?: string } = {},
): Promise<FakeTab> {
  const ws = openSocket(server, opts.origin ?? 'http://localhost:5180');
  const tab: FakeTab = { ws, received: [], respond: () => undefined };
  ws.on('message', (data) => {
    const msg: unknown = JSON.parse(String(data));
    if (!isRecord(msg)) return;
    tab.received.push(msg);
    const out = tab.respond(msg);
    if (out !== undefined) ws.send(JSON.stringify({ kind: 'response', id: msg.id, ...out }));
  });
  const result = await handshake(ws);
  expect(result).toEqual({ opened: true });
  const changed = nextTabsChange(server);
  ws.send(
    JSON.stringify({
      kind: 'hello',
      hookVersion: opts.hookVersion ?? PXE_HOOK_VERSION,
      pageUrl: opts.pageUrl ?? 'http://localhost:5180/',
    }),
  );
  await changed;
  return tab;
}

function requireTarget(server: BridgeServer, label?: string) {
  const target = server.target(label);
  if (target === null) throw new Error('target()이 null이다');
  return target;
}

describe('bridgeServerApi.start: HTTP 상태 경로', () => {
  it("start({port: 0}) 뒤 listening()이 true이고 port()가 0이 아니다. GET http://127.0.0.1:{port}/__pxe_mcp/health는 200, 본문 {name: 'pixel-editor-mcp', hookVersion: PXE_HOOK_VERSION}이고 GET /other는 404다", async () => {
    const server = await startServer();
    expect(server.listening()).toBe(true);
    expect(server.port()).not.toBe(0);
    expect(server.error()).toBeNull();

    const health = await fetch(`http://127.0.0.1:${server.port()}/__pxe_mcp/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ name: 'pixel-editor-mcp', hookVersion: PXE_HOOK_VERSION });

    const other = await fetch(`http://127.0.0.1:${server.port()}/other`);
    expect(other.status).toBe(404);
    await other.text();
  });
});

describe('Origin 검사', () => {
  it("Origin 헤더가 없는 WebSocket 접속, 'http://evil.example', 'https://localhost:5180'은 거절된다(클라이언트 'unexpected-response' 403). 'http://localhost:5180'과 'http://127.0.0.1:5173'은 열린다. isAllowedOrigin(undefined)와 isAllowedOrigin('')은 false다", async () => {
    const server = await startServer();
    expect(await handshake(openSocket(server))).toEqual({ status: 403 });
    expect(await handshake(openSocket(server, 'http://evil.example'))).toEqual({ status: 403 });
    expect(await handshake(openSocket(server, 'https://localhost:5180'))).toEqual({ status: 403 });
    expect(await handshake(openSocket(server, 'http://localhost:5180'))).toEqual({ opened: true });
    expect(await handshake(openSocket(server, 'http://127.0.0.1:5173'))).toEqual({ opened: true });

    expect(bridgeServerApi.isAllowedOrigin(undefined)).toBe(false);
    expect(bridgeServerApi.isAllowedOrigin('')).toBe(false);
    expect(bridgeServerApi.isAllowedOrigin('http://localhost')).toBe(true);
    expect(bridgeServerApi.isAllowedOrigin('http://127.0.0.1:5199')).toBe(true);
    expect(bridgeServerApi.isAllowedOrigin('http://localhost.evil.example')).toBe(false);
    expect(bridgeServerApi.isAllowedOrigin('null')).toBe(false);
  });
});

describe('탭 등록(hello)', () => {
  it("hello {hookVersion: PXE_HOOK_VERSION, pageUrl: 'http://localhost:5180/'} 뒤 tabs()가 [{id: 1, pageUrl: 'http://localhost:5180/', hookVersion: PXE_HOOK_VERSION, compatible: true, connectedAt: ISO 문자열}]이고 onTabsChanged 구독자가 불렸다. hello 전에는 target()이 null이다", async () => {
    const server = await startServer();
    let calls = 0;
    server.onTabsChanged(() => {
      calls += 1;
    });

    const ws = openSocket(server, 'http://localhost:5180');
    expect(await handshake(ws)).toEqual({ opened: true });
    expect(server.target()).toBeNull();
    expect(server.tabs()).toEqual([]);

    const changed = nextTabsChange(server);
    ws.send(JSON.stringify({ kind: 'hello', hookVersion: PXE_HOOK_VERSION, pageUrl: 'http://localhost:5180/' }));
    await changed;

    const tabs = server.tabs();
    expect(tabs).toEqual([
      {
        id: 1,
        pageUrl: 'http://localhost:5180/',
        hookVersion: PXE_HOOK_VERSION,
        compatible: true,
        connectedAt: expect.any(String),
      },
    ]);
    const connectedAt = tabs[0]?.connectedAt ?? '';
    expect(new Date(connectedAt).toISOString()).toBe(connectedAt);
    expect(calls).toBe(1);
    expect(server.target()).not.toBeNull();
  });

  it('5초(시험에서는 줄인 값) 안에 hello가 없으면 연결을 닫는다', async () => {
    const server = await startServer({}, createBridgeServerApi(100));
    const ws = openSocket(server, 'http://localhost:5180');
    expect(await handshake(ws)).toEqual({ opened: true });
    const code = await waitClose(ws);
    expect(code).toBe(1008);
    expect(server.tabs()).toEqual([]);
  });

  it('hello 전에 다른 메시지가 오면 닫고 탭으로 등록하지 않는다', async () => {
    const server = await startServer();
    let calls = 0;
    server.onTabsChanged(() => {
      calls += 1;
    });
    const ws = openSocket(server, 'http://localhost:5180');
    expect(await handshake(ws)).toEqual({ opened: true });
    const closed = waitClose(ws);
    ws.send(JSON.stringify({ kind: 'response', id: 1, ok: true, result: 1 }));
    expect(await closed).toBe(1008);
    expect(server.tabs()).toEqual([]);
    expect(calls).toBe(0);
  });

  it('탭이 끊기면 tabs()에서 빠지고 onTabsChanged 구독자가 불린다. 구독 해제 뒤에는 불리지 않는다', async () => {
    const server = await startServer();
    const tab = await connectTab(server);
    let calls = 0;
    const off = server.onTabsChanged(() => {
      calls += 1;
    });
    const changed = nextTabsChange(server);
    tab.ws.close();
    await changed;
    expect(server.tabs()).toEqual([]);
    expect(calls).toBe(1);
    off();
    await connectTab(server, { pageUrl: 'http://localhost:5180/?b' });
    expect(calls).toBe(1);
    expect(server.tabs().map((t) => t.id)).toEqual([2]);
  });
});

describe('요청과 응답', () => {
  it("target('draw_pixel_map').summary()를 부르면 탭이 {kind: 'request', method: 'summary', params: [], label: 'draw_pixel_map'}을 받고, {kind: 'response', id, ok: true, result: {width: 32}}로 답하면 {width: 32}로 이행한다. getPixel(1, 2)와 getPixel(1, 2, undefined)의 params는 모두 [1, 2]다", async () => {
    const server = await startServer();
    const tab = await connectTab(server);
    tab.respond = (req) => (req.method === 'summary' ? { ok: true, result: { width: 32 } } : { ok: true, result: '#ff0000ff' });

    const target = requireTarget(server, 'draw_pixel_map');
    expect(target.kind).toBe('live');
    expect(target.label).toBe('http://localhost:5180/');

    await expect(target.summary()).resolves.toEqual({ width: 32 });
    expect(tab.received[0]).toEqual({
      kind: 'request',
      id: expect.any(Number),
      method: 'summary',
      params: [],
      label: 'draw_pixel_map',
    });

    await expect(target.getPixel(1, 2)).resolves.toBe('#ff0000ff');
    await expect(target.getPixel(1, 2, undefined)).resolves.toBe('#ff0000ff');
    expect(tab.received[1]).toMatchObject({ method: 'getPixel', params: [1, 2] });
    expect(tab.received[2]).toMatchObject({ method: 'getPixel', params: [1, 2] });

    // 마지막 인자가 값이면 자르지 않고 그대로 보낸다
    await target.celHash({ layer: 0, frame: 1 });
    expect(tab.received[3]).toMatchObject({ method: 'celHash', params: [{ layer: 0, frame: 1 }] });

    // 요청 id는 서로 다르다
    const ids = tab.received.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('target()은 BRIDGE_METHODS의 키마다 함수를 가지고, label을 주지 않으면 요청에 label이 없다', async () => {
    const server = await startServer();
    const tab = await connectTab(server);
    tab.respond = () => ({ ok: true, result: null });
    const target = requireTarget(server);
    const methods = Object.entries(target)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k)
      .sort();
    expect(methods).toEqual(Object.keys(BRIDGE_METHODS).sort());

    await target.exportPng({ scale: 2 });
    expect(tab.received[0]).toEqual({ kind: 'request', id: expect.any(Number), method: 'exportPng', params: [{ scale: 2 }] });
  });

  it("응답이 {ok: false, error: '레이어 없음'}이면 Error('레이어 없음')로 거부한다. requestTimeoutMs 200에서 답하지 않으면 1초 안에 거부되고 문구에 '응답'이 있다. 대기 중 탭이 연결을 닫으면 거부되고 문구에 '끊겼'과 'npm run dev'가 있다", async () => {
    const server = await startServer({ requestTimeoutMs: 200 });
    const tab = await connectTab(server);

    // ok false
    tab.respond = () => ({ ok: false, error: '레이어 없음' });
    const target = requireTarget(server, 'layer_edit');
    const failed = target.celHash({ layer: 9 });
    await expect(failed).rejects.toBeInstanceOf(Error);
    await expect(failed).rejects.toThrow(/^레이어 없음$/);

    // 시간 초과
    tab.respond = () => undefined;
    const started = Date.now();
    const timedOut = await target.summary().then(
      () => null,
      (err: unknown) => err,
    );
    const elapsed = Date.now() - started;
    expect(timedOut).toBeInstanceOf(Error);
    expect(timedOut instanceof Error ? timedOut.message : '').toContain('응답');
    expect(elapsed).toBeLessThan(1000);
    expect(elapsed).toBeGreaterThanOrEqual(150);

    // 대기 중 연결 끊김
    const before = tab.received.length;
    const waiting = target.summary().then(
      () => null,
      (err: unknown) => err,
    );
    await waitUntil(() => tab.received.length > before);
    tab.ws.close();
    const dropped = await waiting;
    expect(dropped).toBeInstanceOf(Error);
    const message = dropped instanceof Error ? dropped.message : '';
    expect(message).toContain('끊겼');
    expect(message).toContain('npm run dev');
  });

  it('해석할 수 없는 메시지와 모르는 id의 응답은 무시하고, 다음 정상 응답으로 이행한다', async () => {
    const server = await startServer();
    const tab = await connectTab(server);
    tab.respond = (req) => {
      tab.ws.send('{이건 JSON이 아니다');
      tab.ws.send(JSON.stringify({ kind: 'response', id: 99999, ok: true, result: 'wrong' }));
      tab.ws.send(JSON.stringify({ kind: 'hello', hookVersion: 1, pageUrl: 'http://localhost:1/' }));
      return { ok: true, result: `ok-${String(req.method)}` };
    };
    const target = requireTarget(server);
    await expect(target.savePalette('hex')).resolves.toBe('ok-savePalette');
    expect(server.tabs()).toHaveLength(1);
    expect(server.tabs()[0]?.compatible).toBe(true);
  });
});

describe('탭 선택', () => {
  it('hookVersion 1인 hello의 탭은 compatible false이고 target()이 null이다. 호환 탭 두 개가 차례로 접속하면 target()은 나중 탭으로 요청을 보내고, 나중 탭이 닫히면 앞 탭으로 보낸다', async () => {
    const box = logBox();
    const server = await startServer({ log: box.log });

    await connectTab(server, { hookVersion: 1, pageUrl: 'http://localhost:5180/old' });
    expect(server.tabs()).toEqual([
      { id: 1, pageUrl: 'http://localhost:5180/old', hookVersion: 1, compatible: false, connectedAt: expect.any(String) },
    ]);
    expect(server.target()).toBeNull();
    expect(server.target('editor_status')).toBeNull();
    // 새로 고치라는 안내는 한 번만
    expect(box.lines.filter((l) => l.includes('새로 고')).length).toBe(1);

    const first = await connectTab(server, { pageUrl: 'http://localhost:5180/a' });
    const second = await connectTab(server, { pageUrl: 'http://127.0.0.1:5173/b' });
    first.respond = () => ({ ok: true, result: 'first' });
    second.respond = () => ({ ok: true, result: 'second' });

    const latest = requireTarget(server, 'editor_status');
    expect(latest.label).toBe('http://127.0.0.1:5173/b');
    await expect(latest.summary()).resolves.toBe('second');
    expect(second.received).toHaveLength(1);
    expect(first.received).toHaveLength(0);

    const changed = nextTabsChange(server);
    second.ws.close();
    await changed;

    const fallback = requireTarget(server, 'editor_status');
    expect(fallback.label).toBe('http://localhost:5180/a');
    await expect(fallback.summary()).resolves.toBe('first');
    expect(first.received).toHaveLength(1);
    expect(box.lines.filter((l) => l.includes('새로 고')).length).toBe(1);
  });

  // 결정 D45: 새로 고치지 않은 직전 개정의 탭(훅 버전 하나 아래)은 쓰지 않는다
  it('hello {hookVersion: PXE_HOOK_VERSION − 1, pageUrl} 뒤 tabs()의 그 탭이 compatible false이고 target()이 null이다. 이어서 PXE_HOOK_VERSION 탭이 접속하면 target()이 그 탭의 대상이다', async () => {
    const previous = PXE_HOOK_VERSION - 1;
    expect(previous).toBeGreaterThanOrEqual(1);
    const box = logBox();
    const server = await startServer({ log: box.log });

    const stale = await connectTab(server, { hookVersion: previous, pageUrl: 'http://localhost:5180/stale' });
    stale.respond = () => ({ ok: true, result: 'stale' });
    expect(server.tabs()).toEqual([
      {
        id: 1,
        pageUrl: 'http://localhost:5180/stale',
        hookVersion: previous,
        compatible: false,
        connectedAt: expect.any(String),
      },
    ]);
    expect(server.target()).toBeNull();
    expect(server.target('draw_pixel_map')).toBeNull();
    // 안내 로그에 탭 버전과 서버 버전이 함께 나오고, 새로 고치라는 말이 있다
    const notice = box.lines.filter((l) => l.includes('새로 고'));
    expect(notice).toHaveLength(1);
    expect(notice[0]).toContain(String(previous));
    expect(notice[0]).toContain(String(PXE_HOOK_VERSION));

    const fresh = await connectTab(server, { pageUrl: 'http://localhost:5180/fresh' });
    fresh.respond = () => ({ ok: true, result: 'fresh' });
    expect(server.tabs()).toEqual([
      {
        id: 1,
        pageUrl: 'http://localhost:5180/stale',
        hookVersion: previous,
        compatible: false,
        connectedAt: expect.any(String),
      },
      {
        id: 2,
        pageUrl: 'http://localhost:5180/fresh',
        hookVersion: PXE_HOOK_VERSION,
        compatible: true,
        connectedAt: expect.any(String),
      },
    ]);

    const target = requireTarget(server, 'draw_pixel_map');
    expect(target.kind).toBe('live');
    expect(target.label).toBe('http://localhost:5180/fresh');
    await expect(target.summary()).resolves.toBe('fresh');
    expect(fresh.received).toEqual([
      { kind: 'request', id: expect.any(Number), method: 'summary', params: [], label: 'draw_pixel_map' },
    ]);
    // 옛 탭에는 요청이 가지 않는다
    expect(stale.received).toEqual([]);

    // 새 탭이 닫히면 옛 탭으로 돌아가지 않고 대상이 없다
    const changed = nextTabsChange(server);
    fresh.ws.close();
    await changed;
    expect(server.tabs().map((t) => [t.id, t.compatible])).toEqual([[1, false]]);
    expect(server.target()).toBeNull();
    expect(stale.received).toEqual([]);
  });
});

describe('파일 검색: 훅 버전 숫자 단언', () => {
  it('bridge-server.test.ts에 훅 버전을 숫자 2로 단언하는 줄이 없고(파일 검색), 파일의 테스트가 모두 통과한다', () => {
    const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    // 훅 버전 키 뒤에 숫자 2가 바로 오는 줄(객체 리터럴, 테스트 이름 표기 모두)이 없어야 한다
    const offending = self.split('\n').filter((line) => /hookVersion['"]?\s*:\s*2\b/.test(line));
    expect(offending).toEqual([]);
    // PXE_HOOK_VERSION이 3 이상일 때만 이 검사가 뜻이 있다(2가 현재 버전이면 숫자 2가 맞는 값이다)
    expect(PXE_HOOK_VERSION).toBeGreaterThan(2);
  });
});

describe('포트 사용 중', () => {
  it("다른 서버가 쓰는 포트 P로 start하면 거부되지 않고 listening()이 false, error()에 String(P)와 'PXE_MCP_PORT'가 있으며 target()이 null이다. 그 서버의 close()도 오류 없이 끝난다", async () => {
    const blocker = createNetServer();
    netServers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const address = blocker.address();
    const port = address !== null && typeof address === 'object' ? address.port : 0;
    expect(port).toBeGreaterThan(0);

    const box = logBox();
    const server = await startServer({ port, log: box.log });
    expect(server.listening()).toBe(false);
    expect(server.port()).toBe(port);
    const error = server.error() ?? '';
    expect(error).toContain(String(port));
    expect(error).toContain('PXE_MCP_PORT');
    expect(error).toContain('헤드리스');
    expect(error).toContain('npm run dev');
    expect(server.target()).toBeNull();
    expect(server.tabs()).toEqual([]);
    expect(box.lines).toContain(error);
    await expect(server.close()).resolves.toBeUndefined();
  });
});

describe('close()', () => {
  it('close() 뒤 대기 중 요청이 거부되고, 같은 포트로 다시 start하면 listening()이 true다', async () => {
    const server = await startServer();
    const port = server.port();
    const tab = await connectTab(server);
    const target = requireTarget(server);
    const waiting = target.summary().then(
      () => null,
      (err: unknown) => err,
    );
    await waitUntil(() => tab.received.length > 0);

    await server.close();
    expect(await waiting).toBeInstanceOf(Error);
    expect(server.listening()).toBe(false);
    expect(server.target()).toBeNull();
    // 두 번 불러도 된다
    await expect(server.close()).resolves.toBeUndefined();
    // 닫은 뒤 받은 대상 호출은 바로 거부된다
    await expect(target.summary()).rejects.toThrow(Error);

    const again = await startServer({ port });
    expect(again.listening()).toBe(true);
    expect(again.port()).toBe(port);
    const health = await fetch(`http://127.0.0.1:${port}/__pxe_mcp/health`);
    expect(health.status).toBe(200);
    await health.text();
  });
});

describe('bridgeServerApi.portFromEnv', () => {
  it("portFromEnv({})·portFromEnv({PXE_MCP_PORT: '0'})·('70000')·('abc')·('')는 5199, portFromEnv({PXE_MCP_PORT: '6001'})은 6001이다", () => {
    expect(BRIDGE_DEFAULT_PORT).toBe(5199);
    expect(bridgeServerApi.portFromEnv({})).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '0' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '70000' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: 'abc' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '6001' })).toBe(6001);
    // 경계: 1과 65535는 받고, 부호·소수·공백은 받지 않는다
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '1' })).toBe(1);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '65535' })).toBe(65535);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '65536' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '-6001' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: '6001.5' })).toBe(5199);
    expect(bridgeServerApi.portFromEnv({ PXE_MCP_PORT: ' 6001' })).toBe(5199);
  });
});

describe('파일 검색: stdout 금지와 127.0.0.1', () => {
  const source = readFileSync(fileURLToPath(new URL('./bridge-server.ts', import.meta.url)), 'utf8');

  it('src/mcp/bridge-server.ts에 console.log·console.info·console.debug 호출이 없고, listen 주소가 127.0.0.1이다(파일 검색)', () => {
    expect(source).not.toMatch(/console\.(log|info|debug)\b/);
    const listenCalls = source.match(/\.listen\([^)]*\)/g) ?? [];
    expect(listenCalls).toEqual(['.listen(opts.port, BRIDGE_HOST)']);
    expect(BRIDGE_HOST).toBe('127.0.0.1');
  });

  it("host에 다른 주소를 주어도 127.0.0.1에만 열고 그 사실을 로그로 알린다", async () => {
    const box = logBox();
    const server = await startServer({ host: '0.0.0.0', log: box.log });
    expect(server.listening()).toBe(true);
    expect(box.lines.some((l) => l.includes('0.0.0.0') && l.includes('127.0.0.1'))).toBe(true);
    const health = await fetch(`http://127.0.0.1:${server.port()}/__pxe_mcp/health`);
    expect(health.status).toBe(200);
    await health.text();

    // 이 컴퓨터의 외부 IPv4 주소가 있으면 그 주소로는 접속되지 않아야 한다
    const external = Object.values(networkInterfaces())
      .flat()
      .find((a) => a !== undefined && a.family === 'IPv4' && !a.internal);
    if (external !== undefined) {
      const outcome = await new Promise<'connected' | 'failed'>((resolve) => {
        const sock = connect({ host: external.address, port: server.port() });
        const timer = setTimeout(() => {
          sock.destroy();
          resolve('failed');
        }, 1500);
        sock.once('connect', () => {
          clearTimeout(timer);
          sock.destroy();
          resolve('connected');
        });
        sock.once('error', () => {
          clearTimeout(timer);
          resolve('failed');
        });
      });
      expect(outcome).toBe('failed');
    }
  });
});
