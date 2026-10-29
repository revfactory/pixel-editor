// QA 확인용(mcp-server 1회차). 소스를 고치지 않고 다음을 직접 확인한다.
// A. create()가 등록 이름 불일치(빠짐·중복)에서 실제로 Error를 던진다(도구 묶음 하나를 모의로 바꿔 끼운다)
// B. SIGTERM·SIGINT를 받으면 종료 코드 0으로 끝나고 포트를 놓는다
// C. StdioClientTransport.close()(Claude Code가 세션을 끝낼 때와 같은 경로) 뒤 자식이 끝나고 포트를 놓는다
// D. PXE_MCP_TARGET=headless가 라우터 초기 모드로 들어간다
// E. 포트 사용 중일 때 stderr 시작 로그에 '열지 못함'과 이유 문구가 있다
// F. 원시 stdio로 initialize → tools/call(헤드리스 엔진을 처음 만드는 호출 포함)을 보내도 stdout의 모든 줄이 JSON-RPC다
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server as NetServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, describe, expect, it, vi } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
mkdirSync(TMP, { recursive: true });
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function tempRoot(): string {
  const d = mkdtempSync(path.join(TMP, 'qa-mcp-server-'));
  dirs.push(d);
  return d;
}

function listen(port: number): Promise<NetServer> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}
function closeNet(s: NetServer): Promise<void> {
  return new Promise((r) => s.close(() => r()));
}
async function freePort(): Promise<number> {
  const s = await listen(0);
  const a = s.address();
  const p = typeof a === 'object' && a !== null ? a.port : 0;
  await closeNet(s);
  return p;
}
function env(port: number, root: string, extra: Record<string, string> = {}): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) e[k] = v;
  return { ...e, TSX_DISABLE_CACHE: '1', PXE_MCP_PORT: String(port), PXE_MCP_ROOT: root, ...extra };
}
function spawnServer(port: number, root: string): { child: ChildProcessWithoutNullStreams; err: () => string; out: () => string; exited: Promise<number | null> } {
  const child = spawn('node', ['--import', 'tsx', 'src/mcp/server.ts'], { cwd: ROOT, env: env(port, root), stdio: ['pipe', 'pipe', 'pipe'] });
  let e = '';
  let o = '';
  child.stderr.on('data', (c: Buffer) => (e += c.toString()));
  child.stdout.on('data', (c: Buffer) => (o += c.toString()));
  const exited = new Promise<number | null>((r) => child.once('exit', (code) => r(code)));
  return { child, err: () => e, out: () => o, exited };
}
async function until(cond: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(what);
    await new Promise((r) => setTimeout(r, 25));
  }
}
function race<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);
}

describe('A. create()의 등록 불일치 오류', () => {
  it('도구 묶음 하나가 아무것도 등록하지 않으면 create가 빠진 도구 이름을 담은 Error를 던진다', async () => {
    vi.resetModules();
    vi.doMock('../../src/mcp/tools-file', () => ({ fileTools: { id: 'file', register: () => [] } }));
    const { mcpServerFactory } = await import('../../src/mcp/create-server');
    const { targetRouterApi } = await import('../../src/mcp/router');
    const { mcpFilesApi } = await import('../../src/mcp/files');
    const router = targetRouterApi.create({ bridge: null, createHeadless: () => { throw new Error('unused'); } });
    expect(() => mcpServerFactory.create({ router, files: mcpFilesApi.create(tempRoot()) })).toThrow(/빠진 도구 .*export_sheet/);
    vi.doUnmock('../../src/mcp/tools-file');
    vi.resetModules();
  });
  it('도구 묶음이 이미 등록된 이름을 한 번 더 돌려주면 create가 중복 Error를 던진다', async () => {
    vi.resetModules();
    vi.doMock('../../src/mcp/tools-file', async (orig) => {
      const real = (await orig()) as { fileTools: { id: string; register: (s: unknown, d: unknown) => readonly string[] } };
      return { fileTools: { id: 'file', register: (s: unknown, d: unknown) => [...real.fileTools.register(s, d), 'doc_new'] } };
    });
    const { mcpServerFactory } = await import('../../src/mcp/create-server');
    const { targetRouterApi } = await import('../../src/mcp/router');
    const { mcpFilesApi } = await import('../../src/mcp/files');
    const router = targetRouterApi.create({ bridge: null, createHeadless: () => { throw new Error('unused'); } });
    expect(() => mcpServerFactory.create({ router, files: mcpFilesApi.create(tempRoot()) })).toThrow(/두 번 등록한 도구 doc_new/);
    vi.doUnmock('../../src/mcp/tools-file');
    vi.resetModules();
  });
});

