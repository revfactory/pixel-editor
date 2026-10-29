// QA 확인용(tools-file 1회차). src는 고치지 않는다.
// 1) 도구 정의 JSON: 예산, 정수 필드 min·max, export_png.layer 설명 덮어쓰기, 설명 길이
// 2) 실제 브리지 서버 + 브리지 클라이언트(ws, JSON 왕복)로 live 대상에서 project_save·project_open·export_png(layer)·export_sheet·palette_load
// 3) export_sheet 크기 상한 문구의 안내('grid로 줄을 나눈다')가 실제로 도움이 되는지
// 4) 시트 PNG만 있을 때 문구·JSON 미생성, project_open ok+message 처리
// 실행: npx vitest run _workspace/qa-probes/mcp-tools-file.probe.test.ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket as WsSocket } from 'ws';
import { bridgeClientApi } from '../../src/debug/bridge-client';
import type { BridgeTimers, PxeDebugApi } from '../../src/debug/types';
import { pngApi } from '../../src/io/png';
import { bridgeServerApi } from '../../src/mcp/bridge-server';
import { mcpFilesApi } from '../../src/mcp/files';
import { headlessTargetApi } from '../../src/mcp/headless';
import { targetRouterApi } from '../../src/mcp/router';
import { toolKit } from '../../src/mcp/tool-kit';
import { fileTools } from '../../src/mcp/tools-file';
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_TOOL_JSON_BUDGET } from '../../src/mcp/types';
import type { BridgeServer } from '../../src/mcp/types';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TMP = path.join(ROOT, '_workspace', 'tmp');

class OriginWs extends WsSocket {
  constructor(url: string) {
    super(url, { origin: 'http://localhost:5180' });
  }
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('시간 초과');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const f = cleanups.pop();
    if (f) await f();
  }
});

async function setup(bridge: BridgeServer | null) {
  mkdirSync(TMP, { recursive: true });
  const base = mkdtempSync(path.join(TMP, 'qa-tools-file-'));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  const files = mcpFilesApi.create(base);
  const router = targetRouterApi.create({ bridge, createHeadless: () => headlessTargetApi.create() });
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  fileTools.register(server, { router, files, kit: toolKit });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'qa', version: '1' });
  await client.connect(b);
  cleanups.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const text = Array.isArray(r.content)
      ? r.content.map((c) => (typeof c === 'object' && c !== null && 'text' in c ? String(c.text) : '')).join('\n')
      : '';
    return { isError: r.isError === true, text, body: (r.structuredContent ?? {}) as Record<string, unknown> };
  };
  return { base, files, router, client, call };
}

describe('QA probe: tools-file 정의 JSON', () => {
  it('예산·정수 범위·설명', async () => {
    const { client } = await setup(null);
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools, null, 2).length;
    // 크기 기록
    console.error('[probe] file 묶음 JSON 크기', size, '예산', MCP_TOOL_JSON_BUDGET.file);
    expect(size).toBeLessThanOrEqual(MCP_TOOL_JSON_BUDGET.file);
    const descLens = tools.map((t) => (t.description ?? '').length);
    console.error('[probe] 도구 설명 길이', tools.map((t, i) => `${t.name}:${descLens[i]}`).join(', '));
    console.error('[probe] 평균', descLens.reduce((x, y) => x + y, 0) / descLens.length);
    for (const t of tools) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
      for (const [k, p] of Object.entries(props)) {
        if (p.type === 'integer') {
          expect(typeof p.minimum, `${t.name}.${k} minimum`).toBe('number');
          expect(typeof p.maximum, `${t.name}.${k} maximum`).toBe('number');
          expect(Math.abs(Number(p.maximum))).toBeLessThan(2 ** 31);
        }
        console.error(`[probe] ${t.name}.${k}: ${String(p.description)} (${String(p.description).length})`);
      }
    }
    const png = tools.find((t) => t.name === 'export_png');
    const layer = (png?.inputSchema.properties as Record<string, Record<string, unknown>>).layer;
    expect(layer.description).toBe('이 레이어만 내보낸다(0이 맨 아래). 생략하면 합성');
    expect(layer).toMatchObject({ type: 'integer', minimum: 0, maximum: 255 });
    expect(png?.inputSchema.required).toEqual(['path']);
  });
});

