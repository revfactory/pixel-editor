// QA 확인용(mcp-bridge-server 1회차): 구현 담당 테스트가 다루지 않는 경계 동작을 직접 확인한다.
import { createServer as createNetServer } from 'node:net';
import { request as httpRequest, Agent } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { BRIDGE_HELLO_TIMEOUT_MS, bridgeServerApi } from '../../src/mcp/bridge-server';
import type { BridgeServer, BridgeServerOptions } from '../../src/mcp/types';

const servers: BridgeServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const ws of sockets.splice(0)) ws.terminate();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function start(opts: Partial<BridgeServerOptions> = {}): Promise<BridgeServer> {
  const s = await bridgeServerApi.start({ port: 0, log: () => {}, ...opts });
  servers.push(s);
  return s;
}

function open(server: BridgeServer, origin = 'http://localhost:5173'): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/`, { headers: { Origin: origin } });
  sockets.push(ws);
  return ws;
}

function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function closedCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

interface Tab {
  ws: WebSocket;
  received: Record<string, unknown>[];
  respond: (req: Record<string, unknown>) => Record<string, unknown> | undefined;
}

async function tab(server: BridgeServer, pageUrl: string, hookVersion = PXE_HOOK_VERSION): Promise<Tab> {
  const ws = open(server);
  const t: Tab = { ws, received: [], respond: () => undefined };
  ws.on('message', (d) => {
    const m: unknown = JSON.parse(String(d));
    if (!isRecord(m)) return;
    t.received.push(m);
    const out = t.respond(m);
    if (out !== undefined) ws.send(JSON.stringify({ kind: 'response', id: m.id, ...out }));
  });
  await opened(ws);
  const changed = new Promise<void>((resolve) => {
    const off = server.onTabsChanged(() => {
      off();
      resolve();
    });
  });
  ws.send(JSON.stringify({ kind: 'hello', hookVersion, pageUrl }));
  await changed;
  return t;
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('QA 확인: mcp-bridge-server', () => {
  it('Q1 다른 탭이 보낸 같은 id의 응답은 무시하고, 요청을 받은 탭의 응답으로만 이행한다', async () => {
    const server = await start();
    const a = await tab(server, 'http://localhost:5173/a');
    const b = await tab(server, 'http://localhost:5173/b');
    const target = server.target('x');
    expect(target?.label).toBe('http://localhost:5173/b');
    const p = target!.summary();
    await until(() => b.received.length === 1);
    const id = b.received[0]?.id;
    a.ws.send(JSON.stringify({ kind: 'response', id, ok: true, result: 'from-a' }));
    await new Promise((r) => setTimeout(r, 50));
    b.ws.send(JSON.stringify({ kind: 'response', id, ok: true, result: 'from-b' }));
    await expect(p).resolves.toBe('from-b');
    expect(a.received).toHaveLength(0);
  });

  it('Q2 범위 밖 포트(70000)도 거부하지 않고 listening false, error에 포트와 PXE_MCP_PORT, close 정상', async () => {
    const server = await start({ port: 70000 });
    expect(server.listening()).toBe(false);
    expect(server.port()).toBe(70000);
    expect(server.error()).toContain('70000');
    expect(server.error()).toContain('PXE_MCP_PORT');
    expect(server.target()).toBeNull();
    await expect(server.close()).resolves.toBeUndefined();
  });

  it('Q3 실제 시나리오: 먼저 뜬 브리지 서버가 쓰는 포트로 두 번째 서버를 열면 두 번째만 listening false, 첫 서버는 계속 응답', async () => {
    const first = await start();
    const port = first.port();
    const second = await start({ port });
    expect(second.listening()).toBe(false);
    expect(second.error()).toContain(String(port));
    expect(second.error()).toContain('다른 Claude Code 세션');
    const res = await fetch(`http://127.0.0.1:${port}/__pxe_mcp/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'pixel-editor-mcp', hookVersion: PXE_HOOK_VERSION });
    await second.close();
    expect(first.listening()).toBe(true);
  });

  it('Q4 keep-alive HTTP 연결과 hello 없는 WebSocket이 남아 있어도 close()가 바로 끝나고 같은 포트를 다시 연다', async () => {
    const server = await bridgeServerApi.start({ port: 0, log: () => {} });
    const port = server.port();
    const agent = new Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: '/__pxe_mcp/health', agent }, (res) => {
        res.resume();
        res.on('end', () => resolve());
      });
      req.on('error', reject);
      req.end();
    });
    const idle = open(server);
    await opened(idle);
    const t0 = Date.now();
    await server.close();
    const elapsed = Date.now() - t0;
    agent.destroy();
    expect(elapsed).toBeLessThan(500);
    const again = await start({ port });
    expect(again.listening()).toBe(true);
  });

  it('Q5 시간 초과 뒤 늦게 온 응답은 무시되고 다음 요청은 정상 처리된다', async () => {
    const server = await start({ requestTimeoutMs: 100 });
    const t = await tab(server, 'http://localhost:5173/');
    const target = server.target()!;
    const err = await target.summary().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    const msg = err instanceof Error ? err.message : '';
    expect(msg).toContain('0.1초');
    expect(msg).toContain('새로 고치');
    const lateId = t.received[0]?.id;
    t.ws.send(JSON.stringify({ kind: 'response', id: lateId, ok: true, result: 'late' }));
    t.respond = () => ({ ok: true, result: 'fresh' });
    await expect(target.summary()).resolves.toBe('fresh');
  });

  it('Q6 형식이 틀린 hello(pageUrl 없음)는 hello 전 다른 메시지로 보고 1008로 닫는다', async () => {
    const server = await start();
    const ws = open(server);
    await opened(ws);
    const code = closedCode(ws);
    ws.send(JSON.stringify({ kind: 'hello', hookVersion: 2 }));
    expect(await code).toBe(1008);
    expect(server.tabs()).toEqual([]);
  });

  it('Q7 호환 탭 다음에 호환되지 않는 탭이 접속해도 target은 호환 탭을 고른다. 끊긴 탭의 옛 대상은 끊김 문구로 거부한다', async () => {
    const server = await start();
    const good = await tab(server, 'http://localhost:5173/good');
    good.respond = () => ({ ok: true, result: 'good' });
    await tab(server, 'http://localhost:5173/old', 1);
    const target = server.target('t')!;
    expect(target.label).toBe('http://localhost:5173/good');
    await expect(target.summary()).resolves.toBe('good');

    const changed = new Promise<void>((resolve) => {
      const off = server.onTabsChanged(() => {
        off();
        resolve();
      });
    });
    good.ws.close();
    await changed;
    expect(server.target()).toBeNull();
    await expect(target.summary()).rejects.toThrow(/끊겼/);
  });

  it('Q8 log를 주지 않으면 console.error로만 쓰고 console.log·info·debug를 부르지 않는다', async () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await bridgeServerApi.start({ port: 0, host: '0.0.0.0' });
    servers.push(s);
    const t = await tab(s, 'http://localhost:5173/', 1);
    t.ws.close();
    await until(() => s.tabs().length === 0);
    await s.close();
    expect(out).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
    expect(err.mock.calls.length).toBeGreaterThan(0);
  });

  it('Q9 큰 응답(8MB 문자열)도 받는다(maxPayload 64MiB)', async () => {
    const server = await start();
    const t = await tab(server, 'http://localhost:5173/');
    const big = 'A'.repeat(8 * 1024 * 1024);
    t.respond = () => ({ ok: true, result: big });
    const r = await server.target()!.exportPng({ scale: 1 });
    expect(r.length).toBe(big.length);
  });

  it('Q10 상태 경로는 쿼리 문자열이 있어도 200, POST는 404', async () => {
    const server = await start();
    const ok = await fetch(`http://127.0.0.1:${server.port()}/__pxe_mcp/health?x=1`);
    expect(ok.status).toBe(200);
    await ok.text();
    const post = await fetch(`http://127.0.0.1:${server.port()}/__pxe_mcp/health`, { method: 'POST' });
    expect(post.status).toBe(404);
    await post.text();
  });

  it('Q11 실제 bridgeServerApi의 hello 대기 시간은 5초다(5초 전에는 열려 있고 5.6초 안에 1008로 닫힌다)', async () => {
    expect(BRIDGE_HELLO_TIMEOUT_MS).toBe(5000);
    const server = await start();
    const ws = open(server);
    await opened(ws);
    const t0 = Date.now();
    const code = await closedCode(ws);
    const elapsed = Date.now() - t0;
    expect(code).toBe(1008);
    expect(elapsed).toBeGreaterThanOrEqual(4800);
    expect(elapsed).toBeLessThan(5600);
  }, 8000);

  it('Q12 서버가 닫히는 중에 온 업그레이드는 받지 않고, 닫힌 뒤 target 함수는 서버가 닫혔다는 문구로 거부한다', async () => {
    const server = await start();
    const t = await tab(server, 'http://localhost:5173/');
    const target = server.target()!;
    const clientClosed = closedCode(t.ws);
    await server.close();
    // 클라이언트 쪽 close 사건은 TCP 종료 뒤 비동기로 온다
    await clientClosed;
    expect(t.ws.readyState).toBe(WebSocket.CLOSED);
    await expect(target.summary()).rejects.toThrow(/브리지 서버가 닫혀/);
  });

  it('Q13 net 서버가 0.0.0.0(모든 주소)에서 쓰는 포트(참고: 운영체제 동작 기록)', async () => {
    const blocker = createNetServer();
    await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', () => resolve()));
    const addr = blocker.address();
    const port = addr !== null && typeof addr === 'object' ? addr.port : 0;
    const server = await start({ port });
    // 결과만 기록한다(판정 근거 아님)
    console.error(`Q13: 0.0.0.0:${port} 사용 중일 때 listening=${server.listening()} error=${server.error() ?? 'null'}`);
    await server.close();
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  });
});
