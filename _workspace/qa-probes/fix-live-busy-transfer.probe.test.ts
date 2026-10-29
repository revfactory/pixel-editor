// QA 확인용(fix-live-busy-transfer 1회차).
// 1) 실제 브리지 서버·라우터·MCP 서버를 거쳐, 가짜 탭이 계속 누르는 중이면 draw_pixel_map이 약 8초 뒤
//    BRIDGE_BUSY_MESSAGE로 실패하고(서버 시간 제한 10초 문구가 아님) 탭 화소·실행 취소 기록이 그대로인지 본다.
// 2) 가짜 timers·now로, 앞 쓰기 요청이 대기 초과로 실패한 같은 확인에서 뒤 쓰기 요청은 자기 받은 시각 기준으로 계속 기다리는지 본다.
// 기대값은 직접 적는다(구현 상수를 가져와 계산하지 않는다).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { bridgeClientApi } from '../../src/debug/bridge-client';
import type { BridgeSocketFactory, BridgeSocketHandlers, BridgeTimers, PxeDebugApi } from '../../src/debug/types';
import { bridgeServerApi } from '../../src/mcp/bridge-server';
import { mcpServerFactory } from '../../src/mcp/create-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');
const BUSY_TEXT =
  '사용자가 브라우저 탭에서 그리는 중(캔버스를 누른 채)이라 8초 동안 기다렸지만 끝나지 않아 실행하지 않았다. 잠시 뒤 같은 도구를 다시 부른다.';

function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

const wsFactory: BridgeSocketFactory = (url, handlers) => {
  const ws = new WebSocket(url, { headers: { Origin: 'http://localhost:5180' } });
  let closed = false;
  const once = (): void => {
    if (closed) return;
    closed = true;
    handlers.onClose();
  };
  ws.on('open', () => handlers.onOpen());
  ws.on('message', (d) => handlers.onMessage(rawText(d)));
  ws.on('close', once);
  ws.on('error', once);
  return { send: (d) => ws.send(d), close: () => ws.close() };
};

describe('QA fix-live-busy-transfer', () => {
  it('실제 브리지 왕복: 계속 누르는 중이면 draw_pixel_map이 약 8초 뒤 BRIDGE_BUSY_MESSAGE 문구로 isError이고 탭은 그대로다', async () => {
    mkdirSync(TMP, { recursive: true });
    const base = mkdtempSync(path.join(TMP, 'qa-live-busy-'));
    const bridge = await bridgeServerApi.start({ port: 0, log: () => undefined });
    const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
    const server = mcpServerFactory.create({ router, files: mcpFilesApi.create(base) });
    const [s, c] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: 'qa', version: '1' });
    await client.connect(c);
    const tab = headlessTargetApi.createEngine();
    const handle = bridgeClientApi.start({
      api: tab.api,
      pageUrl: 'http://localhost:5180/',
      fetchStatus: async () => ({ available: true, port: bridge.port() }),
      createSocket: wsFactory,
      onStatus: () => undefined,
      isBusy: () => true,
    });
    try {
      const end = Date.now() + 3000;
      while (bridge.target() === null) {
        if (Date.now() > end) throw new Error('탭이 붙지 않았다');
        await new Promise((r) => setTimeout(r, 25));
      }
      // 읽기는 누르는 중에도 바로 답한다
      const t0 = Date.now();
      const st = await client.callTool({ name: 'editor_status', arguments: {} });
      expect(st.isError === true).toBe(false);
      expect(Date.now() - t0).toBeLessThan(1000);

      const t1 = Date.now();
      const r = await client.callTool({ name: 'draw_pixel_map', arguments: { rows: ['K'], legend: { K: '#c808f8' }, x: 3, y: 4 } });
      const ms = Date.now() - t1;
      const content = Array.isArray(r.content) ? r.content : [];
      const text = content.map((x) => (typeof x === 'object' && x !== null && 'text' in x ? String(x.text) : '')).join('\n');
      expect(r.isError).toBe(true);
      expect(text).toContain(BUSY_TEXT);
      expect(text).not.toContain('응답하지 않았다');
      expect(ms).toBeGreaterThanOrEqual(7900);
      expect(ms).toBeLessThan(9500);
      expect(tab.api.getPixel(3, 4)).toBe('#00000000');
      expect(tab.api.summary().undoDepth).toBe(0);
    } finally {
      handle.stop();
      await client.close();
      await bridge.close();
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  it('가짜 시계: 앞 쓰기(0ms)가 8000ms 확인에서 실패해도 뒤 쓰기(5000ms 받음)는 같은 확인에서 실패하지 않고 13000ms 확인에서 실패한다', async () => {
    const timers: { fn: () => void; ms: number; done: boolean }[] = [];
    const t: BridgeTimers = {
      set(fn, ms) {
        const e = { fn, ms, done: false };
        timers.push(e);
        return e;
      },
      clear(h) {
        for (const e of timers) if (e === h) e.done = true;
      },
    };
    let clock = 0;
    const calls: string[] = [];
    const api = {
      version: 3,
      drawPixelMap: () => {
        calls.push('drawPixelMap');
        return { ok: true };
      },
      run: () => Promise.resolve({ ok: true }),
    } as unknown as PxeDebugApi;
    let handlers: BridgeSocketHandlers | null = null;
    const sent: unknown[] = [];
    bridgeClientApi.start({
      api,
      pageUrl: 'http://localhost:5180/',
      fetchStatus: async () => ({ available: true, port: 6123 }),
      createSocket: (_u, h) => {
        handlers = h;
        return { send: (d) => sent.push(JSON.parse(d)), close: () => undefined };
      },
      onStatus: () => undefined,
      timers: t,
      isBusy: () => true,
      now: () => clock,
    });
    await new Promise((r) => setTimeout(r, 0));
    const h = handlers as BridgeSocketHandlers | null;
    if (h === null) throw new Error('소켓 없음');
    h.onOpen();
    sent.length = 0;
    const firePoll = async (): Promise<void> => {
      const p = timers.filter((e) => !e.done && e.ms === 50);
      expect(p).toHaveLength(1);
      const e = p[0];
      if (e === undefined) return;
      e.done = true;
      e.fn();
      await new Promise((r) => setTimeout(r, 0));
    };
    h.onMessage(JSON.stringify({ kind: 'request', id: 1, method: 'drawPixelMap', params: [] }));
    clock = 5000;
    h.onMessage(JSON.stringify({ kind: 'request', id: 2, method: 'drawPixelMap', params: [] }));
    clock = 8000;
    await firePoll();
    expect(sent).toStrictEqual([{ kind: 'response', id: 1, ok: false, error: BUSY_TEXT }]);
    clock = 12999;
    await firePoll();
    expect(sent).toHaveLength(1);
    clock = 13000;
    await firePoll();
    expect(sent).toStrictEqual([
      { kind: 'response', id: 1, ok: false, error: BUSY_TEXT },
      { kind: 'response', id: 2, ok: false, error: BUSY_TEXT },
    ]);
    expect(calls).toEqual([]);
    expect(timers.filter((e) => !e.done)).toHaveLength(0);
  });
});