describe('QA probe: export_sheet 크기 상한과 안내', () => {
  it('512×512 2프레임 scale 16: horizontal은 실패, 문구가 권하는 grid columns 1도 실패한다(면적이 같다)', async () => {
    const { call, router } = await setup(null);
    const t = router.acquire('editor_status').target;
    expect((await t.run({ type: 'document.new', options: { width: 512, height: 512 } })).ok).toBe(true);
    expect((await t.run({ type: 'frame.duplicate' })).ok).toBe(true);
    const h = await call('export_sheet', { path: 'big.png', scale: 16 });
    console.error('[probe] horizontal 문구:', h.text);
    expect(h.isError).toBe(true);
    const g = await call('export_sheet', { path: 'big.png', scale: 16, layout: 'grid', columns: 1 });
    console.error('[probe] grid 1열 문구:', g.text);
    expect(g.isError).toBe(true);
    // 한 프레임 512×512×16 = 8192×8192는 허용(export_png)
    const one = await call('export_png', { path: 'one.png', scale: 16 });
    expect(one.isError).toBe(false);
    expect(one.body.width).toBe(8192);
  }, 60000);
});

describe('QA probe: 시트 PNG만 있을 때', () => {
  it('문구에 PNG 절대 경로와 overwrite, JSON 미생성', async () => {
    const { call, files, base } = await setup(null);
    writeFileSync(path.join(base, 's.png'), 'x');
    const r = await call('export_sheet', { path: 's.png' });
    console.error('[probe] PNG만 있을 때 문구:', r.text);
    expect(r.isError).toBe(true);
    expect(r.text).toContain(path.join(files.root, 's.png'));
    expect(r.text).toContain('overwrite');
    expect(existsSync(path.join(base, 's.json'))).toBe(false);
    expect(readFileSync(path.join(base, 's.png'), 'utf8')).toBe('x');
  });

  it('대문자 확장자 S.PNG → JSON은 S.json, meta.image는 S.PNG', async () => {
    const { call, base } = await setup(null);
    const r = await call('export_sheet', { path: 'S.PNG' });
    expect(r.isError).toBe(false);
    const json = JSON.parse(readFileSync(path.join(base, 'S.json'), 'utf8'));
    expect(json.meta.image).toBe('S.PNG');
  });
});

