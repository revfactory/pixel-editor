// QA 확인용(mcp-router 1회차): 실제 브리지 서버·실제 헤드리스 대상과 라우터를 이어 경계 B42를 확인하고,
// 구현 담당 테스트가 다루지 않는 경우(setMode 뒤 탭 끊김, 같은 종류 안 탭 바뀜 등)를 기록한다.
import { createServer as createNetServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ActionResult } from '../../src/core/types';
import { PXE_HOOK_VERSION } from '../../src/debug/types';
import { bridgeServerApi } from '../../src/mcp/bridge-server';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import type { BridgeServer, EditorTarget, LiveTab, TargetKind } from '../../src/mcp/types';

const servers: BridgeServer[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function startBridge(port = 0): Promise<BridgeServer> {
  const s = await bridgeServerApi.start({ port, log: () => {} });
  servers.push(s);
  return s;
}

interface Tab {
  ws: WebSocket;
  received: Record<string, unknown>[];
  respond: (req: Record<string, unknown>) => Record<string, unknown> | undefined;
}

async function connectTab(server: BridgeServer, pageUrl: string, hookVersion = PXE_HOOK_VERSION): Promise<Tab> {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port()}/`, { headers: { Origin: 'http://localhost:5173' } });
  sockets.push(ws);
  const t: Tab = { ws, received: [], respond: () => undefined };
  ws.on('message', (d) => {
    const m: unknown = JSON.parse(String(d));
    if (!isRecord(m)) return;
    t.received.push(m);
    const out = t.respond(m);
    if (out !== undefined) ws.send(JSON.stringify({ kind: 'response', id: m.id, ...out }));
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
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

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

describe('mcp-router × 실제 bridge-server × 실제 headless', () => {
  it('auto·탭 없음 → 탭 접속(live, 실시간·주소, label=도구 이름) → 탭 끊김(headless, 헤드리스·다른 문서) → 다음은 null', async () => {
    const bridge = await startBridge();
    let created = 0;
    const router = targetRouterApi.create({
      bridge,
      createHeadless: () => {
        created += 1;
        return headlessTargetApi.create();
      },
    });
    const s0 = router.status();
    expect(s0.current).toBe('headless');
    expect(s0.reason).toContain('npm run dev');
    expect(s0.live.listening).toBe(true);
    expect(created).toBe(0);

    const a = router.acquire('editor_status');
    expect(a.target.kind).toBe('headless');
    expect(a.switched).toBeNull();
    expect(created).toBe(1);

    const url = 'http://localhost:5173/?probe=1';
    const t = await connectTab(bridge, url);
    t.respond = (req) => (req.method === 'summary' ? { ok: true, result: { probe: true } } : undefined);
    const b = router.acquire('draw_pixel_map');
    expect(b.target.kind).toBe('live');
    expect(b.switched).toContain('실시간');
    expect(b.switched).toContain(url);
    const s1 = router.status();
    expect(s1.current).toBe('live');
    expect(s1.reason).toContain(url);
    expect(s1.live.tabs.map((x: LiveTab) => x.pageUrl)).toEqual([url]);
    // 대상 함수 호출이 도구 이름을 label로 실어 보낸다
    await b.target.summary();
    const req = t.received.find((m) => m.kind === 'request');
    expect(req?.label).toBe('draw_pixel_map');

    t.ws.close();
    await until(() => bridge.tabs().length === 0);
    const c = router.acquire('draw_pixel_map');
    expect(c.target.kind).toBe('headless');
    expect(c.switched).toContain('헤드리스');
    expect(c.switched).toContain('탭의 문서와 다른 문서');
    expect(router.acquire('draw_pixel_map').switched).toBeNull();
    expect(created).toBe(1);
  });

  it('훅 버전 1 탭만 접속하면 status.current headless, reason에 탭 1·서버 2·새로 고', async () => {
    const bridge = await startBridge();
    const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
    await connectTab(bridge, 'http://localhost:5180/', 1);
    expect(bridge.target()).toBeNull();
    const s = router.status();
    expect(s.current).toBe('headless');
    expect(s.reason).toContain('새로 고');
    expect(s.reason).toContain('탭 1, 서버 2');
    expect(s.reason).toContain('http://localhost:5180/');
  });

  it('포트 사용 중: 실제 bridge-server의 error() 문구가 reason에 그대로 있고 PXE_MCP_PORT가 들어 있다', async () => {
    const port = await freePort();
    await startBridge(port);
    const second = await startBridge(port);
    expect(second.listening()).toBe(false);
    const err = second.error();
    expect(err).not.toBeNull();
    const router = targetRouterApi.create({ bridge: second, createHeadless: () => headlessTargetApi.create() });
    const s = router.status();
    expect(s.current).toBe('headless');
    expect(s.reason).toContain(err ?? '없음');
    expect(s.reason).toContain('PXE_MCP_PORT');
    expect(s.reason).toContain(String(port));
    expect(s.live).toEqual({ port, listening: false, error: err, tabs: [] });
    // live로 바꾸려 하면 거부되고 문구에 포트 이유와 auto 안내가 있다
    const r = await router.setMode('live');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('PXE_MCP_PORT');
    expect(r.message).toContain("editor_target {mode: 'auto'}");
    expect(router.status().mode).toBe('auto');
  });

  it('live → headless transfer: 탭의 saveProject 텍스트가 실제 헤드리스 loadProject로 들어가고, 깨진 텍스트면 실제 parse 오류 문구가 message에 있다', async () => {
    // 옮길 텍스트: 32×32가 아닌 크기의 문서를 다른 헤드리스 엔진에서 만들어 저장한다
    const source = headlessTargetApi.createEngine();
    const newDoc = await source.api.run({ type: 'document.new', options: { width: 20, height: 12 } });
    expect(newDoc.ok).toBe(true);
    const projectText = source.api.saveProject();

    const bridge = await startBridge();
    let headless: EditorTarget | null = null;
    const router = targetRouterApi.create({
      bridge,
      createHeadless: () => {
        headless = headlessTargetApi.create();
        return headless;
      },
    });
    const t = await connectTab(bridge, 'http://localhost:5173/');
    t.respond = (req) => (req.method === 'saveProject' ? { ok: true, result: projectText } : undefined);
    expect(router.acquire('editor_status').target.kind).toBe('live');
    const r = await router.setMode('headless', { transfer: true });
    expect(r).toMatchObject({ ok: true, transferred: true });
    expect(router.status().mode).toBe('headless');
    const h = router.acquire('editor_status');
    expect(h.switched).toBeNull();
    expect(h.target).toBe(headless);
    const sum = await h.target.summary();
    expect(sum.width).toBe(20);
    expect(sum.height).toBe(12);

    // 깨진 텍스트
    const bridge2 = await startBridge();
    const router2 = targetRouterApi.create({ bridge: bridge2, createHeadless: () => headlessTargetApi.create() });
    const t2 = await connectTab(bridge2, 'http://localhost:5174/');
    t2.respond = (req) => (req.method === 'saveProject' ? { ok: true, result: '{not json' } : undefined);
    const bad = await router2.setMode('headless', { transfer: true });
    expect(bad.ok).toBe(false);
    expect(bad.transferred).toBe(false);
    expect(router2.status().mode).toBe('headless');
    expect(bad.message.length).toBeGreaterThan(20);
  });

  it('live 고정에서 탭이 끊기면 acquire가 Error(npm run dev, auto)이고 헤드리스를 만들지 않는다', async () => {
    const bridge = await startBridge();
    let created = 0;
    const router = targetRouterApi.create({
      bridge,
      createHeadless: () => {
        created += 1;
        return headlessTargetApi.create();
      },
      initialMode: 'live',
    });
    const t = await connectTab(bridge, 'http://localhost:5173/');
    expect(router.acquire('draw_stroke').target.kind).toBe('live');
    t.ws.close();
    await until(() => bridge.tabs().length === 0);
    expect(() => router.acquire('draw_stroke')).toThrow(/npm run dev[\s\S]*auto/);
    expect(router.status().current).toBeNull();
    expect(created).toBe(0);
  });
});

// ─── 가짜 객체로 보는 가장자리 경우 ───

function fakeTarget(kind: TargetKind, label: string, save = ''): EditorTarget & { loaded: string[]; saves: number } {
  const unused = (): Promise<never> => Promise.reject(new Error('unused'));
  const t = {
    kind,
    label,
    loaded: [] as string[],
    saves: 0,
    summary: unused,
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
      t.saves += 1;
      return save;
    },
    loadProject: async (text: string): Promise<ActionResult> => {
      t.loaded.push(text);
      return { ok: true };
    },
    drawPixelMap: unused,
    readPixelMap: unused,
    previewImage: unused,
  };
  return t;
}

function fakeBridge(): BridgeServer & { tabList: LiveTab[]; live: EditorTarget | null } {
  const b = {
    tabList: [] as LiveTab[],
    live: null as EditorTarget | null,
    port: () => 5199,
    listening: () => true,
    error: () => null,
    tabs: () => b.tabList,
    target: () => b.live,
    onTabsChanged: () => () => undefined,
    close: async () => undefined,
  };
  return b;
}

const liveTab = (id: number, url: string): LiveTab => ({
  id,
  pageUrl: url,
  connectedAt: '2026-10-28T00:00:00.000Z',
  hookVersion: PXE_HOOK_VERSION,
  compatible: true,
});

describe('mcp-router 가장자리 경우(가짜 객체)', () => {
  it('setMode(auto)가 live를 알린 뒤 첫 acquire 전에 탭이 끊기면 switched가 붙는다(명세 문장과 다른 구현 해석, D51 목적에 맞음)', async () => {
    const bridge = fakeBridge();
    const headless = fakeTarget('headless', '헤드리스');
    const router = targetRouterApi.create({ bridge, createHeadless: () => headless, initialMode: 'headless' });
    router.acquire('editor_status');
    bridge.tabList = [liveTab(1, 'http://localhost:5173/')];
    bridge.live = fakeTarget('live', 'http://localhost:5173/');
    const r = await router.setMode('auto');
    expect(r.message).toContain('실시간');
    bridge.tabList = [];
    bridge.live = null;
    const a = router.acquire('editor_status');
    expect(a.target).toBe(headless);
    expect(a.switched).toContain('헤드리스');
  });

  it('setMode(live, transfer)를 auto·탭 있음에서 부르면 같은 종류라 옮기지 않는다', async () => {
    const bridge = fakeBridge();
    const live = fakeTarget('live', 'http://localhost:5173/', 'L');
    bridge.tabList = [liveTab(1, 'http://localhost:5173/')];
    bridge.live = live;
    let created = 0;
    const router = targetRouterApi.create({
      bridge,
      createHeadless: () => {
        created += 1;
        return fakeTarget('headless', '헤드리스');
      },
    });
    const r = await router.setMode('live', { transfer: true });
    expect(r).toMatchObject({ ok: true, transferred: false });
    expect(live.saves).toBe(0);
    expect(created).toBe(0);
    expect(router.status().mode).toBe('live');
  });

  it('같은 live 종류 안에서 탭이 바뀌면(탭 A → 탭 B) switched는 null이다(계약상 종류만 비교)', () => {
    const bridge = fakeBridge();
    const a = fakeTarget('live', 'http://localhost:5173/a');
    const b = fakeTarget('live', 'http://localhost:5173/b');
    bridge.tabList = [liveTab(1, 'http://localhost:5173/a')];
    bridge.live = a;
    const router = targetRouterApi.create({ bridge, createHeadless: () => fakeTarget('headless', 'h') });
    expect(router.acquire('editor_status').target).toBe(a);
    bridge.tabList = [liveTab(1, 'http://localhost:5173/a'), liveTab(2, 'http://localhost:5173/b')];
    bridge.live = b;
    const second = router.acquire('draw_pixel_map');
    expect(second.target).toBe(b);
    expect(second.switched).toBeNull();
  });

  it('headless 고정·포트 실패이면 reason에 고정 사실과 포트 문구가 함께 있다', () => {
    const bridge = { ...fakeBridge(), listening: () => false, error: () => '포트 5199 사용 중 PXE_MCP_PORT' };
    const router = targetRouterApi.create({
      bridge,
      createHeadless: () => fakeTarget('headless', 'h'),
      initialMode: 'headless',
    });
    const s = router.status();
    expect(s.current).toBe('headless');
    expect(s.reason).toContain('고정');
    expect(s.reason).toContain('PXE_MCP_PORT');
  });
});