describe('B·C·D·E·F. 실제 stdio 프로세스', () => {
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    it(`${sig}를 받으면 5초 안에 종료 코드 0이고 포트가 풀린다`, async () => {
      const port = await freePort();
      const s = spawnServer(port, tempRoot());
      await until(() => s.err().includes(`브리지 포트 ${port} listening`), 10000, `시작 로그 없음: ${s.err()}`);
      s.child.kill(sig);
      const code = await race(s.exited, 5000);
      if (code === 'timeout') s.child.kill('SIGKILL');
      expect(code, s.err()).toBe(0);
      expect(s.err()).toContain(sig);
      expect(s.out()).toBe('');
      const again = await listen(port);
      await closeNet(again);
    }, 20000);
  }

  it('StdioClientTransport.close() 뒤 자식 프로세스가 끝나고 포트가 풀린다', async () => {
    const port = await freePort();
    const t = new StdioClientTransport({ command: 'node', args: ['--import', 'tsx', 'src/mcp/server.ts'], cwd: ROOT, env: env(port, tempRoot()), stderr: 'pipe' });
    const c = new Client({ name: 'qa', version: '1' });
    await c.connect(t);
    const pid = t.pid;
    expect(typeof pid).toBe('number');
    const t0 = Date.now();
    await c.close();
    // close가 끝난 뒤 프로세스가 살아 있는지 본다
    await until(() => {
      try {
        process.kill(pid ?? -1, 0);
        return false;
      } catch {
        return true;
      }
    }, 5000, '자식이 끝나지 않았다');
    expect(Date.now() - t0).toBeLessThan(5000);
    const again = await listen(port);
    await closeNet(again);
  }, 20000);

  it('PXE_MCP_TARGET=headless면 editor_status의 mode가 headless다', async () => {
    const port = await freePort();
    const t = new StdioClientTransport({ command: 'node', args: ['--import', 'tsx', 'src/mcp/server.ts'], cwd: ROOT, env: env(port, tempRoot(), { PXE_MCP_TARGET: 'headless' }), stderr: 'pipe' });
    const c = new Client({ name: 'qa', version: '1' });
    await c.connect(t);
    const r = await c.callTool({ name: 'editor_status', arguments: {} });
    const sc = r.structuredContent as { status?: { mode?: string } } | undefined;
    expect(sc?.status?.mode).toBe('headless');
    await c.close();
  }, 20000);

  it('포트 사용 중이면 stderr 시작 로그에 "열지 못함"과 이유가 있고 예외 스택이 없다', async () => {
    const port = await freePort();
    const holder = await listen(port);
    const s = spawnServer(port, tempRoot());
    try {
      await until(() => s.err().includes('MCP 서버 0.1.0 준비'), 10000, `시작 로그 없음: ${s.err()}`);
      expect(s.err()).toContain(`브리지 포트 ${port} 열지 못함(`);
      expect(s.err()).not.toMatch(/\n\s+at /);
    } finally {
      s.child.stdin.end();
      const code = await race(s.exited, 5000);
      if (code === 'timeout') s.child.kill('SIGKILL');
      expect(code).toBe(0);
      await closeNet(holder);
    }
  }, 20000);

  it('원시 stdio: initialize·tools/list·tools/call(doc_new, draw_pixel_map, view_image) 뒤 stdout의 모든 줄이 JSON-RPC 2.0이다', async () => {
    const port = await freePort();
    const s = spawnServer(port, tempRoot());
    const send = (o: unknown): void => {
      s.child.stdin.write(`${JSON.stringify(o)}\n`);
    };
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa', version: '1' } } });
    await until(() => s.out().includes('"id":1'), 10000, `initialize 응답 없음: ${s.err()}`);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'doc_new', arguments: { width: 16, height: 16, name: 'q' } } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'draw_pixel_map', arguments: { rows: ['K'], legend: { K: '#080808' } } } });
    send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'view_image', arguments: {} } });
    send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'export_png', arguments: { path: '../nope.png' } } });
    await until(() => s.out().includes('"id":6'), 10000, `응답 6 없음: ${s.err()}`);
    const lines = s.out().split('\n').filter((l) => l !== '');
    for (const l of lines) {
      const msg = JSON.parse(l) as { jsonrpc?: string };
      expect(msg.jsonrpc).toBe('2.0');
    }
    expect(lines.length).toBe(6);
    s.child.stdin.end();
    const code = await race(s.exited, 5000);
    if (code === 'timeout') s.child.kill('SIGKILL');
    expect(code).toBe(0);
  }, 20000);
});