describe('QA probe: 실제 브리지(ws, JSON 왕복) live 대상', () => {
  it('project_save → 칠하기 → project_open(dirty 거부·discard) → export_png layer·frame → export_sheet → palette_save/load', async () => {
    const bridge = await bridgeServerApi.start({ port: 0, log: () => undefined });
    cleanups.push(() => bridge.close());
    const engine = headlessTargetApi.createEngine();
    const api: PxeDebugApi = engine.api;
    const timers: BridgeTimers = {
      set(fn, ms) {
        return setTimeout(fn, Math.min(ms, 20));
      },
      clear(h) {
        clearTimeout(h as ReturnType<typeof setTimeout>);
      },
    };
    const handle = bridgeClientApi.start({
      api,
      pageUrl: 'http://localhost:5180/',
      fetchStatus: async () => ({ available: true, port: bridge.port() }),
      createSocket: bridgeClientApi.domSocketFactory({ WebSocket: OriginWs } as unknown as Window),
      onStatus: () => undefined,
      timers,
    });
    cleanups.push(() => handle.stop());
    await until(() => bridge.tabs().length === 1 && bridge.tabs()[0]?.compatible === true);

    const { call, base, router } = await setup(bridge);
    const t = router.acquire('editor_status').target;
    expect(t.kind).toBe('live');

    // 준비: (0,0) 검정, 레이어 추가 후 (3,2) 시안, 레이어 1 숨김, 프레임 복제
    expect(api.drawPixelMap({ rows: ['K'], legend: { K: '#080808' }, x: 0, y: 0 }).ok).toBe(true);
    expect(await api.run({ type: 'layer.add' })).toMatchObject({ ok: true });
    expect(api.drawPixelMap({ rows: ['C'], legend: { C: '#08f8f8' }, x: 3, y: 2 }).ok).toBe(true);
    expect(await api.run({ type: 'layer.setProps', props: { visible: false } })).toMatchObject({ ok: true });
    expect(await api.run({ type: 'frame.duplicate' })).toMatchObject({ ok: true });

    const saved = await call('project_save', { path: 'live/a.pxe.json' });
    expect(saved.isError, saved.text).toBe(false);
    expect(saved.body.target).toBe('live');
    expect(saved.body.dirty).toBe(false);
    expect(api.summary().dirty).toBe(false);
    const savedHash = api.celHash({ layer: 0, frame: 0 });

    expect(api.drawPixelMap({ rows: ['M'], legend: { M: '#c808f8' }, x: 9, y: 9 }, { layer: 0, frame: 0 }).ok).toBe(true);
    const refused = await call('project_open', { path: 'live/a.pxe.json' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('discard');
    const opened = await call('project_open', { path: 'live/a.pxe.json', discard: true });
    expect(opened.isError, opened.text).toBe(false);
    expect(api.celHash({ layer: 0, frame: 0 })).toBe(savedHash);
    expect(opened.body.layers).toHaveLength(2);
    expect((opened.body.layers as { visible: boolean }[])[1]?.visible).toBe(false);

    const lp = await call('export_png', { path: 'live/l1.png', layer: 1, frame: 1, scale: 3 });
    expect(lp.isError, lp.text).toBe(false);
    const img = pngApi.decode(new Uint8Array(readFileSync(path.join(base, 'live', 'l1.png'))));
    expect([img.width, img.height]).toEqual([96, 96]);
    const at = (x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
    expect(at(9, 6)).toEqual([8, 248, 248, 255]);
    expect(at(11, 8)).toEqual([8, 248, 248, 255]);
    expect(at(0, 0)).toEqual([0, 0, 0, 0]);

    const comp = await call('export_png', { path: 'live/c.png', frame: 1 });
    expect(comp.isError, comp.text).toBe(false);
    const cimg = pngApi.decode(new Uint8Array(readFileSync(path.join(base, 'live', 'c.png'))));
    expect(Array.from(cimg.data.slice(0, 4))).toEqual([8, 8, 8, 255]);
    expect(Array.from(cimg.data.slice((2 * 32 + 3) * 4, (2 * 32 + 3) * 4 + 4))).toEqual([0, 0, 0, 0]);

    const sheet = await call('export_sheet', { path: 'live/run.png', layout: 'grid', columns: 1, padding: 1 });
    expect(sheet.isError, sheet.text).toBe(false);
    expect(sheet.body.size).toEqual({ w: 32, h: 65 });
    const sj = JSON.parse(readFileSync(path.join(base, 'live', 'run.json'), 'utf8'));
    expect(sj.meta.image).toBe('run.png');
    expect(sj.frames[1].frame).toEqual({ x: 0, y: 33, w: 32, h: 32 });

    const ps = await call('palette_save', { path: 'live/p.gpl' });
    expect(ps.isError, ps.text).toBe(false);
    expect(await api.run({ type: 'palette.set', colors: [{ r: 1, g: 2, b: 3, a: 255 }] })).toMatchObject({ ok: true });
    const pl = await call('palette_load', { path: 'live/p.gpl' });
    expect(pl.isError, pl.text).toBe(false);
    expect(api.summary().palette).toHaveLength(15);
  }, 20000);
});

describe('QA probe: palette_load 같은 팔레트', () => {
  it('지금 팔레트와 같은 파일을 불러오면 결과와 changed', async () => {
    const { call } = await setup(null);
    expect((await call('palette_save', { path: 'p.hex' })).isError).toBe(false);
    const r = await call('palette_load', { path: 'p.hex' });
    console.error('[probe] 같은 팔레트 불러오기:', r.text);
    expect(r.isError).toBe(false);
  });
});
