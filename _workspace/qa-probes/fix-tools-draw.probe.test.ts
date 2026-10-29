// QA 확인용(fix-tools-draw 1회차). 구현 담당 테스트와 따로 작성해 같은 기준을 다른 경로로 확인한다.
// - 실제 브리지 서버(포트 0)와 ws 가짜 탭으로, 탭이 BRIDGE_BUSY_MESSAGE로 답한 실패가 tools-draw 결과 문구로 그대로 나오는지
// - 헤드리스 → 실시간으로 바뀐 첫 호출이 그리는 중으로 실패할 때 문구 앞에 대상 변경 알림이 붙는지
// - 탭이 쓰기 답을 늦게 줘도(손을 뗀 뒤 실행) 결과가 성공이고 notice가 null인지
// - 수용 기준 2의 네 호출(실시간 → 헤드리스) 결과의 content 문구와 structuredContent
// - 실시간 탭이 바뀐(live → live) 첫 호출 실패에도 targetSwitched가 실리는지
// - draw 묶음 정의 JSON 길이
// 임시 폴더는 프로젝트 안 _workspace/tmp/ 아래에 만든다.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { BRIDGE_BUSY_MESSAGE, PXE_HOOK_VERSION } from '../../src/debug/types';
import { bridgeServerApi } from '../../src/mcp/bridge-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { drawTools } from '../../src/mcp/tools-draw';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer, EditorTarget, LiveTab } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function mcp(bridge: BridgeServer | null) {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(path.join(TMP, 'qa-fix-tools-draw-'));
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  drawTools.register(server, { router, files: mcpFilesApi.create(dir), kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa-fix-tools-draw', version: '1' });
  await client.connect(b);
  closers.push(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const t0 = Date.now();
    const r = await client.callTool({ name, arguments: args });
    const parts: unknown[] = Array.isArray(r.content) ? r.content : [];
    const texts = parts.map((p) => (isRecord(p) && typeof p.text === 'string' ? p.text : ''));
    const sc: Record<string, unknown> = isRecord(r.structuredContent) ? r.structuredContent : {};
    return { isError: r.isError === true, texts, sc, ms: Date.now() - t0 };
  };
  return { router, client, call };
}

/** 헤드리스 엔진 훅을 실제로 부르는 ws 가짜 탭. override가 값을 돌려주면 그 답(또는 지연 뒤 답)을 쓴다 */
async function fakeTab(
  bridge: BridgeServer,
  pageUrl: string,
  override?: (method: string) => { error: string } | { delayMs: number } | undefined,
) {
  const engine = headlessTargetApi.createEngine();
  const api: Record<string, unknown> = Object.fromEntries(Object.entries(engine.api));
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port()}/`, { headers: { Origin: 'http://localhost:5180' } });
  closers.push(() => ws.terminate());
  ws.on('message', (data) => {
    const msg: unknown = JSON.parse(String(data));
    if (!isRecord(msg) || msg.kind !== 'request') return;
    const id = msg.id;
    const method = String(msg.method);
    const params: unknown[] = Array.isArray(msg.params) ? msg.params : [];
    const run = async () => {
      const fn = api[method];
      if (typeof fn !== 'function') throw new Error(`no method ${method}`);
      return await fn(...params);
    };
    const o = override?.(method);
    if (o !== undefined && 'error' in o) {
      ws.send(JSON.stringify({ kind: 'response', id, ok: false, error: o.error }));
      return;
    }
    const delay = o !== undefined && 'delayMs' in o ? o.delayMs : 0;
    setTimeout(() => {
      run().then(
        (result) => ws.send(JSON.stringify({ kind: 'response', id, ok: true, result: result === undefined ? null : result })),
        (e: unknown) => ws.send(JSON.stringify({ kind: 'response', id, ok: false, error: e instanceof Error ? e.message : String(e) })),
      );
    }, delay);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const changed = new Promise<void>((resolve) => {
    const off = bridge.onTabsChanged(() => {
      off();
      resolve();
    });
  });
  ws.send(JSON.stringify({ kind: 'hello', hookVersion: PXE_HOOK_VERSION, pageUrl }));
  await changed;
  return { engine, ws };
}

async function realBridge(): Promise<BridgeServer> {
  const b = await bridgeServerApi.start({ port: 0, log: () => {} });
  closers.push(() => b.close());
  return b;
}

describe('QA fix-tools-draw: 실제 브리지 경로', () => {
  it('탭이 drawPixelMap·stroke를 BRIDGE_BUSY_MESSAGE로 거부하면 결과 문구가 그대로다(대상 변경 없음)', async () => {
    const bridge = await realBridge();
    const busy = (m: string) => (m === 'drawPixelMap' || m === 'stroke' ? { error: BRIDGE_BUSY_MESSAGE } : undefined);
    const tab = await fakeTab(bridge, 'http://localhost:5180/', busy);
    const { call } = await mcp(bridge);
    const map = await call('draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
    console.log('[probe] busy map', JSON.stringify({ isError: map.isError, texts: map.texts, sc: map.sc }));
    expect(map.isError).toBe(true);
    expect(map.texts).toEqual([BRIDGE_BUSY_MESSAGE]);
    expect(map.sc).toEqual({ ok: false, error: BRIDGE_BUSY_MESSAGE });
    const stroke = await call('draw_stroke', { tool: 'pen', points: [{ x: 1, y: 1 }] });
    expect(stroke.isError).toBe(true);
    expect(stroke.texts).toEqual([BRIDGE_BUSY_MESSAGE]);
    expect(stroke.sc).not.toHaveProperty('targetSwitched');
    expect(tab.engine.api.colorCounts('all')).toEqual({});
  });

  it('헤드리스로 한 번 부른 뒤 탭이 붙고 첫 draw_pixel_map이 그리는 중으로 실패하면 문구가 대상 변경 + 그리는 중이다', async () => {
    const bridge = await realBridge();
    const { call } = await mcp(bridge);
    const first = await call('color_set', { primary: '#080808' });
    expect(first.isError).toBe(false);
    expect(first.sc.target).toBe('headless');
    await fakeTab(bridge, 'http://localhost:5180/?qa', (m) => (m === 'drawPixelMap' ? { error: BRIDGE_BUSY_MESSAGE } : undefined));
    const r = await call('draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
    console.log('[probe] switched busy', JSON.stringify(r.texts));
    expect(r.isError).toBe(true);
    expect(typeof r.sc.targetSwitched).toBe('string');
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toBe(`대상이 바뀌었다: ${String(r.sc.targetSwitched)}\n이번 호출은 실패했다: ${BRIDGE_BUSY_MESSAGE}`);
    expect(r.sc.error).toBe(r.texts[0]);
    // 다음 호출에는 알림이 없다
    const again = await call('draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
    expect(again.sc).not.toHaveProperty('targetSwitched');
    expect(again.texts).toEqual([BRIDGE_BUSY_MESSAGE]);
  });

  it('탭이 drawPixelMap 답을 1.2초 늦게 주면(손을 뗀 뒤 실행) 성공이고 notice가 null이다', async () => {
    const bridge = await realBridge();
    const tab = await fakeTab(bridge, 'http://localhost:5180/', (m) => (m === 'drawPixelMap' ? { delayMs: 1200 } : undefined));
    // 획 전에 탭이 띄운 알림(앞 호출·사람의 알림)
    tab.engine.api.run({ type: 'notice.show', level: 'info', text: 'qa-before' });
    const { call } = await mcp(bridge);
    const r = await call('draw_pixel_map', { rows: ['KK'], legend: { K: '#c808f8' }, x: 2, y: 2 });
    console.log('[probe] queued', JSON.stringify({ ms: r.ms, sc: r.sc }));
    expect(r.isError).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(1150);
    expect(r.sc.target).toBe('live');
    expect(r.sc.notice).toBeNull();
    expect(r.sc.pixelsChanged).toBe(2);
    expect(tab.engine.api.getPixel(2, 2)).toBe('#c808f8');
  });
});

/** 탭 목록을 바꿀 수 있는 가짜 브리지(대상 객체를 직접 준다) */
function swBridge() {
  let tabs: { info: LiveTab; target: EditorTarget }[] = [];
  const bridge: BridgeServer = {
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => tabs.map((t) => t.info),
    target: () => (tabs.length === 0 ? null : tabs[tabs.length - 1].target),
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  const add = (id: number, url: string) => {
    const target = headlessTargetApi.toTarget(headlessTargetApi.createEngine().api, 'live', url);
    tabs = [
      ...tabs,
      { info: { id, pageUrl: url, connectedAt: new Date(2026, 9, 28, 0, 0, id).toISOString(), hookVersion: PXE_HOOK_VERSION, compatible: true }, target },
    ];
    return target;
  };
  return { bridge, add, clear: () => (tabs = []) };
}

describe('QA fix-tools-draw: 수용 기준 2(실시간 → 헤드리스 첫 호출)', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['draw_stroke', { tool: 'pen', points: [{ x: 500, y: 0 }] }],
    ['draw_pixel_map', { rows: ['Z'], legend: { K: '#080808' } }],
    ['selection_edit', { op: 'move', dx: 0, dy: 0 }],
    ['color_set', {}],
  ];
  for (const [tool, args] of cases) {
    it(`${tool} ${JSON.stringify(args)}`, async () => {
      const sw = swBridge();
      sw.add(1, 'http://localhost:5180/');
      const { call, router } = await mcp(sw.bridge);
      // 실시간 대상을 기억시킨다(editor_status와 같은 효과: acquire 한 번)
      expect(router.acquire('editor_status').target.kind).toBe('live');
      sw.clear();
      const r = await call(tool, args);
      console.log(`[probe] ac2 ${tool}`, JSON.stringify({ isError: r.isError, texts: r.texts, switched: r.sc.targetSwitched }));
      expect(r.isError).toBe(true);
      expect(typeof r.sc.targetSwitched).toBe('string');
      expect(r.sc.ok).toBe(false);
      expect(r.texts[0].startsWith('대상이 바뀌었다: ')).toBe(true);
      expect(r.texts[0]).toContain('\n이번 호출은 실패했다: ');
      const next = await call('color_set', { swap: true });
      expect(next.isError).toBe(false);
      expect(next.sc.target).toBe('headless');
      expect(next.sc).not.toHaveProperty('targetSwitched');
    });
  }

  it('실시간 탭이 바뀐(live → live) 첫 draw_stroke가 범위 밖 점으로 실패해도 targetSwitched가 실린다', async () => {
    const sw = swBridge();
    sw.add(1, 'http://localhost:5180/');
    const { call, router } = await mcp(sw.bridge);
    expect(router.acquire('editor_status').target.kind).toBe('live');
    sw.add(2, 'http://localhost:5180/?second');
    const r = await call('draw_stroke', { tool: 'pen', points: [{ x: 500, y: 0 }] });
    console.log('[probe] tab change', JSON.stringify(r.texts));
    expect(r.isError).toBe(true);
    expect(String(r.sc.targetSwitched)).toContain('다른 브라우저 탭');
  });

  it('대상이 바뀐 첫 호출이 성공하면 결과에 targetSwitched가 있고 그 다음은 없다', async () => {
    const sw = swBridge();
    sw.add(1, 'http://localhost:5180/');
    const { call, router } = await mcp(sw.bridge);
    expect(router.acquire('editor_status').target.kind).toBe('live');
    sw.clear();
    const r = await call('draw_pixel_map', { rows: ['K'], legend: { K: '#080808' } });
    expect(r.isError).toBe(false);
    expect(typeof r.sc.targetSwitched).toBe('string');
    const r2 = await call('draw_pixel_map', { rows: ['K'], legend: { K: '#c808f8' } });
    expect(r2.sc).not.toHaveProperty('targetSwitched');
  });
});

describe('QA fix-tools-draw: 설명과 예산', () => {
  it('정의 JSON 길이와 effect_replace_color 설명', async () => {
    const { client } = await mcp(null);
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    const desc = tools.find((t) => t.name === 'effect_replace_color')?.description ?? '';
    console.log('[probe] budget', size, '/', MCP_TOOL_JSON_BUDGET.draw);
    console.log('[probe] desc', desc);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.draw);
    expect(desc).toContain('export_sheet');
    expect(desc).toContain('직접');
    expect(desc).toContain('project_save');
  });
});
