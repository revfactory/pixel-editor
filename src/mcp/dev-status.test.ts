// 브리지 상태 경로 플러그인 시험. probe는 실제 브리지 서버(bridgeServerApi.start, 포트 0)와 node:http로 연 다른 서버에 붙여 본다.
// 플러그인은 middlewares.use(path, fn)를 기록하는 가짜 개발 서버로 처리 함수를 얻고, 가짜 req·res로 불러 응답을 읽는다.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_HOST } from '../debug/types';
import { bridgeServerApi } from './bridge-server';
import { createDevStatusPlugin, createStatusHandler, devStatusApi } from './dev-status';
import type { DevStatusHandler, DevStatusServer } from './dev-status';
import type { BridgeServer } from './types';

const bridges: BridgeServer[] = [];
const httpServers: Server[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(bridges.splice(0).map((b) => b.close()));
  await Promise.all(httpServers.splice(0).map((s) => closeHttp(s)));
});

function closeHttp(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function startBridge(): Promise<BridgeServer> {
  const bridge = await bridgeServerApi.start({ port: 0, log: () => {} });
  bridges.push(bridge);
  expect(bridge.listening()).toBe(true);
  return bridge;
}

/** 127.0.0.1의 빈 포트에 다른 HTTP 서버를 연다. 닫지 않으면 afterEach가 닫는다 */
async function startHttp(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  httpServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, BRIDGE_HOST, () => resolve()));
  const address: AddressInfo | string | null = server.address();
  if (address === null || typeof address === 'string') throw new Error('포트를 읽지 못했다');
  return { server, port: address.port };
}

/** 열었다가 닫은 포트. 지금은 아무도 듣지 않는다 */
async function closedPort(): Promise<number> {
  const { server, port } = await startHttp(() => {});
  await closeHttp(server);
  return port;
}

async function timed<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = performance.now();
  const value = await work;
  return { value, ms: performance.now() - t0 };
}

// ── 가짜 개발 서버·요청·응답 ──

interface Registration {
  readonly path: string;
  readonly handler: DevStatusHandler;
}

function fakeServer(): { server: DevStatusServer; uses: Registration[] } {
  const uses: Registration[] = [];
  return {
    uses,
    server: {
      middlewares: {
        use(path: string, handler: DevStatusHandler): void {
          uses.push({ path, handler });
        },
      },
    },
  };
}

interface FakeResponse {
  statusCode: number;
  readonly headers: Map<string, string>;
  body: string | null;
  setHeader(name: string, value: string): void;
  end(body: string): void;
}

function fakeResponse(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 0,
    headers: new Map(),
    body: null,
    setHeader(name, value) {
      res.headers.set(name.toLowerCase(), value);
    },
    end(body) {
      res.body = body;
    },
  };
  return res;
}

interface CallResult {
  readonly res: FakeResponse;
  readonly nextCalls: number;
}

async function call(handler: DevStatusHandler, method: string): Promise<CallResult> {
  const res = fakeResponse();
  let nextCalls = 0;
  await handler({ method }, res, () => {
    nextCalls += 1;
  });
  return { res, nextCalls };
}

/** 플러그인 configureServer가 등록한 처리 함수 하나를 꺼낸다 */
function statusHandlerOf(env: Readonly<Record<string, string | undefined>> | undefined): DevStatusHandler {
  const { server, uses } = fakeServer();
  createDevStatusPlugin(env).configureServer(server);
  expect(uses.map((u) => u.path)).toEqual(['/__pxe_mcp/status']);
  const first = uses[0];
  if (first === undefined) throw new Error('처리 함수가 등록되지 않았다');
  return first.handler;
}

function bodyJson(res: FakeResponse): unknown {
  if (res.body === null) throw new Error('응답 본문이 없다');
  return JSON.parse(res.body);
}

// ─────────────────────────────────────────────────────────────

describe('dev-status.test.ts: 실제 브리지 포트의 probe가 true, 닫은 포트의 probe가 false이고 1초 안에 끝난다. {}를 돌려주는 다른 HTTP 서버의 probe는 false다', () => {
  it('실제 브리지 포트의 probe가 true다', async () => {
    const bridge = await startBridge();
    await expect(devStatusApi.probe(bridge.port())).resolves.toBe(true);
  });

  it('닫은 포트의 probe가 false이고 1초 안에 끝난다', async () => {
    const port = await closedPort();
    const { value, ms } = await timed(devStatusApi.probe(port));
    expect(value).toBe(false);
    expect(ms).toBeLessThan(1000);
  });

  it('브리지를 닫은 뒤 그 포트의 probe는 false이고 1초 안에 끝난다', async () => {
    const bridge = await startBridge();
    const port = bridge.port();
    await expect(devStatusApi.probe(port)).resolves.toBe(true);
    await bridge.close();
    const { value, ms } = await timed(devStatusApi.probe(port));
    expect(value).toBe(false);
    expect(ms).toBeLessThan(1000);
  });

  it('{}를 돌려주는 다른 HTTP 서버의 probe는 false다', async () => {
    const { port } = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    await expect(devStatusApi.probe(port)).resolves.toBe(false);
  });

  it('name이 다른 JSON, JSON이 아닌 본문, 404 응답은 모두 false다', async () => {
    const other = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"name":"other-server","hookVersion":2}');
    });
    const html = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><title>x</title>');
    });
    // 본문은 브리지와 같아도 상태 코드가 200이 아니면 브리지가 아니다
    const notFound = await startHttp((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"name":"pixel-editor-mcp","hookVersion":2}');
    });
    await expect(devStatusApi.probe(other.port)).resolves.toBe(false);
    await expect(devStatusApi.probe(html.port)).resolves.toBe(false);
    await expect(devStatusApi.probe(notFound.port)).resolves.toBe(false);
  });

  it('BRIDGE_HEALTH_PATH(/__pxe_mcp/health)에 GET으로 묻고, 같은 모양으로 답하면 true다', async () => {
    const seen: string[] = [];
    const { port } = await startHttp((req, res) => {
      seen.push(`${req.method ?? ''} ${req.url ?? ''}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"name":"pixel-editor-mcp","hookVersion":2}');
    });
    await expect(devStatusApi.probe(port)).resolves.toBe(true);
    expect(seen).toEqual(['GET /__pxe_mcp/health']);
  });

  it('응답하지 않는 서버는 제한 시간이 지나면 false다(거부하지 않는다)', async () => {
    // 요청을 받고 답하지 않는다. 연결은 afterEach의 closeAllConnections가 끊는다
    const { port } = await startHttp(() => {});
    const short = await timed(devStatusApi.probe(port, 100));
    expect(short.value).toBe(false);
    expect(short.ms).toBeGreaterThanOrEqual(90);
    expect(short.ms).toBeLessThan(1000);
    // 기본 제한 시간(DEV_STATUS_PROBE_TIMEOUT_MS = 300ms)도 1초 안에 끝난다
    const byDefault = await timed(devStatusApi.probe(port));
    expect(byDefault.value).toBe(false);
    expect(byDefault.ms).toBeGreaterThanOrEqual(250);
    expect(byDefault.ms).toBeLessThan(1000);
  });

  it('4096바이트보다 큰 본문은 name이 맞아도 false다', async () => {
    const { port } = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(`{"name":"pixel-editor-mcp","pad":"${'x'.repeat(5000)}"}`);
    });
    await expect(devStatusApi.probe(port)).resolves.toBe(false);
  });

  it('포트 번호가 1~65535 정수가 아니면 연결하지 않고 false다', async () => {
    await expect(devStatusApi.probe(0)).resolves.toBe(false);
    await expect(devStatusApi.probe(65536)).resolves.toBe(false);
    await expect(devStatusApi.probe(-1)).resolves.toBe(false);
    await expect(devStatusApi.probe(5199.5)).resolves.toBe(false);
    await expect(devStatusApi.probe(Number.NaN)).resolves.toBe(false);
  });
});

describe("플러그인 이름이 'pxe-mcp-status', apply가 'serve'다. 처리 함수를 env {PXE_MCP_PORT: 브리지 포트}로 부르면 statusCode 200, Content-Type 'application/json', 본문 {available: true, port: 그 포트}다. 브리지를 닫은 뒤에는 {available: false, port}다. POST 요청은 next()로 넘긴다", () => {
  it("플러그인 이름이 'pxe-mcp-status', apply가 'serve'다", () => {
    const plugin = devStatusApi.vitePlugin();
    expect(plugin.name).toBe('pxe-mcp-status');
    expect(plugin.apply).toBe('serve');
    // 시험이 쓰는 createDevStatusPlugin이 계약 devStatusApi.vitePlugin과 같은 함수다
    expect(devStatusApi.vitePlugin).toBe(createDevStatusPlugin);
    const withEnv = devStatusApi.vitePlugin({ PXE_MCP_PORT: '6001' });
    expect(withEnv.name).toBe('pxe-mcp-status');
    expect(withEnv.apply).toBe('serve');
  });

  it('configureServer는 /__pxe_mcp/status 경로에 처리 함수 하나만 등록한다', () => {
    const { server, uses } = fakeServer();
    createDevStatusPlugin().configureServer(server);
    expect(uses.length).toBe(1);
    expect(uses[0]?.path).toBe('/__pxe_mcp/status');
  });

  it('처리 함수를 env {PXE_MCP_PORT: 브리지 포트}로 부르면 statusCode 200, Content-Type application/json, 본문 {available: true, port}이고, 브리지를 닫은 뒤에는 {available: false, port}다', async () => {
    const bridge = await startBridge();
    const port = bridge.port();
    const handler = statusHandlerOf({ PXE_MCP_PORT: String(port) });

    const up = await call(handler, 'GET');
    expect(up.nextCalls).toBe(0);
    expect(up.res.statusCode).toBe(200);
    expect(up.res.headers.get('content-type')).toBe('application/json');
    expect(up.res.headers.get('cache-control')).toBe('no-store');
    expect(bodyJson(up.res)).toEqual({ available: true, port });

    await bridge.close();
    const down = await call(handler, 'GET');
    expect(down.nextCalls).toBe(0);
    expect(down.res.statusCode).toBe(200);
    expect(down.res.headers.get('content-type')).toBe('application/json');
    expect(bodyJson(down.res)).toEqual({ available: false, port });
  });

  it('POST 요청은 next()로 넘기고 응답을 쓰지 않는다', async () => {
    const handler = statusHandlerOf({ PXE_MCP_PORT: '6001' });
    const post = await call(handler, 'POST');
    expect(post.nextCalls).toBe(1);
    expect(post.res.body).toBe(null);
    expect(post.res.statusCode).toBe(0);
    expect(post.res.headers.size).toBe(0);
    const put = await call(handler, 'PUT');
    expect(put.nextCalls).toBe(1);
    expect(put.res.body).toBe(null);
  });

  it('{}를 돌려주는 다른 서버가 그 포트를 쓰면 200과 {available: false, port}다', async () => {
    const { port } = await startHttp((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    const handler = statusHandlerOf({ PXE_MCP_PORT: String(port) });
    const r = await call(handler, 'GET');
    expect(r.res.statusCode).toBe(200);
    expect(bodyJson(r.res)).toEqual({ available: false, port });
  });

  it('env를 넘기지 않으면 요청 때의 process.env PXE_MCP_PORT를 쓴다', async () => {
    const bridge = await startBridge();
    const port = bridge.port();
    const handler = statusHandlerOf(undefined);
    vi.stubEnv('PXE_MCP_PORT', String(port));
    const r = await call(handler, 'GET');
    expect(r.res.statusCode).toBe(200);
    expect(bodyJson(r.res)).toEqual({ available: true, port });
  });

  it('PXE_MCP_PORT가 없거나 1~65535 정수가 아니면 기본 포트 5199를 조회한다', async () => {
    const asked: number[] = [];
    const fakeProbe = async (p: number): Promise<boolean> => {
      asked.push(p);
      return false;
    };
    const none = await call(createStatusHandler({}, fakeProbe), 'GET');
    const bad = await call(createStatusHandler({ PXE_MCP_PORT: 'abc' }, fakeProbe), 'GET');
    const big = await call(createStatusHandler({ PXE_MCP_PORT: '70000' }, fakeProbe), 'GET');
    const ok = await call(createStatusHandler({ PXE_MCP_PORT: '6123' }, fakeProbe), 'GET');
    expect(asked).toEqual([5199, 5199, 5199, 6123]);
    expect(bodyJson(none.res)).toEqual({ available: false, port: 5199 });
    expect(bodyJson(bad.res)).toEqual({ available: false, port: 5199 });
    expect(bodyJson(big.res)).toEqual({ available: false, port: 5199 });
    expect(bodyJson(ok.res)).toEqual({ available: false, port: 6123 });
  });

  it('조회 함수가 예외를 던져도 200과 {available: false, port}로 답한다', async () => {
    const throwing = async (): Promise<boolean> => {
      throw new Error('조회 실패');
    };
    const r = await call(createStatusHandler({ PXE_MCP_PORT: '6124' }, throwing), 'GET');
    expect(r.nextCalls).toBe(0);
    expect(r.res.statusCode).toBe(200);
    expect(bodyJson(r.res)).toEqual({ available: false, port: 6124 });
  });

  it('플러그인을 만들기만 해서는 조회하지 않는다(처리 함수는 요청이 올 때만 조회한다)', async () => {
    const asked: number[] = [];
    const fakeProbe = async (p: number): Promise<boolean> => {
      asked.push(p);
      return true;
    };
    const handler = createStatusHandler({ PXE_MCP_PORT: '6125' }, fakeProbe);
    expect(asked).toEqual([]);
    const r = await call(handler, 'GET');
    expect(asked).toEqual([6125]);
    expect(bodyJson(r.res)).toEqual({ available: true, port: 6125 });
  });
});
